BEGIN;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'exchange_app') THEN
        CREATE ROLE exchange_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
    END IF;
END $$;

REVOKE ALL ON DATABASE exchange FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE exchange TO exchange_app;
GRANT USAGE ON SCHEMA public TO exchange_app;
GRANT SELECT ON users, roles, user_roles, user_sessions, assets, markets, orders, trades,
    accounts, reservations, fund_transfers, ledger_transactions, ledger_entries,
    simulation_control, simulation_markets, simulation_bots TO exchange_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO exchange_app;
GRANT INSERT ON users, user_roles, user_sessions, assets, markets, accounts, orders, trades,
    reservations, fund_transfers, ledger_transactions, ledger_entries TO exchange_app;
GRANT UPDATE ON user_sessions, assets, markets, orders, reservations, fund_transfers TO exchange_app;
GRANT UPDATE (balance) ON accounts TO exchange_app;
GRANT UPDATE (state) ON simulation_control TO exchange_app;
-- SELECT FOR SHARE при создании сессии требует права UPDATE хотя бы одного столбца.
GRANT UPDATE (name) ON users TO exchange_app;
COMMIT;
