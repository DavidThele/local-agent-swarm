import asyncio
import base64
import json
import os
import queue
import re
import subprocess
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

load_dotenv()

from command_executors import chrome_exec
from infrastructure import prompt_router, ui_bridge
from infrastructure.agent_loop import (
    AGENT_THINKING_TIMEOUT_SECONDS,
    MAX_ORCHESTRATOR_ITERATIONS,
    MAX_WORKER_ITERATIONS,
    run_agent,
)
from infrastructure.agent_types import (
    AGENT_MODEL_DEFAULTS,
    AGENT_THINKING_LEVEL_DEFAULTS,
    AgentType,
)
from infrastructure.concurrency import (
    cancel_agent_tree,
    cancel_all_agents,
    terminate_all_subprocesses,
    wait_for_active_agents,
)
from infrastructure.logging import get_debug_log_offset, log
from infrastructure.models import MODELS_CONFIG
from infrastructure.parser import parse_llm_output
from infrastructure.workspace import create_chat_instance, init_global_workspace
from pipelines.ingestor_pipeline import process_telemetry
from pipelines.log_ingestor_wrapper import (
    get_log_files_status,
    ingest_all_unprocessed_logs,
    process_log_file,
)
from pipelines.swarm_analyzer import ANALYZER_SUBAGENTS, analyze_session
from runtime import (
    ANALYZER_ORCHESTRATOR_MODEL,
    ANALYZER_SUBAGENT_MODEL,
    DATA_DIR,
    DB_DIR,
    DEFAULT_PROMPT_ROUTER_BACKEND,
    GLOBAL_ROOT,
    INGESTOR_MODEL,
    LOG_LINES_PER_CHUNK,
    REPO_ROOT,
    SHUTDOWN_TIMEOUT_SECONDS,
)

UI_DIST_DIR = REPO_ROOT / "swarm-widget-ui" / "dist"

app = FastAPI(title="Local Agent Swarm Bridge")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Server runtime state
_UI_SETTINGS_PATH: Path = GLOBAL_ROOT / "config" / "ui_settings.json"
_UI_SETTINGS_LOCK = threading.Lock()


