"""Preview EdgarTools annual metrics, 10-K Markdown, and JSON, without Access.

From the Scripts directory in PowerShell:
    $env:EDGAR_IDENTITY = "Your Name your.email@example.com"
    python -m data_retrieval.preview_sec_facts --cik 0000066740 --output summary.json

Use your own contact information and a verified CIK.
Without --output the summary (including the 10-K) is printed as JSON to the console.
Available raw facts are saved under output/sec_company_facts (or SEC_FACTS_OUTPUT_DIR).
CompanyFacts 404s leave facts_file blank; risk_analysis_json is reserved for an LLM.
"""

import argparse
import json
import logging
from pathlib import Path

from data_retrieval.retrievers.sec_edgar_retriever import SECEdgarRetriever


def main() -> int:
    parser = argparse.ArgumentParser(description="Preview EdgarTools metrics, 10-K text, and company facts.")
    parser.add_argument("--cik", required=True, help="Verified SEC CIK, with or without leading zeros.")
    parser.add_argument("--output", type=Path, help="Write the summary JSON here; the full facts archive is separate.")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    try:
        records = SECEdgarRetriever().fetch_data("get_company_facts", {"cik": args.cik})
        payload = json.dumps(records, indent=2, ensure_ascii=False, allow_nan=False)
        if args.output is None:
            print(payload)
        else:
            args.output.write_text(payload + "\n", encoding="utf-8")
            logging.info("Wrote %s company summary to %s.", len(records), args.output)
    except Exception:
        logging.exception("SEC company-facts preview failed.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
