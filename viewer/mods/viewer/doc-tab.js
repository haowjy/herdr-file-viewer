import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, panes, spaces, props, shared, setShared, focused, settings } from "herdr";
import { basename, dirname, homeOf, join } from "./paths.js";
import { openDoc, serverOn, OPEN_HERE } from "./pages.js";
import { button, copyPath, crumbs } from "./ui.js";
import { Folder } from "./folder.js";
import { serveRow } from "./serving.js";
import Viewer, { openInViewer } from "./viewer.js";

const tabs = new Map();
const TAB_FILES = "viewer.tab-files";
const tabFiles = () => shared(TAB_FILES) ?? {};

// Pane props come from its launch. Keep a renamed launch file across remounts.
function rememberTabFile(pane, entry) {
  const files = { ...tabFiles() };
  const live = new Set(panes().map(p => p.pane));
  for (const key of Object.keys(files)) if (!live.has(key)) delete files[key];
  files[pane] = entry;
  setShared(TAB_FILES, files);
}

export function showingDocs(path, on = null) {
  const files = tabFiles();
  return panes().filter(({ mod, pane }) => {
    if (mod !== "viewer") return false;
    const doc = tabs.get(pane)?.doc;
    return doc ? doc.file === path && (doc.on ?? null) === on && !doc.visit?.edit?.removed
      : files[pane]?.file === path && (files[pane].on ?? null) === on;
  });
}

export function closeDormantDocs(path, on = null) {
  for (const { pane } of showingDocs(path, on)) if (!tabs.has(pane)) run("pane.close", { pane });
}

// The folder list: its starting width, how narrow a drag can make it, and the share of the
// pane above which it starts closed (the toggle overrides).
const SIDE = { width: 240, min: 160, share: 0.3 };
export default class DocTab {
  init(p, cx) {
    this.doc = new Viewer();
    this.doc.init({
      header: (visit, t, mark) => this.header(visit, t, mark),
      emptyText: () => this.folder.error ?? (this.empty ? "Empty file · choose a file from the folder list" :
        this.folder.entries ? "Choose a file from the folder list" : "Loading…"),
      link: (path, cx) => this.open(path, cx),
      interacted: () => this.bindPane(this.myPane()?.pane),
      localWatch: cx => this.folder?.watch?.pulse(cx),
      remoteVisible: () => this.showing(),
      remoteFolder: () => this.folder?.on && this.showSide() ? this.folder : null,
      renamed: (from, to) => {
        if (this.launch.file === from) {
          this.launch = { ...this.launch, file: to };
          if (this.pane) rememberTabFile(this.pane, this.launch);
        }
        this.retitle();
      },
    }, cx);
    this.back = [];
    this.sideWidth = SIDE.width;
    this.empty = Boolean(p.empty);
    const pane = props().pane;
    const viewers = pane ? [] : panes().filter(v => v.mod === "viewer");
    this.launch = { original: p.file ?? null, file: p.file ?? null, on: p.on ?? null };
    this.bindPane(pane ?? (viewers.length === 1 ? viewers[0].pane : null));
    this.lastNav = shared(OPEN_HERE)?.seq ?? null;
    this.folder = new Folder(p.on ?? null, {
      open: (path, cx) => this.open(path, cx),
      listed: (entries, cx) => {
        const readme = !this.empty && !this.doc.file && entries.find(x => !x.dir && /^readme\.(md|mdx|markdown)$/i.test(x.name));
        if (readme) this.show(join(this.folder.dir, readme.name), cx);
      },
    }, cx);
    if (p.file) this.show(this.launch.file, cx, { line: p.line });
    else {
      this.sidebar = true;
      if (p.dir) this.folder.browse(p.dir, cx);
      else cx.spawn(async cx => {
        const dir = await homeOf(this.folder.on).catch(() => null);
        if (this.folder.dir) return;
        if (dir) this.folder.browse(dir, cx);
        else { this.folder.error = `Can't find a folder on ${this.folder.on ?? "this computer"}`; cx.notify(); }
      });
    }
    cx.spawn(async cx => { await homeOf(this.folder.on).catch(() => {}); cx.notify(); });
  }

