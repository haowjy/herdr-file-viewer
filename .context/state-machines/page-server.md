# State machine: a page server and its tunnels

How a remote HTML page reaches the browser on the Mac (`viewer/mods/viewer/pages.js`). Each
machine has at most one page server (`server.py`, started with `hc run --on`), and each port
on a machine has at most one tunnel (`ssh -L` on the Mac). Both are Herdr terminals labelled
`viewer.kind`, `viewer.machine`, `viewer.port` and, on a tunnel, `viewer.local` and `viewer.host`
(the far end: `127.0.0.1` for the page server and links naming it, `localhost` for the rest). The mod keeps
no state of its own: `served()` (`pages.js:47`) reads `terminals()` on every render, so every
view, and a restarted Herdr, sees the same thing.

## Page server

```mermaid
stateDiagram-v2
  [*] --> starting: Serve, or Start it and open (serve)
  starting --> serving: server printed its port, labelled viewer.port
  starting --> stopped: no port within 8 s (killed)
  serving --> stopped: Stop (hc kill)
  serving --> stopped: an hour without a connection
  stopped --> [*]
```

- **Only the person starts a server**, from the Serve row or the banner over a remote page
  (`serving.js`). Opening a remote page while none runs shows the page as source with that
  banner; it never starts one by itself.
- **`starting` is a live terminal without `viewer.port`.** `serverOn(on).port` is null then,
  and every view shows "Starting…". A second Serve joins the starting server instead of
  launching another (`serve`, `:129`). Its port line was usually printed already, so the
  join reads it first (`portOf`, `:116`) and waits only when it isn't there yet.
- **The idle stop needs no timer.** `server.py` waits for a connection in one `select` with a
  3600 s timeout; when it expires the loop ends, the process exits, and `--rm` removes the
  terminal. This happens whether or not Herdr is running.
- **What it may serve resets on start.** `server.py` empties `~/.cache/herdr-viewer/roots`;
  each page opened afterwards appends its repo (else its folder) through `ALLOW` (`:30`),
  refusing a whole home or `/`. The server re-reads the file on every request.

## Tunnel

```mermaid
stateDiagram-v2
  [*] --> opening: a remote page or localhost URL opens (tunnel)
  opening --> open: ssh printed the ready line within 8 s
  opening --> closed: no answer (killed, ssh output shown)
  open --> closed: Stop, or Stop on its page server
  open --> closed: an hour without traffic (OpenSSH 9.7+)
  closed --> [*]
```

- **One tunnel per (machine, port)**, reused while it is up (`tunnel`, `:86`). Only a tunnel
  running on the Mac counts: `served()` skips tunnel terminals on other machines, which
  `terminals()` also lists, since their port isn't open here. Its local port is
  the remote port when that is free on the Mac, else any free one; after twenty taken ports
  the pick fails with an error.
- **`opening` ends on ssh's own word.** ssh listens on the local port before it opens the
  session, so the remote command's ready line means the tunnel answers. One `hc wait --output`
  catches it; a line printed before the wait started is found by the `hc read` after the
  wait's timeout. A fresh page server's `port N` line is caught the same way (`portOf`, `:116`).
- **The idle stop is ssh's.** `ChannelTimeout=global=3600` closes every channel after an hour
  without traffic, including the silent `cat` session, and ssh exits. Older ssh ignores the
  option (9.6 accepts it and does nothing), so there the tunnel stays `open` until stopped.
- **Stopping a server stops its tunnels** (`stop`, `:58`). A server that stopped itself leaves
  its tunnel to stop on its own idle hour.
- Change these diagrams with `serve`, `portOf`, `tunnel`, `stop` or `server.py`.
