import { defineSchema, defineTable, v, type Infer } from "@tokamak/sdk";

export const baseState = v.union(
  v.object({ kind: v.literal("remote"), remote: v.string(), commit: v.string(), branch: v.optional(v.string()) }),
  v.object({ kind: v.literal("noRemote") }),
  v.object({ kind: v.literal("noGit") }),
);

export type BaseState = Infer<typeof baseState>;

export default defineSchema({
  bases: defineTable({
    threadId: v.string(),
    state: baseState,
    recordedBy: v.string(),
    recordedAt: v.number(),
  }).index("by_thread", ["threadId"]),
  copies: defineTable({
    threadId: v.string(),
    userId: v.string(),
    deviceId: v.string(),
    path: v.string(),
    version: v.number(),
    adopted: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_caller", ["threadId", "userId", "deviceId"]).index("by_thread", ["threadId"]),
});
