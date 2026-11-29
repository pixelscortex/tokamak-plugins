/// <reference types="node" />
import { action, fail, v } from "@tokamaq/sdk";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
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
    const thread = await ctx.runQuery(chat.getThread, { threadId });
    const folder = thread?.folder?.path && expand(thread.folder.path);
    if (!folder || !isAbsolute(folder))
      return fail("NotAFolder", { message: "This thread has no project folder on this device." });
    return recordBase(ctx, threadId, folder);
  },
});

function expand(path: string): string {
  const home = process.env.HOME ?? homedir();
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}
