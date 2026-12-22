#include "enums.hpp"

#include <cstddef>
#include <stdexcept>

namespace exchange::types {
    namespace {
        template<typename Enum>
        struct Entry {
            Enum value;
            std::string_view name;
        };

        template<typename Enum, std::size_t N>
        std::string_view format(Enum value, const Entry<Enum> (&entries)[N]) {
            for (const auto& entry : entries) {
                if (entry.value == value) {
                    return entry.name;
                }
            }
            throw std::invalid_argument("Unknown enum value");
        }

        template<typename Enum, std::size_t N>
        Enum parse(std::string_view name, const Entry<Enum> (&entries)[N]) {
            for (const auto& entry : entries) {
                if (entry.name == name) {
                    return entry.value;
                }
            }
            throw std::invalid_argument("Unknown enum name");
        }

        #pragma region Enum names
        constexpr Entry<UserStatus> userStatusNames[] = {
            {UserStatus::Active, "ACTIVE"},
            {UserStatus::Blocked, "BLOCKED"},
        };

        constexpr Entry<MarketStatus> marketStatusNames[] = {
            {MarketStatus::Active, "ACTIVE"},
            {MarketStatus::Inactive, "INACTIVE"},
        };

        constexpr Entry<OrderSide> orderSideNames[] = {
            {OrderSide::Buy, "BUY"},
            {OrderSide::Sell, "SELL"},
        };

        constexpr Entry<OrderType> orderTypeNames[] = {
            {OrderType::Limit, "LIMIT"},
            {OrderType::Market, "MARKET"},
        };

        constexpr Entry<OrderStatus> orderStatusNames[] = {
            {OrderStatus::Open, "OPEN"},
            {OrderStatus::PartiallyFilled, "PARTIALLY_FILLED"},
            {OrderStatus::Filled, "FILLED"},
            {OrderStatus::Canceled, "CANCELED"},
            {OrderStatus::Rejected, "REJECTED"},
        };

        constexpr Entry<AccountType> accountTypeNames[] = {
            {AccountType::User, "USER"},
            {AccountType::System, "SYSTEM"},
        };

        constexpr Entry<ReservationStatus> reservationStatusNames[] = {
            {ReservationStatus::Active, "ACTIVE"},
            {ReservationStatus::Consumed, "CONSUMED"},
            {ReservationStatus::Released, "RELEASED"},
        };

        constexpr Entry<TransferDirection> transferDirectionNames[] = {
            {TransferDirection::Deposit, "DEPOSIT"},
            {TransferDirection::Withdraw, "WITHDRAW"},
        };

        constexpr Entry<TransferStatus> transferStatusNames[] = {
            {TransferStatus::Pending, "PENDING"},
            {TransferStatus::Completed, "COMPLETED"},
            {TransferStatus::Rejected, "REJECTED"},
        };

        constexpr Entry<LedgerTransactionType> ledgerTransactionTypeNames[] = {
            {LedgerTransactionType::Trade, "TRADE"},
            {LedgerTransactionType::Deposit, "DEPOSIT"},
            {LedgerTransactionType::Withdraw, "WITHDRAW"},
        };
        #pragma endregion Enum names
    }

    #pragma region String conversions
    std::string_view toString(UserStatus value) {
        return format(value, userStatusNames);
    }

    UserStatus parseUserStatus(std::string_view name) {
        return parse(name, userStatusNames);
    }

    std::string_view toString(MarketStatus value) {
        return format(value, marketStatusNames);
    }

    MarketStatus parseMarketStatus(std::string_view name) {
        return parse(name, marketStatusNames);
    }

    std::string_view toString(OrderSide value) {
        return format(value, orderSideNames);
    }

    OrderSide parseOrderSide(std::string_view name) {
        return parse(name, orderSideNames);
    }

    std::string_view toString(OrderType value) {
        return format(value, orderTypeNames);
    }

    OrderType parseOrderType(std::string_view name) {
        return parse(name, orderTypeNames);
    }

    std::string_view toString(OrderStatus value) {
        return format(value, orderStatusNames);
    }

    OrderStatus parseOrderStatus(std::string_view name) {
        return parse(name, orderStatusNames);
    }

    std::string_view toString(AccountType value) {
        return format(value, accountTypeNames);
    }

    AccountType parseAccountType(std::string_view name) {
        return parse(name, accountTypeNames);
    }

    std::string_view toString(ReservationStatus value) {
        return format(value, reservationStatusNames);
    }

    ReservationStatus parseReservationStatus(std::string_view name) {
        return parse(name, reservationStatusNames);
    }

    std::string_view toString(TransferDirection value) {
        return format(value, transferDirectionNames);
    }

    TransferDirection parseTransferDirection(std::string_view name) {
        return parse(name, transferDirectionNames);
    }

    std::string_view toString(TransferStatus value) {
        return format(value, transferStatusNames);
    }

    TransferStatus parseTransferStatus(std::string_view name) {
        return parse(name, transferStatusNames);
    }

    std::string_view toString(LedgerTransactionType value) {
        return format(value, ledgerTransactionTypeNames);
    }

    LedgerTransactionType parseLedgerTransactionType(std::string_view name) {
        return parse(name, ledgerTransactionTypeNames);
    }
    #pragma endregion String conversions
}
