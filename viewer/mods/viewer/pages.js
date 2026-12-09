// Opening things: docs as Herdr tabs, pages and URLs in the browser, other files in their app
// or into the Downloads folder.
//
// Remote pages: one page server per machine, started when the person asks and stopped by
// them or after an hour without requests; each tunnel stops after an hour without traffic.
// Every page it serves shares one origin, so any page can fetch whatever the server hands out;
// it hands out only what's under the folders the person opened a page from (the page's git
// repo, else its folder), as VS Code limits webviews to their localResourceRoots.
// The allowed folders are a file on that machine (ROOTS) the server (server.py) re-reads per
// request and empties when it starts. Below an allowed folder: web files only, no hidden paths
// (.env, .git) except .context, symlinks judged by where they lead, no folder listings, and
// only requests addressed to localhost (no CORS headers either, so other sites can't read
// it). It reaches this Mac through an ssh tunnel. Servers and tunnels are core terminals
// labelled viewer.kind (server | tunnel), viewer.machine, viewer.port (the port on that machine) and,
// on tunnels, viewer.local (the port on this Mac) and viewer.host (the far end), so `terminals()` is the one record of what
// runs. A localhost link an agent printed gets a tunnel only. Nothing listens beyond 127.0.0.1.
import { randomUUID } from "crypto";
import { exec, hc, home, run, notify, spaces, terminals, window } from "herdr";
import { PAGE, basename, catArgv, sshDestination, stamps, unowned } from "./paths.js";
import { cacheFor, cachedCopy } from "./image.js";
import { python, pythonSource } from "./python.js";

const ROOTS = ".cache/herdr-viewer/roots"; // under that machine's home: the folders the server may hand out
const IDLE = 3600; // seconds without traffic before a page server or tunnel stops itself

/** globalThis mailbox from viewer-files to the panel Viewer (`files-doc`): open inside the panel. */
export const OPEN_PANEL = "viewer.open-panel";

// Allow a page's git repo (else its folder): the person is opening it. Never a whole home
// folder or `/`: that would hand out every web-typed file there (a ~/Documents/tax.csv).
const ALLOW = String.raw`d=$(dirname "$1"); r=$(git -C "$d" rev-parse --show-toplevel 2>/dev/null || (cd "$d" && pwd -P)) || exit 1
case "$r" in "$HOME"|"$(cd "$HOME" && pwd -P)"|/) echo "Pages directly in $r aren't served: move it into a folder" >&2; exit 1;; esac
f="$HOME/$2"; mkdir -p "$(dirname "$f")"; grep -qxF "$r" "$f" 2>/dev/null || printf '%s\n' "$r" >> "$f"`;

/** A doc, or a folder (`dir`: its list, and its README if any). place: split (beside the
 *  focused pane, in this tab; the default) or tab (a tab of its own). */
export function openDoc(path, on, place = "split", dir = false, { line, pane } = {}) {
  const props = { [dir ? "dir" : "file"]: path, on: on ?? null };
  if (line != null) props.line = line;
  if (place === "tab") run("tab.new", { name: basename(path), space: spaces().find(s => s.active)?.id, mod: "viewer", props });
  else run("pane.split", { direction: "right", ...(pane ? { pane } : {}), mod: "viewer", props });
}

/** What this mod runs, live: { kind, address, on, port (on that machine), local (a tunnel's port here) }.
 *  Call it in render: `terminals()` re-renders the view when terminals change. */
export function served() {
  return terminals().filter(t => t.state === "live" && t.labels?.["viewer.kind"]).map(t => ({
    kind: t.labels["viewer.kind"], address: t.address, on: t.labels["viewer.machine"],
    port: Number(t.labels["viewer.port"]) || null, local: Number(t.labels["viewer.local"]) || null,
    host: t.labels["viewer.host"] ?? "127.0.0.1" }));
}
/** That machine's page server; its `port` is null while it starts. */
export const serverOn = on => served().find(s => s.kind === "server" && s.on === on) ?? null;

