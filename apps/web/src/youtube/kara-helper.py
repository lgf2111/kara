#!/usr/bin/env python3
"""Kara audio helper: gives the Kara extension the audio, and the stems, of a
YouTube video, using your own copy of yt-dlp (and demucs, if you have it).

    python3 kara-helper.py [--port 8787] [--extension chrome-extension://<id>]

It listens on 127.0.0.1 only, so nothing outside this computer can reach it.
It answers:

    GET /health                 "ok"
    GET /audio?u=<video page>   the audio, with range requests
    GET /stems?u=<video page>   202 while separating, 200 when the four stems
                                are ready, 404 when demucs is not installed
    GET /stems?u=...&stem=vocals  one stem (drums, bass, other or vocals)

Only YouTube video addresses are accepted. yt-dlp and demucs run as plain
argument lists, never through a shell. Only an extension may ask; with
--extension (the address Kara shows under Audio source), only Kara. Files are kept in ~/.cache/kara-helper.
Standard library only.
"""

import argparse
import os
import re
import shutil
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

VIDEO_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
STEMS = ("drums", "bass", "other", "vocals")
EXTENSION_ORIGIN = re.compile(r"chrome-extension://[a-p]{32}")
CACHE = Path(os.environ.get("KARA_HELPER_CACHE", Path.home() / ".cache" / "kara-helper"))
CHUNK = 64 * 1024


def video_id(page):
    """The video id in a YouTube page address, or None for anything else."""
    if not isinstance(page, str) or len(page) > 2048:
        return None
    try:
        url = urlsplit(page)
    except ValueError:
        return None
    if url.scheme != "https" or url.port is not None:
        return None
    host = (url.hostname or "").lower()
    found = None
    if host == "youtu.be":
        found = url.path[1:]
    elif host in VIDEO_HOSTS:
        if url.path == "/watch":
            found = (parse_qs(url.query).get("v") or [""])[0]
        elif url.path.startswith("/shorts/"):
            found = url.path[len("/shorts/"):]
    return found if found and VIDEO_ID.fullmatch(found) else None


_locks = {}
_locks_guard = threading.Lock()


def lock_for(key):
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())


def audio_file(vid):
    """Downloads the audio once and returns its path, or raises."""
    with lock_for("audio-" + vid):
        folder = CACHE / vid
        found = sorted(folder.glob("audio.*")) if folder.is_dir() else []
        if found:
            return found[0]
        folder.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [
                "yt-dlp", "--no-playlist", "--no-progress", "-f", "bestaudio",
                "-o", str(folder / "audio.%(ext)s"), "--",
                "https://www.youtube.com/watch?v=" + vid,
            ],
            check=True, stdin=subprocess.DEVNULL, timeout=900,
        )
        found = sorted(folder.glob("audio.*"))
        if not found:
            raise RuntimeError("yt-dlp wrote no file")
        return found[0]


_jobs = {}  # video id -> "running" | "failed"


def stem_path(vid, stem):
    return CACHE / vid / "stems" / (stem + ".wav")


def separate(vid):
    try:
        source = audio_file(vid)
        out = CACHE / vid / "demucs"
        subprocess.run(
            ["demucs", "-n", "htdemucs", "-o", str(out), "--", str(source)],
            check=True, stdin=subprocess.DEVNULL, timeout=3600,
        )
        made = out / "htdemucs" / source.stem
        (CACHE / vid / "stems").mkdir(exist_ok=True)
        for stem in STEMS:
            (made / (stem + ".wav")).replace(stem_path(vid, stem))
        _jobs.pop(vid, None)
    except Exception as error:  # reported to the extension as a failure
        print("kara-helper: separating", vid, "failed:", error, file=sys.stderr)
        _jobs[vid] = "failed"


def stems_status(vid):
    """202, 200 or 404 (no demucs), starting the separation if needed."""
    if all(stem_path(vid, stem).is_file() for stem in STEMS):
        return 200
    if shutil.which("demucs") is None:
        return 404
    with lock_for("stems-" + vid):
        state = _jobs.get(vid)
        if state == "failed":
            _jobs.pop(vid)
            return 500
        if state is None:
            _jobs[vid] = "running"
            threading.Thread(target=separate, args=(vid,), daemon=True).start()
    return 202


class Handler(BaseHTTPRequestHandler):
    server_version = "kara-helper"
    allowed_origin = None  # set from --extension

    def reply(self, status, body=b"", kind="text/plain; charset=utf-8", extra=None):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in (extra or {}).items():
            self.send_header(name, value)
        self.cors()
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def cors(self):
        origin = self.headers.get("Origin")
        if origin and self.origin_ok(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Content-Length")
            self.send_header("Vary", "Origin")

    def origin_ok(self, origin):
        if self.allowed_origin is not None:
            return origin == self.allowed_origin
        return EXTENSION_ORIGIN.fullmatch(origin) is not None

    def guard(self):
        """Refuses web pages, and other names for this address (DNS rebinding)."""
        port = self.server.server_address[1]
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            self.reply(403, b"wrong host")
            return False
        origin = self.headers.get("Origin")
        if origin is not None and not self.origin_ok(origin):
            self.reply(403, b"only the Kara extension may ask")
            return False
        return True

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.guard():
            return
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        if url.path == "/health":
            return self.reply(200, b"ok")
        if url.path not in ("/audio", "/stems"):
            return self.reply(404, b"not found")
        vid = video_id((query.get("u") or [None])[0])
        if vid is None:
            return self.reply(400, b"u must be a YouTube video address")
        if url.path == "/audio":
            try:
                return self.send_file(audio_file(vid), "audio/*")
            except Exception as error:
                print("kara-helper: download of", vid, "failed:", error, file=sys.stderr)
                return self.reply(502, b"yt-dlp could not get this video")
        stem = (query.get("stem") or [None])[0]
        if stem is None:
            status = stems_status(vid)
            return self.reply(status, {200: b"ready", 202: b"separating", 404: b"no demucs"}.get(status, b"failed"))
        if stem not in STEMS or not stem_path(vid, stem).is_file():
            return self.reply(404, b"no such stem")
        return self.send_file(stem_path(vid, stem), "audio/wav")

    def send_file(self, path, kind):
        size = path.stat().st_size
        start, end = 0, size - 1
        match = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range") or "")
        partial = match is not None
        if partial:
            start = int(match.group(1))
            end = min(int(match.group(2)) if match.group(2) else size - 1, size - 1)
            if start > end:
                return self.reply(416, extra={"Content-Range": f"bytes */{size}"})
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.cors()
        self.end_headers()
        if self.command == "HEAD":
            return
        with path.open("rb") as file:
            file.seek(start)
            left = end - start + 1
            while left > 0:
                piece = file.read(min(CHUNK, left))
                if not piece:
                    break
                self.wfile.write(piece)
                left -= len(piece)

    def log_message(self, format, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description="Kara audio helper")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--extension", help="answer only this extension: the address Kara shows under Audio source")
    options = parser.parse_args()
    if options.extension is not None:
        if not EXTENSION_ORIGIN.fullmatch(options.extension):
            parser.error("--extension looks like chrome-extension:// and 32 letters from a to p")
        Handler.allowed_origin = options.extension
    if shutil.which("yt-dlp") is None:
        parser.error("yt-dlp is not installed or not on PATH")
    CACHE.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", options.port), Handler)
    print(f"kara-helper: listening on http://127.0.0.1:{server.server_address[1]}", flush=True)
    if shutil.which("demucs") is None:
        print("kara-helper: demucs not found, so Kara will separate in the browser", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
