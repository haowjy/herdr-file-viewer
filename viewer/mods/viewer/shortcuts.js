import { InputState } from "gpui-base";
import { window } from "herdr";

const DOCUMENT = "ViewerDocument";
const CLIPBOARD = "ViewerClipboard";
const SAVE = "ViewerSave";
const TOGGLE = "ViewerToggle";
const COPY = "ViewerCopy";
const PASTE = "ViewerPaste";
let bound = false;

export function bindShortcuts(cx) {
  const platform = window()?.platform;
  if (bound || !platform) return;
  const mod = platform === "macos" ? "cmd" : "ctrl";
  const bindings = [
    { keystroke: `${mod}-s`, context: DOCUMENT, action: SAVE },
    { keystroke: `${mod}-e`, context: DOCUMENT, action: TOGGLE },
  ];
  if (platform !== "macos") bindings.push(
    { keystroke: "ctrl-shift-c", context: DOCUMENT, action: COPY },
    { keystroke: "ctrl-shift-c", context: CLIPBOARD, action: COPY },
    { keystroke: "ctrl-shift-v", context: CLIPBOARD, action: PASTE },
  );
  cx.bind_keys(bindings);
  bound = true;
}

export function editorShortcuts(root, save, toggle, copy) {
  root.key_context(DOCUMENT)
    .on_action(SAVE, (_e, cx) => {
      cx.stop_propagation();
      cx.spawn(save);
    })
    .on_action(TOGGLE, (_e, cx) => {
      cx.stop_propagation();
      toggle(cx);
    });
  if (copy) root.on_action(COPY, (_e, cx) => {
    cx.stop_propagation();
    copy(cx);
  });
  return root;
}

export function copySelection(state, cx) {
  const { start, end } = state.selected_range();
  if (start !== end) cx.write_to_clipboard(state.value().slice(Math.min(start, end), Math.max(start, end)));
}

export function clipboardShortcuts(el, { copy, paste } = {}) {
  el.key_context(CLIPBOARD);
  if (copy) el.on_action(COPY, (_e, cx) => { cx.stop_propagation(); copy(cx); });
  if (paste) el.on_action(PASTE, (_e, cx) => { cx.stop_propagation(); paste(cx); });
  return el;
}

export function inputClipboard(el, state) {
  return clipboardShortcuts(el, {
    copy: cx => copySelection(state, cx),
    paste: cx => {
      const text = cx.read_from_clipboard();
      if (text) state.replace(text);
    },
  });
}

// Text copied from a terminal often arrives hard-wrapped with an indent, as an agent's TUI
// prints a long path: "…/meridian-flow\n  -docs/…". A one-line input drops the newline and
// keeps the indent, so a paste goes back in with each line break and the spaces around it
// removed. `change(cx)` runs after every edit. A state has one handler per event, so callers
// don't register their own "change".
export function lineInput(options, change) {
  const state = InputState.new(options);
  let last = state.value();
  state.on("change", (_e, cx) => {
    const before = last, now = state.value();
    last = now;
    const clip = now.length - before.length === 1 ? undefined : cx.read_from_clipboard();
    if (clip && /[\r\n]/.test(clip)) {
      const flat = clip.replace(/[\r\n]/g, ""), joined = clip.replace(/[^\S\r\n]*[\r\n]+[^\S\r\n]*/g, "");
      const end = state.selected_range().end, start = end - flat.length;
      if (joined !== flat && start >= 0 && now.slice(start, end) === flat) {
        last = now.slice(0, start) + joined + now.slice(end);
        state.set_value(last);
        state.set_selected_range({ start: start + joined.length, end: start + joined.length });
      }
    }
    change?.(cx);
  });
  return state;
}
