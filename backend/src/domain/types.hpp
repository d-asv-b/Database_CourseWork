#pragma once

#include "domain/decimal.hpp"

#include <charconv>
#include <cstdint>
#include <stdexcept>
#include <system_error>
#include <utility>

namespace exchange::domain {

template <typename Tag>
class Id {
public:
    explicit constexpr Id(std::int64_t value) : value_(value) {}

    static Id parse(std::string_view text) {
        if (text.empty()) {
            throw std::invalid_argument("Expected a bigint string");
        }
        std::int64_t value{};
        const auto end = text.data() + text.size();
        const auto [ptr, ec] = std::from_chars(text.data(), end, value);
        if (ptr != end || ec == std::errc::invalid_argument) {
            throw std::invalid_argument("Expected a bigint string");
        }
        if (ec == std::errc::result_out_of_range) {
            throw std::overflow_error("ID is outside bigint range");
        }
        return Id(value);
    }

    constexpr std::int64_t value() const { return value_; }
    auto operator<=>(const Id&) const = default;

private:
    std::int64_t value_;
};

using UserId = Id<struct UserTag>;
using RoleId = Id<struct RoleTag>;
using SessionId = Id<struct SessionTag>;
using AssetId = Id<struct AssetTag>;
using MarketId = Id<struct MarketTag>;
using OrderId = Id<struct OrderTag>;
using TradeId = Id<struct TradeTag>;
using AccountId = Id<struct AccountTag>;
using ReservationId = Id<struct ReservationTag>;
using FundTransferId = Id<struct FundTransferTag>;
using LedgerTransactionId = Id<struct LedgerTransactionTag>;
using LedgerEntryId = Id<struct LedgerEntryTag>;

enum class DecimalKind { price, quantity, amount };

template <DecimalKind Kind>
class DecimalValue {
public:
    explicit DecimalValue(Decimal value) : value_(std::move(value)) {
        if constexpr (Kind == DecimalKind::price) {
            if (value_.raw() <= 0) {
                throw std::invalid_argument("Price must be positive");
            }
        } else if constexpr (Kind == DecimalKind::quantity) {
            if (value_.raw() < 0) {
                throw std::invalid_argument("Quantity must be nonnegative");
            }
        }
    }

    static DecimalValue parse(std::string_view text) {
        if constexpr (Kind == DecimalKind::quantity) {
            if (text.starts_with('-')) {
                throw std::invalid_argument("Quantity must be nonnegative");
            }
        }
        return DecimalValue(Decimal::parse(text));
    }

    const Decimal& value() const { return value_; }
    auto operator<=>(const DecimalValue&) const = default;

private:
    Decimal value_;
};

using Price = DecimalValue<DecimalKind::price>;
using Quantity = DecimalValue<DecimalKind::quantity>;
using Amount = DecimalValue<DecimalKind::amount>;

enum class UserStatus { ACTIVE, BLOCKED };
enum class MarketStatus { ACTIVE, INACTIVE };
enum class OrderSide { BUY, SELL };
enum class OrderType { LIMIT, MARKET };
enum class OrderStatus { OPEN, PARTIALLY_FILLED, FILLED, CANCELED, REJECTED };
enum class AccountType { USER, SYSTEM };
enum class ReservationStatus { ACTIVE, CONSUMED, RELEASED };
enum class FundTransferType { DEPOSIT, WITHDRAW };
enum class FundTransferStatus { PENDING, COMPLETED, REJECTED };
enum class LedgerTransactionType { TRADE, DEPOSIT, WITHDRAW };

}
