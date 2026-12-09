# Herdr file viewer

Read files inside Herdr: full-width rendered Markdown (with a syntax-highlighted YAML frontmatter box above the page), Mermaid diagrams, images (PNG, JPEG, GIF, WebP, SVG), CSV as a table, HTML pages in your browser, and other text as highlighted code. Anything else (a PDF, a video, an archive, a file too large to show) gets **Open in default app** and **Download**, and every file, on this Mac or another machine, can be downloaded into this computer's Downloads folder. Markdown has a segmented Preview / Edit switch with a shared text frame; clicking either segment changes modes. With the viewer focused, Ctrl-E (Cmd-E on macOS) switches modes and Ctrl-S (Cmd-S on macOS) saves, including files on another machine. Other text opens in Edit. Navigation guards unsaved edits. Local drafts survive quit and crash, like VS Code hot exit. In `dock-main`, per-space Notes live in the left sidebar and Files-panel clicks open files inside the panel. Long Markdown is split at headings, so returning to a file brings you back to the section you were reading.

**Runs on macOS and Linux. Windows is not supported:** the viewer runs its helpers (file reads on other machines, downloads, opening files in their app, the picker, paste) through `sh`, which a normal Windows install doesn't have. Herdr itself runs on Windows; these mods don't.

![Viewer](viewer/preview.png)

This repo holds two Herdr pieces, each in its own folder with a `RECIPE.md` and `preview.png` as the gallery expects:

| Piece | What it is |
| --- | --- |
| [`viewer/`](viewer/RECIPE.md) | The core mod. Works on its own. |
| [`viewer-addons/`](viewer-addons/RECIPE.md) | Four clones of Herdr's Files panel, sheet tab bar, `+` menu and pane header, plus a cloned `dock-main` layout that uses them. Install for a right-click menu, a Doc… row, a pane button that opens a blank viewer beside it, and the current sheet layout. |

## Install

Ask the agent running in Herdr:

```text
Read ~/.config/herdr-app/AGENTS.md, then add these two pieces:
https://github.com/haowjy/herdr-file-viewer/tree/main/viewer
https://github.com/haowjy/herdr-file-viewer/tree/main/viewer-addons
```

The agent reads each `RECIPE.md`, warns you that the viewer runs programs and reaches the network, copies the mods and layout, and merges the key sections from both pieces. To install only the core mod, paste just the first link.

By hand:

1. Copy the folders inside each piece's `mods/` into `~/.config/herdr-app/mods/`. Copy `viewer-addons/layouts/dock-main.json` into `~/.config/herdr-app/layouts/` if you want the addons.
2. Merge the sections in `viewer/keys.json` into your `keys.json` without replacing your other binds. That file binds both Cmd-Shift-I and Ctrl-Shift-I; Herdr has no platform qualifier, so keep both. If updating, remove the old `"cmd-o": "mod.open:viewer"` bind. Do not bind Ctrl-O or Cmd-O: Ctrl-O steals a ctrl-letter from the terminal, and Herdr already uses Ctrl-Shift-O for split-right. The viewer handles Save and Preview / Edit when it has focus. If updating, remove `"ctrl-o": "mod.open:viewer"` and the old `viewer.save` and `viewer.toggle` bindings from `mod:viewer`. For the addons, also merge `viewer-addons/keys.json` so Ctrl/Cmd-Shift-J toggles the floating Notes popout in `dock-main`.
3. Check the installed mods:

   ```sh
   for m in viewer viewer-files viewer-tabs viewer-new-menu viewer-pane; do
     herdr-app check "$HOME/.config/herdr-app/mods/$m"
   done
   ```

## Use

