BEGIN;

\ir expect_violation.sql
\ir trading_fixture.sql

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('ck_assets_decimals',
        $q$UPDATE assets SET decimals = 21 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('uq_assets_symbol',
        $q$UPDATE assets SET symbol = 'USDT' WHERE id = -1$q$);

    PERFORM pg_temp.expect_violation('ck_markets_pair',
        $q$UPDATE markets SET quote_asset_id = -1 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('uq_markets_pair',
        $q$UPDATE markets SET base_asset_id = -2, quote_asset_id = -1 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_status',
        $q$UPDATE markets SET status = 'BAD' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_step',
        $q$UPDATE markets SET quantity_step = 0 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_tick',
        $q$UPDATE markets SET tick_size = 0 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_min',
        $q$UPDATE markets SET min_quantity = 0.0051 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_precision',
        $q$UPDATE markets SET tick_size = 0.0001 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_markets_quote',
        $q$UPDATE markets SET quote_asset_id = -9 WHERE id = -1$q$);

    PERFORM pg_temp.expect_violation('ck_orders_price',
        $q$UPDATE orders SET price = 10 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_price',
        $q$UPDATE orders SET order_type = 'LIMIT' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_side',
        $q$UPDATE orders SET side = 'BAD' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_status',
        $q$UPDATE orders SET status = 'PARTIALLY_FILLED' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_pending',
        $q$UPDATE orders SET matching_pending = false WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_pending',
        $q$UPDATE orders SET status = 'CANCELED' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_volume',
        $q$UPDATE orders SET quantity = 0.004 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_volume',
        $q$UPDATE orders SET status = 'PARTIALLY_FILLED', filled_quantity = 0.0001
           WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_market_grid',
        $q$UPDATE orders SET quantity = 0.0101 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_orders_user',
        $q$UPDATE orders SET user_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_orders_market',
        $q$UPDATE orders SET market_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_quantity',
        $q$UPDATE orders SET quantity = 'NaN' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_fill',
        $q$UPDATE orders SET filled_quantity = 0.011 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_price',
        $q$UPDATE orders SET price = -1 WHERE id = -2$q$);
    PERFORM pg_temp.expect_violation('ck_orders_status',
        $q$UPDATE orders SET status = 'FILLED', matching_pending = false WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('uq_orders_pending',
        $q$UPDATE orders SET matching_pending = true WHERE id = -2$q$);
    PERFORM pg_temp.expect_violation('ck_market_grid',
        $q$UPDATE orders SET price = 10.001 WHERE id = -2$q$);
END $$;

-- Допустимо исполнить часть заявки меньше минимума, если объём кратен шагу.
INSERT INTO trades (id, market_id, buy_order_id, sell_order_id, price, quantity)
VALUES (-1, -1, -1, -2, 10, 0.001);

UPDATE orders SET filled_quantity = 0.001, status = 'PARTIALLY_FILLED' WHERE market_id = -1;

UPDATE orders SET status = 'CANCELED', matching_pending = false WHERE id = -1;

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('ck_trades_pair',
        $q$UPDATE trades SET sell_order_id = -1 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_trades_buy',
        $q$UPDATE trades SET buy_order_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_trades_price',
        $q$UPDATE trades SET price = 0 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_trades_quantity',
        $q$UPDATE trades SET quantity = 0 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_market_grid',
        $q$UPDATE trades SET quantity = 0.0001 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('uq_trades_pair',
        $q$INSERT INTO trades (id, market_id, buy_order_id, sell_order_id, price, quantity)
           VALUES (-2, -1, -1, -2, 10, 0.001)$q$);
END $$;

ROLLBACK;
