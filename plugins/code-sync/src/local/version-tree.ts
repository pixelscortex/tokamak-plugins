/// <reference types="node" />
import type { CallerActionContext } from "@tokamak/sdk";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { git } from "./git";

export type RunGit = (args: string[], options?: Parameters<typeof git>[4]) => Promise<string[]>;

export function checkedGit(ctx: CallerActionContext, root: string, signal: CallerActionContext["signal"]): RunGit {
  return async (args, options) => {
    const result = await git(ctx, root, args, signal, options);
    if (result.code !== 0) throw new Error("Git could not build the code version.");
    return result.out;
  };
}

// Code's own snapshot applies this same limit to new worktree files.
const MAX_FILE_BYTES = 100_000_000;
async function maxFileBytes(ctx: CallerActionContext): Promise<number> {
  const override = await ctx.env("TOKAMAK_SYNC_MAX_FILE_BYTES").catch(() => null) ?? "";
  const bytes = Number(override);
  return /^[0-9]+$/.test(override) && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : MAX_FILE_BYTES;
}

const escapes: Record<string, string> = {
  a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", '"': '"',
};
function displayPath(path: string) {
  if (!path.startsWith('"')) return path;
  return Buffer.from(path.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, escape: string) =>
    escape.length === 3 ? String.fromCharCode(parseInt(escape, 8)) : escapes[escape]!,
  ), "latin1").toString();
}

function entry(line: string) {
  const tab = line.indexOf("\t");
  const [mode, , id, size] = line.slice(0, tab).split(/ +/);
  return { path: line.slice(tab + 1), mode: mode!, id: id!, size: Number(size) };
}

/** Filter the saved tree through a temporary index. Git quotes its paths for reuse on stdin. */
export async function versionTree(
  ctx: CallerActionContext, run: RunGit, root: string, index: string, parent: string, snapshot: string, omitted: string[],
) {
  const env = { GIT_INDEX_FILE: index };
  await run(["read-tree", snapshot], { env });
  const [candidate, previous] = await Promise.all([
    run(["ls-tree", "-r", "-l", snapshot]),
    run(["ls-tree", "-r", parent]),
  ]);
  const old = new Map(previous.map(entry).map((file) => [file.path, file]));
  const omittedNames = new Set(omitted);
  // A file added in an earlier version may still be untracked by the user's
  // HEAD. Code omits it when it grows too large; retain the last shared blob.
  const omittedPrior = previous.map(entry).filter((file) => omittedNames.has(displayPath(file.path)));
  const additions = (files: ReturnType<typeof entry>[]) =>
    files.map(({ mode, id, path }) => `${mode} ${id}\t${path}\n`).join("");
  if (omittedPrior.length) await run(["update-index", "--index-info"], { env, input: additions(omittedPrior) });
  const ignored = await run(["ls-files", "--cached", "--ignored", "--exclude-per-directory=.tcsignore"], { env });
  const ignoredPaths = new Set(ignored.filter((path) => !/(?:^|\/)\.tcsignore$/.test(displayPath(path))));
  const skip = new Map<string, number>();
  const remove = new Set(ignoredPaths);
  const restore: ReturnType<typeof entry>[] = [];
  const limit = await maxFileBytes(ctx);
  for (const file of candidate.map(entry)) {
    if (ignoredPaths.has(file.path)) continue;
    const prior = old.get(file.path);
    if (file.size > limit && file.id !== prior?.id) {
      skip.set(displayPath(file.path), file.size);
      remove.add(file.path);
      if (prior) restore.push(prior);
    }
  }
  for (const path of omitted) {
    const file = await lstat(join(root, path)).catch(() => undefined);
    if (file?.isFile()) skip.set(path, file.size);
  }
  const zero = "0".repeat(parent.length);
  const changes = [
    ...Array.from(remove, (path) => `0 ${zero}\t${path}\n`),
    additions(restore),
  ].join("");
  if (changes) await run(["update-index", "--index-info"], { env, input: changes });
  const [tree] = await run(["write-tree"], { env });
  return { tree: tree!, skipped: Array.from(skip, ([path, size]) => ({ path, size })) };
}
