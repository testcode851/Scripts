"""Offline tests of the EdgarTools boundary, not SDK financial selection.

No EdgarTools, Access driver, or network is needed. Optional environment
SEC_RETRIEVER_SCRIPTS_ROOT / SEC_RETRIEVER_UPDATE_ROOT supports staged overlays.
"""
from contextlib import ExitStack, contextmanager, redirect_stderr, redirect_stdout
from copy import deepcopy
from datetime import date, datetime, timezone
import importlib
import inspect
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(os.environ.get("SEC_RETRIEVER_SCRIPTS_ROOT", Path(__file__).resolve().parents[1]))
UPDATE = Path(os.environ.get("SEC_RETRIEVER_UPDATE_ROOT", ROOT))
MODULE = "data_retrieval.retrievers.sec_edgar_retriever"
SDK_METRICS = {
    "revenue": 9007199254740993, "operating_income": 0, "net_income": -321,
    "total_assets": 1000, "total_liabilities": 750, "stockholders_equity": 250,
    "current_assets": 425.5, "current_liabilities": None,
    "operating_cash_flow": 123, "capital_expenditures": -17,
    "free_cash_flow": 987, "shares_outstanding_basic": 456,
    "shares_outstanding_diluted": 789, "current_ratio": 1.23456789,
    "debt_to_assets": 0.456789,
}
SUMMARY_FIELDS = {
    "company", "cik", "period_end", "form", "currency_symbol",
    *SDK_METRICS, "facts_file", "last_updated",
    "ten_k_text", "ten_k_filing_date", "ten_k_accession_number", "ten_k_url",
    "risk_analysis_json", "mda_text", "risk_factors_text",
}


class FakeHTTPStatusError(Exception):
    def __init__(self, status):
        super().__init__(f"HTTP {status}")
        self.response = SimpleNamespace(status_code=status)


@contextmanager
def isolated_project_imports():
    """Load project source without unrelated optional dependencies."""
    prefixes = ("data_retrieval", "support")
    owned = lambda name: any(name == p or name.startswith(p + ".") for p in prefixes)
    previous = {name: module for name, module in sys.modules.items() if owned(name)}
    for name in previous:
        del sys.modules[name]
    stubs = {}
    for name in ("data_retrieval", "data_retrieval.retrievers", "support"):
        module = ModuleType(name)
        relative = Path(*name.split("."))
        module.__path__ = list(dict.fromkeys([str(UPDATE / relative), str(ROOT / relative)]))
        stubs[name] = module
    database = ModuleType("support.database_manager")
    database.DatabaseManager = Mock(side_effect=AssertionError("Tests must not open Access"))
    stubs[database.__name__] = database
    try:
        with patch.dict(sys.modules, stubs):
            yield
    finally:
        for name in list(sys.modules):
            if owned(name):
                del sys.modules[name]
        sys.modules.update(previous)


class SECCompanyFactsTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch("logging.basicConfig"))
        self.stack.enter_context(isolated_project_imports())
        self.directory = Path(self.stack.enter_context(tempfile.TemporaryDirectory(dir=Path.cwd()))).resolve()
        self.archive_dir = self.directory / "archives"
        self.stack.enter_context(patch.dict(os.environ, {
            "EDGAR_IDENTITY": "Test Person test@example.com",
            "SEC_FACTS_OUTPUT_DIR": str(self.archive_dir),
        }))
        self.metrics = deepcopy(SDK_METRICS)
        self.financials = SimpleNamespace(
            xb=SimpleNamespace(period_of_report="2025-09-27", document_type="10-K"),
            get_financial_metrics=Mock(return_value=self.metrics),
            get_currency_symbol=Mock(return_value="€"),
        )
        self.mda_section = SimpleNamespace(markdown=Mock(return_value=(
            "## Item 7 — Management's discussion\n\n### Material costs\n"
            "- Copper costs increased.\n- € exposure remains.\n\n"
            "| Material | Cost |\n| --- | --- |\n| 铜 | €100 |\n"
        )))
        self.risk_section = SimpleNamespace(markdown=Mock(return_value=(
            "## Item 1A — Risk Factors\n\n### Supply risk\n"
            "- Supplier's copper — 铜 shortages.\n\n"
        )))
        self.tenk = SimpleNamespace(
            financials=self.financials,
            sections={"Item 7": self.mda_section, "Item 1A": self.risk_section},
        )
        self.filing = SimpleNamespace(
            period_of_report="2025-09-27", form="10-K",
            filing_date=date(2025, 11, 7), accession_number="0000123456-25-000001",
            filing_url="https://example.invalid/annual-report.htm",
            obj=Mock(return_value=self.tenk),
            markdown=Mock(return_value="# Annual report\n\n## Risk factors\nSupplier risk."),
        )
        self.filings = SimpleNamespace(latest=Mock(return_value=self.filing))
        self.company = SimpleNamespace(
            name="Native SDK Company", get_financials=Mock(return_value=self.financials),
            get_filings=Mock(return_value=self.filings),
        )
        self.edgar = ModuleType("edgar")
        self.edgar.__path__ = []
        self.edgar.Company = Mock(return_value=self.company)
        self.edgar.set_identity = Mock()
        http = ModuleType("edgar.httprequests")
        self.download = http.download_datafile = Mock(side_effect=self.write_native_download)
        urls = ModuleType("edgar.urls")
        self.build_url = urls.build_company_facts_url = Mock(
            side_effect=lambda cik: f"https://example.invalid/companyfacts/CIK{cik:010d}.json")
        httpx = ModuleType("httpx")
        httpx.HTTPStatusError = FakeHTTPStatusError
        self.stack.enter_context(patch.dict(sys.modules, {
            "edgar": self.edgar, "edgar.httprequests": http, "edgar.urls": urls,
            "httpx": httpx,
        }))
        self.raw = {
            "cik": 123456, "entityName": "Raw source company name",
            "facts": {
                "us-gaap": {"Revenues": {"units": {"USD": [
                    {"val": 9007199254740993, "fy": 2030, "fp": "Q2", "extra": "keep"},
                    {"val": 0, "fy": 2024, "fp": "FY"},
                ]}}},
                "ifrs-full": {"Revenue": {"units": {"EUR": [{"val": 77}]}}},
                "company": {"CustomFact": {"units": {"shares": [{"val": 11}]}}},
            },
            "unknown_source_fields": {"preserve": ["all", "fields"]},
        }
        self.module = importlib.import_module(MODULE)
        self.retriever = self.module.SECEdgarRetriever()

    def write_native_download(self, url, *, local_directory):
        self.assertTrue(local_directory.is_dir(), "Create the directory before calling EdgarTools")
        destination = local_directory / url.rsplit("/", 1)[-1]
        destination.write_text(json.dumps(self.raw, indent=3) + "\n", encoding="utf-8")
        return destination

    def fetch(self, **config):
        rows = self.retriever.fetch_data("get_company_facts", config)
        self.assertEqual(len(rows), 1)
        return rows[0]

    def assert_archive(self, path):
        self.assertTrue(Path(path).is_absolute())
        self.assertEqual(json.loads(Path(path).read_text(encoding="utf-8")), self.raw)

    def assert_no_sdk_calls(self):
        for call in (self.edgar.set_identity, self.build_url, self.download, self.edgar.Company):
            call.assert_not_called()

    def assert_blank_financials(self, row):
        for field in (*SDK_METRICS, "currency_symbol"):
            self.assertIsNone(row[field], field)
        self.assertEqual(row["period_end"], self.filing.period_of_report)
        self.assertEqual(row["form"], self.filing.form)
        self.assertEqual(row["ten_k_text"], self.filing.markdown.return_value)
        self.assertEqual(row["mda_text"], self.mda_section.markdown.return_value)
        self.assertEqual(row["risk_factors_text"], self.risk_section.markdown.return_value)
        self.assertEqual(row["company"], self.company.name)
        self.assert_archive(row["facts_file"])
        self.financials.get_financial_metrics.assert_not_called()
        self.financials.get_currency_symbol.assert_not_called()

    def test_all_fifteen_native_metrics_are_preserved_without_recalculation(self):
        original = deepcopy(self.metrics)
        row = self.fetch(cik=123456)
        self.assertEqual(len(self.module.FINANCIAL_FIELDS), 15)
        self.assertEqual(set(self.module.FINANCIAL_FIELDS), set(SDK_METRICS))
        for key, value in original.items():
            with self.subTest(metric=key):
                self.assertEqual(row[key], value)
                self.assertIs(type(row[key]), type(value))
        self.assertEqual(self.metrics, original)
        self.financials.get_financial_metrics.assert_called_once_with()
        self.company.get_filings.assert_called_once_with(form="10-K", amendments=False)
        self.filings.latest.assert_called_once_with()
        self.filing.obj.assert_called_once_with()
        self.company.get_financials.assert_not_called()

    def test_metadata_comes_from_native_company_and_xbrl(self):
        before = datetime.now(timezone.utc)
        row = self.fetch(cik=" 0000123456 ")
        after = datetime.now(timezone.utc)
        self.assertEqual(set(row), SUMMARY_FIELDS)
        self.assertEqual(row["company"], "Native SDK Company")
        self.assertEqual(row["cik"], "0000123456")
        self.assertEqual(row["period_end"], "2025-09-27")
        self.assertEqual(row["form"], "10-K")
        self.assertEqual(row["currency_symbol"], "€")
        self.financials.get_currency_symbol.assert_called_once_with()
        updated = datetime.fromisoformat(row["last_updated"])
        self.assertEqual(updated.utcoffset(), timezone.utc.utcoffset(updated))
        self.assertLessEqual(before, updated)
        self.assertLessEqual(updated, after)

    def test_native_downloader_saves_complete_json_before_financial_lookup(self):
        original = deepcopy(self.raw)
        archive = self.archive_dir / "CIK0000123456.json"
        def lookup(cik):
            self.assert_archive(archive)
            return self.company
        self.edgar.Company.side_effect = lookup
        row = self.fetch(cik="0000123456")
        self.build_url.assert_called_once_with(123456)
        self.download.assert_called_once_with(
            "https://example.invalid/companyfacts/CIK0000123456.json", local_directory=self.archive_dir)
        self.edgar.Company.assert_called_once_with(123456)
        self.assertEqual(row["facts_file"], str(archive.resolve()))
        self.assert_archive(archive)
        self.assertEqual(self.raw, original)

    def test_identity_is_trimmed_and_passed_to_edgartools(self):
        with patch.dict(os.environ, {"EDGAR_IDENTITY": "  Test Person test@example.com \n"}):
            self.fetch(cik=123456)
        self.edgar.set_identity.assert_called_once_with("Test Person test@example.com")

    def test_default_and_relative_output_paths_use_scripts_directory(self):
        scripts = self.directory / "Scripts"
        source = scripts / "data_retrieval/retrievers/sec_edgar_retriever.py"
        for configured, relative in (("", "output/sec_company_facts"),
                                     ("   ", "output/sec_company_facts"),
                                     ("  custom/nested  ", "custom/nested")):
            with self.subTest(configured=configured), patch.object(self.module, "__file__", str(source)), \
                    patch.dict(os.environ, {"SEC_FACTS_OUTPUT_DIR": configured}):
                row = self.fetch(cik=123456)
                expected = scripts / relative
                self.assertEqual(self.download.call_args.kwargs["local_directory"], expected)
                self.assertEqual(Path(row["facts_file"]).parent, expected.resolve())

    def test_unset_output_directory_uses_default(self):
        source = self.directory / "Scripts/data_retrieval/retrievers/sec_edgar_retriever.py"
        environment = {key: value for key, value in os.environ.items() if key != "SEC_FACTS_OUTPUT_DIR"}
        with patch.object(self.module, "__file__", str(source)), patch.dict(os.environ, environment, clear=True):
            row = self.fetch(cik=123456)
        self.assertEqual(Path(row["facts_file"]).parent, self.directory / "Scripts/output/sec_company_facts")

    def test_absolute_output_directory_is_used_directly(self):
        destination = self.directory / "absolute destination" / "nested"
        with patch.dict(os.environ, {"SEC_FACTS_OUTPUT_DIR": str(destination)}):
            row = self.fetch(cik=123456)
        self.assertEqual(self.download.call_args.kwargs["local_directory"], destination)
        self.assertEqual(Path(row["facts_file"]).parent, destination)

    def test_repeat_native_download_replaces_same_cik_file(self):
        first = self.fetch(cik=123456)
        first_contents = json.loads(Path(first["facts_file"]).read_text(encoding="utf-8"))
        self.raw["unknown_source_fields"]["new_revision"] = True
        second = self.fetch(cik="0000123456")
        self.assertEqual(first["facts_file"], second["facts_file"])
        self.assertNotEqual(self.raw, first_contents)
        self.assert_archive(second["facts_file"])
        self.assertEqual(self.download.call_count, 2)
        self.assertEqual(len(list(self.archive_dir.glob("*.json"))), 1)

    def test_missing_financials_returns_blank_metrics_and_saved_json(self):
        self.tenk.financials = None
        with self.assertLogs(self.module.logger, level="WARNING"):
            row = self.fetch(cik=123456)
        self.assert_blank_financials(row)

    def test_missing_xbrl_returns_blank_metrics_and_saved_json(self):
        self.financials.xb = None
        with self.assertLogs(self.module.logger, level="WARNING"):
            row = self.fetch(cik=123456)
        self.assert_blank_financials(row)

    def test_long_unicode_markdown_and_source_metadata_are_preserved(self):
        markdown = ("## Risk factors\n\nSupplier's copper — € costs.\n"
                    "| Material | Risk |\n| --- | --- |\n| 铜 | shortage |\n\n") * 1000
        self.assertGreater(len(markdown), 65535)
        self.filing.markdown.return_value = markdown
        row = self.fetch(cik=123456)
        self.assertEqual(row["ten_k_text"], markdown)
        self.assertEqual(row["ten_k_filing_date"], "2025-11-07")
        self.assertEqual(row["ten_k_accession_number"], self.filing.accession_number)
        self.assertEqual(row["ten_k_url"], self.filing.filing_url)
        self.assertIsNone(row["risk_analysis_json"])
        self.filing.markdown.assert_called_once_with()

    def test_no_ten_k_preserves_native_annual_financials_fallback(self):
        self.filings.latest.return_value = None
        self.financials.xb.document_type = "20-F"
        with self.assertLogs(self.module.logger, level="WARNING"):
            row = self.fetch(cik=123456)
        self.assertEqual(row["form"], "20-F")
        self.assertEqual(row["period_end"], "2025-09-27")
        self.assertEqual({name: row[name] for name in SDK_METRICS}, SDK_METRICS)
        for field in ("ten_k_text", "ten_k_filing_date", "ten_k_accession_number", "ten_k_url",
                      "risk_analysis_json", "mda_text", "risk_factors_text"):
            self.assertIsNone(row[field])
        self.company.get_financials.assert_called_once_with()
        self.filing.obj.assert_not_called()
        self.filing.markdown.assert_not_called()
        self.mda_section.markdown.assert_not_called()
        self.risk_section.markdown.assert_not_called()

    def test_no_ten_k_or_annual_financials_returns_nulls(self):
        self.filings.latest.return_value = None
        self.company.get_financials.return_value = None
        with self.assertLogs(self.module.logger, level="WARNING"):
            row = self.fetch(cik=123456)
        for field in (*SDK_METRICS, "form", "period_end", "currency_symbol", "ten_k_text",
                      "ten_k_filing_date", "ten_k_accession_number", "ten_k_url",
                      "risk_analysis_json", "mda_text", "risk_factors_text"):
            self.assertIsNone(row[field], field)
        self.assert_archive(row["facts_file"])

    def test_native_section_markdown_is_preserved_using_one_ten_k_object(self):
        row = self.fetch(cik=123456)
        self.assertEqual(row["mda_text"], self.mda_section.markdown.return_value)
        self.assertEqual(row["risk_factors_text"], self.risk_section.markdown.return_value)
        self.mda_section.markdown.assert_called_once_with()
        self.risk_section.markdown.assert_called_once_with()
        self.assertIsNone(row["risk_analysis_json"])
        self.filing.obj.assert_called_once_with()
        self.company.get_financials.assert_not_called()

    def test_unparsed_selected_filing_does_not_fall_back_to_other_financials(self):
        self.filing.obj.return_value = None
        with self.assertRaises(AttributeError), patch.object(self.module.logger, "info") as success:
            self.fetch(cik=123456)
        self.filing.obj.assert_called_once_with()
        self.company.get_financials.assert_not_called()
        success.assert_not_called()

    def test_missing_section_does_not_discard_the_other_source_text(self):
        for missing, column, other, other_column in (
            ("Item 7", "mda_text", "Item 1A", "risk_factors_text"),
            ("Item 1A", "risk_factors_text", "Item 7", "mda_text"),
        ):
            with self.subTest(missing=missing):
                original = self.tenk.sections.pop(missing)
                original.markdown.reset_mock()
                row = self.fetch(cik=123456)
                self.assertIsNone(row[column])
                original.markdown.assert_not_called()
                self.assertEqual(row[other_column], self.tenk.sections[other].markdown.return_value)
                self.assertEqual(row["ten_k_text"], self.filing.markdown.return_value)
                self.assertEqual(row["revenue"], SDK_METRICS["revenue"])
                self.tenk.sections[missing] = original

    def test_companyfacts_404_still_returns_ten_k_text_and_financials(self):
        self.download.side_effect = FakeHTTPStatusError(404)
        with self.assertLogs(self.module.logger, level="WARNING"):
            row = self.fetch(cik=123456)
        self.assertIsNone(row["facts_file"])
        self.assertEqual(row["ten_k_text"], self.filing.markdown.return_value)
        self.assertEqual({name: row[name] for name in SDK_METRICS}, SDK_METRICS)
        self.assertEqual(list(self.archive_dir.iterdir()), [])

    def test_companyfacts_404_does_not_link_a_stale_json_file(self):
        first = self.fetch(cik=123456)
        self.download.side_effect = FakeHTTPStatusError(404)
        with self.assertLogs(self.module.logger, level="WARNING"):
            refreshed = self.fetch(cik=123456)
        self.assertTrue(Path(first["facts_file"]).is_file())
        self.assertIsNone(refreshed["facts_file"])

    def test_other_http_failures_propagate_without_a_successful_record(self):
        for status in (403, 429, 500):
            error = FakeHTTPStatusError(status)
            self.download.side_effect = error
            with self.subTest(status=status), self.assertRaises(FakeHTTPStatusError) as raised, \
                    patch.object(self.module.logger, "info") as success:
                self.fetch(cik=123456)
            self.assertIs(raised.exception, error)
            success.assert_not_called()
        self.edgar.Company.assert_not_called()

    def test_markdown_failure_propagates_instead_of_returning_partial_summary(self):
        error = RuntimeError("native document extraction failed")
        self.filing.markdown.side_effect = error
        with self.assertRaises(RuntimeError) as raised, patch.object(self.module.logger, "info") as success:
            self.fetch(cik=123456)
        self.assertIs(raised.exception, error)
        self.assert_archive(self.archive_dir / "CIK0000123456.json")
        success.assert_not_called()

    def test_download_error_propagates_without_financial_lookup(self):
        error = OSError("native download failed")
        self.download.side_effect = error
        with self.assertRaises(OSError) as raised, patch.object(self.module.logger, "info") as success:
            self.fetch(cik=123456)
        self.assertIs(raised.exception, error)
        self.edgar.Company.assert_not_called()
        self.company.get_financials.assert_not_called()
        success.assert_not_called()
        self.assertEqual(list(self.archive_dir.iterdir()), [])

    def test_financial_errors_leave_raw_json_without_success(self):
        for failing_call in (self.filing.obj, self.financials.get_financial_metrics,
                             self.financials.get_currency_symbol):
            error = RuntimeError("native financial failure")
            failing_call.side_effect = error
            with self.subTest(call=failing_call), self.assertRaises(RuntimeError) as raised, \
                    patch.object(self.module.logger, "info") as success:
                self.fetch(cik=123456)
            self.assertIs(raised.exception, error)
            self.assert_archive(self.archive_dir / "CIK0000123456.json")
            success.assert_not_called()
            failing_call.side_effect = None

    def test_native_identity_error_stops_before_download(self):
        error = ValueError("native identity failure")
        self.edgar.set_identity.side_effect = error
        with self.assertRaises(ValueError) as raised:
            self.fetch(cik=123456)
        self.assertIs(raised.exception, error)
        self.download.assert_not_called()
        self.edgar.Company.assert_not_called()

    def test_cik_only_signature_and_only_company_facts_action(self):
        parameters = inspect.signature(self.retriever._get_company_facts).parameters
        self.assertEqual(list(parameters), ["cik"])
        self.assertIs(parameters["cik"].default, inspect.Parameter.empty)
        self.assertEqual(self.retriever.supported_methods, {"get_company_facts"})
        with self.assertRaises(ValueError):
            self.retriever.fetch_data("get_company_filings", {"cik": 123456})
        self.assert_no_sdk_calls()

    def test_valid_cik_inputs_are_normalized_for_native_calls(self):
        for value, expected in ((1, 1), ("1", 1), (" 0000000001 ", 1), (9999999999, 9999999999)):
            with self.subTest(value=value):
                row = self.fetch(cik=value)
                self.edgar.Company.assert_called_with(expected)
                self.build_url.assert_called_with(expected)
                self.assertEqual(row["cik"], f"{expected:010d}")

    def test_invalid_ciks_fail_before_any_sdk_call(self):
        invalid = (None, True, False, 0, -1, 10000000000, 1.0, "", " ", "0",
                   "0000000000", "+123", "12.3", "12345678901", "１２３", "١٢٣", "AAPL")
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.fetch(cik=value)
        with self.assertRaises(TypeError):
            self.fetch()
        self.assert_no_sdk_calls()
        self.assertFalse(self.archive_dir.exists())

    def test_missing_or_blank_identity_fails_before_any_sdk_call(self):
        for identity in ("", " \t\n"):
            with self.subTest(identity=identity), patch.dict(os.environ, {"EDGAR_IDENTITY": identity}), \
                    self.assertRaisesRegex(ValueError, "EDGAR_IDENTITY"):
                self.fetch(cik=123456)
        environment = {key: value for key, value in os.environ.items() if key != "EDGAR_IDENTITY"}
        with patch.dict(os.environ, environment, clear=True), self.assertRaisesRegex(ValueError, "EDGAR_IDENTITY"):
            self.fetch(cik=123456)
        self.assert_no_sdk_calls()
        self.assertFalse(self.archive_dir.exists())

    def test_removed_currency_ticker_years_and_as_of_configs_are_rejected(self):
        for extra in ({"currency": "USD"}, {"currency": "EUR"}, {"currency": None},
                      {"ticker": "AAPL"}, {"ticker": None}, {"years": 3},
                      {"years": None}, {"as_of": "2026-11-03"}):
            with self.subTest(extra=extra), self.assertRaises(TypeError):
                self.fetch(cik=123456, **extra)
        self.assert_no_sdk_calls()
        self.assertFalse(self.archive_dir.exists())

    def test_preview_uses_same_native_retriever_and_prints_or_saves_summary(self):
        preview = importlib.import_module("data_retrieval.preview_sec_facts")
        self.assertIs(preview.SECEdgarRetriever, self.module.SECEdgarRetriever)
        output = io.StringIO()
        with patch.object(sys, "argv", ["preview", "--cik", "0000123456"]), redirect_stdout(output):
            self.assertEqual(preview.main(), 0)
        rows = json.loads(output.getvalue())
        self.assertEqual(len(rows), 1)
        self.assertEqual({key: rows[0][key] for key in SDK_METRICS}, SDK_METRICS)
        self.assert_archive(rows[0]["facts_file"])
        destination = self.directory / "preview-summary.json"
        argv = ["preview", "--cik", "123456", "--output", str(destination)]
        with patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()):
            self.assertEqual(preview.main(), 0)
        saved = json.loads(destination.read_text(encoding="utf-8"))
        self.assertEqual({key: saved[0][key] for key in SDK_METRICS}, SDK_METRICS)
        self.assert_archive(saved[0]["facts_file"])
        self.assertEqual(self.download.call_count, 2)

    def test_preview_failure_keeps_raw_download_and_writes_no_summary(self):
        preview = importlib.import_module("data_retrieval.preview_sec_facts")
        self.filing.obj.side_effect = RuntimeError("native failure")
        destination = self.directory / "summary.json"
        argv = ["preview", "--cik", "123456", "--output", str(destination)]
        with patch.object(sys, "argv", argv), self.assertLogs(level="ERROR"):
            self.assertEqual(preview.main(), 1)
        self.assertFalse(destination.exists())
        self.assert_archive(self.archive_dir / "CIK0000123456.json")

    def test_preview_requires_cik_and_rejects_removed_options(self):
        preview = importlib.import_module("data_retrieval.preview_sec_facts")
        invalid = (["preview"], ["preview", "--ticker", "AAPL"],
                   *(["preview", "--cik", "123456", option, value] for option, value in
                     (("--ticker", "AAPL"), ("--years", "3"), ("--currency", "USD"),
                      ("--as-of", "2026-11-03"))))
        for argv in invalid:
            with self.subTest(argv=argv), patch.object(sys, "argv", argv), redirect_stderr(io.StringIO()), \
                    self.assertRaises(SystemExit) as error:
                preview.main()
            self.assertEqual(error.exception.code, 2)
        self.assert_no_sdk_calls()


