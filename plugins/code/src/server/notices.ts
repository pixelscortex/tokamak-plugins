import { action, v } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { repository, snapshotNotice } from "../local/git";

/** The names and warning are read from Git by a caller action on the Runner. */
export const forTurn = action({
  on: "caller",
  args: { threadId: v.id("threads"), turnId: v.string() },
  handler: async (ctx, { threadId, turnId }) => {
    const folder = await ctx.runQuery(chat.deviceFolder, { threadId });
    if (!folder) return null;
    const repo = await repository(ctx, folder);
    return repo ? snapshotNotice(ctx, { ...repo, threadId, turnId }) : null;
  },
});
