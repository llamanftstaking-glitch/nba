"""Forbidden product vocabulary (CLAUDE.md, RESEARCH-CONSTITUTION RULE 07): one list for every place that checks
published text. Research summaries, scanner reasons, JARVIS briefings and knowledge records all use this.

Whole words only: "block", "clock" and "unlock" are not "lock". The check does not understand negation ("nothing is
guaranteed" matches), so text that passes through it avoids the words altogether.
"""
from __future__ import annotations

import re

FORBIDDEN_WORDS = ("lock", "locks", "locked", "guaranteed", "free money", "risk-free", "risk free", "cannot lose",
                   "can't lose", "sure thing")
FORBIDDEN_RE = re.compile(r"(?<![\w-])(" + "|".join(re.escape(w) for w in FORBIDDEN_WORDS) + r")(?![\w-])", re.I)


def forbidden_in(text: str | None) -> str | None:
    """The first forbidden word or phrase in `text` (lower case), or None."""
    m = FORBIDDEN_RE.search(text or "")
    return m.group(1).lower() if m else None
