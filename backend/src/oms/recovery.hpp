#pragma once

#include "domain/enums.hpp"
#include "domain/id.hpp"

namespace exchange::database {
    class Database;
    class Transaction;
}

namespace exchange::oms {
    class MarketQueue;

    // Управляющий поток вызывает до открытия API и после получения WriterLease.
    void recoverMarkets(database::Database& db, MarketQueue& queue);

    // Вызывающий код держит блокировку рынка.
    void validateRecoveryState(
        database::Transaction& tx,
        types::MarketId market,
        types::MarketStatus status
    );
}
