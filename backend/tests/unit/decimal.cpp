#include "domain/decimal.hpp"

#include <catch2/catch_test_macros.hpp>

#include <limits>
#include <stdexcept>
#include <type_traits>

namespace {
    using exchange::types::Decimal;

    static_assert(!std::is_constructible_v<Decimal, double>);

    TEST_CASE("Decimal preserves all digits and formats canonical strings") {
        CHECK(Decimal{}.toString() == "0");
        CHECK(Decimal::fromString("-0.00").toString() == "0");
        CHECK(Decimal::fromString("-00012.0300").toString() == "-12.03");
        CHECK(Decimal::fromString("0.00000000000000000001").raw() == 1);
        CHECK(Decimal{1}.raw().str() == "100000000000000000000");
        CHECK(Decimal{std::numeric_limits<std::int64_t>::min()}.toString() == "-9223372036854775808");

        for (auto text : {"100", "0.01", "-0.00000000000000000001",
                          "99999999999999999999.99999999999999999999"}) {
            const auto value = Decimal::fromString(text);
            CHECK(value.toString() == text);
            CHECK(Decimal::fromString(value.toString()) == value);
        }
    }

    TEST_CASE("Decimal rejects malformed input and excess scale") {
        for (auto text : {"", "-", ".", ".1", "1.", "+1", "--1", "1.2.3", "12x", " 1", "1 ",
                          "NaN", "Infinity", "-Infinity", "1e10", "1.000000000000000000000"}) {
            CAPTURE(text);
            CHECK_THROWS_AS(Decimal::fromString(text), std::invalid_argument);
        }
    }

    TEST_CASE("Decimal checks both bounds of NUMERIC(40,20)") {
        const auto max = Decimal::fromString("99999999999999999999.99999999999999999999");
        const auto unit = Decimal::fromRaw(1);

        CHECK_THROWS_AS(Decimal::fromString("100000000000000000000"), std::overflow_error);
        CHECK_THROWS_AS(Decimal::fromRaw(-max.raw() - 1), std::overflow_error);
        CHECK_THROWS_AS(-max - unit, std::overflow_error);
        CHECK_THROWS_AS(max * Decimal{2}, std::overflow_error);
        CHECK_THROWS_AS(max / unit, std::overflow_error);

        auto value = max;
        CHECK_THROWS_AS(value += unit, std::overflow_error);

        CHECK(value == max);
        CHECK(max * Decimal{1} == max);
        CHECK(max / max == Decimal{1});
    }

    TEST_CASE("Decimal compares signed values and validates steps") {
        const auto step = Decimal::fromString("0.001");

        CHECK(step.isPositive());
        CHECK((-step).isNegative());
        CHECK((step - step).isZero());
        CHECK(-step < Decimal{});
        CHECK(step > -step);
        CHECK(Decimal{}.isMultipleOf(step));
        CHECK(Decimal::fromString("-0.005").isMultipleOf(step));

        CHECK_FALSE(Decimal::fromString("0.0055").isMultipleOf(step));

        CHECK_THROWS_AS(step.isMultipleOf(Decimal{}), std::invalid_argument);
        CHECK_THROWS_AS(step.isMultipleOf(-step), std::invalid_argument);
    }

    TEST_CASE("Decimal arithmetic never silently rounds") {
        CHECK(Decimal::fromString("0.1") + Decimal::fromString("0.2") == Decimal::fromString("0.3"));
        CHECK(Decimal{-1} / Decimal{8} == Decimal::fromString("-0.125"));

        auto value = Decimal::fromRaw(1);

        CHECK_THROWS_AS(value *= value, std::domain_error);
        CHECK_THROWS_AS(value /= Decimal{3}, std::domain_error);
        CHECK_THROWS_AS(value /= Decimal{}, std::domain_error);

        CHECK(value.raw() == 1);
    }

    TEST_CASE("Partial fills preserve the full cost at a fixed price") {
        const auto price = Decimal::fromString("30000.01");
        const auto step = Decimal::fromString("0.001");

        Decimal total;
        for (int i = 0; i < 100; ++i) {
            total += price * step;
        }

        CHECK(total == price * Decimal::fromString("0.1"));
        CHECK(total.toString() == "3000.001");
    }
}
