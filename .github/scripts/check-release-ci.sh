#!/usr/bin/env bash
# Проверяет успешные Backend и Frontend на push в master для точного SHA.
# Любое неопределённое состояние (нет запуска, сбой, ожидание дольше лимита)
# завершает проверку ошибкой: публикация не должна проходить без подтверждённого CI.
set -euo pipefail

: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GITHUB_TOKEN:?GITHUB_TOKEN is required}"
: "${GITHUB_SHA:?GITHUB_SHA is required}"

if [[ ! "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "GITHUB_SHA должен быть полным 40-символьным SHA: $GITHUB_SHA" >&2
    exit 1
fi

api="${GITHUB_API_URL:-https://api.github.com}"
absent_grace="${CI_GATE_ABSENT_GRACE_SECONDS:-120}"
pending_timeout="${CI_GATE_PENDING_TIMEOUT_SECONDS:-3600}"
poll_interval="${CI_GATE_POLL_INTERVAL_SECONDS:-15}"
workflows=(backend frontend)
declare -A absent_since=()
declare -A last_state=()

latest_run() {
    local workflow=$1
    local url="${api}/repos/${GITHUB_REPOSITORY}/actions/workflows/${workflow}.yml/runs?head_sha=${GITHUB_SHA}&event=push&branch=master&per_page=100"
    local body
    if ! body=$(curl -fsSL --retry 3 --retry-delay 2 \
        -H "Authorization: Bearer ${GITHUB_TOKEN}" \
        -H "Accept: application/vnd.github+json" \
        -H "X-GitHub-Api-Version: 2022-11-28" \
        "$url"); then
        echo "Не удалось получить запуски ${workflow}.yml для $GITHUB_SHA" >&2
        return 1
    fi

    # Берём самый новый push-запуск в master именно для этого SHA.
    # Более старый успешный запуск не засчитывается, если новее есть другой.
    jq -r --arg sha "$GITHUB_SHA" --arg path ".github/workflows/${workflow}.yml" '
        [ .workflow_runs[]
          | select(.head_sha == $sha
              and .event == "push"
              and .head_branch == "master"
              and .path == $path)
        ]
        | sort_by(.created_at, .run_number, .id)
        | last
        | if . == null then ""
          else [.id, .status, (.conclusion // ""), .html_url, .created_at] | @tsv
          end
    ' <<<"$body"
}

report() {
    local workflow=$1 message=$2
    if [[ "${last_state[$workflow]:-}" != "$message" ]]; then
        echo "$message"
        last_state[$workflow]=$message
    fi
}

started=$SECONDS
while true; do
    all_success=true
    any_pending=false

    for workflow in "${workflows[@]}"; do
        run=$(latest_run "$workflow") || exit 1

        if [[ -z "$run" ]]; then
            all_success=false
            any_pending=true
            if [[ -z "${absent_since[$workflow]:-}" ]]; then
                absent_since[$workflow]=$SECONDS
            fi
            elapsed=$((SECONDS - absent_since[$workflow]))
            report "$workflow" "$workflow: нет push-запуска в master для $GITHUB_SHA (ожидание ${elapsed}s из ${absent_grace}s)"
            if (( elapsed >= absent_grace )); then
                echo "$workflow: запуск для $GITHUB_SHA отсутствует; публикация остановлена (проверьте triggers и paths-ignore)" >&2
                exit 1
            fi
            continue
        fi

        absent_since[$workflow]=""
        IFS=$'\t' read -r run_id status conclusion url created_at <<<"$run"
        report "$workflow" "$workflow: run $run_id status=$status conclusion=${conclusion:-none} sha=$GITHUB_SHA $url"

        if [[ "$status" == "completed" ]]; then
            if [[ "$conclusion" == "success" ]]; then
                :
            else
                echo "$workflow: последний запуск $run_id для $GITHUB_SHA завершился с conclusion=${conclusion:-none}; публикация остановлена" >&2
                exit 1
            fi
        else
            all_success=false
            any_pending=true
            elapsed=$((SECONDS - started))
            if (( elapsed >= pending_timeout )); then
                echo "$workflow: запуск $run_id для $GITHUB_SHA не завершился за ${pending_timeout}s (status=$status); публикация остановлена" >&2
                exit 1
            fi
        fi
    done

    if $all_success; then
        echo "Backend и Frontend успешно прошли для $GITHUB_SHA"
        exit 0
    fi

    if $any_pending; then
        sleep "$poll_interval"
    fi
done
