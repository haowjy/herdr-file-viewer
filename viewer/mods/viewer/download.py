"""download.py <folder> <name> <size> <program> [args...]: save what the program prints in folder
as name, or as the first free `name (1).ext`, `name (2).ext`, ...; print the saved path.

A name anything already holds (a file, a folder, a link) is taken: nothing is replaced or
written inside it. The bytes go to a temp file in folder's `.herdr-viewer-downloads`, a folder
only this writes, are checked against size, and are then hard-linked to the free name (the same
disk, so the link is atomic and fails rather than replace). Temps there over an hour old, left
by a killed run, are removed first; nothing else in folder is touched."""
import os
import signal
import subprocess
import sys
import time
import uuid

NAME_MAX = 255  # bytes in one name on APFS, ext4 and most Linux filesystems


def named(base, suffix, ext):
    """base + suffix + ext, base cut (at a character) so the whole fits in NAME_MAX bytes."""
    room = max(NAME_MAX - len((suffix + ext).encode()), 0)
    return base.encode()[:room].decode(errors="ignore") + suffix + ext


def sweep(stage):
    cutoff = time.time() - 3600
    with os.scandir(stage) as entries:
        for entry in entries:
            try:
                if entry.is_file(follow_symlinks=False) and entry.stat(follow_symlinks=False).st_mtime < cutoff:
                    os.unlink(entry.path)
            except FileNotFoundError:
                pass


def main():
    folder, name, size, *program = sys.argv[1:]
    stage = os.path.join(folder, ".herdr-viewer-downloads")
    os.makedirs(stage, exist_ok=True)
    sweep(stage)
    tmp = os.path.join(stage, uuid.uuid4().hex)
    try:
        with open(tmp, "xb") as out:
            if subprocess.run(program, stdin=subprocess.DEVNULL, stdout=out).returncode:
                sys.exit(1)  # the program's stderr says why
            if os.fstat(out.fileno()).st_size != int(size):
                sys.exit("The file changed while it downloaded")
        base, ext = os.path.splitext(name)
        for i in range(1000):
            path = os.path.join(folder, named(base, f" ({i})" if i else "", ext))
            try:
                os.link(tmp, path)
            except FileExistsError:
                continue
            print(path, end="")
            return
        sys.exit(f"No free name for {name}")
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass


# Herdr ends a run it gave up on with a signal: exit through `finally` so the temp goes too.
for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
    signal.signal(sig, lambda *_: sys.exit(1))
try:
    main()
except OSError as e:
    sys.exit(f"{e.strerror}: {e.filename2 or e.filename}")
