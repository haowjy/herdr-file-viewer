import { exists, mkdir, readdir } from "fs/promises";
import { appHome, exec, readTextFile, window, writeTextFile } from "herdr";
import { homeOf } from "./paths.js";

// Notes live on the space's machine, one folder per space, so every Herdr app
// that shows the space (here, or that machine's own) reads the same files.
// Another machine reports the space as "<machine>/<id>"; that machine knows it as <id>.
const localId = space => space.machine && space.id.startsWith(`${space.machine}/`) ? space.id.slice(space.machine.length + 1) : space.id;
const notesRoot = async on => on ? `${await homeOf(on)}/.config/herdr-app/data/notes` : `${appHome()}/data/notes`;

/** The space's notes folder (found by its id suffix, so a rename keeps it), and in the same
 *  call its notes as `mode` lists them (see catalog): { dir, rows }. */
export async function noteFolder(space, mode = "none") {
  const on = space.machine ?? null, root = await notesRoot(on);
  const suffix = `-${encodeURIComponent(localId(space))}`;
  const slug = space.name.replace(/[\/\\:*?"<>|\x00-\x1f\x7f]/g, "-").trim().replace(/^\.+$/, "").slice(0, 50) || "space";
  if (on || mode !== "none") return catalog(root, on, mode, { suffix, fallback: slug + suffix });
  const names = (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isDirectory() && e.name.endsWith(suffix)).map(e => e.name).sort();
  return { dir: `${root}/${names[0] ?? slug + suffix}`, rows: [] };
}

// space.json is written as that machine sees the space, so its own Herdr app agrees.
const META = `import os, sys, tempfile
folder, meta = sys.argv[1:]
os.makedirs(folder, exist_ok=True)
path = os.path.join(folder, "space.json")
try:
    with open(path, encoding="utf-8") as f:
        if f.read() == meta:
            sys.exit()
except FileNotFoundError:
    pass
fd, tmp = tempfile.mkstemp(dir=folder, prefix=".space-")
with os.fdopen(fd, "w", encoding="utf-8") as f:
    f.write(meta)
os.chmod(tmp, 0o644)
os.replace(tmp, path)`;

export async function prepareNoteFolder(dir, space) {
  const meta = JSON.stringify({ id: localId(space), name: space.name, machine: null, folder: space.folder }, null, 2) + "\n";
  const on = space.machine ?? null;
  if (!on) {
    await mkdir(dir, { recursive: true });
    const path = `${dir}/space.json`, current = await readTextFile(path);
    if (current !== meta) await writeTextFile(path, meta, current);
    return;
  }
  const r = await exec("python3", ["-c", META, dir, meta], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't create ${dir}${on ? ` on ${on}` : ""}`);
}

export const noteName = file => file.slice(0, -3);
export const noteFile = name => Boolean(name) && !/[\/\\\x00-\x1f\x7f]/.test(name) && /.+\.md$/i.test(name);

export function noteFilename(input) {
  if (/[\x00-\x1f\x7f-\x9f]/.test(input)) return null;
  const name = input.trim().replace(/\.md$/i, "");
  const file = `${name}.md`;
  return noteFile(file) ? file : null;
}

// List names, or metadata and a bounded first line, or look for a query without sending
// the bodies across the bridge. Sort with filesystem precision before JSON. With a suffix,
// first find the folder under root whose name ends with it.
const CATALOG = `import json, os, stat, sys
root, suffix, fallback, mode, query = sys.argv[1:]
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
print(json.dumps({"dir": root, "rows": [[name, ns // 1000000, first] for name, ns, first in rows]}))`;

async function catalog(dir, on, mode, { query = "", suffix = "", fallback = "" } = {}) {
  const result = await exec("python3", ["-c", CATALOG, dir, suffix, fallback, mode, query], { on });
  if (result.code !== 0) throw new Error(result.stderr.trim() || (suffix ? `Couldn't look for notes${on ? ` on ${on}` : ""}` : "Couldn't read notes"));
  const { dir: found, rows } = JSON.parse(result.stdout);
  return { dir: found, rows: rows.filter(([file]) => noteFile(file)) };
}

/** The list's rows from catalog's "list" rows. */
export const listRows = rows => rows.map(([file, modified, first]) => ({
  file, name: noteName(file), nameKey: noteName(file).toLowerCase(),
  detail: first.trimStart().replace(/^#{1,6}\s+/, "").trim().slice(0, 160) || `Edited ${new Date(modified).toLocaleDateString()}`,
}));

export const noteRows = async (dir, on) => listRows((await catalog(dir, on, "list")).rows);

export async function searchNotes(dir, query, on) {
  if (!on) {
    // readTextFile refuses files over 1 MiB, the same cap the remote search keeps.
    const found = new Set();
    for (const file of (await readdir(dir).catch(() => [])).filter(noteFile)) {
      const text = await readTextFile(`${dir}/${file}`).catch(() => null);
      if (text?.toLowerCase().includes(query)) found.add(file);
    }
    return found;
  }
  return new Set((await catalog(dir, on, "search", { query })).rows.map(([file]) => file));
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
  if (!on) return createLocal(dir, requested);
  const result = await exec("python3", ["-c", CREATE, dir, requested ?? ""], { on });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn’t create note.");
  return result.stdout.trim();
}

// writeTextFile with no expected text creates the file and never replaces one.
async function createLocal(dir, requested) {
  for (let i = 1; ; i++) {
    const name = requested ?? (i === 1 ? "untitled.md" : `untitled-${i}.md`), path = `${dir}/${name}`;
    if (await exists(path)) {
      if (!requested) continue;
      if ((await readdir(dir, { withFileTypes: true })).find(e => e.name === name)?.isDirectory())
        throw new Error(`${name} is not a regular file`);
      return name;
    }
    try { await writeTextFile(path, "", null); return name; }
    catch (e) { if (requested || !await exists(path)) throw e; }
  }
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

// Another machine's Trash isn't reachable over hc (no Finder, no session bus),
// so a note there is deleted outright; the confirm says so.
export async function trashNote(path, on) {
  if (on) {
    const r = await exec("rm", ["--", path], { on });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn’t delete note on ${on}.`);
    return;
  }
  const result = window()?.platform === "macos"
    ? await exec("osascript", ["-e", "on run argv", "-e", 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', "-e", "end run", path])
    : await exec("gio", ["trash", "--", path]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn’t move note to Trash.");
}
