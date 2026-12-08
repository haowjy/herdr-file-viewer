# Viewer addons

Three small clones of Herdr's own panels, plus a cloned layout that uses them. They give the file viewer entry points: clicking a text file or image opens it inside the Files panel, right-clicking offers a viewer menu, and the tab bar's `+` menu gains a **Doc…** row that opens a blank viewer. The core `viewer/` piece must be installed; these addons are optional.

**Stock Herdr only.** On a Herdr build with mod extension points the core piece does all of this itself, and installing these too shows a second Files viewer and Notes list in `dock-main`. Before installing, check which build runs (Herdr rewrites `herdr.d.ts` on every start):

```sh
grep -qs callHandler ~/.config/herdr-app/herdr.d.ts && echo extension-points || echo stock
```

Install these only on `stock`. On `extension-points`, install `viewer/` alone (its `RECIPE.md`).

![Viewer addons](preview.png)

## What you see

- The tab bar is Herdr's sheet tab row: rounded active tab on the sheet, a `+` button, Files and Changes, and window controls where the system draws none. Its `+` menu has one extra row, **Doc…**, with a file icon.
- The Files panel lists the focused pane's folder, folders first, with Git marks. Clicking a file sends it to the panel’s viewer (`files-doc`), which displays text and images and reports unsupported binary files; clicking an `.html` / `.htm` file opens the browser, and clicking a `.pdf` opens the system viewer. Clicking a folder expands it; double-clicking opens that folder in a viewer pane beside yours, just like a doc.
- Click the **Files** header, then Ctrl-V / Ctrl-Shift-V (Cmd-V on macOS) to save an image or copy files from the clipboard into the folder named in the header. This is the root of the Files list, even when rows below it are expanded. The last saved file is selected. This works on remote folders too; it does not use terminal paste.
- Right-clicking a file in that panel opens a three-row popup in consistent Copy → Open order: **Copy path**, then **Open in this tab** / **Open in new tab** (or **Open in browser** / **Show source** for an HTML file).
- The layout (`dock-main`) is Herdr's current `main` sheet: sidebar with Spaces, Agents and per-space Notes (`ctrl-shift-j` / `cmd-shift-j` sends `viewer.notes`, which the Notes list answers by toggling the floating Notes popout), rounded pane sheet, and a Files/Changes panel whose `panel-body` stack holds `files`, `files-doc` (with Pop out and Open as tab) and `changes`.

## How it behaves

- `viewer-files` uses the shipped Files refresh (shared Git status, folder watch, 10s poll, pause while the window is inactive). Rows act on the file under the pointer, not the focused terminal. A file click writes `{ path, on, space, at }` to the `viewer.open-panel` shared key and selects `files-doc` in the `panel-body` stack. The panel takes the request once. On a space switch, it saves unsaved edits or keeps them as a draft, and the tab bar restores the new space’s Files list, Changes panel, or hidden panel. Clicking an HTML page or PDF goes through the viewer's one-row `open` popup. A double-click on a folder runs `pane.split` with `{dir, on}` directly, so it opens a folder view beside the focused pane rather than reading the directory as a file.
- Right-click builds a popup sized `rows * 30 + 8`, passing `{path, on, dir}` to the viewer's `menu` mode. All items act on that path, then close the overlay.
- The Files panel handles paste only while it has keyboard focus. `viewer-files` runs the core viewer's `paste.py`. It uses local clipboard tools and `python3` on the app and destination machines. A paste can total up to 4 GiB locally or 512 MiB remotely. Images use 0666 minus the destination process’s umask; copied files keep their read, write and execute permissions where supported.
- `viewer-tabs` opens `viewer-new-menu` from `+` at 250×543 px instead of the shipped `new-menu`, and treats `files-doc` as part of `files` so the Files button stays lit and per-space panel memory doesn't snap back. Everything else about the tab bar is unchanged.
- `viewer-new-menu` reads the folder from the focused pane, falling back to the focused terminal's cwd or the active space's folder, on that machine. **Doc…** calls `tab.new` with `mod: "viewer"` and `{dir, on, empty: true}`, making a blank viewer in that folder. The folder is read at click time, before `tab.new` changes focus.
- The layout is installed, not switched to. Pick it with `cmd-shift-l`; `ctrl-alt-shift-escape` always returns to Herdr's default.

## Built from

