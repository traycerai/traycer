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
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  ChatOldHistory,
  ChatRecordSummaryV110,
  ChatRecordSummaryV17,
} from "@traycer/protocol/host/epic/chat-records";
import type { TurnCheckpointManifest } from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

const MANIFEST: TurnCheckpointManifest = {
  schemaVersion: 1,
  checkpointId: "checkpoint-1",
  capturingUserId: "owner-1",
  capturingHostId: "host-test",
  allowedRoots: ["/repo"],
  workingDirectory: "/repo",
  capturedAt: 2,
  entries: [
    {
      filePath: "/repo/file.ts",
      operation: "edit",
      // A net-unchanged entry reverts to nothing and raises no question.
      beforeHash: "hash-before",
      afterHash: "hash-after",
      undoable: true,
      reason: null,
    },
  ],
};

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

function laneHostId(): string {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  const host = getEpicSessionHandleHostId(handle);
  if (host === null) throw new Error("expected the session's host");
  return host;
}

function publishBot(oldHistory: ChatOldHistory | undefined): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  const record: ChatRecordSummaryV17 &
    Pick<ChatRecordSummaryV110, "chatKind" | "oldHistory"> = {
    chatId: CHAT_ARTIFACT.id,
    ownerUserId: "owner-1",
    originHostId: laneHostId(),
    title: CHAT_ARTIFACT.name,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 2,
    visibility: "private",
    origin: "own",
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    chatKind: "bot",
    ...(oldHistory === undefined ? {} : { oldHistory }),
  };
  act(() => {
    handle.store.getState().applyChatRecords([record], null);
  });
}

/** The host's snapshot again, with a checkpoint of a file edit made after the first message. */
function snapshotWithFileEdit(): void {
  const callbacks = chatHarness.callbacks();
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: {
                ...frame.snapshot.chat,
                events: [
                  {
                    eventId: "event:checkpoint-1",
                    type: "checkpoint.captured",
                    timestamp: 2,
                    clientActionId: null,
                    actor: null,
                    message: "Checkpoint captured.",
                    turnId: "checkpoint-1",
                    messageId: "message-1",
                    queueItemId: null,
                    approvalId: null,
                    blockId: null,
                    severity: "info",
                    metadata: MANIFEST,
                  },
                ],
              },
            },
          });
        },
      },
      "owner",
      [],
    );
  });
}

async function openTile(oldHistory: ChatOldHistory | undefined): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("Host chat content");
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  publishBot(oldHistory);
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  snapshotWithFileEdit();
}

/** The menu trigger of the person's first message, or `null` while it offers none. */
function messageMenuTrigger(): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(
    '[data-message-id="message-1"]',
  );
  return row === null
    ? null
    : within(row).queryByRole("button", { name: "Message actions" });
}

async function editFirstMessageAndSend(): Promise<void> {
  const trigger = await waitFor(() => {
    const found = messageMenuTrigger();
    if (found === null) throw new Error("the first message offers no menu");
    return found;
  });
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "Edit" }), {
    key: "Enter",
  });
  fireEvent.paste(screen.getByRole("textbox", { name: "Edit message" }), {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? " updated" : ""),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send edit" }));
}

describe("an old chat whose host recorded an old conversation", () => {
  it("asks the revert question when an edit of an old message has file changes below it", async () => {
    await openTile({ version: 1, state: "unfolded" });
    await settleLegendList();

    await editFirstMessageAndSend();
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
    await openTile({ version: 1, state: "unfolded" });
    await settleLegendList();

    expect(messageMenuTrigger()).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
  });
});

describe("a chat that is not an old one", () => {
  it.each([
    ["states that it never folds", { version: 1, state: "never" } as const],
    ["states nothing about an old conversation", undefined],
  ])(
    "draws as a new bot when its host %s: no menu to edit its messages, and no fold",
    async (_label, oldHistory) => {
      await openTile(oldHistory);
      await settleLegendList();

      expect(messageMenuTrigger()).toBeNull();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
      expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
    },
  );
});
