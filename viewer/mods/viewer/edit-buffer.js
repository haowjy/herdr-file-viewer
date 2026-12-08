import { createHash, randomUUID } from "crypto";
import * as fs from "fs/promises";
import { exists, readFile, unlink } from "fs/promises";
import { appHome, exec, notify, readTextFile, writeTextFile } from "herdr";
import { basename } from "./paths.js";

const message = error => error?.message ?? String(error);
// Herdr does not give stale writes or the 1 MiB read cap machine-readable codes.
const staleWrite = error => message(error).includes("The file changed outside Herdr.");
const tooLargeError = error => /Text file exceeds 1 MiB/i.test(message(error));
const buffers = new Map();

function formatSize(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function fileSize(path, on) {
  // Herdr's fs.stat (where the build has it) reads only under home; python3 covers the rest.
  // A path outside home throws at the call (Herdr checks the grant before the promise).
  let local = null;
  if (!on && typeof fs.stat === "function") try { local = await fs.stat(path); } catch { /* python3 below */ }
  if (local) return local.size || null;
  const r = await exec("python3", ["-c", "import os,sys; print(os.stat(sys.argv[1]).st_size)", path], { on }).catch(() => null);
  const bytes = Number(r?.code === 0 ? r.stdout.trim() : NaN);
  return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}

async function readErrorFor(error, path, on) {
  if (tooLargeError(error)) {
    const bytes = await fileSize(path, on);
    const size = bytes ? `This file is ${formatSize(bytes)}` : "This file is over 1 MiB";
    return { text: `${size}, which is too large to open here (1 MiB limit).`, tooLarge: true };
  }
  return { text: `Can't read file: ${message(error)}`, tooLarge: false };
}

// Herdr writes only local files. Elsewhere, compare and replace on that machine,
// sending the text through hc's stdin so size isn't bound by argv limits.
const REMOTE_WRITE = `import json, os, sys, tempfile
path = os.path.realpath(sys.argv[1])
data = json.loads(sys.stdin.buffer.read())
try:
    with open(path, encoding="utf-8", newline="") as f:
        current = f.read()
except FileNotFoundError:
    current = None
if current != data["expected"]:
    sys.exit("The file changed outside Herdr.")
try:
    mode = os.stat(path).st_mode & 0o7777
except FileNotFoundError:
    umask = os.umask(0)
    os.umask(umask)
    mode = 0o666 & ~umask
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".herdr-save-")
try:
    with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
        f.write(data["text"])
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, mode)
    if current is None:
        try:
            os.link(tmp, path)
        except FileExistsError:
            sys.exit("The file changed outside Herdr.")
        os.unlink(tmp)
    else:
        os.replace(tmp, path)
except BaseException:
    try:
        os.unlink(tmp)
    except FileNotFoundError:
        pass
    raise`;

// hc reports its own failures as JSON on stderr; the script's are its last line.
function hcError(stderr) {
  const last = stderr.trim().split("\n").at(-1) ?? "";
  try { return JSON.parse(last)?.error?.message ?? last; } catch { return last; }
}

/** writeTextFile that also writes on another machine (on: its name). */
async function writeFileOn(path, text, expected, on) {
  if (!on) return writeTextFile(path, text, expected);
  const payload = `${await backupDir("saves")}/${randomUUID()}.json`;
  await writeTextFile(payload, JSON.stringify({ expected, text }), null);
  try {
    const r = await exec("sh", ["-c", 'hc exec --on "$1" --timeout 60 -i -- python3 -c "$2" "$3" < "$4"',
      "save", on, REMOTE_WRITE, path, payload], { timeout: 70000 });
    if (r.code === 0) return;
    const error = new Error(hcError(r.stderr) || `Couldn't save on ${on}`);
    // A dropped link or timeout can land after the replace; if the file already holds
    // this text, the save happened, so don't leave the next save to report a conflict.
    if (!staleWrite(error) && await readTextFile(path, { on }).then(now => now === text, () => false)) return;
    throw error;
  } finally { await unlink(payload).catch(() => {}); }
}

async function backupDir(name) {
  const dir = `${appHome()}/data/${name}`;
  if (!await exists(dir)) {
    const result = await exec("mkdir", ["-p", "-m", "700", dir]);
    if (result.code !== 0) throw new Error(result.stderr.trim() || `Can't create ${dir}`);
  }
  return dir;
}

export class SavedFile {
  #views = new Set();
  #tail;
  #baseline;
  #text = "";
  #source = null;
  #dirty = false;
  #editorText = new WeakMap();
  #programmatic = new WeakMap();
  #idle;
  #autosave;
  #checkpoint;
  #draft;
  #removed = false;
  #saving = 0;
  #load;
  readError = null;
  tooLarge = false;
  saveError = null;
  conflict = false;

  constructor(path, on) {
    this.on = on;
    this.#at(path);
  }

  #at(path) {
    this.path = path;
    this.key = JSON.stringify([this.on, path]);
    const hash = createHash("sha256").update(this.key).digest("hex");
    this.draftPath = `${appHome()}/data/drafts/${hash}.json`;
  }

  static #file(path, on = null) {
    const key = JSON.stringify([on, path]);
    let file = buffers.get(key);
    if (!file) {
      file = new SavedFile(path, on);
      buffers.set(key, file);
    }
    return file;
  }

  static acquire(path, view, { on, allowMissing, prepareWrite } = {}) {
    const file = SavedFile.#file(path, on);
    file.#views.add(view);
    file.allowMissing ||= allowMissing;
    file.prepareWrite ??= prepareWrite;
    return file;
  }

  // Queue on buffer identity so writes queued during rename follow the file.
  static #serialize(files, action) {
    const pending = files.map(file => file.#tail).filter(Boolean);
    const task = (pending.length ? Promise.all(pending).then(action) : action()).finally(() => {
      for (const file of files) {
        file.#changed();
        if (file.#tail !== done) continue;
        file.#tail = undefined;
        if (!file.#views.size && buffers.get(file.key) === file) buffers.delete(file.key);
      }
    });
    const done = task.then(() => {}, () => {});
    for (const file of files) file.#tail = done;
    return task;
  }

  #queue(action) { return SavedFile.#serialize([this], action); }

  // Every view of this file redraws from it: tell them after each change, including
  // text another view typed. A view hears this through its Inbox.
  #changed() { for (const view of this.#views) view.wake?.(); }

  get writing() { return this.#saving > 0; }
  get missing() { return this.#baseline === null; }
  get removed() { return this.#removed; }
  get loaded() { return !this.#removed && this.#baseline !== undefined && !this.readError; }
  get value() { return this.#text; }
  get dirty() { return this.#dirty; }

  // The origin editor is authoritative until idle. Don't copy its text across
  // the bridge on each change; save, detach and focus also settle it.
  #capture() {
    if (!this.#source) return;
    this.#text = this.#source.value();
    this.#editorText.set(this.#source, this.#text);
    this.#source = null;
    this.#checkDirty();
    this.#changed();
  }

  #checkDirty() { this.#dirty = this.#baseline !== undefined && this.#text !== (this.#baseline ?? ""); }

  #setText(text) {
    this.#source = null;
    this.#text = text ?? "";
    this.#checkDirty();
    this.syncEditors();
  }

  attachEditor(editor) { this.#editorText.set(editor, this.#text); }

  detachEditor(editor) {
    if (editor === this.#source) this.#capture();
  }

  syncEditors() {
    this.#capture();
    for (const { editor } of this.#views) {
      if (!editor || this.#editorText.get(editor) === this.#text) continue;
      const { start, end } = editor.selected_range();
      const length = this.#text.length;
      this.#editorText.set(editor, this.#text);
      this.#programmatic.set(editor, this.#text);
      editor.set_value(this.#text);
      editor.set_selected_range({ start: Math.min(start, length), end: Math.min(end, length) });
    }
  }

  edited(editor, cx, autosave) {
    if (!this.loaded) return;
    // Some programmatic writes also raise change; inspect only those events.
    if (this.#programmatic.has(editor)) {
      const expected = this.#programmatic.get(editor);
      this.#programmatic.delete(editor);
      if (editor.value() === expected) return;
    }
    const wasDirty = this.#dirty;
    this.#dirty = true;
    this.#source = editor;
    this.#idle?.cancel();
    this.#idle = cx.timer.after(120, () => this.syncEditors());
    this.#checkpoint?.cancel();
    this.#checkpoint = cx.timer.after(2000, cx => cx.spawn(() => this.checkpoint()));
    this.#autosave?.cancel();
    this.#autosave = autosave ? cx.timer.after(800, cx => cx.spawn(() => this.flush())) : undefined;
    if (!wasDirty) this.#changed();
  }

  #cancelTimers() {
    this.#idle?.cancel();
    this.#autosave?.cancel();
    this.#checkpoint?.cancel();
  }

  release(view) {
    this.#views.delete(view);
    if (!this.#views.size) this.#cancelTimers();
    return this.#queue(async () => {
      if (this.#removed && buffers.get(this.key) !== this) return;
      if (!this.loaded) return;
      if (this.#views.size) this.syncEditors();
      await this.#keepDraft();
    });
  }

  static trash(path, action, on = null) {
    const file = SavedFile.#file(path, on);
    return file.#queue(async () => {
      await action();
      file.#capture();
      file.#cancelTimers();
      file.#removed = true;
      file.readError = "This file is gone";
      file.tooLarge = false;
      file.conflict = false;
      try {
        await file.#recoverDraft();
        file.#baseline = undefined;
        file.#checkDirty();
        buffers.delete(file.key);
      } catch (e) {
        file.#recoveryError(e);
        if (file.dirty) await file.#keepDraft();
      }
    });
  }

  static rename(path, next, action, on = null) {
    const from = SavedFile.#file(path, on), to = SavedFile.#file(next, on);
    return SavedFile.#serialize([from, to], async () => {
      const draft = await from.#getDraft(), displaced = await to.#getDraft();
      await action();
      from.#capture();
      to.#capture();
      const previous = from.draftPath;
      const displacedText = to.dirty ? to.value : displaced?.text;
      if (from.missing) { from.#baseline = ""; from.#checkDirty(); }
      const moved = from.loaded
        ? from.dirty ? { text: from.value, baseline: from.#baseline, time: Date.now() } : null
        : draft;
      buffers.delete(from.key);
      from.#at(next);
      buffers.set(from.key, from);
      // A view of a missing destination joins the renamed file, not a second buffer.
      to.#removed = true;
      to.#cancelTimers();
      for (const view of to.#views) {
        view.edit = from;
        from.#views.add(view);
      }
      to.#views.clear();
      from.#setText(from.value);
      from.#removed = false;
      from.#draft = displaced;
      try {
        if (displacedText !== undefined) await recover(next, displacedText);
        if (moved) await from.#storeDraft(moved);
        else await from.#removeDraft();
        if (draft) await unlink(previous);
      } catch (e) { from.#recoveryError(e); }
    });
  }

  async #getDraft() {
    if (this.#draft !== undefined) return this.#draft;
    if (!await exists(this.draftPath)) return this.#draft = null;
    const raw = await readFile(this.draftPath, "utf8");
    const draft = JSON.parse(raw);
    if (draft.path !== this.path || draft.on !== this.on || typeof draft.text !== "string"
      || !(draft.baseline === null || typeof draft.baseline === "string") || !Number.isFinite(draft.time))
      throw new Error(`Invalid draft: ${this.draftPath}`);
    return this.#draft = { ...draft, raw };
  }

  async #storeDraft({ text, baseline, time }) {
    const draft = { path: this.path, on: this.on, baseline, text, time };
    await backupDir("drafts");
    const raw = JSON.stringify(draft);
    await writeTextFile(this.draftPath, raw, this.#draft?.raw ?? null);
    this.#draft = { ...draft, raw };
  }

  async #writeDraft() {
    this.#capture();
    if (!this.dirty) { await this.#removeDraft(); return; }
    const text = this.value, baseline = this.#baseline;
    if (this.#draft?.text === text && this.#draft.baseline === baseline) return;
    await this.#storeDraft({ text, baseline, time: Date.now() });
  }

  async #removeDraft() {
    if (!this.#draft) return;
    await unlink(this.draftPath);
    this.#draft = null;
  }

  async #recoverDraft() {
    const draft = await this.#getDraft();
    const text = this.dirty ? this.value : this.#baseline === undefined ? draft?.text : undefined;
    if (text !== undefined) await recover(this.path, text);
    await this.#removeDraft();
  }

  #recoveryError(e) {
    notify({ level: "error", title: "Couldn't keep edits", body: `${this.path}: ${message(e)}`, timeout: 12000 });
  }

  async #keepDraft() {
    try { await this.#writeDraft(); }
    catch (e) { this.saveError = `Can't keep draft: ${message(e)}`; }
  }

  checkpoint() {
    return this.#queue(async () => { if (this.loaded) await this.#keepDraft(); });
  }

  load() {
    if (this.#load) return this.#load;
    const task = this.#load = this.#queue(async () => {
      if (this.#removed) return false;
      let text, error, tooLarge = false;
      try {
        text = await readTextFile(this.path, { on: this.on });
        if (text?.includes("\0")) error = "Not a text file";
        if (!error && this.#baseline === undefined) {
          const draft = await this.#getDraft();
          if (draft?.text === text) await this.#removeDraft();
          if (this.#draft) {
            this.#baseline = this.#draft.baseline;
            this.readError = null;
            this.tooLarge = false;
            this.conflict = text !== this.#baseline;
            this.#setText(this.#draft.text);
            return true;
          }
        }
        if (text === null && !this.allowMissing && !error) error = "This file is gone";
      } catch (e) {
        const info = await readErrorFor(e, this.path, this.on);
        error = info.text;
        tooLarge = info.tooLarge;
      }
      this.#capture();
      if (this.dirty && text !== this.value) {
        const before = this.conflict;
        if (text !== undefined) this.conflict = text !== this.#baseline;
        return this.conflict !== before;
      }
      const baseline = error ? undefined : text;
      if (this.readError === (error ?? null) && this.tooLarge === tooLarge && baseline === this.#baseline) return false;
      this.readError = error ?? null;
      this.tooLarge = tooLarge;
      this.saveError = null;
      this.#baseline = baseline;
      this.#setText(baseline);
      this.conflict = false;
      try { await this.#removeDraft(); }
      catch (e) { this.saveError = `Can't remove old draft: ${message(e)}`; }
      return true;
    });
    const clear = () => { this.#load = undefined; };
    task.then(clear, clear);
    return task;
  }

  discard() {
    return this.#queue(async () => {
      if (!this.loaded) return false;
      try {
        const text = this.conflict ? await readTextFile(this.path, { on: this.on }) : this.#baseline;
        this.#capture();
        if (this.conflict && this.dirty) await recover(this.path, this.value);
        await this.#removeDraft();
        this.readError = text === null && !this.allowMissing ? "This file is gone" : text?.includes("\0") ? "Not a text file" : null;
        this.tooLarge = false;
        this.#baseline = this.readError ? undefined : text;
        this.#setText(this.#baseline);
        this.saveError = null;
        this.conflict = false;
        return true;
      } catch (e) {
        this.saveError = `Can't discard edits: ${message(e)}`;
        return false;
      }
    });
  }

  flush({ overwrite = false } = {}) {
    this.#saving++;
    this.#changed();
    return this.#queue(async () => {
      try {
        if (!this.loaded) return;
        this.#capture();
        if (!this.dirty) { await this.#removeDraft(); return; }
        if (this.conflict && !overwrite) return;
        const text = this.value;
        await this.prepareWrite?.();
        const expected = overwrite ? await readTextFile(this.path, { on: this.on }) : this.#baseline;
        await writeFileOn(this.path, text, expected, this.on);
        this.#baseline = text;
        this.#checkDirty();
        this.conflict = false;
        this.saveError = null;
        await this.#writeDraft(); // rebase edits typed during the save
      } catch (e) {
        if (staleWrite(e) && this.dirty) this.conflict = true;
        else this.saveError = `Can't save: ${message(e)}`;
      } finally { this.#saving--; }
    });
  }
}

async function recover(file, text) {
  const dir = await backupDir("recovered");
  const name = basename(file).replace(/\.md$/i, "").slice(0, 60);
  const stamp = new Date().toISOString().replace(/:/g, "-");
  const path = `${dir}/${name}-${stamp}-${randomUUID().slice(0, 8)}.md`;
  await writeTextFile(path, text, null);
  notify({ title: "Draft kept in recovery", body: path, timeout: 12000 });
}
