import { LocalReloadTimeout, type Id, type TokamaqClient } from "@tokamaq/sdk";
import { expect, test, vi } from "vitest";
import { runLocalTurn } from "../src/client/lib/local-turn";

test("a normally completed turn produces no reload warning when its result was lost", async () => {
  const action = vi.fn().mockRejectedValue(new LocalReloadTimeout());
  const mutation = vi.fn().mockResolvedValue("ended");
  const client = { action, mutation } as unknown as TokamaqClient;

  await expect(
    runLocalTurn(client, {
      threadId: "chat/threads:fixture" as Id<"threads">,
      messageId: "message",
      folder: "/fixture",
      agentId: "agent",
    }),
  ).resolves.toBeUndefined();
  expect(mutation).toHaveBeenCalledWith(expect.anything(), {
    messageId: "message",
    replyToken: action.mock.calls[0][1].replyToken,
  });
});
