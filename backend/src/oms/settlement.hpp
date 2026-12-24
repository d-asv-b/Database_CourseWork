#pragma once

#include "domain/id.hpp"
#include "oms/order.hpp"

namespace exchange::database {
    class Transaction;
}

namespace exchange::matching {
    struct Fill;
}

namespace exchange::oms {
    struct SettledTrade {
            types::TradeId tradeId;
            Order maker;
            Order taker;
    };

    class SettlementService {
        public:
            // План следующего исполнения берётся из стакана сериализованного рынка.
            // Исключение должно выйти из обработчика, чтобы откатить расчёт целиком.
            [[nodiscard]]
            static SettledTrade settle(
                database::Transaction& tx,
                types::MarketId marketId,
                const matching::Fill& fill
            );
    };
}
