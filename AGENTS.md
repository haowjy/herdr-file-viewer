# herdr-file-viewer

Mods that read and edit files inside Herdr. `viewer/` is the core mod and works alone;
`viewer-addons/` clones Herdr's Files panel, sheet tab bar, `+` menu and `dock-main` layout
to add to it. Each piece's `RECIPE.md` says how it is built.

## Be as efficient as possible

The viewer runs inside Herdr next to the user's terminals and agents all day. Every cost it
adds is paid in a window the user is typing into, so efficiency is a requirement on every
change, not a later polish pass:

- **Idle costs nothing.** A hidden or collapsed view does no work: no timers, no polling, no
  re-renders. Poll only what is on screen, and slower for what is open but inactive.
- **Pay for what is visible.** Virtualize lists and long documents; render, decode and fetch
  only what the user can see. Do not load a whole file, folder or remote tree to show part of it.
- **Do expensive work once.** Cache by content or by (machine, path, size, mtime), share
  watchers between views of the same folder, and run one external process where one will do.
- **Remote is the slow path.** Each `hc exec --on` is a round trip; batch them, and never put
  one on a keystroke or a frame.
- **Measure.** For a change that touches open, render, typing or polling, compare open time,
  keystroke latency and memory before and after on a large file (400k–900k characters) and
  report the numbers.