def _load_ui_settings() -> dict[str, Any]:
    try:
        if _UI_SETTINGS_PATH.exists():
            data = json.loads(_UI_SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception as exc:
        log(f"[SwarmServer] Failed to load UI settings: {exc}", "debug")
    return {}


def _save_ui_settings(patch: dict[str, Any]) -> dict[str, Any]:
    with _UI_SETTINGS_LOCK:
        current = _load_ui_settings()
        for key, value in patch.items():
            if value is None:
                continue
            if isinstance(value, dict) and isinstance(current.get(key), dict):
                merged = dict(current[key])
                merged.update(value)
                current[key] = merged
            else:
                current[key] = value
        try:
            _UI_SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
            _UI_SETTINGS_PATH.write_text(json.dumps(current, indent=2), encoding="utf-8")
        except Exception as exc:
            log(f"[SwarmServer] Failed to save UI settings: {exc}", "warning")
        return current


_INITIAL_UI_SETTINGS = _load_ui_settings()
_saved_ws = _INITIAL_UI_SETTINGS.get("workspace_root")
if isinstance(_saved_ws, str) and _saved_ws.strip():
    _candidate_ws = Path(_saved_ws).expanduser().resolve()
    _ACTIVE_WORKSPACE: Path = _candidate_ws if _candidate_ws.is_dir() else Path.cwd().resolve()
else:
    _ACTIVE_WORKSPACE = Path.cwd().resolve()

if isinstance(_INITIAL_UI_SETTINGS.get("chrome_headless"), bool):
    prompt_router.set_chrome_headless(_INITIAL_UI_SETTINGS["chrome_headless"])
    chrome_exec.set_headless(_INITIAL_UI_SETTINGS["chrome_headless"])

_ACTIVE_CHAT_ID: str = ""
_WS_CLIENTS: set[WebSocket] = set()
_WS_LOCK = asyncio.Lock()
_PIPELINE_THREADS: set[threading.Thread] = set()
_PIPELINE_LOCK = threading.Lock()


async def broadcast_event(message: dict[str, Any]) -> None:
    dead: list[WebSocket] = []
    async with _WS_LOCK:
        clients = list(_WS_CLIENTS)
    for ws in clients:
        try:
            await ws.send_json(message)
        except Exception:
            dead.append(ws)
    if dead:
        async with _WS_LOCK:
            for ws in dead:
                _WS_CLIENTS.discard(ws)


def shutdown_runtime(timeout: float = SHUTDOWN_TIMEOUT_SECONDS) -> None:
    """
    Cancels all active agents, terminates running child subprocess groups,
    joins active swarm threads, and tears down Playwright/browser routers.
    Safe to call multiple times.
    """
    deadline = time.monotonic() + max(0.5, timeout)

    cancelled = cancel_all_agents(reason="Application shutting down.")
    if cancelled:
        log(f"[SwarmServer] Cancelled {len(cancelled)} active agent(s) on shutdown.", "info")

    killed_procs = terminate_all_subprocesses(grace_seconds=1.5)
    if killed_procs:
        log(f"[SwarmServer] Terminated {killed_procs} active subprocess(es) on shutdown.", "info")

    with _PIPELINE_LOCK:
        pipeline_threads = list(_PIPELINE_THREADS)

    for thread in pipeline_threads:
        if thread is threading.current_thread():
            continue
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        if thread.is_alive():
            thread.join(timeout=remaining)

    remaining = max(0.2, deadline - time.monotonic())
    wait_for_active_agents(timeout=remaining)

    try:
        prompt_router.shutdown(timeout=2.5)
    except Exception as exc:
        log(f"[SwarmServer] Prompt router shutdown warning: {exc}", "debug")

    try:
        chrome_exec.shutdown()
    except Exception as exc:
        log(f"[SwarmServer] Chrome executor shutdown warning: {exc}", "debug")


@app.on_event("startup")
async def on_startup() -> None:
    loop = asyncio.get_running_loop()
    ui_bridge.register_bridge(loop, broadcast_event)


@app.on_event("shutdown")
async def on_shutdown() -> None:
    async with _WS_LOCK:
        clients = list(_WS_CLIENTS)
        _WS_CLIENTS.clear()
    for ws in clients:
        try:
            await ws.close(code=1001)
        except Exception:
            pass
    ui_bridge.unregister_bridge()


# ============================================================================
# HELPERS: Session Discovery & Trace Parsing
# ============================================================================
def _check_chroma_status() -> str:
    try:
        db_dir = Path(os.environ.get("AGENTS_DB_DIR", str(DB_DIR))).expanduser()
        return "Connected" if db_dir.exists() else "Offline"
    except Exception:
        return "Offline"


def _format_relative_time(mtime: float) -> str:
    delta = max(0, int(time.time() - mtime))
    if delta < 60:
        return "Just now"
    if delta < 3600:
        return f"{delta // 60}m ago"
    if delta < 86400:
        return f"{delta // 3600}h ago"
    return datetime.fromtimestamp(mtime).strftime("%b %d")


def _map_agent_type_to_ui(raw_type: str) -> str:
    if raw_type in ("main_orchestrator", "quick_chat"):
        return "Main"
    if raw_type == "sub_orchestrator":
        return "Sub"
    return "Worker"


def _split_mark_done(raw_result: str) -> tuple[str, str]:
    """Splits a [STATUS_DONE] / <MarkDone> payload into (result_text, summary_text)."""
    text = str(raw_result or "").strip()
    text = re.sub(r"^\[STATUS_DONE\]\s*", "", text, flags=re.IGNORECASE)

    result_text = ""
    summary_text = ""

    # 1. XML tags (<Result>...</Result> and <Summary>...</Summary>)
    res_xml = re.search(r"<Result>([\s\S]*?)</Result>", text, flags=re.IGNORECASE)
    sum_xml = re.search(r"<Summary>([\s\S]*?)</Summary>", text, flags=re.IGNORECASE)
    if res_xml or sum_xml:
        result_text = res_xml.group(1).strip() if res_xml else ""
        summary_text = sum_xml.group(1).strip() if sum_xml else ""
    else:
        # 2. mark_done_exec.py plain format: "Result: ...\nSummary: ..."
        plain_match = re.match(
            r"^(?:Result:\s*)?([\s\S]*?)(?:\n\s*Summary:\s*([\s\S]*))?$",
            text,
            flags=re.IGNORECASE,
        )
        if plain_match and re.search(r"(?:^|\n)\s*Summary:\s*", text, flags=re.IGNORECASE):
            result_text = (plain_match.group(1) or "").strip()
            summary_text = (plain_match.group(2) or "").strip()
        else:
            result_text = re.sub(r"^Result:\s*", "", text, flags=re.IGNORECASE).strip()

    result_text = re.sub(r"</?(?:MarkDone|Result|Summary)\b[^>]*>", "", result_text, flags=re.IGNORECASE).strip()
    summary_text = re.sub(r"</?(?:MarkDone|Result|Summary)\b[^>]*>", "", summary_text, flags=re.IGNORECASE).strip()

    if summary_text.lower() in ("no summary provided.", "no summary provided"):
        summary_text = ""
    if result_text.lower() in ("no result provided.", "no result provided") and summary_text:
        result_text = summary_text
        summary_text = ""

    return result_text, summary_text


def _extract_clean_mark_done(raw_result: str) -> str:
    result_text, summary_text = _split_mark_done(raw_result)
    return result_text or summary_text


def _load_turns_manifest(chat_dir: Path) -> list[dict[str, Any]]:
    manifest = chat_dir / "turns.json"
    if not manifest.exists():
        return []
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_turns_manifest(chat_dir: Path, turns: list[dict[str, Any]]) -> None:
    chat_dir.mkdir(parents=True, exist_ok=True)
    manifest = chat_dir / "turns.json"
    manifest.write_text(json.dumps(turns, indent=2), encoding="utf-8")


def _build_turn_label(prompt: str, turn_index: int) -> str:
    cleaned = re.sub(r"\s+", " ", (prompt or "").strip())
    if not cleaned:
        return f"Turn {turn_index}"
    words = cleaned.split(" ")
    short = " ".join(words[:5])
    if len(short) > 34:
        short = short[:31].rstrip() + "..."
    elif len(words) > 5:
        short = short + "..."
    return f"{turn_index}. {short}"


def _find_chat_dir(chat_id: str) -> Path | None:
    global_candidate = GLOBAL_ROOT / "chats" / chat_id
    if global_candidate.exists():
        return global_candidate.resolve()
    local_candidate = _ACTIVE_WORKSPACE / ".agents" / "chats" / chat_id
    if local_candidate.exists():
        return local_candidate.resolve()
    return None


def _summarize_chat_dir(chat_dir: Path) -> dict[str, Any]:
    resolved = chat_dir.resolve()
    global_trace = resolved / "global_trace.json"
    overall_status = "Idle"
    total_cost = 0.0
    title = chat_dir.name.replace("_", " ").title()

    if global_trace.exists():
        try:
            data = json.loads(global_trace.read_text(encoding="utf-8"))
            raw_status = str(data.get("status", "")).lower()
            overall_status = "Success" if raw_status == "success" else "Failed" if raw_status == "failed" else "Idle"
            total_cost = float(data.get("total_cost_usd", 0.0))
        except Exception:
            pass

    # Infer workspace_root from .../<workspace>/.agents/chats/<chat_id>
    workspace_root = str(resolved.parent.parent.parent) if resolved.parent.name == "chats" else str(_ACTIVE_WORKSPACE)

    return {
        "chat_id": chat_dir.name,
        "title": title,
        "workspace_root": workspace_root,
        "overall_status": overall_status,
        "total_cost_usd": round(total_cost, 4),
        "timestamp": _format_relative_time(resolved.stat().st_mtime),
        "chroma_status": _check_chroma_status(),
        "connected_tools": ["Zsh", "FileIO", "ChromeCDP", "ChromaDB"],
    }


# ============================================================================
# REST ENDPOINTS
# ============================================================================
class WorkspaceUpdateReq(BaseModel):
    workspace_root: str


class UploadFileReq(BaseModel):
    filename: str
    content_base64: str


class DeploySwarmReq(BaseModel):
    prompt: str
    attachments: list[str] = []
    workspace_root: str | None = None
    chat_id: str | None = None
    orchestration_mode: str = "quick"  # "quick" | "half" | "full"
    thinking_levels: dict[str, str] | None = None
    agent_models: dict[str, str] | None = None
    router_backend: str | None = None  # "web" | "api"
    turn_id: str | None = None
    run_optimizer: bool = False


class HitlResolveReq(BaseModel):
    blocker_id: str
    agent_id: str
    action: str
    value: str = ""


class AnalyzeSwarmReq(BaseModel):
    chat_id: str = ""
    user_feedback: str = ""
    router_backend: str | None = None
    orchestrator_model: str | None = None
    orchestrator_thinking_level: str | None = None
    subagent_model: str | None = None
    subagent_thinking_level: str | None = None
    enabled_subagents: list[str] | None = None


class CancelAgentReq(BaseModel):
    agent_id: str
    reason: str = "Cancelled by user."


from infrastructure.workspace import IGNORED_DIRS as _IGNORED_DIRS


def _format_model_labels(model_id: str) -> tuple[str, str]:
    """Converts a model ID like 'gemini-4-hydrogen' into ('Gemini 4 Hydrogen', 'Hydrogen')."""
    cleaned = model_id.removesuffix("-preview")
    tokens = cleaned.split("-")
    pretty_tokens = []
    for tok in tokens:
        if tok.lower() == "gemini":
            pretty_tokens.append("Gemini")
        else:
            pretty_tokens.append(tok.capitalize())
    full_label = " ".join(pretty_tokens)
    short_tokens = [t for t in pretty_tokens if t != "Gemini"]
    if len(short_tokens) == 2 and short_tokens[0] == "4":
        short_label = short_tokens[1]  # Argon, Carbon, Hydrogen
    else:
        short_label = " ".join(short_tokens) or full_label
    return full_label, short_label


def _get_available_agent_models() -> list[dict[str, str]]:
    """Returns text/reasoning models from MODELS_CONFIG suitable for agent execution."""
    models: list[dict[str, str]] = []
    for info in MODELS_CONFIG.values():
        model_id = str(info.get("model_id", "")).strip()
        if not model_id:
            continue
        low = model_id.lower()
        if "image" in low or "transcribe" in low or "nano-banana" in low:
            continue
        label, short_label = _format_model_labels(model_id)
        models.append({
            "id": model_id,
            "label": label,
            "short_label": short_label,
        })
    return models


def _format_analyzer_payload(chat_id: str, analysis: dict[str, Any], duration_sec: float) -> dict[str, Any]:
    raw_subreports = analysis.get("subagent_reports") or {}
    formatted_subreports = []
    for name, rep in raw_subreports.items():
        if not isinstance(rep, dict):
            continue
        formatted_subreports.append({
            "agent": str(rep.get("agent") or name),
            "status": str(rep.get("status") or "completed"),
            "findings": str(rep.get("findings") or "").strip(),
            "proposals": str(rep.get("proposals") or "").strip(),
            "rationale": str(rep.get("rationale") or "").strip(),
            "cost_usd": round(float(rep.get("cost_usd", 0.0) or 0.0), 6),
            "model": str(rep.get("model") or ""),
        })
    return {
        "chat_id": chat_id,
        "efficiency_score": analysis.get("efficiency_score") or "N/A",
        "bottlenecks": analysis.get("bottlenecks") or "None detected.",
        "recommendations": analysis.get("recommendations") or "None.",
        "decisions": analysis.get("decisions") or "",
        "modifications": analysis.get("modifications", []),
        "subagent_reports": formatted_subreports,
        "analytics": analysis.get("analytics"),
        "router_backend": analysis.get("router_backend"),
        "cost_usd": round(float(analysis.get("cost_usd", analysis.get("cost", 0.0))), 6),
        "duration_sec": round(duration_sec, 1),
        "user_feedback": analysis.get("user_feedback", ""),
    }


class ChromeModeReq(BaseModel):
    headless: bool


class SaveUiSettingsReq(BaseModel):
    workspace_root: str | None = None
    orchestration_mode: str | None = None
    router_backend: str | None = None
    chrome_headless: bool | None = None
    thinking_levels: dict[str, str] | None = None
    agent_models: dict[str, str] | None = None
    analyzer: dict[str, Any] | None = None


def _get_saved_analyzer_config() -> dict[str, Any]:
    saved_root = _load_ui_settings()
    saved = saved_root.get("analyzer")
    saved = saved if isinstance(saved, dict) else {}
    raw_enabled = saved.get("enabled_subagents")
    if isinstance(raw_enabled, list):
        enabled = [s for s in ANALYZER_SUBAGENTS if s in {str(x).strip() for x in raw_enabled}]
    else:
        default_backend = str(
            saved_root.get("router_backend")
            or os.environ.get("PROMPT_ROUTER_BACKEND", DEFAULT_PROMPT_ROUTER_BACKEND)
        ).strip().lower()
        enabled = (
            [s for s in ANALYZER_SUBAGENTS if s != "token_optimizer"]
            if default_backend == "web"
            else list(ANALYZER_SUBAGENTS)
        )
    return {
        "orchestrator_model": str(
            saved.get("orchestrator_model") or ANALYZER_ORCHESTRATOR_MODEL
        ).strip(),
        "orchestrator_thinking_level": str(
            saved.get("orchestrator_thinking_level") or "High"
        ).strip(),
        "subagent_model": str(
            saved.get("subagent_model") or ANALYZER_SUBAGENT_MODEL
        ).strip(),
        "subagent_thinking_level": str(
            saved.get("subagent_thinking_level") or "Low"
        ).strip(),
        "enabled_subagents": enabled,
    }


@app.get("/api/config")
def get_config():
    saved = _load_ui_settings()
    default_backend = (
        saved.get("router_backend")
        or os.environ.get("PROMPT_ROUTER_BACKEND", DEFAULT_PROMPT_ROUTER_BACKEND)
    ).strip().lower()
    if default_backend not in ("api", "web"):
        default_backend = "web"

    default_mode = str(saved.get("orchestration_mode") or "quick").strip().lower()
    if default_mode not in ("quick", "half", "full"):
        default_mode = "quick"

    thinking_levels = {
        role.value: level for role, level in AGENT_THINKING_LEVEL_DEFAULTS.items()
    }
    if isinstance(saved.get("thinking_levels"), dict):
        for k, v in saved["thinking_levels"].items():
            if isinstance(k, str) and isinstance(v, str) and v.strip():
                thinking_levels[k] = v.strip()

    agent_models = {
        role.value: model_id for role, model_id in AGENT_MODEL_DEFAULTS.items()
    }
    if isinstance(saved.get("agent_models"), dict):
        for k, v in saved["agent_models"].items():
            if isinstance(k, str) and isinstance(v, str) and v.strip():
                agent_models[k] = v.strip()

    return {
        "workspace_root": str(_ACTIVE_WORKSPACE),
        "chroma_status": _check_chroma_status(),
        "connected_tools": ["Zsh", "FileIO", "ChromeCDP", "ChromaDB"],
        "agent_thinking_timeout_seconds": AGENT_THINKING_TIMEOUT_SECONDS,
        "default_orchestration_mode": default_mode,
        "default_router_backend": default_backend,
        "chrome_headless": prompt_router.get_chrome_headless(),
        "default_thinking_levels": thinking_levels,
        "available_thinking_levels": ["Low", "Medium", "High", "Extra High"],
        "default_agent_models": agent_models,
        "default_analyzer_config": _get_saved_analyzer_config(),
        "available_models": _get_available_agent_models(),
    }


@app.post("/api/config/settings")
def save_config_settings(req: SaveUiSettingsReq):
    global _ACTIVE_WORKSPACE
    patch: dict[str, Any] = {}
    if req.workspace_root:
        candidate = Path(req.workspace_root).expanduser().resolve()
        if candidate.is_dir():
            _ACTIVE_WORKSPACE = candidate
            patch["workspace_root"] = str(_ACTIVE_WORKSPACE)
    if req.orchestration_mode in ("quick", "half", "full"):
        patch["orchestration_mode"] = req.orchestration_mode
    if req.router_backend in ("api", "web"):
        patch["router_backend"] = req.router_backend
    if isinstance(req.chrome_headless, bool):
        prompt_router.set_chrome_headless(req.chrome_headless)
        chrome_exec.set_headless(req.chrome_headless)
        patch["chrome_headless"] = req.chrome_headless
    if isinstance(req.thinking_levels, dict):
        patch["thinking_levels"] = req.thinking_levels
    if isinstance(req.agent_models, dict):
        patch["agent_models"] = req.agent_models
    if isinstance(req.analyzer, dict):
        clean_analyzer: dict[str, Any] = {
            k: v.strip()
            for k, v in req.analyzer.items()
            if k in (
                "orchestrator_model",
                "orchestrator_thinking_level",
                "subagent_model",
                "subagent_thinking_level",
            )
            and isinstance(v, str)
            and v.strip()
        }
        if isinstance(req.analyzer.get("enabled_subagents"), list):
            requested = {str(x).strip() for x in req.analyzer["enabled_subagents"]}
            clean_analyzer["enabled_subagents"] = [
                s for s in ANALYZER_SUBAGENTS if s in requested
            ]
        if clean_analyzer:
            patch["analyzer"] = clean_analyzer
    saved = _save_ui_settings(patch)
    return {"status": "saved", "settings": saved}


@app.post("/api/chrome/mode")
def set_chrome_mode(req: ChromeModeReq):
    """Switches Chrome launch mode between headless and headed for both AI Studio Web and <Chrome> tool."""
    headless = bool(req.headless)
    prompt_router.set_chrome_headless(headless)
    chrome_exec.set_headless(headless)
    _save_ui_settings({"chrome_headless": headless})
    return {"chrome_headless": headless}


@app.post("/api/workspace/upload")
def upload_dropped_file(req: UploadFileReq):
    """Stages a file dropped in browser mode into a temp folder and returns its absolute path."""
    safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", Path(req.filename or "attachment").name) or "attachment"
    uploads_dir = GLOBAL_ROOT / "uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)
    dest = uploads_dir / f"{uuid.uuid4().hex[:8]}_{safe_name}"
    try:
        raw_b64 = req.content_base64.split(",", 1)[-1]
        dest.write_bytes(base64.b64decode(raw_b64))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to decode uploaded file: {exc}")
    return {"path": str(dest.resolve()), "filename": safe_name}


@app.post("/api/workspace")
def set_workspace(req: WorkspaceUpdateReq):
    global _ACTIVE_WORKSPACE
    candidate = Path(req.workspace_root).expanduser().resolve()
    if not candidate.exists() or not candidate.is_dir():
        raise HTTPException(status_code=400, detail=f"Directory not found: {candidate}")
    _ACTIVE_WORKSPACE = candidate
    _save_ui_settings({"workspace_root": str(_ACTIVE_WORKSPACE)})
    return {"workspace_root": str(_ACTIVE_WORKSPACE)}


@app.post("/api/workspace/pick")
def pick_workspace_folder():
    """Opens native macOS folder picker via osascript and updates active workspace."""
    global _ACTIVE_WORKSPACE
    script = (
        f'POSIX path of (choose folder with prompt "Select Swarm Working Directory" '
        f'default location (POSIX file "{_ACTIVE_WORKSPACE}"))'
    )
    try:
        res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=120)
        if res.returncode != 0:
            return {"cancelled": True, "workspace_root": str(_ACTIVE_WORKSPACE)}
        picked = Path(res.stdout.strip()).expanduser().resolve()
        if picked.is_dir():
            _ACTIVE_WORKSPACE = picked
            _save_ui_settings({"workspace_root": str(_ACTIVE_WORKSPACE)})
        return {"cancelled": False, "workspace_root": str(_ACTIVE_WORKSPACE)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Folder picker failed: {exc}")


@app.get("/api/workspace/files")
def list_workspace_files(q: str = "", limit: int = 40):
    """Lists files inside _ACTIVE_WORKSPACE for @ autocomplete."""
    root = _ACTIVE_WORKSPACE
    if not root.exists() or not root.is_dir():
        return {"files": []}

    query = q.strip().lower()
    matches: list[tuple[int, str]] = []
    max_scan = 4000
    scanned = 0

    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(
            d for d in dirnames
            if d not in _IGNORED_DIRS and not d.startswith(".")
        )
        rel_dir = Path(dirpath).relative_to(root)
        for fname in sorted(filenames):
            if fname == ".DS_Store":
                continue
            scanned += 1
            if scanned > max_scan:
                break
            rel_path = (rel_dir / fname).as_posix() if str(rel_dir) != "." else fname
            low_path = rel_path.lower()
            low_name = fname.lower()
            if not query:
                matches.append((2, rel_path))
            elif low_name.startswith(query):
                matches.append((0, rel_path))
            elif query in low_name:
                matches.append((1, rel_path))
            elif query in low_path:
                matches.append((2, rel_path))
        if scanned > max_scan:
            break

    matches.sort(key=lambda item: (item[0], len(item[1]), item[1]))
    return {"files": [path for _, path in matches[:max(1, min(limit, 100))]]}


@app.post("/api/workspace/pick-files")
def pick_workspace_files():
    """Opens native macOS Finder file picker (multi-select) for context attachments."""
    script = (
        f'set chosenFiles to choose file with prompt "Attach Context Files" '
        f'default location (POSIX file "{_ACTIVE_WORKSPACE}") with multiple selections allowed\n'
        f'set output to ""\n'
        f'repeat with f in chosenFiles\n'
        f'  set output to output & (POSIX path of f) & linefeed\n'
        f'end repeat\n'
        f'return output'
    )
    try:
        res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=120)
        if res.returncode != 0:
            return {"cancelled": True, "files": []}
        raw_lines = [line.strip() for line in res.stdout.splitlines() if line.strip()]
        formatted: list[str] = []
        for raw in raw_lines:
            p = Path(raw).expanduser().resolve()
            try:
                formatted.append(p.relative_to(_ACTIVE_WORKSPACE).as_posix())
            except ValueError:
                formatted.append(str(p))
        return {"cancelled": False, "files": formatted}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"File picker failed: {exc}")


