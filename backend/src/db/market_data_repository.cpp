#include "market_data_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <cstddef>

namespace exchange::database {
    using namespace types;

    std::optional<std::vector<Candle>> MarketDataRepository::candles(
        Transaction& tx,
        MarketId market,
        const CandleRange& range
    ) {
        constexpr auto selectCandles = R"sql(
            WITH executions AS (
                SELECT t.id, t.executed_at, t.price, t.quantity,
                    date_bin(make_interval(secs => $4), t.executed_at, TIMESTAMPTZ 'epoch') AS bucket
                FROM trades AS t
                JOIN ledger_transactions AS l ON l.trade_id = t.id
                WHERE t.market_id = $1 AND t.executed_at >= $2 AND t.executed_at < $3
            ), prices AS (
                SELECT bucket, price, quantity,
                    FIRST_VALUE(price) OVER frame AS opening,
                    LAST_VALUE(price) OVER frame AS closing
                FROM executions
                WINDOW frame AS (
                    PARTITION BY bucket ORDER BY executed_at, id
                    ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
                )
            ), bars AS (
                SELECT bucket, opening, MAX(price) AS high, MIN(price) AS low, closing,
                    trim_scale(SUM(quantity)) AS volume
                FROM prices
                GROUP BY bucket, opening, closing
            )
            SELECT bars.*
            FROM markets AS m
            LEFT JOIN bars ON TRUE
            WHERE m.id = $1
            ORDER BY bucket
        )sql";
        const auto rows = tx.exec(
            selectCandles,
            pqxx::params{market, range.from, range.to, range.interval.count()}
        );
        if (rows.empty()) {
            return std::nullopt;
        }

        std::vector<Candle> result;
        for (const auto row : rows) {
            if (row["bucket"].is_null()) {
                break;
            }
            result.push_back(
                {row["bucket"].as<Timestamp>(),
                 row["opening"].as<Price>(),
                 row["high"].as<Price>(),
                 row["low"].as<Price>(),
                 row["closing"].as<Price>(),
                 row["volume"].as<std::string>()}
            );
        }
        return result;
    }

    std::optional<BookSnapshot> MarketDataRepository::book(
        Transaction& tx,
        MarketId market,
        int depth
    ) {
        constexpr auto selectBook = R"sql(
            SELECT sides.side, levels.price, levels.quantity, last_trade.price AS last_price
            FROM markets AS m
            CROSS JOIN (VALUES ('BUY'), ('SELL')) AS sides(side)
            LEFT JOIN LATERAL (
                SELECT o.price, trim_scale(SUM(o.quantity - o.filled_quantity)) AS quantity
                FROM orders AS o
                WHERE o.market_id = m.id AND o.side = sides.side
                    AND o.status IN ('OPEN', 'PARTIALLY_FILLED')
                    AND o.order_type = 'LIMIT' AND NOT o.matching_pending
                GROUP BY o.price
                ORDER BY CASE WHEN sides.side = 'BUY' THEN -o.price ELSE o.price END
                LIMIT $2
            ) AS levels ON TRUE
            LEFT JOIN LATERAL (
                SELECT t.price
                FROM trades AS t
                JOIN ledger_transactions AS l ON l.trade_id = t.id
                WHERE t.market_id = m.id
                ORDER BY t.executed_at DESC, t.id DESC
                LIMIT 1
            ) AS last_trade ON TRUE
            WHERE m.id = $1
            ORDER BY sides.side, CASE WHEN sides.side = 'BUY' THEN -levels.price ELSE levels.price END
        )sql";
        const auto rows = tx.exec(selectBook, pqxx::params{market, depth});
        if (rows.empty()) {
            return std::nullopt;
        }

        BookSnapshot snapshot;
        snapshot.lastPrice = rows[0]["last_price"].as<std::optional<Price>>();
        for (const auto row : rows) {
            if (row["price"].is_null()) {
                continue;
            }
            auto& levels =
                row["side"].as<OrderSide>() == OrderSide::Buy ? snapshot.bids : snapshot.asks;
            levels.push_back({row["price"].as<Price>(), row["quantity"].as<std::string>()});
        }
        return snapshot;
    }

    std::optional<TradePage> MarketDataRepository::trades(
        Transaction& tx,
        MarketId market,
        const TradeFilter& filter
    ) {
        constexpr auto selectTrades = R"sql(
            SELECT page.*, ($2::bigint IS NULL OR cursor_trade.id IS NOT NULL) AS valid_cursor
            FROM markets AS m
            LEFT JOIN (
                SELECT t.id, t.executed_at, t.market_id
                FROM trades AS t
                JOIN ledger_transactions AS l ON l.trade_id = t.id
                WHERE t.id = $2
            ) AS cursor_trade ON cursor_trade.market_id = m.id
            LEFT JOIN LATERAL (
                SELECT t.id, t.price, t.quantity, t.executed_at
                FROM trades AS t
                JOIN ledger_transactions AS l ON l.trade_id = t.id
                WHERE t.market_id = m.id
                    AND ($2::bigint IS NULL OR (t.executed_at, t.id) < (cursor_trade.executed_at, cursor_trade.id))
                    AND ($3::timestamptz IS NULL OR t.executed_at >= $3)
                    AND ($4::timestamptz IS NULL OR t.executed_at < $4)
                ORDER BY t.executed_at DESC, t.id DESC
                LIMIT $5
            ) AS page ON TRUE
            WHERE m.id = $1
            ORDER BY page.executed_at DESC, page.id DESC
        )sql";
        const auto rows = tx.exec(
            selectTrades,
            pqxx::params{market, filter.before, filter.from, filter.to, filter.limit + 1}
        );
        if (rows.empty()) {
            return std::nullopt;
        }

        TradePage page{{}, std::nullopt, rows[0]["valid_cursor"].as<bool>()};
        for (const auto row : rows) {
            if (row["id"].is_null()) {
                break;
            }
            if (page.items.size() == static_cast<std::size_t>(filter.limit)) {
                page.nextBefore = page.items.back().id;
                break;
            }
            page.items.push_back(
                {row["id"].as<TradeId>(),
                 row["price"].as<Price>(),
                 row["quantity"].as<Quantity>(),
                 row["executed_at"].as<Timestamp>()}
            );
        }
        return page;
    }
}
