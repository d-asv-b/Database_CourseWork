\set ON_ERROR_STOP on
\ir require_database.sql

-- Один и тот же набор переводов с откатом каждого прогона.
CREATE FUNCTION pg_temp.check_baseline() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT FROM fixture.baseline b
        FULL JOIN accounts a USING (id)
        WHERE a.balance IS DISTINCT FROM b.balance
    ) THEN
        RAISE EXCEPTION 'Account balances differ from baseline';
    END IF;
END
$$;

CREATE FUNCTION pg_temp.simulate(seed double precision) RETURNS numeric[]
LANGUAGE plpgsql AS $$
DECLARE
    command record;
    amount numeric;
    trace numeric[] := '{}';
    buyer_balance numeric;
BEGIN
    PERFORM pg_temp.check_baseline();
    PERFORM setseed(seed);

    FOR command IN
        SELECT * FROM (VALUES (1, 1), (2, -1), (3, 1)) AS commands(step, direction)
        ORDER BY step
    LOOP
        amount := command.direction * (1 + floor(random() * 10)::integer);
        UPDATE accounts SET balance = balance - amount
        WHERE asset_id = 2 AND account_type = 'SYSTEM';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Missing system USDT account';
        END IF;

        UPDATE accounts SET balance = balance + amount
        WHERE asset_id = 2 AND user_id = 1
        RETURNING balance INTO STRICT buyer_balance;
        trace := array_append(trace, buyer_balance);
    END LOOP;
    RETURN trace;
END
$$;

DO $$
BEGIN
    IF (
        SELECT array_agg(r.name::text ORDER BY ur.user_id, r.name)
        FROM user_roles ur
        JOIN roles r ON r.id = ur.role_id
    ) IS DISTINCT FROM ARRAY['TRADER', 'TRADER', 'ADMIN'] OR
        (SELECT count(DISTINCT user_id) FROM user_roles) <> 3 OR
        (SELECT symbol FROM assets WHERE id = 1) IS DISTINCT FROM 'BTC' OR
        (SELECT symbol FROM assets WHERE id = 2) IS DISTINCT FROM 'USDT' OR
        (SELECT balance FROM accounts WHERE user_id = 1 AND asset_id = 2) IS DISTINCT FROM 1000 OR
        (SELECT balance FROM accounts WHERE user_id = 2 AND asset_id = 1) IS DISTINCT FROM 0.1 OR
        NOT EXISTS (
            SELECT FROM markets
            WHERE id = 1 AND base_asset_id = 1 AND quote_asset_id = 2
                AND tick_size = 0.01 AND quantity_step = 0.001
                AND min_quantity = 0.001 AND status = 'ACTIVE'
        ) OR (
            SELECT array_agg(o.price ORDER BY o.price)
            FROM orders o
            JOIN reservations r ON r.order_id = o.id
            WHERE o.market_id = 1 AND o.user_id = 2 AND o.side = 'SELL'
                AND o.order_type = 'LIMIT' AND o.status = 'OPEN'
                AND o.quantity = 0.01 AND o.filled_quantity = 0 AND NOT o.matching_pending
                AND r.status = 'ACTIVE' AND r.amount = o.quantity
                AND r.remaining_amount = o.quantity AND r.account_id = 3
        ) IS DISTINCT FROM ARRAY[30000, 30100]::numeric[]
    THEN
        RAISE EXCEPTION 'Invalid trading fixture';
    END IF;
END
$$;

BEGIN;
SELECT pg_temp.simulate(0.09) AS first_trace \gset
ROLLBACK;

BEGIN;
SELECT pg_temp.simulate(0.09) AS second_trace \gset
ROLLBACK;

SELECT pg_temp.check_baseline();
SELECT :'first_trace' = :'second_trace' AS reproducible \gset
\if :reproducible
    \echo 'Replay and baseline checks passed'
\else
    DO $$ BEGIN RAISE EXCEPTION 'Simulation traces differ'; END $$;
\endif
