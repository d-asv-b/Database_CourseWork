#!/usr/bin/env bash
# Только для изолированного Linux-хоста с незанятыми 80/443.
set -euo pipefail
cd "$(dirname "$0")/.."
export SITE_HOST=localhost
work=$(mktemp -d)
export RELEASE_TAG="r04-$(openssl rand -hex 6)"
for side in source target; do
    mkdir -p "$work/$side"
    git archive HEAD | tar -x -C "$work/$side"
    bash "$work/$side/deploy/init.sh"
done

stack() {
    local side=$1
    shift
    docker compose -p "$RELEASE_TAG-$side" -f "$work/$side/deploy/compose.yaml" "$@"
}

cleanup() {
    for side in source target; do
        stack "$side" down -v --remove-orphans
    done
    # Временные файлы ops принадлежат root.
    docker run --rm -v "$work:/drill" --entrypoint sh postgres:18-trixie \
        -c 'chown -R "$1:$2" /drill' sh "$(id -u)" "$(id -g)"
    rm -rf -- "$work"
}
trap cleanup EXIT

sql() {
    stack "$1" exec -T db psql -XqAt -U postgres -d exchange -v ON_ERROR_STOP=1 -c "$2"
}

ready() {
    # Доверяем только локальному CA тестового проекта.
    stack "$1" cp edge:/data/caddy/pki/authorities/local/root.crt "$work/$1.crt"
    curl -fsS --retry 10 --retry-all-errors --cacert "$work/$1.crt" https://localhost/ready |
        grep -q '"ready"'
}

stack source --profile ops config -q
stack source --profile ops build api ops edge
stack source up -d --wait db
stack source run --rm -T ops migrate
stack source run --rm -T ops record
stack source up -d --wait api edge
ready source
test -z "$(docker port "$(stack source ps -q db)")"
test "$(sql source "SELECT has_database_privilege('exchange_app','exchange','CREATE')
    OR has_table_privilege('exchange_app','roles','INSERT')
    OR has_schema_privilege('exchange_app','public','CREATE')")" = f

sql source "CREATE TABLE restore_probe (stamp timestamptz DEFAULT clock_timestamp());
            INSERT INTO restore_probe DEFAULT VALUES"
stack source run --rm -T ops backup drill
# Вывозим только комплект, не исходный scenario.json и не том PostgreSQL.
stack source run --rm -T --entrypoint tar ops -C /backups -cf - drill |
    tar -C "$work/target/deploy/backups" -xf -
sql source "INSERT INTO restore_probe DEFAULT VALUES"
test "$(sql source 'SELECT count(*) FROM restore_probe')" = 2
failure=$(date +%s%3N)
stack source stop edge api
test "$(docker inspect -f '{{.State.ExitCode}}' "$(stack source ps -aq api)")" = 0
stack source stop db

stack target up -d --wait db
stack target run --rm -T ops restore drill
test "$(sql target 'SELECT count(*) FROM restore_probe')" = 1
stamp=$(sql target 'SELECT floor(extract(epoch FROM stamp)*1000)::bigint FROM restore_probe')
stack target up -d --wait api edge
ready target
stack target run --rm -T ops replay
rpo=$((failure - stamp))
rto=$(($(date +%s%3N) - failure))
printf 'UTC %s | commit %s | RPO %d ms | RTO %d ms | PostgreSQL 18 + HTTPS + replay OK\n' \
    "$(date -u +%FT%TZ)" "$(git rev-parse HEAD)" "$rpo" "$rto" | tee "${GITHUB_STEP_SUMMARY:-/dev/null}"
(( rpo >= 0 && rpo <= 86400000 && rto > 0 && rto <= 1800000 ))
