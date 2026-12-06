import { window } from "herdr";

const DOCUMENT = "ViewerDocument";
const CLIPBOARD = "ViewerClipboard";
const SAVE = "ViewerSave";
const TOGGLE = "ViewerToggle";
const COPY = "ViewerCopy";
const PASTE = "ViewerPaste";
const LINE = "ViewerLineInput";
const LINE_PASTE = "ViewerLinePaste";
let bound = false;

export function bindShortcuts(cx) {
  const platform = window()?.platform;
  if (bound || !platform) return;
  const mod = platform === "macos" ? "cmd" : "ctrl";
  const bindings = [
    { keystroke: `${mod}-s`, context: DOCUMENT, action: SAVE },
    { keystroke: `${mod}-e`, context: DOCUMENT, action: TOGGLE },
    // Same depth as the Input's own paste binding and registered after it, so this one wins.
    { keystroke: `${mod}-v`, context: `${LINE} > Input`, action: LINE_PASTE },
  ];
  if (platform !== "macos") bindings.push(
    { keystroke: "ctrl-shift-c", context: DOCUMENT, action: COPY },
    { keystroke: "ctrl-shift-c", context: CLIPBOARD, action: COPY },
    { keystroke: "ctrl-shift-v", context: CLIPBOARD, action: PASTE },
    { keystroke: "ctrl-shift-c", context: LINE, action: COPY },
    { keystroke: "ctrl-shift-v", context: `${LINE} > Input`, action: LINE_PASTE },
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

// Text copied from a terminal often arrives hard-wrapped with an indent, as an agent's TUI
// prints a long path ("…/meridian-flow\n  -docs/…"), or quoted. A one-line input would keep
// the indent, so a paste drops each line break with the spaces around it, then the quotes.
export function oneLine(text) {
  const joined = text.replace(/[^\S\r\n]*[\r\n]+[^\S\r\n]*/g, "").trim();
  return joined.match(/^(["'`])(.*)\1$/s)?.[2] ?? joined;
}

/** Copy and paste for a one-line input. Edit > Paste and the input's own menu skip this. */
export function inputClipboard(el, state) {
  return el.key_context(LINE)
    .on_action(COPY, (_e, cx) => { cx.stop_propagation(); copySelection(state, cx); })
    .on_action(LINE_PASTE, (_e, cx) => {
      const text = cx.read_from_clipboard();
      if (!text) return; // not text (an image): the input's own paste handles it
      cx.stop_propagation();
      state.replace(oneLine(text));
    });
}
