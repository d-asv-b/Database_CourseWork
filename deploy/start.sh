#!/usr/bin/env bash
set -euo pipefail
export POSTGRES_PASSWORD="$(cat /run/secrets/app_password)"
cd /tmp
exec setpriv --reuid=10001 --regid=10001 --clear-groups --no-new-privs exchange_backend
