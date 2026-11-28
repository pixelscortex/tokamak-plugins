# Code sync

Gives members their own copy of a thread's Git project, starting at the
creator's recorded commit. The creator keeps working in their own folder.

## Screens

Code sync draws nothing yet. TKM-355 adds Get the code, the version line,
and notices to the thread. There are no window parts or Paper artboards yet.

## Data and actions

- `bases` stores one state per thread: a remote URL, commit and optional branch;
  a Git project with no remote; or a folder without Git. `bases.get` reads it.
  `base.record` finds it on the creator's device; the first creator turn can
  also record it. `bases.record` keeps the first state, except that a remote
  can replace either state without one.
- `copies` stores a folder per thread, member and device. `copies.mine` reads
  it. `copies.get` clones the project or adopts a clean clone, checks out the
  base detached and uses `copies.record` to register the folder at version 0.
- The window can show `IsCreator`, `NoBase`, `NoGit`, `NoRemote`,
  `RemoteUnreachable`, `BaseNotPushed`, and `NoDataFolder`. Choosing a folder
  can also show `NotAFolder`, `NotAClone`, `OtherProject`, or `NotClean`.
- Deleting a thread drops its `bases` and `copies` rows on the server
  (`threadDeletedServer`). The copies' folders stay on each device.

## If you change X, check Y

- Copy ownership and lookup: check chat's `memberFolders` contract and
  `folders.callerFolder`; a member gets only their own device's folder.
- Recording or supplying a folder: check ai's `turns:canRun` subscription and
  that a turn starts in the supplied folder. Recording a base never stops a
  creator's turn.