/** Stop a machine's page server (and its tunnel), or a link's tunnel. */
export async function stop(item) {
  const tunnels = item.kind === "server" ? served().filter(t => t.kind === "tunnel" && t.on === item.on && t.port === item.port) : [];
  for (const t of [item, ...tunnels]) {
    // Exit 3 (not_found) means the terminal is gone: a --rm terminal is removed the moment
    // its program ends, so a kill that worked reports it too.
    const r = await hc(["kill", t.address]);
    if (r.code !== 0 && r.code !== 3) notify({ title: "Could not stop", body: (r.stdout + r.stderr).trim(), level: "error" });
  }
}

async function start(args) {
  const r = await hc(["run", "--json", "--bg", "--no-parent", "--rm", ...args]);
  if (r.code !== 0) throw new Error((r.stdout + r.stderr).trim() || "hc run failed");
  return JSON.parse(r.stdout).address;
}
// The local port for a tunnel: see port.py.
const pickPort = async want => {
  const r = await python("port.py", [String(want)]);
  if (r.code !== 0 || !/^\d+$/.test(r.stdout.trim())) throw new Error(r.stderr.trim() || "No free local port");
  return Number(r.stdout.trim());
};
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9-]/g, "-");
const READY = "viewer-tunnel-ready";

/** A tunnel to `host:port` on that machine, reused when one is up. Returns the port to open here.
 *  `host` is the one the link named (`localhost` or `127.0.0.1`): the remote sshd resolves
 *  `localhost` and tries ::1 first, so a dev server on [::1] only is reached, while a link to
 *  127.0.0.1 (and the page server, which binds it) never lands on another process holding ::1. */
async function tunnel(on, port, host) {
  const up = served().find(t => t.kind === "tunnel" && t.on === on && t.port === port && t.host === host);
  if (up) return up.local;
  const destination = await sshDestination(on);
  const local = await pickPort(port);
  const addr = await start(["--name", `viewer-tun-${slug(on)}-${port}`.slice(0, 32), "--label", "viewer.kind=tunnel", "--label", `viewer.machine=${on}`,
    "--label", `viewer.port=${port}`, "--label", `viewer.local=${local}`, "--label", `viewer.host=${host}`,
    // ChannelTimeout global closes every channel after IDLE seconds without traffic on any; the
    // remote `cat` is the session whose close ends ssh (with -N it would stay up with no channels).
    // global needs OpenSSH 9.7; 9.6 reads it as a channel type no channel has, and an older ssh
    // skips the option (IgnoreUnknown): either way the tunnel runs until stopped.
    // ssh listens on the local port before it opens the session, so the remote command's
    // READY line means the tunnel answers; ExitOnForwardFailure ends ssh when it can't listen.
    "--", "ssh", "-o", "IgnoreUnknown=ChannelTimeout", "-o", `ChannelTimeout=global=${IDLE}`,
    "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=30", "-L", `127.0.0.1:${local}:${host}:${port}`, ...destination,
    `echo ${READY}; exec cat >/dev/null`]);
  // hc wait sees only output printed after it starts. ssh's handshake outlasts the wait's start,
  // but if the line came first the wait times out, and the read below still finds it.
  const waited = await hc(["wait", addr, "--output", READY, "--timeout", "8", "--json"]).catch(() => null);
  if (waited?.code === 0 && JSON.parse(waited.stdout).reason === "output") return local;
  const out = (await hc(["read", addr]).catch(() => ({ stdout: "" }))).stdout.trim();
  if (out.includes(READY)) return local;
  await hc(["kill", addr]).catch(() => {});
  throw new Error(out ? `The tunnel to ${on} didn't open: ${out}` : `The tunnel to ${on} didn't open`);
}

// The port a server printed when it started, labelled so `terminals()` carries it. hc wait
// sees only output printed after it starts and doesn't return the line, so a fresh server is
// waited on, then read (a line printed before the wait is still found by the read after its
// timeout); a server another call already started has usually printed it: read that first.
async function portOf(address, joined) {
  const read = async () => Number(/port (\d+)/.exec((await hc(["read", address]).catch(() => ({ stdout: "" }))).stdout)?.[1]);
  let port = joined ? await read() : 0;
  if (!port) {
    await hc(["wait", address, "--output", "port ", "--timeout", "8", "--json"]).catch(() => null);
    port = await read();
  }
  if (port) { await hc(["label", address, `viewer.port=${port}`]); return port; }
  await hc(["kill", address]).catch(() => {});
  throw new Error("The page server didn't start (python3 3.7+ needed)");
}

