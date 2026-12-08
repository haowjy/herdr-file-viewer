import { exists, mkdir, readdir } from "fs/promises";
import { appHome, exec, readTextFile, window, writeTextFile } from "herdr";
import { homeOf } from "./paths.js";
import { python } from "./python.js";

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
export async function prepareNoteFolder(dir, space) {
  const meta = JSON.stringify({ id: localId(space), name: space.name, machine: null, folder: space.folder }, null, 2) + "\n";
  const on = space.machine ?? null;
  if (!on) {
    await mkdir(dir, { recursive: true });
    const path = `${dir}/space.json`, current = await readTextFile(path);
    if (current !== meta) await writeTextFile(path, meta, current);
    return;
  }
  const r = await python("notes.py", ["meta", dir, meta], { on });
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

async function catalog(dir, on, mode, { query = "", suffix = "", fallback = "" } = {}) {
  const result = await python("notes.py", ["catalog", dir, suffix, fallback, mode, query], { on });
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

export async function createNote(dir, requested, on) {
  if (requested != null && !noteFile(requested)) throw new Error("Use a file name without slashes or line breaks");
  if (!on) return createLocal(dir, requested);
  const result = await python("notes.py", ["create", dir, requested ?? ""], { on });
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
    // Lost a race with another writer: an untitled name moves on, a requested one is checked again.
    try { await writeTextFile(path, "", null); return name; }
    catch (e) { if (!await exists(path)) throw e; }
  }
}

export async function renameNote(oldPath, newPath, virtual, on) {
  const result = await python("notes.py", ["rename", oldPath, newPath, String(virtual)], { on });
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
