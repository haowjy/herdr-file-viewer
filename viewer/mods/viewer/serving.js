// What the person sees of the page servers (pages.js runs them): the Serve/Stop row in a
// remote doc tab's folder list, the banner over a remote page shown as source, and the
// running list in the open popup. All read `terminals()` through pages.js, so every view
// shows the same state, "Starting…" included.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { notify } from "herdr";
import { openPage, served, serverOn, serve, stop } from "./pages.js";
import { button, dot } from "./ui.js";

/** The person's action: serve that machine's pages, then open the page that asked, if any. */
export function servePages(on, page, cx) {
  cx.spawn(async () => {
    try { const local = await serve(on); if (page) await openPage(page, on, local); }
    catch (e) { notify({ title: "Could not serve pages", body: String(e.message ?? e), level: "error" }); }
  });
}

/** Whether that machine's pages are served, with the action to start or stop that. */
export function serveRow(on, t) {
  const s = serverOn(on);
  const row = h_flex().id("viewer-serve").mx(8).mb(6).px(8).py(6).gap(8).items_center().rounded(7).bg(t.background).text_size(12);
  if (s && !s.port) return row.child(div().text_color(t.dim).child("Starting…"));
  if (s) return row
    .child(dot(t))
    .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`Pages on ${on} open in your browser`))
    .child(button("viewer-stop", { label: "Stop", look: "raised" }, () => stop(s), t));
  return row.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`Pages on ${on} need a server`))
    .child(button("viewer-serve-btn", { label: "Serve", look: "raised" }, cx => servePages(on, null, cx), t));
}

/** Over a remote page shown as source while its machine has no server: start it and open the
 *  page. Null once it's served. */
export function pageBanner(on, file, t) {
  const s = serverOn(on);
  if (s?.port) return null;
  return h_flex().flex_none().px(16).py(10).gap(10).items_center().border_b(1).border_color(t.border).bg(t.raised)
    .child(svg("mods/viewer/icons/globe.svg").size(15).flex_none().text_color(t.accent))
    .child(div().flex_1().min_w(0).text_color(t.foreground).child(`Pages on ${on} open in your browser through a page server there.`))
    .child(button("viewer-serve-page", { label: s ? "Starting…" : "Start it and open", look: "strong" }, cx => servePages(on, file, cx), t));
}

/** Page servers, and tunnels to links (a server's own tunnel stops with it, so it isn't
 *  listed), each with Stop. Status only: there is nothing to open. */
export function runningRows(t) {
  const all = served(), shown = all.filter(r => r.kind === "server" || !all.some(s => s.kind === "server" && s.on === r.on && s.port === r.port));
  return shown.map((r, i) => h_flex().id(`live-${i}`).h(34).flex_none().px(10).gap(10).items_center()
    .child(dot(t))
    .child(div().flex_none().text_color(t.foreground).child(r.kind === "server" ? `Serving pages on ${r.on}` : `${r.on}:${r.port}`))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(r.kind === "server" ? "page server" : `tunnel, open at localhost:${r.local}`))
    .child(button(`stop-${i}`, { label: "Stop", look: "raised" }, () => stop(r), t)));
}
