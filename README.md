# Herdr file viewer

A [Herdr](https://herdr.dev) mod that reads files in the window: rendered Markdown, Mermaid diagrams, HTML pages in your browser, and other text as read-only highlighted code. Cmd-O opens a picker for docs and localhost URLs the focused terminal printed. Long Markdown is split at headings, and returning to a file brings you back to the section you were reading.

![Viewer](preview.png)

See [RECIPE.md](RECIPE.md) for the full build description and behaviour.

## Install (core + addons)

One command installs both packages — the core `viewer` mod and the three addon mods:

```sh
tmp=$(mktemp -d) && git clone -q https://github.com/haowjy/herdr-file-viewer.git "$tmp/repo" && cp -R "$tmp/repo/mods/." ~/.config/herdr-app/mods/ && rm -rf "$tmp"
```

Then merge this key into your `keys.json` (keep your other bindings):

```json
{ "global": { "cmd-o": "mod.open:viewer" } }
```

On Linux or Windows use `ctrl-o` instead. Check what you installed:

```sh
for m in viewer viewer-files viewer-tabs viewer-new-menu; do herdr-app check "mods/$m"; done
```

Then press Cmd-O, or open a file explicitly:

```sh
herdr-app do tab.new --name "README" --mod viewer --props '{"file":"/abs/path/README.md"}'
```

`props` can be `{"file": "…"}`, `{"dir": "…"}` (shows the folder's README if it has one), or `{"dir": "…", "empty": true}` (blank). Add `"on": "machine"` from `hc machine ls` to read a file on another machine.

## What's in the two packages

**Core — `mods/viewer/`** is the file viewer. It works entirely on its own; nothing else here is required.

**Addons — `mods/viewer-files/`, `mods/viewer-tabs/`, `mods/viewer-new-menu/`** make the viewer reachable from the Files panel and the tab bar's `+` menu:

- `viewer-files` — clicking a Markdown file opens it with the viewer; HTML opens in the browser; right-click offers the viewer's menu.
- `viewer-tabs` — the tab bar whose `+` opens `viewer-new-menu`.
- `viewer-new-menu` — adds a **Doc…** row that opens a blank viewer in the folder Files is looking at.

To activate the addons, clone your layout and point its `tabs` and `files` blocks at `viewer-tabs` and `viewer-files`:

```sh
herdr-app do layout.clone '{"name":"main","as":"my-layout"}'
```

The two edits are shown in [`examples/dock-main.json`](examples/dock-main.json). Herdr replaces shipped mods and layouts at startup; clones are yours to keep. The addons are clones of Herdr 0.1.16's `files`, `tabs` and `new-menu` mods with the viewer wiring added — delete them if you only want the core mod.

## Privacy notes

- Mermaid diagrams use a local `mmdc` when available. Otherwise the mod asks before sending a diagram's source to mermaid.ink; "Show source" keeps it local.
- HTML pages on another machine are served by a tiny localhost-only Python server (`mods/viewer/server.py`) and reached over an ssh tunnel. It serves only web file types under folders you opened a page from.

## License

MIT — see [LICENSE](LICENSE). The companion mods contain code cloned from Herdr 0.1.16; their provenance is noted in [RECIPE.md](RECIPE.md).
