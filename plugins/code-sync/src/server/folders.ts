import { provide, v } from "@tokamaq/sdk";
import { memberFolders } from "plugin:chat/contracts";
import { findCopy, internalQuery } from "./_functions";

export const folders = provide(memberFolders, {
  folderFor: internalQuery({
    args: { threadId: v.string(), userId: v.string(), deviceId: v.string() },
    handler: async ({ db }, caller) => (await findCopy(db, caller))?.path ?? null,
  }),
});
