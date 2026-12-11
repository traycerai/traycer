import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  AgentSender,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import type {
  ChatQueuedItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { isOldHistoryRow, oldHistoryCut } from "../old-history-cut";

/**
 * An old chat whose turn began before the fold, with a running turn: the
 * person sends, the host folds the chat at her message when it queues it, and
 * the message waits in the transcript as a sent row. It is never part of the
 * old conversation, whichever way the cut is read, and nothing of the old turn
 * sits below it once her row is stored.
 */

const BINDING = {
  epicId: "epic-1",
  ownerId: "owner-1",
  ownerKind: "chat" as const,
  viewTabId: "tab-1",
};

const OLD_TURN_STARTED_AT = 2_000;
const HER_ACCEPTED_AT = 5_000;
const HER_STORED_AT = 5_500;
const HER_QUEUED_AT = 9_000;

const SENDER: AgentSender = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude-sonnet-4",
  displayName: "Claude",
  reply: { expectsReply: false },
  inReplyTo: null,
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

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function userMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: content(text), browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

/** The old turn, begun before the fold and still running. */
function oldTurn(): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: "assistant-old",
    sender: SENDER,
    blocks: [
      {
        type: "text",
        blockId: "text-old",
        status: "completed",
        timestamp: OLD_TURN_STARTED_AT,
        text: "still working",
        providerNotice: null,
      },
    ],
    startedAt: OLD_TURN_STARTED_AT,
    timestamp: OLD_TURN_STARTED_AT,
    turnId: "turn-old",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function herWaitingItem(): Extract<ChatQueuedItem, { kind: "prompt" }> {
  return {
    kind: "prompt",
    queueItemId: "queue-her",
    messageId: "her-first",
    message: {
      kind: "user",
      content: content("Her new message"),
      browserAnnotations: [],
    },
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: HER_QUEUED_AT,
    updatedAt: HER_QUEUED_AT,
  };
}

function rowsOf(patch: Partial<RenderedMessagesInput>): ChatMessage[] {
  const input: RenderedMessagesInput = {
    messages: [userMessage("old-first", "Old question", 1_000), oldTurn()],
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "running",
    setupCardWindows: [],
    ...BINDING,
    ...patch,
  };
  const { result } = renderHook(() =>
    useRenderedMessages(input, displayContext),
  );
  return [...result.current];
}

const FOLDED_AT_HER_MESSAGE: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: "her-first",
  at: HER_ACCEPTED_AT,
};

describe("her waiting message in an old chat that has just folded", () => {
  it("is never part of the old conversation, though the host's accept time is not hers", () => {
    const rows = rowsOf({ waitingPersonSends: [herWaitingItem()] });
    const cut = oldHistoryCut({
      oldHistory: FOLDED_AT_HER_MESSAGE,
      messages: rows,
      window: null,
    });
    if (cut === null) throw new Error("expected a cut");

    const her = rows.find((row) => row.id === "her-first");
    if (her === undefined) throw new Error("expected her waiting row");
    expect(her.statusLabel).toBe("Sending");
    // Its time is this device's clock, later than the accept time.
    expect(her.createdAt).toBeGreaterThan(HER_ACCEPTED_AT);
    expect(isOldHistoryRow(cut, her)).toBe(false);
  });

  it("is not where the cut falls while it waits: the cut is the host's accept time", () => {
    const rows = rowsOf({ waitingPersonSends: [herWaitingItem()] });

    expect(
      oldHistoryCut({
        oldHistory: FOLDED_AT_HER_MESSAGE,
        messages: rows,
        window: null,
      }),
    ).toEqual({ kind: "fold", before: HER_ACCEPTED_AT });
  });

  it("leaves every row of the old turn in the old part", () => {
    const rows = rowsOf({ waitingPersonSends: [herWaitingItem()] });
    const cut = oldHistoryCut({
      oldHistory: FOLDED_AT_HER_MESSAGE,
      messages: rows,
      window: null,
    });
    if (cut === null) throw new Error("expected a cut");

    const oldRows = rows.filter((row) => row.id !== "her-first");
    const named = oldRows.filter(
      (row) => row.id === "old-first" || row.id === "assistant:turn-old",
    );
    expect(named).toHaveLength(2);
    for (const row of named) {
      expect(isOldHistoryRow(cut, row), row.id).toBe(true);
    }
  });

  it("is a stored row of hers once it arrives: the cut is by her row, and nothing of the old turn is below it", () => {
    const stored = userMessage("her-first", "Her new message", HER_STORED_AT);
    const rows = rowsOf({
      messages: [
        userMessage("old-first", "Old question", 1_000),
        oldTurn(),
        stored,
      ],
      // The queue item can outlive its stored row by a frame.
      waitingPersonSends: [herWaitingItem()],
    });
    const cut = oldHistoryCut({
      oldHistory: FOLDED_AT_HER_MESSAGE,
      messages: rows,
      window: null,
    });
    if (cut === null) throw new Error("expected a cut");

    const herIndex = rows.findIndex((row) => row.id === "her-first");
    expect(rows.filter((row) => row.id === "her-first")).toHaveLength(1);
    expect(rows[herIndex]?.statusLabel ?? null).toBeNull();
    expect(cut).toEqual({ kind: "fold", before: HER_STORED_AT });
    expect(isOldHistoryRow(cut, rows[herIndex])).toBe(false);
    // Above her row: only the old part. Nothing of the old turn is below it.
    for (const [index, row] of rows.entries()) {
      if (row.id === "old-first" || row.id === "assistant:turn-old") {
        expect(index, row.id).toBeLessThan(herIndex);
        expect(isOldHistoryRow(cut, row), row.id).toBe(true);
      }
    }
  });

  it("is read as old while the chat is still unfolded, as an immediate send is, until the host's fold arrives", () => {
    const rows = rowsOf({ waitingPersonSends: [herWaitingItem()] });
    const cut = oldHistoryCut({
      oldHistory: { version: 1, state: "unfolded" },
      messages: rows,
      window: null,
    });
    if (cut === null) throw new Error("expected a cut");
    const her = rows.find((row) => row.id === "her-first");
    if (her === undefined) throw new Error("expected her waiting row");

    expect(cut).toEqual({ kind: "whole" });
    expect(isOldHistoryRow(cut, her)).toBe(true);
  });
});
