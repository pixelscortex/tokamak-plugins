import { definePlugin } from "@tokamak/sdk";

export default definePlugin({
  id: "code-sync",
  version: "0.1.0",
  name: "Code sync",
  description: "Gives thread members their own copy of the project.",
  depends: ["chat", "ai", "code"],
  permissions: [],
});
