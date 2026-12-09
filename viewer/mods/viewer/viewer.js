// The shown file and its frame, shared by DocTab, PanelDoc and Notes.
import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Editor } from "gpui-base";
import { theme, notify, openOverlay, window, focused } from "herdr";
import { DOC, PAGE, IMG, EXTERNAL, basename, dirname, normalize, expand, watchChildren, previewable, stamps, formatSize } from "./paths.js";
import { openDoc, openUrl, openExternal, openPage, download } from "./pages.js";
import { imageFor, drawImages, forgetImages } from "./image.js";
import { button, Inbox } from "./ui.js";
import { segments, drawDiagrams, code, prepareYaml, toggleYaml, releaseParts, renderParts,
  PreviewLayout, PART_PADDING, table, online, rememberOnline } from "./document.js";
import { SavedFile } from "./edit-buffer.js";
import { bindShortcuts, clipboardShortcuts, copySelection, editorShortcuts } from "./shortcuts.js";
import { pasteImage } from "./clipboard.js";
import { openPopout } from "./popout.js";
import { pageBanner } from "./serving.js";

const SECTIONS = "viewer.sections";
const sectionKey = (file, on) => JSON.stringify([on, file]);
const sections = () => JSON.parse(localStorage.getItem(SECTIONS) ?? "[]");
const validLine = n => Number.isFinite(Number(n)) && Number(n) >= 1 ? Math.floor(Number(n)) : null;

function lineOffset(text, line) {
  let n = Math.max(1, Math.floor(line)), i = 0;
  while (n > 1 && i < text.length) {
    const nl = text.indexOf("\n", i);
    if (nl < 0) return text.length;
    i = nl + 1; n--;
  }
  return i;
}

