import { window } from "herdr";

const DOCUMENT = "ViewerDocument";
const SAVE = "ViewerSave";
const TOGGLE = "ViewerToggle";
let bound = false;

export function bindShortcuts(cx) {
  const platform = window()?.platform;
  if (bound || !platform) return;
  const mod = platform === "macos" ? "cmd" : "ctrl";
  cx.bind_keys([
    { keystroke: `${mod}-s`, context: DOCUMENT, action: SAVE },
    { keystroke: `${mod}-e`, context: DOCUMENT, action: TOGGLE },
  ]);
  bound = true;
}

export function editorShortcuts(root, save, toggle) {
  return root.key_context(DOCUMENT)
    .on_action(SAVE, (_e, cx) => {
      cx.stop_propagation();
      cx.spawn(save);
    })
    .on_action(TOGGLE, (_e, cx) => {
      cx.stop_propagation();
      toggle(cx);
    });
}
