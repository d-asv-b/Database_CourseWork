#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
# Любой из двух вариантов имени в окружении имеет приоритет над .env.
host=${POSTGRES_HOST:-${PGHOST:-}}
port=${POSTGRES_PORT:-${PGPORT:-}}
user=${POSTGRES_USER:-${PGUSER:-}}
password=${POSTGRES_PASSWORD:-${PGPASSWORD:-}}
if [[ -f "$root/.env" && ( -z "$host" || -z "$port" || -z "$user" || -z "$password" ) ]]; then
    source "$root/.env"
fi

export PGHOST="${host:-${POSTGRES_HOST:-${PGHOST:-postgres}}}"
export PGPORT="${port:-${POSTGRES_PORT:-${PGPORT:-5432}}}"
export PGUSER="${user:-${POSTGRES_USER:-${PGUSER:?Set POSTGRES_USER}}}"
export PGPASSWORD="${password:-${POSTGRES_PASSWORD:-${PGPASSWORD:?Set POSTGRES_PASSWORD}}}"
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
