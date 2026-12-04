// GPUI reads pixels here. Versioned files under app home keep its image cache
// from returning stale pixels after an edit, and let remote images be opened locally.
import { Buffer } from "buffer";
import { createHash, randomUUID } from "crypto";
import { exists, mkdir, readFile, unlink, writeFile } from "fs/promises";
import { exec, appHome, checking } from "herdr";
import { dirname, normalize, expand } from "./paths.js";

const DIR = "data/images", DAYS = 7;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const extension = path => (/\.[a-z0-9]+$/i.exec(path)?.[0] ?? "").toLowerCase();
let nextSweep = 0;

function sweep() {
  if (Date.now() < nextSweep) return;
  nextSweep = Date.now() + 24 * 60 * 60 * 1000;
  // Reads and writes are both activity. Do not evict files GPUI recently opened.
  exec("python3", ["-c", String.raw`import os, stat, sys, time
cutoff = time.time() - int(sys.argv[2]) * 86400
try:
    with os.scandir(sys.argv[1]) as entries:
        for entry in entries:
            try:
                st = entry.stat(follow_symlinks=False)
                if stat.S_ISREG(st.st_mode) and max(st.st_atime, st.st_mtime) < cutoff:
                    os.unlink(entry.path)
            except FileNotFoundError:
                pass
except FileNotFoundError:
    pass
`, `${appHome()}/${DIR}`, String(DAYS)]).catch(() => {});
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
  const tag = /<svg\b[^>]*>/i.exec(Buffer.from(b.subarray(0, 4096)).toString("utf8"))?.[0];
  if (tag) {
    const attr = name => new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, "is").exec(tag)?.[2]?.trim();
    const dim = name => { const v = attr(name); return v?.endsWith("%") ? 0 : parseFloat(v); };
    const w = dim("width"), h = dim("height");
    if (w > 0 && h > 0) return [w, h];
    return attr("viewBox")?.split(/[\s,]+/).slice(2, 4).map(Number);
  }
}

// Formats not handled above (BMP / ICO). GPUI still gets a usable starting size
// for other formats it can decode, or an image error from the renderer.
const SIZE = String.raw`import struct, sys
with open(sys.argv[1], "rb") as f:
    b = f.read(26)
if b[:2] == b"BM" and len(b) >= 26:
    w, h = struct.unpack("<ii", b[18:26])
    print(w, abs(h))
elif b[:4] == b"\x00\x00\x01\x00" and len(b) >= 8:
    print(b[6] or 256, b[7] or 256)
`;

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
  if (!(Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)) {
    const r = await exec("python3", ["-c", SIZE, local]).catch(() => null);
    [w, h] = r?.stdout.trim().split(/\s+/).map(Number) ?? [];
    if (!(w > 0 && h > 0)) [w, h] = [800, 600];
  }
  return remember(sizes, rel, { path: rel, w, h }, 512);
}

const cachePath = (key, ext) => {
  const rel = `${DIR}/${key}${ext}`;
  return { rel, local: `${appHome()}/${rel}` };
};

let dirReady;
const ensureDir = () => dirReady ??= mkdir(`${appHome()}/${DIR}`, { recursive: true }).catch(e => { dirReady = null; throw e; });

async function fill(local, write) {
  if (await exists(local)) return;
  await ensureDir();
  const tmp = `${local}.${randomUUID()}`;
  try {
    await write(tmp);
    const r = await exec("mv", ["--", tmp, local]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not cache the file");
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

/** Copy a binary on a cache miss; return its absolute and app-home-relative paths. */
export async function cacheFor(file, on, ext = extension(file)) {
  sweep();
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
      await fill(paths.local, tmp => writeFile(tmp, bytes));
      return { ...paths, bytes };
    }
  }
  const st = await exec("python3", ["-c",
    "import os,sys; s=os.stat(sys.argv[1]); print(s.st_size, s.st_mtime_ns)", file], { on });
  if (st.code !== 0 || !/^\d+ -?\d+$/.test(st.stdout.trim())) throw new Error(st.stderr.trim() || "Could not stat the file");
  const paths = cachePath(digest(JSON.stringify([on ?? null, file, st.stdout.trim()])), ext);
  await fill(paths.local, async tmp => {
    const r = on
      ? await exec("sh", ["-c", 'hc exec --on "$1" cat "$2" > "$3"', "doc", on, file, tmp])
      : await exec("cp", [file, tmp]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not copy the file here");
  });
  return paths;
}

/** { path (relative to app home, for image()), w, h }. `on` names the machine holding the file. */
export async function imageFor(file, on) {
  return sized(await cacheFor(file, on));
}

export async function imageUrl(url) {
  sweep();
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
  for (const s of images) {
    if (!current()) return;
    if (s.image) continue;
    const raw = s.img.src;
    try {
      let image = resolved.get(raw);
      if (!image) {
        if (/^https?:\/\//i.test(raw)) image = await imageUrl(raw);
        else {
          let src = raw;
          try { src = decodeURIComponent(src); } catch { /* keep raw */ }
          const path = normalize(src.startsWith("/") || src === "~" || src.startsWith("~/")
            ? await expand(src, on) : `${dirname(file)}/${src}`);
          image = await imageFor(path, on);
        }
        resolved.set(raw, image);
      }
      s.image = image;
    } catch { s.failed = true; }
    if (!current()) return;
    drawn();
  }
}
