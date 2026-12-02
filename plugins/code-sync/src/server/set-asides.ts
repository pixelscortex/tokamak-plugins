import { pathKey, readWorktree } from "../local/paths";
import { action, fail, provide, v, type AuthContext, type DatabaseReader, type ModelFromSchema } from "@tokamaq/sdk";
import { threadDeletedLocal, threadDeletedServer, type DeletedThread } from "plugin:chat/contracts";
import { api as chat } from "plugin:chat/server";
import { folderPath, git } from "../local/git";
import { listPending, readPosition, readUpdate } from "../local/journal";
import { deleteSetAsideRefs } from "../local/set-aside";
import { setAsideRefs } from "../refs";
import { checkedGit } from "../local/version-tree";
import { api } from "./_generated/api";
import { internalMutation, mutation, query } from "./_functions";
import type schema from "./schema";
import { setAsideFields } from "./schema";

const thread = { threadId: v.id("threads") };

const caller = (auth: AuthContext, threadId: string) => ({
  threadId, userId: auth.user.id, deviceId: auth.device.id,
});

function callerRows(
  db: DatabaseReader<ModelFromSchema<typeof schema>>, auth: AuthContext, threadId: string, number?: number,
) {
  return db.query("setAsides").withIndex("by_caller", (q) => {
    const owned = q.eq("threadId", threadId).eq("userId", auth.user.id).eq("deviceId", auth.device.id);
    return number === undefined ? owned : owned.eq("number", number);
  });
}

export const record = mutation({
  args: { ...thread, ...setAsideFields },
  handler: async (ctx, { threadId, ...input }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId }))
      return fail("NoThread", { message: "This thread is no longer available." });
    if (!Number.isSafeInteger(input.number) || input.number < 1 ||
      input.ref !== setAsideRefs(threadId) + input.number ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.commit))
      return fail("InvalidSetAside", { message: "The set-aside does not name a code version and commit." });
    const row = await callerRows(ctx.db, ctx.auth, threadId, input.number).first();
    if (!row) {
      await ctx.db.insert("setAsides", {
        ...caller(ctx.auth, threadId), ...input, noteDone: false, createdAt: Date.now(),
      });
    } else if (row.commit !== input.commit) {
      await ctx.db.replace(row._id, { ...caller(ctx.auth, threadId), ...input, noteDone: false, createdAt: row.createdAt });
    }
    return null;
  },
});

export const mine = query({
  args: thread,
  handler: async (ctx, { threadId }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId })) return [];
    return (await callerRows(ctx.db, ctx.auth, threadId).collect())
      .map(({ number, ref, paths, createdAt }) => ({ number, ref, paths, createdAt }));
  },
});

export const carry = mutation({
  args: { ...thread, turnId: v.string() },
  handler: async (ctx, { threadId, turnId }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId })) return [];
    const rows = (await callerRows(ctx.db, ctx.auth, threadId).collect()).filter((row) => !row.noteDone);
    for (const row of rows) await ctx.db.patch(row._id, { carriedBy: turnId });
    return rows.map(({ ref, paths }) => ({ ref, paths }));
  },
});

export const finishNote = mutation({
  args: { ...thread, turnId: v.string() },
  handler: async (ctx, { threadId, turnId }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId })) return null;
    const rows = await callerRows(ctx.db, ctx.auth, threadId).collect();
    for (const row of rows)
      if (row.carriedBy === turnId && !row.noteDone) await ctx.db.patch(row._id, { noteDone: true });
    return null;
  },
});

export const forget = mutation({
  args: { ...thread, number: v.number() },
  handler: async (ctx, { threadId, number }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId })) return null;
    const row = await callerRows(ctx.db, ctx.auth, threadId, number).first();
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});

export const drop = action({
  on: "caller",
  args: { ...thread, number: v.number() },
  handler: async (ctx, { threadId, number }) => {
    const args = { threadId };
    const row = (await ctx.runQuery(api["set-asides"].mine, args)).find((item) => item.number === number);
    if (!row) return null;
    if ((await readUpdate(ctx, threadId))?.plan?.setAside?.number === number)
      return fail("UpdatePending", { message: "Finish catching up before dropping these hand edits." });
    const position = await readPosition(ctx, threadId);
    const copy = await ctx.runQuery(api.copies.mine, args);
    const folder = position?.root ?? copy?.path ?? (await ctx.runQuery(chat.deviceFolder, args));
    if (!folder) return fail("NoFolder", { message: "Couldn't find this device's code folder." });
    const ref = setAsideRefs(threadId) + number;
    await checkedGit(ctx, folderPath(folder), ctx.signal)(["update-ref", "--no-deref", "-d", ref]);
    return ctx.runMutation(api["set-asides"].forget, { threadId, number });
  },
});

export const cleanupSetAsideRows = provide(threadDeletedServer, {
  id: "code-sync-set-asides",
  after: internalMutation({
    args: { threadId: v.string() },
    handler: async ({ db }, { threadId }) => {
      const rows = await db.query("setAsides").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect();
      for (const row of rows) await db.delete(row._id);
      return null;
    },
  }),
});

export const cleanupSetAsideRefs = provide(threadDeletedLocal, {
  id: "code-sync-set-asides",
  after: action({
    on: "caller",
    handler: async (ctx, { threadId, folder }: DeletedThread) => {
      const position = await readPosition(ctx, threadId);
      const update = await readUpdate(ctx, threadId);
      const pending = await listPending(ctx, threadId);
      const folders = new Set([folder, position?.root, update?.root, ...pending.map((turn) => turn.folder)]);
      const seen = new Set<string>();
      for (const path of folders) {
        if (!path) continue;
        const result = await readWorktree((args) => git(ctx, folderPath(path), args)).catch(() => null);
        if (!result?.root) continue;
        const key = pathKey(result.root);
        if (seen.has(key)) continue;
        seen.add(key);
        const run = checkedGit(ctx, result.root, ctx.signal);
        await deleteSetAsideRefs(run, threadId);
      }
    },
  }),
});
