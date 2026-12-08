"""A space's notes folder on this machine: notes.py <command> <args>.

Run by path here and from the remote helper cache on another machine (python.js). The local
Notes view does meta, create and search through fs/promises; it still needs catalog's
modification times and rename's hard links from here.
"""
import json
import os
import stat
import sys
import tempfile


def meta(folder, text):
    """Write space.json as that machine sees the space, so its own Herdr app agrees."""
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, "space.json")
    try:
        with open(path, encoding="utf-8") as f:
            if f.read() == text:
                return
    except FileNotFoundError:
        pass
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".space-")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def catalog(root, suffix, fallback, mode, query):
    """List names, or metadata and a bounded first line, or look for a query without sending
    the bodies across the bridge. Sort with filesystem precision before JSON. With a suffix,
    first find the folder under root whose name ends with it."""
    if suffix:
        try:
            names = sorted(e.name for e in os.scandir(root) if e.is_dir(follow_symlinks=False) and e.name.endswith(suffix))
        except FileNotFoundError:
            names = []
        root = os.path.join(root, names[0] if names else fallback)

    def notes():
        if mode == "none":
            return
        try:
            entries = os.scandir(root)
        except FileNotFoundError:
            return
        with entries:
            for entry in entries:
                name = entry.name
                if not name.lower().endswith(".md"):
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                    if not stat.S_ISREG(info.st_mode):
                        continue
                    if mode == "names":
                        yield name, info.st_mtime_ns, ""
                    elif mode == "list":
                        with open(entry.path, "rb") as f:
                            first = f.readline(4096).decode("utf-8", errors="replace")
                        yield name, info.st_mtime_ns, first
                    elif info.st_size <= 1048576:
                        with open(entry.path, encoding="utf-8", errors="replace") as f:
                            if any(query in line.lower() for line in f):
                                yield name, 0, ""
                except (FileNotFoundError, IsADirectoryError, PermissionError):
                    continue

    rows = sorted(notes(), key=lambda row: (-row[1], row[0].casefold(), row[0]))
    print(json.dumps({"dir": root, "rows": [[name, ns // 1000000, first] for name, ns, first in rows]}))


def create(folder, requested):
    """Claim the requested name, or the first free untitled name; never replace a file."""
    i = 1
    while True:
        name = requested or ("untitled.md" if i == 1 else f"untitled-{i}.md")
        path = os.path.join(folder, name)
        try:
            os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o666))
            break
        except FileExistsError:
            if requested:
                if not stat.S_ISREG(os.lstat(path).st_mode):
                    sys.exit(f"{name} is not a regular file")
                break
            i += 1
        except OSError as error:
            sys.exit(error.strerror)
    print(name)


def rename(old, new, virtual):
    """A hard link in the same folder claims the new name without ever overwriting it."""
    try:
        if virtual == "true" and not os.path.lexists(old):
            open(new, "x").close()
        else:
            try:
                os.link(old, new, follow_symlinks=False)
            except FileExistsError:
                folder, name = os.path.split(new)
                if (old.casefold() != new.casefold() or not os.path.samefile(old, new)
                        or name in os.listdir(folder)):
                    raise
                os.rename(old, new)
            else:
                try:
                    os.unlink(old)
                except OSError:
                    os.unlink(new)
                    raise
    except FileExistsError:
        sys.exit("A note with that name already exists.")
    except OSError as error:
        sys.exit(error.strerror)


if __name__ == "__main__":
    command, *args = sys.argv[1:]
    {"meta": meta, "catalog": catalog, "create": create, "rename": rename}[command](*args)
