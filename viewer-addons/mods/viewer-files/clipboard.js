import { appHome, closeOverlay, exec, notify } from "herdr";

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

