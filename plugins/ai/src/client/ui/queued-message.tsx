import { Show, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Id } from "@tokamaq/sdk";
import { state, useClient, useQuery } from "@tokamaq/sdk/client";
import { Button, Textarea } from "@tokamaq/ui";
import { messageText, type MessageProps } from "plugin:chat/client";
import { errorText } from "../../shared/turn-shared";
import { api } from "../lib/agents";

const editing = state<{ messageId: string; turnId: Id<"turns"> } | null>(null);

export function editingQueued(props: MessageProps) {
  const current = editing();
  return props.message.status === "queued" && current?.messageId === props.message._id
    ? current.turnId
    : undefined;
}

export function QueuedActions(props: MessageProps): JSX.Element {
  const client = useClient();
  const queued = useQuery(client, api.turns.ownQueued, () => ({ messageId: props.message._id }));
  const [cancelling, setCancelling] = createSignal(false, { ownedWrite: true });
  const [problem, setProblem] = createSignal<string>();
  onCleanup(() => {
    if (editing()?.messageId === props.message._id) editing.set(null);
  });
  async function cancel(turnId: Id<"turns">) {
    setCancelling(true);
    setProblem(undefined);
    try {
      await client.mutation(api.turns.cancelQueued, { turnId });
    } catch (cause) {
      setProblem(errorText(cause));
    } finally {
      setCancelling(false);
    }
  }
  return (
    <Show when={!editingQueued(props) && queued.data()}>
      {(turnId) => (
        <div class="flex max-w-read flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            disabled={cancelling()}
            onClick={() => editing.set({ messageId: props.message._id, turnId: turnId() })}
          >
            Edit
          </Button>
          <Button variant="ghost" disabled={cancelling()} onClick={() => void cancel(turnId())}>
            Cancel
          </Button>
          <Show when={problem()}>
            <span role="alert" class="text-label text-ink-3">{problem()}</span>
          </Show>
        </div>
      )}
    </Show>
  );
}

export function QueuedEditor(props: { message: MessageProps }): JSX.Element {
  const client = useClient();
  const [text, setText] = createSignal(messageText(props.message.message));
  const [saving, setSaving] = createSignal(false, { ownedWrite: true });
  const [problem, setProblem] = createSignal<string>();
  function close() {
    if (editingQueued(props.message)) editing.set(null);
  }
  async function save() {
    const turnId = editingQueued(props.message);
    if (!turnId || !text().trim() || saving()) return;
    setSaving(true);
    setProblem(undefined);
    try {
      await client.mutation(api.turns.editQueued, { turnId, text: text() });
      close();
    } catch (cause) {
      setProblem(errorText(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div class="flex flex-col gap-2">
      <div class="text-label text-ink-3">Queued</div>
      <Textarea
        aria-label="Edit queued message"
        autoResize
        rows={1}
        ref={(element: HTMLTextAreaElement) => queueMicrotask(() => element.focus())}
        value={text()}
        onValueChange={setText}
        readonly={saving()}
      />
      <div class="flex items-center gap-1">
        <Button variant="primary" disabled={saving() || !text().trim()} onClick={() => void save()}>
          Save
        </Button>
        <Button variant="ghost" disabled={saving()} onClick={close}>
          Discard
        </Button>
      </div>
      <Show when={problem()}>
        <span role="alert" class="text-label text-ink-3">{problem()}</span>
      </Show>
    </div>
  );
}
