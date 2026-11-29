import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const workspace = fileURLToPath(new URL("../../", import.meta.url));
export const tokamaqDir = resolve(workspace, process.env.TOKAMAQ_DIR || "../tokamaq");
export const testTemp = process.env.TOKAMAQ_TEST_TEMP || realpathSync(tmpdir());
export const testModules = join(workspace, "node_modules");
export const testBuilder = join(testModules, "@tokamaq/build/src/build.ts");
export const testServerConfig = join(testModules, "@tokamaq/sdk/tsconfig.plugin-server.json");
export const testWindowConfig = join(testModules, "@tokamaq/sdk/tsconfig.plugin-window.json");

export function isRunner(binary) {
  return (process.env.TOKAMAQ_TEST_RUNNER_BIN && binary === process.env.TOKAMAQ_TEST_RUNNER_BIN) ||
    basename(binary).startsWith("tokamaq-runner");
}
