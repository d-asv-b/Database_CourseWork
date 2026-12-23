#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
export LC_ALL=C
cd "$(dirname "$0")/migrations"
snapshot=$(mktemp -d)
trap 'rm -rf "$snapshot"' EXIT

# Проверяем и выполняем одну копию файлов, даже если в процессе сменится ветка.
cp ./*.sql "$snapshot/"
cd "$snapshot"
version=0
for file in *.sql; do
    ((++version))
    if [[ ! $file =~ ^$(printf '%04d' "$version")_[a-z][a-z0-9_]*\.sql$ ]]; then
        echo "Expected migration $version, got $file" >&2
        exit 1
    fi
    hash=$(sha256sum "$file")
    cat >> apply.psql <<SQL
SELECT EXISTS (
    SELECT FROM public.schema_migrations WHERE version = $version
) AS applied
\gset
\if :applied
DO \$\$
BEGIN
    IF NOT EXISTS (
        SELECT FROM public.schema_migrations
        WHERE
            version = $version AND
            filename = '$file' AND
            checksum = '${hash%% *}'
    ) THEN
        RAISE EXCEPTION 'Migration changed: $file';
    END IF;
END \$\$;
\else
\echo Applying $file
\i $file
INSERT INTO public.schema_migrations (version, filename, checksum)
VALUES ($version, '$file', '${hash%% *}');
\endif
SQL
done

psql -X -v ON_ERROR_STOP=1 -v last="$version" --single-transaction -f - <<'SQL'
SET LOCAL search_path = public;

DO $$
BEGIN
    IF NOT pg_try_advisory_xact_lock(480004) THEN
        RAISE EXCEPTION 'Migration already running';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version integer PRIMARY KEY CHECK (version > 0),
    filename text NOT NULL UNIQUE,
    checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
    applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

SELECT count(*) = coalesce(max(version), 0) AND count(*) <= :last AS valid
FROM public.schema_migrations
\gset
\if :valid
\i apply.psql
\else
DO $$
BEGIN
    RAISE EXCEPTION 'Incomplete migration history or missing files';
END $$;
\endif
SQL
