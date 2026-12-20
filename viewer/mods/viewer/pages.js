// Opening things: docs as Herdr tabs, pages and URLs in the browser, other files in their app
// or into the Downloads folder.
//
// Local and remote pages: one page server per machine, started when the person opens a page
// and stopped by them or after an hour without requests; a remote server's tunnel ends when
// the server stops, while a localhost URL tunnel relies on ssh's idle timeout (OpenSSH 9.7+).
// Every page it serves shares one origin, so any page can fetch whatever the server hands out;
// it hands out only what's under the folders the person opened a page from (the page's git
// repo, else its folder), as VS Code limits webviews to their localResourceRoots.
// The allowed folders are a file on that machine (ROOTS) the server (server.py) re-reads per
// request and empties when it starts. Below an allowed folder: web files only, no hidden paths
// (.env, .git) except .context, symlinks judged by where they lead, no folder listings, and
// only requests addressed to localhost (no CORS headers either, so other sites can't read
// it). A remote page reaches this Mac through an ssh tunnel; a local one is reached directly
// on 127.0.0.1. Servers and tunnels are core terminals labelled viewer.kind (server | tunnel),
// viewer.machine (when remote), viewer.port (the port on that machine) and, on tunnels,
// viewer.local (the port on this Mac) and viewer.host (the far end), so `terminals()` is the
// one record of what runs. A localhost link an agent printed gets a tunnel only. Nothing listens
// beyond 127.0.0.1.
import { exec, hc, run, notify, spaces, terminals, window } from "herdr";
import { PAGE, basename, catArgv, sshDestination } from "./paths.js";
import { cacheNaming } from "./image.js";
import { HERE, python, pythonSource } from "./python.js";

const ROOTS = ".cache/herdr-viewer/roots"; // under that machine's home: the folders the server may hand out
const SERVER_LOCK = ".cache/herdr-viewer/server.lock"; // held LOCK_EX by server.py with its port; tunnels block on LOCK_SH
const IDLE = 3600; // seconds without traffic before a page server or tunnel stops itself

/** globalThis mailbox from viewer-files to the panel Viewer (`files-doc`): open inside the panel. */
export const OPEN_PANEL = "viewer.open-panel";

// Allow a page's git repo (else its folder): the person is opening it. Never a whole home
// folder or `/`: that would hand out every web-typed file there (a ~/Documents/tax.csv).
const ALLOW = String.raw`[ -f "$1" ] || { echo "No such file" >&2; exit 1; }; d=$(dirname "$1"); r=$(git -C "$d" rev-parse --show-toplevel 2>/dev/null || (cd "$d" && pwd -P)) || exit 1
case "$r" in "$HOME"|"$(cd "$HOME" && pwd -P)"|/) echo "Pages directly in $r aren't served: move it into a folder" >&2; exit 1;; esac
printf '%s\n' "$r"; [ "$3" = add ] || exit 0
f="$HOME/$2"; mkdir -p "$(dirname "$f")"; grep -qxF "$r" "$f" 2>/dev/null || printf '%s\n' "$r" >> "$f"`;
// The folder a page is served from (`add`: also allowed now). Refuses a missing page or one
// directly in a home or `/` before anything starts.
async function allow(file, on, add) {
  const r = await exec("sh", ["-c", ALLOW, "doc", file, ROOTS, add ? "add" : "check"], on ? { on } : {});
  if (r.code !== 0) throw new Error(r.stderr.trim() || "couldn't allow its folder");
  return r.stdout.trim();
}

/** A doc, or a folder (`dir`: its list, and its README if any). place: split (beside the
 *  focused pane, in this tab; the default) or tab (a tab of its own). */
export function openDoc(path, on, place = "split", dir = false, { line, pane } = {}) {
  const props = { [dir ? "dir" : "file"]: path, on: on ?? null };
  if (line != null) props.line = line;
  if (place === "tab") run("tab.new", { name: basename(path), space: spaces().find(s => s.active)?.id, mod: "viewer", props });
  else run("pane.split", { direction: "right", ...(pane ? { pane } : {}), mod: "viewer", props });
}

/** What this mod runs, live: { kind, address, on, port (on that machine), local (a tunnel's port here) }.
 *  `terminals()` lists other machines' terminals too. A tunnel listens only where its ssh runs,
 *  and a local server without viewer.machine is only for the computer running it, so other
 *  machines' local servers and tunnels are skipped.
 *  Call it in render: `terminals()` re-renders the view when terminals change. */
