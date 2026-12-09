// The folder list beside a doc: one row with the folder controls and a box that filters or
// takes a path, then "..", then the folder's entries. The document header owns the path crumbs.
// It keeps itself current: a watch on this computer; elsewhere `revalidate` when the owner
// checks its remote stamps (the person coming back, a Preview click, Reload).
// The owner decides what a chosen file does and draws it.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { shared, setShared } from "herdr";
import { PAGE, basename, join, dirname, normalize, expand, isFile, list, watchChildren, where } from "./paths.js";
import { button, iconFor, searchField } from "./ui.js";
import { pasteInto, pasteKey } from "./clipboard.js";
import { openFileMenu } from "./menu.js";

const MAX_ROWS = 500; // a folder's rows drawn, as in Herdr's Files panel
const SHOW_HIDDEN = "viewer.showHidden"; // shared: false hides dotfiles; unset (default) shows them
const hiddenVisible = () => shared(SHOW_HIDDEN) !== false;
// An absolute, ~/, or (when there's a folder to resolve from) relative path.
const isPath = (q, dir) => /^[~/]/.test(q) || Boolean(dir && q.includes("/"));
const query = v => String(v ?? "").trim();

export class Folder {
  /** open(path, cx): a file was chosen. listed(entries, cx): after each fresh listing.
   *  inbox: the owner's Inbox, where a watch hands its relists. */
  constructor(on, { open, listed, inbox }, cx) {
    this.on = on; this.open = open; this.listed = listed; this.inbox = inbox;
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.dir = null; this.entries = null; this.error = null; this.watch = null; this.browseId = 0; this.goId = 0;
    // Typing filters the list; a path (~/…, /…) and Enter moves the list there.
    this.find = InputState.new({ placeholder: "Filter, or go to ~/…" });
    this.find.on("change", (_e, cx) => cx.notify());
    this.find.on("submit", (_e, cx) => this.go(cx));
  }

  // Drop a path lookup that hasn't finished: navigation (the picker, a doc click) must not be undone.
  cancelLookups() { this.goId++; }

  close() {
    this.browseId++;
    this.goId++;
    this.watch?.cancel();
  }

  browse(dir, cx) {
    this.browseId++;
    this.goId++;
    this.dir = dir; this.stamp = undefined; this.scroll.scroll_to_item(0); this.entries = null; this.hasPages = false; this.error = null; this.selected = null; this.reveal = false;
    if (this.find.value()) this.find.set_value("");
    this.watch?.cancel();
    this.watch = this.on ? null : watchChildren(dir, (_changed, listOnce) => {
      // Start the shared listing here, in the watch's task: a view that starts it and closes
      // would leave the other views waiting on it. If the watch's own view closes first,
      // another view takes the watch over and every view relists.
      const listing = listOnce();
      this.inbox.post("relist", cx => this.relist(cx, listing));
    }, this.inbox);
    cx.spawn(cx => this.relist(cx));
  }

  revalidate(stamp, cx) {
    if (this.stamp === stamp && !(stamp && this.error)) return;
    this.stamp = stamp;
    this.relist(cx);
  }

  async relist(cx, listing) {
    const id = this.browseId, request = this.listRequest = (this.listRequest ?? 0) + 1;
    const current = () => this.browseId === id && this.listRequest === request;
    const dir = this.dir;
    if (!dir) return; // no folder yet: an empty doc waiting on that machine's home
    try {
      const e = await (listing ?? list(dir, this.on));
      if (!current()) return;
      const recovered = Boolean(this.error);
      this.error = null;
      if (this.entries?.length === e.length && e.every(({ name, dir }, i) => name === this.entries[i].name && dir === this.entries[i].dir)) {
        if (recovered) cx.notify();
        return;
      }
      this.entries = e;
      this.hasPages = e.some(({ name }) => PAGE.test(name));
      this.listed(e, cx);
    } catch (e) {
      if (!current()) return;
      const error = String(e.message ?? e);
      if (this.error === error) return;
      this.error = error;
    }
    if (current()) cx.notify();
  }

  paste(e, cx) {
    if (!pasteKey(e)) return;
    cx.stop_propagation();
    const visit = this.browseId, dir = this.dir, on = this.on;
    cx.spawn(async cx => {
      const names = await pasteInto(dir, on, true);
      if (!names.length || this.browseId !== visit) return;
      this.selected = names[names.length - 1];
      this.reveal = true;
      if (this.find.value()) this.find.set_value("");
      await this.relist(cx);
      cx.notify();
    });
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
    const { hits } = this.rows();
    if (hits.length !== 1) return;
    const path = join(this.dir, hits[0].name);
    if (hits[0].dir) this.browse(path, cx); else this.open(path, cx);
    cx.notify();
  }

