import { phone, pressSend } from "./chat-draft-tile-stop-support";
import {
  answerRefused,
  answerCreated,
  atNextRequest,
} from "./chat-draft-tile-after-send-support";
import { locks } from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { untilClockless } from "@/__tests__/until-clockless";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";

describe("ChatDraftTile after Send", () => {
  it("drops Stop when binding the draft queue failed before the first RPC", async () => {
    const { draft, creates, chat, startRetryTurn } = await pressSend("retry");
    const read = localStorage.getItem.bind(localStorage);
    let blocked = false;
    const unavailable = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (key) {
        if (
          key.includes(":records:") &&
          key.endsWith(encodeURIComponent(draft.id))
        ) {
          blocked = true;
          throw new Error("Unable to read draft queue");
        }
        return read(key);
      });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      await untilClockless(() => blocked || creates.requests.length > 0);
      expect(blocked).toBe(true);
      await act(async () => {
        await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      });
    } finally {
      unavailable.mockRestore();
    }
    expect(creates.requests).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 1);
    await answerCreated(creates.answers[0], draft.chatId);
    await startRetryTurn();
    expect(chat.sent).toEqual([]);
  });

  it.each([
    { press: "first", lost: false, twice: false },
    { press: "first", lost: true, twice: false },
    { press: "during save", lost: false, twice: false },
    { press: "second", lost: false, twice: true },
    { press: "first", lost: true, twice: true },
  ] as const)(
    "keeps only a possibly issued Stop through repeated folder refusals (%s)",
    async ({ press, lost, twice }) => {
      const { HostRpcError } =
        await import("@traycer-clients/shared/host-transport/host-messenger");
      const { draft, creates, chat, startRetryTurn } = await pressSend("retry");
      const stop = () =>
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      const reject = async (index: number, unanswered: boolean) => {
        await act(async () => {
          creates.answers[index].reject(
            unanswered
              ? new Error("Reply lost")
              : new HostRpcError({
                  code: "THREAD_WORKSPACE_PENDING",
                  message: "Folders pending",
                  requestId: "wait-for-workspace",
                  method: "epic.createChat",
                  fatalDetails: null,
                }),
          );
          await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
        });
      };
      const retry = async (count: number) => {
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        await untilClockless(() => creates.requests.length === count);
      };
      await untilClockless(() => creates.requests.length === 1);
      let pressed = false;
      const save =
        press === "during save"
          ? atNextRequest("get", () => {
              pressed = stop();
            })
          : null;
      if (press === "first") stop();
      try {
        await reject(0, lost);
        if (save) expect(pressed).toBe(true);
      } finally {
        save?.mockRestore();
      }
      if (twice) {
        await retry(2);
        if (press === "second") stop();
        await reject(1, false);
      }
      const attempt = creates.requests.length;
      await retry(attempt + 1);
      expect(creates.requests[attempt].initialMessage).toEqual(
        creates.requests[0].initialMessage,
      );
      await answerCreated(creates.answers[attempt], draft.chatId);
      expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(
        lost ? 1 : 0,
      );
      await startRetryTurn();
      expect(chat.sent).toMatchObject(
        lost ? [{ kind: "stop", turnId: "retry-turn" }] : [],
      );
    },
  );

  it("carries the phone double tap hold from a New thread Retry and keeps confirmation across takeover", async () => {
    phone.active = true;
    const { draft, creates } = await pressSend("thread");
    const button = () => screen.getByRole("button", { name: "Stop" });
    expect(button().hasAttribute("disabled")).toBe(true);
    await untilClockless(() => creates.requests.length === 1);
    await answerRefused(creates.answers[0], draft.chatId);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 2);
    act(() => {
      vi.advanceTimersByTime(499);
    });
    expect(button().hasAttribute("disabled")).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button().hasAttribute("disabled")).toBe(false);

    fireEvent.click(button());
    const dialog = screen.getByRole("dialog");
    await answerCreated(creates.answers[1], draft.chatId);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(useInitialChatHandoffStore.getState().openingStops).toMatchObject([
      { stop: { confirming: true, reserved: false } },
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
  });
});
