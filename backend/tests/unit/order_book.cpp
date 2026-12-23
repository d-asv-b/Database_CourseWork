#include "matching/order_book.hpp"

#include <catch2/catch_test_macros.hpp>
#include <stdexcept>

using namespace exchange::matching;
using namespace exchange::types;
using enum OrderSide;

namespace {
    LimitOrder order(int id, OrderSide side, int price, int volume, int time = 0) {
        return {OrderId{id}, UserId{id}, side, Price{Decimal{price}}, Quantity{Decimal{volume}},
                Timestamp{std::chrono::microseconds{time}}};
    }
}

TEST_CASE("Best price precedes time and ID on both sides") {
    OrderBook book;
    book.add(order(1, Buy, 90, 1));
    book.add(order(2, Buy, 95, 1, 5));
    book.add(order(3, Sell, 110, 1));
    book.add(order(5, Sell, 100, 1, 5));
    book.add(order(4, Sell, 100, 1, 5));
    book.add(order(6, Sell, 100, 1, 2));
    REQUIRE(book.best(Buy)->id == OrderId{2});
    REQUIRE(book.best(Sell)->id == OrderId{6});
    REQUIRE(book.cancel(OrderId{6}));
    REQUIRE(book.best(Sell)->id == OrderId{4});
    REQUIRE_FALSE(book.cancel(OrderId{6}));
    REQUIRE_FALSE(book.find(OrderId{6}));
    REQUIRE_THROWS_AS(book.add(order(4, Buy, 120, 1)), std::invalid_argument);
    REQUIRE(book.best(Buy)->id == OrderId{2});
}

TEST_CASE("A LIMIT plan is repeatable and commits one maker at a time") {
    OrderBook book;
    book.add(order(1, Sell, 101, 3));
    book.add(order(2, Sell, 100, 2));
    book.add(order(3, Sell, 101, 1));
    auto incoming = order(4, Buy, 102, 4);
    auto plan = book.planLimit(incoming);
    REQUIRE(plan == book.planLimit(incoming));
    const auto first = std::get<Fill>(plan);
    REQUIRE(first.maker == OrderId{2});
    REQUIRE(first.taker == incoming.id);
    REQUIRE(first.price == Price{Decimal{100}});
    REQUIRE(first.amount == Amount{Decimal{200}});
    REQUIRE(book.find(first.maker)->remaining == Quantity{Decimal{2}});
    REQUIRE(incoming.remaining == Quantity{Decimal{4}});

    book.applyCommitted(incoming, first);
    REQUIRE_FALSE(book.find(first.maker));
    REQUIRE_THROWS_AS(book.applyCommitted(incoming, first), std::logic_error);
    REQUIRE(incoming.remaining == Quantity{Decimal{2}});
    const auto second = std::get<Fill>(book.planLimit(incoming));
    REQUIRE(second.quantity == Quantity{Decimal{2}});
    book.applyCommitted(incoming, second);
    REQUIRE(incoming.remaining == Quantity{Decimal{0}});
    REQUIRE(book.best(Sell)->id == OrderId{1});
    REQUIRE(book.best(Sell)->remaining == Quantity{Decimal{1}});
}

TEST_CASE("Limit boundaries, empty book and self trade stop matching") {
    OrderBook book;
    auto buy = order(1, Buy, 100, 2);
    REQUIRE(std::get<Stop>(book.planLimit(buy)) == Stop::Empty);
    book.add(order(2, Sell, 101, 1));
    REQUIRE(std::get<Stop>(book.planLimit(buy)) == Stop::OutsideLimit);
    auto own = order(3, Sell, 100, 1);
    own.owner = buy.owner;
    book.add(own);
    buy.price = Price{Decimal{102}};
    REQUIRE(std::get<Stop>(book.planLimit(buy)) == Stop::SelfTrade);
    REQUIRE(book.best(Sell)->id == own.id);
    book.add(order(4, Buy, 95, 1));
    REQUIRE(std::get<Stop>(book.planLimit(order(5, Sell, 96, 1))) == Stop::OutsideLimit);
    auto sell = order(6, Sell, 95, 1);
    auto fill = std::get<Fill>(book.planLimit(sell));
    REQUIRE(fill.price == sell.price);
    book.applyCommitted(sell, fill);
    REQUIRE_FALSE(book.best(Buy));
}

TEST_CASE("Fractional prices and quantities use exact domain arithmetic") {
    OrderBook book;
    auto bid = order(1, Buy, 1, 1);
    bid.price = Price{Decimal::fromString("1.25")};
    bid.remaining = Quantity{Decimal::fromString("0.04")};
    book.add(bid);
    auto sell = order(2, Sell, 1, 1);
    auto fill = std::get<Fill>(book.planLimit(sell));
    REQUIRE(fill.amount == Amount{Decimal::fromString("0.05")});
    book.applyCommitted(sell, fill);
    REQUIRE(sell.remaining == Quantity{Decimal::fromString("0.96")});
    REQUIRE_THROWS_AS(book.add(order(3, Buy, 0, 1)), std::invalid_argument);
    REQUIRE_THROWS_AS(book.planLimit(order(4, Sell, 1, 0)), std::invalid_argument);
}

TEST_CASE("Recovery order cannot change fills or skip a self trade") {
    OrderBook forward, reverse;
    const auto a = order(1, Buy, 105, 1, 2);
    const auto b = order(2, Buy, 105, 1, 1);
    const auto c = order(3, Buy, 105, 1, 1);
    for (const auto& bid : {a, b, c}) forward.add(bid);
    for (const auto& bid : {c, b, a}) reverse.add(bid);
    auto sell = order(4, Sell, 100, 3);
    sell.owner = a.owner;
    auto replay = sell;
    for (const auto& expected : {b, c}) {
        auto fill = std::get<Fill>(forward.planLimit(sell));
        REQUIRE(fill.maker == expected.id);
        REQUIRE(fill == std::get<Fill>(reverse.planLimit(replay)));
        forward.applyCommitted(sell, fill);
        reverse.applyCommitted(replay, fill);
    }
    REQUIRE(forward.planLimit(sell) == reverse.planLimit(replay));
    REQUIRE(std::get<Stop>(forward.planLimit(sell)) == Stop::SelfTrade);
    REQUIRE(sell.remaining == Quantity{Decimal{1}});
}

