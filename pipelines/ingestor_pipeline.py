import threading
from datetime import datetime
from pathlib import Path
from typing import Callable
from xml.sax.saxutils import escape
from db.db_manager import add_chunk, delete_chunk, search_similar_chunks
from infrastructure.logging import log
from infrastructure.parser import parse_llm_output
from infrastructure.prompt_router import close_session, send_prompt
from runtime import (
    INGESTOR_MODEL,
    N_INGESTION_SEARCH_RESULTS as N_SEARCH_RESULTS,
)


def load_system_prompt() -> str:
    """Loads ingestor instructions from the global workspace or repository."""
    global_path = Path.home() / ".agents" / "prompts" / "ingestor_instructions.md"
    prompt_path = (
        global_path
        if global_path.exists()
        else Path(__file__).resolve().parents[1] / "prompts" / "ingestor_instructions.md"
    )

    if not prompt_path.exists():
        raise FileNotFoundError(
            f"Ingestor instructions not found at {global_path} or {prompt_path}"
        )

    with open(prompt_path, "r", encoding="utf-8") as f:
        return f.read()


def _extract_cost(cost_obj) -> float:
    if isinstance(cost_obj, dict):
        return float(cost_obj.get("total_cost", 0.0) or 0.0)
    if isinstance(cost_obj, (int, float)):
        return float(cost_obj)
    return 0.0


