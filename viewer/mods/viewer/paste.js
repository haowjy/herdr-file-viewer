// A paste into Herdr's Files panel (mod.json "paste_handler"): images or copied files into the
// folder the Files header names, on its machine. Files then shows the last file saved.
import { pasteInto } from "./clipboard.js";
import { join } from "./paths.js";

export async function handlePaste({ dir, on }) {
  const names = await pasteInto(dir, on, true);
  return names.length ? join(dir, names.at(-1)) : "handled";
}
