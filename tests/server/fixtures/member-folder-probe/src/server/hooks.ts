/// <reference types="node" />
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { action, provide } from "@tokamak/sdk";
import { turnHooks, type TurnInfo } from "plugin:ai/contracts";

export const hooks = provide(turnHooks, {
  after: action({
    on: "caller",
    handler: async (_ctx, { folder, turnId }: TurnInfo) =>
      writeFile(join(folder, `after-${turnId.split(":").at(-1)}`), turnId),
  }),
});