class SECDiscoveryTests(unittest.TestCase):
    def test_import_registration_and_sync_need_neither_edgartools_nor_identity(self):
        # None makes accidental eager imports fail even if EdgarTools is installed.
        with isolated_project_imports(), patch.dict(sys.modules, {"edgar": None}), \
                patch.dict(os.environ, {"EDGAR_IDENTITY": ""}):
            module = importlib.import_module(MODULE)
            registry = importlib.import_module("data_retrieval.retrievers.retriever_registry").retriever_registry
            instance = registry.get_retriever("sec_edgar_retriever")()
            self.assertIsInstance(instance, module.SECEdgarRetriever)
            self.assertEqual(instance.supported_methods, {"get_company_facts"})
            self.assertTrue(instance.description.strip())
            sync = importlib.import_module("data_retrieval.sync_retriever_methods")
            db = Mock()
            db.get_all_rows_from_table.return_value = [
                {"retriever_name": "sec_edgar_retriever", "method_name": "get_company_filings"}]
            sync.synchronize_retriever_methods(db)
            db.insert_rows.assert_called_once()
            arguments = db.insert_rows.call_args.kwargs
            self.assertEqual(arguments["table_name"], "retriever_methods")
            self.assertEqual(len(arguments["data"]), 1)
            action = arguments["data"][0]
            self.assertEqual(action["retriever_name"], "sec_edgar_retriever")
            self.assertEqual(action["method_name"], "get_company_facts")
            self.assertTrue(action["description"].strip())
            db.get_all_rows_from_table.return_value = [action]
            db.insert_rows.reset_mock()
            sync.synchronize_retriever_methods(db)
            db.insert_rows.assert_not_called()


if __name__ == "__main__":
    unittest.main()

