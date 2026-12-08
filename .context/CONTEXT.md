# herdr-file-viewer: code map

How the two pieces connect, who calls whom inside the core mod, what runs on which machine,
and what each keeps on disk. What each file is for is in [viewer/RECIPE.md](../viewer/RECIPE.md)
("Built from"); this page holds the connections and rules a file can't show on its own. State
machines: [state-machines/index.md](state-machines/index.md).

## Two installs

`viewer/mods/viewer/` is the core and needs nothing else. How it reaches Herdr's Files panel,
sidebar and `+` menu depends on the Herdr build; the core carries both sides, so one branch
serves both installs, and the installs are never mixed (a fork with the addons would show
`files-doc` beside `viewer:files-doc`, and two Notes lists).

**On Jimmy's Herdr fork** (`callHandler` in `herdr.d.ts`), the core alone uses the fork's
extension points. Each is a contract with Herdr, documented in the installed `AGENTS.md` under
"This build's additions":

| Seam | From → to | Breaks if |
|---|---|---|
| `mod.json` `blocks`: `files-doc` in `panel-body` after `files` (`"tab": "files"`), `notes` in `sidebar-lists` after `agents` | Herdr → `PanelDoc`, `Notes`, as `viewer:files-doc` / `viewer:notes` | a target id leaves Herdr's layouts (reported in `herdr-app status`), or code looks a block up by id without `viewerBlock` |
| link rule `.` + `link.js` `handleLink`, `source.mod === "files"` | Files click (`offerFile`) → HTML `openAny`, PDF `openAny`, rest `openInPanel` (`pages.js`): the `viewer.open-panel` shared key + `layout.select viewer:files-doc` | the rule narrows (Files clicks on other files go to Files' own preview) or the key's shape changes |
| `mod.json` `menus` rows, `"handler": true` | + menu (`new`, target `{space, folder}`) and Files right-click (`files`, target `{path, on, dir, isDir}`) → `row.js` `handleRow` | `args.do` values drift between `mod.json` and `row.js`; Doc… props drift from `DocTab.toTab()` |
| `"paste_handler": true` | Files paste → `paste.js` `handlePaste({dir, on})` → `pasteInto` → `paste.py`, answering the last saved path | `paste.py`'s output changes |
| `viewer.notes` command (the person binds it in `keys.json`) | Herdr → the sidebar `Notes` copy → `toggleNotesPopout` | the sidebar list stops being the only copy that awaits `nextCommand` (each listening copy toggles once) |

Handlers (`link.js`, `row.js`, `paste.js`) run without a view or `cx`, each call in a fresh
QuickJS VM of its own (Herdr's `call_module` → `new_isolated`) that is dropped when the call
returns. Nothing they set on `globalThis` or in a module-level variable reaches a view or the
next call: they open tabs, panes or the browser, or hand work to the panel through shared data
(`setShared`, which every VM reads). Module caches they touch (`homeOf`, `sweepCache`'s daily
timer) start empty on each call: a remote `~` path costs one extra `exec`, and a remote HTML
open may run the image-cache sweep again; keep anything a handler must remember in shared data.

**On stock Herdr**, `viewer-addons/` holds three clones of Herdr 0.1.20 mods (`viewer-files`
from `files`, `viewer-tabs` from `sheet-tabs`, `viewer-new-menu` from `new-menu`) and
`dock-main.json`, a clone of the `main` layout. A mod can't import another mod's files, so the
addons reach the core only through these seams, and each one is a contract both sides must
change together:

| Seam | From → to | Breaks if |
|---|---|---|
| Layout blocks `{mod: "viewer", props: {panel: true}}` (`files-doc`) and `{notes: true, collapsible: true}` (`notes`) | `dock-main.json` → `PanelDoc`, `Notes` | a block id changes: `PanelDoc`, `Notes` (through `viewerBlock`) and `viewer-tabs` look up `panel`, `panel-body`, `files-doc` and `notes` by id |
| Shared key `viewer.open-panel` = `{path, on, space, at}` | `viewer-files` click → `PanelDoc.render` | the key or shape changes on one side. `PanelDoc` takes it once and clears it to `null`. `shared.json` persists every `setShared`, so a click whose panel never rendered would survive a restart; `PanelDoc` drops one older than 10 s (`at`). The fork's `link.js` writes the same key (see above) |
| `openOverlay({mod: "viewer", props})` | `viewer-files` (`menu`, `open`) → `main.js` dispatch | the props names in `main.js` change, or a menu's row count changes without the caller's popup height (`rows * 30 + 8`) |
| `tab.new` / `pane.split` with `mod: "viewer"` | `viewer-new-menu` Doc… (`{dir, on, empty: true}`), `viewer-files` folder double-click (`{dir, on}`) → `DocTab` | the props drift from `DocTab.toTab()` in `doc-tab.js` |
| `${appHome()}/mods/viewer/paste.py` | `viewer-files/clipboard.js` → the core's paste helper | `paste.py`'s arguments or output change |
| `mods/viewer/icons/file-text.svg` | `viewer-new-menu` | the icon is renamed |
| `link_handlers: ["viewer"]` | the layout → `link.js` | a custom layout leaves it out: Cmd-click on terminal paths stops reaching the viewer |
| `viewer.notes` in `viewer-addons/keys.json` (`layout:dock-main`) | Herdr → the sidebar `Notes` copy | as on the fork |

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
  Serving["serving.js<br/>Serve and Stop rows"]
  Folder["Folder<br/>folder.js"]
  Paths["paths.js<br/>list, stamps, watchChildren"]
  Storage["notes-storage.js"]
  Clip["clipboard.js"]
  Paste["paste.py"]
  Inbox["Inbox<br/>ui.js"]
  Handlers["link.js, row.js, paste.js<br/>Herdr calls, no view"]

  main --> hosts
  main --> Picker
  main --> Overlays
  Handlers --> Pages
  Handlers --> Clip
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
  (`SavedFile` telling its views) run in tasks no view owns, so closing one view never stops
  another's. They never redraw a view directly: they `post` work to that view's `Inbox`
  (`ui.js`), which rings it, and the view runs the work from its own next render. A hidden
  view doesn't render, so it catches up when shown and costs nothing until then. New
  cross-view work goes through an `Inbox`; a retained `cx` from another view redraws the
  wrong view and dies with it.
- **One watch per folder** serves every view (`watchChildren`), within a budget of 48 of
  Herdr's 64 watch slots; folders over budget are re-checked every 10 seconds instead.
- **Remote files have no watch.** `Viewer.armPoll` checks size and mtime of the shown remote
  file and folder in one `stamps` call, about every 4 seconds while the window is active and
  20 while it isn't, only while the host says it is visible.
- **The picker** reads the focused terminal's printed paths, builds a project index only on the
  first search keystroke, and hands a chosen file to a Viewer under it through `openHere` in
  `doc-tab.js` (which posts to that Viewer's `Inbox`). Its index: [picker-index.md](state-machines/picker-index.md).
- **Pages** (`pages.js`) open local HTML and PDFs with the system opener. A remote page goes
  through that machine's page server (`server.py`) and an ssh tunnel, both Herdr terminals with
  `viewer.*` labels, so `terminals()` is the only record of what runs and every view reads the
  same state. Their lifecycle: [page-server.md](state-machines/page-server.md).

## What runs where

Everything below runs on the Mac running Herdr unless it says `on`, which means a one-shot
`hc exec --on <machine>` process (or, for the page server, a terminal started with
`hc run --on`). Nothing runs on either machine between those calls except the watches, the page
server and the tunnels.

| What | Where | Lives |
|---|---|---|
| The mods (QuickJS in Herdr's VM) | Mac | while Herdr runs |
| `link.js`, `row.js`, `paste.js` handlers | Mac, a fresh isolated VM per call | one call each, under Herdr's timeout (30 s; paste longer) |
| Folder watches (`watchFolder`) | Mac, local folders only | while a view lists or shows the folder |
| `stamps`, `list`, `isFile`, notes catalog, remote save (`REMOTE_WRITE`), paste receive, image `cat` | `on` the file's machine | one call |
| Picker `build` / `search` / `browse` (`PICKER` in `picker.js`) | the focused terminal's machine, Mac or `on` | one call; Herdr may kill a build when the picker closes |
| `paste.py` reading the clipboard | Mac | one paste |
| `mmdc`, `curl` (mermaid.ink, image URLs), `open` / `xdg-open` | Mac | one call |
| Page server (`server.py`, terminal `viewer-pages`) | `on` the page's machine | until stopped, or an hour without a connection |
| Tunnel (`ssh -L`, terminal `viewer-tun-…`) | Mac, `cat` session on the machine | until stopped, or an hour without traffic (OpenSSH 9.7+) |

## Data on disk

`appHome` is `~/.config/herdr-app` on the Mac.

| Path | Machine | Holds | Written by |
|---|---|---|---|
| `appHome/data/drafts/<sha256>.json` | Mac | unsaved text of one (machine, path) with its baseline | `SavedFile`, even for remote files |
| `appHome/data/recovered/*.md` | Mac | text kept when a reload, trash or rename replaced it; the person is notified of the path | `SavedFile` |
| `appHome/data/saves/` | Mac | a remote save's payload while it is sent, then deleted | `SavedFile` |
| `appHome/data/images/` | Mac | images and PDFs keyed by content (local) or by (machine, path, size, mtime); swept daily of files unused for a week | `image.js` |
| `appHome/data/mermaid/` | Mac | rendered SVGs and `puppeteer.json`; same sweep | `mermaid.js` |
| `appHome/data/viewer/` | Mac | the mod's `localStorage`: last section read per file (200 files) | Herdr, for `viewer.js` |
| `appHome/shared.json` | Mac | shared state: `viewer.mermaid-ink`, popout sizes, each pane's shown file, the last note per space, hidden-files toggle | Herdr, from `setShared` |
| `appHome/data/notes/<space>-<id>/` | Mac | a local space's notes, their pasted images, `space.json` | `notes-storage.js`, `clipboard.js` |
| `~/.config/herdr-app/data/notes/<space>-<id>/` | the remote | a remote space's notes, the same folder that machine's own Herdr uses | `notes-storage.js` |
| `~/.cache/herdr-viewer/picker/index-v1-<key>` | the indexed machine | a NUL-separated path index; reused for 60 s, deleted after 10 min unused | `PICKER` build |
| `~/.cache/herdr-viewer/roots` | the remote | folders the page server may hand out, emptied when it starts | `pages.js` (`ALLOW`), read by `server.py` per request |
| `.viewer-paste-*` beside the destination | either | a paste in progress; cleared after an hour if abandoned | `paste.py` |
