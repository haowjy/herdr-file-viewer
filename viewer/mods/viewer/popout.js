// Floating Herdr windows (kind: "window"): shared opener, size toggle, Escape, and popout button.
// Herdr does not resize these windows. They follow their content, so we size the frame
// and let the person drag the right or bottom edge (on_window_mouse_move keeps the drag).
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { closeOverlay, openOverlay, shared, setShared } from "herdr";
import { button } from "./ui.js";

export const POPOUT_HEADER = 36;
const MIN_W = 400;
const MIN_H = 280;
const DEFAULT = { w: 960, h: 720 };
const EDGE = 6;
const CORNER = 12;

const sizeKey = key => `viewer.popout-size.${key}`;

export function popoutSize(key) {
  const s = shared(sizeKey(key));
  const w = Number(s?.w), h = Number(s?.h);
  if (w >= MIN_W && h >= MIN_H) return { w, h };
  return { ...DEFAULT };
}

export function savePopoutSize(key, w, h) {
  setShared(sizeKey(key), { w, h });
}

export function openPopout({ key, props, big = false }) {
  const size = big ? { width: 0.98, height: 0.96, at: { x: 12, y: 12 } } : {};
  return openOverlay({ kind: "window", key, mod: "viewer", ...size, props: { ...props, big } });
}

export function popoutButton(id, tip, action, t) {
  return button(id, { icon: "popout", tip }, action, t);
}

export function popoutButtons({ key, props, overlay, big, onClose }, t) {
  return [
    button("popout-size", {
      label: big ? "Shrink" : "Expand",
      tip: big ? "Back to its size" : "Fill the Herdr window",
    }, () => openPopout({ key, props: typeof props === "function" ? props() : props, big: !big }), t),
    button("popout-close", { label: "×", tip: "Close" }, cx => (onClose ? onClose(cx) : closeOverlay(overlay)), t),
  ];
}

export function popoutEscape(el, close) {
  return el.on_key_down((e, cx) => {
    if (e.key !== "escape") return;
    cx.stop_propagation();
    close(cx);
  });
}

/** Size a floating window by its content so the person can drag the right/bottom edges. */
export function popoutFrame(view, host) {
  if (host.big) return view;
  const { w, h } = host.frame;
  const start = (edges, e, cx) => {
    host.resize = { edges, w: host.frame.w, h: host.frame.h, x: e.local_position?.x ?? e.position.x, y: e.local_position?.y ?? e.position.y };
    cx.notify();
  };
  return v_flex().id("popout-frame").w(w).h(h).relative().overflow_hidden()
    .child(view.size_full().min_w(0).min_h(0))
    .child(div().id("popout-e").absolute().right(0).top(0).bottom(CORNER).w(EDGE).cursor_ew_resize()
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); start("e", e, cx); }))
    .child(div().id("popout-s").absolute().bottom(0).left(0).right(CORNER).h(EDGE).cursor_ns_resize()
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); start("s", e, cx); }))
    .child(div().id("popout-se").absolute().right(0).bottom(0).size(CORNER).cursor_nwse_resize()
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); start("se", e, cx); }))
    .on_window_mouse_move((e, cx) => {
      const d = host.resize;
      if (!d) return;
      const x = e.local_position?.x, y = e.local_position?.y;
      if (d.edges.includes("e") && x != null) host.frame.w = Math.max(MIN_W, x);
      if (d.edges.includes("s") && y != null) host.frame.h = Math.max(MIN_H, y);
      cx.notify();
    })
    .on_window_mouse_up("left", (_e, cx) => {
      if (!host.resize) return;
      host.resize = null;
      savePopoutSize(host.key, host.frame.w, host.frame.h);
      cx.notify();
    });
}
