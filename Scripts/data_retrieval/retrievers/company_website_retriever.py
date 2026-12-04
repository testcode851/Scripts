"""Find candidate company websites with the no-key DDGS search package."""

from ipaddress import ip_address
from math import isfinite
import re
from urllib.parse import urlsplit, urlunsplit

from .retriever_abc import RetrieverABC
from .retriever_registry import retriever_registry


# This removes common intermediaries, not every possible third-party website.
# Search order is retained; a surviving result is never an identity verification.
THIRD_PARTY_DOMAINS = frozenset({
    "wikipedia.org", "linkedin.com", "facebook.com", "instagram.com",
    "x.com", "twitter.com", "youtube.com", "bloomberg.com", "reuters.com",
    "crunchbase.com", "zoominfo.com", "dnb.com", "thomasnet.com",
    "opencorporates.com", "sec.gov", "yahoo.com", "marketscreener.com",
    "pitchbook.com", "glassdoor.com", "indeed.com",
})


def _website_candidate(value):
    """Return (root URL, normalized hostname), or None for unsuitable URLs."""
    if not isinstance(value, str) or any(char.isspace() for char in value):
        return None
    try:
        parts = urlsplit(value)
        if (parts.scheme not in {"http", "https"} or not parts.hostname
                or parts.username is not None or parts.password is not None):
            return None
        # Accessing port also rejects malformed ports instead of saving bad URLs.
        parts.port
        host = parts.hostname.rstrip(".").encode("idna").decode("ascii").lower()
    except (ValueError, UnicodeError):
        return None
    try:
        ip_address(host)
    except ValueError:
        pass
    else:
        return None
    if "." not in host or any(
        not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in host.split(".")
    ):
        return None
    domain = host.removeprefix("www.")
    if any(domain == blocked or domain.endswith("." + blocked)
           for blocked in THIRD_PARTY_DOMAINS):
        return None
    return urlunsplit((parts.scheme, parts.netloc, "", "", "")), domain


@retriever_registry.register("company_website_retriever")
class CompanyWebsiteRetriever(RetrieverABC):
    """Search by manufacturer name and retain candidates for human review."""

    @property
    def description(self):
        return "Finds candidate company websites using DDGS; no API key required."

    @property
    def retrieval_methods(self):
        return {"find_websites": self._find_websites}

    def _find_websites(self, company_name, location=None, max_results=10,
                       region="us-en", backend="auto", timeout=10):
        """Search for a manufacturer's website by company_name and optional location.

        No CIK or API key is needed. max_results (1-50) limits fetched search
        results before filtering, not the number of distinct websites saved.
        region and backend go to DDGS.text; timeout goes to DDGS. Results retain
        search order, omit common intermediary sites, and merge www variants.
        Every candidate has match_status='needs_review', including a lone result.
        Repeat runs append to the manually created company_website_results table.
        """
        if not isinstance(company_name, str) or not company_name.strip():
            raise ValueError("company_name must be a nonempty string.")
        if location is not None and not isinstance(location, str):
            raise ValueError("location must be a string or null.")
        if type(max_results) is not int or not 1 <= max_results <= 50:
            raise ValueError("max_results must be an integer between 1 and 50.")
        if (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
                or not isfinite(timeout) or timeout <= 0):
            raise ValueError("timeout must be a positive, finite number.")

        company_name = company_name.strip()
        search_query = " ".join(part for part in (
            company_name, (location or "").strip(), "official website",
        ) if part)

        # Registration and method synchronization do not require DDGS installed.
        from ddgs import DDGS

        results = DDGS(timeout=timeout).text(
            search_query, max_results=max_results, region=region, backend=backend,
        )
        records, seen = [], set()
        for rank, result in enumerate(results, start=1):
            source_url = result.get("href")
            candidate = _website_candidate(source_url)
            if candidate is None:
                continue
            website_url, domain = candidate
            if domain in seen:
                continue
            seen.add(domain)
            records.append({
                "company_name": company_name,
                "search_query": search_query,
                "website_url": website_url,
                "domain": domain,
                "source_url": source_url,
                "title": result.get("title"),
                "description": result.get("body"),
                "search_rank": rank,
                "match_status": "needs_review",
                "source": "ddgs",
            })
        return records
