// What the person sees of the page servers (pages.js runs them; opening a page starts
// one): the row in a doc tab's folder list and the running list in the open popup. Both
// read `terminals()` through pages.js, so every view shows the same state, "Starting…" included.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { served, serverOn, stop } from "./pages.js";
import { button, dot } from "./ui.js";

/** A machine's page server, starting or serving, with Stop. Null when none runs. */
export function serveRow(on, t) {
  const s = serverOn(on);
  if (!s) return null;
  const row = h_flex().id("viewer-serve").mx(8).mb(6).px(8).py(6).gap(8).items_center().rounded(7).bg(t.background).text_size(12);
  // Stop works by address alone, so a start that was cut off before its port label can end too.
  if (!s.port) return row.child(div().flex_1().text_color(t.dim).child("Starting…"))
    .child(button("viewer-stop", { label: "Stop", look: "raised" }, () => stop(s), t));
  return row
    .child(dot(t))
    .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(on ? `Pages on ${on} open in your browser` : "Local pages open in your browser"))
    .child(button("viewer-stop", { label: "Stop", look: "raised" }, () => stop(s), t));
}

/** Page servers, and tunnels to links (a server's own tunnel stops with it, so it isn't
 *  listed), each with Stop. Status only: there is nothing to open. */
export function runningRows(t) {
  const all = served(), shown = all.filter(r => r.kind === "server" || !all.some(s => s.kind === "server" && s.on === r.on && s.port === r.port));
  return shown.map((r, i) => h_flex().id(`live-${i}`).h(34).flex_none().px(10).gap(10).items_center()
    .child(dot(t))
    .child(div().flex_none().text_color(t.foreground).child(r.kind === "server" ? (r.on ? `Serving pages on ${r.on}` : "Serving local pages") : `${r.on}:${r.port}`))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(r.kind === "server" ? "page server" : `tunnel, open at localhost:${r.local}`))
    .child(button(`stop-${i}`, { label: "Stop", look: "raised" }, () => stop(r), t)));
}
