import { action } from "@tokamaq/sdk";

export const run = action({ handler: () => ({ ran: true, bun: "Bun" in globalThis }) });
