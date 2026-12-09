"""fetch.py save|open <machine> <file> <key> <cache> <ext> <program> [args...]: Download or Open
one file, run by the viewer as a detached terminal on this computer so it finishes after the
view that asked is gone (a view's host calls end with it).

machine: '' for this computer. program prints the file's bytes here (`cat`, or `cat` run there
the way hc reaches that machine). key: JSON [machine or null, file] as the viewer spells it;
the cache copy of the file at stamp S is cache/sha256(key with S appended) + ext, the name the
viewer's image cache uses, so Open and previews share copies.

save: copy into the Downloads folder as name, or the first free `name (1).ext`, ...; then
reveal it (macOS Finder) or open the folder. A name anything already holds (a file, a folder,
a link) is taken: nothing is replaced or written inside it. The bytes go to a temp file in the
Downloads folder's `.herdr-viewer-downloads`, a folder only this writes, are checked against the
stamped size, and are hard-linked to the free name (the same disk: atomic, fails rather than
replace). Temps there over an hour old, left by a killed run, are removed first; nothing else
in Downloads is touched. A remote file comes from the cache when it holds that stamp.

open: a file here opens as it is; a remote one is copied into the cache first (unless there),
then opened in its system app.

One run per file: a second save while one runs exits; a second open waits for the first's copy
and opens it. Failure shows a system notification, since no view may be left to show it."""
import fcntl
import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import uuid

NAME_MAX = 255  # bytes in one name on APFS, ext4 and most Linux filesystems
HERE = os.path.dirname(os.path.abspath(__file__))
MACOS = sys.platform == "darwin"


class Failed(Exception):
    pass


def notify(title, body):
    if MACOS:
        argv = ["osascript", "-e", "on run argv", "-e",
                "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body]
    elif shutil.which("notify-send"):
        argv = ["notify-send", "--", title, body]
    else:
        return
    subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def stamp(machine, file):
    """'size:mtime_ns', as stamps.py prints it, on that machine."""
    if not machine:
        try:
            s = os.stat(file)
        except OSError as e:
            raise Failed(e.strerror)
        return f"{s.st_size}:{s.st_mtime_ns}"
    with open(os.path.join(HERE, "stamps.py")) as f:
        code = f.read()
    r = subprocess.run(["hc", "exec", "--on", machine, "python3", "-c", code, file],
                       stdin=subprocess.DEVNULL, capture_output=True, text=True)
    if r.returncode:
        raise Failed(r.stderr.strip() or f"Can't reach {machine}")
    found = json.loads(r.stdout)[0]
    if not found:
        raise Failed("No such file")
    return found


def copy(program, out, size):
    """What program prints, into the open file out; it must come to size bytes."""
    r = subprocess.run(program, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.PIPE, text=True)
    if r.returncode:
        raise Failed(r.stderr.strip() or "Could not copy the file")
    if os.fstat(out.fileno()).st_size != size:
        raise Failed("The file changed while it copied")


def cached(key, st, cache, ext):
    keyed = key[:-1] + "," + json.dumps(st) + "]"  # JSON.stringify([machine, file, stamp])
    return os.path.join(cache, hashlib.sha256(keyed.encode()).hexdigest() + ext)


def downloads():
    """The Downloads folder: on Linux the one the desktop names, else ~/Downloads."""
    home = os.path.expanduser("~")
    fallback = os.path.join(home, "Downloads")
    if MACOS or not shutil.which("xdg-user-dir"):
        return fallback
    r = subprocess.run(["xdg-user-dir", "DOWNLOAD"], stdin=subprocess.DEVNULL, capture_output=True, text=True)
    d = r.stdout.strip().rstrip("/")
    # xdg-user-dir prints the home folder when none is set.
    return d if r.returncode == 0 and d.startswith("/") and d != home.rstrip("/") else fallback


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


def lock(path, wait):
    """An exclusive lock on path, or None when another run holds it and wait is False."""
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
    except BlockingIOError:
        os.close(fd)
        return None
    return fd


def save(machine, file, key, cache, ext, program):
    st = stamp(machine, file)
    copy_of = machine and cached(key, st, cache, ext)
    if copy_of and os.path.exists(copy_of):
        program = ["cat", "--", copy_of]
    folder = downloads()
    stage = os.path.join(folder, ".herdr-viewer-downloads")
    os.makedirs(stage, exist_ok=True)
    sweep(stage)
    held = lock(os.path.join(stage, hashlib.sha256(key.encode()).hexdigest() + ".lock"), wait=False)
    if held is None:
        return  # this file is downloading already
    tmp = os.path.join(stage, uuid.uuid4().hex)
    try:
        with open(tmp, "xb") as out:
            copy(program, out, int(st.split(":")[0]))
        name = os.path.basename(file.rstrip("/"))
        base, dot = os.path.splitext(name)
        for i in range(1000):
            path = os.path.join(folder, named(base, f" ({i})" if i else "", dot))
            try:
                os.link(tmp, path)
            except FileExistsError:
                continue
            break
        else:
            raise Failed(f"No free name for {name}")
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
    # Show it among the other downloads: Finder selects it; elsewhere, open the folder.
    show(["open", "-R", path] if MACOS else ["xdg-open", folder])


def show(argv):
    # xdg-open can stay in the foreground as long as the app it starts: don't wait on it.
    subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     start_new_session=True)


def open_file(machine, file, key, cache, ext, program):
    at = file
    if machine:
        st = stamp(machine, file)
        at = cached(key, st, cache, ext)
        if not os.path.exists(at):
            os.makedirs(cache, exist_ok=True)
            # A second Open of the same copy waits here, then finds it made. Whoever takes the
            # lock checks again, so removing the lock file after use can't let two copies run.
            held = lock(at + ".lock", wait=True)
            try:
                if not os.path.exists(at):
                    tmp = f"{at}.{uuid.uuid4().hex}"
                    try:
                        with open(tmp, "xb") as out:
                            copy(program, out, int(st.split(":")[0]))
                        os.replace(tmp, at)
                    finally:
                        if os.path.exists(tmp):
                            os.unlink(tmp)
            finally:
                try:
                    os.unlink(at + ".lock")
                except FileNotFoundError:
                    pass
                os.close(held)
    show(["open", at] if MACOS else ["xdg-open", at])


def main():
    mode, machine, file, key, cache, ext, *program = sys.argv[1:]
    try:
        (save if mode == "save" else open_file)(machine, file, key, cache, ext, program)
    except (Failed, OSError) as e:
        why = str(e) if isinstance(e, Failed) else f"{e.strerror}: {e.filename2 or e.filename}"
        notify("Could not download" if mode == "save" else "Could not open", f"{os.path.basename(file)}: {why}")
        sys.exit(1)


# hc ends a run it is told to kill with a signal: exit through `finally` so temps go too.
for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
    signal.signal(sig, lambda *_: sys.exit(1))
main()
