// Herdr's Files panel, cloned so clicks open files inside the panel's viewer (`files-doc`),
// HTML pages open in the browser, PDFs open in the system app, and right-click shows the viewer menu.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, VirtualListScrollHandle, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme, settings, window, layout, props, openOverlay, run } from "herdr";
import { pasteInto, pasteKey } from "./clipboard.js";

// HTML pages and PDFs go through the viewer's one-row popup; right-click opens the viewer's
// 3-row menu (a popup needs its height up front). Everything else opens inside the panel viewer.
const PAGE = /\.html?$/i, PDF = /\.pdf$/i;
const OPEN_PANEL = "viewer.open-panel";
const popup = (props, rows) => openOverlay({ kind: "popup", at: "pointer", width: 230, height: rows * 30 + 8, mod: "viewer", props });
const menu = (path, on, dir) => popup({ menu: { path, on, dir } }, 3);

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const PER_FOLDER = 500, TOTAL = 5000, ROW_HEIGHT = 28, WATCH_INTERVAL = 2000;
const repoRoots = new Map();

async function repoRoot(context) {
  const { cwd, on } = context;
  const id = JSON.stringify([on, cwd]), cached = repoRoots.get(id);
  if (cached?.until > Date.now()) return cached.root;
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
  const root = top?.code === 0 ? top.stdout.trim() : null;
  // Expire negative lookups too: a folder may become a repo after git init.
  if (repoRoots.size >= 128) repoRoots.delete(repoRoots.keys().next().value);
  repoRoots.set(id, { root, until: Date.now() + 60000 });
  return root;
}

function filesStack(node, visible = true) {
  visible &&= !node?.hidden;
  if (node?.id === "panel-body") return visible && node.active === "files";
  for (const child of node?.children ?? []) {
    const files = filesStack(child, visible && (node.type !== "stack" || child.id === node.active));
    if (files !== undefined) return files;
  }
}

function sameMarks(a, b) {
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(path => a[path] === b[path]);
}

// Each folder's entries ({name, dir}), listed in one process for all of them: a remote
// refresh with folders open is one round trip. `folders`: [{path, selected}], where
// selected names an entry kept even past the 500-entry cut.
async function directories(folders, on) {
  const windowsDirectory = async path => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  const windows = async () => { const out = []; for (const { path } of folders) out.push(await windowsDirectory(path)); return out; };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windows();
  // Per folder: kind/name pairs, then "e" and whether it was a folder.
  const script = 'while [ "$#" -gt 1 ]; do d=$1; s=$2; shift 2; n=0; if [ -n "$s" ] && [ -f "$d/$s" ]; then printf "f\\0%s\\0" "$s"; n=1; fi; for p in "$d"/* "$d"/.[!.]* "$d"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; if [ "$name" = .git ] || [ "$name" = "$s" ]; then continue; fi; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; if [ -d "$d" ]; then printf "e\\0ok\\0"; else printf "e\\0no\\0"; fi; done';
  let r;
  try { r = await exec("sh", ["-c", script, "files", ...folders.flatMap(({ path, selected }) => [path, selected ?? ""])], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windows();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  let entries = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] !== "e") { entries.push({ name: fields[i + 1], dir: fields[i] === "d" }); continue; }
    if (fields[i + 1] !== "ok") throw new Error(r.stderr || "Cannot list this folder");
    out.push(entries);
    entries = [];
  }
  if (out.length !== folders.length) throw new Error("Cannot list this folder");
  return out;
}

export default class Files extends View {
  init(_p, cx) {
    this.saved = new Map();
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.docked = props()?.bare === true;
    this.lastClick = null;
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
  }

  // No timer: Herdr renders this copy when what it reads changes (focus, layout, the window)
  // and never while it is hidden, so render notices the panel shown again, the window back,
  // or the person moving to another pane; a local folder's watch reports changes between.
  // A remote folder has no watch and refreshes on those, at most once per pollAt.
  notice() {
    const active = window()?.active !== false, f = focused(), pane = f?.pane ?? f?.terminal ?? null;
    const was = this.seen ?? {};
    this.seen = { active, pane };
    const context = this.context;
    if (!this.visible()) return false;
    if (!this.showing || key() !== context?.key) return true;
    if (!active) return false;
    if (!was.active) {
      if (context.dirtyAt || !context.watch) context.catchUp = true;
      return Boolean(context.catchUp);
    }
    return pane !== was.pane && !context.watch && Date.now() >= context.pollAt;
  }

