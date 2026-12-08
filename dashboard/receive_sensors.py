"""Accept JSON sensor readings from an ESP32 on the local network."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3

from sensor_readings import DEFAULT_DATABASE, initialize, parse_sample, save


class SensorHandler(BaseHTTPRequestHandler):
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

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"service": "garden-sensor-receiver"})
        else:
            self.reply(404, {"error": "Use POST /readings for sensor readings."})

    def do_POST(self):
        if self.path != "/readings":
            self.reply(404, {"error": "Use POST /readings."})
            return
        if self.headers.get_content_type() != "application/json":
            self.reply(415, {"error": "Use Content-Type: application/json."})
            return
        length = self.headers.get("Content-Length", "")
        if not 1 <= len(length) <= 4 or not length.isascii() or not length.isdecimal() or not 0 < int(length) <= 4096:
            self.reply(400, {"error": "Send a JSON body of up to 4096 bytes with Content-Length."})
            return

        self.connection.settimeout(10)
        try:
            sample = parse_sample(json.loads(self.rfile.read(int(length))))
        except TimeoutError:
            self.reply(408, {"error": "Timed out reading the request."})
            return
        except (json.JSONDecodeError, UnicodeDecodeError, RecursionError):
            self.reply(400, {"error": "The request body must be valid JSON."})
            return
        except ValueError as error:
            self.reply(400, {"error": str(error)})
            return

        try:
            inserted = save(self.server.database, sample)
        except sqlite3.Error as error:
            self.log_error("could not save reading: %s", error)
            self.reply(503, {"error": "Storage unavailable. Retry with the same sample ID."})
            return
        self.reply(201 if inserted else 200, {"status": "saved" if inserted else "duplicate"})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", required=True, help="Pi's local IPv4 address, or 127.0.0.1 for local testing")
    parser.add_argument("--port", type=int, default=8002)
    parser.add_argument("--sensor-db", type=Path, default=DEFAULT_DATABASE)
    args = parser.parse_args()
    database = args.sensor_db.expanduser().resolve()
    initialize(database)
    with ThreadingHTTPServer((args.bind, args.port), SensorHandler) as server:
        server.database = database
        print(f"Sensor receiver: http://{args.bind}:{server.server_port}/readings", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
