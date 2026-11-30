export type Side = { mode: string; blob: string; binary?: boolean } | undefined;
export type Merge = { clean: true; blob: string } | { clean: false };
export type FileInput = { path: string; base: Side; mine: Side; incoming: Side; merge?: Merge };
export type Reason = "overlap" | "deleted" | "binary" | "type";
export type Decision =
  | { kind: "keep" }
  | { kind: "incoming" }
  | { kind: "needsMerge"; mode: string }
  | { kind: "merge"; blob: string; mode: string }
  | { kind: "setAside"; reason: Reason };

export function same(a: Side, b: Side) {
  return a?.mode === b?.mode && a?.blob === b?.blob;
}

function regular(side: Side): side is NonNullable<Side> {
  return side?.mode === "100644" || side?.mode === "100755";
}

export function decide({ base, mine, incoming, merge }: FileInput): Decision {
  if (same(mine, incoming)) return { kind: "keep" };
  if (same(mine, base)) return { kind: "incoming" };
  if (!mine || !incoming) return { kind: "setAside", reason: "deleted" };
  if (base?.binary || mine.binary || incoming.binary) return { kind: "setAside", reason: "binary" };
  // Without a common file, neither addition gets to supply the base.
  if (!regular(base) || !regular(mine) || !regular(incoming)) return { kind: "setAside", reason: "type" };
  const mode = mine.mode === base.mode ? incoming.mode : mine.mode;
  if (!merge) return { kind: "needsMerge", mode };
  return merge.clean
    ? { kind: "merge", mode, blob: merge.blob }
    : { kind: "setAside", reason: "overlap" };
}

export function plan(files: FileInput[]) {
  return files.map((file) => ({ path: file.path, decision: decide(file) }));
}
