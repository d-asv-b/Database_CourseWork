BEGIN;
\ir expect_violation.sql

INSERT INTO users (id,email,name,pwd_hash) VALUES
    (-1,'buyer@example.org','Buyer','hash'), (-2,'seller@example.org','Seller','hash');
INSERT INTO assets VALUES (-1,'BTC','Bitcoin',8), (-2,'USDT','Tether',6);
INSERT INTO markets VALUES
    (-1,-1,-2,0.01,0.001,0.005,'ACTIVE'),
    (-2,-2,-1,0.01,0.001,0.005,'INACTIVE');

INSERT INTO orders (id,user_id,market_id,side,order_type,quantity,price,matching_pending)
VALUES (-1,-1,-1,'BUY','MARKET',0.01,NULL,true),
       (-2,-2,-1,'SELL','LIMIT',0.01,10,false);

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('ck_assets_decimals',
        $q$UPDATE assets SET decimals=21 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('uq_assets_symbol',
        $q$UPDATE assets SET symbol='USDT' WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_pair',
        $q$UPDATE markets SET quote_asset_id=-1 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('uq_markets_pair',
        $q$UPDATE markets SET base_asset_id=-2, quote_asset_id=-1 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_status',
        $q$UPDATE markets SET status='BAD' WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_step',
        $q$UPDATE markets SET quantity_step=0 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_tick',
        $q$UPDATE markets SET tick_size=0 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_min',
        $q$UPDATE markets SET min_quantity=0.0051 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_markets_precision',
        $q$UPDATE markets SET tick_size=0.0001 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('fk_markets_quote',
        $q$UPDATE markets SET quote_asset_id=-9 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_price',
        $q$UPDATE orders SET price=10 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_price',
        $q$UPDATE orders SET order_type='LIMIT' WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_side',
        $q$UPDATE orders SET side='BAD' WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_status',
        $q$UPDATE orders SET status='PARTIALLY_FILLED' WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_pending',
        $q$UPDATE orders SET matching_pending=false WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_pending',
        $q$UPDATE orders SET status='CANCELED' WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_volume',
        $q$UPDATE orders SET quantity=0.004 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_volume',
        $q$UPDATE orders SET status='PARTIALLY_FILLED', filled_quantity=0.0001 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_market_grid',
        $q$UPDATE orders SET quantity=0.0101 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('fk_orders_user',
        $q$UPDATE orders SET user_id=-9 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('fk_orders_market',
        $q$UPDATE orders SET market_id=-9 WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_quantity',
        $q$UPDATE orders SET quantity='NaN' WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('ck_orders_fill',
        'UPDATE orders SET filled_quantity=0.011 WHERE id=-1');
    PERFORM pg_temp.expect_violation('ck_orders_price',
        'UPDATE orders SET price=-1 WHERE id=-2');
    PERFORM pg_temp.expect_violation('ck_orders_status',
        $q$UPDATE orders SET status='FILLED', matching_pending=false WHERE id=-1$q$);
    PERFORM pg_temp.expect_violation('uq_orders_pending',
        'UPDATE orders SET matching_pending=true WHERE id=-2');
    PERFORM pg_temp.expect_violation('ck_market_grid',
        'UPDATE orders SET price=10.001 WHERE id=-2');
END $$;

-- Execution below the admission minimum is valid in whole quantity steps.
INSERT INTO trades (id,market_id,buy_order_id,sell_order_id,price,quantity)
VALUES (-1,-1,-1,-2,10,0.001);
UPDATE orders SET filled_quantity=0.001, status='PARTIALLY_FILLED' WHERE market_id=-1;
UPDATE orders SET status='CANCELED', matching_pending=false WHERE id=-1;

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('ck_trades_pair',
        'UPDATE trades SET sell_order_id=-1 WHERE id=-1');
    PERFORM pg_temp.expect_violation('fk_trades_buy',
        'UPDATE trades SET buy_order_id=-9 WHERE id=-1');
    PERFORM pg_temp.expect_violation('ck_trades_price',
        'UPDATE trades SET price=0 WHERE id=-1');
    PERFORM pg_temp.expect_violation('ck_trades_quantity',
        'UPDATE trades SET quantity=0 WHERE id=-1');
    PERFORM pg_temp.expect_violation('ck_market_grid',
        'UPDATE trades SET quantity=0.0001 WHERE id=-1');
    PERFORM pg_temp.expect_violation('uq_trades_pair',
        'INSERT INTO trades (id,market_id,buy_order_id,sell_order_id,price,quantity)
         VALUES (-2,-1,-1,-2,10,0.001)');
END $$;
ROLLBACK;
