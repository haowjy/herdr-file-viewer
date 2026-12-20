# herdr-file-viewer: code map

How the two pieces connect, who calls whom inside the core mod, what runs on which machine,
and what each keeps on disk. What each file is for is in [viewer/RECIPE.md](../viewer/RECIPE.md)
("Built from"); this page holds the connections and rules a file can't show on its own. State
machines: [state-machines/index.md](state-machines/index.md).

## Two pieces

`viewer/mods/viewer/` is the core and needs nothing else. `viewer-addons/` holds five clones of
Herdr mods (0.1.20: `viewer-files` from `files`, `viewer-tabs` from `sheet-tabs`,
`viewer-new-menu` from `new-menu`, `viewer-pane` from `sheet-pane`; 0.1.21: `viewer-picker` from `picker`) and `dock-main.json`, a clone of the `main` layout. A mod
can't import another mod's files, so the addons reach the core only through these seams, and
each one is a contract both sides must change together:

| Seam | From → to | Breaks if |
|---|---|---|
| Layout blocks `{mod: "viewer", props: {panel: true}}` (`files-doc`) and `{notes: true}` (`notes`) | `dock-main.json` → `PanelDoc`, `Notes` | a block id changes: `PanelDoc`, `Notes` and `viewer-tabs` look up `panel`, `panel-body`, `files-doc` and `notes` by id |
| VM mailbox `globalThis[Symbol.for("viewer.open-panel")] = {path, on, space}` | `viewer-files` click → `PanelDoc.render` | the key or shape changes on one side. Every mod runs in one VM, so the global is shared; `PanelDoc` takes it once and deletes it, and a restart can't replay it |
| VM global `globalThis[Symbol.for("viewer.notes-popout")]` = the Notes window's overlay id | `NotesWindow` (`notes.js`) → `viewer-tabs`' `notes` command, which closes it or opens one | the key changes on one side. The window sets it on open and deletes it on close; a restart clears it with the window |
| `openOverlay({mod: "viewer", props})` | `viewer-files` (`menu`, `open`), `viewer-tabs` (`notes` window, key `viewer-notes`) → `main.js` dispatch | the props names in `main.js` change, or a menu's row count (4 for a file, 3 for a folder) changes without the caller's popup height (`rows * 30 + 8`) |
| `openOverlay({mod: "viewer", kind: "popup", at: "top", …, props: {query}})` | `viewer-picker` (Cmd-P) hand-off → `Picker` with that text (`""`: empty, as Cmd-Shift-I opens it), searched from `start` | the picker drops `query`, the clone's copy of `oneLine` and copy/paste bindings drift from `shortcuts.js`, or `viewer/mod.json`'s overlay size changes without the clone's copy (`mod.open` takes no props, so the clone repeats it) |
| `tab.new` / `pane.split` with `mod: "viewer"` | `viewer-new-menu` Doc… and the `viewer-pane` header button (`{dir, on, empty: true}`), `viewer-files` folder double-click (`{dir, on}`) → `DocTab` | the props drift from `DocTab.toTab()` in `doc-tab.js` |
| `${appHome()}/mods/viewer/paste.py` | `viewer-files/clipboard.js` → the core's paste helper | `paste.py`'s arguments or output change, or `receive.py` leaves its folder |
| `mods/viewer/icons/file-text.svg` | `viewer-new-menu`, `viewer-pane` | the icon is renamed |
| `link_handlers: ["viewer"]` | the layout → `link.js` | a custom layout leaves it out: Cmd-click on terminal doc and HTML paths and localhost URLs stops reaching the viewer |
| Layout block `dashboards` `{mod: "openui-dashboard", props: {mode: "sidebar"}}`, the `viewer-pane` button's `pane.split {mod: "openui-dashboard", props: {mode: "page", page, split: true}}` (`page`: the terminal address without its `machine/` prefix), the block authored hidden and shown by the layout option `dashboards` (on by default; Herdr counts a block's mod as optional only when the block is authored hidden or an option can hide it, and a visible one with its mod missing makes dock-main unavailable), the button always on | `dock-main.json`, `viewer-pane` → the separate `openui-dashboard` mod (its own repo) | that mod renames its modes or props, or changes its page-id convention. A mod can't see whether another is installed, so the button shows either way, with `viewer-pane`'s own icon |

