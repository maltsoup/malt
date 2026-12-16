#!/usr/bin/env python3
"""Mirror the GTA V web port's assets to a public Hugging Face dataset.

Downloads the current build from fiveplay.lol and uploads the files with
their /b/ and /data/ paths preserved, so the service worker can serve them
straight from:

  https://huggingface.co/datasets/<repo>/resolve/main/<path>

The download is resumable (complete files are reused) and the upload first
commits the files the boot screen needs, then the rest of the game data.

Usage:
  hf auth login
  python3 gta/upload-hf.py --repo maltsoup/gta5webport-assets

  python3 gta/upload-hf.py --download-only
  python3 gta/upload-hf.py --upload-only
  python3 gta/upload-hf.py --priority-only
  python3 gta/upload-hf.py --fallback-shaders

Set GTA_HF_CACHE to choose the local download directory (default:
~/.cache/gta5webport-assets).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

UPSTREAM = "https://fiveplay.lol"
DEFAULT_REPO = "maltsoup/gta5webport-assets"
DEFAULT_CACHE = Path(
    os.environ.get("GTA_HF_CACHE", Path.home() / ".cache" / "gta5webport-assets")
)
USER_AGENT = "Mozilla/5.0 (compatible; malt-site-asset-sync/1.0)"
CHUNK = 1024 * 1024

README = """---
license: other
pretty_name: GTA V web port assets
tags:
  - gta-v
  - webport
---

Public game assets for the fan-made GTA V web port hosted on malt.pepr.org.

