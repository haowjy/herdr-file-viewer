# Viewer

Read files inside Herdr: Markdown rendered as text, Mermaid fences drawn as diagrams, HTML pages opened in your browser, and any other text file shown as read-only highlighted code. A folder list sits beside the file, and Cmd-O finds docs and localhost URLs the focused terminal printed.

![Viewer](preview.png)

## What you see

- A 36px header: a folder toggle, a back arrow when there is history, clickable path crumbs ending in the file name, Copy path, and Move to new tab when the view shares a pane.
- A folder list on the left (240px to start, 160px minimum): a folder-open button, a filter/go box, a hidden-files toggle, `..`, then entries with folders first and up to 500 rows. Drag its right edge to resize; below 30% of the pane's width it hides itself until toggled or dragged.
- The body: selectable Markdown, Mermaid diagrams as images (at most 780px wide in the text), or other text as 12px syntax-highlighted read-only code. A remote HTML page shown as source carries a banner offering to start a page server.
- All colours come from the theme (`background`, `chrome`, `border`, `accent`); body text is 13px. Diagrams open in their own zoom-and-pan window.

## How it behaves

- Cmd-O (Ctrl-O off macOS) opens the picker. It reads the focused terminal's last 3000 lines for doc paths and localhost URLs, joining lines an agent wrapped, then checks which paths exist on that machine. It also indexes the repo's tracked and untracked docs. Type to filter on every word; type `~/…` or `/…` to browse, with Tab/Enter to descend or complete. Enter opens beside the pane, Cmd/Ctrl+Enter opens a new tab, Escape closes.
- Clicking a Markdown file in the list shows it. An HTML file opens in the browser. Links inside Markdown navigate within the tab (relative to the file's folder); http(s) and mailto go to the browser. The folder list follows the file's folder; the header's crumbs can move the list elsewhere.
- Mermaid: a local `mmdc` is used when installed (PATH, then the login shell; Google Chrome on macOS when present). Otherwise the person is asked before the diagram's source is sent to mermaid.ink; "Show source" keeps it local and "Always" is remembered in shared state.
- Click a diagram for a zoom window: +/−, Cmd/Ctrl+scroll, pinch, drag to pan, Fit, Expand.
- Files on another machine are polled every 4 seconds. A Serve row in the folder list starts that machine's page server; servers and tunnels are labelled terminals (`viewer.kind`, `viewer.machine`, `viewer.port`, `viewer.local`) and can be stopped from the picker or the row.
- Long Markdown is split at top-level headings into sections. The section at the top of the body is kept per file in shared state, so leaving a file and coming back — or restarting — returns to that section rather than the top. Docs with no headings stay one section.
- The mod does not display agent status; it is a file view.

## Built from

- `mods/viewer/main.js` dispatches on props: `file`, `dir`, `empty`, `menu`, `diagram`, `open`, or no props (the picker).
- `viewer.js` owns the header, folder/body split, back history, watches, tab naming and section memory (a `ScrollHandle` on the body, part heights from size handlers, and a `viewer.sections` shared map). `folder.js` lists, filters and browses folders. `document.js` splits Markdown into heading sections and diagram parts and draws other files as code. `mermaid.js` renders SVG through mmdc or mermaid.ink. `diagram.js` is the zoom window. `pages.js` opens docs and pages and runs the servers/tunnels. `serving.js` draws the Serve/Stop rows. `picker.js` is the Cmd-O popup. `menu.js` is the right-click menu. `paths.js` and `ui.js` are helpers. `server.py` is the localhost-only page server.
- Entry points: `tab.new {mod:"viewer", props:{file|dir|empty, on}}`, `pane.split {mod:"viewer", props}`, `mod.open:viewer` (the picker), and `openOverlay` with `mod:"viewer"` for the menu, diagram and popup modes.
- herdr APIs used: `exec`, `hc`, `readTextFile` / `writeTextFile`, `watchFolder`, `home`, `appHome`, `openOverlay`, `closeOverlay`, `run`, `notify`, `shared`, `setShared`, `terminals`, `panes`, `spaces`, `focused`, `theme`, `settings`, `checking`, `cx.spawn`, `cx.timer`. UI is gpui-kit (`div`, `svg`, `image`) and gpui-base (`Editor`, `EditorState`, `Input`, `InputState`, `TextView`).
- Icons: 15 SVGs under `mods/viewer/icons/`.
- Optional companions in this repo, all cloned from Herdr 0.1.16's shipped mods: `viewer-files` (Files panel: a click opens Markdown with viewer, HTML in the browser, right-click shows viewer's menu), `viewer-tabs` (tab bar whose + opens `viewer-new-menu`), and `viewer-new-menu` (adds a Doc… row that opens a blank viewer in the folder Files is looking at). They need a cloned layout whose `tabs` and `files` blocks point at `viewer-tabs` and `viewer-files`; see `examples/dock-main.json`.

## Watch out

- Overlays need their height up front: `viewer-menu` always draws three rows and `viewer-files` sizes its popup to `rows * 30 + 8`.
- mermaid.ink receives the diagram's source. The first use asks; "Always" is stored as `viewer.mermaid-ink`.
- `mmdc` needs headless Chrome. On macOS the mod supplies a puppeteer config pointing at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` when that exists; an nvm install is found through the login shell.
- The page server binds only to 127.0.0.1, rejects non-localhost Host headers, serves only web file extensions, never lists folders, hides dotfiles except `.context`, re-reads its allowed-roots file on each request, and refuses a whole home folder or `/` as a root. It is started only when asked and stopped by the person. Remote pages reach this Mac through an ssh tunnel.
- Remote folders cannot be watched, so they are polled every 4 seconds. A folder's list caps at 500 rows.
- A file containing a NUL byte shows "Not a text file".
- Renaming the mod means updating `keys.json`, the companion mods and any panes already open.
- Keep the Doc… row's props in step with `Viewer.toTab()` in `viewer.js`.

## Done when

- `herdr-app check mods/viewer` passes, as does the check for each companion you install.
- Cmd-O lists docs from the focused terminal and opens one beside the pane; Cmd/Ctrl+Enter opens it in a new tab.
- A Markdown file with a fenced Mermaid diagram draws the diagram, and clicking it opens the zoom window.
- A non-Markdown text file shows highlighted, read-only code.
- An HTML file opens in the browser locally; on another machine, the Serve row starts a server and the page opens through a tunnel.
- Scrolling a long Markdown file, leaving it and returning opens at the section you were reading.
- Text in the rendered Markdown can be selected and copied.
