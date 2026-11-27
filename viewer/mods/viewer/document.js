// A document's text, drawn: Markdown with its Mermaid diagrams, or any other text file as
// read-only highlighted code. No paths, folders or machines here: the caller reads the file.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, TextView, EditorState } from "gpui-base";
import { theme, settings, openOverlay, shared, setShared } from "herdr";
import { diagram } from "./mermaid.js";
import { button } from "./ui.js";

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", mjs: "js", cjs: "js", jsx: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w-]*)/;
const closes = (line, open) => { const m = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line); return Boolean(m) && m[1][0] === open[0] && m[1].length >= open.length; };

/** Markdown → parts { md } and { mermaid }, in order, without frontmatter. Fences are
 *  tracked, so only a top-level mermaid fence is drawn; other fences stay as written.
 *  Long Markdown is split at top-level headings: each section is its own part, so the
 *  reader can be brought back to the section they were on (see viewer.js). */
export function segments(text) {
  const lines = text.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n/, "").split("\n");
  const out = [];
  let md = [], fence = null, mermaid = null;
  const flush = () => {
    if (!md.length) return;
    let section = [], inside = null;
    for (const line of md) {
      if (!inside && /^#{1,6}\s/.test(line) && section.some(x => x.trim())) { out.push({ md: section.join("\n") }); section = []; }
      section.push(line);
      if (inside) { if (closes(line, inside)) inside = null; }
      else { const f = FENCE.exec(line); if (f) inside = f[1]; }
    }
    if (section.length) out.push({ md: section.join("\n") });
    md = [];
  };
  for (const line of lines) {
    if (mermaid) {
      if (closes(line, mermaid.open)) { out.push({ mermaid: mermaid.lines.join("\n").trim() }); mermaid = null; }
      else mermaid.lines.push(line);
      continue;
    }
    if (fence) { md.push(line); if (closes(line, fence)) fence = null; continue; }
    const f = FENCE.exec(line);
    if (f && f[2].toLowerCase() === "mermaid") { flush(); mermaid = { open: f[1], lines: [] }; continue; }
    if (f) fence = f[1];
    md.push(line);
  }
  if (mermaid) md.push("```mermaid", ...mermaid.lines); // never closed: show it as written
  flush();
  return out;
}

// Diagrams only mermaid.ink can draw (no mermaid-cli here) wait for the person: mermaid.ink
// receives their source. `online`: true (draw them), false (show their source), null (ask);
// "Always" is remembered in shared(ONLINE).
const ONLINE = "viewer.mermaid-ink";
/** The answer so far: true once "Always" was chosen, else null (ask). */
export const online = () => shared(ONLINE) === "always" ? true : null;
export const rememberOnline = () => setShared(ONLINE, "always");

/** Draw each diagram in turn, calling `drawn` after each while `current()` holds. */
export async function drawDiagrams(parts, online, current, drawn) {
  for (const s of parts.filter(s => s.mermaid)) {
    const r = online === false ? "ask" : await diagram(s.mermaid, online === true).catch(() => null);
    s.ask = r === "ask" && online === null; s.source = r === "ask" && online === false;
    s.image = r && r !== "ask" ? r : null; // { path, zoom, w, h }
    s.failed = !r;
    if (!current()) return;
    drawn();
  }
}

const ASK = "This diagram can be drawn by [mermaid.ink](https://mermaid.ink), a free online service that receives its source. " +
  "Or install mermaid-cli to draw diagrams on this computer: `npm i -g @mermaid-js/mermaid-cli`.";

/** A non-Markdown text file as read-only code. Release it when done. */
export function code(file, text) {
  const t = theme(), ext = file.split(".").pop();
  return EditorState.new({ language: LANG[ext] ?? ext, readonly: true, value: text, font_family: settings().font_family, font_size: 12,
    syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
}

/** The parts as a scrolling column. `link(url, cx)` gets clicked links; `title` names the
 *  diagram window; `choose(online, always, cx)` answers the mermaid.ink question.
 *  `scroll` (a ScrollHandle) reads the position; `sizes` collects each part's height so
 *  viewer.js can work out which section is on screen and remember it. */
export function renderParts(parts, { link, title, choose }, t, scroll, sizes) {
  const first = parts.find(s => s.ask);
  const part = (s, i) => (s.md !== undefined
    ? TextView.markdown(`md-${i}`, s.md).selectable(true).on_link_click(link)
    : s.image
      ? div().id(`mmd-${i}`).flex_none().max_w_full().p(8).rounded(8).cursor_pointer().hover(st => st.bg(t.hover)).tooltip("Open to zoom and pan")
        .on_click(() => openOverlay({ kind: "window", key: "viewer-diagram", width: 0.8, height: 0.8, mod: "viewer",
          props: { diagram: { image: s.image.zoom, w: s.image.w, h: s.image.h, title } } }))
        .child(image(s.image.path).max_w_full().w(Math.min(s.image.w, 780)).h(Math.min(s.image.w, 780) * s.image.h / s.image.w))
      : s.source ? TextView.markdown(`md-${i}`, "```mermaid\n" + s.mermaid + "\n```").selectable(true)
      : s === first ? v_flex().id(`mmd-${i}`).p(12).gap(10).rounded(6).bg(t.raised).text_size(13)
        .child(TextView.markdown(`ask-${i}`, ASK).on_link_click(link))
        .child(h_flex().gap(6)
          .child(button("mmd-yes", { label: "Draw with mermaid.ink", look: "strong" }, cx => choose(true, false, cx), t))
          .child(button("mmd-always", { label: "Always", look: "raised" }, cx => choose(true, true, cx), t))
          .child(button("mmd-no", { label: "Show source", look: "raised" }, cx => choose(false, false, cx), t)))
      : div().id(`mmd-${i}`).p(12).rounded(6).bg(t.raised).text_size(12).text_color(t.dim)
        .child(s.ask ? "Diagram: waiting on the question above" : s.failed ? "Diagram couldn't be drawn (offline, or invalid Mermaid)" : "Drawing diagram…"))
    .on_size_change(size => { if (sizes) sizes[i] = size.height; });
  return v_flex().id("viewer-body").size_full().min_h(0).min_w(0).overflow_y_scrollbar().items_center()
    .when(Boolean(scroll), el => el.track_scroll(scroll))
    .child(v_flex().w_full().min_w(0).max_w(860).px(32).py(24).gap(14).children(parts.map(part)));
}
