// Paths on a machine: names, `~`, folder listings. `on` is a machine name from
// `hc machine ls`, or null for this computer.
import { exec, home, watchFolder } from "herdr";

export const DOC = /\.(md|mdx|markdown)$/i;
export const previewable = file => DOC.test(file) || /\.(csv|tsv|mmd)$/i.test(file);
export const PAGE = /\.html?$/i;
export const IMG = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;
export const PDF = /\.pdf$/i;

export const basename = p => String(p || "").split("/").filter(Boolean).pop() || "/";
export const dirname = p => { const s = String(p).replace(/\/+$/, ""); const i = s.lastIndexOf("/"); return i > 0 ? s.slice(0, i) : "/"; };
export const join = (dir, name) => `${dir === "/" ? "" : dir}/${name}`;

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
    const h = (await exec("sh", ["-c", 'printf %s "$HOME"'], { on })).stdout.trim();
    if (!h.startsWith("/")) throw new Error(`Can't find the home folder on ${on}`);
    homes.set(on, h);
  }
  return homes.get(on);
}
/** `~/x` → absolute, on that machine. */
export async function expand(path, on) {
  return path === "~" || path.startsWith("~/") ? (await homeOf(on)) + path.slice(1) : path;
}
/** Does this path name a file (rather than a folder or nothing)? */
export async function isFile(path, on) {
  const r = await exec("sh", ["-c", 'test -f "$1"', "doc", path], { on });
  return r.code === 0;
}
/** Absolute → `~/x` for display, when the home is already known. */
export function tilde(path, on) {
  const h = on ? homes.get(on) : home();
  return h && (path === h || path.startsWith(h + "/")) ? "~" + path.slice(h.length) : path;
}
/** A folder as the person reads it: `homebox:~/x`, or `~/x` here. */
export const where = (dir, on) => `${on ? on + ":" : ""}${tilde(dir, on)}`;

/** Entries of a folder, folders first, without `.git`. */
export async function list(dir, on) {
  const script = 'for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; n=${p##*/}; [ "$n" = .git ] && continue; if [ -d "$p" ]; then k=d; else k=f; fi; printf "%s\\0%s\\0" "$k" "$n"; done; test -d "$1"';
  const r = await exec("sh", ["-c", script, "doc", dir], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Cannot list ${dir}`);
  const f = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < f.length; i += 2) out.push({ name: f[i + 1], dir: f[i] === "d" });
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

/** One remote round trip for all the paths a visible viewer is checking. */
export async function remoteStamps(paths, on) {
  const script = `import json, os, sys
def stamp(path):
    try:
        s = os.stat(path)
        return f"{s.st_size}:{s.st_mtime_ns}"
    except (FileNotFoundError, NotADirectoryError):
        return None
print(json.dumps([stamp(p) for p in sys.argv[1:]]))`;
  const r = await exec("python3", ["-c", script, ...paths], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot stat remote path");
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

async function watchFrom(entry, owner, cx, catchUp) {
  const { dir, listeners } = entry;
  const current = () => entry.owner === owner;
  const publish = paths => {
    let entries;
    const listing = () => entries ??= list(dir, null);
    for (const listener of listeners) listener.act(paths, listener.cx, listing);
  };
  try {
    while (current()) {
      let changed = [];
      if (pendingWatches.size < WATCH_BUDGET) {
        let watch;
        try { watch = entry.watch = watchFolder(dir); }
        catch { /* Large trees can exceed the host's watch limit. */ }
        if (watch) {
          pendingWatches.add(watch);
          let settled = false;
          try {
            if (catchUp) publish([dir]);
            changed = await watch.catch(() => []);
            settled = true;
          } finally {
            if (!settled) watch.cancel();
            pendingWatches.delete(watch);
            if (entry.watch === watch) entry.watch = null;
          }
        }
      }
      if (!current()) return;
      // macOS watches recursively; only the listed folder and its direct children matter.
      const near = changed.length ? changed.filter(c => c === dir || dirname(c) === dir) : [dir];
      if (near.length) publish(near);
      catchUp = !changed.length;
      if (catchUp) await cx.sleep(10000);
    }
  } finally {
    if (entry.owner === owner) {
      entry.owner = null;
      entry.watch = null;
    }
  }
}

/** Subscribe with the view's retained init context. Call pulse from that view
 *  if the watch needs to move to a new owner after a close. */
export function watchChildren(dir, act, cx) {
  let entry = watches.get(dir);
  if (!entry) watches.set(dir, entry = { dir, listeners: new Set(), watch: null, owner: null });
  const listener = { act, cx };
  const pulse = cx => {
    if (entry.owner || !entry.listeners.has(listener)) return;
    entry.owner = listener;
    const catchUp = Boolean(entry.started);
    entry.started = true;
    cx.spawn(cx => watchFrom(entry, listener, cx, catchUp));
  };
  entry.listeners.add(listener);
  pulse(cx);
  return { pulse, cancel() {
    if (!entry.listeners.delete(listener)) return;
    if (entry.owner === listener) {
      entry.owner = null;
      if (entry.watch) {
        pendingWatches.delete(entry.watch);
        entry.watch.cancel();
        entry.watch = null;
      }
    }
    if (!entry.listeners.size) watches.delete(dir);
  } };
}
