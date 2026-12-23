BEGIN;

DO $$
BEGIN
    IF current_database() !~ '^exchange_test_[0-9]+_[0-9]+_[0-9]+$' THEN
        RAISE EXCEPTION 'Seed requires an isolated test database';
    END IF;
END
$$;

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
JOIN roles r ON r.name = CASE WHEN u.name = 'Admin' THEN 'ADMIN' ELSE 'TRADER' END;

INSERT INTO assets (symbol, name, decimals)
VALUES
    ('BTC', 'Bitcoin', 8),
    ('USDT', 'Tether', 6);

INSERT INTO markets (
    base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
)
VALUES (1, 2, 0.01, 0.001, 0.001, 'ACTIVE');

INSERT INTO accounts (user_id, asset_id, account_type, balance)
VALUES
    (1, 1, 'USER', 0),
    (1, 2, 'USER', 1000),
    (2, 1, 'USER', 0.1),
    (2, 2, 'USER', 0),
    (NULL, 1, 'SYSTEM', 1),
    (NULL, 2, 'SYSTEM', 10000);

INSERT INTO orders (
    user_id, market_id, side, order_type, quantity, price, matching_pending, created_at
)
VALUES
    (2, 1, 'SELL', 'LIMIT', 0.01, 30000, false, '2026-01-01 00:00:01+00'),
    (2, 1, 'SELL', 'LIMIT', 0.01, 30100, false, '2026-01-01 00:00:02+00');

INSERT INTO reservations (account_id, order_id, amount, remaining_amount, reserved_at)
SELECT 3, id, quantity, quantity, created_at
FROM orders
ORDER BY id;

CREATE SCHEMA fixture;

CREATE TABLE fixture.baseline AS
SELECT id, balance FROM accounts;

COMMIT;
