INSERT INTO users (id, email, name, pwd_hash)
VALUES
    (-1, 'buyer@example.org', 'Buyer', 'hash'),
    (-2, 'seller@example.org', 'Seller', 'hash');

INSERT INTO assets (id, symbol, name, decimals)
VALUES
    (-1, 'BTC', 'Bitcoin', 8),
    (-2, 'USDT', 'Tether', 6);

INSERT INTO markets (
    id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
)
VALUES
    (-1, -1, -2, 0.01, 0.001, 0.005, 'ACTIVE'),
    (-2, -2, -1, 0.01, 0.001, 0.005, 'INACTIVE');

INSERT INTO orders (id, user_id, market_id, side, order_type, quantity, price, matching_pending)
VALUES
    (-1, -1, -1, 'BUY', 'MARKET', 0.01, NULL, true),
    (-2, -2, -1, 'SELL', 'LIMIT', 0.01, 10, false);
