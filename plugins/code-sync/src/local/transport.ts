/// <reference types="node" />
import { isFailure, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { join } from "node:path";
import { PACK_FIELD, packName, packPath } from "../pack";
import { api } from "../server/_generated/api";
import { directory, key } from "./journal";

export interface StoredFile {
  id: string;
  sha256: string;
  size: number;
}

type Turn = { threadId: Id<"threads">; turnId: string };
export type TransferSignal = Pick<AbortSignal, "aborted">;

export interface Transport {
  /** Sends a file from disk and returns its id, SHA-256 in hex and size. */
  uploadFile(path: string, turn: Turn, signal: TransferSignal): Promise<StoredFile>;
  /** Downloads and verifies the bytes before making the file available at path. */
  downloadTo(
    version: Turn & { fileId: string; sha256: string }, path: string,
    signal: TransferSignal, afterStart?: () => Promise<void>,
  ): Promise<void>;
}

export function downloadPath(ctx: CallerActionContext, threadId: string, number: number) {
  const data = directory(ctx);
  return data && join(data, "downloads", key(threadId) + "-" + number + ".bundle");
}

function check(signal: TransferSignal) {
  if (signal.aborted) throw new Error("Code transfer cancelled.");
}

export async function dropPack(ctx: CallerActionContext, turn: Turn, fileId?: string) {
  const result = await ctx.runMutation(api.versions.dropPack, { ...turn, ...(fileId === undefined ? {} : { fileId }) });
  if (isFailure(result)) throw new Error(result.data.message);
}

export function transport(ctx: CallerActionContext): Transport {
  return {
    async uploadFile(localPath, turn, signal) {
      check(signal);
      const path = packPath(turn);
      const existing = await ctx.storage.byPath(path);
      check(signal);
      if (existing) await dropPack(ctx, turn, existing.id);
      check(signal);
      const id = await ctx.storage.uploadFile(localPath, PACK_FIELD, { path, name: packName(turn.turnId) });
      // The transfer itself cannot be cancelled. A retry or thread deletion removes
      // an unpublished file if the turn was cancelled while the upload was running.
      check(signal);
      const file = await ctx.storage.get(id);
      check(signal);
      if (!file) throw new Error("The uploaded code bundle is missing.");
      return { id, sha256: file.sha256, size: file.size };
    },
    async downloadTo(version, path, signal, afterStart) {
      check(signal);
      const file = await ctx.storage.get(version.fileId);
      if (!file) throw new Error("The shared code bundle is missing.");
      if (file.sha256 !== version.sha256)
        throw new Error("The downloaded code bundle did not match its checksum.");
      if (file.field !== PACK_FIELD || file.path !== packPath(version))
        throw new Error("The shared code bundle does not belong to this turn.");
      // Pause before invoking the SDK; Tokamaq's storage tests interrupt an active transfer.
      await afterStart?.();
      check(signal);
      await ctx.storage.downloadTo(file.id, path);
      check(signal);
    },
  };
}
