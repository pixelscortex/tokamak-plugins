import { createApi, type FunctionReference } from "@tokamak/sdk";

/** The fields of ai's turn rows that code-sync's window reads. */
export interface TurnRow {
  readonly _id: string;
  readonly replyId?: string;
  readonly stoppingAt?: number;
}

/** ai's public turn queries; the window reads them by name, as code's window does. */
export const ai = createApi<{
  turns: {
    list: FunctionReference<"query", { threadId: string }, TurnRow[]>;
    active: FunctionReference<"query", { threadId: string }, TurnRow | null>;
  };
}>("ai", ["turns:list", "turns:active"]);
