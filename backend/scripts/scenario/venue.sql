BEGIN;

INSERT INTO users (id, email, name, pwd_hash)
VALUES
    (101, 'maker@scenario.test', 'Maker', '!'),
    (102, 'taker@scenario.test', 'Taker', '!');

INSERT INTO assets (id, symbol, name, decimals)
VALUES
    (101, 'BTC', 'Bitcoin', 8),
    (102, 'USDT', 'Tether', 6);

INSERT INTO markets (id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status)
VALUES (101, 101, 102, 1, 0.001, 0.01, 'ACTIVE');

INSERT INTO accounts (user_id, asset_id, account_type, balance)
SELECT u.id, a.id, 'USER', CASE WHEN a.symbol = 'BTC' THEN 100 ELSE 100000 END
FROM users AS u CROSS JOIN assets AS a;

INSERT INTO accounts (asset_id, account_type, balance)
SELECT id, 'SYSTEM', 0 FROM assets;

UPDATE simulation_control SET seed = :'seed';
INSERT INTO simulation_markets (market_id, reference_price, spread_ticks, jitter_ticks, extra_quantity_steps)
VALUES (101, 100, 1, 2, 5);

INSERT INTO simulation_bots (user_id, market_id, strategy, buy_weight, cancel_weight)
VALUES
    (101, 101, 'MAKER', 5000, 2000),
    (102, 101, 'TAKER', 5000, 0);

COMMIT;
