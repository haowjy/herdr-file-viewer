// Controls every view of the mod draws the same way.
import { div, svg } from "gpui-kit";
import { notify } from "herdr";
import { DOC, PAGE, tilde } from "./paths.js";

/** Which icon in icons/ a path (or URL) gets. */
export const iconFor = (path, dir) => dir ? "folder" : /^https?:/i.test(path) || PAGE.test(path) ? "globe" : DOC.test(path) ? "file-text" : "file";

const FILL = { raised: "raised", strong: "solid" };

/** A button: an icon (square) or a label. look: quiet (toolbar), raised, strong (the primary action).
 *  A press never reaches what's under it, so it can't start a drag or pick a row. */
export function button(id, { icon, label, tip, look = "quiet" }, action, t) {
  const el = div().id(id).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_size(12)
    .when(look !== "quiet", e => e.bg(t[FILL[look]]))
    .text_color(look === "strong" ? t.solid_foreground : look === "quiet" ? t.muted : t.foreground)
    .hover(s => s.bg(look === "strong" ? t.accent : t.hover).text_color(look === "strong" ? t.solid_foreground : t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); action(cx); });
  const sized = icon ? el.size(26).child(svg(`mods/viewer/icons/${icon}.svg`).size(15)) : el.h(24).px(8).child(label);
  return tip ? sized.tooltip(tip) : sized;
}

/** The green dot of something running. */
export const dot = t => div().size(7).rounded(4).flex_none().bg(t.ansi2);

export function copyPath(cx, path) {
  cx.write_to_clipboard(path);
  notify({ title: "Path copied", body: path, level: "success", timeout: 2000 });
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
