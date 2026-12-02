// Controls every view of the mod draws the same way.
import { div, svg } from "gpui-kit";
import { notify, exec, appHome } from "herdr";
import { DOC, PAGE, IMG, PDF, basename, tilde } from "./paths.js";
import { cacheFor } from "./image.js";

/** Which icon in icons/ a path (or URL) gets. */
export const iconFor = (path, dir) => dir ? "folder" : /^https?:/i.test(path) || PAGE.test(path) ? "globe" : DOC.test(path) || PDF.test(path) ? "file-text" : IMG.test(path) ? "image" : "file";

const FILL = { raised: "raised", strong: "solid" };

/** A button: an icon (square) or a label. look: quiet (toolbar), raised, strong (the primary action).
 *  A press never reaches what's under it, so it can't start a drag or pick a row. */
export function button(id, { icon, label, tip, look = "quiet" }, action, t) {
  const el = div().id(id).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_size(12)
    .when(look !== "quiet", e => e.bg(t[FILL[look]]))
    .text_color(look === "strong" ? t.solid_foreground : look === "quiet" ? t.muted : t.foreground)
    .hover(s => s.bg(look === "strong" ? t.accent : t.hover).text_color(look === "strong" ? t.solid_foreground : t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); action(cx); });
  const sized = icon ? el.size(26).child(svg(`mods/viewer/icons/${icon}.svg`).size(15)) : el.h(24).px(8).child(label);
  return tip ? sized.tooltip(tip) : sized;
}

/** The green dot of something running. */
export const dot = t => div().size(7).rounded(4).flex_none().bg(t.ansi2);

export function copyPath(cx, path) {
  cx.write_to_clipboard(path);
  notify({ title: "Path copied", body: path, level: "success", timeout: 2000 });
}

// Put the picture itself on the clipboard. macOS takes PNG data through osascript; Linux uses
// xclip with the file's real MIME type. sips (macOS) normalises other formats to PNG first.
const CLIP = String.raw`if command -v osascript >/dev/null 2>&1; then osascript -e "set the clipboard to (read (POSIX file \"$1\") as «class PNGf»)" 2>/dev/null; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -t "$2" -i "$1"; else exit 1; fi`;
const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", bmp: "image/bmp", ico: "image/x-icon" };
export async function copyImage(cx, path, on) {
  const dir = `${appHome()}/data/images`, png = `${dir}/clip-${Date.now()}-${Math.random().toString(36).slice(2)}.png`;
  try {
    const at = on ? (await cacheFor(path, on)).local : path;
    await exec("mkdir", ["-p", dir]);
    const hasSips = (await exec("sh", ["-c", "command -v sips >/dev/null 2>&1 && printf yes || printf no"])).stdout === "yes";
    const conv = hasSips ? await exec("sips", ["-s", "format", "png", at, "--out", png]) : { code: 1 };
    const use = conv.code === 0 ? png : at;
    let mime = "image/png";
    if (conv.code !== 0) {
      const mt = await exec("file", ["--mime-type", "-b", use]).catch(() => ({ code: 1, stdout: "" }));
      if (mt.code === 0 && mt.stdout.trim()) mime = mt.stdout.trim();
      else {
        const det = await exec("python3", ["-c", "import sys; b=open(sys.argv[1],'rb').read(12); print('image/png' if b[:8]==b'\\x89PNG\\r\\n\\x1a\\n' else 'image/jpeg' if b[:2]==b'\\xff\\xd8' else 'image/gif' if b[:6] in (b'GIF87a',b'GIF89a') else 'image/webp' if b[8:12]==b'WEBP' else 'unknown'", use]).catch(() => ({ code: 1, stdout: "" }));
        mime = det.code === 0 && det.stdout.trim() && det.stdout.trim() !== "unknown" ? det.stdout.trim()
          : MIME[(/\.([a-z0-9]+)$/i.exec(use)?.[1] ?? "").toLowerCase()] ?? "image/png";
      }
    }
    const r = await exec("sh", ["-c", CLIP, "doc", use, mime]);
    await exec("rm", ["-f", png]);
    if (r.code !== 0) throw new Error("No image clipboard tool here");
    notify({ title: "Image copied", body: basename(path), level: "success", timeout: 2000 });
  } catch (e) { notify({ title: "Could not copy image", body: `${e.message ?? e}`, level: "error" }); }
}

/** A folder as clickable segments, `~`-folded, the last `keep` shown (the rest behind "…").
 *  `current` is drawn brighter; a click calls `go(folder, cx)`. */
export function crumbs(dir, on, { key, keep, current, go }, t) {
  const shown = tilde(dir, on).split("/").filter(Boolean);
  const abs = dir.split("/").filter(Boolean), skip = abs.length - shown.length; // folded into "~"
  const from = Math.max(0, shown.length - keep), out = [];
  const seg = (name, i) => {
    const target = "/" + abs.slice(0, skip + i + 1).join("/");
    return div().id(`${key}-${i}`).px(3).rounded(4).flex_none().cursor_pointer().text_color(target === current ? t.foreground : t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tilde(target, on))
      .on_click((_e, cx) => { go(target, cx); cx.notify(); }).child(name);
  };
  const sep = () => div().flex_none().text_color(t.dim).child("/");
  if (from > 0) out.push(seg("…", from - 1), sep());
  shown.slice(from).forEach((name, j) => out.push(...(j ? [sep()] : []), seg(name, from + j)));
  return out;
}
