# Herdr file viewer

Read files inside Herdr: rendered Markdown, Mermaid diagrams, HTML pages in your browser, and other text as read-only highlighted code. Long Markdown is split at headings, so returning to a file brings you back to the section you were reading.

![Viewer](viewer/preview.png)

This repo holds two Herdr pieces, each in its own folder with a `RECIPE.md` and `preview.png` as the gallery expects:

| Piece | What it is |
| --- | --- |
| [`viewer/`](viewer/RECIPE.md) | The core mod. Works on its own. |
| [`viewer-addons/`](viewer-addons/RECIPE.md) | Three clones of Herdr's Files panel, tab bar and `+` menu, plus a cloned `dock-main` layout that uses them. Install for a right-click menu, a Doc… row and card-style panes. |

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

- Press Cmd-O to open the picker. It lists docs and localhost URLs the focused terminal printed, and the tracked and untracked docs in its repo. Type to filter, or type `~/…` or `/…` to browse. Clicking a row selects it; Enter opens a file beside the pane and descends into a folder; double-clicking a folder or pressing Cmd/Ctrl+Enter opens it in a new tab (with no row highlighted, Cmd/Ctrl+Enter opens the folder you typed).
- Open a file directly with:

  ```sh
  herdr-app do tab.new --name "README" --mod viewer --props '{"file":"/abs/path/README.md"}'
  ```

  `props` can be `{"file": "…"}`, `{"dir": "…"}` (shows that folder's README if it has one), or `{"dir": "…", "empty": true}` (blank). Add `"on": "machine"` from `hc machine ls` to read a file on another machine.
- In the Files panel, single-click a folder to expand it; double-click to open that folder in a viewer pane beside the focused one, just like a doc. Right-click keeps the full menu.
- Click a Mermaid diagram to zoom and pan it. Click a diagram in Markdown only after answering whether mermaid.ink may draw it, or install `mmdc` to keep the source on your computer.
- The `dock-main` layout is installed but not selected. Press `cmd-shift-l` and choose it to activate the addons; your current layout is unchanged. `ctrl-alt-shift-escape` always returns to Herdr's default layout.

## Privacy notes

- Mermaid diagrams use a local `mmdc` when available. Otherwise the mod asks before sending a diagram's source to mermaid.ink; "Show source" keeps it local.
- HTML pages on another machine are served by a localhost-only Python server and reached over an ssh tunnel. It serves only web file types under folders you opened a page from.

## License

Apache-2.0 — see [LICENSE](LICENSE). The addon mods and the `dock-main` layout are clones of Herdr's shipped `files`, `tabs`, `new-menu` and `main` (v0.1.16), which are Apache-2.0 too. Their provenance is recorded in each `mod.json` and in the layout, and described in [the addons recipe](viewer-addons/RECIPE.md).
