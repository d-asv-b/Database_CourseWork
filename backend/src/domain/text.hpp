#pragma once

#include "domain/types.hpp"

#include <array>
#include <concepts>
#include <type_traits>

namespace exchange::domain {
namespace detail {

using namespace std::string_view_literals;

constexpr auto enum_names(UserStatus) {
    return std::array{std::pair{UserStatus::ACTIVE, "ACTIVE"sv}, std::pair{UserStatus::BLOCKED, "BLOCKED"sv}};
}

constexpr auto enum_names(MarketStatus) {
    return std::array{std::pair{MarketStatus::ACTIVE, "ACTIVE"sv}, std::pair{MarketStatus::INACTIVE, "INACTIVE"sv}};
}

constexpr auto enum_names(OrderSide) {
    return std::array{std::pair{OrderSide::BUY, "BUY"sv}, std::pair{OrderSide::SELL, "SELL"sv}};
}

constexpr auto enum_names(OrderType) {
    return std::array{std::pair{OrderType::LIMIT, "LIMIT"sv}, std::pair{OrderType::MARKET, "MARKET"sv}};
}

constexpr auto enum_names(OrderStatus) {
    return std::array{
        std::pair{OrderStatus::OPEN, "OPEN"sv},
        std::pair{OrderStatus::PARTIALLY_FILLED, "PARTIALLY_FILLED"sv},
        std::pair{OrderStatus::FILLED, "FILLED"sv},
        std::pair{OrderStatus::CANCELED, "CANCELED"sv},
        std::pair{OrderStatus::REJECTED, "REJECTED"sv},
    };
}

constexpr auto enum_names(AccountType) {
    return std::array{std::pair{AccountType::USER, "USER"sv}, std::pair{AccountType::SYSTEM, "SYSTEM"sv}};
}

constexpr auto enum_names(ReservationStatus) {
    return std::array{
        std::pair{ReservationStatus::ACTIVE, "ACTIVE"sv},
        std::pair{ReservationStatus::CONSUMED, "CONSUMED"sv},
        std::pair{ReservationStatus::RELEASED, "RELEASED"sv},
    };
}

constexpr auto enum_names(FundTransferType) {
    return std::array{
        std::pair{FundTransferType::DEPOSIT, "DEPOSIT"sv},
        std::pair{FundTransferType::WITHDRAW, "WITHDRAW"sv},
    };
}

constexpr auto enum_names(FundTransferStatus) {
    return std::array{
        std::pair{FundTransferStatus::PENDING, "PENDING"sv},
        std::pair{FundTransferStatus::COMPLETED, "COMPLETED"sv},
        std::pair{FundTransferStatus::REJECTED, "REJECTED"sv},
    };
}

constexpr auto enum_names(LedgerTransactionType) {
    return std::array{
        std::pair{LedgerTransactionType::TRADE, "TRADE"sv},
        std::pair{LedgerTransactionType::DEPOSIT, "DEPOSIT"sv},
        std::pair{LedgerTransactionType::WITHDRAW, "WITHDRAW"sv},
    };
}

}

template <typename T>
T parse_text(std::string_view text) {
    if constexpr (std::is_enum_v<T>) {
        for (const auto& [value, name] : detail::enum_names(T{})) {
            if (text == name) {
                return value;
            }
        }
        throw std::invalid_argument("Unknown domain enum name");
    } else {
        return T::parse(text);
    }
}

inline std::string format_text(const Decimal& value) {
    return value.to_string();
}

template <typename Tag>
std::string format_text(Id<Tag> value) {
    return std::to_string(value.value());
}

template <DecimalKind Kind>
std::string format_text(const DecimalValue<Kind>& value) {
    return value.value().to_string();
}

template <typename Enum>
    requires std::is_enum_v<Enum>
std::string format_text(Enum value) {
    for (const auto& [candidate, name] : detail::enum_names(value)) {
        if (candidate == value) {
            return std::string(name);
        }
    }
    throw std::invalid_argument("Unknown domain enum value");
}

template <typename T>
concept AssetValue = std::same_as<T, Decimal> || std::same_as<T, Quantity> || std::same_as<T, Amount>;

template <AssetValue T>
void validate_asset_precision(const T& value, const AssetPrecision& precision) {
    if constexpr (std::same_as<T, Decimal>) {
        precision.validate(value);
    } else {
        precision.validate(value.value());
    }
}

template <AssetValue T>
T parse_text(std::string_view text, const AssetPrecision& precision) {
    T value = parse_text<T>(text);
    validate_asset_precision(value, precision);
    return value;
}

template <AssetValue T>
std::string format_text(const T& value, const AssetPrecision& precision) {
    validate_asset_precision(value, precision);
    return format_text(value);
}

}
