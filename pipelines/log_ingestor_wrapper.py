import json
import os
import shutil
import threading
from datetime import date, datetime
from pathlib import Path
from typing import Callable
from uuid import UUID

from infrastructure.logging import log
from infrastructure.scrubber import scrub_text
from pipelines.ingestor_pipeline import process_telemetry
from runtime import (
    DATA_DIR as LOG_DIR,
    DB_DIR,
    LOG_LINES_PER_CHUNK as LINES_PER_CHUNK,
)

# Core Paths
STATE_FILE = DB_DIR / "ingestion_state.json"
BACKUP_DIR = STATE_FILE.parent / "backups"


def backup_database() -> Path:
    """Creates a snapshot containing only Chroma's persisted database data."""
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    backup_path = BACKUP_DIR / f"db_{datetime.now().strftime('%Y%m%d_%H%M%S_%f')}"
    backup_path.mkdir()

    database_path = STATE_FILE.parent / "chroma.sqlite3"
    if database_path.exists():
        shutil.copy2(database_path, backup_path / database_path.name)

    for entry in STATE_FILE.parent.iterdir():
        if not entry.is_dir():
            continue
        try:
            UUID(entry.name)
        except ValueError:
            continue
        shutil.copytree(entry, backup_path / entry.name)

    log(f"[Wrapper] Database backup created at {backup_path}", "success")
    return backup_path


def load_state() -> dict:
    """Loads the ingestion tracker state."""
    if STATE_FILE.exists():
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    return {}


def save_state(state: dict):
    """Saves the ingestion tracker state to disk."""
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    with open(STATE_FILE, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=4)


def get_log_files_status() -> list[dict]:
    """Scans LOG_DIR and returns per-day ingestion progress for UI display."""
    if not LOG_DIR.exists():
        return []

    state = load_state()
    today_str = date.today().strftime("%Y-%m-%d")
    results: list[dict] = []

    for date_folder in sorted(LOG_DIR.iterdir(), reverse=True):
        if not date_folder.is_dir():
            continue
        log_path = date_folder / "activity.log"
        if not log_path.exists():
            continue
        date_str = date_folder.name
        log_key = f"{date_str}/activity.log"
        try:
            with open(log_path, "r", encoding="utf-8", errors="ignore") as f:
                total_lines = sum(1 for _ in f)
        except OSError:
            total_lines = 0

        processed_lines = int(state.get(log_key, 0) or 0)
        remaining_lines = max(0, total_lines - processed_lines)
        if total_lines == 0 or remaining_lines == 0:
            status = "completed"
        elif processed_lines > 0:
            status = "partial"
        else:
            status = "pending"

        results.append({
            "date": date_str,
            "log_key": log_key,
            "total_lines": total_lines,
            "processed_lines": min(processed_lines, total_lines),
            "remaining_lines": remaining_lines,
            "is_today": date_str == today_str,
            "status": status,
        })

    return results


