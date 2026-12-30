import "./chat-tile-evicted-send-stubs";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import {
  acknowledgeSend,
  retryAfterCheck,
} from "./chat-tile-unsent-check-retry-support";
import { openOlderTail } from "./chat-tile-unsent-check-range-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
} from "./chat-tile-evicted-send-support";

it("checks A after disconnect before B leaves, then sends B once without restoring A", async () => {
  const { stream, first, saved, retry, sends } = await retryAfterCheck();
  act(() => {
    acknowledgeSend(stream, retry);
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  expect(sendFramesOf(stream)).toHaveLength(2);
  const afterAck = readUnsentMessage(first.messageId);
  const before = stream.sent.length;
  openOlderTail(stream, first, false);
  await settleLegendList();
  // Exercise Enter even if the ACK incorrectly dropped the offer and no check went out.
  const checks = stream.sent
    .slice(before)
    .filter((frame) => frame.kind === "checkSend");
  act(() => {
    for (const receipt of checks)
      stream.callbacks.onSendStatus?.({
        ...receipt,
        kind: "sendStatus",
        status: "accepted",
      });
  });

  const expected = [FIRST_TEXT, FIRST_TEXT, SECOND_TEXT];
  await waitFor(() => expect(sends()).toEqual(expected));
  expect(readUnsentMessage(first.messageId)).toBeNull();
  const b = sendFramesOf(stream)[2];
  expect(b.messageId).not.toBe(first.messageId);
  act(() => acknowledgeSend(stream, b));
  const untouched = screen.getByTestId("composer-editor").textContent;
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await settleLegendList();
  expect.soft(untouched).not.toContain(FIRST_TEXT);
  expect(sends()).toEqual(expected);
  expect(afterAck).toEqual(saved);
  expect(checks.map((check) => check.target)).toEqual([
    {
      messageId: first.messageId,
      clientActionId: retry.clientActionId,
    },
  ]);
  expect(screen.getByTestId("composer-editor").textContent).not.toContain(
    FIRST_TEXT,
  );
});
