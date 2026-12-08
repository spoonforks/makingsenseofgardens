"""Receive 48 kHz 16-bit mono PCM audio from the ESP32 and feed a virtual ALSA mic for BirdNET-Go."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import queue
import shutil
import socket
import subprocess
import threading
import time


SAMPLE_RATE = 48000
CHANNELS = 1
BYTES_PER_SAMPLE = 2
SILENCE_MS = 20
SILENCE_CHUNK = b"\x00" * (SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE * SILENCE_MS // 1000)

audio_queue = queue.Queue(maxsize=32)
state_lock = threading.Lock()
state = {
    "service": "garden-audio-receiver",
    "tcp_port": 5000,
    "alsa_device": "plughw:Loopback,0,0",
    "esp32_connected": False,
    "esp32_client": None,
    "aplay_running": False,
    "last_error": None,
}


def set_state(**kwargs):
    with state_lock:
        state.update(kwargs)


def loopback_card_present():
    try:
        with open("/proc/asound/cards", "r", encoding="utf-8") as fh:
            return "Loopback" in fh.read()
    except OSError:
        return False


def enqueue_pcm(chunk):
    if not chunk:
        return
    try:
        audio_queue.put_nowait(chunk)
    except queue.Full:
        # Drop oldest frame to keep latency real-time
        try:
            audio_queue.get_nowait()
        except queue.Empty:
            pass
        try:
            audio_queue.put_nowait(chunk)
        except queue.Full:
            pass


def playback_worker(alsa_device):
    """Continuously feeds ESP32 PCM (or silence when disconnected) into the ALSA Loopback device."""
    aplay_bin = shutil.which("aplay")
    if not aplay_bin:
        msg = "aplay not found (install alsa-utils)"
        set_state(aplay_running=False, last_error=msg)
        print(f"[Audio] ERROR: {msg}", flush=True)
        return

    warned_missing_loopback = False
    while True:
        if alsa_device.startswith(("hw:Loopback", "plughw:Loopback")) and not loopback_card_present():
            if not warned_missing_loopback:
                msg = "ALSA Loopback card not loaded yet — run: sudo modprobe snd-aloop"
                set_state(aplay_running=False, last_error=msg)
                print(f"[Audio] {msg}", flush=True)
                warned_missing_loopback = True
            # Drain queue so memory stays tiny while waiting
            while not audio_queue.empty():
                try:
                    audio_queue.get_nowait()
                except queue.Empty:
                    break
            time.sleep(3)
            continue

        warned_missing_loopback = False
        cmd = [
            aplay_bin,
            "-q",
            "-D", alsa_device,
            "-t", "raw",
            "-f", "S16_LE",
            "-r", str(SAMPLE_RATE),
            "-c", str(CHANNELS),
            "--buffer-time=200000",
        ]
        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
            )
            set_state(aplay_running=True, last_error=None)
            print(f"[Audio] Virtual mic output active on {alsa_device} ({SAMPLE_RATE} Hz mono)", flush=True)

            while proc.poll() is None:
                try:
                    chunk = audio_queue.get(timeout=0.04)
                except queue.Empty:
                    chunk = SILENCE_CHUNK
                try:
                    proc.stdin.write(chunk)
                    proc.stdin.flush()
                except (BrokenPipeError, OSError):
                    break

            stderr_text = ""
            try:
                if proc.stderr:
                    stderr_text = proc.stderr.read().decode("utf-8", errors="replace").strip()
            except OSError:
                pass
            if stderr_text:
                set_state(aplay_running=False, last_error=stderr_text)
                print(f"[Audio] aplay exited: {stderr_text}", flush=True)
            else:
                set_state(aplay_running=False)
        except OSError as exc:
            set_state(aplay_running=False, last_error=str(exc))
            print(f"[Audio] Failed to start aplay: {exc}", flush=True)
        time.sleep(2)


def tcp_audio_server(bind_host, tcp_port):
    """Accepts raw 48 kHz mono S16_LE PCM TCP stream from the ESP32."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as srv:
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind((bind_host, tcp_port))
        srv.listen(2)
        print(f"Audio TCP receiver: tcp://{bind_host}:{tcp_port} (48 kHz mono S16_LE)", flush=True)

        while True:
            conn, addr = srv.accept()
            peer = f"{addr[0]}:{addr[1]}"
            print(f"[Audio] ESP32 connected from {peer}", flush=True)
            set_state(esp32_connected=True, esp32_client=peer)
            leftover = b""
            try:
                conn.settimeout(10.0)
                while True:
                    data = conn.recv(4096)
                    if not data:
                        break
                    # Keep 2-byte sample alignment intact even across arbitrary TCP packet splits
                    combined = leftover + data
                    even_len = len(combined) - (len(combined) % 2)
                    leftover = combined[even_len:]
                    if even_len > 0:
                        enqueue_pcm(combined[:even_len])
            except (OSError, TimeoutError) as exc:
                print(f"[Audio] ESP32 stream ended ({peer}): {exc}", flush=True)
            finally:
                try:
                    conn.close()
                except OSError:
                    pass
                set_state(esp32_connected=False, esp32_client=None)
                print(f"[Audio] ESP32 disconnected ({peer}) — feeding silence to virtual mic", flush=True)


class HealthHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            with state_lock:
                body = json.dumps(state).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except ConnectionError:
                pass
        else:
            self.send_error(404)

    def log_message(self, format, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", default="0.0.0.0", help="Bind address for ESP32 TCP audio")
    parser.add_argument("--port", type=int, default=5000, help="TCP port for raw ESP32 PCM stream")
    parser.add_argument("--health-port", type=int, default=8004, help="Local HTTP health port")
    parser.add_argument("--alsa-device", default="plughw:Loopback,0,0", help="ALSA loopback playback device")
    args = parser.parse_args()

    set_state(tcp_port=args.port, alsa_device=args.alsa_device)

    threading.Thread(target=playback_worker, args=(args.alsa_device,), daemon=True).start()
    threading.Thread(target=tcp_audio_server, args=(args.bind, args.port), daemon=True).start()

    with ThreadingHTTPServer(("127.0.0.1", args.health_port), HealthHandler) as server:
        print(f"Audio receiver health: http://127.0.0.1:{args.health_port}/health", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
