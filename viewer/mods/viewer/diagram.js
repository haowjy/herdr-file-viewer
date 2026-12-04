// A Mermaid diagram in its own window: zoom (buttons, pinch, ⌘/ctrl+scroll), pan (drag, scroll).
// The title bar moves the window (a press the view doesn't stop drags it); Expand reopens it
// bigger in its place (same key).
// props: { diagram: { image (the 4x copy), w, h (the diagram's own size), title }, overlay }.
import { div, image } from "gpui-kit";
import { button, copyPath } from "./ui.js";
import { popoutButtons, popoutEscape, popoutFrame, popoutSize, POPOUT_HEADER } from "./popout.js";
import { v_flex, h_flex } from "gpui-base";
import { theme, closeOverlay } from "herdr";

export default class Diagram {
  init(p = {}, cx) {
    this.d = p.diagram; this.overlay = p.overlay; this.big = Boolean(p.big);
    this.key = "viewer-diagram";
    this.frame = popoutSize(this.key);
    this.resizeProps = () => ({ diagram: this.d });
    this.scale = null; // null: fit, until the person zooms
    this.x = 0; this.y = 0;
    this.size = null;
    // A window overlay doesn't take the keyboard on open, so focus it ourselves to let Esc close.
    this.focus = cx.focus_handle();
    cx.timer.after(0, () => this.focus.focus());
  }

  fit() {
    const { w, h } = this.d, s = this.size;
    if (!s) return 1;
    return Math.min((s.width - 48) / w, (s.height - 48) / h, 4);
  }

  // Zoom keeping the point under `at` (local to the canvas) still.
  zoom(factor, at, cx) {
    const old = this.scale ?? this.fit(), next = Math.min(8, Math.max(0.1, old * factor));
    const c = at ?? { x: this.size.width / 2, y: this.size.height / 2 };
    if (this.scale === null) this.center(old);
    this.x = c.x - (c.x - this.x) * (next / old);
    this.y = c.y - (c.y - this.y) * (next / old);
    this.scale = next;
    cx.notify();
  }

  center(scale) {
    this.x = (this.size.width - this.d.w * scale) / 2;
    this.y = (this.size.height - this.d.h * scale) / 2;
  }

  render() {
    const t = theme(), { w, h } = this.d;
    if (this.size && this.scale === null) this.center(this.fit());
    const scale = this.scale ?? this.fit();
    return popoutFrame(popoutEscape(v_flex().id("diagram").size_full().bg(t.background).text_color(t.foreground)
      .track_focus(this.focus), () => closeOverlay(this.overlay))
      .child(h_flex().h(POPOUT_HEADER).flex_none().px(10).gap(4).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(this.d.title ?? "Diagram"))
        .child(button("dg-out", { label: "−", tip: "Zoom out" }, cx => this.zoom(1 / 1.25, null, cx), t))
        .child(div().w(44).text_center().text_size(12).text_color(t.dim).child(`${Math.round(scale * 100)}%`))
        .child(button("dg-in", { label: "+", tip: "Zoom in" }, cx => this.zoom(1.25, null, cx), t))
        .child(button("dg-fit", { label: "Fit", tip: "Fit to window" }, cx => { this.scale = null; cx.notify(); }, t))
        .when(Boolean(this.d.path), el => el.child(button("dg-copy", {
          icon: "copy", tip: this.d.url ? "Copy image URL" : "Copy path",
        }, cx => copyPath(cx, this.d.path), t)))
        .children(popoutButtons({ key: "viewer-diagram", props: { diagram: this.d }, overlay: this.overlay, big: this.big }, t)))
      .child(div().id("dg-canvas").flex_1().min_h(0).relative().overflow_hidden().bg(t.chrome)
        .map(el => this.drag ? el.cursor_grabbing() : el.cursor_grab())
        .on_size_change((size, cx) => { this.size = size; cx.notify(); })
        // Panning: the press is the canvas's, not the window's.
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.drag = { x: e.position.x - this.x, y: e.position.y - this.y }; cx.notify(); })
        .on_mouse_up("left", (_e, cx) => { this.drag = null; cx.notify(); })
        .on_hover((hovered, cx) => { if (!hovered && this.drag) { this.drag = null; cx.notify(); } })
        .on_mouse_move((e, cx) => {
          if (!this.drag) return;
          if (this.scale === null) this.scale = scale;
          this.x = e.position.x - this.drag.x; this.y = e.position.y - this.drag.y; cx.notify();
        })
        .on_scroll_wheel((e, cx) => {
          if (e.modifiers.platform || e.modifiers.control) return this.zoom(Math.exp(-e.delta.y / 300), e.local_position, cx);
          if (this.scale === null) this.scale = scale;
          this.x += e.delta.x; this.y += e.delta.y; cx.notify();
        })
        .on_pinch((e, cx) => this.zoom(1 + e.delta, e.local_position, cx))
        .when(Boolean(this.size), el => el.child(image(this.d.image).absolute().left(this.x).top(this.y).w(w * scale).h(h * scale)))), this);
  }
}
