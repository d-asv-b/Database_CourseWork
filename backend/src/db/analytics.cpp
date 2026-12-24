#include "analytics.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <stdexcept>

#include <pqxx/pqxx>

namespace exchange::database {
    namespace {
        constexpr auto trades = R"sql(
            WITH settled AS (
                SELECT t.market_id, t.price, t.quantity,
                    date_bin(make_interval(secs => $5), t.executed_at, TIMESTAMPTZ 'epoch') AS bucket
                FROM trades AS t
                JOIN ledger_transactions AS l ON l.trade_id = t.id
                WHERE t.executed_at >= $3 AND t.executed_at < $4
                    AND ($6::bigint IS NULL OR t.market_id = $6)
            )
            SELECT to_char(bucket AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS start,
                market_id, COUNT(*) AS trade_count, trim_scale(SUM(quantity)) AS volume,
                trim_scale(SUM(price * quantity)) AS turnover,
                trim_scale(MIN(price)) AS low, trim_scale(MAX(price)) AS high,
                trim_scale(SUM(price * quantity) / SUM(quantity)) AS vwap
            FROM settled
            GROUP BY bucket, market_id
            ORDER BY bucket, market_id
            LIMIT $1 OFFSET $2
        )sql";

        constexpr auto orders = R"sql(
            WITH cohort AS (
                SELECT market_id, status,
                    date_bin(make_interval(secs => $5), created_at, TIMESTAMPTZ 'epoch') AS bucket,
                    CASE WHEN status IN ('OPEN', 'PARTIALLY_FILLED') THEN statement_timestamp()
                        ELSE COALESCE(updated_at, created_at) END - created_at AS lifetime
                FROM orders
                WHERE created_at >= $3 AND created_at < $4
                    AND ($6::bigint IS NULL OR market_id = $6)
            )
            SELECT to_char(bucket AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS start,
                market_id, status, COUNT(*) AS order_count,
                trim_scale(AVG(EXTRACT(EPOCH FROM lifetime))) AS avg_lifetime_seconds
            FROM cohort
            GROUP BY bucket, market_id, status
            ORDER BY bucket, market_id, status
            LIMIT $1 OFFSET $2
        )sql";

        constexpr auto transfers = R"sql(
            WITH posted AS (
                SELECT a.asset_id, f.direction, f.amount,
                    date_bin(make_interval(secs => $5), f.completed_at, TIMESTAMPTZ 'epoch') AS bucket
                FROM fund_transfers AS f
                JOIN accounts AS a ON a.id = f.account_id
                JOIN ledger_transactions AS l ON l.fund_transfer_id = f.id
                WHERE f.status = 'COMPLETED' AND f.completed_at >= $3 AND f.completed_at < $4
            )
            SELECT to_char(bucket AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS start,
                asset_id, direction, COUNT(*) AS transfer_count, trim_scale(SUM(amount)) AS amount
            FROM posted
            GROUP BY bucket, asset_id, direction
            ORDER BY bucket, asset_id, direction
            LIMIT $1 OFFSET $2
        )sql";

        constexpr auto book = R"sql(
            WITH page AS (
                SELECT id FROM markets
                WHERE $3::bigint IS NULL OR id = $3
                ORDER BY id LIMIT $1 OFFSET $2
            ), depth AS (
                SELECT m.id AS market_id,
                    MAX(o.price) FILTER (WHERE side = 'BUY') AS bid,
                    MIN(o.price) FILTER (WHERE side = 'SELL') AS ask,
                    SUM(quantity - filled_quantity) FILTER (WHERE side = 'BUY') AS bids,
                    SUM(quantity - filled_quantity) FILTER (WHERE side = 'SELL') AS asks
                FROM page AS m
                LEFT JOIN orders AS o ON o.market_id = m.id
                    AND o.status IN ('OPEN', 'PARTIALLY_FILLED')
                    AND o.order_type = 'LIMIT' AND NOT o.matching_pending
                GROUP BY m.id
            )
            SELECT market_id, trim_scale(bid) AS best_bid, trim_scale(ask) AS best_ask,
                trim_scale(ask - bid) AS spread, trim_scale(COALESCE(bids, 0)) AS bid_depth,
                trim_scale(COALESCE(asks, 0)) AS ask_depth
            FROM depth ORDER BY market_id
        )sql";
    }

    pqxx::result readReport(Transaction& tx, const ReportFilter& filter) {
        constexpr auto readOnly = "SET TRANSACTION READ ONLY";
        tx.exec(readOnly);

        pqxx::params params{filter.limit, filter.offset};

        if (filter.report == Report::Book) {
            params.append(filter.market);
            return tx.exec(book, params);
        }

        if (!filter.range) {
            throw std::invalid_argument("Missing report range");
        }

        const auto& range = *filter.range;
        params.append(range.from);
        params.append(range.to);
        params.append(range.interval.count());

        if (filter.report == Report::Transfers) {
            return tx.exec(transfers, params);
        }

        params.append(filter.market);

        if (filter.report == Report::Orders) {
            return tx.exec(orders, params);
        }

        return tx.exec(trades, params);
    }
}
