import { defineSchema, defineTable, v, type Infer } from "@tokamaq/sdk";
import { PACK_MAX_BYTES } from "../pack";

export const baseState = v.union(
  v.object({ kind: v.literal("remote"), remote: v.string(), commit: v.string(), branch: v.optional(v.string()) }),
  v.object({ kind: v.literal("noRemote") }),
  v.object({ kind: v.literal("noGit") }),
);

export type BaseState = Infer<typeof baseState>;

export const versionInput = {
  threadId: v.id("threads"),
  parent: v.number(),
  turnId: v.string(),
  commit: v.string(),
  snapshot: v.string(),
  fileId: v.string(),
  branch: v.optional(v.string()),
  head: v.optional(v.string()),
  skipped: v.array(v.object({ path: v.string(), size: v.number() })),
};

export const setAsideFields = {
  number: v.number(),
  ref: v.string(),
  commit: v.string(),
  paths: v.array(v.object({
    path: v.string(),
    reason: v.union(v.literal("overlap"), v.literal("deleted"), v.literal("binary"), v.literal("type")),
  })),
};

export default defineSchema({
  setAsides: defineTable({
    ...setAsideFields,
    threadId: v.string(),
    userId: v.string(),
    deviceId: v.string(),
    carriedBy: v.optional(v.string()),
    noteDone: v.boolean(),
    createdAt: v.number(),
  }).index("by_caller", ["threadId", "userId", "deviceId", "number"]).index("by_thread", ["threadId"]),
  bases: defineTable({
    threadId: v.string(),
    state: baseState,
    recordedBy: v.string(),
    recordedAt: v.number(),
  }).index("by_thread", ["threadId"]),
  versions: defineTable({
    ...versionInput,
    threadId: v.string(),
    fileId: v.file({ maxSize: PACK_MAX_BYTES }),
    sha256: v.string(),
    size: v.number(),
    number: v.number(),
    userId: v.string(),
    deviceId: v.string(),
    createdAt: v.number(),
  }).index("by_thread", ["threadId", "number"]).index("by_turn", ["turnId"]).index("by_file", ["fileId"]),
  heads: defineTable({
    threadId: v.string(),
    number: v.number(),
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