@app.get("/api/sessions")
def list_sessions():
    init_global_workspace()
    chats_dir = Path.home() / ".agents" / "chats"
    if not chats_dir.exists():
        return []
    entries = []
    for item in chats_dir.iterdir():
        if item.name == "default":
            continue
        try:
            if item.is_dir():
                entries.append((item.resolve().stat().st_mtime, item))
        except OSError:
            continue
    entries.sort(key=lambda pair: pair[0], reverse=True)
    return [_summarize_chat_dir(item) for _, item in entries[:30]]


@app.post("/api/sessions/new")
def create_new_session():
    global _ACTIVE_CHAT_ID
    _ACTIVE_CHAT_ID = ""
    return {
        "chat_id": "",
        "title": "New Session",
        "workspace_root": str(_ACTIVE_WORKSPACE),
        "overall_status": "Idle",
        "total_cost_usd": 0.0,
        "timestamp": "Now",
        "chroma_status": _check_chroma_status(),
        "connected_tools": ["Zsh", "FileIO", "ChromeCDP", "ChromaDB"],
    }


@app.get("/api/sessions/{chat_id}")
def load_session(chat_id: str):
    global _ACTIVE_CHAT_ID, _ACTIVE_WORKSPACE
    chat_dir = _find_chat_dir(chat_id)
    if not chat_dir:
        raise HTTPException(status_code=404, detail=f"Session '{chat_id}' not found")

    _ACTIVE_CHAT_ID = chat_id
    summary = _summarize_chat_dir(chat_dir)
    if Path(summary["workspace_root"]).is_dir():
        _ACTIVE_WORKSPACE = Path(summary["workspace_root"]).resolve()

    agents: list[dict[str, Any]] = []
    logs: list[dict[str, Any]] = []
    agent_turns: list[dict[str, Any]] = []
    saved_turns = _load_turns_manifest(chat_dir)
    default_turn_id = saved_turns[0]["turn_id"] if saved_turns else "turn_1"

    main_final_output = ""
    main_final_summary = ""
    main_instructions = ""
    main_status = "completed"
    main_cost = 0.0
    main_timestamp = summary["timestamp"]

    for trace_file in sorted(chat_dir.glob("*_trace.json")):
        if trace_file.name == "global_trace.json":
            continue
        try:
            data = json.loads(trace_file.read_text(encoding="utf-8"))
        except Exception:
            continue

        aid = data.get("agent_id", trace_file.stem.replace("_trace", ""))
        raw_type = data.get("agent_type", "worker")
        atype = _map_agent_type_to_ui(raw_type)
        raw_status = str(data.get("status", "success")).lower()
        ui_status = "completed" if raw_status == "success" else "failed"
        agent_turn_id = data.get("turn_id") or default_turn_id

        events_list = data.get("events", [])
        final_output = ""
        final_summary = ""
        error_line = None

        for idx, ev in enumerate(events_list):
            llm_out = str(ev.get("llm_output", "") or "")
            env_res = str(ev.get("environment_results", "") or "")
            ev_turn_id = ev.get("turn_id") or agent_turn_id
            ev_iter = int(ev.get("iteration", idx + 1))
            ts_str = data.get("timestamp", "")[11:19] or "--:--:--"

            parsed_cmds = parse_llm_output(llm_out) if llm_out else []
            primary_cmd = parsed_cmds[0].command if parsed_cmds else (
                "MarkDone" if "[STATUS_DONE]" in env_res else "Zsh"
            )
            if "[STATUS_DONE]" in env_res:
                final_output, final_summary = _split_mark_done(env_res)
            if "[Error]" in env_res or "[System Error]" in env_res:
                error_line = env_res.strip().splitlines()[0][:240]

            agent_turns.append({
                "id": f"{aid}_iter_{idx}",
                "turn_id": ev_turn_id,
                "agent_id": aid,
                "iteration": ev_iter,
                "timestamp": ts_str,
                "raw_output": llm_out,
                "cost_usd": round(float(ev.get("turn_cost_usd", 0.0)), 6),
                "thinking_sec": round(float(ev.get("turn_thinking_sec", 0.0)), 2),
                "commands_count": len(parsed_cmds),
                "input_tokens": int(ev.get("input_tokens", 0) or 0),
                "output_tokens": int(ev.get("output_tokens", 0) or 0),
                "thinking_tokens": int(ev.get("thinking_tokens", 0) or 0),
                "total_tokens": int(ev.get("total_tokens", 0) or 0),
            })

            logs.append({
                "id": f"{aid}_turn_{idx}",
                "turn_id": ev_turn_id,
                "iteration": ev_iter,
                "timestamp": ts_str,
                "agent_id": aid,
                "command_type": primary_cmd,
                "payload": llm_out,
                "result_output": env_res,
                "is_error": "[Error]" in env_res or "[System Error]" in env_res,
            })

        if atype == "Main":
            main_final_output = final_output
            main_final_summary = final_summary
            main_instructions = data.get("instructions", "")
            main_status = ui_status
            main_cost = round(float(data.get("total_cost_usd", 0.0)), 4)

        agents.append({
            "agent_id": aid,
            "parent_id": data.get("parent_id", None if atype == "Main" else "main"),
            "turn_id": agent_turn_id,
            "type": atype,
            "role_key": raw_type,
            "status": ui_status,
            "current_iteration": data.get("iterations_used", 0),
            "max_iterations": data.get(
                "max_iterations",
                MAX_ORCHESTRATOR_ITERATIONS if atype != "Worker" else MAX_WORKER_ITERATIONS,
            ),
            "cost_usd": round(float(data.get("total_cost_usd", 0.0)), 4),
            "instructions": data.get("instructions", ""),
            "dod": data.get("dod", ""),
            "final_output": final_output or None,
            "error_line": error_line if ui_status == "failed" else None,
        })

    if not saved_turns and (main_instructions or agents):
        saved_turns = [{
            "turn_id": default_turn_id,
            "turn_index": 1,
            "label": _build_turn_label(main_instructions or summary["title"], 1),
            "user_prompt": main_instructions or summary["title"],
            "attachments": [],
            "orchestration_mode": "full",
            "status": "completed" if main_status == "completed" else "failed",
            "assistant_response": main_final_output or ("Task completed." if main_status == "completed" else "Run failed."),
            "assistant_summary": main_final_summary,
            "timestamp": main_timestamp,
            "cost_usd": main_cost,
            "root_agent_id": "main",
        }]

    return {
        "session": summary,
        "turns": saved_turns,
        "agents": agents,
        "logs": logs,
        "agent_turns": agent_turns,
    }


