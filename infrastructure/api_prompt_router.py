import os
import random
import threading
import time

from google import genai
from google.genai import types
from google.genai.errors import APIError
from infrastructure.logging import log
from infrastructure.models import (  # noqa: F401 - re-exported for callers importing constants from here
    GEMINI_3_1_FLASH_LITE,
    get_resolved_pricing,
)
from runtime import (
    API_RATE_LIMIT_JITTER_RATIO,
    API_RATE_LIMIT_RETRY_DELAYS,
    VERTEX_AI_LOCATION,
)

# Resolve active pricing table at import time
pricing = get_resolved_pricing()

project = os.environ.get("GOOGLE_CLOUD_PROJECT")

client = genai.Client(vertexai=True, project=project, location=VERTEX_AI_LOCATION)


class RateLimitExhaustedError(RuntimeError):
    """Raised when API retries for 429 RESOURCE_EXHAUSTED are exhausted."""

    def __init__(self, message: str, *, is_quota_exhausted: bool = False):
        super().__init__(message)
        self.is_quota_exhausted = is_quota_exhausted


def _is_hard_quota_error(error_text: str) -> bool:
    low = (error_text or "").lower()
    hard_markers = (
        "billing",
        "credit",
        "insufficient",
        "spending cap",
        "budget",
        "free_tier",
        "daily limit",
        "per_day",
        "perday",
    )
    return any(m in low for m in hard_markers)


