"""Store and read ESP32-CAM state and bird snapshots in ~/.backyard-dashboard/camera."""

from datetime import datetime, timezone
import json
from pathlib import Path
import re
import threading


DEFAULT_CAMERA_DIR = Path.home() / ".backyard-dashboard" / "camera"
VALID_FILENAME = re.compile(r"^[A-Za-z0-9._-]+\.jpg\Z")
MAX_SNAPSHOTS = 60
STALE_STREAM_SECONDS = 720  # Auto-clear live flag after 12 min if camera loses power

_lock = threading.Lock()


def _default_state():
    return {
        "live": False,
        "device_id": "garden-esp32-cam",
        "stream_url": None,
        "started_at": None,
        "stopped_at": None,
        "last_snapshot": None,
        "last_prediction": "Waiting for first bird",
        "snapshots": [],
    }


def initialize(camera_dir):
    camera_dir = Path(camera_dir)
    (camera_dir / "snapshots").mkdir(parents=True, exist_ok=True)
    state_file = camera_dir / "state.json"
    if not state_file.exists():
        _write_state(camera_dir, _default_state())


def _read_raw_state(camera_dir):
    state_file = Path(camera_dir) / "state.json"
    if not state_file.is_file():
        return _default_state()
    try:
        data = json.loads(state_file.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            merged = _default_state()
            merged.update(data)
            if not isinstance(merged.get("snapshots"), list):
                merged["snapshots"] = []
            return merged
    except (OSError, ValueError):
        pass
    return _default_state()


def _write_state(camera_dir, state):
    camera_dir = Path(camera_dir)
    camera_dir.mkdir(parents=True, exist_ok=True)
    state_file = camera_dir / "state.json"
    tmp_file = camera_dir / "state.json.tmp"
    tmp_file.write_text(json.dumps(state, indent=2), encoding="utf-8")
    tmp_file.replace(state_file)


def _is_stale_live(state):
    if not state.get("live"):
        return False
    started_at = state.get("started_at")
    if not started_at:
        return False
    try:
        ts = datetime.fromisoformat(started_at.replace("Z", "+00:00"))
        age = (datetime.now(timezone.utc) - ts).total_seconds()
        return age > STALE_STREAM_SECONDS
    except ValueError:
        return False


def read_status(camera_dir):
    with _lock:
        state = _read_raw_state(camera_dir)
    live = bool(state.get("live")) and not _is_stale_live(state)
    return {
        "camera": {
            "live": live,
            "device_id": state.get("device_id") or "garden-esp32-cam",
            "stream_url": state.get("stream_url"),
            "started_at": state.get("started_at"),
            "stopped_at": state.get("stopped_at"),
            "last_snapshot": state.get("last_snapshot"),
            "last_prediction": state.get("last_prediction") or "",
        },
        "snapshots": state.get("snapshots", [])[:24],
    }


def save_snapshot(camera_dir, jpeg_bytes, device_id, stream_url=None):
    now = datetime.now(timezone.utc)
    ts = now.isoformat().replace("+00:00", "Z")
    base = now.strftime("%Y%m%d_%H%M%S")
    snap_dir = Path(camera_dir) / "snapshots"
    snap_dir.mkdir(parents=True, exist_ok=True)

    filename = f"{base}.jpg"
    suffix = 1
    while (snap_dir / filename).exists():
        filename = f"{base}_{suffix}.jpg"
        suffix += 1

    filepath = snap_dir / filename
    filepath.write_bytes(jpeg_bytes)

    with _lock:
        state = _read_raw_state(camera_dir)
        state["device_id"] = device_id
        state["last_snapshot"] = filename
        state["last_prediction"] = "Analyzing snapshot..."
        if stream_url:
            state["stream_url"] = stream_url
        entry = {
            "ts": ts,
            "device_id": device_id,
            "file": filename,
            "bytes": len(jpeg_bytes),
            "prediction": "Analyzing snapshot...",
        }
        snapshots = [entry] + [s for s in state.get("snapshots", []) if s.get("file") != filename]
        state["snapshots"] = snapshots[:MAX_SNAPSHOTS]
        _write_state(camera_dir, state)

    return filename, filepath, ts


def update_prediction(camera_dir, filename, label):
    with _lock:
        state = _read_raw_state(camera_dir)
        if state.get("last_snapshot") == filename:
            state["last_prediction"] = label
        for item in state.get("snapshots", []):
            if item.get("file") == filename:
                item["prediction"] = label
                break
        _write_state(camera_dir, state)


def set_stream_live(camera_dir, live, device_id=None, stream_url=None):
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    with _lock:
        state = _read_raw_state(camera_dir)
        state["live"] = bool(live)
        if device_id:
            state["device_id"] = device_id
        if stream_url:
            state["stream_url"] = stream_url
        if live:
            state["started_at"] = now
        else:
            state["stopped_at"] = now
        _write_state(camera_dir, state)


def snapshot_path(camera_dir, filename):
    if not VALID_FILENAME.fullmatch(filename):
        return None
    path = (Path(camera_dir) / "snapshots" / filename).resolve()
    snap_root = (Path(camera_dir) / "snapshots").resolve()
    if path.parent != snap_root or not path.is_file():
        return None
    return path