@app.post("/api/swarm/deploy")
def deploy_swarm(req: DeploySwarmReq):
    global _ACTIVE_WORKSPACE, _ACTIVE_CHAT_ID

    if req.workspace_root:
        candidate = Path(req.workspace_root).expanduser().resolve()
        if candidate.is_dir():
            _ACTIVE_WORKSPACE = candidate

    requested_chat_id = (req.chat_id or "").strip()
    auto_title = requested_chat_id == ""
    chat_id, local_chat_dir = create_chat_instance(
        chat_id=requested_chat_id,
        workspace_root=_ACTIVE_WORKSPACE,
    )
    _ACTIVE_CHAT_ID = chat_id

    mode = (req.orchestration_mode or "quick").strip().lower()
    if mode not in ("quick", "half", "full"):
        mode = "quick"

    router_backend = (req.router_backend or "").strip().lower()
    if router_backend not in ("api", "web"):
        router_backend = None

    _save_ui_settings({
        "workspace_root": str(_ACTIVE_WORKSPACE),
        "orchestration_mode": mode,
        "router_backend": router_backend,
        "thinking_levels": dict(req.thinking_levels or {}) or None,
        "agent_models": dict(req.agent_models or {}) or None,
    })

    existing_turns = _load_turns_manifest(Path(local_chat_dir))
    turn_index = len(existing_turns) + 1
    turn_id = (req.turn_id or "").strip() or f"turn_{turn_index}_{uuid.uuid4().hex[:6]}"
    turn_label = _build_turn_label(req.prompt, turn_index)
    now_str = datetime.now().strftime("%H:%M")
    debug_log_start_offset = get_debug_log_offset()

    turn_record: dict[str, Any] = {
        "turn_id": turn_id,
        "turn_index": turn_index,
        "label": turn_label,
        "user_prompt": req.prompt,
        "attachments": list(req.attachments),
        "orchestration_mode": mode,
        "router_backend": router_backend or os.environ.get("PROMPT_ROUTER_BACKEND", DEFAULT_PROMPT_ROUTER_BACKEND),
        "status": "running",
        "assistant_response": "",
        "timestamp": now_str,
        "cost_usd": 0.0,
        "root_agent_id": "main",
        "debug_log_start_offset": debug_log_start_offset,
        "debug_log_end_offset": None,
    }
    existing_turns.append(turn_record)
    _save_turns_manifest(Path(local_chat_dir), existing_turns)

    attachments_context = ""
    if req.attachments:
        attachments_context = "\nAttached Context References:\n" + "\n".join(
            f"- {item}" for item in req.attachments
        )

    chat_context_state = {
        "chat_id": chat_id,
        "local_chat_dir": str(local_chat_dir),
        "workspace_root": str(_ACTIVE_WORKSPACE),
        "worker_id": "main",
        "parent_agent_id": None,
        "notification_queue": queue.Queue(),
        "active_children": {},
        "request_chat_title": auto_title,
        "orchestration_mode": mode,
        "thinking_levels": dict(req.thinking_levels or {}),
        "agent_models": dict(req.agent_models or {}),
        "router_backend": router_backend,
        "turn_id": turn_id,
    }

    ui_bridge.emit(
        "SESSION_UPDATED",
        {
            "chat_id": chat_id,
            "title": req.prompt[:48] + ("..." if len(req.prompt) > 48 else "") if auto_title else None,
            "workspace_root": str(_ACTIVE_WORKSPACE),
            "overall_status": "Running",
        },
    )
    ui_bridge.emit("TURN_STARTED", turn_record)

    root_agent_type = AgentType.QUICK_CHAT if mode == "quick" else AgentType.MAIN_ORCHESTRATOR

    def _run_pipeline():
        started_at = time.time()
        try:
            result = run_agent(
                agent_type=root_agent_type,
                instructions=req.prompt,
                context=f"Active Working Directory: {_ACTIVE_WORKSPACE}{attachments_context}",
                dod="Fulfill the user's request completely and accurately, then call <MarkDone>.",
                chat_context_state=chat_context_state,
                agent_id="main",
            )
            final_chat_id = chat_context_state.get("chat_id", chat_id)
            final_chat_dir = Path(chat_context_state.get("local_chat_dir", str(local_chat_dir)))
            final_status = "Success" if result.get("status") == "success" else "Failed"
            clean_response, clean_summary = _split_mark_done(str(result.get("result", "")))
            if not clean_response:
                clean_response = (
                    "Completed." if final_status == "Success" else str(result.get("result") or "Run failed.")
                )

            # Update turns.json manifest
            debug_log_end_offset = get_debug_log_offset()
            turns_now = _load_turns_manifest(final_chat_dir)
            updated_turn = None
            for t in turns_now:
                if t.get("turn_id") == turn_id:
                    t["status"] = "completed" if final_status == "Success" else "failed"
                    t["assistant_response"] = clean_response
                    t["assistant_summary"] = clean_summary
                    t["duration_sec"] = round(time.time() - started_at, 1)
                    t["debug_log_end_offset"] = debug_log_end_offset
                    updated_turn = t
                    break
            if updated_turn is not None:
                _save_turns_manifest(final_chat_dir, turns_now)

            ui_bridge.emit(
                "TURN_COMPLETED",
                {
                    "turn_id": turn_id,
                    "status": "completed" if final_status == "Success" else "failed",
                    "assistant_response": clean_response,
                    "assistant_summary": clean_summary,
                    "duration_sec": round(time.time() - started_at, 1),
                },
            )
            ui_bridge.emit(
                "SESSION_UPDATED",
                {
                    "chat_id": final_chat_id,
                    "overall_status": final_status,
                },
            )

            if req.run_optimizer and not result.get("cancelled"):
                opt_started = time.time()
                analyzer_cfg = _get_saved_analyzer_config()
                analysis = analyze_session(
                    str(final_chat_dir),
                    router_backend=router_backend,
                    orchestrator_model=analyzer_cfg["orchestrator_model"],
                    orchestrator_thinking_level=analyzer_cfg["orchestrator_thinking_level"],
                    subagent_model=analyzer_cfg["subagent_model"],
                    subagent_thinking_level=analyzer_cfg["subagent_thinking_level"],
                    enabled_subagents=analyzer_cfg["enabled_subagents"],
                )
                if analysis.get("status") == "completed":
                    payload = _format_analyzer_payload(
                        final_chat_id,
                        analysis,
                        time.time() - opt_started,
                    )
                    ui_bridge.emit("ANALYZER_REPORT", payload)
        except Exception as exc:
            log(f"[SwarmServer] Pipeline thread failed: {exc}", "error")
            debug_log_end_offset = get_debug_log_offset()
            try:
                err_chat_dir = Path(chat_context_state.get("local_chat_dir", str(local_chat_dir)))
                turns_now = _load_turns_manifest(err_chat_dir)
                for t in turns_now:
                    if t.get("turn_id") == turn_id:
                        t["status"] = "failed"
                        t["assistant_response"] = f"Error: {exc}"
                        t["duration_sec"] = round(time.time() - started_at, 1)
                        t["debug_log_end_offset"] = debug_log_end_offset
                        _save_turns_manifest(err_chat_dir, turns_now)
                        break
            except Exception:
                pass
            ui_bridge.emit(
                "TURN_COMPLETED",
                {
                    "turn_id": turn_id,
                    "status": "failed",
                    "assistant_response": f"Error: {exc}",
                    "duration_sec": round(time.time() - started_at, 1),
                },
            )
            ui_bridge.emit("SESSION_UPDATED", {"overall_status": "Failed"})
        finally:
            with _PIPELINE_LOCK:
                _PIPELINE_THREADS.discard(threading.current_thread())

    pipeline_thread = threading.Thread(target=_run_pipeline, name=f"swarm_{chat_id}_{turn_index}", daemon=True)
    with _PIPELINE_LOCK:
        _PIPELINE_THREADS.add(pipeline_thread)
    pipeline_thread.start()
    return {"chat_id": chat_id, "turn_id": turn_id, "workspace_root": str(_ACTIVE_WORKSPACE)}


