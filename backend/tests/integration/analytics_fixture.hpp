#pragma once

#include <pqxx/pqxx>

namespace exchange::test {
    // Собственные пользователи, рынки и период не пересекаются с данными торгового API.
    inline void seedAnalytics(pqxx::connection& connection) {
        constexpr auto users = R"sql(
            INSERT INTO users (id, email, name, pwd_hash)
            VALUES (8101, 'bid@example.org', 'Bid', 'hash'),
                   (8102, 'ask@example.org', 'Ask', 'hash')
        )sql";
        constexpr auto assets = R"sql(
            INSERT INTO assets (id, symbol, name, decimals)
            VALUES (8101, 'AAA', 'Asset A', 2), (8102, 'BBB', 'Asset B', 2),
                   (8103, 'CCC', 'Asset C', 2)
        )sql";
        constexpr auto markets = R"sql(
            INSERT INTO markets (id, base_asset_id, quote_asset_id, tick_size,
                quantity_step, min_quantity, status)
            VALUES (8101, 8101, 8103, 1, 1, 1, 'ACTIVE'),
                   (8102, 8102, 8103, 1, 1, 1, 'ACTIVE'),
                   (8103, 8101, 8102, 1, 1, 1, 'ACTIVE')
        )sql";
        constexpr auto orders = R"sql(
            INSERT INTO orders (id, user_id, market_id, side, order_type, status, quantity,
                price, filled_quantity, matching_pending, created_at, updated_at)
            SELECT id, owner_id, market, side, 'LIMIT', status, qty, price, filled, pending,
                TIMESTAMPTZ '2022-01-01 00:00:00+00',
                TIMESTAMPTZ '2022-01-01 00:00:00+00' + seconds * INTERVAL '1 second'
            FROM (VALUES
                (8101, 8101, 8101, 'BUY', 'FILLED', 4, 110, 4, false, 12),
                (8102, 8102, 8101, 'SELL', 'FILLED', 1, 100, 1, false, 6),
                (8103, 8102, 8101, 'SELL', 'PARTIALLY_FILLED', 5, 110, 3, false, 12),
                (8104, 8101, 8101, 'BUY', 'OPEN', 3, 95, 0, false, NULL),
                (8105, 8101, 8101, 'BUY', 'OPEN', 2, 98, 0, true, NULL),
                (8106, 8102, 8101, 'SELL', 'CANCELED', 1, 99, 0, false, 4),
                (8107, 8101, 8102, 'BUY', 'FILLED', 2, 80, 2, false, 10),
                (8108, 8102, 8102, 'SELL', 'FILLED', 2, 80, 2, false, 10),
                (8109, 8101, 8102, 'BUY', 'OPEN', 7, 75, 0, false, NULL),
                (8110, 8101, 8101, 'BUY', 'FILLED', 1, 200, 1, false, 14),
                (8111, 8102, 8101, 'SELL', 'FILLED', 1, 200, 1, false, 14)
            ) AS data(id, owner_id, market, side, status, qty, price, filled, pending, seconds)
        )sql";
        constexpr auto trades = R"sql(
            INSERT INTO trades (id, market_id, buy_order_id, sell_order_id, price, quantity, executed_at)
            VALUES (8101, 8101, 8101, 8102, 100, 1, '2022-01-01 00:00:06+00'),
                   (8102, 8101, 8101, 8103, 110, 3, '2022-01-01 00:00:12+00'),
                   (8103, 8102, 8107, 8108, 80, 2, '2022-01-01 00:00:10+00'),
                   (8104, 8101, 8110, 8111, 200, 1, '2022-01-01 00:00:14+00')
        )sql";
        // У сделки 8104 нет подтверждения в журнале.
        constexpr auto settlements = R"sql(
            INSERT INTO ledger_transactions (type, trade_id)
            VALUES ('TRADE', 8101), ('TRADE', 8102), ('TRADE', 8103)
        )sql";
        constexpr auto accounts = R"sql(
            INSERT INTO accounts (id, user_id, asset_id, account_type)
            VALUES (8101, 8101, 8101, 'USER'), (8102, 8101, 8102, 'USER')
        )sql";
        constexpr auto transfers = R"sql(
            INSERT INTO fund_transfers (id, account_id, direction, amount, request_key,
                status, created_at, completed_at)
            SELECT id, account, 'DEPOSIT', amount, id::text, 'COMPLETED',
                TIMESTAMPTZ '2022-01-01 00:00:00+00', TIMESTAMPTZ '2022-01-01 00:00:01+00'
            FROM (VALUES (8101, 8101, 5), (8102, 8101, 3), (8103, 8102, 9)) AS data(id, account, amount)
        )sql";
        constexpr auto deposits = R"sql(
            INSERT INTO ledger_transactions (type, fund_transfer_id)
            VALUES ('DEPOSIT', 8101), ('DEPOSIT', 8102), ('DEPOSIT', 8103)
        )sql";

        pqxx::work tx(connection);
        tx.exec(users);
        tx.exec(assets);
        tx.exec(markets);
        tx.exec(orders);
        tx.exec(trades);
        tx.exec(settlements);
        tx.exec(accounts);
        tx.exec(transfers);
        tx.exec(deposits);
        tx.commit();
    }
}
