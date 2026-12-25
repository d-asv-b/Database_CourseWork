#!/usr/bin/env bash
# Только для изолированного Linux-хоста с незанятыми 80/443.
set -euo pipefail

# Ожидание локального CA Caddy ограничено по времени, чтобы сбой выдачи
# сертификата не превращался в бесконечное ожидание.
CA_TIMEOUT_SECONDS=${CA_TIMEOUT_SECONDS:-120}
CA_RETRY_DELAY_SECONDS=${CA_RETRY_DELAY_SECONDS:-2}

work=
RELEASE_TAG=

stack() {
    local side=$1
    shift
    docker compose -p "$RELEASE_TAG-$side" -f "$work/$side/deploy/compose.yaml" "$@"
}

cleanup() {
    # Каждый шаг независим: сбой одного не должен мешать остальным,
    # иначе под set -e утекут второй проект, томы и временный каталог.
    for side in source target; do
        stack "$side" down -v --remove-orphans || true
    done
    # Временные файлы ops принадлежат root.
    docker run --rm -v "$work:/drill" --entrypoint sh postgres:18-trixie \
        -c 'chown -R "$1:$2" /drill' sh "$(id -u)" "$(id -g)" || true
    rm -rf -- "$work" || true
}

sql() {
    stack "$1" exec -T db psql -XqAt -U postgres -d exchange -v ON_ERROR_STOP=1 -c "$2"
}

diagnose_ca() {
    local side=$1
    {
        echo "Caddy local CA is unavailable in project $RELEASE_TAG-$side" >&2
        stack "$side" ps -a || true
        stack "$side" logs --no-color --tail 50 edge || true
    } >&2
}

ready() {
    local side=$1
    local cert="$work/$side.crt"
    local partial="$cert.part"
    local deadline=$((SECONDS + CA_TIMEOUT_SECONDS))
    local attempt=0

    # Caddy создаёт локальный CA после запуска, поэтому копирование может
    # сначала не находить файл. Повторяем с ограничением по времени.
    until stack "$side" cp edge:/data/caddy/pki/authorities/local/root.crt "$partial"; do
        attempt=$((attempt + 1))
        if (( SECONDS >= deadline )); then
            diagnose_ca "$side"
            return 1
        fi
        echo "Waiting for Caddy local CA in $side (attempt $attempt, timeout ${CA_TIMEOUT_SECONDS}s)" >&2
        sleep "$CA_RETRY_DELAY_SECONDS"
    done
    mv -f -- "$partial" "$cert"

    # Доверяем только локальному CA тестового проекта и не отключаем проверку TLS.
    # --retry-all-errors намеренно не используется: ошибки проверки сертификата
    # не должны повторяться и скрываться повторами.
    local body
    body=$(curl -fsS --cacert "$cert" --connect-timeout 5 --max-time 15 \
        --retry 10 --retry-delay 1 --retry-connrefused --retry-max-time 60 \
        https://localhost/ready)
    grep -q '"ready"' <<<"$body"
}

main() {
    cd "$(dirname "$0")/.."
    export SITE_HOST=localhost
    work=$(mktemp -d)
    RELEASE_TAG="r04-$(openssl rand -hex 6)"
    export RELEASE_TAG
    for side in source target; do
        mkdir -p "$work/$side"
        git archive HEAD | tar -x -C "$work/$side"
        bash "$work/$side/deploy/init.sh"
    done

    trap cleanup EXIT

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
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    main "$@"
fi