@app.post("/api/swarm/analyze")
def analyze_swarm_session(req: AnalyzeSwarmReq):
    target_chat_id = (req.chat_id or _ACTIVE_CHAT_ID or "").strip()
    if not target_chat_id:
        raise HTTPException(status_code=400, detail="No active chat_id provided for analysis")

    chat_dir = _find_chat_dir(target_chat_id)
    if not chat_dir:
        raise HTTPException(status_code=404, detail=f"Session '{target_chat_id}' not found")

    started_at = time.time()
    analyzer_cfg = _get_saved_analyzer_config()
    effective_enabled = (
        req.enabled_subagents
        if req.enabled_subagents is not None
        else analyzer_cfg["enabled_subagents"]
    )
    try:
        analysis = analyze_session(
            str(chat_dir),
            user_feedback=req.user_feedback,
            router_backend=req.router_backend,
            orchestrator_model=req.orchestrator_model or analyzer_cfg["orchestrator_model"],
            orchestrator_thinking_level=(
                req.orchestrator_thinking_level or analyzer_cfg["orchestrator_thinking_level"]
            ),
            subagent_model=req.subagent_model or analyzer_cfg["subagent_model"],
            subagent_thinking_level=(
                req.subagent_thinking_level or analyzer_cfg["subagent_thinking_level"]
            ),
            enabled_subagents=effective_enabled,
        )
    except Exception as exc:
        log(f"[SwarmServer] Analyzer failed for {target_chat_id}: {exc}", "error")
        raise HTTPException(status_code=500, detail=f"Analyzer failed: {exc}")

    if analysis.get("status") != "completed":
        raise HTTPException(
            status_code=400,
            detail=f"Analyzer skipped: {analysis.get('reason', 'unknown')}",
        )

    payload = _format_analyzer_payload(target_chat_id, analysis, time.time() - started_at)
    ui_bridge.emit("ANALYZER_REPORT", payload)
    return payload


