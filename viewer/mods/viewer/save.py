"""python3 -c <this file> <path> < {"expected", "text"} JSON: save text on this machine.

Refused (exit "The file changed outside Herdr.") unless the file still holds expected (null:
absent). Writes a temp file beside it and replaces it, keeping its mode; a new file is linked
into place so a file created meanwhile is never replaced. edit-buffer.js sends it over hc.
"""
import json, os, sys, tempfile
path = os.path.realpath(sys.argv[1])
data = json.loads(sys.stdin.buffer.read())
try:
    with open(path, encoding="utf-8", newline="") as f:
        current = f.read()
except FileNotFoundError:
    current = None
if current != data["expected"]:
    sys.exit("The file changed outside Herdr.")
try:
    mode = os.stat(path).st_mode & 0o7777
except FileNotFoundError:
    umask = os.umask(0)
    os.umask(umask)
    mode = 0o666 & ~umask
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".herdr-save-")
try:
    with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
        f.write(data["text"])
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, mode)
    if current is None:
        try:
            os.link(tmp, path)
        except FileExistsError:
            sys.exit("The file changed outside Herdr.")
        os.unlink(tmp)
    else:
        os.replace(tmp, path)
except BaseException:
    try:
        os.unlink(tmp)
    except FileNotFoundError:
        pass
    raise
