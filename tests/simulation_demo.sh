#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

psql -X -v ON_ERROR_STOP=1 -f tests/require_database.sql

# Демо-рынок ETH/USDT поверх общего seed: ETH 18 знаков, SYSTEM ETH без средств.
# Посторонний перевод и заявки из seed не должны мешать проверкам демо-сценария.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO assets (symbol, name, decimals)
VALUES ('ETH', 'Ethereum', 18);

SELECT id AS eth FROM assets WHERE symbol = 'ETH' \gset
SELECT id AS usdt FROM assets WHERE symbol = 'USDT' \gset

INSERT INTO markets (
    base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
)
VALUES (:eth, :usdt, 0.001, 0.01, 0.01, 'ACTIVE');

INSERT INTO accounts (asset_id, account_type, balance)
VALUES (:eth, 'SYSTEM', 0);

SELECT a.id AS buyer_usdt, sys.id AS system_usdt
FROM accounts AS a
JOIN users AS u ON u.id = a.user_id
JOIN assets AS ast ON ast.id = a.asset_id AND ast.symbol = 'USDT'
JOIN accounts AS sys
    ON sys.user_id IS NULL AND sys.account_type = 'SYSTEM'
JOIN assets AS sast ON sast.id = sys.asset_id AND sast.symbol = 'USDT'
WHERE u.email = 'buyer@example.test' \gset

INSERT INTO fund_transfers (
    account_id, direction, amount, request_key, status, created_at, completed_at
)
VALUES (
    :buyer_usdt, 'DEPOSIT', 100, 'seed:buyer:usdt-topup',
    'COMPLETED', now(), clock_timestamp()
)
RETURNING id AS unrelated_transfer \gset

INSERT INTO ledger_transactions (type, fund_transfer_id)
VALUES ('DEPOSIT', :unrelated_transfer)
RETURNING id AS unrelated_tx \gset

INSERT INTO ledger_entries (transaction_id, account_id, balance_type, amount)
VALUES
    (:unrelated_tx, :buyer_usdt, 'POSTED', 100),
    (:unrelated_tx, :system_usdt, 'POSTED', -100);

UPDATE accounts SET balance = balance + 100 WHERE id = :buyer_usdt;
UPDATE accounts SET balance = balance - 100 WHERE id = :system_usdt;
SQL

snapshot() {
    psql -X -q -A -t -v ON_ERROR_STOP=1 <<'SQL'
SELECT jsonb_build_object(
    'accounts', (
        SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id), '[]'::jsonb) FROM accounts AS a
    ),
    'users', (
        SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY u.id), '[]'::jsonb) FROM users AS u
    ),
    'user_roles', (
        SELECT coalesce(jsonb_agg(to_jsonb(ur) ORDER BY ur.user_id, ur.role_id), '[]'::jsonb)
        FROM user_roles AS ur
    ),
    'markets', (
        SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id), '[]'::jsonb) FROM markets AS m
    ),
    'fund_transfers', (
        SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY f.id), '[]'::jsonb) FROM fund_transfers AS f
    ),
    'ledger_transactions', (
        SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]'::jsonb)
        FROM ledger_transactions AS l
    ),
    'ledger_entries', (
        SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id), '[]'::jsonb)
        FROM ledger_entries AS e
    ),
    'simulation_control', (SELECT to_jsonb(c) FROM simulation_control AS c),
    'simulation_markets', (
        SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.market_id), '[]'::jsonb)
        FROM simulation_markets AS s
    ),
    'simulation_bots', (
        SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.market_id, b.user_id), '[]'::jsonb)
        FROM simulation_bots AS b
    )
)::text;
SQL
}

