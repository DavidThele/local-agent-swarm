import importlib
import inspect
import json
import os
import queue
import re
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from infrastructure import ui_bridge
from infrastructure.api_prompt_router import RateLimitExhaustedError
from infrastructure.concurrency import (
    cancel_agent_tree,
    cancel_all_agents,
    get_cancel_reason,
    register_agent,
    unregister_agent,
)
from infrastructure.logging import log
from infrastructure.prompt_router import close_session, send_prompt
from infrastructure.parser import parse_llm_output
from infrastructure.agent_types import AgentType
from runtime import (
    AGENT_THINKING_TIMEOUT_SECONDS,
    MAX_ORCHESTRATOR_ITERATIONS,
    MAX_WORKER_ITERATIONS,
)


class AgentCancelledError(Exception):
    """Raised when an agent is cancelled via UI or parent cascade."""


class AgentThinkingTimeoutError(Exception):
    """Raised when an agent exceeds its active LLM thinking time budget."""

def _resolve_resource_file(relative_path: str) -> Path:
    """Checks ~/.agents first, then falls back to the repository root."""
    global_path = Path.home() / ".agents" / relative_path
    if global_path.exists():
        return global_path
    return Path(__file__).resolve().parents[1] / relative_path

def load_prompt(agent_type: AgentType | str) -> str:
    """
    Loads the global AGENTS.md context, the role's system prompt, 
    and the markdown schemas for all commands available to that role.
    """
    role = AgentType.parse(agent_type)
    sections = []
    
    # 1. Global AGENTS.md profile
    agents_md = _resolve_resource_file("AGENTS.md")
    if agents_md.exists():
        sections.append(agents_md.read_text(encoding="utf-8").strip())
        
    # 2. Role-specific prompt
    role_path = _resolve_resource_file(f"prompts/{role.prompt_filename}")
    if not role_path.exists():
        raise FileNotFoundError(f"Role prompt not found: {role_path}")
    sections.append(role_path.read_text(encoding="utf-8").strip())
    
    # 3. Inject available command documentation
    allowed_cmds = role.commands
    if allowed_cmds:
        cmd_docs = ["## Available XML Commands\nYou may ONLY use the following XML commands:"]
        for cmd_name in allowed_cmds:
            cmd_path = _resolve_resource_file(f"commands/{cmd_name}.md")
            if cmd_path.exists():
                cmd_docs.append(cmd_path.read_text(encoding="utf-8").strip())
        sections.append("\n\n---\n\n".join(cmd_docs))
        
    return "\n\n========================================\n\n".join(sections)

def save_agent_trace(
    chat_context_state: dict,
    agent_id: str,
    agent_type: AgentType | str,
    instructions: str,
    dod: str,
    status: str,
    iterations_used: int,
    total_cost: float,
    trace_events: list,
    web_chat_id: str | None = None,
):
    """Saves a JSON log of the agent's turns and costs into local_chat_dir for Phase 5 analysis."""
    agent_type = AgentType.parse(agent_type)
    chat_dir = Path(chat_context_state.get("local_chat_dir", ".agents/chats/default"))
    chat_dir.mkdir(parents=True, exist_ok=True)
    
    trace_file = chat_dir / f"{agent_id}_trace.json"
    payload = {
        "agent_id": agent_id,
        "parent_id": chat_context_state.get("parent_agent_id"),
        "turn_id": chat_context_state.get("turn_id"),
        "orchestration_mode": chat_context_state.get("orchestration_mode", "full"),
        "agent_type": agent_type.value,
        "timestamp": datetime.now().isoformat(),
        "status": status,
        "iterations_used": iterations_used,
        "max_iterations": MAX_ORCHESTRATOR_ITERATIONS if agent_type in (AgentType.MAIN_ORCHESTRATOR, AgentType.SUB_ORCHESTRATOR, AgentType.QUICK_CHAT) else MAX_WORKER_ITERATIONS,
        "total_cost_usd": round(total_cost, 6),
        "instructions": instructions,
        "dod": dod,
        "web_chat_id": web_chat_id,
        "events": trace_events,
    }
    with open(trace_file, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)

