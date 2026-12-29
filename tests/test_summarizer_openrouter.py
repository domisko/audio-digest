"""OpenRouter summarizer tests — the OpenAI-compatible client is mocked, no real API calls."""

import json
from datetime import UTC, date, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock

from audio_digest.models import Article
from audio_digest.summarizer.openrouter import OpenRouterSummarizer


def _make_article(title: str) -> Article:
    return Article(
        source="test",
        source_display_name="Test",
        title=title,
        url="https://example.com/a",
        published_at=datetime.now(UTC),
        summary_raw="a short summary",
        fetched_at=datetime.now(UTC),
        category="general_news",
    )


def _fake_chat_completion(
    payload: dict,
    *,
    model: str = "google/gemini-2.5-flash",
    prompt_tokens: int = 120,
    completion_tokens: int = 45,
) -> SimpleNamespace:
    message = SimpleNamespace(content=json.dumps(payload))
    choice = SimpleNamespace(message=message)
    usage = SimpleNamespace(
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        total_tokens=prompt_tokens + completion_tokens,
    )
    return SimpleNamespace(choices=[choice], model=model, usage=usage)


def test_summarize_parses_valid_script() -> None:
    payload = {
        "digest_date": "2026-09-06",
        "intro": "Good morning.",
        "segments": [
            {
                "source_article_url": "https://example.com/a",
                "headline": "First up",
                "narration": "Here's what happened.",
                "summary_short": "Something happened.",
                "tone_axis": "emotional vs. sachlich",
                "tone_score": 30,
            }
        ],
        "outro": "That's all for today.",
        "full_text": "Good morning. Here's what happened. That's all for today.",
    }
    mock_client = MagicMock()
    mock_client.chat.completions.create.return_value = _fake_chat_completion(payload)
    summarizer = OpenRouterSummarizer(api_key="unused", client=mock_client)

    script = summarizer.summarize([_make_article("First")], digest_date=date(2026, 9, 6))

    assert script.intro == "Good morning."
    assert script.segments[0].tone_score == 30
    call_kwargs = mock_client.chat.completions.create.call_args.kwargs
    assert call_kwargs["model"] == "google/gemini-2.5-flash"
    assert call_kwargs["response_format"]["type"] == "json_schema"


def test_summarize_retries_then_raises_on_persistent_bad_output() -> None:
    mock_client = MagicMock()
    mock_client.chat.completions.create.return_value = _fake_chat_completion({"not": "valid"})
    summarizer = OpenRouterSummarizer(api_key="unused", client=mock_client)

    try:
        summarizer.summarize([_make_article("First")], digest_date=date(2026, 9, 6))
        raised = False
    except RuntimeError:
        raised = True

    assert raised
    assert mock_client.chat.completions.create.call_count > 1


def _find_format_with_length_constraints(node: object, path: str = "$") -> list[str]:
    issues: list[str] = []
    if isinstance(node, dict):
        if "format" in node and ("minLength" in node or "maxLength" in node):
            issues.append(path)
        for key, value in node.items():
            issues.extend(_find_format_with_length_constraints(value, f"{path}.{key}"))
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            issues.extend(_find_format_with_length_constraints(item, f"{path}[{idx}]"))
    return issues


def test_schema_strips_length_constraints_when_format_present() -> None:
    payload = {
        "digest_date": "2026-09-06",
        "intro": "Good morning.",
        "segments": [
            {
                "source_article_url": "https://example.com/a",
                "headline": "First up",
                "narration": "Here's what happened.",
                "summary_short": "Something happened.",
            }
        ],
        "outro": "That's all for today.",
        "full_text": "Good morning. Here's what happened. That's all for today.",
    }
    mock_client = MagicMock()
    mock_client.chat.completions.create.return_value = _fake_chat_completion(payload)
    summarizer = OpenRouterSummarizer(api_key="unused", client=mock_client)

    summarizer.summarize([_make_article("First")], digest_date=date(2026, 9, 6))

    schema = mock_client.chat.completions.create.call_args.kwargs["response_format"]["json_schema"][
        "schema"
    ]
    assert _find_format_with_length_constraints(schema) == []
    url_schema = schema["$defs"]["ScriptSegment"]["properties"]["source_article_url"]
    assert url_schema["type"] == "string"
    assert url_schema["format"] == "uri"
    assert "minLength" not in url_schema
    assert "maxLength" not in url_schema


def test_summarize_records_stats_and_fact_checks_segments() -> None:
    script_payload = {
        "digest_date": "2026-09-06",
        "intro": "Good morning.",
        "segments": [
            {
                "source_article_url": "https://example.com/a",
                "headline": "First up",
                "narration": "Here's what happened.",
                "summary_short": "Something happened.",
            }
        ],
        "outro": "That's all for today.",
        "full_text": "Good morning. Here's what happened. That's all for today.",
    }
    fact_check_payload = {
        "results": [
            {
                "segment_index": 0,
                "fact_check": {
                    "verdict": "belegt",
                    "confidence": 92,
                    "summary": "Die Kernaussage ist durch die Quelle gedeckt.",
                    "checked_claims": ["Etwas ist passiert."],
                    "caveats": [],
                },
            }
        ]
    }
    mock_client = MagicMock()
    mock_client.chat.completions.create.side_effect = [
        _fake_chat_completion(
            script_payload,
            model="google/gemma-4-31b-it:free",
            prompt_tokens=1000,
            completion_tokens=300,
        ),
        _fake_chat_completion(
            fact_check_payload,
            model="google/gemma-4-26b-a4b-it:free",
            prompt_tokens=400,
            completion_tokens=100,
        ),
    ]
    summarizer = OpenRouterSummarizer(api_key="unused", client=mock_client)
    articles = [_make_article("First")]

    script = summarizer.summarize(articles, digest_date=date(2026, 9, 6))
    summarizer.fact_check(script, articles)

    assert summarizer.last_stats is not None
    assert summarizer.last_stats.model == "google/gemma-4-31b-it:free"
    assert summarizer.last_stats.prompt_tokens == 1000
    assert summarizer.last_stats.completion_tokens == 300
    assert summarizer.last_stats.total_tokens == 1300
    assert summarizer.last_stats.fact_check_model == "google/gemma-4-26b-a4b-it:free"
    assert summarizer.last_stats.fact_check_tokens == 500
    assert script.segments[0].fact_check is not None
    assert script.segments[0].fact_check.verdict == "belegt"
    assert script.segments[0].fact_check.confidence == 92
