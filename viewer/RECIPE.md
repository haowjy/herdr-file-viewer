# Viewer

Read files inside Herdr: Markdown rendered as text (including inline images), Mermaid fences drawn as diagrams, image files shown in the body, CSV as a table, HTML pages opened in your browser, PDFs opened in your system viewer, and any other text file shown as read-only highlighted code. A folder list sits beside the file, and Cmd-O finds docs and localhost URLs the focused terminal printed.

![Viewer](preview.png)

## What you see

- A 36px header: a folder toggle, a back arrow when there is history, clickable path crumbs ending in the file name, Copy path, and Move to new tab when the view shares a pane.
- A folder list on the left (240px to start, 160px minimum): a filter/go box, a hidden-files toggle, `..`, then entries with folders first and up to 500 rows. Drag its right edge to resize; below 30% of the pane's width it hides itself until toggled or dragged.
- The body: selectable Markdown, Mermaid diagrams and inline images (at most 780px wide in the text), opened image files shown fitted, CSV as a Markdown table, or other text as 12px syntax-highlighted read-only code. A remote HTML page shown as source carries a banner offering to start a page server; a PDF shows a button to open it in the system viewer.
- All colours come from the theme (`background`, `chrome`, `border`, `accent`); body text is 13px. Mermaid diagrams and opened images both use the same zoom-and-pan window.

## How it behaves

