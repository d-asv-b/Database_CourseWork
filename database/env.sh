#!/usr/bin/env bash

# Test runs inherit the connection settings in a copy without .env.
if [[ -n ${PGHOST:-} && -n ${PGPORT:-} && -n ${PGUSER:-} &&
      -n ${PGDATABASE:-} && -n ${PGPASSWORD:-} ]]; then
    return 0
fi

source "$(dirname "${BASH_SOURCE[0]}")/../.env"

export PGHOST="${PGHOST:-${POSTGRES_HOST:?Set POSTGRES_HOST in .env}}"
export PGPORT="${PGPORT:-${POSTGRES_PORT:?Set POSTGRES_PORT in .env}}"
export PGUSER="${PGUSER:-${POSTGRES_USER:?Set POSTGRES_USER in .env}}"
export PGDATABASE="${PGDATABASE:-${POSTGRES_DB:?Set POSTGRES_DB in .env}}"
export PGPASSWORD="${PGPASSWORD:-${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}}"
