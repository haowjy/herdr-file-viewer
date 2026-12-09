// Paths on a machine: names, `~`, folder listings. `on` is a machine name from
// `hc machine ls`, or null for this computer.
import { exists } from "fs/promises";
import { exec, hc, home, watchFolder } from "herdr";
import { python } from "./python.js";

export const DOC = /\.(md|mdx|markdown)$/i;
export const previewable = file => DOC.test(file) || /\.(csv|tsv|mmd)$/i.test(file);
export const PAGE = /\.html?$/i;
export const IMG = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;
// Files no text view can show, known by name so nothing is read first: they open in another
// app or download. A text load that finds a NUL or passes 1 MiB ends up the same way
// (`SavedFile.notText`).
export const EXTERNAL = new RegExp(`\\.(${[
  "pdf", "epub", "docx?", "xlsx?", "pptx?", "od[tsp]", "pages", "numbers",
  "mp4", "m4v", "mov", "avi", "mkv", "webm", "wmv", "flv", "mpe?g", "3gp",
  "mp3", "m4a", "aac", "wav", "flac", "ogg", "oga", "opus", "aiff?",
  "zip", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar", "tar", "dmg", "iso", "pkg", "deb", "rpm", "jar", "whl",
  "exe", "dll", "so", "dylib", "o", "a", "class", "wasm", "pyc",
  "sqlite3?", "db", "parquet", "arrow", "feather", "npy", "npz", "pkl", "pickle", "h5", "hdf5",
  "pt", "pth", "onnx", "safetensors", "gguf", "ckpt",
  "heic", "heif", "tiff?", "avif", "psd", "sketch", "fig", "ttf", "otf", "woff2?",
].join("|")})$`, "i");

/** "12.4 MiB" for a byte count. */
export function formatSize(bytes) {
  const units = ["bytes", "KiB", "MiB", "GiB", "TiB"];
  let n = bytes, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return i ? `${n.toFixed(1)} ${units[i]}` : `${n} bytes`;
}

export const basename = p => String(p || "").split("/").filter(Boolean).pop() || "/";
export const dirname = p => { const s = String(p).replace(/\/+$/, ""); const i = s.lastIndexOf("/"); return i > 0 ? s.slice(0, i) : "/"; };
export const join = (dir, name) => `${dir.replace(/\/+$/, "")}/${name}`;

