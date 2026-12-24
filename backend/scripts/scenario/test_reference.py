"""Проверки источника и расчёта отклонений без сетевых обращений."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import reference


def series():
    return [[i * reference.HOUR, "100.50", "120", "95", "100", "1",
             (i + 1) * reference.HOUR - 1] for i in range(25)]


class ReferenceTest(unittest.TestCase):
    def test_windows_share_cache_and_ignore_incomplete_hour(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(Path, "home", return_value=Path(folder)), \
                patch("reference.time.time", return_value=24 * 3600 + 1), \
                patch("reference.subprocess.check_output", return_value=json.dumps(series())) as fetch:
            day = reference.fetch(24)
            half = reference.fetch(12)
            fetch.assert_called_once()
            self.assertEqual(len(day), 24)
            self.assertEqual(half, day[12:])
            self.assertEqual(day[-1]["start_ms"], 23 * reference.HOUR)
            self.assertEqual(day[0]["reference"], "101")

    def test_current_cache_without_rows(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(Path, "home", return_value=Path(folder)):
            cache = Path(folder) / ".cache" / "exchange-scenario" / "btc-hourly.json"
            cache.parent.mkdir(parents=True)
            cache.write_text(json.dumps({"end": 24 * reference.HOUR}))
            with patch("reference.time.time", return_value=24 * 3600 + 1), patch(
                "reference.subprocess.check_output", side_effect=AssertionError("Unexpected network")
            ):
                with self.assertRaises(ValueError):
                    reference.fetch(12)

    def test_invalid_history(self):
        end = 24 * reference.HOUR
        with self.assertRaises(ValueError):
            reference.candles(series()[1:], end, 24)
        for value in ("NaN", "0", "-2", "1e9", None):
            rows = series()
            rows[5][4] = value
            with self.assertRaises(ValueError):
                reference.candles(rows, end, 24)

    def test_last_execution_and_missing_hours(self):
        history = reference.candles(series(), 12 * reference.HOUR, 12)
        accepted = {"action": "place", "result": "OPEN"}
        rejected = {"action": "place", "accepted": False, "result": "NEW_FAILURE"}
        placed = {"action": "place", "accepted": True, "result": "NEW_STATUS"}
        commands = [accepted, rejected, {"action": "cancel"}, accepted] + [placed] * 20
        results = {"orders": [None] * 22, "trades": [
            [1, 2, "101", "1"], [2, 1, "105", "1"], [3, 1, "97", "1"]]}
        report = reference.compare({
            "reference": {"url": reference.URL, "steps_per_hour": 2, "candles": history},
            "commands": commands, "results": results})
        self.assertEqual(report["hours_with_trades"], 2)
        self.assertIsNone(report["series"][0]["virtual_close"])
        self.assertEqual(report["series"][1]["virtual_close"], "105")
        self.assertEqual(float(report["series"][2]["delta_pct"]), -3)
        self.assertEqual(float(report["mae_usdt"]), 4)
        self.assertEqual(float(report["mape_pct"]), 4)


if __name__ == "__main__":
    unittest.main()
