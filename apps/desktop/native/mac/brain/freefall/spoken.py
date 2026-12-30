"""Everyday spoken requests to open an app, a browser tab or a site, for Mates (MATES_EMBEDDED).

"Can you open a Google Chrome tab?", "open a new tab in Chrome", "go to youtube.com in Safari": exact forms only.
Anything longer ("open Chrome and look for flights") is no match and goes to the model."""

from __future__ import annotations

import re

from .open_links import instant_link
from .open_sites import site_for

# What `open` calls the browser that links open in (Executor.defaultBrowser).
DEFAULT = "default browser"
NEW_TAB, NEW_WINDOW = ("press cmd+t",), ("press cmd+n",)

_LEAD = re.compile(
    r"^(?:(?:hey|hi|ok|okay|so|now|um+|uh+|well|just|please|wingmate|mates?|(?:can|could|would|will) you|i want you to|"
    r"i want to|i need you to|i(?:'d| would) like(?: you)? to|let's|go ahead and)[\s,.]+)+",
    re.I,
)
_TAIL = re.compile(r"(?:[\s,]+(?:please|for me|right now|real quick|quickly|thanks|thank you))+$", re.I)
_ASKS = re.compile(r"^(?:open(?:\s+up)?|launch|bring\s+up|pull\s+up|switch\s+to|go\s+to|visit|show\s+me|take\s+me\s+to|new|make|create)\b", re.I)
_OPENS = re.compile(r"^(?:open\s+up|launch|bring\s+up|pull\s+up)\b", re.I)

_NAMES = {
    r"(?:google\s+)?chrome": "Google Chrome",
    r"safari": "Safari",
    r"(?:mozilla\s+)?firefox": "Firefox",
    r"(?:microsoft\s+)?edge": "Microsoft Edge",
    r"brave": "Brave Browser",
    r"arc": "Arc",
    r"opera": "Opera",
    r"vivaldi": "Vivaldi",
    r"(?:(?:web|internet|default)\s+)?browser": DEFAULT,
}
_B = "(?P<b>" + "|".join(_NAMES) + r")(?:\s+(?:browser|app|application))?"
_OPEN = r"(?:open(?:\s+up)?|launch|start|bring\s+up|pull\s+up|make|create|show\s+me|switch\s+to|go\s+to)"
_A = r"(?:(?:a|an|the|my|one|another)\s+)?"
_NEW = r"(?:(?:new|fresh|blank|empty|another)\s+)?"
_IN = r"(?:in|on|with|using|inside)\s+(?:(?:a|the|my)\s+)?"


def _rx(body: str) -> re.Pattern:
    return re.compile(f"^(?:{body})$", re.I)


_TAB = [_rx(rf"(?:{_OPEN}\s+)?{_A}{_NEW}{_B}\s+(?P<k>tab|window)"), _rx(rf"(?:{_OPEN}\s+)?{_A}{_NEW}(?P<k>tab|window)\s+{_IN}{_B}")]
_ANY_TAB = _rx(rf"(?:open(?:\s+up)?|make|create)\s+{_A}{_NEW}tab|(?:a\s+)?new\s+tab")
_APP = _rx(rf"(?:open(?:\s+up)?|launch|start|bring\s+up|pull\s+up|switch\s+to|go\s+to|show\s+me)\s+{_A}{_B}")
_GO = r"(?:open(?:\s+up)?|go\s+to|visit|show\s+me|take\s+me\s+to|pull\s+up|bring\s+up)"
_SITE = _rx(rf"(?P<v>{_GO})\s+(?P<s>\S+(?:\s+\S+){{0,2}}?)(?P<w>\s+(?:web\s*site|site|web\s*page|page))?(?P<n>\s+in\s+a\s+new\s+tab)?(?:\s+{_IN}{_NEW}{_B}(?:\s+tab)?)?")


def tidy(text: str) -> str:
    """The request without "can you", "please" and the like, when it asks to open or show something; else unchanged."""
    s = _LEAD.sub("", text.strip().replace("\u2019", "'"))
    s = _TAIL.sub("", s.rstrip(" .!?")).rstrip(" ,.!?")
    if not _ASKS.match(s):
        return text
    return _OPENS.sub("open", s)


def _named(said: str) -> str:
    return next(name for rx, name in _NAMES.items() if re.fullmatch(rx, " ".join(said.split()), re.I))


def _link(name: str, sure: bool) -> str | None:
    name = re.sub(r"\s+dot\s+", ".", re.sub(r"^(?:the|my)\s+", "", name, flags=re.I), flags=re.I)
    if re.search(r"\s", name) is None and (link := instant_link(name)) and link.startswith("https://"):
        return link
    return site_for(name) if sure else None


def browser(text: str, browser_in_front: bool) -> tuple[str, tuple[str, ...]] | None:
    """(what to open, the lines after it), None when `text` is nothing of the kind. An empty name: a new tab right here."""
    s = " ".join(text.split()).rstrip(" .!?")
    if '"' in s:
        return None
    for rx in _TAB:
        if m := rx.match(s):
            return _named(m["b"]), NEW_TAB if m["k"].lower() == "tab" else NEW_WINDOW
    if _ANY_TAB.match(s):
        return ("", ()) if browser_in_front else (DEFAULT, NEW_TAB)
    if m := _APP.match(s):
        return _named(m["b"]), ()
    if m := _SITE.match(s):
        # "open github" may be an app: only where a site is meant is it one at once.
        sure = bool(m["w"] or m["n"] or m["b"]) or not m["v"].lower().startswith("open")
        if link := _link(m["s"], sure):
            named = _named(m["b"]) if m["b"] else DEFAULT
            return (link, ()) if named == DEFAULT else (named, (f'open "{link}"',))
    return None