export function normalize(p) {
  const out = [];
  for (const part of String(p).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return "/" + out.join("/");
}

// Each machine's home, shared by every view of the mod on purpose: it never changes.
const homes = new Map();
export async function homeOf(on) {
  if (!on) return home();
  if (!homes.has(on)) {
    const h = (await exec("printenv", ["HOME"], { on })).stdout.trim();
    if (!h.startsWith("/")) throw new Error(`Can't find the home folder on ${on}`);
    homes.set(on, h);
  }
  return homes.get(on);
}
// How `hc` reaches a machine (`hc machine ls`): `target` is an ssh destination (`vps`,
// `can@10.0.0.7:2222`, a Host from ~/.ssh/config) or, when `via` is set, an sh line that runs
// the shell line it is given as its last argument on that machine.
async function machine(on) {
  const r = await hc(["machine", "ls", "--json"]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "hc machine ls failed");
  const m = JSON.parse(r.stdout).machines.find(x => x.name === on);
  if (!m) throw new Error(`No machine ${on}`);
  return m;
}
/** ssh's arguments for a target: ssh reads no `host:port` or `[v6]`, so the port goes in -p
 *  and the brackets go; `--` keeps a target that starts with `-` from reading as an option. */
function sshArgs(target) {
  const m = /^(.+):(\d+)$/.exec(target);
  const port = m && (!m[1].includes(":") || /^(.*@)?\[.*\]$/.test(m[1]));
  return [...port ? ["-p", m[2]] : [], "--", (port ? m[1] : target).replace(/\[(.*)\]$/, "$1")];
}
/** The ssh destination arguments for that machine, for a tunnel. */
export const sshDestination = async on => sshArgs((await machine(on)).target);
/** A program and arguments that print a file's bytes here: `cat` on this computer, else the
 *  machine's transport. `hc exec` keeps only the first 8 MB a program prints, so bytes go the
 *  way hc itself reaches the machine: its `--via` line, or ssh. */
export async function catArgv(file, on) {
  if (!on) return ["cat", "--", file];
  const m = await machine(on), cat = `cat -- '${String(file).replace(/'/g, "'\\''")}'`;
  return m.via ? ["sh", "-c", `${m.target} "$1"`, "via", cat] : ["ssh", "-o", "BatchMode=yes", ...sshArgs(m.target), cat];
}

/** `~/x` → absolute, on that machine. */
export async function expand(path, on) {
  return path === "~" || path.startsWith("~/") ? (await homeOf(on)) + path.slice(1) : path;
}
/** Does this path name a file (rather than a folder or nothing)? */
export async function isFile(path, on) {
  const r = await exec("test", ["-f", path], { on });
  return r.code === 0;
}
/** Absolute → `~/x` for display, when the home is already known. */
export function tilde(path, on) {
  const h = on ? homes.get(on) : home();
  return h && (path === h || path.startsWith(h + "/")) ? "~" + path.slice(h.length) : path;
}
/** A folder as the person reads it: `homebox:~/x`, or `~/x` here. */
export const where = (dir, on) => `${on ? on + ":" : ""}${tilde(dir, on)}`;

/** Entries of a folder, folders first, without `.git`: the first 10,000 the shell globs (sorted
 *  by name), which the filter box searches; the list draws 500 of them. */
export async function list(dir, on) {
  const script = 'i=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; n=${p##*/}; [ "$n" = .git ] && continue; if [ -d "$p" ]; then k=d; else k=f; fi; printf "%s\\0%s\\0" "$k" "$n"; i=$((i+1)); [ "$i" -ge 10000 ] && break; done; test -d "$1"';
  const r = await exec("sh", ["-c", script, "doc", dir], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Cannot list ${dir}`);
  const f = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < f.length; i += 2) out.push({ name: f[i + 1], dir: f[i] === "d" });
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

/** "size:mtime" (or null when missing) for each path, in one process on that machine. */
export async function stamps(paths, on) {
  const r = await python("stamps.py", paths, { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot stat the file");
  return JSON.parse(r.stdout);
}

export function layoutNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = layoutNode(child, id);
    if (found) return found;
  }
  return null;
}

// Leave headroom for other mods and Herdr's own panels. Over-budget or rejected
// watches catch up slowly instead of repeatedly reclaiming each other's slots.
const WATCH_BUDGET = 48;
const watches = new Map();
const pendingWatches = new Set();

async function closeAncestor(dir) {
  for (let up = dirname(dir), i = 0; i < 2 && up !== "/" && up !== home(); up = dirname(up), i++)
    if (await exists(up)) return up;
  return null;
}

async function watchFrom(entry, run, catchUp, cx) {
  const { dir, listeners } = entry;
  const live = () => watches.get(dir) === entry && entry.run === run;
  const publish = paths => {
    let entries;
    const listing = () => entries ??= list(dir, null);
    for (const listener of listeners.keys()) listener(paths, listing);
  };
  // One pending watch on `folder`; [] when it was rejected or cancelled.
  const once = async folder => {
    let watch;
    try { watch = entry.watch = watchFolder(folder); }
    catch { return []; /* Large trees can exceed the host's watch limit. */ }
    pendingWatches.add(watch);
    let settled = false;
    try {
      const changed = await watch.catch(() => []);
      settled = true;
      return changed;
    } finally {
      if (!settled) watch.cancel();
      pendingWatches.delete(watch);
      if (entry.watch === watch) entry.watch = null;
    }
  };
  // The watch reports resolved paths (macOS: /tmp/x.md as /private/tmp/x.md); listeners compare
  // against `dir` as the view spells it. Resolve it once, only when a batch shows they differ.
  let real = null;
  const spelled = async changed => {
    if (changed.every(c => c === dir || c.startsWith(`${dir}/`))) return changed;
    real ??= (await exec("realpath", [dir]).catch(() => null))?.stdout.trim() || null;
    if (!real) return changed;
    return changed.map(c => c === real ? dir : c.startsWith(`${real}/`) ? dir + c.slice(real.length) : c);
  };
  while (live()) {
    if (catchUp) publish([dir]);
    let changed = [];
    if (pendingWatches.size < WATCH_BUDGET) {
      changed = await spelled(await once(dir));
      // A folder that doesn't exist yet (a space's Notes before its first note) can't be
      // watched; wait on its parent or grandparent until it appears. A farther ancestor
      // (macOS watches recursively, so a big tree wakes this on every change), a home or
      // `/`, and a watch that ends empty (rejected, over budget) fall back to the 10 s check.
      if (!changed.length && live() && !await exists(dir)) {
        let up;
        while (pendingWatches.size < WATCH_BUDGET && (up = await closeAncestor(dir))
          && (await once(up)).length && live() && !await exists(dir));
        if (!live()) return;
        if (await exists(dir)) { catchUp = true; continue; }
      }
    }
    if (!live()) return;
    // macOS watches recursively; only the listed folder and its direct children matter.
    const near = changed.filter(c => c === dir || dirname(c) === dir);
    if (near.length) publish(near);
    // An empty watch (rejected, cancelled, over budget) re-lists once every 10 s instead.
    catchUp = !changed.length;
    if (catchUp) await cx.sleep(10000);
  }
}

// The watch runs as host calls of one listening view, started from that view's own render
// through its Inbox: host calls end with the view whose call made them. When that view stops
// listening, whichever remaining listener renders first takes the watch over, and every
// listener relists (a listing the old watch started may never finish).
function runWatch(entry, inboxes, catchUp) {
  const run = ++entry.run;
  entry.runner = null;
  for (const inbox of inboxes) inbox.post(`watch ${entry.dir}`, cx => {
    if (watches.get(entry.dir) !== entry || entry.run !== run || entry.runner) return;
    entry.runner = inbox;
    cx.spawn(cx => watchFrom(entry, run, catchUp, cx));
  });
}

function stopWatch(entry) {
  if (!entry.watch) return;
  pendingWatches.delete(entry.watch);
  entry.watch.cancel();
  entry.watch = null;
}

/** Calls act(paths, listing) when the folder or one of its direct children changes; listing()
 *  lists the folder once for every listener. One watch per folder serves every view. act runs
 *  in the watch's task: it hands view work to the view's Inbox, the one passed here. */
export function watchChildren(dir, act, inbox) {
  let entry = watches.get(dir);
  if (entry) entry.listeners.set(act, inbox);
  else {
    watches.set(dir, entry = { dir, listeners: new Map([[act, inbox]]), watch: null, run: 0, runner: null });
    runWatch(entry, [inbox], false);
  }
  return { cancel() {
    if (!entry.listeners.delete(act) || watches.get(dir) !== entry) return;
    if (!entry.listeners.size) {
      watches.delete(dir);
      stopWatch(entry);
      return;
    }
    const inboxes = new Set(entry.listeners.values());
    if (entry.runner && inboxes.has(entry.runner)) return;
    // The view running the watch (or the one asked to start it) is gone.
    stopWatch(entry);
    runWatch(entry, inboxes, true);
  } };
}
