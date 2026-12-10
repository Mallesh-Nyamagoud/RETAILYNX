"""Read-only, row-by-row audit of workbook dates and imported seed values."""
from __future__ import annotations
import argparse
from collections import Counter
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
import json
import re
import xml.etree.ElementTree as ET
from openpyxl.utils.cell import column_index_from_string
from pathlib import Path
import sys
import duckdb
from openpyxl import load_workbook
from openpyxl.utils.datetime import from_excel
from import_latest_workbooks import MAPS, EXPECTED_HEADERS, _header_key, quote


def source_date(value, epoch):
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, date):
        return datetime.combine(value, datetime.min.time())
    if isinstance(value, (float, int)):
        return from_excel(value, epoch)
    text = str(value).strip()
    for fmt in ("%d/%m/%Y", "%d/%m/%Y %H:%M:%S", "%d-%m-%Y", "%d-%m-%Y %H:%M:%S", "%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%d-%b-%Y"):
        try:
            return datetime.strptime(text, fmt)
        except ValueError:
            pass
    raise ValueError(f"Unsupported source date: {value!r}")


def worksheet_rows(workbook, sheet):
    """Stream cached XML cells without constructing millions of Cell objects."""
    namespace = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    with workbook._archive.open(sheet._worksheet_path) as stream:
        parser = ET.iterparse(stream, events=("start", "end"))
        _, root = next(parser)
        previous_row = 0
        for event, element in parser:
            if event != "end" or element.tag != namespace + "row":
                continue
            row_number = int(element.attrib["r"])
            for _ in range(previous_row + 1, row_number):
                yield [None] * sheet.max_column
            previous_row = row_number
            row = [None] * sheet.max_column
            for cell in element:
                index = column_index_from_string(re.match(r"[A-Z]+", cell.attrib["r"])[0]) - 1
                node = cell.find(namespace + "v")
                value = node.text if node is not None else None
                kind = cell.attrib.get("t", "n")
                if kind == "s" and value is not None:
                    value = sheet._shared_strings[int(value)]
                elif kind == "inlineStr":
                    value = "".join(cell.itertext())
                elif kind == "n" and value is not None:
                    value = float(value) if any(ch in value for ch in ".eE") else int(value)
                    if int(cell.attrib.get("s", 0)) in workbook._date_formats:
                        value = from_excel(value, workbook.epoch)
                elif kind == "b" and value is not None:
                    value = bool(int(value))
                elif kind == "d" and value is not None:
                    value = datetime.fromisoformat(value)
                row[index] = value
            yield row
            element.clear()
            root.clear()


