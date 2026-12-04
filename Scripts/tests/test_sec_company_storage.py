"""Offline tests for SEC writes to a manually created Access table.

The real manager and identifier validator run; ODBC and EdgarTools are mocked.
No schema SQL file, network, or live Access database is used.
"""
from contextlib import contextmanager
from copy import deepcopy
import importlib
import os
from pathlib import Path
import re
import sys
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(os.environ.get("SEC_RETRIEVER_SCRIPTS_ROOT", Path(__file__).resolve().parents[1]))
UPDATE = Path(os.environ.get("SEC_RETRIEVER_UPDATE_ROOT", ROOT))


@contextmanager
def isolated_project_imports():
    prefixes = ("data_retrieval", "support")
    owned = lambda name: any(name == p or name.startswith(p + ".") for p in prefixes)
    previous = {name: module for name, module in sys.modules.items() if owned(name)}
    for name in previous:
        del sys.modules[name]
    stubs = {}
    for name in ("data_retrieval", "data_retrieval.retrievers", "data_retrieval.managers", "support"):
        module = ModuleType(name)
        relative = Path(*name.split("."))
        module.__path__ = list(dict.fromkeys([str(UPDATE / relative), str(ROOT / relative)]))
        stubs[name] = module
    template = ModuleType("data_retrieval.managers.jinja_template_manager")
    template.JinjaTemplateManager = type("JinjaTemplateManager", (), {})
    stubs[template.__name__] = template
    stubs["pandas"] = ModuleType("pandas")
    odbc = ModuleType("pyodbc")
    odbc.Connection = type("Connection", (), {})
    odbc.Error = RuntimeError
    odbc.connect = Mock(side_effect=AssertionError("Tests must not open Access"))
    stubs["pyodbc"] = odbc
    try:
        with patch.dict(sys.modules, stubs):
            yield
    finally:
        for name in list(sys.modules):
            if owned(name):
                del sys.modules[name]
        sys.modules.update(previous)


with isolated_project_imports():
    storage = importlib.import_module("data_retrieval.retrievers.sec_edgar_retriever")
    manager = importlib.import_module("data_retrieval.managers.retrieval_manager")
    DatabaseManager = importlib.import_module("support.database_manager").DatabaseManager


def summary(**changes):
    row = {
        "company": "Example Company", "cik": "0000123456",
        "period_end": "2025-12-31", "form": "10-K", "currency_symbol": "$",
        **{name: float(index + 1) for index, name in enumerate(storage.FINANCIAL_FIELDS)},
        "facts_file": str(ROOT / "output" / "sec_company_facts" / "CIK0000123456.json"),
        "last_updated": "2026-11-04T17:00:00+00:00",
        "ten_k_text": "# Annual report\n\n## Risk factors\nSupplier risk.",
        "mda_text": "## Item 7\n\nManagement's discussion — € costs.\n",
        "risk_factors_text": "## Item 1A\n\n- Supplier's copper — 铜 shortages.\n",
        "ten_k_filing_date": "2026-02-01",
        "ten_k_accession_number": "0000123456-26-000001",
        "ten_k_url": "https://example.invalid/annual-report.htm",
        "risk_analysis_json": None,
    }
    row.update(changes)
    return row


def manual_table():
    return {"columns": {"company_pk", "data_config_pk", "runtime", *summary()}, "rows": {}}


class FakeCursor:
    def __init__(self, connection):
        self.connection, self.closed, self.result = connection, False, None

    def execute(self, sql, *args):
        self.connection.statements.append((sql, args))
        if not sql.startswith(("SELECT", "INSERT", "UPDATE")):
            raise AssertionError(f"Only existing-table reads/writes are allowed: {sql}")
        table = re.search(r"(?:INTO|FROM|UPDATE) \[([^]]+)\]", sql).group(1)
        if table not in self.connection.pending:
            raise RuntimeError("Output table does not exist")
        definition = self.connection.pending[table]
        names = re.findall(r"\[([^]]+)\]", sql)
        missing = set(names) - {table} - definition["columns"]
        if missing:
            raise RuntimeError("Missing output column: " + ", ".join(sorted(missing)))
        rows = definition["rows"]
        if sql.startswith("SELECT"):
            self.result = (args[0],) if args[0] in rows else None
        elif sql.startswith("INSERT"):
            row = dict(zip(names[1:], args[0]))
            if row["company_pk"] in rows:
                raise RuntimeError("Duplicate primary key")
            rows[row["company_pk"]] = row
        else:
            rows[args[0][-1]].update(zip(names[1:-1], args[0][:-1]))
        return self

    def fetchone(self):
        return self.result

    def close(self):
        self.closed = True


