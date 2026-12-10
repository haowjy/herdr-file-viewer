import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { checking, closeOverlay, focused, layout, notify, run, shared, setShared, spaces, theme, settings } from "herdr";
import { basename, join, layoutNode, watchChildren } from "./paths.js";
import { createNote, listRows, noteFile, noteFilename, noteFolder, noteName, noteRows, searchNotes, prepareNoteFolder, renameNote, trashNote } from "./notes-storage.js";
import { button, copyPath, searchField, Inbox, openAsTabButton } from "./ui.js";
import { openDoc } from "./pages.js";
import { closeDormantDocs, showingDocs } from "./doc-tab.js";
import { SavedFile } from "./edit-buffer.js";
import { openNoteMenu } from "./menu.js";
import { openPopout, popoutButton, popoutButtons, popoutEscape, popoutFrame, popoutSize, POPOUT_HEADER } from "./popout.js";
import { bindShortcuts, inputClipboard } from "./shortcuts.js";
import Viewer from "./viewer.js";

const HEADER = 32;
// The open Notes window's overlay id, for viewer-tabs' toggle. Every mod runs in one VM, so a
// global reaches it without writing shared.json and redrawing every mod; a restart clears it
// along with the window.
const NOTES_POPOUT = Symbol.for("viewer.notes-popout");
const NOTES_LAST = "viewer.notes-last";
const EXPANDED_SIZE = "notes.expanded-size";

// Notes for a space live on its machine (`on`), one folder per space.
const focusedSpace = () => spaces().find(s => s.id === focused()?.space) ?? null;

// Herdr scopes localStorage per (mod, props), so sidebar and popout copies can't share it.
// Keep last-opened notes in shared state, pruned to live spaces.
const lastNotes = () => shared(NOTES_LAST) ?? {};
const lastNoteFor = id => lastNotes()[id] ?? null;
function setLastNote(spaceId, file) {
  const prev = lastNotes();
  if ((prev[spaceId] ?? null) === (file ?? null)) return;
  const live = new Set(spaces().map(s => s.id));
  const map = {};
  for (const [id, name] of Object.entries(prev)) if (live.has(id)) map[id] = name;
  if (file) map[spaceId] = file; else delete map[spaceId];
  setShared(NOTES_LAST, map);
}

const openNotesPopout = (props = {}) =>
  openPopout({ key: "viewer-notes", props: { notes: true, ...props } });