This is an unofficial, non-commercial fan project. Grand Theft Auto V names,
artwork, audio and game data belong to Rockstar Games and Take-Two
Interactive. This dataset is not affiliated with or endorsed by either
company. The files are referenced directly by the site and are not intended
as a general-purpose asset library.
"""


def log(message: str) -> None:
    print(message, flush=True)


def open_url(url: str, headers: dict[str, str] | None = None, timeout: int = 60):
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, **(headers or {})}
    )
    return urllib.request.urlopen(request, timeout=timeout)


def fetch_text(path: str) -> str:
    with open_url(UPSTREAM + path) as response:
        return response.read().decode("utf-8", "replace")


def fetch_json(path: str):
    with open_url(UPSTREAM + path) as response:
        return json.loads(response.read().decode("utf-8"))


def build_file_list(fallback_shaders: bool) -> list[tuple[str, int | None, bool]]:
    """Return (repo path, expected size or None, optional) triples."""
    html = fetch_text("/v1.html")
    match = re.search(r"const\s+BASE\s*=\s*'([^']*)'", html)
    if not match or not match.group(1).startswith("/b/"):
        raise SystemExit("Could not find the build BASE in upstream /v1.html")
    build = match.group(1).lstrip("/")
    log(f"Upstream build: {build}")

    entries: dict[str, tuple[int | None, bool]] = {}

    def add(path: str, size: int | None = None, optional: bool = False) -> None:
        entries[path] = (size, optional)

    # Engine, worker scripts and title screen files.
    for name in [
        "game.js",
        "game.wasm",
        "loader.js",
        "io_worker.js",
        "wgpu_worker.js",
        "audio-worklet.js",
    ]:
        add(f"{build}/{name}")

    for name in [
        "title/chalet.woff",
        "title/fiveplay_logo.png",
        "title/spinner.png",
        "title/art/beach_bg.webp",
        "title/art/beach_fg.webp",
    ]:
        add(f"{build}/{name}", optional=True)

    for index in range(17):
        for layer in ["background", "foreground"]:
            add(
                f"{build}/title/art/ls{index}_{layer}.webp",
                optional=True,
            )
    for extra in [
        "ls1_foreground_franklin",
        "ls2_foreground_chop",
        "ls12_foreground_michael",
    ]:
        add(f"{build}/title/art/{extra}.webp", optional=True)

    # Shader packs: the game normally loads these, not the individual files.
    shader_base = f"{build}/shaders"
    add(f"{shader_base}/index.json")
    add(f"{shader_base}/pipelines.json", optional=True)
    add(f"{shader_base}/pipelines_low.json", optional=True)
    shader_index = fetch_json(f"/{shader_base}/index.json")
    for pack in shader_index.get("_packs", []):
        file_name = pack.get("file")
        size = pack.get("bytes")
        if isinstance(file_name, str):
            add(
                f"{shader_base}/{file_name}",
                size if isinstance(size, int) else None,
            )
    if fallback_shaders:
        for key, info in shader_index.items():
            if key.startswith("_") or not isinstance(info, dict) or not info.get("ok"):
                continue
            add(f"{shader_base}/{key}.wgsl", optional=True)
            if info.get("consts"):
                add(f"{shader_base}/{key}.consts.json", optional=True)

    # Streamed game data: manifest.json lists every data file with its size.
    manifest = fetch_json("/data/manifest.json")
    add("data/manifest.json")
    add("data/bootset.json")
    add("data/bootset_low.json", optional=True)
    for item in manifest.get("files", []):
        if not isinstance(item, list) or not item or not isinstance(item[0], str):
            continue
        size = item[1] if len(item) > 1 and isinstance(item[1], int) else None
        add(f"data/{item[0]}", size)

    return [(path, meta[0], meta[1]) for path, meta in entries.items()]


def bootset_paths() -> set[str]:
    bootset = fetch_json("/data/bootset.json")
    paths: set[str] = set()
    for entry in bootset:
        if (
            isinstance(entry, list)
            and len(entry) >= 1
            and isinstance(entry[0], str)
            and entry[0]
        ):
            paths.add(entry[0])
    return paths


def download_one(
    root: Path, path: str, expected: int | None, optional: bool
) -> tuple[str, str]:
    dest = root / path
    if dest.exists():
        size = dest.stat().st_size
        if expected is not None and size != expected:
            log(
                f"warning: {path} is {size} bytes but manifest says {expected}; "
                "keeping the complete cached copy"
            )
        return path, "cached"

    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    url = UPSTREAM + "/" + urllib.parse.quote(path, safe="/")
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            with open_url(url) as response:
                length_header = response.headers.get("Content-Length")
                length = int(length_header) if length_header and length_header.isdigit() else None
                written = 0
                with open(part, "wb") as handle:
                    while True:
                        chunk = response.read(CHUNK)
                        if not chunk:
                            break
                        handle.write(chunk)
                        written += len(chunk)
                if length is not None and written != length:
                    raise IOError(f"short read: {written} != {length}")
                if expected is not None and written != expected:
                    log(
                        f"warning: {path} downloaded {written} bytes but manifest "
                        f"says {expected}; keeping the upstream file"
                    )
            os.replace(part, dest)
            return path, "downloaded"
        except urllib.error.HTTPError as error:
            last_error = error
            if error.code == 404 and optional:
                try:
                    part.unlink()
                except FileNotFoundError:
                    pass
                return path, "missing"
            time.sleep(1.5 * (attempt + 1))
        except Exception as error:  # network/truncation: retry
            last_error = error
            try:
                part.unlink()
            except FileNotFoundError:
                pass
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Could not download {path}: {last_error}")


def download_all(
    root: Path, files: list[tuple[str, int | None, bool]], jobs: int
) -> None:
    root.mkdir(parents=True, exist_ok=True)
    lock = threading.Lock()
    counts = {"cached": 0, "downloaded": 0, "missing": 0}
    total = len(files)
    done = 0
    started = time.time()

    def report() -> None:
        if done % 100 == 0 or done == total:
            elapsed = time.time() - started
            log(
                f"download {done}/{total} "
                f"(downloaded {counts['downloaded']}, cached {counts['cached']}, "
                f"missing {counts['missing']}) {elapsed:.0f}s"
            )

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        futures = {
            pool.submit(download_one, root, path, expected, optional): path
            for path, expected, optional in files
        }
        for future in as_completed(futures):
            path = futures[future]
            try:
                _, state = future.result()
            except Exception as error:
                raise SystemExit(str(error))
            with lock:
                counts[state] += 1
                done += 1
                report()


def write_dataset_readme(root: Path) -> None:
    (root / "README.md").write_text(README, encoding="utf-8")


def is_priority_path(
    path: str, boot: set[str], size: int | None = None
) -> bool:
    if path.startswith("b/"):
        return True
    if path in {"data/manifest.json", "data/bootset.json", "data/bootset_low.json"}:
        return True
    if path.startswith("data/"):
        if path[len("data/") :] not in boot:
            return False
        # The boot set's ranges only cover part of some large archives;
        # uploading the whole archive belongs in the full upload instead.
        return size is None or size <= 4 * 1024 * 1024
    return False


def make_priority_tree(
    root: Path, files: list[tuple[str, int | None, bool]], boot: set[str]
) -> Path:
    priority = root.with_name(root.name + "-priority")
    if priority.exists():
        shutil.rmtree(priority)
    priority.mkdir(parents=True)
    keep: list[str] = []
    for path, size, optional in files:
        if optional or not is_priority_path(path, boot, size):
            continue
        keep.append(path)
    for path in keep:
        source = root / path
        if not source.exists():
            continue
        target = priority / path
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(source, target)
        except OSError:
            shutil.copy2(source, target)
    log(f"Priority tree: {len(keep)} files -> {priority}")
    return priority


def hf_binary() -> str:
    candidates = [
        shutil.which("hf"),
        str(Path.home() / ".local" / "bin" / "hf"),
    ]
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    raise SystemExit("The Hugging Face CLI (`hf`) is not installed. Run: pip install -U huggingface_hub")


def ensure_repo(repo: str) -> None:
    try:
        from huggingface_hub import HfApi
    except ImportError as error:
        raise SystemExit(
            "huggingface_hub is not installed. Run: pip install -U huggingface_hub"
        ) from error
    api = HfApi()
    info = api.create_repo(repo_id=repo, repo_type="dataset", private=False, exist_ok=True)
    log(f"Hugging Face dataset ready: {info}")


def hf_upload(repo: str, source: Path, remote: str, message: str) -> None:
    command = [
        hf_binary(),
        "upload",
        repo,
        str(source),
        remote,
        "--repo-type",
        "dataset",
        "--commit-message",
        message,
    ]
    log("+ " + " ".join(command))
    result = subprocess.run(command)
    if result.returncode != 0:
        raise SystemExit(f"hf upload failed with status {result.returncode}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=DEFAULT_REPO)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    parser.add_argument("--jobs", type=int, default=8)
    parser.add_argument("--download-only", action="store_true")
    parser.add_argument("--upload-only", action="store_true")
    parser.add_argument("--priority-only", action="store_true")
    parser.add_argument(
        "--fallback-shaders",
        action="store_true",
        help="Also mirror the individual shader files used only if a pack fails",
    )
    args = parser.parse_args()

    root: Path = args.cache
    log(f"Cache: {root}")
    files = build_file_list(args.fallback_shaders)
    boot = bootset_paths()
    priority_paths = {
        path
        for path, size, optional in files
        if not optional and is_priority_path(path, boot, size)
    }
    priority_files = [item for item in files if item[0] in priority_paths]
    rest_files = [item for item in files if item[0] not in priority_paths]

    if not args.upload_only:
        download_all(root, priority_files, args.jobs)
        write_dataset_readme(root)

    if args.download_only:
        if not args.upload_only:
            download_all(root, rest_files, args.jobs)
        log("Download complete.")
        return

    ensure_repo(args.repo)

    priority = make_priority_tree(root, files, boot)
    hf_upload(
        args.repo,
        priority,
        ".",
        "Add GTA V web port engine, boot data and shader packs",
    )
    if args.priority_only:
        log("Priority upload complete.")
        return

    if not args.upload_only:
        download_all(root, rest_files, args.jobs)
        write_dataset_readme(root)

    hf_upload(args.repo, root, ".", "Add the rest of the GTA V web port data")
    log(f"Done: https://huggingface.co/datasets/{args.repo}")


if __name__ == "__main__":
    main()
