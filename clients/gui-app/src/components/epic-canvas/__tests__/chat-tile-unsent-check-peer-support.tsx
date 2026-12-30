import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  HOST_ID,
  SAVED_CREATOR_USER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { asSnapshotMessage } from "./chat-tile-reconnect-delivery-support";
import {
  openOlderTail,
  reconnectWithOlderMessage,
} from "./chat-tile-unsent-check-range-support";
import {
  acknowledgeSend,
  warning,
} from "./chat-tile-unsent-check-retry-support";

export function peerRetirement(acked: boolean) {
  it.each(["snapshot", "accepted receipt"] as const)(
    `peer %s confirms the retry ${acked ? "after" : "before"} ACK and before reopen`,
    async (evidence) => {
      const { stream, first } = await reconnectWithOlderMessage(false);
      fireEvent.click(screen.getByRole("button", { name: "Send again" }));
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
      const retry = sendFramesOf(stream)[1];
      expect(retry.messageId).toBe(first.messageId);
      act(() => {
        if (acked) acknowledgeSend(stream, retry);
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      });
      expect(readUnsentMessage(first.messageId)?.unconfirmedActionId).toBe(
        retry.clientActionId,
      );

      await settleLegendList();
      const identity = {
        ...CHAT_ADDRESS,
        hostId: HOST_ID,
        snapshotHostId: HOST_ID,
        userId: SAVED_CREATOR_USER_ID,
      };
      const peer = createLegacyChatSessionHarness(identity);
      try {
        peer.enableSendCheck?.();
        const callbacks = peer.callbacks();
        act(() =>
          emitLegacySnapshot(
            {
              ...callbacks,
              onSnapshot(frame) {
                if (evidence === "snapshot") {
                  frame.snapshot.chat.messages.push(asSnapshotMessage(retry));
                }
                callbacks.onSnapshot(frame);
              },
            },
            identity,
            { pendingFallback: undefined, pendingReturn: undefined },
          ),
        );
        if (evidence === "accepted receipt") {
          const saved = readUnsentMessage(first.messageId);
          expect(saved).toMatchObject({
            messageId: first.messageId,
            unconfirmedActionId: retry.clientActionId,
          });
          if (!saved) throw Error("Missing saved retry");
          peer.handle.sendChecks?.checkRows([saved]);
          const check = peer.sent.find((frame) => frame.kind === "checkSend");
          expect(check?.kind).toBe("checkSend");
          if (check?.kind !== "checkSend")
            throw new Error("Missing peer checkSend");
          expect(check.target).toEqual({
            messageId: first.messageId,
            clientActionId: retry.clientActionId,
          });
          act(() =>
            callbacks.onSendStatus?.({
              ...check,
              kind: "sendStatus",
              status: "accepted",
            }),
          );
        }
        await waitFor(() =>
          expect(readUnsentMessage(first.messageId)).toBeNull(),
        );
      } finally {
        peer.handle.dispose();
      }

      expect(sendFramesOf(stream)).toHaveLength(2);
      const before = stream.sent.length;
      openOlderTail(stream, first, false);
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(3));
      expect(screen.queryByText(warning)).toBeNull();
      expect(readUnsentMessage(first.messageId)).toBeNull();
      const frames = sendFramesOf(stream);
      expect(frames.map((frame) => textInContent(frame.content))).toEqual([
        FIRST_TEXT,
        FIRST_TEXT,
        SECOND_TEXT,
      ]);
      expect(frames[0].messageId).toBe(first.messageId);
      expect(frames[1].messageId).toBe(first.messageId);
      expect(frames[2].messageId).not.toBe(first.messageId);

      const editor = screen.getByTestId("composer-editor");
      const untouched = editor.textContent;
      act(() => acknowledgeSend(stream, frames[2]));
      fireEvent.keyDown(editor, { key: "Enter" });
      await settleLegendList();
      expect.soft(untouched).not.toContain(FIRST_TEXT);
      expect(sendFramesOf(stream)).toEqual(frames);
      expect(
        stream.sent.slice(before).filter((frame) => frame.kind === "checkSend"),
      ).toEqual([]);
      expect(editor.textContent).not.toContain(FIRST_TEXT);
      expect(screen.queryByText(warning)).toBeNull();
    },
  );
}
