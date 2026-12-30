"""What Mates gives the brain it starts: the owner token, then the key of the
AI, one line each on stdin. Not in the environment: any program of the same
person can read the one a program was started with (`ps eww`)."""

from __future__ import annotations

import os
from collections.abc import Callable

LONGEST = 65_536


def take_secrets(read: Callable[[int], bytes]) -> bool:
    """Puts both where the brain looks for them. False: they did not come.
    A byte at a time, so what follows is left for exit_with_app."""
    lines: list[bytes] = []
    line = b""
    while len(lines) < 2:
        byte = read(1)
        if not byte or len(line) > LONGEST:
            return False
        if byte == b"\n":
            lines.append(line)
            line = b""
        else:
            line += byte
    owner, key = (part.decode() for part in lines)
    if len(owner) < 32:
        return False
    os.environ["FREEFALL_OWNER_TOKEN"] = owner
    os.environ["OPENAI_COMPATIBLE_API_KEY"] = key
    return True