export function served() {
  return terminals().filter(t => t.state === "live" && (
    (t.labels?.["viewer.kind"] === "server" && (t.labels["viewer.machine"] || !t.address.includes("/")))
    || (t.labels?.["viewer.kind"] === "tunnel" && !t.address.includes("/"))
  )).map(t => ({
    kind: t.labels["viewer.kind"], address: t.address, on: t.labels["viewer.machine"] || null,
    port: Number(t.labels["viewer.port"]) || null, local: Number(t.labels["viewer.local"]) || null,
    host: t.labels["viewer.host"] ?? "127.0.0.1", ready: Boolean(t.labels["viewer.ready"]) }));
}
/** That machine's page server (null for this computer); its `port` is null while it starts. */
export const serverOn = on => served().find(s => s.kind === "server" && s.on === (on ?? null)) ?? null;

/** Stop a page server (and its tunnels), or a link's tunnel. */
export async function stop(item) {
  const tunnels = item.kind === "server" && item.on ? served().filter(t => t.kind === "tunnel" && t.on === item.on && t.port === item.port) : [];
  for (const t of [item, ...tunnels]) {
    // Exit 3 (not_found) means the terminal is gone: a --rm terminal is removed the moment
    // its program ends, so a kill that worked reports it too.
    const r = await hc(["kill", t.address]);
    if (r.code !== 0 && r.code !== 3) notify({ title: "Could not stop", body: (r.stdout + r.stderr).trim(), level: "error" });
  }
}

// hc keeps names unique among a machine's live terminals, so the name is the lock: a refused
// start whose name is held means another open got there first (two Ctrl-clicks, say), and this
// one joins it. The holder is asked of the core that refused (`hc get`), since `terminals()`
// catches up later. Returns { address, labels, joined }.
async function start(args, { name, on, kind } = {}) {
  const r = await hc(["run", "--json", "--bg", "--no-parent", "--rm", ...(name ? ["--name", name] : []), ...(on ? ["--on", on] : []), ...args]);
  if (r.code === 0) return { address: JSON.parse(r.stdout).address, labels: {}, joined: false };
  const held = name ? await hc(["get", "--json", on ? `${on}/${name}` : name]).catch(() => null) : null;
  const t = held?.code === 0 ? JSON.parse(held.stdout) : null;
  if (t && (!kind || t.labels?.["viewer.kind"] === kind)) return { address: t.address, labels: t.labels ?? {}, joined: true };
  throw new Error((r.stdout + r.stderr).trim() || "hc run failed");
}
// The local port for a tunnel: see port.py.
const pickPort = async want => {
  const r = await python("port.py", [String(want)]);
  if (r.code !== 0 || !/^\d+$/.test(r.stdout.trim())) throw new Error(r.stderr.trim() || "No free local port");
  return Number(r.stdout.trim());
};
const READY = "viewer-tunnel-ready";
const KEEP_OPEN = `echo ${READY}; exec cat >/dev/null`;
// A page server's tunnel prints READY itself only after opening server.lock and confirming
// the port (a missing lock file, from an older server.py, still counts as ready and falls
// back to stdin EOF). Then a daemon thread blocks on LOCK_SH so the tunnel exits when
// server.py releases its POSIX lock (idle timeout or Stop), without polling or connecting to
// the server's port (a connect would reset server.py's idle timer). The main thread reads
// stdin so ssh closing the channel ends this process too.
const FOLLOW_SERVER = [
  "import fcntl, os, sys, threading",
  "f = None",
  "try: f = open(os.path.expanduser(sys.argv[1]))",
  "except FileNotFoundError: pass",
  "if f is not None and f.read().strip() != sys.argv[2]: sys.exit(\"page server port mismatch\")",
  "print(sys.argv[3], flush=True)",
  "if f is not None:",
  " def w(): fcntl.lockf(f, fcntl.LOCK_SH); os._exit(0)",
  " threading.Thread(target=w, daemon=True).start()",
  "try:",
  " while os.read(0, 4096): pass",
  "finally: os._exit(0)",
].join("\n");
const followServer = port => `exec python3 -c '${FOLLOW_SERVER}' '~/${SERVER_LOCK}' ${port} ${READY}`;
const output = async address => (await hc(["read", address]).catch(() => ({ stdout: "" }))).stdout;
// The terminal's output once it holds `text`, or "" after 8 s. Start hc wait before reading:
// hc wait sees only output printed after it starts, so reading first can miss a line printed
// between read and wait and stall for the full timeout.
async function lineFrom(address, text) {
  const waited = hc(["wait", address, "--output", text, "--timeout", "8", "--json"]).catch(() => null);
  const now = await Promise.race([
    output(address).then(s => (s.includes(text) ? s : null)),
    waited.then(() => null),
  ]);
  if (now) return now;
  await waited;
  const later = await output(address);
  return later.includes(text) ? later : "";
}
// One name per (machine, far host, port), short enough for hc's 32 characters however long
// the machine's name: the same key the lookup uses, so a name clash always means the same tunnel.
function tunnelName(on, host, port) {
  let h = 0x811c9dc5;
  for (const c of `${on}\n${host}\n${port}`) h = Math.imul(h ^ c.codePointAt(0), 0x01000193) >>> 0;
  return `viewer-tun-${port}-${h.toString(36)}`;
}