## The core mod

`main.js` is the one root view Herdr creates. It picks a mode from its props and keeps it as a
plain object, because Herdr calls `close(cx)` only on the root. Each host that shows a file owns
one `Viewer` and passes it callbacks (`header`, `remoteVisible`, `remoteFolder`, `autosave`,
`inset`, `link`), so the hosts differ only in their frame and policies.

```mermaid
flowchart TD
  main["main.js<br/>dispatch on props"]
  subgraph hosts["Hosts: one Viewer each"]
    DocTab["DocTab<br/>doc-tab.js"]
    PanelDoc["PanelDoc<br/>panel-doc.js"]
    DocWindow["DocWindow<br/>doc-window.js"]
    Notes["Notes, NotesWindow<br/>notes.js"]
  end
  Picker["Picker<br/>picker.js"]
  Overlays["Menu, Diagram<br/>menu.js, diagram.js"]
  Viewer["Viewer<br/>viewer.js"]
  SavedFile["SavedFile<br/>edit-buffer.js"]
  Document["document.js<br/>sections, YAML, CSV, code"]
  Image["image.js<br/>image cache"]
  Mermaid["mermaid.js<br/>mmdc or mermaid.ink"]
  Pages["pages.js<br/>open, page server, tunnels"]
  Serving["serving.js<br/>server status and Stop rows"]
  Folder["Folder<br/>folder.js"]
  Paths["paths.js<br/>list, stamps, watchChildren"]
  Storage["notes-storage.js"]
  Clip["clipboard.js"]
  Paste["paste.py<br/>receive.py"]
  Inbox["Inbox<br/>ui.js"]

  main --> hosts
  main --> Picker
  main --> Overlays
  hosts --> Viewer
  DocTab --> Folder
  DocTab --> Serving
  Notes --> Storage
  Notes --> SavedFile
  Viewer --> SavedFile
  Viewer --> Document
  Viewer --> Image
  Viewer --> Pages
  Viewer --> Paths
  Document --> Mermaid
  Folder --> Paths
  Folder --> Clip
  Clip --> Paste
  Picker -->|"openHere"| DocTab
  Picker --> Serving
  Serving --> Pages
  Overlays --> Pages
  Paths -.->|"post"| Inbox
  SavedFile -.->|"wake"| Inbox
  Inbox -.->|"next render"| hosts
```

Solid arrows are imports. Dotted arrows are the wake path below.

- **`Viewer` owns the shown file**: one visit at a time, holding its `SavedFile`, mode
  (Preview or Edit), parts, scroll section, the folder watch (local) or stamp check (remote),
  and the navigation guard. Leaving a file goes through `clearFile`, which releases all of it.
- **`SavedFile` owns the text** of one (machine, path), shared by every view of it through a
  module-level map. Views never write a file themselves: they call `flush`, `discard` or
  `load`, which run one at a time on that file's queue. Notes' rename and trash go through
  `SavedFile.rename` and `SavedFile.trash` so open views follow the file. Its states:
  [saved-file.md](state-machines/saved-file.md).
- **The wake path.** A folder watch (`watchChildren` in `paths.js`) and a buffer change
  (`SavedFile` telling its views) never redraw a view directly: they `post` work to that view's
  `Inbox` (`ui.js`), which rings it, and the view runs the work from its own next render. A
  hidden view doesn't render, so it catches up when shown and costs nothing until then. New
  cross-view work goes through an `Inbox`; a retained `cx` from another view redraws the
  wrong view and dies with it. Which view's calls the shared work runs as: [Whose host calls](#whose-host-calls).