def save_global_trace(chat_context_state: dict, final_status: str = "success"):
    """
    Scans all agent trace files (*_trace.json) in chat_dir and compiles 
    a consolidated global trace including all main and sub-agents.
    """
    chat_dir = Path(chat_context_state.get("local_chat_dir", ".agents/chats/default"))
    if not chat_dir.exists():
        return

    all_events = []
    total_cost = 0.0
    total_iters = 0
    overall_status = final_status

    trace_files = list(chat_dir.glob("*_trace.json"))
    
    for trace_file in sorted(trace_files):
        if trace_file.name == "global_trace.json":
            continue
        try:
            with open(trace_file, "r", encoding="utf-8") as f:
                data = json.load(f)
                
            total_cost += data.get("total_cost_usd", 0.0)
            total_iters += data.get("iterations_used", 0)
            
            if data.get("status") == "failed":
                overall_status = "failed"
                
            agent_id = data.get("agent_id", "unknown")
            instructions = data.get("instructions", "")
            
            for event in data.get("events", []):
                event_copy = dict(event)
                if "agent_id" not in event_copy:
                    event_copy["agent_id"] = agent_id
                if "instructions" not in event_copy:
                    event_copy["instructions"] = instructions
                all_events.append(event_copy)
        except Exception as e:
            log(f"[Warning] Failed to read trace file {trace_file.name}: {e}", "warning")

    global_payload = {
        "timestamp": datetime.now().isoformat(),
        "status": overall_status,
        "total_iters": total_iters,
        "total_cost_usd": round(total_cost, 6),
        "events": all_events
    }

    global_trace_file = chat_dir / "global_trace.json"
    with open(global_trace_file, "w", encoding="utf-8") as f:
        json.dump(global_payload, f, indent=2)

def _send_prompt_with_guards(
    *,
    prompt_text: str,
    model: str,
    chat_history: list,
    google_search: bool,
    cancel_event: threading.Event,
    remaining_thinking_seconds: float | None,
    thinking_level: str | None = None,
    backend: str | None = None,
    chat_id: str | None = None,
) -> tuple[str, list, dict | float, float]:
    """
    Runs send_prompt in a daemon thread so active LLM thinking can be interrupted
    immediately on cancel_event or when remaining_thinking_seconds expires.
    Returns (llm_output, chat_history, cost, elapsed_thinking_seconds).
    """
    if cancel_event.is_set():
        raise AgentCancelledError("Agent cancelled before LLM thinking turn.")
    if remaining_thinking_seconds is not None and remaining_thinking_seconds <= 0:
        raise AgentThinkingTimeoutError("Agent thinking timeout exhausted.")

    result_box: dict = {}
    done_event = threading.Event()
    call_cancel_event = threading.Event()

    def _target():
        try:
            kwargs = {
                "prompt_text": prompt_text,
                "model": model,
                "chat_history": chat_history,
                "google_search": google_search,
                "cancel_event": call_cancel_event,
            }
            callable_target = getattr(send_prompt, "side_effect", None)
            if not callable(callable_target):
                callable_target = send_prompt

            def _accepts_kwarg(name: str) -> bool:
                try:
                    sig = inspect.signature(callable_target)
                    return name in sig.parameters or any(
                        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
                    )
                except (TypeError, ValueError):
                    return True

            if thinking_level is not None and _accepts_kwarg("thinking_level"):
                kwargs["thinking_level"] = thinking_level
            if backend is not None and _accepts_kwarg("backend"):
                kwargs["backend"] = backend
            if chat_id is not None and _accepts_kwarg("chat_id"):
                kwargs["chat_id"] = chat_id
            result_box["value"] = send_prompt(**kwargs)
        except BaseException as exc:
            result_box["error"] = exc
        finally:
            done_event.set()

    worker = threading.Thread(target=_target, daemon=True)
    started_at = time.monotonic()
    worker.start()

    while not done_event.wait(timeout=0.1):
        if cancel_event.is_set():
            call_cancel_event.set()
            raise AgentCancelledError("Agent cancelled while thinking.")
        elapsed = time.monotonic() - started_at
        if remaining_thinking_seconds is not None and elapsed >= remaining_thinking_seconds:
            call_cancel_event.set()
            # Give the router a brief moment to click Stop / clean up the stalled turn
            worker.join(timeout=2.5)
            raise AgentThinkingTimeoutError(f"Thinking time limit reached ({elapsed:.1f}s).")

    elapsed = time.monotonic() - started_at
    if "error" in result_box:
        err = result_box["error"]
        if isinstance(err, InterruptedError) and cancel_event.is_set():
            raise AgentCancelledError("Agent cancelled while thinking.")
        raise err

    llm_output, updated_history, cost = result_box["value"]
    return llm_output, updated_history, cost, elapsed


