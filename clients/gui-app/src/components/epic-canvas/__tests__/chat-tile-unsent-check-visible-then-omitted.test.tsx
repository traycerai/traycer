import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { asSnapshotMessage } from "./chat-tile-reconnect-delivery-support";
import { acknowledgeSend } from "./chat-tile-unsent-check-retry-support";
import { openOlderTail } from "./chat-tile-unsent-check-range-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStreamInTurn,
  putInComposer,
  sendFramesOf,
  snapshotMessages,
  streams,
} from "./chat-tile-evicted-send-support";

it.each([true, false])(
  "remembers A from a running snapshot when a later idle tail omits it (ACK %s)",
  async (acked) => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    stream.sendCheckProtocolSupported = true;
    putInComposer(FIRST_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    const [first] = sendFramesOf(stream);
    if (acked) act(() => acknowledgeSend(stream, first));
    const disconnect = () =>
      act(() =>
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
    disconnect();
    snapshotMessages.push(asSnapshotMessage(first));
    openStreamInTurn(stream, ADMITTED_SAVED_CREATOR_ACCESS, {
      managedCommands: undefined,
      ownerUserId: TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
      turn: "streaming",
    });
    snapshotMessages.length = 0;
    disconnect();
    const before = stream.sent.length;
    openOlderTail(stream, first, false);
    await settleLegendList();
    const editor = screen.getByTestId("composer-editor");
    const initial = editor.textContent;
    fireEvent.keyDown(editor, { key: "Enter" });
    await settleLegendList();
    expect.soft(initial).not.toContain(FIRST_TEXT);
    expect(sendFramesOf(stream)).toEqual([first]);
    expect(
      stream.sent.slice(before).filter((frame) => frame.kind === "checkSend"),
    ).toEqual([]);
    expect(readUnsentMessage(first.messageId)).toBeNull();
  },
);
