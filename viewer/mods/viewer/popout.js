// Floating Herdr windows (kind: "window"): shared opener, size toggle, Escape, and popout button.
// Herdr does not resize these windows. They follow their content, so we size the frame.
// Only the bottom-right corner resizes: Herdr can't move a window's top left from a mod
// (reopening a keyed window keeps its place), so left/top edges can't work cleanly.
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { closeOverlay, openOverlay, shared, setShared, theme } from "herdr";
import { button } from "./ui.js";

export const POPOUT_HEADER = 36;
const MIN_W = 480;
const MIN_H = 280;
const DEFAULT = { w: 960, h: 720 };
const CORNER = 18;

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

export function openPopout({ key, props, big = false, at }) {
  const size = big
    ? { width: 0.98, height: 0.96, at: at ?? { x: 12, y: 12 } }
    : at ? { at } : {};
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

function begin(host, e) {
  host.resize = { x: e.position.x, y: e.position.y, w: host.frame.w, h: host.frame.h };
}

function sizeFor(host, e) {
  const d = host.resize;
  return { w: Math.max(MIN_W, d.w + e.position.x - d.x), h: Math.max(MIN_H, d.h + e.position.y - d.y) };
}

/** Size a floating window by its content so the person can drag its bottom-right corner. */
export function popoutFrame(view, host) {
  if (host.big) return view;
  const t = theme();
  const { w, h } = host.frame;
  return v_flex().id("popout-frame").w(w).h(h).relative().overflow_hidden()
    .child(view.size_full().min_w(0).min_h(0))
    .child(div().id("popout-se").absolute().right(0).bottom(0).size(CORNER).cursor_nwse_resize().tooltip("Drag to resize")
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); begin(host, e); })
      .child(div().absolute().right(4).bottom(4).w(8).h(8).border_r(2).border_b(2).border_color(t.muted)))
    .on_window_mouse_move((e, cx) => {
      if (!host.resize) return;
      host.frame = sizeFor(host, e);
      cx.notify();
    })
    .on_window_mouse_up("left", (e, cx) => {
      if (!host.resize) return;
      host.frame = sizeFor(host, e);
      host.resize = null;
      savePopoutSize(host.key, host.frame.w, host.frame.h);
      cx.notify();
    });
}