- `mods/viewer-files/main.js` — `mod.clone` of Herdr 0.1.20's `files`, handing file clicks to `viewer.open-panel` + `layout.select files-doc` (HTML and PDFs via the viewer's `open` popup), a direct `pane.split` for folder double-clicks, and the three-row menu. It owns the only Files-to-panel sender; it can't import the core viewer across mod folders. Its icons stay in its own folder.
- `mods/viewer-tabs/main.js` — clone of `sheet-tabs` (0.1.20), including `sidebar.js` and the tab-foot SVGs. The `+` button opens `mod: "viewer-new-menu"`, and `shownPanel` treats `files-doc` as `files`. Those are its only changes. Window-control icons stay on the shipped `tabs` mod.
- `mods/viewer-new-menu/main.js` — clone of `new-menu` (0.1.20). Adds `currentFolder()` and the Doc… row, and grows the menu height by 31px. It loads `mods/viewer/icons/file-text.svg` from the core piece.
- `layouts/dock-main.json` — clone of `main` (0.1.20). Uses `viewer-tabs` for the tab row, `viewer-files` for `files`, adds a `files-doc` viewer block (`{ panel: true }`) in `panel-body`, and adds a `notes` viewer block (`{ notes: true }`) under `agents` in `sidebar-lists`. Lists `viewer` in root `link_handlers` so the core mod's `link.js` handles Ctrl/Cmd-click on terminal doc paths (try `./notes.md:42`). The sheet, pane corners and layout options are inherited from `main`.
- `keys.json` — adds `layout:dock-main` bindings (`ctrl-shift-j` / `cmd-shift-j` → `viewer.notes`, the core mod's command). When updating from an install that bound `viewer-tabs.notes`, replace those two values.
- Entry points used: `openOverlay` with `mod: "viewer"`, `tab.new {mod:"viewer", props:{dir,on,empty:true}}`, `run("pane.split")`, `run("layout.select")`, `closeOverlay`. APIs: `exec`, `watchFolder`, `focused`, `panes`, `spaces`, `openOverlay`, `run`, `shared`, `setShared`, `theme`, `settings`.

## Watch out

- These are clones of shipped code at version 0.1.20, recorded in each `mod.json` and the layout's `cloned_from`. Herdr replaces shipped mods and layouts at startup but leaves clones alone. After upgrading Herdr, re-clone and redo these changes to pick up newer shipped code.
- Names must stay unique. If `viewer-tabs`, `viewer-files`, `viewer-new-menu` or `dock-main` already exist, rename every reference together: the layout's `mod` values, `openOverlay` mod names and the mods' own asset paths.
- The hand-off is shared data so a panel mounting for the first time gets the click, and the fork's isolated link handler can use the same key. `shared.json` persists it, so the panel ignores a click older than 10 s: a restart cannot replay it.
- A popup needs its height up front. The viewer's `menu` mode always draws three rows for a file and `viewer-files` sizes its popup to `rows * 30 + 8`; changing the menu's row count means changing both.
- The Doc… row's props must stay in step with `DocTab.toTab()` in the core piece's `doc-tab.js`, or blank docs will behave differently depending on how they were opened.
- This piece does nothing without the `viewer` mod installed. It does not switch layouts for you.
- Never install it on a Herdr with extension points (the check above). There the core mod's `blocks` add `viewer:files-doc` and `viewer:notes` to every layout, `dock-main` included, beside this layout's `files-doc` and `notes`. When Herdr upstream gains the same points, the clone each one replaces leaves this piece.

## Done when

- The build check above prints `stock`.
- `herdr-app check` passes for `mods/viewer-files`, `mods/viewer-tabs` and `mods/viewer-new-menu`.
- After switching to `dock-main`, the `+` menu shows Doc… and opens a blank viewer in the folder Files is looking at.
- Clicking a text file, Markdown file, or image in the Files panel opens it inside the panel (`files-doc`), with the Files button staying lit; HTML opens in the browser; PDF opens in the system viewer; double-clicking a folder opens it in a viewer pane beside the focused one.
- Pasting into the focused Files list saves in its root folder and selects the new file. The same key still pastes normally in terminals.
- The left sidebar shows a per-space Notes section under Agents, and `ctrl-shift-j` / `cmd-shift-j` (or the Pop out button) toggles the floating Notes popout. Open a note and paste an image in Edit to save it beside the Markdown file in the space's Notes folder on its machine; use **Copy path** to find both files.
- Right-clicking a file shows the viewer menu, and every row acts on the clicked file.
- A Herdr restart leaves these mods and the layout in place.