def process_log_file(
    date_str: str,
    *,
    model: str | None = None,
    backend: str | None = None,
    thinking_level: str | None = None,
    lines_per_chunk: int | None = None,
    cancel_event: threading.Event | None = None,
    progress_callback: Callable[[dict], None] | None = None,
) -> dict:
    """
    Reads a specific day's activity.log, chunks it, scrubs it,
    and feeds it to the Ingestor pipeline.
    """
    def _emit_log(msg: str, level: str = "info", **extra) -> None:
        log(msg, level)
        if progress_callback:
            try:
                progress_callback({"message": msg, "level": level, **extra})
            except Exception:
                pass

    chunk_size = int(lines_per_chunk) if lines_per_chunk and int(lines_per_chunk) > 0 else LINES_PER_CHUNK
    log_path = LOG_DIR / date_str / "activity.log"
    if not log_path.exists():
        _emit_log(f"[Wrapper] Log file not found: {log_path}", "error")
        return {"status": "error", "chunks_processed": 0, "added": 0, "deleted": 0, "cost_usd": 0.0}

    with open(log_path, "r", encoding="utf-8", errors="ignore") as f:
        total_lines = sum(1 for _ in f)

    state = load_state()
    log_key = f"{date_str}/activity.log"

    start_line = state.get(log_key, 0)
    if start_line >= total_lines:
        _emit_log(f"[Wrapper] Skipping already processed log: {log_key}", "info")
        return {"status": "skipped", "chunks_processed": 0, "added": 0, "deleted": 0, "cost_usd": 0.0}

    try:
        backup_database()
        _emit_log(f"[Wrapper] Database backup created before {log_key}.", "success")
    except Exception as e:
        _emit_log(f"[Wrapper] Failed to back up database before {log_path}: {e}", "error")
        return {"status": "error", "chunks_processed": 0, "added": 0, "deleted": 0, "cost_usd": 0.0}

    _emit_log(
        f"[Wrapper] Starting ingestion for {log_key} at line {start_line} of {total_lines} (chunk={chunk_size})",
        "info",
        current_file=log_key,
        current_line=start_line,
        total_lines=total_lines,
    )

    chunks_processed = 0
    total_added = 0
    total_deleted = 0
    total_cost = 0.0

    try:
        with open(log_path, "r", encoding="utf-8", errors="ignore") as f:
            for _ in range(start_line):
                next(f, None)

            chunk = []
            current_line = start_line

            for line in f:
                if cancel_event and cancel_event.is_set():
                    _emit_log(f"[Wrapper] Ingestion cancelled during {log_key}.", "warning")
                    return {
                        "status": "cancelled",
                        "chunks_processed": chunks_processed,
                        "added": total_added,
                        "deleted": total_deleted,
                        "cost_usd": round(total_cost, 6),
                    }

                chunk.append(line)
                current_line += 1

                if len(chunk) >= chunk_size:
                    stats = process_chunk(
                        chunk,
                        current_line,
                        total_lines,
                        log_key,
                        state,
                        model=model,
                        backend=backend,
                        thinking_level=thinking_level,
                        cancel_event=cancel_event,
                        progress_callback=progress_callback,
                    )
                    if stats.get("cancelled"):
                        return {
                            "status": "cancelled",
                            "chunks_processed": chunks_processed,
                            "added": total_added,
                            "deleted": total_deleted,
                            "cost_usd": round(total_cost + stats.get("cost_usd", 0.0), 6),
                        }
                    chunks_processed += 1
                    total_added += int(stats.get("added", 0))
                    total_deleted += int(stats.get("deleted", 0))
                    total_cost += float(stats.get("cost_usd", 0.0))
                    chunk = []

            if chunk:
                if cancel_event and cancel_event.is_set():
                    _emit_log(f"[Wrapper] Ingestion cancelled before final chunk of {log_key}.", "warning")
                    return {
                        "status": "cancelled",
                        "chunks_processed": chunks_processed,
                        "added": total_added,
                        "deleted": total_deleted,
                        "cost_usd": round(total_cost, 6),
                    }
                stats = process_chunk(
                    chunk,
                    current_line,
                    total_lines,
                    log_key,
                    state,
                    model=model,
                    backend=backend,
                    thinking_level=thinking_level,
                    cancel_event=cancel_event,
                    progress_callback=progress_callback,
                )
                if not stats.get("cancelled"):
                    chunks_processed += 1
                    total_added += int(stats.get("added", 0))
                    total_deleted += int(stats.get("deleted", 0))
                    total_cost += float(stats.get("cost_usd", 0.0))

    except Exception as e:
        _emit_log(f"[Wrapper] Failed while processing {log_path}: {e}", "error")
        return {
            "status": "error",
            "error": str(e),
            "chunks_processed": chunks_processed,
            "added": total_added,
            "deleted": total_deleted,
            "cost_usd": round(total_cost, 6),
        }

    return {
        "status": "completed",
        "chunks_processed": chunks_processed,
        "added": total_added,
        "deleted": total_deleted,
        "cost_usd": round(total_cost, 6),
    }


