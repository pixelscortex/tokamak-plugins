import { isDesktopWindow, runnerFailureMessage } from "plugin:chat/client";
import { isFailure, type Id, type TokamaqClient } from "@tokamaq/sdk";
import { state } from "@tokamaq/sdk/client";
import { api } from "../../server/_generated/api";

/**
 * What this window knows about its device's folder for a thread, shared by
 * the version chip, the Get the code hint and the creator's remote line.
 *
 * - `unknown`: not read yet.
 * - `noMachine`: this window has no Runner (a browser), so no copy here.
 * - `none`: the Runner has no folder for the thread on this device.
 * - `at`: the folder is at `version` (0 is the thread's starting commit).
 */
export type Local =
  | { readonly kind: "unknown" }
  | { readonly kind: "noMachine" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "none" }
  | { readonly kind: "at"; readonly version: number };

const unknown: Local = { kind: "unknown" };
const locals = state<Readonly<Record<string, Local>>>({});
/** The version a running catch-up is fetching, per thread, once it has run long enough to show. */
const fetching = state<Readonly<Record<string, number>>>({});
const reading = new Map<string, Promise<void>>();
const again = new Set<string>();

export function localOf(threadId: string): Local {
  return locals()[threadId] ?? unknown;
}

export function gettingOf(threadId: string): number | undefined {
  return fetching()[threadId];
}

function setLocal(threadId: string, value: Local) {
  locals.set((all) => (sameLocal(all[threadId], value) ? all : { ...all, [threadId]: value }));
}

function sameLocal(a: Local | undefined, b: Local) {
  if (a?.kind !== b.kind) return false;
  if (a.kind === "at") return b.kind === "at" && a.version === b.version;
  if (a.kind === "failed") return b.kind === "failed" && a.message === b.message;
  return true;
}

/**
 * Asks this device's Runner where its folder for the thread is. One read per
 * thread at a time; a read asked during another runs once after it, so the
 * last answer is never older than the last change.
 */
export function readLocal(client: TokamaqClient, threadId: string): Promise<void> {
  const current = reading.get(threadId);
  if (current) {
    again.add(threadId);
    return current;
  }
  const read = client
    .action(api.versions.position, { threadId: threadId as Id<"threads"> })
    .then(
      (result) => {
        if (isFailure(result)) {
          if (result.kind === "noMachine" && !isDesktopWindow()) setLocal(threadId, { kind: "noMachine" });
          else setLocal(threadId, {
            kind: "failed",
            message: runnerFailureMessage(result.kind, "Code sync", "Couldn’t read this device’s code version."),
          });
          return;
        }
        setLocal(threadId, result ? { kind: "at", version: result.version } : { kind: "none" });
      },
      (cause) => console.warn("Couldn't read this device's code version.", cause),
    )
    .finally(() => {
      reading.delete(threadId);
      if (again.delete(threadId)) void readLocal(client, threadId);
    });
  reading.set(threadId, read);
  return read;
}

// A catch-up that ends quickly (the sender's own version) never shows "Getting".
const SHOW_GETTING_AFTER_MS = 300;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** The watcher started catching up to `number`. */
export function catchUpStarted(threadId: string, number: number) {
  const local = localOf(threadId);
  if (local.kind === "at" && local.version >= number) return;
  clearTimeout(timers.get(threadId));
  timers.set(
    threadId,
    setTimeout(() => {
      timers.delete(threadId);
      fetching.set((all) => ({ ...all, [threadId]: number }));
    }, SHOW_GETTING_AFTER_MS),
  );
}

/** The watcher's catch-up ended; `version` is where the folder is now, when it says so. */
export function catchUpEnded(threadId: string, version: number | undefined) {
  clearTimeout(timers.get(threadId));
  timers.delete(threadId);
  fetching.set((all) => {
    if (!(threadId in all)) return all;
    return Object.fromEntries(Object.entries(all).filter(([id]) => id !== threadId));
  });
  if (version !== undefined && localOf(threadId).kind === "at") setLocal(threadId, { kind: "at", version });
}
