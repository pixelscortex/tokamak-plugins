import { Show, createEffect } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useClient, useQuery } from "@tokamaq/sdk/client";
import { Chip } from "@tokamaq/ui";
import type { HeaderProps } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { gettingOf, localOf, readLocal } from "../lib/sync";

/**
 * The version line after the thread's title: which version this device's
 * folder is at ("Version 3"; "Starting commit" before the first version),
 * or "Getting version 4…" while the window catches up. Only in a thread
 * whose project has a Git remote, on a device that has a folder for it.
 */
export function VersionChip(props: HeaderProps): JSX.Element {
  const client = useClient();
  const threadId = () => props.thread._id;
  const base = useQuery(client, api.bases.get, () => ({ threadId: threadId() }));
  const newest = useQuery(client, api.versions.newest, () => ({ threadId: threadId() }));
  // Read again whenever a version is published: the sender's position moves after its publish.
  createEffect(
    () => (base.data()?.kind === "remote" ? `${threadId()}\n${newest.data()?.number ?? 0}` : undefined),
    (key) => {
      if (key) void readLocal(client, threadId());
    },
  );
  const text = () => {
    if (base.data()?.kind !== "remote") return;
    const getting = gettingOf(threadId());
    if (getting !== undefined) return `Getting version ${getting}…`;
    const local = localOf(threadId());
    if (local.kind !== "at") return;
    return local.version === 0 ? "Starting commit" : `Version ${local.version}`;
  };
  return (
    <Show when={text()}>
      {(line) => (
        <Chip label={`Code: ${line()}`} class="ms-2 shrink-0">
          {line()}
        </Chip>
      )}
    </Show>
  );
}
