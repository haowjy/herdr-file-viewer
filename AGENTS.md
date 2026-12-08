# herdr-file-viewer

Mods that read and edit files inside Herdr. `viewer/` is the core mod and works alone. On
Jimmy's Herdr fork it plugs into Herdr's own Files panel, sidebar and `+` menu through the
fork's extension points (`mod.json` `blocks`, `menus`, `paste_handler`; Files clicks through
`link.js`). On stock Herdr, `viewer-addons/` clones Herdr's Files panel, sheet tab bar, `+`
menu and `dock-main` layout to give it the same entry points. One branch serves both: the
fork installs `viewer/` alone, stock installs both, and the two sets are never installed
together. Each piece's `RECIPE.md` says how it is built and which Herdr it installs on.

## Who It's For

- **The person running Herdr all day** beside their terminals and agents, often with spaces on
  remote machines. They read what agents write, fix it in place, and must never lose an edit
  or find the viewer slowing the terminal they are typing in.
- **The agent changing the mods.** It reads this file and the `RECIPE.md` of the piece it
  changes. An agent installing the mods for a person reads Herdr's own `AGENTS.md` and each
  piece's `RECIPE.md`, not this file, so a rule installers must follow goes in `RECIPE.md`.

## Engineering

This codebase is yours: how it's built is your call. Product decisions are Jimmy's.

**Choose the simpler system, not the smaller change.** When a case doesn't fit, change the
design so it does instead of adding a branch, flag or special case. Judge a choice by the code
it leaves: a bigger change, or more deletion, is the right one when less is left to understand.
Fix structural debt in the change that finds it.

**Fix the root cause.** Gather the problems a live run, a review or Jimmy finds, trace each to
its cause, and fix the cause: no guard, retry or special case where the problem showed up.
Several problems often share one cause. A rare edge case with no fix at its cause can be left
as it is.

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
  there that the user isn't using: stop watches and checks when their view goes, and let
  servers and tunnels stop themselves once nothing uses them (an hour without traffic; a
  tunnel needs this Mac's ssh to be OpenSSH 9.7+ for that, and otherwise runs until stopped).
- **Measure.** For a change that touches open, render, typing or polling, compare open time,
  keystroke latency and memory before and after on a large file (400k–900k characters) and
  report the numbers.

## Design Constraints

- **An edit is never lost.** One `SavedFile` per (machine, path) is shared by every view of
  that file. Unsaved text is checkpointed to `data/drafts/` two seconds after typing stops and
  restored when the file is reopened. A save sends the text it started from, and is refused
  when the disk no longer holds it (Reload / Overwrite); text a reload, trash or rename would
  drop is copied to `data/recovered/` first. Local writes go through Herdr's atomic
  `writeTextFile`; remote writes compare, write a temp file and `os.replace` on that machine.
- **Nothing listens beyond 127.0.0.1**, and the page server hands out only web files under
  the folders the person opened a page from (the page's repo, else its folder), never a whole
  home or `/`. Tunnels bind `127.0.0.1` themselves, so an ssh config with `GatewayPorts yes`
  can't open them to the network.
- **The picker never indexes a whole home or `/`**, even when a space is opened there.
- **Nothing outlives its use on a remote.** Stamp checks run only for a shown remote file or
  folder; the page server and each tunnel stop themselves after an hour unused, whether or not
  Herdr is still running; paste staging left by a killed paste is cleared after an hour.
- **Herdr specifics.** The mod API is `gpui-kit.d.ts` and `herdr.d.ts`, which Herdr writes on
  every start (in `~/.config/herdr-app/` and the mod folders) and git ignores here: read them
  there, they are the truth for the installed version. The fork's extension points are documented
  in that `AGENTS.md`'s "This build's additions"; stock Herdr ignores the `mod.json` keys it
  doesn't know, so they stay in `viewer/mods/viewer/mod.json` for both. Code that needs a
  fork-only API feature-detects it (`typeof fs.stat === "function"`), and code that finds its own
  blocks goes through `viewerBlock` (`viewer:<id>` on the fork, `<id>` in `dock-main`). The
  addons and `dock-main` are clones of Herdr 0.1.20's shipped panels because stock Herdr replaces
  shipped mods at startup and a mod can't change another mod's code; after a stock Herdr upgrade,
  re-clone them (`viewer-addons/RECIPE.md`). When upstream Herdr takes an extension point, delete
  the clone it replaces.

Where each piece runs and what it keeps on disk: [.context/CONTEXT.md](.context/CONTEXT.md).
Every state machine, with its diagram: [.context/state-machines/index.md](.context/state-machines/index.md).
A change that adds, moves or removes something they name, or changes a machine's transitions,
updates them in the same commit.

## Commands

Install is an exact copy: the repo's mod folders replace the installed ones, keeping only the
type files Herdr generates. Herdr hot-reloads a mod the moment its files change, so installing
reloads every open viewer. First check which Herdr runs; on the fork install `viewer` only,
skip the layout `cp`/`diff`, and make sure no addon or `dock-main.json` is installed:

```sh
grep -qs callHandler ~/.config/herdr-app/herdr.d.ts && echo extension-points || echo stock
mods="viewer/mods/viewer"   # extension-points
mods="viewer/mods/viewer viewer-addons/mods/viewer-files viewer-addons/mods/viewer-tabs viewer-addons/mods/viewer-new-menu"   # stock
for m in $mods; do
  rsync -a --delete --exclude gpui-kit.d.ts --exclude herdr.d.ts --exclude __pycache__ "$m/" "$HOME/.config/herdr-app/mods/${m##*/}/"
done
cp viewer-addons/layouts/dock-main.json ~/.config/herdr-app/layouts/

# The install matches the repo: no output from either diff. Herdr rewrites layouts in its own
# key order and float precision, so compare sorted JSON; "veil": 0.15 differs only in digits.
for m in $mods; do diff -r -x gpui-kit.d.ts -x herdr.d.ts -x __pycache__ "$m" "$HOME/.config/herdr-app/mods/${m##*/}"; done
diff <(jq -S . viewer-addons/layouts/dock-main.json) <(jq -S . ~/.config/herdr-app/layouts/dock-main.json)

for m in $mods; do herdr-app check "$HOME/.config/herdr-app/mods/${m##*/}"; done
herdr-app status   # "errors": []
```

A live run happens in the person's own Herdr window:

- Run it only while the person is idle (`ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1e9); exit}'`
  prints seconds since their last input), and stop when they come back.
- Work in a space you create for the run, then close it and restore the space, tab, layout and
  focus they had (`herdr-app status` before and after).
- Delete only what you created: files, notes, drafts, layout entries, `link_handlers` rows.
- A change to a fork extension point (blocks, menus, paste, Files clicks) can't be run on stock
  Herdr, and the addons can't be run on the fork: say which install you ran.
- Leave no timer, watch or terminal running that no view owns.

## Docs

`README.md` teaches the task: each feature says what a person does, with a working example,
and why. Each piece's `RECIPE.md` is its gallery and install page, read by the agent that
installs it, and the inventory of how it is built. A change in behavior updates both in the
same commit. `.context/` holds what the code can't show: how the pieces connect, contracts
between mods, state machines and why they are shaped that way.

## Merging

A change that doesn't affect what the mods do when they run (docs, comments, `AGENTS.md`)
goes straight to `main`. Everything else goes through a PR, which you merge yourself, without
asking, once it has been reviewed, its fixes are in, and the installed copy in
`~/.config/herdr-app/mods/` matches the branch, passes `herdr-app check` for every changed mod
and shows `errors: []` in `herdr-app status`, and the flows it touches have been run in a live
Herdr.
