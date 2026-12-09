// Context menus: consistent Copy -> Open -> Manage order, with Copy path always first.
// A popup's height is fixed when it opens, so each opener sizes it by the menu's row count:
// files 4 (viewer-files and `openFileMenu` size theirs up front), folders and images 3, notes 4.
import { svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, closeOverlay, openOverlay, appHome } from "herdr";
import { PAGE } from "./paths.js";
import { download, openAny, openDoc, openUrl } from "./pages.js";
import { imageUrl } from "./image.js";
import { copyPath } from "./ui.js";
import { copyImage } from "./clipboard.js";

/** The right-click menu of a file or folder in a list. */
export function openFileMenu(path, on, dir) {
  openOverlay({ kind: "popup", at: "pointer", width: 230, height: (dir ? 3 : 4) * 30 + 8, mod: "viewer",
    props: { menu: { path, on, dir } } });
}

let noteMenu;
let nextMenu = 0;

export function openNoteMenu(path, choose) {
  const id = ++nextMenu;
  noteMenu = { id, path, choose };
  openOverlay({ kind: "popup", at: "pointer", width: 200, height: 4 * 30 + 8,
    mod: "viewer", props: { menu: { note: id } } });
}

export default class Menu {
  init(p) { this.p = p; }

  items(note) {
    const menu = this.p.menu;
    if (menu.note) {
      const path = note?.path;
      return [
        { icon: "copy", label: "Copy path", run: cx => path && copyPath(cx, path) },
        { icon: "file-text", label: "Open in new tab", note: "tab" },
        { icon: "pencil", label: "Rename", note: "rename" },
        { icon: "trash", label: "Delete", note: "trash" },
      ];
    }
    const image = menu.image;
    // The viewer sends the image payload nested under `image`; fall back to the flat shape used by files.
    const path = image ? image.path : menu.path;
    const on = image ? image.on : menu.on;
    const { dir } = menu;
    const copy = { icon: "copy", label: "Copy path", run: cx => copyPath(cx, path) };
    // Three rows: the inline-image popups in viewer.js are sized for three.
    if (image) return image.url
      ? [{ icon: "copy", label: "Copy image URL", run: cx => copyPath(cx, path) },
        { icon: "copy", label: "Copy image", run: async cx => {
          const pic = await imageUrl(path, cx);
          await copyImage(`${appHome()}/${pic.path}`, null, cx);
        } },
        { icon: "globe", label: "Open in browser", run: cx => openUrl(path, on, cx) }]
      : [copy,
        { icon: "copy", label: "Copy image", run: cx => copyImage(path, on, cx) },
        { icon: "image", label: "Open in new tab", run: () => openDoc(path, on, "tab") }];
    if (dir) return [copy,
      { icon: "split-right", label: "Open in this tab", run: () => openDoc(path, on, "split", true) },
      { icon: "folder", label: "Open in new tab", run: () => openDoc(path, on, "tab", true) }];
    const save = { icon: "download", label: "Download", run: cx => download(path, on, cx) };
    if (PAGE.test(path)) return [copy,
      { icon: "globe", label: "Open in browser", run: cx => openAny(path, on, cx) },
      { icon: "file-text", label: "Show source", run: () => openDoc(path, on) }, save];
    return [copy,
      { icon: "split-right", label: "Open in this tab", run: () => openDoc(path, on, "split") },
      { icon: "file-text", label: "Open in new tab", run: () => openDoc(path, on, "tab") }, save];
  }

  close() {
    if (noteMenu?.id === this.p.menu.note) noteMenu = null;
  }

  render() {
    const t = theme(), note = noteMenu?.id === this.p.menu.note ? noteMenu : null;
    const items = this.items(note);
    return v_flex().id("viewer-menu").w_full().h(items.length * 30 + 8).p(4).bg(t.popover).text_size(13)
      .children(items.map((it, i) => h_flex().id(`menu-${i}`).h(30).px(8).gap(9).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (it.note) {
            closeOverlay(this.p.overlay);
            note?.choose(it.note);
          } else {
            // run gets the task's cx: an open may wait on a tunnel before it reaches the browser.
            cx.spawn(async cx => { try { await it.run(cx); } finally { closeOverlay(this.p.overlay); } });
          }
        })
        .when(it.icon, el => el.child(svg(`mods/viewer/icons/${it.icon}.svg`).size(14).text_color(t.muted)))
        .child(it.label)));
  }
}
