import os
import shlex
import subprocess
import time
from pathlib import Path
from infrastructure import ui_bridge
from infrastructure.logging import log
from infrastructure.concurrency import (
    TERMINAL_LOCK,
    register_subprocess,
    terminate_process_group,
    unregister_subprocess,
)

from runtime import (
    BASELINE_ZSH_BLACKLIST as BASELINE_BLACKLIST,
    DEFAULT_ZSH_TIMEOUT_SECONDS,
)

def load_security_list(filepath: Path) -> set:
    """
    Parses a markdown configuration file to extract a set of commands/operators.
    Ignores headers, empty lines, descriptions, and markdown bullet points.
    """
    items = set()
    if not filepath.exists():
        log(f"[Zsh] Security file not found: {filepath}", "warning")
        return items

    with open(filepath, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()

            if not line or line.startswith("#") or line.lower().startswith("this file"):
                continue

            if line.startswith("- ") or line.startswith("* "):
                line = line[2:].strip()

            if line:
                items.add(line)

    return items

def resolve_security_file(filename: str) -> Path:
    global_path = Path.home() / ".agents" / "config" / filename
    if global_path.exists():
        return global_path
    return Path(__file__).resolve().parents[1] / "config" / filename

def execute(attributes: dict, content: dict | str, context_state: dict) -> str:
    if isinstance(content, dict):
        cmd_string = content.get("Command", "").strip()
    else:
        cmd_string = str(content).strip()
    try:
        timeout = int(attributes.get("timeout", DEFAULT_ZSH_TIMEOUT_SECONDS))
    except (TypeError, ValueError):
        return "[Error] Zsh timeout must be an integer."
    if timeout <= 0:
        return "[Error] Zsh timeout must be greater than zero."

    if not cmd_string:
        return "[Error] No command provided."

    whitelist_path = resolve_security_file("cmd_whitelist.md")
    blacklist_path = resolve_security_file("cmd_blacklist.md")

    WHITELIST = load_security_list(whitelist_path)
    BLACKLIST = load_security_list(blacklist_path) | BASELINE_BLACKLIST

    # Separate symbolic shell operators from plain command-name blacklist entries
    symbolic_blacklist = {op for op in BLACKLIST if not op.replace("_", "").replace("-", "").isalnum()}
    word_blacklist = BLACKLIST - symbolic_blacklist

    matched_shell_ops = [op for op in sorted(symbolic_blacklist) if op in cmd_string]
    shlex_error: ValueError | None = None
    try:
        command_args = shlex.split(cmd_string)
    except ValueError as exc:
        shlex_error = exc
        command_args = cmd_string.split()

    if not command_args:
        return "[Error] No command provided."

    if shlex_error is not None and not matched_shell_ops:
        return f"[Error] Invalid shell command syntax: {shlex_error}"

    base_cmd = command_args[0]
    matched_word_blacklist = [w for w in sorted(word_blacklist) if w in command_args]
    matched_blacklisted = matched_shell_ops + matched_word_blacklist

    def _format_op_label(op: str) -> str:
        if op == "\n":
            return "newline"
        if op == "\r":
            return "carriage-return"
        return op

    needs_approval = bool(matched_blacklisted) or (base_cmd not in WHITELIST)
    if needs_approval:
        from infrastructure import hud_client

        if matched_blacklisted:
            ops_display = ", ".join(_format_op_label(op) for op in matched_blacklisted)
            prompt_text = (
                f"Command contains blacklisted operator/token ({ops_display}). Approve execution?"
            )
            cli_reason = f"contains blacklisted operator/token ({ops_display})"
        else:
            prompt_text = f"Command '{base_cmd}' is not in cmd_whitelist.md. Approve execution?"
            cli_reason = f"'{base_cmd}' is not whitelisted"

        if ui_bridge.is_ui_active():
            res = ui_bridge.request_hitl(
                agent_id=context_state.get("worker_id", "worker"),
                blocker_type="Security",
                prompt_text=prompt_text,
                command_preview=cmd_string,
            )
            if res.get("action") != "approve":
                return "[System] Command execution denied by user."
        elif not hud_client.is_hud_modal_disabled():
            res = hud_client.request_hitl_modal(
                agent_id=context_state.get("worker_id", "worker"),
                blocker_type="Security",
                prompt_text=prompt_text,
                command_preview=cmd_string,
            )
            if res.get("action") != "approve":
                return "[System] Command execution denied by user."
        else:
            with TERMINAL_LOCK:
                approval = input(
                    f"\n[SECURITY ALERT] Command {cli_reason}. Approve execution?\n"
                    f"Command: {cmd_string}\n(Y/N): "
                )
            if approval.strip().lower() != "y":
                return "[System] Command execution denied by user."

    # Execute inside the active workspace_root (interruptible via cancel_event)
    cancel_event = context_state.get("cancel_event")
    if cancel_event and cancel_event.is_set():
        return "[Error] Command cancelled by user."

    # Use zsh -c only when the user explicitly approved a command containing shell operators
    if matched_shell_ops:
        shell_bin = "/bin/zsh" if Path("/bin/zsh").exists() else "/bin/sh"
        popen_args = [shell_bin, "-c", cmd_string]
    else:
        popen_args = command_args

    proc = None
    try:
        proc = subprocess.Popen(
            popen_args,
            shell=False,
            cwd=context_state.get("workspace_root") or None,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=(os.name == "posix"),
        )
        register_subprocess(proc)
        deadline = time.monotonic() + timeout
        while proc.poll() is None:
            if cancel_event and cancel_event.is_set():
                terminate_process_group(proc, grace_seconds=1.5)
                return "[Error] Command cancelled by user."
            if time.monotonic() >= deadline:
                terminate_process_group(proc, grace_seconds=1.5)
                return f"[Error] Command timed out after {timeout} seconds."
            time.sleep(0.05)

        stdout_raw, stderr_raw = proc.communicate()
        stdout = (stdout_raw or "").strip()
        stderr = (stderr_raw or "").strip()

        output = []
        if proc.returncode != 0:
            output.append(f"[Error] Command exited with status {proc.returncode}.")
        if stdout:
            output.append(f"STDOUT:\n{stdout}")
        if stderr:
            output.append(f"STDERR:\n{stderr}")

        return "\n".join(output) if output else "[System] Command executed successfully with no output."

    except Exception as e:
        if proc and proc.poll() is None:
            terminate_process_group(proc, grace_seconds=1.0)
        return f"[Error] Execution failed: {str(e)}"
    finally:
        if proc is not None:
            unregister_subprocess(proc)