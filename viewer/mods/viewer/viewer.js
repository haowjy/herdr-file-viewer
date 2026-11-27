// A doc tab: one file drawn (document.js) beside its folder's list (folder.js), and the ways
// around: the header's crumbs, back, links between docs.
// props: { file: absolute path, on: machine or null }, or { dir, on }: a folder, its README
// shown if it has one.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, ScrollHandle } from "gpui-base";
import { readTextFile, theme, run, panes, spaces, shared, setShared } from "herdr";
import { DOC, PAGE, basename, dirname, normalize, homeOf, watchChildren, join } from "./paths.js";
import { openDoc, openPage, openUrl, serverOn } from "./pages.js";
import { button, copyPath, crumbs } from "./ui.js";
import { segments, drawDiagrams, code, renderParts, online, rememberOnline } from "./document.js";
import { Folder } from "./folder.js";
import { serveRow, pageBanner } from "./serving.js";

// The folder list: its starting width, how narrow a drag can make it, and the share of the
// pane above which it starts closed (the toggle overrides).
const SIDE = { width: 240, min: 160, share: 0.3 };
const SECTIONS = "viewer.sections"; // shared: file → the section last read, so a return finds the place

export default class Viewer extends View {
  init(p = {}, cx) {
    this.on = p.on ?? null; // null: this computer
    this.back = [];
    this.sidebar = null; // null: shown when the pane is wide enough; the toggle makes it the person's choice
    this.sideWidth = SIDE.width; // dragged by the list's right edge
    this.online = null; // may mermaid.ink draw this doc's diagrams: null until asked (see draw)
    this.scroll = ScrollHandle.new(); // the body's scroll area: GPUI can scroll to a part, not a pixel
    this.sizes = []; // each part's last height, to work out which section is on screen
    this.sections = shared(SECTIONS) ?? {}; // kept for other views and restarts
    this.section = 0; this.restoring = false;
    cx.timer.every(300, cx => this.remember(cx));
    this.folder = new Folder(this.on, {
      open: (path, cx) => this.open(path, cx),
      // A folder tab shows its README once there is one; an empty doc stays empty.
      listed: (entries, cx) => {
        const readme = !this.empty && !this.file && entries.find(x => !x.dir && /^readme\.(md|mdx|markdown)$/i.test(x.name));
        if (readme) this.show(join(this.folder.dir, readme.name), cx, false);
      },
    });
    cx.spawn(async cx => { await homeOf(this.on).catch(() => {}); cx.notify(); }); // for ~ in labels
    if (p.file) this.show(p.file, cx, false);
    else {
      this.sidebar = true; this.empty = Boolean(p.empty); // an empty doc: blank body, no README
      if (p.dir) this.folder.browse(p.dir, cx);
      else cx.spawn(async cx => { // no folder in the props: that machine's home (not this Mac's)
        const dir = await homeOf(this.on).catch(() => null);
        if (this.folder.dir) return;
        if (dir) this.folder.browse(dir, cx);
        else { this.folder.error = `Can't find a folder on ${this.on ?? "this Mac"}`; cx.notify(); }
      });
    }
    // Remote files can't be watched: poll the shown file and the list, cheaply.
    if (this.on) cx.timer.every(4000, cx => { if (this.file) this.reload(cx); cx.spawn(cx => this.folder.relist(cx)); });
  }

  show(file, cx, remember = true) {
    this.empty = false; // a file was chosen: this is a normal doc tab now
    if (this.file && this.parts) this.remember(cx); // save the place in the file we're leaving
    if (remember && this.file) this.back.push(this.file);
    this.file = file;
    this.section = this.sections[file] ?? 0;
    this.restoring = this.section > 0; // don't let the poll overwrite it before the scroll lands
    if (this.restoring) cx.timer.after(500, () => { this.restoring = false; });
    this.sizes = [];
    this.seen = undefined; // what the last read showed (text, or an error); undefined: unread
    this.parts = null; this.code?.release(); this.code = null; this.error = null;
    if (this.folder.dir !== dirname(file)) this.folder.browse(dirname(file), cx); // keep the list as it is
    this.reload(cx);
    this.watch?.cancel();
    this.watch = this.on ? null
      : watchChildren(dirname(file), () => this.file === file, (changed, cx) => { if (changed.some(c => c === file || c === dirname(file))) this.reload(cx); }, cx);
    if (remember) this.retitle();
  }

