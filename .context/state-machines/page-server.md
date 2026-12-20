# State machine: a page server and its tunnels

How an HTML page reaches the browser on the Mac (`viewer/mods/viewer/pages.js`). Each
machine (this computer or a remote one) has at most one page server (`server.py`, started with
`hc run`, with `--on` when remote), and each port on a remote machine has at most one tunnel
(`ssh -L` on the Mac). Both are Herdr terminals labelled `viewer.kind`, `viewer.machine` (omitted
for a local server), `viewer.port` and, on a tunnel, `viewer.local` and `viewer.host` (the far
end: `127.0.0.1` for the page server and links naming it, `localhost` for the rest). Local pages
open directly at `http://127.0.0.1:<port>/…` with no tunnel. The mod keeps no state of its own:
`served()` in `pages.js` reads `terminals()` on every render (skipping other machines' local
servers and tunnels), so every view, and a restarted Herdr, sees the same thing.

## Page server

```mermaid
stateDiagram-v2
  [*] --> starting: a page opened (openPage → serve)
  starting --> serving: server printed its port, labelled viewer.port
  starting --> stopped: no port within 8 s (killed)
  starting --> stopped: Stop (a start cut off before its label)
  starting --> stopped: an hour without a connection
  serving --> stopped: Stop (hc kill)
  serving --> stopped: an hour without a connection
  stopped --> [*]
```

- **Opening a page starts its machine's server** (`openPage` calls `serve`): the open
  is the person's request, so nothing asks first. Nothing else starts one; the row in a
  doc tab's folder list (`serving.js`) only shows it and offers Stop. Local servers omit
  `viewer.machine` (`on` is `null` in `served()`), and `served()` skips other machines'
  local servers (addresses with `/` and no `viewer.machine`).
- **`starting` is a live terminal without `viewer.port`.** `serverOn(on).port` is null then,
  and every view shows "Starting…" with Stop. A second open joins the starting server instead
  of launching another (`serve`). Its port line was usually printed already, so the
  join reads it first (`portOf`) and waits only when it isn't there yet.
- **The terminal name is the lock.** `hc` keeps names unique among a machine's live
  terminals, and every server is named `viewer-pages`, so two opens racing past `serverOn`
  can't start two: the second `hc run` is refused and `start` joins the terminal holding the
  name, asked of that core with `hc get <machine>/<name>` (`terminals()` catches up later).
  Tunnels join the same way under `tunnelName(machine, far host, port)`, the lookup's key.
- **The label is the opener's job.** `portOf` adds `viewer.port` as a host call of whatever
  view opened the page; if that view closes first (Esc in the picker, a dismissed menu), the
  server runs unlabelled and shows "Starting…" until the next open joins and labels it, Stop,
  or its idle hour.
- **The idle stop needs no timer.** `server.py` waits for a connection in one `select` with a
  3600 s timeout; when it expires the loop ends, the process exits, and `--rm` removes the
  terminal. This happens whether or not Herdr is running.
- **What it may serve resets on start.** `openPage` first resolves the page's repo (else its
  folder) with `ALLOW` in check mode, so a missing page, or one in a whole home or `/`, is
  refused before anything starts. A new server writes `~/.cache/herdr-viewer/roots` with only that folder;
  each page opened afterwards (or by an open that joined) appends its own through `ALLOW`.
  The server re-reads the file on every request, and checks the file it will hand out, a
  folder's `index.html` included, not only the path asked for.

## Tunnel

```mermaid
stateDiagram-v2
  [*] --> opening: a remote page or localhost URL opens (tunnel)
  opening --> open: ssh printed the ready line within 8 s (labelled viewer.ready)
  opening --> closed: no answer (killed, ssh output shown)
  open --> closed: Stop, or Stop on its page server
  open --> closed: its page server stopped (lock released)
  open --> closed: an hour without traffic (OpenSSH 9.7+)
  closed --> [*]
```

- **One tunnel per (machine, far host, port)**, reused once it is ready (`tunnel`). A live
  tunnel without `viewer.ready` is still opening: a second open waits for its ready line too
  rather than sending the browser to a port that isn't listening yet. Only a tunnel
  running on the Mac counts: `served()` skips tunnel terminals on other machines, which
  `terminals()` also lists, since their port isn't open here. Its local port is
  the remote port when that is free on the Mac, else any free one; after twenty taken ports
  the pick fails with an error. The pick (`port.py`) and ssh's bind are separate steps, so
  two different tunnels opened in the same instant can pick the same port: one fails with
  "didn't open", and opening it again works. Left as is: a rare race, and closing it means
  a retry or letting ssh choose, which loses the same-port URLs dev servers rely on.
- **`opening` ends on ssh's own word.** ssh listens on the local port before it opens the
  session, so the remote command's ready line means the tunnel answers. `lineFrom` starts
  `hc wait --output` before reading and returns as soon as either has the text (keeping a
  final read after the wait), since `hc wait` sees only output printed after it starts and
  reading first can miss a line printed in between. A page server's `port N` line is caught
  the same way (`portOf`).
- **Page server tunnels end when their server ends.** `server.py` takes a non-blocking
  exclusive POSIX lock (`fcntl.lockf` with `LOCK_NB`) on `~/.cache/herdr-viewer/server.lock`
  before touching `roots` — exiting at once if another page server holds it for that home —
  and writes its port for its lifetime. A page server's tunnel runs a remote `python3`
  watcher (`followServer`) that opens the lock file, confirms the port (a missing lock file,
  from an older `server.py`, still counts as ready and falls back to stdin EOF), prints the
  ready line itself (flushed), and only then blocks on `LOCK_SH` in a daemon thread while
  reading stdin on the main thread: when `server.py` exits (after its idle hour or `Stop`),
  the kernel releases the lock, the watcher exits, and ssh exits — with no polling, no
  connection to the server's socket, and on any OpenSSH version. When ssh closes first
  (`Stop` or `ChannelTimeout`), stdin EOF ends the watcher so nothing lingers on the remote.
- **Known limit:** `followServer` resolves `python3` through sshd's non-interactive `PATH`
  while `server.py` runs with the remote core's login `PATH` (a Mac without Command Line
  Tools has only a stub `/usr/bin/python3`); because the watcher prints the ready line
  itself, that fails as "The tunnel to X didn't open" instead of opening a dead page.
- **URL tunnels rely on ssh's idle timeout.** `openUrl` tunnels run `exec cat >/dev/null` and
  depend on `ChannelTimeout=global=3600` (OpenSSH 9.7+) so a dev server restart doesn't close
  them; older ssh ignores the option (9.6 accepts it and does nothing), so there a URL tunnel
  stays `open` until stopped.
- **Stopping a server stops its tunnels** (`stop`). A server that stops on its own (idle
  timeout, or killed elsewhere) also ends its tunnels when its lock is released.
- Change these diagrams with `serve`, `portOf`, `tunnel`, `followServer`, `stop` or `server.py`.
