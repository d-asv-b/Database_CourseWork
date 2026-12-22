#pragma once

#include <string_view>

namespace exchange::types {
    #pragma region Domain enums
    enum class UserStatus {
        Active,
        Blocked
    };

    enum class MarketStatus {
        Active,
        Inactive
    };

    enum class OrderSide {
        Buy,
        Sell
    };

    enum class OrderType {
        Limit,
        Market
    };

    enum class OrderStatus {
        Open,
        PartiallyFilled,
        Filled,
        Canceled,
        Rejected
    };

    enum class AccountType {
        User,
        System
    };

    enum class ReservationStatus {
        Active,
        Consumed,
        Released
    };

    enum class TransferDirection {
        Deposit,
        Withdraw
    };

    enum class TransferStatus {
        Pending,
        Completed,
        Rejected
    };

    enum class LedgerTransactionType {
        Trade,
        Deposit,
        Withdraw
    };
    #pragma endregion Domain enums

    #pragma region String conversions
    [[nodiscard]] std::string_view toString(UserStatus value);
    [[nodiscard]] UserStatus parseUserStatus(std::string_view name);

    [[nodiscard]] std::string_view toString(MarketStatus value);
    [[nodiscard]] MarketStatus parseMarketStatus(std::string_view name);

    [[nodiscard]] std::string_view toString(OrderSide value);
    [[nodiscard]] OrderSide parseOrderSide(std::string_view name);

    [[nodiscard]] std::string_view toString(OrderType value);
    [[nodiscard]] OrderType parseOrderType(std::string_view name);

    [[nodiscard]] std::string_view toString(OrderStatus value);
    [[nodiscard]] OrderStatus parseOrderStatus(std::string_view name);

    [[nodiscard]] std::string_view toString(AccountType value);
    [[nodiscard]] AccountType parseAccountType(std::string_view name);

    [[nodiscard]] std::string_view toString(ReservationStatus value);
    [[nodiscard]] ReservationStatus parseReservationStatus(std::string_view name);

    [[nodiscard]] std::string_view toString(TransferDirection value);
    [[nodiscard]] TransferDirection parseTransferDirection(std::string_view name);

    [[nodiscard]] std::string_view toString(TransferStatus value);
    [[nodiscard]] TransferStatus parseTransferStatus(std::string_view name);

    [[nodiscard]] std::string_view toString(LedgerTransactionType value);
    [[nodiscard]] LedgerTransactionType parseLedgerTransactionType(std::string_view name);
    #pragma endregion String conversions
}
