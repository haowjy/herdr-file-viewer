# herdr-file-viewer

Mods that read and edit files inside Herdr. `viewer/` is the core mod and works alone;
`viewer-addons/` clones Herdr's Files panel, sheet tab bar, `+` menu and `dock-main` layout
to add to it. Each piece's `RECIPE.md` says how it is built.

## Efficient first

Whatever the viewer does, it uses the least CPU, memory, disk, network and processes it can,
on every machine it touches: the Mac running Herdr and each remote machine it reaches over
`hc exec --on` (the page server, file reads, stat polling). When a feature and efficiency
conflict, efficiency wins: pick the cheaper design, or ask Jimmy before paying the cost.

The viewer runs next to the user's terminals and agents all day, so every cost it adds lands
in a window the user is typing into or on a machine their agents are working on:

- **Idle costs nothing.** A hidden or collapsed view does no work: no timers, no polling, no
  re-renders. Poll only what is on screen, and slower for what is open but inactive.
- **Pay for what is visible.** Virtualize lists and long documents; render, decode and fetch
  only what the user can see. Do not load a whole file, folder or remote tree to show part of it.
- **Do expensive work once.** Cache by content or by (machine, path, size, mtime), share
  watchers between views of the same folder, and run one external process where one will do.
- **Remote is the slow path.** Each `hc exec --on` is a round trip and a process on the other
  machine; batch them, and never put one on a keystroke or a frame. Leave nothing running
  there that the user isn't using: stop servers, watchers and child processes when their view
  closes or Herdr quits.
- **Measure.** For a change that touches open, render, typing or polling, compare open time,
  keystroke latency and memory before and after on a large file (400k–900k characters) and
  report the numbers.

## Merging

A change that doesn't affect what the mods do when they run (docs, comments, `AGENTS.md`)
goes straight to `main`. Everything else goes through a PR, which you merge yourself, without
asking, once it has been reviewed, its fixes are in, and the installed copy in
`~/.config/herdr-app/mods/` matches the branch, passes `herdr-app check` for every changed mod
and shows `errors: []` in `herdr-app status`, and the flows it touches have been run in a live
Herdr.