/** A tunnel to `host:port` on that machine, reused when one is up. Returns the port to open here.
 *  `host` is the one the link named (`localhost` or `127.0.0.1`): the remote sshd resolves
 *  `localhost` and tries ::1 first, so a dev server on [::1] only is reached, while a link to
 *  127.0.0.1 (and the page server, which binds it) never lands on another process holding ::1. */
async function tunnel(on, port, host, remote = KEEP_OPEN) {
  const up = served().find(t => t.kind === "tunnel" && t.on === on && t.port === port && t.host === host);
  if (up?.ready) return up.local;
  let addr, local;
  if (up) ({ address: addr, local } = up);
  else {
    const destination = await sshDestination(on);
    const picked = await pickPort(port);
    const s = await start(["--label", "viewer.kind=tunnel", "--label", `viewer.machine=${on}`,
      "--label", `viewer.port=${port}`, "--label", `viewer.local=${picked}`, "--label", `viewer.host=${host}`,
      // ChannelTimeout global closes every channel after IDLE seconds without traffic on any;
      // ending the remote command closes the session and ends ssh (with -N it would stay up
      // with no channels). global needs OpenSSH 9.7 (9.6 accepts it and does nothing; older
      // ssh skips it via IgnoreUnknown): URL tunnels use `cat` and rely on it, while page
      // server tunnels pass `followServer(port)` so they end when server.py stops on any ssh.
      // ssh listens on the local port before it opens the session, so the remote command's
      // READY line means the tunnel answers; ExitOnForwardFailure ends ssh when it can't listen.
      "--", "ssh", "-o", "IgnoreUnknown=ChannelTimeout", "-o", `ChannelTimeout=global=${IDLE}`,
      "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=30", "-L", `127.0.0.1:${picked}:${host}:${port}`, ...destination,
      remote], { name: tunnelName(on, host, port), kind: "tunnel" });
    addr = s.address;
    local = s.joined ? Number(s.labels["viewer.local"]) : picked;
    if (s.joined && s.labels["viewer.ready"]) return local;
  }
  // Every caller waits for the ready line, the one that started the tunnel or not: a live
  // terminal isn't yet a listening one. The first to see it labels the tunnel ready, so later
  // opens skip the wait.
  if (await lineFrom(addr, READY)) { await hc(["label", addr, "viewer.ready=1"]).catch(() => {}); return local; }
  const out = (await output(addr)).trim();
  await hc(["kill", addr]).catch(() => {});
  throw new Error(out ? `The tunnel to ${on} didn't open: ${out}` : `The tunnel to ${on} didn't open`);
}

// The port a server printed when it started, labelled so `terminals()` carries it.
async function portOf(address) {
  const port = Number(/port (\d+)/.exec(await lineFrom(address, "port "))?.[1]);
  if (port) { await hc(["label", address, `viewer.port=${port}`]); return port; }
  const out = (await output(address)).trim();
  await hc(["kill", address]).catch(() => {});
  throw new Error(out
    ? `The page server didn't start: ${out}`
    : "The page server didn't start (needs python3 3.7+ and no other page server for that home)");
}

/** That machine's page server (or this computer's when `on` is null), started with `root` as
 *  its first allowed folder or joined (a joined one has its own folders: the caller adds `root`),
 *  and the tunnel to it when remote. Returns { port: here, started }. */
