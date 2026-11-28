import { provide, v } from "@tokamak/sdk";
import { threadDeletedServer } from "plugin:chat/contracts";
import { internalMutation } from "./_functions";

/** Drops the thread's base and copy rows with the thread. The copies' folders stay on each device. */
export const cleanupThread = provide(threadDeletedServer, {
  after: internalMutation({
    args: { threadId: v.string() },
    handler: async ({ db }, { threadId }) => {
      const bases = await db.query("bases").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect();
      const copies = await db.query("copies").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect();
      for (const row of [...bases, ...copies]) await db.delete(row._id);
      return null;
    },
  }),
});
