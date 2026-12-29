"""Local-only model catalogue and one operation at a time per server."""
import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import threading


class ModelError(Exception):
    def __init__(self, message, status=409):
        super().__init__(message)
        self.status = status


def job(action, model, message, state="running"):
    return dict(action=action, model=model, state=state, message=message, bytes=None, total_bytes=None)


class Manager:
    def __init__(self, app, args, previous_job=None):
        import downloads
        self.downloads = downloads
        self.app = app
        self.args = args
        self.lock = threading.Lock()
        self.job = previous_job
        self.cancel = threading.Event()
        self.thread = None
        self.target = None
        self.closed = False

    def busy(self):
        with self.lock:
            return bool(self.job and self.job["state"] == "running")

    def catalogue(self):
        app = self.app
        rows = []
        with self.lock:
            current = self.job.copy() if self.job else None
        for k in app.MODELS.values():
            installed = app.ready(k)
            if (current and current["state"] == "running" and current["action"] == "download"
                    and current["model"] == k.name):
                installed = False
            rows.append(dict(id=k.name, title=k.title, card=k.card, installed=installed, description=k.what,
                             download_gb=k.fetch, disk_gb=k.disk, min_ram_gb=k.least,
                             required_disk_gb=0 if installed else self.downloads.required_disk_gb(k)))
        # This release requires a different runtime. Never offer an install
        # command that would feed GGUF data to the native Glimmer engine.
        rows.append(dict(id="lemonglimmer-hebrew-30b-gguf", title="LemonGlimmer Hebrew 30B",
                         card="https://huggingface.co/Lemonbuds/LemonGlimmer-Hebrew-30B-GGUF",
                         description="GGUF · Requires llama.cpp. Open the model card for setup.",
                         external=True, installed=False))
        return dict(active=self.args.model, free_disk_gb=round(shutil.disk_usage(app.HOME).free / app.GB, 1),
                    available_ram_gb=round(app.memory()[1] / app.GB, 1), models=rows, job=current)

    def request(self, body, inflight):
        """Call under Server.activity so a switch cannot race a new chat."""
        if not isinstance(body, dict) or set(body) != {"action", "model"}:
            raise ModelError("Send only the action and model ID.", 400)
        action, name = body["action"], body["model"]
        if action not in ("download", "cancel", "switch") or not isinstance(name, str):
            raise ModelError("Unknown model action or invalid model ID.", 400)
        k = self.app.MODELS.get(name)
        if not k:
            raise ModelError("This model is not in the local catalogue.", 404)
        with self.lock:
            if self.closed:
                raise ModelError("The server is shutting down.")
            if self.job and self.job["state"] == "running":
                if action == "cancel" and self.job["action"] == "download" and self.job["model"] == name:
                    self.cancel.set()
                    self.job["message"] = "Stopping download…"
                    return
                raise ModelError("Another model operation is in progress.")
            if action == "cancel":
                raise ModelError("There is no matching download in progress.")
            if name == self.args.model:
                raise ModelError("This model is already active.")
            if k.physical and self.app.memory()[0] < k.physical * self.app.GB:
                raise ModelError(f"{k.title} needs at least {k.physical} GB of total RAM.")
            installed = self.app.ready(k)
            if action == "switch":
                if not installed:
                    raise ModelError("Download this model before switching.")
                if inflight:
                    raise ModelError("Wait for all chat requests to finish before switching models.")
                if self.app.memory()[0] < k.least * self.app.GB:
                    raise ModelError(f"{name} needs at least {k.least} GB of RAM.")
                self.job = job(action, name, f"Loading {name}…")
                self.target = name
                return
            if installed:
                raise ModelError("This model is already installed.")
            required = self.downloads.required_disk_gb(k)
            if shutil.disk_usage(self.app.HOME).free < required * self.app.GB:
                raise ModelError(f"Free up at least {required:g} GB of disk space before downloading.", 507)
            self.job = job(action, name, "Preparing the download…")
            self.cancel.clear()
            self.thread = threading.Thread(target=self._install, args=(k,), daemon=True)
            try:
                self.thread.start()
            except RuntimeError:
                self.thread = self.job = None
                raise ModelError("Unable to start a download right now.", 503)

    def _install(self, k):
        def report(message, bytes_received=None, total_bytes=None):
            with self.lock:
                if not self.cancel.is_set():
                    self.job.update(message=message, bytes=bytes_received, total_bytes=total_bytes)

        try:
            threads = self.args.threads
            if k.engine == "glimmer":
                threads = max(2, min(threads, 31))
            self.downloads.install(k.name, self.app.INSTALLED, threads, self.cancel, report)
            if not self.app.ready(k):
                raise self.downloads.DownloadError("Installation incomplete. Please retry the download.")
            state, message = "done", f"{k.name} is installed."
        except self.downloads.DownloadError as error:
            state, message = "error", str(error)
        except Exception:
            state, message = "error", "Installation failed. Check your connection and disk space, then retry."
        with self.lock:
            self.job.update(state=state, message=message)

    def close(self):
        with self.lock:
            self.closed = True
            self.cancel.set()
            thread = self.thread
        if thread:
            thread.join(timeout=5)


