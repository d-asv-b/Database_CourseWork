"""Пересчёт итогов R02 из снимков PostgreSQL и точек k6."""

from collections import Counter
import csv
from datetime import datetime
import gzip
import json
from math import ceil
from pathlib import Path
import statistics
import sys


def percentile(values, p):
    if not values:
        raise ValueError("No placement samples")
    return round(sorted(values)[ceil(p * len(values)) - 1], 3)


def summarize(path, *, strict=True):
    run = json.loads(path.read_text())
    points = []
    dropped = 0
    start = None
    iterations = 0
    with gzip.open(path.with_suffix(".jsonl.gz"), "rt") as stream:
        for line in stream:
            sample = json.loads(line)
            data = sample["data"]
            if sample["metric"] == "scenario_start_ms":
                start = data["value"]
            elif sample["metric"] == "dropped_iterations":
                dropped += int(data["value"])
            elif sample["metric"] == "iterations":
                iterations += int(data["value"])
            elif sample["metric"] == "http_req_duration":
                stamp = datetime.fromisoformat(data["time"].replace("Z", "+00:00"))
                points.append((stamp.timestamp() * 1000, data["value"], data["tags"]))
    if start is None or iterations != sum(t["method"] == "POST" for _, _, t in points):
        raise ValueError(f"Incomplete k6 run: {path}")

    seconds = run["seconds"]
    end = start + seconds * 1000
    span = max(seconds, (max(t for t, _, _ in points) - start) / 1000)
    events = []
    counts = Counter()
    placements = []
    cancels = []
    in_window = 0
    for stamp, duration, tags in points:
        events.extend([(stamp - duration, 1), (stamp, -1)])
        status = int(tags["status"])
        if tags["method"] == "POST":
            placements.append(duration)
            if status == 201 and start <= stamp < end:
                in_window += 1
        else:
            cancels.append(duration)
        if status == {"POST": 201, "DELETE": 200}[tags["method"]]:
            counts[tags["method"]] += 1
        elif 400 <= status < 500:
            counts["rejected"] += 1
        else:
            counts["errors"] += 1

    peak = active = 0
    for _, delta in sorted(events):
        active += delta
        peak = max(active, peak)
    before = run["before"]["sql"]
    after = run["after"]["sql"]
    settled = after["settled"] - before["settled"]
    metrics = run["after"]["metrics"]
    unreconciled = run["reconciliation_errors"] or after["pending"] or after["settled"] != after["trades"]
    if strict and unreconciled:
        raise ValueError(f"Unreconciled run: {path}")
    if strict and (before["pending"] or before["trades"] != before["settled"]):
        raise ValueError(f"Unsettled warmup: {path}")
    observed_settled = (metrics["settlement"]["total"]["success"]
                        - run["before"]["metrics"]["settlement"]["total"]["success"])
    if strict and observed_settled != settled:
        raise ValueError(f"Settlement metrics differ from SQL: {path}")

    return dict(
        markets=run["markets"], target=run["rate"], posts=iterations, accepted=counts["POST"],
        orders_sql=after["orders"] - before["orders"], cancels=len(cancels), canceled=counts["DELETE"],
        rejected_4xx=counts["rejected"], errors=counts["errors"], dropped=dropped,
        window_post_s=in_window / seconds, elapsed_s=round(span, 4),
        post_s=round(counts["POST"] / span, 3), settled=settled, settled_s=round(settled / span, 3),
        p95_ms=percentile(placements, .95), p99_ms=percentile(placements, .99),
        cancel_p95_ms=percentile(cancels, .95) if cancels else None,
        peak_http=peak, peak_pending_sample=max(value for _, value in run["pending"]),
        market_queue_p95_ms=round(metrics["market_queue"]["p95_ms"], 3),
        db_queue_p95_ms=round(metrics["db_queue"]["p95_ms"], 3),
        settlement_p95_ms=round(metrics["settlement"]["p95_ms"], 3),
    )


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    rows = [summarize(path) for path in sorted(folder.glob("m*-r*.json"))]
    if not rows:
        raise SystemExit("No runs in results directory")
    writer = csv.DictWriter(sys.stdout, fieldnames=rows[0].keys(), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    with (folder / "matching.csv").open() as stream:
        speeds = [int(row["pairs"]) / float(row["seconds"]) for row in csv.DictReader(stream)]
    print(f"Median matching fills/s: {statistics.median(speeds):.1f}", file=sys.stderr)
