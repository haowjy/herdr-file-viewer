// Opening things: docs as Herdr tabs, pages and URLs in the browser.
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
// on tunnels, viewer.local (the port on this Mac), so `terminals()` is the one record of what
// runs. A localhost link an agent printed gets a tunnel only. Nothing listens beyond 127.0.0.1.
import { exec, hc, run, notify, spaces, terminals, readTextFile, appHome, window, layout, setShared } from "herdr";
import { PAGE, PDF, basename, viewerBlock } from "./paths.js";
import { cacheFor } from "./image.js";

const ROOTS = ".cache/herdr-viewer/roots"; // under that machine's home: the folders the server may hand out
const IDLE = 3600; // seconds without traffic before a page server or tunnel stops itself

/** Shared key handing a Files click to the panel Viewer (`files-doc`): `{path, on, space, at}`.
 *  Shared data, not a VM global: a fork handler (link.js) runs in a VM of its own per call.
 *  viewer-files (stock Herdr) writes the same key. PanelDoc takes it once and clears it;
 *  shared.json persists it, so `at` lets PanelDoc drop a click a restart would replay. */
export const OPEN_PANEL = "viewer.open-panel";

/** Show a Files click in the layout's panel viewer; false when the layout has none. */
export function openInPanel(path, on, space) {
  const doc = viewerBlock(layout(), "files-doc");
  if (!doc) return false;
  setShared(OPEN_PANEL, { path, on: on ?? null, space, at: Date.now() });
  run("layout.select", { stack: "panel-body", child: doc.id });
  return true;
}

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
    port: Number(t.labels["viewer.port"]) || null, local: Number(t.labels["viewer.local"]) || null }));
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
// The local port for a tunnel: `want` if it's free, else any. Free means on 127.0.0.1, where the
// tunnel listens, and on ::1, because a browser opening `localhost` tries ::1 first and a
// process holding that port there would get the page instead of the tunnel. The probe sockets
// don't set SO_REUSEADDR: with it, macOS lets the bind past a listener on 0.0.0.0 or [::].
const PICK_PORT = `import errno, socket, sys
def free(port):
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            s = socket.socket(family)
        except OSError:
            continue
        try:
            s.bind((host, port))
        except OSError as e:
            if e.errno == errno.EADDRINUSE:
                return False
        finally:
            s.close()
    return True
port = int(sys.argv[1])
while not free(port):
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
print(port)`;
const pickPort = async want => {
  const r = await exec("python3", ["-c", PICK_PORT, String(want)]);
  if (r.code !== 0 || !/^\d+$/.test(r.stdout.trim())) throw new Error(r.stderr.trim() || "No free local port");
  return Number(r.stdout.trim());
};
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9-]/g, "-");

/** A tunnel to `port` on that machine, reused when one is up. Returns the port to open here. */
async function tunnel(on, port) {
  const up = served().find(t => t.kind === "tunnel" && t.on === on && t.port === port);
  if (up) return up.local;
  const m = JSON.parse((await hc(["machine", "ls", "--json"])).stdout).machines.find(x => x.name === on);
  if (!m) throw new Error(`No machine ${on}`);
  const local = await pickPort(port);
  const addr = await start(["--name", `viewer-tun-${slug(on)}-${port}`.slice(0, 32), "--label", "viewer.kind=tunnel", "--label", `viewer.machine=${on}`,
    "--label", `viewer.port=${port}`, "--label", `viewer.local=${local}`,
    // ChannelTimeout global closes every channel after IDLE seconds without traffic on any; the
    // remote `cat` is the session whose close ends ssh (with -N it would stay up with no channels).
    // global needs OpenSSH 9.7; 9.6 reads it as a channel type no channel has, and an older ssh
    // skips the option (IgnoreUnknown): either way the tunnel runs until stopped.
    "--", "ssh", "-o", "IgnoreUnknown=ChannelTimeout", "-o", `ChannelTimeout=global=${IDLE}`,
    "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=30", "-L", `127.0.0.1:${local}:127.0.0.1:${port}`, m.target, "exec cat >/dev/null"]);
  const ok = await exec("sh", ["-c", 'for i in $(seq 50); do nc -z 127.0.0.1 "$1" && exit 0; sleep 0.1; done; exit 1', "doc", String(local)]);
  if (ok.code !== 0) {
    const out = (await hc(["read", addr]).catch(() => ({ stdout: "" }))).stdout.trim();
    await hc(["kill", addr]).catch(() => {});
    throw new Error(out ? `The tunnel to ${on} didn't open: ${out}` : `The tunnel to ${on} didn't open`);
  }
  return local;
}

// The port a server printed when it started, labelled so `terminals()` carries it.
async function portOf(address, cx) {
  for (let i = 0; i < 30; i++) {
    const port = Number(/port (\d+)/.exec((await hc(["read", address])).stdout)?.[1]);
    if (port) { await hc(["label", address, `viewer.port=${port}`]); return port; }
    await cx.sleep(100);
  }
  await hc(["kill", address]);
  throw new Error("The page server didn't start (python3 3.7+ needed)");
}

/** Start a machine's page server (the person asked), or join the one starting, and its tunnel. */
export async function serve(on, cx) {
  const s = serverOn(on);
  const script = await readTextFile(`${appHome()}/mods/viewer/server.py`);
  const port = s?.port ?? await portOf(s?.address ?? await start(["--on", on, "--name", "viewer-pages", "--label", "viewer.kind=server",
    "--label", `viewer.machine=${on}`, "--", "python3", "-u", "-c", script, `~/${ROOTS}`, String(IDLE)]), cx);
  return tunnel(on, port);
}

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

export async function openUrl(url, on) {
  try {
    const m = on && /^(https?:\/\/)(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::(\d+))?/i.exec(url);
    if (m) url = url.replace(m[0], `${m[1]}localhost:${await tunnel(on, Number(m[2] || 80))}`);
    await openInSystem(url);
  } catch (e) { notify({ title: "Could not open", body: `${url}: ${e.message ?? e}`, level: "error" }); }
}

/** Open a binary file (a PDF) in the system app, like a page in the browser. A remote file is
 *  copied into this computer's cache first, since the system app can't read another machine's disk. */
export async function openExternal(file, on) {
  try {
    const at = on ? (await cacheFor(file, on)).local : file;
    await openInSystem(at);
    return true;
  } catch (e) {
    notify({ title: "Could not open", body: `${file}: ${e.message ?? e}`, level: "error" });
    return false;
  }
}

/** A page in the browser: from disk on this computer; through the machine's page server elsewhere.
 *  False when that machine isn't serving pages: the caller asks the person. */
export async function openPage(file, on, local = null) {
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
    const port = local ?? await tunnel(on, server.port);
    await openInSystem(`http://localhost:${port}${file.split("/").map(encodeURIComponent).join("/")}`);
  }
  catch (e) { notify({ title: "Could not open page", body: `${file}: ${e.message ?? e}`, level: "error" }); }
  return true;
}

/** Open whatever a path or URL is: a doc in Herdr, a page or URL in the browser. A remote page
 *  on a machine that isn't serving pages opens as a doc tab, which offers to start it. */
export async function openAny(target, on, place) {
  if (/^https?:/i.test(target)) await openUrl(target, on);
  else if (PDF.test(target)) await openExternal(target, on);
  else if (!PAGE.test(target) || !await openPage(target, on)) openDoc(target, on, place);
}
