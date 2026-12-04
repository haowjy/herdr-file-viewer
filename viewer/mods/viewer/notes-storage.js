import { exists, mkdir, readdir } from "fs/promises";
import { appHome, exec, readTextFile, window, writeTextFile } from "herdr";

const notesDir = () => `${appHome()}/data/notes`;

export async function noteFolder(space) {
  const root = notesDir();
  const suffix = `-${encodeURIComponent(space.id)}`;
  const slug = space.name.replace(/[\/\\:*?"<>|\x00-\x1f\x7f]/g, "-").trim().replace(/^\.+$/, "").slice(0, 50) || "space";
  const entries = await exists(root) ? await readdir(root, { withFileTypes: true }) : [];
  const found = entries.find(entry => entry.isDirectory() && entry.name.endsWith(suffix));
  return `${root}/${found?.name ?? slug + suffix}`;
}

export async function prepareNoteFolder(dir, { id, name, machine, folder }) {
  const meta = JSON.stringify({ id, name, machine, folder }, null, 2) + "\n";
  await mkdir(dir, { recursive: true });
  const path = `${dir}/space.json`, saved = await readTextFile(path);
  if (saved === meta) return;
  try { await writeTextFile(path, meta, saved); }
  catch (e) { if (await readTextFile(path) !== meta) throw e; }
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

async function catalog(dir, mode, query = "") {
  const result = await exec("python3", ["-c", CATALOG, dir, mode, query]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn't read notes");
  return JSON.parse(result.stdout).filter(([file]) => noteFile(file));
}

export const noteEntries = dir => catalog(dir, "names");

export async function noteRows(dir) {
  const rows = await catalog(dir, "list");
  return rows.map(([file, modified, first]) => ({
    file, name: noteName(file), nameKey: noteName(file).toLowerCase(),
    detail: first.trimStart().replace(/^#{1,6}\s+/, "").trim().slice(0, 160) || `Edited ${new Date(modified).toLocaleDateString()}`,
  }));
}

export async function searchNotes(dir, query) {
  return new Set((await catalog(dir, "search", query)).map(([file]) => file));
}

export async function createNote(dir, requested) {
  for (let i = 1; ; i++) {
    const file = requested ?? (i === 1 ? "untitled.md" : `untitled-${i}.md`);
    const path = `${dir}/${file}`;
    if (!noteFile(file)) throw new Error("Use a file name without slashes or line breaks");
    if (!await exists(path)) {
      try { await writeTextFile(path, "", null); return file; }
      catch (e) { if (!await exists(path)) throw e; }
    }
    if (requested != null) {
      if ((await noteEntries(dir)).some(([existing]) => existing === file)) return file;
      throw new Error(`${file} is not a regular file`);
    }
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

export async function renameNote(oldPath, newPath, virtual) {
  const result = await exec("python3", ["-c", RENAME, oldPath, newPath, String(virtual)]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn’t rename note.");
}

export async function trashNote(path) {
  const result = window()?.platform === "macos"
    ? await exec("osascript", ["-e", "on run argv", "-e", 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', "-e", "end run", path])
    : await exec("gio", ["trash", "--", path]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn’t move note to Trash.");
}
