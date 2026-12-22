#include "domain/types.hpp"

#include <catch2/catch_test_macros.hpp>

#include <limits>
#include <type_traits>

using namespace exchange::domain;

TEST_CASE("Decimal parses and formats exactly at scale 20", "[domain]") {
    const auto value = Decimal::parse("00008.90000000000000000001");
    CHECK(value.to_string() == "8.90000000000000000001");
    CHECK(Decimal::parse(value.to_string()) == value);
    CHECK(Decimal::parse("-0000.000").to_string() == "0");
    CHECK(Decimal::parse("-0.00000000000000000001").raw() == -1);
    CHECK(Decimal::parse("1.2300").to_string() == "1.23");
    CHECK(Decimal::parse("0123").to_string() == "123");
    CHECK(Decimal::parse("9007199254740993.00000000000000000001").to_string()
        == "9007199254740993.00000000000000000001");
}

TEST_CASE("Decimal rejects malformed text and excess scale", "[domain]") {
    for (const auto text : {"", "-", "+1", ".1", "1.", "1.2.3", "1e-2",
                            " 1", "1 ", "1,2", "NaN", "Infinity", "-Infinity",
                            "0.000000000000000000000", "1.000000000000000000001"}) {
        CAPTURE(text);
        CHECK_THROWS_AS(Decimal::parse(text), std::invalid_argument);
    }
    CHECK_THROWS_AS(Decimal::parse(std::string_view("1\0", 2)), std::invalid_argument);
}

TEST_CASE("Decimal enforces both ends of NUMERIC(40,20)", "[domain]") {
    const auto max = Decimal::parse("99999999999999999999.99999999999999999999");
    const auto min = Decimal::parse("-99999999999999999999.99999999999999999999");
    const auto unit = Decimal::parse("0.00000000000000000001");
    CHECK(max.to_string() == "99999999999999999999.99999999999999999999");
    CHECK(min.to_string() == "-99999999999999999999.99999999999999999999");
    CHECK(max > min);
    CHECK(max + min == Decimal{});
    CHECK(max - unit < max);
    CHECK_THROWS_AS(Decimal::parse("100000000000000000000"), std::overflow_error);
    CHECK_THROWS_AS(Decimal::parse("-100000000000000000000"), std::overflow_error);
    CHECK_THROWS_AS(max + unit, std::overflow_error);
    CHECK_THROWS_AS(min - unit, std::overflow_error);
    CHECK_THROWS_AS(Decimal::from_raw(max.raw() + 1), std::overflow_error);
}

TEST_CASE("Decimal multiplies and divides with wide intermediates", "[domain]") {
    const auto max = Decimal::parse("99999999999999999999.99999999999999999999");
    const auto one = Decimal::parse("1");
    const auto two = Decimal::parse("2");
    const auto unit = Decimal::from_raw(1);
    CHECK(max.multiply_exact(one) == max);
    CHECK(max.divide_exact(max) == one);
    CHECK(max.divide_exact(one) == max);
    CHECK(Decimal::parse("-1.25").multiply_exact(two) == Decimal::parse("-2.5"));
    CHECK(Decimal::parse("1.25").divide_exact(Decimal::parse("-2")) == Decimal::parse("-0.625"));
    CHECK_THROWS_AS(max.multiply_exact(two), std::overflow_error);
    CHECK_THROWS_AS(one.divide_exact(unit), std::overflow_error);
    CHECK_THROWS_AS(unit.multiply_exact(unit), std::domain_error);
    CHECK_THROWS_AS(unit.divide_exact(two), std::domain_error);
    CHECK_THROWS_AS(one.divide_exact(Decimal{}), std::domain_error);
}

TEST_CASE("Strong domain types enforce their own ranges", "[domain]") {
    static_assert(!std::is_convertible_v<std::int64_t, OrderId>);
    static_assert(!std::is_constructible_v<OrderId, AccountId>);
    static_assert(!std::is_convertible_v<Decimal, Price>);
    static_assert(!std::is_constructible_v<Quantity, Price>);
    static_assert(!std::is_constructible_v<Amount, Quantity>);

    CHECK(OrderId::parse("9223372036854775807").value() == std::numeric_limits<std::int64_t>::max());
    CHECK(OrderId::parse("-9223372036854775808").value() == std::numeric_limits<std::int64_t>::min());
    CHECK_THROWS_AS(OrderId::parse("9223372036854775808"), std::overflow_error);
    CHECK_THROWS_AS(OrderId::parse("-9223372036854775809"), std::overflow_error);
    for (const auto text : {"", "+1", "1.0", "1e2", " 1", "12x"}) {
        CAPTURE(text);
        CHECK_THROWS_AS(OrderId::parse(text), std::invalid_argument);
    }

    CHECK_THROWS_AS(Price::parse("-1"), std::invalid_argument);
    CHECK_THROWS_AS(Price::parse("0"), std::invalid_argument);
    CHECK_THROWS_AS(Quantity::parse("-0.01"), std::invalid_argument);
    CHECK(Quantity::parse("0").value() == Decimal{});
    CHECK(Amount::parse("-0.01").value() == Decimal::parse("-0.01"));
}

TEST_CASE("Asset precision validates the unit without rounding", "[domain]") {
    CHECK(AssetPrecision(0).unit_raw() == Decimal::scale());
    CHECK(AssetPrecision(20).unit_raw() == 1);
    CHECK_THROWS_AS(AssetPrecision(-1), std::invalid_argument);
    CHECK_THROWS_AS(AssetPrecision(21), std::invalid_argument);
    const AssetPrecision cents{2};
    CHECK_NOTHROW(cents.validate(Decimal::parse("-12.340000")));
    CHECK_THROWS_AS(cents.validate(Decimal::parse("12.341")), std::invalid_argument);
}
