import { runnerFailureMessage } from "plugin:chat/client";
import { For, Show, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure, type Id } from "@tokamaq/sdk";
import { useClient, useQuery } from "@tokamaq/sdk/client";
import { Button, Collapsible, FileName } from "@tokamaq/ui";
import type { ComposerProps, MessageProps } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { followThread, skippedFor } from "../lib/thread-versions";

/**
 * The creator's line in ai's agent row (its `statusExtras` slot) when the
 * thread's project has no Git remote: their own turns work, but nobody else
 * can get the code. Only the creator sees ai's full row in such a thread.
 */
export function NeedsRemote(props: { readonly threadId: string | undefined }): JSX.Element {
  const client = useClient();
  const base = useQuery(client, api.bases.get, () => ({ threadId: (props.threadId ?? "") as Id<"threads"> }));
  return (
    <Show when={props.threadId && base.data()?.kind === "noRemote"}>
      <span role="status" class="me-3 text-label text-ink-3">
        Sharing code needs a Git remote
      </span>
    </Show>
  );
}

const MB = 1_000_000;

function sizeText(bytes: number): string {
  return bytes >= 1000 * MB ? `${(bytes / (1000 * MB)).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`;
}

/** Whether this reply ends a turn: the place for its version's notices. */
export function endsTurn(props: MessageProps): boolean {
  return (
    props.message.role === "assistant" &&
    props.message.status !== "streaming" &&
    !!props.message.author?.id.startsWith("agent:") &&
    (!props.next || props.next.role === "user")
  );
}

/** The skipped files of the version this reply's turn published (read live, Runner or not). */
export function skippedOf(props: MessageProps) {
  return skippedFor(props.threadId, props.message._id);
}

/**
 * Under the last reply of a turn whose version left files out: "12 files
 * above 100 MB can't be synced (coming soon)", opening the list. Read from
 * the version row, so the sender and every receiver see the same list.
 */
export function SkippedNotice(props: MessageProps): JSX.Element {
  const client = useClient();
  onCleanup(followThread(client, props.threadId));
  const files = () => skippedOf(props);
  return (
    <Show when={files().length}>
      {(count) => (
        <Collapsible.Root class="w-full">
          <Collapsible.Trigger variant="quiet">
            {count()} {count() === 1 ? "file" : "files"} above 100 MB can't be synced
            <span class="text-ink-3">(coming soon)</span>
          </Collapsible.Trigger>
          <Collapsible.Panel>
            <ul aria-label="Files not synced" class="flex flex-col py-1 ps-2 pe-3">
              <For each={files()} keyed={(file) => file.path}>
                {(file) => (
                  <li class="flex h-6 items-center gap-2 text-row text-ink-2">
                    <FileName path={file().path} class="flex-1" />
                    <span class="shrink-0 text-data text-ink-3">{sizeText(file().size)}</span>
                  </li>
                )}
              </For>
            </ul>
          </Collapsible.Panel>
        </Collapsible.Root>
      )}
    </Show>
  );
}

function namesText(paths: readonly string[]): string {
  if (paths.length <= 1) return paths[0] ?? "";
  if (paths.length === 2) return `${paths[0]} and ${paths[1]}`;
  return `${paths.slice(0, -1).join(", ")} and ${paths.at(-1)}`;
}

/**
 * On the composer's tray, above the prompt, for each of this member's
 * set-aside edits on this device: which files, that the next turn asks the
 * agent to combine them, and "Drop my edit" to keep the newer version only.
 */
export function SetAsideNotice(props: ComposerProps): JSX.Element {
  const client = useClient();
  const rows = useQuery(client, api["set-asides"].mine, () => ({ threadId: (props.threadId ?? "") as Id<"threads"> }));
  const [dropping, setDropping] = createSignal<number | undefined>(undefined, { ownedWrite: true });
  const [problem, setProblem] = createSignal<{ number: number; line: string } | undefined>(undefined, {
    ownedWrite: true,
  });

  async function drop(number: number) {
    const threadId = props.threadId;
    if (!threadId || dropping() !== undefined) return;
    setDropping(number);
    setProblem(undefined);
    try {
      const result = await client.action(api["set-asides"].drop, { threadId: threadId as Id<"threads">, number });
      if (isFailure(result)) {
        const message = (result.data as { message?: unknown } | null)?.message;
        setProblem({
          number,
          line:
            result.kind !== "runnerArtifactMismatch" && typeof message === "string"
              ? message
              : runnerFailureMessage(result.kind, "Code sync", "Couldn’t drop this edit.", "Dropping an edit needs the Tokamaq desktop app."),
        });
      }
    } catch (cause) {
      setProblem({ number, line: cause instanceof Error && cause.message ? cause.message : "Couldn't drop this edit." });
    } finally {
      setDropping(undefined);
    }
  }

  return (
    <For each={props.threadId ? (rows.data() ?? []) : []} keyed={(row) => row.number}>
      {(row) => {
        const paths = () => row().paths.map((entry) => entry.path);
        return (
          <div
            role="group"
            aria-label="Set-aside edit"
            class="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 ps-3 pe-1"
          >
            <p class="min-w-0 grow text-row text-ink">
              {paths().length === 1 ? "Your edit to " : "Your edits to "}
              <span class="text-data">{namesText(paths())}</span>
              {paths().length === 1 ? " was" : " were"} set aside: version {row().number} changed{" "}
              {paths().length === 1 ? "it" : "them"} too. Your next turn asks the agent to combine them.
            </p>
            <Show
              when={problem()?.number === row().number && problem()}
              fallback={
                <Button variant="quiet" disabled={dropping() !== undefined} onClick={() => void drop(row().number)}>
                  Drop my edit
                </Button>
              }
            >
              {(failed) => (
                <span role="alert" class="pe-3 text-label text-ink-3">
                  {failed().line}
                </span>
              )}
            </Show>
          </div>
        );
      }}
    </For>
  );
}
