/// <reference types="node" />
import type { CallerActionContext } from "@tokamaq/sdk";
import { lstat, mkdir, open, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { sep } from "node:path";
import { gitPath, gitRelativePath, join, nativePath, parentsWithin, pathKey, resolveGitPath } from "./paths";
import { git, isAncestor } from "./git";
import { isFailure } from "@tokamaq/sdk";
import { api } from "../server/_generated/api";
import { dropUpdate, key, recordPosition, recordUpdate, type PlannedPath, type Update, type UpdatePlan } from "./journal";
import { decide, same, type Merge, type Reason, type Side } from "./merge-rule";
import { deleteSetAsideRefs, saveSetAside } from "./set-aside";
import { pauseCatchUp } from "./test-pause";
import { checkedGit, type RunGit } from "./version-tree";

type File = { mode: string; blob: string };
type Entry = { path: string; old?: File; next?: File };
export type Difference = { path: string; reason: string };
type Signal = CallerActionContext["signal"];
const directory = { mode: "040000", blob: "" };

function differsAt(path: string): Difference {
  return { path, reason: "The local file differs from the shared version." };
}

const escapes: Record<string, string> = {
  a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", '"': '"',
};

// The Runner's process output is line based. Quoted Git paths preserve filenames
// containing newlines and let us reject bytes the filesystem bridge cannot round-trip.
function gitPathBytes(quoted: string) {
  return quoted.startsWith('"')
    ? Buffer.from(quoted.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, escape: string) =>
      escape.length === 3 ? String.fromCharCode(parseInt(escape, 8)) : escapes[escape]!,
    ), "latin1")
    : Buffer.from(quoted);
}

function pathFromGit(quoted: string) {
  const bytes = gitPathBytes(quoted);
  const path = bytes.toString();
  if (Buffer.from(path).toString("hex") !== bytes.toString("hex") || path.split("/").some((segment) =>
    !segment || segment === "." || segment === ".." || segment.toLowerCase() === ".git" ||
    (sep === "\\" && /[\\:]/.test(segment)),
  )) throw new Error("Git returned an unsupported path.");
  return path;
}

