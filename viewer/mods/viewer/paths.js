// Paths on a machine: names, `~`, folder listings. `on` is a machine name from
// `hc machine ls`, or null for this computer.
import { exec, home, watchFolder } from "herdr";

export const DOC = /\.(md|mdx|markdown)$/i;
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

/** This computer: `act(changed, cx)` on changes to a folder's direct children (or the folder),
 *  while `still()` holds. macOS watches recursively, so deeper changes are skipped. */
export function watchChildren(dir, still, act, cx) {
  let watch = null, live = true;
  cx.spawn(async cx => {
    try {
      while (live && still()) {
        const changed = await (watch = watchFolder(dir));
        if (!live || !still()) return;
        // Reclaimed while idle (Herdr has 64 watches): catch up on what was missed, then wait
        // before watching again, so two reclaimed watches can't keep evicting each other.
        if (!changed.length) { await act([dir], cx); await cx.sleep(10000); continue; }
        const near = changed.filter(c => c === dir || dirname(c) === dir);
        if (near.length) await act(near, cx);
      }
    } catch { /* watch limit reached: shown as last read */ }
  });
  return { cancel() { live = false; watch?.cancel(); } };
}
