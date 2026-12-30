import "./chat-tile-evicted-send-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  acknowledgeSend,
  retryAfterCheck,
} from "./chat-tile-unsent-check-retry-support";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { openOlderMessage } from "./chat-tile-unsent-check-range-support";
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
  const { stream: reopened } = await openOlderMessage(
    stream,
    first,
    false,
    false,
  );
  const checks = reopened.sent
    .slice(before)
    .filter((frame) => frame.kind === "checkSend");
  const checkA = checks.find(
    (frame) => frame.target.messageId === first.messageId,
  );
  if (!checkA) throw new Error("Expected A's checkSend after reconnect");
  expect(checkA.target.clientActionId).toBe(retry.clientActionId);
  act(() => {
    reopened.callbacks.onSendStatus?.({
      ...checkA,
      kind: "sendStatus",
      status: "accepted",
    });
  });

  await waitFor(() => expect(readUnsentMessage(first.messageId)).toBeNull());
  expect(sends()).toEqual(expected);
  expect(screen.getByTestId("composer-editor").textContent).not.toContain(
    FIRST_TEXT,
  );
  expect(screen.getByTestId("composer-editor").textContent).toContain(
    PERSON_TYPED_DRAFT,
  );
});
