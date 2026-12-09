// GPUI reads pixels here. Versioned files under app home keep its image cache
// from returning stale pixels after an edit, and let remote images be opened locally.
import { Buffer } from "buffer";
import { createHash, randomUUID } from "crypto";
import { exists, mkdir, readFile, unlink, writeFile } from "fs/promises";
import { exec, appHome, checking } from "herdr";
import { dirname, normalize, expand, stamps, catArgv } from "./paths.js";
import { python } from "./python.js";

const DIR = "data/images";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const extension = path => (/\.[a-z0-9]+$/i.exec(path)?.[0] ?? "").toLowerCase();
const nextSweep = new Map();

/** At most daily, delete files in a cache folder under the app home that haven't been read
 *  or written for a week, except `keep`. Resolves when a sweep ran; undefined when none was due. */
export function sweepCache(dir, keep = "") {
  if (Date.now() < (nextSweep.get(dir) ?? 0)) return;
  nextSweep.set(dir, Date.now() + 24 * 60 * 60 * 1000);
  return python("sweep.py", [`${appHome()}/${dir}`, keep]).catch(() => {});
}

function dimensions(bytes) {
  // The host exposes readFile, not ranged reads. Inspect only the header in JS.
  const b = bytes.subarray(0, 65536), d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ascii = (start, end) => String.fromCharCode(...b.subarray(start, end));
  const le24 = at => b[at] | b[at + 1] << 8 | b[at + 2] << 16;
  if (b.length >= 24 && b[0] === 137 && ascii(1, 8) === "PNG\r\n\x1a\n") {
    return [d.getUint32(16), d.getUint32(20)];
  }
  if (b.length >= 10 && /^GIF8[79]a$/.test(ascii(0, 6))) {
    return [d.getUint16(6, true), d.getUint16(8, true)];
  }
  if (b[0] === 255 && b[1] === 216) {
    let i = 2;
    while (i + 3 < b.length) {
      if (b[i++] !== 255) break;
      while (b[i] === 255) i++;
      const marker = b[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 2 > b.length) break;
      const len = d.getUint16(i);
      if (len < 2 || i + len > b.length) break;
      if (len >= 7 && marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return [d.getUint16(i + 5), d.getUint16(i + 3)];
      }
      i += len;
    }
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    const kind = ascii(12, 16);
    if (kind === "VP8X" && b.length >= 30) return [le24(24) + 1, le24(27) + 1];
    if (kind === "VP8 " && b.length >= 30) return [d.getUint16(26, true) & 0x3fff, d.getUint16(28, true) & 0x3fff];
    if (kind === "VP8L" && b.length >= 25) {
      const bits = d.getUint32(21, true);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
  }
  if (b.length >= 26 && ascii(0, 2) === "BM") return [d.getInt32(18, true), Math.abs(d.getInt32(22, true))];
  if (b.length >= 8 && d.getUint32(0) === 0x00000100) return [b[6] || 256, b[7] || 256];
  const tag = /<svg\b[^>]*>/i.exec(Buffer.from(b.subarray(0, 4096)).toString("utf8"))?.[0];
  if (tag) {
    const attr = name => new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, "is").exec(tag)?.[2]?.trim();
    const dim = name => { const v = attr(name); return v?.endsWith("%") ? 0 : parseFloat(v); };
    const w = dim("width"), h = dim("height");
    if (w > 0 && h > 0) return [w, h];
    return attr("viewBox")?.split(/[\s,]+/).slice(2, 4).map(Number);
  }
}

const sizes = new Map();
function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
  return value;
}

async function sized({ rel, local, bytes }) {
  const cached = sizes.get(rel);
  if (cached) return cached;
  let [w, h] = dimensions(bytes ?? await readFile(local)) ?? [];
  // GPUI still gets a usable starting size for another format it can decode, or an image
  // error from the renderer.
  if (!(Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)) [w, h] = [800, 600];
  return remember(sizes, rel, { path: rel, w, h }, 512);
}

const cachePath = (key, ext) => {
  const rel = `${DIR}/${key}${ext}`;
  return { rel, local: `${appHome()}/${rel}` };
};

let dirReady;
const ensureDir = () => dirReady ??= mkdir(`${appHome()}/${DIR}`, { recursive: true }).catch(e => { dirReady = null; throw e; });

