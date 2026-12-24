#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

preset=debug
suite=all
while (( $# )); do
    case "$1" in
        --unit|--integration)
            if [[ "$suite" != all && "$suite" != "${1#--}" ]]; then
                echo "Choose either --unit or --integration" >&2
                exit 2
            fi
            suite="${1#--}"
            ;;
        --sanitize|--coverage)
            if [[ "$preset" != debug && "$preset" != "${1#--}" ]]; then
                echo "Choose either --coverage or --sanitize" >&2
                exit 2
            fi
            preset="${1#--}"
            ;;
        -h|--help)
            echo "Usage: ./test.sh [--unit | --integration] [--coverage | --sanitize]"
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

runner=()
if [[ "$suite" != unit ]]; then
    runner=(bash ../tests/with_database.sh)
fi

# Сбрасываем счётчики предыдущего запуска и автоматического обнаружения тестов Catch2.
if [[ "$preset" == coverage ]]; then
    find "$build/CMakeFiles" -name '*.gcda' -delete
fi

"${runner[@]}" ctest --test-dir "$build" --output-on-failure --no-tests=error "${filters[@]}"

if [[ "$preset" == coverage ]]; then
    python3 scripts/coverage_report.py "$build"
fi
