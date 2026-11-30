import { defineSchema, defineTable, v } from "@tokamaq/sdk";

/** Fields the driver provides for one folder. */
export const folderFields = {
  threadId: v.string(),
  userId: v.string(),
  deviceId: v.string(),
  path: v.string(),
};

/** Folders the driver supplies for a single member and device. */
export default defineSchema({
  folders: defineTable(folderFields).index("by_caller", ["threadId", "userId", "deviceId"]),
});
