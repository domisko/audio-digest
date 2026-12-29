"""OpenRouter-backed Summarizer: one API key, many swappable models.

Uses the OpenAI-compatible chat completions endpoint OpenRouter exposes, with
JSON-schema-constrained structured output so the response validates directly
against the Script model, same as the Claude implementation.
"""

import logging
from datetime import date

from openai import OpenAI
from pydantic import BaseModel

from audio_digest.models import Article, FactCheck, GenerationStats, Script
from audio_digest.summarizer.base import Summarizer
from audio_digest.summarizer.prompts import (
    FACT_CHECK_SYSTEM_PROMPT,
    FACT_CHECK_USER_PROMPT_TEMPLATE,
    SYSTEM_PROMPT,
    USER_PROMPT_TEMPLATE,
    render_article,
)

logger = logging.getLogger(__name__)

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
DEFAULT_MODEL = "google/gemini-2.5-flash"
MAX_RETRIES = 2


def _sanitize_json_schema(schema: dict[str, object]) -> dict[str, object]:
    """Remove length constraints when paired with `format` for xgrammar compatibility.

    Pydantic's `HttpUrl` emits `format: "uri"` together with `minLength`/`maxLength`.
    OpenRouter providers backed by xgrammar (e.g. Recursive) reject schemas that
    combine those constraints. Full URL validation still runs locally via
    `Script.model_validate_json`.
    """
    return _strip_format_length_constraints(schema)  # type: ignore[return-value]


def _strip_format_length_constraints(node: object) -> object:
    if isinstance(node, dict):
        has_format = "format" in node
        return {
            key: _strip_format_length_constraints(value)
            for key, value in node.items()
            if not (has_format and key in {"minLength", "maxLength"})
        }
    if isinstance(node, list):
        return [_strip_format_length_constraints(item) for item in node]
    return node


class _SegmentFactCheckResult(BaseModel):
    segment_index: int
    fact_check: FactCheck


class _FactCheckReport(BaseModel):
    results: list[_SegmentFactCheckResult]


class OpenRouterSummarizer(Summarizer):
    def __init__(self, api_key: str, model: str = DEFAULT_MODEL, client: OpenAI | None = None):
        self._client = client or OpenAI(api_key=api_key, base_url=OPENROUTER_BASE_URL)
        self._model = model
        self.last_stats: GenerationStats | None = None

    def summarize(self, articles: list[Article], digest_date: date) -> Script:
        schema = _sanitize_json_schema(Script.model_json_schema())
        system_prompt = SYSTEM_PROMPT.format(schema=schema)
        articles_block = "\n".join(
            render_article(
                i,
                article.title,
                article.source,
                article.full_text or article.summary_raw,
                str(article.url),
            )
            for i, article in enumerate(articles, start=1)
        )
        user_prompt = USER_PROMPT_TEMPLATE.format(
            digest_date=digest_date.isoformat(), articles_block=articles_block
        )

        last_error: Exception | None = None
        for attempt in range(1, MAX_RETRIES + 2):
            try:
                raw_json, model_used, usage = self._request_json(
                    system_prompt, user_prompt, "digest_script", schema
                )
                script = Script.model_validate_json(raw_json)
                self.last_stats = GenerationStats(
                    provider="openrouter",
                    model=model_used,
                    prompt_tokens=usage.get("prompt_tokens"),
                    completion_tokens=usage.get("completion_tokens"),
                    total_tokens=usage.get("total_tokens"),
                )
                return script
            except Exception as exc:  # validation error or malformed response
                last_error = exc
                logger.warning("Summarizer attempt %d/%d failed: %s", attempt, MAX_RETRIES + 1, exc)

        raise RuntimeError("OpenRouter summarizer failed to produce a valid Script") from last_error

    def fact_check(self, script: Script, articles: list[Article]) -> None:
        if not script.segments:
            return

        by_url = {str(article.url): article for article in articles}
        blocks: list[str] = []
        for index, segment in enumerate(script.segments):
            urls = [
                str(segment.source_article_url),
                *(str(u) for u in segment.also_covered_by_urls),
            ]
            matched_articles: list[Article] = []
            seen: set[str] = set()
            for url in urls:
                if url in seen:
                    continue
                article = by_url.get(url) or next(
                    (
                        cand
                        for known_url, cand in by_url.items()
                        if known_url.startswith(url) or url.startswith(known_url)
                    ),
                    None,
                )
                if article is not None:
                    seen.add(url)
                    matched_articles.append(article)

            sources_text = "\n".join(
                f"  - [{a.source_display_name}] {a.title}\n"
                f"    {(a.full_text or a.summary_raw)[:2500]}"
                for a in matched_articles
            )
            if not sources_text:
                sources_text = "  (kein passender Originalartikel gefunden)"
            blocks.append(
                f"=== segment_index: {index} ===\n"
                f"Headline: {segment.headline}\n"
                f"Summary: {segment.summary_short}\n"
                f"Narration: {segment.narration}\n"
                f"Originalartikel:\n{sources_text}\n"
            )

        schema = _sanitize_json_schema(_FactCheckReport.model_json_schema())
        system_prompt = FACT_CHECK_SYSTEM_PROMPT.format(schema=schema)
        user_prompt = FACT_CHECK_USER_PROMPT_TEMPLATE.format(segments_block="\n".join(blocks))

        raw_json, model_used, usage = self._request_json(
            system_prompt, user_prompt, "fact_check_report", schema
        )
        report = _FactCheckReport.model_validate_json(raw_json)
        for item in report.results:
            if 0 <= item.segment_index < len(script.segments):
                script.segments[item.segment_index].fact_check = item.fact_check

        if self.last_stats is not None:
            self.last_stats.fact_check_model = model_used
            self.last_stats.fact_check_tokens = usage.get("total_tokens")

    def _request_json(
        self,
        system_prompt: str,
        user_prompt: str,
        schema_name: str,
        schema: dict[str, object],
    ) -> tuple[str, str, dict[str, int]]:
        # Not every model routed through OpenRouter supports structured
        # outputs; an unsupported model surfaces as an API error here, which
        # the retry loop in summarize() catches and reports like any other
        # failure. Pick a model with structured-output support (Gemini and
        # GPT families both have it) to avoid burning retries on this.
        response = self._client.chat.completions.create(
            model=self._model,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            response_format={
                "type": "json_schema",
                "json_schema": {"name": schema_name, "schema": schema, "strict": True},
            },
        )
        content = response.choices[0].message.content
        if not content:
            raise RuntimeError("OpenRouter response had no content")

        model_used = getattr(response, "model", None) or self._model
        usage_obj = getattr(response, "usage", None)
        usage: dict[str, int] = {}
        if usage_obj is not None:
            for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
                value = getattr(usage_obj, key, None)
                if isinstance(value, int):
                    usage[key] = value
        return content, str(model_used), usage
