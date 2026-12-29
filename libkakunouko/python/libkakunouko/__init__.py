"""Client for `kakunouko serve`. The README describes the methods; this only carries them.

The program is a child process without a port. It ends with this one, even when this one is killed.
"""
from __future__ import annotations

import itertools
import json
import os
from pathlib import Path
import queue
import subprocess
import threading

__all__ = ["Kit", "KitError"]
PROTOCOL = 1


class KitError(Exception):
    """`key` is stable, e.g. disk.full. Apps translate it and fill in `values`."""

    def __init__(self, key, detail="", values=None):
        super().__init__(detail or key)
        self.key, self.values = key, values or {}


class Kit:
    """One app's connection. Methods may be called from several threads."""

    def __init__(self, program, lock, version, app_path=""):
        self._ids, self._waiting, self._mutex = itertools.count(1), {}, threading.Lock()
        self._gone = False
        self._process = subprocess.Popen([os.fspath(program), "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self._reader = threading.Thread(target=self._read, name="kakunouko", daemon=True)
        self._reader.start()
        try:
            self.info = self.call("hello", protocol=PROTOCOL, lock=os.path.abspath(lock), version=version,
                                  path=os.fspath(app_path))
        except BaseException:
            self.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        """Stop what is running and end the program. Unfinished downloads continue next time."""
        with self._mutex:
            if not self._process.stdin.closed:
                try:
                    self._process.stdin.close()
                except OSError:
                    pass
        try:
            self._process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            self._process.kill()
            self._process.wait()
        if threading.current_thread() is not self._reader:
            self._reader.join()
        self._process.stdout.close()

    def _read(self):
        for line in self._process.stdout:
            message = json.loads(line)
            with self._mutex:
                box = self._waiting.get(message["id"])
            if box:
                box.put(message)
        with self._mutex:
            self._gone = True
            boxes = list(self._waiting.values())
        for box in boxes:
            box.put(None)

    def _send(self, message):
        with self._mutex:
            if self._gone or self._process.stdin.closed:
                raise KitError("kit.gone", "kakunouko has ended")
            try:
                self._process.stdin.write(json.dumps(message).encode() + b"\n")
                self._process.stdin.flush()
            except OSError as error:
                raise KitError("kit.gone", "kakunouko has ended") from error

    def call(self, method, *, progress=None, cancelled=None, **params):
        """Return the result of one method. Raises InterruptedError once `cancelled()` was true."""
        ident, box = next(self._ids), queue.SimpleQueue()
        with self._mutex:
            self._waiting[ident] = box
        stopping = False
        try:
            self._send({"id": ident, "method": method, "params": params})
            while True:
                if cancelled and not stopping and cancelled():
                    stopping = True
                    self._send({"id": 0, "method": "cancel", "params": {"id": ident}})
                try:
                    message = box.get(timeout=0.2 if cancelled and not stopping else None)
                except queue.Empty:
                    continue
                if message is None:
                    raise KitError("kit.gone", "kakunouko has ended")
                if "progress" in message:
                    if progress:
                        progress(message["progress"])
                elif "error" in message:
                    error = message["error"]
                    if error["key"] == "cancelled":
                        raise InterruptedError("Stopped")
                    raise KitError(error["key"], error.get("detail", ""), error.get("values"))
                else:
                    return message.get("result")
        finally:
            with self._mutex:
                self._waiting.pop(ident, None)

    def status(self, feature):
        return self.call("status", feature=feature)

    def ready(self, feature):
        return all(row["state"] == "ready" for row in self.status(feature))

    def path(self, component) -> Path:
        """Where a ready component is. Never write into a pack."""
        return Path(self.call("path", component=component)["path"])

    def install(self, feature, progress=None, cancelled=None):
        self.call("install", feature=feature, progress=progress, cancelled=cancelled)

    def repair(self, feature, progress=None, cancelled=None, *, replace=False):
        """Hash everything and fetch again what is damaged; with `replace` also damaged models of the user."""
        self.call("repair", feature=feature, replace=replace, progress=progress, cancelled=cancelled)

    def adopt(self, component, folder) -> bool:
        """Use an older install in place. False when the folder holds something else."""
        return self.call("adopt", component=component, folder=os.path.abspath(folder))["adopted"]

    def choose_model(self, component, path=None):
        self.call("model.choose", component=component, path=os.path.abspath(path) if path else "")

    def fetch_model(self, urls, path, progress=None, cancelled=None, *, sha256="", tokens=None):
        """Download a file of the user's choice, e.g. a LoRA, to `path` below the model folder.

        Returns path, size, sha256 and `verified`: whether the content is what `sha256` or the hash published by
        Hugging Face or ModelScope says. `tokens` maps a host to the bearer token for it."""
        return self.call("model.fetch", urls=list(urls), path=path, sha256=sha256 or "", tokens=tokens or {},
                         progress=progress, cancelled=cancelled)

    def mirrors(self):
        return self.call("mirrors.get")

    def set_mirrors(self, models="", packs=""):
        self.call("mirrors.set", models=models or "", packs=packs or "")

    def locations(self):
        """Folders by kind (models, components, updates). The first of each receives what is new."""
        return self.call("locations.get")

    def check_location(self, kind, folder):
        """Free space of `folder` and what a move there would take along. Fails when it cannot be used."""
        return self.call("locations.check", kind=kind, path=os.path.abspath(folder))

    def set_location(self, kind, folder, *, keep=True, read_only=False):
        """Use `folder` for new content; with `keep` the folders used so far are still read.

        `read_only` changes nothing about that and also looks for models in `folder`."""
        self.call("locations.set", kind=kind, path=os.path.abspath(folder), keep=keep, read_only=read_only)

    def move_location(self, kind, folder, progress=None, cancelled=None, *, own=False):
        """Take the content along. The app must have stopped using it. `own` includes models the user put there."""
        self.call("locations.move", kind=kind, path=os.path.abspath(folder), own=own, progress=progress, cancelled=cancelled)

    def inspect_bundle(self, path):
        """What an offline bundle holds. `path` is its folder or the list inside it."""
        return self.call("bundle.inspect", path=os.path.abspath(path))

    def import_bundle(self, path, progress=None, cancelled=None, *, reference=False, model_folder=""):
        """Install what is missing. With `reference` the models stay in the bundle. `model_folder` is the one the
        user agreed to; when it changed since, nothing is copied."""
        self.call("bundle.import", path=os.path.abspath(path), reference=reference, model_folder=os.fspath(model_folder),
                  progress=progress, cancelled=cancelled)

    def create_bundle(self, folder, features=(), progress=None, cancelled=None, *, platform="") -> Path:
        return Path(self.call("bundle.create", folder=os.path.abspath(folder), features=list(features), platform=platform,
                              progress=progress, cancelled=cancelled)["path"])

    def usage(self):
        """What takes space and which tools need it."""
        return self.call("usage")

    def clean(self, paths, progress=None, cancelled=None) -> int:
        """Remove things that usage() calls removable, and return the bytes freed."""
        return self.call("clean", paths=[os.fspath(p) for p in paths], progress=progress, cancelled=cancelled)["freed"]

    def checkup(self, feature, cancelled=None):
        return self.call("checkup", feature=feature, cancelled=cancelled)

    def diagnostics(self, target, logs=()):
        """Write a ZIP without names, home folders and keys. It is never sent anywhere."""
        self.call("diagnostics", target=os.path.abspath(target), logs=[os.path.abspath(p) for p in logs])
