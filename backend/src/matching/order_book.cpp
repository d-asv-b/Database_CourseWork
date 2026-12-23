#include "order_book.hpp"

#include <algorithm>
#include <stdexcept>

namespace exchange::matching {
    using namespace types;

    namespace {
        void validate(const LimitOrder& order) {
            if (!order.remaining.value().isPositive() || !order.price.value().isPositive()) {
                throw std::invalid_argument("LIMIT requires positive price and remaining quantity");
            }
        }
    }

    void OrderBook::add(const LimitOrder& order) {
        validate(order);

        auto [entry, inserted] = _orders.emplace(order.id.value(), order);
        if (!inserted) {
            throw std::invalid_argument("Duplicate order ID");
        }

        auto& levels = order.side == OrderSide::Buy ? _bids : _asks;
        try {
            levels[order.price].emplace(
                Priority{
                    order.createdAt, order.id
                },
                order.id
            );
        }
        catch (...) {
            _orders.erase(entry);

            auto level = levels.find(order.price);
            if (level != levels.end() && level->second.empty()) {
                levels.erase(level);
            }

            throw;
        }
    }

    bool OrderBook::cancel(OrderId id) {
        auto entry = _orders.find(id.value());

        if (entry == _orders.end()) {
            return false;
        }

        const auto& order = entry->second;
        auto& levels = order.side == OrderSide::Buy ? _bids : _asks;
        auto level = levels.find(order.price);

        level->second.erase({order.createdAt, id});
        if (level->second.empty()) {
            levels.erase(level);
        }

        _orders.erase(entry);

        return true;
    }

    const LimitOrder* OrderBook::find(OrderId id) const {
        auto entry = _orders.find(id.value());
        return entry == _orders.end() ? nullptr : &entry->second;
    }

    const LimitOrder* OrderBook::best(OrderSide side) const {
        const bool buy = side == OrderSide::Buy;

        const auto& levels = buy ? _bids : _asks;
        if (levels.empty()) {
            return nullptr;
        }

        const auto& queue = buy ? levels.rbegin()->second : levels.begin()->second;

        return find(queue.begin()->second);
    }

    Decision OrderBook::planLimit(const LimitOrder& taker) const {
        validate(taker);
        if (find(taker.id)) {
            throw std::invalid_argument("Taker already resting");
        }

        const bool buy = taker.side == OrderSide::Buy;
        const auto* maker = best(buy ? OrderSide::Sell : OrderSide::Buy);
        if (!maker) {
            return Stop::Empty;
        }

        if (buy ? maker->price > taker.price : maker->price < taker.price) {
            return Stop::OutsideLimit;
        }

        if (maker->owner == taker.owner) {
            return Stop::SelfTrade;
        }

        const auto& quantity = std::min(maker->remaining, taker.remaining);

        return Fill{
            maker->id,
            taker.id,
            maker->price,
            quantity,
            notional(maker->price, quantity)
        };
    }

    void OrderBook::applyCommitted(LimitOrder& taker, const Fill& fill) {
        applyFill(taker.remaining, fill, planLimit(taker));
    }

    Decision OrderBook::planMarket(const MarketOrder& taker, const MarketRules& rules) const {
        const bool buy = taker.side == OrderSide::Buy;
        if (!taker.remaining.value().isPositive() || buy != taker.budget.has_value()) {
            throw std::invalid_argument("MARKET requires positive remaining volume and a budget only for BUY");
        }
        if (find(taker.id)) {
            throw std::invalid_argument("Taker already resting");
        }

        const auto* maker = best(buy ? OrderSide::Sell : OrderSide::Buy);
        if (!maker) {
            return Stop::Empty;
        }
        if (maker->owner == taker.owner) {
            return Stop::SelfTrade;
        }

        const auto quantity = buy
            ? rules.marketBuyQuantity(*taker.budget, maker->price, taker.remaining, maker->remaining)
            : std::min(taker.remaining, maker->remaining);
        if (quantity.value().isZero()) {
            return Stop::BudgetExhausted;
        }
        return Fill{maker->id, taker.id, maker->price, quantity, notional(maker->price, quantity)};
    }

    void OrderBook::applyCommitted(MarketOrder& taker, const Fill& fill, const MarketRules& rules) {
        const auto current = planMarket(taker, rules);
        auto budget = taker.budget;
        if (budget) {
            *budget -= fill.amount;
        }
        applyFill(taker.remaining, fill, current);
        taker.budget = std::move(budget);
    }

    void OrderBook::applyFill(Quantity& remaining, const Fill& fill, const Decision& current) {
        if (std::get_if<Fill>(&current) == nullptr || std::get<Fill>(current) != fill) {
            throw std::logic_error("Fill does not match the book");
        }

        auto& maker = _orders.at(fill.maker.value());
        auto makerLeft = maker.remaining - fill.quantity;
        auto takerLeft = remaining - fill.quantity;
        if (makerLeft.value().isPositive()) {
            maker.remaining = std::move(makerLeft);
        }
        else {
            cancel(fill.maker);
        }

        remaining = std::move(takerLeft);
    }
}
