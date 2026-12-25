#!/usr/bin/env bash
set -euo pipefail
umask 077
export PGPASSWORD="$(cat /run/secrets/owner_password)"
export PYTHONDONTWRITEBYTECODE=1
scenario=(python3 backend/scripts/scenario/archive.py --runner /usr/local/bin/exchange_scenario)

permissions() {
    psql -X -v ON_ERROR_STOP=1 -f deploy/access.sql
    # Только через compose run -T. psql формирует SCRAM verifier на клиенте.
    local password
    password=$(cat /run/secrets/app_password)
    printf '%s\n%s\n' "$password" "$password" |
        psql -X -v ON_ERROR_STOP=1 -c '\password exchange_app'
}

case "${1:-}" in
    migrate)
        bash database/migrate.sh
        permissions
        ;;
    record) "${scenario[@]}" record /backups/scenario.json ;;
    backup) python3 deploy/bundle.py backup "$2" ;;
    restore)
        python3 deploy/bundle.py restore "$2"
        bash database/migrate.sh
        permissions
        ;;
    replay) "${scenario[@]}" replay /backups/scenario.json ;;
    *) echo 'Expected migrate, record, backup NAME, restore NAME or replay' >&2; exit 2 ;;
esac