class FakeConnection:
    def __init__(self, tables):
        self.committed, self.pending = deepcopy(tables), deepcopy(tables)
        self.statements, self.cursors = [], []
        self.commits, self.rollbacks = 0, 0

    def cursor(self):
        cursor = FakeCursor(self)
        self.cursors.append(cursor)
        return cursor

    def commit(self):
        self.committed = deepcopy(self.pending)
        self.commits += 1

    def rollback(self):
        self.pending = deepcopy(self.committed)
        self.rollbacks += 1


class FakeDatabase(DatabaseManager):
    def __init__(self, tables):
        self.connection = FakeConnection(tables)
        self.connection_requests = 0
        self.write_data = Mock()

    def get_connection(self):
        self.connection_requests += 1
        return self.connection


class SECStorageTests(unittest.TestCase):
    def pipeline(self, tables=None, name="sec_edgar_retriever", method="get_company_facts",
                 output_table="sec_company_facts"):
        db = FakeDatabase({"sec_company_facts": manual_table()} if tables is None else tables)
        records = {
            "retriever_configs": {"config": '{"cik":"{{Manufacturers.CIK}}"}', "retriever_id": 6,
                                  "api_key": 0, "output_table_name": output_table},
            "Manufacturers": {"CIK": "0000123456"},
            "retriever_methods": {"retriever_name": name, "method_name": method},
        }
        db.execute_lookup = Mock(side_effect=lambda table_name, row_id, field_name: records[table_name])
        template = SimpleNamespace(render_config=Mock(side_effect=lambda value, context:
            value.replace("{{Manufacturers.CIK}}", context["Manufacturers"]["CIK"])))
        pipeline = manager.RetrievalManager(db, template)
        retriever = SimpleNamespace(fetch_data=Mock(return_value=[summary()]))
        pipeline.registry_cache[name] = retriever
        return pipeline, db, retriever

    def test_first_run_inserts_into_the_manually_created_table(self):
        pipeline, db, retriever = self.pipeline()
        pipeline.run_request(1, 43)
        row = db.connection.committed["sec_company_facts"]["rows"][1]
        self.assertEqual(row["company_pk"], 1)
        self.assertEqual(row["data_config_pk"], 43)
        self.assertEqual({key: row[key] for key in summary()}, summary())
        self.assertEqual(db.connection.commits, 1)
        self.assertTrue(db.connection.cursors[-1].closed)
        self.assertEqual([sql.split()[0] for sql, _ in db.connection.statements], ["SELECT", "INSERT"])
        db.write_data.assert_not_called()
        retriever.fetch_data.assert_called_once_with(method="get_company_facts", config={"cik": "0000123456"})

    def test_repeat_run_updates_one_current_row(self):
        pipeline, db, retriever = self.pipeline()
        pipeline.run_request(1, 43)
        retriever.fetch_data.return_value = [summary(revenue=987.0)]
        pipeline.run_request(1, 44)
        rows = db.connection.committed["sec_company_facts"]["rows"]
        self.assertEqual(list(rows), [1])
        self.assertEqual(rows[1]["revenue"], 987.0)
        self.assertEqual(rows[1]["data_config_pk"], 44)
        self.assertEqual(db.connection.commits, 2)
        self.assertEqual([sql.split()[0] for sql, _ in db.connection.statements],
                         ["SELECT", "INSERT", "SELECT", "UPDATE"])

    def test_manufacturers_sharing_a_cik_keep_separate_rows(self):
        pipeline, db, retriever = self.pipeline()
        pipeline.run_request(1, 43)
        retriever.fetch_data.return_value = [summary(revenue=99.0)]
        pipeline.run_request(2, 43)
        rows = db.connection.committed["sec_company_facts"]["rows"]
        self.assertEqual(set(rows), {1, 2})
        self.assertEqual(rows[1]["cik"], rows[2]["cik"])
        self.assertNotEqual(rows[1]["revenue"], rows[2]["revenue"])

    def test_missing_table_is_logged_without_creating_or_inserting(self):
        pipeline, db, _ = self.pipeline(tables={})
        with self.assertLogs(level="ERROR") as logs:
            pipeline.run_request(1, 43)
        self.assertIn("Output table does not exist", " ".join(logs.output))
        self.assertEqual([sql.split()[0] for sql, _ in db.connection.statements], ["SELECT"])
        self.assertEqual(db.connection.committed, {})
        self.assertEqual(db.connection.rollbacks, 1)
        self.assertTrue(db.connection.cursors[-1].closed)
        db.write_data.assert_not_called()

    def test_missing_column_fails_without_altering_the_manual_schema(self):
        table = manual_table()
        table["columns"].remove("revenue")
        pipeline, db, _ = self.pipeline(tables={"sec_company_facts": table})
        before = deepcopy(db.connection.committed)
        with self.assertLogs(level="ERROR") as logs:
            pipeline.run_request(1, 43)
        self.assertIn("Missing output column: revenue", " ".join(logs.output))
        self.assertEqual(db.connection.committed, before)
        self.assertEqual(db.connection.pending, before)
        self.assertEqual(db.connection.rollbacks, 1)

    def test_insert_and_update_failures_roll_back_partial_changes(self):
        for operation in ("INSERT", "UPDATE"):
            with self.subTest(operation=operation):
                pipeline, db, retriever = self.pipeline()
                if operation == "UPDATE":
                    pipeline.run_request(1, 43)
                before = deepcopy(db.connection.committed)
                retriever.fetch_data.return_value = [summary(revenue=444.0)]
                execute = FakeCursor.execute

                def fail_after_write(cursor, sql, *args):
                    result = execute(cursor, sql, *args)
                    if sql.startswith(operation):
                        raise RuntimeError("Simulated write failure")
                    return result

                with patch.object(FakeCursor, "execute", fail_after_write), self.assertLogs(level="ERROR"):
                    pipeline.run_request(1, 43)
                self.assertEqual(db.connection.committed, before)
                self.assertEqual(db.connection.pending, before)
                self.assertEqual(db.connection.rollbacks, 1)
                self.assertTrue(db.connection.cursors[-1].closed)

    def test_failed_commit_rolls_back_and_closes_the_cursor(self):
        pipeline, db, _ = self.pipeline()
        before = deepcopy(db.connection.committed)
        with patch.object(db.connection, "commit", side_effect=RuntimeError("Commit failed")), \
                self.assertLogs(level="ERROR"):
            pipeline.run_request(1, 43)
        self.assertEqual(db.connection.pending, before)
        self.assertEqual(db.connection.committed, before)
        self.assertEqual(db.connection.rollbacks, 1)
        self.assertTrue(db.connection.cursors[-1].closed)

    def test_values_are_parameters_and_missing_metrics_remain_null(self):
        pipeline, db, retriever = self.pipeline()
        company = "Company's legal name; [x] " + "x" * 300
        retriever.fetch_data.return_value = [summary(company=company, revenue=None, net_income=0.0)]
        pipeline.run_request(1, 43)
        pipeline.run_request(1, 43)
        row = db.connection.committed["sec_company_facts"]["rows"][1]
        self.assertEqual(row["company"], company)
        self.assertIsNone(row["revenue"])
        self.assertEqual(row["net_income"], 0.0)
        for sql, _ in db.connection.statements:
            self.assertNotIn(company, sql)
            self.assertIn("?", sql)

    def test_long_source_text_survives_normalization_insert_and_update(self):
        pipeline, db, retriever = self.pipeline()
        text = ("## Risk Factors\nSupplier's materials — 铜, € costs.\n"
                "\n- Supply interruptions\n- Increased transport costs\n\n"
                "| Material | Risk |\n| --- | --- |\n| Copper | shortage |\n") * 1000
        self.assertGreater(len(text), 65535)
        source_fields = ("ten_k_text", "mda_text", "risk_factors_text")
        original = {field: field + "\n" + text for field in source_fields}
        retriever.fetch_data.return_value = [summary(**original)]
        pipeline.run_request(1, 43)
        row = db.connection.committed["sec_company_facts"]["rows"][1]
        self.assertEqual({field: row[field] for field in source_fields}, original)
        updated = {field: value + "\nUpdated supplier disclosure.\n" for field, value in original.items()}
        retriever.fetch_data.return_value = [summary(**updated)]
        pipeline.run_request(1, 43)
        rows = db.connection.committed["sec_company_facts"]["rows"]
        self.assertEqual(list(rows), [1])
        self.assertEqual({field: rows[1][field] for field in source_fields}, updated)
        self.assertEqual(db.connection.commits, 2)
        for sql, _ in db.connection.statements:
            self.assertNotIn("Supplier's", sql)

    def test_refresh_resets_prior_analysis_even_for_the_same_filing(self):
        pipeline, db, _ = self.pipeline()
        pipeline.run_request(1, 43)
        previous = '{"findings": [{"risk": "Prior analysis"}]}'
        db.connection.committed["sec_company_facts"]["rows"][1]["risk_analysis_json"] = previous
        db.connection.pending = deepcopy(db.connection.committed)
        pipeline.run_request(1, 43)
        rows = db.connection.committed["sec_company_facts"]["rows"]
        self.assertEqual(list(rows), [1])
        self.assertIsNone(rows[1]["risk_analysis_json"])
        self.assertEqual(rows[1]["ten_k_accession_number"], summary()["ten_k_accession_number"])

    def test_missing_source_sections_clear_previous_text_on_refresh(self):
        pipeline, db, retriever = self.pipeline()
        pipeline.run_request(1, 43)
        retriever.fetch_data.return_value = [summary(mda_text=None, risk_factors_text=None)]
        pipeline.run_request(1, 43)
        rows = db.connection.committed["sec_company_facts"]["rows"]
        self.assertEqual(list(rows), [1])
        self.assertIsNone(rows[1]["mda_text"])
        self.assertIsNone(rows[1]["risk_factors_text"])
        self.assertEqual(rows[1]["ten_k_text"], summary()["ten_k_text"])

    def test_missing_new_text_column_fails_without_replacing_existing_record(self):
        for column in ("ten_k_text", "mda_text", "risk_factors_text"):
            with self.subTest(column=column):
                table = manual_table()
                table["columns"].remove(column)
                table["rows"][1] = {"company_pk": 1, "company": "Existing company"}
                pipeline, db, _ = self.pipeline(tables={"sec_company_facts": table})
                before = deepcopy(db.connection.committed)
                with self.assertLogs(level="ERROR") as logs:
                    pipeline.run_request(1, 43)
                self.assertIn("Missing output column: " + column, " ".join(logs.output))
                self.assertEqual(db.connection.committed, before)
                self.assertEqual(db.connection.rollbacks, 1)

    def test_extra_template_context_does_not_become_access_columns(self):
        pipeline, db, _ = self.pipeline()
        pipeline.run_request(1, 43, {"display_name": "Example", "options": {"a": 1}})
        row = db.connection.committed["sec_company_facts"]["rows"][1]
        self.assertNotIn("display_name", row)
        self.assertNotIn("options", row)

    def test_invalid_table_or_column_names_fail_before_database_write(self):
        for mode in ("table", "column"):
            with self.subTest(mode=mode):
                pipeline, db, retriever = self.pipeline(output_table="sec];DROP TABLE x" if mode == "table"
                                                       else "sec_company_facts")
                if mode == "column":
                    retriever.fetch_data.return_value = [summary(**{"bad]column": 1})]
                with self.assertLogs(level="ERROR"):
                    pipeline.run_request(1, 43)
                self.assertEqual(db.connection_requests, 0)
                db.write_data.assert_not_called()

    def test_zero_or_multiple_summary_rows_fail_without_writing(self):
        for rows in ([], [summary(), summary()]):
            with self.subTest(count=len(rows)):
                pipeline, db, retriever = self.pipeline()
                retriever.fetch_data.return_value = rows
                with self.assertLogs(level="ERROR"):
                    pipeline.run_request(1, 43)
                self.assertEqual(db.connection_requests, 0)
                db.write_data.assert_not_called()

    def test_other_actions_keep_the_original_generic_writer(self):
        for name, method in (("other_retriever", "get_company_facts"), ("sec_edgar_retriever", "other_method")):
            with self.subTest(name=name, method=method):
                pipeline, db, retriever = self.pipeline(name=name, method=method)
                row = {"source_value": 10}
                retriever.fetch_data.return_value = [row]
                pipeline.run_request(1, 43, {"extra": "original behavior"})
                db.write_data.assert_called_once()
                self.assertEqual(db.write_data.call_args.args, ("sec_company_facts", [row]))
                self.assertEqual(db.write_data.call_args.kwargs["metadata"]["extra"], "original behavior")
                self.assertEqual(db.connection_requests, 0)

    def test_native_sdk_result_flows_to_the_existing_access_row(self):
        pipeline, db, _ = self.pipeline()
        pipeline.registry_cache.clear()
        metrics = {name: float(index + 20) for index, name in enumerate(storage.FINANCIAL_FIELDS)}
        metrics["current_ratio"] = None
        financials = SimpleNamespace(
            xb=SimpleNamespace(period_of_report="2025-12-31", document_type="10-K"),
            get_financial_metrics=Mock(return_value=metrics), get_currency_symbol=Mock(return_value="€"),
        )
        mda_section = SimpleNamespace(markdown=Mock(return_value=(
            "## Item 7\n\n### Material costs\n- € exposure remains.\n\n"
            "| Material | Cost |\n| --- | --- |\n| 铜 | €100 |\n"
        )))
        risk_section = SimpleNamespace(markdown=Mock(return_value=(
            "## Item 1A\n\n- Supplier's copper — 铜 shortages.\n"
        )))
        tenk = SimpleNamespace(
            financials=financials,
            sections={"Item 7": mda_section, "Item 1A": risk_section},
        )
        filing = SimpleNamespace(
            period_of_report="2025-12-31", form="10-K", filing_date="2026-02-01",
            accession_number="0000123456-26-000001",
            filing_url="https://example.invalid/annual-report.htm",
            obj=Mock(return_value=tenk),
            markdown=Mock(return_value="## Risk factors\nSupplier's copper — 铜 shortages."),
        )
        company = SimpleNamespace(
            name="Native SDK Company", get_financials=Mock(side_effect=AssertionError("Use selected filing")),
            get_filings=Mock(return_value=SimpleNamespace(latest=Mock(return_value=filing))),
        )
        edgar = ModuleType("edgar")
        edgar.Company = Mock(return_value=company)
        edgar.set_identity = Mock()
        httpx = ModuleType("httpx")
        httpx.HTTPStatusError = type("HTTPStatusError", (Exception,), {})
        requests, urls = ModuleType("edgar.httprequests"), ModuleType("edgar.urls")
        urls.build_company_facts_url = Mock(return_value="https://example.invalid/CIK0000123456.json")
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as folder:
            facts_file = Path(folder) / "CIK0000123456.json"
            requests.download_datafile = Mock(return_value=facts_file)
            with patch.dict(sys.modules, {"edgar": edgar, "edgar.httprequests": requests,
                                          "edgar.urls": urls, "httpx": httpx}), \
                    patch.dict(os.environ, {"EDGAR_IDENTITY": "Test Contact test@example.invalid",
                                            "SEC_FACTS_OUTPUT_DIR": folder}):
                pipeline.run_request(7, 43)
                first = db.connection.committed["sec_company_facts"]["rows"][7]
                self.assertEqual(first["mda_text"], mda_section.markdown.return_value)
                self.assertEqual(first["risk_factors_text"], risk_section.markdown.return_value)
                metrics["revenue"] = 9876.0
                mda_section.markdown.return_value = "## Updated MD&A\n\n- € costs.\n"
                del tenk.sections["Item 1A"]
                pipeline.run_request(7, 44)
        rows = db.connection.committed["sec_company_facts"]["rows"]
        self.assertEqual(list(rows), [7])
        self.assertEqual(rows[7]["company"], "Native SDK Company")
        self.assertEqual(rows[7]["currency_symbol"], "€")
        self.assertEqual(rows[7]["facts_file"], str(facts_file.resolve()))
        self.assertEqual(rows[7]["ten_k_text"], filing.markdown.return_value)
        self.assertEqual(rows[7]["mda_text"], mda_section.markdown.return_value)
        self.assertIsNone(rows[7]["risk_factors_text"])
        self.assertEqual(rows[7]["ten_k_accession_number"], filing.accession_number)
        self.assertEqual(rows[7]["ten_k_filing_date"], str(filing.filing_date))
        self.assertEqual(rows[7]["ten_k_url"], filing.filing_url)
        self.assertIsNone(rows[7]["risk_analysis_json"])
        self.assertEqual({name: rows[7][name] for name in storage.FINANCIAL_FIELDS}, metrics)
        self.assertEqual(financials.get_financial_metrics.call_count, 2)
        self.assertEqual(filing.obj.call_count, 2)
        self.assertEqual(mda_section.markdown.call_count, 2)
        risk_section.markdown.assert_called_once_with()
        edgar.Company.assert_called_with(123456)
        self.assertEqual(db.connection.commits, 2)
        db.write_data.assert_not_called()


if __name__ == "__main__":
    unittest.main()
