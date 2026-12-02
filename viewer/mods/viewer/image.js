// Images in a doc tab. GPUI reads pixels on this Mac, so a file on another machine is copied
// into the app home first (the same way mermaid's SVG files live under app home). The cache is
// named by a SHA-256 of machine, path and version; it never holds authoritative state.
import { exec, appHome, checking } from "herdr";
import { dirname, normalize, expand } from "./paths.js";

const DIR = "data/images";

// Dimensions from the bytes, so the image can be fitted and zoomed like a Mermaid diagram.
// Python 3 is already needed by Cmd-O's indexer; no imaging library required.
const SIZE = String.raw`import re
import struct
import sys

with open(sys.argv[1], "rb") as f:
    b = f.read(65536)
w = h = 0
if b.startswith(b"\x89PNG\r\n\x1a\n") and len(b) >= 24:
    w, h = struct.unpack(">II", b[16:24])
elif b[:6] in (b"GIF87a", b"GIF89a"):
    w, h = struct.unpack("<HH", b[6:10])
elif b[:2] == b"\xff\xd8":
    i = 2
    while i + 9 < len(b):
        if b[i] != 0xFF:
            i += 1
            continue
        m = b[i + 1]
        if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            h, w = struct.unpack(">HH", b[i + 5:i + 9])
            break
        if m in (0xD8, 0xD9) or 0xD0 <= m <= 0xD7:
            i += 2
            continue
        i += 2 + struct.unpack(">H", b[i + 2:i + 4])[0]
elif b[:4] == b"RIFF" and b[8:12] == b"WEBP":
    kind = b[12:16]
    if kind == b"VP8X":
        w = int.from_bytes(b[24:27], "little") + 1
        h = int.from_bytes(b[27:30], "little") + 1
    elif kind == b"VP8 ":
        w, h = struct.unpack("<HH", b[26:30])
        w, h = w & 0x3FFF, h & 0x3FFF
    elif kind == b"VP8L":
        bits = int.from_bytes(b[21:25], "little")
        w, h = (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
elif b[:2] == b"BM" and len(b) >= 26:
    w, h = struct.unpack("<ii", b[18:26])
    h = abs(h)
elif b[:4] == b"\x00\x00\x01\x00" and len(b) >= 8:
    # ICO: the first directory entry's width/height bytes; 0 means 256.
    w, h = b[6] or 256, b[7] or 256
else:
    text = b[:4096].decode("utf-8", "ignore")
    m = re.search(r"<svg\b[^>]*>", text, re.I | re.S)
    if m:
        tag = m.group(0)
        def num(attr):
            pat = r"\b" + attr + r"\s*=\s*"
            mm = re.search(pat + r'"([^"]*)"', tag, re.I) or re.search(pat + r"'([^']*)'", tag, re.I)
            return mm.group(1) if mm else None
        def dim(v):
            if not v: return None
            v = v.strip()
            if v.endswith("%"): return None
            mm = re.match(r"[0-9.]+", v)
            try:
                return float(mm.group(0)) if mm else None
            except ValueError:
                return None
        wv, hv = dim(num("width")), dim(num("height"))
        box = num("viewBox")
        if wv and hv:
            w, h = wv, hv
        if (not w or not h) and box:
            parts = re.split(r"[\s,]+", box.strip())
            if len(parts) >= 4:
                try:
                    w, h = float(parts[2]), float(parts[3])
                except ValueError:
                    pass
if not w or not h:
    sys.exit(1)
print(int(w), int(h))
`;

async function digest(s) {
  const r = await exec("python3", ["-c", "import hashlib,sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest())", s]);
  if (r.code !== 0 || !/^[0-9a-f]{64}$/.test(r.stdout.trim())) throw new Error("Could not name the cache file");
  return r.stdout.trim();
}

