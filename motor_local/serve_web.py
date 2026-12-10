#!/usr/bin/env python3
"""
serve_web.py — Servidor Web Estático 100% Local para Noiz AI Studio V3 Pro
Sirve la raíz del proyecto en http://127.0.0.1:8080 con tipos MIME exactos
para .mjs, .wasm, .onnx, .data, .json, .mp3, .wav, .ico (Windows 11 Safe).
"""

import http.server
import mimetypes
import os
import socketserver
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
PORT = int(os.environ.get("STUDIO_WEB_PORT", "8080"))

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/octet-stream", ".onnx")
mimetypes.add_type("application/octet-stream", ".data")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("audio/mpeg", ".mp3")
mimetypes.add_type("audio/wav", ".wav")
mimetypes.add_type("image/x-icon", ".ico")


class StudioHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    print(f"[Noiz AI Studio Web] Sirviendo {ROOT_DIR} en http://127.0.0.1:{PORT}")
    with ThreadingHTTPServer(("127.0.0.1", PORT), StudioHTTPRequestHandler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n[Noiz AI Studio Web] Servidor detenido.")
