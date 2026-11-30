import { contract, type Failure, type JsonValue } from "@tokamaq/sdk";
import type * as ai from "plugin:ai/contracts";

/** Runs on the turn's device before Code takes the before snapshot. A failure stops the turn. */
export interface FolderHooks {
  prepare?(turn: ai.TurnInfo): Promise<void | Failure<string, JsonValue>>;
}

export const folderHooks = contract<FolderHooks>("folderHooks", { on: "caller", dataMethods: true });
