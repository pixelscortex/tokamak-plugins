import { describe, expect, it } from "vitest";
import { decide, plan, type Decision, type FileInput, type Side } from "../src/local/merge-rule";

const text = (blob: string, mode = "100644"): Side => ({ blob, mode });
const bin = (blob: string): Side => ({ blob, mode: "100644", binary: true });
const old = text("old");
const mine = text("mine");
const incoming = text("incoming");
const overlap = { kind: "setAside", reason: "overlap" } as const;
const deleted = { kind: "setAside", reason: "deleted" } as const;

describe("plan incoming code changes", () => {
  it.each<[string, Omit<FileInput, "path">, Decision]>([
    ["different files", { base: old, mine: old, incoming }, { kind: "incoming" }],
    ["already matches", { base: old, mine: incoming, incoming }, { kind: "keep" }],
    ["different regions ask for a merge", { base: old, mine, incoming }, { kind: "needsMerge", mode: "100644" }],
    ["different regions merge", { base: old, mine, incoming, merge: { clean: true, blob: "both" } },
      { kind: "merge", blob: "both", mode: "100644" }],
    ["same lines overlap", { base: old, mine, incoming, merge: { clean: false } }, overlap],
    ["rename against edit (old path)", { base: old, mine, incoming: undefined }, deleted],
    ["rename against edit (new path)", { base: undefined, mine: undefined, incoming }, { kind: "incoming" }],
    ["delete against edit", { base: old, mine, incoming: undefined }, deleted],
    ["edit against my delete", { base: old, mine: undefined, incoming }, deleted],
    ["binary both changed", { base: bin("base"), mine: bin("mine"), incoming: bin("incoming") },
      { kind: "setAside", reason: "binary" }],
    ["mode-only incoming change", { base: old, mine: old, incoming: text("old", "100755") }, { kind: "incoming" }],
    ["execute bit from mine plus incoming text", { base: old, mine: text("old", "100755"), incoming },
      { kind: "needsMerge", mode: "100755" }],
    ["execute bit from incoming plus my text", { base: old, mine, incoming: text("old", "100755") },
      { kind: "needsMerge", mode: "100755" }],
    ["symlink against edit", { base: old, mine, incoming: { mode: "120000", blob: "target" } },
      { kind: "setAside", reason: "type" }],
    ["different additions", { base: undefined, mine, incoming }, { kind: "setAside", reason: "type" }],
  ])("%s", (_label, input, result) => {
    expect(decide({ path: "shared.txt", ...input })).toEqual(result);
  });

  it("does not plan an untouched, ignored or skipped hand edit", () => {
    const working = { "shared.txt": old, "untouched.txt": mine, "ignored.txt": mine, "skipped.txt": mine };
    for (const { path, decision } of plan([{ path: "shared.txt", base: old, mine: old, incoming }])) {
      expect(decision.kind).toBe("incoming");
      working[path as "shared.txt"] = incoming;
    }
    expect(working).toEqual({ "shared.txt": incoming, "untouched.txt": mine, "ignored.txt": mine, "skipped.txt": mine });
  });

  it.each([43, 383, 7149])("keeps each hand edit or sets it aside (seed %i)", (seed) => {
    const pick = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 30;
    };
    for (let sample = 0; sample < 256; sample++) {
      const base = ["A", "B", "C", "D"];
      const mine = base.map((line) => pick() < 2 ? line : "mine:" + line);
      const incoming = base.map((line) => {
        const change = pick();
        return change === 1 ? "mine:" + line : change === 2 ? "new:" + line : line;
      });
      const merge = base.map((line, i) => mine[i] === line ? incoming[i]! : mine[i]!);
      const clash = base.some((line, i) => mine[i] !== line && incoming[i] !== line && mine[i] !== incoming[i]);
      const blob = (lines: string[]) => lines.join("\n");
      const decision = decide({
        path: "random.txt", base: text(blob(base)), mine: text(blob(mine)), incoming: text(blob(incoming)),
        merge: clash ? { clean: false } : { clean: true, blob: blob(merge) },
      });
      if (decision.kind === "needsMerge") throw new Error("The test supplied a merge.");
      const result = decision.kind === "keep" ? blob(mine) : decision.kind === "merge" ? decision.blob : blob(incoming);
      expect([blob(incoming), blob(mine), blob(merge)]).toContain(result);
      for (let i = 0; i < base.length; i++) {
        if (mine[i] !== base[i] && decision.kind !== "setAside") expect(result.split("\n")[i]).toBe(mine[i]);
      }
      if (clash) expect(decision).toEqual(overlap);
    }
  });
});