function quotePath(path: string) {
  return '"' + path.replace(/[\\"\n\r]/g, (char) =>
    char === "\n" ? "\\n" : char === "\r" ? "\\r" : "\\" + char,
  ) + '"';
}

async function entries(run: RunGit, { from, to }: Pick<Update, "from" | "to">): Promise<Entry[]> {
  return (await run(["diff-tree", "-r", "--no-renames", "--raw", from.commit, to.commit, "--"]))
    .flatMap((line) => {
      const tab = line.indexOf("\t");
      const [oldMode, newMode, oldBlob, newBlob] = line.slice(1, tab).split(" ");
      if (!line.startsWith(":") || tab < 0 || !oldMode || !newMode || !oldBlob || !newBlob)
        throw new Error("Git returned an unexpected tree difference.");
      if (oldMode === "160000" || newMode === "160000") return [];
      return [{
        path: pathFromGit(line.slice(tab + 1)),
        ...(oldMode !== "000000" && { old: { mode: oldMode, blob: oldBlob } }),
        ...(newMode !== "000000" && { next: { mode: newMode, blob: newBlob } }),
      }];
    });
}

async function statPath(path: string) {
  try {
    return await lstat(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
  }
}

async function currentFiles(run: RunGit, root: string, paths: Entry[], staging: string) {
  const current = new Map<string, File | undefined>();
  const blockers = new Map<string, string>();
  const regular: { path: string; mode: string }[] = [];
  const links: string[] = [];
  type Parent = { kind: "present" } | { kind: "missing" } | { kind: "blocked"; at: string };
  const parents = new Map<string, Parent>();
  async function inspectParent(file: string): Promise<Parent> {
    let parent: Parent = { kind: "present" };
    for (const folder of parentsWithin(root, file).reverse()) {
      if (parent.kind !== "present") break;
      const key = pathKey(folder);
      const known = parents.get(key);
      if (known) { parent = known; continue; }
      // Do not follow a symlink (or a file) in the middle of a shared path.
      const stat = await statPath(folder);
      if (!stat) parent = { kind: "missing" };
      else if (!stat.isDirectory()) parent = { kind: "blocked", at: gitRelativePath(root, folder) };
      parents.set(key, parent);
    }
    return parent;
  }
  for (const { path } of paths) {
    const full = join(root, path);
    const parent = await inspectParent(full);
    if (parent.kind !== "present") {
      if (parent.kind === "blocked") blockers.set(path, parent.at);
      continue;
    }
    const stat = await statPath(full);
    if (stat?.isFile()) {
      regular.push({ path, mode: stat.mode & 0o100 ? "100755" : "100644" });
    } else if (stat?.isSymbolicLink()) {
      links.push(path);
    } else if (stat?.isDirectory()) {
      current.set(path, directory);
    } else if (stat) {
      throw new Error("A shared path contains an unsupported local file type.");
    }
  }
  if (regular.length) {
    const hashes = await run(["hash-object", "--stdin-paths"], {
      input: regular.map(({ path }) => quotePath(path) + "\n").join(""),
    });
    if (hashes.length !== regular.length) throw new Error("Git did not hash every file.");
    regular.forEach(({ path, mode }, i) => current.set(path, { mode, blob: hashes[i]! }));
  }
  if (links.length) {
    // The Runner's filesystem API does not expose readlink. Let Git read and
    // hash the link itself, never its target, through a separate empty index.
    await mkdir(staging, { recursive: true, mode: 0o700 });
    const env = { GIT_INDEX_FILE: join(staging, "links") };
    await run(["-c", "core.symlinks=true", "update-index", "--add", "-z", "--stdin"], {
      env, input: links.map((path) => path + "\0").join(""),
    });
    for (const line of await run(["ls-files", "--stage"], { env })) {
      const tab = line.indexOf("\t");
      const [mode, blob] = line.slice(0, tab).split(" ");
      if (mode !== "120000" || !blob) throw new Error("Git did not hash a symbolic link.");
      current.set(pathFromGit(line.slice(tab + 1)), { mode, blob });
    }
  }
  return { current, blockers };
}

// Find local files that the incoming file will displace, including ignored
// files. Git's shared tree diff cannot tell us about these files.
async function folderFiles(root: string, path: string): Promise<string[]> {
  const files: string[] = [];
  for (const name of (await readdir(join(root, path))).sort()) {
    if (name.toLowerCase() === ".git") throw new Error("A Git repository blocks the shared file.");
    const child = path + "/" + name;
    const stat = await statPath(join(root, child));
    if (stat?.isDirectory()) files.push(...await folderFiles(root, child));
    else if (stat) files.push(child);
  }
  return files;
}

function ancestors(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

async function ensureParents(root: string, path: string) {
  for (const part of ancestors(path)) {
    const folder = join(root, part);
    const stat = await statPath(folder);
    if (stat && !stat.isDirectory()) return false;
    if (!stat) await mkdir(folder);
  }
  return true;
}

// Stop at a folder that still contains anything, including untracked work.
async function removeEmpty(path: string) {
  try {
    await rmdir(path);
    return true;
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return true;
    if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOTDIR") return false;
    throw cause;
  }
}

async function discardStaging(path: string) {
  const stat = await statPath(path);
  if (!stat) return;
  if (!stat.isDirectory()) return unlink(path);
  for (const name of await readdir(path)) await discardStaging(join(path, name));
  await rmdir(path);
}

async function moveHead(ctx: CallerActionContext, run: RunGit, { root, to }: Update, signal: Signal) {
  const existing = await git(ctx, root, ["rev-parse", "--verify", "--quiet", "HEAD"], signal);
  if (existing.code !== 0 && existing.code !== 1) throw new Error("Git could not read HEAD.");
  const [head] = existing.out;
  if (!head || !to.head || head === to.head ||
    (await git(ctx, root, ["cat-file", "-e", to.head + "^{commit}"], signal)).code !== 0) return head;
  const [branch] = await run(["branch", "--show-current"]);
  if ((branch && branch !== to.branch) || !await isAncestor(ctx, root, head, to.head, signal)) return head;
  await run(["update-ref", "--no-deref", branch ? "refs/heads/" + branch : "HEAD", to.head, head]);
  return to.head;
}

/**
 * After HEAD fast-forwards, a path the sender committed in an earlier version
 * (its bytes already arrived) still has the old HEAD's entry in the index and
 * would show as a staged revert. Move such entries to the new HEAD, but only
 * where the index still holds the old HEAD's entry: anything the member
 * staged stays. Paths this update applied are reset separately.
 */
async function followHead(run: RunGit, before: string, after: string, handled: Set<string>, hashSize: number) {
  const changed = (await entries(run, { from: { version: 0, commit: before }, to: { version: 0, commit: after } }))
    .filter(({ path }) => !handled.has(path));
  if (!changed.length) return;
  const wanted = new Set(changed.map(({ path }) => path));
  const staged = new Map<string, File>();
  for (const line of await run(["ls-files", "--stage"])) {
    const tab = line.indexOf("\t");
    const path = gitPathBytes(line.slice(tab + 1)).toString();
    if (!wanted.has(path)) continue;
    const [mode, blob, stage] = line.slice(0, tab).split(" ");
    if (stage === "0") staged.set(path, { mode: mode!, blob: blob! });
    else wanted.delete(path); // A conflicted path belongs to the member.
  }
  const input = changed.filter(({ path, old }) => wanted.has(path) && same(staged.get(path), old))
    .map(({ path, next }) => next
      ? next.mode + " " + next.blob + "\t" + path + "\0"
      : "0 " + "0".repeat(hashSize) + "\t" + path + "\0")
    .join("");
  if (input) await run(["update-index", "-z", "--index-info"], { input });
}

async function resetIndex(
  run: RunGit, paths: Set<string>, merged: Map<string, File>, hashSize: number, head?: string,
) {
  if (!paths.size && !merged.size) return;
  const atHead = head && paths.size ? (await run(["ls-tree", "-r", head])).flatMap((line) => {
    const tab = line.indexOf("\t");
    const path = gitPathBytes(line.slice(tab + 1)).toString();
    if (!paths.has(path)) return [];
    const [mode, , blob] = line.slice(0, tab).split(" ");
    return [{ path, mode: mode!, blob: blob! }];
  }) : [];
  let restore = [...atHead, ...Array.from(merged, ([path, entry]) => ({ path, ...entry }))];
  if (restore.length) {
    // Git can evict index entries on a file/directory collision. A staged
    // path might have no worktree bytes, but it still has to stay staged.
    const outside = new Set((await run(["ls-files", "--stage"])).map((line) =>
      gitPathBytes(line.slice(line.indexOf("\t") + 1)).toString(),
    ).filter((path) => !paths.has(path) && !merged.has(path)));
    const outsideParents = new Set(Array.from(outside).flatMap(ancestors));
    restore = restore.filter(({ path }) => !outsideParents.has(path) && !ancestors(path).some((part) => outside.has(part)));
  }
  const input = Array.from(paths, (path) => "0 " + "0".repeat(hashSize) + "\t" + path + "\0").join("") +
    restore.map(({ path, mode, blob }) => `${mode} ${blob}\t${path}\0`).join("");
  if (input) await run(["update-index", "-z", "--index-info"], { input });
}

async function isBinary(path: string) {
  const file = await open(path, "r");
  try {
    const bytes = Buffer.alloc(8000);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead).includes(0);
  } finally {
    await file.close();
  }
}

// The Runner process API returns text lines. Git unpacks the unfiltered
// bytes directly into files so CR/LF, missing newlines and other bytes survive.
async function unpackBlob(run: RunGit, scratch: string, blob: string) {
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const gitDir = nativePath((await run(["rev-parse", "--absolute-git-dir"])).join("\n"));
  const [file] = await run(["-C", scratch, "--git-dir=" + gitDir, "unpack-file", blob]);
  if (!file || !/^\.merge_file_[A-Za-z0-9]+$/.test(file)) throw new Error("Git did not unpack the file.");
  return join(scratch, file);
}

function regular(file: Side): file is File {
  return file?.mode === "100644" || file?.mode === "100755";
}

async function mergeFiles(
  ctx: CallerActionContext, run: RunGit, root: string, signal: Signal, scratch: string,
  base: File, mine: File, incoming: File,
): Promise<Merge | "binary"> {
  const [oldFile, myFile, nextFile] = await Promise.all(
    [base, mine, incoming].map(({ blob }) => unpackBlob(run, scratch, blob)),
  );
  if ((await Promise.all([oldFile, myFile, nextFile].map(isBinary))).some(Boolean)) return "binary";
  // Without -p, only the scratch copy of mine is replaced, keeping the exact output bytes.
  const result = await git(ctx, root, ["merge-file", "--", myFile, oldFile, nextFile], signal);
  if (result.code > 0 && result.code <= 127) return { clean: false };
  if (result.code !== 0) throw new Error("Git could not merge the hand edit.");
  const [blob] = await run(["hash-object", "-w", "--no-filters", "--", myFile]);
  return { clean: true, blob: blob! };
}

async function buildPlan(
  ctx: CallerActionContext, run: RunGit, update: Update, signal: Signal, staging: string,
  changed: Entry[],
): Promise<UpdatePlan> {
  const { root } = update;
  const inspected = await currentFiles(run, root, changed, staging);
  const known = new Map(changed.map((entry) => [entry.path, entry]));
  const blockingFiles = new Set([...inspected.blockers.values()].filter((path) => !known.get(path)?.next));
  const extra = new Set(blockingFiles);
  const replacedFolders = new Set<string>();
  for (const { path, next } of changed) {
    if (!next || !same(inspected.current.get(path), directory)) continue;
    replacedFolders.add(path);
    for (const child of await folderFiles(root, path)) extra.add(child);
  }
  const added: Entry[] = [...extra].filter((path) => !known.has(path)).map((path) => ({ path }));
  const { current } = added.length ? await currentFiles(run, root, added, join(staging, "extra")) : inspected;
  for (const [path, mine] of inspected.current) current.set(path, mine);
  // A blocker hides the entire incoming folder. Restore unchanged siblings
  // too, or the next turn would publish those missing files as deletions.
  const restored: Entry[] = blockingFiles.size ? (await run([
    "--literal-pathspecs", "ls-tree", "-r", update.to.commit, "--", ...blockingFiles,
  ])).flatMap((line) => {
    const tab = line.indexOf("\t");
    const [mode, , blob] = line.slice(0, tab).split(" ");
    const path = pathFromGit(line.slice(tab + 1));
    if (mode === "160000" || known.has(path)) return [];
    if (!mode || !blob || tab < 0) throw new Error("Git returned an unexpected tree entry.");
    return [{ path, next: { mode, blob } }];
  }) : [];
  const changes = [...changed, ...restored, ...added];
  const newParents = new Set(changes.flatMap(({ path, next }) => next ? ancestors(path) : []));
  const paths: PlannedPath[] = [];
  const saved: { path: string; reason: Reason; mine: Side }[] = [];
  for (const { path, old: base, next: incoming } of changes) {
    const mine = current.get(path);
    const input = { path, base, mine, incoming };
    let decision = decide(input);
    let final: Side = incoming;
    const blocker = inspected.blockers.get(path);
    if (blocker) {
      decision = { kind: incoming ? "incoming" : "keep" };
    } else if (mine === directory && replacedFolders.has(path)) {
      decision = { kind: "incoming" };
    } else if (mine === directory) {
      if (!newParents.has(path) && !ancestors(path).some((part) => replacedFolders.has(part)))
        throw new Error("A local folder blocks a shared deletion.");
      decision = { kind: "keep" };
    } else if (mine && (extra.has(path) || (base && !incoming && newParents.has(path))) && !same(mine, base)) {
      decision = { kind: "setAside", reason: "type" };
    } else if (decision.kind === "needsMerge") {
      const full = join(update.root, path);
      const [blob] = await run(["hash-object", "-w", "--", path]);
      if (blob !== mine?.blob) throw new Error("A hand edit changed while planning the update.");
      const merged = await isBinary(full) ? "binary"
        : await mergeFiles(ctx, run, update.root, signal, staging, base!, mine!, incoming!);
      decision = merged === "binary" ? decide({ ...input, mine: { ...mine!, binary: true } })
        : decide({ ...input, merge: merged });
    } else if (decision.kind === "setAside" && decision.reason === "type") {
      const binary = (regular(mine) && await isBinary(join(update.root, path))) ||
        (regular(incoming) && await isBinary(await unpackBlob(run, staging, incoming.blob))) ||
        (regular(base) && await isBinary(await unpackBlob(run, staging, base.blob)));
      if (binary) decision = { kind: "setAside", reason: "binary" };
    }
    if (decision.kind === "needsMerge") throw new Error("The file merge did not produce a result.");
    if (decision.kind === "merge") final = { blob: decision.blob, mode: decision.mode };
    if (decision.kind === "setAside") {
      let snapshot = mine;
      if (regular(mine)) {
        const [before] = await run(["hash-object", "--", path]);
        if (before !== mine.blob) throw new Error("A hand edit changed while planning the update.");
        const [blob] = await run(["hash-object", "-w", "--no-filters", "--", path]);
        snapshot = { mode: mine.mode, blob: blob! };
      }
      saved.push({ path, reason: decision.reason, mine: snapshot });
    }
    paths.push({ path, decision: decision.kind, expected: mine, final });
  }
  if (!saved.length) return { paths };
  await mkdir(staging, { recursive: true, mode: 0o700 });
  return { paths, setAside: await saveSetAside(run, update, staging, saved) };
}

export async function applyUpdate(ctx: CallerActionContext, update: Update, signal: Signal, replay: boolean) {
  update = { ...update, root: nativePath(update.root) };
  const { root, threadId, from, to } = update;
  const run = checkedGit(ctx, root, signal);
  // A death during checkout leaves a scratch file, never half a file in the folder.
  const scratchPath = (await run(["rev-parse", "--git-path", "tokamaq-update-" + key(threadId, String(update.startedAt))])).join("\n");
  if (!scratchPath) throw new Error("Git did not return an update scratch path.");
  const staging = resolveGitPath(root, scratchPath);
  await discardStaging(staging);
  const differs: Difference[] = [];
  let setAside: UpdatePlan["setAside"];
  try {
    const changed = await entries(run, update);
    const byPath = new Map(changed.map((entry) => [entry.path, entry]));
    const plan = update.plan ?? await buildPlan(ctx, run, update, signal, staging, changed);
    const newParents = new Set(plan.paths.flatMap(({ path, final }) => final ? ancestors(path) : []));
    if (!update.plan) await recordUpdate(ctx, { ...update, plan });
    setAside = plan.setAside;
    if (setAside) {
      const recorded = await ctx.runMutation(api["set-asides"].record, { threadId, ...setAside });
      if (isFailure(recorded)) {
        if (recorded.kind === "NoThread") await deleteSetAsideRefs(run, threadId);
        throw new Error("Couldn't record the set-aside hand edit.");
      }
    }

    // The folder might have changed since the plan was built or during a restart.
    const { current, blockers } = await currentFiles(run, root,
      plan.paths.map(({ path }) => byPath.get(path) ?? { path }), join(staging, "check"));
    const byPlan = new Map(plan.paths.map((file) => [file.path, file]));
    const replacing = new Set(plan.paths.filter(({ final, expected }) => final && same(expected, directory))
      .map(({ path }) => path));
    const deletes: PlannedPath[] = [];
    const writes: PlannedPath[] = [];
    const handled = new Set<string>();
    const indexPaths = new Set<string>();
    const mergedIndex = new Map<string, File>();
    const handledPath = ({ path, decision }: PlannedPath) => {
      handled.add(path);
      // Neither an unchanged sibling nor a set-aside rewrites a staged entry.
      if (!byPath.has(path) || decision === "setAside") return;
      if (decision === "merge") {
        mergedIndex.set(path, byPath.get(path)!.next!);
      } else {
        indexPaths.add(path);
      }
    };
    for (const file of plan.paths) {
      const { path, decision, expected, final } = file;
      const now = current.get(path);
      const blocker = blockers.get(path);
      if (decision === "blocked") throw new Error("A local path blocks the shared version.");
      if (blocker) {
        const parent = byPlan.get(blocker);
        const atParent = current.get(blocker);
        // A planned file removal unblocks its children; after a replacement
        // file arrives, its removed children are already absent on replay.
        const removing = parent && !parent.final && parent.decision !== "keep" && same(atParent, parent.expected);
        const replaced = parent?.final && !final && (same(atParent, parent.final) ||
          (parent.decision !== "keep" && same(atParent, parent.expected)));
        if (!removing && !replaced) throw new Error("A local path blocks the shared version.");
      }
      if (same(now, final) || (!final && same(now, directory) &&
        (newParents.has(path) || ancestors(path).some((part) => replacing.has(part))))) {
        if (decision !== "keep" || replay) handledPath(file);
      } else if ((same(now, expected) || (!now && replacing.has(path))) && decision !== "keep") {
        (final ? writes : deletes).push(file);
      } else {
        if (same(now, directory) || replacing.has(path))
          throw new Error("A local path blocks the shared version.");
        differs.push(differsAt(path));
      }
    }
    if (writes.length) {
      const env = { GIT_INDEX_FILE: join(staging, "index") };
      await mkdir(join(staging, "files"), { recursive: true, mode: 0o700 });
      await run(["read-tree", to.commit], { env });
      const merged = writes.filter(({ decision }) => decision === "merge");
      if (merged.length) await run(["update-index", "-z", "--index-info"], {
        env, input: merged.map(({ path, final }) => `${final!.mode} ${final!.blob}\t${path}\0`).join(""),
      });
      await run(["checkout-index", "-f", "-z", "--stdin", "--prefix=" + gitPath(join(staging, "files")) + "/"], {
        env, input: writes.map(({ path }) => path + "\0").join(""),
      });
    }
    let applied = false;
    const noteApplied = async (file: PlannedPath) => {
      handledPath(file);
      if (applied) return;
      applied = true;
      await pauseCatchUp(ctx, root, "update", signal);
    };
    for (const entry of deletes) {
      if (signal.aborted) throw new Error("Code update cancelled.");
      const path = join(root, entry.path);
      const parents = parentsWithin(root, path);
      await unlink(path);
      for (const parent of parents) if (!await removeEmpty(parent)) break;
      await noteApplied(entry);
    }
    for (const entry of writes) {
      if (signal.aborted) throw new Error("Code update cancelled.");
      const path = join(root, entry.path);
      if (!await ensureParents(root, entry.path) || !await removeEmptyIfDirectory(path)) {
        throw new Error("A local path blocks the shared version.");
      }
      await rename(join(staging, "files", entry.path), path);
      await noteApplied(entry);
    }
    const previous = (await git(ctx, root, ["rev-parse", "--verify", "--quiet", "HEAD"], signal)).out[0];
    const head = await moveHead(ctx, run, update, signal);
    if (previous && head && previous !== head) await followHead(run, previous, head, handled, from.commit.length);
    await resetIndex(run, indexPaths, mergedIndex, from.commit.length, head);
  } finally {
    await discardStaging(staging);
  }
  await recordPosition(ctx, { threadId, root, version: to.version, commit: to.commit });
  await dropUpdate(ctx, threadId);
  return { differs, setAside };
}

async function removeEmptyIfDirectory(path: string) {
  if (!(await statPath(path))?.isDirectory()) return true;
  for (const name of await readdir(path)) {
    if (name.toLowerCase() === ".git") return false;
    const child = join(path, name);
    if (!(await statPath(child))?.isDirectory() || !await removeEmptyIfDirectory(child)) return false;
  }
  return removeEmpty(path);
}
