# Herdr file viewer

Read files inside Herdr: rendered Markdown, Mermaid diagrams, images (PNG, JPEG, GIF, WebP, SVG), CSV as a table, HTML pages in your browser, PDFs in your system viewer, and other text as read-only highlighted code. Long Markdown is split at headings, so returning to a file brings you back to the section you were reading.

![Viewer](viewer/preview.png)

This repo holds two Herdr pieces, each in its own folder with a `RECIPE.md` and `preview.png` as the gallery expects:

| Piece | What it is |
| --- | --- |
| [`viewer/`](viewer/RECIPE.md) | The core mod. Works on its own. |
| [`viewer-addons/`](viewer-addons/RECIPE.md) | Three clones of Herdr's Files panel, sheet tab bar and `+` menu, plus a cloned `dock-main` layout that uses them. Install for a right-click menu, a Doc… row and the current sheet layout. |

## Install

Ask the agent running in Herdr:

```text
Read ~/.config/herdr-app/AGENTS.md, then add these two pieces:
https://github.com/haowjy/herdr-file-viewer/tree/main/viewer
https://github.com/haowjy/herdr-file-viewer/tree/main/viewer-addons
```

The agent reads each `RECIPE.md`, warns you that the viewer runs programs and reaches the network, copies the mods and layout, and merges the `cmd-o` key from `viewer/keys.json`. To install only the core mod, paste just the first link.

By hand: copy the `mods/` folders from both pieces into `~/.config/herdr-app/mods/`, the `layouts/` folder from `viewer-addons/` into `~/.config/herdr-app/layouts/`, and merge `viewer/keys.json` into your `keys.json` (on Linux or Windows use `ctrl-o`). Then check them:

```sh
for m in viewer viewer-files viewer-tabs viewer-new-menu; do herdr-app check "mods/$m"; done
```

## Use

- Press Cmd-O to open the picker. With no search it shows docs and localhost URLs from the focused terminal, newest first. Type to search those entries and Markdown/HTML docs from the focused terminal's repo, space folders on that machine, and agent work dirs under `~/.meridian/git/`. Characters can be scattered (`bts` finds `button-styles.md`); `/` narrows by path segment (`v1/readme` finds `src/v1/js/shared/readme.md`). Exact paths rank above backup copies, and a match in the focused project wins ties against unrelated roots. Up to 100 results are shown; files with the same name are listed with their folders. Search and browse need `python3` on the machine with the files. `Indexing projects…` means the index is still loading; `Project search is partial` means a root could not be read or a limit was reached.
- Type `~/…` or `/…` to browse. Click a folder to select it; Enter or Tab descends, and Tab completes a file path. Double-click or Cmd/Ctrl+Enter opens the folder in a new tab. If there is no row, Cmd/Ctrl+Enter opens the typed folder. Click a file or press Enter to open it. If a Viewer was focused under the picker, Enter replaces its doc in place; otherwise it opens beside the pane. Cmd/Ctrl+Enter always opens a new tab. Tab also opens a highlighted search result. Escape closes the picker.
- The folder list beside a doc filters by name as you type. Paste a path (`~/…`, `/…`, or relative to the listed folder) and press Enter to open a file or list a folder. Right-click an entry to open it in a tab or copy its path.
- Open a file directly with:

  ```sh
  herdr-app do tab.new --name "README" --mod viewer --props '{"file":"/abs/path/README.md"}'
  ```

  `props` can be `{"file": "…"}`, `{"dir": "…"}` (shows that folder's README if it has one), or `{"dir": "…", "empty": true}` (blank). Add `"on": "machine"` from `hc machine ls` to read a file on another machine.
- In the Files panel, single-click a folder to expand it; double-click to open that folder in a viewer pane beside the focused one, just like a doc. Right-click keeps the full menu.
- Click a Mermaid diagram to zoom and pan it. Click a diagram in Markdown only after answering whether mermaid.ink may draw it, or install `mmdc` to keep the source on your computer. Images (PNG, JPEG, GIF, WebP, BMP, ICO, SVG) open fitted in the body; click one to open a zoom-and-pan window, and Esc closes it. Clicking an inline image in Markdown opens the same zoom window without leaving the doc. On another machine the image is copied into the app's cache first (over ssh), so `python3` is needed there for its dimensions.
- PDFs open in your system viewer (a button in the body opens them if you reached one as a doc tab, including Move to new tab). `.csv`/`.tsv` render as a table (capped so a wide sheet stays readable), `.mmd` renders as a Mermaid diagram, and `.diff`/`.patch` get diff highlighting.
- Right-click an image (inline or in its own view) for **Copy image**, **Copy path**, and **Open in new tab**. On another machine the bytes are copied here over ssh first; macOS puts PNG data on the clipboard through `osascript`, Linux uses `xclip` when installed.
- The `dock-main` layout is installed but not selected. Press `cmd-shift-l` and choose it to activate the addons; your current layout is unchanged. `ctrl-alt-shift-escape` always returns to Herdr's default layout.

## Privacy notes

- Mermaid diagrams use a local `mmdc` when available. Otherwise the mod asks before sending a diagram's source to mermaid.ink; "Show source" keeps it local.
- HTML pages on another machine are served by a localhost-only Python server and reached over an ssh tunnel. It serves only web file types under folders you opened a page from.

## License

Apache-2.0 — see [LICENSE](LICENSE). The addon mods and the `dock-main` layout are clones of Herdr's shipped `files`, `sheet-tabs`, `new-menu` and `main` (v0.1.20), which are Apache-2.0 too. Their provenance is recorded in each `mod.json` and in the layout, and described in [the addons recipe](viewer-addons/RECIPE.md).
