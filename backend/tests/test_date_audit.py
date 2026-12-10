"""Exercise the read-only workbook audit with independently constructed seeds."""
from datetime import datetime
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import duckdb
import pandas as pd

with patch.object(sys, "path", [str(Path(__file__).parents[1] / "scripts"), *sys.path]):
    from audit_workbook_dates import audit
    from import_latest_workbooks import EXPECTED_HEADERS

class DateAuditTests(unittest.TestCase):
    def fixture(self, folder, second_row=False, wrong_date=False):
        headers = EXPECTED_HEADERS["SOH DATA.xlsx"]
        row = {key: None for key in headers}
        row.update({"DATE": "05/11/2026", "NAME": "Store A", "BRAND": "Brand", "CODE": "B1", "pc9": "NA", "Qty": 3})
        records = [row]
        if second_row:
            records.append({**row, "DATE": datetime(2026, 12, 1), "Qty": 7})
        pd.DataFrame(records, columns=headers).to_excel(folder / "SOH DATA.xlsx", sheet_name="SOH DATA", index=False)
        with duckdb.connect(str(folder / "soh_data_src.duckdb")) as con:
            con.execute("CREATE TABLE data(date TIMESTAMP, name VARCHAR, code VARCHAR, pc9 VARCHAR, qty BIGINT)")
            con.execute("INSERT INTO data VALUES (?, 'Store A', 'B1', NULL, 3)", [datetime(2026, 5, 11) if wrong_date else datetime(2026, 11, 5)])

    def test_correct_dates_and_na_normalization(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            self.fixture(folder)
            report = audit("soh_data_src.duckdb", folder, folder)
            self.assertTrue(report["ok"], report)

    def test_detects_day_month_swap_without_modifying_database(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            self.fixture(folder, wrong_date=True)
            before = (folder / "soh_data_src.duckdb").read_bytes()
            report = audit("soh_data_src.duckdb", folder, folder)
            self.assertEqual(report["date_mismatches"]["date"], 1)
            self.assertEqual(before, (folder / "soh_data_src.duckdb").read_bytes())

    def test_counts_unimported_rows_in_source_totals_and_ranges(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            self.fixture(folder, second_row=True)
            report = audit("soh_data_src.duckdb", folder, folder)
            self.assertEqual((report["source_rows"], report["imported_rows"]), (2, 1))
            self.assertEqual(report["source_totals"]["qty"], "10")
            self.assertEqual(report["imported_totals"]["qty"], "3")
            self.assertEqual(report["source_date_ranges"]["date"][1], "2026-12-01 00:00:00")
            self.assertFalse(report["ok"])

if __name__ == "__main__":
    unittest.main()
