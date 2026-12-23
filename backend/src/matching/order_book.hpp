#pragma once

#include "domain/arithmetic.hpp"
#include "domain/enums.hpp"
#include "domain/id.hpp"

#include <map>
#include <unordered_map>
#include <variant>

namespace exchange::matching {
    struct LimitOrder {
        types::OrderId id;
        types::UserId owner;
        types::OrderSide side;
        types::Price price;
        types::Quantity remaining;
        types::Timestamp createdAt;
    };

    struct Fill {
        types::OrderId maker;
        types::OrderId taker;
        types::Price price;
        types::Quantity quantity;
        types::Amount amount;

        bool operator==(const Fill&) const = default;
    };

    enum class Stop { Empty, OutsideLimit, SelfTrade };
    using Decision = std::variant<Fill, Stop>;

    // One market, one serialized caller. OMS validates tick and step before admission.
    class OrderBook {
    public:
        // Restore a resting LIMIT or add its committed remainder.
        void add(const LimitOrder& order);
        bool cancel(types::OrderId id);
        [[nodiscard]] const LimitOrder* find(types::OrderId id) const;
        [[nodiscard]] const LimitOrder* best(types::OrderSide side) const;
        [[nodiscard]] Decision planLimit(const LimitOrder& taker) const;
        void applyCommitted(LimitOrder& taker, const Fill& fill);

    private:
        // Sorting by exchange time and ID also restores FIFO after unordered replay.
        using Priority = std::pair<types::Timestamp, types::OrderId>;
        using Level = std::map<Priority, types::OrderId>;
        using Levels = std::map<types::Price, Level>;
        Levels bids, asks;
        std::unordered_map<std::int64_t, LimitOrder> orders;
    };
}
