-- Демо-установка симуляции (BTC/USDT и ETH/USDT).
-- ВНИМАНИЕ: скрипт создаёт локальное виртуальное финансирование
-- (SYSTEM-счета и демо-переводы) только для локальной демонстрации.
--
-- Команда для локальной БД exchange (нужно явное подтверждение):
--   psql -X -v ON_ERROR_STOP=1 -v demo_db=exchange -v allow_local_demo=yes -f scripts/setup_simulation_demo.sql
--
-- Команда для временной тестовой БД exchange_test_* (подтверждение не требуется):
--   psql -X -v ON_ERROR_STOP=1 -v demo_db="$PGDATABASE" -f scripts/setup_simulation_demo.sql
--
-- Свежая установка допускается только в состоянии STOPPED при seed IN (1, 42)
-- и interval_ms = 1000 (дефолт или demo); иначе скрипт отказывает без перезаписи.
-- snapshot balance_after фиксируется до депозитов и сверяется после них.
-- Повторный запуск идемпотентен и не начисляет средства дважды.

\set ON_ERROR_STOP on

\if :{?allow_local_demo}
\else
\set allow_local_demo no
\endif

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public, pg_temp;
SET LOCAL app.demo_db = :'demo_db';
SET LOCAL app.allow_local_demo = :'allow_local_demo';

