import { createFunctions, type DatabaseReader, type ModelFromSchema } from "@tokamak/sdk";
import schema from "./schema";

export const { query, mutation, internalQuery, internalMutation } = createFunctions(schema);

type Reader = DatabaseReader<ModelFromSchema<typeof schema>>;

export function findBase(db: Reader, threadId: string) {
  return db.query("bases").withIndex("by_thread", (q) => q.eq("threadId", threadId)).first();
}

export function findCopy(db: Reader, { threadId, userId, deviceId }: {
  threadId: string; userId: string; deviceId: string;
}) {
  return db.query("copies")
    .withIndex("by_caller", (q) => q.eq("threadId", threadId).eq("userId", userId).eq("deviceId", deviceId))
    .first();
}