@app.post("/api/swarm/hitl")
def resolve_hitl_http(req: HitlResolveReq):
    ok = ui_bridge.resolve_hitl(req.blocker_id, req.agent_id, req.action, req.value)
    if not ok:
        raise HTTPException(status_code=404, detail="Blocker not found or already resolved")
    return {"status": "resolved"}


@app.post("/api/swarm/cancel")
def cancel_agent_http(req: CancelAgentReq):
    cancelled_ids = cancel_agent_tree(req.agent_id, reason=req.reason)
    if not cancelled_ids:
        raise HTTPException(status_code=404, detail=f"Agent '{req.agent_id}' is not active")
    return {"status": "cancelling", "cancelled_agent_ids": cancelled_ids}


# ============================================================================
# LOG INGESTOR WRAPPER & INGESTOR PIPELINE ENDPOINTS
# ============================================================================
class IngestorConfigReq(BaseModel):
    backend: str | None = None
    model: str | None = None
    thinking_level: str | None = None
    lines_per_chunk: int | None = None
    include_today: bool | None = None


class IngestorRunReq(BaseModel):
    action: str = "all"  # "all" | "date" | "raw"
    date_str: str | None = None
    raw_text: str | None = None
    backend: str | None = None
    model: str | None = None
    thinking_level: str | None = None
    lines_per_chunk: int | None = None
    include_today: bool = False


