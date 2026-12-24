BEGIN;

INSERT INTO assets (id, symbol, name, decimals)
SELECT n, 'BASE' || n, 'Load base ' || n, 8 FROM generate_series(1, :markets) AS n;

INSERT INTO assets (id, symbol, name, decimals)
VALUES (100, 'USD', 'Load quote', 6);

INSERT INTO markets (id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status)
SELECT n, n, 100, 0.01, 0.001, 0.001, 'ACTIVE' FROM generate_series(1, :markets) AS n;

INSERT INTO accounts (user_id, asset_id, account_type, balance)
SELECT u.id, a.id, 'USER', CASE WHEN a.id = 100 THEN 100000 ELSE 1000 END
FROM users AS u CROSS JOIN assets AS a;

INSERT INTO accounts (asset_id, account_type)
SELECT id, 'SYSTEM' FROM assets;

INSERT INTO simulation_markets (market_id, reference_price) VALUES (1, 100);

INSERT INTO simulation_bots (user_id, market_id, strategy, buy_weight)
SELECT id, 1, 'MAKER', 0 FROM users WHERE email = 'bot0@example.test';

COMMIT;
