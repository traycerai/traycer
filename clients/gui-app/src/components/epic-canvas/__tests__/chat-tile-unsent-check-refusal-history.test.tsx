import "./chat-tile-evicted-send-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { retryAfterCheck } from "./chat-tile-unsent-check-retry-support";
import { FIRST_TEXT, SECOND_TEXT } from "./chat-tile-evicted-send-support";

it.each(["before", "after"])(
  "retires A when history shows the message %s its retry refusal",
  async (order) => {
    const { stream, first, retry, load, sends } = await retryAfterCheck();
    if (order === "before") {
      load();
      await waitFor(() =>
        expect(readUnsentMessage(first.messageId)).toBeNull(),
      );
    }
    act(() =>
      stream.callbacks.onActionAck({
        kind: "actionAck",
        action: "send",
        hasBinaryPayload: false,
        epicId: retry.epicId,
        chatId: retry.chatId,
        clientActionId: retry.clientActionId,
        status: "rejected",
        reason: "Host refused",
        token: null,
        code: null,
        backgroundStopTaskIds: [],
      }),
    );
    if (order === "after") {
      await waitFor(() =>
        expect(readUnsentMessage(first.messageId)?.reason).toBe("Host refused"),
      );
      load();
    }
    await settleLegendList();
    await waitFor(() =>
      expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT, SECOND_TEXT]),
    );
    await waitFor(() => expect(readUnsentMessage(first.messageId)).toBeNull());
    expect(
      screen.queryByRole("button", { name: "Retry unsent message" }),
    ).toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).not.toContain(
      FIRST_TEXT,
    );
  },
);
