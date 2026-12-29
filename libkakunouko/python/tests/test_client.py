"""Runs the real program: KAKUNOUKO names it, or it is built here."""
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest

sys.path.insert(0, str(Path(__file__).parents[1]))
from libkakunouko import Kit, KitError

ROOT = Path(__file__).parents[3]
WEIGHTS = os.urandom(3 << 20)


def pack():
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        info = tarfile.TarInfo("bin/tool")
        info.size = 4
        tar.addfile(info, io.BytesIO(b"tool"))
    return out.getvalue()


class ClientTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.program = os.environ.get("KAKUNOUKO")
        if not cls.program:
            cls.program = str(Path(cls.temp.name) / ("kakunouko.exe" if os.name == "nt" else "kakunouko"))
            subprocess.run(["go", "build", "-o", cls.program, "./cmd/kakunouko"], cwd=ROOT, check=True)

    def setUp(self):
        test = self
        self.files, self.slow = {"p.tar.gz": pack(), "m.bin": WEIGHTS}, False

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                data = test.files[self.path.rsplit("/", 1)[1]]
                start = int(self.headers.get("Range", "bytes=0-")[6:-1])
                self.send_response(206 if start else 200)
                if start:
                    self.send_header("Content-Range", f"bytes {start}-{len(data) - 1}/{len(data)}")
                self.send_header("Content-Length", str(len(data) - start))
                self.end_headers()
                try:
                    for at in range(start, len(data), 65536):
                        self.wfile.write(data[at:at + 65536])
                        if test.slow:
                            time.sleep(0.1)
                except OSError:
                    pass

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_address[1]}/"
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        # A space and non-ASCII letters, as in many user names.
        self.home = Path(temp.name) / "用户 a"
        self.home.mkdir()
        os.environ["SLASSGEAR_HOME"] = str(self.home / "root")
        self.lock = self.home / "components.json"
        pin = lambda name: {"name": name, "size": len(self.files[name]), "sha256": hashlib.sha256(self.files[name]).hexdigest()}
        common = {"version": "1", "platform": "any", "license": "x"}
        self.lock.write_text(json.dumps({
            "schema": "slassgear.components", "schema_version": 1, "app": "test",
            "components": [
                {**common, "id": "pack", "kind": "pack", "format": "tar.gz", "checks": ["bin/tool"], "files": [pin("p.tar.gz")],
                 "sources": [{"type": "url", "base": "https://example.invalid/"}]},
                {**common, "id": "model", "kind": "model", "path": "sub/m.bin", "files": [pin("m.bin")],
                 "sources": [{"type": "huggingface", "repo": "o/r", "revision": "a" * 40, "file": "m.bin"}]}],
            "features": [{"id": "all", "components": ["pack", "model"]}]}), encoding="utf-8")

    def kit(self):
        kit = Kit(self.program, self.lock, "1.0.0")
        self.addCleanup(kit.close)
        kit.set_mirrors(self.url, self.url)
        kit.set_location("models", self.home / "模型")
        return kit

    def test_install_and_move(self):
        kit, seen = self.kit(), []
        self.assertEqual(kit.info["app"], "test")
        self.assertFalse(kit.ready("all"))
        kit.install("all", seen.append)
        self.assertTrue(kit.ready("all"))
        self.assertLessEqual({"download", "unpack"}, {p["stage"] for p in seen})
        self.assertEqual((kit.path("pack") / "bin/tool").read_bytes(), b"tool")
        for kind in ("components", "models"):
            kit.move_location(kind, self.home / "搬走" / kind)
        self.assertEqual(kit.path("model").read_bytes(), WEIGHTS)
        self.assertTrue(kit.path("model").is_relative_to(self.home / "搬走"))
        self.assertEqual(kit.locations()["models"][0]["path"], str(self.home / "搬走" / "models"))

    def test_cancel_then_continue(self):
        kit, seen = self.kit(), []
        self.slow = True
        with self.assertRaises(InterruptedError):
            kit.install("all", seen.append, lambda: any(p["component"] == "model" and p["bytes_done"] for p in seen))
        self.assertEqual([row["state"] for row in kit.status("all")], ["ready", "partial"])
        self.slow = False
        kit.install("all")
        self.assertTrue(kit.ready("all"))

    def test_status_during_an_install_and_close_ends_it(self):
        kit = self.kit()
        self.slow = True
        errors = []

        def run():
            try:
                kit.install("all")
            except (KitError, InterruptedError) as error:
                errors.append(error)

        thread = threading.Thread(target=run)
        thread.start()
        while [row["state"] for row in kit.status("all")] != ["ready", "partial"]:
            time.sleep(0.02)
        began = time.monotonic()
        kit.close()
        thread.join(5)
        self.assertLess(time.monotonic() - began, 5)
        self.assertEqual(len(errors), 1)
        with self.assertRaises(KitError) as caught:
            kit.status("all")
        self.assertEqual(caught.exception.key, "kit.gone")

    def test_bundle_and_housekeeping(self):
        kit = self.kit()
        listed = kit.create_bundle(self.home / "bundle")
        self.assertTrue(listed.is_file())
        self.files.clear()
        self.assertTrue(kit.inspect_bundle(listed)["ready"])
        kit.import_bundle(listed, reference=True)
        self.assertTrue(kit.ready("all"))
        self.assertEqual({tuple(row["apps"]) for row in kit.usage()}, {("test",)})
        self.assertEqual(kit.clean([]), 0)
        self.assertIn("component.ready", {row["key"] for row in kit.checkup("all")})
        kit.diagnostics(self.home / "out.zip", [self.lock])
        self.assertTrue((self.home / "out.zip").is_file())

    @unittest.skipUnless(os.environ.get("KAKUNOUKO_OLD"), "KAKUNOUKO_OLD names an older program")
    def test_beside_an_older_version(self):
        """Two tools on one computer, one of which still ships the older program."""
        new, other = self.kit(), self.home / "other.json"
        other.write_text(self.lock.read_text(encoding="utf-8").replace('"app": "test"', '"app": "older"'), encoding="utf-8")

        def old():
            kit = Kit(os.environ["KAKUNOUKO_OLD"], other, "0.9.0")
            self.addCleanup(kit.close)
            return kit

        first = old()
        first.install("all")
        self.assertTrue(new.ready("all"))
        self.assertEqual({tuple(row["apps"]) for row in new.usage()}, {("older", "test")})
        first.close()
        archive = self.files["p.tar.gz"]
        self.files.clear()
        new.move_location("components", self.home / "new" / "components")
        new.move_location("models", self.home / "new" / "models")
        new.repair("all")
        second = old()
        self.assertTrue(second.ready("all"))
        second.repair("all")
        new.close()
        second.move_location("models", self.home / "back")
        second.close()
        new = Kit(self.program, self.lock, "1.0.0")
        self.addCleanup(new.close)
        self.assertTrue(new.path("model").is_relative_to(self.home / "back"))
        self.assertTrue(new.ready("all"))
        # The older one is open and may run from the pack, so replacing it has to wait.
        third = old()
        damaged = new.path("pack") / "bin/tool"
        damaged.write_bytes(b"slot")
        self.files["p.tar.gz"] = archive
        with self.assertRaises(KitError) as caught:
            new.repair("all")
        self.assertEqual(caught.exception.key, "store.inUse")
        self.assertEqual(damaged.read_bytes(), b"slot")
        # What it does itself takes no such lock. Neither gets stuck.
        both = [threading.Thread(target=kit.install, args=("all",)) for kit in (new, third)]
        for thread in both:
            thread.start()
        for thread in both:
            thread.join(30)
            self.assertFalse(thread.is_alive())
        third.close()
        new.repair("all")
        self.assertEqual((new.path("pack") / "bin/tool").read_bytes(), b"tool")
        self.assertTrue(old().ready("all"))

    def test_errors_carry_keys(self):
        kit = self.kit()
        with self.assertRaises(KitError) as caught:
            kit.path("model")
        self.assertEqual((caught.exception.key, caught.exception.values["state"]), ("component.notReady", "missing"))
        self.lock.write_text("{}")
        with self.assertRaises(KitError) as caught:
            Kit(self.program, self.lock, "1.0.0")
        self.assertEqual(caught.exception.key, "lock.invalid")

    def test_the_program_ends_when_the_app_is_killed(self):
        code = ("import sys, time; sys.path.insert(0, sys.argv[1]); from libkakunouko import Kit; "
                "k = Kit(sys.argv[2], sys.argv[3], '1'); print(k._process.pid, flush=True); time.sleep(60)")
        app = subprocess.Popen([sys.executable, "-c", code, str(Path(__file__).parents[1]), self.program, str(self.lock)],
                               stdout=subprocess.PIPE, text=True)
        self.addCleanup(app.stdout.close)
        app.stdout.readline()
        app.kill()
        app.wait()
        kit = self.kit()
        # Moving needs every other user of the folders to be gone.
        done = threading.Event()
        threading.Thread(target=lambda: (kit.move_location("components", self.home / "x"), done.set()), daemon=True).start()
        self.assertTrue(done.wait(10), "the program outlived its app")


if __name__ == "__main__":
    unittest.main()
