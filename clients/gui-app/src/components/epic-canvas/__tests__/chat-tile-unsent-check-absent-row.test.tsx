import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  withdrawUnsentMessage,
  useUnsentMessageStore,
  readUnsentMessage,
} from "@/stores/chats/unsent-message-store";
import {
  acknowledgeSend,
  retryAfterCheck,
} from "./chat-tile-unsent-check-retry-support";
import { openOlderTail } from "./chat-tile-unsent-check-range-support";
import { FIRST_TEXT, SECOND_TEXT } from "./chat-tile-evicted-send-support";

it.each(["missing", "withdrawn"])(
  "does not restore a retry whose row is %s",
  async (state) => {
    const { stream, first, retry, sends } = await retryAfterCheck();
    act(() => {
      acknowledgeSend(stream, retry);
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    await settleLegendList();
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.unsentMessages),
      first.messageId,
    );
    if (state === "withdrawn") {
      act(() => withdrawUnsentMessage(first.messageId));
      expect(localStorage.getItem(key)).toBe("null");
    } else {
      localStorage.removeItem(key);
      await act(async () => {
        await useUnsentMessageStore.persist.rehydrate();
      });
      expect(localStorage.getItem(key)).toBeNull();
    }
    expect(readUnsentMessage(first.messageId)).toBeNull();
    const before = stream.sent.length;
    openOlderTail(stream, first, false);
    await settleLegendList();
    const editor = screen.getByTestId("composer-editor");
    expect.soft(editor.textContent).not.toContain(FIRST_TEXT);
    const checks = stream.sent
      .slice(before)
      .filter((f) => f.kind === "checkSend");
    if (state === "withdrawn") {
      expect(checks).toEqual([]);
      expect(readUnsentMessage(first.messageId)).toBeNull();
      expect(localStorage.getItem(key)).toBe("null");
    } else {
      expect(checks.map((f) => f.target)).toEqual([
        { messageId: first.messageId, clientActionId: retry.clientActionId },
      ]);
      expect(readUnsentMessage(first.messageId)?.unconfirmedActionId).toBe(
        retry.clientActionId,
      );
      act(() =>
        stream.callbacks.onSendStatus?.({
          ...checks[0],
          kind: "sendStatus",
          status: "accepted",
        }),
      );
      await waitFor(() =>
        expect(readUnsentMessage(first.messageId)).toBeNull(),
      );
    }
    await waitFor(() =>
      expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT, SECOND_TEXT]),
    );
    fireEvent.keyDown(editor, { key: "Enter" });
    await settleLegendList();
    expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT, SECOND_TEXT]);
  },
);
