# Herdr file viewer

Two Herdr pieces in one repo: a file viewer, and optional addons that wire it into the Files panel and tab bar. The viewer reads Markdown, draws Mermaid diagrams, opens HTML pages in your browser, and shows other text as read-only highlighted code. Press Cmd-O to pick from docs and localhost URLs your agent printed.

![Viewer](viewer/preview.png)

This repo follows Herdr's gallery format: each top-level folder with a `RECIPE.md` is one piece. Add the topic `herdr-mod` to have pieces listed at herdr.dev/mods.

| Piece | What it is |
| --- | --- |
| [`viewer/`](viewer/RECIPE.md) | The core mod. Works on its own. Long Markdown is split at headings and returning to a file brings you back to the section you were reading. |
| [`viewer-addons/`](viewer-addons/RECIPE.md) | Three clones of Herdr's Files panel, tab bar and `+` menu, plus a cloned layout that uses them. Install if you want a right-click menu, a Doc… row, and card-style panes. |

## Install both by default

One command installs the core mod, the addon mods and the example layout:

```sh
tmp=$(mktemp -d) && git clone -q https://github.com/haowjy/herdr-file-viewer.git "$tmp/repo" && cp -R -n "$tmp/repo/viewer/mods/." ~/.config/herdr-app/mods/ && cp -R -n "$tmp/repo/viewer-addons/mods/." ~/.config/herdr-app/mods/ && cp -R -n "$tmp/repo/viewer-addons/layouts/." ~/.config/herdr-app/layouts/ && rm -rf "$tmp"
```

Then merge the key below into your `keys.json` (keep your other bindings). On Linux or Windows use `ctrl-o`.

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

The layout is only installed, not switched to. Cycle with `cmd-shift-l` and pick `dock-main` if you want the addons' tab bar and Files panel; your current layout is untouched. `ctrl-alt-shift-escape` always restores Herdr's default.

To install only the core mod, copy `viewer/mods/viewer/` into `mods/` and skip the rest.

## Privacy notes

- Mermaid diagrams use a local `mmdc` when available. Otherwise the mod asks before sending a diagram's source to mermaid.ink; "Show source" keeps it local.
- HTML pages on another machine are served by a tiny localhost-only Python server and reached over an ssh tunnel. It serves only web file types under folders you opened a page from.

## License

Apache-2.0 — see [LICENSE](LICENSE). The addon mods and example layout are clones of Herdr's shipped `files`, `tabs`, `new-menu` and `main` (v0.1.16), also Apache-2.0; their provenance is recorded in each `mod.json` / layout and in [the addons recipe](viewer-addons/RECIPE.md).
