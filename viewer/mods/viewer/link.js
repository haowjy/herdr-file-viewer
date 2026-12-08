// Terminal Ctrl/Cmd-clicks on doc paths, and (Herdr builds with offerFile) every Files click.
// mod.json's rule matches any file so Files clicks all arrive; terminal clicks on paths the
// viewer doesn't preview pass back to Herdr.
import { PAGE, PDF, previewable, expand } from "./paths.js";
import { openAny, openDoc, openInPanel } from "./pages.js";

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
  if (!file || file.includes("\0")) return "pass";
  // Files resolved the path. Pages open in the browser, PDFs in the system viewer, the rest in
  // the panel viewer; a layout without one leaves the click to Files' own preview.
  if (source.mod === "files") {
    if (PAGE.test(file) || PDF.test(file)) await openAny(file, on);
    else if (!openInPanel(file, on, source.space)) return "pass";
    return "handled";
  }
  if (!previewable(file)) return "pass";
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
