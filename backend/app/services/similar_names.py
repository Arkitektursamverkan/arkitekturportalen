"""Is there already an object by (nearly) this name?

Asked before an object is added or proposed, so that the same application
does not end up in the list twice under two spellings. The answer is advice
to the person typing — never a refusal: two different things may well have
similar names.
"""
from __future__ import annotations

import re
from difflib import SequenceMatcher

#: At or above this, two names count as similar.
THRESHOLD = 0.8
#: A name contained in the other counts as similar from this length on.
_MIN_CONTAINED = 4


def normalise(name: str) -> str:
    """Lower case, without punctuation and extra spaces."""
    return " ".join(re.sub(r"[^\w]+", " ", name.casefold(), flags=re.UNICODE).split())


def similarity(a: str, b: str) -> float:
    """0–1: how alike two names are. 1 = the same once normalised."""
    x, y = normalise(a), normalise(b)
    if not x or not y:
        return 0.0
    if x == y:
        return 1.0
    short, long = sorted((x, y), key=len)
    # "Agresso" inside "Unit4 Agresso": the same thing under a longer name.
    if len(short) >= _MIN_CONTAINED and re.search(rf"(^| ){re.escape(short)}( |$)", long):
        return 0.9
    if x.replace(" ", "") == y.replace(" ", ""):
        return 0.95
    return SequenceMatcher(None, x, y).ratio()


def similar(name: str, candidates: list[tuple[str, str]], limit: int = 8) -> list[tuple[str, str, float]]:
    """The candidates (key, name) whose names are similar, most alike first."""
    scored = [(key, other, similarity(name, other)) for key, other in candidates]
    hits = [h for h in scored if h[2] >= THRESHOLD]
    hits.sort(key=lambda h: (-h[2], h[1].casefold()))
    return hits[:limit]
