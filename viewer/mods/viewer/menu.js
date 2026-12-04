// The Files panel's right-click menu: props.menu = { path, on, dir }.
// Always 3 rows: viewer-files sizes the popup by that (popups need a height).
import { svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, closeOverlay, openOverlay, appHome } from "herdr";
import { PAGE } from "./paths.js";
import { openAny, openDoc, openUrl } from "./pages.js";
import { imageUrl } from "./image.js";
import { copyPath } from "./ui.js";
import { copyImage } from "./clipboard.js";

let noteMenu;
let nextMenu = 0;

export function openNoteMenu(choose) {
  const id = ++nextMenu;
  noteMenu = { id, choose };
  openOverlay({ kind: "popup", at: "pointer", width: 170, height: 2 * 30 + 8,
    mod: "viewer", props: { menu: { note: id } } });
}

export default class Menu {
  init(p) { this.p = p; }

  items() {
    const menu = this.p.menu, image = menu.image;
    // The viewer sends the image payload nested under `image`; fall back to the flat shape used by files.
    const path = image ? image.path : menu.path;
    const on = image ? image.on : menu.on;
    const { dir } = menu;
    const copy = { icon: "copy", label: "Copy path", run: cx => copyPath(cx, path) };
    // Three rows, like the file menu: the popup's height is fixed when it opens.
    if (image) return image.url
      ? [{ icon: "copy", label: "Copy image", run: async () => {
          const pic = await imageUrl(path);
          await copyImage(`${appHome()}/${pic.path}`, null);
        } },
        { icon: "copy", label: "Copy image URL", run: cx => copyPath(cx, path) },
        { icon: "globe", label: "Open in browser", run: () => openUrl(path, on) }]
      : [{ icon: "copy", label: "Copy image", run: () => copyImage(path, on) },
        copy,
        { icon: "split-right", label: "Open in new tab", run: () => openDoc(path, on, "tab") }];
    if (dir) return [{ icon: "split-right", label: "Open in this tab", run: () => openDoc(path, on, "split", true) },
      { icon: "folder", label: "Open in new tab", run: () => openDoc(path, on, "tab", true) }, copy];
    if (PAGE.test(path)) return [{ icon: "globe", label: "Open in browser", run: () => openAny(path, on) },
      { icon: "file-text", label: "Show source", run: () => openDoc(path, on) }, copy];
    return [{ icon: "split-right", label: "Open in this tab", run: () => openDoc(path, on, "split") },
      { icon: "file-text", label: "Open in new tab", run: () => openDoc(path, on, "tab") }, copy];
  }

  close() {
    if (noteMenu?.id === this.p.menu.note) noteMenu = null;
  }

  render() {
    const t = theme(), note = noteMenu?.id === this.p.menu.note ? noteMenu : null;
    const items = this.p.menu.note ? [{ label: "Rename" }, { label: "Delete" }] : this.items();
    return v_flex().id("viewer-menu").w_full().h(items.length * 30 + 8).p(4).bg(t.popover).text_size(13)
      .children(items.map((it, i) => h_flex().id(`menu-${i}`).h(30).px(8).gap(9).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (this.p.menu.note) {
            closeOverlay(this.p.overlay);
            note?.choose(i);
          } else {
            const done = it.run(cx);
            cx.spawn(async () => { await done; closeOverlay(this.p.overlay); });
          }
        })
        .when(it.icon, el => el.child(svg(`mods/viewer/icons/${it.icon}.svg`).size(14).text_color(t.muted)))
        .child(it.label)));
  }
}
