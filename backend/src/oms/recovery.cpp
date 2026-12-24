#include "recovery.hpp"

#include "app/metrics.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"
#include "db/status.hpp"
#include "oms/market_queue.hpp"
#include "oms/placement.hpp"

#include <expected>
#include <future>
#include <memory>
#include <stdexcept>
#include <utility>
#include <vector>

#include <spdlog/spdlog.h>

namespace exchange::oms {
    void validateRecoveryState(
        database::Transaction& tx,
        types::MarketId market,
        types::MarketStatus status
    ) {
        constexpr auto findInconsistentOrder = R"sql(
            SELECT o.id
            FROM orders AS o
            JOIN markets AS m ON m.id = o.market_id
            LEFT JOIN reservations AS r ON r.order_id = o.id
            LEFT JOIN accounts AS a ON a.id = r.account_id
            LEFT JOIN LATERAL (
                SELECT COALESCE(SUM(t.quantity), 0) AS filled,
                    COALESCE(SUM(t.quantity * t.price), 0) AS spent,
                    COUNT(*) FILTER (
                        WHERE t.market_id <> o.market_id OR l.id IS NULL
                    ) AS unconfirmed
                FROM trades AS t
                LEFT JOIN ledger_transactions AS l ON l.trade_id = t.id
                WHERE t.buy_order_id = o.id OR t.sell_order_id = o.id
            ) AS fills ON o.status IN ('OPEN', 'PARTIALLY_FILLED')
            WHERE o.market_id = $1 AND (
                (
                    o.status IN ('OPEN', 'PARTIALLY_FILLED') AND (
                        $2 <> 'ACTIVE' OR
                        r.status IS DISTINCT FROM 'ACTIVE' OR
                        a.user_id IS DISTINCT FROM o.user_id OR
                        a.asset_id IS DISTINCT FROM CASE
                            WHEN o.side = 'BUY' THEN m.quote_asset_id ELSE m.base_asset_id
                        END OR
                        fills.filled <> o.filled_quantity OR fills.unconfirmed <> 0 OR
                        r.remaining_amount IS DISTINCT FROM CASE
                            WHEN o.side = 'SELL' THEN o.quantity - o.filled_quantity
                            WHEN o.order_type = 'LIMIT' THEN
                                (o.quantity - o.filled_quantity) * o.price
                            ELSE r.amount - fills.spent
                        END
                    )
                ) OR (
                    o.status NOT IN ('OPEN', 'PARTIALLY_FILLED') AND r.status = 'ACTIVE'
                )
            )
            LIMIT 1
        )sql";
        const auto invalid = tx.exec(findInconsistentOrder, pqxx::params{market, status});
        if (!invalid.empty()) {
            throw std::logic_error("Order history or reservation conflicts with recovery state");
        }
    }

    void recoverMarkets(database::Database& db, MarketQueue& queue) {
        using database::Status;
        using MarketList = std::vector<types::MarketId>;
        using ScanResult = std::expected<MarketList, Status>;

        metrics::Trace trace("startup-recovery");
        const auto started = metrics::Clock::now();
        spdlog::info("recovery started correlation_id={}", metrics::correlationId());
        auto scanned = std::make_shared<std::promise<ScanResult>>();
        auto scope = scanned->get_future();
        db.query(
            [](database::Transaction& tx) {
                constexpr auto findOverreservedAccount = R"sql(
                    SELECT a.id
                    FROM accounts AS a
                    JOIN reservations AS r ON r.account_id = a.id
                    WHERE r.status = 'ACTIVE'
                    GROUP BY a.id
                    HAVING SUM(r.remaining_amount) > a.balance
                    LIMIT 1
                )sql";
                if (!tx.exec(findOverreservedAccount).empty()) {
                    throw std::logic_error("Active reservations exceed an account balance");
                }

                constexpr auto listMarkets = "SELECT id FROM markets ORDER BY id";
                MarketList markets;
                for (const auto& row : tx.exec(listMarkets)) {
                    markets.push_back(row[0].as<types::MarketId>());
                }
                return markets;
            },
            [scanned](ScanResult result) { scanned->set_value(std::move(result)); }
        );

        auto markets = scope.get();
        if (!markets) {
            metrics::observe(
                metrics::Stage::Recovery,
                metrics::Clock::now() - started,
                metrics::Outcome::Error
            );
            spdlog::error(
                "recovery scan failed status={} correlation_id={}",
                metrics::statusName(markets.error()),
                metrics::correlationId()
            );
            throw std::runtime_error("Cannot verify accounts and enumerate markets for recovery");
        }

        // Последовательная сверка при старте не переполняет очередь при большом числе рынков.
        for (const auto market : *markets) {
            const auto marketStarted = metrics::Clock::now();
            auto done = std::make_shared<std::promise<Status>>();
            auto recovered = done->get_future();
            recoverMarket(db, queue, market, [done](Status status) { done->set_value(status); });
            const auto status = recovered.get();
            queue.waitIdle();
            const auto elapsed = metrics::Clock::now() - marketStarted;
            metrics::observe(metrics::Stage::Recovery, elapsed, metrics::outcome(status));
            spdlog::log(
                status == Status::OK ? spdlog::level::info : spdlog::level::err,
                "recovery market={} status={} duration_ms={:.3f} correlation_id={}",
                market.value(),
                metrics::statusName(status),
                std::chrono::duration<double, std::milli>(elapsed).count(),
                metrics::correlationId()
            );
        }
    }
}