_INGESTOR_LOCK = threading.Lock()
_INGESTOR_CANCEL_EVENT = threading.Event()
_INGESTOR_STATE: dict[str, Any] = {
    "running": False,
    "status": "idle",  # "idle" | "running" | "completed" | "cancelled" | "error"
    "action": None,
    "current_file": None,
    "current_line": 0,
    "total_lines": 0,
    "chunks_processed": 0,
    "added": 0,
    "deleted": 0,
    "cost_usd": 0.0,
    "started_at": None,
    "duration_sec": 0.0,
    "error": None,
    "logs": [],
}


def _get_saved_ingestor_config() -> dict[str, Any]:
    saved = _load_ui_settings().get("ingestor")
    saved = saved if isinstance(saved, dict) else {}
    backend = str(
        saved.get("backend")
        or _load_ui_settings().get("router_backend")
        or os.environ.get("PROMPT_ROUTER_BACKEND", DEFAULT_PROMPT_ROUTER_BACKEND)
    ).strip().lower()
    if backend not in ("api", "web"):
        backend = "web"
    model = str(saved.get("model") or INGESTOR_MODEL).strip()
    thinking_level = str(saved.get("thinking_level") or "Default").strip()
    try:
        lines_per_chunk = int(saved.get("lines_per_chunk") or LOG_LINES_PER_CHUNK)
    except (TypeError, ValueError):
        lines_per_chunk = LOG_LINES_PER_CHUNK
    include_today = bool(saved.get("include_today", False))
    return {
        "backend": backend,
        "model": model,
        "thinking_level": thinking_level,
        "lines_per_chunk": max(10, min(lines_per_chunk, 2000)),
        "include_today": include_today,
    }


def _append_ingestor_log(message: str, level: str = "info") -> None:
    entry = {
        "timestamp": datetime.now().strftime("%H:%M:%S"),
        "level": level,
        "message": message,
    }
    with _INGESTOR_LOCK:
        _INGESTOR_STATE["logs"].append(entry)
        if len(_INGESTOR_STATE["logs"]) > 250:
            _INGESTOR_STATE["logs"] = _INGESTOR_STATE["logs"][-250:]


def _snapshot_ingestor_status() -> dict[str, Any]:
    with _INGESTOR_LOCK:
        snap = dict(_INGESTOR_STATE)
        snap["logs"] = list(_INGESTOR_STATE["logs"])
        if snap["running"] and snap["started_at"]:
            snap["duration_sec"] = round(time.time() - float(snap["started_at"]), 1)
    return {
        **snap,
        "config": _get_saved_ingestor_config(),
        "files": get_log_files_status(),
        "log_dir": str(DATA_DIR),
        "db_dir": str(DB_DIR),
    }


@app.get("/api/ingestor/status")
def get_ingestor_status():
    return _snapshot_ingestor_status()


@app.post("/api/ingestor/config")
def save_ingestor_config(req: IngestorConfigReq):
    patch: dict[str, Any] = {}
    if req.backend in ("api", "web"):
        patch["backend"] = req.backend
    if req.model and req.model.strip():
        patch["model"] = req.model.strip()
    if req.thinking_level and req.thinking_level.strip():
        patch["thinking_level"] = req.thinking_level.strip()
    if req.lines_per_chunk is not None and int(req.lines_per_chunk) > 0:
        patch["lines_per_chunk"] = max(10, min(int(req.lines_per_chunk), 2000))
    if isinstance(req.include_today, bool):
        patch["include_today"] = req.include_today
    _save_ui_settings({"ingestor": patch})
    return {"status": "saved", "config": _get_saved_ingestor_config()}


