"""How Mates asks (MATES_EMBEDDED): only before a real risk, and in the person's words.

A line whose target has no name, or whose focused field is unknown, is no reason to ask. The risk
question decides, told what is known. Names that say send, delete, pay or sign in, shortcuts that send,
delete or close, terminals and chat apps keep their own rules in the gate."""

import os
import re

from .system_items import EFFECTS

PLAIN = os.environ.get("MATES_EMBEDDED") == "1"

# Return, or a typed line break, sends here.
MESSAGE_APPS = re.compile(
    r"whatsapp|messages|imessage|mobilesms|ichat|slack|telegram|signal|discord|teams|messenger|wechat|skype", re.IGNORECASE
)
MESSAGE_FIELD = re.compile(r"\b(messages?|reply|repl(?:y|ies)|comments?|post|chat|tweet)\b", re.IGNORECASE)
# Return runs a line here.
SHELL_APPS = re.compile(r"\b(terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper|tabby|rio)\b", re.IGNORECASE)
# Named like a send, but they only open something.
OPENS_ONLY = re.compile(r"\W*(format|forward|reply|reply all)\W*", re.IGNORECASE)

# The request asks to quit or close something, in the languages people use most.
CLOSES = re.compile(
    r"\b(quit\w*|clos\w+|exit\w*|shut\w*|re-?start\w*|re-?launch\w*|kill\w*|get rid|(?:cmd|command)[ +-]*[qw]"
    r"|cierr\w*|cerrar\w*|salir|ferme\w*|quitte\w*|schlie\w*|beend\w*|chiud\w*|esci|fech\w*|encerr\w*|sluit\w*|stop\s+the\s+app"
    r"|band\s+kar\w*)\b|\u092c\u0902\u0926|\u5173|\u95dc|\u9589|\u7d42\u4e86|\ub2eb|\uc885\ub8cc|\u0437\u0430\u043a\u0440",
    re.IGNORECASE,
)
NOT_ASKED_TO_CLOSE = (
    "refused: the user did not ask to quit or close anything. Leave every app and window open. "
    'If the app you need is not in front, write open "Name"'
)
# Shortcuts that only make or show something: no risk question for them.
HARMLESS_KEYS = frozenset(
    frozenset(k.split("+")) for k in ("cmd+n", "cmd+`", "cmd+shift+[", "cmd+shift+]", "cmd+down", "cmd+up", *(f"cmd+{n}" for n in range(1, 10)))
)
_SITE = re.compile(r"https?://[\w.-]+(?::\d+)?/?", re.IGNORECASE | re.ASCII)


def harmless(verb: str, args: dict, held) -> bool:
    """Opening an app, a folder or the front page of a site, or a shortcut that only makes or shows something."""
    if held:
        return False
    if verb == "open":
        text = str(args.get("text", "")).strip()
        return bool(_SITE.fullmatch(text)) or not re.match(r"[a-zA-Z][a-zA-Z0-9+.-]*:", text)
    return verb == "press" and frozenset(args.get("keys", ())) in HARMLESS_KEYS


# Where the next words appear: nothing on the Mac changes.
POINTS = frozenset({"point_at", "el_point"})
# Lines that do nothing to the Mac: they talk, look, or keep the job's own notes.
TALK_VERBS = POINTS | frozenset({"say", "answer", "el_answer", "note", "task", "done", "wait", "look", "inspect", "lesson"})
_OPENING = (
    r"^\W*(?:(?:hey|hi|hello|ok|okay|so|now|then|just|please|pls|wingmate|mates|go ahead and|let'?s"
    r"|(?:can|could|would|will) you|i (?:want|need) (?:you )?to|i'?d like (?:you )?to)\b\W*)*"
)
_ACTS = re.compile(
    _OPENING + r"(?:press|click|tap|open|select|delete|remove|close|quit|skip|play|pause|download|install|uninstall|send|submit|type"
    r"|write|enter|fill|turn|enable|disable|toggle|buy|order|add|run|launch|start|stop|save|copy|paste|accept|dismiss|change|set|use"
    r"|create|make|move|drag|scroll|go to|go back|search|switch|text|email|e-mail|message|call|reply|post|book|rename|minimi[sz]e"
    r"|maximi[sz]e|resize|mute|unmute|draw|circle|erase|clear|put|bring|reload|refresh|log|sign|edit|restart|update)\b",
    re.IGNORECASE,
)
_ACTS_HINDI = re.compile(r"\b(?:khol(?:o|na|iye|\s+do)|band\s+kar\w*|chala(?:o|na|\s+do)|bhej(?:o|na|\s+do)|likh(?:o|na|\s+do))\b", re.IGNORECASE)
# Words that claim something was done.
_CLAIMS = re.compile(
    r"^\W*(?:(?:ok|okay|sure|alright|all right|great|yes)\b\W*)*(?:done\b|all (?:set|done)\b|(?:i(?:['\u2019]ve| have)?\s+)?(?:just\s+|now\s+)?"
    r"(?:opened|closed|clicked|pressed|typed|sent|deleted|removed|created|saved|added|moved|turned|played|paused|started|launched"
    r"|searched|switched|copied|pasted|downloaded|installed|submitted|wrote|written|renamed|drew|drawn)\b)",
    re.IGNORECASE,
)
_CHAT = re.compile(r"^\W*(?:hey|hi|hello|thanks|thank you|good (?:morning|afternoon|evening|night)|(?:can|could|do) you (?:hear|see|help|understand|speak))\b", re.IGNORECASE)


