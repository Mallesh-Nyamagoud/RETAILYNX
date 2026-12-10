"""Regression coverage for Indian date strings mixed with Excel date cells."""
from datetime import datetime
from pathlib import Path
import importlib.util
import unittest
import tempfile
import duckdb
from unittest.mock import patch
import pandas as pd

spec = importlib.util.spec_from_file_location("workbook_import", Path(__file__).parents[1] / "scripts" / "import_latest_workbooks.py")
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)

class WorkbookDateTests(unittest.TestCase):
    def mapped_dates(self, values):
        headers = importer.EXPECTED_HEADERS["TERTIARY DATA.xlsx"]
        source = pd.DataFrame({name: [None] * len(values) for name in headers})
        source.iloc[:, 6] = values
        with patch.object(importer.pd, "read_excel", side_effect=[pd.DataFrame([headers]), source]):
            return importer.read_mapped(Path("TERTIARY DATA.xlsx"), "DATA", 0, [("date", 6, "DATE")])["date"]

    def test_ambiguous_november_dates_remain_in_november(self):
        result = self.mapped_dates(["01/11/2026", "05/11/2026", "10/11/2026", "14/11/2026"])
        self.assertEqual(result.dt.month.tolist(), [11, 11, 11, 11])
        self.assertEqual(result.dt.day.tolist(), [1, 5, 10, 14])

    def test_mixed_excel_dates_and_text_preserve_values(self):
        result = self.mapped_dates([datetime(2026, 11, 5), "05/11/2026", "2026-11-05"])
        self.assertEqual(result.tolist(), [pd.Timestamp("2026-11-05")] * 3)

    def test_fiscal_year_boundary_is_not_swapped(self):
        result = self.mapped_dates(["03/04/2026", "04/03/2026"])
        self.assertEqual(result.tolist(), [pd.Timestamp("2026-04-03"), pd.Timestamp("2026-03-04")])

    def test_invalid_dates_are_available_to_import_validation(self):
        self.assertTrue(self.mapped_dates(["invalid", None]).isna().all())

class TertiaryPeriodValidationTests(unittest.TestCase):
    def run_import(self, month, fiscal_year, should_pass):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            headers = importer.EXPECTED_HEADERS["TERTIARY DATA.xlsx"]
            record = {key: None for key in headers}
            record.update({"Brand": "KRAUS", "BRAND CODE": "KW-001", "ADONIS_CODE": "AGS-003", "DATE": "05/11/2026", "MONTH": month, "FY ": fiscal_year, "Qty": 1, "Bill_Val": 1500})
            pd.DataFrame([record], columns=headers).to_excel(root / "TERTIARY DATA.xlsx", sheet_name="DATA", index=False)
            target = root / "tertiary_data_src.duckdb"
            with duckdb.connect(str(target)) as con:
                con.execute("CREATE TABLE original_data AS SELECT 42 AS sentinel")
            selected = {"tertiary_data_src.duckdb": importer.MAPS["tertiary_data_src.duckdb"]}
            args = ["import", "--input-dir", str(root), "--data-dir", str(root)]
            with patch.object(importer, "MAPS", selected), patch("sys.argv", args):
                if should_pass:
                    importer.main()
                else:
                    with self.assertRaisesRegex(ValueError, "dates disagree with source MONTH/FY"):
                        importer.main()
            with duckdb.connect(str(target), read_only=True) as con:
                if should_pass:
                    self.assertEqual(con.execute("SELECT date, bill_val FROM data").fetchone(), (datetime(2026, 11, 5).date(), 1500))
                else:
                    self.assertEqual(con.execute("SELECT sentinel FROM original_data").fetchone(), (42,))

    def test_replacement_preserves_day_first_date_and_value(self):
        self.run_import("November", "FY2026-27", True)

    def test_wrong_month_leaves_existing_seed_intact(self):
        self.run_import("May", "FY2026-27", False)

    def test_wrong_fiscal_year_leaves_existing_seed_intact(self):
        self.run_import("November", "FY2025-26", False)

if __name__ == "__main__":
    unittest.main()
