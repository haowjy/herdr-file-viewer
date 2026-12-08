"""sweep.py <folder> <keep>: delete regular files in folder not read or written for a week,
except keep. Reads count: GPUI may have opened a file recently without writing it."""
import os
import stat
import sys
import time

cutoff = time.time() - 7 * 86400
try:
    with os.scandir(sys.argv[1]) as entries:
        for entry in entries:
            try:
                st = entry.stat(follow_symlinks=False)
                if entry.name != sys.argv[2] and stat.S_ISREG(st.st_mode) and max(st.st_atime, st.st_mtime) < cutoff:
                    os.unlink(entry.path)
            except FileNotFoundError:
                pass
except FileNotFoundError:
    pass
