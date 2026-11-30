import { action, fail, provide } from "@tokamaq/sdk";
import { turnHooks, type TurnInfo } from "plugin:ai/contracts";
import { folderHooks } from "plugin:code/contracts";
import { api as chat } from "plugin:chat/server";
import { recordBase } from "../local/base";
import { catchUp, NOT_CAUGHT_UP } from "../local/catch-up";
import { readPosition, recordPending } from "../local/journal";
import { NOT_PUBLISHED, publishAfter, publishNotice } from "../local/publish";
import { api } from "./_generated/api";

export const prepareFolder = provide(folderHooks, {
  prepare: action({
    on: "caller",
    handler: async (ctx, turn: TurnInfo) => {
      try {
        await catchUp(ctx, turn.threadId, turn.folder, turn.signal);
      } catch {
        return fail("NotCaughtUp", { reason: NOT_CAUGHT_UP });
      }
    },
  }),
});

export const baseHooks = provide(turnHooks, {
  afterTimeoutNotice: NOT_PUBLISHED,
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
      if (turn.signal.aborted) return;
      try {
        const base = await ctx.runQuery(api.bases.get, { threadId: turn.threadId });
        if (base?.kind !== "remote" || turn.signal.aborted) return;
        const startVersion = (await readPosition(ctx, turn.threadId))?.version ??
          (await ctx.runQuery(api.copies.mine, { threadId: turn.threadId }))?.version ?? 0;
        if (turn.signal.aborted) return;
        const { threadId, turnId, folder } = turn;
        await recordPending(ctx, { threadId, turnId, folder, startVersion });
      } catch {
        // The after hook can still publish if this device couldn't write a journal.
      }
    },
  }),
  note: action({
    on: "caller",
    handler: async (ctx, { threadId, turnId }: TurnInfo) => {
      const rows = await ctx.runMutation(api["set-asides"].carry, { threadId, turnId });
      if (!rows.length) return;
      return [
        "Newer code arrived while this member had hand edits. The folder now holds the newer code for these files; the member's version was set aside:",
        ...rows.flatMap(({ ref, paths }) => paths.map(({ path }) =>
          `- ${JSON.stringify(path)}: inspect ${JSON.stringify(ref + ":" + path)} with git show. If that path is absent there, the member deleted it.`)),
        "Combine the member's change with the newer code in these files.",
      ].join("\n");
    },
  }),
  after: action({
    on: "caller",
    handler: async (ctx, turn: TurnInfo) => {
      try {
        await ctx.runMutation(api["set-asides"].finishNote, { threadId: turn.threadId, turnId: turn.turnId });
      } finally {
        try {
          await publishAfter(ctx, turn);
        } catch (cause) {
          throw publishNotice(cause);
        }
      }
    },
  }),
}, { unavailable: "Couldn't share this turn's code." });
