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
BASE = "http://127.0.0.1:18902"
ENV = dict(os.environ, PGHOST="127.0.0.1", PGPORT="5432", PGUSER="exchange",
           PGPASSWORD="r02-test", SERVER_HOST="127.0.0.1", SERVER_PORT="18902",
           SERVER_CORS_ORIGIN=BASE, LOG_LEVEL="warn", AUTH_LOGIN_IP_LIMIT="30")
for key in ("PGSERVICE", "PGHOSTADDR", "PGOPTIONS", "PGDATABASE"):
    ENV.pop(key, None)


def sql(env, query, *args):
    return subprocess.check_output(["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", *args],
                                   input=query, text=True, env=env).strip()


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
    subprocess.run(["createdb", "--template=template0", name], env=ENV, check=True)
    try:
        subprocess.run(["bash", ROOT / "database/migrate.sh"], env=env, check=True,
                       stdout=subprocess.DEVNULL)
        process = subprocess.Popen(["/tmp/release/exchange_backend"], env=env)
        try:
            for _ in range(100):
                if process.poll() is not None:
                    raise RuntimeError("Backend exited during startup")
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
    grant = """
        INSERT INTO user_roles (user_id, role_id)
        SELECT u.id, r.id FROM users AS u CROSS JOIN roles AS r
        WHERE u.email = :'admin' AND r.name = 'ADMIN';
    """
    sql(env, grant, "-v", "admin=" + users[-1]["email"])
    tokens = [api("auth/login", user)["access_token"] for user in users]
    admin = tokens.pop()
    auth_seconds = time.monotonic() - start
    sql(env, (HERE / "venue.sql").read_text(), "-v", f"markets={markets}")
    sql(env, (HERE.parent / "reconcile.sql").read_text())
    return tokens, admin, auth_seconds


def operator():
    with server() as env:
        credentials = {"email": "bot0@example.test", "password": "Load scenario 2026!"}
        api("auth/register", dict(credentials, name="Operator"))
        sql(env, "INSERT INTO user_roles SELECT u.id, r.id FROM users u CROSS JOIN roles r WHERE r.name='ADMIN';")
        token = api("auth/login", credentials)["access_token"]
        venue = (HERE / "venue.sql").read_text()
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
        start = time.monotonic()
        with subprocess.Popen(args, env=settings) as process:
            while process.poll() is None:
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    count = sql(env, "SELECT COUNT(*) FROM orders WHERE matching_pending;")
                    pending.append([time.monotonic() - start, int(count)])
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
        return pending


def measure(markets, rate, seconds):
    label = f"m{markets}-r{rate}"
    print(label, flush=True)
    with server() as env:
        tokens, admin, auth = setup(env, markets)
        phase(env, tokens, markets, 50, 5, label + "-warm")
        before = snapshot(env, admin)
        pending = phase(env, tokens, markets, rate, seconds, label)
        after = snapshot(env, admin)
        errors = sql(env, "SELECT violation, COUNT(*) FROM reconciliation_errors GROUP BY violation;")
        result = dict(markets=markets, rate=rate, seconds=seconds, auth_seconds=auth, pending=pending,
                      before=before, after=after, reconciliation_errors=errors)
        (OUT / (label + ".json")).write_text(json.dumps(result, indent=2))
        print(before["sql"], after["sql"], errors, flush=True)
        if errors or after["sql"]["pending"]:
            raise RuntimeError("SQL reconciliation failed")


if __name__ == "__main__":
    OUT.mkdir()
    with (OUT / "matching.csv").open("w") as stream:
        subprocess.run(["/tmp/matching"], stdout=stream, check=True)
    (OUT / "operator.json").write_text(json.dumps(operator(), indent=2))
    if "--smoke" in sys.argv:
        measure(1, 10, 2)
    else:
        for markets in (1, 4):
            for rate in (100, 300):
                measure(markets, rate, 20)