class NotesList {
  initList(cx) {
    this.inbox = new Inbox();
    bindShortcuts(cx);
    this.renameInput = InputState.new();
    this.renameFocus = cx.focus_handle();
    this.renameInput.on("submit", (_e, cx) => this.submitRename(cx));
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

  closeList() {
    this.state?.watch?.cancel();
    this.state?.search?.timer?.cancel();
    this.state = null;
  }

  listActive() { return true; }

  syncSpace(cx) {
    if (checking()) return;
    const space = focusedSpace();
    if (this.state?.id !== space?.id) {
      this.state?.watch?.cancel();
      this.state?.search?.timer?.cancel();
      this.onSpaceLeave?.();
      this.state = space ? { id: space.id, on: space.machine ?? null } : null;
      this.search.set_value("");
    }
    if (!space) return;
    const old = this.state.space;
    if (!old || old.name !== space.name || old.folder !== space.folder) this.state.space = space;
    if (!old) this.prepare(this.state, cx);
  }

  prepare(state, cx) {
    cx.spawn(async cx => {
      try {
        // The folder and the first listing in one call: see catalogMode.
        const { dir, rows } = await noteFolder(state.space, this.catalogMode());
        state.dir = dir;
        if (this.state !== state || !this.listActive()) return;
        state.folderError = null;
        await this.onReady(state, cx, rows);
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

  // Local notebooks follow a folder watch. Another machine's list refreshes on
  // open, after changes made here, and with the refresh button.
  // rows: a fresh "list" catalog, when the caller already has one.
  list(state, cx, rows) {
    if (!this.listActive()) return;
    state.watch?.cancel();
    state.watch = state.on ? null : watchChildren(state.dir, paths => {
      if (paths.some(path => path === state.dir || noteFile(path.slice(state.dir.length + 1))))
        this.inbox.post("refresh", cx => this.refresh(state, cx));
    }, this.inbox);
    if (!rows) { cx.spawn(cx => this.refresh(state, cx)); return; }
    state.request = (state.request ?? 0) + 1;
    state.entries = listRows(rows);
    state.listError = null;
    this.queueSearch(state, cx);
  }

  async refresh(state, cx) {
    if (!this.listActive()) return;
    const request = state.request = (state.request ?? 0) + 1;
    const current = () => this.state === state && this.listActive() && state.request === request;
    try {
      const rows = await noteRows(state.dir, state.on);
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
    if (!state?.entries || !this.listActive()) return;
    state.search?.timer?.cancel();
    const query = this.query().toLowerCase();
    const search = state.search = { query, pending: Boolean(query) };
    // Body search reads every note on that machine: once typing pauses, not per keystroke.
    if (query) search.timer = cx.timer.after(300, async cx => {
      const current = () => this.state === state && this.listActive() && state.search === search;
      if (!current()) return;
      try {
        search.body = await searchNotes(state.dir, query, state.on);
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
      const created = await createNote(state.dir, file, state.on);
      await this.afterCreate(state, created, cx);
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

  openNoteAsTab(state, file) {
    const path = join(state.dir, file);
    const pane = showingDocs(path, state.on)[0];
    if (pane) run("pane.focus", { pane: pane.pane });
    else openDoc(path, state.on, "tab");
  }

  copyDir(cx) {
    const space = focusedSpace();
    if (!space) return;
    if (this.state?.id === space.id && this.state.dir) { copyPath(cx, this.state.dir); return; }
    cx.spawn(async cx => {
      try { copyPath(cx, (await noteFolder(space)).dir); }
      catch (e) { notify({ title: "Notes", body: e.message ?? String(e), level: "error" }); }
    });
  }

  contextMenu(state, file, cx) {
    if (this.state !== state || state.busy) return;
    cx.stop_propagation();
    // The menu is another view: its click hands the action back through this view's inbox.
    openNoteMenu(join(state.dir, file), action => this.inbox.post("menu", cx => {
      if (this.state !== state || this.collapsed) return;
      if (action === "tab") this.openNoteAsTab(state, file, cx);
      else if (action === "rename") this.startRename(state, file, cx);
      else {
        state.inline = { file, kind: "trash" };
        cx.notify();
      }
    }));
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
      const visit = this.activeVisit?.(path) ?? null;
      if (visit && !await this.saveForAction(visit, cx)) return;
      const virtual = Boolean(visit?.edit.missing);
      if (virtual) await this.prepareWrite(state);
      await SavedFile.rename(path, next, () => renameNote(path, next, virtual, state.on), state.on);
      closeDormantDocs(path, state.on);
      if (lastNoteFor(state.id) === from) setLastNote(state.id, to);
      if (this.state !== state) return;
      if (this.listActive()) await this.refresh(state, cx);
    });
  }

  remove(state, file, cx) {
    this.act(state, state.on ? "Deleting…" : "Moving to Trash…", cx, async cx => {
      const path = join(state.dir, file);
      await SavedFile.trash(path, () => trashNote(path, state.on), state.on);
      if (lastNoteFor(state.id) === file) setLastNote(state.id, null);
      if (this.state !== state) return;
      if (this.onTrashed?.(state, path, cx)) return;
      if (this.listActive()) await this.refresh(state, cx);
    });
  }

  inlineAction(state, t) {
    if (state.inline.kind === "rename") return this.nameField(state, t);
    const { file } = state.inline;
    return h_flex().min_w(0).gap(4)
      .child(div().flex_1().min_w(0).truncate().tooltip(noteName(file)).child(state.on ? "Delete note for good?" : "Trash note?"))
      .child(button("notes-trash", { label: state.on ? "Delete" : "Trash", look: "strong" }, cx => this.remove(state, file, cx), t))
      .child(button("notes-keep", { label: "Cancel" }, cx => { state.inline = null; cx.notify(); }, t));
  }

  nameField(state, t) {
    const edit = state.inline;
    const cancel = cx => { if (state.inline === edit) { state.inline = null; cx.notify(); } };
    return inputClipboard(h_flex().id("notes-rename").flex_1().min_w(0).h(23).px(4).items_center().rounded(4)
      .border_1().border_color(t.input).bg(t.background).track_focus(this.renameFocus)
      .on_size_change((_size, cx) => {
        if (state.inline !== edit || !edit.focus) return;
        edit.focus = false;
        this.renameInput.focus();
      })
      .on_mouse_down_out((_e, cx) => cancel(cx))
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); cancel(cx); } })
      .child(Input.new(this.renameInput).flex_1().min_w(0).h_full().text_size(12)), this.renameInput);
  }

  listHeader(t, state, { height, px, textSize, bordered = false, trailing, onToggle = null }) {
    const header = h_flex().h(height).flex_none().px(px).gap(4).items_center().text_size(textSize)
      .when(bordered, el => el.border_b(1).border_color(t.border))
      .when(Boolean(onToggle), el => el.id("notes-header").cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => onToggle()))
      .child(div().font_medium().child("Notes"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(state?.space ? state.space.name + (state.on ? ` · ${state.on}` : "") : ""));
    if (state?.dir && state.on) header
      .child(button("notes-refresh", { icon: "refresh-cw", tip: `Refresh notes from ${state.on}` }, cx => cx.spawn(cx => this.refresh(state, cx)), t));
    if (state?.dir) header
      .child(button("notes-new", { label: "+", tip: "New note" }, cx => this.create(state, null, cx), t))
      .child(button("notes-path", { icon: "copy", tip: "Copy Notes folder path" }, cx => this.copyDir(cx), t));
    return header.children(trailing);
  }

  renderListView(header, { bg, popout = false }) {
    const t = theme(), state = this.state, rows = this.matches(state), query = this.query(), file = noteFilename(query);
    const message = value => div().px(8).py(6).text_size(12).text_color(t.muted).child(value);
    const body = v_flex().flex_1().min_h(0)
      .when(popout, el => el.pt(8).on_mouse_down("left", (_e, cx) => cx.stop_propagation()));
    if (state?.dir) body.child(h_flex().h(28).flex_none().mx(8).mb(6).child(searchField(this.search, t)));
    // Lazy rows cannot register independent handlers; show the chosen action above them.
    if (state?.inline) body.child(h_flex().flex_none().mx(8).mb(6).child(this.inlineAction(state, t)));
    const error = state?.listError ?? state?.folderError ?? state?.search?.error;
    if (error) body.child(message(error));
    if (state?.folderError && !state.dir)
      body.child(button("notes-retry", { label: "Retry", look: "raised" }, cx => this.prepare(state, cx), t));
    const row = (label, detail) => v_flex().px(8).py(5).rounded(5).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .child(div().truncate().text_size(12).font_medium().child(label))
      .when(Boolean(detail), el => el.child(div().truncate().text_size(11).text_color(t.dim).child(detail)));
    if (rows.length) {
      body.child(v_flex().relative().flex_1().min_h(0).px(4)
        .child(v_virtual_list("notes-list", rows.length, 40, i => rows[i].file,
          ({ start, end }) => rows.slice(start, end).map(({ name, detail }) => row(name, detail)))
          .flex_1().min_h(0).track_scroll(this.scroll)
          .on_item_click((file, cx) => this.open(state, file, cx, { focus: true }))
          .on_item_secondary_click((file, _e, cx) => this.contextMenu(state, file, cx)))
        .child(Scrollbar.vertical("notes-list").absolute().inset_0()));
    } else if (state?.entries && !error) {
      if (state.search?.pending) body.child(message("Searching…"));
      else if (file) body.child(row(`Create note ‘${noteName(file)}’`).id("notes-create").on_click((_e, cx) => this.create(state, file, cx)));
      else body.child(message(query ? "No matches. Use a name without slashes or control characters." : "No notes"));
    } else if (state && !state.entries && !error) body.child(message("Loading…"));
    return v_flex().id("viewer-notes").h(this.height ?? HEADER).w_full().min_h(0).bg(bg).text_color(t.foreground)
      .child(header).child(body);
  }
}

// Sidebar Notes slot: list-only; opening or creating a note pops out NotesWindow.
export default class Notes extends NotesList {
  init(p, cx) {
    this.collapsible = Boolean(p.collapsible);
    this.initList(cx);
  }

  close() { this.closeList(); }
  listActive() { return !this.collapsed; }
  catalogMode() { return "list"; }
  onReady(state, cx, rows) { this.list(state, cx, rows); }

  open(state, file, cx) {
    if (this.state !== state || this.collapsed) return;
    const pane = showingDocs(join(state.dir, file), state.on)[0];
    if (pane) { run("pane.focus", { pane: pane.pane }); return; }
    setLastNote(state.id, file);
    state.inline = null;
    openNotesPopout({ file });
    cx.notify();
  }

  async afterCreate(state, created, cx) {
    await this.refresh(state, cx);
    this.open(state, created, cx);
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

  collapseChevron(t) {
    return div().size(26).flex_none().flex().items_center().justify_center().text_color(t.muted)
      .child(svg(`mods/viewer/icons/${this.collapsed ? "chevron-right" : "chevron-down"}.svg`).size(15));
  }

  syncCollapse(cx) {
    if (!this.collapsible) return;
    const collapsed = layoutNode(layout(), "notes")?.size?.px === HEADER;
    if (collapsed === Boolean(this.collapsed)) return;
    this.collapsed = collapsed;
    const state = this.state;
    if (collapsed && state) {
      state.request = (state.request ?? 0) + 1;
      state.watch?.cancel(); state.watch = null;
      state.search?.timer?.cancel(); state.search = null;
      state.inline = null;
    }
    cx.timer.after(0, cx => {
      if (this.collapsed !== collapsed || collapsed || this.state !== state || !state) return;
      if (state.dir) this.list(state, cx);
      else this.prepare(state, cx);
    });
  }

  render(cx) {
    this.inbox.run(cx);
    this.syncCollapse(cx);
    const t = theme(), root = v_flex().relative().size_full().min_h(0);
    if (this.collapsed) {
      return root.child(h_flex().id("notes-header").h(HEADER).w_full().px(8).gap(4).items_center().text_size(12).bg(t.chrome).text_color(t.foreground)
        .cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => this.toggleCollapse())
        .child(div().flex_1().font_medium().child("Notes"))
        .child(button("notes-path", { icon: "copy", tip: "Copy Notes folder path" }, cx => this.copyDir(cx), t))
        .child(popoutButton("notes-popout", "Pop out Notes", () => openNotesPopout(), t))
        .child(this.collapseChevron(t)));
    }
    this.syncSpace(cx);
    const state = this.state;
    const trailing = [popoutButton("notes-popout", "Pop out Notes", () => openNotesPopout(), t)];
    if (this.collapsible) trailing.push(this.collapseChevron(t));
    const header = this.listHeader(t, state, {
      height: HEADER, px: 8, textSize: 12, trailing,
      onToggle: this.collapsible ? () => this.toggleCollapse() : null,
    });
    return root
      .on_size_change(({ height }, cx) => {
        const px = height / settings().zoom;
        if (px !== this.height) { this.height = px; cx.notify(); }
      })
      .child(state?.busy ? div().size_full().p(12).bg(t.chrome).text_color(t.muted).child(state.busy)
        : this.renderListView(header, { bg: t.chrome }));
  }
}

// Floating Notes window: owns the note editor, list view, autosave flush on close, and Escape.
export class NotesWindow extends NotesList {
  init(p, cx) {
    this.overlay = p.overlay;
    this.big = Boolean(p.big);
    this.key = "viewer-notes";
    this.frame = popoutSize(this.key);
    this.initial = { file: p.file ?? null, mode: p.mode ?? null, list: Boolean(p.list) };
    globalThis[NOTES_POPOUT] = this.overlay;
    this.initList(cx);
    this.doc = new Viewer();
    const notes = this;
    this.doc.init({
      header: (visit, t, mark) => this.header(visit, t, mark),
      emptyText: () => "",
      // Notes here save as you type; notes on another machine save on Ctrl/Cmd-S or leaving the note.
      get autosave() { return !notes.state?.on; },
      popout: true,
      inbox: this.inbox,
      // Checks the open note on another machine when the person comes back to it.
      remoteVisible: () => this.isCurrent(),
      link: path => openDoc(path, this.state?.on ?? null, "tab"),
      current: () => this.isCurrent(),
    }, cx);
  }

  close() {
    if (globalThis[NOTES_POPOUT] === this.overlay) delete globalThis[NOTES_POPOUT];
    this.closeList();
    // Flush pending autosave edits on every close path (Ctrl-Shift-J, replace, Expand/Shrink, Esc, layout switch).
    return this.doc.leave();
  }

  isCurrent() { return this.state != null && this.state.id === focused()?.space; }
  listActive() { return !this.doc.file; }
  onSpaceLeave() { this.doc.leave(); }
  catalogMode() { return this.initial?.list ? "list" : "names"; }
  onReady(state, cx, rows) { return this.restore(state, cx, rows); }
  activeVisit(path) { return this.doc.file === path ? this.doc.visit : null; }
  onTrashed(state, path, cx) {
    if (this.doc.file !== path) return false;
    this.showList(state, cx);
    return true;
  }

  restore(state, cx, entries) {
    const initial = this.initial;
    this.initial = null;
    if (initial?.list) {
      if (this.state === state && !this.doc.file && !state.busy) this.showList(state, cx, entries);
      return;
    }
    const last = initial?.file ?? lastNoteFor(state.id);
    if (this.state !== state || this.doc.file || state.busy) return;
    const found = entries.some(([file]) => file === last);
    const file = found ? last : initial?.file === "notes.md" ? "notes.md" : entries[0]?.[0] ?? "notes.md";
    const virtual = !found && file === "notes.md";
    // When the restored note is already open in a tab, stay open on the list instead of closing the popout.
    if (!virtual && showingDocs(join(state.dir, file), state.on)[0]) {
      this.showList(state, cx);
      return;
    }
    this.open(state, file, cx, { focus: true, virtual, mode: initial?.mode ?? null });
  }

  open(state, file, cx, { focus = false, virtual = false, mode = null } = {}) {
    if (this.state !== state || this.doc.file) return;
    const path = join(state.dir, file);
    const pane = !virtual && showingDocs(path, state.on)[0];
    if (pane) {
      if (focus) {
        run("pane.focus", { pane: pane.pane });
        closeOverlay(this.overlay);
      }
      return;
    }
    setLastNote(state.id, file);
    state.inline = null;
    state.watch?.cancel(); state.watch = null;
    state.entries = null;
    state.search?.timer?.cancel(); state.search = null;
    this.filtered = null;
    state.listError = null;
    this.doc.show(path, cx, { on: state.on, focus, mode: mode ?? "edit", allowMissing: file === "notes.md", prepareWrite: () => this.prepareWrite(state) });
    cx.notify();
  }

  afterCreate(state, created, cx) {
    this.open(state, created, cx, { focus: true });
  }

  back(cx) {
    const state = this.state;
    const left = this.doc.guardNav(cx => this.showList(state, cx), cx);
    if (!left) cx.spawn(cx => this.doc.save(cx));
  }

  showList(state, cx, rows) {
    state.inline = null;
    this.doc.clearFile();
    this.list(state, cx, rows);
    this.search.focus();
    cx.notify();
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
        await createNote(state.dir, basename(visit.file), state.on);
      }
      if (this.doc.visit !== visit) return;
      const pane = showingDocs(visit.file, state.on)[0];
      if (pane) {
        this.showList(state, cx);
        run("pane.focus", { pane: pane.pane });
      } else this.doc.openAsTab(cx => this.showList(state, cx), cx);
      closeOverlay(this.overlay);
    });
  }

  openNoteAsTab(state, file, cx) {
    const path = join(state.dir, file);
    if (this.doc.file === path && this.doc.visit) return this.toTab(state, this.doc.visit, cx);
    super.openNoteAsTab(state, file);
    closeOverlay(this.overlay);
  }

  resizeProps() {
    return this.doc.file
      ? { notes: true, file: basename(this.doc.file), mode: this.doc.visit?.mode ?? null }
      : { notes: true, list: true };
  }

  header(visit, t, mark) {
    const state = this.state, file = basename(visit.file), name = noteName(file);
    return {
      height: POPOUT_HEADER, gap: 4, textSize: 13,
      leading: [button("panel-back", { icon: "chevron-left", tip: "Back to Notes" }, cx => this.back(cx), t)],
      title: div().id("notes-title").min_w(0).flex_initial().truncate().font_medium().text_color(t.foreground)
        .cursor_pointer().tooltip(`Rename ${name}`)
        .on_click((_e, cx) => this.startRename(state, file, cx))
        .on_mouse_down("right", (_e, cx) => this.contextMenu(state, file, cx)).child(mark + name),
      trailing: [
        openAsTabButton(cx => this.toTab(state, visit, cx), t),
        button("notes-path", { icon: "copy", tip: "Copy path" }, cx => copyPath(cx, visit.file), t),
        ...popoutButtons({ key: "viewer-notes", props: () => this.resizeProps(), overlay: this.overlay, big: this.big }, t),
      ],
    };
  }

  render(cx) {
    this.inbox.run(cx);
    this.syncSpace(cx);
    const t = theme(), state = this.state;
    const header = this.listHeader(t, state, {
      height: POPOUT_HEADER, px: 10, textSize: 13, bordered: true,
      trailing: popoutButtons({ key: "viewer-notes", props: () => this.resizeProps(), overlay: this.overlay, big: this.big }, t),
    });
    const view = v_flex().relative().size_full().min_h(0)
      .on_size_change(({ height }, cx) => {
        const px = height / settings().zoom;
        if (px !== this.height) { this.height = px; cx.notify(); }
      })
      .child(state?.busy ? div().size_full().p(12).bg(t.background).text_color(t.muted).child(state.busy)
        : this.doc.file ? this.doc.render(cx) : this.renderListView(header, { bg: t.background, popout: true }))
      .when(Boolean(this.doc.file && state?.inline), el => el.child(
        h_flex().absolute().left(36).right(8).top(6).h(24).bg(t.background)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(this.inlineAction(state, t))));
    return popoutFrame(popoutEscape(view, cx => {
      if (state?.inline) { state.inline = null; cx.notify(); return; }
      closeOverlay(this.overlay);
    }), this);
  }
}
