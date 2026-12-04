// A document's text, drawn: Markdown with its Mermaid diagrams, or any other text file as
// read-only highlighted code. No paths, folders or machines here: the caller reads the file.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, EditorState, ScrollHandle } from "gpui-base";
import { theme, settings, shared, setShared } from "herdr";
import { diagram, findCli } from "./mermaid.js";
import { button } from "./ui.js";
import { clipboardShortcuts, copySelection } from "./shortcuts.js";

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", mjs: "js", cjs: "js", jsx: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html", diff: "diff", patch: "diff" };
const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w-]*)/;
// A whole line that is one image, as walkthroughs write them. Images inside a table cell or a
// sentence stay as Markdown text, so splitting a line can't break a table or a list.
const IMAGE = /^\s{0,3}!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+(?:["'][^"']*["']|\([^)]*\)))?\s*\)\s*$/;
const closes = (line, open) => { const m = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line); return Boolean(m) && m[1][0] === open[0] && m[1].length >= open.length; };

const FRONT = /^\s*---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
export const YAML_COLLAPSE = 12;
const YAML_LINE_HEIGHT = 19; // native editor row at the 12px code size
const MD_HIGHLIGHT_MAX = 120_000;
const MD_INLINE_SCORE_MAX = 1_200_000;
const CODE_HIGHLIGHT_MAX = 250_000;
const MD_MERGE_MAX = 5_000;
const MD_MERGE_MIN_PARTS = 40;
const MD_SPLIT_MAX = 10_000;
const MD_SPLIT_TARGET = 6_000;

const HEADING = /^#{1,6}\s/;
const CONTINUATION = /^(\s|>|\||[-*+]\s|\d+[.)]\s)/;

const makeMdPart = slice => ({
  md: slice.map(x => x.text).join("\n"),
  start: slice[0].offset,
  headings: slice.filter(x => x.heading).map(x => ({ offset: x.offset })),
});

function splitLargeMd(items) {
  const full = items.map(x => x.text).join("\n");
  if (full.length <= MD_SPLIT_MAX) return [{ md: full, start: items[0].offset, headings: items.filter(x => x.heading).map(x => ({ offset: x.offset })) }];
  const chunks = [];
  let startIdx = 0, chars = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    chars += item.text.length + 1;
    if (!item.inFence && chars >= MD_SPLIT_TARGET && !item.text.trim() && i > startIdx) {
      let next = i + 1;
      while (next < items.length && !items[next].text.trim()) next++;
      if (next < items.length && !CONTINUATION.test(items[next].text)) {
        const slice = items.slice(startIdx, i);
        if (slice.some(x => x.text.trim())) chunks.push(makeMdPart(slice));
        startIdx = next;
        chars = 0;
        i = next - 1;
      }
    }
  }
  const tail = items.slice(startIdx);
  if (tail.length && tail.some(x => x.text.trim())) chunks.push(makeMdPart(tail));
  return chunks.length ? chunks : [makeMdPart(items)];
}

/** Markdown → parts { yaml, start }, { md, start, headings }, { img, start } and { mermaid, start }, in order.
 *  A leading `---` YAML block is pulled out so it isn't drawn as Markdown (those dashes would become rules).
 *  Fences are tracked once, so only a top-level mermaid fence is drawn and splitting never breaks a fence.
 *  Long Markdown is split at headings (and blank lines in giant sections), while dense heading runs are
 *  coalesced into ~5 KB chunks preserving heading offsets. */
