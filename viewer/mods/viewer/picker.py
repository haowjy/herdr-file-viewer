"""The Cmd-Shift-I picker's index and searches: picker.py build|search|browse <args>.

The same argv-only helper runs here or on the terminal's machine (python.js). It stores the
full index there; only a bounded page crosses exec's stdout limit into QuickJS.
"""
import fnmatch
import functools
import glob
import hashlib
import heapq
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

LIMIT = 100_000
INDEX_BYTES = 64 * 1024**2
PAGE_BYTES = 128 * 1024
DOCS = (".md", ".mdx", ".markdown", ".html", ".htm")


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def reply(rows, partial=False):
    # JSON is one framed response: never accept even the intact prefix of a short read.
    page, size = [], 64
    for row in rows:
        try:
            record = encoded(row)
        except UnicodeEncodeError:
            partial = True
            continue
        size += len(record) + 1
        if size > PAGE_BYTES:
            partial = True
            break
        page.append(record)
    sys.stdout.buffer.write(b'{"partial":' + (b'true' if partial else b'false')
                            + b',"rows":[' + b','.join(page) + b']}\n')


def nul_records(stream):
    tail = b""
    while True:
        chunk = stream.read1(65536)
        if not chunk:
            if tail:
                raise ValueError("Incomplete path record")
            return
        records = (tail + chunk).split(b"\0")
        tail = records.pop()
        yield from map(os.fsdecode, records)


