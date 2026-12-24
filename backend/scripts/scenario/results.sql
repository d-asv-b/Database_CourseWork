-- При одном последовательном исполнителе порядок вставки задаёт логический номер.
WITH numbered_orders AS (
    SELECT o.*, ROW_NUMBER() OVER (ORDER BY o.id) AS position
    FROM orders AS o
), numbered_trades AS (
    SELECT t.*, ROW_NUMBER() OVER (ORDER BY t.id) AS position
    FROM trades AS t
), owners AS (
    SELECT a.id, u.email, s.symbol, a.account_type, a.balance
    FROM accounts AS a
    JOIN assets AS s ON s.id = a.asset_id
    LEFT JOIN users AS u ON u.id = a.user_id
)
SELECT json_build_object(
    'orders', ARRAY(
        SELECT json_build_array(u.email, o.side, o.order_type, o.quantity, o.price,
            o.filled_quantity, o.status, o.matching_pending)
        FROM numbered_orders AS o
        JOIN users AS u ON u.id = o.user_id
        ORDER BY o.position
    ),
    'trades', ARRAY(
        SELECT json_build_array(b.position, s.position, t.price, t.quantity)
        FROM numbered_trades AS t
        JOIN numbered_orders AS b ON b.id = t.buy_order_id
        JOIN numbered_orders AS s ON s.id = t.sell_order_id
        ORDER BY t.position
    ),
    'reservations', ARRAY(
        SELECT json_build_array(o.position, a.email, a.symbol, r.amount, r.remaining_amount, r.status)
        FROM reservations AS r
        JOIN numbered_orders AS o ON o.id = r.order_id
        JOIN owners AS a ON a.id = r.account_id
        ORDER BY o.position, a.symbol
    ),
    'ledger', ARRAY(
        SELECT json_build_array(t.position, l.type, a.email, a.symbol, a.account_type,
            e.balance_type, e.amount)
        FROM ledger_transactions AS l
        LEFT JOIN numbered_trades AS t ON t.id = l.trade_id
        LEFT JOIN ledger_entries AS e ON e.transaction_id = l.id
        LEFT JOIN owners AS a ON a.id = e.account_id
        ORDER BY t.position, l.type, a.email, a.symbol, a.account_type, e.balance_type, e.amount
    ),
    'balances', ARRAY(
        SELECT json_build_array(email, symbol, account_type, balance)
        FROM owners ORDER BY email, symbol, account_type
    )
);
