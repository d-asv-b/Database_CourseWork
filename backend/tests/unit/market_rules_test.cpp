#include "domain/market_rules.hpp"

#include <catch2/catch_test_macros.hpp>

#include <array>

using namespace exchange::domain;

TEST_CASE("Market tick and step define an exact quote cost", "[domain][matching]") {
    const AssetPrecision base{8};
    const AssetPrecision quote{6};
    const auto tick = Price::parse("0.01");
    const auto step = Quantity::parse("0.001");
    const auto minimum = Quantity::parse("0.005");
    const auto zero = Quantity::parse("0");

    CHECK_NOTHROW(MarketRules(base, quote, tick, step, minimum));
    CHECK_THROWS_AS(MarketRules(base, AssetPrecision(2), tick, step, minimum), std::invalid_argument);
    CHECK_THROWS_AS(MarketRules(AssetPrecision(2), quote, tick, step, minimum), std::invalid_argument);
    CHECK_THROWS_AS(MarketRules(base, quote, tick, zero, minimum), std::invalid_argument);
    CHECK_THROWS_AS(MarketRules(base, quote, tick, step, zero), std::invalid_argument);
    CHECK_THROWS_AS(MarketRules(base, quote, tick, step, Quantity::parse("0.0051")), std::invalid_argument);

    const MarketRules market(base, quote, tick, step, minimum);
    CHECK_NOTHROW(market.validate_order_quantity(minimum));
    CHECK_THROWS_AS(market.validate_order_quantity(step), std::invalid_argument);
    CHECK_THROWS_AS(market.validate_order_quantity(Quantity::parse("0.0051")), std::invalid_argument);
    CHECK_THROWS_AS(market.validate_price(Price::parse("0.011")), std::invalid_argument);
    CHECK_THROWS_AS(market.notional(tick, Quantity::parse("0.0009")), std::invalid_argument);
    CHECK(market.notional(tick, step) == Amount::parse("0.00001"));
    CHECK(market.notional(tick, zero) == Amount::parse("0"));
}

TEST_CASE("Market BUY floors to whole steps and respects both remaining quantities", "[domain][matching]") {
    const MarketRules market(AssetPrecision(8), AssetPrecision(6), Price::parse("0.01"),
                             Quantity::parse("0.001"), Quantity::parse("0.005"));
    const auto price = Price::parse("30000");
    const auto cap = Quantity::parse("0.01");
    const auto zero = Quantity::parse("0");
    const auto two_steps = Quantity::parse("0.002");
    const auto budget = Amount::parse("100");

    CHECK(market.affordable_quantity(budget, price, cap, cap) == Quantity::parse("0.003"));
    CHECK(market.affordable_quantity(budget, price, two_steps, cap) == two_steps);
    CHECK(market.affordable_quantity(budget, price, cap, two_steps) == two_steps);
    CHECK(market.affordable_quantity(budget, price, cap, zero) == zero);
    CHECK(market.affordable_quantity(Amount::parse("0"), price, cap, cap) == zero);
    CHECK(market.affordable_quantity(Amount::parse("29.999999"), price, cap, cap) == zero);
    CHECK(market.affordable_quantity(Amount::parse("30"), price, cap, cap) == Quantity::parse("0.001"));
    CHECK_THROWS_AS(market.affordable_quantity(Amount::parse("-1"), price, cap, cap), std::invalid_argument);
    CHECK_THROWS_AS(market.affordable_quantity(Amount::parse("1.0000001"), price, cap, cap),
                    std::invalid_argument);
    CHECK_THROWS_AS(market.affordable_quantity(budget, Price::parse("0.011"), cap, cap), std::invalid_argument);
    CHECK_THROWS_AS(market.affordable_quantity(budget, price, cap, Quantity::parse("0.0101")),
                    std::invalid_argument);
}

TEST_CASE("Cost is conserved across partial fills at one price", "[domain][matching]") {
    const MarketRules market(AssetPrecision(8), AssetPrecision(6), Price::parse("0.01"),
                             Quantity::parse("0.001"), Quantity::parse("0.01"));
    const auto price = Price::parse("187.43");
    const auto total = Quantity::parse("0.019");
    auto remaining = total;
    auto budget = market.notional(price, total);
    Decimal spent;

    for (const auto maker_volume : {"0.001", "0.004", "0.005", "0.009"}) {
        const auto maker = Quantity::parse(maker_volume);
        const auto fill = market.affordable_quantity(budget, price, remaining, maker);
        REQUIRE(fill == maker);
        const auto cost = market.notional(price, fill);
        spent = spent + cost.value();
        budget = Amount(budget.value() - cost.value());
        remaining = Quantity(remaining.value() - fill.value());
    }

    CHECK(spent == market.notional(price, total).value());
    CHECK(spent.to_string() == "3.56117");
    CHECK(remaining.value() == Decimal{});
    CHECK(budget.value() == Decimal{});
}

TEST_CASE("Market BUY recalculates affordability at each fill price", "[domain][matching]") {
    const MarketRules market(AssetPrecision(8), AssetPrecision(6), Price::parse("0.01"),
                             Quantity::parse("0.001"), Quantity::parse("0.001"));
    const std::array prices{Price::parse("30000"), Price::parse("31000"), Price::parse("40000")};
    const std::array maker_sizes{Quantity::parse("0.001"), Quantity::parse("0.003"), Quantity::parse("0.001")};
    const std::array expected_fills{Quantity::parse("0.001"), Quantity::parse("0.002"), Quantity::parse("0")};
    auto remaining = Quantity::parse("0.01");
    auto budget = Amount::parse("100");

    for (std::size_t i = 0; i < prices.size(); ++i) {
        const auto fill = market.affordable_quantity(budget, prices[i], remaining, maker_sizes[i]);
        REQUIRE(fill == expected_fills[i]);
        budget = Amount(budget.value() - market.notional(prices[i], fill).value());
        remaining = Quantity(remaining.value() - fill.value());
    }

    CHECK(budget == Amount::parse("8"));
    CHECK(remaining == Quantity::parse("0.007"));
}

TEST_CASE("Market calculations clamp and check range after wide arithmetic", "[domain][matching]") {
    const auto maximum = Decimal::parse("99999999999999999999.99999999999999999999");
    const MarketRules one_unit(AssetPrecision(0), AssetPrecision(20), Price::parse("0.00000000000000000001"),
                               Quantity::parse("1"), Quantity::parse("1"));
    const auto price = Price(maximum);
    CHECK(one_unit.notional(price, Quantity::parse("1")) == Amount(maximum));
    CHECK_THROWS_AS(one_unit.notional(price, Quantity::parse("2")), std::overflow_error);
    CHECK(one_unit.affordable_quantity(Amount(maximum), Price::parse("0.00000000000000000001"),
                                       Quantity::parse("1"), Quantity::parse("2")) == Quantity::parse("1"));
    CHECK(one_unit.affordable_quantity(Amount(maximum), price, Quantity::parse("2"),
                                       Quantity::parse("2")) == Quantity::parse("1"));
}
