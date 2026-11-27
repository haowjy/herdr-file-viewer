// The folder list beside a doc: one row with the folder controls and a box that filters or
// takes a path, then "..", then the folder's entries. The document header owns the path crumbs.
// It keeps itself current: a watch on this computer, `relist` from the owner's poll elsewhere.
// The owner decides what a chosen file does and draws it.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { shared, setShared } from "herdr";
import { basename, join, dirname, normalize, expand, list, watchChildren, where } from "./paths.js";
import { openDoc } from "./pages.js";
import { button, iconFor } from "./ui.js";

const MAX_ROWS = 500; // a folder's rows drawn, as in Herdr's Files panel
const SHOW_HIDDEN = "viewer.showHidden"; // shared: false hides dotfiles; unset (default) shows them
const hiddenVisible = () => shared(SHOW_HIDDEN) !== false;

export class Folder {
  /** open(path, cx): a file was chosen. listed(entries, cx): after each fresh listing. */
  constructor(on, { open, listed }) {
    this.on = on; this.open = open; this.listed = listed;
    this.dir = null; this.entries = null; this.error = null; this.watch = null;
    // Typing filters the list; a path (~/…, /…) and Enter moves the list there.
    this.find = InputState.new({ placeholder: "Filter, or go to ~/…" });
    this.find.on("change", (_e, cx) => cx.notify());
    this.find.on("submit", (_e, cx) => this.go(cx));
  }

  browse(dir, cx) {
    this.dir = dir; this.entries = null; this.error = null;
    if (this.find.value()) this.find.set_value("");
    this.watch?.cancel();
    this.watch = this.on ? null : watchChildren(dir, () => this.dir === dir, (_changed, cx) => this.relist(cx), cx);
    cx.spawn(cx => this.relist(cx));
  }

  async relist(cx) {
    const dir = this.dir;
    if (!dir) return; // no folder yet: an empty doc waiting on that machine's home
    try {
      const e = await list(dir, this.on);
      if (this.dir !== dir) return;
      this.error = null;
      if (JSON.stringify(e) === JSON.stringify(this.entries)) return;
      this.entries = e;
      this.listed(e, cx);
    } catch (e) { if (this.dir === dir) this.error = String(e.message ?? e); }
    cx.notify();
  }

  // Enter in the box: a path goes there; otherwise the one match opens.
  go(cx) {
    const q = this.find.value().trim();
    if (/^[~/]/.test(q)) {
      cx.spawn(async cx => { this.browse(normalize(await expand(q, this.on)), cx); cx.notify(); });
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
    const q = this.find.value().trim().toLowerCase(), all = this.entries ?? [];
    // A filter starting with "." reveals hidden entries, as Cmd-O's picker does.
    const visible = hiddenVisible() || q.startsWith(".") ? all : all.filter(e => !e.name.startsWith("."));
    return !q || /^[~/]/.test(q) ? visible : visible.filter(e => e.name.toLowerCase().includes(q));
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
    const entries = this.shown(), typed = this.find.value().trim();
    const go = (dir, cx) => { this.browse(dir, cx); cx.notify(); };
    const rows = entries.slice(0, MAX_ROWS).map(e => {
      const path = join(this.dir, e.name), kind = iconFor(e.name, e.dir);
      return this.row(`row-${e.name}`, kind, e.name, kind === "globe" ? "Open in browser" : e.name, path === file,
        cx => e.dir ? go(path, cx) : this.open(path, cx), t)
        .when(kind === "file", el => el.text_color(t.muted))
        .when(kind === "globe", el => el.child(svg("mods/viewer/icons/external-link.svg").size(12).flex_none().text_color(t.dim)));
    });
    const quiet = text => div().p(10).text_size(12).text_color(t.dim).child(text);
    const showHidden = hiddenVisible(); // the header holds the crumbs; this row holds the controls
    // The header names the open file's folder. If the list was browsed elsewhere, name this
    // folder too: one label, not a second path row.
    const wandered = Boolean(file && this.dir && this.dir !== dirname(file));
    const emptyNote = /^[~/]/.test(typed) ? "Enter goes to this folder"
      : !typed && (this.entries?.length ?? 0) > 0 && !showHidden ? "Only hidden files here"
      : "Nothing here matches";
    const openDir = button("viewer-open-dir", { icon: "folder-open", tip: "Open this folder in a new tab" }, () => openDoc(this.dir, this.on, "tab", true), t);
    const hidden = button("viewer-hidden", { icon: showHidden ? "eye" : "eye-off", look: showHidden ? "raised" : "quiet", tip: showHidden ? "Hide hidden files" : "Show hidden files" },
      cx => { setShared(SHOW_HIDDEN, !showHidden); cx.notify(); }, t);
    return v_flex().w(width).h_full().flex_none().min_h(0).border_r(1).border_color(t.border).bg(t.chrome)
      .child(v_flex().flex_none().mx(8).mt(6).mb(6).gap(4)
        .child(h_flex().h(28).items_center().gap(4)
          .child(openDir)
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