def git_paths(root):
    with subprocess.Popen(["git", "ls-files", "-z", "-co", "--exclude-standard", "--",
                           *(":(icase)*" + ext for ext in DOCS)], cwd=root,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as git:
        try:
            yield from nul_records(git.stdout)
            if git.wait():
                raise OSError("git ls-files failed")
        finally:
            if git.poll() is None:
                git.kill()


def shallow_paths(root, failed, skipped):
    for folder, dirs, files in os.walk(root, onerror=failed):
        rel = os.path.relpath(folder, root)
        dirs[:] = [d for d in dirs if not d.startswith(".") and d != "node_modules"
                   and (rel == "." or rel.count("/") < 2) and not skipped(os.path.join(folder, d))]
        for name in files:
            if not name.startswith(".") and name.lower().endswith(DOCS):
                yield os.path.join(rel, name) if rel != "." else name


# A skip entry is a path or glob matched against the whole path, and everything under it.
# fnmatch's * also crosses "/", so "*/drafts" skips every drafts folder.
def skipper(patterns):
    exprs = []
    for pattern in patterns:
        pattern = os.path.expanduser(pattern).rstrip("/")
        if pattern:
            exprs += [fnmatch.translate(pattern), fnmatch.translate(pattern + "/*")]
    if not exprs:
        return lambda _: False
    match = re.compile("|".join(exprs)).match
    return lambda path: match(path) is not None


def build(folders, extra, skip):
    cache = os.path.join(os.path.expanduser("~"), ".cache", "herdr-viewer", "picker")
    os.makedirs(cache, mode=0o700, exist_ok=True)
    now = time.time()
    # The overlay can be dismissed without calling JS. All completed files
    # are reusable indexes; interrupted builds age out with them.
    with os.scandir(cache) as entries:
        for entry in entries:
            if not entry.name.startswith("index-"):
                continue
            try:
                st = entry.stat()
                if max(st.st_atime, st.st_mtime) < now - 600:
                    os.unlink(entry.path)
            except FileNotFoundError:
                pass

    partial = False
    focus = folders[0] if folders else ""
    roots = list(folders)
    for pattern in map(os.path.expanduser, extra):
        if glob.has_magic(pattern):
            roots.extend(sorted(p for p in glob.glob(pattern) if os.path.isdir(p)))
        else:
            roots.append(pattern)
    skipped = skipper(skip)
    roots = list(dict.fromkeys(os.path.abspath(os.path.expanduser(root)) for root in roots))
    key = hashlib.sha256(json.dumps([focus, roots, skip]).encode()).hexdigest()
    path = os.path.join(cache, "index-v1-" + key)
    try:
        with open(path, "rb") as index:
            if os.fstat(index.fileno()).st_mtime >= now - 60:
                header = index.readline()
                reply([path, json.loads(header[1:])], header[:1] == b"1")
                return
    except (FileNotFoundError, ValueError):
        pass

    def failed(_):
        nonlocal partial
        partial = True

    # A whole home folder or disk is never a root (a space opened at ~ is common): walking it
    # reads Desktop, Documents and Library, which is slow and makes macOS ask for each.
    whole = {"/", os.path.realpath(os.path.expanduser("~"))}

    def paths():
        visited = set()
        for root in roots:
            try:
                if skipped(root):
                    continue
                top = toplevel(root)
                root, git = top or root, bool(top)
                if os.path.realpath(root) in whole:
                    continue
                if root not in visited:
                    visited.add(root)
                    yield from ((root, rel) for rel in
                                (git_paths(root) if git else shallow_paths(root, failed, skipped)))
            except (OSError, ValueError) as error:
                failed(error)

    size, seen = 0, set()
    if focus:
        focus = os.path.abspath(os.path.expanduser(focus))
        focus = toplevel(focus) or focus
    # Herdr may kill this process on dismiss. Spool the long part of the
    # build in an anonymous file; name a staging file only to publish it.
    with tempfile.TemporaryFile(dir=cache) as index:
        index.write(b"0" + json.dumps(focus).encode() + b"\n")
        stream = paths()
        try:
            for root, rel in stream:
                target = os.path.normpath(os.path.join(root, rel))
                if target in seen or skipped(target) or not os.path.isfile(target):
                    continue
                record = os.fsencode(target) + b"\0"
                size += len(record)
                if len(seen) == LIMIT or size > INDEX_BYTES:
                    partial = True
                    break
                seen.add(target)
                index.write(record)
        finally:
            stream.close()
        if partial:
            index.seek(0)
            index.write(b"1")
        index.seek(0)
        name = None
        try:
            with tempfile.NamedTemporaryFile(dir=cache, prefix="index-tmp-", delete=False) as staging:
                name = staging.name
                shutil.copyfileobj(index, staging)
            os.replace(name, path)
            name = None
        finally:
            if name:
                os.unlink(name)
    reply([path, focus], partial)


# A folder's git repo, or None. The focused folder is also the first root: ask git once.
# Ranking uses the same root the index enumerates, not the pane's subdirectory.
@functools.lru_cache(maxsize=None)
def toplevel(root):
    try:
        top = subprocess.check_output(["git", "rev-parse", "--show-toplevel"],
                                      cwd=root, stderr=subprocess.DEVNULL)
        return os.fsdecode(top[:-1])
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None


def ordered(text, part):
    start, end = -1, 0
    for char in part:
        pos = text.find(char, end)
        if pos < 0:
            return None
        if start < 0:
            start = pos
        end = pos + 1
    return end - start - len(part), start


def matcher(query, focus):
    query = query.casefold()
    focus = focus.rstrip("/").casefold()
    slash = "/" in query
    parts = [p for p in query.split("/") if p] if slash else ["".join(query.split())]
    if not parts or not all(parts):
        return lambda _: None

    def rank(path):
        path = path.casefold()
        name = path.rpartition("/")[2]
        # The focused project wins ties against unrelated roots before the row cap.
        preferred = 0 if focus and (path == focus or path.startswith(focus + "/")) else 1
        if path == query or path.endswith("/" + query):
            return (0, preferred, 0, 0)
        if query in name or (slash and query in path):
            return (1, preferred, int(not name.startswith(query)), len(name))
        if slash:
            segments = iter(path.split("/"))
            gaps = offset = 0
            for part in parts:
                for segment in segments:
                    fit = ordered(segment, part)
                    if fit is not None:
                        gaps += fit[0]
                        offset += fit[1]
                        break
                else:
                    return None
            return (2, preferred, gaps, offset)
        fit = ordered(name, parts[0])
        if fit is not None:
            return (2, preferred, *fit)
        fit = ordered(path, parts[0])
        if fit is not None:
            return (3, preferred, *fit)

    return rank


def search(index, query, focus, printed):
    rank = matcher(query, focus)

    def ranked():
        # Recent terminal mentions win ties.
        recent = {target: n for n, target in enumerate(printed)}
        unindexed = set(printed)
        if index:
            with open(index, "rb") as records:
                records.readline()
                for target in nul_records(records):
                    unindexed.discard(target)
                    score = rank(target)
                    if score is not None:
                        yield score, recent.get(target, len(recent)), target
        for target in printed:
            if target in unindexed:
                score = rank(target)
                if score is not None:
                    yield score, recent[target], target

    reply(row[2] for row in heapq.nsmallest(100, ranked()))


# Without a prefix, a folder's entries for the picker to filter as the person types: partial
# when they don't fit one page. With one ("" too), only the 100 best matches, ranked as the
# picker ranks them, for a folder too big for that.
def browse(folder, *prefix):
    ranked = bool(prefix)
    prefix = prefix[0].casefold() if prefix else ""
    partial = False

    def entries():
        nonlocal partial
        with os.scandir(folder) as scan:
            for n, entry in enumerate(scan):
                if n == LIMIT:
                    partial = True
                    return
                name = entry.name.casefold()
                if entry.name == ".git" or prefix not in name:
                    continue
                if ranked and name.startswith(".") and not prefix.startswith("."):
                    continue
                is_dir = entry.is_dir()
                yield not name.startswith(prefix), not is_dir, name, entry.name, is_dir

    rows = heapq.nsmallest(100, entries()) if ranked else list(entries())
    reply(([row[3], row[4]] for row in rows), partial)


action, *args = sys.argv[1:]
if action == "build":
    spec = json.loads(args[0])
    build(spec["folders"], spec["roots"], spec["skip"])
elif action == "search":
    index, query, focus, *printed = args
    search(index, query, focus, printed)
elif action == "browse":
    browse(*args)

