import type { Id, TokamaqClient } from "@tokamaq/sdk";
import { state } from "@tokamaq/sdk/client";
import { ai } from "./ai";
import { api } from "../../server/_generated/api";

export type SkippedFile = { readonly path: string; readonly size: number };

/** Per thread: each reply id that ends a turn with a version, and that version's skipped files. */
const skippedByReply = state<Readonly<Record<string, ReadonlyMap<string, readonly SkippedFile[]>>>>({});

type Watch = { count: number; stop: () => void };
const watching = new Map<string, Watch>();

/**
 * Follows the thread's versions and turns while any reply of it is on screen.
 * One subscription pair per thread, however many replies mount: a long
 * thread mounts every footer at once, and one query each would flood the
 * connection's event queue (the same reason `code` asks once per thread).
 * Returns the release for the caller's cleanup.
 */
export function followThread(client: TokamaqClient, threadId: string): () => void {
  const current = watching.get(threadId);
  if (current) {
    current.count++;
    return () => release(threadId);
  }
  let versions: readonly { turnId: string; skipped: readonly SkippedFile[] }[] = [];
  let turns: readonly { _id: string; replyId?: string }[] = [];
  const publish = () => {
    const byTurn = new Map(versions.map((row) => [row.turnId, row.skipped]));
    const byReply = new Map<string, readonly SkippedFile[]>();
    for (const turn of turns) {
      const skipped = turn.replyId && byTurn.get(turn._id);
      if (skipped) byReply.set(turn.replyId!, skipped);
    }
    skippedByReply.set((all) => ({ ...all, [threadId]: byReply }));
  };
  const stops = [
    client.subscribe(api.versions.list, { threadId: threadId as Id<"threads"> }, (event) => {
      if ("error" in event) return console.warn("Couldn't read the thread's code versions.", event.error);
      versions = event.value;
      publish();
    }),
    client.subscribe(ai.turns.list, { threadId }, (event) => {
      if ("error" in event) return console.warn("Couldn't read the thread's turns.", event.error);
      turns = event.value;
      publish();
    }),
  ];
  watching.set(threadId, {
    count: 1,
    stop: () => {
      for (const stop of stops) stop();
      skippedByReply.set((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== threadId)));
    },
  });
  return () => release(threadId);
}

function release(threadId: string) {
  const current = watching.get(threadId);
  if (!current || --current.count > 0) return;
  watching.delete(threadId);
  current.stop();
}

/** The files the version made by this reply's turn left out; empty when none or not known yet. */
export function skippedFor(threadId: string, replyId: string): readonly SkippedFile[] {
  return skippedByReply()[threadId]?.get(replyId) ?? [];
}
