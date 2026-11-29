import { isFailure, type Id, type TokamakClient } from "@tokamak/sdk";
import { api } from "../../server/_generated/api";

/** Told when a thread's catch-up starts and ends, for the window's version line. */
export interface CatchUpEvents {
  started(threadId: string, number: number): void;
  /** `version` is where the folder is now; undefined when the catch-up failed or was skipped. */
  ended(threadId: string, version: number | undefined): void;
}

/** Each live watcher's way to run a catch-up now, for `catchUpNow`. */
const watchers = new Set<(threadId: string) => void>();

/**
 * Catches the thread up now, without waiting for a newer version: a copy
 * that was just made starts at the base, while the thread may have versions.
 */
export function catchUpNow(threadId: string) {
  for (const catchUp of watchers) catchUp(threadId);
}

export function watchVersions(client: TokamakClient, events?: CatchUpEvents): () => void {
  const heads = new Map<string, number>();
  const running = new Set<string>();
  /** Asked again while running: one more pass when the running one ends. */
  const again = new Set<string>();
  let closed = false;

  function catchUp(threadId: string) {
    const number = heads.get(threadId);
    if (closed || number === undefined) return;
    if (running.has(threadId)) {
      again.add(threadId);
      return;
    }
    running.add(threadId);
    events?.started(threadId, number);
    let reached: number | undefined;
    void Promise.resolve()
      .then(() => client.action(api.versions.catchUp, { threadId: threadId as Id<"threads"> }))
      .then((result) => {
        if (isFailure(result)) throw new Error(result.kind);
        if (typeof result.skipped !== "string") reached = result.version;
      })
      .catch((cause) => { if (!closed) console.warn("Couldn't catch up to the newest code version.", cause); })
      .finally(() => {
        running.delete(threadId);
        if (!closed) events?.ended(threadId, reached);
        if (again.delete(threadId) || heads.get(threadId) !== number) catchUp(threadId);
      });
  }

  const unlisten = client.subscribe(api.versions.heads, {}, (event) => {
    if ("error" in event) {
      console.warn("Couldn't watch for code versions.", event.error);
      return;
    }
    const visible = new Set(event.value.map(({ threadId }) => threadId));
    for (const threadId of heads.keys()) if (!visible.has(threadId)) heads.delete(threadId);
    for (const { threadId, number } of event.value) {
      if (heads.get(threadId) === number) continue;
      heads.set(threadId, number);
      catchUp(threadId);
    }
  });
  watchers.add(catchUp);
  return () => { closed = true; watchers.delete(catchUp); unlisten(); };
}

const watching = Symbol.for("tokamak.code-sync.watchVersions");
const windowScope = globalThis as typeof globalThis & {
  [watching]?: { client: TokamakClient; stop: () => void };
};
// A reloaded window part replaces the subscription from its previous build.
windowScope[watching]?.stop();
delete windowScope[watching];

export function listenForVersions(client: TokamakClient, events?: CatchUpEvents) {
  if (windowScope[watching]?.client === client) return;
  windowScope[watching]?.stop();
  windowScope[watching] = { client, stop: watchVersions(client, events) };
}