  // Keep the filtered entries and row keys until either the listing or filter changes.
  rows() {
    const typed = query(this.find.value()), q = typed.toLowerCase(), entries = this.entries;
    const selected = this.selected, hidden = hiddenVisible();
    const old = this.filtered;
    if (old?.entries === entries && old.typed === typed && old.selected === selected && old.hidden === hidden && old.dir === this.dir) return old;
    const hits = (entries ?? []).filter(e =>
      (hidden || q.startsWith(".") || !e.name.startsWith(".") || e.name === selected) &&
      (!q || isPath(q, this.dir) || e.name.toLowerCase().includes(q)));
    const rows = hits.slice(0, MAX_ROWS);
    if (selected && !rows.some(e => e.name === selected)) {
      const entry = hits.find(e => e.name === selected);
      if (entry) rows[MAX_ROWS - 1] = entry;
    }
    // A real child cannot have this name.
    if (this.dir && this.dir !== "/" && !typed) rows.unshift({ name: "..", dir: true });
    return this.filtered = { entries, typed, hidden, selected, dir: this.dir, hits, rows, byName: new Map(rows.map(e => [e.name, e])) };
  }

  // Same menu the Files panel uses: copy the path, open here or in a tab, download.
  context(path, dir, cx) {
    cx.stop_propagation();
    openFileMenu(path, this.on, dir);
  }

  row({ name, dir }, file, t) {
    const up = name === "..", kind = up ? "corner-left-up" : iconFor(name, dir);
    const picked = !up && (this.selected ? name === this.selected : join(this.dir, name) === file);
    return h_flex().h(28).flex_none().px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(picked, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(up ? "Up a folder" : kind === "globe" ? "Open in browser" : name)
      .child(svg(`mods/viewer/icons/${kind}.svg`).size(14).flex_none().text_color(kind === "globe" ? t.accent : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(name))
      .when(kind === "file", el => el.text_color(t.muted))
      .when(kind === "globe", el => el.child(svg("mods/viewer/icons/external-link.svg").size(12).flex_none().text_color(t.dim)));
  }

  /** width: px. file: the open file, marked. extra: a row under the box (or null). */
  render(t, { width, height, file, extra }) {
    const { rows, byName, hits, typed, hidden: showHidden, dir } = this.rows();
    if (this.reveal) {
      const chosen = rows.findIndex(e => e.name === this.selected);
      if (chosen >= 0) {
        this.scroll.scroll_to_item(chosen, "center");
        this.reveal = false;
      }
    }
    const quiet = text => div().p(10).text_size(12).text_color(t.dim).child(text);
    // The header names the open file's folder. If the list was browsed elsewhere, name this
    // folder too: one label, not a second path row.
    const wandered = Boolean(file && this.dir && this.dir !== dirname(file));
    const emptyNote = isPath(typed, this.dir) ? "Enter opens this file or folder"
      : !typed && (this.entries?.length ?? 0) > 0 && !showHidden ? "Only hidden files here"
      : "Nothing here matches";
    const hidden = button("viewer-hidden", { icon: showHidden ? "eye" : "eye-off", look: showHidden ? "raised" : "quiet", tip: showHidden ? "Hide hidden files" : "Show hidden files" },
      cx => { setShared(SHOW_HIDDEN, !showHidden); cx.notify(); }, t);
    return v_flex().w(width).h(height).flex_none().min_h(0).border_r(1).border_color(t.border).bg(t.chrome)
      .child(v_flex().flex_none().mx(8).mt(6).mb(6).gap(4)
        .child(h_flex().h(28).items_center().gap(4)
          .child(searchField(this.find, t))
          .child(hidden))
        .when(wandered, el => el.child(div().truncate().text_size(11).text_color(t.dim).tooltip(where(this.dir, this.on)).child(basename(this.dir)))))
      .when(Boolean(extra), el => el.child(extra))
      .when(rows.length > 0, el => el.child(v_flex().relative().flex_1().min_h(0).px(4)
        .track_focus(this.focus).on_mouse_down("left", () => this.focus.focus())
        .on_key_down((e, cx) => this.paste(e, cx))
        .child(v_virtual_list("viewer-list", rows.length, 28, i => rows[i].name,
          ({ start, end }) => rows.slice(start, end).map(e => this.row(e, file, t)))
          .flex_1().min_h(0).track_scroll(this.scroll)
          .on_item_click((name, cx) => {
            const e = byName.get(name);
            if (!e || this.dir !== dir) return;
            this.selected = null;
            const path = name === ".." ? dirname(dir) : join(dir, name);
            if (e.dir) { this.browse(path, cx); cx.notify(); } else this.open(path, cx);
          })
          .on_item_secondary_click((name, _e, cx) => {
            const e = byName.get(name);
            if (e && name !== ".." && this.dir === dir) this.context(join(dir, name), e.dir, cx);
          }))
        .child(Scrollbar.vertical("viewer-list").absolute().inset_0())))
      .when(hits.length > MAX_ROWS, el => el.child(quiet(`Showing ${MAX_ROWS} of ${hits.length}`)))
      .when(Boolean(this.entries) && !hits.length, el => el.child(quiet(emptyNote)))
      .when(!this.entries, el => el.child(quiet(this.error ?? "Loading…")));
  }
}
