// Floating Herdr windows (kind: "window"): shared opener, size toggle, Escape, and popout button.
// Herdr does not resize these windows. They follow their content, so we size the frame.
// Right/bottom change that frame live. Left/top have to move Herdr's origin, which only
// `at` on a reopen can do — shifting the content with left/top leaves a empty strip.
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { closeOverlay, openOverlay, shared, setShared, theme } from "herdr";
import { button } from "./ui.js";

export const POPOUT_HEADER = 36;
const MIN_W = 480;
const MIN_H = 280;
const DEFAULT = { w: 960, h: 720 };
const EDGE = 10;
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

function begin(host, edges, e) {
  const local = e.local_position ?? { x: 0, y: 0 };
  host.resize = {
    edges,
    originX: e.position.x - local.x,
    originY: e.position.y - local.y,
    w: host.frame.w,
    h: host.frame.h,
  };
}

function boxFor(host, e) {
  const d = host.resize;
  let left = d.originX, top = d.originY, right = d.originX + d.w, bottom = d.originY + d.h;
  if (d.edges.includes("w")) left = e.position.x;
  if (d.edges.includes("e")) right = e.position.x;
  if (d.edges.includes("n")) top = e.position.y;
  if (d.edges.includes("s")) bottom = e.position.y;
  if (right - left < MIN_W) {
    if (d.edges.includes("w")) left = right - MIN_W;
    else right = left + MIN_W;
  }
  if (bottom - top < MIN_H) {
    if (d.edges.includes("n")) top = bottom - MIN_H;
    else bottom = top + MIN_H;
  }
  return { left, top, w: right - left, h: bottom - top };
}

function hit(id, cursor, edges, host) {
  return div().id(id).absolute()[cursor]().tooltip("Drag to resize")
    .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); begin(host, edges, e); });
}

function finish(host, e) {
  const d = host.resize;
  if (!d) return false;
  const box = e ? boxFor(host, e) : { left: d.originX, top: d.originY, w: host.frame.w, h: host.frame.h };
  host.resize = null;
  host.frame.w = box.w;
  host.frame.h = box.h;
  savePopoutSize(host.key, box.w, box.h);
  const moved = box.left !== d.originX || box.top !== d.originY;
  if (moved && host.resizeProps) {
    openPopout({ key: host.key, props: host.resizeProps(), at: { x: box.left, y: box.top } });
    return true;
  }
  return false;
}

/** Size a floating window by its content so the person can drag any edge. */
export function popoutFrame(view, host) {
  if (host.big) return view;
  const t = theme();
  const { w, h } = host.frame;
  return v_flex().id("popout-frame").w(w).h(h).relative().overflow_hidden()
    .child(view.size_full().min_w(0).min_h(0))
    .child(hit("popout-n", "cursor_ns_resize", "n", host).top(0).left(CORNER).right(CORNER).h(EDGE))
    .child(hit("popout-s", "cursor_ns_resize", "s", host).bottom(0).left(CORNER).right(CORNER).h(EDGE))
    .child(hit("popout-e", "cursor_ew_resize", "e", host).right(0).top(CORNER).bottom(CORNER).w(EDGE))
    .child(hit("popout-w", "cursor_ew_resize", "w", host).left(0).top(CORNER).bottom(CORNER).w(EDGE))
    .child(hit("popout-ne", "cursor_nesw_resize", "ne", host).top(0).right(0).size(CORNER))
    .child(hit("popout-nw", "cursor_nwse_resize", "nw", host).top(0).left(0).size(CORNER))
    .child(hit("popout-sw", "cursor_nesw_resize", "sw", host).bottom(0).left(0).size(CORNER))
    .child(hit("popout-se", "cursor_nwse_resize", "se", host).right(0).bottom(0).size(CORNER)
      .child(div().absolute().right(4).bottom(4).w(8).h(8).border_r(2).border_b(2).border_color(t.muted)))
    .on_window_mouse_move((e, cx) => {
      const d = host.resize;
      if (!d) return;
      if (d.edges.includes("w") || d.edges.includes("n")) return;
      const box = boxFor(host, e);
      host.frame.w = box.w;
      host.frame.h = box.h;
      cx.notify();
    })
    .on_window_mouse_up("left", (e, cx) => {
      if (!host.resize) return;
      if (!finish(host, e)) cx.notify();
    });
}
