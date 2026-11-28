import { action, provide } from "@tokamak/sdk";
import { turnHooks, type TurnInfo } from "plugin:ai/contracts";
import { api as chat } from "plugin:chat/server";
import { recordBase } from "../local/base";
import { recordPending } from "../local/journal";
import { NOT_PUBLISHED, publishAfter, publishNotice, recoverPending } from "../local/publish";
import { api } from "./_generated/api";

export const baseHooks = provide(turnHooks, {
  afterTimeoutNotice: NOT_PUBLISHED,
  before: action({
    on: "caller",
    handler: async (ctx, turn: TurnInfo) => {
      // Before runs only after the previous turn freed this thread.
      try {
        await recoverPending(ctx, turn.threadId, turn.signal);
      } catch {
        // Leave a journal with a retryable error for a later recovery.
      }
      if (turn.signal.aborted) return;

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
      if (turn.signal.aborted) return;
      try {
        const base = await ctx.runQuery(api.bases.get, { threadId: turn.threadId });
        if (base?.kind !== "remote" || turn.signal.aborted) return;
        const startVersion = (await ctx.runQuery(api.versions.newest, { threadId: turn.threadId }))?.number ?? 0;
        if (turn.signal.aborted) return;
        const { threadId, turnId, folder } = turn;
        await recordPending(ctx, { threadId, turnId, folder, startVersion });
      } catch {
        // The after hook can still publish if this device couldn't write a journal.
      }
    },
  }),
  after: action({
    on: "caller",
    handler: async (ctx, turn: TurnInfo) => {
      try {
        await publishAfter(ctx, turn);
      } catch (cause) {
        throw publishNotice(cause);
      }
    },
  }),
}, { unavailable: "Couldn't share this turn's code." });