def settings(original, name, first, default):
    """Keep launch settings in the parent. Apply engine-specific flags only where supported."""
    args = dict(original, model=name)
    if not first:
        args.update(what="start", open=False, slow=None)
    if name != default:
        args.update(prefix_cache=False, delta=False, draft="auto")
    if name in ("qwen3.8-27b", "inkling-2-mini"):
        args["memory"] = None
    if name and (name == "muse-glimmer-30b" or name.startswith("lemon-")) and args["threads"]:
        args["threads"] = max(2, min(31, args["threads"]))
    return args


def _run_engine(config):
    # Send the parsed CLI settings (including any API key) by a private socket,
    # never in the child command line, URL or a file. Only one engine may live.
    channel, child = socket.socketpair()
    with channel, child:
        fd = child.fileno()
        proc = subprocess.Popen([sys.executable, "-IB", str(Path(__file__).resolve()), str(fd)],
                                pass_fds=(fd,))
        child.close()
        try:
            channel.sendall(json.dumps(config).encode())
            channel.shutdown(socket.SHUT_WR)
            code = proc.wait()
            with channel.makefile("r", encoding="ascii") as events:
                ready = events.readline().strip() == "ready"
                target = events.readline().strip()
            return code, ready, target
        finally:
            if proc.poll() is None:
                proc.send_signal(signal.SIGINT)
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def supervise(args, app):
    """Restart a local engine on request. Retry the last working model once on load failure."""
    original = {key: value for key, value in vars(args).items() if key != "do"}
    name, previous, first, result = args.model, None, True, None
    while True:
        params = settings(original, name, first, app.USUAL)
        code, ready, target = _run_engine(dict(args=params, installed=app.INSTALLED, result=result))
        first = False
        if ready and not code and target in app.MODELS and target != name:
            previous, name = name, target
            result = job("switch", name, f"{name} is active.", "done")
        elif not ready and result and name and code and code not in (130, -signal.SIGINT, -signal.SIGTERM):
            minimum = app.MODELS[name].least
            recovery = f"Restored {previous}." if previous else "Choose another model or try again."
            message = (f"Could not start {name}. {recovery} Check that at least "
                       f"{minimum} GB of RAM is available and the installation is complete.")
            print(f"Could not start {name}. Returning to {previous or 'the model picker'}.",
                  file=sys.stderr, flush=True)
            result = job("switch", name, message, "error")
            name, previous = previous, None
        else:
            raise SystemExit(code if code >= 0 else 128 - code)


def worker(channel):
    with channel.makefile("rb") as stream:
        config = json.load(stream)
    from lemoncake.app import main
    # Serve the web interface shipped with the standalone launcher.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    args = argparse.Namespace(**config["args"])
    manager = Manager(main, args, config["result"])
    main.run_engine(args, manager, channel)


if __name__ == "__main__":
    # The HTTP handler imports ModelError from this module. Keep its identity.
    sys.modules["model_manager"] = sys.modules[__name__]
    with socket.socket(fileno=int(sys.argv[1])) as pipe:
        try:
            worker(pipe)
        except KeyboardInterrupt:
            sys.exit(130)
        except (OSError, ValueError, subprocess.CalledProcessError) as error:
            sys.exit(f"The model could not start. {error}")
