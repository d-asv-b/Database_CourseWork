#pragma once

#include "db/status.hpp"
#include "oms/order.hpp"

#include <expected>
#include <functional>

namespace exchange::database {
    class Database;
}

namespace exchange::oms {
    class MarketQueue;

    enum class PlacementError {
        MarketNotFound,
        RequestConflict,
        InvalidOrder,
        AccountBlocked,
        InsufficientFunds
    };
    using Placement = std::expected<Order, PlacementError>;
    using PlacementResult = std::expected<Placement, database::Status>;

    void placeOrder(
        database::Database& db,
        MarketQueue& queue,
        PlaceOrder command,
        std::function<void(PlacementResult)> done
    );

    // Загружает стакан и продолжает только уже принятый ордер. Ошибка останавливает рынок.
    void recoverMarket(
        database::Database& db,
        MarketQueue& queue,
        types::MarketId market,
        database::Completion done
    );
}
