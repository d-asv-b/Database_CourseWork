#!/usr/bin/env bash
set -euo pipefail

# Только локальный одноразовый кластер, без подключения к рабочему PostgreSQL.
export POSTGRES_PASSWORD=r02-test POSTGRES_USER=exchange
settings=(-c listen_addresses=127.0.0.1)
for arg in "$@"; do
    if [[ $arg == --r03 ]]; then
        settings+=(-c shared_preload_libraries=pg_stat_statements)
    fi
done
docker-entrypoint.sh postgres "${settings[@]}" >/tmp/pg.log 2>&1 &
for attempt in {1..100}; do
    if pg_isready -q -h 127.0.0.1 -U exchange; then
        mkdir -p /out
        exec python3 -u tests/load/run.py /out/results "$@"
    fi
    sleep 0.2
done
cat /tmp/pg.log
exit 1
