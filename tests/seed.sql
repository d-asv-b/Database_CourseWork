\set ON_ERROR_STOP on
\ir require_database.sql

BEGIN;

INSERT INTO roles (name, permission_code)
VALUES ('ADMIN', 1);

-- Недействительный хеш отключает вход с паролем для тестовых записей.
INSERT INTO users (email, name, pwd_hash, reg_date)
VALUES
    ('buyer@example.test', 'Buyer', '!', '2026-01-01 00:00:00+00'),
    ('seller@example.test', 'Seller', '!', '2026-01-01 00:00:00+00'),
    ('admin@example.test', 'Admin', '!', '2026-01-01 00:00:00+00');

INSERT INTO user_roles (user_id, role_id)
SELECT u.id, r.id
FROM users u
JOIN roles r ON r.name = CASE WHEN u.email = 'admin@example.test' THEN 'ADMIN' ELSE 'TRADER' END;

INSERT INTO assets (symbol, name, decimals)
VALUES
    ('BTC', 'Bitcoin', 8),
    ('USDT', 'Tether', 6);

SELECT id AS buyer FROM users WHERE email = 'buyer@example.test' \gset
SELECT id AS seller FROM users WHERE email = 'seller@example.test' \gset
SELECT id AS btc FROM assets WHERE symbol = 'BTC' \gset
SELECT id AS usdt FROM assets WHERE symbol = 'USDT' \gset

INSERT INTO markets (
    base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
)
VALUES (:btc, :usdt, 0.01, 0.001, 0.001, 'ACTIVE')
RETURNING id AS market \gset

INSERT INTO accounts (user_id, asset_id, account_type, balance)
VALUES
    (:buyer, :btc, 'USER', 0),
    (:buyer, :usdt, 'USER', 1000),
    (:seller, :btc, 'USER', 0.1),
    (:seller, :usdt, 'USER', 0),
    (NULL, :btc, 'SYSTEM', 1),
    (NULL, :usdt, 'SYSTEM', 10000);

INSERT INTO orders (
    user_id, market_id, side, order_type, quantity, price, matching_pending, created_at
)
VALUES
    (:seller, :market, 'SELL', 'LIMIT', 0.01, 30000, false, '2026-01-01 00:00:01+00'),
    (:seller, :market, 'SELL', 'LIMIT', 0.01, 30100, false, '2026-01-01 00:00:02+00');

INSERT INTO reservations (account_id, order_id, amount, remaining_amount, reserved_at)
SELECT a.id, o.id, o.quantity, o.quantity, o.created_at
FROM orders o
JOIN accounts a ON a.user_id = o.user_id AND a.asset_id = :btc
WHERE o.market_id = :market AND o.user_id = :seller AND o.side = 'SELL'
ORDER BY o.id;

CREATE SCHEMA fixture;

CREATE TABLE fixture.baseline AS
SELECT id, balance FROM accounts;

COMMIT;