export function segments(text) {
  const fm = FRONT.exec(text);
  const bodyStart = fm ? fm[0].length : 0;
  const rawLines = (fm ? text.slice(bodyStart) : text).split("\n");
  const out = [];
  if (fm && fm[1].trim()) out.push({ yaml: fm[1], start: 0 });
  let md = [], fence = null, mermaid = null, pos = bodyStart;
  const pushSection = items => {
    if (!items.length || !items.some(x => x.text.trim())) return;
    for (const part of splitLargeMd(items)) out.push(part);
  };
  const flush = () => {
    if (!md.length) return;
    let section = [];
    for (const item of md) {
      if (item.heading && section.some(x => x.text.trim())) {
        pushSection(section);
        section = [];
      }
      if (item.image) {
        pushSection(section);
        out.push({ img: { alt: item.image[1], src: item.image[2] }, start: item.offset });
        section = [];
        continue;
      }
      section.push(item);
    }
    if (section.length) {
      if (section.some(x => x.text.trim())) pushSection(section);
      else out.push({ md: section.map(x => x.text).join("\n"), start: section[0].offset, headings: [] });
    }
    md = [];
  };
  for (const line of rawLines) {
    const offset = pos;
    pos += line.length + 1;
    if (mermaid) {
      if (closes(line, mermaid.open)) {
        out.push({ mermaid: mermaid.items.slice(1).map(x => x.text).join("\n").trim(), start: mermaid.start });
        mermaid = null;
      } else {
        mermaid.items.push({ text: line, offset, inFence: true, heading: false, image: null });
      }
      continue;
    }
    if (fence) {
      md.push({ text: line, offset, inFence: true, heading: false, image: null });
      if (closes(line, fence)) fence = null;
      continue;
    }
    const f = FENCE.exec(line);
    if (f && f[2].toLowerCase() === "mermaid") {
      flush();
      mermaid = { open: f[1], start: offset, items: [{ text: line, offset, inFence: true, heading: false, image: null }] };
      continue;
    }
    if (f) {
      fence = f[1];
      md.push({ text: line, offset, inFence: true, heading: false, image: null });
      continue;
    }
    md.push({ text: line, offset, inFence: false, heading: HEADING.test(line), image: IMAGE.exec(line) });
  }
  if (mermaid) md.push(...mermaid.items);
  flush();
  if (out.length <= MD_MERGE_MIN_PARTS) return out;
  const merged = [];
  for (const p of out) {
    const prev = merged.at(-1);
    if (p.md !== undefined && prev?.md !== undefined && prev.md.length + 1 + p.md.length <= MD_MERGE_MAX) {
      prev.md += "\n" + p.md;
      if (p.headings?.length) prev.headings.push(...p.headings);
    } else {
      merged.push(p);
    }
  }
  return merged;
}

// Diagrams only mermaid.ink can draw (no mermaid-cli here) wait for the person: mermaid.ink
// receives their source. `online`: true (draw them), false (show their source), null (ask);
// "Always" is remembered in shared(ONLINE).
const ONLINE = "viewer.mermaid-ink";
/** The answer so far: true once "Always" was chosen, else null (ask). */
export const online = () => shared(ONLINE) === "always" ? true : null;
export const rememberOnline = () => setShared(ONLINE, "always");

/** Draw diagrams with bounded concurrency, checking `current()` before and after each fence. */
export async function drawDiagrams(parts, online, current, drawn, { signal } = {}) {
  const fences = parts.filter(s => s.mermaid);
  if (!fences.length || !current()) return;
  if (online === false) {
    for (const s of fences) { s.ask = false; s.source = true; s.image = null; s.failed = false; }
    drawn();
    return;
  }
  const cmd = await findCli();
  if (!current()) return;
  // Local mmdc launches headless Chrome: serialize it to avoid CPU/RAM spikes.
  // Cache lookups and mermaid.ink fetches benefit from light concurrency.
  const limit = cmd ? 1 : 4;
  let next = 0;
  const worker = async () => {
    while (next < fences.length) {
      if (!current()) return;
      const s = fences[next++];
      const r = await diagram(s.mermaid, online === true, { signal }).catch(() => null);
      if (!current()) return;
      s.ask = r === "ask" && online === null;
      s.source = r === "ask" && online === false;
      s.image = r && r !== "ask" ? r : null; // { path, zoom, w, h }
      s.failed = !r;
      drawn();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, fences.length) }, worker));
}

const ASK = "This diagram can be drawn by [mermaid.ink](https://mermaid.ink), a free online service that receives its source. " +
  "Or install mermaid-cli to draw diagrams on this computer: `npm i -g @mermaid-js/mermaid-cli`.";

/** CSV/TSV → a Markdown table, so the document renderer draws it without another view.
 *  Handles quoted separators and quoted newlines; cells are escaped so CSV data can't render as
 *  markup. Rows, columns, cell length and output size are capped like the folder list. */
