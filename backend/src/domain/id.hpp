#pragma once

#include <cstdint>
#include <compare>

namespace exchange::types {
    template<typename Tag>
    class Id {
    public:
        explicit constexpr Id(std::int64_t value)
            : value_(value) {}

        [[nodiscard]]
        constexpr std::int64_t value() const noexcept {
            return value_;
        }

        constexpr auto operator<=>(const Id&) const = default;

    private:
        std::int64_t value_;
    };

    using UserId = Id<struct UserTag>;
    using RoleId = Id<struct RoleTag>;
    using OrderId = Id<struct OrderTag>;
    using SessionId = Id<struct SessionTag>;
    using AccountId = Id<struct AccountTag>;
    using AssetId = Id<struct AssetTag>;
    using MarketId = Id<struct MarketTag>;
    using TradeId = Id<struct TradeTag>;
    using ReservationId = Id<struct ReservationTag>;
    using FundTransferId = Id<struct FundTransferTag>;
    using LedgerTransactionId = Id<struct LedgerTransactionTag>;
    using LedgerEntryId = Id<struct LedgerEntryTag>;
}
