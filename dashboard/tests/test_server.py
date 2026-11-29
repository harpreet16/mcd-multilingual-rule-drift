"""Exercise read-only HTTP routing without opening a listening socket."""
import gzip
import hashlib
from http.client import HTTPMessage
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import DashboardApp, accepts_gzip, make_handler


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "dashboard"
        (self.root / "data" / "conversations").mkdir(parents=True)
        (self.root / "assets").mkdir()
        (self.root / "index.html").write_text("<h1>Study</h1>")
        (self.root / "assets" / "app.js").write_text("console.log('study')")
        self.study = {"data_version": 1, "conversations": [{"id": "S034"}], "title": "हिंदी"}
        self.detail = {"conversation": {"id": "S034"}, "variants": {}, "responses": {}, "grades": {}}
        outputs = {}
        for name, row in [("study.json.gz", self.study), ("conversations/S034.json.gz", self.detail)]:
            payload = gzip.compress(json.dumps(row, ensure_ascii=False).encode("utf-8"), mtime=0)
            (self.root / "data" / name).write_bytes(payload)
            outputs[name] = hashlib.sha256(payload).hexdigest()
        self.manifest = {"data_version": 1, "cohort_ids": ["S034"], "outputs_sha256": outputs}
        self.manifest_path = self.root / "data" / "manifest.json"
        self.manifest_path.write_text(json.dumps(self.manifest))
        self.app = DashboardApp(self.root)

    def test_study_plain_and_gzip_are_the_same_json(self):
        plain = self.app.response("/api/study")
        zipped = self.app.response("/api/study", {"Accept-Encoding": "br, gzip"})
        self.assertEqual(plain.status, 200)
        self.assertEqual(zipped.status, 200)
        self.assertEqual(json.loads(plain.body), self.study)
        self.assertEqual(gzip.decompress(zipped.body), plain.body)
        self.assertEqual(zipped.headers["Content-Encoding"], "gzip")
        self.assertEqual(zipped.headers["Vary"], "Accept-Encoding")
        self.assertNotEqual(zipped.headers["ETag"], plain.headers["ETag"])

    def test_gzip_quality_zero_is_respected(self):
        self.assertFalse(accepts_gzip("gzip;q=0, *;q=1"))
        self.assertFalse(accepts_gzip("gzip;q=bad"))
        self.assertTrue(accepts_gzip("gzip;q=0.5"))
        self.assertTrue(accepts_gzip("*;q=1"))
        reply = self.app.response("/api/study", {"Accept-Encoding": "gzip;q=0"})
        self.assertNotIn("Content-Encoding", reply.headers)

    def test_conversation_and_unknown_id(self):
        self.assertEqual(json.loads(self.app.response("/api/conversations/S034").body), self.detail)
        for path in ("/api/conversations/S999", "/api/conversations/S034/extra", "/api/conversations/s034"):
            with self.subTest(path=path):
                reply = self.app.response(path)
                self.assertEqual(reply.status, 404)
                self.assertIn("error", json.loads(reply.body))

    def test_path_traversal_and_encoded_paths_are_rejected(self):
        for path in ("/../server.py", "/%2e%2e/server.py", "/assets/../server.py",
                     "/api/conversations/%2e%2e", "/api/conversations/S034%2f..",
                     "/assets/%5csecret", "/%00", "/%ff"):
            with self.subTest(path=path):
                self.assertEqual(self.app.response(path).status, 400)
        self.assertEqual(self.app.response("/api/conversations/%252e%252e").status, 404)

    def test_only_frontend_assets_are_public(self):
        self.assertEqual(self.app.response("/").body, b"<h1>Study</h1>")
        self.assertEqual(self.app.response("/assets/app.js").status, 200)
        for path in ("/server.py", "/README.md", "/data/study.json.gz", "/tests/test_server.py", "/assets/"):
            with self.subTest(path=path):
                self.assertEqual(self.app.response(path).status, 404)
        manifest = self.app.response("/api/manifest")
        self.assertEqual(json.loads(manifest.body), self.manifest)

    def test_asset_symlink_cannot_leave_dashboard(self):
        outside = Path(self.tmp.name) / "outside.css"
        outside.write_text("private contents")
        (self.root / "assets" / "outside.css").symlink_to(outside)
        self.assertEqual(self.app.response("/assets/outside.css").status, 404)

    def test_head_and_etag_cached_response(self):
        get = self.app.response("/api/study")
        head = self.app.response("/api/study", method="HEAD")
        self.assertEqual(head.body, b"")
        self.assertEqual(head.headers, get.headers)
        cached = self.app.response("/api/study", {"If-None-Match": get.headers["ETag"]})
        self.assertEqual((cached.status, cached.body), (304, b""))
        self.assertEqual(cached.headers["ETag"], get.headers["ETag"])
        self.assertNotIn("Content-Length", cached.headers)

    def test_unsupported_methods_and_unknown_endpoints_use_json(self):
        reply = self.app.response("/api/study", method="POST")
        self.assertEqual(reply.status, 405)
        self.assertEqual(reply.headers["Allow"], "GET, HEAD")
        self.assertIn("error", json.loads(reply.body))
        self.assertEqual(self.app.response("/api/unknown").status, 404)
        missing_head = self.app.response("/api/conversations/S999", method="HEAD")
        self.assertEqual((missing_head.status, missing_head.body), (404, b""))

    def test_corrupt_bundle_fails_before_returning_data(self):
        (self.root / "data" / "study.json.gz").write_bytes(b"corrupt")
        reply = self.app.response("/api/study")
        self.assertEqual(reply.status, 503)
        self.assertEqual(reply.headers["Cache-Control"], "no-store")

    def test_cached_bundle_remains_the_verified_immutable_snapshot(self):
        first = self.app.response("/api/study")
        (self.root / "data" / "study.json.gz").write_bytes(b"different")
        self.assertEqual(self.app.response("/api/study").body, first.body)

    def test_manifest_cannot_contain_arbitrary_bundle_paths(self):
        self.manifest["outputs_sha256"]["../../outside.json.gz"] = "a" * 64
        self.manifest_path.write_text(json.dumps(self.manifest))
        with self.assertRaises(ValueError):
            DashboardApp(self.root)

    def test_http_adapter_forwards_gzip_and_head_without_socket(self):
        Handler = make_handler(self.app)
        handler = Handler.__new__(Handler)
        handler.path, handler.command = "/api/study", "HEAD"
        handler.headers = HTTPMessage()
        handler.headers["Accept-Encoding"] = "gzip"
        handler.wfile = io.BytesIO()
        handler.send_response, handler.send_header, handler.end_headers = Mock(), Mock(), Mock()
        handler.do_HEAD()
        handler.send_response.assert_called_once_with(200)
        handler.send_header.assert_any_call("Content-Encoding", "gzip")
        self.assertEqual(handler.wfile.getvalue(), b"")

    def test_http_adapter_default_errors_are_json(self):
        handler = make_handler(self.app).__new__(make_handler(self.app))
        handler.command, handler.wfile = "GET", io.BytesIO()
        handler.send_response, handler.send_header, handler.end_headers = Mock(), Mock(), Mock()
        handler.send_error(501, "Unsupported method")
        self.assertEqual(json.loads(handler.wfile.getvalue()), {"error": "Unsupported method"})
        handler.send_header.assert_any_call("Content-Type", "application/json; charset=utf-8")


if __name__ == "__main__":
    unittest.main()
