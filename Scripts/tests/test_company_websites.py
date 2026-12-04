"""Offline website lookup and Access integration checks.

DDGS and the Access connection are replaced. The real template renderer,
retrieval manager, normalizer, and insert_rows run without network or database
access. Results are candidates, never automatically confirmed company sites.
"""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import importlib
from pathlib import Path
import re
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import Mock, patch


ROOT = Path(__file__).resolve().parents[1]
MODULE = "data_retrieval.retrievers.company_website_retriever"
FIELDS = {"company_name", "search_query", "website_url", "domain", "source_url",
          "title", "description", "search_rank", "match_status", "source"}
METADATA = {"company_pk", "data_config_pk", "runtime"}


@contextmanager
def isolated_project_imports():
    """Use real Jinja while isolating the optional packages and registry."""
    owned = lambda name: any(name == p or name.startswith(p + ".")
                             for p in ("data_retrieval", "support"))
    previous = {name: module for name, module in sys.modules.items() if owned(name)}
    for name in previous:
        del sys.modules[name]
    stubs = {}
    for name in ("data_retrieval", "data_retrieval.retrievers",
                 "data_retrieval.managers", "support"):
        module = ModuleType(name)
        module.__path__ = [str(ROOT.joinpath(*name.split(".")))]
        stubs[name] = module
    stubs["pandas"] = ModuleType("pandas")
    odbc = stubs["pyodbc"] = ModuleType("pyodbc")
    odbc.Connection, odbc.Error = object, RuntimeError
    odbc.connect = Mock(side_effect=AssertionError("Tests must not open Access"))
    try:
        with patch.dict(sys.modules, stubs):
            yield
    finally:
        for name in list(sys.modules):
            if owned(name):
                del sys.modules[name]
        sys.modules.update(previous)


def result(href="https://www.acme.example/about?source=search", **changes):
    return {"title": "Acme Manufacturing", "href": href,
            "body": "Acme manufactures industrial equipment.", **changes}


class MemoryConnection:
    """Restrict SQL to appends into the prescribed existing results table."""
    def __init__(self, table_exists=True, fail_after_insert=False):
        self.table_exists, self.fail_after_insert = table_exists, fail_after_insert
        self.pending, self.committed, self.statements = [], [], []
        self.commits = self.rollbacks = 0

    def cursor(self):
        return SimpleNamespace(executemany=self.executemany)

    def executemany(self, sql, rows):
        self.statements.append(sql)
        if not sql.startswith("INSERT INTO [company_website_results] "):
            raise AssertionError("Only append to the existing website table is allowed")
        if not self.table_exists:
            raise RuntimeError("Manual website table is missing")
        columns = re.findall(r"\[([^]]+)\]", sql)[1:]
        if set(columns) != FIELDS | METADATA or len(columns) != len(set(columns)):
            raise AssertionError("Unexpected manual-table columns: " + repr(columns))
        for values in rows:
            self.pending.append(dict(zip(columns, values)))
            if self.fail_after_insert:
                raise RuntimeError("Simulated failure after a partial insert")

    def commit(self):
        self.committed = deepcopy(self.pending)
        self.commits += 1

    def rollback(self):
        self.pending = deepcopy(self.committed)
        self.rollbacks += 1


class CompanyWebsiteTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(isolated_project_imports())
        self.stack.enter_context(patch.dict(sys.modules, {"ddgs": None}))
        self.websites = importlib.import_module(MODULE)
        self.manager = importlib.import_module("data_retrieval.managers.retrieval_manager")
        self.template = importlib.import_module("data_retrieval.managers.jinja_template_manager")
        self.database = importlib.import_module("support.database_manager").DatabaseManager
        self.client = SimpleNamespace(text=Mock(return_value=[result()]))
        self.sdk = ModuleType("ddgs")
        self.sdk.DDGS = Mock(return_value=self.client)
        self.stack.enter_context(patch.dict(sys.modules, {"ddgs": self.sdk}))

    def retrieve(self, **config):
        return self.websites.CompanyWebsiteRetriever().fetch_data(
            "find_websites", {"company_name": "Acme", **config})

    def pipeline(self, config=None, **connection_options):
        db = self.database.__new__(self.database)
        db.conn = MemoryConnection(**connection_options)
        db.get_connection = Mock(return_value=db.conn)
        db.write_data = Mock()
        records = {
            "retriever_configs": {
                "config": config or '{"company_name":"Acme","max_results":10}',
                "retriever_id": 8, "api_key": None,
                "output_table_name": "company_website_results",
            },
            "Manufacturers": {"Company Name": 'O\'Reilly "Industrial" Group',
                              "Location": "New York, US"},
            "retriever_methods": {"retriever_name": "company_website_retriever",
                                  "method_name": "find_websites"},
        }
        db.execute_lookup = Mock(side_effect=lambda table_name, row_id, field_name:
                                 records[table_name])
        manager = self.manager.RetrievalManager(db, self.template.JinjaTemplateManager(db))
        return manager, db

    def test_registration_and_method_sync_work_without_ddgs_installed(self):
        with patch.dict(sys.modules, {"ddgs": None}):
            sync = importlib.import_module("data_retrieval.sync_retriever_methods")
            db = SimpleNamespace(get_all_rows_from_table=Mock(return_value=[]), insert_rows=Mock())
            sync.synchronize_retriever_methods(db)
        rows = db.insert_rows.call_args.kwargs["data"]
        self.assertTrue(any(row["retriever_name"] == "company_website_retriever"
                            and row["method_name"] == "find_websites" for row in rows))
        self.sdk.DDGS.assert_not_called()

    def test_company_and_optional_location_form_query_with_package_options(self):
        rows = self.retrieve(company_name="  Acme Manufacturing  ",
                             location="  Leeds, UK  ", max_results=6,
                             region="uk-en", backend="duckduckgo", timeout=12)
        self.sdk.DDGS.assert_called_once_with(timeout=12)
        self.client.text.assert_called_once_with(
            "Acme Manufacturing Leeds, UK official website", max_results=6,
            region="uk-en", backend="duckduckgo")
        self.assertEqual(rows[0]["company_name"], "Acme Manufacturing")
        self.assertEqual(rows[0]["search_query"], "Acme Manufacturing Leeds, UK official website")

    def test_candidates_preserve_evidence_and_never_claim_confirmation(self):
        samples = [result(), result("https://another-acme.example/contact")]
        before = deepcopy(samples)
        self.client.text.return_value = samples
        rows = self.retrieve()
        self.assertEqual(samples, before)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["website_url"], "https://www.acme.example")
        self.assertEqual(rows[0]["domain"], "acme.example")
        for row, source in zip(rows, before):
            self.assertEqual(set(row), FIELDS)
            self.assertEqual(row["source_url"], source["href"])
            self.assertEqual(row["title"], source["title"])
            self.assertEqual(row["description"], source["body"])
            self.assertEqual(row["match_status"], "needs_review")
            self.assertEqual(row["source"], "ddgs")

    def test_third_party_filter_deduplicates_sites_and_retains_original_rank(self):
        self.client.text.return_value = [
            result("https://en.wikipedia.org/wiki/Acme"),
            result("https://www.linkedin.com/company/acme"),
            result("https://www.acme.example/about"),
            result("http://acme.example/products"),
            result("https://www.acme.example/contact"),
            result("https://acme-manufacturing.example/"),
            result("https://linkedin.com.acme.example/"),
        ]
        rows = self.retrieve()
        self.assertEqual([row["domain"] for row in rows],
                         ["acme.example", "acme-manufacturing.example", "linkedin.com.acme.example"])
        self.assertEqual([row["search_rank"] for row in rows], [3, 6, 7])
        self.assertEqual(rows[0]["source_url"], "https://www.acme.example/about")

    def test_invalid_and_non_web_urls_do_not_become_candidates(self):
        self.client.text.return_value = [result(url) for url in (
            "javascript:alert(1)", "mailto:contact@acme.example", "/relative/path",
            "//acme.example", "https://", "https://localhost/",
            "https://127.0.0.1/", "https://[::1]/",
            "https://user:password@acme.example/", None, "",
        )] + [result()]
        rows = self.retrieve()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["domain"], "acme.example")

    def test_invalid_inputs_fail_before_search(self):
        cases = [{"company_name": value} for value in (None, "", " \t ", 123)]
        cases += [{"location": 123}]
        cases += [{"max_results": value} for value in (0, -1, 51, True, 1.5)]
        cases += [{"timeout": value} for value in (0, -2)]
        for config in cases:
            with self.subTest(config=config), self.assertRaises((ValueError, TypeError)):
                self.retrieve(**config)
        self.client.text.assert_not_called()

    def test_manufacturer_template_preserves_spaces_apostrophes_and_quotes(self):
        config = (r'{"company_name": {{ Manufacturers["Company\u0020Name"] | tojson }}, '
                  r'"location": {{ Manufacturers.Location | tojson }}, "max_results": 10}')
        pipeline, db = self.pipeline(config)
        pipeline.run_request(6, 44)
        self.client.text.assert_called_once_with(
            'O\'Reilly "Industrial" Group New York, US official website',
            max_results=10, region="us-en", backend="auto")
        self.assertEqual(db.conn.committed[0]["company_name"], 'O\'Reilly "Industrial" Group')
        db.write_data.assert_not_called()

    def test_literal_multiword_config_accepts_documented_unicode_space_escape(self):
        pipeline, db = self.pipeline(r'{"company_name":"Acme\u0020Manufacturing"}')
        pipeline.run_request(6, 44)
        self.assertEqual(self.client.text.call_args.args[0], "Acme Manufacturing official website")
        self.assertEqual(len(db.conn.committed), 1)

    def test_repeat_runs_append_and_same_domain_does_not_merge_manufacturers(self):
        pipeline, db = self.pipeline()
        for company_pk in (6, 6, 7):
            pipeline.run_request(company_pk, 44, {"extra_context": "not an output column"})
        self.assertEqual(len(db.conn.committed), 3)
        self.assertEqual(db.conn.commits, 3)
        self.assertEqual([row["company_pk"] for row in db.conn.committed], [6, 6, 7])
        for row in db.conn.committed:
            self.assertEqual(set(row), FIELDS | METADATA)
            self.assertEqual(row["data_config_pk"], 44)
            self.assertIsInstance(row["runtime"], str)
        db.write_data.assert_not_called()

    def test_empty_or_fully_filtered_results_skip_insertion(self):
        for samples in ([], [result("https://www.facebook.com/acme")]):
            with self.subTest(samples=samples):
                self.client.text.return_value = samples
                pipeline, db = self.pipeline()
                pipeline.run_request(6, 44)
                self.assertEqual(db.conn.statements, [])
                self.assertEqual(db.conn.commits, 0)
                db.write_data.assert_not_called()

    def test_sdk_failure_propagates_and_manager_does_not_insert(self):
        self.client.text.side_effect = RuntimeError("Search rate limited")
        with self.assertRaisesRegex(RuntimeError, "rate limited"):
            self.retrieve()
        pipeline, db = self.pipeline()
        with self.assertLogs(level="ERROR"):
            pipeline.run_request(6, 44)
        self.assertEqual(db.conn.statements, [])
        self.assertEqual(db.conn.commits, 0)
        db.write_data.assert_not_called()

    def test_missing_table_or_partial_insert_roll_back_without_schema_changes(self):
        for options in ({"table_exists": False}, {"fail_after_insert": True}):
            with self.subTest(options=options):
                pipeline, db = self.pipeline(**options)
                with self.assertLogs(level="ERROR"):
                    pipeline.run_request(6, 44)
                self.assertEqual(db.conn.pending, [])
                self.assertEqual(db.conn.committed, [])
                self.assertEqual(db.conn.rollbacks, 1)
                self.assertEqual(db.conn.commits, 0)
                self.assertTrue(all(sql.startswith("INSERT ") for sql in db.conn.statements))
                db.write_data.assert_not_called()


if __name__ == "__main__":
    unittest.main()