namespace {
    Quantity qty(const char* value) { return Quantity{Decimal::fromString(value)}; }
    Amount money(const char* value) { return Amount{Decimal::fromString(value)}; }

    MarketRules rules() {
        return {Price{Decimal::fromString("0.01")}, qty("0.001"), qty("0.005"), 8, 6};
    }
}

TEST_CASE("MARKET BUY recalculates affordable steps at each ask", "[market]") {
    OrderBook book;
    book.add(order(1, Sell, 100, 1));
    book.add(order(2, Sell, 120, 1));
    MarketOrder buy{OrderId{3}, UserId{3}, Buy, qty("2"), money("100.359999")};
    const auto market = rules();
    auto first = std::get<Fill>(book.planMarket(buy, market));
    REQUIRE(first.maker == OrderId{1});
    REQUIRE(first.amount == money("100"));
    REQUIRE(buy.budget == money("100.359999"));
    REQUIRE(book.find(first.maker)->remaining == qty("1"));
    book.applyCommitted(buy, first, market);
    REQUIRE(buy.budget == money("0.359999"));
    REQUIRE_THROWS_AS(book.applyCommitted(buy, first, market), std::logic_error);
    REQUIRE(buy.budget == money("0.359999"));

    // Three steps cost 0.36. Even one missing quote unit reduces the fill.
    auto next = std::get<Fill>(book.planMarket(buy, market));
    REQUIRE(next.quantity == qty("0.002"));
    REQUIRE(next.amount == money("0.24"));
    book.applyCommitted(buy, next, market);
    REQUIRE(buy.remaining == qty("0.998"));
    REQUIRE(buy.budget == money("0.119999"));
    REQUIRE(book.best(Sell)->remaining == qty("0.998"));
    REQUIRE(std::get<Stop>(book.planMarket(buy, market)) == Stop::BudgetExhausted);
    REQUIRE_FALSE(book.find(buy.id));
}

TEST_CASE("MARKET BUY never spends beyond budget or requested quantity", "[market]") {
    OrderBook book;
    MarketOrder buy{OrderId{3}, UserId{3}, Buy, qty("0.01"), money("1")};
    REQUIRE(std::get<Stop>(book.planMarket(buy, rules())) == Stop::Empty);
    book.add(order(1, Sell, 100, 2));
    SECTION("exactly one affordable step") {
        buy.budget = money("0.1");
        auto fill = std::get<Fill>(book.planMarket(buy, rules()));
        REQUIRE(fill.quantity == qty("0.001"));
        REQUIRE(fill.amount == money("0.1"));
        book.applyCommitted(buy, fill, rules());
        REQUIRE(buy.budget == money("0"));
        REQUIRE(std::get<Stop>(book.planMarket(buy, rules())) == Stop::BudgetExhausted);
    }
    SECTION("excess budget") {
        buy.budget = money("500");
        auto fill = std::get<Fill>(book.planMarket(buy, rules()));
        book.applyCommitted(buy, fill, rules());
        REQUIRE(buy.remaining == qty("0"));
        REQUIRE(buy.budget == money("499"));
        REQUIRE(book.best(Sell)->remaining == qty("1.99"));
    }
    SECTION("invalid budget") {
        buy.budget.reset();
        REQUIRE_THROWS_AS(book.planMarket(buy, rules()), std::invalid_argument);
        buy.budget = money("-1");
        REQUIRE_THROWS_AS(book.planMarket(buy, rules()), std::invalid_argument);
    }
}

TEST_CASE("MARKET SELL consumes highest bids first and leaves no resting IOC", "[market]") {
    OrderBook book;
    book.add(order(1, Buy, 100, 2));
    book.add(order(2, Buy, 110, 1));
    MarketOrder sell{OrderId{3}, UserId{3}, Sell, qty("4"), std::nullopt};
    auto first = std::get<Fill>(book.planMarket(sell, rules()));
    REQUIRE(first.maker == OrderId{2});
    book.applyCommitted(sell, first, rules());
    REQUIRE(sell.remaining == qty("3"));
    SECTION("liquidity runs out") {
        auto second = std::get<Fill>(book.planMarket(sell, rules()));
        book.applyCommitted(sell, second, rules());
        REQUIRE(sell.remaining == qty("1"));
        REQUIRE(std::get<Stop>(book.planMarket(sell, rules())) == Stop::Empty);
        REQUIRE_FALSE(book.find(sell.id));
    }
    SECTION("limited available volume") {
        sell.remaining = qty("0.5");
        auto fill = std::get<Fill>(book.planMarket(sell, rules()));
        book.applyCommitted(sell, fill, rules());
        REQUIRE(sell.remaining == qty("0"));
        REQUIRE(book.best(Buy)->remaining == qty("1.5"));
    }
    SECTION("self trade stops immediately") {
        sell.owner = UserId{1};
        REQUIRE(std::get<Stop>(book.planMarket(sell, rules())) == Stop::SelfTrade);
        REQUIRE(book.best(Buy)->remaining == qty("2"));
    }
    SECTION("SELL cannot carry a quote budget") {
        sell.budget = money("1");
        REQUIRE_THROWS_AS(book.planMarket(sell, rules()), std::invalid_argument);
    }
}
