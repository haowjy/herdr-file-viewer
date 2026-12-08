# Viewer

Read files inside Herdr: rendered Markdown with inline images, Mermaid diagrams, CSV tables, PDFs in your system viewer, HTML pages in your browser, and other text as read-only highlighted code.

Press **Cmd-Shift-I** (Ctrl-Shift-I off macOS) to open a picker for the docs and localhost URLs your agent just printed, or open any file as a split or a tab:

```sh
herdr-app do tab.new --mod viewer --props '{"file":"/abs/path/README.md"}'
```

A folder list sits beside the file. Click to navigate, drag its edge to resize, and use the crumbs to go back. Mermaid fences render as diagrams and image files render in the body — click either to zoom and pan; Esc closes the zoom window. Add `"on": "machine"` to read files on another machine.

See [README.md](README.md) for install and the three optional companion mods.
