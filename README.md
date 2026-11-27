# Herdr file viewer

Read files inside Herdr: rendered Markdown, Mermaid diagrams, HTML pages in your browser, and other text as read-only highlighted code. Long Markdown is split at headings, so returning to a file brings you back to the section you were reading.

![Viewer](viewer/preview.png)

This repo holds two Herdr pieces, each in its own folder with a `RECIPE.md` and `preview.png` as the gallery expects:

| Piece | What it is |
| --- | --- |
| [`viewer/`](viewer/RECIPE.md) | The core mod. Works on its own. |
| [`viewer-addons/`](viewer-addons/RECIPE.md) | Three clones of Herdr's Files panel, tab bar and `+` menu, plus a cloned `dock-main` layout that uses them. Install for a right-click menu, a Doc… row and card-style panes. |

## Install both by default

One command installs `viewer`, the three addon mods and the `dock-main` layout:

```sh
tmp=$(mktemp -d) && git clone -q https://github.com/haowjy/herdr-file-viewer.git "$tmp/repo" && cp -R -n "$tmp/repo/viewer/mods/." ~/.config/herdr-app/mods/ && cp -R -n "$tmp/repo/viewer-addons/mods/." ~/.config/herdr-app/mods/ && cp -R -n "$tmp/repo/viewer-addons/layouts/." ~/.config/herdr-app/layouts/ && rm -rf "$tmp"
```

Then merge this key into your `keys.json`, keeping your other bindings. On Linux or Windows use `ctrl-o`.

```json
{ "global": { "cmd-o": "mod.open:viewer" } }
```

Check what you installed:

```sh
for m in viewer viewer-files viewer-tabs viewer-new-menu; do herdr-app check "mods/$m"; done
```

Press Cmd-O to open the picker, or open a file directly:

```sh
herdr-app do tab.new --name "README" --mod viewer --props '{"file":"/abs/path/README.md"}'
```

`props` can be `{"file": "…"}`, `{"dir": "…"}` (shows that folder's README if it has one), or `{"dir": "…", "empty": true}` (blank). Add `"on": "machine"` from `hc machine ls` to read a file on another machine.

The layout is installed but not selected. Press `cmd-shift-l` and choose `dock-main` to activate the addons; your current layout is unchanged. `ctrl-alt-shift-escape` always returns to Herdr's default layout.

If you only want the core mod, copy `viewer/mods/viewer/` into `~/.config/herdr-app/mods/` instead and skip the rest.

## Privacy notes

- Mermaid diagrams use a local `mmdc` when available. Otherwise the mod asks before sending a diagram's source to mermaid.ink; "Show source" keeps it local.
- HTML pages on another machine are served by a localhost-only Python server and reached over an ssh tunnel. It serves only web file types under folders you opened a page from.

## License

Apache-2.0 — see [LICENSE](LICENSE). The addon mods and the `dock-main` layout are clones of Herdr's shipped `files`, `tabs`, `new-menu` and `main` (v0.1.16), which are Apache-2.0 too. Their provenance is recorded in each `mod.json` and in the layout, and described in [the addons recipe](viewer-addons/RECIPE.md).
