// The open popup: docs, pages and localhost URLs the focused terminal printed, newest first.
// `query` (from the addons' Cmd-P picker) starts it with that text.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { focused, panes, spaces, hc, exec, theme, checking, closeOverlay, terminalRows, window, notify, readTextFile, appHome } from "herdr";
import { basename, dirname, join, normalize, expand, homeOf, where } from "./paths.js";
import { openAny, openDoc } from "./pages.js";
import { openHere } from "./doc-tab.js";
import { runningRows } from "./serving.js";
import { iconFor } from "./ui.js";
import { python } from "./python.js";
import { bindShortcuts, inputClipboard } from "./shortcuts.js";

const PATH = /(?:~|\.{0,2})?\/?[\w@.+~-]+(?:\/[\w@.+-]+)*\.(?:md|mdx|markdown|html?)(?![\w/])/gi;
const URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(?![:\w<])[^\s)"'<>\]]*/gi; // not "localhost:<port>"
const SCROLLBACK_ROWS = 3000;
// Folders the picker indexes besides the focused terminal's folder and the space folders on that
// machine, unless settings.json sets viewer.index.roots.
const DEFAULT_ROOTS = ["~/.meridian/git/*"];

// settings.json's viewer.index: { roots, skip }, lists of paths or globs. `settings()` carries
// only the app's own keys, so read the file. The machine being indexed expands `~` and globs.
async function indexSettings() {
  let index;
  try { index = JSON.parse(await readTextFile(`${appHome()}/settings.json`))?.viewer?.index; }
  catch { index = null; } // no file, or Herdr's settings.error already explains it
  const list = (key, fallback) => {
    const v = index?.[key];
    if (v === undefined) return fallback;
    if (Array.isArray(v) && v.every(x => typeof x === "string")) return v;
    notify({ title: "Viewer settings", body: `viewer.index.${key} in settings.json must be a list of paths`, level: "error" });
    return fallback;
  };
  return { roots: list("roots", DEFAULT_ROOTS), skip: list("skip", []) };
}

async function printedLines(terminal, cx) {
  const view = terminalRows(terminal, 0, 0);
  if (view) {
    const lines = [];
    let line = "";
    for (let from = Math.max(0, view.total - SCROLLBACK_ROWS); from < view.total; from += 128) {
      const chunk = terminalRows(terminal, from, Math.min(128, view.total - from));
      if (!chunk) return readTerminal(terminal);
      for (const { cells, wrapped } of chunk.rows) {
        // Empty grid padding isn't text. The API already omits wide-character spacers.
        let end = cells.length;
        while (end > 0 && !cells[end - 1].text) end--;
        const row = new Array(end);
        for (let i = 0; i < end; i++) row[i] = cells[i].text || " ";
        line += row.join("");
        if (!wrapped) { lines.push(line); line = ""; }
      }
      // Cell materialization runs on the UI thread; let the popup paint between chunks.
      if (from + 128 < view.total) await cx.sleep(1);
    }
    if (line) lines.push(line);
    return lines;
  }
  return readTerminal(terminal);
}

async function readTerminal(terminal) {
  const r = await hc(["read", terminal, "--lines", String(SCROLLBACK_ROWS), "--json"]);
  if (r.code !== 0) throw new Error("Couldn't read the terminal");
  return JSON.parse(r.stdout).text.split("\n");
}