def acts(task: str) -> bool:
    """The task clearly asks for something to be done on the Mac."""
    return bool(_ACTS.search(task) or _ACTS_HINDI.search(task))


def chats(task: str) -> bool:
    """A greeting or a question to the assistant itself, with nothing to do on the Mac."""
    return bool(_CHAT.search(task)) and not acts(task)


def claims(words: str) -> bool:
    return bool(_CLAIMS.search(words))


def asks_them(words: str) -> bool:
    """The words end as a question to the person."""
    return bool(re.search(r"[?\uff1f\u061f]\W*$", words))


_TO = re.compile(r"\b(?:to|for|tell|message|text|email|ask|remind)\s+((?!I\b)(?:[A-Z][\w'\u2019-]*)(?:\s+[A-Z][\w'\u2019-]+)?)")
_MAIL = re.compile(r"\be-?mail\b|\bmail\b|outlook|superhuman|thunderbird|spark", re.IGNORECASE)
_KINDS = (
    ("pay", re.compile(r"\b(pay|payment|buy|purchase|order|checkout|check out|donate|subscribe|charged?)\b", re.IGNORECASE)),
    ("delete", re.compile(r"\b(deletes?|remove|erase|trash|empty|wipe|discard|uninstall)\b", re.IGNORECASE)),
    ("send", re.compile(r"\b(sends?|submit|reply|post|publish|tweet|forward)\b", re.IGNORECASE)),
)


# How the gate words what a system item does (system_items.EFFECTS), and the question for it.
_SYSTEM = tuple((words, ask) for (_, words), ask in zip(EFFECTS.items(), (
    "Log out of this Mac?", "Lock this Mac?", "Put this Mac to sleep?", "Restart this Mac?", "Shut down this Mac?", "Force quit the app?"
)))


def place(pattern: re.Pattern, places) -> bool:
    return any(isinstance(p, str) and pattern.search(p.replace(".", " ")) for p in places)


def _short(text: object, n: int = 60) -> str:
    one = " ".join(str(text or "").split())
    return one if len(one) <= n else one[: n - 1].rstrip() + "\u2026"


def _kind(text: str) -> str:
    return next((k for k, words in _KINDS if words.search(text)), "")


def question(verb: str, args: dict, reason: str, name: str, dialog: str, app: str, request: str, said: str) -> str:
    """What the person is asked: what is about to happen, never the line itself.

    `name`: what the line lands on, "" when unknown. `request`: their own words. `said`: what was just told them."""
    name, app, request = _short(name), _short(app, 30), " ".join((request or "").split())
    where = f" in {app}" if app else ""
    combo = reason.removeprefix("always asks: ")
    if "credentials" in reason:
        if verb in ("type", "el_type"):
            return f"Type this into the password field{where}?" if "password" in reason else f"Fill in {name or 'the sign-in'}{where}?"
        return f"Sign in{where.replace(' in ', ' to ', 1)}?"
    if "signature" in reason:
        return f"Sign this{where}?"
    if "system permission prompt" in reason:
        return f"Answer the permission question with {name}?" if name else "Answer the permission question?"
    for words, ask in _SYSTEM:
        if reason.startswith("always asks") and combo.endswith(words):
            return ask
    if reason.startswith("quits or closes") or "closes" in reason.split(":")[0]:
        return f"Quit {app or 'this app'}?" if "q" in reason.split(":")[-1].strip().split("+") else f"Close this window{where}?"
    asked = dialog.strip().split("?")[0].strip() if "?" in dialog else ""
    if asked and len(asked) <= 90 and not name.lower().startswith(("cancel", "no")):
        return asked + "?"
    if verb != "click" and SHELL_APPS.search(app):
        return f"Run this command{where}?"
    # What it lands on says most, then the reason, then what they asked for.
    kind = _kind(name) or _kind(reason.split("(")[0]) or ("send" if "may send" in reason or "sends" in reason else "")
    if not kind and verb in ("press", "hold", "type", "el_type") and MESSAGE_APPS.search(app):
        kind = "send"
    if not kind:
        kind = _kind(request)
    if kind == "send":
        if to := _TO.search(request):
            return f"Send this {'email' if _MAIL.search(f'{app} {request}') else 'message'} to {to.group(1)}?"
        if re.search(r"\b(submit|post|publish|tweet)\b", name, re.IGNORECASE):
            return f"{name}{where}?"
        what = "email" if _MAIL.search(f"{app} {request}") else "message"
        return f"Send this {what}{' again' if 'sends again' in reason else ''}{where}?"
    if kind == "delete":
        return f"{name}{where}?" if len(name.split()) > 1 else f"Delete this{where}?"
    if kind == "pay":
        return f"{name}{where}?" if name else f"Pay now{where}?"
    if name:
        return f"Press \u201c{name}\u201d{where}?"
    if said := _short(said, 90).rstrip(" ."):
        return f"{said}. Go ahead?"
    return f"Go on with \u201c{_short(request, 70)}\u201d{where}?" if request else f"Go on{where}?"
