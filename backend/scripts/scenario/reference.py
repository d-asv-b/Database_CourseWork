"""Часовые цены BTC/USDT для контролируемого сценария S03."""

from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
import fcntl
import json
from pathlib import Path
import re
import subprocess
import time

HOUR = 3600000
URL = "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=25"
LEGACY_ACCEPTED = {"OPEN", "PARTIALLY_FILLED", "FILLED", "CANCELED"}


def price(text):
    if not isinstance(text, str) or not re.fullmatch(r"[0-9]{1,9}(?:[.][0-9]{1,12})?", text):
        raise ValueError("Invalid BTCUSDT price")
    value = Decimal(text)
    if value < 5:
        raise ValueError("Price below scenario spread")
    return value


def candles(rows, end, hours):
    if hours not in (12, 24) or not isinstance(rows, list):
        raise ValueError("Expected 12 or 24 hourly candles")
    start = end - hours * HOUR
    result = []
    for row in rows:
        if not isinstance(row, list) or len(row) < 7 or type(row[0]) is not int:
            raise ValueError("Invalid candle")
        if not start <= row[0] < end:
            continue
        if row[0] != start + len(result) * HOUR or row[6] != row[0] + HOUR - 1:
            raise ValueError("Unexpected candle time")
        # Шаг цены стенда S03 равен одному USDT. Цена закрытия доступна только отчёту.
        opening = price(row[1]).to_integral_value(rounding=ROUND_HALF_UP)
        price(row[4])
        result.append({"start_ms": row[0], "open": row[1], "close": row[4],
                       "reference": str(opening)})
    if len(result) != hours:
        raise ValueError("Incomplete BTCUSDT history")
    return result


def fetch(hours):
    end = int(time.time() // 3600) * HOUR
    folder = Path.home() / ".cache" / "exchange-scenario"
    folder.mkdir(parents=True, exist_ok=True)
    # Один запрос на оба окна. Параллельные запуски не ждут сетевого ответа.
    with (folder / "btc-hourly.json").open("a+") as cache:
        fcntl.flock(cache, fcntl.LOCK_EX | fcntl.LOCK_NB)
        cache.seek(0)
        try:
            previous = json.load(cache)
        except ValueError:
            previous = {}
        if isinstance(previous, dict) and previous.get("end") == end:
            return candles(previous.get("rows"), end, hours)

        cache.seek(0)
        cache.truncate()
        json.dump({"end": end, "rows": []}, cache)
        cache.flush()
        raw = subprocess.check_output(
            ["curl", "-q", "--fail", "--silent", "--show-error", "--connect-timeout", "3",
             "--max-time", "8", "--max-filesize", "65536", URL], timeout=10)
        rows = json.loads(raw)
        result = candles(rows, end, hours)
        cache.seek(0)
        cache.truncate()
        json.dump({"end": end, "rows": rows}, cache)
        return result


def compare(payload):
    source = payload.get("reference")
    if not source or not source["candles"]:
        raise ValueError("No external prices in this archive")
    history = source["candles"]
    steps = source["steps_per_hour"]
    commands = payload["commands"]
    if len(history) not in (12, 24) or steps < 1 or len(commands) != steps * len(history):
        raise ValueError("Invalid reference schedule")

    # В S03 заявки нумеруются с единицы в порядке принятия. Сделку вызывает
    # более поздняя из двух заявок, в том числе при частичном исполнении.
    order_hours = {}
    for index, item in enumerate(commands):
        if item["action"] != "place":
            continue
        # В первых архивах X01 записан только статус или код отказа.
        if "accepted" in item:
            accepted = item["accepted"]
        else:
            accepted = item["result"] in LEGACY_ACCEPTED
        if not isinstance(accepted, bool):
            raise ValueError("Invalid placement acceptance flag")
        if accepted:
            order_hours[len(order_hours) + 1] = index // steps
    if len(order_hours) != len(payload["results"]["orders"]):
        raise ValueError("Order history does not match the journal")

    closes = {}
    for buy, sell, execution, _ in payload["results"]["trades"]:
        closes[order_hours[max(buy, sell)]] = Decimal(execution)

    rows = []
    errors = []
    percentages = []
    for hour, candle in enumerate(history):
        real = price(candle["close"])
        virtual = closes.get(hour)
        stamp = datetime.fromtimestamp(candle["start_ms"] // 1000, timezone.utc)
        row = {"hour_utc": stamp.isoformat(), "reference": candle["reference"],
               "real_close": candle["close"], "virtual_close": None, "delta_pct": None}
        if virtual is not None:
            delta = virtual - real
            percent = delta * 100 / real
            errors.append(abs(delta))
            percentages.append(abs(percent))
            row.update(virtual_close=format(virtual.normalize(), "f"), delta_pct=str(round(percent, 6)))
        rows.append(row)

    def mean(values):
        return str(round(sum(values) / len(values), 6)) if values else None

    return {"source": source["url"], "hours": len(rows), "hours_with_trades": len(errors),
            "mae_usdt": mean(errors), "mape_pct": mean(percentages), "series": rows}
