"""Serve the garden dashboard and relay its BirdNET-Go analytics and audio."""

import argparse
from functools import partial
from http.cookiejar import CookieJar
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import shutil
import sqlite3
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener, urlopen

from camera_state import DEFAULT_CAMERA_DIR, read_status, set_stream_live, snapshot_path
from sensor_readings import DEFAULT_DATABASE, history


ROOT = Path(__file__).resolve().parent
PAGE = "/garden_visitors_amsterdam_v5.html"
READ_API = re.compile(
    r"/api/v2/(?:analytics/[a-z/-]+|detections(?:/recent|/stream)?|audio/\d+|"
    r"health|app/config|system/audio/sources|streams/audio-level|"
    r"streams/hls/t/[\w-]+/[\w./-]+)\Z"
)
STREAM_CONTROL = re.compile(
    r"/api/v2/streams/hls/(?:heartbeat|[\w-]+/(?:start|stop))\Z"
)


class DashboardHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        path = url.path
        if path == "/api/sensors/readings":
            self.sensor_history(url.query)
            return
        if path == "/api/camera/status":
            self.camera_status()
            return
        if path == "/api/camera/stream":
            self.camera_stream()
            return
        if path.startswith("/api/camera/snapshots/"):
            self.camera_snapshot(path[len("/api/camera/snapshots/"):])
            return
        if path.startswith("/api/"):
            if READ_API.fullmatch(path) and ".." not in path:
                if not self.allow_birdnet_request():
                    return
                headers = self.range_header()
                timeout = 25
                if path == "/api/v2/detections/stream":
                    headers["Accept"] = "text/event-stream"
                    timeout = 45  # BirdNET-Go sends a heartbeat every 30 seconds.
                self.relay(Request(self.birdnet + self.path, headers=headers), timeout=timeout)
            else:
                self.send_error(404)
            return
        if path == "/":
            self.path = PAGE
        super().do_GET()

    def sensor_history(self, query):
        params = parse_qs(query)
        since = params.get("since", ["0"])[0]
        resolution = params.get("resolution", ["hourly"])[0]
        if not re.fullmatch(r"[0-9]{1,13}", since) or resolution not in {"raw", "hourly"}:
            self.send_error(400, "Use since in Unix milliseconds and resolution raw or hourly")
            return
        try:
            body = json.dumps(history(self.sensor_db, int(since), resolution == "hourly")).encode("utf-8")
        except sqlite3.Error as error:
            self.log_error("could not read sensor history: %s", error)
            self.send_error(503, "Sensor history unavailable")
            return
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (ConnectionError, TimeoutError):
            pass

    def camera_status(self):
        body = json.dumps(read_status(self.camera_dir)).encode("utf-8")
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (ConnectionError, TimeoutError):
            pass

    def camera_snapshot(self, filename):
        path = snapshot_path(self.camera_dir, filename)
        if path is None:
            self.send_error(404, "Snapshot not found")
            return
        try:
            body = path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            self.wfile.write(body)
        except (OSError, ConnectionError, TimeoutError):
            pass

    def camera_stream(self):
        status = read_status(self.camera_dir)
        camera = status.get("camera", {})
        stream_url = camera.get("stream_url")
        if not camera.get("live") or not stream_url:
            self.send_error(503, "Camera is currently resting")
            return
        try:
            response = urlopen(stream_url, timeout=6)
        except (HTTPError, URLError, ConnectionError, TimeoutError):
            set_stream_live(self.camera_dir, False)
            self.send_error(502, "Camera stream unavailable")
            return
        with response:
            content_type = response.headers.get(
                "Content-Type",
                "multipart/x-mixed-replace;boundary=123456789000000000000987654321",
            )
            try:
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                last_check = time.monotonic()
                while True:
                    chunk = response.read(4096)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
                    now = time.monotonic()
                    if now - last_check >= 0.5:
                        last_check = now
                        if not read_status(self.camera_dir)["camera"].get("live"):
                            break
            except (ConnectionError, TimeoutError, OSError):
                pass

    def do_POST(self):
        if not STREAM_CONTROL.fullmatch(urlsplit(self.path).path):
            self.send_error(404)
            return
        origin = self.headers.get("Origin")
        host = self.headers.get("Host")
        if host not in {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}:
            self.send_error(403)
            return
        if origin != f"http://{host}" or self.headers.get_content_type() != "application/json":
            self.send_error(403)
            return
        length = self.headers.get("Content-Length", "")
        if not 1 <= len(length) <= 4 or not length.isascii() or not length.isdecimal() or not 0 < int(length) <= 2048:
            self.send_error(400)
            return
        body = self.rfile.read(int(length))
        if not self.allow_birdnet_request():
            return
        cookies = CookieJar()
        opener = build_opener(HTTPCookieProcessor(cookies))
        try:
            # BirdNET-Go issues a cookie on its UI route and checks the matching
            # header on HLS control requests. Keep both on the server.
            with opener.open(self.birdnet + "/ui/dashboard", timeout=6):
                pass
        except (HTTPError, URLError, ConnectionError, TimeoutError):
            self.send_error(502, "BirdNET-Go is unavailable")
            return
        csrf = next((cookie.value for cookie in cookies if cookie.name == "csrf"), "")
        if not csrf:
            self.send_error(502, "BirdNET-Go did not provide its request cookie")
            return
        request = Request(
            self.birdnet + self.path,
            data=body,
            headers={"Content-Type": "application/json", "X-CSRF-Token": csrf},
        )
        self.relay(request, opener.open)

    def allow_birdnet_request(self):
        if self.birdnet is not None:
            return True
        self.send_response(503, "BirdNET-Go disabled")
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        return False

    def range_header(self):
        value = self.headers.get("Range")
        return {"Range": value} if value else {}

    def relay(self, request, open_request=urlopen, *, timeout=25):
        try:
            response = open_request(request, timeout=timeout)
        except HTTPError as error:
            response = error
        except (URLError, ConnectionError, TimeoutError):
            self.send_error(502, "BirdNET-Go is unavailable")
            return
        with response:
            try:
                self.send_response(response.status)
                for name in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Retry-After"):
                    value = response.headers.get(name)
                    if value:
                        self.send_header(name, value)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                if response.headers.get_content_type() == "text/event-stream":
                    for line in response:
                        self.wfile.write(line)
                        self.wfile.flush()
                else:
                    shutil.copyfileobj(response, self.wfile)
            except (ConnectionError, TimeoutError):
                pass

    def log_request(self, code="-", size="-"):
        # Playlist URLs contain a temporary audio token.
        if not self.path.startswith("/api/"):
            super().log_request(code, size)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--birdnet", default="http://127.0.0.1:8080")
    parser.add_argument("--no-birdnet", action="store_true", help="Run the dashboard without BirdNET-Go")
    parser.add_argument("--sensor-db", type=Path, default=DEFAULT_DATABASE)
    parser.add_argument("--camera-dir", type=Path, default=DEFAULT_CAMERA_DIR)
    args = parser.parse_args()
    DashboardHandler.birdnet = None
    if not args.no_birdnet:
        upstream = urlsplit(args.birdnet)
        if (
            upstream.scheme not in {"http", "https"}
            or not upstream.hostname
            or upstream.username
            or upstream.path not in {"", "/"}
            or upstream.query
            or upstream.fragment
        ):
            parser.error("--birdnet must be the BirdNET-Go origin, including its port")
        DashboardHandler.birdnet = args.birdnet.rstrip("/")
    DashboardHandler.sensor_db = args.sensor_db.expanduser().resolve()
    DashboardHandler.camera_dir = args.camera_dir.expanduser().resolve()
    handler = partial(DashboardHandler, directory=str(ROOT))
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
        print(f"Garden dashboard: http://127.0.0.1:{server.server_port}/", flush=True)
        if args.no_birdnet:
            print("BirdNET-Go disabled. Sensor readings are available.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