def process_telemetry(
    raw_log: str,
    *,
    model: str | None = None,
    backend: str | None = None,
    thinking_level: str | None = None,
    cancel_event: threading.Event | None = None,
    progress_callback: Callable[[str, str], None] | None = None,
) -> dict:
    """
    Executes the two-phase memory ingestion pipeline.
    Returns summary metrics: {extracted, added, deleted, cost_usd, cancelled}.
    """
    def _emit(msg: str, level: str = "info") -> None:
        log(msg, level)
        if progress_callback:
            try:
                progress_callback(msg, level)
            except Exception:
                pass

    resolved_model = (model or "").strip() or INGESTOR_MODEL
    resolved_backend = (backend or "").strip().lower() or None
    resolved_thinking = (thinking_level or "").strip() or None
    if resolved_thinking and resolved_thinking.lower() == "default":
        resolved_thinking = None

    sys_prompt = load_system_prompt()
    total_cost = 0.0
    history1 = None

    try:
        if cancel_event and cancel_event.is_set():
            _emit("[Ingestor] Cancelled before Phase 1.", "warning")
            return {"extracted": 0, "added": 0, "deleted": 0, "cost_usd": 0.0, "cancelled": True}

        # ==========================================
        # PHASE 1: Extraction
        # ==========================================
        _emit(
            f"[Ingestor] Phase 1: Extracting raw facts "
            f"(model={resolved_model}, backend={resolved_backend or 'default'}, "
            f"thinking={resolved_thinking or 'default'})...",
            "info",
        )

        phase1_prompt = f"{sys_prompt}\n\n=== RAW TELEMETRY LOG ===\n{raw_log}\n\nExecute Phase 1."

        output1, history1, cost1 = send_prompt(
            prompt_text=phase1_prompt,
            model=resolved_model,
            thinking_level=resolved_thinking,
            cancel_event=cancel_event,
            backend=resolved_backend,
        )
        total_cost += _extract_cost(cost1)

        log(f"[Ingestor] Phase 1 output: {output1}\n", "data")

        if cancel_event and cancel_event.is_set():
            _emit("[Ingestor] Cancelled after Phase 1.", "warning")
            return {
                "extracted": 0,
                "added": 0,
                "deleted": 0,
                "cost_usd": round(total_cost, 6),
                "cancelled": True,
            }

        commands1 = parse_llm_output(output1)

        new_chunks = []
        for cmd in commands1:
            if cmd.command == "ExtractChunk":
                if isinstance(cmd.content, dict) and "Text" in cmd.content:
                    text_val = cmd.content["Text"]
                    chunk_str = text_val[0] if isinstance(text_val, list) else text_val
                    if chunk_str:
                        new_chunks.append(chunk_str)
                elif isinstance(cmd.content, str) and cmd.content.strip():
                    new_chunks.append(cmd.content.strip())

        if not new_chunks:
            _emit("[Ingestor] No actionable chunks extracted from log.", "warning")
            return {
                "extracted": 0,
                "added": 0,
                "deleted": 0,
                "cost_usd": round(total_cost, 6),
                "cancelled": False,
            }

        _emit(
            f"[Ingestor] Extracted {len(new_chunks)} distinct chunk(s). Querying ChromaDB for context...",
            "info",
        )

        # ==========================================
        # PHASE 2: Semantic Synthesis
        # ==========================================
        comparisons_xml = ""
        for chunk_index, chunk_text in enumerate(new_chunks, start=1):
            similar_chunks = search_similar_chunks(chunk_text, n_results=N_SEARCH_RESULTS)

            comparisons_xml += f'<Compare chunk_index="{chunk_index}">\n'
            for sim in similar_chunks:
                existing_text = escape(str(sim["text"]))
                comparisons_xml += f'    <Existing id="{sim["id"]}">{existing_text}</Existing>\n'
            comparisons_xml += "</Compare>\n\n"

        _emit("[Ingestor] Phase 2: Synthesizing memory constraints...", "info")

        phase2_prompt = (
            "Execute Phase 2 (Synthesis & Database Management). Read the Phase 1 extraction XML from "
            "the preceding model message in conversation history. Use that response as the source for "
            "each new chunk; the new request below contains only comparison data. Each <Compare chunk_index=\"N\"> "
            "corresponds to the Nth <ExtractChunk> from Phase 1. Reconcile each new chunk with its "
            "listed existing records, then emit the required database commands.\n\n"
            f"{comparisons_xml}"
        )

        output2, _, cost2 = send_prompt(
            prompt_text=phase2_prompt,
            model=resolved_model,
            chat_history=history1,
            thinking_level=resolved_thinking,
            cancel_event=cancel_event,
            backend=resolved_backend,
        )
        total_cost += _extract_cost(cost2)

        log(f"[Ingestor] Phase 2 output: {output2}\n", "data")

        commands2 = parse_llm_output(output2)

        # ==========================================
        # EXECUTION: Database Modifications
        # ==========================================
        deleted_count = 0
        added_count = 0

        for cmd in commands2:
            if cmd.command == "DeleteChunk":
                chunk_id = cmd.attributes.get("id")
                if chunk_id:
                    try:
                        delete_chunk(chunk_id)
                        deleted_count += 1
                        _emit(f"[Ingestor] Deleted old chunk: {chunk_id}", "success")
                    except Exception as e:
                        _emit(f"[Ingestor] Failed to delete chunk {chunk_id}: {e}", "error")

            elif cmd.command == "CommitChunk":
                text = ""
                metadata = {"timestamp": datetime.now().isoformat()}

                if isinstance(cmd.content, dict) and "Text" in cmd.content:
                    text_val = cmd.content["Text"]
                    text = text_val[0] if isinstance(text_val, list) else text_val
                elif isinstance(cmd.content, str):
                    text = cmd.content

                if text:
                    try:
                        new_id = add_chunk(text, metadata)
                        added_count += 1
                        _emit(f"[Ingestor] Added new synthesized chunk: {new_id}", "success")
                    except Exception as e:
                        _emit(f"[Ingestor] Failed to add chunk: {e}", "error")

        _emit(
            f"[Ingestor] Pipeline complete. Extracted: {len(new_chunks)} | Added: {added_count} | Deleted: {deleted_count}",
            "success",
        )
        return {
            "extracted": len(new_chunks),
            "added": added_count,
            "deleted": deleted_count,
            "cost_usd": round(total_cost, 6),
            "cancelled": False,
        }
    finally:
        if history1 is not None:
            try:
                close_session(chat_history=history1)
            except Exception:
                pass


if __name__ == "__main__":
    sample_scrubbed_log = """
    User navigated to https://github.com/JumboCode/jumbocode-ui
    User opened terminal.
    Type: git checkout -b feature/ticket-123
    Type: npm install tailwindcss
    User opened VSCode.
    """

    process_telemetry(sample_scrubbed_log)