CREATE TEMP TABLE setup_demo_system_snapshot (
    asset_symbol text PRIMARY KEY,
    account_id bigint NOT NULL,
    balance_before numeric(40, 20) NOT NULL,
    added numeric(40, 20) NOT NULL,
    balance_after numeric(40, 20) NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
    v_expected_db text := current_setting('app.demo_db', true);
    v_actual_db text := current_database();
    v_allow_local_demo text := current_setting('app.allow_local_demo', true);
    v_btc_asset bigint;
    v_usdt_asset bigint;
    v_eth_asset bigint;
    v_btc_market bigint;
    v_eth_market bigint;
    v_state text;
    v_seed bigint;
    v_interval integer;
    v_market_rows bigint;
    v_bot_rows bigint;
    v_fresh boolean;
    v_row record;
    v_asset_id bigint;
    v_user_id bigint;
    v_account_id bigint;
    v_system_account_id bigint;
    v_balance_before numeric(40, 20);
    v_balance_after numeric(40, 20);
    v_added numeric(40, 20);
    v_required numeric(40, 20);
    v_symbol text;
    v_transfer_id bigint;
    v_tx_id bigint;
BEGIN
    IF v_expected_db IS NULL OR v_expected_db = '' THEN
        RAISE EXCEPTION 'demo_db must be passed explicitly';
    END IF;
    IF v_actual_db <> v_expected_db THEN
        RAISE EXCEPTION 'demo_db (%) does not match current_database() (%)',
            v_expected_db, v_actual_db;
    END IF;
    IF v_actual_db = 'exchange' THEN
        IF lower(btrim(coalesce(v_allow_local_demo, ''))) <> 'yes' THEN
            RAISE EXCEPTION 'Refusing to modify exchange without explicit psql -v allow_local_demo=yes';
        END IF;
    ELSIF v_actual_db !~ '^exchange_test_[0-9]+_[0-9]+_[0-9]+$' THEN
        RAISE EXCEPTION 'Refusing to modify database % (expected exchange or exchange_test_N_N_N)',
            v_actual_db;
    END IF;

    PERFORM pg_advisory_xact_lock(480005);

    SELECT a.id INTO v_btc_asset FROM public.assets a WHERE a.symbol = 'BTC';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Asset BTC is missing';
    END IF;
    SELECT a.id INTO v_usdt_asset FROM public.assets a WHERE a.symbol = 'USDT';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Asset USDT is missing';
    END IF;
    SELECT a.id INTO v_eth_asset FROM public.assets a WHERE a.symbol = 'ETH';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Asset ETH is missing';
    END IF;

    -- BTC/USDT: tick 0.01, step/min 0.001. Existing ACTIVE market only.
    SELECT m.id INTO v_btc_market
    FROM public.markets m
    WHERE m.base_asset_id = v_btc_asset AND m.quote_asset_id = v_usdt_asset
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Existing BTC/USDT market is required';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM public.markets m
        WHERE m.id = v_btc_market
          AND m.status = 'ACTIVE'
          AND m.tick_size = 0.01
          AND m.quantity_step = 0.001
          AND m.min_quantity = 0.001
    ) THEN
        RAISE EXCEPTION 'BTC/USDT market % must be ACTIVE with the demo grid', v_btc_market;
    END IF;

    -- ETH/USDT: tick 0.001, step/min 0.01. Existing ACTIVE market only.
    SELECT m.id INTO v_eth_market
    FROM public.markets m
    WHERE m.base_asset_id = v_eth_asset AND m.quote_asset_id = v_usdt_asset
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Existing ETH/USDT market is required';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM public.markets m
        WHERE m.id = v_eth_market
          AND m.status = 'ACTIVE'
          AND m.tick_size = 0.001
          AND m.quantity_step = 0.01
          AND m.min_quantity = 0.01
    ) THEN
        RAISE EXCEPTION 'ETH/USDT market % must be ACTIVE with the demo grid', v_eth_market;
    END IF;

    -- Lock the singleton and require STOPPED; never overwrite RUNNING or PAUSED.
    SELECT c.state, c.seed, c.interval_ms
    INTO v_state, v_seed, v_interval
    FROM public.simulation_control c
    WHERE c.singleton
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'simulation_control row is missing';
    END IF;
    IF v_state <> 'STOPPED' THEN
        RAISE EXCEPTION 'simulation_control must be STOPPED before setup (current state is %)',
            v_state;
    END IF;

    SELECT count(*) INTO v_market_rows FROM public.simulation_markets;
    SELECT count(*) INTO v_bot_rows FROM public.simulation_bots;
    IF v_market_rows = 0 AND v_bot_rows = 0 THEN
        v_fresh := true;
    ELSIF v_market_rows > 0 AND v_bot_rows > 0 THEN
        v_fresh := false;
    ELSE
        RAISE EXCEPTION 'simulation_markets/simulation_bots are partially populated';
    END IF;

    IF v_fresh THEN
        IF v_seed NOT IN (1, 42) OR v_interval <> 1000 THEN
            RAISE EXCEPTION 'Fresh setup requires seed IN (1, 42) and interval_ms = 1000 (current seed = %, interval_ms = %)',
                v_seed, v_interval;
        END IF;
        UPDATE public.simulation_control
        SET seed = 42, interval_ms = 1000
        WHERE singleton AND state = 'STOPPED';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'simulation_control is not STOPPED';
        END IF;
    ELSE
        IF v_seed <> 42 OR v_interval <> 1000 THEN
            RAISE EXCEPTION 'simulation_control differs from the demo configuration (collision)';
        END IF;
    END IF;

    IF v_fresh THEN
        IF EXISTS (
            SELECT 1 FROM public.users u
            WHERE u.email IN (
                'sim-btc-maker@demo.invalid',
                'sim-btc-taker@demo.invalid',
                'sim-eth-maker@demo.invalid',
                'sim-eth-taker@demo.invalid'
            )
        ) THEN
            RAISE EXCEPTION 'A demo user email already exists (collision)';
        END IF;

        IF EXISTS (
            SELECT 1 FROM public.fund_transfers f
            WHERE f.request_key IN (
                'sim-demo:btc-maker:usdt', 'sim-demo:btc-maker:btc',
                'sim-demo:btc-taker:usdt', 'sim-demo:btc-taker:btc',
                'sim-demo:eth-maker:usdt', 'sim-demo:eth-maker:eth',
                'sim-demo:eth-taker:usdt', 'sim-demo:eth-taker:eth'
            )
        ) THEN
            RAISE EXCEPTION 'A demo transfer request_key already exists (collision)';
        END IF;

        IF NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.name = 'TRADER') THEN
            RAISE EXCEPTION 'Role TRADER is missing';
        END IF;

        FOR v_row IN
            SELECT * FROM (VALUES
                ('sim-btc-maker@demo.invalid', 'Sim BTC Maker'),
                ('sim-btc-taker@demo.invalid', 'Sim BTC Taker'),
                ('sim-eth-maker@demo.invalid', 'Sim ETH Maker'),
                ('sim-eth-taker@demo.invalid', 'Sim ETH Taker')
            ) AS t(email, name)
        LOOP
            INSERT INTO public.users (email, name, pwd_hash, status)
            VALUES (v_row.email, v_row.name, '!', 'ACTIVE')
            RETURNING id INTO v_user_id;

            INSERT INTO public.user_roles (user_id, role_id)
            SELECT v_user_id, r.id FROM public.roles r WHERE r.name = 'TRADER';
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Could not assign TRADER role to %', v_row.email;
            END IF;
        END LOOP;

        FOR v_row IN
            SELECT * FROM (VALUES
                ('sim-btc-maker@demo.invalid', 'USDT'),
                ('sim-btc-maker@demo.invalid', 'BTC'),
                ('sim-btc-taker@demo.invalid', 'USDT'),
                ('sim-btc-taker@demo.invalid', 'BTC'),
                ('sim-eth-maker@demo.invalid', 'USDT'),
                ('sim-eth-maker@demo.invalid', 'ETH'),
                ('sim-eth-taker@demo.invalid', 'USDT'),
                ('sim-eth-taker@demo.invalid', 'ETH')
            ) AS t(email, asset_symbol)
        LOOP
            SELECT u.id INTO v_user_id FROM public.users u WHERE u.email = v_row.email;
            SELECT a.id INTO v_asset_id FROM public.assets a WHERE a.symbol = v_row.asset_symbol;
            INSERT INTO public.accounts (user_id, asset_id, account_type, balance)
            VALUES (v_user_id, v_asset_id, 'USER', 0)
            RETURNING id INTO v_account_id;
        END LOOP;

        -- SYSTEM BTC uses only existing coverage; ETH/USDT receive only the shortfall.
        FOR v_row IN
            SELECT * FROM (VALUES
                ('BTC', 0.2::numeric(40, 20), true),
                ('ETH', 2::numeric(40, 20), false),
                ('USDT', 20000::numeric(40, 20), false)
            ) AS t(asset_symbol, required_balance, existing_only)
        LOOP
            v_symbol := v_row.asset_symbol;
            v_required := v_row.required_balance;
            SELECT a.id INTO v_asset_id FROM public.assets a WHERE a.symbol = v_symbol;

            SELECT a.id, a.balance
            INTO v_system_account_id, v_balance_before
            FROM public.accounts a
            WHERE a.user_id IS NULL AND a.asset_id = v_asset_id AND a.account_type = 'SYSTEM'
            FOR UPDATE;
            IF NOT FOUND THEN
                IF v_row.existing_only THEN
                    RAISE EXCEPTION 'Existing SYSTEM % account is required', v_symbol;
                END IF;
                INSERT INTO public.accounts (asset_id, account_type, balance)
                VALUES (v_asset_id, 'SYSTEM', 0)
                RETURNING id, balance INTO v_system_account_id, v_balance_before;
            END IF;

            IF v_row.existing_only THEN
                IF v_balance_before < v_required THEN
                    RAISE EXCEPTION 'Existing SYSTEM % balance % does not cover required %',
                        v_symbol, v_balance_before, v_required;
                END IF;
                v_added := 0;
            ELSE
                IF v_balance_before < v_required THEN
                    v_added := v_required - v_balance_before;
                ELSE
                    v_added := 0;
                END IF;
            END IF;

            IF v_added > 0 THEN
                UPDATE public.accounts
                SET balance = balance + v_added
                WHERE id = v_system_account_id;
            END IF;

            v_balance_after := v_balance_before + v_added;
            INSERT INTO pg_temp.setup_demo_system_snapshot (
                asset_symbol, account_id, balance_before, added, balance_after
            )
            VALUES (v_symbol, v_system_account_id, v_balance_before, v_added, v_balance_after);
        END LOOP;

        FOR v_row IN
            SELECT * FROM (VALUES
                ('sim-btc-maker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:btc-maker:usdt'),
                ('sim-btc-maker@demo.invalid', 'BTC', 0.1::numeric(40, 20), 'sim-demo:btc-maker:btc'),
                ('sim-btc-taker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:btc-taker:usdt'),
                ('sim-btc-taker@demo.invalid', 'BTC', 0.1::numeric(40, 20), 'sim-demo:btc-taker:btc'),
                ('sim-eth-maker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:eth-maker:usdt'),
                ('sim-eth-maker@demo.invalid', 'ETH', 1::numeric(40, 20), 'sim-demo:eth-maker:eth'),
                ('sim-eth-taker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:eth-taker:usdt'),
                ('sim-eth-taker@demo.invalid', 'ETH', 1::numeric(40, 20), 'sim-demo:eth-taker:eth')
            ) AS t(email, asset_symbol, amount, request_key)
        LOOP
            SELECT u.id INTO v_user_id FROM public.users u WHERE u.email = v_row.email;
            SELECT a.id INTO v_asset_id FROM public.assets a WHERE a.symbol = v_row.asset_symbol;

            SELECT a.id INTO v_account_id
            FROM public.accounts a
            WHERE a.user_id = v_user_id AND a.asset_id = v_asset_id AND a.account_type = 'USER'
            FOR UPDATE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Demo USER account is missing for % %', v_row.email, v_row.asset_symbol;
            END IF;

            SELECT a.id INTO v_system_account_id
            FROM public.accounts a
            WHERE a.user_id IS NULL AND a.asset_id = v_asset_id AND a.account_type = 'SYSTEM'
            FOR UPDATE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'SYSTEM account is missing for %', v_row.asset_symbol;
            END IF;

            INSERT INTO public.fund_transfers (
                account_id, direction, amount, request_key, status, created_at, completed_at
            )
            VALUES (
                v_account_id, 'DEPOSIT', v_row.amount, v_row.request_key,
                'COMPLETED', now(), clock_timestamp()
            )
            RETURNING id INTO v_transfer_id;

            INSERT INTO public.ledger_transactions (type, trade_id, fund_transfer_id)
            VALUES ('DEPOSIT', NULL, v_transfer_id)
            RETURNING id INTO v_tx_id;

            INSERT INTO public.ledger_entries (transaction_id, account_id, balance_type, amount)
            VALUES
                (v_tx_id, v_account_id, 'POSTED', v_row.amount),
                (v_tx_id, v_system_account_id, 'POSTED', -v_row.amount);

            UPDATE public.accounts SET balance = balance + v_row.amount WHERE id = v_account_id;
            UPDATE public.accounts SET balance = balance - v_row.amount WHERE id = v_system_account_id;
        END LOOP;

        INSERT INTO public.simulation_markets (
            market_id, reference_price, spread_ticks, jitter_ticks, extra_quantity_steps
        )
        VALUES
            (v_btc_market, 50000, 10, 5, 0),
            (v_eth_market, 3415.5, 10, 5, 0);

        INSERT INTO public.simulation_bots (
            user_id, market_id, strategy, buy_weight, cancel_weight
        )
        SELECT u.id, b.market_id, b.strategy, b.buy_weight, b.cancel_weight
        FROM (VALUES
            ('sim-btc-maker@demo.invalid', v_btc_market, 'MAKER', 5000, 1000),
            ('sim-btc-taker@demo.invalid', v_btc_market, 'TAKER', 5000, 0),
            ('sim-eth-maker@demo.invalid', v_eth_market, 'MAKER', 5000, 1000),
            ('sim-eth-taker@demo.invalid', v_eth_market, 'TAKER', 5000, 0)
        ) AS b(email, market_id, strategy, buy_weight, cancel_weight)
        JOIN public.users u ON u.email = b.email;
    END IF;

    -- Common strict validation: fresh bootstrap and repeat must match exactly.
    IF EXISTS (
        SELECT 1
        FROM (VALUES
            ('sim-btc-maker@demo.invalid', 'Sim BTC Maker'),
            ('sim-btc-taker@demo.invalid', 'Sim BTC Taker'),
            ('sim-eth-maker@demo.invalid', 'Sim ETH Maker'),
            ('sim-eth-taker@demo.invalid', 'Sim ETH Taker')
        ) AS e(email, name)
        LEFT JOIN public.users u
            ON u.email = e.email
           AND u.name = e.name
           AND u.pwd_hash = '!'
           AND u.status = 'ACTIVE'
        WHERE u.id IS NULL
    ) THEN
        RAISE EXCEPTION 'Demo user is missing or differs (collision)';
    END IF;

    IF (
        SELECT count(*)
        FROM public.users u
        JOIN public.user_roles ur ON ur.user_id = u.id
        JOIN public.roles r ON r.id = ur.role_id
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid', 'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid', 'sim-eth-taker@demo.invalid'
        ) AND r.name = 'TRADER'
    ) <> 4 OR EXISTS (
        SELECT 1
        FROM public.users u
        JOIN public.user_roles ur ON ur.user_id = u.id
        JOIN public.roles r ON r.id = ur.role_id
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid', 'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid', 'sim-eth-taker@demo.invalid'
        ) AND r.name <> 'TRADER'
    ) THEN
        RAISE EXCEPTION 'Demo users must have only the TRADER role (collision)';
    END IF;

    IF (
        SELECT count(*)
        FROM public.accounts a
        JOIN public.users u ON u.id = a.user_id
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid', 'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid', 'sim-eth-taker@demo.invalid'
        )
    ) <> 8 THEN
        RAISE EXCEPTION 'Demo users have unexpected accounts (collision)';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM (VALUES
            ('sim-btc-maker@demo.invalid', 'USDT'),
            ('sim-btc-maker@demo.invalid', 'BTC'),
            ('sim-btc-taker@demo.invalid', 'USDT'),
            ('sim-btc-taker@demo.invalid', 'BTC'),
            ('sim-eth-maker@demo.invalid', 'USDT'),
            ('sim-eth-maker@demo.invalid', 'ETH'),
            ('sim-eth-taker@demo.invalid', 'USDT'),
            ('sim-eth-taker@demo.invalid', 'ETH')
        ) AS e(email, asset_symbol)
        LEFT JOIN public.users u ON u.email = e.email
        LEFT JOIN public.assets ast ON ast.symbol = e.asset_symbol
        LEFT JOIN public.accounts a
            ON a.user_id = u.id AND a.asset_id = ast.id AND a.account_type = 'USER'
        WHERE a.id IS NULL
    ) THEN
        RAISE EXCEPTION 'Demo account is missing (collision)';
    END IF;

    IF (SELECT count(*) FROM public.simulation_markets) <> 2 THEN
        RAISE EXCEPTION 'simulation_markets is not exactly the demo setup (collision)';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM (VALUES
            (v_btc_market, 50000::numeric, 10, 5, 0),
            (v_eth_market, 3415.5::numeric, 10, 5, 0)
        ) AS e(market_id, reference_price, spread_ticks, jitter_ticks, extra_quantity_steps)
        FULL JOIN public.simulation_markets s ON s.market_id = e.market_id
        WHERE e.market_id IS NULL
           OR s.market_id IS NULL
           OR s.reference_price IS DISTINCT FROM e.reference_price
           OR s.spread_ticks IS DISTINCT FROM e.spread_ticks
           OR s.jitter_ticks IS DISTINCT FROM e.jitter_ticks
           OR s.extra_quantity_steps IS DISTINCT FROM e.extra_quantity_steps
    ) THEN
        RAISE EXCEPTION 'simulation_markets differs from the demo setup (collision)';
    END IF;

    IF (SELECT count(*) FROM public.simulation_bots) <> 4 THEN
        RAISE EXCEPTION 'simulation_bots is not exactly the demo setup (collision)';
    END IF;
    IF EXISTS (
        WITH expected(market_id, email, strategy, buy_weight, cancel_weight) AS (
            VALUES
                (v_btc_market, 'sim-btc-maker@demo.invalid', 'MAKER', 5000, 1000),
                (v_btc_market, 'sim-btc-taker@demo.invalid', 'TAKER', 5000, 0),
                (v_eth_market, 'sim-eth-maker@demo.invalid', 'MAKER', 5000, 1000),
                (v_eth_market, 'sim-eth-taker@demo.invalid', 'TAKER', 5000, 0)
        ),
        resolved AS (
            SELECT e.market_id, e.strategy, e.buy_weight, e.cancel_weight, u.id AS user_id
            FROM expected e
            JOIN public.users u ON u.email = e.email
        )
        SELECT 1
        FROM resolved r
        FULL JOIN public.simulation_bots b
            ON b.market_id = r.market_id AND b.user_id = r.user_id
        WHERE r.market_id IS NULL
           OR b.market_id IS NULL
           OR b.strategy IS DISTINCT FROM r.strategy
           OR b.buy_weight IS DISTINCT FROM r.buy_weight
           OR b.cancel_weight IS DISTINCT FROM r.cancel_weight
    ) THEN
        RAISE EXCEPTION 'simulation_bots differs from the demo setup (collision)';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.accounts a
        WHERE a.user_id IS NULL AND a.asset_id = v_btc_asset AND a.account_type = 'SYSTEM'
    ) OR NOT EXISTS (
        SELECT 1 FROM public.accounts a
        WHERE a.user_id IS NULL AND a.asset_id = v_eth_asset AND a.account_type = 'SYSTEM'
    ) OR NOT EXISTS (
        SELECT 1 FROM public.accounts a
        WHERE a.user_id IS NULL AND a.asset_id = v_usdt_asset AND a.account_type = 'SYSTEM'
    ) THEN
        RAISE EXCEPTION 'A demo SYSTEM account is missing';
    END IF;

    IF (
        SELECT count(*)
        FROM public.fund_transfers f
        JOIN public.accounts a ON a.id = f.account_id
        JOIN public.users u ON u.id = a.user_id
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid', 'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid', 'sim-eth-taker@demo.invalid'
        )
    ) <> 8 THEN
        RAISE EXCEPTION 'Demo accounts have unexpected fund_transfers (collision)';
    END IF;

    IF EXISTS (
        WITH expected(email, asset_symbol, amount, request_key) AS (
            VALUES
                ('sim-btc-maker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:btc-maker:usdt'),
                ('sim-btc-maker@demo.invalid', 'BTC', 0.1::numeric(40, 20), 'sim-demo:btc-maker:btc'),
                ('sim-btc-taker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:btc-taker:usdt'),
                ('sim-btc-taker@demo.invalid', 'BTC', 0.1::numeric(40, 20), 'sim-demo:btc-taker:btc'),
                ('sim-eth-maker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:eth-maker:usdt'),
                ('sim-eth-maker@demo.invalid', 'ETH', 1::numeric(40, 20), 'sim-demo:eth-maker:eth'),
                ('sim-eth-taker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:eth-taker:usdt'),
                ('sim-eth-taker@demo.invalid', 'ETH', 1::numeric(40, 20), 'sim-demo:eth-taker:eth')
        ),
        resolved AS (
            SELECT e.email, e.asset_symbol, e.amount, e.request_key,
                   u.id AS user_id, ast.id AS asset_id,
                   acc.id AS account_id, sys.id AS system_account_id
            FROM expected e
            JOIN public.users u ON u.email = e.email
            JOIN public.assets ast ON ast.symbol = e.asset_symbol
            JOIN public.accounts acc
                ON acc.user_id = u.id AND acc.asset_id = ast.id AND acc.account_type = 'USER'
            JOIN public.accounts sys
                ON sys.user_id IS NULL AND sys.asset_id = ast.id AND sys.account_type = 'SYSTEM'
        ),
        mismatched AS (
            SELECT r.*
            FROM resolved r
            LEFT JOIN public.fund_transfers f
                ON f.account_id = r.account_id AND f.request_key = r.request_key
            WHERE f.id IS NULL
               OR f.direction <> 'DEPOSIT'
               OR f.amount <> r.amount
               OR f.status <> 'COMPLETED'
               OR f.completed_at IS NULL
               OR f.completed_at < f.created_at
        )
        SELECT 1 FROM mismatched
    ) THEN
        RAISE EXCEPTION 'Demo fund_transfers differ from the demo setup (collision)';
    END IF;

    IF EXISTS (
        WITH expected(email, asset_symbol, amount, request_key) AS (
            VALUES
                ('sim-btc-maker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:btc-maker:usdt'),
                ('sim-btc-maker@demo.invalid', 'BTC', 0.1::numeric(40, 20), 'sim-demo:btc-maker:btc'),
                ('sim-btc-taker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:btc-taker:usdt'),
                ('sim-btc-taker@demo.invalid', 'BTC', 0.1::numeric(40, 20), 'sim-demo:btc-taker:btc'),
                ('sim-eth-maker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:eth-maker:usdt'),
                ('sim-eth-maker@demo.invalid', 'ETH', 1::numeric(40, 20), 'sim-demo:eth-maker:eth'),
                ('sim-eth-taker@demo.invalid', 'USDT', 5000::numeric(40, 20), 'sim-demo:eth-taker:usdt'),
                ('sim-eth-taker@demo.invalid', 'ETH', 1::numeric(40, 20), 'sim-demo:eth-taker:eth')
        ),
        resolved AS (
            SELECT e.email, e.asset_symbol, e.amount, e.request_key,
                   u.id AS user_id, ast.id AS asset_id,
                   acc.id AS account_id, sys.id AS system_account_id
            FROM expected e
            JOIN public.users u ON u.email = e.email
            JOIN public.assets ast ON ast.symbol = e.asset_symbol
            JOIN public.accounts acc
                ON acc.user_id = u.id AND acc.asset_id = ast.id AND acc.account_type = 'USER'
            JOIN public.accounts sys
                ON sys.user_id IS NULL AND sys.asset_id = ast.id AND sys.account_type = 'SYSTEM'
        ),
        deposits AS (
            SELECT r.*, f.id AS transfer_id
            FROM resolved r
            JOIN public.fund_transfers f
                ON f.account_id = r.account_id AND f.request_key = r.request_key
        )
        SELECT 1
        FROM deposits d
        WHERE (SELECT count(*)
               FROM public.ledger_transactions l
               WHERE l.fund_transfer_id = d.transfer_id
                 AND l.type = 'DEPOSIT'
                 AND l.trade_id IS NULL) <> 1
           OR (SELECT count(*)
               FROM public.ledger_transactions l
               WHERE l.fund_transfer_id = d.transfer_id) <> 1
           OR (SELECT count(*)
               FROM public.ledger_entries e
               JOIN public.ledger_transactions l ON l.id = e.transaction_id
               WHERE l.fund_transfer_id = d.transfer_id) <> 2
           OR NOT EXISTS (
               SELECT 1
               FROM public.ledger_entries e
               JOIN public.ledger_transactions l ON l.id = e.transaction_id
               WHERE l.fund_transfer_id = d.transfer_id
                 AND e.account_id = d.account_id
                 AND e.balance_type = 'POSTED'
                 AND e.amount = d.amount
           )
           OR NOT EXISTS (
               SELECT 1
               FROM public.ledger_entries e
               JOIN public.ledger_transactions l ON l.id = e.transaction_id
               WHERE l.fund_transfer_id = d.transfer_id
                 AND e.account_id = d.system_account_id
                 AND e.balance_type = 'POSTED'
                 AND e.amount = -d.amount
           )
    ) THEN
        RAISE EXCEPTION 'Demo DEPOSIT ledger entries differ from the C06 schema (collision)';
    END IF;

    -- Generated demo accounts started at zero, so their balance must equal posted ledger delta.
    IF EXISTS (
        SELECT 1
        FROM public.accounts a
        JOIN public.users u ON u.id = a.user_id
        LEFT JOIN LATERAL (
            SELECT COALESCE(sum(e.amount), 0) AS delta
            FROM public.ledger_entries e
            WHERE e.account_id = a.id AND e.balance_type = 'POSTED'
        ) d ON true
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid', 'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid', 'sim-eth-taker@demo.invalid'
        )
        AND a.balance <> d.delta
    ) THEN
        RAISE EXCEPTION 'Demo account balances do not reconcile with ledger entries';
    END IF;

    IF v_fresh THEN
        FOR v_row IN
            SELECT s.asset_symbol, s.account_id, s.balance_after,
                   CASE s.asset_symbol
                       WHEN 'BTC' THEN 0.2::numeric(40, 20)
                       WHEN 'ETH' THEN 2::numeric(40, 20)
                       WHEN 'USDT' THEN 20000::numeric(40, 20)
                   END AS required_deposits
            FROM pg_temp.setup_demo_system_snapshot s
        LOOP
            SELECT a.balance INTO v_balance_after
            FROM public.accounts a WHERE a.id = v_row.account_id;
            IF v_balance_after <> v_row.balance_after - v_row.required_deposits THEN
                RAISE EXCEPTION 'SYSTEM % balance % does not match snapshot after deposits %',
                    v_row.asset_symbol, v_balance_after,
                    v_row.balance_after - v_row.required_deposits;
            END IF;
        END LOOP;
    ELSE
        FOR v_row IN
            SELECT * FROM (VALUES ('BTC'), ('ETH'), ('USDT')) AS t(asset_symbol)
        LOOP
            SELECT a.id INTO v_asset_id
            FROM public.assets a WHERE a.symbol = v_row.asset_symbol;
            SELECT a.id, a.balance
            INTO v_system_account_id, v_balance_before
            FROM public.accounts a
            WHERE a.user_id IS NULL AND a.asset_id = v_asset_id AND a.account_type = 'SYSTEM';
            IF NOT FOUND THEN
                RAISE EXCEPTION 'SYSTEM account is missing for %', v_row.asset_symbol;
            END IF;
            INSERT INTO pg_temp.setup_demo_system_snapshot (
                asset_symbol, account_id, balance_before, added, balance_after
            )
            VALUES (
                v_row.asset_symbol, v_system_account_id,
                v_balance_before, 0, v_balance_before
            );
        END LOOP;
    END IF;
END
$$;

SELECT
    asset_symbol AS asset,
    account_id AS system_account_id,
    balance_before,
    added,
    balance_after
FROM pg_temp.setup_demo_system_snapshot
ORDER BY CASE asset_symbol
    WHEN 'BTC' THEN 1
    WHEN 'ETH' THEN 2
    WHEN 'USDT' THEN 3
END;

COMMIT;
