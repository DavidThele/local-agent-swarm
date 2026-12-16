#!/usr/bin/env python3
"""Builds and installs the lightweight native 'Local Agent Swarm.app' macOS bundle."""

from __future__ import annotations

import argparse
import os
import plistlib
import shutil
import stat
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parents[1]
APP_NAME = "Local Agent Swarm"
BUNDLE_ID = "com.davidthele.local-agent-swarm"
EXECUTABLE_NAME = "LocalAgentSwarm"


def _find_acorn_png() -> Path | None:
    candidates = [
        REPO_ROOT / "swarm-widget-ui" / "public" / "sprites" / "acorn.png",
        REPO_ROOT / "swarm-widget-ui" / "dist" / "sprites" / "acorn.png",
    ]
    return next((p for p in candidates if p.exists()), None)


def _render_master_icon(acorn_path: Path, size: int = 1024) -> Image.Image:
    """Renders a crisp macOS dark squircle icon with the acorn sprite centered."""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)

    inset = int(size * 0.07)
    radius = int(size * 0.19)
    border_w = max(2, int(size * 0.012))

    # Dark monochrome rounded-rect matching the app palette (#111114 with #383842 stroke)
    draw.rounded_rectangle(
        [inset, inset, size - inset, size - inset],
        radius=radius,
        fill=(17, 17, 20, 255),
        outline=(56, 56, 66, 255),
        width=border_w,
    )

    sprite = Image.open(acorn_path).convert("RGBA")
    max_dim = int(size * 0.62)
    scale = min(max_dim / sprite.width, max_dim / sprite.height)
    new_w = max(1, int(round(sprite.width * scale)))
    new_h = max(1, int(round(sprite.height * scale)))
    resized = sprite.resize((new_w, new_h), Image.Resampling.NEAREST)

    offset = ((size - new_w) // 2, (size - new_h) // 2)
    canvas.alpha_composite(resized, dest=offset)
    return canvas


def _build_icns(acorn_path: Path, output_icns: Path) -> bool:
    master = _render_master_icon(acorn_path, size=1024)
    icon_sizes = [
        (16, "icon_16x16.png"),
        (32, "icon_16x16@2x.png"),
        (32, "icon_32x32.png"),
        (64, "icon_32x32@2x.png"),
        (128, "icon_128x128.png"),
        (256, "icon_128x128@2x.png"),
        (256, "icon_256x256.png"),
        (512, "icon_256x256@2x.png"),
        (512, "icon_512x512.png"),
        (1024, "icon_512x512@2x.png"),
    ]

    with tempfile.TemporaryDirectory() as tmpdir:
        iconset_dir = Path(tmpdir) / "AppIcon.iconset"
        iconset_dir.mkdir(parents=True, exist_ok=True)
        for px, filename in icon_sizes:
            img = master.resize((px, px), Image.Resampling.LANCZOS)
            img.save(iconset_dir / filename, format="PNG")

        res = subprocess.run(
            ["iconutil", "-c", "icns", str(iconset_dir), "-o", str(output_icns)],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0:
            print(f"[Warning] iconutil failed: {res.stderr.strip()}")
            return False
    return True


def _write_launcher(launcher_path: Path) -> None:
    repo_str = str(REPO_ROOT)
    script = f"""#!/bin/zsh
set -euo pipefail

# Ensure Homebrew, uv, node, and user tools are on PATH when launched from Finder/Dock/Raycast
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin:${{PATH:-}}"

REPO_ROOT="{repo_str}"
LOG_DIR="$HOME/.agents/logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/swarm_gui.log"

cd "$REPO_ROOT"

if [[ -x "$REPO_ROOT/.venv/bin/python" ]]; then
  exec "$REPO_ROOT/.venv/bin/python" "$REPO_ROOT/swarm_gui.py" >> "$LOG_FILE" 2>&1
elif command -v uv >/dev/null 2>&1; then
  exec uv run "$REPO_ROOT/swarm_gui.py" >> "$LOG_FILE" 2>&1
else
  exec /usr/bin/env python3 "$REPO_ROOT/swarm_gui.py" >> "$LOG_FILE" 2>&1
fi
"""
    launcher_path.write_text(script, encoding="utf-8")
    current_mode = launcher_path.stat().st_mode
    launcher_path.chmod(current_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def _write_info_plist(plist_path: Path, has_icon: bool) -> None:
    plist_data = {
        "CFBundleName": APP_NAME,
        "CFBundleDisplayName": APP_NAME,
        "CFBundleIdentifier": BUNDLE_ID,
        "CFBundleVersion": "1.0.0",
        "CFBundleShortVersionString": "1.0.0",
        "CFBundleExecutable": EXECUTABLE_NAME,
        "CFBundlePackageType": "APPL",
        "LSMinimumSystemVersion": "13.0",
        "NSHighResolutionCapable": True,
        "NSAppTransportSecurity": {
            "NSAllowsLocalNetworking": True,
        },
    }
    if has_icon:
        plist_data["CFBundleIconFile"] = "AppIcon"

    with open(plist_path, "wb") as f:
        plistlib.dump(plist_data, f)


def build_app(dest_dir: Path) -> Path:
    dest_dir.mkdir(parents=True, exist_ok=True)
    app_bundle = dest_dir / f"{APP_NAME}.app"

    if app_bundle.exists():
        shutil.rmtree(app_bundle)

    contents_dir = app_bundle / "Contents"
    macos_dir = contents_dir / "MacOS"
    resources_dir = contents_dir / "Resources"
    macos_dir.mkdir(parents=True, exist_ok=True)
    resources_dir.mkdir(parents=True, exist_ok=True)

    has_icon = False
    acorn_path = _find_acorn_png()
    if acorn_path is not None:
        has_icon = _build_icns(acorn_path, resources_dir / "AppIcon.icns")

    _write_launcher(macos_dir / EXECUTABLE_NAME)
    _write_info_plist(contents_dir / "Info.plist", has_icon=has_icon)

    # Ad-hoc sign so macOS LaunchServices/Spotlight/Dock treat the bundle cleanly
    subprocess.run(
        ["codesign", "--force", "--deep", "--sign", "-", str(app_bundle)],
        capture_output=True,
        text=True,
    )

    # Touch bundle so Finder/Raycast refreshes the icon cache immediately
    os.utime(app_bundle, None)
    return app_bundle


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Local Agent Swarm.app for macOS.")
    parser.add_argument(
        "--dest",
        type=Path,
        default=None,
        help="Destination folder (defaults to /Applications, falling back to ~/Applications).",
    )
    args = parser.parse_args()

    if args.dest is not None:
        dest = args.dest.expanduser().resolve()
    else:
        sys_apps = Path("/Applications")
        dest = sys_apps if os.access(sys_apps, os.W_OK) else (Path.home() / "Applications")

    bundle = build_app(dest)
    print(f"[Success] Installed macOS app bundle at: {bundle}")


if __name__ == "__main__":
    main()
