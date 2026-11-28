import { query } from "@tokamak/sdk";

export const read = query({ handler: (ctx) => `Hello, ${ctx.auth.user.name}!` });