def audit(filename, input_dir, data_dir):
    workbook_name, sheet, header, table, mapping = MAPS[filename]
    workbook = load_workbook(input_dir / workbook_name, read_only=True, data_only=True, keep_links=False)
    con = duckdb.connect(str(data_dir / filename), read_only=True)
    dates = [(name, idx, kind) for name, idx, kind in mapping if kind in ("DATE", "TIMESTAMP") and idx is not None]
    identities = [(name, idx) for name, idx, kind in mapping if name in {"adonis_store_code", "brand_code", "code", "name", "retailer_name", "bill_no", "stockno", "EAN", "pc9"} and idx is not None]
    measures = [(name, idx) for name, idx, kind in mapping if name in {"qty", "bill_val", "mrp_value", "taxable_value", "value"} and idx is not None]
    selected = [name for name, _, _ in dates] + [name for name, _ in identities] + [name for name, _ in measures]
    cursor = con.execute(f"SELECT {', '.join(map(quote, selected))} FROM {quote(table)} ORDER BY rowid")
    def imported_rows():
        while batch := cursor.fetchmany(5000):
            yield from batch
    imported = imported_rows()
    result = {"workbook": workbook_name, "database": filename, "source_rows": 0, "imported_rows": 0, "date_mismatches": dict.fromkeys([n for n, _, _ in dates], 0), "invalid_source_dates": 0, "identity_mismatches": 0, "value_mismatches": dict.fromkeys([n for n, _ in measures], 0), "source_period_mismatches": 0, "examples": [], "source_date_ranges": {}, "imported_date_ranges": {}}
    totals_source = Counter(); totals_imported = Counter()
    ranges_source = {}; ranges_imported = {}
    def norm(value):
        text = str(value).strip() if value is not None else ""
        return None if text in {"", "NA", "N/A", "#N/A", "NULL", "null", "NaN", "nan", "None", "<NA>"} else text
    numeric_identifiers = {name for name, _, kind in mapping if kind == "BIGINT"}
    def identity(name, value):
        text = norm(value)
        if text is None or name not in numeric_identifiers:
            return text
        try:
            return Decimal(text).normalize()
        except InvalidOperation:
            # The importer uses to_numeric(errors='coerce') for these fields.
            return None
    def money(value):
        return Decimal(str(value)) if value is not None and str(value).strip() else Decimal(0)
    def record_example(example):
        if len(result["examples"]) < 15:
            result["examples"].append(example)
    try:
        rows = worksheet_rows(workbook, workbook[sheet])
        for _ in range(header):
            next(rows)
        headers = list(next(rows))
        if [_header_key(v) for v in headers] != [_header_key(v) for v in EXPECTED_HEADERS[workbook_name]]:
            if filename != "soh_data_src.duckdb":
                raise ValueError("Workbook headers no longer match the import mapping")
            positions = {_header_key(value): index for index, value in enumerate(headers)}
            def remap(index):
                key = _header_key(EXPECTED_HEADERS[workbook_name][index])
                if key == "code":
                    key = "brandcode"
                return positions[key]
            dates = [(name, remap(idx), kind) for name, idx, kind in dates]
            identities = [(name, remap(idx)) for name, idx in identities]
            measures = [(name, remap(idx)) for name, idx in measures]
            result["source_layout_changed"] = True
        for excel_row, row in enumerate(rows, start=header + 2):
            if filename.startswith("store_master") and (not norm(row[0]) or not norm(row[3])):
                continue
            if all(value is None for value in row):
                continue
            result["source_rows"] += 1
            stored = next(imported, None)
            if stored is None:
                record_example({"excel_row": excel_row, "issue": "Source row has no imported counterpart"})
                for name, idx, kind in dates:
                    try:
                        expected = source_date(row[idx], workbook.epoch)
                    except ValueError as exc:
                        result["invalid_source_dates"] += 1
                        record_example({"excel_row": excel_row, "issue": str(exc)})
                        continue
                    if expected:
                        if kind == "DATE":
                            expected = expected.date()
                        low, high = ranges_source.get(name, (expected, expected))
                        ranges_source[name] = (min(low, expected), max(high, expected))
                for name, idx in measures:
                    totals_source[name] += money(row[idx])
                continue
            result["imported_rows"] += 1
            for offset, (name, idx, kind) in enumerate(dates):
                try:
                    expected = source_date(row[idx], workbook.epoch)
                except ValueError as exc:
                    result["invalid_source_dates"] += 1
                    record_example({"excel_row": excel_row, "issue": str(exc)})
                    continue
                actual = stored[offset]
                if kind == "DATE":
                    expected = expected.date() if expected else None
                if expected is not None:
                    low, high = ranges_source.get(name, (expected, expected))
                    ranges_source[name] = (min(low, expected), max(high, expected))
                if actual is not None:
                    low, high = ranges_imported.get(name, (actual, actual))
                    ranges_imported[name] = (min(low, actual), max(high, actual))
                if expected != actual:
                    result["date_mismatches"][name] += 1
                    record_example({"excel_row": excel_row, "column": name, "excel_date": str(expected), "imported_date": str(actual)})
                if filename.startswith("tertiary") and expected:
                    fiscal_year = expected.year if expected.month >= 4 else expected.year - 1
                    if str(row[7]).strip().lower() != expected.strftime("%B").lower() or str(row[8]).strip() != f"FY{fiscal_year}-{str(fiscal_year + 1)[-2:]}":
                        result["source_period_mismatches"] += 1
            offset = len(dates)
            if any(identity(name, row[idx]) != identity(name, stored[offset+i]) for i, (name,idx) in enumerate(identities)):
                result["identity_mismatches"] += 1
                record_example({"excel_row": excel_row, "issue": "Business identifiers differ; source may have changed since import", "fields": {name: {"excel": norm(row[idx]), "imported": norm(stored[offset+i])} for i, (name, idx) in enumerate(identities) if identity(name, row[idx]) != identity(name, stored[offset+i])}})
            offset += len(identities)
            for i, (name,idx) in enumerate(measures):
                expected, actual = money(row[idx]), money(stored[offset+i])
                totals_source[name] += expected; totals_imported[name] += actual
                if abs(expected - actual) > Decimal("0.000001"):
                    result["value_mismatches"][name] += 1
                    record_example({"excel_row": excel_row, "column": name, "excel_value": str(expected), "imported_value": str(actual)})
        result["imported_rows"] += sum(1 for _ in imported)
        result["source_totals"] = {k: str(v) for k,v in totals_source.items()}
        result["imported_totals"] = {k: str(v) for k,v in totals_imported.items()}
        result["source_date_ranges"] = {k: list(map(str,v)) for k,v in ranges_source.items()}
        result["imported_date_ranges"] = {k: list(map(str,v)) for k,v in ranges_imported.items()}
        result["ok"] = result["source_rows"] == result["imported_rows"] and not any(result["date_mismatches"].values()) and not result["invalid_source_dates"] and not result["identity_mismatches"] and not any(result["value_mismatches"].values()) and not result["source_period_mismatches"]
        return result
    finally:
        workbook.close()
        con.close()


def main():
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("--input-dir", required=True, type=Path)
    parser.add_argument("--data-dir", default=Path(__file__).resolve().parents[1] / "data", type=Path)
    parser.add_argument("--only", required=True, choices=MAPS)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    result = audit(args.only, args.input_dir, args.data_dir)
    args.output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2), flush=True)
    return 0 if result["ok"] else 1

if __name__ == "__main__":
    sys.exit(main())
