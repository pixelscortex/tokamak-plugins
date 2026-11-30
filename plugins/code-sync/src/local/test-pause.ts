/// <reference types="node" />
import type { CallerActionContext } from "@tokamaq/sdk";
import { lstat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function pauseCatchUp(
  ctx: CallerActionContext, root: string, phase: "download" | "update", signal: CallerActionContext["signal"],
) {
  if (await ctx.env("TOKAMAQ_CODE_SYNC_TEST_PAUSE").catch(() => null) !== phase) return;
  const gate = join(root, ".git", "catch-up-" + phase);
  await writeFile(gate + "-started", "");
  while (!signal.aborted) {
    if (await lstat(gate).catch(() => undefined)) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error("Code update cancelled.");
}
