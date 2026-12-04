"""EdgarTools company facts, annual metrics, and 10-K source text."""

import logging
import os
from datetime import datetime, timezone
from pathlib import Path

from .retriever_abc import RetrieverABC
from .retriever_registry import retriever_registry

logger = logging.getLogger(__name__)

# Access column names only; EdgarTools chooses and calculates every metric.
FINANCIAL_FIELDS = (
    "revenue", "operating_income", "net_income", "total_assets",
    "total_liabilities", "stockholders_equity", "current_assets",
    "current_liabilities", "operating_cash_flow", "capital_expenditures",
    "free_cash_flow", "shares_outstanding_basic", "shares_outstanding_diluted",
    "current_ratio", "debt_to_assets",
)

@retriever_registry.register("sec_edgar_retriever")
class SECEdgarRetriever(RetrieverABC):
    """Return one SDK summary, 10-K Markdown/sections, and the CompanyFacts JSON path."""

    @property
    def description(self):
        return "Downloads company facts and returns annual metrics with 10-K Markdown and sections."

    @property
    def retrieval_methods(self):
        return {"get_company_facts": self._get_company_facts}

    def _get_company_facts(self, cik):
        """Use Manufacturers.CIK; set EDGAR_IDENTITY before fetching.

        EdgarTools saves the full JSON and selects all financial values. Repeat
        downloads replace that CIK's JSON file; the manager updates its Access row.
        Missing annual financials produce blank metrics, never invented zeroes.
        Each successful refresh clears risk_analysis_json for later LLM analysis.
        """
        cik_text = str(cik).strip()
        if (type(cik) not in (str, int) or not cik_text.isascii()
                or not cik_text.isdigit() or not 1 <= len(cik_text) <= 10
                or int(cik_text) == 0):
            raise ValueError("cik must be a positive integer or 1-10 digits.")
        cik_number = int(cik_text)
        identity = os.environ.get("EDGAR_IDENTITY", "").strip()
        if not identity:
            raise ValueError("Set EDGAR_IDENTITY to your contact name and email.")

        # Lazy imports allow registry synchronization without downloading data.
        from edgar import Company, set_identity
        from edgar.httprequests import download_datafile
        from edgar.urls import build_company_facts_url
        from httpx import HTTPStatusError

        set_identity(identity)
        output_dir = Path(os.environ.get("SEC_FACTS_OUTPUT_DIR", "").strip()
                          or "output/sec_company_facts")
        if not output_dir.is_absolute():
            output_dir = Path(__file__).resolve().parents[2] / output_dir
        output_dir.mkdir(parents=True, exist_ok=True)
        try:
            facts_path = download_datafile(
                build_company_facts_url(cik_number), local_directory=output_dir,
            )
        except HTTPStatusError as exc:
            if exc.response.status_code != 404:
                raise
            facts_path = None
            logger.warning("No CompanyFacts JSON for CIK %010d; checking filings.", cik_number)

        company = Company(cik_number)
        filing = company.get_filings(form="10-K", amendments=False).latest()
        tenk = filing.obj() if filing is not None else None
        financials = tenk.financials if filing is not None else company.get_financials()
        if filing is None:
            logger.warning("No 10-K for CIK %010d; text fields will be blank.", cik_number)
        xbrl = financials.xb if financials is not None else None
        metrics = dict.fromkeys(FINANCIAL_FIELDS)
        if xbrl is not None:
            metrics.update(financials.get_financial_metrics())
        else:
            logger.warning("No annual financials for CIK %010d; metrics will be blank.", cik_number)

        sections = tenk.sections if tenk is not None else {}
        mda = sections.get("Item 7")
        risks = sections.get("Item 1A")
        record = {
            "company": company.name,
            "cik": str(cik_number).zfill(10),
            "period_end": filing.period_of_report if filing is not None else (
                xbrl.period_of_report if xbrl is not None else None),
            "form": filing.form if filing is not None else (
                xbrl.document_type if xbrl is not None else None),
            "currency_symbol": financials.get_currency_symbol() if xbrl is not None else None,
            **metrics,
            "facts_file": str(facts_path.resolve()) if facts_path is not None else None,
            "ten_k_text": filing.markdown() if filing is not None else None,
            "mda_text": mda.markdown() if mda is not None else None,
            "risk_factors_text": risks.markdown() if risks is not None else None,
            "ten_k_filing_date": str(filing.filing_date) if filing is not None else None,
            "ten_k_accession_number": filing.accession_number if filing is not None else None,
            "ten_k_url": filing.filing_url if filing is not None else None,
            "risk_analysis_json": None,
            "last_updated": datetime.now(timezone.utc).isoformat(),
        }
        logger.info("Retrieved one EdgarTools summary for CIK %010d; JSON: %s",
                    cik_number, facts_path)
        return [record]
