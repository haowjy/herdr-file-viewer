"""Publish one pasted file in a folder under an unused name; print the name.

paste.py calls receive() for this computer and sends this file to another machine, where it
runs as `python3 -c <this file> directory name size mode [staged]`, reading stdin unless a
staged file already holds the bytes.
"""
from contextlib import nullcontext
import errno
import os
import shutil
import sys
import tempfile
import time

NO_LINKS = {errno.EPERM, errno.EOPNOTSUPP, errno.ENOSYS, errno.EXDEV}


def receive(directory, name, size, mode, source):
    """source: a binary stream to copy, or the path of a staged copy beside the destination.

    Stage beside the destination, then publish a complete file under an unused name. Checking
    the byte count also catches an interrupted stdin stream from hc. First clear staging
    folders that earlier pastes abandoned over an hour ago.
    """
    before = time.time() - 3600
    with os.scandir(directory) as entries:
        for entry in entries:
            if not entry.name.startswith(".viewer-paste-") or not entry.is_dir(follow_symlinks=False):
                continue
            try:
                info = entry.stat(follow_symlinks=False)
                if info.st_uid == os.getuid() and info.st_mtime < before:
                    shutil.rmtree(entry.path)
            except FileNotFoundError:
                pass
    mask = os.umask(0)
    os.umask(mask)
    mode = int(mode) if mode else 0o666 & ~mask
    staged = isinstance(source, str)
    scratch = nullcontext() if staged else tempfile.TemporaryDirectory(dir=directory, prefix=".viewer-paste-")
    with scratch as tmp:
        path = source if staged else os.path.join(tmp, "bytes")
        if not staged:
            with open(path, "wb") as upload:
                shutil.copyfileobj(source, upload)
        if os.path.getsize(path) != int(size):
            raise ValueError("File transfer was incomplete")

        def set_mode(fd):
            try:
                os.fchmod(fd, mode)
            except OSError as error:
                if error.errno not in (errno.EOPNOTSUPP, errno.ENOSYS, errno.EPERM):
                    raise

        stem, ext = os.path.splitext(name)
        with open(path, "rb") as data:
            set_mode(data.fileno())
            for n in range(1, 10001):
                candidate = name if n == 1 else f"{stem}-{n}{ext}"
                target = os.path.join(directory, candidate)
                try:
                    try:
                        os.link(path, target)
                    except OSError as error:
                        if error.errno not in NO_LINKS:
                            raise
                        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                        try:
                            with os.fdopen(fd, "wb") as out:
                                shutil.copyfileobj(data, out)
                                set_mode(out.fileno())
                        except BaseException:
                            os.unlink(target)
                            raise
                except FileExistsError:
                    continue
                return candidate
    raise ValueError("Couldn't find an unused file name")


if __name__ == "__main__":
    directory, name, size, mode, *staged = sys.argv[1:]
    try:
        print(receive(directory, name, size, mode, staged[0] if staged else sys.stdin.buffer))
    except ValueError as error:
        sys.exit(str(error))