  wake(cx) {
    const context = this.context;
    if (!this.visible()) return this.hide();
    const where = location();
    if (!this.showing || JSON.stringify(where) !== context?.key) {
      if (this.showing === false && context) context.catchUp = true;
      this.showing = true;
      return this.refresh(cx, where);
    }
    if (window()?.active === false) {
      if (context.dirtyAt) context.catchUp = true;
      return;
    }
    if (this.loading) return; // its end wakes again
    const now = Date.now();
    if (context.catchUp || context.dirtyAt) {
      if (now >= context.watchAt) return this.refresh(cx, where);
      this.due ??= cx.timer.after(context.watchAt - now, cx => { this.due = null; this.wake(cx); });
      return;
    }
    if (!context.watch && now >= context.pollAt) this.refresh(cx, where);
  }

  // Hidden: stop the watch; showing it again relists.
  hide() {
    const watch = this.context?.watch;
    if (this.context) this.context.watch = null;
    watch?.pending?.cancel();
    if (this.showing) this.showing = false;
  }

  visible() {
    return window()?.visible === true && (!this.docked || (filesStack(layout()) ?? true));
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.context === context) {
            context.dirtyAt = Date.now() + 1;
            this.wake(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return !!context && this.context === context && this.visible() && key() === context.key;
  }

  // List these folders (paths under the root, "" for the root) in one call and keep what changed.
  async loadFolders(paths, context, limit) {
    const { on, cwd: root } = context;
    const selected = this.selected ?? "";
    const cut = selected.lastIndexOf("/");
    const pick = path => (cut < 0 ? "" : selected.slice(0, cut)) === path ? selected.slice(cut + 1) : "";
    const listed = await directories(paths.map(path => ({ path: path ? under(root, path) : root, selected: pick(path) })), on);
    if (!this.current(context)) return;
    paths.forEach((path, i) => {
      if (path && !this.folders.has(path)) return;
      const entries = listed[i];
      const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
      const sorted = entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used)))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      const old = this.entries.get(path);
      if (!old || old.length !== sorted.length || sorted.some((entry, i) => entry.name !== old[i].name || entry.dir !== old[i].dir)) {
        this.entries.set(path, sorted);
        this.tree = null;
        limit.changed = true;
      }
      if (entries.length > PER_FOLDER || used + entries.length > TOTAL) limit.value = true;
    });
  }

  refresh(cx, where = location()) {
    if (!this.visible()) return;
    const next = JSON.stringify(where);
    const { cwd, on } = where;
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, ...where, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.error = null; this.limited = false; this.tree = null;
      this.loading = false;
      this.selected = null; this.reveal = false; this.lastClick = null;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      if (visiting) cx.notify();
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    const initial = !this.entries.has(""), error = this.error, limited = this.limited;
    const limit = { value: false };
    if (visiting) cx.notify();
    let marksChanged = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        await this.loadFolders(["", ...this.folders], context, limit);
        if (!this.current(context)) return;
        const root = await repoRoot(context);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (root) {
          const scan = await repoStatus(root, on, request, cx, () => this.current(context));
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = Math.max(watchAt, Date.now() + WATCH_INTERVAL);
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now() + WATCH_INTERVAL;
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        marksChanged = !sameMarks(this.marks, marks);
        if (marksChanged) this.marks = marks;
        this.error = null;
        this.limited = limit.value;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) {
          this.loading = false;
          if (this.current(context) && (initial || limit.changed || marksChanged || this.error !== error || this.limited !== limited)) cx.notify();
          if (this.current(context) && (context.dirtyAt || context.catchUp)) this.wake(cx);
        }
      }
    });
  }

  toggle(path, cx) {
    this.tree = null;
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          const limit = { value: this.limited };
          try {
            await this.loadFolders([path], context, limit);
            if (this.current(context)) this.limited = limit.value;
          }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  keyDown(e, cx) {
    const rows = this.flatRows();
    const at = this.selected ? rows.findIndex(row => row.path === this.selected) : -1;
    const row = rows[at];
    if (pasteKey(e)) {
      cx.stop_propagation();
      const folder = row?.entry.dir ? row.path : row?.parent ?? "";
      const context = this.context;
      if (!context?.cwd) return;
      cx.spawn(async cx => {
        const names = await pasteInto(folder ? under(context.cwd, folder) : context.cwd, context.on, true);
        if (!names.length || !this.current(context)) return;
        if (folder) {
          this.folders.add(folder);
          this.tree = null;
        }
        this.selected = folder ? under(folder, names.at(-1)) : names.at(-1);
        this.reveal = true;
        context.catchUp = true;
        context.watchAt = 0;
        this.wake(cx);
        cx.notify();
      });
      return;
    }
    if (e.modifiers.platform || e.modifiers.control || e.modifiers.alt) return;
    if ((e.key === "up" || e.key === "down") && rows.length) {
      this.selected = rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === "up" ? -1 : 1)))].path;
      this.reveal = true;
    } else if (e.key === "left" && row) {
      if (this.folders.has(row.path)) this.toggle(row.path, cx);
      else if (row.parent) { this.selected = row.parent; this.reveal = true; }
    } else if (e.key === "right" && row?.entry.dir) {
      if (!this.folders.has(row.path)) this.toggle(row.path, cx);
      else if (rows[at + 1]?.parent === row.path) { this.selected = rows[at + 1].path; this.reveal = true; }
    } else if (e.key === "enter" && row) this.activate(row, 1, cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  openInPanel(path) {
    if (!this.current(this.context)) return;
    globalThis[Symbol.for(OPEN_PANEL)] = { path: under(this.root, path), on: this.on ?? null, space: this.context.space };
    run("layout.select", { stack: "panel-body", child: "files-doc" });
    // This hides the list, and a hidden copy isn't rendered: coming back relists it.
    this.hide();
  }

  flatRows() {
    if (this.tree) return this.tree;
    const out = [];
    const add = (parent, depth) => {
      if (depth > 40) return;
      for (const entry of this.entries.get(parent) ?? []) {
        if (out.length >= TOTAL) break;
        const path = parent ? under(parent, entry.name) : entry.name;
        const open = entry.dir && this.folders.has(path);
        out.push({ path, entry, parent, depth, open });
        if (open) add(path, depth + 1);
      }
    };
    add("", 0);
    return this.tree = out;
  }

  activate({ path, entry }, clicks, cx) {
    this.selected = path;
    this.reveal = false;
    if (entry.dir) {
      if (clicks > 1) run("pane.split", { direction: "right", mod: "viewer", props: { dir: under(this.root, path), on: this.on ?? null } });
      else this.toggle(path, cx);
    } else if (clicks === 1) {
      if (PAGE.test(path) || PDF.test(path)) popup({ open: { path: under(this.root, path), on: this.on ?? null } }, 1);
      else this.openInPanel(path);
      cx.notify();
    }
  }

  row({ path, entry, depth, open }, t) {
    const mark = this.marks[under(this.root, path)];
    return h_flex().id(`file-${path}`).h(ROW_HEIGHT).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
      .when(path === this.selected, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .when(entry.dir, el => el.tooltip("Double-click to open in a viewer · right-click for options"))
      .child(entry.dir ? svg(`mods/viewer-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(svg(`mods/viewer-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child(entry.name))
      .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark)));
  }

  render(cx) {
    if (this.notice() && !this.queued) {
      this.queued = true; // cx.notify() throws inside render
      cx.timer.after(0, cx => { this.queued = false; this.wake(cx); });
    }
    const rows = this.flatRows(), id = "files-tree", context = this.context;
    if (this.reveal) {
      const i = rows.findIndex(row => row.path === this.selected);
      if (i >= 0) {
        const range = this.visibleRange;
        if (range?.rows !== rows || i < range.start || i >= range.end) this.scroll.scroll_to_item(i, "center");
        this.reveal = false;
      }
    }
    const t = theme();
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .track_focus(this.focus).on_mouse_down("left", () => this.focus.focus())
      .on_key_down((e, cx) => this.keyDown(e, cx))
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.root?.split(/[\\/]/).pop() ?? "")))
      .child(v_flex().flex_1().min_h(0).px(6)
        .when(rows.length > 0, el => el.child(div().relative().flex_1().min_h(0)
          .child(v_virtual_list(id, rows.length, ROW_HEIGHT, i => rows[i].path,
            ({ start, end }) => {
              // GPUI asks for one representative row before it asks for the viewport.
              if (end - start > 1) this.visibleRange = { rows, start, end };
              return rows.slice(start, end).map(row => this.row(row, t));
            })
            .size_full().track_scroll(this.scroll)
            .on_item_click((path, cx) => {
              if (!this.current(context)) return;
              const row = this.flatRows().find(r => r.path === path);
              if (!row) return;
              this.focus.focus();
              // The list reports a key but no mouse click count.
              const now = Date.now(), last = this.lastClick;
              const twice = last?.path === path && now - last.at <= 450;
              this.lastClick = twice ? null : { path, at: now };
              this.activate(row, twice ? 2 : 1, cx);
            })
            .on_item_secondary_click((path, _e, cx) => {
              if (!this.current(context)) return;
              const row = this.flatRows().find(r => r.path === path);
              if (!row) return;
              cx.stop_propagation();
              menu(under(this.root, path), this.on ?? null, row.entry.dir);
            }))
          .child(Scrollbar.vertical(id).viewport_from_layout().absolute().right(0).top(0).bottom(0).w(9))))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))));
  }
}