async function serve(on, root) {
  const s = serverOn(on);
  let port = s?.port ?? (s && await portOf(s.address)), started = false;
  if (!port) {
    const argv = on
      ? ["--label", "viewer.kind=server", "--label", `viewer.machine=${on}`, "--",
         "python3", "-u", "-c", (await pythonSource("server.py")).text, `~/${ROOTS}`, String(IDLE), root]
      : ["--label", "viewer.kind=server", "--",
         "python3", "-u", `${HERE}/server.py`, `~/${ROOTS}`, String(IDLE), root];
    const { address, joined } = await start(argv, { name: "viewer-pages", ...(on ? { on } : {}), kind: "server" });
    started = !joined;
    // Only the open that started it says so; opens that joined would repeat the same toast.
    if (started) notify({
      title: on ? `Starting a page server on ${on}` : "Starting a local page server",
      body: "The page opens in your browser when it's ready.",
      timeout: 4000,
    });
    port = await portOf(address);
  }
  return { port: on ? await tunnel(on, port, "127.0.0.1", followServer(port)) : port, started };
}

// Files, pages and URLs all go to the system opener, which needs no view: a link handler has none.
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

/** An http(s) or mailto: URL; a localhost one on another machine goes through a tunnel. */
export async function openUrl(url, on) {
  try {
    const m = on && /^(https?:\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0)(?::(\d+))?(?=[/?#]|$)/i.exec(url);
    const host = m?.[2] === "127.0.0.1" ? "127.0.0.1" : "localhost";
    if (m) url = url.replace(m[0], `${m[1]}localhost:${await tunnel(on, Number(m[3] || (/^https/i.test(m[1]) ? 443 : 80)), host)}`);
    await openInSystem(url);
  } catch (e) { notify({ title: "Could not open", body: `${url}: ${e.message ?? e}`, level: "error" }); }
}

// Download and Open copy bytes for as long as that takes, after the menu, popout or tab that
// asked may be gone. A view's host calls end with it, so each runs as one detached terminal on
// this computer (fetch.py, labelled viewer.kind download or open), which also shows the result
// and reports a failure itself. The click only starts it.
async function fetchFile(mode, file, on) {
  const { key, dir, ext } = cacheNaming(file, on);
  await start(["--label", `viewer.kind=${mode === "save" ? "download" : "open"}`, "--label", `viewer.machine=${on ?? ""}`,
    "--label", `viewer.path=${file}`, "--", "python3", `${HERE}/fetch.py`, mode, on ?? "", file, key, dir, ext,
    ...await catArgv(file, on)]);
}

/** Open a file in its system app, like a page in the browser. A remote file is copied into
 *  this computer's cache first, since the system app can't read another machine's disk. */
export async function openExternal(file, on) {
  try {
    if (!on) return await openInSystem(file);
    notify({ title: "Opening", body: `${on}:${file}`, timeout: 4000 });
    await fetchFile("open", file, on);
  } catch (e) {
    notify({ title: "Could not open", body: `${file}: ${e.message ?? e}`, level: "error" });
  }
}

/** Copy a file into this computer's Downloads folder and show it there. */
export async function download(file, on) {
  try {
    notify({ title: "Downloading", body: on ? `${on}:${file}` : file, timeout: 4000 });
    await fetchFile("save", file, on);
  } catch (e) {
    notify({ title: "Could not download", body: `${basename(file)}: ${e.message ?? e}`, level: "error" });
  }
}

/** A page in the browser: through that machine's page server (and a tunnel when remote),
 *  started or joined here, since opening a page is the request. */
export async function openPage(file, on) {
  try {
    // A running server: allow the page's folder in one call. Otherwise check the folder first,
    // so a refused page starts nothing, and start the server with it (starting empties the list).
    const s = serverOn(on);
    let port;
    if (s?.port) {
      await allow(file, on, true);
      port = on ? await tunnel(on, s.port, "127.0.0.1", followServer(s.port)) : s.port;
    } else {
      const served = await serve(on, await allow(file, on, false));
      if (!served.started) await allow(file, on, true);
      port = served.port;
    }
    await openInSystem(`http://127.0.0.1:${port}${file.split("/").map(encodeURIComponent).join("/")}`);
  }
  catch (e) { notify({ title: "Could not open page", body: `${file}: ${e.message ?? e}`, level: "error" }); }
}

/** Open whatever a path or URL is: a doc in Herdr, a page or URL in the browser. */
export async function openAny(target, on, place) {
  if (/^https?:/i.test(target)) await openUrl(target, on);
  else if (PAGE.test(target)) await openPage(target, on);
  else openDoc(target, on, place);
}
