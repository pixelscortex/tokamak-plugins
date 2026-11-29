/// <reference types="node" />
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { action, provide } from "@tokamaq/sdk";
import { turnHooks, type TurnInfo } from "plugin:ai/contracts";

const probe = (folder: string) => /^note-probe-/.test(basename(folder));

export const hooks = provide(turnHooks, {
  before: action({
    on: "caller",
    handler: async (_ctx, { folder }: TurnInfo) => {
      if (probe(folder)) await writeFile(join(folder, "before"), "note from the provider");
    },
  }),
  note: action({
    on: "caller",
    handler: async (_ctx, { folder }: TurnInfo) => {
      if (!probe(folder)) return;
      if (basename(folder) === "note-probe-throws") throw new Error("The test note threw.");
      return readFile(join(folder, "before"), "utf8");
    },
  }),

  after: action({
    on: "caller",
    handler: async (_ctx, { folder, turnId }: TurnInfo) =>
      writeFile(join(folder, `after-${turnId.split(":").at(-1)}`), turnId),
  }),
});
