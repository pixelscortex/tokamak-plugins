/**
 * code-sync's window entry. It draws nothing of its own: it adds to chat's
 * header, footer and composer, to ai's agent row, and hides code's own
 * skipped-files list where its version list says the same.
 */
import { createEffect } from "solid-js";
import { isFailure, LOCAL_USER, type Id } from "@tokamak/sdk";
import { after, append, attach, auth, hide, layer, prepend, useClient, useQuery } from "@tokamak/sdk/client";
import * as ai from "plugin:ai/client";
import * as chat from "plugin:chat/client";
import * as code from "plugin:code/client";
import { api } from "../server/_generated/api";
import { listenForVersions } from "./lib/catch-up";
import { catchUpEnded, catchUpStarted } from "./lib/sync";
import { CopyHint } from "./ui/get-the-code";
import { endsTurn, NeedsRemote, SetAsideNotice, SkippedNotice, skippedOf } from "./ui/notices";
import { VersionChip } from "./ui/version-chip";

/** Threads whose base this window already asked the creator's Runner to record. */
const recording = new Set<string>();

/**
 * Draws nothing. Once per window it starts the version watcher; for the
 * creator it records the thread's base when the thread is opened, so a
 * friend can get the code (or the creator learns there is no remote)
 * before the first turn.
 */
function SyncListener(props: chat.HeaderProps) {
  const client = useClient();
  listenForVersions(client, { started: catchUpStarted, ended: catchUpEnded });
  const me = auth.me();
  const base = useQuery(client, api.bases.get, () => ({ threadId: props.thread._id }));
  createEffect(
    () => {
      const thread = props.thread;
      const mine = (thread.createdBy ?? LOCAL_USER) === me.id;
      return mine && thread.folder?.path && !base.loading() && base.data() === null ? thread._id : undefined;
    },
    (threadId) => {
      if (!threadId || recording.has(threadId)) return;
      recording.add(threadId);
      void client.action(api.base.record, { threadId: threadId as Id<"threads"> }).then(
        (result) => {
          // No Runner here, or no folder yet: the creator's first turn records it.
          if (isFailure(result) && result.kind === "noMachine") recording.delete(threadId);
        },
        () => recording.delete(threadId),
      );
    },
  );
  return null;
}

export const CatchUp = attach(chat.find("Header"), SyncListener);

/** "Version 3" / "Getting version 4…" after the folder chip, so code's branch chip and the folder stay together. */
export const Version = after(chat.find("FolderChip"), VersionChip);

/** ai's line for a member with no folder here becomes the Get the code hint and action. */
export const GetTheCode = layer(ai.find("span", { in: "OpenThreadRow", role: "status" }), CopyHint);

/** The creator's "Sharing code needs a Git remote", in ai's agent row. */
export const RemoteLine = append(ai.find("statusExtras"), NeedsRemote);

/** A turn's skipped files, under its last reply, for the sender and every receiver. */
export const Skipped = append(chat.find("footer"), SkippedNotice, { when: endsTurn });

/** code lists the same files on the sender's side; the version's list replaces it there. */
export const SkippedOnce = hide(code.find("div", { in: "SnapshotNotice" }), {
  when: (props) => skippedOf(props).length > 0,
});

/** Set-aside hand edits, on the composer's tray above the prompt. */
export const SetAside = prepend(chat.find("top"), SetAsideNotice, {
  when: (composer) => composer.threadId !== undefined,
});
