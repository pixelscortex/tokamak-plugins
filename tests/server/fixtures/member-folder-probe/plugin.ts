import { definePlugin } from "@tokamak/sdk";

// Supplies device folders set by the ai-turns driver.
export default definePlugin({ id: "member-folder-probe", version: "1.0.0", depends: ["chat", "ai"] });
