\set expected_db ''
\getenv expected_db EXCHANGE_TEST_DB
SELECT
    current_database() = :'expected_db' AND
    current_database() ~ '^exchange_test_[0-9]+_[0-9]+_[0-9]+$' AS isolated
\gset
\if :isolated
\else
    DO $$ BEGIN RAISE EXCEPTION 'Run tests/with_database.sh first'; END $$;
\endif
