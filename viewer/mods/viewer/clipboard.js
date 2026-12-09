import { mkdir, readFile, unlink } from "fs/promises";
import { appHome, closeOverlay, exec, notify, window } from "herdr";
import { basename } from "./paths.js";
import { cacheFor } from "./image.js";
import { python } from "./python.js";

export const pasteKey = e => !e.is_held && (e.keystroke === "ctrl-v" || e.keystroke === "cmd-v" || e.keystroke === "ctrl-shift-v");

export async function pasteInto(dir, on, files = false) {
  if (!dir) {
    notify({ title: "Couldn't paste", body: "No folder to paste into", level: "error" });
    return [];
  }
  const progress = notify({ title: "Pasting…", timeout: 600000 });
  try {
    const result = await python("paste.py", [dir, on ?? "", files ? "files" : "image"], { timeout: 600000 });
    if (result.code !== 0) throw new Error(result.stderr.trim() || "Clipboard helper failed");
    const { names, error } = JSON.parse(result.stdout);
    if (error) {
      const saved = names.length ? `Saved ${names.length} before the error. ` : "";
      notify({ title: "Couldn't paste", body: saved + error, level: "error" });
    }
    return names;
  } catch (e) {
    notify({ title: "Couldn't paste", body: e.message ?? String(e), level: "error" });
    return [];
  } finally { closeOverlay(progress); }
}

export async function pasteImage(editor, dir, current, on = null) {
  const value = editor.value(), range = editor.selected_range();
  const [name] = await pasteInto(await dir, on);
  if (!name) return;
  if (!current()) {
    notify({ title: "Image saved without a link", body: `${await dir}/${name}` });
    return;
  }
  // A write in flight must not replace text typed since the paste began.
  const at = editor.selected_range().end;
  editor.set_selected_range(editor.value() === value ? range : { start: at, end: at });
  editor.replace(`![](${name})`);
}

// Linux: wl-copy reads the image from stdin, so a shell picks the tool and redirects.
const CLIP = String.raw`if [ -n "$WAYLAND_DISPLAY$WAYLAND_SOCKET" ] && command -v wl-copy >/dev/null 2>&1; then
  wl-copy --type "$2" < "$1"
elif command -v xclip >/dev/null 2>&1; then
  xclip -selection clipboard -t "$2" -i "$1"
else printf '%s\n' 'No image clipboard tool here' >&2; exit 1
fi`;
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", bmp: "image/bmp", ico: "image/x-icon" };

// From the file's first bytes, else its extension (a file outside the readable roots).
async function imageType(path) {
  const b = await readFile(path).catch(() => null);
  const ascii = (start, end) => b ? String.fromCharCode(...b.subarray(start, end)) : "";
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (b?.[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return "image/gif";
  if (ascii(8, 12) === "WEBP") return "image/webp";
  return MIME[(/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? "").toLowerCase()] ?? "image/png";
}

export async function copyImage(path, on, cx) {
  let png = null;
  try {
    let use = on ? (await cacheFor(path, on, cx)).local : path;
    let mime = await imageType(use);
    const mac = window()?.platform === "macos";
    // macOS's clipboard takes PNG here: convert anything else with sips.
    if (mime !== "image/png" && mac) {
      const dir = `${appHome()}/data/images`;
      await mkdir(dir, { recursive: true });
      png = `${dir}/clip-${Date.now()}-${Math.random().toString(36).slice(2)}.png`;
      const conv = await exec("sips", ["-s", "format", "png", use, "--out", png]);
      if (conv.code !== 0) throw new Error(conv.stderr.trim() || "Couldn't convert the image to PNG");
      use = png; mime = "image/png";
    }
    const r = mac
      ? await exec("osascript", ["-e", "on run argv", "-e", "set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)", "-e", "end run", use])
      : await exec("sh", ["-c", CLIP, "doc", use, mime]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Clipboard write failed");
    notify({ title: "Image copied", body: basename(path), level: "success", timeout: 2000 });
  } catch (e) { notify({ title: "Couldn't copy image", body: e.message ?? String(e), level: "error" }); }
  finally { if (png) await unlink(png).catch(() => {}); }
}
