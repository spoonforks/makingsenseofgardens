"""Install and run the Backyard Dashboard shortcut on Raspberry Pi OS."""

import argparse
from http.client import HTTPException
from ipaddress import IPv4Address
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
from urllib.request import ProxyHandler, build_opener

from sensor_readings import DEFAULT_DATABASE


ROOT = Path(__file__).resolve().parent
STATE = DEFAULT_DATABASE.parent
DASHBOARD = "http://127.0.0.1:8000"
LOCAL_HTTP = build_opener(ProxyHandler({}))


def desktop_arg(value):
    # Desktop entries unescape backslashes before processing quoted Exec arguments.
    escaped = "".join("\\" + char if char in '\\"`$' else char for char in str(value))
    return '"' + escaped.replace("\\", "\\\\").replace("%", "%%") + '"'


def install(bind):
    shortcut = Path.home() / "Desktop" / "backyard-dashboard.desktop"
    shortcut.parent.mkdir(parents=True, exist_ok=True)
    command = " ".join(map(desktop_arg, (sys.executable, Path(__file__).resolve(), "--bind", bind)))
    shortcut.write_text(
        "[Desktop Entry]\n"
        "Type=Application\n"
        "Name=Backyard Dashboard\n"
        "Icon=applications-science\n"
        f"Exec={command}\n"
        "Terminal=true\n",
        encoding="utf-8",
    )
    shortcut.chmod(0o755)
    print(f"Installed Backyard Dashboard on your desktop ({shortcut}).")


def ready(url, is_expected_service):
    try:
        with LOCAL_HTTP.open(url, timeout=1) as response:
            payload = json.load(response)
    except (OSError, HTTPException, ValueError):
        return False
    return isinstance(payload, dict) and is_expected_service(payload)


def start_service(name, arguments, url, is_expected_service):
    if ready(url, is_expected_service):
        return

    log_path = STATE / f"{name}.log"
    with log_path.open("a", encoding="utf-8") as log:
        process = subprocess.Popen(
            [sys.executable, *arguments], cwd=ROOT, stdin=subprocess.DEVNULL,
            stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
        )
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if ready(url, is_expected_service):
            return
        if process.poll() is not None:
            break
        time.sleep(0.15)
    if process.poll() is None:
        process.terminate()
        process.wait(timeout=3)
    raise RuntimeError(f"Could not start {name}. See {log_path} for details.")


def launch(bind):
    # Prevent a second tap from launching duplicate servers during startup.
    from fcntl import LOCK_EX, flock

    browser = shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("xdg-open")
    if browser is None:
        raise RuntimeError("Chromium or a default desktop browser is required.")

    STATE.mkdir(parents=True, exist_ok=True)
    with (STATE / "launcher.lock").open("a") as lock:
        flock(lock, LOCK_EX)
        start_service(
            "dashboard", ["serve_dashboard.py"],
            DASHBOARD + "/api/sensors/readings?since=9999999999999",
            lambda payload: "latest" in payload and isinstance(payload.get("readings"), list),
        )
        # Bind receivers to 0.0.0.0 so they never crash with Errno 99 if Wi-Fi
        # is still connecting at boot or the Pi receives a different IPv4 address.
        start_service(
            "sensor-receiver", ["receive_sensors.py", "--bind", "0.0.0.0"],
            "http://127.0.0.1:8002/health",
            lambda payload: payload.get("service") == "garden-sensor-receiver",
        )
        start_service(
            "camera-receiver", ["receive_camera.py", "--bind", "0.0.0.0"],
            "http://127.0.0.1:8003/health",
            lambda payload: payload.get("service") == "garden-camera-receiver",
        )
        start_service(
            "audio-receiver", ["receive_audio.py", "--bind", "0.0.0.0"],
            "http://127.0.0.1:8004/health",
            lambda payload: payload.get("service") == "garden-audio-receiver",
        )

    subprocess.Popen([browser, DASHBOARD + "/"], stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", default="0.0.0.0", type=IPv4Address, help="Optional bind address (receivers listen on 0.0.0.0)")
    parser.add_argument("--install", action="store_true", help="Create the desktop shortcut")
    args = parser.parse_args()
    try:
        if args.install:
            install(str(args.bind))
        else:
            launch(str(args.bind))
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(error, file=sys.stderr)
        if sys.stdin.isatty():
            input("Press Enter to close this window.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
