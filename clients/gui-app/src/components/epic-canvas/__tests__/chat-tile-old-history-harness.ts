import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect } from "vitest";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatQueuedItem } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatOldHistory,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import type { TurnCheckpointManifest } from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  CHAT_ARTIFACT,
  chatHarness,
  emitChatSnapshot,
  EPIC_ID,
  QUEUED_CONTENT,
  queuedPromptItem,
  renderChatTile,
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

export function laneHostId(): string {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  const host = getEpicSessionHandleHostId(handle);
  if (host === null) throw new Error("expected the session's host");
  return host;
}

/** The chat's record as its host lists it, at `revision`: a bot's, unless `fields` say otherwise. */
export function publishChat(
  fields: Partial<CompatibleChatRecordSummary>,
  revision: number,
): void {
  publishChats([fields], revision);
}

/** Lists `chats` as the task's records, which retracts every other one. */
export function publishChats(
  chats: ReadonlyArray<Partial<CompatibleChatRecordSummary>>,
  revision: number,
): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  const records = chats.map((fields): CompatibleChatRecordSummary => ({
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
    ownerEpoch: 0,
    chatKind: "bot",
    ...fields,
  }));
  act(() => {
    handle.store.getState().applyChatRecords(records, null);
  });
}

export function publishBot(
  oldHistory: ChatOldHistory | undefined,
  revision: number,
): void {
  publishChatOfKind("bot", oldHistory, revision);
}

/** {@link publishBot} for a chat of `chatKind`. */
export function publishChatOfKind(
  chatKind: "bot" | "agent",
  oldHistory: ChatOldHistory | undefined,
  revision: number,
): void {
  publishChat(
    { chatKind, ...(oldHistory === undefined ? {} : { oldHistory }) },
    revision,
  );
}

export const PLAIN = { newMessage: false, render: renderChatTile } as const;
export const NEW_MESSAGE_ID = "message-new";
/** The time of the person's first message since the update: after the cut. */
const NEW_MESSAGE_AT = 9_000;
export const CUT_AT = 5_000;

export function checkpointOf(messageId: string, checkpointId: string) {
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
export function snapshotWithEdits(
  withNewMessage: boolean,
  queueItems: ReadonlyArray<ChatQueuedItem>,
): void {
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
      queueItems,
    );
  });
}

/** The chat's snapshot again, holding exactly `messages`. */
export function emitMessages(messages: ReadonlyArray<Message>): void {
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
              chat: { ...frame.snapshot.chat, messages: [...messages] },
            },
          });
        },
      },
      "owner",
      [],
    );
  });
}

export async function openTile(
  oldHistory: ChatOldHistory | undefined,
  options: { readonly newMessage: boolean; readonly render: () => void },
): Promise<void> {
  if (oldHistory === undefined || oldHistory.state === "unavailable") {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  }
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
  snapshotWithEdits(options.newMessage, []);
}

/** The menu trigger of the person's first message, or `null` while it offers none. */
export function messageMenuTrigger(messageId: string): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(
    `[data-message-id="${messageId}"][data-row-key]`,
  );
  return row === null
    ? null
    : within(row).queryByRole("button", { name: "Message actions" });
}

export async function editMessageAndSend(messageId: string): Promise<void> {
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

export const FOLDED_AT_NEW_MESSAGE: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: NEW_MESSAGE_ID,
  at: CUT_AT,
};

const HER_ITEM_ID = "her";
/** Her message, queued while an old turn is still running, then the fold at it. */
export const HER_MESSAGE_ID = `message-${HER_ITEM_ID}`;

const FOLDED_AT_HER_MESSAGE: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: HER_MESSAGE_ID,
  at: CUT_AT,
};

/** Her row in the transcript: the turn rail's tick for it carries the id too. */
export function herRow(): string {
  return `[data-testid="chat-messages-scroll"] [data-message-id="${HER_MESSAGE_ID}"]`;
}

/** The host queues her message and, accepting it, folds the old conversation at it. */
export function hostQueuesAndFolds(): void {
  // A later revision of the chat's record: the host's fold after its accept.
  publishBot(FOLDED_AT_HER_MESSAGE, 3);
  act(() => {
    emitChatSnapshot(chatHarness.callbacks(), "owner", [
      { ...queuedPromptItem(HER_ITEM_ID, QUEUED_CONTENT), createdAt: 9_000 },
    ]);
  });
}

/** A view choice this device stored for `chatId`, or `null` when it stored none. */
export function storedViewChoice(
  chatId: string,
): "detailed" | "conversation" | null {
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
