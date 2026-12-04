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
