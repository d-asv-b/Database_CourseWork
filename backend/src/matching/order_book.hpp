#pragma once

#include "domain/arithmetic.hpp"
#include "domain/enums.hpp"
#include "domain/id.hpp"

#include <map>
#include <optional>
#include <variant>
#include <utility>
#include <unordered_map>

namespace exchange::matching {
    struct LimitOrder {
        types::OrderId id;
        types::UserId owner;
        types::OrderSide side;
        types::Price price;
        types::Quantity remaining;
        types::Timestamp createdAt;
    };

    struct MarketOrder {
        types::OrderId id;
        types::UserId owner;
        types::OrderSide side;
        types::Quantity remaining;
        // BUY начинает с max_quote_amount. Для SELL бюджет отсутствует.
        std::optional<types::Amount> budget;
    };

    struct Fill {
        types::OrderId maker;
        types::OrderId taker;
        types::Price price;
        types::Quantity quantity;
        types::Amount amount;

        bool operator==(const Fill&) const = default;
    };

    enum class Stop {
        Empty,
        OutsideLimit,
        BudgetExhausted,
        SelfTrade
    };

    using Decision = std::variant<Fill, Stop>;

    // OMS обрабатывает заявки одного рынка последовательно.
    // При приёме заявки OMS проверяет кратность цены тику и объёма шагу.
    class OrderBook {
    public:
        // При восстановлении добавляем только ордера, которые уже стояли в стакане.
        // Остаток новой заявки добавляем после фиксации его размещения в БД.
        void add(const LimitOrder& order);
        bool cancel(types::OrderId id);

        [[nodiscard]] const LimitOrder* find(types::OrderId id) const;
        [[nodiscard]] const LimitOrder* best(types::OrderSide side) const;
        [[nodiscard]] Decision planLimit(const LimitOrder& taker) const;

        void applyCommitted(LimitOrder& taker, const Fill& fill);

        [[nodiscard]] Decision planMarket(const MarketOrder& taker, const types::MarketRules& rules) const;
        void applyCommitted(MarketOrder& taker, const Fill& fill, const types::MarketRules& rules);

    private:
        void applyFill(types::Quantity& remaining, const Fill& fill, const Decision& current);

        // Время регистрации и ID задают порядок очереди независимо от порядка загрузки из БД.
        using Priority = std::pair<types::Timestamp, types::OrderId>;
        using Level = std::map<Priority, types::OrderId>;
        using Levels = std::map<types::Price, Level>;

        Levels _bids, _asks;

        std::unordered_map<std::int64_t, LimitOrder> _orders;
    };
}
