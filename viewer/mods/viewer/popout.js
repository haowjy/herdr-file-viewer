// Floating Herdr windows (kind: "window"): shared opener, size toggle, Escape, and popout button.
import { closeOverlay, openOverlay } from "herdr";
import { button } from "./ui.js";

export const POPOUT_HEADER = 36;

export function openPopout({ key, props, big = false }) {
  const size = big ? { width: 0.98, height: 0.96, at: { x: 12, y: 12 } } : { width: 0.8, height: 0.8 };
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
