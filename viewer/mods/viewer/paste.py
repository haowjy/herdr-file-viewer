"""Read the local clipboard, then stream files to the chosen machine."""
import datetime
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import unquote, urlsplit

# Herdr reloads a mod when a file in its folder changes: no __pycache__ beside these files.
sys.dont_write_bytecode = True
from receive import receive  # noqa: E402

RECEIVE = (Path(__file__).parent / "receive.py").read_text(encoding="utf-8")

MIB = 1 << 20
# Leave headroom for reading the clipboard and shutting down within Herdr's
# 600-second cap. A budget applies to the whole selection, not to each file.
LIMITS = {
    False: (4096, 8),  # local: MiB, budgeted MiB per second
    True: (512, 3),    # remote (~7 MB/s measured; 3 MiB/s leaves >2x margin)
}

MAC_CLIPBOARD = """
ObjC.import("AppKit");
function run(argv) {
    const board = $.NSPasteboard.generalPasteboard;
    if (argv[0] === "files") {
        const urls = board.readObjectsForClassesOptions(
            [$.NSURL], $({NSPasteboardURLReadingFileURLsOnlyKey: true}));
        if (urls.isNil()) return "";
        return ObjC.deepUnwrap(urls).map(url => ObjC.unwrap(url.absoluteString)).join("\\n");
    }
    const image = $.NSImage.alloc.initWithPasteboard(board);
    if (image.isNil()) throw Error("Clipboard has no image");
    const bitmap = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
    if (!bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
        .writeToFileAtomically(argv[0], true)) throw Error("Couldn't read clipboard image");
}
"""


def run(argv, *, deadline, machine="", **kwargs):
    left = deadline - time.monotonic()
    if left <= 0:
        raise ValueError("Paste timed out")
    if machine:
        argv = ["hc", "exec", "--on", machine, "--timeout", str(min(600, int(left) + 1)),
                *(["-i"] if "input" in kwargs or "stdin" in kwargs else []), "--", *argv]
    try:
        result = subprocess.run(argv, stderr=subprocess.PIPE, timeout=left, **kwargs)
    except subprocess.TimeoutExpired:
        raise ValueError("Paste timed out") from None
    if result.returncode:
        detail = result.stderr.decode(errors="replace").strip()
        raise ValueError((detail.splitlines()[-1] if detail else "") or f"{argv[0]} failed")
    return result.stdout


def file_paths(text):
    paths = []
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        url = urlsplit(line)
        path = unquote(url.path, errors="strict")
        if (url.scheme != "file" or url.netloc.lower() not in ("", "localhost")
                or url.query or url.fragment or not path.startswith("/")
                or re.search(r"[\x00-\x1f\x7f]", path)):
            raise ValueError("Clipboard contains a file that isn't a local path")
        file = Path(path)
        if not file.is_file():
            raise ValueError(f"Only regular files can be pasted: {file.name or path}")
        paths.append(file)
    return paths