def process_chunk(
    chunk: list,
    current_line: int,
    total_lines: int,
    log_key: str,
    state: dict,
    *,
    model: str | None = None,
    backend: str | None = None,
    thinking_level: str | None = None,
    cancel_event: threading.Event | None = None,
    progress_callback: Callable[[dict], None] | None = None,
) -> dict:
    """Scrubs and processes a single text chunk, then saves state."""
    raw_text = "".join(chunk)
    scrubbed_text = scrub_text(raw_text)

    msg = f"[Wrapper] Processing lines {current_line - len(chunk)} to {current_line} of {total_lines} ({log_key})..."
    log(f"\n{msg}", "info")
    if progress_callback:
        try:
            progress_callback({
                "message": msg,
                "level": "info",
                "current_file": log_key,
                "current_line": current_line,
                "total_lines": total_lines,
            })
        except Exception:
            pass

    def _pipe_cb(m: str, lvl: str) -> None:
        if progress_callback:
            try:
                progress_callback({"message": m, "level": lvl})
            except Exception:
                pass

    stats = process_telemetry(
        scrubbed_text,
        model=model,
        backend=backend,
        thinking_level=thinking_level,
        cancel_event=cancel_event,
        progress_callback=_pipe_cb,
    )

    if stats.get("cancelled"):
        return stats

    state[log_key] = current_line
    save_state(state)
    done_msg = f"[Wrapper] State saved. {log_key} completed up to line {current_line}/{total_lines}."
    log(done_msg, "success")
    if progress_callback:
        try:
            progress_callback({
                "message": done_msg,
                "level": "success",
                "current_file": log_key,
                "current_line": current_line,
                "total_lines": total_lines,
                "chunk_stats": stats,
            })
        except Exception:
            pass
    return stats


def ingest_all_unprocessed_logs(
    *,
    include_today: bool = False,
    model: str | None = None,
    backend: str | None = None,
    thinking_level: str | None = None,
    lines_per_chunk: int | None = None,
    cancel_event: threading.Event | None = None,
    progress_callback: Callable[[dict], None] | None = None,
) -> dict:
    """Iterates through the moniter_data directory to process all unprocessed dates."""
    if not LOG_DIR.exists():
        msg = f"[Wrapper] Log directory does not exist: {LOG_DIR}"
        log(msg, "error")
        if progress_callback:
            progress_callback({"message": msg, "level": "error"})
        return {"status": "error", "chunks_processed": 0, "added": 0, "deleted": 0, "cost_usd": 0.0}

    today_str = date.today().strftime("%Y-%m-%d")
    start_msg = (
        f"[Wrapper] Starting ingestion for all unprocessed logs"
        f"{' (including today)' if include_today else f' (skipping today {today_str})'}."
    )
    log(start_msg, "info")
    if progress_callback:
        progress_callback({"message": start_msg, "level": "info"})

    total_chunks = 0
    total_added = 0
    total_deleted = 0
    total_cost = 0.0

    for date_folder in sorted(LOG_DIR.iterdir()):
        if cancel_event and cancel_event.is_set():
            return {
                "status": "cancelled",
                "chunks_processed": total_chunks,
                "added": total_added,
                "deleted": total_deleted,
                "cost_usd": round(total_cost, 6),
            }
        if date_folder.is_dir():
            log(f"[Wrapper] Found log folder: {date_folder.name}", "debug")
            date_str = date_folder.name
            if not include_today and date_str == today_str:
                continue
            res = process_log_file(
                date_str,
                model=model,
                backend=backend,
                thinking_level=thinking_level,
                lines_per_chunk=lines_per_chunk,
                cancel_event=cancel_event,
                progress_callback=progress_callback,
            )
            total_chunks += int(res.get("chunks_processed", 0))
            total_added += int(res.get("added", 0))
            total_deleted += int(res.get("deleted", 0))
            total_cost += float(res.get("cost_usd", 0.0))
            if res.get("status") == "cancelled":
                return {
                    "status": "cancelled",
                    "chunks_processed": total_chunks,
                    "added": total_added,
                    "deleted": total_deleted,
                    "cost_usd": round(total_cost, 6),
                }

    return {
        "status": "completed",
        "chunks_processed": total_chunks,
        "added": total_added,
        "deleted": total_deleted,
        "cost_usd": round(total_cost, 6),
    }


if __name__ == "__main__":
    ingest_all_unprocessed_logs()
