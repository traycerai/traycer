/**
 * An old chat in the chat tile, over the real tile and its real list: a chat
 * whose host recorded where its conversation from before bots in tasks ends
 * is drawn classic for that part, so the person can edit an old message and is
 * asked the question an edit with file changes below it raises. A chat that
 * never folds, and one with nothing recorded, draw as a bot made since: its
 * messages are bubbles, which offer no edit and no such question.
 */
import "./chat-tile-queue-edit-stubs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  TileFindContext,
  type TileFindContextValue,
} from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { TestEpicSessionWrapper } from "./test-epic-session";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  fireEvent,
  render,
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
  queuedPromptItem,
  QUEUED_CONTENT,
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

function publishBot(
  oldHistory: ChatOldHistory | undefined,
  revision: number,
): void {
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
    revision,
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

const PLAIN = { newMessage: false, render: renderChatTile } as const;
const NEW_MESSAGE_ID = "message-new";
/** The time of the person's first message since the update: after the cut. */
const NEW_MESSAGE_AT = 9_000;
const CUT_AT = 5_000;

function checkpointOf(messageId: string, checkpointId: string) {
  return {
    eventId: `event:${checkpointId}`,
    type: "checkpoint.captured" as const,
    timestamp: 2,
    clientActionId: null,
    actor: null,
    message: "Checkpoint captured.",
    turnId: checkpointId,
    messageId,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info" as const,
    metadata: { ...MANIFEST, checkpointId },
  };
}

/**
 * The snapshot with a file edit's checkpoint after the first message, and with
 * `withNewMessage` a second message of the person's after the cut, with its own.
 */
function snapshotWithEdits(withNewMessage: boolean): void {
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
                messages: withNewMessage
                  ? [
                      ...frame.snapshot.chat.messages,
                      {
                        role: "user" as const,
                        messageId: NEW_MESSAGE_ID,
                        sender: { type: "user" as const, userId: "owner-1" },
                        message: {
                          kind: "user" as const,
                          content: {
                            type: "doc" as const,
                            content: [
                              {
                                type: "paragraph" as const,
                                content: [
                                  {
                                    type: "text" as const,
                                    text: "Her new message",
                                  },
                                ],
                              },
                            ],
                          },
                          browserAnnotations: [],
                        },
                        timestamp: NEW_MESSAGE_AT,
                        sessionAnchor: null,
                      },
                    ]
                  : frame.snapshot.chat.messages,
                events: [
                  checkpointOf("message-1", "checkpoint-1"),
                  ...(withNewMessage
                    ? [checkpointOf(NEW_MESSAGE_ID, "checkpoint-new")]
                    : []),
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

async function openTile(
  oldHistory: ChatOldHistory | undefined,
  options: { readonly newMessage: boolean; readonly render: () => void },
): Promise<void> {
  options.render();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("Host chat content");
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  publishBot(oldHistory, 2);
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  snapshotWithEdits(options.newMessage);
}

/** The menu trigger of the person's first message, or `null` while it offers none. */
function messageMenuTrigger(messageId: string): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(
    `[data-message-id="${messageId}"]`,
  );
  return row === null
    ? null
    : within(row).queryByRole("button", { name: "Message actions" });
}

async function editMessageAndSend(messageId: string): Promise<void> {
  const trigger = await waitFor(() => {
    const found = messageMenuTrigger(messageId);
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
  it.each([
    ["states that it never folds", { version: 1, state: "never" } as const],
    ["states nothing about an old conversation", undefined],
  ])(
    "draws as a new bot when its host %s: no menu to edit its messages, and no fold",
    async (_label, oldHistory) => {
      await openTile(oldHistory, PLAIN);
      await settleLegendList();

      expect(messageMenuTrigger("message-1")).toBeNull();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
      expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
    },
  );
});

const FOLDED_AT_NEW_MESSAGE: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: NEW_MESSAGE_ID,
  at: CUT_AT,
};

/** Back to the conversation, from the Detailed view the person was editing in. */
function backToConversation(): void {
  act(() => {
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
  });
}

describe("an edit's revert question when the chat goes back to the conversation view", () => {
  beforeEach(() => {
    // Edited in the Detailed view, which draws every row classic.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
  });

  it("stays asked for an old message, which the conversation view still draws classic", async () => {
    await openTile(FOLDED_AT_NEW_MESSAGE, {
      newMessage: true,
      render: renderChatTile,
    });
    await settleLegendList();
    await editMessageAndSend("message-1");
    expect(await screen.findByTestId("revert-on-edit-dialog")).not.toBeNull();

    backToConversation();
    await settleLegendList();

    expect(screen.queryByTestId("revert-on-edit-dialog")).not.toBeNull();
  });

  it("is hidden for a new message, which the conversation view draws as a bubble", async () => {
    await openTile(FOLDED_AT_NEW_MESSAGE, {
      newMessage: true,
      render: renderChatTile,
    });
    await settleLegendList();
    await editMessageAndSend(NEW_MESSAGE_ID);
    expect(await screen.findByTestId("revert-on-edit-dialog")).not.toBeNull();

    backToConversation();
    await settleLegendList();

    expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
  });

  it("is hidden for any message when the chat has no old conversation", async () => {
    await openTile(undefined, { newMessage: true, render: renderChatTile });
    await settleLegendList();
    await editMessageAndSend("message-1");
    expect(await screen.findByTestId("revert-on-edit-dialog")).not.toBeNull();

    backToConversation();
    await settleLegendList();

    expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
  });
});

/** The tile with a find host above it, which keeps the adapter the chat's list registers. */
function renderChatTileWithFind(registered: { adapters: number }): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const find: TileFindContextValue = {
    tileInstanceId: CHAT_ARTIFACT.instanceId,
    registerAdapter: () => {
      registered.adapters += 1;
      return () => {
        registered.adapters -= 1;
      };
    },
  };
  render(
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://example.com",
              authnBaseUrl: "https://auth.example.com",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <TooltipProvider>
            <TestEpicSessionWrapper epicId={EPIC_ID}>
              <TabHostProvider hostId={CHAT_ARTIFACT.hostId}>
                <TileFindContext value={find}>
                  <ChatTile
                    node={CHAT_ARTIFACT}
                    viewTabId="tab-queue-edit-steer"
                    tileId="pane-queue-edit-steer"
                    isActive
                  />
                </TileFindContext>
              </TabHostProvider>
            </TestEpicSessionWrapper>
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>,
  );
}

describe("find in an old chat drawn as a conversation", () => {
  async function openWithFind(
    oldHistory: ChatOldHistory | undefined,
  ): Promise<{ adapters: number }> {
    const registered = { adapters: 0 };
    await openTile(oldHistory, {
      newMessage: true,
      render: () => {
        renderChatTileWithFind(registered);
      },
    });
    await settleLegendList();
    return registered;
  }

  it("works while nothing has been sent since: the old rows are drawn classic and searchable", async () => {
    const registered = await openWithFind({ version: 1, state: "unfolded" });

    expect(registered.adapters).toBeGreaterThan(0);
  });

  it("is off once the old conversation has folded: the conversation draws little of the transcript", async () => {
    const registered = await openWithFind(FOLDED_AT_NEW_MESSAGE);

    expect(registered.adapters).toBe(0);
  });

  it("is off in a bot chat with no old conversation", async () => {
    const registered = await openWithFind(undefined);

    expect(registered.adapters).toBe(0);
  });
});

describe("her message sent while an old turn is still running", () => {
  const HER_ITEM_ID = "her";
  const HER_MESSAGE_ID = `message-${HER_ITEM_ID}`;
  const FOLDED_AT_HER_MESSAGE: ChatOldHistory = {
    version: 1,
    state: "folded",
    messageId: HER_MESSAGE_ID,
    at: CUT_AT,
  };

  /** The host queues her message and, accepting it, folds the old conversation at it. */
  function hostQueuesAndFolds(): void {
    // A later revision of the chat's record: the host's fold after its accept.
    publishBot(FOLDED_AT_HER_MESSAGE, 3);
    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [
        { ...queuedPromptItem(HER_ITEM_ID, QUEUED_CONTENT), createdAt: 9_000 },
      ]);
    });
  }

  it("waits below the fold as a sent message, and is not drawn in the queue", async () => {
    hostState.turnRunning = true;
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    expect(screen.getByText("Host chat content")).not.toBeNull();

    hostQueuesAndFolds();
    await settleLegendList();

    const fold = await screen.findByTestId("old-history-fold");
    // The old turn's rows are behind the fold; hers is below it, not in it.
    expect(screen.queryByText("Host chat content")).toBeNull();
    const row = document.querySelector(`[data-message-id="${HER_MESSAGE_ID}"]`);
    if (row === null) throw new Error("expected her waiting row");
    expect(fold.contains(row)).toBe(false);
    expect(within(row as HTMLElement).getByText("Sending…")).not.toBeNull();
    expect(row.textContent).toContain("edited queue item");
    expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
  });

  it("in the Detailed view waits as a queue row, with nothing folded and no Sending row", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    hostState.turnRunning = true;
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();

    hostQueuesAndFolds();
    await settleLegendList();

    // The fold is the conversation's alone: the Detailed view draws the whole
    // transcript, and her message is a row of the queue panel, as it was.
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
    expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
    expect(
      document.querySelectorAll(`[data-message-id="${HER_MESSAGE_ID}"]`),
    ).toHaveLength(0);
  });

  it("is one row, no longer waiting, once the host has stored it, and the old turn stays behind the fold", async () => {
    hostState.turnRunning = true;
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();
    hostQueuesAndFolds();
    await settleLegendList();
    expect(await screen.findByTestId("old-history-fold")).not.toBeNull();

    hostState.begunQueuedMessageIds = [HER_MESSAGE_ID];
    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    });
    await settleLegendList();

    expect(
      document.querySelectorAll(`[data-message-id="${HER_MESSAGE_ID}"]`),
    ).toHaveLength(1);
    expect(screen.queryByText("Sending…")).toBeNull();
    expect(
      document.querySelector(`[data-message-id="${HER_MESSAGE_ID}"]`)
        ?.textContent,
    ).toContain("edited queue item");
    expect(screen.queryByText("Host chat content")).toBeNull();
  });
});
