import { div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { checking, focused, layout, notify, run, setShared, spaces, theme, settings } from "herdr";
import { basename, join, layoutNode, watchChildren } from "./paths.js";
import { createNote, noteEntries, noteFile, noteFilename, noteFolder, noteName, noteRows, searchNotes, prepareNoteFolder, renameNote, trashNote } from "./notes-storage.js";
import { button, copyPath, searchField } from "./ui.js";
import { openDoc } from "./pages.js";
import { closeDormantDocs, showingDocs } from "./doc-tab.js";
import { SavedFile } from "./edit-buffer.js";
import { openNoteMenu } from "./menu.js";
import { openAsTab, openAsTabButton } from "./move-to-tab.js";
import Viewer from "./viewer.js";

const HEADER = 32;
const EXPANDED_SIZE = "notes.expanded-size";

export default class Notes {
  init(p, cx) {
    this.cx = cx;
    this.collapsible = p.collapsible;
    this.renameInput = InputState.new();
    this.renameFocus = cx.focus_handle();
    this.renameInput.on("submit", (_e, cx) => this.submitRename(cx));
    this.doc = new Viewer();
    this.doc.init({
      header: (visit, t, mark) => this.header(visit, t, mark),
      emptyText: () => "",
      autosave: true, inset: 15, stackBanner: true,
      localWatch: cx => this.state?.watch?.pulse(cx),
      background: t => t.chrome,
      link: path => openDoc(path, null, "tab"),
      current: () => !this.collapsed && this.state?.id === focused()?.space,
      visible: () => !this.collapsed && this.state?.id === focused()?.space
        && !layoutNode(layout(), "notes")?.hidden && !layoutNode(layout(), "sidebar")?.hidden,
    }, cx);
    this.search = InputState.new({ placeholder: "Search notes" });
    this.scroll = VirtualListScrollHandle.new();
    this.search.on("change", (_e, cx) => {
      this.scroll.scroll_to_item(0);
      this.queueSearch(this.state, cx);
    });
    this.search.on("submit", (_e, cx) => {
      const state = this.state;
      if (!state?.entries || state.busy || state.listError) return;
      if (state.search?.pending && state.search.query === this.query().toLowerCase()) {
        state.search.submit = true;
        return;
      }
      this.submitSearch(state, cx);
    });
  }

  close() {
    this.state?.watch?.cancel();
    this.state?.search?.timer?.cancel();
    this.state = null;
    return this.doc.close();
  }

  syncSpace(cx) {
    if (checking()) return;
    const id = focused()?.space, space = spaces().find(s => s.id === id);
    if (this.state?.id !== space?.id) {
      this.state?.watch?.cancel();
      this.state?.search?.timer?.cancel();
      this.doc.leave();
      this.state = space ? { id, storageKey: `notes.last.${id}` } : null;
      this.search.set_value("");
    }
    if (!space) return;
    const old = this.state.space;
    if (!old || old.name !== space.name || old.folder !== space.folder || old.machine !== space.machine) this.state.space = space;
    if (!old) this.prepare(this.state, cx);
  }

  prepare(state, cx) {
    cx.spawn(async cx => {
      try {
        state.dir = await noteFolder(state.space);
        if (this.state !== state || this.collapsed) return;
        state.folderError = null;
        await this.restore(state, cx);
      } catch (e) { state.folderError = e.message ?? String(e); }
      cx.notify();
    });
  }

  prepareWrite(state) {
    const space = state.space;
    if (state.prepared !== space) {
      state.prepared = space;
      state.preparing = prepareNoteFolder(state.dir, space).catch(e => {
        if (state.prepared === space) state.prepared = null;
        throw e;
      });
    }
    return state.preparing;
  }

  async restore(state, cx) {
    const last = localStorage.getItem(state.storageKey);
    const entries = await noteEntries(state.dir);
    if (this.state !== state || this.doc.file || state.busy || this.collapsed) return;
    const file = entries.some(([file]) => file === last) ? last : entries[0]?.[0] ?? "notes.md";
    this.open(state, file, cx, { virtual: !entries.length });
  }

  open(state, file, cx, { focus = false, virtual = false } = {}) {
    if (this.state !== state || this.doc.file || this.collapsed) return;
    const path = join(state.dir, file);
    const pane = !virtual && showingDocs(path)[0];
    if (pane) {
      if (!state.watch) this.list(state, cx);
      if (focus) run("pane.focus", { pane: pane.pane });
      return;
    }
    state.inline = null;
    state.watch?.cancel(); state.watch = null;
    state.entries = null;
    state.search?.timer?.cancel(); state.search = null;
    this.filtered = null;
    state.listError = null;
    localStorage.setItem(state.storageKey, file);
    this.doc.show(path, cx, { focus, allowMissing: file === "notes.md", prepareWrite: () => this.prepareWrite(state) });
    cx.notify();
  }

  back(cx) {
    const state = this.state;
    const left = this.doc.guardNav(cx => this.showList(state, cx), cx);
    if (!left) cx.spawn(cx => this.doc.save(cx));
  }

  showList(state, cx) {
    state.inline = null;
    this.doc.clearFile();
    this.list(state, cx);
    this.search.focus();
    cx.notify();
  }

  list(state, cx) {
    if (this.collapsed) return;
    state.watch?.cancel();
    state.watch = watchChildren(state.dir, (paths, cx) => {
      if (paths.some(path => path === state.dir || noteFile(path.slice(state.dir.length + 1)))) this.refresh(state, cx);
    }, this.cx);
    cx.spawn(cx => this.refresh(state, cx));
  }

  async refresh(state, cx) {
    if (this.collapsed) return;
    const request = state.request = (state.request ?? 0) + 1;
    const current = () => this.state === state && !this.doc.file && !this.collapsed && state.request === request;
    try {
      const rows = await noteRows(state.dir);
      if (!current()) return;
      state.entries = rows;
      state.listError = null;
      this.queueSearch(state, cx);
    } catch (e) {
      if (!current()) return;
      state.listError = e.message ?? String(e);
      cx.notify();
    }
  }

  query() { return this.search.value().trim(); }

  queueSearch(state, cx) {
    if (!state?.entries || this.collapsed || this.doc.file) return;
    state.search?.timer?.cancel();
    const query = this.query().toLowerCase();
    const search = state.search = { query, pending: Boolean(query) };
    if (query) search.timer = cx.timer.after(75, async cx => {
      const current = () => this.state === state && !this.doc.file && !this.collapsed && state.search === search;
      if (!current()) return;
      try {
        search.body = await searchNotes(state.dir, query);
      } catch (e) { search.error = e.message ?? String(e); }
      if (!current()) return;
      search.pending = false;
      if (search.submit) this.submitSearch(state, cx);
      cx.notify();
    });
    cx.notify();
  }

  matches(state) {
    const query = this.query().toLowerCase(), entries = state?.entries;
    const body = state?.search?.query === query ? state.search.body : null;
    if (entries !== this.filtered?.entries || query !== this.filtered?.query || body !== this.filtered?.body)
      this.filtered = { entries, query, body, rows: (entries ?? []).filter(entry => entry.nameKey.includes(query) || body?.has(entry.file)) };
    return this.filtered.rows;
  }

  submitSearch(state, cx) {
    const first = this.matches(state)[0];
    if (first) this.open(state, first.file, cx, { focus: true });
    else if (!state.search?.error) {
      const file = noteFilename(this.query());
      if (file) this.create(state, file, cx);
    }
  }

  create(state, file, cx) {
    this.act(state, "Creating…", cx, async cx => {
      await this.prepareWrite(state);
      this.open(state, await createNote(state.dir, file), cx, { focus: true });
    });
  }

  act(state, label, cx, operation) {
    if (this.state !== state || state.busy) return;
    state.inline = null;
    state.busy = label;
    cx.notify();
    cx.spawn(async cx => {
      try { await operation(cx); }
      catch (e) { notify({ title: "Notes", body: e.message ?? String(e), level: "error" }); }
      finally { state.busy = null; cx.notify(); }
    });
  }

  async saveForAction(visit, cx) {
    if (!visit.edit.loaded) return false;
    visit.pendingNav = null;
    await this.doc.save(cx);
    return this.doc.visit === visit && !visit.edit.dirty && !visit.edit.saveError;
  }

  toTab(state, visit, cx) {
    this.act(state, "Saving…", cx, async cx => {
      if (!await this.saveForAction(visit, cx)) return;
      // The default blank note has no file until its first write.
      if (visit.edit.missing) {
        await this.prepareWrite(state);
        await createNote(state.dir, basename(visit.file));
      }
      if (this.doc.visit !== visit) return;
      const pane = showingDocs(visit.file)[0];
      if (pane) {
        this.showList(state, cx);
        run("pane.focus", { pane: pane.pane });
      } else openAsTab(this.doc, cx => this.showList(state, cx), cx);
    });
  }

  contextMenu(state, file, cx) {
    if (this.state !== state || state.busy) return;
    cx.stop_propagation();
    openNoteMenu(index => {
      this.menuAction = { state, file, index };
      // Props are serialized and overlay events cannot redraw the Notes slot.
      // Only the wake-up lives in shared state, never the note or action.
      setShared("viewer.notes-menu", Date.now());
    });
  }

  startRename(state, file, cx) {
    if (state.busy) return;
    const name = noteName(file);
    this.renameInput.set_value(name);
    this.renameInput.set_selected_range({ start: 0, end: name.length });
    state.inline = { file, kind: "rename", focus: true };
    cx.notify();
  }

  submitRename(cx) {
    const state = this.state, from = state?.inline?.file;
    if (state?.inline?.kind !== "rename") return;
    const to = noteFilename(this.renameInput.value());
    if (!to) {
      notify({ title: "Use a name without slashes or control characters.", level: "error" });
      return;
    }
    if (noteName(from) === noteName(to)) { state.inline = null; cx.notify(); return; }
    this.act(state, "Renaming…", cx, async cx => {
      const path = join(state.dir, from), next = join(state.dir, to);
      const visit = this.doc.file === path ? this.doc.visit : null;
      if (visit && !await this.saveForAction(visit, cx)) return;
      const virtual = Boolean(visit?.edit.missing);
      if (virtual) await this.prepareWrite(state);
      await SavedFile.rename(path, next, () => renameNote(path, next, virtual));
      closeDormantDocs(path);
      if (localStorage.getItem(state.storageKey) === from) localStorage.setItem(state.storageKey, to);
      if (this.state !== state) return;
      if (!this.doc.file) await this.refresh(state, cx);
    });
  }

  remove(state, file, cx) {
    this.act(state, "Moving to Trash…", cx, async cx => {
      const path = join(state.dir, file);
      await SavedFile.trash(path, () => trashNote(path));
      if (localStorage.getItem(state.storageKey) === file) localStorage.removeItem(state.storageKey);
      if (this.state !== state) return;
      if (this.doc.file === path) this.showList(state, cx);
      else if (!this.doc.file) await this.refresh(state, cx);
    });
  }

  inlineAction(state, t) {
    if (state.inline.kind === "rename") return this.nameField(state, t);
    const { file } = state.inline;
    return h_flex().min_w(0).gap(4)
      .child(div().flex_1().min_w(0).truncate().tooltip(noteName(file)).child("Trash note?"))
      .child(button("notes-trash", { label: "Trash", look: "strong" }, cx => this.remove(state, file, cx), t))
      .child(button("notes-keep", { label: "Cancel" }, cx => { state.inline = null; cx.notify(); }, t));
  }

  nameField(state, t) {
    const edit = state.inline;
    const cancel = cx => { if (state.inline === edit) { state.inline = null; cx.notify(); } };
    return h_flex().id("notes-rename").flex_1().min_w(0).h(23).px(4).items_center().rounded(4)
      .border_1().border_color(t.input).bg(t.background).track_focus(this.renameFocus)
      .on_size_change((_size, cx) => {
        if (state.inline !== edit || !edit.focus) return;
        edit.focus = false;
        this.renameInput.focus();
      })
      .on_mouse_down_out((_e, cx) => cancel(cx))
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); cancel(cx); } })
      .child(Input.new(this.renameInput).flex_1().min_w(0).h_full().text_size(12));
  }

  header(visit, t, mark) {
    const state = this.state, file = basename(visit.file), name = noteName(file);
    return {
      height: 32, gap: 4, textSize: 12.5,
      leading: [button("panel-back", { icon: "chevron-left", tip: "Back to Notes" }, cx => this.back(cx), t)],
      title: div().id("notes-title").min_w(0).flex_initial().truncate().font_medium().text_color(t.foreground)
          .cursor_pointer().tooltip(`Rename ${name}`)
          .on_click((_e, cx) => this.startRename(state, file, cx))
          .on_mouse_down("right", (_e, cx) => this.contextMenu(state, file, cx)).child(mark + name),
      trailing: [openAsTabButton(cx => this.toTab(state, visit, cx), t),
        button("notes-path", { icon: "copy", tip: "Copy path" }, cx => copyPath(cx, state.dir), t),
        ...(this.collapsible ? [this.collapseButton(t)] : [])],
    };
  }

  toggleCollapse() {
    const node = layoutNode(layout(), "notes");
    if (!node) return;
    if (node.size?.px === HEADER) {
      const size = JSON.parse(localStorage.getItem(EXPANDED_SIZE) ?? '{"weight":1}');
      run("layout.resize", { id: node.id, ...size });
    } else {
      localStorage.setItem(EXPANDED_SIZE, JSON.stringify(node.size ?? { weight: 1 }));
      run("layout.resize", { id: node.id, px: HEADER });
    }
  }

  collapseButton(t) {
    return button("notes-collapse", {
      icon: this.collapsed ? "chevron-right" : "chevron-down", tip: this.collapsed ? "Expand Notes" : "Collapse Notes",
    }, () => this.toggleCollapse(), t);
  }

  syncCollapse(cx) {
    if (!this.collapsible) return;
    const collapsed = layoutNode(layout(), "notes")?.size?.px === HEADER;
    if (collapsed === Boolean(this.collapsed)) return;
    this.collapsed = collapsed;
    const state = this.state;
    if (collapsed && state) {
      this.menuAction = null;
      state.request = (state.request ?? 0) + 1;
      state.watch?.cancel(); state.watch = null;
      state.search?.timer?.cancel(); state.search = null;
      state.inline = null;
    }
    cx.timer.after(0, cx => {
      if (this.collapsed !== collapsed) return;
      this.doc.suspend(collapsed);
      if (!collapsed && this.state === state && state && !this.doc.file) {
        if (state.dir && state.entries) this.list(state, cx);
        else this.prepare(state, cx);
      }
    });
  }

  render(cx) {
    this.syncCollapse(cx);
    // A hidden slot loses its elements; a resized slot keeps this mount marker.
    const mount = div().id("notes-mount").absolute().size(0).on_size_change((_size, cx) => {
      const state = this.state;
      if (!this.collapsed && state?.entries && !this.doc.file) cx.spawn(async cx => {
        try { await this.restore(state, cx); }
        catch (e) { state.folderError = e.message ?? String(e); cx.notify(); }
      });
    });
    const root = v_flex().relative().size_full().min_h(0).child(mount);
    if (this.collapsed) {
      const t = theme();
      return root.child(h_flex().h(HEADER).w_full().px(8).items_center().text_size(12).bg(t.chrome).text_color(t.foreground)
        .child(div().flex_1().font_medium().child("Notes"))
        .child(this.collapseButton(t)));
    }
    this.syncSpace(cx);
    const state = this.state;
    if (this.menuAction) {
      const { state: owner, file, index } = this.menuAction;
      this.menuAction = null;
      cx.timer.after(0, cx => {
        if (this.state !== owner) return;
        if (index === 0) this.startRename(owner, file, cx);
        else {
          owner.inline = { file, kind: "trash" };
          cx.notify();
        }
      });
    }
    return root
      .on_size_change(({ height }, cx) => {
        const px = height / settings().zoom;
        if (px !== this.height) { this.height = px; cx.notify(); }
      })
      .child(state?.busy ? div().size_full().p(12).bg(theme().chrome).text_color(theme().muted).child(state.busy)
        : this.doc.file ? this.doc.render(cx) : this.renderList())
      .when(this.doc.file && state?.inline, el => el.child(
        h_flex().absolute().left(36).right(8).top(4).h(24).bg(theme().chrome).child(this.inlineAction(state, theme()))));
  }

  renderList() {
    const t = theme(), state = this.state, rows = this.matches(state), query = this.query(), file = noteFilename(query);
    const header = h_flex().h(HEADER).flex_none().px(8).gap(6).items_center().text_size(12)
      .child(div().font_medium().child("Notes"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(state?.space?.name ?? ""));
    if (state?.dir) header
      .child(button("notes-new", { label: "+", tip: "New note" }, cx => this.create(state, null, cx), t))
      .child(button("notes-path", { icon: "copy", tip: "Copy path" }, cx => copyPath(cx, state.dir), t));
    if (this.collapsible) header.child(this.collapseButton(t));
    const message = value => div().px(8).py(6).text_size(12).text_color(t.muted).child(value);
    const root = v_flex().id("viewer-notes").h(this.height ?? HEADER).w_full().min_h(0).bg(t.chrome).text_color(t.foreground).child(header);
    if (state?.dir) root.child(h_flex().h(28).flex_none().mx(8).mb(6).child(searchField(this.search, t)));
    // Lazy rows cannot register independent handlers; show the chosen action above them.
    if (state?.inline) root.child(h_flex().flex_none().mx(8).mb(6).child(this.inlineAction(state, t)));
    const error = state?.listError ?? state?.folderError ?? state?.search?.error;
    if (error) root.child(message(error));
    if (state?.folderError && !state.dir)
      root.child(button("notes-retry", { label: "Retry", look: "raised" }, cx => this.prepare(state, cx), t));
    const row = (label, detail) => v_flex().px(8).py(5).rounded(5).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .child(div().truncate().text_size(12).font_medium().child(label))
      .when(Boolean(detail), el => el.child(div().truncate().text_size(11).text_color(t.dim).child(detail)));
    if (rows.length) {
      root.child(v_flex().relative().flex_1().min_h(0).px(4)
        .child(v_virtual_list("notes-list", rows.length, 40, i => rows[i].file,
          ({ start, end }) => rows.slice(start, end).map(({ name, detail }) => row(name, detail)))
          .flex_1().min_h(0).track_scroll(this.scroll)
          .on_item_click((file, cx) => this.open(state, file, cx, { focus: true }))
          .on_item_secondary_click((file, _e, cx) => this.contextMenu(state, file, cx)))
        .child(Scrollbar.vertical("notes-list").absolute().inset_0()));
    } else if (state?.entries && !error) {
      if (state.search?.pending) root.child(message("Searching…"));
      else if (file) root.child(row(`Create note ‘${noteName(file)}’`).id("notes-create").on_click((_e, cx) => this.create(state, file, cx)));
      else root.child(message(query ? "No matches. Use a name without slashes or control characters." : "No notes"));
    } else if (state && !state.entries && !error) root.child(message("Loading…"));
    return root;
  }
}
