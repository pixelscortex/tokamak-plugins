import { isFailure, type Id, type TokamakClient } from "@tokamak/sdk";
import { api } from "../../server/_generated/api";

export function watchVersions(client: TokamakClient): () => void {
  const heads = new Map<string, number>();
  const running = new Set<string>();
  let closed = false;

  function catchUp(threadId: string) {
    const number = heads.get(threadId);
    if (closed || number === undefined || running.has(threadId)) return;
    running.add(threadId);
    void Promise.resolve()
      .then(() => client.action(api.versions.catchUp, { threadId: threadId as Id<"threads"> }))
      .then((result) => { if (isFailure(result)) throw new Error(result.kind); })
      .catch((cause) => { if (!closed) console.warn("Couldn't catch up to the newest code version.", cause); })
      .finally(() => {
        running.delete(threadId);
        if (heads.get(threadId) !== number) catchUp(threadId);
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
  return () => { closed = true; unlisten(); };
}

const watching = Symbol.for("tokamak.code-sync.watchVersions");
const windowScope = globalThis as typeof globalThis & {
  [watching]?: { client: TokamakClient; stop: () => void };
};
// A reloaded window part replaces the subscription from its previous build.
windowScope[watching]?.stop();
delete windowScope[watching];

export function listenForVersions(client: TokamakClient) {
  if (windowScope[watching]?.client === client) return;
  windowScope[watching]?.stop();
  windowScope[watching] = { client, stop: watchVersions(client) };
}
