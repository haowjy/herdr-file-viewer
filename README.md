# Herdr file viewer

Read files inside Herdr: full-width rendered Markdown (with a syntax-highlighted YAML frontmatter box above the page), Mermaid diagrams, images (PNG, JPEG, GIF, WebP, SVG), CSV as a table, HTML pages in your browser, PDFs in your system viewer, and other text as highlighted code. Markdown has a segmented Preview / Edit switch with a shared text frame; clicking either segment changes modes. With the viewer focused, Ctrl-E (Cmd-E on macOS) switches modes and Ctrl-S (Cmd-S on macOS) saves, including files on another machine. Other text opens in Edit. Navigation guards unsaved edits. Local drafts survive quit and crash, like VS Code hot exit. Per-space Notes live in the left sidebar and Files-panel clicks open files inside the panel. Long Markdown is split at headings, so returning to a file brings you back to the section you were reading.

![Viewer](viewer/preview.png)

This repo holds two Herdr pieces, each in its own folder with a `RECIPE.md` and `preview.png` as the gallery expects:

| Piece | What it is |
| --- | --- |
| [`viewer/`](viewer/RECIPE.md) | The core mod. Works on its own. On a Herdr build with mod extension points (Jimmy's fork) it also adds the Files-panel viewer, sidebar Notes, Files right-click rows and paste, and a Doc… row in the `+` menu, to every layout. |
| [`viewer-addons/`](viewer-addons/RECIPE.md) | Stock Herdr only: three clones of Herdr's Files panel, sheet tab bar and `+` menu, plus a cloned `dock-main` layout that uses them, giving stock Herdr the same entry points. |

## Install

The two installs differ by Herdr build, and you never install both pieces on the fork. Herdr rewrites `herdr.d.ts` each time it starts, so this tells you which build runs:

```sh
grep -qs callHandler ~/.config/herdr-app/herdr.d.ts && echo extension-points || echo stock
```

On `extension-points`, ask the agent running in Herdr:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this piece:
https://github.com/haowjy/herdr-file-viewer/tree/main/viewer
```

On `stock`:

```text
Read ~/.config/herdr-app/AGENTS.md, then add these two pieces:
https://github.com/haowjy/herdr-file-viewer/tree/main/viewer
https://github.com/haowjy/herdr-file-viewer/tree/main/viewer-addons
```

The agent reads each `RECIPE.md`, runs the check above, warns you that the viewer runs programs and reaches the network, copies the mods (and on stock the layout), and merges the key sections. On stock, to install only the core mod, paste just the first link. Moving from stock to the fork, remove the addons first (`viewer/RECIPE.md` lists the files).

By hand:

1. Copy `viewer/mods/viewer/` into `~/.config/herdr-app/mods/`. On stock only, if you want the addons, also copy the folders inside `viewer-addons/mods/` there and `viewer-addons/layouts/dock-main.json` into `~/.config/herdr-app/layouts/`.
2. Merge the sections in `viewer/keys.json` into your `keys.json` without replacing your other binds. That file binds both Cmd-O and Ctrl-Shift-I; Herdr has no platform qualifier, so keep both. Do not bind Ctrl-O: it steals a ctrl-letter from the terminal, and Herdr already uses Ctrl-Shift-O for split-right. The viewer handles Save and Preview / Edit when it has focus. If updating, remove `"ctrl-o": "mod.open:viewer"` and the old `viewer.save` and `viewer.toggle` bindings from `mod:viewer`. On the fork, add `"cmd-shift-j": "viewer.notes"` and `"ctrl-shift-j": "viewer.notes"` to your `global` section so they toggle the floating Notes popout (Ctrl-Shift-J then no longer reaches terminals). On stock with the addons, merge `viewer-addons/keys.json` instead, which binds the same keys in `dock-main` only.
3. Check the installed mods (on the fork, just `viewer`):

   ```sh
   for m in viewer viewer-files viewer-tabs viewer-new-menu; do
     herdr-app check "$HOME/.config/herdr-app/mods/$m"
   done
   ```

## Use

- Press Cmd-O (Ctrl-Shift-I off macOS) to open the picker. With no search it shows docs and localhost URLs from the focused terminal, newest first. Type to search those entries and Markdown/HTML docs from the focused terminal's repo, the space folders on that machine, and the folders in `viewer.index.roots` (below). Characters can be scattered (`bts` finds `button-styles.md`); `/` narrows by path segment (`v1/readme` finds `src/v1/js/shared/readme.md`). Exact paths rank above backup copies, and a match in the focused project wins ties against unrelated roots. Up to 100 results are shown; files with the same name are listed with their folders. Search and browse need `python3` on the machine with the files. `Indexing projects…` means the index is still loading; `Project search is partial` means a root could not be read or a limit was reached.
- **Choose what search covers:** add a `viewer` object to Herdr's `~/.config/herdr-app/settings.json`. `index.roots` lists folders to search besides the focused terminal's folder and the space folders; `*` picks every folder in a parent. `index.skip` lists paths or globs to leave out, each with everything under it; `*` also crosses folders. This indexes your notes and every repo under `~/code`, but not drafts folders or a private repo:

  ```json
  "viewer": {
    "index": {
      "roots": ["~/notes", "~/code/*"],
      "skip": ["*/drafts", "~/code/private-repo"]
    }
  }
  ```

  Without `roots` the picker searches `~/.meridian/git/*` (Meridian's agent work repos); `"roots": []` searches only the focused folder and the space folders. A whole home folder or `/` is never searched, even as a space's folder (it is slow and makes macOS ask for Desktop and Documents access); list the folders under it you want, such as `~/notes`. On another machine, `~` and globs mean that machine's paths. A change applies the next time you open the picker.
- Type `~/…` or `/…` to browse. Click a folder to select it; Enter or Tab descends, and Tab completes a file path. Double-click or Cmd/Ctrl+Enter opens the folder in a new tab. If there is no row, Cmd/Ctrl+Enter opens the typed folder. Click a file or press Enter to open it. If a Viewer was focused under the picker, Enter replaces its doc in place; otherwise it opens beside the pane. Cmd/Ctrl+Enter always opens a new tab. Tab also opens a highlighted search result. Escape closes the picker.
- Ctrl-click (Cmd-click on macOS) a terminal path such as `./notes.md:42` to open that doc beside the terminal, at line 42. Markdown, CSV, TSV and Mermaid paths go to the viewer; other links keep Herdr's normal behavior. On the fork this works in every layout; to turn it off in one, add `"!viewer"` to that layout's root `link_handlers`. On stock Herdr it works where the layout's root `link_handlers` lists `viewer`, as `dock-main` does; add it there in your own layout if needed.
- The folder list beside a doc filters by name as you type. Paste a path (`~/…`, `/…`, or relative to the listed folder) and press Enter to open a file or list a folder. A path a terminal wrapped onto two lines (`…/meridian-flow` then `  -docs/…`) or put in quotes pastes as one path, here, in the picker and in the Notes boxes: Cmd-V (Ctrl-V off macOS) drops each line break with the spaces around it, then the quotes. Edit > Paste and the box's right-click Paste keep the text as copied. Right-click an entry to open it in a tab or copy its path.
- Open a file directly with:

  ```sh
  herdr-app do tab.new --name "README" --mod viewer --props '{"file":"/abs/path/README.md"}'
  ```

  `props` can be `{"file": "…"}` (with optional `"line": 42` to open in Edit on that 1-based line), `{"dir": "…"}` (shows that folder's README if it has one), or `{"dir": "…", "empty": true}` (blank). Add `"on": "machine"` from `hc machine ls` to read a file on another machine.
- **Paste into a folder:** copy a screenshot or copy files in your file manager. Click the viewer's folder list or the **Files** header, then press Ctrl-V / Ctrl-Shift-V (Cmd-V on macOS). Files go into the folder shown there, on that machine; the newest copy is selected. Images use names such as `image-20261203-142507.png`. Existing files keep their names and contents. You can paste files, not folders. On Linux and Windows, Ctrl-Shift-C and Ctrl-Shift-V also copy and paste across Preview, Edit, Notes, search/filter inputs, and the picker.
- **Find or create a note:** The left sidebar holds a searchable Notes list (`+`, Copy folder path, Pop out, and Collapse to a 32 px strip). Clicking a note, pressing Enter, or clicking **+** opens it in a draggable floating popout window (starts at 960×720, drag the bottom-right corner to resize; `Expand`/`Shrink`, `Copy path`, `Open as tab`, `×`, and `Esc` — the same floating window used for images, diagrams, and popped-out Files-panel docs). Once bound (Install, step 2), Ctrl-Shift-J (Cmd-Shift-J on macOS) toggles the Notes popout from anywhere while the sidebar is shown. Notes open in **Edit** with line numbers and autosave; use Ctrl-E (Cmd-E on macOS) for **Preview**, and **←** inside the popout to switch notes. Just visiting doesn’t create anything on disk.
- **Rename, move or trash a note:** Click an open note’s title, or right-click a row and choose **Rename**. Type the new name and press Enter; Esc or a click outside cancels. You can leave off `.md`; an existing note is never replaced. **Open as tab** saves the note, opens it in a normal Viewer tab, and closes the Notes popout. To remove a note, right-click its row or title, choose **Delete**, then confirm **Trash**. The Markdown file goes to the system Trash, not its pasted images. A note on another machine is deleted for good instead (the button says **Delete**). If a Viewer tab still has unsaved edits, Herdr saves them in `data/recovered/` and tells you where to find them.
- **Paste into a note or Markdown doc:** put the cursor on a blank line in **Edit**, then paste a screenshot. The image saves beside the Markdown file and Herdr inserts a relative `![](image-….png)` link. Text paste still works, here or on another machine. Notes and their images live on the space's machine, in `~/.config/herdr-app/data/notes/` there, so any Herdr app that opens the space sees the same notes; **Copy path** copies the space’s Notes folder. Notes on this computer save as you type; notes on another machine save with Ctrl-S (Cmd-S on macOS) or when you leave the note, and the list's refresh button reloads it. Only Markdown files directly inside that folder appear in the list; pasted images stay there as attachments.
- A paste can total up to 4 GiB locally or 512 MiB remotely. **Pasting…** shows while the copy runs. Clipboard images use the destination’s normal file permissions (0666 minus its umask); copied files keep their read, write and execute permissions where the destination supports them.
- Notes needs `python3` on the computer running Herdr. Paste needs it locally and on the destination machine. On Linux install `wl-clipboard` (Wayland) or `xclip` (X11); non-PNG clipboard images need ImageMagick to convert to PNG. On macOS, the viewer uses `pngpaste` if installed or built-in `osascript`. Terminal paste is unchanged.
- **Pick up where you left off:** After about two seconds without typing, the viewer checkpoints unsaved edits in `~/.config/herdr-app/data/drafts/`. Reopen the file after close, quit or a crash and keep working; the dirty dot shows the edits are still unsaved. If you never reopen the file, its draft stays there without changing the original. Open views of the same file share edits: saving or discarding in one affects all of them. A crash before the checkpoint may lose the latest edits. If the disk changed, the next save shows **Reload** or **Overwrite**. **Reload** keeps the draft text under `data/recovered/` and shows the disk version.
- In the Files panel, clicking a file opens it inside the panel (with ← back to the list and Open as tab); HTML pages open in the browser and PDFs in the system viewer. Back to Files and opening another document ask what to do with unsaved edits. Switching spaces saves or keeps the edits as a draft, then restores the next space’s panel. Single-click a folder to expand it. To open a folder in a viewer pane beside the focused one, right-click it and choose **Open in viewer** on the fork, or double-click it with the addons. Right-click a file for **Copy path**, **Open in this tab** and **Open in new tab**; an HTML file also offers **Open in browser**, and **Open in this tab** shows its source. Use the Files panel when you want a quick look without leaving your terminals; open a tab when you mean to keep the file open.
- Click a Mermaid diagram to zoom and pan it. Click a diagram in Markdown only after answering whether mermaid.ink may draw it, or install `mmdc` to keep the source on your computer. Images (PNG, JPEG, GIF, WebP, BMP, ICO, SVG) open fitted in the body; click one to open a zoom-and-pan window, and Esc closes it. Clicking an inline image in Markdown opens the same zoom window without leaving the doc. On another machine the image is copied into the app's cache first (over ssh); `python3` there checks its size and modification time, one call for all of a doc's images.
- PDFs open in your system viewer (a button in the body opens them if you reached one as a doc tab, including Move to new tab). `.csv`/`.tsv` render as a table (capped so a wide sheet stays readable), `.mmd` renders as a Mermaid diagram, and `.diff`/`.patch` get diff highlighting.
- Right-click an image (inline or in its own view) for **Copy path** (or **Copy image URL**), **Copy image**, and **Open in new tab** (or **Open in browser**). On another machine the bytes are copied here over ssh first; macOS puts PNG data on the clipboard through `osascript`, Linux uses `wl-copy` on Wayland or `xclip` on X11.
- On the fork, the Files viewer and Notes appear in Herdr's own `main` layout (and any layout with a `panel-body` or `sidebar-lists`); there is no layout to pick. With the stock addons, the `dock-main` layout is installed but not selected: press `cmd-shift-l` and choose it; your current layout is unchanged. `ctrl-alt-shift-escape` always returns to Herdr's default layout.

## Privacy notes

- Mermaid diagrams use a local `mmdc` when available. Otherwise the mod asks before sending a diagram's source to mermaid.ink; "Show source" keeps it local.
- HTML pages on another machine are served by a localhost-only Python server and reached over an ssh tunnel. It serves only web file types under folders you opened a page from. The server stops after an hour without requests, and each tunnel (also those Cmd-O opens for a localhost URL) after an hour without traffic; opening the page or URL again starts them anew.

## License

Apache-2.0 — see [LICENSE](LICENSE). The addon mods and the `dock-main` layout are clones of Herdr's shipped `files`, `sheet-tabs`, `new-menu` and `main` (v0.1.20), which are Apache-2.0 too. Their provenance is recorded in each `mod.json` and in the layout, and described in [the addons recipe](viewer-addons/RECIPE.md).