def drain_child_notifications(
    chat_context_state: dict,
    block_mode: str | None = None,
    cancel_event: threading.Event | None = None,
) -> str:
    """
    Drains any completed child agent results from the parent's notification_queue.
    - block_mode=None: Non-blocking poll (returns immediately if queue is empty).
    - block_mode='any': Blocks until at least 1 active child completes.
    - block_mode='all': Blocks until all currently active children complete.
    - block_mode=<agent_id>: Blocks until the specific child agent completes.
    Raises AgentCancelledError immediately if cancel_event is set while waiting.
    """
    notif_queue: queue.Queue = chat_context_state["notification_queue"]
    active_children: dict = chat_context_state["active_children"]
    messages = []

    def _get_interruptible():
        while True:
            if cancel_event and cancel_event.is_set():
                raise AgentCancelledError("Agent cancelled while waiting for child agents.")
            try:
                return notif_queue.get(timeout=0.1)
            except queue.Empty:
                continue

    if block_mode == "any" and active_children and notif_queue.empty():
        log(f"  [AsyncWait] Waiting for next child agent to finish (Active: {list(active_children.keys())})...", "warning")
        child_id, msg = _get_interruptible()
        active_children.pop(child_id, None)
        messages.append(msg)

    elif block_mode == "all" and active_children:
        log(f"  [AsyncWait] Waiting for ALL {len(active_children)} child agents to finish...", "warning")
        while active_children:
            child_id, msg = _get_interruptible()
            active_children.pop(child_id, None)
            messages.append(msg)

    elif block_mode and block_mode not in ("any", "all") and block_mode in active_children:
        log(f"  [AsyncWait] Waiting for child agent '{block_mode}' to finish...", "warning")
        while block_mode in active_children:
            child_id, msg = _get_interruptible()
            active_children.pop(child_id, None)
            messages.append(msg)

    while not notif_queue.empty():
        try:
            child_id, msg = notif_queue.get_nowait()
            active_children.pop(child_id, None)
            messages.append(msg)
        except queue.Empty:
            break

    if messages:
        return "\n[Completed Child Agent Notifications]\n" + "\n".join(messages) + "\n"
    return ""


