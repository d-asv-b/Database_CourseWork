ALTER TABLE orders
    ADD COLUMN request_key text COLLATE "C",
    ADD COLUMN request_budget numeric(40, 20),
    ADD CONSTRAINT ck_orders_request_key
        CHECK (request_key ~ '^[A-Za-z0-9._:-]{1,128}$'),
    ADD CONSTRAINT ck_orders_request_budget CHECK (
        CASE WHEN request_key IS NOT NULL AND order_type = 'MARKET' AND side = 'BUY'
            THEN request_budget IS NOT NULL AND request_budget > 0 AND request_budget <> 'NaN'
            ELSE request_budget IS NULL
        END
    );

CREATE UNIQUE INDEX uq_orders_user_request
    ON orders (user_id, request_key)
    WHERE request_key IS NOT NULL;
