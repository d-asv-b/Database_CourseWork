-- Выполняется в изолированной схеме до первой финансовой операции.
CREATE TABLE baseline AS SELECT id, balance FROM accounts;

CREATE VIEW account_snapshot AS
WITH reserved AS (
    SELECT account_id, SUM(remaining_amount) AS amount
    FROM reservations
    WHERE status = 'ACTIVE'
    GROUP BY account_id
), posted AS (
    SELECT account_id, SUM(amount) AS amount
    FROM ledger_entries
    WHERE balance_type = 'POSTED'
    GROUP BY account_id
)
SELECT a.id, a.balance, COALESCE(r.amount, 0) AS reserved,
    a.balance - COALESCE(r.amount, 0) AS available,
    COALESCE(b.balance, 0) AS initial, COALESCE(p.amount, 0) AS delta
FROM accounts AS a
LEFT JOIN baseline AS b USING (id)
LEFT JOIN reserved AS r ON r.account_id = a.id
LEFT JOIN posted AS p ON p.account_id = a.id;

CREATE VIEW account_errors AS
SELECT 'account' AS violation, id
FROM account_snapshot
WHERE available < 0 OR balance <> initial + delta
UNION ALL
SELECT 'missing_account', b.id
FROM baseline AS b
WHERE NOT EXISTS (SELECT FROM accounts WHERE id = b.id);

CREATE VIEW order_reserve_errors AS
WITH expected_reserves AS (
    SELECT
        o.id,
        o.user_id,
        o.status IN ('OPEN', 'PARTIALLY_FILLED') AS required,
        CASE WHEN o.side = 'BUY' THEN m.quote_asset_id ELSE m.base_asset_id END AS asset_id,
        CASE
            WHEN o.side = 'SELL' THEN o.quantity - o.filled_quantity
            WHEN o.order_type = 'LIMIT' THEN (o.quantity - o.filled_quantity) * o.price
            ELSE r.amount - COALESCE((
                SELECT SUM(price * quantity)
                FROM trades
                WHERE buy_order_id = o.id
            ), 0)
        END AS expected_amount,
        r.account_id,
        r.amount,
        r.remaining_amount,
        COALESCE(r.status = 'ACTIVE', FALSE) AS active
    FROM orders AS o
    JOIN markets AS m ON m.id = o.market_id
    LEFT JOIN reservations AS r ON r.order_id = o.id
)
SELECT 'order_reserve' AS violation, r.id
FROM expected_reserves AS r
LEFT JOIN accounts AS a ON a.id = r.account_id
WHERE r.required <> r.active
    OR r.remaining_amount NOT BETWEEN 0 AND r.amount
    OR (NOT r.active AND r.remaining_amount <> 0)
    OR (r.active AND (
        r.remaining_amount <= 0
        OR a.user_id IS DISTINCT FROM r.user_id
        OR a.asset_id <> r.asset_id
        OR r.remaining_amount <> r.expected_amount
    ));

CREATE VIEW order_fill_errors AS
SELECT 'fill' AS violation, o.id
FROM orders AS o
WHERE o.filled_quantity NOT BETWEEN 0 AND o.quantity
    OR o.filled_quantity <> COALESCE((
        SELECT SUM(t.quantity)
        FROM trades AS t
        WHERE t.buy_order_id = o.id OR t.sell_order_id = o.id
    ), 0);

CREATE VIEW ledger_entry_errors AS
SELECT 'asset_entries' AS violation, l.id
FROM ledger_transactions AS l
LEFT JOIN ledger_entries AS e ON e.transaction_id = l.id AND e.balance_type = 'POSTED'
LEFT JOIN accounts AS a ON a.id = e.account_id
GROUP BY l.id, a.asset_id
HAVING COUNT(e.id) <> 2 OR SUM(e.amount) <> 0;

CREATE VIEW trade_settlement_errors AS
SELECT 'trade' AS violation, t.id
FROM trades AS t
LEFT JOIN ledger_transactions AS l ON l.trade_id = t.id
LEFT JOIN ledger_entries AS e ON e.transaction_id = l.id
GROUP BY t.id
HAVING COUNT(DISTINCT l.id) <> 1 OR COUNT(e.id) <> 4;

CREATE VIEW transfer_settlement_errors AS
SELECT 'transfer' AS violation, f.id
FROM fund_transfers AS f
LEFT JOIN ledger_transactions AS l ON l.fund_transfer_id = f.id
LEFT JOIN ledger_entries AS e ON e.transaction_id = l.id
GROUP BY f.id
HAVING f.status = 'PENDING'
    OR COUNT(DISTINCT l.id) <> CASE WHEN f.status = 'COMPLETED' THEN 1 ELSE 0 END
    OR COUNT(e.id) <> CASE WHEN f.status = 'COMPLETED' THEN 2 ELSE 0 END;

CREATE VIEW reconciliation_errors AS
SELECT violation, id FROM account_errors
UNION ALL
SELECT violation, id FROM order_reserve_errors
UNION ALL
SELECT violation, id FROM order_fill_errors
UNION ALL
SELECT violation, id FROM ledger_entry_errors
UNION ALL
SELECT violation, id FROM trade_settlement_errors
UNION ALL
SELECT violation, id FROM transfer_settlement_errors;
