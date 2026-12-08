# State machines

Every state machine in the mods. Each page draws the machine as the code has it, names the
file and line that owns each transition, and says why it is shaped that way. Change a diagram
in the same commit as the code it draws.

| Machine | What it is the state of | Page |
|---|---|---|
| A saved file | the text of one (machine, path), shared by its views: unread, clean, missing, unreadable, edited, saving, conflict, removed | [saved-file.md](saved-file.md) |
| A page server | one machine's `server.py`: starting, serving, stopped | [page-server.md](page-server.md) |
| A tunnel | one ssh forward to a port on a machine: opening, open, closed | [page-server.md](page-server.md#tunnel) |
| The picker's index | one open picker's index, and the index file on that machine | [picker-index.md](picker-index.md) |

## What is left out

Two-way toggles and prompts have no page: Preview / Edit, the Notes sidebar fold, the
hidden-files toggle, and the Save / Discard / Stay guard (which reads a saved file's `dirty`).
Timers that run only while they have work (Preview's scroll follow, `PanelDoc`'s space watch
while a file is dirty) and the remote stamp check, which has no timer, are described in
[CONTEXT.md](../CONTEXT.md#the-core-mod) and `viewer/RECIPE.md`.
