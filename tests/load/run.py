"""R02. Запускать в изолированном контейнере с локальным PostgreSQL 18."""

from contextlib import contextmanager
import gzip
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import uuid

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUT = Path(sys.argv[1])
PROFILE = "--r03" in sys.argv
BASE = "http://127.0.0.1:18902"
ENV = dict(os.environ, PGHOST="127.0.0.1", PGPORT="5432", PGUSER="exchange",
           PGPASSWORD="r02-test", SERVER_HOST="127.0.0.1", SERVER_PORT="18902",
           SERVER_CORS_ORIGIN=BASE, LOG_LEVEL="warn", AUTH_LOGIN_IP_LIMIT="30")
if PROFILE:
    ENV["PGPORT"] = os.environ.get("R03_PGPORT", "5432")
    ENV["PGCLIENTENCODING"] = "UTF8"
    ENV["AUTH_LOGIN_IP_LIMIT"] = "100"
for key in ("PGSERVICE", "PGHOSTADDR", "PGOPTIONS", "PGDATABASE"):
    ENV.pop(key, None)


def sql(env, query, *args):
    return subprocess.check_output(["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", *args],
                                   input=query, encoding="utf-8", env=env).strip()


def api(path, body=None, token=None):
    headers = {"Content-Type": "application/json", "Origin": BASE, "X-CSRF-Protection": "1"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = None if body is None else json.dumps(body).encode()
    request = Request(BASE + "/api/v1/" + path, data=data, headers=headers)
    with urlopen(request, timeout=10) as response:
        return json.load(response)


@contextmanager
def server():
    name = "exchange_load_" + uuid.uuid4().hex
    env = dict(ENV, PGDATABASE=name, POSTGRES_DB=name, POSTGRES_HOST=ENV["PGHOST"],
               POSTGRES_PORT=ENV["PGPORT"], POSTGRES_USER=ENV["PGUSER"],
               POSTGRES_PASSWORD=ENV["PGPASSWORD"])
    create = ["createdb", "--template=template0"]
    if PROFILE:
        create.extend(["--encoding=UTF8", "--locale=C"])
    subprocess.run([*create, name], env=ENV, check=True)
    try:
        subprocess.run(["bash", ROOT / "database/migrate.sh"], env=env, check=True,
                       stdout=subprocess.DEVNULL)
        backend = env.get("R03_BACKEND", "/tmp/release/exchange_backend") if PROFILE else "/tmp/release/exchange_backend"
        runtime = os.environ.get("R03_BACKEND_PATH") if PROFILE else None
        backend_env = dict(env, PATH=runtime + os.pathsep + env["PATH"]) if runtime else env
        process = subprocess.Popen([backend], env=backend_env)
        try:
            for _ in range(100):
                if process.poll() is not None:
                    raise RuntimeError(f"Backend exited during startup ({process.returncode})")
                try:
                    with urlopen(BASE + "/ready", timeout=1) as response:
                        if response.status == 200:
                            break
                except OSError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("Readiness timeout")
            yield env
        finally:
            process.terminate()
            process.wait(timeout=15)
    finally:
        subprocess.run(["dropdb", name], env=ENV, check=True)


def setup(env, markets):
    start = time.monotonic()
    users = []
    for index in range(4 * markets + 1):
        credentials = {"email": f"bot{index}@example.test", "password": "Load scenario 2026!"}
        if PROFILE and index:
            users.append(credentials)
            continue
        registration = dict(credentials, name=f"Bot {index}")
        try:
            api("auth/register", registration)
        except HTTPError as error:
            if error.code != 429:
                raise
            delay = int(error.headers["Retry-After"])
            print(f"Registration window full, waiting {delay}s", flush=True)
            time.sleep(delay)
            api("auth/register", registration)
        users.append(credentials)
    if PROFILE:
        # Подготовка пользователей не входит в нагрузку. Хеш создаёт штатная регистрация.
        clone = """
            INSERT INTO users (email, name, pwd_hash)
            SELECT 'bot' || n || '@example.test', 'Load user ' || n, pwd_hash
            FROM users CROSS JOIN generate_series(1, :last_user) AS n
            WHERE email = 'bot0@example.test';
        """
        sql(env, clone, "-v", f"last_user={4 * markets}")
    grant = """
        INSERT INTO user_roles (user_id, role_id)
        SELECT u.id, r.id FROM users AS u CROSS JOIN roles AS r
        WHERE u.email = :'admin' AND r.name = 'ADMIN';
    """
    sql(env, grant, "-v", "admin=" + users[-1]["email"])
    tokens = [api("auth/login", user)["access_token"] for user in users]
    admin = tokens.pop()
    auth_seconds = time.monotonic() - start
    sql(env, (HERE / "venue.sql").read_text(encoding="utf-8"), "-v", f"markets={markets}")
    sql(env, (HERE.parent / "reconcile.sql").read_text(encoding="utf-8"))
    return tokens, admin, auth_seconds


def operator():
    with server() as env:
        credentials = {"email": "bot0@example.test", "password": "Load scenario 2026!"}
        api("auth/register", dict(credentials, name="Operator"))
        sql(env, "INSERT INTO user_roles SELECT u.id, r.id FROM users u CROSS JOIN roles r WHERE r.name='ADMIN';")
        token = api("auth/login", credentials)["access_token"]
        venue = (HERE / "venue.sql").read_text(encoding="utf-8")
        start = time.monotonic()
        sql(env, venue, "-v", "markets=1")
        configured = time.monotonic()
        state = api("simulation/start", {}, token)
        running = time.monotonic()
        if state["state"] != "RUNNING":
            raise RuntimeError(state)
        api("simulation/stop", {}, token)
        return {"configuration_ms": (configured - start) * 1000,
                "to_running_ms": (running - start) * 1000}


def snapshot(env, admin):
    query = """
        SELECT json_build_object(
            'orders', (SELECT COUNT(*) FROM orders),
            'pending', (SELECT COUNT(*) FROM orders WHERE matching_pending),
            'trades', (SELECT COUNT(*) FROM trades),
            'settled', (SELECT COUNT(*) FROM trades t JOIN ledger_transactions l ON l.trade_id = t.id)
        );
    """
    return {"sql": json.loads(sql(env, query)), "metrics": api("metrics", token=admin)}


def phase(env, tokens, markets, rate, seconds, label):
    with tempfile.TemporaryDirectory() as folder:
        token_file = Path(folder) / "tokens.json"
        token_file.write_text(json.dumps(tokens))
        raw = Path(folder) / "points.json"
        settings = dict(env, TOKENS=str(token_file), RATE=str(rate), SECONDS=str(seconds),
                        MARKETS=str(markets), K6_NO_USAGE_REPORT="true")
        args = ["k6", "run", "--quiet", "--no-summary", "--out", f"json={raw}", HERE / "trade.js"]
        pending = []
        waits = []
        start = time.monotonic()
        with subprocess.Popen(args, env=settings) as process:
            while process.poll() is None:
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    count = sql(env, "SELECT COUNT(*) FROM orders WHERE matching_pending;")
                    pending.append([time.monotonic() - start, int(count)])
                    if PROFILE:
                        wait_query = """
                            SELECT COALESCE(json_object_agg(event, count), '{}')
                            FROM (
                                SELECT wait_event_type || ':' || wait_event AS event, count(*)
                                FROM pg_stat_activity
                                WHERE datname = current_database() AND state = 'active'
                                  AND wait_event IS NOT NULL AND pid <> pg_backend_pid()
                                GROUP BY wait_event_type, wait_event
                            ) AS waiting;
                        """
                        waits.append(json.loads(sql(env, wait_query)))
            if process.returncode:
                raise RuntimeError("k6 failed")

        # Сохраняем исходные точки k6 для каждого HTTP-ответа и пропуска, без заголовков.
        with raw.open() as stream, gzip.open(OUT / (label + ".jsonl.gz"), "wt") as saved:
            for line in stream:
                point = json.loads(line)
                if point["type"] == "Point" and point["metric"] in (
                    "http_req_duration", "dropped_iterations", "iterations", "scenario_start_ms"
                ):
                    saved.write(line)
        return (pending, waits) if PROFILE else pending


def measure(markets, rate, seconds, repeat=0):
    label = f"m{markets}-r{rate}" + (f"-n{repeat}" if repeat else "")
    if PROFILE and "--resume" in sys.argv:
        complete = all((OUT / (label + suffix)).is_file() for suffix in (".json", ".jsonl.gz"))
        if complete:
            return
    print(label, flush=True)
    with server() as env:
        if PROFILE:
            require_durable(env)
            sql(env, "CREATE EXTENSION pg_stat_statements;")
        tokens, admin, auth = setup(env, markets)
        phase(env, tokens, markets, 50, 5, label + "-warm")
        before = snapshot(env, admin)
        if PROFILE:
            sql(env, "SELECT pg_stat_statements_reset();")
        pending = phase(env, tokens, markets, rate, seconds, label)
        profiling = {}
        if PROFILE:
            pending, waits = pending
            profiling = {"sql_stats": statement_stats(env), "wait_samples": waits}
            explain = """
                EXPLAIN (ANALYZE, BUFFERS)
                SELECT account_id, sum(remaining_amount)
                FROM reservations
                WHERE status = 'ACTIVE' AND account_id IN (
                    SELECT account_id FROM reservations ORDER BY id DESC LIMIT 4
                )
                GROUP BY account_id;
            """
            profiling["reservation_plan"] = sql(env, explain)
        after = snapshot(env, admin)
        errors = sql(env, "SELECT violation, COUNT(*) FROM reconciliation_errors GROUP BY violation;")
        result = dict(markets=markets, rate=rate, seconds=seconds, auth_seconds=auth, pending=pending,
                      before=before, after=after, reconciliation_errors=errors, **profiling)
        (OUT / (label + ".json")).write_text(json.dumps(result, indent=2))
        print(before["sql"], after["sql"], errors, flush=True)
        if PROFILE and after["sql"]["pending"]:
            print("Run failed: pending orders remain after load", flush=True)
        if errors or (not PROFILE and after["sql"]["pending"]):
            raise RuntimeError("SQL reconciliation failed")


def require_durable(env):
    checks = "SELECT current_setting('fsync'), current_setting('synchronous_commit'), current_setting('full_page_writes');"
    if sql(env, checks) != "on|on|on":
        raise RuntimeError("R03 requires fsync, synchronous_commit and full_page_writes on")


def statement_stats(env):
    query = """
        SELECT COALESCE(json_agg(row_to_json(s) ORDER BY s.total_exec_time DESC), '[]')
        FROM (
            SELECT query, calls, total_exec_time, rows, shared_blks_hit, shared_blks_read,
                   wal_bytes
            FROM pg_stat_statements
            WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND query NOT LIKE '%json_object_agg(event, count)%'
              AND query NOT LIKE 'SELECT COUNT(*) FROM orders WHERE matching_pending%'
              AND query NOT LIKE '%pg_stat_statements_reset(%'
        ) AS s;
    """
    return json.loads(sql(env, query))


def profiles():
    points = [arg.removeprefix("--point=") for arg in sys.argv if arg.startswith("--point=")]
    if points:
        for point in points:
            markets, rate = map(int, point.split("x"))
            if not 1 <= markets <= 16 or not 1 <= rate <= 2000:
                raise ValueError("Expected --point=MARKETSxRATE with 1..16 markets and 1..2000 orders/s")
            measure(markets, rate, 10)
        return

    matrix = [(1, (100, 125, 150, 200)), (4, (400, 500, 750, 1000)),
              (8, (500, 750, 1000, 1500)), (16, (1000, 1500, 2000))]
    control = [(1, 100), (1, 300), (1, 500), (4, 300), (4, 500), (8, 1000)]
    if "--matrix" in sys.argv:
        for markets, rates in matrix:
            for rate in rates:
                measure(markets, rate, 10)
    for markets, rate in control:
        for repeat in range(1, 4):
            measure(markets, rate, 10, repeat)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=PROFILE and "--resume" in sys.argv)
    if PROFILE:
        if "--smoke" in sys.argv:
            measure(1, 10, 3)
        else:
            profiles()
        sys.exit(0)
    with (OUT / "matching.csv").open("w") as stream:
        subprocess.run(["/tmp/matching"], stdout=stream, check=True)
    (OUT / "operator.json").write_text(json.dumps(operator(), indent=2))
    if "--smoke" in sys.argv:
        measure(1, 10, 2)
    else:
        for markets in (1, 4):
            for rate in (100, 300):
                measure(markets, rate, 20)
