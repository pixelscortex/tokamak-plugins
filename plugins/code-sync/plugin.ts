import { definePlugin } from "@tokamak/sdk";

export default definePlugin({
  id: "code-sync",
  version: "0.1.1",
  name: "Code sync",
  description: "Gives thread members their own copy of the project.",
  depends: ["chat", "ai", "code"],
  permissions: ["env:TOKAMAK_SYNC_MAX_FILE_BYTES", "env:TOKAMAK_CODE_SYNC_FILES", "env:TOKAMAK_CODE_SYNC_TEST_PAUSE"],
});
