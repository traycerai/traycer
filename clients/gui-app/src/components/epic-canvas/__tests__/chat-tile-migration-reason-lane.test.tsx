import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  emitPendingQuestion,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  UPDATING_NOTICE,
  AGENT_NOTICE,
  SET_ASIDE_NOTICE,
  NAMED,
  waitForOpenConversation,
  publishKindlessRecord,
  publishRecord,
  setResult,
} from "./chat-tile-migration-reason-harness";

// A chat the lane names (made on a held file, exempt from the update), a
// pending question drawn in full, and a chat set aside: the notice or the card
// each shows, and what each lets the person do.

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(cleanUpQueueEditTileTest);

describe("a chat made on a held file, which the lane names exempt", () => {
  it("made as an agent's agent takes no person's message, as a stated agent", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishKindlessRecord();

    setResult({
      exemptChatIds: [
        { ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id, kind: "agent" },
      ],
    });

    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it.each([["bot"], [null]] as const)(
    "made as %s, or with no kind said, is open",
    async (kind) => {
      renderChatTile();
      await waitForOpenConversation();
      publishKindlessRecord();

      setResult({
        exemptChatIds: [
          { ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id, kind },
        ],
      });

      expect(screen.queryByText(AGENT_NOTICE)).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    },
  );
});

describe("a pending question drawn in full", () => {
  afterEach(() => {
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
  });

  it.each([
    ["being updated", null, { kindlessAreUpdating: true }, UPDATING_NOTICE],
    ["whose stated kind is agent", "agent", {}, AGENT_NOTICE],
  ] as const)(
    "a chat %s says why above the card, and the card's Answer and Skip are closed",
    async (_what, chatKind, result, notice) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      // A question waits on the person only while its turn runs.
      hostState.turnRunning = true;
      renderChatTile();
      await screen.findByText("Host chat content");
      publishRecord(chatKind);
      setResult(result);

      emitPendingQuestion("Which path should we take?");

      const card = await screen.findByTestId("interview-card");
      expect(screen.getByText(notice)).not.toBeNull();
      // The question stays readable; only the way to answer it is closed.
      expect(
        within(card).getByText("Which path should we take?"),
      ).not.toBeNull();
      fireEvent.click(
        within(card).getByRole("button", { name: "1. Option A" }),
      );
      const submit = within(card).getByRole("button", { name: "Submit" });
      const skip = within(card).getByRole("button", { name: /^Skip/ });
      expect(submit.hasAttribute("disabled")).toBe(true);
      expect(skip.hasAttribute("disabled")).toBe(true);
      fireEvent.click(submit);
      fireEvent.click(skip);
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([]);
    },
  );

  it("answers once the chat being updated has been sorted and opens", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    hostState.turnRunning = true;
    renderChatTile();
    await screen.findByText("Host chat content");
    publishRecord(null);
    setResult({ kindlessAreUpdating: true });
    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();

    publishRecord("bot");
    setResult({});
    await waitFor(() => {
      expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
    });
    emitPendingQuestion("Which path should we take?");

    const card = await screen.findByTestId("interview-card");
    fireEvent.click(within(card).getByRole("button", { name: "1. Option A" }));
    expect(
      within(card)
        .getByRole("button", { name: /^Skip/ })
        .hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(within(card).getByRole("button", { name: "Submit" }));
    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
      "interviewAnswer",
    ]);
  });
});

describe("a chat set aside", () => {
  it.each([
    ["with its row in the task", true],
    ["with no row of it on its host", false],
  ] as const)(
    "%s, closes an open conversation's reader when the reason arrives, shows its card with Report only, and reads nothing more",
    async (_what, withRow) => {
      const streams = { opened: 0, closed: 0 };
      __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
        streams.opened += 1;
        setTimeout(() => {
          callbacks.onConnectionStatus("open", null, null, null);
          emitChatSnapshot(callbacks, "owner", []);
        }, 0);
        const client: ChatStreamClientHandle = {
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          queuedWorktreeIntentProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => {
            streams.closed += 1;
          },
        };
        return client;
      });
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      renderChatTile();
      await waitForOpenConversation();
      if (withRow) publishKindlessRecord();
      expect(streams).toEqual({ opened: 1, closed: 0 });

      setResult({ setAsideChatIds: NAMED });

      await waitFor(() => {
        expect(streams.closed).toBe(1);
      });
      expect(screen.getByText(SET_ASIDE_NOTICE)).not.toBeNull();
      expect(
        screen.getAllByRole("button").map((button) => button.textContent),
      ).toEqual(["Report issue"]);
      expect(chatHarness.sent).toEqual([]);
      expect(streams.opened).toBe(1);
    },
  );
});