@app.post("/api/ingestor/run")
def run_ingestor_job(req: IngestorRunReq):
    action = (req.action or "all").strip().lower()
    if action not in ("all", "date", "raw"):
        raise HTTPException(status_code=400, detail=f"Invalid ingestor action: {action}")
    if action == "date" and not (req.date_str or "").strip():
        raise HTTPException(status_code=400, detail="date_str is required for action='date'")
    if action == "raw" and not (req.raw_text or "").strip():
        raise HTTPException(status_code=400, detail="raw_text is required for action='raw'")

    cfg = _get_saved_ingestor_config()
    backend = (req.backend or cfg["backend"]).strip().lower()
    if backend not in ("api", "web"):
        backend = cfg["backend"]
    model = (req.model or cfg["model"]).strip() or INGESTOR_MODEL
    thinking_level = (req.thinking_level or cfg["thinking_level"]).strip() or "Default"
    lines_per_chunk = (
        max(10, min(int(req.lines_per_chunk), 2000))
        if req.lines_per_chunk is not None and int(req.lines_per_chunk) > 0
        else cfg["lines_per_chunk"]
    )
    include_today = bool(req.include_today)

    _save_ui_settings({
        "ingestor": {
            "backend": backend,
            "model": model,
            "thinking_level": thinking_level,
            "lines_per_chunk": lines_per_chunk,
            "include_today": include_today,
        }
    })

    with _INGESTOR_LOCK:
        if _INGESTOR_STATE["running"]:
            raise HTTPException(status_code=409, detail="An ingestion job is already running")
        _INGESTOR_CANCEL_EVENT.clear()
        _INGESTOR_STATE.update({
            "running": True,
            "status": "running",
            "action": action,
            "current_file": f"{req.date_str}/activity.log" if action == "date" else ("raw_telemetry" if action == "raw" else None),
            "current_line": 0,
            "total_lines": 0,
            "chunks_processed": 0,
            "added": 0,
            "deleted": 0,
            "cost_usd": 0.0,
            "started_at": time.time(),
            "duration_sec": 0.0,
            "error": None,
            "logs": [],
        })

    def _on_progress(event: dict) -> None:
        msg = event.get("message")
        lvl = event.get("level", "info")
        if msg:
            _append_ingestor_log(str(msg), str(lvl))
        with _INGESTOR_LOCK:
            if "current_file" in event:
                _INGESTOR_STATE["current_file"] = event["current_file"]
            if "current_line" in event:
                _INGESTOR_STATE["current_line"] = int(event["current_line"] or 0)
            if "total_lines" in event:
                _INGESTOR_STATE["total_lines"] = int(event["total_lines"] or 0)
            chunk_stats = event.get("chunk_stats")
            if isinstance(chunk_stats, dict):
                _INGESTOR_STATE["chunks_processed"] += 1
                _INGESTOR_STATE["added"] += int(chunk_stats.get("added", 0))
                _INGESTOR_STATE["deleted"] += int(chunk_stats.get("deleted", 0))
                _INGESTOR_STATE["cost_usd"] = round(
                    float(_INGESTOR_STATE["cost_usd"]) + float(chunk_stats.get("cost_usd", 0.0)),
                    6,
                )

    def _worker() -> None:
        started = time.time()
        try:
            _append_ingestor_log(
                f"Starting ingestor ({action}) | backend={backend} | model={model} | thinking={thinking_level}",
                "info",
            )
            if action == "all":
                res = ingest_all_unprocessed_logs(
                    include_today=include_today,
                    model=model,
                    backend=backend,
                    thinking_level=thinking_level,
                    lines_per_chunk=lines_per_chunk,
                    cancel_event=_INGESTOR_CANCEL_EVENT,
                    progress_callback=_on_progress,
                )
                final_status = str(res.get("status") or "completed")
            elif action == "date":
                res = process_log_file(
                    str(req.date_str).strip(),
                    model=model,
                    backend=backend,
                    thinking_level=thinking_level,
                    lines_per_chunk=lines_per_chunk,
                    cancel_event=_INGESTOR_CANCEL_EVENT,
                    progress_callback=_on_progress,
                )
                final_status = str(res.get("status") or "completed")
            else:
                def _raw_cb(msg: str, lvl: str) -> None:
                    _append_ingestor_log(msg, lvl)

                res = process_telemetry(
                    str(req.raw_text),
                    model=model,
                    backend=backend,
                    thinking_level=thinking_level,
                    cancel_event=_INGESTOR_CANCEL_EVENT,
                    progress_callback=_raw_cb,
                )
                with _INGESTOR_LOCK:
                    _INGESTOR_STATE["chunks_processed"] = 1
                    _INGESTOR_STATE["added"] = int(res.get("added", 0))
                    _INGESTOR_STATE["deleted"] = int(res.get("deleted", 0))
                    _INGESTOR_STATE["cost_usd"] = round(float(res.get("cost_usd", 0.0)), 6)
                final_status = "cancelled" if res.get("cancelled") else "completed"

            with _INGESTOR_LOCK:
                _INGESTOR_STATE["running"] = False
                _INGESTOR_STATE["status"] = final_status
                _INGESTOR_STATE["duration_sec"] = round(time.time() - started, 1)
        except Exception as exc:
            log(f"[SwarmServer] Ingestor job failed: {exc}", "error")
            _append_ingestor_log(f"Ingestor failed: {exc}", "error")
            with _INGESTOR_LOCK:
                _INGESTOR_STATE["running"] = False
                _INGESTOR_STATE["status"] = "error"
                _INGESTOR_STATE["error"] = str(exc)
                _INGESTOR_STATE["duration_sec"] = round(time.time() - started, 1)

    t = threading.Thread(target=_worker, name=f"ingestor_{action}", daemon=True)
    t.start()
    return _snapshot_ingestor_status()


@app.post("/api/ingestor/stop")
def stop_ingestor_job():
    _INGESTOR_CANCEL_EVENT.set()
    _append_ingestor_log("Stop requested by user. Cancelling active step...", "warning")
    return _snapshot_ingestor_status()


# ============================================================================
# WEBSOCKET STREAM
# ============================================================================
@app.websocket("/ws/swarm")
async def swarm_ws(websocket: WebSocket):
    await websocket.accept()
    async with _WS_LOCK:
        _WS_CLIENTS.add(websocket)
    try:
        while True:
            raw = await websocket.receive_text()
            msg = json.loads(raw)
            msg_type = msg.get("type")
            if msg_type == "HITL_RESPONSE":
                p = msg.get("payload", {})
                ui_bridge.resolve_hitl(
                    blocker_id=p.get("blocker_id", ""),
                    agent_id=p.get("agent_id", ""),
                    action=p.get("action", "deny"),
                    value=p.get("value", ""),
                )
            elif msg_type == "CANCEL_AGENT":
                p = msg.get("payload", {})
                target_id = str(p.get("agent_id", "")).strip()
                if target_id:
                    cancel_agent_tree(
                        target_id,
                        reason=str(p.get("reason") or "Cancelled by user."),
                    )
    except WebSocketDisconnect:
        pass
    finally:
        async with _WS_LOCK:
            _WS_CLIENTS.discard(websocket)


@app.middleware("http")
async def disable_html_cache(request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.endswith(".html"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return response


# Serve built React app when `swarm-widget-ui/dist` exists
if UI_DIST_DIR.exists():
    app.mount("/", StaticFiles(directory=str(UI_DIST_DIR), html=True), name="ui")