- Cmd-O (Ctrl-O off macOS) opens the picker. With no query it shows the focused terminal's recent doc paths and localhost URLs, newest first. It reads up to 3000 lines, tries joined lines for wrapped paths, and checks that file paths exist. It checks at most 1000 path/URL candidates, with an argument size limit for long paths.
- Search includes those terminal entries and Markdown/HTML docs from the focused terminal's repo, space folders on that machine, and agent work dirs under `~/.meridian/git/`. A repo contributes tracked and non-ignored untracked docs; a folder outside Git is scanned four levels deep, skipping hidden entries and `node_modules`. The picker builds a private temporary index on the target machine (up to 100,000 paths or 64 MiB). `Indexing projects…` means it is not ready; `Project search is partial` means a root could not be read or a limit was reached. Paths are stored as NUL-delimited records and only up to 100 matches come back to the picker.
- Matching is case-insensitive. Exact filenames and paths rank first, then literal matches, then ordered-character matches (`bts` finds `button-styles.md`). A match under the focused project's folder wins ties against the same name in other roots, before the 100-row cap. Each part of a slash query matches a separate path segment, in order (`v1/readme` finds `src/v1/js/shared/readme.md`). Files with the same name appear separately, with their folders. Search and browse require `python3` on the machine with the files.
- Type `~/…` or `/…` to browse. Click a folder to select it; Enter or Tab descends, and Tab completes a file path. Double-click or Cmd/Ctrl+Enter opens the folder in a new tab. If there is no row, Cmd/Ctrl+Enter opens the typed folder. Click a file or press Enter to open it: if a Viewer was focused under the picker, it takes that pane's place (the same as a sidebar click); otherwise it opens beside the pane. Cmd/Ctrl+Enter always opens a new tab. Tab also opens a highlighted search result. Escape closes the picker. The hand-off is a shared `viewer.open-here` request carrying the pane id, path, machine and a sequence number, checked by the Viewer's 100 ms timer.
- Clicking a Markdown file in the list shows it. An HTML file opens in the browser and does not replace the current doc when the page actually opens. Links inside Markdown navigate within the tab (relative to the file's folder); http(s) and mailto go to the browser. The folder list follows the file's folder; the header's crumbs can move the list elsewhere.
- The filter/go box narrows the list by name; typing filters, and pressing Enter with one match opens it. Paste a path (`~/…`, `/…`, or one relative to the listed folder) and press Enter: a file opens, a folder is listed. A lookup still in flight is dropped if the Viewer navigates (Cmd-O, a doc click) before it finishes. Right-click an entry for the same menu the Files panel uses — open in this tab, open in a new tab, or copy its path.
- Clicking an image file (PNG, JPEG, GIF, WebP, BMP, ICO, SVG) shows it fitted in the body. On another machine it is pulled here with `hc exec … cat` into `data/images/` under the app home; the cache file is named by a SHA-256 of machine, path, size and nanosecond mtime, and a local image is re-copied on edits. `python3` reads its dimensions from the bytes (no imaging library): SVG uses the root `width`/`height` (including `px`) or `viewBox`, in single or double quotes.
- A whole Markdown line of the form `![alt](src)` becomes an inline image. `src` resolves beside the doc, from `~` on the doc's machine, or is downloaded from an http(s) URL when the reply's content type is an image. A broken image shows its alt text instead. Images load sequentially so a doc with many screenshots doesn't spike the network. Clicking one opens the same zoom window as a diagram, leaving the doc in place; right-clicking gives Copy image, Copy path and Open in new tab (Copy image for a URL downloads it first).
- Mermaid: a local `mmdc` is used when installed (PATH, then the login shell; Google Chrome on macOS when present). Otherwise the person is asked before the diagram's source is sent to mermaid.ink; "Show source" keeps it local and "Always" is remembered in shared state.
- Click a diagram or an image in its own view for a zoom window: +/−, Cmd/Ctrl+scroll, pinch, drag to pan, Fit, Expand, Esc (or ×) to close. The image body itself is only fitted — no in-place pan or wheel zoom — so a click never opens a new pane or tab.
- A PDF opens in the system app (`open`), from the cache when it lives on another machine; reaching one as a doc tab (including Move to new tab) shows an Open button instead. `.csv`/`.tsv` are parsed into a Markdown table (quoted cells, capped rows, columns and size); `.mmd` is drawn as one Mermaid diagram; `.diff`/`.patch` use diff highlighting.
- Files on another machine are polled every 4 seconds. A Serve row in the folder list starts that machine's page server; servers and tunnels are labelled terminals (`viewer.kind`, `viewer.machine`, `viewer.port`, `viewer.local`) and can be stopped from the picker or the row.
- Long Markdown is split at top-level headings into sections. The section at the top of the body is kept per file in shared state, so leaving a file and coming back — or restarting — returns to that section rather than the top. Docs with no headings stay one section.
- The mod does not display agent status; it is a file view.

## Built from

- `mods/viewer/main.js` dispatches on props: `file`, `dir`, `empty`, `menu`, `diagram`, `open`, or no props (the picker).
- `viewer.js` owns the header, folder/body split, back history, watches, tab naming and section memory (a `ScrollHandle` on the body, part heights from size handlers, and a `viewer.sections` shared map). `folder.js` lists, filters and browses folders. `document.js` splits Markdown into heading sections, diagram and image parts, turns CSV into a table, and draws other files as code. `image.js` caches, sizes and resolves images (files here or there, and URLs); `ui.js` copies pictures to the clipboard. `mermaid.js` renders SVG through mmdc or mermaid.ink. `diagram.js` is the zoom window. `pages.js` opens docs and pages and runs the servers/tunnels. `serving.js` draws the Serve/Stop rows. `picker.js` is the Cmd-O popup. `menu.js` is the right-click menu. `paths.js` and `ui.js` are helpers. `server.py` is the localhost-only page server.
- Entry points: `tab.new {mod:"viewer", props:{file|dir|empty, on}}`, `pane.split {mod:"viewer", props}`, `mod.open:viewer` (the picker), and `openOverlay` with `mod:"viewer"` for the menu, diagram and popup modes.
- herdr APIs used: `exec`, `hc`, `readTextFile` / `writeTextFile`, `watchFolder`, `home`, `appHome`, `openOverlay`, `closeOverlay`, `run`, `notify`, `shared`, `setShared`, `terminals`, `panes`, `spaces`, `focused`, `theme`, `settings`, `checking`, `cx.spawn`, `cx.timer`. UI is gpui-kit (`div`, `svg`, `image`) and gpui-base (`Editor`, `EditorState`, `Input`, `InputState`, `TextView`).
- Icons: 16 SVGs under `mods/viewer/icons/`.
- This piece is self-contained. The sibling `viewer-addons/` piece in this repo is optional: clones of Herdr's Files panel, tab bar and `+` menu that add UI entry points and a cloned layout. Nothing here needs them.

## Watch out

- Picker snapshots are removed on close. If Herdr dismisses an overlay without calling its close handler, a later picker run removes snapshots older than a day.
- Overlays need their height up front: `viewer-menu` always draws three rows, because a popup's height is fixed when it opens.
- mermaid.ink receives the diagram's source. The first use asks; "Always" is stored as `viewer.mermaid-ink`.
- `mmdc` needs headless Chrome. On macOS the mod supplies a puppeteer config pointing at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` when that exists; an nvm install is found through the login shell.
- The page server binds only to 127.0.0.1, rejects non-localhost Host headers, serves only web file extensions, never lists folders, hides dotfiles except `.context`, re-reads its allowed-roots file on each request, and refuses a whole home folder or `/` as a root. It is started only when asked and stopped by the person. Remote pages reach this Mac through an ssh tunnel.
- Remote folders cannot be watched, so they are polled every 4 seconds. A folder's list caps at 500 rows.
- An image extension is read as pixels before the text check, so a screenshot with binary bytes shows the picture. Any other file containing a NUL byte shows "Not a text file".
- Renaming the mod means updating `keys.json`, the addon mods in the sibling piece and any panes already open.

## Done when

- `herdr-app check mods/viewer` passes.
- Cmd-O lists docs from the focused terminal and opens one beside the pane; Cmd/Ctrl+Enter opens it in a new tab.
- A Markdown file with a fenced Mermaid diagram draws the diagram, and clicking it opens the zoom window.
- An image file opens in the body; a Markdown doc with `![alt](./shot.png)` shows that image inline. Clicking either opens the zoom window. Right-click offers Copy image and Copy path.
- A CSV opens as a table, an `.mmd` opens as a diagram, and a PDF opens in the system viewer (or shows an Open button).
- A non-Markdown text file shows highlighted, read-only code.
- An HTML file opens in the browser locally; on another machine, the Serve row starts a server and the page opens through a tunnel.
- Scrolling a long Markdown file, leaving it and returning opens at the section you were reading.
- Text in the rendered Markdown can be selected and copied.
