"""Accept snapshots and livestream start/stop events from the ESP32-CAM."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading
from urllib.parse import urlsplit

from camera_state import (
    DEFAULT_CAMERA_DIR,
    initialize,
    save_snapshot,
    set_stream_live,
    update_prediction,
)


MAX_JPEG_BYTES = 5 * 1024 * 1024
MAX_JSON_BYTES = 4096


def sanitize_device_id(value):
    if not isinstance(value, str):
        return "garden-esp32-cam"
    cleaned = value.strip()
    if not cleaned or len(cleaned) > 64 or not cleaned.isprintable():
        return "garden-esp32-cam"
    return cleaned


def validate_stream_url(value):
    if not isinstance(value, str):
        return None
    url = value.strip()
    if not url or len(url) > 200:
        return None
    parsed = urlsplit(url)
    if parsed.scheme != "http" or not parsed.hostname or parsed.username or parsed.password:
        return None
    return url


# ---------------------------------------------------------------------------
# Bird Image Recognition Hook
# Replace the body of identify_bird() later with YOLOv8 / TFLite / BioCLIP.
# ---------------------------------------------------------------------------
def identify_bird(image_path):
    """Run bird image recognition on a saved JPEG snapshot."""
    # Example future upgrade once a model is installed on the Pi:
    #   from ultralytics import YOLO
    #   ...
    return "Snapshot saved · bird AI ready"


def _recognition_worker(camera_dir, filename, image_path):
    try:
        label = identify_bird(image_path)
    except Exception as error:
        label = f"Recognition error: {error}"
    update_prediction(camera_dir, filename, label)
    print(f"[BirdCam] {filename} -> {label}", flush=True)


class CameraHandler(BaseHTTPRequestHandler):
    def reply(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except ConnectionError:
            pass

    def read_content_length(self, max_bytes):
        raw = self.headers.get("Content-Length", "")
        if not raw or not raw.isascii() or not raw.isdecimal():
            return None
        length = int(raw)
        if not 0 < length <= max_bytes:
            return None
        return length

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/health":
            self.reply(200, {"service": "garden-camera-receiver"})
        else:
            self.reply(404, {"error": "Use POST /bird-snapshot, /bird-stream/start, or /bird-stream/stop."})

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == "/bird-snapshot":
            self.handle_snapshot()
        elif path == "/bird-stream/start":
            self.handle_stream_event(live=True)
        elif path == "/bird-stream/stop":
            self.handle_stream_event(live=False)
        else:
            self.reply(404, {"error": "Unknown camera endpoint."})

    def handle_snapshot(self):
        length = self.read_content_length(MAX_JPEG_BYTES)
        if length is None:
            self.reply(400, {"error": "Send a JPEG body with Content-Length up to 5 MB."})
            return

        self.connection.settimeout(15)
        try:
            jpeg_bytes = self.rfile.read(length)
        except TimeoutError:
            self.reply(408, {"error": "Timed out reading snapshot."})
            return

        if len(jpeg_bytes) < 4 or not jpeg_bytes.startswith(b"\xff\xd8"):
            self.reply(400, {"error": "Body is not a valid JPEG image."})
            return

        device_id = sanitize_device_id(self.headers.get("X-Device-Id", "garden-esp32-cam"))
        stream_url = validate_stream_url(self.headers.get("X-Stream-Url"))

        try:
            filename, filepath, _ = save_snapshot(self.server.camera_dir, jpeg_bytes, device_id, stream_url)
        except OSError as error:
            self.log_error("could not save snapshot: %s", error)
            self.reply(503, {"error": "Snapshot storage unavailable."})
            return

        print(f"[BirdCam] Snapshot saved: {filename} ({len(jpeg_bytes)} bytes) from {device_id}", flush=True)
        threading.Thread(
            target=_recognition_worker,
            args=(self.server.camera_dir, filename, filepath),
            daemon=True,
        ).start()
        self.reply(201, {"status": "saved", "file": filename})

    def handle_stream_event(self, live):
        if self.headers.get_content_type() != "application/json":
            self.reply(415, {"error": "Use Content-Type: application/json."})
            return
        length = self.read_content_length(MAX_JSON_BYTES)
        if length is None:
            self.reply(400, {"error": "Send a JSON body up to 4096 bytes with Content-Length."})
            return

        self.connection.settimeout(10)
        try:
            payload = json.loads(self.rfile.read(length))
        except TimeoutError:
            self.reply(408, {"error": "Timed out reading JSON body."})
            return
        except (json.JSONDecodeError, UnicodeDecodeError, RecursionError):
            self.reply(400, {"error": "Request body must be valid JSON."})
            return

        if not isinstance(payload, dict):
            self.reply(400, {"error": "Send a JSON object."})
            return

        device_id = sanitize_device_id(payload.get("device_id"))
        stream_url = validate_stream_url(payload.get("stream_url")) if live else None
        if live and not stream_url:
            self.reply(400, {"error": "Provide a valid http:// stream_url."})
            return

        set_stream_live(self.server.camera_dir, live, device_id=device_id, stream_url=stream_url)
        if live:
            print(f"[BirdCam] Livestream started: {stream_url}", flush=True)
            self.reply(200, {"status": "streaming"})
        else:
            reason = payload.get("reason") or "done"
            print(f"[BirdCam] Livestream stopped ({reason})", flush=True)
            self.reply(200, {"status": "stopped"})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", required=True, help="Pi's local IPv4 address, or 0.0.0.0")
    parser.add_argument("--port", type=int, default=8003)
    parser.add_argument("--camera-dir", type=Path, default=DEFAULT_CAMERA_DIR)
    args = parser.parse_args()

    camera_dir = args.camera_dir.expanduser().resolve()
    initialize(camera_dir)
    with ThreadingHTTPServer((args.bind, args.port), CameraHandler) as server:
        server.camera_dir = camera_dir
        print(f"Camera receiver: http://{args.bind}:{server.server_port}/bird-snapshot", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
