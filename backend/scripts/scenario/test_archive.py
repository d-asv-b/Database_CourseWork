"""Интеграционный тест на временных БД, созданных внутри тестового окружения."""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

import archive


class ScenarioTest(unittest.TestCase):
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
