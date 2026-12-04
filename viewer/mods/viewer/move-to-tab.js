import { openDoc } from "./pages.js";
import { button } from "./ui.js";

export function openAsTab(doc, leave, cx) {
  const { file, on } = doc;
  doc.guardNav(cx => {
    leave(cx);
    openDoc(file, on, "tab");
  }, cx);
}

export function openAsTabButton(action, t) {
  return button("open-as-tab", { icon: "move-to-tab", tip: "Open as tab" }, action, t);
}