- **One watch per folder** serves every view (`watchChildren`), within a budget of 48 of
  Herdr's 64 watch slots; folders over budget are re-checked every 10 seconds instead. A folder
  that doesn't exist yet (a space's Notes before its first note) is waited for with a watch on
  its parent or grandparent, never a whole home or `/`. Farther up, macOS's recursive watch
  would wake on every change in a big tree, so that case, and any watch that ends empty
  (rejected, over budget), falls back to the 10-second check rather than re-watching at once.
- **Remote files have no watch and no timer.** `Viewer.noticeRemote`, called from render,
  checks size and mtime of the shown remote file and folder in one `stamps` call when the
  person comes back: the window to the front, or focus having moved since this view's last
  render. Herdr never renders a hidden copy, so a doc tab can't see focus leave and return;
  every copy of the viewer mod counts focus moves in shared module state when it renders
  (`noticeFocus`, from `Doc.render`), and in `dock-main` the Notes sidebar renders on every
  tab switch. Without another shown viewer copy, a tab switch and back looks like no move, and
  the Reload button covers it. A click in Preview checks at most every 5 s (Edit has none: the save's
  `expected` text catches a change), and the header's Reload button checks at once. Any other
  render checks nothing: busy agents re-render a view all the time, which made a render-time
  check a poll. A hidden view doesn't render, so it never checks.
