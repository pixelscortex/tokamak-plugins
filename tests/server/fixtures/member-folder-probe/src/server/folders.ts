import { createFunctions, provide } from "@tokamaq/sdk";
import { memberFolders } from "plugin:chat/contracts";
import schema, { folderFields } from "./schema";

const { internalQuery, mutation } = createFunctions(schema);
const { path: _path, ...caller } = folderFields;

/** Gives one member a folder for a thread on a particular device. */
export const supply = mutation({
  args: folderFields,
  handler: async ({ db }, folder) => {
    await db.insert("folders", folder);
    return null;
  },
});

/** Looks up the folder supplied for the requested member and device. */
export const folders = provide(memberFolders, {
  folderFor: internalQuery({
    args: caller,
    handler: async ({ db }, { threadId, userId, deviceId }) => {
      const folder = await db.query("folders")
        .withIndex("by_caller", (q) => q.eq("threadId", threadId).eq("userId", userId).eq("deviceId", deviceId))
        .first();
      return folder?.path ?? null;
    },
  }),
});
