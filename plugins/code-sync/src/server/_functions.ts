import { createFunctions, type DatabaseReader, type Id, type ModelFromSchema, type MutationContext } from "@tokamaq/sdk";
import { api as ai } from "plugin:ai/server";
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

export async function isSender(ctx: Pick<MutationContext<{}>, "auth" | "runQuery">, { threadId, turnId }: {
  threadId: Id<"threads">; turnId: string;
}) {
  const turn = (await ctx.runQuery(ai.listTurns, { threadId })).find((row) => row._id === turnId);
  return turn?.sender.id === ctx.auth.user.id && turn.sender.device === ctx.auth.device.id;
}
