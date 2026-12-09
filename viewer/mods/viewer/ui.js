// Controls every view of the mod draws the same way.
import { div, svg } from "gpui-kit";
import { h_flex, Input } from "gpui-base";
import { notify } from "herdr";
import { DOC, PAGE, IMG, tilde } from "./paths.js";
import { inputClipboard } from "./shortcuts.js";

/** Work handed to a view by other views or by shared tasks (folder watches, a shared
 *  buffer), run in a task the view owns. A retained `init` cx follows whichever view is
 *  running: used from another view's call it redraws that view and its tasks die with it.
 *  A task's cx stays bound to the view that started it, so `post` wakes the view through
 *  one, and the view's next render (a call of its own) starts the work. That cx comes from a
 *  timer the first render starts, not from `init`: a view opened by another view's click is
 *  set up inside that click, and what it starts there ends when that view closes. A hidden
 *  view doesn't render, so its work waits until it is shown. Same key: the later work replaces
 *  the earlier. */
export class Inbox {
  #due = new Map();
  #own;
  #owning = false;
  #ringing = false;
  /** Safe from any call, a render included. */
  post(key, work) {
    this.#due.set(key, work);
    const own = this.#own;
    if (!own || this.#ringing) return;
    // cx.notify() throws during any view's render, and post can run in one (a view that
    // leaves on a space switch saves, and its buffer tells every view): ring from a timer.
    // Only the running view or no view may own a timer, so no view owns this one.
    this.#ringing = true;
    own.timer.after(0, () => { this.#ringing = false; own.notify(); }, { owner: null });
  }
  /** Call from render. */
  run(cx) {
    if (!this.#owning) {
      this.#owning = true;
      cx.timer.after(0, cx => {
        this.#own = cx;
        if (this.#due.size) cx.notify();
      });
    }
    if (!this.#due.size) return;
    const due = [...this.#due.values()];
    this.#due.clear();
    cx.timer.after(0, cx => { for (const work of due) work(cx); });
  }
}

/** Which icon in icons/ a path (or URL) gets. */
export const iconFor = (path, dir) => dir ? "folder" : /^https?:/i.test(path) || PAGE.test(path) ? "globe" : DOC.test(path) ? "file-text" : IMG.test(path) ? "image" : "file";

const FILL = { raised: "raised", strong: "solid" };

/** An icon or label button: quiet (toolbar), raised or strong (primary action). */
export function button(id, { icon, label, tip, look = "quiet" }, action, t) {
  const el = div().id(id).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_size(12)
    .when(look !== "quiet", e => e.bg(t[FILL[look]]))
    .text_color(look === "strong" ? t.solid_foreground : look === "quiet" ? t.muted : t.foreground)
    .hover(s => s.bg(look === "strong" ? t.accent : t.hover).text_color(look === "strong" ? t.solid_foreground : t.foreground))
    .on_click((_e, cx) => { cx.stop_propagation(); action(cx); });
  const sized = icon ? el.size(26).child(svg(`mods/viewer/icons/${icon}.svg`).size(15)) : el.h(24).px(8).child(label);
  return tip ? sized.tooltip(tip) : sized;
}

/** A panel, doc window or Notes header's Open as tab. */
export const openAsTabButton = (action, t) => button("open-as-tab", { icon: "move-to-tab", tip: "Open as tab" }, action, t);

/** The green dot of something running. */
export const dot = t => div().size(7).rounded(4).flex_none().bg(t.ansi2);

export function copyPath(cx, path) {
  cx.write_to_clipboard(path);
  notify({ title: "Path copied", body: path, level: "success", timeout: 2000 });
}

export function searchField(state, t) {
  return inputClipboard(
    h_flex().flex_1().min_w(0).h_full().px(8).gap(6).items_center().rounded(7).border_1().border_color(t.input).bg(t.background)
      .child(svg("mods/viewer/icons/search.svg").size(13).flex_none().text_color(t.dim))
      .child(Input.new(state).flex_1().h_full().text_size(12)),
    state);
}

/** A folder as clickable segments, `~`-folded, the last `keep` shown (the rest behind "…").
 *  `current` is drawn brighter; a click calls `go(folder, cx)`. */
export function crumbs(dir, on, { key, keep, current, go }, t) {
  const shown = tilde(dir, on).split("/").filter(Boolean);
  const abs = dir.split("/").filter(Boolean), skip = abs.length - shown.length; // folded into "~"
  const from = Math.max(0, shown.length - keep), out = [];
  const seg = (name, i) => {
    const target = "/" + abs.slice(0, skip + i + 1).join("/");
    return div().id(`${key}-${i}`).px(3).rounded(4).flex_none().cursor_pointer().text_color(target === current ? t.foreground : t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tilde(target, on))
      .on_click((_e, cx) => { go(target, cx); cx.notify(); }).child(name);
  };
  const sep = () => div().flex_none().text_color(t.dim).child("/");
  if (from > 0) out.push(seg("…", from - 1), sep());
  shown.slice(from).forEach((name, j) => out.push(...(j ? [sep()] : []), seg(name, from + j)));
  return out;
}
