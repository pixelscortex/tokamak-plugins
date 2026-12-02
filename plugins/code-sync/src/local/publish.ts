/// <reference types="node" />
import { join } from "./paths";
import { isFailure, type ArgsOf, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename } from "node:path";
import { api as code } from "plugin:code/server";
import { api as chat } from "plugin:chat/server";
import { refKey } from "../pack";
import { api } from "../server/_generated/api";
import { git, isAncestor } from "./git";
import { dropPending, dropPosition, listPending, readPending, readPosition, recordPosition, type Pending } from "./journal";
import { dropPack } from "./transport";
import { checkedGit, versionTree } from "./version-tree";

export const NOT_PUBLISHED = "Couldn't share this turn's code.";

class PublishNotice extends Error {}

export function publishNotice(cause: unknown) {
  return cause instanceof PublishNotice ? cause : new Error(NOT_PUBLISHED);
}

export function versionRefs(threadId: string) {
  return `refs/tokamaq/threads/${refKey(threadId)}/versions`;
}

export async function deleteVersionRefs(ctx: CallerActionContext, root: string, threadId: string) {
  const run = checkedGit(ctx, root, ctx.signal);
  const prefix = versionRefs(threadId) + "/";
  const refs = (await run(["for-each-ref", "--format=%(refname)", prefix])).filter(
    (ref) => ref.startsWith(prefix) && /^(?:[0-9]+|turn-[A-Za-z0-9_-]+)(?:-head)?$/.test(ref.slice(prefix.length)),
  );
  if (refs.length) await run(["update-ref", "--no-deref", "--stdin"], {
    input: refs.map((ref) => `delete ${ref}\n`).join(""),
  });
}

export function turnVersionRef({ threadId, turnId }: Pick<Pending, "threadId" | "turnId">) {
  return `${versionRefs(threadId)}/turn-${refKey(turnId)}`;
}

type Published = { number: number; commit: string; userId: string; deviceId: string };

async function finishLocal(ctx: CallerActionContext, pending: Pending, root: string, version: Published) {
  const { threadId } = pending;
  if (version.userId === ctx.auth.user.id && version.deviceId === ctx.auth.device.id) {
    const run = checkedGit(ctx, root, ctx.signal);
    await run(["update-ref", "--no-deref", "--stdin"], {
      input: `update ${versionRefs(threadId)}/${version.number} ${version.commit}\ndelete ${turnVersionRef(pending)}\n`,
    });
    await recordPosition(ctx, { threadId, root, version: version.number, commit: version.commit });
    // If the delete hook listed refs before we wrote ours, clean them here.
    if (!await ctx.runQuery(chat.getThread, { threadId })) {
      await deleteVersionRefs(ctx, root, threadId);
      await dropPosition(ctx, threadId);
    }
  }
  await dropPending(ctx, pending);
}

async function discardPending(ctx: CallerActionContext, pending: Pending) {
  const { threadId, turnId } = pending;
  await dropPack(ctx, { threadId, turnId });
  await dropPending(ctx, pending);
}

export async function publishPack(ctx: CallerActionContext, input: ArgsOf<typeof api.versions.publish>) {
  const result = await ctx.runMutation(api.versions.publish, input);
  // A failed mutation rolls back its writes. After a refusal, drop the file
  // separately. A rejected call might have committed, so leave it for recovery.
  if (isFailure(result)) {
    const { threadId, turnId, fileId } = input;
    await dropPack(ctx, { threadId, turnId }, fileId);
  }
  return result;
}

