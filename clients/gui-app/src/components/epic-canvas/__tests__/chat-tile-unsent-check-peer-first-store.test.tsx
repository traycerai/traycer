import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  openStream,
  sendFramesOf,
  snapshotMessages,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { asSnapshotMessage } from "./chat-tile-reconnect-delivery-support";
import { warning } from "./chat-tile-unsent-check-retry-support";
import { reconnectWithOlderMessage } from "./chat-tile-unsent-check-range-support";

it("first-store snapshot confirms A without an ACK before reconnect", async () => {
  const { stream, first } = await reconnectWithOlderMessage(false);
  expect(sendFramesOf(stream)).toHaveLength(1);
  expect(readUnsentMessage(first.messageId)).not.toBeNull();

  snapshotMessages.push(asSnapshotMessage(first));
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  openStream(
    stream,
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
  );

  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
  expect(
    sendFramesOf(stream).map((frame) => textInContent(frame.content)),
  ).toEqual([FIRST_TEXT, SECOND_TEXT]);
  expect(sendFramesOf(stream)[0].messageId).toBe(first.messageId);
  expect(readUnsentMessage(first.messageId)).toBeNull();
  expect(screen.queryByText(warning)).toBeNull();

  const editor = screen.getByTestId("composer-editor");
  expect(editor.textContent).not.toContain(FIRST_TEXT);
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
  expect(editor.textContent).not.toContain(FIRST_TEXT);
  expect(screen.queryByText(warning)).toBeNull();
});
