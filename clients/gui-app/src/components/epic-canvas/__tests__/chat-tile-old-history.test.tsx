/**
 * An old chat in the chat tile, over the real tile and its real list: a chat
 * whose host recorded where its conversation from before bots in tasks ends
 * is drawn classic for that part, so the person can edit an old message and is
 * asked the question an edit with file changes below it raises. A bot with a
 * person-directed reply draws its conversation; unavailable history without
 * one keeps the plain transcript until the session is reopened.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { openAssistantMessageSchema } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  personSend,
  personSendMessage,
} from "@/components/courier/__tests__/courier-person-send-fixture";
import type { ToolSegment } from "@/stores/composer/chat-store";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import {
  evictChatTileHistoryViews,
  recordChatTilePersonReply,
  selectChatTilePersonReply,
  useChatTileHistoryViewStore,
} from "@/stores/courier/chat-tile-history-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  resetQueueEditTileTest,
  renderChatTileForInstance,
  renderChatTileForSubstitutedOccurrence,
} from "./chat-tile-queue-edit-harness";
import {
  editMessageAndSend,
  messageMenuTrigger,
  openTile,
  PLAIN,
} from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

type AssistantSnapshotMessage = Extract<
  Chat["messages"][number],
  { role: "assistant" }
>;

function personReply(
  messageId: string,
  text: string,
  timestamp: number,
): AssistantSnapshotMessage {
  const send = personSend(`${messageId}-send`, text, timestamp);
  return personSendMessage(messageId, send, timestamp);
}

function erroredPersonSend(
  messageId: string,
  timestamp: number,
): AssistantSnapshotMessage {
  const send: ToolSegment = {
    ...personSend(`${messageId}-send`, "refused", timestamp),
    status: "errored",
  };
  return personSendMessage(messageId, send, timestamp);
}

async function openUnavailableTile(instanceId: string): Promise<void> {
  await openTile(
    { version: 1, state: "unavailable", reason: "no-evidence" },
    {
      ...PLAIN,
      render: () => {
        renderChatTileForInstance(instanceId);
      },
    },
  );
  await settleLegendList();
}

async function expectTilePersonReply(
  instanceId: string,
  expected: boolean,
): Promise<void> {
  await waitFor(() => {
    expect(
      selectChatTilePersonReply(instanceId)(
        useChatTileHistoryViewStore.getState(),
      ),
    ).toBe(expected);
  });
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

describe("a chat that is not an old one", () => {
  it("draws as a new bot when its host states new: no menu to edit its messages, and no fold", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    await settleLegendList();

    expect(messageMenuTrigger("message-1")).toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
  });

  it("keeps a pending chat plain with no person reply", async () => {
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

  it("keeps the conversation view through pending, unavailable, and pending history updates when the first snapshot has a person reply", async () => {
    hostState.initialAssistantMessages = [
      personReply("reply-before-pending", "The review is complete.", 4),
    ];
    await openTile(undefined, PLAIN);
    await settleLegendList();

    const session = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      CHAT_ARTIFACT.hostId,
    );
    if (session === null) throw new Error("expected live chat session");
    expect(session.store.getState().messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: "reply-before-pending" }),
      ]),
    );

    const expectConversation = (state: "pending" | "unavailable") => {
      expect(
        screen
          .getByTestId("chat-history-issue-notice")
          .getAttribute("data-state"),
      ).toBe(state);
      expect(
        screen
          .getByTestId("courier-detailed-view-toggle")
          .getAttribute("aria-label"),
      ).toBe("Detailed view");
      expect(messageMenuTrigger("message-1")).toBeNull();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
    };

    expectConversation("pending");
    for (const [state, revision] of [
      ["unavailable", 3],
      ["pending", 4],
    ] as const) {
      act(() => {
        chatHarness.callbacks().onChatHistoryChanged({
          kind: "chatHistoryChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          history: {
            value:
              state === "unavailable"
                ? { version: 1, state, reason: "no-evidence" }
                : { version: 1, state },
            revision,
          },
        });
      });
      await settleLegendList();
      expectConversation(state);
    }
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

  it("opens unavailable in Focused when the first snapshot has a person reply", async () => {
    const reply = "The review is complete.";
    hostState.initialAssistantMessages = [personReply("reply-first", reply, 4)];
    useDesktopDialogStore.getState().close();
    useDesktopDialogStore.getState().setReportIssueAvailable(true);
    try {
      await openUnavailableTile(CHAT_ARTIFACT.instanceId);

      const session = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        CHAT_ARTIFACT.hostId,
      );
      if (session === null) throw new Error("expected live chat session");
      expect(session.store.getState().messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ messageId: "reply-first" }),
        ]),
      );

      const notice = await screen.findByTestId("chat-history-issue-notice");
      expect(notice.getAttribute("data-state")).toBe("unavailable");
      expect(
        screen
          .getByTestId("courier-detailed-view-toggle")
          .getAttribute("aria-label"),
      ).toBe("Detailed view");
      expect(messageMenuTrigger("message-1")).toBeNull();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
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

  it("keeps unavailable plain after loading a person reply into a transcript that had none", async () => {
    await openUnavailableTile(CHAT_ARTIFACT.instanceId);

    const notice = await screen.findByTestId("chat-history-issue-notice");
    expect(notice.getAttribute("data-state")).toBe("unavailable");
    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();

    const session = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      CHAT_ARTIFACT.hostId,
    );
    if (session === null) throw new Error("expected live chat session");
    const reply = openAssistantMessageSchema.parse(
      personReply("reply-later", "The review is complete.", 5),
    );
    act(() => {
      session.store.setState({
        messages: [...session.store.getState().messages, reply],
      });
    });

    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
    expect(
      screen
        .getByTestId("chat-history-issue-notice")
        .getAttribute("data-state"),
    ).toBe("unavailable");
  });

  it("reopens with a new tile decision after a warm close reuses its session", async () => {
    const firstInstanceId = "unavailable-first-open";
    const reopenedInstanceId = "unavailable-reopened";
    await openUnavailableTile(firstInstanceId);
    await expectTilePersonReply(firstInstanceId, false);
    expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();

    const originalSession = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      CHAT_ARTIFACT.hostId,
    );
    if (originalSession === null) throw new Error("expected live chat session");

    hostState.initialAssistantMessages = [
      personReply("reply-after-open", "The check is complete.", 5),
    ];
    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    });
    await settleLegendList();

    expect(originalSession.store.getState().messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: "reply-after-open" }),
      ]),
    );
    await expectTilePersonReply(firstInstanceId, false);
    expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();

    cleanup();
    evictChatTileHistoryViews([firstInstanceId]);
    await openUnavailableTile(reopenedInstanceId);

    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        CHAT_ARTIFACT.hostId,
      ),
    ).toBe(originalSession);
    await expectTilePersonReply(reopenedInstanceId, true);
    expect(
      screen
        .getByTestId("courier-detailed-view-toggle")
        .getAttribute("aria-label"),
    ).toBe("Detailed view");
  });

  it("lets a second tile of the same chat decide from its own loaded reply", async () => {
    const firstInstanceId = "unavailable-first-tile";
    const secondInstanceId = "unavailable-second-tile";
    await openUnavailableTile(firstInstanceId);
    await expectTilePersonReply(firstInstanceId, false);

    const session = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      CHAT_ARTIFACT.hostId,
    );
    if (session === null) throw new Error("expected live chat session");
    hostState.initialAssistantMessages = [
      personReply("reply-for-second-tile", "The check is complete.", 5),
    ];
    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    });
    await settleLegendList();
    await expectTilePersonReply(firstInstanceId, false);

    renderChatTileForInstance(secondInstanceId);
    await waitFor(() => {
      expect(screen.getAllByTestId("chat-tile")).toHaveLength(2);
    });
    await settleLegendList();

    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        CHAT_ARTIFACT.hostId,
      ),
    ).toBe(session);
    await expectTilePersonReply(secondInstanceId, true);
    const tiles = screen.getAllByTestId("chat-tile");
    expect(
      within(tiles[0]).queryByTestId("courier-detailed-view-toggle"),
    ).toBeNull();
    expect(
      within(tiles[1]).getByTestId("courier-detailed-view-toggle"),
    ).not.toBeNull();
  });

  it("uses the open tab's history decision while a published ref substitutes for its tile", async () => {
    const publishedRefId = "published-copy-ref";
    hostState.initialAssistantMessages = [
      personReply("reply-in-published-copy", "The work is complete.", 4),
    ];
    recordChatTilePersonReply(CHAT_ARTIFACT.instanceId, false);
    await openTile(
      { version: 1, state: "unavailable", reason: "no-evidence" },
      {
        newMessage: false,
        render: () =>
          renderChatTileForSubstitutedOccurrence(
            publishedRefId,
            CHAT_ARTIFACT.instanceId,
          ),
      },
    );
    await settleLegendList();

    expect(
      selectChatTilePersonReply(CHAT_ARTIFACT.instanceId)(
        useChatTileHistoryViewStore.getState(),
      ),
    ).toBe(false);
    expect(
      selectChatTilePersonReply(publishedRefId)(
        useChatTileHistoryViewStore.getState(),
      ),
    ).toBeNull();
    expect(
      (await screen.findByTestId("chat-history-issue-notice")).getAttribute(
        "data-state",
      ),
    ).toBe("unavailable");
    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
  });

  it("keeps an unavailable chat plain when its only person send errored", async () => {
    hostState.initialAssistantMessages = [erroredPersonSend("send-refused", 4)];
    await openUnavailableTile(CHAT_ARTIFACT.instanceId);
    await expectTilePersonReply(CHAT_ARTIFACT.instanceId, false);

    expect(
      (await screen.findByTestId("chat-history-issue-notice")).getAttribute(
        "data-state",
      ),
    ).toBe("unavailable");
    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
  });

  it("keeps a picked Detailed view for an unavailable bot with a person reply", async () => {
    hostState.initialAssistantMessages = [
      personReply("reply-detailed", "The review is complete.", 4),
    ];
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    await openUnavailableTile(CHAT_ARTIFACT.instanceId);

    expect(
      (await screen.findByTestId("chat-history-issue-notice")).getAttribute(
        "data-state",
      ),
    ).toBe("unavailable");
    expect(
      screen
        .getByTestId("courier-detailed-view-toggle")
        .getAttribute("aria-label"),
    ).toBe("Leave detailed view");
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