/** Start a machine's page server (the person asked), or join the one starting, and its tunnel. */
export async function serve(on) {
  const s = serverOn(on);
  let port = s?.port ?? (s && await portOf(s.address, true));
  if (!port) {
    const script = (await pythonSource("server.py")).text;
    port = await portOf(await start(["--on", on, "--name", "viewer-pages", "--label", "viewer.kind=server",
      "--label", `viewer.machine=${on}`, "--", "python3", "-u", "-c", script, `~/${ROOTS}`, String(IDLE)]), false);
  }
  return tunnel(on, port, "127.0.0.1");
}

// Local files and mailto: links go to the system opener; http(s) goes through cx.open_url.
// On Linux, xdg-open runs the desktop app in the foreground (blocking exec() until it exits or
// times out), and /usr/bin/open may be openvt rather than xdg-open. Detach xdg-open with stdio
// closed so exec() returns immediately after verifying the opener exists.
async function openInSystem(target) {
  if (window()?.platform === "macos") {
    const r = await exec("open", [target]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not open");
    return;
  }
  const r = await exec("sh", ["-c",
    'if command -v xdg-open >/dev/null 2>&1; then trap "" HUP; xdg-open "$1" >/dev/null 2>&1 </dev/null & exit 0; fi; if command -v open >/dev/null 2>&1; then open "$1"; else exit 1; fi',
    "doc", target]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "No system opener here");
}

/** An http(s) or mailto: URL; a localhost one on another machine goes through a tunnel.
 *  cx: an AsyncContext (the tunnel is awaited before the browser opens). */
export async function openUrl(url, on, cx) {
  try {
    if (!/^https?:/i.test(url)) return await openInSystem(url);
    const m = on && /^(https?:\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0)(?::(\d+))?/i.exec(url);
    const host = m?.[2] === "127.0.0.1" ? "127.0.0.1" : "localhost";
    if (m) url = url.replace(m[0], `${m[1]}localhost:${await tunnel(on, Number(m[3] || 80), host)}`);
    cx.open_url(url);
  } catch (e) { notify({ title: "Could not open", body: `${url}: ${e.message ?? e}`, level: "error" }); }
}

// Download and Open copy bytes on a click, for as long as that takes: they run in a task no
// view owns, so closing the menu, popout or tab that started one doesn't cut it off.

/** Open a file in its system app, like a page in the browser. A remote file is copied into
 *  this computer's cache first, since the system app can't read another machine's disk. */
export function openExternal(file, on, cx) {
  unowned(cx, async () => {
    try {
      let at = file;
      if (on) {
        const [stamp] = await stamps([file], on);
        if (!stamp) throw new Error("No such file");
        if (!await cachedCopy(file, on, stamp)) notify({ title: "Downloading", body: `${on}:${file}`, timeout: 4000 });
        at = (await cacheFor(file, on, { stamp, shared: true })).local;
      }
      await openInSystem(at);
    } catch (e) {
      notify({ title: "Could not open", body: `${file}: ${e.message ?? e}`, level: "error" });
    }
  });
}

// Copy into the Downloads folder under a name nothing holds: the bytes go to a temp file in
// `.herdr-viewer-downloads`, the viewer's own hidden folder inside Downloads (the same disk, so publishing is one
// link, not a second copy), and are hard-linked to the first free `name.ext`, `name (1).ext`, …
// (a link never replaces a file, so two downloads can't take the same name), so a killed copy
// leaves nothing under a real name. The next download clears temps a killed Herdr left there
// after an hour; nothing else in Downloads is touched, whatever its name.
// $1 Downloads, $2 name, $3 extension, $4 temp, $5 size, then the program that prints the bytes.
const DOWNLOAD = String.raw`dir=$1 base=$2 ext=$3 stage=$1/.herdr-viewer-downloads size=$5; tmp=$stage/$4; shift 5
mkdir -p "$stage" && cd "$dir" || exit 1
find "$stage" -maxdepth 1 -type f -mmin +60 -exec rm -f {} + 2>/dev/null
trap 'rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
"$@" > "$tmp" || exit 1
[ "$(wc -c < "$tmp" | tr -d ' ')" = "$size" ] || { echo "The file changed while it downloaded" >&2; exit 1; }
name="$base$ext" i=0
until ln -- "$tmp" "$name" 2>/dev/null; do
  i=$((i+1)); [ "$i" -gt 999 ] && { echo "No free name for $base$ext" >&2; exit 1; }
  name="$base ($i)$ext"
done
printf '%s/%s' "$dir" "$name"`;

const downloading = new Set();

/** This computer's Downloads folder: on Linux the one the desktop names (`xdg-user-dir`, which
 *  prints the home folder when none is set), else ~/Downloads. */
async function downloadsDir() {
  const fallback = `${home()}/Downloads`;
  if (window()?.platform === "macos") return fallback;
  const r = await exec("sh", ["-c", "command -v xdg-user-dir >/dev/null && xdg-user-dir DOWNLOAD"]).catch(() => null);
  const dir = r?.code === 0 ? r.stdout.trim() : "";
  return dir.startsWith("/") && dir.replace(/\/+$/, "") !== home().replace(/\/+$/, "") ? dir : fallback;
}

/** Copy a file into this computer's Downloads folder and show it there. A remote file streams
 *  straight in, unless the cache holds it at its current size and mtime. */
export function download(file, on, cx) {
  const key = JSON.stringify([on ?? null, file]), name = basename(file);
  if (downloading.has(key)) return;
  downloading.add(key);
  unowned(cx, async () => {
    try {
      const stamp = (await stamps([file], on))[0];
      if (!stamp) throw new Error("No such file");
      const cached = on ? await cachedCopy(file, on, stamp) : null;
      if (on && !cached) notify({ title: "Downloading", body: `${on}:${file}`, timeout: 4000 });
      const dot = name.lastIndexOf("."), ext = dot > 0 ? name.slice(dot) : "";
      const dir = await downloadsDir();
      const r = await exec("sh", ["-c", DOWNLOAD, "download", dir, name.slice(0, name.length - ext.length), ext,
        randomUUID(), stamp.split(":")[0], ...await catArgv(cached ?? file, cached ? null : on)],
      { timeout: 600000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not copy the file");
      const saved = r.stdout;
      notify({ title: "Downloaded", body: saved, level: "success", timeout: 4000 });
      // Show it among the other downloads: Finder selects it; elsewhere, open the folder.
      if (window()?.platform === "macos") await exec("open", ["-R", saved]);
      else await openInSystem(dir);
    } catch (e) {
      notify({ title: "Could not download", body: `${name}: ${e.message ?? e}`, level: "error" });
    } finally { downloading.delete(key); }
  });
}

/** A page in the browser: from disk on this computer; through the machine's page server elsewhere.
 *  False when that machine isn't serving pages: the caller asks the person. cx: an AsyncContext. */
export async function openPage(file, on, cx, local = null) {
  if (!on) {
    try { await openInSystem(file); }
    catch (e) { notify({ title: "Could not open page", body: `${file}: ${e.message ?? e}`, level: "error" }); }
    return true;
  }
  const server = local == null ? serverOn(on) : null;
  if (local == null && !server?.port) return false;
  try {
    const allow = await exec("sh", ["-c", ALLOW, "doc", file, ROOTS], { on });
    if (allow.code !== 0) throw new Error(allow.stderr.trim() || "couldn't allow its folder");
    const port = local ?? await tunnel(on, server.port, "127.0.0.1");
    cx.open_url(`http://localhost:${port}${file.split("/").map(encodeURIComponent).join("/")}`);
  }
  catch (e) { notify({ title: "Could not open page", body: `${file}: ${e.message ?? e}`, level: "error" }); }
  return true;
}

/** Open whatever a path or URL is: a doc in Herdr, a page or URL in the browser. A remote page
 *  on a machine that isn't serving pages opens as a doc tab, which offers to start it. */
export async function openAny(target, on, cx, place) {
  if (/^https?:/i.test(target)) await openUrl(target, on, cx);
  else if (!PAGE.test(target) || !await openPage(target, on, cx)) openDoc(target, on, place);
}
