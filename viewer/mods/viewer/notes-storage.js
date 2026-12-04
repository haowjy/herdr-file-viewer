import { mkdir } from "fs/promises";
import { appHome, exec, window } from "herdr";
import { homeOf } from "./paths.js";

// One notebook per machine, kept on that machine: every space there shares it.
// Here it is the app's data folder; elsewhere the same path under that home.
export async function noteFolder(on) {
  return on ? `${await homeOf(on)}/.config/herdr-app/data/notes` : `${appHome()}/data/notes`;
}

export async function prepareNoteFolder(dir, on) {
  if (!on) { await mkdir(dir, { recursive: true }); return; }
  const r = await exec("mkdir", ["-p", dir], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't create ${dir} on ${on}`);
}

export const noteName = file => file.slice(0, -3);
export const noteFile = name => Boolean(name) && !/[\/\\\x00-\x1f\x7f]/.test(name) && /.+\.md$/i.test(name);

export function noteFilename(input) {
  if (/[\x00-\x1f\x7f-\x9f]/.test(input)) return null;
  const name = input.trim().replace(/\.md$/i, "");
  const file = `${name}.md`;
  return noteFile(file) ? file : null;
}

// List metadata and a bounded first line, or look for a query without sending
// the bodies across the bridge. Sort with filesystem precision before JSON.
const CATALOG = `import json, os, stat, sys
root, mode, query = sys.argv[1:]
rows = []
try:
    entries = os.scandir(root)
except FileNotFoundError:
    print("[]")
    sys.exit()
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
                rows.append((name, info.st_mtime_ns, ""))
            elif mode == "list":
                with open(entry.path, "rb") as f:
                    first = f.readline(4096).decode("utf-8", errors="replace")
                rows.append((name, info.st_mtime_ns, first))
            elif info.st_size <= 1048576:
                with open(entry.path, encoding="utf-8", errors="replace") as f:
                    if any(query in line.lower() for line in f):
                        rows.append((name, 0, ""))
        except (FileNotFoundError, IsADirectoryError, PermissionError):
            continue
rows.sort(key=lambda row: (-row[1], row[0].casefold(), row[0]))
print(json.dumps([[name, ns // 1000000, first] for name, ns, first in rows]))`;

async function catalog(dir, on, mode, query = "") {
  const result = await exec("python3", ["-c", CATALOG, dir, mode, query], { on });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn't read notes");
  return JSON.parse(result.stdout).filter(([file]) => noteFile(file));
}

export const noteEntries = (dir, on) => catalog(dir, on, "names");

export async function noteRows(dir, on) {
  const rows = await catalog(dir, on, "list");
  return rows.map(([file, modified, first]) => ({
    file, name: noteName(file), nameKey: noteName(file).toLowerCase(),
    detail: first.trimStart().replace(/^#{1,6}\s+/, "").trim().slice(0, 160) || `Edited ${new Date(modified).toLocaleDateString()}`,
  }));
}

export async function searchNotes(dir, query, on) {
  return new Set((await catalog(dir, on, "search", query)).map(([file]) => file));
}

// Claim the requested name, or the first free untitled name; never replace a file.
const CREATE = `import os, stat, sys
folder, requested = sys.argv[1:]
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
print(name)`;

export async function createNote(dir, requested, on) {
  if (requested != null && !noteFile(requested)) throw new Error("Use a file name without slashes or line breaks");
  const result = await exec("python3", ["-c", CREATE, dir, requested ?? ""], { on });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn’t create note.");
  return result.stdout.trim();
}


// A hard link in the same folder claims the new name without ever overwriting it.
const RENAME = `import os, sys
old, new, virtual = sys.argv[1:]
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
    sys.exit(error.strerror)`;

export async function renameNote(oldPath, newPath, virtual, on) {
  const result = await exec("python3", ["-c", RENAME, oldPath, newPath, String(virtual)], { on });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn’t rename note.");
}

// Another machine's desktop may not be reachable over hc (no Finder, no session
// bus), so move the file into its user Trash directly: ~/.Trash on macOS, the
// freedesktop Trash elsewhere.
const TRASH = `import os, sys, time, urllib.parse
path = sys.argv[1]
name = os.path.basename(path)
home = os.path.expanduser("~")
def free(folder, name, taken):
    stem, ext = os.path.splitext(name)
    candidate, i = name, 1
    while taken(candidate):
        i += 1
        candidate = f"{stem} {i}{ext}"
    return candidate
try:
    if sys.platform == "darwin":
        trash = os.path.join(home, ".Trash")
        os.makedirs(trash, exist_ok=True)
        target = free(trash, name, lambda n: os.path.lexists(os.path.join(trash, n)))
        os.rename(path, os.path.join(trash, target))
    else:
        base = os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.join(home, ".local/share"), "Trash")
        files, info = os.path.join(base, "files"), os.path.join(base, "info")
        os.makedirs(files, exist_ok=True)
        os.makedirs(info, exist_ok=True)
        target = free(files, name, lambda n: os.path.lexists(os.path.join(files, n))
                      or os.path.lexists(os.path.join(info, n + ".trashinfo")))
        with open(os.path.join(info, target + ".trashinfo"), "x") as f:
            f.write("[Trash Info]\\nPath=%s\\nDeletionDate=%s\\n"
                    % (urllib.parse.quote(os.path.abspath(path)), time.strftime("%Y-%m-%dT%H:%M:%S")))
        os.rename(path, os.path.join(files, target))
except OSError as error:
    sys.exit(error.strerror)`;

export async function trashNote(path, on) {
  if (on) {
    const r = await exec("python3", ["-c", TRASH, path], { on });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn’t move note to Trash on ${on}.`);
    return;
  }
  const result = window()?.platform === "macos"
    ? await exec("osascript", ["-e", "on run argv", "-e", 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', "-e", "end run", path])
    : await exec("gio", ["trash", "--", path]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn’t move note to Trash.");
}