export function table(text, tsv = false) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // strip a leading UTF-8 BOM
  const sep = tsv ? "\t" : ",";
  const MAX_ROWS = 501, MAX_COLS = 32, MAX_CELL = 120, MAX_OUT = 80_000;
  const SPECIAL = new Set("\\`*_[]()#<>|~".split(""));
  let truncated = false;
  const esc = x => {
    if (x.length > MAX_CELL) { truncated = true; x = x.slice(0, MAX_CELL); }
    let out = ""; for (const ch of x) out += SPECIAL.has(ch) ? "\\" + ch : ch;
    return out.replace(/&/g, "&amp;").replace(/\n/g, " ");
  };
  const rows = [];
  let row = [], cell = "", quoted = false, any = false, hadSep = false, quotedRow = false, done = false, i = 0;
  const endCell = () => {
    if (row.length >= MAX_COLS) { truncated = true; cell = ""; any = true; return; }
    row.push(esc(cell)); cell = ""; any = true;
  };
  const endRow = () => { if (any || hadSep) { rows.push(row); row = []; any = false; hadSep = false; quotedRow = false; if (rows.length >= MAX_ROWS) done = true; } };
  for (; i < text.length && !done; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted) { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else if (cell === "") { quoted = true; quotedRow = true; }
      else cell += c;
    } else if (c === sep && !quoted) { endCell(); hadSep = true; }
    else if (!quoted && (c === "\n" || c === "\r")) { if (c === "\r" && text[i + 1] === "\n") i++; endCell(); endRow(); }
    else if (quoted && c === "\r") { cell += "\n"; if (text[i + 1] === "\n") i++; }
    else cell += c;
  }
  if (!done && (cell || any || hadSep || quotedRow)) { endCell(); endRow(); }
  if (done && i < text.length) truncated = true;
  const clean = rows;
  if (!clean.length) return "";
  const width = Math.min(MAX_COLS, Math.max(...clean.map(r => r.length)));
  const pad = r => [...r.slice(0, width), ...Array(Math.max(0, width - r.length)).fill("")];
  const line = r => `| ${pad(r).join(" | ")} |`;
  const head = pad(clean[0]);
  const note = "\n\n_Table truncated._";
  let out = `${line(head)}\n| ${head.map(() => "---").join(" | ")} |`;
  for (let r = 1; r < clean.length; r++) {
    const row = "\n" + line(clean[r]);
    if (out.length + row.length > MAX_OUT) { truncated = true; break; }
    out += row;
  }
  return truncated ? out + note : out;
}

// Herdr highlights synchronously (twice on open and once per edit), and Markdown cost
// also scales with inline spans per paragraph (~O(bytes * spans/line)). Drop `language`
// above these thresholds while keeping soft_wrap intact.
function highlightLanguage(file, text) {
  const ext = file.split(".").pop()?.toLowerCase() ?? "";
  const lang = LANG[ext] ?? ext;
  if (!lang) return undefined;
  if (lang === "md" || lang === "markdown" || lang === "mdx") {
    if (text.length > MD_HIGHLIGHT_MAX) return undefined;
    if (text.length > 16_000) {
      let score = 0, lineStart = 0, markers = 0, prev = 0;
      for (let i = 0; i <= text.length; i++) {
        const ch = i < text.length ? text.charCodeAt(i) : 10;
        if (ch === 10) {
          score += (i - lineStart) * markers;
          if (score > MD_INLINE_SCORE_MAX) return undefined;
          lineStart = i + 1; markers = 0; prev = 0;
        } else if ((ch === 42 || ch === 96 || ch === 91 || ch === 95) && ch !== prev) {
          markers++; prev = ch;
        } else if (ch !== 42 && ch !== 96 && ch !== 91 && ch !== 95) {
          prev = 0;
        }
      }
    }
    return lang;
  }
  return text.length > CODE_HIGHLIGHT_MAX ? undefined : lang;
}

/** A text file as highlighted code (or plain text above highlight thresholds). Release it when done. */
export function code(file, text, opts = {}) {
  const { readonly = true, soft_wrap = false, line_numbers = true, folding = true } = opts;
  const t = theme(), language = highlightLanguage(file, text);
  const options = { readonly, soft_wrap, line_numbers, folding, value: text,
    font_family: settings().font_family, font_size: 12,
    syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6,
      heading: t.ansi5, strong: t.foreground, emphasis: t.foreground, code: t.ansi2, quote: t.dim, list: t.ansi5, link: t.ansi4 } };
  if (language) options.language = language;
  return EditorState.new(options);
}

