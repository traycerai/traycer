import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { acknowledgeSend } from "./chat-tile-unsent-check-retry-support";
import { openOlderTail } from "./chat-tile-unsent-check-range-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  putInComposer,
  sendFramesOf,
  streams,
} from "./chat-tile-evicted-send-support";

it.each(["accepted", "refused"] as const)(
  "keeps one recovery copy if the page comes back and the host says %s",
  async (outcome) => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    const editor = screen.getByTestId("composer-editor");
    putInComposer(FIRST_TEXT);
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    const [first] = sendFramesOf(stream);
    putInComposer(SECOND_TEXT);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(readUnsentMessage(first.messageId)?.unconfirmedActionId).toBe(
      first.clientActionId,
    );
    if (outcome === "accepted") {
      act(() => acknowledgeSend(stream, first));
      expect(readUnsentMessage(first.messageId)?.unconfirmedActionId).toBe(
        first.clientActionId,
      );
      stream.sendCheckProtocolSupported = true;
      act(() =>
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
      const before = stream.sent.length;
      openOlderTail(stream, first, false);
      const checks = stream.sent
        .slice(before)
        .filter((frame) => frame.kind === "checkSend");
      expect(checks.map((frame) => frame.target)).toEqual([
        { messageId: first.messageId, clientActionId: first.clientActionId },
      ]);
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
    } else {
      act(() =>
        stream.callbacks.onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: first.epicId,
          chatId: first.chatId,
          action: "send",
          clientActionId: first.clientActionId,
          status: "rejected",
          reason: "Host refused",
          code: null,
          token: null,
          backgroundStopTaskIds: [],
        }),
      );
      await waitFor(() =>
        expect(readUnsentMessage(first.messageId)?.reason).toBe("Host refused"),
      );
    }
    expect(editor.textContent).toContain(SECOND_TEXT);
    expect(editor.textContent).not.toContain(FIRST_TEXT);
    expect(sendFramesOf(stream)).toEqual([first]);
  },
);
