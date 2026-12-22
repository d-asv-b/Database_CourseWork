#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"

set -a
source ../.env
set +a

exec ./build/debug/exchange_backend "$@"