/** Attach read-only highlighted editors to YAML frontmatter parts. Release with releaseParts(). */
export function prepareYaml(parts) {
  for (const s of parts) {
    if (s.yaml === undefined) continue;
    const lines = s.yaml.split("\n");
    s.yamlLines = lines.length;
    s.collapsed = lines.length > YAML_COLLAPSE;
    const shown = s.collapsed ? lines.slice(0, YAML_COLLAPSE).join("\n") : s.yaml;
    s.editor = code("frontmatter.yaml", shown, { readonly: true, line_numbers: false, folding: false });
  }
}

export function toggleYaml(part) {
  if (!part?.editor) return;
  part.collapsed = !part.collapsed;
  const lines = part.yaml.split("\n");
  part.editor.set_value(part.collapsed ? lines.slice(0, YAML_COLLAPSE).join("\n") : part.yaml);
}

export function releaseParts(parts) {
  if (!parts) return;
  for (const s of parts) { s.editor?.release(); s.editor = null; }
}

/** The parts as a scrolling column. `link(url, cx)` gets clicked links; `title` names the
 *  diagram window; `choose(online, always, cx)` answers the mermaid.ink question.
 *  `scroll` (a ScrollHandle) reads the position; `sizes` collects each part's height so
 *  viewer.js can work out which section is on screen and remember it. */
const PART_GAP = 14;
export const PART_PADDING = 24;

function estimateHeight(s, width = 800) {
  if (s.yaml !== undefined) {
    const rows = s.collapsed ? Math.min(s.yamlLines ?? YAML_COLLAPSE, YAML_COLLAPSE) : (s.yamlLines ?? 1);
    return rows * YAML_LINE_HEIGHT + 4 + ((s.yamlLines ?? 0) > YAML_COLLAPSE ? 26 : 0);
  }
  if (s.image) {
    const w = Math.min(s.image.w, 780);
    return Math.max(40, Math.round(w * s.image.h / s.image.w) + 16);
  }
  if (s.mermaid !== undefined) {
    if (s.source) return Math.max(60, s.mermaid.split("\n").length * 18 + 32);
    return s.ask ? 110 : 48;
  }
  if (s.img) return 48;
  if (s.md !== undefined) {
    const cols = Math.max(36, Math.floor(Math.max(240, width) / 7.5));
    const lines = s.md.split("\n");
    let visual = 0;
    for (const line of lines) {
      const len = line.length;
      if (!len) visual += 0.6;
      else if (line.charCodeAt(0) === 35) visual += Math.ceil(len / (cols * 0.8)) * 1.4 + 0.6;
      else visual += Math.max(1, Math.ceil(len / cols));
    }
    return Math.max(24, Math.round(visual * 20));
  }
  return 48;
}

function partForOffset(parts, offset) {
  if (!parts?.length) return 0;
  let idx = 0;
  for (let i = 0; i < parts.length; i++) {
    if ((parts[i].start ?? 0) <= offset) idx = i;
    else break;
  }
  return idx;
}

/** Windowed Preview layout: owns part heights, scroll window, section tracking and top-aligned reveal. */
export class PreviewLayout {
  constructor({ inset = 28, section = 0, scroll = ScrollHandle.new() } = {}) {
    this.inset = inset;
    this.scroll = scroll;
    this.parts = [];
    this.sizes = [];
    this.estHeights = [];
    this.window = { start: 0, end: 0 };
    this.bodyWidth = 860;
    this.bodyHeight = 800;
    this.lastScrollY = undefined;
    this.lastVh = undefined;
    this.savedSection = section;
    this.pendingReveal = section > 0 ? { index: section, stage: "seek", waits: 0 } : null;
    this.anchorOffset = null;
    this.anchorY = null;
  }

  release() {
    this.scroll?.release?.();
    this.scroll = null;
  }

  contentWidth() { return Math.max(240, this.bodyWidth - 2 * this.inset); }
  viewportHeight() { return this.scroll?.viewport_size().height || this.bodyHeight || 800; }
  height(i) { return this.sizes[i] ?? this.estHeights[i] ?? 120; }

  partTop(idx) {
    let top = PART_PADDING;
    for (let i = 0; i < idx && i < this.parts.length; i++) top += this.height(i) + PART_GAP;
    return top;
  }

  partAt(y) {
    if (!this.parts.length || y <= 0) return 0;
    let top = PART_PADDING, idx = 0;
    for (let i = 0; i < this.parts.length && top <= y + 8; i++) {
      idx = i;
      top += this.height(i) + PART_GAP;
    }
    return idx;
  }

  recordSize(i, h) {
    if (h > 0) this.sizes[i] = h;
  }

