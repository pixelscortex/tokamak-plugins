import { type ArgsOf, type MutationContext, type QueryContext } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { type Model } from "./_functions";

type ServerContext = Pick<QueryContext<Model>, "use"> | Pick<MutationContext<Model>, "use">;

/** Reads whether the caller started the thread or has its folder on this device. */
export function folderAccess(ctx: ServerContext, threadId: string) {
  return ctx.use(chat).callerFolder({ threadId: threadId as ArgsOf<typeof chat.callerFolder>["threadId"] });
}

/** Refuses a caller who cannot run the thread's agent on this device. */
export async function requireFolder(ctx: ServerContext, threadId: string) {
  const folder = await folderAccess(ctx, threadId);
  if (!folder) throw new Error("Only a member with this thread's folder on this device can run an agent");
  return folder;
}
