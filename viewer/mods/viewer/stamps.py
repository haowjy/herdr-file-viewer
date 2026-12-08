"""stamps.py <path>...: a JSON list of "size:mtime_ns" for each path, or null when missing."""
import json
import os
import sys


def stamp(path):
    try:
        s = os.stat(path)
        return f"{s.st_size}:{s.st_mtime_ns}"
    except (FileNotFoundError, NotADirectoryError):
        return None


print(json.dumps([stamp(p) for p in sys.argv[1:]]))
