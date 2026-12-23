#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

preset=debug
suite=all
while (( $# )); do
    case "$1" in
        --unit) suite=unit ;;
        --integration) suite=integration ;;
        --coverage) preset=coverage ;;
        -h|--help)
            echo "Usage: ./test.sh [--unit | --integration] [--coverage]"
            exit 0
            ;;
        *) echo "Unknown option: $1" >&2; exit 2 ;;
    esac
    shift
done

filters=()
case "$suite" in
    unit) filters=(-LE integration) ;;
    integration) filters=(-L integration) ;;
esac

build="build/$preset"
if [[ ! -f "$build/CMakeCache.txt" ]]; then
    cmake --preset "$preset"
fi
cmake --build "$build" --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-4}"

if [[ "$suite" != unit && -z "${EXCHANGE_TEST_DATABASE_URL:-}" ]]; then
    if [[ -f ../.env ]]; then
        set -a
        source ../.env
        set +a
    fi

    export PGHOST="${POSTGRES_HOST:-postgres}"
    export PGPORT="${POSTGRES_PORT:-5432}"
    export PGDATABASE="${POSTGRES_DB:-exchange}"
    export PGUSER="${POSTGRES_USER:?Set POSTGRES_USER in .env or use --unit}"
    export PGPASSWORD="${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env or use --unit}"
    export EXCHANGE_TEST_DATABASE_URL="connect_timeout=${POSTGRES_CONNECT_TIMEOUT:-5}"
fi

# Сбрасываем счётчики предыдущего запуска и автоматического обнаружения тестов Catch2.
if [[ "$preset" == coverage ]]; then
    find "$build/CMakeFiles" -name '*.gcda' -delete
fi

ctest --test-dir "$build" --output-on-failure --no-tests=error "${filters[@]}"

if [[ "$preset" == coverage ]]; then
    python3 scripts/coverage_report.py "$build"
fi
