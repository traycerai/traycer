import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import {
  readUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  teardownEvictedSendFixture,
  resetEvictedSendFixture,
  SECOND_TEXT,
  sendFramesOf,
  streams,
  textInContent,
} from "./chat-tile-evicted-send-support";
import {
  openOlderMessage,
  reconnectWithOlderMessage,
} from "./chat-tile-unsent-check-range-support";

type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;
const warning = "Couldn't check whether this was sent.";

function retry(): void {
  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
}

function acknowledge(
  stream: (typeof streams)[number],
  frame: SendFrame,
  status: "accepted" | "rejected",
): void {
  act(() => {
    stream.callbacks.onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: frame.epicId,
      chatId: frame.chatId,
      clientActionId: frame.clientActionId,
      action: "send",
      status,
      reason: status === "rejected" ? "Host refused retry" : null,
      code: status === "rejected" ? "not-owner" : null,
      backgroundStopTaskIds: [],
      token: null,
    });
  });
}

async function refused() {
  const { stream, first } = await reconnectWithOlderMessage(false);

  retry();
  await waitFor(() =>
    expect(
      sendFramesOf(stream).filter(
        (frame) => frame.messageId === first.messageId,
      ),
    ).toHaveLength(2),
  );
  const firstRetry = [...sendFramesOf(stream)]
    .reverse()
    .find((frame) => frame.messageId === first.messageId);
  if (!firstRetry) throw new Error("Expected first retry frame");
  acknowledge(stream, firstRetry, "rejected");
  await waitFor(() => {
    expect(readUnsentMessage(first.messageId)).toMatchObject({
      reason: "Host refused retry",
    });
  });
  const refusedOffer = readUnsentMessage(first.messageId);
  expect(refusedOffer?.unconfirmedActionId).toBeUndefined();

  const button = await screen.findByRole("button", {
    name: "Retry unsent message",
  });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.unsentMessages),
    first.messageId,
  );
  return { stream, first, firstRetry, button, key };
}

async function restart(key: string) {
  const stored = localStorage.getItem(key);
  teardownEvictedSendFixture();
  resetEvictedSendFixture();
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  if (stored !== null) localStorage.setItem(key, stored);
  await useUnsentMessageStore.persist.rehydrate();
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  return streams[0];
}

it("checks the new action after a refused retry and a restart, then retires it from older history", async () => {
  const { stream, first, firstRetry, button, key } = await refused();
  fireEvent.click(button);

  await waitFor(() =>
    expect(
      sendFramesOf(stream).filter(
        (frame) => frame.messageId === first.messageId,
      ),
    ).toHaveLength(3),
  );
  const secondRetry = [...sendFramesOf(stream)]
    .reverse()
    .find((frame) => frame.messageId === first.messageId);
  if (!secondRetry) throw new Error("Expected second retry frame");
  expect(secondRetry.clientActionId).not.toBe(firstRetry.clientActionId);
  acknowledge(stream, secondRetry, "accepted");

  await waitFor(() =>
    expect(
      sendFramesOf(stream).filter(
        (frame) => textInContent(frame.content) === SECOND_TEXT,
      ),
    ).toHaveLength(1),
  );

  const persisted = readUnsentMessage(first.messageId);
  expect(persisted).not.toBeNull();
  const reopened = await restart(key);
  expect(readUnsentMessage(first.messageId)).toMatchObject({
    messageId: first.messageId,
    unconfirmedActionId: secondRetry.clientActionId,
    reason: null,
  });
  expect(readUnsentMessage(first.messageId)).toEqual(persisted);

  reopened.sendCheckProtocolSupported = true;
  act(() =>
    reopened.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  const beforeReopen = reopened.sent.length;
  const { load } = await openOlderMessage(reopened, first, false, true);
  const checks = reopened.sent
    .slice(beforeReopen)
    .filter((frame) => frame.kind === "checkSend");
  expect(checks).toHaveLength(1);
  expect(checks[checks.length - 1]?.target).toEqual({
    messageId: first.messageId,
    clientActionId: secondRetry.clientActionId,
  });

  // The fresh tail omits A; the older range includes it. Leave checkSend silent.
  load();
  await waitFor(() => expect(readUnsentMessage(first.messageId)).toBeNull());
  expect(screen.queryByText(warning)).toBeNull();
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  const again = await restart(key);
  expect(sendFramesOf(again)).toEqual([]);
  expect(readUnsentMessage(first.messageId)).toBeNull();
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
});

it("does not dispatch when the in-flight retry offer cannot be persisted", async () => {
  const { stream, first, button, key: storageKey } = await refused();
  const refusedStorageValue = localStorage.getItem(storageKey);
  expect(refusedStorageValue).not.toBeNull();
  const originalSetItem = Storage.prototype.setItem.bind(localStorage);
  const failure = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (this === localStorage && key === storageKey)
        throw new Error("retry offer write refused");
      return originalSetItem(key, value);
    });
  try {
    fireEvent.click(button);
    await waitFor(() =>
      expect(failure).toHaveBeenCalledWith(storageKey, expect.any(String)),
    );
    expect(
      sendFramesOf(stream).filter(
        (frame) => frame.messageId === first.messageId,
      ),
    ).toHaveLength(2);
    expect(localStorage.getItem(storageKey)).toBe(refusedStorageValue);
  } finally {
    failure.mockRestore();
  }
});
