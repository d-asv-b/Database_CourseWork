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
    IF (SELECT count(*) FROM user_roles) <> 3 OR
        (SELECT balance FROM accounts WHERE user_id = 1 AND asset_id = 2) IS DISTINCT FROM 1000 OR
        (SELECT balance FROM accounts WHERE user_id = 2 AND asset_id = 1) IS DISTINCT FROM 0.1 OR
        NOT EXISTS (
            SELECT FROM markets
            WHERE id = 1 AND tick_size = 0.01 AND min_quantity = 0.001 AND status = 'ACTIVE'
        ) OR (
            SELECT array_agg(o.price ORDER BY o.price)
            FROM orders o
            JOIN reservations r ON r.order_id = o.id
            WHERE o.market_id = 1 AND o.user_id = 2 AND o.side = 'SELL'
                AND o.quantity = 0.01 AND NOT o.matching_pending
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
