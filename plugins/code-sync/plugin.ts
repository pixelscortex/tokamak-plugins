import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "code-sync",
  version: "0.1.2",
  name: "Code sync",
  description: "Gives thread members their own copy of the project.",
  depends: ["chat", "ai", "code"],
  permissions: ["env:TOKAMAQ_SYNC_MAX_FILE_BYTES", "env:TOKAMAQ_CODE_SYNC_TEST_PAUSE"],
});
