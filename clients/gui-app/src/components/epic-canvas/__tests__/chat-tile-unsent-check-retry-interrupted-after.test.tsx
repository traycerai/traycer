import "./chat-tile-evicted-send-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  acknowledgeSend,
  retryAfterCheck,
} from "./chat-tile-unsent-check-retry-support";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { openOlderTail } from "./chat-tile-unsent-check-range-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  putInComposer,
  sendFramesOf,
} from "./chat-tile-evicted-send-support";

const PERSON_TYPED_DRAFT = "keep this new note";

it("checks A by id after B left and preserves text typed during reconnect", async () => {
  const { stream, first, retry, sends } = await retryAfterCheck();
  act(() => acknowledgeSend(stream, retry));
  const expected = [FIRST_TEXT, FIRST_TEXT, SECOND_TEXT];
  await waitFor(() => expect(sends()).toEqual(expected));
  const b = sendFramesOf(stream)[2];
  act(() => acknowledgeSend(stream, b));
  act(() => {
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    putInComposer(PERSON_TYPED_DRAFT);
  });
  const before = stream.sent.length;
  openOlderTail(stream, first, false);
  const checks = () =>
    stream.sent.slice(before).filter((frame) => frame.kind === "checkSend");
  await waitFor(() => expect(checks()).toHaveLength(2));
  expect(checks().map((frame) => frame.target)).toEqual(
    expect.arrayContaining(
      [retry, b].map(({ messageId, clientActionId }) => ({
        messageId,
        clientActionId,
      })),
    ),
  );
  for (const check of checks()) {
    expect(readUnsentMessage(check.target.messageId)?.unconfirmedActionId).toBe(
      check.target.clientActionId,
    );
    act(() =>
      stream.callbacks.onSendStatus?.({
        ...check,
        kind: "sendStatus",
        status: "accepted",
      }),
    );
    await waitFor(() =>
      expect(readUnsentMessage(check.target.messageId)).toBeNull(),
    );
  }
  expect(sends()).toEqual(expected);
  expect(screen.getByTestId("composer-editor").textContent).not.toContain(
    FIRST_TEXT,
  );
  expect(screen.getByTestId("composer-editor").textContent).toContain(
    PERSON_TYPED_DRAFT,
  );
});
