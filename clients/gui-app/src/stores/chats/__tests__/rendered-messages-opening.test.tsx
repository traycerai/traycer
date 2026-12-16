import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { PendingUserMessage } from "@/stores/chats/chat-session-store";
import {
  useRenderedMessages,
  type OpeningRows,
  type OpeningUserRow,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";

/**
 * A new task's first message is drawn from its handoff before the chat has any
 * copy of it: as sent (no status) and keyed by its message id, so the copy
 * that arrives replaces it in place.
 */

const BINDING = {
  epicId: "epic-1",
  ownerId: "owner-1",
  ownerKind: "chat" as const,
  viewTabId: "tab-1",
};

const displayContext: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const SENDER = { type: "user", userId: "owner-1" } as const;

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function openingRow(messageId: string, text: string, timestamp: number) {
  const row: OpeningUserRow = {
    messageId,
    content: content(text),
    attachments: [],
    settings: SETTINGS,
    timestamp,
    sender: SENDER,
  };
  return row;
}

const OPENING: OpeningRows = {
  message: openingRow("message-first", "Fix the build", 1000),
  followUps: [
    openingRow("message-follow-1", "Then list open PRs", 1001),
    openingRow("message-follow-2", "And close the stale ones", 1002),
  ],
};

function pendingCopy(messageId: string, text: string): PendingUserMessage {
  return {
    clientActionId: `action-${messageId}`,
    messageId,
    content: content(text),
    attachments: [],
    sender: SENDER,
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: null,
    timestamp: 1000,
    restore: { content: content(text), browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged: false,
  };
}

function storedMessage(
  messageId: string,
  text: string,
): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: SENDER,
    message: { kind: "user", content: content(text), browserAnnotations: [] },
    timestamp: 1000,
    sessionAnchor: null,
  };
}

function inputWith(
  patch: Partial<RenderedMessagesInput>,
): RenderedMessagesInput {
  return {
    messages: [],
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    opening: OPENING,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "running",
    setupCardWindows: [],
    ...BINDING,
    ...patch,
  };
}

function render(initial: RenderedMessagesInput) {
  return renderHook(
    ({ current }: { current: RenderedMessagesInput }) =>
      useRenderedMessages(current, displayContext),
    { initialProps: { current: initial } },
  );
}

describe("a new task's opening rows", () => {
  it("draws the first message as a sent user row, then the follow-ups waiting in the order they were queued", () => {
    const { result } = render(inputWith({}));

    const userRows = result.current.filter((row) => row.role === "user");
    expect(userRows.map((row) => [row.id, row.statusLabel ?? null])).toEqual([
      ["message-first", null],
      ["message-follow-1", "Sent"],
      ["message-follow-2", "Sent"],
    ]);
    expect(userRows[0]?.content).toBe("Fix the build");
  });

  it("draws a pending copy of the first message as one sent row, never Sending", () => {
    const { result } = render(
      inputWith({
        pendingUserMessages: [pendingCopy("message-first", "Fix the build")],
      }),
    );

    const rows = result.current.filter((row) => row.id === "message-first");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.statusLabel ?? null).toBeNull();
  });

  it("is replaced by the stored message with the same id, in one row", () => {
    const view = render(inputWith({}));
    view.rerender({
      current: inputWith({
        messages: [storedMessage("message-first", "Fix the build")],
      }),
    });

    const rows = view.result.current.filter(
      (row) => row.id === "message-first",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.statusLabel ?? null).toBeNull();
    expect(
      view.result.current.filter((row) => row.id === "message-follow-1"),
    ).toHaveLength(1);
  });

  it("draws nothing of an opening when there is none", () => {
    const { result } = render(inputWith({ opening: null }));

    expect(result.current.some((row) => row.role === "user")).toBe(false);
  });
});
