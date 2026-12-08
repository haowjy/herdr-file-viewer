// Rows mod.json `menus` adds to Herdr's + menu (`new`) and Files right-click menu (`files`).
// Handlers have no view: they act at once and return.
import { run, spaces } from "herdr";
import { openAny, openDoc } from "./pages.js";
import { copyText } from "./clipboard.js";

export async function handleRow({ menu, target, args }) {
  if (menu === "new") {
    // A blank doc in the focused pane's folder, as a tab of its own. Keep these props in step
    // with DocTab.toTab(): the viewer owns making this tab.
    const space = spaces().find(s => s.id === target.space);
    run("tab.new", { name: "Empty file", space: target.space, mod: "viewer",
      props: { dir: target.folder ?? space?.folder ?? null, on: space?.machine ?? null, empty: true } });
    return "handled";
  }
  const { path, on, isDir } = target;
  if (args.do === "copy") await copyText(path);
  else if (args.do === "browser") await openAny(path, on);
  else openDoc(path, on, args.do === "tab" ? "tab" : "split", isDir);
  return "handled";
}
