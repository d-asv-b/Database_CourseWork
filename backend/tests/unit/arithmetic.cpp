#include "domain/arithmetic.hpp"

#include <catch2/catch_test_macros.hpp>

#include <stdexcept>
#include <string_view>

namespace {
    using namespace exchange::types;

    Price price(std::string_view text) {
        return Price{Decimal::fromString(text)};
    }

    Quantity quantity(std::string_view text) {
        return Quantity{Decimal::fromString(text)};
    }

    Amount amount(std::string_view text) {
        return Amount{Decimal::fromString(text)};
    }

    template<typename A, typename B>
    concept Addable = requires(A a, B b) { a + b; };

    static_assert(!Addable<Amount, Quantity>);
    static_assert(!Addable<Price, Amount>);
    static_assert(!Addable<Quantity, Price>);

    TEST_CASE("Asset units cover the full range of supported precisions") {
        CHECK(assetUnit(0) == Decimal{1});
        CHECK(assetUnit(6) == Decimal::fromString("0.000001"));
        CHECK(assetUnit(20) == Decimal::fromRaw(1));

        CHECK_THROWS_AS(assetUnit(-1), std::invalid_argument);
        CHECK_THROWS_AS(assetUnit(21), std::invalid_argument);
    }

    TEST_CASE("Market configuration preserves both asset precisions") {
        const auto tick = price("0.01");
        const auto step = quantity("0.001");
        const auto minimum = quantity("0.005");

        CHECK_NOTHROW(MarketRules(tick, step, minimum, 3, 5));

        CHECK_THROWS_AS(MarketRules(tick, step, minimum, 2, 6), std::invalid_argument);
        CHECK_THROWS_AS(MarketRules(tick, step, minimum, 8, 2), std::invalid_argument);
        CHECK_THROWS_AS(MarketRules(price("0"), step, minimum, 8, 6), std::invalid_argument);
        CHECK_THROWS_AS(MarketRules(tick, quantity("-1"), minimum, 8, 6), std::invalid_argument);
        CHECK_THROWS_AS(MarketRules(tick, step, quantity("0"), 8, 6), std::invalid_argument);
        CHECK_THROWS_AS(MarketRules(tick, step, quantity("0.0015"), 8, 6), std::invalid_argument);
    }

    TEST_CASE("Order inputs are validated without rounding") {
        const MarketRules rules{price("0.05"), quantity("0.002"), quantity("0.01"), 8, 6};

        CHECK_NOTHROW(rules.validatePrice(price("10.15")));
        CHECK_NOTHROW(rules.validateOrderQuantity(quantity("0.01")));
        CHECK_NOTHROW(rules.validateBudget(amount("0.000001")));

        CHECK_THROWS_AS(rules.validatePrice(price("0")), std::invalid_argument);
        CHECK_THROWS_AS(rules.validatePrice(price("10.12")), std::invalid_argument);
        CHECK_THROWS_AS(rules.validateOrderQuantity(quantity("0.008")), std::invalid_argument);
        CHECK_THROWS_AS(rules.validateOrderQuantity(quantity("0.011")), std::invalid_argument);
        CHECK_THROWS_AS(rules.validateBudget(amount("0")), std::invalid_argument);
        CHECK_THROWS_AS(rules.validateBudget(amount("0.0000001")), std::invalid_argument);
    }

    TEST_CASE("Notional is exact for a series of partial fills") {
        const auto p = price("30000.01");
        const auto step = quantity("0.001");

        auto total = amount("0");

        for (int i = 0; i < 100; ++i) {
            total += notional(p, step);
        }

        CHECK(total == amount("3000.001"));
        CHECK(total == notional(p, quantity("0.1")));
        CHECK(notional(p, quantity("0")) == amount("0"));

        CHECK_THROWS_AS(notional(p, quantity("-1")), std::invalid_argument);
        CHECK_THROWS_AS(notional(price("0"), step), std::invalid_argument);
        CHECK_THROWS_AS(notional(Price{assetUnit(20)}, step), std::domain_error);
        CHECK_THROWS_AS(notional(price("99999999999999999999"), quantity("2")), std::overflow_error);
    }

    TEST_CASE("Affordability rounds down once to the last whole step") {
        const auto p = price("30000");
        const auto step = quantity("0.001");
        const auto affordable = affordableQuantity(amount("100"), p, step);

        CHECK(affordable == quantity("0.003"));
        CHECK(notional(p, affordable) == amount("90"));
        CHECK(notional(p, affordable + step) > amount("100"));
        CHECK(affordableQuantity(amount("30"), p, step) == step);
        CHECK(affordableQuantity(amount("29.99999999999999999999"), p, step) == quantity("0"));

        CHECK_THROWS_AS(affordableQuantity(amount("-1"), p, step), std::invalid_argument);
        CHECK_THROWS_AS(affordableQuantity(amount("1"), price("0"), step), std::invalid_argument);
        CHECK_THROWS_AS(affordableQuantity(amount("1"), p, quantity("0")), std::invalid_argument);
    }

    TEST_CASE("Market buys use the remaining budget at each price level") {
        const MarketRules rules{price("0.01"), quantity("0.001"), quantity("0.005"), 8, 6};
        auto budget = amount("100");
        auto remaining = quantity("0.005");
        const auto first = rules.marketBuyQuantity(budget, price("30000"), remaining, quantity("0.002"));
        CHECK(first == quantity("0.002"));

        budget -= notional(price("30000"), first);
        remaining -= first;
        const auto second = rules.marketBuyQuantity(budget, price("35000"), remaining, quantity("1"));
        CHECK(second == quantity("0.001"));

        budget -= notional(price("35000"), second);
        remaining -= second;

        CHECK(budget == amount("5"));
        CHECK(rules.marketBuyQuantity(budget, price("35000"), remaining, quantity("1")) == quantity("0"));
        CHECK(rules.marketBuyQuantity(amount("0"), price("1"), remaining, remaining) == quantity("0"));
        CHECK(rules.marketBuyQuantity(budget, price("1"), remaining, quantity("1")) == remaining);

        CHECK_THROWS_AS(
            rules.marketBuyQuantity(budget, price("1"), remaining, quantity("0.0001")),
            std::invalid_argument
        );
    }

    TEST_CASE("Market buys cap wide intermediate results before converting to Decimal") {
        const Price tick{assetUnit(20)};
        const auto step = quantity("1");
        const MarketRules rules{tick, step, step, 0, 20};
        const auto budget = amount("99999999999999999999.99999999999999999999");

        CHECK_THROWS_AS(affordableQuantity(budget, tick, step), std::overflow_error);

        CHECK(rules.marketBuyQuantity(budget, tick, step, quantity("2")) == step);
        CHECK(notional(tick, step) == Amount{assetUnit(20)});
    }
}
