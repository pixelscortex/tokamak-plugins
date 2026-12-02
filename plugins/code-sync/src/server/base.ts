/// <reference types="node" />
import { action, fail, v } from "@tokamaq/sdk";
import { folderPath } from "../local/git";
import { isFullLocalPath } from "../local/paths";
import { api as chat } from "plugin:chat/server";
import { recordBase } from "../local/base";
import { api } from "./_generated/api";

/**
 * Records the thread's base from the creator's folder on this device. Chat
 * keeps its folder action to itself, so the folder is read from the thread
 * row: a chosen folder is stored as an absolute path, and an own folder has
 * its path once the creator's Runner has made it.
 */
export const record = action({
  on: "caller",
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    const creator = await ctx.runQuery(chat.threadCreator, { threadId });
    if (creator?.id !== ctx.auth.user.id)
      return fail("NotCreator", { message: "Only the person who started the thread can record its base." });
    const base = await ctx.runQuery(api.bases.get, { threadId });
    if (base?.kind === "remote") return base;
    const path = await ctx.runQuery(chat.deviceFolder, { threadId });
    const folder = path && folderPath(path);
    if (!folder || !isFullLocalPath(folder))
      return fail("NotAFolder", { message: "This thread has no project folder on this device." });
    return recordBase(ctx, threadId, folder);
  },
});
