CREATE INDEX idx_orders_open_market
    ON orders (market_id)
    WHERE status IN ('OPEN', 'PARTIALLY_FILLED');
