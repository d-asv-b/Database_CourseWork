BEGIN;

\ir expect_violation.sql
\ir trading_fixture.sql

INSERT INTO accounts (id, user_id, asset_id, account_type, balance)
VALUES
    (-1, -1, -2, 'USER', 1000),
    (-2, -2, -1, 'USER', 1),
    (-3, NULL, -2, 'SYSTEM', 5000),
    (-4, NULL, -1, 'SYSTEM', 0),
    (-5, -1, -1, 'USER', 0),
    (-6, -2, -2, 'USER', 0);

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('uq_accounts_owner_asset',
        $q$UPDATE accounts SET asset_id = -2 WHERE id = -5$q$);
    PERFORM pg_temp.expect_violation('uq_accounts_owner_asset',
        $q$UPDATE accounts SET asset_id = -2 WHERE id = -4$q$);
    PERFORM pg_temp.expect_violation('ck_accounts_owner',
        $q$UPDATE accounts SET account_type = 'SYSTEM' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_accounts_owner',
        $q$UPDATE accounts SET account_type = 'USER' WHERE id = -3$q$);
    PERFORM pg_temp.expect_violation('ck_accounts_owner',
        $q$UPDATE accounts SET account_type = 'UNKNOWN' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_accounts_balance',
        $q$UPDATE accounts SET balance = -1 WHERE id = -3$q$);
    PERFORM pg_temp.expect_violation('ck_accounts_balance',
        $q$UPDATE accounts SET balance = 'NaN' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_accounts_user',
        $q$UPDATE accounts SET user_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_accounts_asset',
        $q$UPDATE accounts SET asset_id = -9 WHERE id = -1$q$);
END $$;

INSERT INTO reservations (id, account_id, order_id, amount, remaining_amount)
VALUES
    (-1, -1, -1, 0.11, 0.11),
    (-2, -2, -2, 0.01, 0.01);

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('uq_reservations_order',
        $q$UPDATE reservations SET order_id = -1 WHERE id = -2$q$);
    PERFORM pg_temp.expect_violation('fk_reservations_order',
        $q$UPDATE reservations SET order_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_reservations_account',
        $q$UPDATE reservations SET account_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_reservations_amount',
        $q$UPDATE reservations SET amount = 0, remaining_amount = 0, status = 'RELEASED'
           WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_reservations_amount',
        $q$UPDATE reservations SET amount = 'NaN' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_reservations_remaining',
        $q$UPDATE reservations SET remaining_amount = 0.12 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_reservations_remaining',
        $q$UPDATE reservations SET remaining_amount = 'NaN' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_reservations_status',
        $q$UPDATE reservations SET remaining_amount = 0 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_reservations_status',
        $q$UPDATE reservations SET status = 'CONSUMED' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_reservations_status',
        $q$UPDATE reservations SET status = 'RELEASED' WHERE id = -1$q$);
END $$;

-- Один ключ допустим на разных счетах.
INSERT INTO fund_transfers (id, account_id, direction, amount, request_key)
VALUES
    (-1, -1, 'DEPOSIT', 50, 'first'),
    (-2, -2, 'WITHDRAW', 0.01, 'first'),
    (-3, -1, 'WITHDRAW', 2000, 'second');

UPDATE fund_transfers SET status = 'REJECTED' WHERE id = -3;

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('uq_fund_transfers_request',
        $q$UPDATE fund_transfers SET request_key = 'first' WHERE id = -3$q$);
    PERFORM pg_temp.expect_violation('fk_fund_transfers_account',
        $q$UPDATE fund_transfers SET account_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_fund_transfers_request_key',
        $q$UPDATE fund_transfers SET request_key = '   ' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_fund_transfers_direction',
        $q$UPDATE fund_transfers SET direction = 'TRADE' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_fund_transfers_amount',
        $q$UPDATE fund_transfers SET amount = 0 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_fund_transfers_amount',
        $q$UPDATE fund_transfers SET amount = 'NaN' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_fund_transfers_status',
        $q$UPDATE fund_transfers SET status = 'COMPLETED' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_fund_transfers_status',
        $q$UPDATE fund_transfers SET completed_at = now() WHERE id = -3$q$);
    PERFORM pg_temp.expect_violation('ck_fund_transfers_completion',
        $q$UPDATE fund_transfers
           SET status = 'COMPLETED', completed_at = created_at - interval '1 s'
           WHERE id = -1$q$);
END $$;

UPDATE fund_transfers
SET status = 'COMPLETED', completed_at = now()
WHERE id IN (-1, -2);

INSERT INTO trades (id, market_id, buy_order_id, sell_order_id, price, quantity)
VALUES (-1, -1, -1, -2, 10, 0.01);

UPDATE orders
SET filled_quantity = quantity, status = 'FILLED', matching_pending = false
WHERE id IN (-1, -2);

-- Из бюджета покупателя осталось 0.01 USDT, а резерв продавца израсходован полностью.
UPDATE reservations SET remaining_amount = 0.01 WHERE id = -1;
UPDATE reservations SET remaining_amount = 0, status = 'RELEASED' WHERE id = -1;
UPDATE reservations SET remaining_amount = 0, status = 'CONSUMED' WHERE id = -2;

INSERT INTO ledger_transactions (id, type, trade_id, fund_transfer_id)
VALUES
    (-1, 'TRADE', -1, NULL),
    (-2, 'DEPOSIT', NULL, -1),
    (-3, 'WITHDRAW', NULL, -2);

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('ck_ledger_transactions_source',
        $q$UPDATE ledger_transactions SET trade_id = NULL WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_ledger_transactions_source',
        $q$UPDATE ledger_transactions SET fund_transfer_id = -3 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_ledger_transactions_source',
        $q$UPDATE ledger_transactions SET type = 'DEPOSIT' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_ledger_transactions_source',
        $q$UPDATE ledger_transactions SET type = 'TRADE' WHERE id = -2$q$);
    PERFORM pg_temp.expect_violation('uq_ledger_transactions_trade',
        $q$INSERT INTO ledger_transactions (type, trade_id) VALUES ('TRADE', -1)$q$);
    PERFORM pg_temp.expect_violation('uq_ledger_transactions_transfer',
        $q$INSERT INTO ledger_transactions (type, fund_transfer_id) VALUES ('DEPOSIT', -1)$q$);
    PERFORM pg_temp.expect_violation('fk_ledger_transactions_trade',
        $q$UPDATE ledger_transactions SET trade_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_ledger_transactions_transfer',
        $q$UPDATE ledger_transactions SET fund_transfer_id = -9 WHERE id = -2$q$);
END $$;

INSERT INTO ledger_entries (id, transaction_id, account_id, amount)
VALUES
    (-1, -1, -1, -0.10),
    (-2, -1, -6, 0.10),
    (-3, -1, -2, -0.01),
    (-4, -1, -5, 0.01),
    (-5, -2, -3, -50),
    (-6, -2, -1, 50),
    (-7, -3, -2, -0.01),
    (-8, -3, -4, 0.01);

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('ck_ledger_entries_amount',
        $q$UPDATE ledger_entries SET amount = 0 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_ledger_entries_amount',
        $q$UPDATE ledger_entries SET amount = 'NaN' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_ledger_entries_balance_type',
        $q$UPDATE ledger_entries SET balance_type = 'RESERVED' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_ledger_entries_account',
        $q$UPDATE ledger_entries SET account_id = -9 WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('fk_ledger_entries_transaction',
        $q$DELETE FROM ledger_transactions WHERE id = -1$q$);
END $$;

ROLLBACK;