  // Which section is at the top of the body. Parts are Markdown sections and diagrams;
  // the scroll handle gives a pixel offset and the size handlers give each part's height.
  // Written to shared state only when it changes, so other views and restarts find it.
  remember(cx) {
    if (this.restoring || !this.file || !this.parts?.length || !this.sizes.length) return;
    const y = this.scroll.offset().y;
    let acc = 0, idx = 0;
    for (let i = 0; i < this.parts.length; i++) {
      const h = this.sizes[i] ?? 0;
      if (acc + h <= y + 8) { idx = i; acc += h; } else break;
    }
    if (idx === this.section) return;
    this.section = idx;
    this.sections = { ...this.sections, [this.file]: idx };
    setShared(SECTIONS, this.sections);
  }

  reload(cx) {
    const file = this.file;
    cx.spawn(async cx => {
      // Each read's outcome replaces the last one's, error or not, so a failed poll clears
      // once a read succeeds again.
      const shown = seen => {
        if (this.file !== file || seen === this.seen) return false;
        this.seen = seen; this.error = null; this.parts = null; this.code?.release(); this.code = null;
        return true;
      };
      try {
        const text = await readTextFile(file, { on: this.on });
        if (!shown(text)) return;
        if (text === null) { this.error = "This file is gone"; return cx.notify(); }
        if (text.includes("\0")) { this.error = "Not a text file"; return cx.notify(); }
        if (DOC.test(file)) {
          const parts = this.parts = segments(text);
          cx.notify();
          await this.draw(parts, cx);
        } else {
          this.code = code(file, text);
          cx.notify();
        }
      } catch (e) { const msg = `Can't read this file: ${e.message ?? e}`; if (shown(`\0${msg}`)) { this.error = msg; cx.notify(); } }
    });
  }

  // Diagrams, after the person answers whether mermaid.ink may draw them (`this.online`, kept
  // for this doc tab; "Always" is remembered for every doc).
  async draw(parts, cx) {
    await drawDiagrams(parts, this.online ?? online(), () => this.parts === parts, () => cx.notify());
  }

  // This doc's pane, when it shares its tab: the focused doc pane, since this is only asked on
  // a click inside it (a copy can't tell which pane is its own).
  shared() {
    const me = panes().find(p => p.mod === "viewer" && p.focused);
    return me && panes().some(p => p.tab === me.tab && p.pane !== me.pane) ? me : null;
  }

  toTab() {
    const me = this.shared();
    if (this.empty && !this.file) // keep the blank doc blank; see viewer-new-menu's Doc… row
      run("tab.new", { name: "Empty file", space: spaces().find(s => s.active)?.id, mod: "viewer", props: { dir: this.folder.dir, on: this.on, empty: true } });
    else openDoc(this.file ?? this.folder.dir, this.on, "tab", !this.file);
    if (me) run("pane.close", { pane: me.pane });
  }

  // After navigating, the tab is named after its file. Only when this doc is its tab's only
  // pane. A copy can't tell which pane is its own: navigating is a click, so it's the focused one.
  retitle() {
    const me = panes().find(p => p.mod === "viewer" && p.focused);
    if (me && panes().filter(p => p.tab === me.tab).length === 1) run("tab.rename", { id: me.tab, name: basename(this.file) });
  }

  open(path, cx) {
    if (PAGE.test(path)) cx.spawn(async cx => { if (!await openPage(path, this.on)) { this.show(path, cx); cx.notify(); } });
    else this.show(path, cx);
    cx.notify();
  }

