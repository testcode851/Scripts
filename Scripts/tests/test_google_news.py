"""Offline checks of the GNews adapter and manually created Access table.

The real template renderer, manager, normalizer, and insert_rows run. GNews
and the Access connection are replaced; no network or database is opened.
"""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import importlib
import json
from pathlib import Path
import re
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch


ROOT = Path(__file__).resolve().parents[1]
MODULE = "data_retrieval.retrievers.google_news_retriever"
FIELDS = {"title", "description", "full_article", "published_date", "url",
          "publisher_title", "publisher_href"}
METADATA = {"company_pk", "data_config_pk", "runtime"}


@contextmanager
def isolated_project_imports():
    """Keep real Jinja, but isolate optional SDK and ODBC dependencies."""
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


def article(**changes):
    return {
        "title": "Manufacturer announces a new plant",
        "description": "Published description, unchanged.",
        "published date": "Thu, 05 Nov 2026 14:30:00 GMT",
        "url": "https://example.invalid/article",
        "publisher": {"title": "Example News", "href": "https://example.invalid"},
        **changes,
    }


class MemoryConnection:
    """Exercise insert_rows transactions against a fixed manual schema."""
    def __init__(self, table_exists=True, fail_after_insert=False):
        self.table_exists = table_exists
        self.fail_after_insert = fail_after_insert
        self.pending, self.committed, self.statements = [], [], []
        self.commits = self.rollbacks = 0

    def cursor(self):
        return SimpleNamespace(executemany=self.executemany)

    def executemany(self, sql, rows):
        self.statements.append(sql)
        if not sql.startswith("INSERT INTO [google_news] "):
            raise AssertionError("Only append to the existing news table is allowed")
        if not self.table_exists:
            raise RuntimeError("Manual news table is missing")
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


class GoogleNewsTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(isolated_project_imports())
        # Import/registration must work even without the optional GNews package.
        self.stack.enter_context(patch.dict(sys.modules, {"gnews": None}))
        self.news = importlib.import_module(MODULE)
        self.manager = importlib.import_module("data_retrieval.managers.retrieval_manager")
        self.template = importlib.import_module("data_retrieval.managers.jinja_template_manager")
        self.database = importlib.import_module("support.database_manager").DatabaseManager
        self.sdk = ModuleType("gnews")
        self.client = SimpleNamespace(
            get_news=Mock(return_value=[article()]),
            get_full_article=Mock(return_value={"text": "Full publisher article text."}),
        )
        self.sdk.GNews = Mock(return_value=self.client)
        self.stack.enter_context(patch.dict(sys.modules, {"gnews": self.sdk}))

    def pipeline(self, config=None, name="google_news_retriever", **connection_options):
        db = self.database.__new__(self.database)
        db.conn = MemoryConnection(**connection_options)
        db.get_connection = Mock(return_value=db.conn)
        db.write_data = Mock()
        records = {
            "retriever_configs": {
                "config": config or '{"key":"3M","period":"7d","max_results":10}',
                "retriever_id": 7, "api_key": None, "output_table_name": "google_news",
            },
            "Manufacturers": {"Region": "North America",
                              "Company Name": 'O\'Reilly "Industrial" Group'},
            "retriever_methods": {"retriever_name": name, "method_name": "get_news"},
        }
        db.execute_lookup = Mock(side_effect=lambda table_name, row_id, field_name:
                                 records[table_name])
        manager = self.manager.RetrievalManager(db, self.template.JinjaTemplateManager(db))
        return manager, db

    def test_registry_sync_needs_no_gnews_install_or_retrieval(self):
        with patch.dict(sys.modules, {"gnews": None}):
            sync = importlib.import_module("data_retrieval.sync_retriever_methods")
            db = SimpleNamespace(get_all_rows_from_table=Mock(return_value=[]), insert_rows=Mock())
            sync.synchronize_retriever_methods(db)
        rows = db.insert_rows.call_args.kwargs["data"]
        self.assertTrue(any(row["retriever_name"] == "google_news_retriever"
                            and row["method_name"] == "get_news" for row in rows))
        self.sdk.GNews.assert_not_called()

    def test_options_go_to_fresh_package_clients_on_each_call(self):
        second = SimpleNamespace(get_news=Mock(return_value=[]), get_full_article=Mock())
        self.sdk.GNews.side_effect = [self.client, second]
        retriever = self.news.GoogleNewsRetriever()
        options = {"language": "en", "country": "US", "period": "7d", "max_results": 10}
        retriever.fetch_data("get_news", {"key": "Acme plant closure", **options})
        retriever.fetch_data("get_news", {"key": "Other company", "period": "1d"})
        self.assertEqual(self.sdk.GNews.call_args_list, [call(**options), call(period="1d")])
        self.client.get_news.assert_called_once_with("Acme plant closure")
        self.client.get_full_article.assert_called_once_with(article()["url"])
        second.get_news.assert_called_once_with("Other company")
        second.get_full_article.assert_not_called()

    def test_publisher_variants_have_fixed_columns_and_source_values_are_preserved(self):
        samples = [article(), article(publisher="String Publisher"), article(publisher=None),
                   article(publisher={"href": "https://other.invalid"}), article()]
        del samples[-1]["publisher"]
        samples[0]["title"] = "Long title " * 40
        before = deepcopy(samples)
        self.client.get_news.return_value = samples
        rows = self.news.GoogleNewsRetriever().fetch_data("get_news", {"key": "Acme"})
        self.assertEqual(samples, before)
        self.assertTrue(all(set(row) == FIELDS for row in rows))
        self.assertEqual(rows[0]["title"], before[0]["title"])
        self.assertEqual(rows[0]["published_date"], before[0]["published date"])
        self.assertEqual(rows[0]["publisher_title"], "Example News")
        self.assertEqual(rows[1]["publisher_title"], "String Publisher")
        self.assertIsNone(rows[1]["publisher_href"])
        self.assertIsNone(rows[2]["publisher_title"])
        self.assertIsNone(rows[3]["publisher_title"])
        self.assertEqual(rows[3]["publisher_href"], "https://other.invalid")
        self.assertIsNone(rows[4]["publisher_title"])

    def test_original_config_parser_supports_escaped_queries_and_company_template(self):
        settings = {"key": "3M", "period": "7d", "max_results": 10}
        query = 'Acme "plant closure"'
        escaped_key = json.dumps(query).replace(" ", r"\u0020")
        cases = [
            (json.dumps(settings, indent=2), "3M"),
            (repr(settings), "3M"),
            ('{"key":' + escaped_key + ',"period":"7d","max_results":10}', query),
            (r'{"key": {{ Manufacturers["Company\u0020Name"] | tojson }}, '
             '"period": "7d", "max_results": 10}', 'O\'Reilly "Industrial" Group'),
        ]
        for config, expected in cases:
            with self.subTest(config=config):
                self.client.get_news.reset_mock()
                pipeline, db = self.pipeline(config)
                pipeline.run_request(6, 40)
                self.client.get_news.assert_called_once_with(expected)
                self.assertEqual(len(db.conn.committed), 1)
                db.write_data.assert_not_called()

    def test_company_template_passes_null_period_and_result_limit_to_gnews(self):
        config = (r'{"key": {{ Manufacturers["Company\u0020Name"] | tojson }}, '
                  '"language": "en", "country": "US", "period": null, "max_results": 25}')
        pipeline, db = self.pipeline(config)
        pipeline.run_request(1, 44)
        self.sdk.GNews.assert_called_once_with(
            language="en", country="US", period=None, max_results=25)
        self.client.get_news.assert_called_once_with('O\'Reilly "Industrial" Group')
        self.assertEqual(len(db.conn.committed), 1)

    def test_repeated_runs_append_with_only_expected_metadata(self):
        pipeline, db = self.pipeline()
        for _ in range(2):
            pipeline.run_request(6, 40, {"extra_context": "must not become a column"})
        self.assertEqual(len(db.conn.committed), 2)
        self.assertEqual(db.conn.commits, 2)
        for row in db.conn.committed:
            self.assertEqual(set(row), FIELDS | METADATA)
            self.assertEqual((row["company_pk"], row["data_config_pk"]), (6, 40))
            self.assertIsInstance(row["runtime"], str)
        self.assertEqual(db.conn.committed[0]["url"], db.conn.committed[1]["url"])
        db.write_data.assert_not_called()

    def test_empty_results_skip_insertion(self):
        self.client.get_news.return_value = []
        pipeline, db = self.pipeline()
        pipeline.run_request(6, 40)
        self.client.get_news.assert_called_once_with("3M")
        self.client.get_full_article.assert_not_called()
        self.assertEqual(db.conn.statements, [])
        self.assertEqual(db.conn.commits, 0)
        db.write_data.assert_not_called()

    def test_long_full_article_survives_pipeline_after_description(self):
        text = ("Supplier's copper — 铜 costs increased by €100.\n"
                "\nProduction remains subject to supply interruptions.\n") * 1000
        self.assertGreater(len(text), 65535)
        self.client.get_full_article.return_value = {"text": text}
        pipeline, db = self.pipeline()
        pipeline.run_request(1, 44)
        row = db.conn.committed[0]
        self.assertEqual(row["full_article"], text)
        self.assertEqual(row["description"], article()["description"])
        self.assertEqual((row["company_pk"], row["data_config_pk"]), (1, 44))
        for columns in (list(row), re.findall(r"\[([^]]+)\]", db.conn.statements[0])[1:]):
            self.assertEqual(columns.index("full_article"), columns.index("description") + 1)
        self.sdk.GNews.assert_called_once_with(period="7d", max_results=10)
        self.client.get_full_article.assert_called_once_with(article()["url"])
        self.assertEqual(db.conn.commits, 1)
        db.write_data.assert_not_called()

    def test_full_article_failure_keeps_metadata_and_continues_with_next_article(self):
        samples = [article(url="https://example.invalid/first"),
                   article(url="https://example.invalid/second")]
        self.client.get_news.return_value = samples
        for error in (RuntimeError("Publisher download failed"), ImportError("Missing fulltext extra")):
            with self.subTest(error=type(error).__name__):
                self.client.get_full_article.reset_mock()
                self.client.get_full_article.side_effect = [error, {"text": "Second article text."}]
                pipeline, db = self.pipeline()
                with self.assertLogs(level="WARNING"):
                    pipeline.run_request(1, 44)
                first, second = db.conn.committed
                self.assertIsNone(first["full_article"])
                self.assertEqual(second["full_article"], "Second article text.")
                for row, source in zip((first, second), samples):
                    self.assertEqual((row["title"], row["description"], row["url"]),
                                     (source["title"], source["description"], source["url"]))
                    self.assertEqual(row["publisher_title"], "Example News")
                    self.assertEqual((row["company_pk"], row["data_config_pk"]), (1, 44))
                self.assertEqual(self.client.get_full_article.call_args_list,
                                 [call(source["url"]) for source in samples])
                self.assertEqual(db.conn.commits, 1)
                db.write_data.assert_not_called()

    def test_unresolved_google_link_skips_full_article_extraction(self):
        unresolved = "https://NEWS.GOOGLE.COM:443/rss/articles/example"
        publisher = "https://example.invalid/news.google.com/article"
        self.client.get_news.return_value = [article(url=unresolved), article(url=publisher)]
        with self.assertLogs(level="WARNING"):
            rows = self.news.GoogleNewsRetriever().fetch_data("get_news", {"key": "Acme"})
        self.assertEqual(len(rows), 2)
        self.assertIsNone(rows[0]["full_article"])
        self.assertEqual(rows[0]["url"], unresolved)
        self.assertEqual(rows[1]["full_article"], "Full publisher article text.")
        self.client.get_full_article.assert_called_once_with(publisher)

    def test_missing_table_and_partial_insert_roll_back_without_fallback(self):
        for options in ({"table_exists": False}, {"fail_after_insert": True}):
            with self.subTest(options=options):
                pipeline, db = self.pipeline(**options)
                with self.assertLogs(level="ERROR"):
                    pipeline.run_request(6, 40)
                self.assertEqual(db.conn.committed, [])
                self.assertEqual(db.conn.pending, [])
                self.assertEqual(db.conn.rollbacks, 1)
                self.assertEqual(db.conn.commits, 0)
                self.assertTrue(all(sql.startswith("INSERT ") for sql in db.conn.statements))
                db.write_data.assert_not_called()

    def test_package_failure_does_not_insert_or_fall_back(self):
        self.client.get_news.side_effect = RuntimeError("GNews retrieval failed")
        pipeline, db = self.pipeline()
        with self.assertLogs(level="ERROR"):
            pipeline.run_request(6, 40)
        self.assertEqual(db.conn.statements, [])
        self.assertEqual(db.conn.commits, 0)
        db.write_data.assert_not_called()

    def test_other_retrievers_still_use_the_original_writer(self):
        pipeline, db = self.pipeline(name="other_retriever")
        pipeline.registry_cache["other_retriever"] = SimpleNamespace(
            fetch_data=Mock(return_value=[{"original": "value"}]))
        pipeline.run_request(6, 40, {"extra_context": "kept for original behavior"})
        db.write_data.assert_called_once()
        self.assertEqual(db.write_data.call_args.args, ("google_news", [{"original": "value"}]))
        self.assertEqual(db.write_data.call_args.kwargs["metadata"]["extra_context"],
                         "kept for original behavior")
        self.assertEqual(db.conn.statements, [])


if __name__ == "__main__":
    unittest.main()
