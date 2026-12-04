// A file opened in a floating window (popped out from the Files panel).
import { div } from "gpui-kit";
import { closeOverlay } from "herdr";
import { basename } from "./paths.js";
import { button, copyPath } from "./ui.js";
import { openAsTab, openAsTabButton } from "./move-to-tab.js";
import { popoutButtons, popoutEscape, popoutFrame, popoutSize, POPOUT_HEADER } from "./popout.js";
import Viewer, { openInViewer } from "./viewer.js";

export default class DocWindow {
  init(p, cx) {
    this.overlay = p.overlay;
    this.big = Boolean(p.big);
    this.key = "viewer-doc";
    this.frame = popoutSize(this.key);
    this.resizeProps = () => {
      const visit = this.doc.visit;
      return { docWindow: true, file: visit?.file, on: visit?.on ?? this.doc.on ?? null, mode: visit?.mode ?? null };
    };
    this.doc = new Viewer();
    this.doc.init({
      header: (visit, t, mark) => this.header(visit, t, mark),
      emptyText: () => "",
      popout: true,
      link: (path, cx) => openInViewer(path, this.doc.on, cx, cx => this.doc.show(path, cx, { on: this.doc.on })),
      current: () => true,
      remoteVisible: () => true,
    }, cx);
    if (p.file) this.doc.show(p.file, cx, { on: p.on ?? null, mode: p.mode ?? null, focus: true });
  }

  close() { return this.doc.close(); }

  closePopout(cx) {
    this.doc.guardNav(() => closeOverlay(this.overlay), cx);
  }

  header(visit, t, mark) {
    const file = visit && basename(visit.file);
    return {
      height: POPOUT_HEADER, gap: 4, textSize: 13,
      leading: [],
      title: div().min_w(0).flex_initial().truncate().font_medium().text_color(t.foreground)
        .when(Boolean(file), el => el.tooltip(file)).child(mark + (file ?? "")),
      trailing: !file ? [] : [
        openAsTabButton(cx => openAsTab(this.doc, () => closeOverlay(this.overlay), cx), t),
        button("panel-copy", { icon: "copy", tip: "Copy path" }, cx => copyPath(cx, visit.file), t),
        ...popoutButtons({
          key: "viewer-doc",
          props: () => ({ docWindow: true, file: visit.file, on: visit.on ?? null, mode: visit.mode ?? null }),
          overlay: this.overlay, big: this.big,
          onClose: cx => this.closePopout(cx),
        }, t),
      ],
    };
  }

  render(cx) {
    return popoutFrame(popoutEscape(this.doc.render(cx), cx => this.closePopout(cx)), this);
  }
}
