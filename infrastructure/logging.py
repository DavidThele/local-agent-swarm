"""Shared terminal colors for diagnostic output."""

import re
import threading
import os
from pathlib import Path

COLORS = {
    "info": "\033[36m",       # Cyan: normal progress and informational messages
    "system": "\033[37m",     # White: system and workspace status
    "success": "\033[32m",    # Green: completed operations
    "warning": "\033[33m",    # Yellow: warnings and retry notices
    "error": "\033[31m",      # Red: failures and errors
    "data": "\033[34m",       # Blue: database records and command output summaries
    "debug": "\033[35m",      # Magenta: verbose model and cost diagnostics
    "reset": "\033[0m",
}

from runtime import LOGS_DIR

_LABEL_PATTERN = re.compile(r"(?P<leading>\s*)(?P<label>\[[^\]\n]+\])(?P<message>.*)", re.DOTALL)
_ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
DEBUG_LOG_PATH = LOGS_DIR / "debug_log.log"
_DEBUG_LOG_LOCK = threading.Lock()


def get_debug_log_offset() -> int:
    """Returns the current byte offset (EOF) of debug_log.log, or 0 if it does not exist."""
    with _DEBUG_LOG_LOCK:
        try:
            return DEBUG_LOG_PATH.stat().st_size if DEBUG_LOG_PATH.exists() else 0
        except OSError:
            return 0


def read_debug_log_chunk(
    start_offset: int,
    end_offset: int | None = None,
    *,
    strip_ansi: bool = True,
) -> str:
    """Reads a byte slice [start_offset, end_offset) from debug_log.log."""
    with _DEBUG_LOG_LOCK:
        if not DEBUG_LOG_PATH.exists():
            return ""
        try:
            file_size = DEBUG_LOG_PATH.stat().st_size
            start = max(0, min(int(start_offset), file_size))
            end = file_size if end_offset is None else max(start, min(int(end_offset), file_size))
            if end <= start:
                return ""
            with DEBUG_LOG_PATH.open("rb") as log_file:
                log_file.seek(start)
                raw = log_file.read(end - start)
        except OSError:
            return ""

    text = raw.decode("utf-8", errors="replace")
    if strip_ansi:
        text = _ANSI_ESCAPE_RE.sub("", text)
    return text.strip()


def log(message: object, color: str = "info") -> None:
    """Print a diagnostic message with only its source label colored."""
    color_code = COLORS[color]
    text = str(message)
    match = _LABEL_PATTERN.match(text)

    if match:
        label = match.group("label")
        colored_label = f"{color_code}{label[:-1]}: {color}]{COLORS['reset']}"
        output = f"{match.group('leading')}{colored_label}{match.group('message')}"
    else:
        output = f"{color_code}[Debug: {color}]{COLORS['reset']}{text}"

    with _DEBUG_LOG_LOCK:
        try:
            DEBUG_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
            with DEBUG_LOG_PATH.open("a", encoding="utf-8") as log_file:
                log_file.write(output + "\n")
        except OSError:
            pass

    print(output)
