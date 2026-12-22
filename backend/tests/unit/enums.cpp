#include "domain/enums.hpp"

#include <catch2/catch_test_macros.hpp>

#include <stdexcept>

namespace {
    using namespace exchange::types;

    template<typename Enum>
    void checkConversion(Enum value, std::string_view name, Enum (*parse)(std::string_view)) {
        CAPTURE(name);
        CHECK(toString(value) == name);
        CHECK(parse(name) == value);
    }

    TEST_CASE("UserStatus uses canonical domain names") {
        checkConversion(UserStatus::Active, "ACTIVE", parseUserStatus);
        checkConversion(UserStatus::Blocked, "BLOCKED", parseUserStatus);

        CHECK_THROWS_AS(parseUserStatus("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<UserStatus>(-1)), std::invalid_argument);
    }

    TEST_CASE("MarketStatus uses canonical domain names") {
        checkConversion(MarketStatus::Active, "ACTIVE", parseMarketStatus);
        checkConversion(MarketStatus::Inactive, "INACTIVE", parseMarketStatus);

        CHECK_THROWS_AS(parseMarketStatus("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<MarketStatus>(-1)), std::invalid_argument);
    }

    TEST_CASE("OrderSide uses canonical domain names") {
        checkConversion(OrderSide::Buy, "BUY", parseOrderSide);
        checkConversion(OrderSide::Sell, "SELL", parseOrderSide);

        CHECK_THROWS_AS(parseOrderSide("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<OrderSide>(-1)), std::invalid_argument);
    }

    TEST_CASE("OrderType uses canonical domain names") {
        checkConversion(OrderType::Limit, "LIMIT", parseOrderType);
        checkConversion(OrderType::Market, "MARKET", parseOrderType);

        CHECK_THROWS_AS(parseOrderType("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<OrderType>(-1)), std::invalid_argument);
    }

    TEST_CASE("OrderStatus uses canonical domain names") {
        checkConversion(OrderStatus::Open, "OPEN", parseOrderStatus);
        checkConversion(OrderStatus::PartiallyFilled, "PARTIALLY_FILLED", parseOrderStatus);
        checkConversion(OrderStatus::Filled, "FILLED", parseOrderStatus);
        checkConversion(OrderStatus::Canceled, "CANCELED", parseOrderStatus);
        checkConversion(OrderStatus::Rejected, "REJECTED", parseOrderStatus);

        CHECK_THROWS_AS(parseOrderStatus("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<OrderStatus>(-1)), std::invalid_argument);
    }

    TEST_CASE("AccountType uses canonical domain names") {
        checkConversion(AccountType::User, "USER", parseAccountType);
        checkConversion(AccountType::System, "SYSTEM", parseAccountType);

        CHECK_THROWS_AS(parseAccountType("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<AccountType>(-1)), std::invalid_argument);
    }

    TEST_CASE("ReservationStatus uses canonical domain names") {
        checkConversion(ReservationStatus::Active, "ACTIVE", parseReservationStatus);
        checkConversion(ReservationStatus::Consumed, "CONSUMED", parseReservationStatus);
        checkConversion(ReservationStatus::Released, "RELEASED", parseReservationStatus);

        CHECK_THROWS_AS(parseReservationStatus("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<ReservationStatus>(-1)), std::invalid_argument);
    }

    TEST_CASE("TransferDirection uses canonical domain names") {
        checkConversion(TransferDirection::Deposit, "DEPOSIT", parseTransferDirection);
        checkConversion(TransferDirection::Withdraw, "WITHDRAW", parseTransferDirection);

        CHECK_THROWS_AS(parseTransferDirection("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<TransferDirection>(-1)), std::invalid_argument);
    }

    TEST_CASE("TransferStatus uses canonical domain names") {
        checkConversion(TransferStatus::Pending, "PENDING", parseTransferStatus);
        checkConversion(TransferStatus::Completed, "COMPLETED", parseTransferStatus);
        checkConversion(TransferStatus::Rejected, "REJECTED", parseTransferStatus);

        CHECK_THROWS_AS(parseTransferStatus("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<TransferStatus>(-1)), std::invalid_argument);
    }

    TEST_CASE("LedgerTransactionType uses canonical domain names") {
        checkConversion(LedgerTransactionType::Trade, "TRADE", parseLedgerTransactionType);
        checkConversion(LedgerTransactionType::Deposit, "DEPOSIT", parseLedgerTransactionType);
        checkConversion(LedgerTransactionType::Withdraw, "WITHDRAW", parseLedgerTransactionType);

        CHECK_THROWS_AS(parseLedgerTransactionType("UNKNOWN"), std::invalid_argument);
        CHECK_THROWS_AS(toString(static_cast<LedgerTransactionType>(-1)), std::invalid_argument);
    }

    TEST_CASE("Enum parsing rejects noncanonical names and values from other domains") {
        for (auto name : {"", "buy", "Buy", " BUY", "BUY ", "LIMIT"}) {
            CAPTURE(name);
            CHECK_THROWS_AS(parseOrderSide(name), std::invalid_argument);
        }
        CHECK_THROWS_AS(parseOrderStatus("PARTIALLYFILLED"), std::invalid_argument);
        CHECK_THROWS_AS(parseMarketStatus("BLOCKED"), std::invalid_argument);
    }
}
