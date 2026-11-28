/// <reference types="node" />
import type { CallerActionContext, Id } from "@tokamak/sdk";
import { resolve } from "node:path";
import { api } from "../server/_generated/api";
import type { BaseState } from "../server/schema";
import { git, gitError } from "./git";

/** A path Git interprets relative to the repository that configured the remote. */
export function relativeRemote(remote: string) {
  return !remote.includes(":");
}

export async function readBase(
  ctx: CallerActionContext, folder: string, signal = ctx.signal,
): Promise<BaseState> {
  const found = await git(ctx, folder, ["rev-parse", "--show-toplevel"], signal);
  if (found.code !== 0) {
    if (found.code === 127 || found.err.some((line) => /not a git repository|must be run in a work tree/.test(line)))
      return { kind: "noGit" };
    throw new Error(gitError(found, "Could not find the Git worktree."));
  }
  const root = found.out.join("\n");
  const run = (args: string[]) => git(ctx, root, args, signal);
  const [branches, remotes] = await Promise.all([run(["branch", "--show-current"]), run(["remote"])]);
  const branch = branches.out[0];
  if (remotes.code !== 0) throw new Error(gitError(remotes, "Could not list Git remotes."));
  const names = remotes.out;
  const upstream = branch && (await run(["for-each-ref", "--format=%(upstream:remotename)", `refs/heads/${branch}`])).out[0];
  const name = upstream && names.includes(upstream) ? upstream
    : names.includes("origin") ? "origin"
    : names.length === 1 ? names[0] : undefined;
  if (!name) return { kind: "noRemote" };
  const [url, head] = await Promise.all([
    run(["remote", "get-url", "--", name]),
    run(["rev-parse", "--verify", "HEAD"]),
  ]);
  const remote = url.out[0];
  if (url.code !== 0 || !remote) throw new Error(gitError(url, "Could not read the Git remote URL."));
  const commit = head.out[0];
  if (head.code !== 0 || !commit) throw new Error(gitError(head, "Could not read the current Git commit."));
  return { kind: "remote", remote: relativeRemote(remote) ? resolve(root, remote) : remote, commit, ...(branch ? { branch } : {}) };
}

export async function recordBase(
  ctx: CallerActionContext, threadId: Id<"threads">, folder: string, signal = ctx.signal,
) {
  const state = await readBase(ctx, folder, signal);
  if (signal.aborted) throw new Error("Base recording cancelled");
  return ctx.runMutation(api.bases.record, { threadId, state });
}
