#include "api/domain_values.hpp"
#include "db/domain_values.hpp"

#include <catch2/catch_test_macros.hpp>
#include <json/reader.h>
#include <json/writer.h>

#include <sstream>

using exchange::database::from_sql;
using exchange::database::to_sql;
using exchange::server::from_json;
using exchange::server::to_json;
using namespace exchange::domain;

TEST_CASE("SQL text and JSON strings round-trip domain numbers exactly", "[domain][wire]") {
    const auto amount = from_sql<Amount>("-9007199254740993.12345678901234567890", AssetPrecision(20));
    const auto json = to_json(amount, AssetPrecision(20));
    REQUIRE(json.isString());
    const Json::StreamWriterBuilder writer;
    std::istringstream input(Json::writeString(writer, json));
    const Json::CharReaderBuilder reader;
    Json::Value parsed;
    std::string errors;
    REQUIRE(Json::parseFromStream(reader, input, &parsed, &errors));
    CHECK(from_json<Amount>(parsed, AssetPrecision(20)) == amount);
    CHECK(to_sql(amount, AssetPrecision(20)) == "-9007199254740993.1234567890123456789");
    CHECK(from_sql<Amount>(to_sql(amount)) == amount);

    const auto price = from_sql<Price>("0.00000000000000000001");
    CHECK(from_json<Price>(to_json(price)) == price);
    CHECK(to_sql(price) == "0.00000000000000000001");
    const auto quantity = from_json<Quantity>("12.5400", AssetPrecision(2));
    CHECK(from_sql<Quantity>(to_sql(quantity), AssetPrecision(2)) == quantity);

    const auto id = from_sql<OrderId>("9223372036854775807");
    CHECK(to_json(id).asString() == "9223372036854775807");
    CHECK(from_json<OrderId>(to_json(id)) == id);
    CHECK(to_sql(id) == "9223372036854775807");
}

TEST_CASE("Wire inputs are checked before a SQL cast can round them", "[domain][wire]") {
    for (const auto text : {"0.000000000000000000000", "1.000000000000000000001",
                            "NaN", "Infinity", "-Infinity", "12e-1"}) {
        CAPTURE(text);
        CHECK_THROWS_AS(from_sql<Decimal>(text), std::invalid_argument);
        CHECK_THROWS_AS(from_json<Decimal>(Json::Value(text)), std::invalid_argument);
    }
    CHECK_THROWS_AS(from_sql<Amount>("100000000000000000000"), std::overflow_error);
    CHECK_THROWS_AS(from_json<Amount>("100000000000000000000"), std::overflow_error);
    CHECK_THROWS_AS(from_json<OrderId>("9223372036854775808"), std::overflow_error);
    CHECK_THROWS_AS(from_json<Price>("0"), std::invalid_argument);
    CHECK_THROWS_AS(from_sql<Quantity>("-0"), std::invalid_argument);
    CHECK_THROWS_AS(from_json<Quantity>("-0.000"), std::invalid_argument);

    const AssetPrecision cents{2};
    const auto subcent = Amount::parse("1.001");
    CHECK_THROWS_AS(from_sql<Amount>("1.001", cents), std::invalid_argument);
    CHECK_THROWS_AS(from_json<Amount>("1.001", cents), std::invalid_argument);
    CHECK_THROWS_AS(to_sql(subcent, cents), std::invalid_argument);
    CHECK_THROWS_AS(to_json(subcent, cents), std::invalid_argument);
}

TEST_CASE("JSON boundary rejects non-string values and embedded NULs", "[domain][wire]") {
    const Json::Value values[]{Json::Value(), Json::Value(1), Json::Value(1.5),
                               Json::Value(true), Json::Value(Json::arrayValue), Json::Value(Json::objectValue)};
    for (const auto& value : values) {
        CHECK_THROWS_AS(from_json<Decimal>(value), std::invalid_argument);
        CHECK_THROWS_AS(from_json<OrderId>(value), std::invalid_argument);
        CHECK_THROWS_AS(from_json<OrderSide>(value), std::invalid_argument);
    }
    const Json::Value embedded_nul(std::string("1\0garbage", 9));
    CHECK_THROWS_AS(from_json<Decimal>(embedded_nul), std::invalid_argument);
    CHECK_THROWS_AS(from_json<OrderId>(embedded_nul), std::invalid_argument);
}

TEST_CASE("Domain enums use the same names in SQL and JSON", "[domain][wire]") {
    const auto check = []<typename Enum>(Enum value, const char* text) {
        CAPTURE(text);
        CHECK(to_sql(value) == text);
        CHECK(to_json(value).asString() == text);
        CHECK(from_sql<Enum>(text) == value);
        CHECK(from_json<Enum>(Json::Value(text)) == value);
    };

    check(UserStatus::BLOCKED, "BLOCKED");
    check(MarketStatus::INACTIVE, "INACTIVE");
    check(OrderSide::SELL, "SELL");
    check(OrderType::MARKET, "MARKET");
    check(OrderStatus::PARTIALLY_FILLED, "PARTIALLY_FILLED");
    check(AccountType::SYSTEM, "SYSTEM");
    check(ReservationStatus::RELEASED, "RELEASED");
    check(FundTransferType::DEPOSIT, "DEPOSIT");
    check(FundTransferStatus::COMPLETED, "COMPLETED");
    check(LedgerTransactionType::WITHDRAW, "WITHDRAW");

    CHECK_THROWS_AS(from_sql<OrderSide>("buy"), std::invalid_argument);
    CHECK_THROWS_AS(from_json<OrderStatus>("UNKNOWN"), std::invalid_argument);
    CHECK_THROWS_AS(to_sql(static_cast<OrderSide>(99)), std::invalid_argument);
}
