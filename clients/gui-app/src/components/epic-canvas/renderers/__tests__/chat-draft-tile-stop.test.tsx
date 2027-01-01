import { pressSend } from "./chat-draft-tile-stop-support";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import {
  answerRefused,
  type,
  blocks,
  chatArrives,
  tilesOf,
  composerContent,
  answerCreated,
  draftRemoved,
} from "./chat-draft-tile-after-send-support";
import {
  locks,
  doc,
  EPIC,
  HOST,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { untilClockless } from "@/__tests__/until-clockless";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";

describe("ChatDraftTile after Send", () => {
  it.each(["bot", "thread"] as const)(
    "queues Enter after Stop behind the first %s turn",
    async (kind) => {
      const { draft, creates, chat, startRetryTurn } = await pressSend(kind);
      await untilClockless(() => creates.requests.length === 1);
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      const editor = screen.getByRole("textbox");
      typeInto(editor, "next words{Enter}");
      await untilClockless(() => editor.textContent === "");
      const queued = screen.getByTestId("chat-dock-chip-queue");
      expect(queued.getAttribute("aria-label")).toBe(
        "Message queue. 1 message.",
      );
      expect(chat.sent).toEqual([]);
      await answerCreated(creates.answers[0], draft.chatId);
      await startRetryTurn();
      expect(chat.sent).toMatchObject([{ kind: "stop", turnId: "retry-turn" }]);
    },
  );

  it.each(["bot", "thread", "refused", "appended"] as const)(
    "holds the first Stop in a sent draft until the %s answer",
    async (answer) => {
      const { draft, creates, chat } = await pressSend(answer);
      act(() => {
        vi.advanceTimersByTime(266);
      });
      const button = screen.getByRole("button", { name: "Stop" });
      expect(button.closest("[inert]")).toBeNull();
      fireEvent.pointerDown(button);
      fireEvent.click(button, { detail: 1 });
      expect(screen.getByRole("button", { name: "Stopping" })).toBe(button);
      await untilClockless(() => creates.requests.length === 1);
      const stops = () => useInitialChatHandoffStore.getState().openingStops;
      const initial = creates.requests[0].initialMessage;
      expect(stops()).toMatchObject([
        {
          stop: {
            reserved: true,
            target: {
              messageId: draft.messageId,
              clientActionId: draft.clientActionId,
            },
          },
        },
      ]);
      expect(initial?.messageId).toBe(draft.messageId);
      if (answer === "refused") {
        await answerRefused(creates.answers[0], draft.chatId);
        expect(stops()).toEqual([]);
        expect(screen.getByRole("textbox").textContent).toContain("sent words");
        return;
      }
      const chatId = answer === "appended" ? "existing-thread" : draft.chatId;
      await act(async () => {
        creates.answers[0].resolve({
          chatId,
          resolution: answer === "appended" ? "appended" : "created",
        });
        await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      });
      const stop = stops().at(0)?.stop;
      if (!stop) throw new Error("Expected the opening Stop");
      expect(stop.reserved).toBe(false);
      expect(stop.target.chatId).toBe(chatId);
      const { emitLegacySnapshot, emitOpeningTurn } =
        await import("@/stores/chats/__tests__/chat-session-test-support");
      const address = {
        userId: USER,
        epicId: EPIC,
        chatId,
        hostId: HOST,
        snapshotHostId: HOST,
      };
      act(() => {
        const callbacks = chat.callbacks();

        emitLegacySnapshot(callbacks, address, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        });
        expect(chat.sent).toEqual([]);
        emitOpeningTurn(callbacks, address, draft.messageId, "draft-turn");
        expect(chat.sent).toMatchObject([
          { kind: "stop", chatId, turnId: "draft-turn" },
        ]);
      });
    },
  );

  it.each(["before", "after"] as const)(
    "gives the chat the whole text once when its row arrives %s the mismatch refusal",
    async (arrival) => {
      const { draft, tabId, creates } = await pressSend("thread");
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      await untilClockless(() => creates.requests.length === 1);
      type(doc("typed after"));
      if (arrival === "before") chatArrives(draft.chatId);

      await act(async () => {
        creates.answers[0].resolve({
          chatId: draft.chatId,
          refusal: {
            kind: "mismatch",
            message: "That chat has another message.",
            remedy: "Send it again.",
            destination: { epicId: EPIC, chatId: draft.chatId },
          },
        });
        await untilClockless(() => locks?.heldNames().length === 0);
      });
      if (arrival === "after") {
        const editor = screen.getByRole("textbox");
        expect(editor.textContent).toContain("sent words");
        expect(editor.textContent).toContain("typed after");
        expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(
          0,
        );
        chatArrives(draft.chatId);
      }
      await draftRemoved(draft.id);
      await untilClockless(() => tilesOf(tabId)[0]?.type === "chat");

      expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(
        0,
      );
      expect(composerContent(draft.chatId)).toEqual(
        blocks("sent words", "typed after"),
      );
    },
  );
});
