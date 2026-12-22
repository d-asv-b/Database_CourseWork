#include "db/domain_sql.hpp"

#include <catch2/catch_test_macros.hpp>
#include <pqxx/params>

#include <array>
#include <chrono>
#include <optional>
#include <type_traits>

namespace {
    using namespace exchange::types;
    using namespace std::chrono;

    static_assert(!std::is_convertible_v<UserId, OrderId>);
    static_assert(!std::is_convertible_v<std::int64_t, UserId>);
    static_assert(!pqxx::has_null<UserId>());
    static_assert(pqxx::has_null<std::optional<Price>>());

    template<typename T>
    void checkSql(const T& value, std::string_view expected) {
        CAPTURE(expected);

        CHECK(pqxx::to_string(value) == expected);
        CHECK(pqxx::from_string<T>(expected) == value);
    }

    TEST_CASE("SQL preserves BIGINT and NUMERIC limits without floating point") {
        checkSql(OrderId{9223372036854775807LL}, "9223372036854775807");
        checkSql(UserId{15}, "15");
        checkSql(Price{Decimal::fromString("30000.25")}, "30000.25");
        checkSql(Quantity{Decimal::fromRaw(1)}, "0.00000000000000000001");
        checkSql(Decimal{0}, "0");

        const auto minimum = "-99999999999999999999.99999999999999999999";
        checkSql(Amount{Decimal::fromString(minimum)}, minimum);

        CHECK(pqxx::from_string<Price>("3.00000000000000000000") == Price{Decimal{3}});
    }

    TEST_CASE("SQL enum parameters use the same names as the database") {
        checkSql(UserStatus::Active, "ACTIVE");
        checkSql(MarketStatus::Inactive, "INACTIVE");
        checkSql(OrderSide::Buy, "BUY");
        checkSql(OrderType::Market, "MARKET");
        checkSql(OrderStatus::PartiallyFilled, "PARTIALLY_FILLED");
        checkSql(AccountType::System, "SYSTEM");
        checkSql(ReservationStatus::Consumed, "CONSUMED");
        checkSql(TransferDirection::Withdraw, "WITHDRAW");
        checkSql(TransferStatus::Pending, "PENDING");
        checkSql(LedgerTransactionType::Deposit, "DEPOSIT");
    }

    TEST_CASE("SQL parses ISO timestamptz with PostgreSQL offsets") {
        const Timestamp utc = sys_days{2024y/February/29} + 23h + 45min + 123456us;
        checkSql(utc, "2024-02-29T23:45:00.123456Z");

        CHECK(pqxx::from_string<Timestamp>("2024-03-01 02:45:00.123456+03") == utc);
        CHECK(pqxx::from_string<Timestamp>("2024-02-29 20:15:00.123456-03:30") == utc);
        CHECK(pqxx::from_string<Timestamp>("1970-01-01 00:00:05+00:00:05") == Timestamp{});
        CHECK(pqxx::from_string<Timestamp>("1969-12-31 23:59:59.9+00") == Timestamp{-100ms});

        CHECK_THROWS_AS(pqxx::from_string<Timestamp>("infinity"), pqxx::conversion_error);
        CHECK_THROWS_AS(pqxx::from_string<Timestamp>("2025-02-29 00:00:00+00"), pqxx::conversion_error);
    }

    TEST_CASE("SQL conversion rejects malformed and out-of-range values") {
        for (auto text : {"", "1.5", "42x", "9223372036854775808", "-9223372036854775809"}) {
            CHECK_THROWS_AS(pqxx::from_string<AccountId>(text), pqxx::conversion_error);
        }

        for (auto text : {"NaN", "Infinity", "1e3", "1.000000000000000000000", "100000000000000000000"}) {
            CHECK_THROWS_AS(pqxx::from_string<Amount>(text), pqxx::conversion_error);
        }

        CHECK_THROWS_AS(pqxx::from_string<OrderSide>("buy"), pqxx::conversion_error);
        CHECK_THROWS_AS(pqxx::to_string(static_cast<OrderType>(-1)), pqxx::conversion_error);

        std::array<char, 2> buffer{};

        CHECK_THROWS_AS(pqxx::to_buf(buffer, Price{Decimal{123}}), pqxx::conversion_overrun);
    }

    TEST_CASE("SQL distinguishes an absent price from zero") {
        const std::optional<Price> missing;
        const std::optional<Price> zero{Price{Decimal{0}}};

        CHECK(pqxx::is_null(missing));
        CHECK_FALSE(pqxx::is_null(zero));

        checkSql(zero, "0");
        const pqxx::params params{MarketId{1}, OrderSide::Sell, Timestamp{}, missing, zero};

        CHECK(params.size() == 5);
    }
}
