"""Build a drag-to-Applications disk image using only Apple tools. No uploads."""
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess


def run(*args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL)


def icon(svg, target, work):
    folder = work / "Lemoncake.iconset"
    folder.mkdir()
    for size in (16, 32, 128, 256, 512):
        for scale, suffix in ((1, ""), (2, "@2x")):
            pixels = str(size * scale)
            run("sips", "-s", "format", "png", "-z", pixels, pixels, svg,
                "--out", folder / f"icon_{size}x{size}{suffix}.png")
    run("iconutil", "-c", "icns", folder, "-o", target)


def build(source: Path, installer: Path, work: Path, identity="-") -> Path:
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Build the Apple silicon app on an Apple silicon Mac.")
    version = (source / "VERSION").read_text().split()[0]
    release, _, revision = re.fullmatch(r"(\d+\.\d+\.\d+)([ab]|rc)?(\d+)?", version).groups()
    disk = work / "image"
    app = disk / "Lemoncake.app"
    resources = app / "Contents/Resources"
    resources.mkdir(parents=True)
    executable = app / "Contents/MacOS/Lemoncake"
    executable.parent.mkdir()
    run("swiftc", "-swift-version", "5", "-target", "arm64-apple-macosx13.0", "-O",
        source / "tools/Lemoncake.swift", "-o", executable)
    icon(source / "app/web/favicon.svg", resources / "Lemoncake.icns", work)
    for file in (installer, source / "LICENSE", source / "NOTICE", source / "ENGINE-LICENSE.txt"):
        shutil.copyfile(file, resources / file.name)
    info = dict(CFBundleName="Lemoncake", CFBundleDisplayName="Lemoncake", CFBundlePackageType="APPL",
                CFBundleIdentifier="com.lemonbuds.lemoncake", CFBundleExecutable="Lemoncake",
                CFBundleIconFile="Lemoncake.icns", CFBundleShortVersionString=release,
                CFBundleVersion=revision or "1", LSMinimumSystemVersion="13.0",
                NSHighResolutionCapable=True)
    (app / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
    sign = ["codesign", "--force", "--sign", identity]
    if identity != "-":
        sign.append("--timestamp")
    run(*sign, "--options", "runtime", app)
    run("codesign", "--verify", "--strict", "--deep", app)
    (disk / "Applications").symlink_to("/Applications")
    (disk / "Start Here.txt").write_text(
        f"Lemoncake {version} for Apple silicon  ·  Alpha preview\n\n"
        "1. Drag Lemoncake into Applications.\n"
        "2. Open Lemoncake from Applications. If asked, install Apple’s tools and click Try Again.\n"
        "3. Choose a model in your browser. Review its size before clicking Download.\n"
        "4. Once installed, click Switch to start chatting.\n\n"
        "Free for personal use and noncommercial research. Commercial use requires a paid engine license.\n"
        "The first setup needs an internet connection. Model downloads are separate.\n"
        "Keep Lemoncake open while you chat. Stop & Quit frees the model’s memory.\n"
        "You are solely responsible for your use of this alpha and its outputs.\n",
        encoding="utf-8")
    image = work / f"Lemoncake-{version}-arm64.dmg"
    run("hdiutil", "create", "-fs", "HFS+", "-format", "UDZO", "-volname", "Lemoncake",
        "-srcfolder", disk, image)
    if identity != "-":
        run(*sign, image)
    run("hdiutil", "verify", image)
    return image