async function publish(ctx: CallerActionContext, pending: Pending, signal: CallerActionContext["signal"]) {
  const { threadId, turnId, folder, startVersion } = pending;
  const base = await ctx.runQuery(api.bases.get, { threadId });
  if (base?.kind !== "remote") {
    await dropPending(ctx, pending);
    return;
  }
  if (signal.aborted) return;
  const saved = await ctx.runAction(code.afterSnapshot, { threadId, turnId, folder });
  if (isFailure(saved)) throw new Error(NOT_PUBLISHED);
  if (!saved) {
    await dropPending(ctx, pending);
    return;
  }
  const { root, after, omitted } = saved;
  const previous = await ctx.runQuery(api.versions.forTurn, { threadId, turnId });
  if (previous) {
    await finishLocal(ctx, pending, root, previous);
    return;
  }
  const newest = await ctx.runQuery(api.versions.newest, { threadId });
  if ((newest?.number ?? 0) !== startVersion) {
    await discardPending(ctx, pending);
    throw new PublishNotice("A newer code version was shared. Your edits are still on this device.");
  }
  const parent = newest?.commit ?? base.commit;
  if (!parent || (await git(ctx, root, ["cat-file", "-e", `${parent}^{commit}`], signal)).code !== 0)
    throw new PublishNotice("This folder is missing the previous code version. Catch up before sharing code.");

  const run = checkedGit(ctx, root, signal);
  const dir = await mkdtemp(join(tmpdir(), "tokamaq-version-"));
  const index = join(dir, "index");
  const bundle = join(dir, "version.bundle");
  const tempRef = turnVersionRef(pending);
  const tempHeadRef = tempRef + "-head";
  let bundledHead: string | undefined;
  let commit: string | undefined;
  let tempRefWritten = false;
  try {
    const { tree, skipped } = await versionTree(ctx, run, root, index, parent, after, omitted);
    const [[stamp], [branch], [head]] = await Promise.all([
      run(["show", "-s", "--format=%ct", after]),
      run(["branch", "--show-current"]),
      run(["rev-parse", "--verify", "HEAD"]),
    ]);
    const date = `@${stamp} +0000`;
    [commit] = await run(["commit-tree", tree, "-p", parent, "--no-gpg-sign", "-m", "Tokamaq code version"], {
      env: {
        GIT_AUTHOR_NAME: "Tokamaq", GIT_AUTHOR_EMAIL: "snapshots@tokamaq.invalid", GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: "Tokamaq", GIT_COMMITTER_EMAIL: "snapshots@tokamaq.invalid", GIT_COMMITTER_DATE: date,
      },
    });
    await run(["update-ref", "--no-deref", tempRef, commit!]);
    tempRefWritten = true;
    const previousHead = newest?.head ?? base.commit;
    const carriesHead = head &&
      !await isAncestor(ctx, root, head, parent, signal) &&
      !await isAncestor(ctx, root, head, previousHead, signal);
    if (carriesHead) {
      await run(["update-ref", "--no-deref", tempHeadRef, head]);
      bundledHead = head;
    }
    await run(["bundle", "create", bundle, tempRef, `^${parent}`,
      ...(bundledHead ? [tempHeadRef, `^${previousHead}`] : []),
    ]);
    if (signal.aborted) return;
    const file = await ctx.runAction(api.packs.send, { threadId, turnId, scratch: basename(dir) });
    if (isFailure(file)) throw new Error(NOT_PUBLISHED);
    const fileId = file.id;
    if (signal.aborted) return;
    const result = await publishPack(ctx, {
      threadId, turnId, parent: startVersion, commit: commit!, snapshot: after, fileId,
      ...(branch ? { branch } : {}), ...(head ? { head } : {}), skipped,
    });
    if (isFailure(result)) {
      if (result.kind === "NotNewest" || result.kind === "NoThread") await dropPending(ctx, pending);
      throw new PublishNotice(result.data.message);
    }
    await finishLocal(ctx, pending, root, result);
    tempRefWritten = false;
  } finally {
    if (tempRefWritten && commit) await git(ctx, root, ["update-ref", "--no-deref", "-d", tempRef, commit]).catch(() => {});
    if (bundledHead) await git(ctx, root, ["update-ref", "--no-deref", "-d", tempHeadRef, bundledHead]).catch(() => {});
    for (const path of [bundle, bundle + ".lock", index, index + ".lock"])
      await unlink(path).catch(() => {});
    await rmdir(dir).catch(() => {});
  }
}

function localThread(ctx: CallerActionContext, threadId: string) {
  return JSON.stringify([ctx.auth.user.id, ctx.auth.device.id, threadId]);
}

const publishing = new Map<string, Promise<void>>();

function publishOnce(ctx: CallerActionContext, pending: Pending, signal: CallerActionContext["signal"]) {
  const key = JSON.stringify([localThread(ctx, pending.threadId), pending.turnId]);
  const current = publishing.get(key);
  if (current) return current;
  const operation = publish(ctx, pending, signal).finally(() => publishing.delete(key));
  publishing.set(key, operation);
  return operation;
}

type Signal = CallerActionContext["signal"];

export async function publishAfter(ctx: CallerActionContext, turn: Omit<Pending, "startVersion"> & { signal: Signal }) {
  const { threadId, turnId, folder, signal } = turn;
  const pending = await readPending(ctx, threadId, turnId);
  const startVersion = pending?.startVersion ?? (await readPosition(ctx, threadId))?.version ??
    (await ctx.runQuery(api.copies.mine, { threadId }))?.version ?? 0;
  await publishOnce(ctx, { threadId, turnId, folder, startVersion }, signal);
}

export async function recoverPending(ctx: CallerActionContext, threadId: Id<"threads">, beforeSignal?: Signal) {
  const entries = await listPending(ctx, threadId);
  if (!entries.length) return;
  // AI opens a streaming reply before calling before hooks and closes it
  // when the turn ends. Manual recovery must not capture a running turn.
  // A new turn's before hook already owns the thread and has no journal yet.
  if (!beforeSignal && (await ctx.runQuery(chat.listMessages, { threadId })).some(
    (message) => message.role === "assistant" && message.status === "streaming",
  )) return;

  const signal = beforeSignal ?? ctx.signal;
  for (const pending of entries) {
    if (signal.aborted) return;
    const { turnId, startVersion } = pending;
    const row = await ctx.runQuery(api.versions.forTurn, { threadId, turnId });
    if (!row && ((await ctx.runQuery(api.versions.newest, { threadId }))?.number ?? 0) !== startVersion)
      await discardPending(ctx, pending);
    // If the server accepted a lost reply, finish writing this device's ref and position.
    else await publishOnce(ctx, pending, signal);
  }
}
