#include "db/domain_sql.hpp"
#include "test_database.hpp"

#include <catch2/catch_test_macros.hpp>
#include <pqxx/connection>
#include <pqxx/transaction>

#include <chrono>
#include <optional>

namespace {
    using namespace exchange::types;

    TEST_CASE("PostgreSQL roundtrip through params and field::as", "[integration]") {
        exchange::tests::requireTestDatabase();
        pqxx::connection connection{"connect_timeout=5"};
        pqxx::work transaction{connection};
        transaction.exec("SET LOCAL DateStyle TO ISO");
        transaction.exec("SET LOCAL TIME ZONE 'Asia/Kathmandu'");

        const OrderId id{9007199254740993LL};
        const Price price{Decimal::fromString("99999999999999999999.99999999999999999999")};
        const Timestamp created{std::chrono::microseconds{123456}};
        const std::optional<Price> missing;
        const auto result = transaction.exec(
            "SELECT $1::bigint AS id, $2::numeric(40, 20) AS price, $3::varchar AS side, "
            "$4::timestamptz AS created, $5::numeric(40, 20) AS missing",
            pqxx::params{id, price, OrderSide::Buy, created, missing}
        );

        const auto row = result.at(0);

        CHECK(row["id"].as<OrderId>() == id);
        CHECK(row["price"].as<Price>() == price);
        CHECK(row["side"].as<OrderSide>() == OrderSide::Buy);
        CHECK(row["created"].as<Timestamp>() == created);

        CHECK_FALSE(row["missing"].as<std::optional<Price>>().has_value());

        CHECK_THROWS_AS(row["missing"].as<Price>(), pqxx::conversion_error);
    }
}
