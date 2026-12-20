// Docs, read in Herdr. What a copy of this mod is, named by its props:
// - file:    a doc tab (`tab.new {mod: "viewer", props: {file, on, line?}}`): a file and its folder;
// - dir:     the same, opened on a folder (its README shown, if it has one);
// - empty:   a doc tab with no file yet ({dir, on, empty: true}): the folder's list and a
//            blank body, no README opened; dir: null falls back to that machine's home.
//            The + menu's Doc… makes one directly;
// - panel:    the Files-panel viewer (`{panel: true}`): compact header, no folder list;
// - docWindow: a file popped out of the Files panel into a floating window;
// - notes:    the per-space scratchpad (`{notes: true}` in the sidebar, or with `overlay` in a floating window);
// - menu:    the Files panel's right-click menu ({path, on, dir});
// - diagram: a window to zoom and pan one Mermaid diagram ({image, w, h, title});
// - open:    no view: open {path, on} as a click would, then close (HTML pages);
// - nothing: the open popup (`mod.open:viewer`): what the focused terminal printed;
//            Enter opens in this tab, ⌘Enter in a new one. With `query` (the addons' Cmd-P
//            picker hands over a path, URL or search), it starts with that text.
// HTML pages and localhost URLs open in the browser; on another machine through an ssh tunnel.
import { View, div } from "gpui-kit";
import { props, closeOverlay, theme } from "herdr";
import DocTab from "./doc-tab.js";
import DocWindow from "./doc-window.js";
import PanelDoc from "./panel-doc.js";
import Notes, { NotesWindow } from "./notes.js";
import Picker from "./picker.js";
import Diagram from "./diagram.js";
import Menu from "./menu.js";
import { openAny } from "./pages.js";
import { noticeFocus } from "./viewer.js";

export default class Doc extends View {
  // A view only sets itself up in init and starts its work (`start`) from its first render.
  // Herdr can run init inside another view's call (a menu click opening a tab), and host calls
  // belong to the view whose call made them: work started there would end when that view
  // closes (see .context/CONTEXT.md, "Whose host calls").
  init(_p, cx) {
    const p = props() ?? {}; // the root reads its props; nested views get them from here
    // Close after opening: a page may wait on its server or tunnel, and a closed popup's work may stop.
    if (p.open) {
      this.opening = p.open;
      return;
    }
    const Mode = p.notes ? (p.overlay ? NotesWindow : Notes)
      : p.docWindow ? DocWindow : p.panel ? PanelDoc
      : p.file || p.dir || p.empty ? DocTab : p.menu ? Menu : p.diagram ? Diagram : Picker;
    // Herdr only calls close on the root; a retained child would hide its close method.
    this.view = new Mode();
    this.view.init(p, cx);
  }
  async close(cx) {
    if (this.view?.close) await this.view.close(cx);
  }
  start(cx) {
    const p = props() ?? {};
    if (!this.opening) return this.view.start?.(cx);
    cx.spawn(async cx => {
      await openAny(this.opening.path, this.opening.on);
      if (p.overlay) closeOverlay(p.overlay);
    });
  }
  render(cx) {
    noticeFocus();
    if (!this.started) {
      this.started = true;
      cx.timer.after(0, cx => this.start(cx));
    }
    if (this.view) return this.view.render(cx);
    const t = theme(); // the open popup, while a page's server or tunnel comes up
    return div().size_full().px(10).flex().items_center().bg(t.popover).text_size(12).text_color(t.dim).truncate()
      .child(`Opening ${this.opening.path.split("/").pop()}…`);
  }
}