  clearParts() {
    this.parts = [];
    this.sizes = [];
    this.estHeights = [];
    this.window = { start: 0, end: 0 };
  }

  revealOffset(offset) {
    this.pendingReveal = { offset, stage: "seek", waits: 0 };
  }

  reveal(index) {
    this.anchorOffset = null;
    this.anchorY = null;
    this.savedSection = index;
    this.pendingReveal = index > 0 ? { index, stage: "seek", waits: 0 } : null;
  }

  setParts(parts) {
    this.parts = parts;
    this.sizes = [];
    const cw = this.contentWidth();
    this.estHeights = parts.map(p => estimateHeight(p, cw));
    this.lastScrollY = undefined;
    this.lastVh = undefined;
    if (this.pendingReveal?.offset !== undefined) {
      const index = partForOffset(parts, this.pendingReveal.offset);
      this.savedSection = index;
      this.anchorOffset = this.pendingReveal.offset;
      this.anchorY = null;
      this.pendingReveal = { index, stage: "seek", waits: 0 };
    } else if (this.pendingReveal?.index !== undefined) {
      const index = Math.min(this.pendingReveal.index, Math.max(0, parts.length - 1));
      this.savedSection = index;
      this.anchorOffset = null;
      this.anchorY = null;
      this.pendingReveal = index > 0 ? { index, stage: "seek", waits: 0 } : null;
    } else {
      this.savedSection = Math.min(this.savedSection, Math.max(0, parts.length - 1));
      this.anchorOffset = null;
      this.anchorY = null;
    }
    const anchor = this.pendingReveal?.index ?? this.partAt(this.scroll?.offset().y ?? 0);
    this.window = this.#windowAround(anchor);
  }

  invalidate(filter) {
    if (!this.parts.length) return;
    const cw = this.contentWidth();
    const match = typeof filter === "function" ? filter : p => p === filter;
    for (let i = 0; i < this.parts.length; i++) {
      if (!match(this.parts[i], i)) continue;
      this.sizes[i] = undefined;
      this.estHeights[i] = estimateHeight(this.parts[i], cw);
    }
  }

  remeasure(width, height) {
    const resized = Math.abs(this.bodyWidth - width) > 80;
    this.bodyWidth = width;
    this.bodyHeight = height;
    if (resized && this.parts.length) {
      const cw = this.contentWidth();
      this.estHeights = this.parts.map(p => estimateHeight(p, cw));
      this.sizes = [];
      return this.sync(true);
    }
    return this.sync(false);
  }

  section() {
    if (!this.parts.length || !this.scroll) return this.savedSection;
    if (this.pendingReveal) return this.pendingReveal.index ?? this.savedSection;
    return this.partAt(this.scroll.offset().y);
  }

  offsetAtScroll() {
    if (!this.parts.length) return 0;
    if (this.pendingReveal) {
      if (this.anchorOffset !== null) return this.anchorOffset;
      return this.parts[this.pendingReveal.index ?? 0]?.start ?? 0;
    }
    const y = this.scroll?.offset().y ?? 0;
    if (this.anchorOffset !== null && this.anchorY !== null && Math.abs(y - this.anchorY) <= 8) {
      return this.anchorOffset;
    }
    const idx = this.partAt(y);
    const part = this.parts[idx];
    if (!part) return 0;
    if (!part.headings?.length || !this.scroll) return part.start ?? 0;
    const top = this.partTop(idx);
    const h = this.height(idx);
    const frac = h > 0 ? Math.max(0, Math.min(1, (y - top) / h)) : 0;
    const approx = (part.start ?? 0) + Math.round(frac * (part.md?.length ?? 0));
    let best = part.start ?? 0;
    for (const heading of part.headings) {
      if (heading.offset <= approx + 80) best = heading.offset;
      else break;
    }
    return best;
  }