class ApiPromptRouter:
    """Routes prompts to Gemini via the Google Cloud Vertex AI API."""

    def __init__(self, genai_client=None, pricing_table=None):
        self.client = genai_client or client
        self.pricing = pricing_table if pricing_table is not None else pricing

    def send_prompt(
        self,
        prompt_text,
        model=GEMINI_3_1_FLASH_LITE,
        chat_history=None,
        print_cost=True,
        image_data=None,
        media_files=None,
        google_search=False,
        thinking_level=None,
        cancel_event: threading.Event | None = None,
    ):
        if cancel_event and cancel_event.is_set():
            raise InterruptedError("Prompt cancelled before dispatch.")

        if chat_history is None:
            chat_history = []

        prompt_parts = []

        # Allow passing pre-uploaded files (like screen recording videos)
        if media_files:
            prompt_parts.extend(media_files)

        prompt_parts.append(types.Part.from_text(text=prompt_text))

        if isinstance(image_data, list):
            for label, image_bytes in image_data:
                prompt_parts.append(types.Part.from_text(text=f"Screenshot of {label}:"))
                prompt_parts.append(types.Part.from_bytes(data=image_bytes, mime_type="image/png"))
        elif image_data:
            prompt_parts.append(types.Part.from_bytes(data=image_data, mime_type="image/png"))

        chat_history.append(types.Content(role="user", parts=prompt_parts))

        delays = list(API_RATE_LIMIT_RETRY_DELAYS)
        response = None

        config_kwargs: dict = {}
        if google_search:
            config_kwargs["tools"] = [types.Tool(google_search=types.GoogleSearch())]
        if thinking_level:
            try:
                config_kwargs["thinking_config"] = types.ThinkingConfig(
                    thinking_level=thinking_level.strip().upper().replace(" ", "_")
                )
            except Exception as exc:
                log(
                    f"[Router] Ignoring unsupported API thinking_level={thinking_level!r}: {exc}",
                    "debug",
                )

        config: types.GenerateContentConfig | None = (
            types.GenerateContentConfig(**config_kwargs) if config_kwargs else None
        )

        for attempt, delay in enumerate(delays, start=1):
            if cancel_event and cancel_event.is_set():
                raise InterruptedError("Prompt cancelled.")
            try:
                log(f"Calling generate_content with model = {repr(model)}", "debug")
                response = self.client.models.generate_content(
                    model=model,
                    contents=chat_history,
                    config=config,
                )
                break
            except APIError as e:
                err_text = str(e)
                if getattr(e, "code", None) == 429 or "429" in err_text or "RESOURCE_EXHAUSTED" in err_text:
                    detail = err_text.splitlines()[0][:240]
                    jitter = random.uniform(0.0, API_RATE_LIMIT_JITTER_RATIO)
                    sleep_sec = round(delay * (1.0 + jitter), 2)
                    log(
                        f"[Router] 429 RESOURCE_EXHAUSTED on attempt {attempt}/{len(delays)} ({detail}). "
                        f"Sleeping for {sleep_sec:.1f}s (base {delay}s + {jitter * 100:.0f}% jitter)...",
                        "warning",
                    )
                    if cancel_event:
                        if cancel_event.wait(sleep_sec):
                            raise InterruptedError("Prompt cancelled during retry backoff.")
                    else:
                        time.sleep(sleep_sec)
                else:
                    raise
        else:
            if cancel_event and cancel_event.is_set():
                raise InterruptedError("Prompt cancelled.")
            try:
                log(f"Final retry calling generate_content with model = {repr(model)}", "debug")
                response = self.client.models.generate_content(
                    model=model,
                    contents=chat_history,
                    config=config,
                )
            except APIError as e:
                err_text = str(e)
                if getattr(e, "code", None) == 429 or "429" in err_text or "RESOURCE_EXHAUSTED" in err_text:
                    delays_str = ", ".join(f"{d}s" for d in delays)
                    detail = err_text.splitlines()[0][:240]
                    msg = f"Exceeded retry attempts ({delays_str}) due to 429 RESOURCE_EXHAUSTED: {detail}"
                    log(f"[Router] {msg}", "error")
                    raise RateLimitExhaustedError(
                        msg,
                        is_quota_exhausted=_is_hard_quota_error(err_text),
                    ) from e
                raise

        usage = response.usage_metadata
        input_tokens = (usage.prompt_token_count or 0) if usage else 0
        output_tokens = (usage.candidates_token_count or 0) if usage else 0
        thinking_tokens = (getattr(usage, "thoughts_token_count", 0) or 0) if usage else 0

        model_rates = self.pricing.get(model, {"input": 0.0, "output": 0.0, "thinking": 0.0})
        input_cost = (input_tokens / 1e6) * model_rates["input"]
        output_cost = (output_tokens / 1e6) * model_rates["output"]
        thinking_cost = (thinking_tokens / 1e6) * model_rates["thinking"]
        total_cost = input_cost + output_cost + thinking_cost

        cost = {
            "input_cost": input_cost,
            "output_cost": output_cost,
            "thinking_cost": thinking_cost,
            "total_cost": total_cost,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "thinking_tokens": thinking_tokens,
            "total_tokens": input_tokens + output_tokens + thinking_tokens,
        }

        if print_cost:
            log(f"[Router] Model: {model}", "debug")
            log(f"[Router] Input tokens: {input_tokens}", "debug")
            log(f"[Router] Output tokens: {output_tokens}", "debug")
            log(f"[Router] Thinking tokens: {thinking_tokens}", "debug")
            log(f"[Router] Total tokens: {input_tokens + output_tokens + thinking_tokens}", "debug")
            log(f"[Router] Input cost: ${input_cost:.6f}", "debug")
            log(f"[Router] Output cost: ${output_cost:.6f}", "debug")
            log(f"[Router] Thinking cost: ${thinking_cost:.6f}", "debug")
            log(f"[Router] Total cost: ${total_cost:.6f}", "debug")
            if total_cost > 0.05:
                log(f"[Router] Cost warning: ${total_cost:.6f} exceeds $0.05 threshold.", "error")
            elif total_cost > 0.01:
                log(f"[Router] Cost notice: ${total_cost:.6f} exceeds $0.01 threshold.", "warning")

        if response.text is None:
            log("[Router] Warning: Received empty response from model.", "warning")
            response_text = ""
        else:
            response_text = response.text

        chat_history.append(
            types.Content(
                role="model",
                parts=[types.Part.from_text(text=response_text)],
            )
        )

        return response_text, chat_history, cost