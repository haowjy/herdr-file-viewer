// The Files panel's right-click menu: props.menu = { path, on, dir }.
// Always 3 rows: viewer-files sizes the popup by that (popups need a height).
import { View, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, closeOverlay } from "herdr";
import { PAGE } from "./paths.js";
import { openAny, openDoc } from "./pages.js";
import { copyPath } from "./ui.js";

export default class Menu extends View {
  init(p) { this.p = p; }

  items() {
    const { path, on, dir } = this.p.menu, copy = { icon: "copy", label: "Copy path", run: cx => copyPath(cx, path) };
    if (dir) return [{ icon: "split-right", label: "Open in this tab", run: () => openDoc(path, on, "split", true) },
      { icon: "folder", label: "Open in new tab", run: () => openDoc(path, on, "tab", true) }, copy];
    if (PAGE.test(path)) return [{ icon: "globe", label: "Open in browser", run: () => openAny(path, on) },
      { icon: "file-text", label: "Show source", run: () => openDoc(path, on) }, copy];
    return [{ icon: "split-right", label: "Open in this tab", run: () => openDoc(path, on, "split") },
      { icon: "file-text", label: "Open in new tab", run: () => openDoc(path, on, "tab") }, copy];
  }

  render() {
    const t = theme(), items = this.items();
    return v_flex().id("viewer-menu").w_full().h(items.length * 30 + 8).p(4).bg(t.popover).text_size(13)
      .children(items.map((it, i) => h_flex().id(`menu-${i}`).h(30).px(8).gap(9).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { const done = it.run(cx); cx.spawn(async () => { await done; closeOverlay(this.p.overlay); }); }) // close once opened
        .child(svg(`mods/viewer/icons/${it.icon}.svg`).size(14).text_color(t.muted))
        .child(it.label)));
  }
}
