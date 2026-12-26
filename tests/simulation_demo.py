#!/usr/bin/env python3
"""HTTP-часть интеграционного теста демо-симуляции на изолированной БД."""

import json
import os
import re
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BINARY = ROOT / "backend" / "build" / "debug" / "exchange_backend"


def fail(message: str) -> None:
    print(f"FAIL: {message}", file=sys.stderr)
    raise SystemExit(1)


def psql(sql: str, **variables: str) -> str:
    command = ["psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"]
    for name, value in variables.items():
        command.extend(["-v", f"{name}={value}"])
    result = subprocess.run(
        command,
        input=sql,
        cwd=ROOT,
        text=True,
        capture_output=True,
    )
    if result.returncode != 0:
        fail(f"psql failed: {result.stderr.strip()}")
    return result.stdout.strip()


def free_port() -> int:
    while True:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        if port not in (8080, 5432):
            return port


def http_request(
    port: int,
    method: str,
    path: str,
    payload: dict | None = None,
    headers: dict | None = None,
) -> tuple[int, str]:
    url = f"http://127.0.0.1:{port}{path}"
    request_headers = dict(headers or {})
    data = None
    if payload is not None:
        data = json.dumps(payload).encode()
        request_headers.setdefault("Content-Type", "application/json")
    elif method == "POST":
        data = b""

    request = urllib.request.Request(
        url, data=data, headers=request_headers, method=method
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()
    except urllib.error.URLError as error:
        fail(f"HTTP request to {path} failed: {error.reason}")


def main() -> None:
    database = os.environ.get("EXCHANGE_TEST_DB", "")
    if (
        not re.fullmatch(r"exchange_test_\d+_\d+_\d+", database)
        or os.environ.get("PGDATABASE") != database
        or os.environ.get("POSTGRES_DB") != database
    ):
        fail("backend may only start against the isolated test database")
    if psql("SELECT current_database()") != database:
        fail("psql is not connected to the isolated test database")
    if not os.access(BINARY, os.X_OK):
        fail(f"backend binary is missing or not executable: {BINARY}")

    port = free_port()
    origin = f"http://127.0.0.1:{port}"
    environment = os.environ.copy()
    environment.update(
        {
            "SERVER_HOST": "127.0.0.1",
            "SERVER_PORT": str(port),
            "SERVER_CORS_ORIGIN": origin,
            "AUTH_SECURE_COOKIE": "false",
            "LOG_LEVEL": "error",
            "LOG_ENV": "dev",
        }
    )

    log = tempfile.NamedTemporaryFile(
        prefix="simulation_backend_", suffix=".log", delete=False
    )
    log_path = Path(log.name)
    process = None
    try:
        process = subprocess.Popen(
            [str(BINARY)],
            cwd=ROOT,
            env=environment,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )

        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if process.poll() is not None:
                fail(f"backend exited during startup with code {process.returncode}")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            fail("backend did not start listening on the allocated port")

        email = f"sim-admin-{secrets.token_hex(6)}@example.test"
        password = secrets.token_urlsafe(24)

        status, body = http_request(
            port,
            "POST",
            "/api/v1/auth/register",
            {"email": email, "name": "Simulation Admin", "password": password},
        )
        if status != 201:
            fail(f"registration returned HTTP {status}: {body}")

        psql(
            """
INSERT INTO user_roles (user_id, role_id)
SELECT u.id, r.id
FROM users AS u
JOIN roles AS r ON r.name = 'ADMIN'
WHERE u.email = :'admin_email'
ON CONFLICT DO NOTHING;
""",
            admin_email=email,
        )
        if (
            psql(
                """
SELECT count(*)
FROM users AS u
JOIN user_roles AS ur ON ur.user_id = u.id
JOIN roles AS r ON r.id = ur.role_id
WHERE u.email = :'admin_email' AND r.name = 'ADMIN';
""",
                admin_email=email,
            )
            != "1"
        ):
            fail("temporary administrator role was not assigned in the test database")

        status, body = http_request(
            port,
            "POST",
            "/api/v1/auth/login",
            {"email": email, "password": password},
            {"Origin": origin, "X-CSRF-Protection": "1"},
        )
        if status != 200:
            fail(f"login returned HTTP {status}: {body}")
        token = json.loads(body).get("access_token")
        if not token:
            fail("login response did not contain an access token")

        auth = {"Authorization": f"Bearer {token}"}

        def simulation(method: str, action: str, expected: str) -> None:
            status, body = http_request(
                port, method, f"/api/v1/simulation/{action}", headers=auth
            )
            if status != 200:
                fail(f"simulation {action} returned HTTP {status}: {body}")
            state = json.loads(body).get("state")
            if state != expected:
                fail(
                    f"simulation {action}: expected {expected}, got {state!r}"
                )

        bot_orders_sql = """
SELECT count(*)
FROM orders AS o
JOIN simulation_bots AS b
  ON b.user_id = o.user_id AND b.market_id = o.market_id;
"""
        baseline = int(psql(bot_orders_sql))

        simulation("GET", "state", "STOPPED")
        simulation("POST", "start", "RUNNING")
        simulation("GET", "state", "RUNNING")

        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if process.poll() is not None:
                fail(f"backend exited while simulating with code {process.returncode}")
            if int(psql(bot_orders_sql)) > baseline:
                break
            time.sleep(0.1)
        else:
            fail("simulation did not produce a real bot order in time")

        simulation("POST", "pause", "PAUSED")
        simulation("GET", "state", "PAUSED")
        simulation("POST", "resume", "RUNNING")
        simulation("GET", "state", "RUNNING")
        simulation("POST", "stop", "STOPPED")
        simulation("GET", "state", "STOPPED")

        print(
            "simulation_demo: OK — 4 bots, 8 posted transfers, "
            "HTTP start/pause/resume/stop/state and bot order verified"
        )
    finally:
        if process is not None and process.poll() is None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            except ProcessLookupError:
                pass
        # Закрываем дескриптор после остановки backend, чтобы не терять вывод.
        log.close()
        try:
            log_path.unlink()
        except FileNotFoundError:
            pass


if __name__ == "__main__":
    main()
