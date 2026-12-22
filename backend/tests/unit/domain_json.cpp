#include "api/domain_json.hpp"
#include "db/domain_sql.hpp"

#include <catch2/catch_test_macros.hpp>
#include <json/reader.h>

#include <chrono>
#include <limits>
#include <optional>
#include <sstream>
#include <stdexcept>

namespace {
    using namespace exchange::types;
    using exchange::server::fromJson;
    using exchange::server::toJson;

    template<typename T>
    Json::Value roundtrip(const Json::Value& field) {
        const auto value = fromJson<T>(field);
        const auto text = pqxx::to_string(value);
        return toJson(pqxx::from_string<T>(text));
    }

    TEST_CASE("A JSON order preserves IDs and decimals through the SQL text format") {
        std::istringstream request{R"({
            "market_id": "9007199254740993",
            "price": "99999999999999999999.99999999999999999999",
            "quantity": "0.00000000000000000001",
            "side": "BUY",
            "status": "PARTIALLY_FILLED"
        })"};
        Json::Value input;
        request >> input;

        Json::Value output;
        output["market_id"] = roundtrip<MarketId>(input["market_id"]);
        output["price"] = roundtrip<Price>(input["price"]);
        output["quantity"] = roundtrip<Quantity>(input["quantity"]);
        output["side"] = roundtrip<OrderSide>(input["side"]);
        output["status"] = roundtrip<OrderStatus>(input["status"]);
        CHECK(output == input);
        CHECK(toJson(fromJson<Amount>("-123.4500")).asString() == "-123.45");
        CHECK(toJson(std::numeric_limits<std::int64_t>::min()).asString() == "-9223372036854775808");
    }

    TEST_CASE("JSON rejects implicit conversions and invalid domain strings") {
        for (const auto& value : {Json::Value{}, Json::Value{1}, Json::Value{3.25}, Json::Value{true},
                                  Json::Value{Json::arrayValue}, Json::Value{Json::objectValue}}) {
            CHECK_THROWS_AS(fromJson<OrderId>(value), std::invalid_argument);
            CHECK_THROWS_AS(fromJson<Price>(value), std::invalid_argument);
            CHECK_THROWS_AS(fromJson<OrderType>(value), std::invalid_argument);
            CHECK_THROWS_AS(fromJson<std::string>(value), std::invalid_argument);
        }

        for (auto text : {"", " 1", "2x", "0.1", "9223372036854775808"}) {
            CHECK_THROWS_AS(fromJson<SessionId>(text), std::invalid_argument);
        }
        for (auto text : {"NaN", "-Infinity", "1e10", "0.000000000000000000001"}) {
            CHECK_THROWS_AS(fromJson<Decimal>(text), std::invalid_argument);
        }
        CHECK_THROWS_AS(fromJson<Price>("100000000000000000000"), std::overflow_error);
        CHECK_THROWS_AS(fromJson<OrderSide>("buy"), std::invalid_argument);
    }

    TEST_CASE("JSON primitives preserve their types and integer bounds") {
        CHECK(toJson(std::int16_t{5}).type() == Json::intValue);
        CHECK(toJson(std::int32_t{-1}).type() == Json::intValue);
        CHECK(fromJson<std::int16_t>(-32768) == -32768);
        CHECK(fromJson<std::int32_t>(Json::UInt{2147483647}) == 2147483647);
        CHECK_THROWS_AS(fromJson<std::int16_t>(32768), std::invalid_argument);
        CHECK_THROWS_AS(fromJson<std::int32_t>(Json::UInt{2147483648U}), std::invalid_argument);
        CHECK_THROWS_AS(fromJson<std::int32_t>(1.0), std::invalid_argument);
        CHECK_THROWS_AS(fromJson<std::int32_t>("1"), std::invalid_argument);
        CHECK_THROWS_AS(fromJson<bool>(1), std::invalid_argument);
        CHECK(fromJson<bool>(toJson(true)));
        CHECK(fromJson<std::string>(toJson(std::string{"BTC"})) == "BTC");
    }

    TEST_CASE("Optional JSON values preserve null and validate present values") {
        using OptionalPrice = std::optional<Price>;
        CHECK(toJson(OptionalPrice{}).isNull());
        CHECK_FALSE(fromJson<OptionalPrice>(Json::Value{}).has_value());
        CHECK(fromJson<OptionalPrice>("0") == Price{Decimal{0}});
        CHECK(toJson(OptionalPrice{Price{Decimal{12}}}).asString() == "12");
        CHECK_THROWS_AS(fromJson<OptionalPrice>(false), std::invalid_argument);
        CHECK_THROWS_AS(fromJson<OptionalPrice>("null"), std::invalid_argument);
    }

    TEST_CASE("JSON timestamps preserve microseconds and normalize offsets to UTC") {
        using namespace std::chrono;
        const Timestamp utc = sys_days{2026y/December/22} + 15h + 30min + 123456us;
        CHECK(toJson(utc).asString() == "2026-12-22T15:30:00.123456Z");
        CHECK(fromJson<Timestamp>(toJson(utc)) == utc);
        CHECK(fromJson<Timestamp>("2026-12-22T18:30:00.123456+03:00") == utc);
        CHECK(fromJson<Timestamp>("1969-12-31T23:00:00-01:00") == Timestamp{});
        CHECK(fromJson<Timestamp>("1970-01-01T00:00:00.001Z") == Timestamp{1ms});
        CHECK(toJson(Timestamp{-1us}).asString() == "1969-12-31T23:59:59.999999Z");

        for (auto text : {"", "2023-02-29T00:00:00Z", "2024-03-01 00:00:00+03", "2026-01-01T00:00:00",
                          "2026-01-01T24:00:00Z", "2026-01-01T00:00:00.1234567Z", "2026-01-01T00:00:00.Z",
                          "2026-01-01T00:00:00+24:00", "2026-01-01T00:00:00Zx", "0001-01-01T00:00:00+01:00"}) {
            CAPTURE(text);
            CHECK_THROWS_AS(fromJson<Timestamp>(text), std::invalid_argument);
        }
    }
}
