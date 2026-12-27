/**
 * A copy tab is one computer's chat of its owner. Traycer cloud holds a chat
 * under an id that the same person's chat of another computer may also have.
 */
import {
  installPublishedChatTileHooks,
  mockUseChatReplicaRead,
  mountPublishedChatCanvas,
  replicaAbsent,
  runtime,
} from "./published-chat-tile-test-support";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";

installPublishedChatTileHooks(() => ({ seedOwnerRecord: false }));

describe("a copy the cloud answers with another computer's chat", () => {
  const canvas = mountPublishedChatCanvas();

  beforeEach(async () => {
    canvas.createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    mockUseChatReplicaRead.mockReturnValue(replicaAbsent());
  });

  /** Has the cloud name `ownerHostId` as the computer of the chat it serves. */
  function cloudAnswersFor(ownerHostId: string): ReadonlyArray<unknown> {
    const messenger = runtime.messenger;
    if (messenger === null) throw new Error("expected the test host");
    const request = messenger.request.bind(messenger);
    const answered: unknown[] = [];
    const spy = vi
      .spyOn(messenger, "request")
      .mockImplementation(async (method, params, options) => {
        const answer = await request(method, params, options);
        if (method !== "epic.resolveCloudChatHead" || !("chat" in answer))
          return answer;
        const chat = answer.chat;
        if (chat === null || typeof chat !== "object") return answer;
        answered.push(ownerHostId);
        return { ...answer, chat: { ...chat, ownerHostId } };
      });
    onTestFinished(() => spy.mockRestore());
    return answered;
  }

  it.each([
    {
      tab: "the tab's chat is another computer's",
      savedOwnerHost: undefined,
      answeredFor: "the-persons-other-computer",
    },
    {
      tab: "a saved tab names no computer",
      savedOwnerHost: "",
      answeredFor: "host-1",
    },
  ])(
    "shows what a chat with no copy shows when $tab",
    async ({ savedOwnerHost, answeredFor }) => {
      const answered = cloudAnswersFor(answeredFor);
      const published = canvas.publishedCanvasChat("host-1");
      const node =
        savedOwnerHost === undefined
          ? published
          : { ...published, ownerHostId: savedOwnerHost };
      canvas.openCanvasChat(node);
      canvas.renderCanvas();
      await advanceLegendListTime(0);
      await advanceLegendListTime(1_000);

      expect(screen.queryByText("here is the change")).toBeNull();
      expect(screen.getByTestId("published-chat-notice").textContent).toContain(
        "Not published yet",
      );
      expect(answered.length).toBeGreaterThan(0);
    },
  );
});
