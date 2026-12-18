/**
 * An old chat in the chat tile, over the real tile and its real list: a chat
 * whose host recorded where its conversation from before bots in tasks ends
 * is drawn classic for that part, so the person can edit an old message and is
 * asked the question an edit with file changes below it raises. A chat that
 * never folds, and one with nothing recorded, draw as a bot made since: its
 * messages are bubbles, which offer no edit and no such question.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { installAnimationDouble } from "@/components/chat/__tests__/animation-double";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  queuedPromptItem,
  QUEUED_CONTENT,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  editMessageAndSend,
  CUT_AT,
  messageMenuTrigger,
  openTile,
  PLAIN,
  publishBot,
} from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

/** A view choice this device stored for `chatId`, or `null` when it stored none. */
function storedViewChoice(chatId: string): "detailed" | "conversation" | null {
  const raw = localStorage.getItem(persistKey(STORE_KEYS.courierDetailedView));
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) return null;
  const state: unknown = Reflect.get(parsed, "state");
  if (typeof state !== "object" || state === null) return null;
  const owns = (field: string): boolean => {
    const ids: unknown = Reflect.get(state, field);
    return (
      typeof ids === "object" && ids !== null && Object.hasOwn(ids, chatId)
    );
  };
  if (owns("detailedChatIds")) return "detailed";
  if (owns("conversationChatIds")) return "conversation";
  return null;
}

describe("an old chat whose host recorded an old conversation", () => {
  it("asks the revert question when an edit of an old message has file changes below it", async () => {
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();

    await editMessageAndSend("message-1");
    await settleLegendList();

    expect(
      await screen.findByText("Submit from a previous message?"),
    ).not.toBeNull();
    expect(screen.getByTestId("revert-on-edit-dialog")).not.toBeNull();
    expect(chatHarness.sent.map((frame) => frame.kind)).not.toContain(
      "editUserMessage",
    );
  });

  it("draws its old messages classic, with a menu to edit them", async () => {
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();

    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
  });
});

describe("an unchosen old chat whose history folds while it is open", () => {
  it("opens whole with no switch, then folds under the Earlier conversation row and stays in the conversation", async () => {
    const animations = installAnimationDouble();
    try {
      hostState.turnRunning = true;
      await openTile({ version: 1, state: "unfolded" }, PLAIN);
      await settleLegendList();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
      expect(screen.queryByText("Host chat content")).not.toBeNull();
      expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();

      publishBot(
        { version: 1, state: "folded", messageId: "message-her", at: CUT_AT },
        3,
      );
      act(() => {
        emitChatSnapshot(chatHarness.callbacks(), "owner", [
          { ...queuedPromptItem("her", QUEUED_CONTENT), createdAt: 9_000 },
        ]);
      });
      await settleLegendList();

      const fold = await screen.findByTestId("old-history-fold");
      expect(fold.textContent).toContain("Earlier conversation");
      expect(screen.queryByText("Host chat content")).toBeNull();
      expect(
        screen
          .getByTestId("courier-detailed-view-toggle")
          .getAttribute("aria-label"),
      ).toBe("Detailed view");
      expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();
    } finally {
      animations.restore();
    }
  });
});

describe("a chat that is not an old one", () => {
  it("draws as a new bot when its host states new: no menu to edit its messages, and no fold", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    await settleLegendList();

    expect(messageMenuTrigger("message-1")).toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
  });

  it("keeps the full transcript readable with a pending history notice while its host has not settled history", async () => {
    await openTile(undefined, PLAIN);
    await settleLegendList();
    await screen.findByText("Host chat content");

    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    expect(
      screen
        .getByTestId("chat-history-issue-notice")
        .getAttribute("data-state"),
    ).toBe("pending");
    expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();

    const retryButton = screen.getByTestId("chat-history-retry");
    fireEvent.click(retryButton);
    expect(
      chatHarness.sent.some((frame) => frame.kind === "retryHistoryBackfill"),
    ).toBe(false);
    expect(screen.queryByText("Host chat content")).not.toBeNull();
  });

  it("dispatches retryHistoryBackfill on Try again, ignores lower revisions, and settles on chatHistoryChanged while preserving access", async () => {
    await openTile(undefined, PLAIN);
    await settleLegendList();

    act(() => {
      chatHarness.callbacks().onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: {
          value: { version: 1, state: "pending" },
          revision: 3,
        },
      });
    });

    const retryButton = screen.getByTestId("chat-history-retry");
    expect(retryButton.hasAttribute("disabled")).toBe(false);
    // Access/composer remains intact while history is pending.
    expect(screen.queryByTestId("composer-editor")).not.toBeNull();

    fireEvent.click(retryButton);
    expect(chatHarness.sent).toContainEqual({
      kind: "retryHistoryBackfill",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
    });
    expect(retryButton.hasAttribute("disabled")).toBe(true);

    // A stale lower revision is ignored and keeps pending active.
    act(() => {
      chatHarness.callbacks().onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: {
          value: { version: 1, state: "new" },
          revision: 2,
        },
      });
    });
    expect(
      screen
        .getByTestId("chat-history-issue-notice")
        .getAttribute("data-state"),
    ).toBe("pending");

    // Monotonically higher revision settles the history fact and clears the notice.
    act(() => {
      chatHarness.callbacks().onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: {
          value: { version: 1, state: "new" },
          revision: 4,
        },
      });
    });
    await settleLegendList();

    expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
    expect(messageMenuTrigger("message-1")).toBeNull();
  });

  it("renders unavailable(no-evidence) with Report, full readable transcript, no fold, hidden view switch, and preserved composer access", async () => {
    useDesktopDialogStore.getState().close();
    useDesktopDialogStore.getState().setReportIssueAvailable(true);
    try {
      await openTile(
        { version: 1, state: "unavailable", reason: "no-evidence" },
        PLAIN,
      );
      await settleLegendList();
      await screen.findByText("Host chat content");

      const notice = screen.getByTestId("chat-history-issue-notice");
      expect(notice.getAttribute("data-state")).toBe("unavailable");
      expect(messageMenuTrigger("message-1")).not.toBeNull();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
      expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
      expect(screen.queryByTestId("composer-editor")).not.toBeNull();

      fireEvent.click(screen.getByRole("button", { name: /report/i }));
      expect(useDesktopDialogStore.getState().activeDialog).toBe(
        "report-issue",
      );
      expect(useDesktopDialogStore.getState().reportIssueContext).toMatchObject(
        {
          code: "chat-history:no-evidence",
        },
      );
    } finally {
      useDesktopDialogStore.getState().close();
      useDesktopDialogStore.getState().setReportIssueAvailable(false);
    }
  });

  it("renders the older-host notice without Try again when a committed live chat opens on an older host", async () => {
    await openTile(undefined, PLAIN);
    await settleLegendList();
    await screen.findByText("Host chat content");

    const session = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      CHAT_ARTIFACT.hostId,
    );
    if (session === null) throw new Error("expected live chat session");
    act(() => {
      session.store.setState({ historyFactProtocolSupported: false });
    });

    const notice = screen.getByTestId("chat-history-issue-notice");
    expect(notice.getAttribute("data-state")).toBe("older-host");
    expect(notice.textContent).toContain("runs an older Traycer");
    expect(screen.queryByTestId("chat-history-retry")).toBeNull();
  });
});
