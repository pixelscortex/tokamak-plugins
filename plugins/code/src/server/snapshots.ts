import { action, v } from "@tokamak/sdk";
import { api as chat } from "plugin:chat/server";
import { ensureAfter } from "../local/snapshots";

export const after = action({
  on: "caller",
  args: { threadId: v.id("threads"), turnId: v.string(), folder: v.string() },
  handler: async (ctx, turn) => {
    if (!await ctx.runQuery(chat.getThread, { threadId: turn.threadId })) return null;
    return ensureAfter(ctx, { ...turn, signal: ctx.signal });
  },
});
