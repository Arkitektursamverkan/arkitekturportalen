"""A reviewed survey response's free-text answers as a note on the object.

A text question can be marked "save as note" (as_note). When the response is
reviewed, those answers become one shared note on the object the response is
about, so what the respondent wrote is found where the object is read — not
only in the survey.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def note_answers(questions: list[dict[str, Any]], answers: dict[str, Any] | None) -> list[tuple[str, str]]:
    """(question label, answer) for each answered text question marked as note."""
    answers = answers or {}
    found = []
    for q in questions:
        text = _text(answers.get(str(q.get("id") or "")))
        if q.get("type") == "text" and q.get("as_note") and text:
            found.append((str(q.get("label") or ""), text))
    return found


def build_note(
    *,
    survey_title: str,
    questions: list[dict[str, Any]],
    answers: dict[str, Any] | None,
    node_name: str,
    respondent: str | None,
    submitted_at: datetime | None,
    existing_notes: list[str],
) -> str | None:
    """The note to add, or None when there is nothing (new) to save.

    An answer whose text already stands in a note on the object is left out,
    so reviewing does not repeat what someone has already written down.
    """
    new = [
        (label.replace("{{system_name}}", node_name), text)
        for label, text in note_answers(questions, answers)
        if not any(text in body for body in existing_notes)
    ]
    if not new:
        return None
    source = f"Ur enkäten »{survey_title}«"
    if respondent:
        source += f", svar från {respondent}"
    if submitted_at:
        source += f" {submitted_at.date().isoformat()}"
    return source + ".\n\n" + "\n\n".join(f"{label}: »{text}«" for label, text in new)
