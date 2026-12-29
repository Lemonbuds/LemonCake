"""Validate a binary release on its target host without fetching weights."""
from pathlib import Path
import ctypes
import subprocess
import tempfile
import sys
import zipfile

from lemoncake.app import main
import binaries

wheel = Path(sys.argv[1])
with zipfile.ZipFile(wheel) as z:
    assert not any(f.endswith((".cpp", ".inc", ".h", ".c", ".pyx", ".pyc")) for f in z.namelist())
    assert "lemoncake/ENGINE-LICENSE.txt" in z.namelist()

for name in ("store", "model", "kept", "prefix", "delta_session", "engines"):
    mod = __import__(name)
    assert mod.__file__.endswith(".abi3.so"), name

for library in sorted(binaries.LIB.glob("*.so")):
    ctypes.CDLL(str(library))
with tempfile.TemporaryDirectory() as work:
    for entry in main.MODELS.values():
        entry.place = work
        lib = Path(main.library(entry, 4))
        assert lib.read_bytes() == binaries.binary(entry.engine, 4).read_bytes()
subprocess.run([str(binaries.LIB / "test_kernels")], check=True)
subprocess.run([sys.executable, "-IB", str(Path(__file__).with_name("smoke.py"))], check=True)
