/// <reference types="node" />
import type { CallerActionContext } from "@tokamak/sdk";
import { lstat, mkdir, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { git, isAncestor } from "./git";
import { dropUpdate, key, recordPosition, type Update } from "./journal";
import { pauseCatchUp } from "./test-pause";
import { checkedGit, type RunGit } from "./version-tree";

type File = { mode: string; blob: string };
type Entry = { path: string; old?: File; next?: File };
export type Difference = { path: string; reason: string };
type Signal = CallerActionContext["signal"];
const directory = { mode: "040000", blob: "" };
const inaccessible = { mode: "blocked", blob: "" };

function handEdit(entry: Entry): Difference {
  return { path: entry.path, reason: "The local file differs from the shared version." };
}

function same(a: File | undefined, b: File | undefined) {
  return a?.mode === b?.mode && a?.blob === b?.blob;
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
  const regular: { path: string; mode: string }[] = [];
  const links: string[] = [];
  const parents = new Map<string, boolean>([[root, true]]);
  async function reachable(folder: string): Promise<boolean> {
    const known = parents.get(folder);
    if (known !== undefined) return known;
    // Do not follow a symlink (or a file) in the middle of a shared path.
    const ok = await reachable(dirname(folder)) && (await statPath(folder))?.isDirectory() === true;
    parents.set(folder, ok);
    return ok;
  }
  for (const { path } of paths) {
    const full = join(root, path);
    if (!await reachable(dirname(full))) continue;
    const stat = await statPath(full);
    if (stat?.isFile()) {
      regular.push({ path, mode: stat.mode & 0o100 ? "100755" : "100644" });
    } else if (stat?.isSymbolicLink()) {
      links.push(path);
    } else if (stat?.isDirectory()) {
      current.set(path, directory);
    } else if (stat) {
      current.set(path, inaccessible);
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
  return current;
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

async function resetIndex(run: RunGit, paths: Set<string>, hashSize: number, head?: string) {
  if (!paths.size) return;
  const atHead = head ? (await run(["ls-tree", "-r", head])).flatMap((line) => {
    const tab = line.indexOf("\t");
    const path = gitPathBytes(line.slice(tab + 1)).toString();
    if (!paths.has(path)) return [];
    const [mode, , blob] = line.slice(0, tab).split(" ");
    return [{ path, entry: mode + " " + blob + "\t" + path + "\0" }];
  }) : [];
  let restore = atHead;
  if (atHead.length) {
    // Git can evict index entries on a file/directory collision. A staged
    // path might have no worktree bytes, but it still has to stay staged.
    const outside = new Set((await run(["ls-files", "--stage"])).map((line) =>
      gitPathBytes(line.slice(line.indexOf("\t") + 1)).toString(),
    ).filter((path) => !paths.has(path)));
    const outsideParents = new Set(Array.from(outside).flatMap(ancestors));
    restore = atHead.filter(({ path }) => !outsideParents.has(path) && !ancestors(path).some((part) => outside.has(part)));
  }
  await run(["update-index", "-z", "--index-info"], {
    input: Array.from(paths, (path) => "0 " + "0".repeat(hashSize) + "\t" + path + "\0").join("") +
      restore.map(({ entry }) => entry).join(""),
  });
}

export async function applyUpdate(ctx: CallerActionContext, update: Update, signal: Signal, replay: boolean) {
  const { root, threadId, from, to } = update;
  const run = checkedGit(ctx, root, signal);
  // Stage filtered bytes in Git's metadata, then rename each path into place.
  // A death during checkout leaves a scratch file, never half a file in the folder.
  // The journal derives the scratch name again on restart.
  const [gitPath] = await run(["rev-parse", "--git-path", "tokamak-update-" + key(threadId, String(update.startedAt))]);
  if (!gitPath) throw new Error("Git did not return an update scratch path.");
  const staging = resolve(root, gitPath);
  await discardStaging(staging);
  const differs: Difference[] = [];
  try {
    const changed = await entries(run, update);
    const current = await currentFiles(run, root, changed, staging);
    const deletes: Entry[] = [];
    const writes: Entry[] = [];
    const indexPaths = new Set<string>();
    const oldParents = new Set(changed.flatMap(({ path, old }) => old ? ancestors(path) : []));
    const newParents = new Set(changed.flatMap(({ path, next }) => next ? ancestors(path) : []));
    for (const entry of changed) {
      const file = current.get(entry.path);
      if (same(file, entry.next) || (file === directory && !entry.next && newParents.has(entry.path))) {
        // A crash can leave the new bytes in place before the index was updated.
        if (replay) indexPaths.add(entry.path);
      } else if (same(file, entry.old) || (file === directory && !entry.old && oldParents.has(entry.path))) {
        (entry.next ? writes : deletes).push(entry);
      } else {
        differs.push(handEdit(entry));
      }
    }
    if (writes.length) {
      const env = { GIT_INDEX_FILE: join(staging, "index") };
      await mkdir(join(staging, "files"), { recursive: true, mode: 0o700 });
      await run(["read-tree", to.commit], { env });
      await run(["checkout-index", "-f", "-z", "--stdin", "--prefix=" + join(staging, "files") + sep], {
        env, input: writes.map(({ path }) => path + "\0").join(""),
      });
    }
    let applied = false;
    const noteApplied = async (path: string) => {
      indexPaths.add(path);
      if (applied) return;
      applied = true;
      await pauseCatchUp(ctx, root, "update", signal);
    };
    for (const entry of deletes) {
      if (signal.aborted) throw new Error("Code update cancelled.");
      const path = join(root, entry.path);
      await unlink(path);
      for (let parent = dirname(path); parent !== root && await removeEmpty(parent); parent = dirname(parent)) {
        // Parent removed; try the next one up.
      }
      await noteApplied(entry.path);
    }
    for (const entry of writes) {
      if (signal.aborted) throw new Error("Code update cancelled.");
      const path = join(root, entry.path);
      if (!await ensureParents(root, entry.path) || !await removeEmptyIfDirectory(path)) {
        differs.push(handEdit(entry));
        continue;
      }
      await rename(join(staging, "files", entry.path), path);
      await noteApplied(entry.path);
    }
    const previous = (await git(ctx, root, ["rev-parse", "--verify", "--quiet", "HEAD"], signal)).out[0];
    const head = await moveHead(ctx, run, update, signal);
    if (previous && head && previous !== head) await followHead(run, previous, head, indexPaths, from.commit.length);
    await resetIndex(run, indexPaths, from.commit.length, head);
  } finally {
    await discardStaging(staging);
  }
  await recordPosition(ctx, { threadId, root, version: to.version, commit: to.commit });
  await dropUpdate(ctx, threadId);
  return differs;
}

async function removeEmptyIfDirectory(path: string) {
  return !(await statPath(path))?.isDirectory() || removeEmpty(path);
}
