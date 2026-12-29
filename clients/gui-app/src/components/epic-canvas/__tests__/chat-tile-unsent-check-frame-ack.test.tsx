import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { reconnectWithOlderMessage } from "./chat-tile-unsent-check-range-support";
import { sendFramesOf } from "./chat-tile-evicted-send-support";

it("keeps A's saved retry after its frame acknowledgement", async () => {
  const { stream, first } = await reconnectWithOlderMessage(false);
  const savedA = readUnsentMessage(first.messageId);
  expect(savedA).not.toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
  await waitFor(() => {
    expect(
      sendFramesOf(stream).filter(
        (frame) => frame.messageId === first.messageId,
      ),
    ).toHaveLength(2);
  });
  const retry = [...sendFramesOf(stream)]
    .reverse()
    .find((frame) => frame.messageId === first.messageId);
  if (retry === undefined) throw new Error("Expected A's retry frame");

  act(() => {
    stream.callbacks.onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: retry.epicId,
      chatId: retry.chatId,
      clientActionId: retry.clientActionId,
      action: "send",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
  });

  expect(readUnsentMessage(first.messageId)).toEqual(savedA);
  expect(
    sendFramesOf(stream).filter((frame) => frame.messageId === first.messageId),
  ).toHaveLength(2);
});
