# State machine: a saved file

One `SavedFile` (`viewer/mods/viewer/edit-buffer.js:104`): the text of one (machine, path),
shared by every view showing it. It has no status field. The state is read from its fields:
`#baseline` (undefined before a good read, null for a missing file, else the text on disk when
last read or saved), `dirty`, `conflict`, `writing`, `readError` and `removed`. Views only draw
these and call `load`, `flush`, `discard` and `edited`; every transition below runs on the
file's queue, one at a time.

```mermaid
stateDiagram-v2
  [*] --> unread: acquire (first view)
  unread --> clean: load reads text, no draft
  unread --> missing: load finds no file, allowMissing
  unread --> unreadable: load fails (gone, not text, over 1 MiB)
  unread --> edited: load finds a draft, disk equals its baseline
  unread --> conflict: load finds a draft, disk moved on
  missing --> edited: typing
  missing --> clean: load finds the file
  unreadable --> clean: load reads text
  clean --> edited: typing
  clean --> clean: load sees new disk text
  clean --> unreadable: load finds the file gone
  edited --> clean: discard, or text typed back to the baseline
  edited --> saving: flush (Ctrl-S, autosave, leave)
  edited --> conflict: load sees disk differ from the baseline
  saving --> clean: write landed
  saving --> conflict: disk no longer held the baseline
  saving --> edited: other write error (saveError)
  conflict --> saving: Overwrite
  conflict --> clean: Reload (edits copied to data/recovered/)
  clean --> removed: trash
  edited --> removed: trash (edits copied to data/recovered/)
  conflict --> removed: trash (edits copied to data/recovered/)
  removed --> [*]
```

- **Drafts follow `edited` and `conflict`.** Two seconds after typing stops (`checkpoint`), and
  when the last view releases the file, the text and its baseline go to
  `data/drafts/<sha256 of [on, path]>.json`. Returning to `clean` deletes the draft. The draft
  is what makes `unread --> edited` possible after a quit or crash.
- **Nothing is overwritten blind.** `flush` passes the baseline as the expected content, and
  both writers refuse when the disk differs: Herdr's `writeTextFile` locally, `REMOTE_WRITE`
  on another machine. A remote save that timed out but whose text is on disk counts as landed,
  so the next save doesn't report a conflict against itself.
- **Every exit that drops typed text copies it first** to `data/recovered/` and notifies the
  person: Reload from `conflict`, trash while dirty, and a rename onto a path whose buffer or
  draft had edits.
- **`saving` overlaps typing.** `writing` counts saves in flight; text typed during a save stays
  dirty, and the save rewrites the draft against the new baseline.
- **Rename keeps the state.** `SavedFile.rename` (`:282`) moves the buffer, its views and its
  draft to the new path; a buffer already open on the destination joins it instead of
  becoming a second copy.
- **The buffer leaves the shared map** when its last view has released it and its queue is
  idle; the draft stays on disk.
- The navigation guard (Save / Discard / Stay) is a prompt in `Viewer.guardNav`, not a state
  here: it reads `dirty` and `writing`.
- Change this diagram with `load` (`:371`), `flush` (`:442`), `discard` (`:420`), `edited`
  (`:223`), `release` (`:249`), `trash` (`:260`) or `rename` (`:282`).
