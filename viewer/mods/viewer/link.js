import { previewable, expand } from "./paths.js";
import { openDoc } from "./pages.js";

function remotePath({ raw, line }) {
  if (/^file:/i.test(raw)) {
    const uri = /^file:(?:\/\/(?:localhost)?(?=\/))?(\/.*)$/i.exec(raw);
    if (!uri || uri[1].startsWith("//")) return null;
    try { return decodeURIComponent(uri[1]); } catch { return null; }
  }
  // Only strip a diagnostic suffix when Herdr recognized it.
  return line == null ? raw : raw.replace(/(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?)$/i, "");
}

export async function handleLink({ link, source }) {
  if (link.kind !== "file") return "pass";
  const on = source.machine;
  let file = link.path ?? (on ? remotePath(link) : null);
  if (!file || file.includes("\0") || !previewable(file)) return "pass";
  if (file.startsWith("~/")) {
    try { file = await expand(file, on); } catch { return "pass"; }
  } else if (!file.startsWith("/")) {
    if (!source.cwd?.startsWith("/")) return "pass";
    file = `${source.cwd}/${file}`;
  }
  const pane = source.pane;
  openDoc(file, on, pane ? "split" : "tab", false, { line: link.line, pane });
  return "handled";
}
