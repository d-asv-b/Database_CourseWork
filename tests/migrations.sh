#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tests_dir="$PWD/tests"
source database/env.sh
tmp=$(mktemp -d)
db="migration_test_$$"
createdb "$db"
trap 'dropdb "$db"; rm -rf "$tmp"' EXIT
export PGDATABASE="$db"
# Проверяем прямой запуск psql без внешнего ON_ERROR_STOP в отдельной пустой БД.
for script in seed replay; do
    if EXCHANGE_TEST_DB=exchange_test_1_2_3 psql -X -f "$tests_dir/$script.sql" > "$tmp/log" 2>&1 ||
        ! grep -Fq 'Run tests/with_database.sh first' "$tmp/log" ||
        grep -Eq '^(BEGIN|CREATE FUNCTION)' "$tmp/log"; then
        cat "$tmp/log" >&2
        exit 1
    fi
done

cp -R database "$tmp/"
cd "$tmp/database"

query() { psql -XAt -v ON_ERROR_STOP=1 -c "$1"; }
reject() {
    if bash migrate.sh > "$tmp/log" 2>&1 || ! grep -Fq "$1" "$tmp/log"; then
        cat "$tmp/log" >&2
        exit 1
    fi
}

bash migrate.sh
psql -X -v ON_ERROR_STOP=1 -f "$tests_dir/identity.sql"
psql -X -v ON_ERROR_STOP=1 -f "$tests_dir/trading.sql"
psql -X -v ON_ERROR_STOP=1 -f "$tests_dir/finance.sql"
before=$(query 'SELECT * FROM schema_migrations ORDER BY version')
bash migrate.sh
[[ -n "$before" && "$before" == "$(query 'SELECT * FROM schema_migrations ORDER BY version')" ]]
n=$(query 'SELECT max(version) + 1 FROM schema_migrations')
file=$(printf 'migrations/%04d_probe.sql' "$n")
echo 'CREATE TABLE migration_probe (id integer); SELECT 1 / 0;' > "$file"
reject 'division by zero'
[[ $(query "
    SELECT
        to_regclass('migration_probe') IS NULL AND
        NOT EXISTS (SELECT FROM schema_migrations WHERE version = $n)
") == t ]]
echo 'CREATE TABLE migration_probe (id integer);' > "$file"
bash migrate.sh
mv "$file" "$tmp/held"
reject 'missing files'
mv "$tmp/held" "$file"
echo '-- edited' >> "$file"
reject 'Migration changed'

# Удерживаем блокировку до завершения второго процесса.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(480004);
\! bash migrate.sh > lock.log 2>&1
ROLLBACK;
SQL
grep -Fq 'Migration already running' lock.log
echo 'Migration checks passed'
