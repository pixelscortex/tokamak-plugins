import { destination as readDestination } from "../local/journal";
import { action, fail, v } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { getCopy, pinFolder } from "../local/copies";
import { findBase, findCopy, mutation, query } from "./_functions";

// This runs on the server, but the path belongs to the caller's device.
const absolutePath = /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/;

function isCreator() {
  return fail("IsCreator", { message: "You started this thread, so your project folder is already your copy." });
}

export const mine = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId })) return null;
    const row = await findCopy(ctx.db, { threadId, userId: ctx.auth.user.id, deviceId: ctx.auth.device.id });
    return row ? { path: row.path, version: row.version, adopted: row.adopted } : null;
  },
});

export const record = mutation({
  args: { threadId: v.id("threads"), path: v.string(), adopted: v.boolean() },
  handler: async (ctx, { threadId, path, adopted }) => {
    const thread = await ctx.runQuery(chat.getThread, { threadId });
    if ((await ctx.runQuery(chat.callerFolder, { threadId }))?.kind === "creator") return isCreator();
    if (!thread || (await findBase(ctx.db, threadId))?.state.kind !== "remote")
      return fail("NoBase", { message: "This thread has no Git remote recorded." });
    if (!absolutePath.test(path)) return fail("NotAFolder", { message: "The copy must have an absolute folder path." });

    const caller = { threadId, userId: ctx.auth.user.id, deviceId: ctx.auth.device.id };
    const row = await findCopy(ctx.db, caller);
    const copy = { path, version: 0, adopted };
    const now = Date.now();
    if (row) await ctx.db.patch(row._id, { ...copy, updatedAt: now });
    else await ctx.db.insert("copies", { ...caller, ...copy, createdAt: now, updatedAt: now });
    return copy;
  },
});

export const reached = mutation({
  args: { threadId: v.id("threads"), version: v.number() },
  handler: async (ctx, { threadId, version }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId })) return null;
    const row = await findCopy(ctx.db, { threadId, userId: ctx.auth.user.id, deviceId: ctx.auth.device.id });
    if (!row || !Number.isSafeInteger(version) || version <= row.version) return null;
    const head = await ctx.db.query("heads").withIndex("by_thread", (q) => q.eq("threadId", threadId)).first();
    if (head && version <= head.number) await ctx.db.patch(row._id, { version, updatedAt: Date.now() });
    return null;
  },
});

/** The choice stays on this device. It does not grant folder access until a clone succeeds. */
export const destination = action({
  on: "caller",
  args: { threadId: v.id("threads"), parent: v.optional(v.string()) },
  handler: async (ctx, { threadId, parent }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId }))
      return fail("NoThread", { message: "This thread is no longer available." });
    if ((await ctx.runQuery(chat.callerFolder, { threadId }))?.kind === "creator") return isCreator();
    if (parent === undefined) return readDestination(ctx, threadId);
    return pinFolder(ctx, threadId, parent);
  },
});

export const get = action({
  on: "caller",
  args: { threadId: v.id("threads"), path: v.optional(v.string()) },
  handler: async (ctx, { threadId, path }) => {
    if ((await ctx.runQuery(chat.callerFolder, { threadId }))?.kind === "creator") return isCreator();
    return getCopy(ctx, threadId, path);
  },
});
