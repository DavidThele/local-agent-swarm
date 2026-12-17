# === File: command_executors/chrome_exec.py ===
import os
import time
import subprocess
import urllib.request
import urllib.error
from pathlib import Path
from playwright.sync_api import (
    sync_playwright,
    Playwright,
    Browser,
    BrowserContext,
    Page,
    TimeoutError as PlaywrightTimeoutError,
)
from infrastructure.logging import log
from runtime import (
    CHROME_BINARY,
    CHROME_EXEC_CDP_PORT,
    CHROME_EXEC_LAUNCH_MAX_ATTEMPTS,
    CHROME_EXEC_PROFILE_DIR,
    CHROME_HEADLESS_DEFAULT,
)

# Global state to persist the browser connection across agent turns
_PLAYWRIGHT: Playwright | None = None
_BROWSER: Browser | None = None
_CONTEXT: BrowserContext | None = None
_PAGE: Page | None = None
_HEADLESS: bool = CHROME_HEADLESS_DEFAULT
_RUNNING_HEADLESS: bool | None = None


def get_headless() -> bool:
    return _HEADLESS


def set_headless(headless: bool) -> bool:
    global _HEADLESS, _RUNNING_HEADLESS
    new_val = bool(headless)
    if new_val == _HEADLESS:
        return _HEADLESS
    _HEADLESS = new_val
    if _RUNNING_HEADLESS is not None and _RUNNING_HEADLESS != new_val:
        try:
            if _BROWSER is not None and _BROWSER.is_connected():
                cdp = _BROWSER.new_browser_cdp_session()
                cdp.send("Browser.close")
        except Exception:
            pass
        shutdown()
        _RUNNING_HEADLESS = None
    return _HEADLESS

# Injected JS to clear old markers, find interactive elements, tag them with IDs, and draw overlays
DOM_SCRIPT = """
() => {
    document.querySelectorAll('.agent-overlay-label').forEach(e => e.remove());
    document.querySelectorAll('[data-agent-id]').forEach(e => {
        e.style.outline = '';
        e.removeAttribute('data-agent-id');
    });

    let idCounter = 1;
    const elements = [];
    const interactives = document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])');
    
    interactives.forEach(el => {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && window.getComputedStyle(el).visibility !== 'hidden') {
            const myId = idCounter++;
            el.setAttribute('data-agent-id', myId);
            el.style.outline = '2px solid rgba(255, 0, 0, 0.6)';
            
            const label = document.createElement('div');
            label.className = 'agent-overlay-label';
            label.innerText = myId;
            label.style.position = 'absolute';
            label.style.background = 'red';
            label.style.color = 'white';
            label.style.fontSize = '12px';
            label.style.fontWeight = 'bold';
            label.style.padding = '1px 3px';
            label.style.zIndex = '999999';
            label.style.top = (rect.top + window.scrollY) + 'px';
            label.style.left = (rect.left + window.scrollX) + 'px';
            document.body.appendChild(label);

            let text = (el.innerText || el.value || el.placeholder || el.getAttribute('aria-label') || '').substring(0, 60).replace(/\\n/g, ' ');
            elements.push(`[${myId}] <${el.tagName.toLowerCase()}> "${text.trim()}"`);
        }
    });
    return elements.join('\\n');
}
"""

def launch_chrome_if_needed():
    """Checks if the debug port is open. If not, spawns Chrome and waits for it to load."""
    global _RUNNING_HEADLESS
    port = CHROME_EXEC_CDP_PORT
    url = f"http://localhost:{port}/json/version"
    
    # Check if Chrome is already listening
    try:
        urllib.request.urlopen(url, timeout=1)
        return  # Already running
    except urllib.error.URLError:
        pass
        
    mode_label = "headless" if _HEADLESS else "headed"
    log(f"[Chrome] Starting new {mode_label} Chrome instance with agent profile...", "info")
    chrome_path = CHROME_BINARY
    profile_dir = str(CHROME_EXEC_PROFILE_DIR.expanduser())
    os.makedirs(profile_dir, exist_ok=True)
    
    cmd = [
        chrome_path,
        f"--remote-debugging-port={port}",
        f"--user-data-dir={profile_dir}",
        "--no-first-run",
        "--no-default-browser-check",
    ]
    if _HEADLESS:
        cmd.extend(["--headless=new", "--disable-gpu"])
    
    # Launch in the background
    subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL
    )
    
    # Poll until the debugger endpoint is responsive
    max_attempts = CHROME_EXEC_LAUNCH_MAX_ATTEMPTS
    for _ in range(max_attempts):
        try:
            urllib.request.urlopen(url, timeout=1)
            time.sleep(0.5)  # Give Playwright a moment to sync with the new process
            _RUNNING_HEADLESS = _HEADLESS
            log(f"[Chrome] Browser loaded and ready ({mode_label}).", "success")
            return
        except urllib.error.URLError:
            time.sleep(0.5)
            
    raise RuntimeError(f"Timed out waiting for Chrome to open debugging port {port}.")

