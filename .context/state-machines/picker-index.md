# State machine: the picker's project index

The list of doc paths the doc picker searches (Cmd-Shift-I, or Cmd-P's docs row and hand-offs with the addons), on the machine of the focused terminal (or the active
space). It has two halves: what one open picker holds (`Picker.index`
in `viewer/mods/viewer/picker.js`) and the index file on that machine
(`~/.cache/herdr-viewer/picker/index-v1-<key>`, written by `build` in `picker.py`,
`pickerExec` in `picker.js`). The key hashes the focused folder, the roots and the skip list, so a change
to any of them is a different file.

## In one open picker

```mermaid
stateDiagram-v2
  [*] --> none: picker opens
  none --> building: first search keystroke (buildIndex)
  building --> ready: build replied with a path
  building --> failed: build errored
  ready --> [*]: picker closes
  failed --> [*]: picker closes
  none --> [*]: picker closes
```

- **Only a search builds.** Enter on a terminal entry, an empty query, a typed path (`~/…`,
  `/…`, `./…`, `../…`), a URL and a URL still being typed (`http://`, `localhost:`) never start a build (`buildIndex`). Keystrokes during `building` show
  "Indexing projects…" and wait for this one build.
- **`ready` may be partial**: a root couldn't be read, or the index hit 100,000 paths or 64 MiB.
  The picker then says "Project search is partial".
- **`failed` is an index with an empty path**, so searches still match the terminal's printed
  paths and report "Project search is partial".
- Each open starts at `none`; what lasts between opens is the file below.

## The index file

```mermaid
stateDiagram-v2
  [*] --> fresh: a build walks the roots and publishes the file
  fresh --> stale: 60 s after it was written
  stale --> fresh: a build with the same key rebuilds it
  stale --> deleted: any build sees it unread and unwritten for 10 min
  deleted --> [*]
```

- **A fresh file is reused** by a build with the same key instead of walking again (`build` in `picker.py`).
- **The sweep needs no timer.** Each build first deletes files under the cache whose access and
  modification times are both over 10 minutes old (`build`); an unused file waits for the next
  build on that machine.
- **A killed build leaves nothing new.** The walk spools into an anonymous temporary file and
  publishes with `os.replace` from an `index-tmp-` file; a staging file left by a kill matches
  the same sweep.
- **A whole home or `/` is never walked**, checked after a root resolves to its git repo.
- Change these diagrams with `buildIndex`, `refresh` or `build` in `picker.py`.
