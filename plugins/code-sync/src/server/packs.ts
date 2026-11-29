/// <reference types="node" />
import { action, v } from "@tokamaq/sdk";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { api as chat } from "plugin:chat/server";
import { downloadPath, dropPack, transport } from "../local/transport";
import { api } from "./_generated/api";
import { isSender } from "./_functions";

// Caller actions get a code-sync storage scope even when an AI or Code hook
// asks for the transfer. Derive the local paths rather than accepting them.
const turn = { threadId: v.id("threads"), turnId: v.string() };

export const send = action({
  on: "caller",
  args: { ...turn, scratch: v.string() },
  handler: async (ctx, { scratch, ...turn }) => {
    if (!/^tokamaq-version-[A-Za-z0-9]+$/.test(scratch))
      throw new Error("Invalid code bundle scratch folder.");
    if (!await ctx.runQuery(chat.getThread, { threadId: turn.threadId }) || !await isSender(ctx, turn))
      throw new Error("Only the device that sent this turn can share its code.");
    const file = await transport(ctx).uploadFile(join(tmpdir(), scratch, "version.bundle"), turn, ctx.signal);
    // Thread deletion may have swept the prefix before this transfer finished.
    if (!await ctx.runQuery(chat.getThread, { threadId: turn.threadId })) await dropPack(ctx, turn, file.id);
    return file;
  },
});

export const receive = action({
  on: "caller",
  args: turn,
  handler: async (ctx, turn) => {
    const version = await ctx.runQuery(api.versions.forTurn, turn);
    if (!version) throw new Error("The shared code version is missing.");
    const path = downloadPath(ctx, turn.threadId, version.number);
    if (!path) throw new Error("This device has no folder for code downloads.");
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await transport(ctx).downloadTo({ ...version, ...turn }, path, ctx.signal);
    return null;
  },
});
