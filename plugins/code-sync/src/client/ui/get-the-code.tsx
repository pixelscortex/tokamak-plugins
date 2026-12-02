import { isDesktopWindow, runnerFailureMessage } from "plugin:chat/client";
import { Match, Switch, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure, type Id, type TokamaqClient } from "@tokamaq/sdk";
import { state as windowState, useClient, useQuery, type OriginalElement } from "@tokamaq/sdk/client";
import { Button } from "@tokamaq/ui";
import { FolderChoice } from "./folder-choice";
import { ai } from "../lib/ai";
import { api } from "../../server/_generated/api";
import { catchUpNow } from "../lib/catch-up";
import { localOf, readLocal } from "../lib/sync";

/** The props of ai's agent row for a member who cannot run the agent here. */
type RowProps = { readonly client: TokamaqClient; readonly threadId: string };

type Getting = { readonly kind: "idle" } | { readonly kind: "getting" } | { readonly kind: "failed"; readonly message: string };
/** Per thread, so the row's remount (a new turn, a reconnect) keeps the shown progress or failure. */
const getting = windowState<Readonly<Record<string, Getting>>>({});
const idle: Getting = { kind: "idle" };

const fallbackMessage = "Couldn't get the code.";

/** A remote on this disk by its last two parts; a URL stays whole, it is short and is what people know. */
function shortRemote(remote: string): string {
  if (!remote.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(remote)) return remote;
  const parts = remote.split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : remote;
}

/**
 * The failure's own message. Git's words for an unreachable remote say little
 * to a friend, so that one names the remote and who to ask instead.
 */
function messageOf(kind: string, data: unknown): string {
  const fields = (data ?? {}) as { message?: unknown; remote?: unknown };
  if (kind === "RemoteUnreachable" && typeof fields.remote === "string")
    return `Couldn't reach ${shortRemote(fields.remote)}. Check that you have access to it, or ask the creator.`;
  return kind !== "runnerArtifactMismatch" && typeof fields.message === "string" && fields.message
    ? fields.message
    : runnerFailureMessage(kind, "Code sync", fallbackMessage, "A copy of the code needs the Tokamaq desktop app.");
}

/**
 * Get the code (Paper "App 1:1 · Code sync plugin"): ai's line for a member
 * with no folder here ("Only Sam can run the agent here") becomes the hint,
 * with one action after it. While the copy is made the line says so; a
 * failure shows the plugin's own message and offers to try again. Once the
 * copy is recorded ai's `turns:canRun` turns true and ai draws its normal
 * row instead, so this goes away by itself.
 *
 * In a thread with no code (no base, or a folder without Git) ai's line is
 * left as it is. A window with no Runner says a copy needs the desktop app.
 */
export function CopyHint(props: RowProps, Original: OriginalElement): JSX.Element {
  const client = useClient();
  const threadId = () => props.threadId;
  const base = useQuery(client, api.bases.get, () => ({ threadId: threadId() as Id<"threads"> }));
  const active = useQuery(client, ai.turns.active, () => ({ threadId: threadId() }));
  const [pin, setPin] = createSignal<{ id: string; path: string | null } | null>(null);
  let pinRevision = 0;
  const pinned = () => pin()?.id === threadId() ? pin()?.path ?? null : null;
  createEffect(
    () => {
      const kind = base.data()?.kind;
      return kind === "remote" || kind === "noRemote" ? threadId() : undefined;
    },
    (id) => {
      if (!id) return;
      const revision = ++pinRevision;
      void readLocal(client, id);
      void client.action(api.copies.destination, { threadId: id as Id<"threads"> }).then(result => {
        if (revision === pinRevision && id === threadId() && !isFailure(result)) setPin({ id, path: result });
      }).catch(() => {});
    },
  );
  async function save(path: string) {
    ++pinRevision;
    const id = threadId();
    const result = await client.action(api.copies.destination, { threadId: id as Id<"threads">, parent: path });
    if (isFailure(result) || !result) throw new Error(isFailure(result) ? messageOf(result.kind, result.data) : "Could not save this folder.");
    if (threadId() === id) { setState(idle); setPin({ id, path: result }); }
  }
  const state = () => getting()[threadId()] ?? idle;
  const setState = (value: Getting, id = threadId()) => {
    getting.set((all) => ({ ...all, [id]: value }));
  };

  async function get() {
    if (state().kind === "getting") return;
    const id = threadId();
    setState({ kind: "getting" }, id);
    try {
      const result = await client.action(api.copies.get, { threadId: id as Id<"threads"> });
      if (isFailure(result)) {
        if (result.kind === "noMachine" && !isDesktopWindow()) {
          await readLocal(client, id);
          setState(idle, id);
          return;
        }
        setState({ kind: "failed", message: messageOf(result.kind, result.data) }, id);
        return;
      }
      await readLocal(client, id);
      setState(idle, id);
      catchUpNow(id);
    } catch (cause) {
      setState({ kind: "failed", message: cause instanceof Error && cause.message ? cause.message : fallbackMessage }, id);
    }
  }

  /** What replaces ai's line; undefined keeps ai's own (no code here, or a turn is stopping). */
  const shown = () => {
    const kind = base.data()?.kind;
    if (active.data()?.stoppingAt !== undefined) return;
    if (kind !== "remote" && kind !== "noRemote") return;
    const local = localOf(threadId());
    if (local.kind === "noMachine") return "noMachine";
    if (local.kind === "failed") return "runnerFailed";
    if (local.kind !== "none") return;
    if (kind === "noRemote") return "noRemote";
    return state().kind;
  };

  createEffect(
    () => shown() === "idle" && pinned() ? threadId() : undefined,
    (id) => { if (id) void get(); },
  );

  return (
    <Switch fallback={<Original />}>
      <Match when={shown() === "noRemote"}>
        <Original>{pinned() ? "Folder saved. Waiting for the creator’s Git remote." : "Choose where to keep this project. The creator still needs to share a Git remote."}</Original>
        <FolderChoice path={pinned()} save={save} />
      </Match>
      <Match when={shown() === "noMachine"}>
        <Original>A copy of the code needs the Tokamaq desktop app</Original>
      </Match>
      <Match when={shown() === "runnerFailed" && localOf(threadId())}>
        {(local) => {
          const status = local();
          return status.kind === "failed" ? <Original>{status.message}</Original> : <Original />;
        }}
      </Match>
      <Match when={shown() === "idle"}>
        <Original>Where should this computer keep the project?</Original>
        <FolderChoice path={pinned()} save={save} />
        <Button variant="quiet" size="sm" class="ms-2" onClick={() => void get()}>
          Get the code
        </Button>
      </Match>
      <Match when={shown() === "getting"}>
        <Original>Getting the code…</Original>
      </Match>
      <Match when={shown() === "failed" && state()}>
        {(failed) => (
          <>
            <Original>{(failed() as Extract<Getting, { kind: "failed" }>).message}</Original>
            <Button variant="quiet" size="sm" class="ms-2" onClick={() => void get()}>
              Try again
            </Button>
            <FolderChoice path={pinned()} save={save} />
          </>
        )}
      </Match>
    </Switch>
  );
}
