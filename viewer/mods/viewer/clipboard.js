import { appHome, closeOverlay, exec, notify } from "herdr";
import { basename } from "./paths.js";
import { cacheFor } from "./image.js";

export const pasteKey = e => !e.is_held && (e.keystroke === "ctrl-v" || e.keystroke === "cmd-v" || e.keystroke === "ctrl-shift-v");

export async function pasteInto(dir, on, files = false) {
  if (!dir) {
    notify({ title: "Couldn't paste", body: "No folder to paste into", level: "error" });
    return [];
  }
  const progress = notify({ title: "Pasting…", timeout: 600000 });
  try {
    const result = await exec("python3", [`${appHome()}/mods/viewer/paste.py`, dir, on ?? "",
      files ? "files" : "image"], { timeout: 600000 });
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

const CLIP = String.raw`if command -v osascript >/dev/null 2>&1; then
  osascript -e 'on run argv' -e 'set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)' -e 'end run' "$1"
elif [ -n "$WAYLAND_DISPLAY$WAYLAND_SOCKET" ] && command -v wl-copy >/dev/null 2>&1; then
  wl-copy --type "$2" < "$1"
elif command -v xclip >/dev/null 2>&1; then
  xclip -selection clipboard -t "$2" -i "$1"
else printf '%s\n' 'No image clipboard tool here' >&2; exit 1
fi`;
const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", bmp: "image/bmp", ico: "image/x-icon" };
export async function copyImage(path, on) {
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
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Clipboard write failed");
    notify({ title: "Image copied", body: basename(path), level: "success", timeout: 2000 });
  } catch (e) { notify({ title: "Couldn't copy image", body: e.message ?? String(e), level: "error" }); }
  finally { await exec("rm", ["-f", png]); }
}
