\set ON_ERROR_STOP on
\ir require_database.sql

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

CREATE TEMP VIEW fixture_accounts AS
SELECT a.id, a.user_id, u.email, t.symbol, a.account_type, a.balance
FROM accounts a
JOIN assets t ON t.id = a.asset_id
LEFT JOIN users u ON u.id = a.user_id;

DO $$
DECLARE
    market bigint;
BEGIN
    IF (SELECT count(*) FROM user_roles) <> 3 OR EXISTS (
        SELECT FROM (VALUES
            ('buyer@example.test', 'TRADER'),
            ('seller@example.test', 'TRADER'),
            ('admin@example.test', 'ADMIN')
        ) AS expected(email, role_name)
        WHERE NOT EXISTS (
            SELECT FROM users u
            JOIN user_roles ur ON ur.user_id = u.id
            JOIN roles r ON r.id = ur.role_id
            WHERE u.email = expected.email AND r.name = expected.role_name
        )
    ) THEN
        RAISE EXCEPTION 'Unexpected fixture users or roles';
    END IF;

    SELECT m.id INTO market
    FROM markets m
    JOIN assets b ON b.id = m.base_asset_id
    JOIN assets q ON q.id = m.quote_asset_id
    WHERE b.symbol = 'BTC' AND q.symbol = 'USDT'
        AND m.tick_size = 0.01 AND m.quantity_step = 0.001
        AND m.min_quantity = 0.001 AND m.status = 'ACTIVE';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid BTC/USDT market';
    END IF;

    IF NOT EXISTS (
        SELECT FROM fixture_accounts
        WHERE email = 'buyer@example.test' AND symbol = 'USDT' AND balance = 1000
    ) OR NOT EXISTS (
        SELECT FROM fixture_accounts
        WHERE email = 'seller@example.test' AND symbol = 'BTC' AND balance = 0.1
    ) OR NOT EXISTS (
        SELECT FROM fixture_accounts
        WHERE account_type = 'SYSTEM' AND symbol = 'USDT' AND balance = 10000
    ) THEN
        RAISE EXCEPTION 'Missing account or incorrect starting balance';
    END IF;

    IF (SELECT count(*) FROM orders) <> 2 OR (
        SELECT array_agg(o.price ORDER BY o.price)
        FROM orders o
        JOIN reservations r ON r.order_id = o.id
        JOIN fixture_accounts a ON a.id = r.account_id AND a.user_id = o.user_id
        WHERE o.market_id = market AND a.email = 'seller@example.test' AND a.symbol = 'BTC'
            AND o.side = 'SELL' AND o.order_type = 'LIMIT' AND o.status = 'OPEN'
            AND o.quantity = 0.01 AND o.filled_quantity = 0 AND NOT o.matching_pending
            AND r.status = 'ACTIVE' AND r.amount = o.quantity AND r.remaining_amount = o.quantity
    ) IS DISTINCT FROM ARRAY[30000, 30100]::numeric[] THEN
        RAISE EXCEPTION 'Invalid BTC/USDT asks or seller reservations';
    END IF;
END
$$;

CREATE FUNCTION pg_temp.simulate(seed double precision) RETURNS numeric[]
LANGUAGE plpgsql AS $$
DECLARE
    command record;
    amount numeric;
    trace numeric[] := '{}';
    buyer_account bigint;
    system_account bigint;
    buyer_balance numeric;
    initial_total numeric;
BEGIN
    PERFORM pg_temp.check_baseline();
    SELECT id INTO STRICT buyer_account FROM fixture_accounts
    WHERE symbol = 'USDT' AND email = 'buyer@example.test';
    SELECT id INTO STRICT system_account FROM fixture_accounts
    WHERE symbol = 'USDT' AND account_type = 'SYSTEM';
    SELECT sum(balance) INTO initial_total FROM fixture_accounts WHERE symbol = 'USDT';

    PERFORM setseed(seed);
    FOR command IN
        SELECT * FROM (VALUES (1, 1), (2, -1), (3, 1)) AS commands(step, direction)
        ORDER BY step
    LOOP
        amount := command.direction * (1 + floor(random() * 10)::integer);
        UPDATE accounts SET balance = balance - amount WHERE id = system_account;
        UPDATE accounts SET balance = balance + amount WHERE id = buyer_account
        RETURNING balance INTO STRICT buyer_balance;

        IF (SELECT sum(balance) FROM fixture_accounts WHERE symbol = 'USDT')
            IS DISTINCT FROM initial_total THEN
            RAISE EXCEPTION 'USDT total changed at step %', command.step;
        END IF;
        trace := array_append(trace, buyer_balance);
    END LOOP;
    RETURN trace;
END
$$;

-- Один и тот же набор переводов с откатом каждого прогона.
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
