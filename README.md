# 🍋 LemonCake

Run a language model locally on your CPU. Choose a model in your browser, chat with a document, or connect a coding tool to a local OpenAI-compatible API.

**Alpha 0.5.0a5** · Apple silicon and Linux · [Models on Hugging Face](https://huggingface.co/Lemonbuds) · [PyPI](https://pypi.org/project/lemoncake/0.5.0a5/)

**Engine license** · Free for personal use and noncommercial research. Commercial use requires a [paid license](https://github.com/Lemonbuds/LemonCake/blob/main/ENGINE-LICENSE.txt). [Commercial inquiries](https://github.com/Lemonbuds/LemonCake/issues/new)

## Get started

[Download for Mac](https://github.com/Lemonbuds/LemonCake/releases/download/lemoncake-v0.5.0a5/Lemoncake-0.5.0a5-arm64.dmg) · [Terminal installer](https://github.com/Lemonbuds/LemonCake/releases/download/lemoncake-v0.5.0a5/install.sh) · [SHA-256 checksums](https://github.com/Lemonbuds/LemonCake/releases/download/lemoncake-v0.5.0a5/SHA256SUMS)

On an Apple silicon Mac with macOS 13 or later, open the disk image and drag Lemoncake into Applications. Open the app and follow the setup prompts. This preview has an ad hoc signature only. It has no Apple Developer ID signature or notarization. macOS may block it.

For the terminal, run `sh install.sh --open` from the download folder. Alternatively, use [uv](https://docs.astral.sh/uv/) or install in an active Python virtual environment.

```sh
uv tool install lemoncake
lemoncake open
```

```sh
python3 -m pip install lemoncake
lemoncake open
```

Use standard CPython 3.9 or newer. Setup needs internet access. Use Apple silicon on macOS or Linux with glibc 2.36 or newer on x86-64 (Haswell class with AVX2, FMA, F16C and BMI2) or ARM64 (Armv8.2 with dot product support). On macOS, install the Command Line Tools if prompted for Python. Linux users installing via the shell script need Python venv support.

The engine is precompiled. The launcher selects a bundled worker count up to your CPU budget and reports rounding. Glimmer needs at least two workers. The portable Linux build does not require AVX-512 or AMX. Performance may differ from earlier builds compiled on your machine.

Upgrading from 0.5.0a4? Run `python3 -m pip install --upgrade lemoncake`, use `uv tool upgrade lemoncake`, or download the new Mac app. An older installer saved on your machine may still point to the retired package. Installed models stay on disk.

## Pick a model

The browser opens on your computer. Check available RAM and disk space, compare the models, then click **Download**. When the download finishes, click **Switch** and start chatting. Keep the app or server running while you work.

- [Lemon Drop](https://huggingface.co/Lemonbuds/Lemon-Drop-30B-3bit), [Lemon Zest](https://huggingface.co/Lemonbuds/Lemon-Zest-30B-3bit) and [Lemon Twist](https://huggingface.co/Lemonbuds/Lemon-Twist-30B-3bit) are available in the picker.
- [LemonGlimmer Hebrew](https://huggingface.co/Lemonbuds/LemonGlimmer-Hebrew-30B-GGUF) is a separate GGUF download. Follow its model card to run it.

## Use the CLI and API

With a model running, open another terminal.

```sh
lemoncake models
lemoncake status
lemoncake ask "Explain quantum computing in two sentences."
lemoncake chat --file ./contract.txt
lemoncake connect
```

For compatible clients, set the base URL to `http://127.0.0.1:8080/v1`. Get the active model ID from `GET /v1/models` and use it with `POST /v1/chat/completions`. Keep the server on localhost.

## Run this checkout

This repository contains the web app, local model manager, CLI launcher, installer and Mac launcher. The inference runtime is a versioned dependency from PyPI. The packaged installers use the interface bundled with that dependency. To run and test the interface in this checkout, use a virtual environment.

```sh
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r requirements.txt
python3 tests/smoke.py
./lemoncake open
```

The smoke test checks the catalog and web files on a temporary local port without downloading models.

## Terms

The app and launcher source code is licensed under [Apache 2.0](https://github.com/Lemonbuds/LemonCake/blob/main/LICENSE). Read the separate engine terms with `lemoncake --license`. Each model has its own terms. Review its model card before downloading. You are solely responsible for your use of this alpha and its outputs. Verify important answers independently.
