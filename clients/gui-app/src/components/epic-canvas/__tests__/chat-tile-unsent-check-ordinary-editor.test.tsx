import "./chat-tile-evicted-send-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  acceptedOrdinarySend,
  warning,
} from "./chat-tile-unsent-check-retry-support";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { openOlderMessage } from "./chat-tile-unsent-check-range-support";
import {
  SECOND_TEXT,
  putInComposer,
  sendFramesOf,
} from "./chat-tile-evicted-send-support";

it("keeps a newer draft after an accepted check retires ACKed A", async () => {
  const { stream, first } = await acceptedOrdinarySend();
  putInComposer(SECOND_TEXT);
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  await openOlderMessage(stream, first, false, false);
  const checks = stream.sent.filter((frame) => frame.kind === "checkSend");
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
  expect(screen.getByTestId("composer-editor").textContent).toContain(
    SECOND_TEXT,
  );
  expect(sendFramesOf(stream)).toEqual([first]);
});

it("does not hand A back or resend it when the reconnect has no check support", async () => {
  const { stream, first } = await acceptedOrdinarySend();
  putInComposer(SECOND_TEXT);
  stream.sendCheckProtocolSupported = false;
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  await openOlderMessage(stream, first, false, false);

  expect(stream.sent.filter((frame) => frame.kind === "checkSend")).toEqual([]);
  expect(readUnsentMessage(first.messageId)).toMatchObject({
    messageId: first.messageId,
    unconfirmedActionId: first.clientActionId,
    reason: null,
  });
  expect(screen.getByText(warning)).not.toBeNull();
  expect(screen.getByTestId("composer-editor").textContent).toContain(
    SECOND_TEXT,
  );
  expect(sendFramesOf(stream)).toEqual([first]);
});