- **The picker** reads the focused terminal's printed paths, builds a project index only on the
  first search keystroke, and hands a chosen file to a Viewer under it through `openHere` in
  `doc-tab.js` (which posts to that Viewer's `Inbox`). Its index: [picker-index.md](state-machines/picker-index.md).
- **Which view a file gets** is decided once, by name, in `paths.js` (`PAGE`, `IMG`, `EXTERNAL`):
  a page opens in the browser, an image is drawn, an external file shows Open and Download, and
  anything else loads as text through `SavedFile`. A text load that finds a NUL or passes 1 MiB
  sets `SavedFile.notText` and the Viewer shows the external body; nothing else branches on
  file kind (`viewer-files` repeats only `PAGE`, since it can't import the core).
- **Files leave by copy** (`fetch.py` for Download and Open, `image.js` `cacheFor` for previews):
  a remote file's bytes come through `catArgv` in `paths.js`, never `hc exec`, which keeps only
  the first 8 MB a program prints and stops it within 10 minutes. `catArgv` reaches the machine
  the way `hc` does, from `hc machine ls --json`: a `via` machine's `target` is an sh line given
  the remote `cat` as its last argument; any other `target` goes to ssh after `--`, `host:port` split into
  `-p` and IPv6 brackets dropped. Tunnels use the same ssh parse (`sshDestination`) but need ssh's `-L`, so they don't
  work on a `via` machine. Each copy is checked against the stamped size before it takes its name.
  A download takes it with `os.link` in `fetch.py`, to the exact path: anything already under
  the name (a file, a folder, a link) means try `name (N).ext`, and the name is cut to fit 255
  bytes. `ln` would write inside a folder of that name and report success. `receive.py` (paste)
  publishes the same way but names copies `name-2.ext`, its own staging and no length cut.
- **Pages** (`pages.js`) open local and remote HTML through a page server (`server.py`) on
  that machine (directly over `127.0.0.1` locally, and through an ssh tunnel when remote),
  both Herdr terminals with `viewer.*` labels, so `terminals()` is the only record of what
  runs and every view reads the same state. Their lifecycle: [page-server.md](state-machines/page-server.md).

## Whose host calls

Every host call (`exec`, `hc`, `readTextFile`, `watchFolder`, `fs`, `cx.sleep`, a timer)
belongs to the mod copy whose call started the task making it, whatever its `owner`. When that
copy closes, its pending calls never settle: the awaiting code stops there for ever, its
`finally` never runs, and anything else awaiting the same promise stops too. `owner: null` keeps
a task from being cancelled; it does not move its calls to another copy. A menu popup closes as
soon as its row runs, a tab or popout when the person closes it, so this bites at once. Live run
of 9 Dec 2026: Download from the right-click menu started its `stamps` call on the remote and
never got the answer; an owner-less task the popup started never woke from its own
`cx.sleep(2000)`; a tab opened from the menu hung on "Loading…" at its first `exec`, while the
same tab opened by `herdr-app do tab.new` loaded at once.

So:

- **A view does its first work from its own render.** Herdr runs `init` inside the call that
  created the view (the menu click that ran `tab.new`), so `init` only builds state; the root
  view (`main.js`) calls the view's `start(cx)` from a timer its first render starts. The
  `Inbox` takes the context it keeps the same way, from its first `run` in render.
- **Work that must outlive its view is a detached process.** Download and Open run as one
  terminal on this computer each (`fetch.py`, started with `hc run --bg --no-parent --rm` and
  labelled `viewer.kind` `download` or `open`, `viewer.machine`, `viewer.path`), which stats the
  file, copies it, reveals or opens it, and reports a failure with a system notification (macOS
  `osascript`, Linux `notify-send` when present), since no view may be left to show it. The
  click shows a toast and starts the process; the menu waits for the start, then closes. One run
  per file is a lock file the process takes (a second Download exits, a second Open waits for the
  first's copy), not state in the mod, so it also holds across a mod reload. A preview's fetch
  stays in its view: closing it abandons the wait, and a copy already running still finishes
  into the cache (its shell renames it there), where the next view finds it.
- **Shared work moves when its view goes.** The one folder watch per folder runs as calls of
  one listening view, started through that view's `Inbox`. When that view stops listening,
  every remaining listener's `Inbox` is asked to start it again, the first to render takes it,
  and every listener relists (a listing the old watch started may never finish).
- **A module-level cache holds settled values only** (`pythonSource`, the cache folders being
  made, `findCli`): a promise another view started may never settle, so nothing caches one for
  others to await. Two views asking at the same moment both do the work; that costs a duplicate
  `mkdir` or lookup, not a hang.
- **Open: `SavedFile`'s queue breaks this rule.** It chains each operation on the one before,
  and each runs as calls of the view that asked. A view closing mid-operation (a remote save from
  `close`, which Herdr cuts off after 250 ms) would leave that file's queue, and every later
  load or save of it, stuck until the mod reloads. Read from the code, not yet reproduced; the
  fix (the queue learning which view each operation belongs to, and moving on when it closes)
  is a change of its own.

## What runs where

Everything below runs on the Mac running Herdr unless it says `on`, which means a one-shot
`hc exec --on <machine>` process (or, for a page server, a terminal started with
`hc run`, with `--on` when remote). Nothing runs on either machine between those calls except the watches, the page
server and the tunnels.

The Python helpers are the `.py` files beside the JavaScript, each run through `python()` in
`python.js`: by path here, and on another machine from a copy in its `~/.cache/herdr-viewer/py/`
that the build's first call there installs, so a picker keystroke sends only its arguments.
`save.py` (remote save) and remote `server.py` are sent as `python3 -c` text instead: a save goes through `hc exec -i`
for its stdin, and the page server is a terminal started with `hc run` (local `server.py` runs by path).

| What | Where | Lives |
|---|---|---|
| The mods (QuickJS in Herdr's VM) | Mac | while Herdr runs |
| Folder watches (`watchFolder`) | Mac, local folders only | while a view lists or shows the folder |
| `stamps.py`, `list`, `isFile`, `notes.py`, remote save (`save.py`), paste receive (`receive.py`) | `on` the file's machine | one call; local Notes create, search and `space.json` use `fs/promises`, and a local paste receives inside `paste.py` |
| A file copy (`catArgv`: ssh or the machine's `--via` line, then `cat`): remote images | Mac, `cat` on the file's machine | one copy, for a shown image; at most 10 minutes. Closing the view doesn't stop a copy already running: it lands in the cache |
| Download, Open in default app (`fetch.py`, a terminal labelled `viewer.kind=download` / `open`) | Mac; its stat (`hc exec`) and `cat` on the file's machine | one click, until the copy ends: no time limit, and closing the view doesn't stop it |
| Picker `build` / `search` / `browse` (`picker.py`) | the focused terminal's machine, Mac or `on` | one call; Herdr may kill a build when the picker closes |
| `paste.py` reading the clipboard | Mac | one paste |
| `mmdc`, `curl` (image URLs), `open` / `xdg-open` (local files, external files, pages, http(s) and `mailto:` URLs) | Mac | one call; mermaid.ink through `fetch` |
| Page server (`server.py`, terminal `viewer-pages`) | Mac or `on` the page's machine | until stopped, or an hour without a connection |
| Tunnel (`ssh -L`, terminal `viewer-tun-…`) | Mac; remote `python3` lock watcher for page servers, `cat` for URLs | until stopped, its page server exits, or an hour without traffic (OpenSSH 9.7+) |

## Data on disk

`appHome` is `~/.config/herdr-app` on the Mac.

| Path | Machine | Holds | Written by |
|---|---|---|---|
| `appHome/data/drafts/<sha256>.json` | Mac | unsaved text of one (machine, path) with its baseline | `SavedFile`, even for remote files |
| `appHome/data/recovered/*.md` | Mac | text kept when a reload, trash or rename replaced it; the person is notified of the path | `SavedFile` |
| `appHome/data/saves/` | Mac | a remote save's payload while it is sent, then deleted | `SavedFile` |
| `appHome/data/images/` | Mac | images and files opened in their app, keyed by content (a local file up to 64 MiB) or by (machine, path, size, mtime); swept daily of files unused for a week. `<copy>.lock` while an Open copies it | `image.js`, `fetch.py` (same names) |
| `appHome/data/mermaid/` | Mac | rendered SVGs and `puppeteer.json`; same sweep | `mermaid.js` |
| `appHome/data/viewer/` | Mac | the mod's `localStorage`: last section read per file (200 files) | Herdr, for `viewer.js` |
| `appHome/shared.json` | Mac | shared state: `viewer.mermaid-ink`, popout sizes, each pane's shown file, the last note per space, hidden-files toggle | Herdr, from `setShared` |
| `appHome/data/notes/<space>-<id>/` | Mac | a local space's notes, their pasted images, `space.json` | `notes-storage.js`, `clipboard.js` |
| `~/.config/herdr-app/data/notes/<space>-<id>/` | the remote | a remote space's notes, the same folder that machine's own Herdr uses | `notes-storage.js` |
| `~/.cache/herdr-viewer/picker/index-v1-<key>` | the indexed machine | a NUL-separated path index; reused for 60 s, deleted after 10 min unused | `picker.py build` |
| `~/.cache/herdr-viewer/py/<name>-<hash>.py` | the remote | the Python helpers a call runs there (`picker.py`, `notes.py`, `stamps.py`), so a call sends only its arguments; a newer build's copy replaces the older and clears temp copies a killed install left | `python.js` |
| `~/.cache/herdr-viewer/roots` | Mac or the remote | folders the page server may hand out, emptied when it starts | `pages.js` (`ALLOW`), read by `server.py` per request |
| `~/.cache/herdr-viewer/server.lock` | Mac or the remote | the running page server's port, held under `LOCK_EX` so its tunnels exit when it does | `server.py`, watched by `pages.js` (`followServer`) |
| `.viewer-paste-*` beside the destination | either | a paste in progress; cleared after an hour if abandoned. The sweep (`receive.py`) removes any `.viewer-paste-*` folder over an hour old in the folder pasted into, so a person's own folder with that prefix would go too. Left as is: these folders come only from the paste's own random `mktemp`/`TemporaryDirectory` names and nothing else creates that prefix, while a fixed staging folder like the downloads' would leave a hidden folder in every folder pasted into | `paste.py`, `receive.py` |
| `<Downloads>/.herdr-viewer-downloads/<uuid>` (macOS `~/Downloads`; Linux `xdg-user-dir DOWNLOAD`) | this computer | a download in progress, hard-linked to its real name in Downloads when complete, and `<sha256 of [machine, path]>.lock`, one per file downloaded, held while it downloads. The folder is the viewer's, inside Downloads so the link stays on one disk; the next download clears its files over an hour old and touches nothing else in Downloads | `fetch.py` |