  // ScrollHandle.scroll_to_item aligns bottom-to-bottom when scrolling down and
  // top-to-top when scrolling up. Overshoot past one viewport so a follow-up
  // scroll up to `target` lands its top at the top of the viewport.
  #overshootTarget(target, vh) {
    const goal = this.partTop(target) + vh * 1.35;
    const limit = Math.min(this.parts.length - 1, this.window.end);
    let k = target, bot = this.partTop(target) + this.height(target);
    while (k < limit && bot < goal) {
      k++;
      bot += PART_GAP + this.height(k);
    }
    return { index: k, reached: bot >= this.partTop(target) + vh };
  }

  applyReveal() {
    const r = this.pendingReveal;
    if (!r || r.stage !== "seek" || !this.parts.length || !this.scroll) return;
    const target = Math.min(r.index, this.parts.length - 1);
    const y = this.scroll.offset().y;
    const targetTop = this.partTop(target);
    r.fromY = y;
    r.waits = 0;
    if (target === 0 || targetTop <= y + 8) {
      this.scroll.scroll_to_item(target);
      r.stage = "settle";
    } else {
      const { index, reached } = this.#overshootTarget(target, this.viewportHeight());
      this.scroll.scroll_to_item(index);
      r.stage = reached ? "align" : "settle";
    }
  }

  sync(force = false) {
    if (!this.parts.length || !this.scroll) return false;
    const y = this.scroll.offset().y;
    const vh = this.viewportHeight();
    if (this.pendingReveal) {
      const r = this.pendingReveal;
      if (r.stage === "seek") return false;
      const target = Math.min(r.index, this.parts.length - 1);
      if (y === r.fromY && r.waits < 2 && !(target === 0 && y === 0)) {
        r.waits++;
        return false;
      }
      if (r.stage === "align") {
        // Always scroll back up to `target` using GPUI's exact child bounds;
        // if already visible inside the viewport, scroll_to_item is a no-op.
        r.fromY = y;
        r.waits = 0;
        this.scroll.scroll_to_item(target);
        r.stage = "settle";
        return true;
      }
      this.pendingReveal = null;
      this.anchorY = y;
      this.lastScrollY = y;
      this.lastVh = vh;
      const next = this.#computeWindow(y, vh);
      if (next) { this.window = next; return true; }
      return false;
    }
    if (this.anchorY !== null && Math.abs(y - this.anchorY) > 8) {
      this.anchorOffset = null;
      this.anchorY = null;
    }
    if (!force && this.lastScrollY !== undefined && Math.abs(y - this.lastScrollY) < 4 && this.lastVh === vh) return false;
    this.lastScrollY = y;
    this.lastVh = vh;
    const next = this.#computeWindow(y, vh);
    if (!next) return false;
    this.window = next;
    return true;
  }

  #windowAround(anchorIdx) {
    if (!this.parts.length) return { start: 0, end: 0 };
    const anchor = Math.max(0, Math.min(anchorIdx, this.parts.length - 1));
    const screen = Math.max(this.viewportHeight(), 400);
    const above = screen * 2, below = screen * 3;
    let start = Math.max(0, anchor - 1);
    let acc = start < anchor ? this.height(start) : 0;
    while (start > 0 && acc < above) {
      start--;
      acc += this.height(start) + PART_GAP;
    }
    let end = Math.min(this.parts.length - 1, anchor + 1);
    acc = this.height(anchor) + (end > anchor ? this.height(end) : 0);
    while (end + 1 < this.parts.length && acc < below) {
      end++;
      acc += this.height(end) + PART_GAP;
    }
    return { start, end };
  }

  #computeWindow(y, vh) {
    if (!this.parts.length) return null;
    const screen = Math.max(vh || 800, 400);
    const reqTop = Math.max(0, y - screen), reqBot = y + screen * 2;
    const tgtTop = Math.max(0, y - screen * 2), tgtBot = y + screen * 3;
    let reqS = this.parts.length - 1, reqE = 0, tgtS = this.parts.length - 1, tgtE = 0;
    let hitReq = false, hitTgt = false, top = PART_PADDING;
    for (let i = 0; i < this.parts.length; i++) {
      const h = this.height(i);
      const bot = top + h;
      if (bot >= reqTop && top <= reqBot) { reqS = Math.min(reqS, i); reqE = Math.max(reqE, i); hitReq = true; }
      if (bot >= tgtTop && top <= tgtBot) { tgtS = Math.min(tgtS, i); tgtE = Math.max(tgtE, i); hitTgt = true; }
      top = bot + PART_GAP;
    }
    if (!hitReq) reqS = reqE = y <= PART_PADDING ? 0 : this.parts.length - 1;
    if (!hitTgt) { tgtS = reqS; tgtE = reqE; }
    tgtS = Math.max(0, Math.min(tgtS, reqS - 1));
    tgtE = Math.min(this.parts.length - 1, Math.max(tgtE, reqE + 1));
    const current = this.window;
    if (current && current.start <= reqS && current.end >= reqE && (current.end - current.start) <= (tgtE - tgtS) + 10)
      return null;
    return { start: tgtS, end: tgtE };
  }
}

