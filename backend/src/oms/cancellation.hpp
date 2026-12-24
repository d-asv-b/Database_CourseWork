#pragma once

#include "db/status.hpp"
#include "domain/id.hpp"
#include "oms/order.hpp"

#include <expected>
#include <functional>

namespace exchange::database {
    class Database;
    class Transaction;
}

namespace exchange::oms {
    class MarketQueue;
    using Cancellation = std::expected<Order, CancelError>;

    void cancelOrder(
        database::Database& db,
        MarketQueue& queue,
        types::OrderId id,
        types::UserId owner,
        std::function<void(std::expected<Cancellation, database::Status>)> done
    );

    // Вызывающий код уже заблокировал рынок и отменил ордер в этой транзакции.
    void releaseRemainder(database::Transaction& tx, types::OrderId order);
}