  bindPane(pane) {
    if (!pane || this.pane) return;
    this.pane = pane;
    tabs.set(pane, this);
    if (!this.launch.original) return;
    const entry = tabFiles()[pane];
    if (entry?.original === this.launch.original && entry.on === this.launch.on) this.launch = entry;
    else rememberTabFile(pane, this.launch);
  }

  close() {
    if (tabs.get(this.pane) === this) tabs.delete(this.pane);
    this.folder.close();
    return this.doc.close();
  }

  showing() {
    if (!this.pane) return false;
    const selected = focused();
    // A pane may be moved to another tab without recreating its mod copy.
    const me = this.myPane();
    if (!me || me.tab !== selected?.tab) return false;
    const active = spaces().find(s => s.id === selected.space)?.tabs.find(t => t.id === me.tab);
    return !active?.zoomed || me.zoomed;
  }

  show(path, cx, { on = this.folder.on, line, remember = false, retitle = remember } = {}) {
    const file = this.doc.file, machine = this.doc.on;
    this.doc.show(path, cx, { on, line, changed: cx => {
      if (remember && file && (file !== path || machine !== on)) this.back.push({ file, on: machine });
      this.empty = false;
      const switchMachine = this.folder.on !== on;
      this.folder.on = on;
      this.folder.cancelLookups();
      if (switchMachine || this.folder.dir !== dirname(path)) this.folder.browse(dirname(path), cx);
      if (switchMachine) cx.spawn(async cx => { await homeOf(on).catch(() => {}); cx.notify(); });
      if (retitle) this.retitle();
    } });
  }

  open(path, cx, { on = this.folder.on, line } = {}) {
    openInViewer(path, on, cx, cx => this.show(path, cx, { on, line, remember: true }));
  }

  myPane() {
    return panes().find(p => this.pane ? p.pane === this.pane : p.mod === "viewer" && p.focused);
  }

  shared() {
    const all = panes();
    const me = all.find(p => this.pane ? p.pane === this.pane : p.mod === "viewer" && p.focused);
    return me && all.some(p => p.tab === me.tab && p.pane !== me.pane) ? me : null;
  }

  toTab() {
    const me = this.shared();
    if (this.empty && !this.doc.file) // keep the blank doc blank; see viewer-new-menu's Doc… row
      run("tab.new", { name: "Empty file", space: spaces().find(s => s.active)?.id, mod: "viewer", props: { dir: this.folder.dir, on: this.folder.on, empty: true } });
    else openDoc(this.doc.file ?? this.folder.dir, this.folder.on, "tab", !this.doc.file); // always a Viewer tab, including a PDF's Open button
    if (me) run("pane.close", { pane: me.pane });
  }

  retitle() {
    const me = this.myPane();
    if (me && panes().filter(p => p.tab === me.tab).length === 1)
      run("tab.rename", { id: me.tab, name: basename(this.doc.file) });
  }

  // A file picked in the picker while this pane was focused: take its place, like a sidebar click.
  openHere(cx) {
    const nav = shared(OPEN_HERE);
    if (!nav || !this.pane || nav.seq === this.lastNav) return;
    this.lastNav = nav.seq;
    if (nav.pane !== this.pane) return;
    cx.timer.after(0, cx => {
      this.open(nav.path, cx, { on: nav.on ?? null, line: nav.line });
    });
  }