demo_postings_snapshot() {
    psql -X -q -A -t -v ON_ERROR_STOP=1 <<'SQL'
SELECT jsonb_build_object(
    'simulation_control', (SELECT to_jsonb(c) FROM simulation_control AS c),
    'simulation_markets', (
        SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.market_id), '[]'::jsonb)
        FROM simulation_markets AS s
    ),
    'simulation_bots', (
        SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.market_id, b.user_id), '[]'::jsonb)
        FROM simulation_bots AS b
    ),
    'demo_fund_transfers', (
        SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY f.id), '[]'::jsonb)
        FROM fund_transfers AS f
        JOIN accounts AS a ON a.id = f.account_id
        JOIN users AS u ON u.id = a.user_id
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid',
            'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid',
            'sim-eth-taker@demo.invalid'
        )
    ),
    'demo_ledger_transactions', (
        SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]'::jsonb)
        FROM ledger_transactions AS l
        JOIN fund_transfers AS f ON f.id = l.fund_transfer_id
        JOIN accounts AS a ON a.id = f.account_id
        JOIN users AS u ON u.id = a.user_id
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid',
            'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid',
            'sim-eth-taker@demo.invalid'
        )
    ),
    'demo_ledger_entries', (
        SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id), '[]'::jsonb)
        FROM ledger_entries AS e
        JOIN ledger_transactions AS l ON l.id = e.transaction_id
        JOIN fund_transfers AS f ON f.id = l.fund_transfer_id
        JOIN accounts AS a ON a.id = f.account_id
        JOIN users AS u ON u.id = a.user_id
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid',
            'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid',
            'sim-eth-taker@demo.invalid'
        )
    )
)::text;
SQL
}

verify_demo() {
    psql -X -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
    bots integer;
    transfers integer;
    completed integer;
    deposits integer;
    posted integer;
BEGIN
    SELECT count(*) INTO bots
    FROM simulation_bots AS b
    JOIN users AS u ON u.id = b.user_id
    WHERE u.email IN (
        'sim-btc-maker@demo.invalid',
        'sim-btc-taker@demo.invalid',
        'sim-eth-maker@demo.invalid',
        'sim-eth-taker@demo.invalid'
    );
    IF bots <> 4 THEN
        RAISE EXCEPTION 'Expected 4 demo simulation bots, got %', bots;
    END IF;

    SELECT count(*), count(*) FILTER (
        WHERE f.status = 'COMPLETED' AND f.direction = 'DEPOSIT'
    )
    INTO transfers, completed
    FROM fund_transfers AS f
    JOIN accounts AS a ON a.id = f.account_id
    JOIN users AS u ON u.id = a.user_id
    WHERE u.email IN (
        'sim-btc-maker@demo.invalid',
        'sim-btc-taker@demo.invalid',
        'sim-eth-maker@demo.invalid',
        'sim-eth-taker@demo.invalid'
    );
    IF transfers <> 8 OR completed <> 8 THEN
        RAISE EXCEPTION
            'Expected 8 COMPLETED demo fund transfers, got % total and % completed',
            transfers, completed;
    END IF;

    SELECT count(*) INTO deposits
    FROM ledger_transactions AS l
    JOIN fund_transfers AS f ON f.id = l.fund_transfer_id
    JOIN accounts AS a ON a.id = f.account_id
    JOIN users AS u ON u.id = a.user_id
    WHERE u.email IN (
        'sim-btc-maker@demo.invalid',
        'sim-btc-taker@demo.invalid',
        'sim-eth-maker@demo.invalid',
        'sim-eth-taker@demo.invalid'
    )
      AND l.type = 'DEPOSIT'
      AND l.trade_id IS NULL;
    IF deposits <> 8 THEN
        RAISE EXCEPTION 'Expected 8 demo DEPOSIT ledger transactions, got %', deposits;
    END IF;

    SELECT count(*) INTO posted
    FROM ledger_entries AS e
    JOIN ledger_transactions AS l ON l.id = e.transaction_id
    JOIN fund_transfers AS f ON f.id = l.fund_transfer_id
    JOIN accounts AS a ON a.id = f.account_id
    JOIN users AS u ON u.id = a.user_id
    WHERE u.email IN (
        'sim-btc-maker@demo.invalid',
        'sim-btc-taker@demo.invalid',
        'sim-eth-maker@demo.invalid',
        'sim-eth-taker@demo.invalid'
    )
      AND e.balance_type = 'POSTED';
    IF posted <> 16 THEN
        RAISE EXCEPTION 'Expected 16 demo POSTED ledger entries, got %', posted;
    END IF;

    IF EXISTS (
        SELECT
        FROM ledger_transactions AS l
        JOIN fund_transfers AS f ON f.id = l.fund_transfer_id
        JOIN accounts AS a ON a.id = f.account_id
        JOIN users AS u ON u.id = a.user_id
        LEFT JOIN ledger_entries AS e
            ON e.transaction_id = l.id AND e.balance_type = 'POSTED'
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid',
            'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid',
            'sim-eth-taker@demo.invalid'
        )
        GROUP BY l.id
        HAVING count(e.id) <> 2 OR sum(e.amount) <> 0
    ) THEN
        RAISE EXCEPTION 'Demo deposit ledger transactions are not balanced POSTED pairs';
    END IF;

    IF EXISTS (
        SELECT
        FROM fund_transfers AS f
        JOIN accounts AS a ON a.id = f.account_id
        JOIN users AS u ON u.id = a.user_id
        WHERE u.email IN (
            'sim-btc-maker@demo.invalid',
            'sim-btc-taker@demo.invalid',
            'sim-eth-maker@demo.invalid',
            'sim-eth-taker@demo.invalid'
        )
          AND NOT EXISTS (
            SELECT
            FROM ledger_transactions AS l
            JOIN ledger_entries AS e ON e.transaction_id = l.id
            WHERE l.fund_transfer_id = f.id AND l.type = 'DEPOSIT'
        )
    ) THEN
        RAISE EXCEPTION 'Demo fund transfer has no posted DEPOSIT ledger transaction';
    END IF;