- Press Cmd-Shift-I (Ctrl-Shift-I off macOS) to open the picker. With no search it shows docs and localhost URLs from the focused terminal, newest first. Type to search those entries and Markdown/HTML docs from the focused terminal's repo, the space folders on that machine, and the folders in `viewer.index.roots` (below). Characters can be scattered (`bts` finds `button-styles.md`); `/` narrows by path segment (`v1/readme` finds `src/v1/js/shared/readme.md`). Exact paths rank above backup copies, and a match in the focused project wins ties against unrelated roots. Up to 100 results are shown; files with the same name are listed with their folders. Search and browse need `python3` on the machine with the files. `Indexing projects…` means the index is still loading; `Project search is partial` means a root could not be read or a limit was reached.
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
- Ctrl-click (Cmd-click on macOS) a terminal path such as `./notes.md:42` to open that doc beside the terminal, at line 42. Markdown, CSV, TSV and Mermaid paths go to the viewer; other links keep Herdr's normal behavior. The viewer's `link.js` handles the path types declared in its `mod.json`. `dock-main` lists `viewer` in its root `link_handlers`; add it there in your own layout if needed.
- The folder list beside a doc filters by name as you type. Paste a path (`~/…`, `/…`, or relative to the listed folder) and press Enter to open a file or list a folder. A path a terminal wrapped onto two lines (`…/meridian-flow` then `  -docs/…`) or put in quotes pastes as one path, here, in the picker and in the Notes boxes: Cmd-V (Ctrl-V off macOS) drops each line break with the spaces around it, then the quotes. Edit > Paste and the box's right-click Paste keep the text as copied. Right-click an entry to open it in a tab or copy its path.
- Open a file directly with:

  ```sh
  herdr-app do tab.new --name "README" --mod viewer --props '{"file":"/abs/path/README.md"}'
  ```

  `props` can be `{"file": "…"}` (with optional `"line": 42` to open in Edit on that 1-based line), `{"dir": "…"}` (shows that folder's README if it has one), or `{"dir": "…", "empty": true}` (blank). Add `"on": "machine"` from `hc machine ls` to read a file on another machine.
- **See a change on another machine:** a file there has no watch and nothing polls it, so the viewer stays free while you work elsewhere. A shown doc and its folder list check that machine when you come back to Herdr's window or to the doc's tab or pane, when you click in the doc while it is in Preview, and when you press the header's **Reload** button (the circular arrow, shown only for a file on another machine); nothing checks while you just read. The Files panel checks when you show it, come back to the window, or move to another pane. When an agent has just rewritten the doc you are reading, press **Reload** to pick up the change. In Edit a click doesn't check: saving does, and a save over a changed file stops at **Reload** / **Overwrite**. Unsaved edits are never overwritten by a check: a change under them shows **Reload** / **Overwrite**.
- **Paste into a folder:** copy a screenshot or copy files in your file manager. Click the viewer's folder list or the **Files** header, then press Ctrl-V / Ctrl-Shift-V (Cmd-V on macOS). Files go into the folder shown there, on that machine; the newest copy is selected. Images use names such as `image-20261203-142507.png`. Existing files keep their names and contents. You can paste files, not folders. On Linux, Ctrl-Shift-C and Ctrl-Shift-V also copy and paste across Preview, Edit, Notes, search/filter inputs, and the picker.
- **Find or create a note:** In `dock-main`, the left sidebar holds a searchable Notes list (`+`, Copy folder path, Pop out, and Collapse to a 32 px strip). Clicking a note, pressing Enter, or clicking **+** opens it in a draggable floating popout window (starts at 960×720, drag the bottom-right corner to resize; `Expand`/`Shrink`, `Copy path`, `Open as tab`, `×`, and `Esc` — the same floating window used for images, diagrams, and popped-out Files-panel docs). Press Ctrl-Shift-J (Cmd-Shift-J on macOS) from anywhere to toggle the Notes popout directly. Notes open in **Edit** with line numbers and autosave; use Ctrl-E (Cmd-E on macOS) for **Preview**, and **←** inside the popout to switch notes. Just visiting doesn’t create anything on disk.
- **Rename, move or trash a note:** Click an open note’s title, or right-click a row and choose **Rename**. Type the new name and press Enter; Esc or a click outside cancels. You can leave off `.md`; an existing note is never replaced. **Open as tab** saves the note, opens it in a normal Viewer tab, and closes the Notes popout. To remove a note, right-click its row or title, choose **Delete**, then confirm **Trash**. The Markdown file goes to the system Trash, not its pasted images. A note on another machine is deleted for good instead (the button says **Delete**). If a Viewer tab still has unsaved edits, Herdr saves them in `data/recovered/` and tells you where to find them.
- **Paste into a note or Markdown doc:** put the cursor on a blank line in **Edit**, then paste a screenshot. The image saves beside the Markdown file and Herdr inserts a relative `![](image-….png)` link. Text paste still works, here or on another machine. Notes and their images live on the space's machine, in `~/.config/herdr-app/data/notes/` there, so any Herdr app that opens the space sees the same notes; **Copy path** copies the space’s Notes folder. Notes on this computer save as you type; notes on another machine save with Ctrl-S (Cmd-S on macOS) or when you leave the note, and the list's refresh button reloads it. Only Markdown files directly inside that folder appear in the list; pasted images stay there as attachments.
- A paste can total up to 4 GiB locally or 512 MiB remotely. **Pasting…** shows while the copy runs. Clipboard images use the destination’s normal file permissions (0666 minus its umask); copied files keep their read, write and execute permissions where the destination supports them.
- Notes, Download and Open in default app need `python3` on the computer running Herdr. Paste needs it locally and on the destination machine. On Linux install `wl-clipboard` (Wayland) or `xclip` (X11); non-PNG clipboard images need ImageMagick to convert to PNG. On macOS, the viewer uses `pngpaste` if installed or built-in `osascript`. Terminal paste is unchanged.
- **Pick up where you left off:** After about two seconds without typing, the viewer checkpoints unsaved edits in `~/.config/herdr-app/data/drafts/`. Reopen the file after close, quit or a crash and keep working; the dirty dot shows the edits are still unsaved. If you never reopen the file, its draft stays there without changing the original. Open views of the same file share edits: saving or discarding in one affects all of them. A crash before the checkpoint may lose the latest edits. If the disk changed, the next save shows **Reload** or **Overwrite**. **Reload** keeps the draft text under `data/recovered/` and shows the disk version.
- In the Files panel, clicking a file opens it inside the panel (with ← back to the list and Open as tab); HTML pages open in the browser. Back to Files and opening another document ask what to do with unsaved edits. Switching spaces saves or keeps the edits as a draft, then restores the next space’s panel. Single-click a folder to expand it; double-click to open that folder in a viewer pane beside the focused one, just like a doc. Right-click a file for **Copy path**, **Open in this tab**, **Open in new tab** (or **Open in browser** / **Show source** for HTML) and **Download**.
- Click a Mermaid diagram to zoom and pan it. Click a diagram in Markdown only after answering whether mermaid.ink may draw it, or install `mmdc` to keep the source on your computer. Images (PNG, JPEG, GIF, WebP, BMP, ICO, SVG) open fitted in the body; click one to open a zoom-and-pan window, and Esc closes it. Clicking an inline image in Markdown opens the same zoom window without leaving the doc. On another machine the image is copied into the app's cache first (over ssh, or the machine's `--via` command); `python3` there checks its size and modification time, one call for all of a doc's images.
- **Open or download a file the viewer can't show:** click a PDF, video, audio file, archive, office document or other binary (or a text file over 1 MiB) and the body shows its name and size with **Open in default app** and **Download**. Open copies a file from another machine into Herdr's cache first, then hands it to the app macOS (or `xdg-open`) picks; nothing is fetched until you click. For example, on a remote space, click `demo-video/openui-gpui-demo.mp4` in Files, then **Download**: it streams to `~/Downloads/openui-gpui-demo.mp4` the way `hc` reaches that machine (ssh, or the machine's `--via` command) and Finder shows it.
- **Download any file:** the download button in a viewer's header, or **Download** in a file's right-click menu, copies that file (text included) into the Downloads folder on the computer running Herdr: `~/Downloads` on macOS; on Linux, the folder `xdg-user-dir DOWNLOAD` names (your desktop's downloads folder, which may have a translated name), else `~/Downloads`. An existing file is never replaced: the copy becomes `name (1).ext`. A remote file streams into a temp file in the hidden `.herdr-viewer-downloads` folder there and takes its name only once complete, so a cut connection leaves nothing half-written under the real name; if Open already cached the same version, the download copies from the cache instead of fetching again. A download runs on its own, so you can close the tab or menu at once: when it finishes, Finder shows the file (on Linux, the folder opens), and if it fails a system notification says why. Clicking Download again while a file downloads does nothing.
- `.csv`/`.tsv` render as a table (capped so a wide sheet stays readable), `.mmd` renders as a Mermaid diagram, and `.diff`/`.patch` get diff highlighting.
- Right-click an image (inline or in its own view) for **Copy path** (or **Copy image URL**), **Copy image**, and **Open in new tab** (or **Open in browser**). On another machine the bytes are copied here first, the way `hc` reaches that machine; macOS puts PNG data on the clipboard through `osascript`, Linux uses `wl-copy` on Wayland or `xclip` on X11.
- The `dock-main` layout is installed but not selected. Press `cmd-shift-l` and choose it to activate the addons; your current layout is unchanged. `ctrl-alt-shift-escape` always returns to Herdr's default layout.

## Privacy notes

- Mermaid diagrams use a local `mmdc` when available. Otherwise the mod asks before sending a diagram's source to mermaid.ink; "Show source" keeps it local.
- HTML pages on another machine are served by a localhost-only Python server and reached over an ssh tunnel. It serves only web file types under folders you opened a page from. The server stops after an hour without requests, and each tunnel (also those Cmd-Shift-I opens for a localhost URL) after an hour without traffic; opening the page or URL again starts them anew.

## License

Apache-2.0 — see [LICENSE](LICENSE). The addon mods and the `dock-main` layout are clones of Herdr's shipped `files`, `sheet-tabs`, `new-menu`, `sheet-pane` and `main` (v0.1.20), which are Apache-2.0 too. Their provenance is recorded in each `mod.json` and in the layout, and described in [the addons recipe](viewer-addons/RECIPE.md).
