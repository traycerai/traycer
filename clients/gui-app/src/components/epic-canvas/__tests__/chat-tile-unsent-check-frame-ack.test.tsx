import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { reconnectWithOlderMessage } from "./chat-tile-unsent-check-range-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
  textInContent,
} from "./chat-tile-evicted-send-support";

it("keeps A saved and sends B once after the host acknowledges A's retry", async () => {
  const { stream, first, load } = await reconnectWithOlderMessage(false);
  const savedA = readUnsentMessage(first.messageId);
  expect(savedA).not.toBeNull();
  expect(screen.getByText("Sends after the message above.")).toBeTruthy();
  expect(
    sendFramesOf(stream).map((frame) => textInContent(frame.content)),
  ).toEqual([FIRST_TEXT]);

  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
  await waitFor(() => {
    expect(
      sendFramesOf(stream).filter(
        (frame) => frame.messageId === first.messageId,
      ),
    ).toHaveLength(2);
  });
  expect(screen.getByText("Sends after the message above.")).toBeTruthy();
  expect(sendFramesOf(stream)).toHaveLength(2);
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

  await waitFor(() => {
    expect(
      sendFramesOf(stream).filter(
        (frame) => frame.messageId !== first.messageId,
      ),
    ).toHaveLength(1);
  });
  expect(readUnsentMessage(first.messageId)).toEqual(savedA);
  expect(
    sendFramesOf(stream).filter((frame) => frame.messageId === first.messageId),
  ).toHaveLength(2);
  expect(
    sendFramesOf(stream).map((frame) => textInContent(frame.content)),
  ).toEqual([FIRST_TEXT, FIRST_TEXT, SECOND_TEXT]);

  const afterAck = sendFramesOf(stream);
  load();
  expect(sendFramesOf(stream)).toEqual(afterAck);
  expect(
    sendFramesOf(stream).filter((frame) => frame.messageId !== first.messageId),
  ).toHaveLength(1);
  expect(readUnsentMessage(first.messageId)).toBeNull();
});
