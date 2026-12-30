import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  acceptedOrdinarySend,
  warning,
} from "./chat-tile-unsent-check-retry-support";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  openOlderTail,
  openOlderMessage,
} from "./chat-tile-unsent-check-range-support";
import { FIRST_TEXT, sendFramesOf } from "./chat-tile-evicted-send-support";

it("uses the original check target, never resends on untouched Enter, and retires A on an accepted check", async () => {
  const { stream, first } = await acceptedOrdinarySend();
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  const before = stream.sent.length;
  openOlderTail(stream, first, false);
  await settleLegendList();
  const editor = screen.getByTestId("composer-editor");
  const untouched = editor.textContent;
  fireEvent.keyDown(editor, { key: "Enter" });
  await settleLegendList();
  expect.soft(untouched).not.toContain(FIRST_TEXT);
  expect(sendFramesOf(stream)).toEqual([first]);
  const checks = stream.sent
    .slice(before)
    .filter((frame) => frame.kind === "checkSend");
  expect(checks).toHaveLength(1);
  const [check] = checks;
  expect(check.target).toEqual({
    messageId: first.messageId,
    clientActionId: first.clientActionId,
  });

  act(() =>
    stream.callbacks.onSendStatus?.({
      ...check,
      kind: "sendStatus",
      status: "accepted",
    }),
  );
  await waitFor(() => expect(readUnsentMessage(first.messageId)).toBeNull());
  expect(screen.queryByText(warning)).toBeNull();
  expect(screen.getByTestId("composer-editor").textContent).toBe("");
  expect(sendFramesOf(stream)).toEqual([first]);
});

it("retires an ACKed ordinary send when late history contains A", async () => {
  const { stream, first } = await acceptedOrdinarySend();
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  const before = stream.sent.length;
  const { load } = await openOlderMessage(stream, first, false, false);
  const checks = stream.sent
    .slice(before)
    .filter((frame) => frame.kind === "checkSend");
  expect(checks.map((frame) => frame.target)).toEqual([
    { messageId: first.messageId, clientActionId: first.clientActionId },
  ]);
  expect(readUnsentMessage(first.messageId)).toMatchObject({
    messageId: first.messageId,
    unconfirmedActionId: first.clientActionId,
    reason: null,
  });

  load();
  await waitFor(() => expect(readUnsentMessage(first.messageId)).toBeNull());
  expect(screen.queryByText(warning)).toBeNull();
  expect(screen.getByTestId("composer-editor").textContent).toBe("");
  expect(sendFramesOf(stream)).toEqual([first]);
});
