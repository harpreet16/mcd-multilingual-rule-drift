"""Serve the bundled MCD dashboard on loopback with Python 3.9+ only."""
import argparse
from dataclasses import dataclass
import gzip
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit


CID = re.compile(r"S[0-9]{3}\Z")
STATIC_TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon",
    ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
}


@dataclass
class Reply:
    status: int
    headers: dict
    body: bytes


def accepts_gzip(value):
    """Honor an explicit gzip refusal even when a wildcard is also present."""
    qualities = {}
    for item in value.lower().split(","):
        parts = [p.strip() for p in item.split(";")]
        quality = 1.0
        for part in parts[1:]:
            if part.startswith("q="):
                try:
                    quality = float(part[2:])
                except ValueError:
                    quality = 0.0
        qualities[parts[0]] = quality
    return qualities.get("gzip", qualities.get("*", 0.0)) > 0


class DashboardApp:
    """Read-only routing, usable in tests without binding a network socket."""

    def __init__(self, root):
        self.root = Path(root).resolve()
        data = self.root / "data"
        if data.is_symlink() or not (data / "manifest.json").resolve().is_relative_to(data):
            raise ValueError("Dashboard data must stay inside its own folder")
        try:
            self.manifest = json.loads((self.root / "data" / "manifest.json").read_text(encoding="utf-8"))
            ids = self.manifest["cohort_ids"]
            outputs = self.manifest["outputs_sha256"]
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise ValueError("Bundled dashboard data is missing or invalid; run prepare_data.py first") from exc
        if (not isinstance(ids, list) or not ids
                or any(not isinstance(cid, str) or not CID.fullmatch(cid) for cid in ids)
                or len(set(ids)) != len(ids) or not isinstance(outputs, dict)):
            raise ValueError("Invalid dashboard cohort manifest")
        self.cohort_ids = frozenset(ids)
        required = {"study.json.gz"} | {"conversations/%s.json.gz" % cid for cid in ids}
        if set(outputs) != required or any(
            not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value)
            for value in outputs.values()
        ):
            raise ValueError("Dashboard manifest has missing or invalid bundle hashes")
        self._bundles = {}

    @staticmethod
    def _error(status, message, head=False, extra=None):
        body = json.dumps({"error": message}, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json; charset=utf-8",
                   "Content-Length": str(len(body)), "Cache-Control": "no-store"}
        headers.update(extra or {})
        return Reply(status, headers, b"" if head else body)

    def _bundle(self, relative):
        """Cache only bytes verified against the bundle's committed manifest."""
        if relative not in self._bundles:
            path = (self.root / "data" / relative).resolve()
            if not path.is_relative_to(self.root / "data"):
                raise ValueError("Bundle path leaves the data folder")
            packed = path.read_bytes()
            if hashlib.sha256(packed).hexdigest() != self.manifest["outputs_sha256"][relative]:
                raise ValueError("Bundle hash does not match the manifest")
            plain = gzip.decompress(packed)
            json.loads(plain)
            self._bundles[relative] = (packed, plain)
        return self._bundles[relative]

    def response(self, target, headers=None, method="GET"):
        headers = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
        head = method == "HEAD"
        if method not in ("GET", "HEAD"):
            return self._error(405, "Only GET and HEAD are supported", extra={"Allow": "GET, HEAD"})
        try:
            path = unquote(urlsplit(target).path, encoding="utf-8", errors="strict")
        except (ValueError, UnicodeError):
            return self._error(400, "Invalid request path", head)
        if (not path.startswith("/") or "\\" in path or "\x00" in path
                or any(part in (".", "..") for part in path.split("/"))):
            return self._error(400, "Invalid request path", head)
        zipped = False
        api = path.startswith("/api/")
        try:
            if path == "/api/study":
                packed, plain = self._bundle("study.json.gz")
                zipped = accepts_gzip(headers.get("accept-encoding", ""))
                body = packed if zipped else plain
                content_type = "application/json; charset=utf-8"
            elif path.startswith("/api/conversations/"):
                cid = path[len("/api/conversations/"):]
                if not CID.fullmatch(cid) or cid not in self.cohort_ids:
                    return self._error(404, "Conversation is not in the reviewed cohort", head)
                packed, plain = self._bundle("conversations/%s.json.gz" % cid)
                zipped = accepts_gzip(headers.get("accept-encoding", ""))
                body = packed if zipped else plain
                content_type = "application/json; charset=utf-8"
            elif path in ("/api/manifest", "/data/manifest.json"):
                body = json.dumps(self.manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                content_type = "application/json; charset=utf-8"
            elif api:
                return self._error(404, "Unknown API endpoint", head)
            else:
                relative = "index.html" if path == "/" else path.lstrip("/")
                parts = Path(relative).parts
                if len(parts) > 1 and parts[0] != "assets":
                    return self._error(404, "Asset not found", head)
                asset = (self.root / relative).resolve()
                if not asset.is_relative_to(self.root) or not asset.is_file():
                    return self._error(404, "Asset not found", head)
                content_type = STATIC_TYPES.get(asset.suffix.lower())
                if content_type is None:
                    return self._error(404, "Asset not found", head)
                body = asset.read_bytes()
        except FileNotFoundError:
            return self._error(503, "Bundled data is incomplete", head)
        except (OSError, ValueError, KeyError, EOFError):
            return self._error(503, "Bundled data failed its integrity check", head)
        etag = '"%s"' % hashlib.sha256(body).hexdigest()
        response_headers = {
            "Content-Type": content_type, "Content-Length": str(len(body)), "ETag": etag,
            "Cache-Control": "public, max-age=300, must-revalidate" if api else "no-cache",
            "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
        }
        if api:
            response_headers["Vary"] = "Accept-Encoding"
        if zipped:
            response_headers["Content-Encoding"] = "gzip"
        tags = [item.strip() for item in headers.get("if-none-match", "").split(",")]
        if etag in tags or "*" in tags:
            response_headers.pop("Content-Length", None)
            return Reply(304, response_headers, b"")
        return Reply(200, response_headers, b"" if head else body)


def make_handler(app):
    class Handler(BaseHTTPRequestHandler):
        server_version = "MCDDashboard/1"
        sys_version = ""

        def _respond(self):
            reply = app.response(self.path, dict(self.headers.items()), self.command)
            self.send_response(reply.status)
            for key, value in reply.headers.items():
                self.send_header(key, value)
            self.end_headers()
            if reply.body:
                self.wfile.write(reply.body)

        do_GET = _respond
        do_HEAD = _respond
        do_POST = _respond
        do_PUT = _respond
        do_PATCH = _respond
        do_DELETE = _respond
        do_OPTIONS = _respond
        do_TRACE = _respond
        do_CONNECT = _respond

        def send_error(self, code, message=None, explain=None):
            reply = app._error(code, message or "Invalid request", self.command == "HEAD")
            self.send_response(reply.status)
            for key, value in reply.headers.items():
                self.send_header(key, value)
            self.end_headers()
            if reply.body:
                self.wfile.write(reply.body)

    return Handler


def serve(port=8770):
    app = DashboardApp(Path(__file__).resolve().parent)
    with ThreadingHTTPServer(("127.0.0.1", port), make_handler(app)) as server:
        print("MCD dashboard: http://127.0.0.1:%d" % server.server_address[1], flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8770)
    args = parser.parse_args(argv)
    if not 0 <= args.port <= 65535:
        parser.error("--port must be between 0 and 65535")
    try:
        serve(args.port)
    except (OSError, ValueError) as exc:
        parser.exit(1, "Dashboard could not start: %s\n" % exc)


if __name__ == "__main__":
    main()
