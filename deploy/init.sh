#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
mkdir -p secrets backups
for role in owner app; do
    if [[ ! -e secrets/$role ]]; then
        openssl rand -hex 32 > "secrets/$role"
    fi
    test -s "secrets/$role"
done
