#pragma once

#include "db/status.hpp"
#include "domain/id.hpp"
#include "oms/order.hpp"

#include <expected>
#include <functional>
#include <optional>

namespace exchange::database {
    class Database;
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

            using Result = std::expected<SettledTrade, database::Status>;

            // Вызывается внутри команды MarketQueue. При CommitUnknown команда
            // передаёт этот статус в Finish, чтобы приостановить рынок.
            static void settleCommitted(
                database::Database& db,
                types::MarketId market,
                matching::Fill fill,
                std::function<void(Result)> done
            );

            // Обработка результата транзакции до освобождения рынка.
            // При потере ответа на COMMIT сверяем сделку без повторного расчёта.
            static void resolveCommit(
                database::Database& db,
                types::MarketId market,
                matching::Fill fill,
                Result result,
                std::function<void(Result)> done
            );

        private:
            static std::optional<SettledTrade> confirmCommitted(
                database::Transaction& tx,
                types::MarketId market,
                const matching::Fill& fill
            );
    };
}
