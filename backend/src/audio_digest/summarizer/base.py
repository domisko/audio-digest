"""Summarizer interface — implementations are interchangeable via SUMMARIZER_PROVIDER."""

from abc import ABC, abstractmethod
from datetime import date

from audio_digest.models import Article, GenerationStats, Script


class Summarizer(ABC):
    last_stats: GenerationStats | None = None

    @abstractmethod
    def summarize(self, articles: list[Article], digest_date: date) -> Script:
        """Turn today's articles into a spoken-style Script with structured segments."""
        raise NotImplementedError

    def fact_check(self, script: Script, articles: list[Article]) -> None:
        """Optionally verify each segment against its cited source articles."""
        return None
