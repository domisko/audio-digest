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


def _fake_chat_completion(payload: dict) -> SimpleNamespace:
    message = SimpleNamespace(content=json.dumps(payload))
    choice = SimpleNamespace(message=message)
    return SimpleNamespace(choices=[choice])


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
