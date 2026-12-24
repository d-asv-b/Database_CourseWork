"""Запись и повтор одного контролируемого рынка без подключения к рабочей бирже."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

import reference

HERE = Path(__file__).resolve().parent
MIGRATE = HERE.parents[2] / "database" / "migrate.sh"
VERSIONS = {"format": 1, "generator": "S01-v1", "rng": "mt19937_64", "matching": "price-time-v1"}
# Только данные стенда. Никакой SQL из файла архива не исполняется.
TABLES = {
    "users": "id, email, name, pwd_hash, status",
    "assets": "id, symbol, name, decimals",
    "markets": "id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status",
    "accounts": "user_id, asset_id, account_type, balance",
    "simulation_control": "singleton, state, seed, interval_ms",
    "simulation_markets": "market_id, reference_price, spread_ticks, jitter_ticks, extra_quantity_steps",
    "simulation_bots": "user_id, market_id, strategy, buy_weight, cancel_weight",
}


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def digest(data):
    return hashlib.sha256(encode(data)).hexdigest()


@contextmanager
def sandbox():
    env = os.environ.copy()
    for key in ("PGSERVICE", "PGHOSTADDR", "PGOPTIONS", "PGDATABASE"):
        env.pop(key, None)
    # migrate.sh не должен подхватить подключение к другой БД из .env.
    for key in ("PGHOST", "PGPORT", "PGUSER", "PGPASSWORD"):
        if not env.get(key):
            raise ValueError(f"Missing PostgreSQL setting: {key}")
    name = "exchange_scenario_" + uuid.uuid4().hex
    subprocess.run(["createdb", "--maintenance-db=postgres", "--template=template0", name],
                   env=env, check=True)
    try:
        env.update(PGDATABASE=name, POSTGRES_DB=name)
        subprocess.run(["bash", MIGRATE], env=env, check=True, stdout=subprocess.DEVNULL)
        yield env
    finally:
        subprocess.run(["dropdb", "--maintenance-db=postgres", name], env=env, check=True)


def sql(env, query, **variables):
    args = ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1"]
    for key, value in variables.items():
        args.extend(["-v", f"{key}={value}"])
    return subprocess.check_output(args, input=query, env=env, text=True).strip()


def schema(env):
    query = """
        SELECT json_agg(json_build_array(version, filename, checksum) ORDER BY version)
        FROM schema_migrations;
    """
    return json.loads(sql(env, query))


def snapshot(env):
    # Один SELECT фиксирует все таблицы и начальные остатки в одном снимке.
    parts = [
        f"'{table}', ARRAY(SELECT row_to_json(r) FROM "
        f"(SELECT {columns} FROM {table} ORDER BY {columns}) AS r)"
        for table, columns in TABLES.items()
    ]
    parts.append("""
        'ledger_baseline', ARRAY(
            SELECT json_build_array(u.email, s.symbol, a.account_type, a.balance)
            FROM accounts AS a
            JOIN assets AS s ON s.id = a.asset_id
            LEFT JOIN users AS u ON u.id = a.user_id
            ORDER BY u.email, s.symbol, a.account_type
        )
    """)
    query = "SELECT json_build_object(" + ", ".join(parts) + ");"
    return json.loads(sql(env, query), parse_float=str)


def restore(env, initial):
    statements = ["BEGIN;", "DELETE FROM simulation_control;"]
    for table, columns in TABLES.items():
        statements.append(f"""
            INSERT INTO {table} ({columns})
            SELECT {columns} FROM json_populate_recordset(NULL::{table}, :'data'::json -> '{table}');
        """)
    # Другая нумерация выявляет случайную привязку к идентификаторам исходного запуска.
    statements.extend(["ALTER TABLE orders ALTER COLUMN id RESTART WITH 100001;", "COMMIT;"])
    sql(env, "\n".join(statements), data=encode(initial).decode())
    if snapshot(env) != initial:
        raise ValueError("Restored snapshot or ledger baseline differs")


def execute(env, runner, count, journal=None, prices=None):
    mode = "record" if journal is None else "replay"
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "commands.json"
        if journal is not None:
            path.write_bytes(encode(journal))
        args = [runner, mode, str(count), path]
        if prices:
            schedule = Path(folder) / "prices.json"
            schedule.write_bytes(encode(prices))
            args.append(schedule)
        subprocess.run(args, env=env, check=True)
        commands = json.loads(path.read_bytes())
    results = json.loads(sql(env, (HERE / "results.sql").read_text()), parse_float=str)
    return commands, results


def publish(path, payload):
    archive = encode({"payload": payload, "sha256": digest(payload)})
    with tempfile.TemporaryDirectory(dir=path.parent) as folder:
        staged = Path(folder) / "archive"
        with staged.open("wb") as stream:
            stream.write(archive)
            stream.flush()
            os.fsync(stream.fileno())
        # Атомарно создаём новое имя без перезаписи существующего опыта.
        os.link(staged, path)


def record(path, runner, seed, count, hours=None):
    if not 0 <= seed < 2**63 or not 1 <= count <= 10000:
        raise ValueError("Expected a nonnegative bigint seed and 1..10000 commands")
    history = []
    if hours is not None:
        if hours not in (12, 24) or count % hours:
            raise ValueError("Use an equal number of commands per hour")
        try:
            history = reference.fetch(hours)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            print(f"Reference unavailable, using local settings: {error}", file=sys.stderr)

    with sandbox() as env:
        sql(env, (HERE / "venue.sql").read_text(), seed=seed)
        initial = snapshot(env)
        manifest = dict(VERSIONS, seed=seed, count=count, schema=schema(env))
        prices = [item["reference"] for item in history]
        commands, results = execute(env, runner, count, prices=prices)
    payload = dict(manifest=manifest, snapshot=initial, commands=commands, results=results)
    if hours is not None:
        payload["reference"] = dict(url=reference.URL, hours=hours, steps_per_hour=count // hours,
                                    candles=history, fallback=not history)
    publish(path, payload)


def load(path):
    archive = json.loads(path.read_bytes())
    payload = archive["payload"]
    if digest(payload) != archive["sha256"]:
        raise ValueError("Archive SHA-256 mismatch")
    return payload


def replay(path, runner):
    payload = load(path)
    manifest = payload["manifest"]
    initial = payload["snapshot"]
    commands = payload["commands"]
    if any(manifest[key] != value for key, value in VERSIONS.items()):
        raise ValueError("Unsupported scenario version")
    if len(initial["markets"]) != 1 or manifest["seed"] != initial["simulation_control"][0]["seed"]:
        raise ValueError("Invalid scenario configuration")
    if not isinstance(commands, list) or not 1 <= len(commands) <= 10000 or len(commands) != manifest["count"]:
        raise ValueError("Invalid command count")

    with sandbox() as env:
        if manifest["schema"] != schema(env):
            raise ValueError("Incompatible migrations")
        restore(env, initial)
        _, actual = execute(env, runner, len(commands), commands)
        for group, rows in actual.items():
            if rows != payload["results"][group]:
                raise ValueError(f"Different logical results: {group}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runner", type=Path)
    modes = parser.add_subparsers(dest="mode", required=True)
    create = modes.add_parser("record")
    create.add_argument("archive", type=Path)
    create.add_argument("--seed", type=int, default=789)
    create.add_argument("--count", type=int)
    create.add_argument("--hours", type=int, choices=(12, 24))
    modes.add_parser("report").add_argument("archive", type=Path)
    modes.add_parser("replay").add_argument("archive", type=Path)
    args = parser.parse_args()
    if args.mode == "report":
        print(json.dumps(reference.compare(load(args.archive)), indent=2))
        return
    if not args.runner:
        parser.error("--runner is required for record and replay")
    if args.mode == "record":
        count = args.count
        if count is None:
            count = 20 * args.hours if args.hours else 100
        record(args.archive, args.runner.resolve(), args.seed, count, args.hours)
    else:
        replay(args.archive, args.runner.resolve())
    print(f"{args.mode} OK: {args.archive}")


if __name__ == "__main__":
    main()