  link(url, cx) {
    let target = url;
    try { target = decodeURIComponent(url); } catch { /* keep */ }
    if (/^(https?|mailto):/i.test(target)) return openUrl(target, this.on);
    target = target.replace(/^file:\/\//, "").split("#")[0];
    if (!target) return;
    this.open(target.startsWith("/") ? normalize(target) : normalize(`${dirname(this.file)}/${target}`), cx);
  }

  // One row: where the file is (a folder click moves the list there) and the file itself.
  header(t) {
    const at = this.file ?? this.folder.dir; // a folder tab before a file is chosen
    const go = (dir, cx) => { this.sidebar = true; this.folder.browse(dir, cx); }; // browsing needs the list
    return h_flex().h(36).flex_none().px(8).gap(2).items_center().border_b(1).border_color(t.border).text_size(13)
      .child(button("viewer-side", { icon: "panel-left", tip: this.showSide() ? "Hide folder" : "Show folder" }, cx => { this.sidebar = !this.showSide(); cx.notify(); }, t))
      .when(this.back.length > 0, el => el.child(button("viewer-back", { icon: "chevron-left", tip: `Back to ${basename(this.back.at(-1))}` }, cx => { this.show(this.back.pop(), cx, false); cx.notify(); }, t)))
      .child(h_flex().flex_1().min_w(0).pl(4).gap(1).items_center().overflow_hidden()
        .when(Boolean(this.on), el => el.child(div().flex_none().pr(4).text_color(t.dim).child(`${this.on}:`)))
        .children(crumbs(this.empty ? at : dirname(at), this.on, { key: "crumb", keep: 3, current: this.folder.dir, go }, t))
        .child(div().flex_none().text_color(t.dim).child("/"))
        .child(div().px(3).min_w(0).truncate().font_semibold().text_color(t.foreground)
          .child(this.file ? basename(at) : this.empty ? "Empty file" : `${basename(at)}/`)))
      .child(button("viewer-copy", { icon: "copy", tip: "Copy path" }, cx => copyPath(cx, at), t))
      .when(Boolean(this.shared()), el => el.child(button("viewer-to-tab", { icon: "move-to-tab", tip: "Move to new tab" }, () => this.toTab(), t)));
  }

  // The list's right edge: drag to resize. Moves and the release are caught on the root, so
  // the drag keeps up when the pointer outruns the 5px handle.
  handle(t) {
    return div().id("viewer-side-edge").w(5).ml(-3).h_full().flex_none().cursor_col_resize()
      .hover(s => s.bg(t.accent)).when(Boolean(this.resizing), el => el.bg(t.accent))
      // Dragging is a choice to keep the list, so it stops following the 30% rule.
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.sidebar = true; this.resizing = { x: e.position.x, w: this.sideWidth }; cx.notify(); });
  }

  showSide() { return this.sidebar ?? (this.width > 0 && this.sideWidth <= this.width * SIDE.share); }

  side(t) {
    // A remote folder with pages, or a machine already serving: the Serve/Stop row.
    const serving = Boolean(this.on) && (Boolean(serverOn(this.on)) || (this.folder.entries ?? []).some(e => PAGE.test(e.name)));
    return this.folder.render(t, { width: this.sideWidth, file: this.file, extra: serving ? serveRow(this.on, t) : null });
  }

  body(t) {
    const note = s => div().p(24).text_color(t.dim).child(s);
    if (this.error) return note(this.error);
    if (!this.file) {
      if (this.empty && !this.folder.error) return note("Empty file · choose a file from the folder list");
      return note(this.folder.entries ? "Choose a file from the folder list" : this.folder.error ?? "Loading…");
    }
    if (this.code) {
      const banner = PAGE.test(this.file) && this.on ? pageBanner(this.on, this.file, t) : null;
      return v_flex().size_full().min_h(0).when(Boolean(banner), el => el.child(banner)).child(Editor.new(this.code).flex_1().min_h(0));
    }
    if (!this.parts) return note("Loading…");
    return renderParts(this.parts, { link: (url, cx) => this.link(url, cx), title: `Diagram in ${basename(this.file)}`,
      choose: (yes, always, cx) => { if (always) rememberOnline(); this.online = yes; cx.spawn(cx => this.draw(this.parts, cx)); } }, t, this.scroll, this.sizes);
  }

  render() {
    const t = theme();
    if (this.parts && this.section > 0) this.scroll.scroll_to_item(this.section); // keep the saved section in view
    if (!this.file && !this.folder.dir) return div().id("viewer").size_full().p(24).bg(t.background).text_color(t.dim)
      .child(this.folder.error ?? (this.empty ? "Empty file" : "No file given to this doc tab"));
    return v_flex().id("viewer").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => { if (this.width !== size.width) { this.width = size.width; cx.notify(); } })
      .on_mouse_move((e, cx) => {
        if (!this.resizing) return;
        this.sideWidth = Math.round(Math.max(SIDE.min, Math.min(e.position.x - this.resizing.x + this.resizing.w, (this.width ?? 900) - 320)));
        cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => { if (this.resizing) { this.resizing = null; cx.notify(); } })
      .on_hover((hovered, cx) => { if (!hovered && this.resizing) { this.resizing = null; cx.notify(); } }) // released outside
      .child(this.header(t))
      .child(h_flex().flex_1().min_h(0).items_start().when(this.showSide(), el => el.child(this.side(t)).child(this.handle(t)))
        .child(v_flex().flex_1().min_w(0).h_full().child(this.body(t))));
  }
}
