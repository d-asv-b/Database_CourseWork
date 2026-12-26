CREATE FUNCTION notify_order_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('exchange_user', NEW.user_id::text);
    IF NOT NEW.matching_pending THEN
        PERFORM pg_notify('exchange_market', NEW.market_id::text);
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER notify_order_change
    AFTER INSERT OR UPDATE OF status, filled_quantity, matching_pending ON orders
    FOR EACH ROW EXECUTE FUNCTION notify_order_change();

CREATE FUNCTION notify_account_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.user_id IS NOT NULL THEN
        PERFORM pg_notify('exchange_user', NEW.user_id::text);
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER notify_account_change
    AFTER INSERT OR UPDATE OF balance ON accounts
    FOR EACH ROW EXECUTE FUNCTION notify_account_change();
