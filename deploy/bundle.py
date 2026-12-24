"""Связанная копия PostgreSQL и опубликованного архива S03."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend/scripts/scenario"))
import archive

ROOT = Path("/backups")
SCENARIO = ROOT / "scenario.json"
FILES = ("exchange.dump", "scenario.json")


def checksums(folder):
    result = {}
    for name in FILES:
        with (folder / name).open("rb") as stream:
            result[name] = hashlib.file_digest(stream, "sha256").hexdigest()
    return result


def backup(folder):
    if folder.exists():
        raise FileExistsError(folder)
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        stage = Path(tmp)
        shutil.copyfile(SCENARIO, stage / SCENARIO.name)
        payload = archive.load(stage / SCENARIO.name)
        if payload["manifest"]["schema"] != archive.schema(os.environ):
            raise ValueError("Scenario and database migrations differ")
        started = datetime.now(timezone.utc).isoformat()
        subprocess.run(["pg_dump", "-Fc", "--no-privileges", "-f", stage / FILES[0],
                        os.environ["PGDATABASE"]], check=True)
        manifest = {"version": 1, "dump_started_utc": started, "sha256": checksums(stage)}
        (stage / "manifest.json").write_text(json.dumps(manifest, indent=2))
        stage.rename(folder)


def restore(folder):
    manifest = json.loads((folder / "manifest.json").read_bytes())
    if manifest["version"] != 1 or checksums(folder) != manifest["sha256"]:
        raise ValueError("Invalid backup or checksum mismatch")
    scenario = folder / SCENARIO.name
    payload = archive.load(scenario)
    occupied = archive.sql(os.environ, "SELECT EXISTS (SELECT FROM pg_tables WHERE schemaname = 'public')")
    if occupied != "f" or SCENARIO.exists():
        raise ValueError("Restore requires an empty database and no current scenario")
    subprocess.run(["pg_restore", "--single-transaction", "--no-owner", "--no-privileges",
                    "-d", os.environ["PGDATABASE"], folder / FILES[0]], check=True)
    if payload["manifest"]["schema"] != archive.schema(os.environ):
        raise ValueError("Restored migrations differ from scenario")
    with SCENARIO.open("xb") as out:
        out.write(scenario.read_bytes())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["backup", "restore"])
    parser.add_argument("name")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", args.name):
        parser.error("Invalid backup name")
    operation = backup if args.mode == "backup" else restore
    operation(ROOT / args.name)
