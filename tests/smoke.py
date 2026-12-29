"""Test the UI and catalog without loading weights. Run with the runtime installed."""
from pathlib import Path
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

root = Path(__file__).resolve().parents[1]
cmd = [sys.executable, "-IB", str(root / "lemoncake")]
with tempfile.TemporaryDirectory() as home:
    env = dict(os.environ, HOME=home, LEMONCAKE_HOME=home, LEMONCAKE_KEY="")
    models = subprocess.check_output(cmd + ["models"], text=True, env=env)
    for name in ("lemon-drop-30b", "lemon-zest-30b", "lemon-twist-30b"):
        assert name in models, name
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = subprocess.Popen(cmd + ["open", "--port", str(port), "--no-browser"], env=env)
    try:
        base = f"http://127.0.0.1:{port}/"
        for i in range(100):
            if server.poll() is not None:
                raise RuntimeError("Server stopped before opening")
            try:
                with urllib.request.urlopen(base, timeout=2):
                    break
            except urllib.error.URLError:
                time.sleep(0.1)
        else:
            raise TimeoutError("Server did not open")
        for file in ("index.html", "app.js", "app.css", "favicon.svg"):
            with urllib.request.urlopen(base + file, timeout=3) as response:
                data = response.read()
                expected = (root / "app/web" / file).read_bytes()
                assert data == expected, (file, len(data), len(expected), data[:100])
    finally:
        server.terminate()
        server.wait(timeout=10)
print("Catalog and local web interface passed.")
