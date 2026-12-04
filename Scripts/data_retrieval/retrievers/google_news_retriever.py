"""GNews searches through the existing retrieval pipeline."""

import logging
from urllib.parse import urlsplit

from .retriever_abc import RetrieverABC
from .retriever_registry import retriever_registry


@retriever_registry.register("google_news_retriever")
class GoogleNewsRetriever(RetrieverABC):
    """Delegate searches to GNews and map its results to Access columns."""

    @property
    def description(self):
        return "Searches Google News using the GNews package."

    @property
    def retrieval_methods(self):
        return {"get_news": self._get_news}

    def _get_news(self, key, **options):
        """Call GNews.get_news(key); pass other options to GNews unchanged.

        Example options: language='en', country='US', period='7d', max_results=25.
        Publication dates remain the original strings. Repeat runs append rows.
        GNews supplies plain article text; unavailable full articles remain blank.
        """
        # Registration/synchronization does not require GNews to be installed.
        from gnews import GNews

        google_news = GNews(**options)
        articles = google_news.get_news(key)
        records = []
        for article in articles:
            publisher = article.get("publisher")
            if not isinstance(publisher, dict):
                publisher = {"title": (publisher.strip() or None)
                             if isinstance(publisher, str) else None}
            full_article = None
            try:
                url = article["url"]
                if urlsplit(url).hostname == "news.google.com":
                    raise ValueError("Google News link did not resolve to a publisher URL.")
                full_article = google_news.get_full_article(url)["text"]
            except Exception as exc:
                logging.warning("Full article unavailable for %s: %s", article.get("url"), exc)
            records.append({
                "title": article.get("title"),
                "description": article.get("description"),
                "full_article": full_article,
                "published_date": article.get("published date"),
                "url": article.get("url"),
                "publisher_title": publisher.get("title"),
                "publisher_href": publisher.get("href"),
            })
        return records
