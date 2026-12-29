#!/bin/sh
# Lemoncake 0.5.0a5 for Apple silicon and Linux. Run with sh install.sh.
# The outer block must arrive intact before a piped install can start.
{
    set -eu
    umask 077
    if ! command -v python3 >/dev/null 2>&1; then
        echo "Lemoncake needs Python 3.9 or newer. On a Mac, run xcode-select --install first." >&2
        exit 1
    fi
    exec python3 -IB - "$@" <<'LEMONCAKE_INSTALLER'
import fcntl
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

VERSION = "0.5.0a5"
WHEELS = {
    "lemoncake-0.5.0a5-cp39-abi3-macosx_11_0_arm64.whl": "7eee3783043c24392a8628fafd1f851822384a05d8d28853c1adced90fa6aeec",
    "lemoncake-0.5.0a5-cp39-abi3-manylinux_2_36_aarch64.whl": "08f7f30621996b2e6c89f8419c77eeb482a426a56121da963ade0d06ef6d6522",
    "lemoncake-0.5.0a5-cp39-abi3-manylinux_2_36_x86_64.whl": "97e13fae29bf14524159d66dc70bada57d4814bcc36bdeb04c08de20c5f3ea07",
}
DIGEST = hashlib.sha256("".join(WHEELS.values()).encode()).hexdigest()
MARK = ".lemoncake-wheel"
HOME = Path(os.environ.get("HOME", ""))
ROOT = HOME / ".local/share/lemoncake"
LINK = HOME / ".local/bin/lemoncake"


def note(message):
    print(message, file=sys.stderr, flush=True)


def managed_link():
    if not os.path.lexists(LINK):
        return False
    if LINK.is_symlink():
        target = Path(os.readlink(LINK))
        folder = target.parent.parent
        if (folder.parent == ROOT and target == folder / "bin/lemoncake"
                and (folder / MARK).is_file()):
            return True
    sys.exit(f"Another installation owns {LINK}. Move it before installing the Lemoncake command.")


def works(folder):
    executable = folder / "bin/lemoncake"
    probe = "import certifi, numpy, tokenizers; assert tokenizers.__version__ == '0.22.2'"
    try:
        subprocess.run([folder / "bin/python", "-IB", "-c", probe], check=True,
                       stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        version = subprocess.check_output([executable, "--version"], stderr=subprocess.DEVNULL, text=True)
        return version.strip() == "lemoncake " + VERSION
    except (OSError, subprocess.CalledProcessError):
        return False


def prepare():
    # A venv's entry point contains its absolute path. Create it in place,
    # then expose the command only after pip and both startup probes succeed.
    prefix = VERSION + "-" + DIGEST[:12] + "-"
    for folder in ROOT.glob(prefix + "*"):
        stamp = folder / MARK
        if stamp.is_file() and stamp.read_text() == DIGEST and works(folder):
            return folder / "bin/lemoncake"
    note("Setting up Lemoncake " + VERSION + ". This downloads Python packages only.")
    folder = Path(tempfile.mkdtemp(prefix=prefix, dir=ROOT))
    try:
        if subprocess.call([sys.executable, "-I", "-m", "venv", folder], stdout=sys.stderr):
            sys.exit("Could not create a private Python environment. On Debian or Ubuntu install python3-venv.")
        # Keep package installs in this environment even with custom pip destinations.
        sources = {"PIP_NO_INDEX", "PIP_FIND_LINKS", "PIP_INDEX_URL", "PIP_EXTRA_INDEX_URL", "PIP_CERT"}
        env = {k: v for k, v in os.environ.items() if not k.startswith("PIP_") or k in sources}
        env["PIP_CONFIG_FILE"] = os.devnull
        note("Free for personal use and noncommercial research. Commercial use requires a paid engine license.")
        note("https://github.com/Lemonbuds/LemonCake/blob/main/ENGINE-LICENSE.txt")
        packages = folder / "downloads"
        packages.mkdir()
        command = [folder / "bin/python", "-I", "-m", "pip", "download", "--only-binary=:all:",
                   "--no-deps", "--no-input", "--disable-pip-version-check", "--no-cache-dir",
                   "--quiet", "--dest", packages, "lemoncake==" + VERSION]
        if subprocess.call(command, env=env, stdout=sys.stderr):
            sys.exit("No compatible LemonCake download. Check your network, Python and platform.")
        files = list(packages.glob("*.whl"))
        if len(files) != 1 or WHEELS.get(files[0].name) != hashlib.sha256(files[0].read_bytes()).hexdigest():
            sys.exit("The wheel did not match the expected SHA-256 digest. Installation cancelled.")
        wheel = files[0]
        result = subprocess.call([folder / "bin/python", "-I", "-m", "pip", "install",
                                  "--only-binary=:all:", "--no-input", "--disable-pip-version-check",
                                  "--quiet", "--no-cache-dir", wheel], env=env, stdout=sys.stderr)
        if result:
            sys.exit("Could not install the Python packages. Check your connection and try again.")
        shutil.rmtree(packages)
        if not works(folder):
            sys.exit("Lemoncake could not start. Check your Python installation and retry.")
        (folder / MARK).write_text(DIGEST)
        return folder / "bin/lemoncake"
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise


def install():
    for key in ("PYTHONPATH", "PYTHONHOME"):
        os.environ.pop(key, None)
    if sys.version_info < (3, 9):
        sys.exit("Lemoncake needs Python 3.9 or newer.")
    if not HOME.is_absolute():
        sys.exit("Set HOME to your home directory.")
    if sys.argv[1:] not in ([], ["--open"], ["--app"], ["--uninstall"]):
        sys.exit("Usage: sh install.sh [--open | --app | --uninstall]")
    if sys.argv[1:] == ["--uninstall"]:
        if managed_link():
            LINK.unlink()
        print("Lemoncake command removed. App files and models are unchanged.")
        return
    if sys.platform == "darwin" and platform.machine() != "arm64":
        sys.exit("Use a native Apple silicon terminal and Python.")
    if sys.platform not in ("darwin", "linux"):
        sys.exit("Lemoncake runs on Apple silicon or Linux.")
    app = sys.argv[1:] == ["--app"]
    ROOT.mkdir(parents=True, exist_ok=True)
    with (ROOT / ".install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not app:
            managed_link()
        executable = prepare()
        if app:
            print(executable)
            return
        LINK.parent.mkdir(parents=True, exist_ok=True)
        if managed_link():
            with tempfile.TemporaryDirectory(dir=LINK.parent) as tmp:
                new = Path(tmp) / "lemoncake"
                new.symlink_to(executable)
                new.replace(LINK)
        else:
            LINK.symlink_to(executable)
    print(f"Installed Lemoncake {VERSION} at {LINK}", flush=True)
    if sys.argv[1:] == ["--open"]:
        os.execv(executable, [str(executable), "open"])
    if shutil.which("lemoncake") != str(LINK):
        print('Open the model picker now with "$HOME/.local/bin/lemoncake" open')
        print('For lemoncake open in this terminal, run export PATH="$HOME/.local/bin:$PATH"')
    else:
        print("Open the model picker with lemoncake open")


try:
    install()
except (OSError, ValueError) as error:
    sys.exit(f"Could not install Lemoncake. {error}")
except KeyboardInterrupt:
    sys.exit("Installation cancelled.")
LEMONCAKE_INSTALLER
}
