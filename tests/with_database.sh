#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
if [[ -f "$root/.env" && -z ${POSTGRES_USER:-} && -z ${PGUSER:-} ]]; then
    source "$root/.env"
fi

export PGHOST="${POSTGRES_HOST:-${PGHOST:-postgres}}"
export PGPORT="${POSTGRES_PORT:-${PGPORT:-5432}}"
export PGUSER="${POSTGRES_USER:-${PGUSER:?Set POSTGRES_USER}}"
export PGPASSWORD="${POSTGRES_PASSWORD:-${PGPASSWORD:?Set POSTGRES_PASSWORD}}"
export POSTGRES_HOST="$PGHOST" POSTGRES_PORT="$PGPORT"
export POSTGRES_USER="$PGUSER" POSTGRES_PASSWORD="$PGPASSWORD"

# Обе библиотеки получают одно имя. Внешняя строка подключения могла указать рабочую БД.
unset PGSERVICE PGHOSTADDR PGDATABASE EXCHANGE_TEST_DATABASE_URL
db="exchange_test_${RANDOM}_${RANDOM}_$$"
createdb --maintenance-db=postgres --template=template0 "$db"
trap 'dropdb --maintenance-db=postgres --force "$db" || exit 1' EXIT
export PGDATABASE="$db" POSTGRES_DB="$db"
export EXCHANGE_TEST_DB="$db"

bash "$root/database/migrate.sh"
psql -X -v ON_ERROR_STOP=1 -f "$root/tests/seed.sql"
psql -X -v ON_ERROR_STOP=1 -f "$root/tests/replay.sql"
"$@"
