-- При приёме заявки время не должно быть раньше предыдущей регистрации на рынке.
CREATE INDEX idx_orders_market_history
    ON orders (market_id, created_at DESC, id DESC);
