import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  readUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  putInComposer,
  resetEvictedSendFixture,
  teardownEvictedSendFixture,
  streams,
  sendFramesOf,
} from "./chat-tile-evicted-send-support";
import { openOlderTail } from "./chat-tile-unsent-check-range-support";
import { acknowledgeSend } from "./chat-tile-unsent-check-retry-support";
it.each([true, false])(
  "asks about the original attempt in a new session (ACK %s)",
  async (acked) => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    putInComposer(FIRST_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    const [first] = sendFramesOf(stream);
    if (acked) act(() => acknowledgeSend(stream, first));
    act(() =>
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    teardownEvictedSendFixture();
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.unsentMessages),
      first.messageId,
    );
    const stored = localStorage.getItem(key);
    resetEvictedSendFixture();
    useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
    if (stored !== null) localStorage.setItem(key, stored);
    await useUnsentMessageStore.persist.rehydrate();
    expect(readUnsentMessage(first.messageId)).toMatchObject({
      unconfirmedActionId: first.clientActionId,
      reason: null,
    });
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const next = streams[0];
    next.sendCheckProtocolSupported = true;
    act(() =>
      next.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    const before = next.sent.length;
    openOlderTail(next, first, false);
    const checks = next.sent
      .slice(before)
      .filter((frame) => frame.kind === "checkSend");
    expect(checks.map((f) => f.target)).toEqual([
      { messageId: first.messageId, clientActionId: first.clientActionId },
    ]);
    act(() =>
      next.callbacks.onSendStatus?.({
        ...checks[0],
        kind: "sendStatus",
        status: "unknown",
      }),
    );
    expect(readUnsentMessage(first.messageId)?.unconfirmedActionId).toBe(
      first.clientActionId,
    );
    const editor = screen.getByTestId("composer-editor");
    expect(editor.textContent).not.toContain(FIRST_TEXT);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(sendFramesOf(next)).toEqual([]);
  },
);
