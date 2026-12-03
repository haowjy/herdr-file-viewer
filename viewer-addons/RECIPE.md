# Viewer addons

Three small clones of Herdr's own panels, plus a cloned layout that uses them. They give the file viewer entry points: clicking a Markdown file in the Files panel opens it with the viewer, right-clicking offers a viewer menu, and the tab bar's `+` menu gains a **Doc…** row that opens a blank viewer. The core `viewer/` piece must be installed; these addons are optional.

![Viewer addons](preview.png)

## What you see

- The tab bar is Herdr's sheet tab row: rounded active tab on the sheet, a `+` button, Files and Changes, and window controls where the system draws none. Its `+` menu has one extra row, **Doc…**, with a file icon.
- The Files panel lists the focused pane's folder, folders first, with bounded read-only previews and Git marks. Clicking a `.md` / `.mdx` / `.markdown` file opens it in the viewer beside your panes; clicking an `.html` / `.htm` file opens the browser. Clicking a folder expands it; double-clicking opens that folder in a viewer pane beside yours, just like a doc.
- Right-clicking a file in that panel opens a three-row popup: **Open in this tab**, **Open in new tab**, **Show source** (or **Open in browser** for an HTML file), plus **Copy path** as the shared third row.
- The layout (`dock-main`) is Herdr's current `main` sheet: sidebar with Spaces and Agents, rounded pane sheet, and a Files/Changes panel that is hidden until opened from the tab bar.

## How it behaves

- `viewer-files` uses the shipped Files refresh (shared Git status, folder watch, 10s poll, pause while the window is inactive). Rows act on the file under the pointer, not the focused terminal. A click on a doc or page goes through the viewer's `open` mode: a one-row popup says "Opening …" and closes once the file is open. A double-click on a folder runs `pane.split` with `{dir, on}` directly, so it opens a folder view beside the focused pane rather than reading the directory as a file. Other files keep the panel's own preview.
- Right-click builds a popup sized `rows * 30 + 8`, passing `{path, on, dir}` to the viewer's `menu` mode. All items act on that path, then close the overlay.
- `viewer-tabs` opens `viewer-new-menu` from `+` at 250×543 px instead of the shipped `new-menu`. Everything else about the tab bar is unchanged.
- `viewer-new-menu` reads the folder from the focused pane, falling back to the focused terminal's cwd or the active space's folder, on that machine. **Doc…** calls `tab.new` with `mod: "viewer"` and `{dir, on, empty: true}`, making a blank viewer in that folder. The folder is read at click time, before `tab.new` changes focus.
- The layout is installed, not switched to. Pick it with `cmd-shift-l`; `ctrl-alt-shift-escape` always returns to Herdr's default.

## Built from

- `mods/viewer-files/main.js` — `mod.clone` of Herdr 0.1.20's `files`, with a `DOC` / `PAGE` test, an `openOverlay` popup into `mod: "viewer"`, a direct `pane.split` for folder double-clicks, and the three-row menu. Its icons stay in its own folder.
- `mods/viewer-tabs/main.js` — clone of `sheet-tabs` (0.1.20), including `sidebar.js` and the tab-foot SVGs. The `+` button opens `mod: "viewer-new-menu"`. Window-control icons stay on the shipped `tabs` mod.
- `mods/viewer-new-menu/main.js` — clone of `new-menu` (0.1.20). Adds `currentFolder()` and the Doc… row, and grows the menu height by 31px. It loads `mods/viewer/icons/file-text.svg` from the core piece.
- `layouts/dock-main.json` — clone of `main` (0.1.20). It differs from the shipped layout in exactly two values: the tab row uses `viewer-tabs` and the Files block uses `viewer-files`. Everything else, including the sheet, pane corners and layout options, is inherited from `main`.
- Entry points used: `openOverlay` with `mod: "viewer"`, `tab.new {mod:"viewer", props:{dir,on,empty:true}}`, `run("pane.split")`, `closeOverlay`. APIs: `exec`, `watchFolder`, `readTextFile`, `focused`, `panes`, `spaces`, `openOverlay`, `run`, `theme`, `settings`.
- No keys are added by this piece; the core piece's `keys.json` holds `cmd-o`.

## Watch out

- These are clones of shipped code at version 0.1.20, recorded in each `mod.json` and the layout's `cloned_from`. Herdr replaces shipped mods and layouts at startup but leaves clones alone. After upgrading Herdr, re-clone and redo these changes to pick up newer shipped code.
- Names must stay unique. If `viewer-tabs`, `viewer-files`, `viewer-new-menu` or `dock-main` already exist, rename every reference together: the layout's `mod` values, `openOverlay` mod names and the mods' own asset paths.
- A popup needs its height up front. `viewer-menu` always draws three rows and `viewer-files` sizes its popup to `rows * 30 + 8`; changing the menu's row count means changing both.
- The Doc… row's props must stay in step with `Viewer.toTab()` in the core piece's `viewer.js`, or blank docs will behave differently depending on how they were opened.
- This piece does nothing without the `viewer` mod installed. It does not switch layouts for you.

## Done when

- `herdr-app check` passes for `mods/viewer-files`, `mods/viewer-tabs` and `mods/viewer-new-menu`.
- After switching to `dock-main`, the `+` menu shows Doc… and opens a blank viewer in the folder Files is looking at.
- Clicking a Markdown file in the Files panel opens it with the viewer; an HTML file opens in the browser; double-clicking a folder opens it in a viewer pane beside the focused one.
- Right-clicking a file shows the viewer menu, and every row acts on the clicked file.
- A Herdr restart leaves these mods and the layout in place.