// Keep newest occurrences first without sorting terminal scrollback in QuickJS.
async function candidates(lines, cx) {
  const seen = new Set();
  let budget = 16000; // apply the argv budget here, so QuickJS never holds unusable candidates
  const clean = line => line.trim().replace(/^[•●*>-]\s*/, "");
  const add = s => {
    if (seen.has(s) || seen.size >= 1000) return;
    budget -= s.length + 1;
    if (budget >= 0) seen.add(s);
  };
  // Soft wraps are already rejoined from `wrapped`, but agents' TUIs hard-wrap long paths
  // with real line breaks, so also try each line joined to the next few; joins that name
  // no file are dropped by the existence check.
  for (let i = lines.length - 1; i >= 0; i--) {
    const forms = [clean(lines[i])];
    for (let j = i + 1; j < Math.min(i + 4, lines.length) && /[\w./~-]$/.test(forms.at(-1)); j++) {
      const next = clean(lines[j]);
      if (!next) break;
      forms.push(forms.at(-1) + next.replace(/^\(/, ""));
    }
    // Only a join that continues a URL invents a path; a separate wrapped path on the same
    // line is still real and must be recovered.
    const joinsUrl = /^https?:/i.test(forms[0].split(/\s+/).at(-1) ?? "");
    for (let k = 0; k < forms.length; k++) {
      if ((k === 0 || !joinsUrl) && forms[k].includes(".")) for (const m of forms[k].matchAll(PATH)) add(m[0]);
    }
    for (const m of forms[0].matchAll(URL)) add(m[0].replace(/[.,;:]+$/, ""));
    if (seen.size >= 1000 || budget < 0) break;
    if (i % 150 === 0) await cx.sleep(0);
  }
  return seen;
}

async function pickerExec(on, action, ...args) {
  const r = await python("picker.py", [action, ...args], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Picker command failed");
  const page = JSON.parse(r.stdout);
  if (typeof page.partial !== "boolean" || !Array.isArray(page.rows)) throw new Error("Incomplete picker response");
  return page;
}

const targetRows = paths => paths.map(target => ({ target }));

// Names containing the typed prefix: those starting with it first, then folders, then by name.
// Hidden entries only when the prefix starts with a dot.
function browseRows({ rows, folder }, { folder: typed, prefix }) {
  const want = prefix.toLowerCase(), hidden = want.startsWith(".");
  return rows
    .map(([name, dir]) => ({ name, dir, key: name.toLowerCase() }))
    .filter(({ key }) => key.includes(want) && (hidden || !key.startsWith(".")))
    .sort((a, b) => Number(!a.key.startsWith(want)) - Number(!b.key.startsWith(want))
      || Number(b.dir) - Number(a.dir) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, 100)
    .map(({ name, dir }) => ({ target: join(folder, name), dir, typed: typed + name }));
}

export default class Picker {
  init(p = {}, cx) {
    this.overlay = p.overlay;
    // The focused terminal's machine and folder; without one (a doc pane focused), the space's.
    const f = focused(), terminal = f?.terminal, space = spaces().find(s => s.active);
    this.on = terminal ? (terminal.includes("/") ? terminal.split("/")[0] : null) : space?.machine ?? null;
    const cwd = (f?.pane && panes().find(p => p.pane === f.pane)?.cwd) || f?.cwd || space?.folder;
    // The pane under this popup, captured before the popup takes focus. A Viewer there can
    // navigate in place instead of opening another pane (Enter only; Cmd+Enter still opens new).
    const pane = f?.pane ?? panes().find(p => p.focused)?.pane;
    this.sourcePane = panes().find(p => p.pane === pane)?.mod === "viewer" ? pane : null;
    this.terminal = terminal;
    this.focus = cwd ?? ""; // the focused project wins ranking ties
    this.printed = terminal ? null : [];
    this.index = null; // null until a search builds it; an empty path means the build failed
    this.at = 0; this.filter = ""; this.results = []; this.queryId = 0;
    this.status = terminal ? "Reading the terminal…" : "Search project docs, or type a path";
    this.input = InputState.new({ placeholder: "Search docs, or type a path (~/…)" });
    if (p.query) this.input.set_value(p.query); // searched from start, like typing
    bindShortcuts(cx);
    this.input.on("change", (_e, cx) => this.refresh(cx));
    this.input.on("submit", (_e, cx) => this.choose(this.results[this.at], "enter", cx));
    this.input.focus();
    this.handle = cx.focus_handle();
    this.folders = [...new Set([cwd,
      ...spaces().filter(s => (s.machine ?? null) === this.on).map(s => s.folder)])].filter(Boolean);
    this.cwd = cwd;
  }

  start(cx) {
    const { terminal, cwd } = this;
    if (checking()) return;
    if (this.input.value()) this.refresh(cx);
    if (terminal) cx.spawn(async cx => {
      try {
        const matches = await candidates(await printedLines(terminal, cx), cx);
        const targets = new Set(), home = await homeOf(this.on).catch(() => null);
        let budget = 16_000; // at most 48 KiB of argv data, including terminators
        for (const s of matches) {
          const t = /^(https?:|\/)/i.test(s) ? s : s.startsWith("~")
            ? home && normalize(home + s.slice(1)) : cwd && normalize(`${cwd}/${s}`);
          if (!t || targets.has(t)) continue;
          budget -= t.length + 1;
          if (budget < 0 || targets.size === 1000) break;
          targets.add(t);
        }
        // Return positions rather than echoing paths through a second transport.
        const ordered = [...targets];
        const ok = await exec("sh", ["-c",
          'n=0; for p; do n=$((n+1)); if [ -f "$p" ]; then printf "%s\\n" "$n"; fi; done; printf "done\\n"',
          "doc", ...ordered], { on: this.on });
        if (ok.code !== 0 || !ok.stdout.endsWith("done\n")) throw new Error("Couldn't check terminal paths");
        const exists = new Set(ok.stdout.split("\n").map(Number));
        this.printed = ordered.filter((t, i) => !t.startsWith("/") || exists.has(i + 1));
      } catch {
        this.printed = [];
        this.terminalError = "Couldn't read the terminal's docs";
      }
      if (!this.closed && !this.pathQuery(this.filter)) this.refresh(cx);
    });
  }

  // The index costs a walk of every root on that machine: build it only for a search, not for
  // Enter on a terminal entry or a typed path. Later searches wait for this one build.
  buildIndex(cx) {
    if (this.building || checking()) return;
    this.building = true;
    cx.spawn(async cx => {
      try {
        const { roots, skip } = await indexSettings();
        const spec = JSON.stringify({ folders: this.folders, roots, skip });
        const { rows: [path, projectRoot], partial } = await pickerExec(this.on, "build", spec);
        if (!path) throw new Error("Missing index path");
        this.index = { path, partial, focus: projectRoot || this.focus };
      } catch {
        this.index = { path: "", partial: true, focus: this.focus };
      }
      if (this.closed) return; // closing may kill the build: don't start a search for it
      if (this.filter.trim() && !this.pathQuery(this.filter)) this.refresh(cx);
    });
  }

  // Keep the path verbatim: even a trailing space can be part of a folder name. `./` and `../`
  // are from the focused folder (see `absolute`).
  pathQuery(q) {
    if (q === "~") return { folder: "~/", prefix: "" };
    if (!/^(?:~|\.{1,2})?\//.test(q)) return null;
    const cut = q.lastIndexOf("/") + 1;
    return { folder: q.slice(0, cut), prefix: q.slice(cut) };
  }

  refresh(cx) {
    const id = ++this.queryId;
    this.filter = this.input.value();
    const pq = this.pathQuery(this.filter), query = this.filter.trim();
    this.results = []; this.at = 0;
    const index = this.index;
    const url = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d/i.test(query) ? `http://${query}` : query;
    if (/^https?:\/\/\S+$/i.test(url)) {
      // A pasted URL is its own row: Enter opens it in the browser, through a tunnel when it's localhost on a remote machine.
      this.results = targetRows([url]); this.status = "";
      cx.notify();
      return;
    }
    // A URL still being typed names no doc: wait for the rest instead of building the index.
    if (/^(?:https?:\/{0,2}|(?:localhost|127\.0\.0\.1|0\.0\.0\.0):)$/i.test(query)) {
      this.status = "Type the rest of the URL";
      cx.notify();
      return;
    }
    if (!query) {
      this.results = targetRows((this.printed ?? []).slice(0, 100));
      this.status = this.terminalError ?? (!this.printed ? "Reading the terminal…"
        : this.terminal ? "This terminal hasn't printed any docs or pages yet" : "Search project docs, or type a path");
    } else {
      this.status = pq ? "Listing…" : index ? "Matching…" : "Indexing projects…";
    }
    cx.notify();
    if (!query) return;
    if (!pq && !index) return this.buildIndex(cx);

    cx.spawn(async cx => {
      // Each search runs a process on that machine: once typing pauses (typed and programmatic changes).
      await cx.sleep(250);
      if (id !== this.queryId) return;
      let rows, status;
      try {
        if (pq) {
          const page = await this.browse(pq.folder, pq.prefix);
          if (id !== this.queryId) return;
          rows = browseRows(page, pq);
          status = page.partial ? "Folder results are partial" : rows.length ? "" : "Nothing here matches";
        } else {
          const page = await pickerExec(this.on, "search", index.path, query, index.focus, ...(this.printed ?? []));
          rows = targetRows(page.rows);
          status = index.partial || page.partial ? "Project search is partial"
            : !this.printed ? "Reading the terminal…"
            : this.terminalError ?? (rows.length ? "" : "No docs match");
        }
      } catch {
        rows = [];
        status = pq ? `Can't list ${pq.folder} on ${this.on ?? "this Mac"}`
          : `Search unavailable on ${this.on ?? "this Mac"}`;
      }
      if (id !== this.queryId) return;
      this.results = rows; this.status = status;
      cx.notify();
    });
  }

  // One listing per folder while the picker is open; typing filters it here. Only a folder
  // too big for one page goes back to that machine for each prefix, the empty one included.
  async browse(typed, prefix) {
    const folder = await this.absolute(typed);
    let listing = this.listing;
    if (listing?.folder !== folder) {
      listing = this.listing = { folder, page: pickerExec(this.on, "browse", folder) };
      listing.page.catch(() => { if (this.listing === listing) this.listing = null; });
    }
    const page = await listing.page;
    return { ...(page.partial ? await pickerExec(this.on, "browse", folder, prefix) : page), folder };
  }

  // `./` and `../` are from the focused folder, else the space's, else home (a space opened at
  // home has folder ""). Normalized, so one file has one path and one SavedFile.
  async absolute(path) {
    return normalize(await expand(path.startsWith(".") ? `${this.cwd || "~"}/${path}` : path, this.on));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.queryId++;
    closeOverlay(this.overlay);
  }

  // With no row highlighted, open the folder the typed path names, not its parent.
  openHere(cx) {
    const q = this.filter, id = this.queryId;
    if (!this.pathQuery(q)) return;
    cx.spawn(async cx => {
      try {
        const dir = await this.absolute(q);
        if ((await exec("test", ["-d", dir], { on: this.on })).code !== 0) throw new Error("Not a folder");
        if (id === this.queryId) this.choose({ target: dir, dir: true }, "cmd", cx);
      } catch {
        if (id === this.queryId) { this.status = `No folder ${q} on ${this.on ?? "this Mac"}`; cx.notify(); }
      }
    });
  }

  // Folder click selects; Enter/Tab descend; double-click or ⌘Enter opens a folder tab.
  choose(item, how, cx) {
    if (!item) return;
    const place = how === "cmd" ? "tab" : "split";
    if (item.dir && how === "cmd") { openDoc(item.target, this.on, "tab", true); this.close(); return; }
    if (item.dir || (how === "tab-key" && item.typed)) {
      this.input.set_value(item.typed + (item.dir ? "/" : ""));
      this.refresh(cx);
      return;
    }
    if (this.opening) return; // one open at a time: a second Enter would race the first
    this.opening = item.target; cx.notify();
    // Enter over a Viewer replaces its doc in place for any local file (md, html, pdf, image).
    // Cmd+Enter keeps opening a new tab; URLs always open in the browser.
    if (how === "enter" && this.sourcePane && !/^https?:/i.test(item.target)) {
      if (openHere(this.sourcePane, item.target, this.on)) {
        this.close();
        return;
      }
    }
    cx.spawn(async cx => { await openAny(item.target, this.on, cx, place); this.close(); });
  }

  row(item, i, t) {
    const url = /^https?:/i.test(item.target), kind = iconFor(item.target, item.dir);
    const name = url ? item.target.replace(/^https?:\/\//, "") : basename(item.target);
    const place = url ? (this.on ? `${this.on} · browser` : "browser") : where(dirname(item.target), this.on);
    return h_flex().id(`pick-${i}`).h(34).flex_none().px(10).gap(10).items_center().rounded(7).cursor_pointer()
      .when(i === this.at, el => el.bg(t.hover)).hover(s => s.bg(t.hover))
      .on_click((e, cx) => {
        if (this.results[i] !== item) return;
        if (!item.dir) return this.choose(item, "enter", cx);
        if (e.click_count > 1) this.choose(item, "cmd", cx); // double-click opens
        else { this.at = i; cx.notify(); } // click selects; Enter descends
      })
      .child(svg(`mods/viewer/icons/${kind}.svg`).size(15).flex_none().text_color(kind === "globe" ? t.accent : t.muted))
      .child(div().flex_none().text_color(kind === "file" ? t.muted : t.foreground).child(item.dir ? name + "/" : name))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(item.typed ? "" : place));
  }

  render() {
    const t = theme(), rows = this.results, live = this.filter.trim() ? [] : runningRows(t);
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    return v_flex().id("viewer-pick").track_focus(this.handle).size_full().min_h(0).p(14).gap(10).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        const rows = this.results;
        if (e.key === "escape") this.close();
        else if (e.key === "down") this.at = Math.min(this.at + 1, Math.max(0, rows.length - 1));
        else if (e.key === "up") this.at = Math.max(this.at - 1, 0);
        else if (e.key === "tab") this.choose(rows[this.at], "tab-key", cx);
        else if (e.key === "enter" && (e.modifiers.platform || e.modifiers.control)) {
          const item = rows[this.at];
          if (item) this.choose(item, "cmd", cx); else this.openHere(cx);
        }
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(inputClipboard(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/viewer/icons/search.svg").size(15).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full()), this.input))
      .child(v_flex().id("viewer-pick-list").h(Math.min(380 - live.length * 34, Math.max(1, rows.length) * 34 + 4)).flex_none().overflow_y_scrollbar().children(rows.map((r, i) => this.row(r, i, t)))
        .when(!rows.length, el => el.child(div().p(10).text_color(t.dim)
          .child(this.status))))
      .when(live.length > 0, el => el.child(v_flex().flex_none().pt(6).border_t(1).border_color(t.border).children(live)))
      .child(div().text_size(11).text_color(t.dim).child(this.opening ? `Opening ${basename(this.opening)}…`
        : rows.length && this.filter.trim() && this.status ? this.status
        : `Search project docs · Enter opens a file / enters a folder · ${window()?.platform === "macos" ? "⌘Enter" : "Ctrl+Enter"} opens a new tab · double-click a folder to open it`));
  }
}
