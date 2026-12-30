import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import {
  acknowledgeSend,
  retryAfterCheck,
} from "./chat-tile-unsent-check-retry-support";
import { openOlderTail } from "./chat-tile-unsent-check-range-support";
import { FIRST_TEXT, SECOND_TEXT } from "./chat-tile-evicted-send-support";

it.each(["before", "after"])(
  "remembers A in older history %s its retry ACK when the next tail omits A",
  async (order) => {
    const { first, stream, load, retry, sends } = await retryAfterCheck();
    if (order === "before") load();
    act(() => acknowledgeSend(stream, retry));
    if (order === "after") load();
    await waitFor(() => expect(readUnsentMessage(first.messageId)).toBeNull());
    const expected = [FIRST_TEXT, FIRST_TEXT, SECOND_TEXT];
    await waitFor(() => expect(sends()).toEqual(expected));
    const before = stream.sent.length;
    act(() =>
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    openOlderTail(stream, first, false);
    await settleLegendList();
    const editor = screen.getByTestId("composer-editor");
    const initial = editor.textContent;
    fireEvent.keyDown(editor, { key: "Enter" });
    await settleLegendList();
    expect(initial).not.toContain(FIRST_TEXT);
    expect(sends()).toEqual(expected);
    expect(readUnsentMessage(first.messageId)).toBeNull();
    expect(
      stream.sent
        .slice(before)
        .filter(
          (frame) =>
            frame.kind === "checkSend" &&
            frame.target.messageId === first.messageId,
        ),
    ).toEqual([]);
  },
);
