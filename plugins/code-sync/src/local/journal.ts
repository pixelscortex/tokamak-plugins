/// <reference types="node" />
import type { CallerActionContext, Id } from "@tokamaq/sdk";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { join, samePath } from "./paths";
import type { Decision, Reason, Side } from "./merge-rule";

export type Pending = { threadId: Id<"threads">; turnId: string; folder: string; startVersion: number };
export type Position = { threadId: Id<"threads">; root: string; version: number; commit: string };

export type Version = Pick<Position, "version" | "commit">;
export type SetAside = { number: number; ref: string; commit: string; paths: { path: string; reason: Reason }[] };
export type PlannedPath = {
  path: string;
  decision: Exclude<Decision, { kind: "needsMerge" }>["kind"] | "blocked";
  /** The original and expected final entries. Undefined means absent. */
  expected?: Side;
  final?: Side;
};
export type UpdatePlan = { paths: PlannedPath[]; setAside?: SetAside };

export type Update = Pick<Position, "threadId" | "root"> & {
  from: Version;
  to: Version & { head?: string; branch?: string };
  startedAt: number;
  plan?: UpdatePlan;
};

export function key(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function directory(ctx: CallerActionContext) {
  const data = process.env.TOKAMAQ_APP_DATA_DIR;
  return data && isAbsolute(data) ? join(data, "code-sync", key(ctx.auth.user.id, ctx.auth.device.id)) : undefined;
}

function pendingName(threadId: string, turnId: string) {
  return key(threadId, turnId) + ".json";
}

function pendingPath(ctx: CallerActionContext, threadId: string, turnId: string) {
  const dir = directory(ctx);
  return dir && join(dir, "pending", pendingName(threadId, turnId));
}

function positionPath(ctx: CallerActionContext, threadId: string) {
  const dir = directory(ctx);
  return dir && join(dir, "positions", key(threadId) + ".json");
}

async function read<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
  }
}

async function write(path: string, data: Pending | Position | Update | string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + "." + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

async function remove(path: string) {
  await unlink(path).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== "ENOENT") throw cause;
  });
}

function destinationPath(ctx: CallerActionContext, threadId: string) {
  const dir = directory(ctx);
  return dir && join(dir, "destinations", key(threadId) + ".json");
}

export async function destination(ctx: CallerActionContext, threadId: string) {
  const path = destinationPath(ctx, threadId);
  return path ? await read<string>(path) ?? null : null;
}

export async function pinDestination(ctx: CallerActionContext, threadId: string, parent: string) {
  const path = destinationPath(ctx, threadId);
  if (!path) throw new Error("This device has no app data folder.");
  await write(path, parent);
}

export async function dropDestination(ctx: CallerActionContext, threadId: string) {
  const path = destinationPath(ctx, threadId);
  if (path) await remove(path);
}

export async function recordPending(ctx: CallerActionContext, pending: Pending) {
  const file = pendingPath(ctx, pending.threadId, pending.turnId);
  if (file) await write(file, pending);
}

export async function readPending(ctx: CallerActionContext, threadId: string, turnId: string) {
  const file = pendingPath(ctx, threadId, turnId);
  return file ? read<Pending>(file) : undefined;
}

export async function listPending(ctx: CallerActionContext, threadId: string) {
  const dir = directory(ctx);
  if (!dir) return [];
  const folder = join(dir, "pending");
  const names = await readdir(folder).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return [];
    throw cause;
  });
  const entries: Pending[] = [];
  for (const name of names.filter((name) => /^[a-f0-9]{64}\.json$/.test(name))) {
    const value = await read<Pending>(join(folder, name)).catch(() => undefined);
    if (value?.threadId === threadId && pendingName(value.threadId, value.turnId) === name)
      entries.push(value);
  }
  return entries.sort((a, b) => a.startVersion - b.startVersion);
}

export async function dropPending(ctx: CallerActionContext, { threadId, turnId }: Pick<Pending, "threadId" | "turnId">) {
  const file = pendingPath(ctx, threadId, turnId);
  if (file) await remove(file);
}

export async function readPosition(ctx: CallerActionContext, threadId: string) {
  const file = positionPath(ctx, threadId);
  return file ? read<Position>(file) : undefined;
}

export async function recordPosition(ctx: CallerActionContext, position: Position) {
  const file = positionPath(ctx, position.threadId);
  if (!file) return;
  const previous = await read<Position>(file);
  if (!previous || !samePath(previous.root, position.root) || previous.version <= position.version) await write(file, position);
}

export async function dropPosition(ctx: CallerActionContext, threadId: string) {
  const file = positionPath(ctx, threadId);
  if (file) await remove(file);
}

function updatePath(ctx: CallerActionContext, threadId: string) {
  const dir = directory(ctx);
  return dir && join(dir, "updates", key(threadId) + ".json");
}

export async function readUpdate(ctx: CallerActionContext, threadId: string) {
  const file = updatePath(ctx, threadId);
  return file ? read<Update>(file) : undefined;
}

export async function recordUpdate(ctx: CallerActionContext, update: Update) {
  const file = updatePath(ctx, update.threadId);
  if (!file) throw new Error("This device has no folder for the update journal.");
  await write(file, update);
}

export async function dropUpdate(ctx: CallerActionContext, threadId: string) {
  const file = updatePath(ctx, threadId);
  if (file) await remove(file);
}
