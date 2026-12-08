import { div } from "gpui-kit";
import { checking, focused, layout, run, shared, setShared } from "herdr";
import { basename, layoutNode, viewerBlock } from "./paths.js";
import { OPEN_PANEL } from "./pages.js";
import { button, openAsTabButton } from "./ui.js";
import { openPopout, popoutButton } from "./popout.js";
import Viewer, { openInViewer } from "./viewer.js";

// A click older than this is one a restart replayed from shared.json, not the person's.
const FRESH_MS = 10000;
const activeSpace = () => focused()?.space ?? null;

export default class PanelDoc {
  init(_p, cx) {
    this.space = activeSpace();
    this.doc = new Viewer();
    this.doc.init({
      header: (visit, t, mark) => this.header(visit, t, mark),
      emptyText: () => "Choose a file from Files",
      inset: 15,
      link: (path, cx) => this.open(path, cx, { on: this.doc.on }),
      current: () => this.space === activeSpace(),
      remoteVisible: () => {
        const root = layout(), panel = layoutNode(root, "panel"), body = layoutNode(panel, "panel-body");
        return this.space === activeSpace() && !panel?.hidden && body?.active === viewerBlock(body, "files-doc")?.id;
      },
    }, cx);
  }

  close() { return this.doc.close(); }

  syncSpace() {
    const space = activeSpace();
    if (space === this.space) return;
    this.space = space;
    this.doc.leave();
  }

  // A space switch leaves (saves and closes) the open file, but the tab bar can hide this
  // slot before its next render, and Herdr re-renders no hidden view when the space changes.
  // A late leave loses nothing unless there are unsaved edits, so watch the space from a
  // timer only while there are. The buffer's change notification renders this view when
  // edits start and when they are saved, which arms and cancels the watch.
  watchSpace(cx) {
    if (!this.doc.visit?.edit?.dirty || checking()) { this.stopWatch(); return; }
    this.spaceTimer ??= cx.timer.every(200, () => {
      this.syncSpace();
      if (!this.doc.visit?.edit?.dirty) this.stopWatch();
    });
  }

  stopWatch() {
    this.spaceTimer?.cancel();
    this.spaceTimer = null;
  }

  backToFiles() {
    this.doc.clearFile();
    run("layout.select", { stack: "panel-body", child: "files" });
  }

  open(path, cx, { on = null, line } = {}) {
    const space = this.space;
    openInViewer(path, on, cx, cx => {
      if (activeSpace() === space) this.doc.show(path, cx, { on, line });
    });
  }

  popOut() {
    const visit = this.doc.visit;
    if (!visit?.file) return;
    if (visit.img) {
      openPopout({ key: "viewer-diagram",
        props: { diagram: { image: visit.img.path, w: visit.img.w, h: visit.img.h, title: basename(visit.file), path: visit.file } } });
      return;
    }
    openPopout({ key: "viewer-doc",
      props: { docWindow: true, file: visit.file, on: visit.on ?? null, mode: visit.mode ?? null } });
  }

  header(visit, t, mark) {
    const file = visit && basename(visit.file);
    return {
      height: 32, gap: 4, textSize: 12.5,
      leading: [button("panel-back", { icon: "chevron-left", tip: "Back to Files" }, cx => this.doc.guardNav(() => this.backToFiles(), cx), t)],
      title: div().min_w(0).flex_initial().truncate().font_medium().text_color(t.foreground)
        .when(Boolean(file), el => el.tooltip(file)).child(mark + (file ?? "Files")),
      trailing: !file ? [] : [
        popoutButton("panel-popout", "Pop out", () => this.popOut(), t),
        openAsTabButton(cx => this.doc.openAsTab(() => this.backToFiles(), cx), t),
      ],
    };
  }

  render(cx) {
    this.syncSpace();
    const nav = shared(OPEN_PANEL);
    if (nav) {
      setShared(OPEN_PANEL, null);
      if (nav.space === this.space && Date.now() - nav.at < FRESH_MS) cx.timer.after(0, cx => {
        if (nav.space === activeSpace()) this.open(nav.path, cx, nav);
      });
    }
    this.watchSpace(cx);
    return this.doc.render(cx);
  }
}