def run_agent(
    agent_type: AgentType | str,
    instructions: str,
    context: str,
    dod: str,
    chat_context_state: dict,
    agent_id: str = "main",
    thinking_timeout_seconds: float | None = None,
) -> dict:
    """
    The core execution loop for a single agent.
    """
    agent_type = AgentType.parse(agent_type)
    log(f"\n[Swarm] Booting {agent_type.label} ({agent_id})...", "system")

    if "notification_queue" not in chat_context_state:
        chat_context_state["notification_queue"] = queue.Queue()
    if "active_children" not in chat_context_state:
        chat_context_state["active_children"] = {}

    chat_context_state.setdefault("workspace_root", str(Path.cwd().resolve()))
    chat_context_state["worker_id"] = agent_id

    cancel_event = register_agent(
        agent_id=agent_id,
        parent_id=chat_context_state.get("parent_agent_id"),
        agent_type=agent_type,
        cancel_event=chat_context_state.get("cancel_event"),
    )
    chat_context_state["cancel_event"] = cancel_event

    resolved_timeout = (
        thinking_timeout_seconds
        if thinking_timeout_seconds is not None
        else chat_context_state.get("thinking_timeout_seconds", AGENT_THINKING_TIMEOUT_SECONDS)
    )
    thinking_budget = float(resolved_timeout) if resolved_timeout is not None and float(resolved_timeout) > 0 else None
    thinking_time_used = 0.0

    max_iters = (
        MAX_ORCHESTRATOR_ITERATIONS
        if agent_type in (AgentType.MAIN_ORCHESTRATOR, AgentType.SUB_ORCHESTRATOR, AgentType.QUICK_CHAT)
        else MAX_WORKER_ITERATIONS
    )
    ui_role = (
        "Main"
        if agent_type in (AgentType.MAIN_ORCHESTRATOR, AgentType.QUICK_CHAT)
        else "Sub"
        if agent_type is AgentType.SUB_ORCHESTRATOR
        else "Worker"
    )
    turn_id = chat_context_state.get("turn_id")
    thinking_overrides = chat_context_state.get("thinking_levels") or {}
    resolved_thinking_level = (
        thinking_overrides.get(agent_type.value)
        or thinking_overrides.get(ui_role.lower())
        or agent_type.thinking_level
    )
    model_overrides = chat_context_state.get("agent_models") or {}
    resolved_model = (
        model_overrides.get(agent_type.value)
        or model_overrides.get(ui_role.lower())
        or agent_type.model
    )

    ui_bridge.emit(
        "AGENT_SPAWNED",
        {
            "agent_id": agent_id,
            "parent_id": chat_context_state.get("parent_agent_id"),
            "turn_id": turn_id,
            "type": ui_role,
            "role_key": agent_type.value,
            "model": resolved_model,
            "thinking_level": resolved_thinking_level,
            "status": "booting",
            "current_iteration": 0,
            "max_iterations": max_iters,
            "cost_usd": 0.0,
            "instructions": instructions,
            "dod": dod,
        },
    )

    chat_history = []
    trace_events = []
    past_events = []
    cumulative_cost = 0.0
    past_iterations = 0
    current_iter = 0
    web_chat_id: str | None = None

    def _abort_agent(abort_kind: str, error_msg: str, iter_num: int) -> dict:
        # Cascade cancellation to any active child agents spawned off this node
        cancel_agent_tree(agent_id, reason=error_msg)

        trace_events.append({
            "iteration": iter_num,
            "llm_output": "",
            "environment_results": error_msg,
            "turn_cost_usd": 0.0,
            "thinking_time_used_sec": round(thinking_time_used, 2),
        })
        save_agent_trace(
            chat_context_state, agent_id, agent_type, instructions,
            dod, "failed", past_iterations + iter_num, cumulative_cost, past_events + trace_events,
            web_chat_id=web_chat_id,
        )
        save_global_trace(chat_context_state, final_status="failed")

        ui_bridge.emit(
            "COMMAND_LOGGED",
            {
                "id": f"cmd_{uuid.uuid4().hex[:8]}",
                "turn_id": turn_id,
                "iteration": iter_num,
                "timestamp": datetime.now().strftime("%H:%M:%S"),
                "agent_id": agent_id,
                "command_type": abort_kind,
                "attributes": {},
                "payload": f"<{abort_kind} agent_id=\"{agent_id}\" />",
                "result_output": error_msg,
                "is_error": True,
            },
        )
        ui_bridge.emit(
            "AGENT_UPDATED",
            {
                "agent_id": agent_id,
                "turn_id": turn_id,
                "status": "failed",
                "current_iteration": iter_num,
                "cost_usd": round(cumulative_cost, 4),
                "error_line": error_msg,
            },
        )
        log(f"[{agent_type.value}:{agent_id}] {error_msg}", "error")
        return {
            "status": "failed",
            "cancelled": abort_kind == "Cancel",
            "timed_out": abort_kind == "Timeout",
            "rate_limited": abort_kind == "RateLimit",
            "result": error_msg,
        }

    try:
        if cancel_event.is_set():
            reason = get_cancel_reason(agent_id) or "Cancelled by user."
            return _abort_agent("Cancel", f"[Error] Agent '{agent_id}' cancelled: {reason}", 0)

        model_to_use = resolved_model
        thinking_level_to_use = resolved_thinking_level

        # -------------------------------------------------------------------------
        # RESUME HISTORY LOGIC (reuse the same main orchestrator across follow-ups)
        # -------------------------------------------------------------------------
        chat_dir = Path(chat_context_state.get("local_chat_dir", ""))
        trace_file = chat_dir / f"{agent_id}_trace.json"
        is_followup_session = False

        if trace_file.exists():
            try:
                with open(trace_file, "r", encoding="utf-8") as f:
                    past_data = json.load(f)

                if past_data.get("web_chat_id"):
                    web_chat_id = str(past_data.get("web_chat_id")).strip() or None

                try:
                    from google.genai import types

                    past_instructions = past_data.get("instructions", "")
                    past_dod = past_data.get("dod", "")
                    past_events = past_data.get("events", [])
                    cumulative_cost = past_data.get("total_cost_usd", 0.0)
                    past_iterations = past_data.get("iterations_used", 0)

                    first_user_text = f"[Archived System Prompt Elided]\n=== PAST ASSIGNMENT ===\n<Instructions>{past_instructions}</Instructions>\n<DoD>{past_dod}</DoD>"

                    for i, ev in enumerate(past_events):
                        user_text = first_user_text if i == 0 else past_events[i-1].get("environment_results", "[No Results]")
                        chat_history.append(types.Content(role="user", parts=[types.Part.from_text(text=user_text)]))
                        chat_history.append(types.Content(role="model", parts=[types.Part.from_text(text=ev.get("llm_output", ""))]))

                    if past_events or web_chat_id:
                        is_followup_session = True
                        log(
                            f"[Swarm] Resuming same {agent_id} orchestrator "
                            f"({len(past_events)} past turns, web_chat_id={web_chat_id}).",
                            "system",
                        )

                except ImportError:
                    log("[Swarm] Could not import google.genai.types to reconstruct history.", "warning")
            except Exception as e:
                log(f"[Swarm] Failed to load past chat history: {e}", "warning")

        orchestration_mode = str(chat_context_state.get("orchestration_mode", "full")).lower()
        if is_followup_session:
            # Send a clean follow-up directly to the same orchestrator instead of re-booting a new one
            current_prompt = "=== FOLLOW-UP FROM USER ===\n"
            current_prompt += f"<Instructions>{instructions}</Instructions>\n"
            current_prompt += f"<Context>{context}</Context>\n"
            if dod:
                current_prompt += f"<DoD>{dod}</DoD>\n"
            if agent_type is AgentType.MAIN_ORCHESTRATOR and orchestration_mode == "half":
                current_prompt += (
                    "\n[System Note] Half Orchestration mode is active: Sub-Orchestrators are disabled. "
                    "Delegate execution tasks directly to <SpawnAgent type=\"worker\"> agents.\n"
                )
        else:
            system_prompt = load_prompt(agent_type)
            current_prompt = f"{system_prompt}\n\n"
            current_prompt += "=== YOUR ASSIGNMENT ===\n"
            current_prompt += f"<Instructions>{instructions}</Instructions>\n"
            current_prompt += f"<Context>{context}</Context>\n"
            if dod:
                current_prompt += f"<DoD>{dod}</DoD>\n"
            if agent_type is AgentType.MAIN_ORCHESTRATOR and orchestration_mode == "half":
                current_prompt += (
                    "\n[System Note] Half Orchestration mode is active: Sub-Orchestrators are disabled. "
                    "Delegate execution tasks directly to <SpawnAgent type=\"worker\"> agents.\n"
                )
            if agent_type in (AgentType.MAIN_ORCHESTRATOR, AgentType.QUICK_CHAT) and chat_context_state.get("request_chat_title"):
                current_prompt += (
                    "\n[System Note] Because this is the start of a new session, include a "
                    "<ChatTitle>brief 2-5 word title</ChatTitle> tag in your first response "
                    "to name this conversation directory.\n"
                )

        # -------------------------------------------------------------------------

        for iteration in range(max_iters):
            current_iter = iteration + 1

            if cancel_event.is_set():
                reason = get_cancel_reason(agent_id) or "Cancelled by user."
                return _abort_agent("Cancel", f"[Error] Agent '{agent_id}' cancelled: {reason}", current_iter)

            async_updates = drain_child_notifications(
                chat_context_state,
                block_mode=None,
                cancel_event=cancel_event,
            )
            if async_updates:
                current_prompt += f"\n{async_updates}"

            log(f"[{agent_type.value}:{agent_id}] Iteration {current_iter}/{max_iters} - Thinking...", "system")
            ui_bridge.emit(
                "AGENT_UPDATED",
                {
                    "agent_id": agent_id,
                    "status": "booting",
                    "current_iteration": current_iter,
                    "cost_usd": round(cumulative_cost, 4),
                },
            )

            turn_prompt_chars = len(current_prompt)
            router_backend = chat_context_state.get("router_backend")
            max_timeout_restarts = int(chat_context_state.get("max_thinking_timeout_restarts", 2))
            timeout_restarts = 0

            while True:
                history_len_before = len(chat_history)
                try:
                    llm_output, chat_history, cost, turn_thinking_sec = _send_prompt_with_guards(
                        prompt_text=current_prompt,
                        model=model_to_use,
                        chat_history=chat_history,
                        google_search=True,
                        cancel_event=cancel_event,
                        remaining_thinking_seconds=thinking_budget,
                        thinking_level=thinking_level_to_use,
                        backend=router_backend,
                        chat_id=web_chat_id,
                    )
                    break
                except AgentThinkingTimeoutError:
                    # Roll back the dangling user message appended before the stalled attempt
                    if len(chat_history) > history_len_before:
                        del chat_history[history_len_before:]
                    timeout_restarts += 1
                    if timeout_restarts > max_timeout_restarts:
                        raise
                    budget_label = f"{thinking_budget:.0f}s" if thinking_budget is not None else "limit"
                    log(
                        f"[{agent_type.value}:{agent_id}] Thinking timeout ({budget_label}) reached on "
                        f"iteration {current_iter}. Stopped generation and restarting prompt "
                        f"(retry {timeout_restarts}/{max_timeout_restarts})...",
                        "warning",
                    )
                    ui_bridge.emit(
                        "AGENT_UPDATED",
                        {
                            "agent_id": agent_id,
                            "turn_id": turn_id,
                            "status": "booting",
                            "current_iteration": current_iter,
                            "cost_usd": round(cumulative_cost, 4),
                        },
                    )

            thinking_time_used += turn_thinking_sec

            if cancel_event.is_set():
                reason = get_cancel_reason(agent_id) or "Cancelled by user."
                return _abort_agent("Cancel", f"[Error] Agent '{agent_id}' cancelled: {reason}", current_iter)

            turn_cost = 0.0
            turn_tokens = {
                "input_tokens": 0,
                "output_tokens": 0,
                "thinking_tokens": 0,
                "total_tokens": 0,
            }
            if isinstance(cost, dict):
                turn_cost = cost.get("total_cost", 0.0)
                if cost.get("chat_id"):
                    web_chat_id = str(cost["chat_id"]).strip() or web_chat_id
                turn_tokens = {
                    "input_tokens": int(cost.get("input_tokens", 0) or 0),
                    "output_tokens": int(cost.get("output_tokens", 0) or 0),
                    "thinking_tokens": int(cost.get("thinking_tokens", 0) or 0),
                    "total_tokens": int(cost.get("total_tokens", 0) or 0),
                }
            elif isinstance(cost, (int, float)):
                turn_cost = float(cost)

            cumulative_cost += turn_cost

            ui_bridge.emit(
                "AGENT_UPDATED",
                {
                    "agent_id": agent_id,
                    "turn_id": turn_id,
                    "status": "executing",
                    "current_iteration": current_iter,
                    "cost_usd": round(cumulative_cost, 4),
                },
            )

            commands = parse_llm_output(llm_output)
            ui_bridge.emit(
                "AGENT_TURN",
                {
                    "id": f"turn_{uuid.uuid4().hex[:8]}",
                    "turn_id": turn_id,
                    "agent_id": agent_id,
                    "iteration": current_iter,
                    "timestamp": datetime.now().strftime("%H:%M:%S"),
                    "raw_output": llm_output or "",
                    "cost_usd": round(turn_cost, 6),
                    "thinking_sec": round(turn_thinking_sec, 2),
                    "commands_count": len(commands),
                    **turn_tokens,
                },
            )

            if not commands:
                if chat_context_state["active_children"]:
                    ui_bridge.emit("AGENT_UPDATED", {"agent_id": agent_id, "turn_id": turn_id, "status": "waiting"})
                    current_prompt = drain_child_notifications(
                        chat_context_state,
                        block_mode="any",
                        cancel_event=cancel_event,
                    )
                    continue
                current_prompt = "[System Error] No valid XML commands found in your last output. You must use a command or <MarkDone>."

                trace_events.append({
                    "iteration": current_iter,
                    "turn_id": turn_id,
                    "llm_output": llm_output,
                    "environment_results": current_prompt,
                    "turn_cost_usd": round(turn_cost, 6),
                    "turn_thinking_sec": round(turn_thinking_sec, 2),
                    "prompt_chars": turn_prompt_chars,
                    "llm_output_chars": len(llm_output or ""),
                    "env_results_chars": len(current_prompt),
                    **turn_tokens,
                })
                continue

            results_string = "\n[System Environment Results]\n"
            is_done = False
            final_result = None
            wait_mode = None

            for cmd in commands:
                if cancel_event.is_set():
                    reason = get_cancel_reason(agent_id) or "Cancelled by user."
                    return _abort_agent("Cancel", f"[Error] Agent '{agent_id}' cancelled: {reason}", current_iter)

                log(f"  [{agent_id}] -> Executing <{cmd.command}>...", "system")

                try:
                    command_name = re.sub(
                        r"(?<=[a-z0-9])([A-Z])",
                        r"_\1",
                        re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1_\2", cmd.command),
                    ).lower()
                    module_name = f"{command_name}_exec"
                    allowed_commands = agent_type.commands
                    if command_name not in allowed_commands:
                        results_string += (
                            f"[Error] Command <{cmd.command}> is not allowed for role "
                            f"{agent_type.value}.\n\n"
                        )
                        continue
                    executor = importlib.import_module(f"command_executors.{module_name}")

                    cmd_result = executor.execute(cmd.attributes, cmd.content, chat_context_state)

                    if cancel_event.is_set():
                        reason = get_cancel_reason(agent_id) or "Cancelled by user."
                        return _abort_agent("Cancel", f"[Error] Agent '{agent_id}' cancelled: {reason}", current_iter)

                    ui_bridge.emit(
                        "COMMAND_LOGGED",
                        {
                            "id": f"cmd_{uuid.uuid4().hex[:8]}",
                            "turn_id": turn_id,
                            "iteration": current_iter,
                            "timestamp": datetime.now().strftime("%H:%M:%S"),
                            "agent_id": agent_id,
                            "command_type": cmd.command,
                            "attributes": cmd.attributes,
                            "payload": cmd.raw,
                            "result_output": cmd_result,
                            "is_error": cmd_result.startswith("[Error]") or "DENIED" in cmd_result,
                        },
                    )

                    if cmd_result.startswith("[WAIT_FOR_AGENTS:"):
                        wait_mode = cmd_result.split(":")[1].rstrip("]")
                        continue

                    if cmd_result.startswith("[STATUS_DONE]"):
                        if chat_context_state["active_children"]:
                            active_ids = list(chat_context_state["active_children"].keys())
                            results_string += (
                                f"[System Error] Cannot <MarkDone> while child agents are still running in the background: "
                                f"{active_ids}. Use <WaitForAgents mode=\"all\" /> first.\n\n"
                            )
                            continue
                        is_done = True
                        final_result = cmd_result
                        break

                    results_string += f"--- Result of <{cmd.command}> ---\n{cmd_result}\n\n"

                except ModuleNotFoundError:
                    results_string += f"[Error] Command <{cmd.command}> does not exist or has no executor.\n"
                except Exception as e:
                    results_string += f"[Error] Failed to execute <{cmd.command}>: {str(e)}\n"

            env_res_str = final_result if is_done else results_string.strip()
            trace_events.append({
                "iteration": current_iter,
                "turn_id": turn_id,
                "llm_output": llm_output,
                "environment_results": env_res_str,
                "turn_cost_usd": round(turn_cost, 6),
                "turn_thinking_sec": round(turn_thinking_sec, 2),
                "prompt_chars": turn_prompt_chars,
                "llm_output_chars": len(llm_output or ""),
                "env_results_chars": len(env_res_str or ""),
                **turn_tokens,
            })

            if is_done:
                clean_final_output = (final_result or "").removeprefix("[STATUS_DONE]").strip()
                save_agent_trace(
                    chat_context_state, agent_id, agent_type, instructions,
                    dod, "success", past_iterations + current_iter, cumulative_cost, past_events + trace_events,
                    web_chat_id=web_chat_id,
                )
                save_global_trace(chat_context_state, final_status="success")
                ui_bridge.emit(
                    "AGENT_UPDATED",
                    {
                        "agent_id": agent_id,
                        "turn_id": turn_id,
                        "status": "completed",
                        "current_iteration": current_iter,
                        "cost_usd": round(cumulative_cost, 4),
                        "final_output": clean_final_output,
                    },
                )
                log(f"[{agent_type.value}:{agent_id}] Task Completed Successfully.", "success")
                return {"status": "success", "result": final_result}

            if wait_mode:
                if chat_context_state["active_children"]:
                    ui_bridge.emit("AGENT_UPDATED", {"agent_id": agent_id, "status": "waiting"})
                    wait_updates = drain_child_notifications(
                        chat_context_state,
                        block_mode=wait_mode,
                        cancel_event=cancel_event,
                    )
                    results_string += f"\n{wait_updates}"
                else:
                    results_string += "\n[System] <WaitForAgents> called, but no active child agents are running.\n"

            current_prompt = results_string

        save_agent_trace(
            chat_context_state, agent_id, agent_type, instructions,
            dod, "failed", past_iterations + max_iters, cumulative_cost, past_events + trace_events,
            web_chat_id=web_chat_id,
        )
        save_global_trace(chat_context_state, final_status="failed")
        ui_bridge.emit(
            "AGENT_UPDATED",
            {
                "agent_id": agent_id,
                "status": "failed",
                "current_iteration": max_iters,
                "cost_usd": round(cumulative_cost, 4),
                "error_line": f"Agent hit maximum iteration limit ({max_iters}/{max_iters}).",
            },
        )
        log(f"[{agent_type.value}:{agent_id}] HIT HARD ITERATION CAP ({max_iters}). Terminating loop.", "error")
        return {"status": "failed", "result": "[System Error] Agent hit the maximum iteration limit without completing the DoD."}

    except AgentCancelledError:
        reason = get_cancel_reason(agent_id) or "Cancelled by user."
        return _abort_agent("Cancel", f"[Error] Agent '{agent_id}' cancelled: {reason}", current_iter)
    except AgentThinkingTimeoutError:
        budget_label = f"{thinking_budget:.0f}s" if thinking_budget is not None else "configured limit"
        return _abort_agent(
            "Timeout",
            f"[Error] Agent '{agent_id}' exceeded its active thinking timeout ({budget_label}).",
            current_iter,
        )
    except RateLimitExhaustedError as exc:
        if exc.is_quota_exhausted:
            cancel_all_agents(reason=f"API quota/credits exhausted: {exc}")
        return _abort_agent(
            "RateLimit",
            f"[Error] Agent '{agent_id}' hit API rate limit / quota exhaustion: {exc}",
            current_iter,
        )
    except Exception as exc:
        return _abort_agent(
            "Error",
            f"[Error] Agent '{agent_id}' encountered an unhandled error: {type(exc).__name__}: {exc}",
            current_iter,
        )
    finally:
        # Keep the main orchestrator's AI Studio tab alive for instant follow-up turns;
        # close worker/sub-orchestrator tabs after autosave delay.
        if agent_id != "main":
            try:
                close_session(chat_history=chat_history)
            except Exception as exc:
                log(f"[Swarm] Failed to close web session tab for {agent_id}: {exc}", "debug")
        unregister_agent(agent_id)