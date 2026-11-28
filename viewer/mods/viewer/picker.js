// The open popup: docs, pages and localhost URLs the focused terminal printed, newest first.
// Agents hard-wrap long paths across lines, so the scan also tries each line joined to the
// next, then keeps only paths that exist on the terminal's machine.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { focused, panes, spaces, hc, exec, theme, closeOverlay } from "herdr";
import { basename, dirname, join, normalize, expand, homeOf, list, where } from "./paths.js";
import { openAny, openDoc } from "./pages.js";
import { runningRows } from "./serving.js";
import { iconFor } from "./ui.js";

const PATH = /(?:~|\.{0,2})?\/?[\w@.+~-]+(?:\/[\w@.+-]+)*\.(?:md|mdx|markdown|html?)(?![\w/])/gi;
const URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(?![:\w<])[^\s)"'<>\]]*/gi; // not "localhost:<port>"

function candidates(text) {
  const lines = text.split("\n").map(l => l.trim().replace(/^[•●*>-]\s*/, "")), seen = new Map();
  lines.forEach((line, i) => {
    // A wrapped path can span several lines: try the line joined to up to three after it.
    const forms = [line];
    for (let j = i + 1; j < Math.min(i + 4, lines.length) && /[\w./~-]$/.test(forms.at(-1)) && lines[j]; j++) forms.push(forms.at(-1) + lines[j].replace(/^\(/, ""));
    for (const s of forms) {
      for (const m of s.matchAll(PATH)) seen.set(m[0].replace(/^\(/, ""), i);
      for (const m of s.matchAll(URL)) seen.set(m[0].replace(/[.,;:]+$/, ""), i);
    }
  });
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
}

// Docs and pages in the terminal's repo (git's list, else a shallow find), for word search.
const INDEX = 'cd "$1" 2>/dev/null || exit 0; if top=$(git rev-parse --show-toplevel 2>/dev/null); then cd "$top" && git ls-files -co --exclude-standard -- "*.md" "*.mdx" "*.markdown" "*.html" "*.htm" | head -5000 | sed "s|^|$top/|"; else find "$PWD" -maxdepth 4 \\( -name node_modules -o -name ".?*" \\) -prune -o -type f \\( -name "*.md" -o -name "*.mdx" -o -name "*.html" -o -name "*.htm" \\) -print | head -5000; fi';

// Every word of the query in the path; a hit in the file name ranks first.
function search(items, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return items.map(i => ({ i, t: i.target.toLowerCase() }))
    .filter(({ t }) => words.every(w => t.includes(w)))
    .sort((a, b) => Number(!basename(a.t).includes(words[0])) - Number(!basename(b.t).includes(words[0])))
    .map(({ i }) => i);
}

export default class Picker extends View {
  init(p = {}, cx) {
    this.overlay = p.overlay;
    // The focused terminal's machine and folder; without one (a doc pane focused), the space's.
    const f = focused(), terminal = f?.terminal, space = spaces().find(s => s.active);
    this.on = terminal ? (terminal.includes("/") ? terminal.split("/")[0] : null) : space?.machine ?? null;
    const cwd = (f?.pane && panes().find(p => p.pane === f.pane)?.cwd) || f?.cwd || space?.folder;
    this.terminal = terminal;
    this.items = terminal ? null : []; this.repo = []; this.dirs = new Map(); this.at = 0; this.filter = "";
    this.input = InputState.new({ placeholder: "Search docs, or type a path (~/…)" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value(); this.at = 0; this.browse(cx); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.choose(this.rows()[this.at], "enter", cx));
    this.input.focus();
    cx.timer.after(400, () => this.input.focus());
    this.handle = cx.focus_handle();
    if (terminal) cx.spawn(async cx => {
      try {
        const r = await hc(["read", terminal, "--lines", "3000"]);
        const targets = []; // newest first, URLs as printed, paths made absolute
        for (const s of candidates(r.stdout)) {
          const t = /^https?:/i.test(s) || s.startsWith("/") ? s : s.startsWith("~") ? await expand(s, this.on) : cwd ? normalize(`${cwd}/${s}`) : null;
          if (t && !targets.includes(t)) targets.push(t);
        }
        const paths = targets.filter(t => t.startsWith("/"));
        const ok = paths.length ? await exec("sh", ["-c", 'for p; do [ -f "$p" ] && printf "%s\\n" "$p"; done', "doc", ...paths], { on: this.on }) : { stdout: "" };
        const exists = new Set(ok.stdout.split("\n"));
        await homeOf(this.on).catch(() => {});
        this.items = targets.filter(t => !t.startsWith("/") || exists.has(t)).map(target => ({ target }));
      } catch (e) { this.error = String(e.message ?? e); this.items = []; }
      cx.notify();
    });
    if (cwd) cx.spawn(async cx => {
      const r = await exec("sh", ["-c", INDEX, "doc", cwd], { on: this.on }).catch(() => null);
      this.repo = (r?.stdout ?? "").split("\n").filter(Boolean).map(target => ({ target }));
      cx.notify();
    });
  }

  // A query starting with ~ or / is a path: its folder, filtered by what follows the last "/".
  pathQuery() {
    const q = this.filter.trim();
    if (!/^[~/]/.test(q)) return null;
    const cut = q.lastIndexOf("/");
    return cut < 0 ? { typed: "~/", name: "" } : { typed: q.slice(0, cut + 1), name: q.slice(cut + 1).toLowerCase() };
  }

  browse(cx) {
    const pq = this.pathQuery();
    if (!pq || this.dirs.has(pq.typed)) return;
    this.dirs.set(pq.typed, null);
    cx.spawn(async cx => {
      try {
        const dir = (await expand(pq.typed, this.on)).replace(/(.)\/$/, "$1");
        const entries = await list(dir, this.on).catch(() => { throw new Error(`No folder ${pq.typed} on ${this.on ?? "this Mac"}`); });
        this.dirs.set(pq.typed, { entries: entries.map(e => ({ target: join(dir, e.name), name: e.name, dir: e.dir, typed: pq.typed + e.name })) });
      } catch (e) { this.dirs.set(pq.typed, { entries: [], error: String(e.message ?? e) }); }
      cx.notify();
    });
  }

  rows() {
    const pq = this.pathQuery();
    if (pq) {
      const all = this.dirs.get(pq.typed)?.entries ?? [];
      const starts = all.filter(e => e.name.toLowerCase().startsWith(pq.name));
      return [...starts, ...all.filter(e => !starts.includes(e) && e.name.toLowerCase().includes(pq.name))]
        .filter(e => pq.name.startsWith(".") || !e.name.startsWith(".")).slice(0, 200);
    }
    const q = this.filter.trim(), mentioned = this.items ?? [];
    if (!q) return mentioned;
    const seen = new Set(mentioned.map(i => i.target));
    return [...search(mentioned, q), ...search(this.repo.filter(i => !seen.has(i.target)), q)].slice(0, 100);
  }

  // ⌘Enter with no row highlighted: open the folder the typed path names, not the list's parent.
  openHere(cx) {
    const q = this.filter.trim();
    if (!/^[~/]/.test(q)) return;
    cx.spawn(async cx => {
      try {
        const dir = normalize(await expand(q, this.on));
        await list(dir, this.on); // only a folder can be listed
        this.choose({ target: dir, dir: true, typed: q }, "cmd", cx);
      } catch { this.error = `No folder ${q} on ${this.on ?? "this Mac"}`; cx.notify(); }
    });
  }

  // Click selects. Enter opens in this tab, ⌘Enter in a new one; on a folder, Enter and Tab go
  // into it while double-click or ⌘Enter opens it as a tab. Tab completes a path into the input.
  choose(item, how, cx) {
    if (!item) return;
    const place = how === "cmd" ? "tab" : "split", complete = how === "tab-key";
    if (item.dir && how === "cmd") { openDoc(item.target, this.on, "tab", true); closeOverlay(this.overlay); return; }
    if (item.dir || (complete && item.typed)) {
      this.input.set_value(item.typed + (item.dir ? "/" : ""));
      this.filter = this.input.value(); this.at = 0; this.browse(cx); cx.notify();
      return;
    }
    if (this.opening) return; // one open at a time: a second Enter would race the first
    this.opening = item.target; cx.notify();
    cx.spawn(async () => { await openAny(item.target, this.on, place); closeOverlay(this.overlay); }); // close once opened
  }

  row(item, i, t) {
    const url = /^https?:/i.test(item.target), kind = iconFor(item.target, item.dir);
    const name = url ? item.target.replace(/^https?:\/\//, "") : basename(item.target);
    const place = url ? (this.on ? `${this.on} · browser` : "browser") : where(dirname(item.target), this.on);
    return h_flex().id(`pick-${i}`).h(34).flex_none().px(10).gap(10).items_center().rounded(7).cursor_pointer()
      .when(i === this.at, el => el.bg(t.hover)).hover(s => s.bg(t.hover))
      .on_click((e, cx) => {
        if (!item.dir) return this.choose(item, "enter", cx);
        if (e.click_count > 1) this.choose(item, "cmd", cx); // double-click opens
        else { this.at = i; cx.notify(); } // click selects; Enter descends
      })
      .child(svg(`mods/viewer/icons/${kind}.svg`).size(15).flex_none().text_color(kind === "globe" ? t.accent : t.muted))
      .child(div().flex_none().text_color(kind === "file" ? t.muted : t.foreground).child(item.dir ? name + "/" : name))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(item.typed ? "" : place));
  }

  render() {
    const t = theme(), rows = this.rows(), live = this.filter.trim() ? [] : runningRows(t);
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    return v_flex().id("viewer-pick").track_focus(this.handle).size_full().min_h(0).p(14).gap(10).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(this.overlay);
        else if (e.key === "down") this.at = Math.min(this.at + 1, rows.length - 1);
        else if (e.key === "up") this.at = Math.max(this.at - 1, 0);
        else if (e.key === "tab") this.choose(rows[this.at], "tab-key", cx);
        else if (e.key === "enter" && (e.modifiers.platform || e.modifiers.control)) {
          const item = rows[this.at];
          if (item) this.choose(item, "cmd", cx); else this.openHere(cx);
        }
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/viewer/icons/search.svg").size(15).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full()))
      .child(v_flex().id("viewer-pick-list").h(Math.min(380 - live.length * 34, Math.max(1, rows.length) * 34 + 4)).flex_none().overflow_y_scrollbar().children(rows.map((r, i) => this.row(r, i, t)))
        .when(!rows.length, el => el.child(div().p(10).text_color(t.dim)
          .child(this.pathQuery() ? (this.dirs.get(this.pathQuery().typed)?.error ?? (this.dirs.get(this.pathQuery().typed) ? "Nothing here matches" : "Listing…"))
            : this.filter.trim() ? "No docs match" : this.error ?? (!this.terminal ? "Search the docs here, or type a path" : this.items ? "This terminal hasn't printed any docs or pages yet" : "Reading the terminal…")))))
      .when(live.length > 0, el => el.child(v_flex().flex_none().pt(6).border_t(1).border_color(t.border).children(live)))
      .child(div().text_size(11).text_color(t.dim).child(this.opening ? `Opening ${basename(this.opening)}…`
        : "Enter opens a file / enters a folder · ⌘Enter opens a new tab · double-click a folder to open it"));
  }
}