  header(visit, t, mark) {
    const file = visit?.file, at = file ?? this.folder.dir, on = this.folder.on;
    const go = (dir, cx) => { this.sidebar = true; this.folder.browse(dir, cx); };
    const leading = [button("viewer-side", { icon: "panel-left", tip: this.showSide() ? "Hide folder" : "Show folder" },
      cx => { this.sidebar = !this.showSide(); cx.notify(); }, t)];
    if (this.back.length) leading.push(button("viewer-back", {
      icon: "chevron-left", tip: `Back to ${basename(this.back.at(-1).file)}`,
    }, cx => this.doc.guardNav(cx => {
      const prev = this.back.pop();
      this.show(prev.file, cx, { on: prev.on, retitle: true });
    }, cx), t));
    const trailing = at ? [button("viewer-copy", { icon: "copy", tip: "Copy path" }, cx => copyPath(cx, at), t)] : [];
    if (this.shared()) trailing.push(button("viewer-to-tab", { icon: "move-to-tab", tip: "Move to new tab" }, () => this.toTab(), t));
    const title = h_flex().flex_initial().min_w(0).pl(4).gap(1).items_center().overflow_hidden()
      .when(Boolean(on), el => el.child(div().flex_none().pr(4).text_color(t.dim).child(`${on}:`)))
      .when(Boolean(at), el => el.children(crumbs(this.empty ? at : dirname(at), on, { key: "crumb", keep: 3, current: this.folder.dir, go }, t))
        .child(div().flex_none().text_color(t.dim).child("/")))
      .child(div().px(3).min_w(0).truncate().font_semibold().text_color(t.foreground)
        .child(mark + (file ? basename(at) : this.empty ? "Empty file" : at ? `${basename(at)}/` : "Doc")));
    return { leading, title, trailing };
  }

  // The list's right edge: drag to resize. Moves and the release are caught on the root, so
  // the drag keeps up when the pointer outruns the 5px handle.
  handle(t) {
    return div().id("viewer-side-edge").w(5).ml(-3).h_full().flex_none().cursor_col_resize()
      .hover(s => s.bg(t.accent)).when(Boolean(this.resizing), el => el.bg(t.accent))
      // Dragging is a choice to keep the list, so it stops following the 30% rule.
      .on_mouse_down("left", (e, cx) => {
        this.doc.focus.focus();
        this.bindPane(this.myPane()?.pane);
        cx.stop_propagation();
        this.sidebar = true;
        this.resizing = { x: e.position.x, w: this.sideWidth };
        cx.notify();
      });
  }

  showSide() { return (this.sidebar ?? (this.width > 0 && this.sideWidth <= this.width * SIDE.share)); }

  side(t) {
    // A remote folder with pages, or a machine already serving: the Serve/Stop row.
    const serving = Boolean(this.folder.on) && (Boolean(serverOn(this.folder.on)) || this.folder.hasPages);
    return this.folder.render(t, { width: this.sideWidth, height: this.height, file: this.doc.file, extra: serving ? serveRow(this.folder.on, t) : null });
  }

  render(cx) {
    this.openHere(cx);
    return this.doc.render(cx, (body, t) => h_flex().flex_1().min_h(0).items_start()
      .on_size_change((size, cx) => {
        if (!this.pane) {
          const me = this.myPane();
          if (me && panes().filter(p => p.tab === me.tab).length === 1) {
            const launch = this.launch.file;
            this.bindPane(me.pane);
            if (launch !== this.launch.file && this.doc.file === launch) this.show(this.launch.file, cx);
          }
        }
        const zoom = settings().zoom, width = size.width / zoom, height = size.height / zoom;
        if (this.width !== width || this.height !== height) { this.width = width; this.height = height; cx.notify(); }
      })
      .on_mouse_move((e, cx) => {
        if (!this.resizing) return;
        this.sideWidth = Math.round(Math.max(SIDE.min, Math.min((e.position.x - this.resizing.x) / settings().zoom + this.resizing.w, this.width - 320)));
        cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => { if (this.resizing) { this.resizing = null; cx.notify(); } })
      .on_hover((hovered, cx) => { if (!hovered && this.resizing) { this.resizing = null; cx.notify(); } })
      .when(this.height > 0 && this.showSide(), el => el.child(this.side(t)).child(this.handle(t)))
      .child(body));
  }
}
