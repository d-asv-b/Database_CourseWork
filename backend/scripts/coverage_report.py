"""Сводка покрытия строк backend/src и SVG для README."""

import gzip
import json
from collections import defaultdict
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


def collect(build, source):
    lines = defaultdict(dict)
    with TemporaryDirectory() as directory:
        for notes in sorted((build / "CMakeFiles").glob("*.dir/**/*.gcno")):
            # У файлов без .gcda все счётчики нулевые. Они тоже входят в знаменатель.
            subprocess.run(["gcov", "--json-format", str(notes)], cwd=directory,
                           stdout=subprocess.DEVNULL, check=True,
                           stderr=None if notes.with_suffix(".gcda").exists() else subprocess.DEVNULL)
            report = next(Path(directory).glob("*.gcov.json.gz"))
            with gzip.open(report) as stream:
                data = json.load(stream)
            report.unlink()

            for item in data["files"]:
                path = (Path(data["current_working_directory"]) / item["file"]).resolve()
                if not path.is_relative_to(source):
                    continue

                # Строки шаблонов и заголовков могут встречаться в нескольких объектах.
                counts = lines[path.relative_to(source)]
                for line in item["lines"]:
                    number = line["line_number"]
                    counts[number] = counts.get(number, False) or line["count"] > 0

    return {path: (sum(rows.values()), len(rows)) for path, rows in lines.items() if rows}


def badge(percent):
    color = "#22863a" if percent >= 80 else "#b36b00" if percent >= 60 else "#c43e33"
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="128" height="20" role="img">
  <title>Backend line coverage: {percent:.1f}%</title>
  <clipPath id="rounded"><rect width="128" height="20" rx="3"/></clipPath>
  <g clip-path="url(#rounded)">
    <rect width="76" height="20" fill="#555"/>
    <rect x="76" width="52" height="20" fill="{color}"/>
  </g>
  <g fill="white" font-family="Verdana,sans-serif" font-size="11" text-anchor="middle">
    <text x="38" y="14">coverage</text>
    <text x="102" y="14">{percent:.1f}%</text>
  </g>
</svg>
"""


def main(build):
    files = collect(build.resolve(), Path("src").resolve())
    if not files:
        raise SystemExit("No backend coverage data found. Build with GCC and --coverage.")

    covered = sum(hit for hit, _ in files.values())
    total = sum(count for _, count in files.values())
    percent = 100 * covered / total
    summary = [
        f"## Покрытие строк backend — {percent:.1f}% ({covered} из {total})",
        "",
        "| Файл в `backend/src` | Покрыто строк | Покрытие |",
        "|---|---:|---:|",
    ]
    for path, (hit, count) in sorted(files.items()):
        summary.append(f"| `{path}` | {hit}/{count} | {100 * hit / count:.1f}% |")

    report = "\n".join(summary) + "\n"
    (build / "coverage.md").write_text(report, encoding="utf-8")
    (build / "coverage.svg").write_text(badge(percent), encoding="utf-8")
    print(report)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
