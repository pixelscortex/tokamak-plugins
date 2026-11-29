# Code sync

Gives members their own copy of a thread's Git project, starting at the
creator's recorded commit. The creator keeps working in their own folder.

## Screens

Code sync draws nothing yet. TKM-355 adds Get the code, the version line,
and notices to the thread. A listener attached to Chat's thread header
watches readable version heads once per window and asks its Runner to catch
up. It renders nothing; there is no Paper artboard.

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
- `versions` stores one row per published turn and `heads` stores the newest
  number per thread. `versions.publish` accepts a bundle only on top of that
  head. A retry for the same turn returns the existing row. `versions.list`,
  `versions.newest`, and `versions.forTurn` are readable by thread members.
- After a turn finishes, stops or fails in the agent, the Runner makes a
  version commit from Code's after snapshot with one parent: the recorded
  base or the previous version. It applies per-directory `.tcsignore` rules
  and leaves out changed blobs over 100 MB, retaining the
  previous blob for a tracked file. It writes hidden version refs and uploads
  a Git bundle containing only the objects new since the parent. The bundle
  names the temporary `versions/turn-<turn>` ref; the sender keeps
  `versions/<number>` after publication. If the sender made Git commits that
  receivers do not already have from the previous version, the bundle also
  carries its HEAD and receivers save it under `versions/<number>-head`.
  The sharing filters apply to the version tree. The bundle's Git history
  contains what the sender explicitly committed.
- The Runner sends bundles through Tokamak file storage. Each turn has one
  path, `threads/<threadKey>/turn-<turnKey>.bundle`, with a 1 GB limit separate
  from the per-file limit for shared edits. The server records the stored
  bundle's checksum and size. A retry replaces an unpublished bundle at that
  path, and a refused publish drops its upload.
- The Runner journals a turn's starting version under its device's app data
  and records the folder's position after publishing, including for the
  creator. The next turn's folder preparation and `versions.recover` retry
  pending turns after interruption or a lost reply. If someone already published on
  the same parent, the pending turn's edits stay in its local folder.
- `versions.catchUp` catches up the caller's copy, or the creator's thread
  folder, without touching a folder in an active turn on this device. Code
  invokes the same preparation before taking the turn's before snapshot.
  The local position is authoritative. `copies.reached` mirrors a member's
  position to that device's copy row; the creator has no copy row.
- Catch-up checks and fetches every missing bundle before updating the
  folder once. Its update journal lets the Runner repeat an interrupted
  update before it starts another. It touches only paths changed by the
  incoming version. It merges edits in separate parts of a text file.
  Overlapping edits, delete against edit (including the old name in a rename),
  binary clashes and file type changes set the member's edit aside and install
  the incoming file. Two different additions to the same path are a clash,
  since there is no common file to merge. The journal saves the plan before
  updating files. On restart, new edits made since that plan stay in place and
  appear in `differs`, along with filesystem obstacles. The action returns
  `setAside: { number, ref, paths }` when it set edits aside.
  Clean merges leave the member's part unstaged relative to the incoming
  version. Other shared edits appear unstaged unless they were committed on
  the sender's branch and the receiver's HEAD can fast-forward. Set-aside
  snapshots and unrelated paths leave the member's staged entries alone. An outside process can see a partially updated folder
  between writes, and a save at the same instant as a replacement can
  still race the comparison.
- A set-aside is a hidden local Git commit at
  `refs/tokamak/threads/<thread>/set-aside/<version>`. The `setAsides` table
  keeps its ref and affected paths per member and device. `setAsides.mine`
  lists those records, and `setAsides.drop` removes the ref and record.
  The next agent turn sees a prompt note explaining how to retrieve and combine
  those edits. If its after hook never runs, the next turn carries the note.
  The record remains available until dropped.
- Deleting a thread drops its `bases`, `copies`, `versions`, `heads` and
  `setAsides` rows and stored bundles, including uploads that finished without
  a version row. The local deletion hook removes version and set-aside refs and
  leaves the folders in place.

## If you change X, check Y

- Copy ownership and lookup: check chat's `memberFolders` contract and
  `folders.callerFolder`; a member gets only their own device's folder.
- Recording or supplying a folder: check ai's `turns:canRun` subscription and
  that a turn starts in the supplied folder. Recording a base never stops a
  creator's turn.
- Size limit: check both Code's snapshot rule for new files and Code Sync's
  version tree rule for changed blobs. Both read the Runner's
  `TOKAMAK_SYNC_MAX_FILE_BYTES` as a positive integer override.
- Changing bundle prerequisites or the local journal: check five-version
  catch-up, before snapshots, and a Runner restart during download and apply.