export function renderParts(layout, { link, openContext, openImage, choose, onToggleYaml, onBodySize, onSelect }, t) {
  const parts = layout.parts;
  const first = parts.find(s => s.ask);
  const part = (s, i) => s.yaml !== undefined && s.editor
    ? clipboardShortcuts(v_flex().id(`yaml-${i}`).flex_none().w_full().min_w(0).rounded(6).border_1().border_color(t.border).overflow_hidden()
      .child(Editor.new(s.editor).w_full().h((s.collapsed ? YAML_COLLAPSE : s.yamlLines) * YAML_LINE_HEIGHT + 2))
      .when(s.yamlLines > YAML_COLLAPSE, el => el.child(
        h_flex().id(`yaml-toggle-${i}`).h(26).px(10).items_center().border_t(1).border_color(t.border)
          .text_size(11.5).text_color(t.muted).hover(st => st.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .on_click((_e, cx) => onToggleYaml(s, cx))
          .child(s.collapsed ? `Show all (${s.yamlLines} lines)` : "Show less"))),
      { copy: cx => copySelection(s.editor, cx), paste: () => {} })
    : s.md !== undefined
    ? TextView.markdown(`md-${i}`, s.md).selectable(true).on_link_click(link).on_selection_change(sel => onSelect?.(s, sel))
    : s.image
      ? div().id(`pic-${i}`).flex_none().max_w_full().p(8).rounded(8).cursor_pointer().hover(st => st.bg(t.hover))
        .tooltip(s.img ? "Open to zoom and pan · right-click for more" : "Open to zoom and pan")
        .when(Boolean(s.img), el => el.on_mouse_down("right", (_e, cx) => openContext(s.img.src, cx)))
        // Inline images and diagrams both zoom in place of a navigation: the doc stays put.
        .on_click((_e, cx) => openImage(s, cx))
        .child(image(s.image.path).max_w_full().w(Math.min(s.image.w, 780)).h(Math.min(s.image.w, 780) * s.image.h / s.image.w))
      : s.source ? TextView.markdown(`md-${i}`, "```mermaid\n" + s.mermaid + "\n```").selectable(true).on_selection_change(sel => onSelect?.(s, sel))
      : s === first ? v_flex().id(`mmd-${i}`).p(12).gap(10).rounded(6).bg(t.raised).text_size(13)
        .child(TextView.markdown(`ask-${i}`, ASK).on_link_click(link))
        .child(h_flex().gap(6)
          .child(button("mmd-yes", { label: "Draw with mermaid.ink", look: "strong" }, cx => choose(true, false, cx), t))
          .child(button("mmd-always", { label: "Always", look: "raised" }, cx => choose(true, true, cx), t))
          .child(button("mmd-no", { label: "Show source", look: "raised" }, cx => choose(false, false, cx), t)))
      : div().id(`mmd-${i}`).p(12).rounded(6).bg(t.raised).text_size(12).text_color(t.dim)
        .child(s.ask ? "Diagram: waiting on the question above"
          : s.failed ? (s.img ? `Image not available: ${s.img.alt || s.img.src}` : "Diagram couldn't be drawn (offline, or invalid Mermaid)")
          : s.img ? "Loading image…" : "Drawing diagram…");
  const zoom = settings().zoom;
  const { start: winStart, end: winEnd } = layout.window;
  return v_flex().id("viewer-body").size_full().min_h(0).min_w(0)
    .px(layout.inset).py(PART_PADDING).gap(PART_GAP).overflow_y_scrollbar()
    .when(Boolean(layout.scroll), el => el.track_scroll(layout.scroll))
    .when(Boolean(onBodySize), el => el.on_size_change((size, cx) => onBodySize(size.width / zoom, size.height / zoom, cx)))
    // A ScrollHandle reveals direct children; each section is one child. Off-window parts keep
    // lightweight height placeholders so GPUI only lays out Markdown near the viewport.
    .children(parts.map((s, i) => {
      if (i < winStart || i > winEnd) {
        return div().id(`part-${i}`).w_full().min_w(0).flex_none().h(layout.height(i));
      }
      return div().id(`part-${i}`).w_full().min_w(0).flex_none()
        .on_size_change(size => layout.recordSize(i, size.height / zoom))
        .child(part(s, i));
    }));
}
