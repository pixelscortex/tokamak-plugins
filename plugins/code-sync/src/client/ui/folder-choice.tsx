import { Show, createSignal } from "solid-js";
import { Button, Dialog, Textarea } from "@tokamaq/ui";

export function FolderChoice(props: { path: string | null; save: (path: string) => Promise<void> }) {
  const [open, setOpen] = createSignal(false);
  const [path, setPath] = createSignal("");
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  async function save() {
    if (busy() || !path().trim()) return;
    setBusy(true);
    try {
      await props.save(path().trim());
      setOpen(false);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not save this folder.");
    } finally { setBusy(false); }
  }
  async function choose() {
    if (busy()) return;
    setProblem("");
    setPath(props.path ?? "");
    const picker = (window as Window & { tokamaqChooseProjectFolder?: () => Promise<string | null> }).tokamaqChooseProjectFolder;
    if (!picker) { setOpen(true); return; }
    setBusy(true);
    try {
      const selected = await picker();
      if (selected !== null) {
        setPath(selected);
        await props.save(selected);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not choose the folder. Enter its path instead.");
      setOpen(true);
    } finally { setBusy(false); }
  }
  return <>
    <Button variant="quiet" size="sm" class="ms-2" disabled={busy()} onClick={() => void choose()}>{props.path ? "Change folder…" : "Choose folder…"}</Button>
    <Dialog.Root open={open()} onOpenChange={setOpen}>
      <Dialog.Backdrop />
      <Dialog.Content class="fixed inset-0 z-50 h-fit">
        <Dialog.Title>Choose a folder for this project</Dialog.Title>
        <Dialog.Description>Enter a folder on this computer. Tokamaq will clone the project into a new subfolder when the creator’s Git remote is available.</Dialog.Description>
        <form class="flex flex-col gap-4 pt-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <Textarea aria-label="Folder path" value={path()} onValueChange={setPath} submitShortcut="enter" onSubmit={() => void save()} autofocus />
          <Show when={problem()}><span role="alert" class="text-label">{problem()}</span></Show>
          <div class="flex justify-end gap-2">
            <Button type="button" variant="quiet" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy() || !path().trim()}>Use folder</Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  </>;
}
