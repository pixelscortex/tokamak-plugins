import { action, provide } from "@tokamak/sdk";
import { turnHooks, type TurnInfo } from "plugin:ai/contracts";
import { api as chat } from "plugin:chat/server";
import { recordBase } from "../local/base";
import { api } from "./_generated/api";

export const baseHooks = provide(turnHooks, {
  before: action({
    on: "caller",
    handler: async (ctx, turn: TurnInfo) => {
      const limit = new AbortController();
      const stop = () => limit.abort();
      turn.signal.addEventListener("abort", stop, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          new Promise<void>((done) => {
            // Recording is optional; leave time for the turn even if Git or the server stalls.
            timer = setTimeout(() => { stop(); done(); }, 3_000);
          }),
          (async () => {
            const creator = await ctx.runQuery(chat.threadCreator, { threadId: turn.threadId });
            if (creator?.id !== ctx.auth.user.id) return;
            const base = await ctx.runQuery(api.bases.get, { threadId: turn.threadId });
            if (base?.kind !== "remote" && !turn.signal.aborted)
              await recordBase(ctx, turn.threadId, turn.folder, limit.signal);
          })(),
        ]);
      } catch {
        // A base can be recorded later. It never prevents the creator's turn.
      } finally {
        clearTimeout(timer);
        turn.signal.removeEventListener("abort", stop);
      }
    },
  }),
});