async function sized(rel) {
  let w = 800, h = 600;
  const size = await exec("python3", ["-c", SIZE, `${appHome()}/${rel}`]);
  if (size.code === 0) {
    const [pw, ph] = size.stdout.trim().split(/\s+/).map(Number);
    if (pw > 0 && ph > 0) { w = pw; h = ph; }
  }
  return { path: rel, w, h };
}

/** Copy a binary file here (GPUI and the system viewer only read local bytes). Returns both
 *  forms of the cache path. Local files are copied afresh on edits; remote ones are copied once. */
export async function cacheFor(file, on, ext = (/\.[a-z0-9]+$/i.exec(file)?.[0] ?? "").toLowerCase()) {
  const parts = [on ?? "", file];
  if (on) {
    const st = await exec("sh", ["-c", 'hc exec --on "$1" python3 -c \'import os,sys; s=os.stat(sys.argv[1]); print(s.st_size, s.st_mtime_ns)\' "$2"', "doc", on, file]).catch(() => ({ code: 1, stdout: "" }));
    if (st.code === 0) parts.push(st.stdout.trim());
  }
  const rel = `${DIR}/${await digest(JSON.stringify(parts))}${ext}`;
  const local = `${appHome()}/${rel}`;
  if (!on || (await exec("test", ["-f", local])).code !== 0) {
    const tmp = `${local}.${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const copy = on
      ? ["sh", ["-c", 'mkdir -p "$1" && hc exec --on "$2" cat "$3" > "$4" && mv "$4" "$5" || { rm -f "$4"; exit 1; }', "doc",
        `${appHome()}/${DIR}`, on, file, tmp, local]]
      : ["sh", ["-c", 'mkdir -p "$1" && cp "$2" "$3" && mv "$3" "$4" || { rm -f "$3"; exit 1; }', "doc",
        `${appHome()}/${DIR}`, file, tmp, local]];
    const r = await exec(copy[0], copy[1]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not copy the file here");
  }
  return { local, rel };
}

/** { path (relative to app home, for image()), w, h }. `on` names the machine holding the file. */
export async function imageFor(file, on) {
  const { rel } = await cacheFor(file, on);
  return sized(rel);
}

/** An image linked by URL in a doc: download it here, keeping only real image replies. */
export async function imageUrl(url) {
  let ext = "";
  try { ext = (/\.[a-z0-9]+(?=$|[?#])/i.exec(new URL(url).pathname)?.[0] ?? "").toLowerCase(); } catch { /* keep */ }
  const rel = `${DIR}/${await digest(url)}${ext || ".img"}`;
  const local = `${appHome()}/${rel}`;
  if ((await exec("test", ["-f", local])).code !== 0) {
    const tmp = `${local}.${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await exec("mkdir", ["-p", `${appHome()}/${DIR}`]);
    const r = await exec("curl", ["-fsSL", "--max-time", "30", "-o", tmp, "-w", "%{content_type}", url]);
    if (r.code !== 0 || !/^image\//.test(r.stdout)) {
      await exec("rm", ["-f", tmp]);
      throw new Error("No image at that URL");
    }
    const mv = await exec("mv", [tmp, local]);
    if (mv.code !== 0) throw new Error("Could not cache the image");
  }
  return sized(rel);
}

/** Resolve a doc's `![alt](src)` parts: relative to the doc, `~/` on its machine, or a URL.
 *  Sequential, like diagrams, so a doc with many screenshots doesn't spike the network. */
export async function drawImages(parts, file, on, current, drawn) {
  if (checking()) return;
  for (const s of parts.filter(s => s.img)) {
    const isUrl = /^https?:\/\//i.test(s.img.src);
    let src = s.img.src;
    if (!isUrl) try { src = decodeURIComponent(src); } catch { /* keep raw */ }
    try {
      if (isUrl) s.image = await imageUrl(src);
      else {
        const path = normalize(src.startsWith("/") || src === "~" || src.startsWith("~/")
          ? await expand(src, on) : `${dirname(file)}/${src}`);
        s.image = await imageFor(path, on);
      }
    } catch { s.failed = true; }
    if (!current()) return;
    drawn();
  }
}
