import { action, provide, v } from "@tokamaq/sdk";
import { threadDeletedLocal, threadDeletedServer, type DeletedThread } from "plugin:chat/contracts";
import { folderPath, git } from "../local/git";
import { dropDestination, dropPending, dropPosition, listPending, readPosition } from "../local/journal";
import { deleteVersionRefs } from "../local/publish";
import { packPrefix } from "../pack";
import { internalMutation } from "./_functions";

/** Drops server records with the thread. The copies' folders stay on each device. */
export const cleanupThread = provide(threadDeletedServer, {
  after: internalMutation({
    args: { threadId: v.string() },
    handler: async ({ db, storage }, { threadId }) => {
      const files = new Set((await storage.list({ prefix: packPrefix(threadId) })).map(({ id }) => id));
      for (const table of ["bases", "copies", "versions", "heads"] as const) {
        const rows = await db.query(table).withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect();
        for (const row of rows) {
          if ("fileId" in row && typeof row.fileId === "string") files.add(row.fileId);
          await db.delete(row._id);
        }
      }
      for (const id of files) await storage.delete(id);
      return null;
    },
  }),
});

export const cleanupLocal = provide(threadDeletedLocal, {
  after: action({
    on: "caller",
    handler: async (ctx, { threadId, folder }: DeletedThread) => {
      const position = await readPosition(ctx, threadId);
      const pending = await listPending(ctx, threadId);
      const folders = new Set([folder, position?.root, ...pending.map((turn) => turn.folder)]);
      for (const path of folders) {
        if (!path) continue;
        const result = await git(ctx, folderPath(path), ["rev-parse", "--show-toplevel"]).catch(() => null);
        if (result?.code === 0) await deleteVersionRefs(ctx, result.out.join("\n"), threadId);
      }
      for (const turn of pending) await dropPending(ctx, turn);
      await dropPosition(ctx, threadId);
      await dropDestination(ctx, threadId);
    },
  }),
});