END $$;
SQL
}

run_setup() {
    psql -X -v ON_ERROR_STOP=1 -v demo_db="$PGDATABASE" \
        -f scripts/setup_simulation_demo.sql
}

eth_market=$(psql -X -q -A -t -v ON_ERROR_STOP=1 -c "
SELECT m.id
FROM markets AS m
JOIN assets AS b ON b.id = m.base_asset_id AND b.symbol = 'ETH'
JOIN assets AS q ON q.id = m.quote_asset_id AND q.symbol = 'USDT';
")

expect_setup_failure() {
    local description=$1
    local before after
    before=$(snapshot)
    if run_setup >/dev/null 2>&1; then
        echo "FAIL: setup did not reject $description" >&2
        exit 1
    fi
    after=$(snapshot)
    if [[ "$before" != "$after" ]]; then
        echo "FAIL: rejected setup changed data when $description" >&2
        exit 1
    fi
}

# Отсутствующий рынок не создаётся.
psql -X -q -v ON_ERROR_STOP=1 -c "DELETE FROM markets WHERE id = $eth_market;"
expect_setup_failure "missing ETH/USDT market"
if [[ "$(psql -X -q -A -t -v ON_ERROR_STOP=1 -c "
SELECT count(*)
FROM markets AS m
JOIN assets AS b ON b.id = m.base_asset_id AND b.symbol = 'ETH'
JOIN assets AS q ON q.id = m.quote_asset_id AND q.symbol = 'USDT';
")" != "0" ]]; then
    echo "FAIL: setup created a missing ETH/USDT market" >&2
    exit 1
fi
psql -X -q -v ON_ERROR_STOP=1 <<SQL
INSERT INTO markets (
    id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
)
SELECT $eth_market, e.id, u.id, 0.001, 0.01, 0.01, 'ACTIVE'
FROM assets AS e, assets AS u
WHERE e.symbol = 'ETH' AND u.symbol = 'USDT';
SELECT setval(pg_get_serial_sequence('markets', 'id'), GREATEST((SELECT max(id) FROM markets), 1));
SQL

# Свежая установка с нестандартным seed отклоняется без перезаписи simulation_control.
original_seed=$(psql -X -q -A -t -v ON_ERROR_STOP=1 -c \
    "SELECT seed FROM simulation_control WHERE singleton;")
original_interval=$(psql -X -q -A -t -v ON_ERROR_STOP=1 -c \
    "SELECT interval_ms FROM simulation_control WHERE singleton;")
psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE simulation_control SET seed = 7 WHERE singleton;"
expect_setup_failure "custom fresh seed"
if [[ "$(psql -X -q -A -t -v ON_ERROR_STOP=1 -c \
    "SELECT seed FROM simulation_control WHERE singleton;")" != "7" ]]; then
    echo "FAIL: rejected custom seed was overwritten" >&2
    exit 1
fi
psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE simulation_control SET seed = $original_seed, interval_ms = $original_interval WHERE singleton;"

# Коллизия e-mail демо-пользователя отклоняется с полным откатом на временной БД.
psql -X -q -v ON_ERROR_STOP=1 -c \
    "INSERT INTO users (email, name, pwd_hash, status) VALUES ('sim-btc-maker@demo.invalid', 'Collision User', '!', 'ACTIVE');"
expect_setup_failure "collision demo email on fresh setup"
if [[ "$(psql -X -q -A -t -v ON_ERROR_STOP=1 -c \
    "SELECT count(*) FROM users WHERE email = 'sim-btc-maker@demo.invalid';")" != "1" ]]; then
    echo "FAIL: rejected collision setup changed users" >&2
    exit 1
fi
psql -X -q -v ON_ERROR_STOP=1 -c \
    "DELETE FROM users WHERE email = 'sim-btc-maker@demo.invalid';"

# RED при отсутствующем scripts/setup_simulation_demo.sql.
run_setup
verify_demo
first=$(snapshot)

# Повторная установка идемпотентна и не начисляет средства дважды.
run_setup
verify_demo
second=$(snapshot)

if [[ "$first" != "$second" ]]; then
    echo "FAIL: repeated setup changed accounts, transfers, ledger or simulation data" >&2
    exit 1
fi

baseline=$(snapshot)

# Отказ при PAUSED/RUNNING до правки и после: состояние не должно сбрасываться в STOPPED.
psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE simulation_control SET state = 'PAUSED' WHERE singleton;"
expect_setup_failure "PAUSED simulation state"
psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE simulation_control SET state = 'STOPPED' WHERE singleton;"

psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE simulation_control SET state = 'RUNNING' WHERE singleton;"
expect_setup_failure "RUNNING simulation state"
psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE simulation_control SET state = 'STOPPED' WHERE singleton;"

# Существующий рынок не должен активироваться или изменяться.
psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE markets SET status = 'INACTIVE' WHERE id = $eth_market;"
expect_setup_failure "INACTIVE ETH/USDT market"
psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE markets SET status = 'ACTIVE' WHERE id = $eth_market;"

psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE markets SET tick_size = 0.002 WHERE id = $eth_market;"
expect_setup_failure "ETH/USDT market with a different grid"
psql -X -q -v ON_ERROR_STOP=1 -c \
    "UPDATE markets SET tick_size = 0.001 WHERE id = $eth_market;"

if [[ "$(snapshot)" != "$baseline" ]]; then
    echo "FAIL: negative setup checks changed the database state" >&2
    exit 1
fi

python3 tests/simulation_demo.py

# Повтор после работы симуляции: сверяем проводки демо-переводов и состояние,
# а не абсолютные балансы ботов, которые изменились из-за торговли.
post_trading=$(demo_postings_snapshot)
run_setup
verify_demo
post_setup=$(demo_postings_snapshot)

if [[ "$post_trading" != "$post_setup" ]]; then
    echo "FAIL: repeated setup after trading changed demo postings or simulation state" >&2
    exit 1
fi
