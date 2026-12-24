-- Выполняется в изолированной схеме до первой финансовой операции.
CREATE TABLE baseline AS SELECT id, balance FROM accounts;

CREATE VIEW account_snapshot AS
WITH reserved AS (
    SELECT account_id, SUM(remaining_amount) AS amount
    FROM reservations WHERE status = 'ACTIVE' GROUP BY account_id
), posted AS (
    SELECT account_id, SUM(amount) AS amount
    FROM ledger_entries WHERE balance_type = 'POSTED' GROUP BY account_id
)
SELECT a.id, a.balance, COALESCE(r.amount, 0) AS reserved,
    a.balance - COALESCE(r.amount, 0) AS available,
    COALESCE(b.balance, 0) AS initial, COALESCE(p.amount, 0) AS delta
FROM accounts AS a
LEFT JOIN baseline AS b USING (id)
LEFT JOIN reserved AS r ON r.account_id = a.id
LEFT JOIN posted AS p ON p.account_id = a.id;

CREATE VIEW reconciliation_errors AS
SELECT 'account' AS violation, id FROM account_snapshot
WHERE available < 0 OR balance <> initial + delta
UNION ALL
SELECT 'missing_account', b.id FROM baseline AS b
WHERE NOT EXISTS (SELECT FROM accounts WHERE id = b.id)
UNION ALL
SELECT 'order_reserve', o.id
FROM orders AS o
JOIN markets AS m ON m.id = o.market_id
LEFT JOIN reservations AS r ON r.order_id = o.id
LEFT JOIN accounts AS a ON a.id = r.account_id
WHERE o.filled_quantity NOT BETWEEN 0 AND o.quantity
    OR (o.status IN ('OPEN', 'PARTIALLY_FILLED')) IS DISTINCT FROM COALESCE(r.status = 'ACTIVE', FALSE)
    OR r.remaining_amount NOT BETWEEN 0 AND r.amount
    OR (r.status <> 'ACTIVE' AND r.remaining_amount <> 0)
    OR (r.status = 'ACTIVE' AND (
        r.remaining_amount <= 0 OR a.user_id IS DISTINCT FROM o.user_id
        OR a.asset_id <> CASE WHEN o.side = 'BUY' THEN m.quote_asset_id ELSE m.base_asset_id END
        OR r.remaining_amount <> CASE
            WHEN o.side = 'SELL' THEN o.quantity - o.filled_quantity
            WHEN o.order_type = 'LIMIT' THEN (o.quantity - o.filled_quantity) * o.price
            ELSE r.amount - COALESCE((
                SELECT SUM(price * quantity) FROM trades WHERE buy_order_id = o.id
            ), 0)
        END
    ))
UNION ALL
SELECT 'fill', o.id FROM orders AS o
WHERE o.filled_quantity <> COALESCE((
    SELECT SUM(t.quantity) FROM trades AS t WHERE t.buy_order_id = o.id OR t.sell_order_id = o.id
), 0)
UNION ALL
SELECT 'asset_entries', l.id
FROM ledger_transactions AS l
LEFT JOIN ledger_entries AS e ON e.transaction_id = l.id AND e.balance_type = 'POSTED'
LEFT JOIN accounts AS a ON a.id = e.account_id
GROUP BY l.id, a.asset_id
HAVING COUNT(e.id) <> 2 OR SUM(e.amount) <> 0
UNION ALL
SELECT 'trade', t.id FROM trades AS t
LEFT JOIN ledger_transactions AS l ON l.trade_id = t.id
LEFT JOIN ledger_entries AS e ON e.transaction_id = l.id
GROUP BY t.id
HAVING COUNT(DISTINCT l.id) <> 1 OR COUNT(e.id) <> 4
UNION ALL
SELECT 'transfer', f.id FROM fund_transfers AS f
LEFT JOIN ledger_transactions AS l ON l.fund_transfer_id = f.id
LEFT JOIN ledger_entries AS e ON e.transaction_id = l.id
GROUP BY f.id
HAVING f.status = 'PENDING'
    OR COUNT(DISTINCT l.id) <> CASE WHEN f.status = 'COMPLETED' THEN 1 ELSE 0 END
    OR COUNT(e.id) <> CASE WHEN f.status = 'COMPLETED' THEN 2 ELSE 0 END;