def clipboard(tmp, allow_files, deadline):
    def read_clipboard(argv, **kwargs):
        return run(argv, deadline=deadline, **kwargs)

    if sys.platform == "darwin":
        if allow_files:
            paths = file_paths(read_clipboard(["osascript", "-l", "JavaScript", "-e", MAC_CLIPBOARD, "files"],
                                   stdout=subprocess.PIPE).decode())
            if paths:
                return paths
        if shutil.which("pngpaste"):
            read_clipboard(["pngpaste", str(tmp)])
        else:
            read_clipboard(["osascript", "-l", "JavaScript", "-e", MAC_CLIPBOARD, str(tmp)])
    else:
        if (os.environ.get("WAYLAND_DISPLAY") or os.environ.get("WAYLAND_SOCKET")) and shutil.which("wl-paste"):
            targets = ["wl-paste", "--list-types"]
            read = ["wl-paste", "--no-newline", "--type"]
        elif os.environ.get("DISPLAY") and shutil.which("xclip"):
            targets = ["xclip", "-selection", "clipboard", "-o", "-t", "TARGETS"]
            read = ["xclip", "-selection", "clipboard", "-o", "-t"]
        else:
            raise ValueError("No clipboard tool available (install wl-clipboard or xclip)")
        types = read_clipboard(targets, stdout=subprocess.PIPE).decode().split()
        if allow_files and "text/uri-list" in types:
            paths = file_paths(read_clipboard([*read, "text/uri-list"], stdout=subprocess.PIPE).decode())
            if paths:
                return paths
        kind = next((kind for kind in ("png", "jpeg", "webp", "bmp", "tiff", "gif")
                     if f"image/{kind}" in types), None)
        if not kind:
            raise ValueError("Clipboard has no image or copied files" if allow_files else "Clipboard has no image")
        source = tmp if kind == "png" else tmp.with_suffix("." + kind)
        with source.open("wb") as out:
            read_clipboard([*read, f"image/{kind}"], stdout=out)
        if source != tmp:
            convert = shutil.which("magick") or shutil.which("convert")
            if not convert:
                raise ValueError("Clipboard image isn't PNG (install ImageMagick to convert it)")
            read_clipboard([convert, f"{source}[0]", str(tmp)])
    with tmp.open("rb") as image:
        if image.read(8) != b"\x89PNG\r\n\x1a\n":
            raise ValueError("Clipboard didn't provide a PNG image")
    return [tmp]


def transfer(directory, machine, name, source, *, mode, size, deadline):
    if not machine:
        return receive(directory, name, size, mode, source)

    def there(argv, **kwargs):
        return run(argv, deadline=deadline, machine=machine, **kwargs)

    def line(argv, **kwargs):
        return there(argv, stdout=subprocess.PIPE, **kwargs).decode().rstrip("\n")
    remote = ["python3", "-c", RECEIVE, directory, name, str(size), mode]
    if size <= 8 * MIB:  # hc buffers at most 8 MiB of stdin
        return line(remote, stdin=source)
    stage = line(["mktemp", "-d", os.path.join(directory, ".viewer-paste-XXXXXX")])
    path = os.path.join(stage, "bytes")
    try:
        while chunk := source.read(4 * MIB):
            there(["sh", "-c", 'cat >> "$1"', "_", path], input=chunk)
        return line([*remote, path])
    finally:
        try:
            run(["sh", "-c", 'rm -f "$1/bytes"; rmdir "$1"', "_", stage], machine=machine,
                deadline=time.monotonic() + 8)
        except (OSError, ValueError):
            # A later paste reaps the stage if the destination is unreachable.
            pass


def paste(directory, machine, allow_files):
    names = []
    try:
        prepare = time.monotonic() + 45
        with tempfile.TemporaryDirectory(prefix="viewer-clipboard-") as work:
            tmp = Path(work) / datetime.datetime.now().strftime("image-%Y%m%d-%H%M%S.png")
            files = clipboard(tmp, allow_files, prepare)
            stats = [file.stat() for file in files]
            limit, rate = LIMITS[bool(machine)]
            size = sum(info.st_size for info in stats)
            if size > limit * MIB:
                where = "remote" if machine else "local"
                raise ValueError(f"Too large to paste: the {where} limit is {limit} MiB per paste")
            deadline = time.monotonic() + 30 + size / (rate * MIB)
            for file, info in zip(files, stats):
                mode = "" if file == tmp else str(info.st_mode & 0o777)
                with file.open("rb") as source:
                    names.append(transfer(directory, machine, file.name, source, mode=mode,
                                          size=info.st_size, deadline=deadline))
        return {"names": names}
    except (OSError, ValueError) as error:
        return {"names": names, "error": str(error)}


if __name__ == "__main__":
    print(json.dumps(paste(sys.argv[1], sys.argv[2], sys.argv[3] == "files")))
