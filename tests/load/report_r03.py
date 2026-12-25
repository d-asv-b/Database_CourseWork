"""Сводка сравнимых прогонов R03. Исходные снимки остаются в каталоге запуска."""

import argparse
from collections import Counter
import csv
import json
from pathlib import Path
import sys

from report import summarize


def summarize_run(path, variant):
    result = json.loads(path.read_text())
    trade = summarize(path, strict=False)
    statements = result["sql_stats"]
    # Это весь трафик профиля. В него входят отмены и проверка сессий.
    calls = sum(row["calls"] for row in statements)
    durable = result["after"]["metrics"]
    waits = Counter()
    for sample in result["wait_samples"]:
        waits.update(sample)
    accepted = trade["accepted"]
    return dict(
        version=variant, run=path.stem, markets=trade["markets"], target=trade["target"],
        pending=result["after"]["sql"]["pending"],
        reconciled=not result["reconciliation_errors"],
        accepted=accepted, orders_sql=trade["orders_sql"], settled=trade["settled"],
        window_post_s=trade["window_post_s"], post_s=trade["post_s"],
        p95_ms=trade["p95_ms"], p99_ms=trade["p99_ms"],
        rejected=trade["rejected_4xx"], errors=trade["errors"], dropped=trade["dropped"],
        peak_http=trade["peak_http"], sql_calls=calls,
        sql_calls_per_post=round(calls / accepted, 2) if accepted else None,
        commit_p95_ms=durable["transaction_commit"]["p95_ms"],
        fence_p95_ms=durable["writer_fence"]["p95_ms"],
        market_execution_p95_ms=durable["market_execution"]["p95_ms"],
        lock_samples=sum(count for event, count in waits.items() if event.startswith("Lock:")),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    args = parser.parse_args()
    rows = []
    for name, folder in (("baseline", args.before), ("optimized", args.after)):
        rows.extend(summarize_run(path, name) for path in sorted(folder.glob("m*-r*.json")))
    if not rows:
        parser.error("Missing measurements")
    output = csv.DictWriter(sys.stdout, fieldnames=rows[0].keys(), lineterminator="\n")
    output.writeheader()
    output.writerows(rows)