// Write to a temp name, then publish under `local` with one rename (fs/promises has none,
// so it costs a process). A writer that already runs one can publish too: `published`.
// A fill runs in its caller's task, so a preview's fetch stops with its view. One an Open
// starts (`shared`: its caller runs in a task no view owns) is recorded while it runs, and any
// later fill of the same path waits on it instead of copying again. Only those are recorded:
// waiting on a view's fill would hang once that view closes and cancels it.
const filling = new Map();
async function fill(local, write, { published = false, shared = false } = {}) {
  const running = filling.get(local);
  if (running) return running;
  const work = (async () => {
    if (await exists(local)) return;
    await ensureDir();
    const tmp = `${local}.${randomUUID()}`;
    try {
      await write(tmp);
      if (published) return;
      const r = await exec("mv", ["--", tmp, local]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not cache the file");
    } catch (error) {
      await unlink(tmp).catch(() => {});
      throw error;
    }
  })();
  if (!shared) return work;
  filling.set(local, work);
  return work.finally(() => filling.delete(local));
}

const stampedPath = (file, on, stamp, ext = extension(file)) => cachePath(digest(JSON.stringify([on ?? null, file, stamp])), ext);

/** The cache's copy of a file on another machine at that stamp, or null: a download reuses it. */
export async function cachedCopy(file, on, stamp) {
  const { local } = stampedPath(file, on, stamp);
  return await exists(local) ? local : null;
}

/** Copy a binary on a cache miss; return its absolute and app-home-relative paths.
 *  stamp: the file's "size:mtime" (null: missing) when the caller already has it.
 *  shared: the caller runs in a task no view owns, so others may wait on its copy (see fill). */
export async function cacheFor(file, on, { ext = extension(file), stamp, shared } = {}) {
  sweepCache(DIR);
  if (!on) {
    let bytes;
    try { bytes = await readFile(file); }
    catch (error) {
      // The host's JS filesystem only reads within its grants. Herdr can
      // still open a file a user chose outside home via its usual exec path.
      if (!String(error).includes("outside every granted read root")) throw error;
    }
    if (bytes) {
      const paths = cachePath(digest(bytes), ext);
      await fill(paths.local, tmp => writeFile(tmp, bytes), { shared });
      return { ...paths, bytes };
    }
  }
  if (stamp === undefined) stamp = (await stamps([file], on))[0];
  if (!stamp) throw new Error("No such file");
  const paths = stampedPath(file, on, stamp, ext);
  await fill(paths.local, async tmp => {
    // A video can take minutes to cross: Herdr's longest exec, not its 30 s default. The size
    // check catches a copy cut short.
    const r = await exec("sh", ["-c", `tmp=$1 dest=$2 size=$3; shift 3
"$@" > "$tmp" || exit 1
[ "$(wc -c < "$tmp" | tr -d ' ')" = "$size" ] || { echo "The file changed while it copied" >&2; exit 1; }
mv -- "$tmp" "$dest"`, "doc", tmp, paths.local, stamp.split(":")[0], ...await catArgv(file, on)], { timeout: 600000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not copy the file here");
  }, { published: true, shared });
  return paths;
}

/** { path (relative to app home, for image()), w, h }. `on` names the machine holding the file. */
export async function imageFor(file, on, stamp) {
  return sized(await cacheFor(file, on, { stamp }));
}

export async function imageUrl(url) {
  sweepCache(DIR);
  const paths = cachePath(digest(url), extension(new URL(url).pathname) || ".img");
  await fill(paths.local, async tmp => {
    const r = await exec("curl", ["-fsSL", "--max-time", "30", "-o", tmp, "-w", "%{content_type}", "--", url]);
    if (r.code !== 0 || !/^image\//.test(r.stdout)) throw new Error("No image at that URL");
  });
  return sized(paths);
}

const docs = new Map();
const docKey = (file, on) => JSON.stringify([on ?? null, file]);

// Called at a reload/watch boundary, not on each preview repaint.
export function forgetImages(file, on) {
  docs.delete(docKey(file, on));
}

/** Resolve a doc's `![alt](src)` parts, fetching misses sequentially. */
export async function drawImages(parts, file, on, current, drawn) {
  if (checking() || !current()) return;
  const images = parts.filter(s => s.img);
  const key = docKey(file, on), cached = docs.get(key) ?? new Map();
  if (!images.length) { docs.delete(key); return; }
  const resolved = remember(docs, key, new Map(), 32);
  let ready = false;
  for (const s of images) {
    const image = cached.get(s.img.src);
    if (!image) continue;
    s.image = image;
    resolved.set(s.img.src, image);
    ready = true;
  }
  if (ready) drawn();
  const pending = images.filter(s => !s.image);
  // Another machine's files: stat them all in one round trip, then fetch misses one by one.
  const paths = new Map();
  for (const { img: { src: raw } } of pending) {
    if (/^https?:\/\//i.test(raw) || paths.has(raw)) continue;
    let src = raw;
    try { src = decodeURIComponent(src); } catch { /* keep raw */ }
    paths.set(raw, normalize(src.startsWith("/") || src === "~" || src.startsWith("~/")
      ? await expand(src, on).catch(() => src) : `${dirname(file)}/${src}`));
  }
  const stamped = new Map();
  if (on && paths.size) {
    const all = [...new Set(paths.values())];
    const now = await stamps(all, on).catch(() => []);
    all.forEach((path, i) => stamped.set(path, now[i]));
  }
  for (const s of pending) {
    if (!current()) return;
    const raw = s.img.src;
    try {
      let image = resolved.get(raw);
      if (!image) {
        image = paths.has(raw) ? await imageFor(paths.get(raw), on, stamped.get(paths.get(raw))) : await imageUrl(raw);
        resolved.set(raw, image);
      }
      s.image = image;
    } catch { s.failed = true; }
    if (!current()) return;
    drawn();
  }
}