def init_browser() -> Page:
    global _PLAYWRIGHT, _BROWSER, _CONTEXT, _PAGE
    if _PAGE is not None:
        return _PAGE

    launch_chrome_if_needed()

    log("[Chrome] Connecting to Chrome via CDP...", "info")
    try:
        _PLAYWRIGHT = sync_playwright().start()
        _BROWSER = _PLAYWRIGHT.chromium.connect_over_cdp(f"http://localhost:{CHROME_EXEC_CDP_PORT}")
        _CONTEXT = _BROWSER.contexts[0] if _BROWSER.contexts else _BROWSER.new_context()
        _PAGE = _CONTEXT.pages[0] if _CONTEXT.pages else _CONTEXT.new_page()
        return _PAGE
    except Exception as e:
        raise RuntimeError(f"Failed to connect to Chrome via Playwright: {e}")

def shutdown() -> None:
    """Cleanly detaches CDP browser and stops the Playwright driver subprocess."""
    global _PLAYWRIGHT, _BROWSER, _CONTEXT, _PAGE
    browser, playwright = _BROWSER, _PLAYWRIGHT
    _PLAYWRIGHT, _BROWSER, _CONTEXT, _PAGE = None, None, None, None
    if browser is not None:
        try:
            browser.close()
        except Exception:
            pass
    if playwright is not None:
        try:
            playwright.stop()
        except Exception:
            pass


def execute(attributes: dict, content: dict | str, context_state: dict) -> str:
    global _PAGE, _BROWSER, _PLAYWRIGHT, _CONTEXT
    
    action = attributes.get("action", "").lower()
    if not action:
        return "[Error] Chrome command requires an 'action' attribute (navigate, click, type, scroll, close)."
        
    if action == "close":
        if _BROWSER is not None:
            _BROWSER.close()
        if _PLAYWRIGHT is not None:
            _PLAYWRIGHT.stop()
        _PLAYWRIGHT, _BROWSER, _CONTEXT, _PAGE = None, None, None, None
        return "[Success] Chrome session detached."

    try:
        page = init_browser()
    except RuntimeError as e:
        return f"[Error] {e}"

    result_msg = ""
    
    try:
        if action == "navigate":
            url = attributes.get("url")
            if not url:
                return "[Error] Navigate requires a 'url' attribute."
            if not url.startswith("http"):
                url = "https://" + url
            page.goto(url, wait_until="domcontentloaded")
            try:
                page.wait_for_load_state("networkidle", timeout=4000)
            except PlaywrightTimeoutError:
                pass
            result_msg = f"Navigated to {url}"
            
        elif action == "click":
            target_id = attributes.get("target_id")
            if not target_id:
                return "[Error] Click requires a 'target_id'."
            locator = page.locator(f"[data-agent-id='{target_id}']")
            if locator.count() == 0:
                return f"[Error] Element ID {target_id} not found."
            locator.first.click()
            try:
                page.wait_for_load_state("networkidle", timeout=3000)
            except PlaywrightTimeoutError:
                pass
            result_msg = f"Clicked element [{target_id}]"

        elif action == "type":
            target_id = attributes.get("target_id")
            if isinstance(content, dict):
                text = content.get("Text", "")
                if isinstance(text, list):
                    text = text[0]
            else:
                text = str(content)
                
            if not target_id:
                return "[Error] Type requires a 'target_id'."
            locator = page.locator(f"[data-agent-id='{target_id}']")
            if locator.count() == 0:
                return f"[Error] Element ID {target_id} not found."
            locator.first.fill(text)
            result_msg = f"Typed text into element [{target_id}]"
            
        elif action == "scroll":
            direction = attributes.get("direction", "down")
            if direction == "down":
                page.mouse.wheel(0, 800)
            else:
                page.mouse.wheel(0, -800)
            time.sleep(0.5)
            result_msg = f"Scrolled {direction}"
            
        else:
            return f"[Error] Unknown action '{action}'"

        # Extract ID-based DOM
        dom_string = page.evaluate(DOM_SCRIPT)
        
        # Save screenshot
        chat_dir = Path(context_state.get("local_chat_dir", ".agents/chats/default"))
        chat_dir.mkdir(parents=True, exist_ok=True)
        screenshot_path = chat_dir / f"chrome_{int(time.time())}.png"
        page.screenshot(path=str(screenshot_path))
        context_state["last_chrome_screenshot"] = str(screenshot_path)
        
        return f"[Success] {result_msg}\n\n=== INTERACTIVE DOM ELEMENTS ===\n{dom_string}\n"

    except Exception as e:
        return f"[Error] Chrome action '{action}' failed: {str(e)}"