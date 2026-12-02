// The folder list beside a doc: one row with the folder controls and a box that filters or
// takes a path, then "..", then the folder's entries. The document header owns the path crumbs.
// It keeps itself current: a watch on this computer, `relist` from the owner's poll elsewhere.
// The owner decides what a chosen file does and draws it.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { shared, setShared, openOverlay } from "herdr";
import { basename, join, dirname, normalize, expand, isFile, list, watchChildren, where } from "./paths.js";
import { button, iconFor } from "./ui.js";

const MAX_ROWS = 500; // a folder's rows drawn, as in Herdr's Files panel
const SHOW_HIDDEN = "viewer.showHidden"; // shared: false hides dotfiles; unset (default) shows them
const hiddenVisible = () => shared(SHOW_HIDDEN) !== false;
// An absolute, ~/, or (when there's a folder to resolve from) relative path.
const isPath = (q, dir) => /^[~/]/.test(q) || Boolean(dir && q.includes("/"));
// A pasted path often arrives quoted from a terminal or a message.
const query = v => {
  const raw = String(v ?? "").trim(), quoted = raw.match(/^(["'`])(.*)\1$/s);
  return quoted ? quoted[2] : raw;
};

export class Folder {
  /** open(path, cx): a file was chosen. listed(entries, cx): after each fresh listing. */
  constructor(on, { open, listed }) {
    this.on = on; this.open = open; this.listed = listed;
    this.dir = null; this.entries = null; this.error = null; this.watch = null; this.browseId = 0; this.goId = 0;
    // Typing filters the list; a path (~/…, /…) and Enter moves the list there.
    this.find = InputState.new({ placeholder: "Filter, or go to ~/…" });
    this.find.on("change", (_e, cx) => cx.notify());
    this.find.on("submit", (_e, cx) => this.go(cx));
  }

  // Drop a path lookup that hasn't finished: navigation (Cmd-O, a doc click) must not be undone.
  cancelLookups() { this.goId++; }

  browse(dir, cx) {
    this.browseId++;
    this.goId++;
    this.dir = dir; this.entries = null; this.error = null;
    if (this.find.value()) this.find.set_value("");
    this.watch?.cancel();
    this.watch = this.on ? null : watchChildren(dir, () => this.dir === dir, (_changed, cx) => this.relist(cx), cx);
    cx.spawn(cx => this.relist(cx));
  }

  async relist(cx) {
    const id = this.browseId;
    const dir = this.dir;
    if (!dir) return; // no folder yet: an empty doc waiting on that machine's home
    try {
      const e = await list(dir, this.on);
      if (this.browseId !== id || this.dir !== dir) return; // stale result from an earlier browse
      this.error = null;
      if (JSON.stringify(e) === JSON.stringify(this.entries)) return;
      this.entries = e;
      this.listed(e, cx);
    } catch (e) { if (this.browseId === id && this.dir === dir) this.error = String(e.message ?? e); }
    if (this.browseId === id) cx.notify();
  }

  // Enter in the box: a pasted path opens its file or lists its folder; otherwise the one match opens.
  go(cx) {
    const q = query(this.find.value());
    if (isPath(q, this.dir)) {
      const goId = ++this.goId, on = this.on, from = /^[~/]/.test(q) ? q : join(this.dir, q);
      cx.spawn(async cx => {
        const path = normalize(await expand(from, on));
        if (this.goId !== goId) return;
        const file = await isFile(path, on);
        if (this.goId !== goId) return;
        if (file) this.open(path, cx); else this.browse(path, cx);
        cx.notify();
      });
      return;
    }
    const hits = this.shown();
    if (hits.length !== 1) return;
    const path = join(this.dir, hits[0].name);
    if (hits[0].dir) this.browse(path, cx); else this.open(path, cx);
    cx.notify();
  }

  // The entries, filtered by the box (a path being typed filters nothing).
  shown() {
    const q = query(this.find.value()).toLowerCase(), all = this.entries ?? [];
    // A filter starting with "." reveals hidden entries, as Cmd-O's picker does.
    const visible = hiddenVisible() || q.startsWith(".") ? all : all.filter(e => !e.name.startsWith("."));
    return !q || isPath(q, this.dir) ? visible : visible.filter(e => e.name.toLowerCase().includes(q));
  }

  // Same menu the Files panel uses: open here / in a tab, or copy the path.
  context(path, dir, cx) {
    cx.stop_propagation();
    openOverlay({ kind: "popup", at: "pointer", width: 230, height: 3 * 30 + 8, mod: "viewer",
      props: { menu: { path, on: this.on, dir } } });
  }

  row(id, icon, name, tip, selected, action, t) {
    return h_flex().id(id).h(28).flex_none().px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(selected, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).tooltip(tip)
      .on_click((_e, cx) => action(cx))
      .child(svg(`mods/viewer/icons/${icon}.svg`).size(14).flex_none().text_color(icon === "globe" ? t.accent : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(name));
  }

  /** width: px. file: the open file, marked. extra: a row under the box (or null). */
  render(t, { width, file, extra }) {
    const entries = this.shown(), typed = query(this.find.value());
    const go = (dir, cx) => { this.browse(dir, cx); cx.notify(); };
    const rows = entries.slice(0, MAX_ROWS).map(e => {
      const path = join(this.dir, e.name), kind = iconFor(e.name, e.dir);
      return this.row(`row-${e.name}`, kind, e.name, kind === "globe" ? "Open in browser" : e.name, path === file,
        cx => e.dir ? go(path, cx) : this.open(path, cx), t)
        .on_mouse_down("right", (_e, cx) => this.context(path, e.dir, cx))
        .when(kind === "file", el => el.text_color(t.muted))
        .when(kind === "globe", el => el.child(svg("mods/viewer/icons/external-link.svg").size(12).flex_none().text_color(t.dim)));
    });
    const quiet = text => div().p(10).text_size(12).text_color(t.dim).child(text);
    const showHidden = hiddenVisible(); // the header holds the crumbs; this row holds the controls
    // The header names the open file's folder. If the list was browsed elsewhere, name this
    // folder too: one label, not a second path row.
    const wandered = Boolean(file && this.dir && this.dir !== dirname(file));
    const emptyNote = isPath(typed, this.dir) ? "Enter opens this file or folder"
      : !typed && (this.entries?.length ?? 0) > 0 && !showHidden ? "Only hidden files here"
      : "Nothing here matches";
    const hidden = button("viewer-hidden", { icon: showHidden ? "eye" : "eye-off", look: showHidden ? "raised" : "quiet", tip: showHidden ? "Hide hidden files" : "Show hidden files" },
      cx => { setShared(SHOW_HIDDEN, !showHidden); cx.notify(); }, t);
    return v_flex().w(width).h_full().flex_none().min_h(0).border_r(1).border_color(t.border).bg(t.chrome)
      .child(v_flex().flex_none().mx(8).mt(6).mb(6).gap(4)
        .child(h_flex().h(28).items_center().gap(4)
          .child(h_flex().flex_1().min_w(0).h_full().px(8).gap(6).items_center().rounded(7).border_1().border_color(t.input).bg(t.background)
            .child(svg("mods/viewer/icons/search.svg").size(13).flex_none().text_color(t.dim))
            .child(Input.new(this.find).flex_1().h_full().text_size(12)))
          .child(hidden))
        .when(wandered, el => el.child(div().truncate().text_size(11).text_color(t.dim).tooltip(where(this.dir, this.on)).child(basename(this.dir)))))
      .when(Boolean(extra), el => el.child(extra))
      .child(v_flex().id("viewer-list").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(8)
        .when(this.dir !== "/" && !typed, el => el.child(this.row("row-up", "corner-left-up", "..", "Up a folder", false, cx => go(dirname(this.dir), cx), t)))
        .children(rows)
        .when(entries.length > MAX_ROWS, el => el.child(quiet(`Showing ${MAX_ROWS} of ${entries.length}`)))
        .when(Boolean(this.entries) && !entries.length, el => el.child(quiet(emptyNote)))
        .when(!this.entries, el => el.child(quiet(this.error ?? "Loading…"))));
  }
}
