import { PAGE, previewable, expand } from "./paths.js";
import { openDoc, openPage, openUrl } from "./pages.js";

function remotePath({ raw, line }) {
  if (/^file:/i.test(raw)) {
    const uri = /^file:(?:\/\/(?:localhost)?(?=\/))?(\/.*)$/i.exec(raw);
    if (!uri || uri[1].startsWith("//")) return null;
    try { return decodeURIComponent(uri[1]); } catch { return null; }
  }
  // Only strip a diagnostic suffix when Herdr recognized it.
  return line == null ? raw : raw.replace(/(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?)$/i, "");
}

// A localhost URL or an HTML page opens in the browser, through a tunnel when the terminal is on
// another machine (Herdr's own opener can't reach that machine); a doc opens beside the terminal.
export async function handleLink({ link, source }) {
  const on = source.machine;
  if (link.kind === "url") { await openUrl(link.url, on); return "handled"; }
  let file = link.path ?? (on ? remotePath(link) : null);
  if (!file || file.includes("\0") || !(previewable(file) || PAGE.test(file))) return "pass";
  if (file.startsWith("~/")) {
    try { file = await expand(file, on); } catch { return "pass"; }
  } else if (!file.startsWith("/")) {
    if (!source.cwd?.startsWith("/")) return "pass";
    file = `${source.cwd}/${file}`;
  }
  if (PAGE.test(file)) { await openPage(file, on); return "handled"; }
  const pane = source.pane;
  openDoc(file, on, pane ? "split" : "tab", false, { line: link.line, pane });
  return "handled";
}