async function resolveInline(src, file, on) {
  if (/^https?:\/\//i.test(src)) return { path: src, on: null, url: true };
  let target = src;
  try { target = decodeURIComponent(src); } catch { /* keep */ }
  const from = target === "~" || target.startsWith("~/") ? await expand(target, on) : target;
  return { path: normalize(from.startsWith("/") ? from : `${dirname(file)}/${from}`), on, url: false };
}

function createSignal() {
  const listeners = new Set();
  const signal = {
    aborted: false,
    onAbort(fn) {
      if (signal.aborted) { fn(); return () => {}; }
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    abort() {
      if (signal.aborted) return;
      signal.aborted = true;
      for (const fn of [...listeners]) fn();
      listeners.clear();
    },
  };
  return signal;
}

function batchNotify(cx, current, fn, ms = 200) {
  let timer = null, dirty = false;
  const fire = () => {
    timer?.cancel();
    timer = null;
    if (!dirty || !current()) { dirty = false; return; }
    dirty = false;
    fn();
  };
  return {
    mark() {
      if (!current()) return;
      dirty = true;
      if (!timer) timer = cx.timer.after(ms, fire);
    },
    flush() { fire(); },
    cancel() { timer?.cancel(); timer = null; dirty = false; },
  };
}

export default class Viewer {
  init(host, cx) {
    this.host = host;
    this.cx = cx;
    this.inbox = host.inbox ?? new Inbox(cx);
    this.focus = cx.focus_handle();
    bindShortcuts(cx);
  }

  visit = null;
  get file() { return this.visit?.file; }
  get on() { return this.visit?.on; }
  get canSwitch() { return previewable(this.file) && !this.visit?.edit?.notText; }

  clearFile() {
    const visit = this.visit;
    if (!visit) return;
    this.remember(visit);
    this.visit = null;
    visit.watch?.cancel();
    visit.drawSignal?.abort();
    visit.drawSignal = null;
    visit.layout.release();
    releaseParts(visit.parts);
    this.detachEditor(visit);
    return visit.edit?.release(visit);
  }

  close() { return this.clearFile(); }

  leave() {
    this.visit?.edit?.flush();
    return this.clearFile();
  }

  detachEditor(visit) {
    const editor = visit.editor;
    if (!editor) return;
    visit.edit.detachEditor(editor);
    visit.editor = null;
    editor.release();
  }

  /** Open as tab: leave this view (after Save / Discard / Stay), open the file in a tab. */
  openAsTab(leave, cx) {
    const { file, on } = this;
    this.guardNav(cx => {
      leave(cx);
      openDoc(file, on, "tab");
    }, cx);
  }

  guardNav(action, cx) {
    const visit = this.visit;
    if (!visit?.edit?.dirty && !visit?.edit?.writing) { action(cx); return true; }
    visit.pendingNav = action;
    cx.notify();
    return false;
  }

  show(file, cx, { on = null, line, mode = null, focus = false, allowMissing, prepareWrite, changed } = {}) {
    const current = this.visit, target = validLine(line);
    if (current?.file === file && current.on === on && !current.error && !current.edit?.readError) {
      if (target && current.edit) {
        current.cursor = text => lineOffset(text, target);
        if (current.mode !== "edit") this.setMode("edit", cx);
        else this.position(current);
      }
      return;
    }
    this.guardNav(cx => {
      this.clearFile();
      const section = sections().find(([key]) => key === sectionKey(file, on))?.[1] ?? 0;
      const defaultMode = this.host.autosave || target || !previewable(file) ? "edit" : "preview";
      const visit = this.visit = {
        get file() { return this.edit?.path ?? file; },
        on, layout: new PreviewLayout({ inset: this.host.inset ?? 28, section }),
        mode: mode === "preview" && previewable(file) ? "preview" : mode === "edit" ? "edit" : defaultMode,
        cursor: target ? text => lineOffset(text, target) : null, focus, prepareWrite,
        // Another view of the same buffer changed it, or a buffer operation finished.
        wake: () => this.inbox.post("sync", cx => { if (this.visit === visit) this.sync(visit, cx); }),
      };
      if (!EXTERNAL.test(file) && !IMG.test(file)) visit.edit = SavedFile.acquire(file, visit, { on, allowMissing, prepareWrite });
      if (focus && visit.mode !== "edit") this.focus.focus();
      this.reload(cx);
      this.polledAt = Date.now(); // the load just read it
      this.watch(visit);
      changed?.(cx);
    }, cx);
  }

  watch(visit) {
    if (visit.on) return;
    const dir = dirname(visit.file);
    visit.watch = watchChildren(dir, paths => {
      if (this.visit !== visit) return;
      if (paths.includes(visit.file) || paths.includes(dir)) {
        this.inbox.post("reload", cx => { if (this.visit === visit) this.reload(cx); });
      } else if (paths.some(path => IMG.test(path)) && visit.parts?.some(part => part.img)) {
        this.inbox.post("images", cx => {
          if (this.visit !== visit || !visit.parts) return;
          forgetImages(visit.file, visit.on);
          this.images(visit, cx, true);
        });
      }
    }, this.cx);
  }

  remember(visit) {
    const section = visit.layout.section();
    if (!section && !visit.layout.savedSection) return;
    const key = sectionKey(visit.file, visit.on);
    const previous = sections();
    if (previous.at(-1)?.[0] === key && previous.at(-1)[1] === section) return;
    const saved = previous.filter(([old]) => old !== key);
    if (section) saved.push([key, section]);
    localStorage.setItem(SECTIONS, JSON.stringify(saved.slice(-200)));
  }

  // A remote file or folder has no watch and no timer: its stamps are checked when the person
  // comes back to it, on a click in Preview, and with the header's Reload button. Render runs
  // while the view is shown and its reads change, never while it is hidden, so "came back" is
  // the window returning to the front or focus having moved (`noticeFocus`) since this view's
  // last render. Edit has no click check: a save checks the disk itself.
  noticeRemote(cx) {
    const moves = noticeFocus(), shown = Boolean(this.remoteShown() && window().active);
    const back = shown && (!this.shown || moves !== this.focusMoves);
    this.shown = shown;
    this.focusMoves = moves;
    if (back) this.checkRemote(cx, 2000);
  }

  remoteShown() {
    const host = this.host;
    return Boolean(host.remoteVisible && (this.visit?.on || host.remoteFolder?.()?.on) && window()?.visible && host.remoteVisible());
  }

  checkRemote(cx, gap) {
    if (this.polling || Date.now() - (this.polledAt ?? 0) < gap) return;
    this.polling = true;
    this.polledAt = Date.now();
    // render can't start host calls of its own: hand the check to a timer.
    cx.timer.after(0, cx => cx.spawn(async cx => {
      try { await this.poll(cx); } finally { this.polling = false; }
    }));
  }

  clicked(cx) {
    this.host.interacted?.();
    if (this.visit?.mode !== "edit" && this.remoteShown()) this.checkRemote(cx, 5000);
  }

  async poll(cx) {
    const visit = this.visit, folder = this.host.remoteFolder?.();
    const on = visit?.on ?? folder?.on;
    const file = visit?.on ? visit.file : null;
    const dir = folder?.on === on ? folder.dir : null;
    if (!on || (!file && !dir)) return;
    try {
      const now = await stamps([file, dir].filter(Boolean), on);
      if (file && this.visit === visit && visit.file === file && visit.stamp !== now[0]) {
        visit.stamp = now[0];
        this.reload(cx);
      }
      if (dir && folder.dir === dir && folder.on === on && this.host.remoteFolder?.() === folder)
        folder.revalidate(now.at(-1), cx);
    } catch {
      // A disconnected machine isn't a file change; the next check tries again.
    }
  }

  // Preview lays out only the parts near the viewport. Follow the scroll offset while it
  // moves (wheel, scrollbar drag, a reveal), then stop.
  followScroll(cx) {
    if (this.scrolling) { this.scrolling.still = 0; return; }
    const follow = this.scrolling = { still: 0, y: undefined };
    follow.task = cx.timer.every(80, cx => {
      const visit = this.visit, layout = visit?.mode === "preview" ? visit.layout : null;
      const y = layout?.scroll?.offset().y, reveal = layout?.pendingReveal;
      if (layout?.sync()) cx.notify();
      const moving = layout && (y !== follow.y || (reveal && reveal.stage !== "seek"));
      follow.y = y;
      if (moving) follow.still = 0;
      else if (++follow.still >= 6) {
        follow.task.cancel();
        if (this.scrolling === follow) this.scrolling = null;
      }
    });
  }

  reload(cx) {
    const visit = this.visit;
    if (!visit) return;
    const { file, on, edit } = visit;
    forgetImages(file, on);
    const request = visit.reload = (visit.reload ?? 0) + 1;
    const current = () => this.visit === visit && visit.reload === request;
    cx.spawn(async cx => {
      if (edit) {
        await edit.load();
        if (!current()) return;
        // Unchanged can still be news here: another view may have loaded the shared buffer.
        this.sync(visit, cx);
        // A watch can invalidate inline images without changing the doc text.
        if (!on && visit.previewText === edit.value && visit.parts?.some(part => part.img)) this.images(visit, cx, true);
        if (!edit.notText) {
          // It reads as text now: drop what the external body showed.
          if (visit.error || visit.size !== undefined) { visit.error = visit.size = undefined; cx.notify(); }
          return;
        }
      } else if (IMG.test(file)) {
        let img, error;
        try { img = await imageFor(file, on); }
        catch (e) { error = `Can't load image: ${e.message ?? e}`; }
        if (!current()) return;
        const changed = visit.img?.path !== img?.path || visit.error !== error;
        visit.img = img; visit.error = error;
        if (changed) cx.notify();
        return;
      }
      // Shown as an external file: its size, for the body. The stamp is the one poll compares.
      let size, error;
      try {
        const [stamp] = await stamps([file], on);
        if (current()) visit.stamp = stamp;
        if (stamp) size = Number(stamp.split(":")[0]); else error = "This file is gone";
      } catch (e) { error = `Can't read file: ${e.message ?? e}`; }
      if (!current() || (visit.size === size && visit.error === error)) return;
      visit.size = size; visit.error = error;
      cx.notify();
    });
  }

  sync(visit, cx) {
    const { edit, file } = visit;
    const before = visit.drawn;
    const state = [file, edit.loaded, edit.dirty, edit.conflict, edit.saveError, edit.readError, edit.writing];
    const cleared = Boolean(visit.pendingNav && (edit.readError || (!edit.dirty && !edit.writing)));
    if (cleared) visit.pendingNav = null;
    const changed = cleared || state.some((value, i) => value !== before?.[i]);
    visit.drawn = state;
    if (before && before[0] !== file) this.host.renamed?.(before[0], file);
    if (!edit.loaded) {
      this.detachEditor(visit);
      releaseParts(visit.parts); visit.parts = null;
      visit.layout.clearParts();
    } else {
      if (!before?.[1] && edit.dirty) visit.mode = "edit";
      if (visit.mode === "edit" ? !visit.editor : !visit.parts || visit.previewText !== edit.value) {
        this.repaint(visit, cx);
        return;
      }
    }
    if (changed) cx.notify();
  }

  repaint(visit, cx) {
    if (visit.paintPending) return;
    visit.paintPending = true;
    cx.spawn(cx => {
      visit.paintPending = false;
      if (this.visit === visit && visit.edit.loaded) return this.paint(visit, cx);
    });
  }

  position(visit) {
    const editor = visit.editor;
    if (!editor) return;
    if (visit.cursor) {
      const off = visit.cursor(editor.value());
      editor.set_selected_range({ start: off, end: off });
      visit.cursor = null;
      visit.focus = true;
    }
    if (visit.focus) { visit.focus = false; editor.focus(); }
  }

  pasteMarkdownImage(visit, editor, cx) {
    cx.spawn(async cx => {
      const current = () => this.visit === visit && visit.editor === editor && visit.edit.loaded && (this.host.current?.() ?? true);
      if (!current()) return;
      try {
        await visit.prepareWrite?.();
        if (current()) await pasteImage(editor, dirname(visit.file), current, visit.on);
      } catch (e) { notify({ title: "Couldn't paste", body: String(e), level: "error" }); }
      cx.notify();
    });
  }

  // Preview (Markdown / CSV / Mermaid) or Edit (highlighted source).
  async paint(visit, cx) {
    const { file, on, edit } = visit;
    edit.syncEditors();
    const text = edit.value;
    visit.selection = null;
    visit.drawSignal?.abort();
    visit.drawSignal = null;
    releaseParts(visit.parts); visit.parts = null;
    visit.layout.clearParts();
    this.detachEditor(visit);
    if (visit.mode === "edit") {
      const md = DOC.test(file);
      const editor = visit.editor = code(file, text, { readonly: false, soft_wrap: md, folding: !md });
      edit.attachEditor(editor);
      editor.on("change", (_e, cx) => {
        if (visit.editor === editor && this.visit === visit) edit.edited(editor, cx, this.host.autosave);
      });
      editor.on("focus", () => {
        visit.edit.syncEditors();
        this.host.interacted?.();
      });
      if (md) editor.on("paste_other", (_e, cx) => this.pasteMarkdownImage(visit, editor, cx));
      this.position(visit);
      cx.notify();
      return;
    }
    visit.previewText = text;
    if (/\.(csv|tsv)$/i.test(file)) visit.parts = segments(table(text, /\.tsv$/i.test(file)));
    else if (/\.mmd$/i.test(file)) visit.parts = [{ mermaid: text, start: 0 }];
    else { visit.parts = segments(text); prepareYaml(visit.parts); }
    visit.layout.setParts(visit.parts);
    cx.notify();
    await Promise.all([this.draw(visit, cx), this.images(visit, cx)]);
  }

  images(visit, cx, refresh = false) {
    const { parts, file, on } = visit;
    const request = visit.imageRequest = (visit.imageRequest ?? 0) + 1;
    const current = () => this.visit === visit && visit.parts === parts && visit.imageRequest === request;
    // Keep the current pictures visible while fetching replacements.
    const images = parts.filter(part => part.img);
    if (!images.length) return Promise.resolve();
    const sources = refresh ? images.map(({ img }) => ({ img })) : images;
    const syncRefresh = () => {
      if (refresh) for (let i = 0; i < sources.length; i++) {
        const { image, failed } = sources[i];
        if (image || failed) { images[i].image = image; images[i].failed = failed; }
      }
      visit.layout.invalidate(p => Boolean(p.img));
      cx.notify();
    };
    const batch = batchNotify(cx, current, syncRefresh, 200);
    return drawImages(sources, file, on, current, () => batch.mark())
      .finally(() => { if (current()) batch.flush(); else batch.cancel(); });
  }

  setMode(mode, cx) {
    const visit = this.visit;
    if (!this.canSwitch || !visit.edit?.loaded || visit.mode === mode) return;
    if (mode === "edit") {
      const offset = visit.layout.offsetAtScroll();
      visit.layout.reveal(visit.layout.section());
      visit.cursor ??= text => Math.min(offset, text.length);
    } else if (mode === "preview" && visit.editor) {
      visit.layout.revealOffset(visit.editor.selected_range().start);
    }
    visit.mode = mode;
    if (mode === "preview") this.focus.focus();
    this.repaint(visit, cx);
  }

  toggleMode(cx) { this.setMode(this.visit?.mode === "preview" ? "edit" : "preview", cx); }

  async save(cx, overwrite = false) {
    const visit = this.visit, edit = visit?.edit;
    if (!edit?.loaded) return;
    await edit.flush({ overwrite });
    if (this.visit === visit && !edit.dirty && !edit.writing) this.finishNav(visit, cx);
    cx.notify();
  }

  finishNav(visit, cx) {
    const go = visit.pendingNav;
    visit.pendingNav = null;
    go?.(cx);
  }

  async discard(visit, cx) {
    if (await visit.edit.discard() && this.visit === visit) {
      this.finishNav(visit, cx);
      if (this.visit === visit) this.sync(visit, cx);
    }
    cx.notify();
  }

  async draw(visit, cx) {
    const parts = visit.parts;
    if (!parts?.some(p => p.mermaid)) return;
    visit.drawSignal?.abort();
    const signal = visit.drawSignal = createSignal();
    const current = () => this.visit === visit && visit.parts === parts && !signal.aborted;
    const notifyDrawn = () => {
      visit.layout.invalidate(p => p.mermaid !== undefined);
      cx.notify();
    };
    const batch = batchNotify(cx, current, notifyDrawn, 200);
    try {
      await drawDiagrams(parts, this.online ?? online(), current, () => batch.mark(), { signal });
    } finally {
      if (current()) batch.flush();
      else batch.cancel();
      if (visit.drawSignal === signal) visit.drawSignal = null;
    }
  }

  // Right-click on a picture: copy its pixels or its path, or open it in a new tab.
  imageContext(path, cx) {
    cx.stop_propagation();
    openOverlay({ kind: "popup", at: "pointer", width: 230, height: 3 * 30 + 8, mod: "viewer",
      props: { menu: { image: { path, on: this.on } } } });
  }

  // An inline image's src is relative to the doc. Resolve it before offering copy/open actions.
  inlineContext(src, cx) {
    cx.stop_propagation();
    const { file, on } = this.visit;
    cx.spawn(async () => {
      const image = await resolveInline(src, file, on);
      openOverlay({ kind: "popup", at: "pointer", width: 230, height: 3 * 30 + 8, mod: "viewer",
        props: { menu: { image } } });
    });
  }

  openInlineImage(part, cx) {
    const { file, on } = this.visit, title = basename(file);
    const base = { image: part.image.zoom ?? part.image.path, w: part.image.w, h: part.image.h,
      title: part.img ? `Image in ${title}` : `Diagram in ${title}` };
    if (!part.img) { openPopout({ key: "viewer-diagram", props: { diagram: base } }); return; }
    cx.spawn(async () => {
      const { path, url } = await resolveInline(part.img.src, file, on);
      openPopout({ key: "viewer-diagram", props: { diagram: { ...base, path, url } } });
    });
  }

  link(url, cx) {
    let target = url;
    try { target = decodeURIComponent(url); } catch { /* keep */ }
    if (/^(https?|mailto):/i.test(target)) return cx.spawn(cx => openUrl(target, this.on, cx));
    target = target.replace(/^file:\/\//, "").split("#")[0];
    if (!target) return;
    const path = normalize(target.startsWith("/") ? target : `${dirname(this.file)}/${target}`);
    this.host.link(path, cx);
  }

  modeSwitch(t) {
    const seg = (id, label, active) => div().id(id).h(20).px(8).rounded(4).flex().items_center().justify_center()
      .cursor_pointer().text_size(11.5)
      .when(active, el => el.bg(t.raised).font_medium().text_color(t.foreground))
      .when(!active, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { cx.stop_propagation(); this.toggleMode(cx); })
      .child(label);
    return h_flex().id("viewer-mode").flex_none().ml(6).p(2).gap(2).rounded(6).bg(t.chrome).border_1().border_color(t.border)
      .child(seg("viewer-preview", "Preview", this.visit.mode === "preview"))
      .child(seg("viewer-edit", "Edit", this.visit.mode === "edit"));
  }

  header(t) {
    const { height = 36, gap = 2, textSize = 13, leading = [], title, trailing = [] } = this.host.header(this.visit, t, this.visit?.edit?.dirty ? "● " : "");
    return h_flex().h(height).flex_none().px(8).gap(gap).items_center()
      .border_b(1).border_color(t.border).text_size(textSize)
      .children(leading).child(title)
      .when(this.canSwitch, el => el.child(this.modeSwitch(t)))
      .child(div().flex_1())
      .when(Boolean(this.visit), el => el.child(this.downloadButton(this.visit, "viewer-download", { icon: "download", tip: "Download to ~/Downloads" }, t)))
      .when(Boolean(this.visit?.on), el => el.child(button("viewer-reload",
        { icon: "refresh-cw", tip: `Reload from ${this.visit.on}` }, cx => this.checkRemote(cx, 0), t)))
      .children(trailing);
  }

  downloadButton({ file, on }, id, look, t) {
    return button(id, look, cx => cx.spawn(() => download(file, on)), t);
  }

  // A file no text view can show: by name (EXTERNAL), or a text load that found a NUL or
  // passed 1 MiB. Its name and size, and the two ways out of the viewer.
  externalBody(visit, t) {
    const { file, on, size, edit } = visit;
    const facts = [size === undefined ? null : formatSize(size), edit?.readError].filter(Boolean);
    return v_flex().id("viewer-external").size_full().p(24).gap(8).items_center().justify_center()
      .child(svg("mods/viewer/icons/file.svg").size(32).text_color(t.dim))
      .child(div().max_w_full().truncate().font_medium().text_color(t.foreground).child(basename(file)))
      .child(h_flex().gap(12).text_size(12).text_color(t.dim).children(facts.map(f => div().child(f))))
      .child(h_flex().pt(8).gap(8)
        .child(button("viewer-open-external", { label: "Open in default app", look: "raised" }, cx => cx.spawn(() => openExternal(file, on)), t))
        .child(this.downloadButton(visit, "viewer-download-body", { label: "Download", look: "raised" }, t)));
  }

  bannerBar(visit, t) {
    const { edit, pendingNav } = visit;
    const message = edit?.readError
      ?? (edit?.conflict ? "This file changed on disk" : edit?.saveError)
      ?? (pendingNav ? "Unsaved changes" : null);
    if (!message) return null;
    const label = div().min_w(0).truncate().text_color(t.foreground).tooltip(message).child(message);
    const row = h_flex().h(36).gap(4).items_center().min_w(0).child(label.flex_1());
    if (!edit?.writing) this.bannerActions(visit, row, t);
    return row.id("viewer-banner").flex_none().px(8).bg(t.raised).border_b(1).border_color(t.border).text_size(12);
  }

  bannerActions(visit, row, t) {
    const { edit, pendingNav } = visit;
    if (edit.readError) {
      if (edit.removed) return;
      row.child(button("viewer-reload", { label: "Reload", look: "raised" }, cx => this.reload(cx), t));
    } else if (edit.conflict) {
      row.child(button("viewer-overwrite", { label: "Overwrite", look: "strong" }, cx => cx.spawn(cx => this.save(cx, true)), t));
    } else if (pendingNav) {
      row.child(button("viewer-nav-save", { label: "Save", look: "strong" }, cx => cx.spawn(cx => this.save(cx)), t));
    }
    if (pendingNav || edit.conflict) {
      row.child(button("viewer-nav-discard", { label: pendingNav ? "Discard" : "Reload", look: "raised" }, cx => cx.spawn(cx => this.discard(visit, cx)), t));
    }
    if (pendingNav) {
      row.child(button("viewer-nav-stay", { label: "Stay", look: "quiet" }, cx => { visit.pendingNav = null; cx.notify(); }, t));
    } else if (edit.saveError) {
      row.child(button("viewer-dismiss", { label: "Dismiss", look: "raised" }, cx => { edit.saveError = null; cx.notify(); }, t));
    }
  }

  body(t) {
    const note = s => div().p(24).text_color(t.dim).child(s);
    const visit = this.visit;
    if (!visit) return note(this.host.emptyText());
    const bar = this.bannerBar(visit, t);
    const editor = visit.editor, inset = this.host.inset ?? 28;
    const wrap = inner => bar ? v_flex().size_full().min_h(0).child(bar).child(v_flex().flex_1().min_h(0).min_w(0).child(inner)) : inner;
    if (visit.error) return note(visit.error);
    if (visit.edit?.notText || EXTERNAL.test(visit.file)) return this.externalBody(visit, t);
    if (visit.edit?.readError) return wrap(div());
    if (visit.img) {
      const { path, w, h } = visit.img;
      const iw = Math.min(w, 780), ih = Math.max(1, Math.round(iw * h / w));
      return div().id("viewer-image").size_full().min_h(0).min_w(0).overflow_y_scrollbar().flex().items_center().justify_center()
        .child(div().id("viewer-image-pic").p(8).rounded(8).cursor_pointer().hover(st => st.bg(t.hover))
          .tooltip("Click to zoom and pan · right-click for more")
          .on_mouse_down("right", (_e, cx) => this.imageContext(visit.file, cx))
          // on_click is delivered on div/flex, not on image() itself.
          .on_click(() => openPopout({ key: "viewer-diagram",
            props: { diagram: { image: path, w, h, title: basename(visit.file), path: visit.file } } }))
          .child(image(path).max_w_full().w(iw).h(ih).rounded(4)));
    }
    if (editor) {
      const banner = PAGE.test(visit.file) && visit.on ? pageBanner(visit.on, visit.file, t) : null;
      const md = DOC.test(visit.file);
      const editorEl = div().id("viewer-editor").relative().flex_1().min_h(0).px(inset).pt(PART_PADDING)
        .child(Editor.new(editor).size_full());
      return wrap(clipboardShortcuts(
        v_flex().size_full().min_h(0).when(Boolean(banner), el => el.child(banner)).child(editorEl),
        {
          copy: cx => copySelection(editor, cx),
          paste: cx => {
            const text = cx.read_from_clipboard();
            if (text) editor.replace(text);
            else if (md) this.pasteMarkdownImage(visit, editor, cx);
          },
        }));
    }
    if (!visit.parts) return note("Loading…");
    const follow = (_e, cx) => this.followScroll(cx);
    return wrap(renderParts(visit.layout, {
      link: (url, cx) => this.link(url, cx),
      openContext: (src, cx) => this.inlineContext(src, cx),
      openImage: (part, cx) => this.openInlineImage(part, cx),
      onBodySize: (width, height, cx) => { if (visit.layout.remeasure(width, height)) cx.notify(); },
      onToggleYaml: (part, cx) => { toggleYaml(part); visit.layout.invalidate(part); cx.notify(); },
      onSelect: (part, sel) => {
        if (sel?.text) visit.selection = { part, text: sel.text };
        else if (visit.selection?.part === part) visit.selection = null;
      },
      choose: (yes, always, cx) => { if (always) rememberOnline(); this.online = yes; cx.spawn(cx => this.draw(visit, cx)); },
    }, t).on_scroll_wheel(follow).on_mouse_down("left", follow)
      .on_mouse_move((e, cx) => { if (e.pressed_button === "left") this.followScroll(cx); }));
  }

  render(cx, around = body => body) {
    this.inbox.run(cx);
    const t = theme(), visit = this.visit;
    if (visit?.parts) {
      visit.layout.applyReveal();
      if (visit.layout.pendingReveal) this.followScroll(cx);
    }
    this.noticeRemote(cx);
    const surface = v_flex().id("viewer").size_full().min_h(0)
      .bg(t.background).text_color(t.foreground).text_size(13).track_focus(this.focus)
      .on_mouse_down("left", (_e, cx) => this.clicked(cx))
      .on_mouse_down("right", (_e, cx) => this.clicked(cx));
    return editorShortcuts(surface, cx => this.save(cx), cx => this.toggleMode(cx), cx => {
      if (visit?.mode === "preview" && visit.selection?.text) cx.write_to_clipboard(visit.selection.text);
    })
      .child(this.header(t))
      .child(around(v_flex().flex_1().min_w(0).h_full()
        .when(Boolean(this.host.popout), el => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation()))
        .child(this.body(t)), t));
  }
}

// Herdr never renders a hidden copy, so a doc in another tab can't see focus leave and come
// back. Every copy of this mod records where focus is when it renders (Doc.render), and a view
// that finds the count moved since its own last render knows focus went elsewhere meanwhile.
let focusAt, focusMoves = 0;
export function noticeFocus() {
  const f = focused(), at = `${f?.space} ${f?.tab} ${f?.pane ?? f?.terminal}`;
  if (at !== focusAt) { focusAt = at; focusMoves++; }
  return focusMoves;
}

// HTML may open outside Herdr; every other file shows in the viewer.
export function openInViewer(path, on, cx, show) {
  if (PAGE.test(path)) cx.spawn(async cx => { if (!await openPage(path, on, cx)) { show(cx); cx.notify(); } });
  else show(cx);
  cx.notify();
}
