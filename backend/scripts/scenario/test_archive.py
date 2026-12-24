"""Интеграционный тест на временных БД, созданных внутри тестового окружения."""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import archive
import reference


class ScenarioTest(unittest.TestCase):
    def test_missing_cache_rows_keeps_matching(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(Path, "home", return_value=Path(folder)):
            cache = Path(folder) / ".cache" / "exchange-scenario" / "btc-hourly.json"
            cache.parent.mkdir(parents=True)
            cache.write_text(json.dumps({"end": 24 * reference.HOUR}))
            path = Path(folder) / "local.json"
            with patch("reference.time.time", return_value=24 * 3600 + 1):
                archive.record(path, RUNNER, 789, 120, 12)
            payload = archive.load(path)
            self.assertTrue(payload["reference"]["fallback"])
            self.assertTrue(payload["results"]["trades"])

    def test_external_reference(self):
        history = [{"start_ms": i * reference.HOUR, "open": str(40000 + i * 10),
                    "reference": str(40000 + i * 10), "close": "40200"} for i in range(12)]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "external.json"
            with patch.object(reference, "fetch", return_value=history):
                archive.record(path, RUNNER, 789, 240, 12)
            payload = archive.load(path)
            self.assertEqual(payload["reference"]["candles"], history)
            checked = set()
            for item in payload["commands"]:
                if item["action"] == "place":
                    self.assertIsInstance(item["accepted"], bool)
                if item.get("type") == "LIMIT":
                    hour = item["index"] // 20
                    offset = abs(int(item["price"]) - int(history[hour]["reference"]))
                    self.assertIn(offset, (1, 2, 3))
                    checked.add(hour)
            self.assertEqual(len(checked), 12)

            with patch.object(reference, "fetch", side_effect=AssertionError("Unexpected network")):
                archive.replay(path, RUNNER)
                self.assertGreater(reference.compare(payload)["hours_with_trades"], 0)

            local = path.with_name("fallback.json")
            with patch.object(reference, "fetch", side_effect=TimeoutError()):
                archive.record(local, RUNNER, 789, 120, 12)
            fallback = archive.load(local)
            self.assertTrue(fallback["reference"]["fallback"])
            self.assertTrue(fallback["results"]["trades"])
            with self.assertRaises(ValueError):
                reference.compare(fallback)

    def test_round_trip(self):
        source = os.environ["PGDATABASE"]
        self.assertTrue(source.startswith("exchange_test_"))
        self.assertEqual(source, os.environ["EXCHANGE_TEST_DB"])
        query = (archive.HERE / "results.sql").read_text()
        before = archive.sql(os.environ, query)

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "scenario.json"
            archive.record(path, RUNNER, 789, 100)
            original = path.read_bytes()
            payload = json.loads(original)["payload"]
            self.assertEqual(len(payload["commands"]), 100)
            self.assertIn("cancel", {item["action"] for item in payload["commands"]})
            for group in ("orders", "trades", "reservations", "ledger", "balances"):
                self.assertTrue(payload["results"][group], group)
            self.assertTrue(payload["snapshot"]["ledger_baseline"])
            archive.replay(path, RUNNER)
            archive.replay(path, RUNNER)

            with self.assertRaises(FileExistsError):
                archive.publish(path, {})
            self.assertEqual(path.read_bytes(), original)

            damaged = json.loads(original)
            damaged["payload"]["commands"].reverse()
            path.write_bytes(archive.encode(damaged))
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                archive.replay(path, RUNNER)

            # Даже с корректной контрольной суммой подмена результата должна выявляться.
            payload["results"]["balances"] = []
            wrong = path.with_name("wrong.json")
            archive.publish(wrong, payload)
            with self.assertRaisesRegex(ValueError, "balances"):
                archive.replay(wrong, RUNNER)

        self.assertEqual(before, archive.sql(os.environ, query))


if __name__ == "__main__":
    if not os.environ.get("EXCHANGE_TEST_DB"):
        sys.exit(77)
    RUNNER = Path(sys.argv.pop())
    unittest.main()
