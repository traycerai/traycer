import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  projectActivityTranscript,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import { waitingInterview } from "./windowed-session-fixtures";
import { savedToolCall } from "@/__tests__/browser/saved-conversation-messages";
import { describe, expect, it, vi } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { buildChatFindRows } from "@/components/chat/chat-find-projection";
import { useChatAnnouncements } from "@/stores/chats/chat-announcements";
import { act, renderHook } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ToolCallFeedbackDraftStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  AgentSender,
  ChatEvent,
  ChatSessionAnchor,
  ContentBlock,
  Message,
  ProviderNoticeKind,
  UserMessageSender,
} from "@traycer/protocol/persistence/epic/schemas";
import type { TurnCheckpointManifest } from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import type {
  ChatActiveTurn,
  ChatQueuedPromptItem,
  ChatQueueSteerMode,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  LiveAssistantMessage,
  PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { collectAssistantReplyText } from "@/lib/chat/collect-assistant-reply-text";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import { courierBotDoing } from "@/components/courier/courier-bot-doing";
import {
  transcriptShowsWorkingRow,
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { PendingTurn } from "@/stores/chats/chat-send-state";
import type {
  ChatMessage,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { messageIdForBlock } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import {
  isTaskTodoToolName,
  parseTaskTodoToolPayloads,
} from "@traycer/protocol/host/agent/gui/task-todo-tools";
import {
  RETRY_ENDED_ERROR_CODE,
  RETRY_IN_PROGRESS_ERROR_CODE,
  RETRY_RECOVERED_ERROR_CODE,
} from "@traycer/protocol/host/agent/gui/retry-feedback";
const PENDING: ToolCallFeedbackDraftStamp = {
  category: "tool_problem",
  toolName: "traycer_run_shell",
  goal: "Restart a shell with a new working directory.",
  observed: "The process kept the old directory.",
  suggestion: null,
  suggestDiagnostics: false,
  state: "pending",
  decidedAt: null,
  failureReason: null,
};

const draftProjection = {
  source: {
    hostId: "host-1",
    epicId: "epic-1",
    chatId: "chat-1",
    blockId: "block-1",
  },
  draft: PENDING,
};

// Mirror the host accumulator: a persisted tool_call/approval block carries
// precomputed display fields, not the raw input. Computed via the same protocol
// helpers so block fixtures match what the host writes.
function toolCallInputFields(toolName: string, input: unknown) {
  return {
    inputSummary: deriveToolInputSummary(toolName, input),
    inputDetail: deriveToolInputDetail(toolName, input),
    taskTodoItems: isTaskTodoToolName(toolName)
      ? parseTaskTodoToolPayloads({ toolName, payloads: [input] })
      : null,
  };
}
function approvalInputFields(toolName: string, input: unknown) {
  return {
    inputSummary: deriveToolInputSummary(toolName, input),
    inputDetail: deriveToolInputDetail(toolName, input),
  };
}

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

// Chat-tile binding identity required by every `RenderedMessagesInput`. Stable
// across renders in real usage, so it's a shared constant spread into each
// fixture; the setup-card integration tests below exercise it directly.
const BINDING = {
  epicId: "epic-1",
  ownerId: "owner-1",
  ownerKind: "chat",
  viewTabId: "tab-1",
} satisfies Pick<
  RenderedMessagesInput,
  "epicId" | "ownerId" | "ownerKind" | "viewTabId"
>;

function userMessage(messageId: string): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: CONTENT,
      browserAnnotations: [],
    },
    timestamp: 1000 + messageId.length,
    sessionAnchor: null,
  };
}

// `userMessage` derives its timestamp from the id length (~1000s), so it can't
// sort after an assistant turn. Use this when a send must land later in time
// (e.g. a mid-chat worktree-creating send issued after an earlier exchange).
function userMessageAt(
  messageId: string,
  timestamp: number,
): Extract<Message, { role: "user" }> {
  return { ...userMessage(messageId), timestamp };
}

function claudeSessionAnchor(
  profileId: string | null,
  labelSnapshot: string | null,
): ChatSessionAnchor {
  return {
    profileId,
    labelSnapshot,
    accountUuid: null,
    accentColor: null,
    harnessId: "claude",
    hostId: "host-1",
    sessionId: "session-1",
    sessionWorkspaceSnapshot: {
      workspaceKind: "session-snapshot",
      primaryWorkspace: "/repo",
      secondaryWorkspaces: [],
    },
    claudeMessageUuid: "claude-message-1",
    turnTailUuid: null,
    createdAt: 1000,
    coveredUntilMessageId: null,
  };
}

function steerRequestedQueueItem(
  queueItemId: string,
  messageId: string,
  mode: ChatQueueSteerMode,
): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId,
    messageId,
    message: {
      kind: "user",
      content: CONTENT,
      browserAnnotations: [],
    },
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" as const },
    sentFromHostId: null,
    delivery: mode === "safe_point" ? "same_turn" : "next_turn",
    status: "steer_requested",
    targetTurnId: "turn-1",
    steerRequest: {
      mode,
      targetTurnId: "turn-1",
      requestedAt: 2000,
    },
    fallbackReason: null,
    createdAt: 1900,
    updatedAt: 2000,
  };
}

function fallbackQueueItem(item: ChatQueuedPromptItem): ChatQueuedPromptItem {
  return {
    ...item,
    delivery: "next_turn",
    status: "fallback",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: "The active turn ended before a safe point appeared.",
    updatedAt: 2100,
  };
}

function queueEvent(input: {
  readonly type: Extract<
    ChatEvent["type"],
    "queue.steerRequested" | "queue.fallback" | "queue.resumed"
  >;
  readonly timestamp: number;
  readonly messageId: string | null;
  readonly queueItemId: string | null;
  readonly metadata: ChatEvent["metadata"];
}): ChatEvent {
  return {
    eventId: `event:${input.type}:${input.timestamp}`,
    type: input.type,
    timestamp: input.timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: "turn-1",
    messageId: input.messageId,
    queueItemId: input.queueItemId,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: input.metadata,
  };
}

function waitEvent(input: {
  readonly type: Extract<
    ChatEvent["type"],
    | "approval.requested"
    | "approval.resolved"
    | "approval.denied"
    | "approval.abandoned"
    | "interview.requested"
    | "interview.resolved"
    | "interview.errored"
  >;
  readonly timestamp: number;
  readonly turnId: string;
  readonly approvalId: string | null;
  readonly blockId: string | null;
}): ChatEvent {
  return {
    eventId: `event:${input.type}:${input.timestamp}`,
    type: input.type,
    timestamp: input.timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: input.turnId,
    messageId: null,
    queueItemId: null,
    approvalId: input.approvalId,
    blockId: input.blockId,
    severity: "info",
    metadata: null,
  };
}

const ASSISTANT_SENDER: AgentSender = {
  type: "agent" as const,
  harnessId: "claude" as const,
  agentId: "claude-sonnet-4",
  displayName: "Claude Sonnet 4",
  reply: { expectsReply: false },
  inReplyTo: null,
};

function assistantMessage(
  turnId: string,
  timestamp: number,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: turnId,
    sender: ASSISTANT_SENDER,
    blocks: [],
    startedAt: timestamp,
    timestamp,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function plainTextBlock(
  blockId: string,
  timestamp: number,
  text: string,
): Extract<Message, { role: "assistant" }>["blocks"][number] {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp,
    text,
    providerNotice: null,
  };
}

function codexAssistantMessage(
  turnId: string,
  timestamp: number,
): Extract<Message, { role: "assistant" }> {
  return {
    ...assistantMessage(turnId, timestamp),
    sender: {
      ...ASSISTANT_SENDER,
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
    },
  };
}

function codexRetryBlock(input: {
  readonly blockId: string;
  readonly timestamp: number;
  readonly code: string;
  readonly message: string;
}): Extract<Message, { role: "assistant" }>["blocks"][number] {
  return {
    type: "error",
    blockId: input.blockId,
    status: "completed",
    timestamp: input.timestamp,
    message: input.message,
    recoverable: true,
    code: input.code,
    failure: null,
  };
}

function checkpointManifest(
  checkpointId: string,
  filePath: string,
): TurnCheckpointManifest {
  return {
    schemaVersion: 1,
    checkpointId,
    capturingUserId: "owner-1",
    capturingHostId: "host-1",
    allowedRoots: ["/repo"],
    workingDirectory: "/repo",
    capturedAt: 2000,
    entries: [
      {
        filePath,
        operation: "edit",
        beforeHash: "before",
        afterHash: "after",
        undoable: true,
        reason: null,
      },
    ],
  };
}

function fileChangeBlock(
  filePath: string,
): Extract<Message, { role: "assistant" }>["blocks"][number] {
  return {
    type: "file_change",
    blockId: `file:${filePath}`,
    filePath,
    operation: "edit",
    diffSource: "snapshot",
    beforeHash: "a".repeat(64),
    afterHash: "b".repeat(64),
    additions: 1,
    deletions: 1,
    reason: "snapshot",
    request: null,
    status: "completed",
    timestamp: 2001,
  };
}

function checkpointEvent(manifest: TurnCheckpointManifest): ChatEvent {
  return {
    eventId: `event:${manifest.checkpointId}`,
    type: "checkpoint.captured",
    timestamp: manifest.capturedAt,
    clientActionId: null,
    actor: null,
    message: "Checkpoint captured.",
    turnId: manifest.checkpointId,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: { ...manifest },
  };
}

function persistedPlanBlock(input: {
  readonly contentHash: string;
  readonly revision: number;
  readonly preview: string;
  readonly timestamp: number;
}): Extract<ContentBlock, { type: "plan" }> {
  return {
    type: "plan",
    blockId: "plan:block-1",
    status: "completed",
    timestamp: input.timestamp,
    planStatus: "ready",
    planId: "plan-1",
    harnessId: "codex",
    source: {
      harnessId: "codex",
      sessionId: "session-1",
      turnId: "turn-plan-refresh",
      kind: "structured",
    },
    title: "Stable plan",
    summary: null,
    markdownPreview: input.preview,
    fullContentRef: { kind: "plan_content", hash: input.contentHash },
    steps: [
      {
        id: "step-1",
        text: input.preview,
        status: "pending",
        activeForm: null,
      },
    ],
    actions: [],
    approvalId: null,
    supersededByPlanId: null,
    metadata: { planRevision: input.revision },
  };
}

const displayContext: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: (_sender, reasoningEffort) =>
    reasoningEffort === null ? null : `Resolved ${reasoningEffort}`,
  resolveAgentServiceTierLabel: (_sender, serviceTier) =>
    serviceTier === null ? null : `Resolved ${serviceTier}`,
  contentBlocksPreview: () => "",
};

/**
 * Domain-local RenderedMessages test driver.
 *
 * Owns the canonical input defaults (binding identity + empty/idle fields)
 * so scenarios only declare the deltas that matter for the behavior under
 * test. Prefer renderRenderedMessages(patch) over hand-rolled renderHook
 * plus full binding/default objects. For multi-step cases, patch merges
 * onto the current input and re-renders without re-stating defaults.
 */
const CANONICAL_RENDERED_MESSAGES_INPUT: RenderedMessagesInput = {
  messages: [],
  events: [],
  rowContext: {},
  pendingUserMessages: [],
  withdrawnMessageId: null,
  liveAssistantMessage: null,
  activeTurn: null,
  runStatus: "idle",
  setupCardWindows: [],
  ...BINDING,
};

function renderedMessagesInput(
  patch: Partial<RenderedMessagesInput>,
): RenderedMessagesInput {
  return { ...CANONICAL_RENDERED_MESSAGES_INPUT, ...patch };
}

function renderRenderedMessages(patch: Partial<RenderedMessagesInput>) {
  let current = renderedMessagesInput(patch);
  const hook = renderHook(
    ({ value }: { value: RenderedMessagesInput }) =>
      useRenderedMessages(value, displayContext),
    { initialProps: { value: current } },
  );

  return {
    result: hook.result,
    patch(next: Partial<RenderedMessagesInput>): void {
      current = { ...current, ...next };
      hook.rerender({ value: current });
    },
    set(next: RenderedMessagesInput): void {
      current = next;
      hook.rerender({ value: current });
    },
    /** Re-render with the same input reference (identity-cache cases). */
    rerender(): void {
      hook.rerender({ value: current });
    },
  };
}

describe("useRenderedMessages", () => {
  it("keeps a message-delivery accepted row (providerHistory: excluded) as the canonical visible row, not hidden or duplicated", () => {
    // `providerHistory: "excluded"` is a PROVIDER-context fact (this row is
    // withheld from the model until the delivery reaches `started`) - it must
    // never be read as a UI visibility flag, and the rendered row carries no
    // trace of it at all (the phase footer and row actions are driven
    // entirely by `messageDelivery`/`deliveryPhase`, computed elsewhere). The
    // row is the one and only representation of this prompt in the
    // transcript; there is no separate queue-derived bubble for it to
    // collide with.
    const accepted = {
      ...userMessage("message-1"),
      providerHistory: "excluded" as const,
    };
    const driver = renderRenderedMessages({ messages: [accepted] });

    expect(driver.result.current).toHaveLength(1);
    const row = driver.result.current.at(0);
    expect(row?.persistentMessageId).toBe("message-1");
    expect(row?.role).toBe("user");
  });

  it("projects an explicitly anchored send failure into a stable inline error row", () => {
    const failure = {
      eventId: "queued-preparation-failure",
      type: "send.failed",
      timestamp: 2_000,
      clientActionId: null,
      actor: null,
      message: "The queued prompt could not be prepared.",
      turnId: null,
      messageId: null,
      queueItemId: "queue-item-1",
      approvalId: null,
      blockId: null,
      severity: "warning",
      metadata: {
        code: "QUEUED_PROMPT_PREPARATION_FAILED",
        notificationAnchor: true,
      },
    } satisfies ChatEvent;
    const { result } = renderRenderedMessages({ events: [failure] });

    expect(result.current).toHaveLength(1);
    expect(result.current[0]).toMatchObject({
      id: "chat-event:queued-preparation-failure",
      role: "assistant",
      segments: [
        {
          kind: "error",
          message: "The queued prompt could not be prepared.",
          code: "QUEUED_PROMPT_PREPARATION_FAILED",
        },
      ],
    });
  });

  it("projects persisted plan blocks into plan segments", () => {
    const assistant = assistantMessage("turn-plan", 2000);
    const planBlock = {
      type: "plan",
      blockId: "plan:block-1",
      status: "completed",
      timestamp: 2400,
      planStatus: "awaiting_approval",
      planId: "plan-1",
      harnessId: "codex",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-plan",
        kind: "structured",
      },
      title: "Review renderer plan",
      summary: "Render plans as cards.",
      markdownPreview: "## Renderer plan\n- Add a card",
      fullContentRef: { kind: "plan_content", hash: "hash-1" },
      steps: [
        {
          id: "step-1",
          text: "Add a card",
          status: "pending",
          activeForm: null,
        },
      ],
      actions: [
        {
          id: "implement",
          label: "Implement",
          decision: "approve",
          variant: "primary",
        },
      ],
      approvalId: "approval-1",
      supersededByPlanId: null,
      metadata: { planRevision: 7 },
    } satisfies Extract<Message, { role: "assistant" }>["blocks"][number];
    const { result } = renderRenderedMessages({
      messages: [{ ...assistant, blocks: [planBlock] }],
    });

    const segment = result.current[0]?.segments[0];
    expect(segment.kind).toBe("plan");
    if (segment.kind !== "plan") throw new Error("expected plan segment");
    expect(segment.planId).toBe("plan-1");
    expect(segment.planStatus).toBe("awaiting_approval");
    expect(segment.fullContentRef?.hash).toBe("hash-1");
    expect(segment.contentIdentity).toBe("hash-1");
    expect(segment.actions[0]?.label).toBe("Implement");
  });

  it("does not render a content-less plan block even when it carries actions and an approvalId", () => {
    // A plan only renders once it carries content (markdownPreview / steps /
    // fullContentRef). A status-only block - here `awaiting_approval` with
    // actions + an approvalId but no body - must NOT surface as a blank card.
    const assistant = assistantMessage("turn-empty-actionable-plan", 2000);
    const planBlock = {
      type: "plan",
      blockId: "plan:block-actionable-empty",
      status: "streaming",
      timestamp: 2400,
      planStatus: "awaiting_approval",
      planId: "plan-actionable-empty",
      harnessId: "claude",
      source: {
        harnessId: "claude",
        sessionId: "session-1",
        turnId: "turn-empty-actionable-plan",
        kind: "approval-plan",
      },
      title: "Plan",
      summary: null,
      markdownPreview: "",
      fullContentRef: null,
      steps: [],
      actions: [
        {
          id: "implement",
          label: "Implement",
          decision: "approve",
          variant: "primary",
        },
      ],
      approvalId: "approval-empty-plan",
      supersededByPlanId: null,
      metadata: {},
    } satisfies Extract<Message, { role: "assistant" }>["blocks"][number];

    const { result } = renderRenderedMessages({
      messages: [{ ...assistant, blocks: [planBlock] }],
    });

    const segments = result.current[0]?.segments ?? [];
    expect(segments.some((segment) => segment.kind === "plan")).toBe(false);
  });

  it("refreshes a stable plan segment when its content identity changes", () => {
    const assistant = assistantMessage("turn-plan-refresh", 2000);
    const initial = renderedMessagesInput({
      messages: [
        {
          ...assistant,
          blocks: [
            persistedPlanBlock({
              contentHash: "hash-1",
              revision: 1,
              preview: "## First plan\n- First step",
              timestamp: 2400,
            }),
          ],
        },
      ],
    });
    const updated = {
      ...initial,
      messages: [
        {
          ...assistant,
          blocks: [
            persistedPlanBlock({
              contentHash: "hash-2",
              revision: 2,
              preview: "## Second plan\n- Second step",
              timestamp: 2400,
            }),
          ],
        },
      ],
    };

    const driver = renderRenderedMessages(initial);
    // `.at(0)` rather than `[0]` throughout this file: with
    // `noUncheckedIndexedAccess` off, an indexed read is typed non-optional, so
    // a `=== undefined` guard is a no-overlap condition `no-unnecessary-condition`
    // rejects - while the value really can be absent at runtime, and `.kind` then
    // throws a TypeError over the intended diagnostic. `.at()` returns the honest
    // `| undefined`, which makes the guard both necessary and legal.
    const firstSegment = driver.result.current.at(0)?.segments.at(0);
    if (firstSegment === undefined || firstSegment.kind !== "plan") {
      throw new Error("expected plan segment");
    }
    expect(firstSegment.contentIdentity).toBe("hash-1");
    expect(firstSegment.markdownPreview).toContain("First plan");

    driver.set(updated);

    const secondSegment = driver.result.current.at(0)?.segments.at(0);
    if (secondSegment === undefined || secondSegment.kind !== "plan") {
      throw new Error("expected plan segment");
    }
    expect(secondSegment.planId).toBe("plan-1");
    expect(secondSegment.contentIdentity).toBe("hash-2");
    expect(secondSegment.markdownPreview).toContain("Second plan");
  });

  it("continues projecting persisted text, todo, and generic approval blocks without plan conversion", () => {
    const assistant = assistantMessage("turn-old-flows", 2000);
    const { result } = renderRenderedMessages({
      messages: [
        {
          ...assistant,
          blocks: [
            {
              type: "text",
              blockId: "text-1",
              status: "completed",
              timestamp: 2010,
              providerNotice: null,
              text: "Normal assistant text.",
            },
            {
              type: "todo",
              blockId: "todo-1",
              status: "completed",
              timestamp: 2020,
              items: [
                {
                  id: "todo-item-1",
                  text: "Generic checklist item",
                  status: "pending",
                  priority: null,
                  activeForm: null,
                },
              ],
            },
            {
              type: "approval",
              blockId: "approval-1",
              status: "completed",
              timestamp: 2030,
              toolName: "Shell",
              description: "Run command",
              ...approvalInputFields("Shell", { command: "pwd" }),
              decision: null,
              request: null,
            },
          ],
        },
      ],
    });

    const segments = result.current[0]?.segments ?? [];
    expect(segments.map((segment) => segment.kind)).toEqual([
      "text",
      "todo",
      "approval",
    ]);
    expect(segments[1]).toMatchObject({
      kind: "todo",
      items: [expect.objectContaining({ text: "Generic checklist item" })],
    });
    expect(segments[2]).toMatchObject({
      kind: "approval",
      toolName: "Shell",
      decision: null,
    });
  });

  it("projects a text block with providerNotice into a provider_notice segment while an ordinary text block stays a text segment", () => {
    const assistant = assistantMessage("turn-notice", 2000);
    const { result } = renderRenderedMessages({
      messages: [
        {
          ...assistant,
          blocks: [
            {
              type: "text",
              blockId: "text-1",
              status: "completed",
              timestamp: 2001,
              text: "Plain assistant reply.",
              providerNotice: null,
            },
            {
              type: "text",
              blockId: "text-2",
              status: "completed",
              timestamp: 2002,
              text: "Codex switched from gpt-5 to gpt-5-safe.",
              providerNotice: {
                harnessId: "codex",
                noticeKind: "model_rerouted",
                tone: "warning",
                title: "Model changed",
                message: "Codex switched from gpt-5 to gpt-5-safe.",
                details: [{ label: "Reason", value: "highRiskCyberActivity" }],
                metadata: {
                  type: "model_rerouted",
                  fromModel: "gpt-5",
                  toModel: "gpt-5-safe",
                  reason: "highRiskCyberActivity",
                },
              },
            },
          ],
        },
      ],
    });

    const segments = result.current[0]?.segments ?? [];
    expect(segments.map((segment) => segment.kind)).toEqual([
      "text",
      "provider_notice",
    ]);
    const notice = segments[1];
    if (notice.kind !== "provider_notice") {
      throw new Error("expected a provider_notice segment");
    }
    expect(notice.status).toBe("completed");
    expect(notice.tone).toBe("warning");
    expect(notice.title).toBe("Model changed");
    expect(notice.message).toBe("Codex switched from gpt-5 to gpt-5-safe.");
    expect(notice.details).toEqual([
      { label: "Reason", value: "highRiskCyberActivity" },
    ]);
    expect(notice.parentId).toBeNull();
  });

  function renderBotStep(
    harnessId: AgentSender["harnessId"],
    block: ContentBlock,
  ) {
    const turnId = "turn1";
    const assistant = {
      ...assistantMessage(turnId, 1000),
      sender: { ...ASSISTANT_SENDER, harnessId },
      blocks: [block],
    };
    const driver = renderRenderedMessages({
      messages: [assistant],
      activeTurn: { ...RUNNING_ACTIVE_TURN, harnessId, turnId },
      runStatus: "running",
    });
    return {
      step: () => courierBotDoing(driver.result.current, turnId, () => "agent"),
      detail: () => driver.result.current[0].segments[0],
      replace: (next: ContentBlock) =>
        driver.patch({ messages: [{ ...assistant, blocks: [next] }] }),
      endTurn: () =>
        driver.patch({
          activeTurn: null,
          runStatus: "idle",
          events: [
            {
              eventId: `event:turn.completed:${turnId}`,
              type: "turn.completed",
              timestamp: 1002,
              clientActionId: null,
              actor: null,
              message: "Turn completed.",
              turnId,
              messageId: null,
              queueItemId: null,
              approvalId: null,
              blockId: null,
              severity: "info",
              metadata: null,
            },
          ],
        }),
    };
  }

  it.each([
    {
      harnessId: "opencode",
      blockId: "opencode-retry:sess-1",
      retryTitle: "The model is retrying",
      retryMessage:
        "The model did not accept the request, so it is being sent again (attempt 1). The reply starts once it goes through.",
      finishedTitle: "The retry has ended",
      finishedMessage: "The request went through, or the turn ended.",
    },
    {
      harnessId: "claude",
      blockId: "claude-api-retry:turn1",
      retryTitle: "Claude Code is retrying the API request",
      retryMessage: "Attempt 1 of 3 after HTTP 529; retrying in 500 ms.",
      finishedTitle: "Claude Code API retry finished",
      finishedMessage: "The request resumed or the turn ended.",
    },
  ] as const)(
    "shows a streaming $harnessId retry in the bot window and stops when it completes",
    ({
      harnessId,
      blockId,
      retryTitle,
      retryMessage,
      finishedTitle,
      finishedMessage,
    }) => {
      const block = {
        type: "text" as const,
        blockId,
        status: "streaming" as const,
        timestamp: 1000,
        parentBlockId: null,
        text: `${retryTitle}\n\n${retryMessage}`,
        providerNotice: {
          harnessId,
          noticeKind: "harness_message" as const,
          tone: "warning" as const,
          title: retryTitle,
          message: retryMessage,
          details: [],
          metadata: null,
        },
      };
      const bot = renderBotStep(harnessId, block);
      expect(bot.detail()).toMatchObject({
        kind: "provider_notice",
        status: "streaming",
        tone: "warning",
        title: retryTitle,
        message: retryMessage,
        details: [],
      });
      expect(bot.detail()).not.toHaveProperty("presentation");
      expect(bot.step()).toBe("retrying");

      bot.replace({
        ...block,
        status: "completed",
        timestamp: 1001,
        text: `${finishedTitle}\n\n${finishedMessage}`,
        providerNotice: {
          ...block.providerNotice,
          tone: "info",
          title: finishedTitle,
          message: finishedMessage,
        },
      });
      expect(bot.detail()).toMatchObject({
        kind: "provider_notice",
        status: "completed",
        title: finishedTitle,
        message: finishedMessage,
      });
      expect(bot.step()).toBe("working");
    },
  );

  it.each([
    {
      harnessId: "pi",
      retryMessage:
        "Provider overloaded — Pi is retrying automatically (attempt 1/3, next in 1s): Rate limited",
    },
    {
      harnessId: "omp",
      retryMessage:
        "Provider error — omp is retrying automatically (attempt 1/3, next in 1s): Rate limited",
    },
  ] as const)(
    "shows $harnessId retry progress in the bot window and keeps the detailed error",
    ({ harnessId, retryMessage }) => {
      const block = {
        type: "error" as const,
        blockId: "retry:turn1:1",
        status: "errored" as const,
        timestamp: 1000,
        message: retryMessage,
        recoverable: true,
        code: RETRY_IN_PROGRESS_ERROR_CODE,
        failure: null,
      };
      const bot = renderBotStep(harnessId, block);
      expect(bot.detail()).toMatchObject({
        kind: "error",
        message: retryMessage,
        code: RETRY_IN_PROGRESS_ERROR_CODE,
      });
      expect(bot.step()).toBe("retrying");

      bot.replace({
        ...block,
        timestamp: 1001,
        message: "Provider recovered after 1 attempt.",
        code: RETRY_RECOVERED_ERROR_CODE,
      });
      expect(bot.detail()).toMatchObject({
        kind: "error",
        code: RETRY_RECOVERED_ERROR_CODE,
      });
      expect(bot.step()).toBe("working");

      const endedBot = renderBotStep(harnessId, block);
      endedBot.endTurn();
      expect(endedBot.detail()).toMatchObject({
        kind: "error",
        code: RETRY_IN_PROGRESS_ERROR_CODE,
      });
      expect(endedBot.step()).toBe("working");
    },
  );

  it.each([true, false])(
    "projects a live Codex retry as an informational harness provider notice when activeTurn is present: %s",
    (hasActiveTurn) => {
      const assistant = codexAssistantMessage("turn-codex-retry", 2000);
      assistant.blocks = [
        codexRetryBlock({
          blockId: "codex-retry-1",
          timestamp: 2001,
          code: RETRY_IN_PROGRESS_ERROR_CODE,
          message: "Reconnecting… 2/5",
        }),
      ];

      const activeTurn = {
        agentMode: "regular" as const,
        sameTurnSteeringSupported: false,
        turnId: "turn-codex-retry",
        status: "running" as const,
        harnessId: "codex" as const,
        model: "gpt-5-codex",
        profileId: null,
        userMessageId: null,
        startedAt: 2000,
        updatedAt: 2001,
        reasoningEffort: null,
        serviceTier: null,
      };
      const { result } = renderRenderedMessages({
        messages: [assistant],
        activeTurn: hasActiveTurn ? activeTurn : null,
        runStatus: hasActiveTurn ? "running" : "idle",
      });

      const segment = result.current[0]?.segments[0];
      expect(segment).toMatchObject({
        kind: "provider_notice",
        noticeKind: "harness_message",
        presentation: "retry",
        tone: "info",
        title: "Reconnecting 2/5",
        message: null,
        details: [{ label: "Reported by Codex", value: "Reconnecting… 2/5" }],
      });
    },
  );

  it.each([
    RETRY_RECOVERED_ERROR_CODE,
    RETRY_ENDED_ERROR_CODE,
    RETRY_IN_PROGRESS_ERROR_CODE,
  ])(
    "hides a finished Codex retry marker (%s) without hiding an ordinary error",
    (code) => {
      const assistant = codexAssistantMessage(`turn-finished-${code}`, 2000);
      assistant.blocks = [
        codexRetryBlock({
          blockId: "codex-retry-finished",
          timestamp: 2001,
          code,
          message: "Provider retry feedback",
        }),
        {
          type: "error",
          blockId: "ordinary-error",
          status: "errored",
          timestamp: 2002,
          message: "The Codex turn failed permanently.",
          recoverable: false,
          code: "server_error",
          failure: null,
        },
      ];

      const completedEvent: ChatEvent = {
        eventId: `event:turn.completed:${assistant.turnId}`,
        type: "turn.completed",
        timestamp: 2003,
        clientActionId: null,
        actor: null,
        message: "Turn completed.",
        turnId: assistant.turnId,
        messageId: null,
        queueItemId: null,
        approvalId: null,
        blockId: null,
        severity: "info",
        metadata: null,
      };
      const { result } = renderRenderedMessages({
        messages: [assistant],
        events: [completedEvent],
      });
      const assistantRow = result.current.find(
        (message) => message.role === "assistant",
      );
      expect(assistantRow?.segments.map((segment) => segment.kind)).toEqual([
        "error",
      ]);
      expect(assistantRow?.segments[0]).toMatchObject({
        kind: "error",
        message: "The Codex turn failed permanently.",
      });
    },
  );

  it("projects an error block's Host timestamp onto its error segment", () => {
    const assistant = codexAssistantMessage("turn-host-timestamp", 2000);
    assistant.blocks = [
      {
        type: "error",
        blockId: "host-stamped-error",
        status: "errored",
        timestamp: 2468,
        message: "The turn failed.",
        recoverable: false,
        code: "server_error",
        failure: null,
      },
    ];

    const { result } = renderRenderedMessages({
      messages: [assistant],
      events: [],
    });
    const assistantRow = result.current.find(
      (message) => message.role === "assistant",
    );

    expect(assistantRow?.segments[0]).toMatchObject({
      kind: "error",
      hostTimestamp: 2468,
    });
  });

  it("invalidates a same-millisecond active retry row when its message changes", () => {
    const retryBlock = (message: string) =>
      codexRetryBlock({
        blockId: "codex-retry-same-ms",
        timestamp: 2001,
        code: RETRY_IN_PROGRESS_ERROR_CODE,
        message,
      });
    const before = codexAssistantMessage("turn-codex-same-ms", 2000);
    before.blocks = [retryBlock("Reconnecting… 2/5")];
    const after = codexAssistantMessage("turn-codex-same-ms", 2000);
    after.blocks = [retryBlock("Reconnecting… 3/5")];
    const activeTurn = {
      agentMode: "regular" as const,
      sameTurnSteeringSupported: false,
      turnId: "turn-codex-same-ms",
      status: "running" as const,
      harnessId: "codex" as const,
      model: "gpt-5-codex",
      profileId: null,
      userMessageId: null,
      startedAt: 2000,
      updatedAt: 2001,
      reasoningEffort: null,
      serviceTier: null,
    };
    const driver = renderRenderedMessages({
      messages: [before],
      activeTurn,
      runStatus: "running",
    });

    expect(driver.result.current[0]?.segments[0]).toMatchObject({
      kind: "provider_notice",
      presentation: "retry",
      title: "Reconnecting 2/5",
      message: null,
    });
    driver.patch({ messages: [after] });
    expect(driver.result.current[0]?.segments[0]).toMatchObject({
      kind: "provider_notice",
      presentation: "retry",
      title: "Reconnecting 3/5",
      message: null,
      details: [{ value: "Reconnecting… 3/5" }],
    });
  });

  it("invalidates a legacy assistant error when recoverable and failure fields change", () => {
    const before: Message = {
      ...codexAssistantMessage("turn-legacy-error", 2000),
      blocks: [
        {
          type: "error",
          blockId: "legacy-error",
          status: "completed",
          timestamp: 2001,
          message: "The provider stream ended unexpectedly.",
          recoverable: true,
          code: "PROVIDER_STREAM_ERROR",
          failure: null,
        },
      ],
    };
    const after: Message = {
      ...codexAssistantMessage("turn-legacy-error", 2000),
      blocks: [
        {
          type: "error",
          blockId: "legacy-error",
          status: "completed",
          timestamp: 2001,
          message: "The provider stream ended unexpectedly.",
          recoverable: false,
          code: "PROVIDER_STREAM_ERROR",
          failure: {
            reason: "rate_limit",
            resetsAt: 3000,
            resetsAtSource: "provider",
            scope: "five_hour",
            providerDetail: "usage_limit_exceeded",
          },
        },
      ],
    };
    const driver = renderRenderedMessages({ messages: [before] });

    expect(driver.result.current.at(0)?.segments.at(0)).toMatchObject({
      kind: "error",
      hostTimestamp: 2001,
      recoverable: true,
      failure: null,
    });

    driver.patch({ messages: [after] });

    expect(driver.result.current.at(0)?.segments.at(0)).toMatchObject({
      kind: "error",
      hostTimestamp: 2001,
      recoverable: false,
      failure: {
        reason: "rate_limit",
        resetsAt: 3000,
        resetsAtSource: "provider",
        scope: "five_hour",
        providerDetail: "usage_limit_exceeded",
      },
    });
  });

  it("does not emit a row or completion footer for a finished all-hidden retry-only turn", () => {
    const assistant = codexAssistantMessage("turn-hidden-retry", 2000);
    assistant.blocks = [
      codexRetryBlock({
        blockId: "hidden-retry",
        timestamp: 2001,
        code: RETRY_ENDED_ERROR_CODE,
        message: "The Codex retry attempt ended.",
      }),
    ];

    const completedEvent: ChatEvent = {
      eventId: "event:turn.completed:turn-hidden-retry",
      type: "turn.completed",
      timestamp: 2002,
      clientActionId: null,
      actor: null,
      message: "Turn completed.",
      turnId: "turn-hidden-retry",
      messageId: null,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: null,
    };
    const { result } = renderRenderedMessages({
      messages: [assistant],
      events: [completedEvent],
    });

    expect(
      result.current.find((message) => message.role === "assistant"),
    ).toBeUndefined();
    expect(
      result.current.some((message) => message.showCompletionFooter === true),
    ).toBe(false);
  });

  it("keeps the canonical answer at part:1 when a settled retry row precedes a steer", () => {
    const content = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "continue" }],
        },
      ],
    };
    const assistant = codexAssistantMessage("turn-codex-steer-retry", 2000);
    assistant.blocks = [
      codexRetryBlock({
        blockId: "codex-retry-settled",
        timestamp: 2001,
        code: RETRY_RECOVERED_ERROR_CODE,
        message: "Codex resumed this turn.",
      }),
      {
        type: "steer",
        blockId: "steer:codex-retry",
        status: "completed",
        timestamp: 2002,
        queueItemId: "queue-codex-retry",
        messageId: "message-codex-retry-steer",
        mode: "safe_point",
        sender: null,
        content,
      },
      {
        type: "text",
        blockId: "answer-after-retry",
        status: "completed",
        timestamp: 2003,
        text: "Answer after retry.",
        providerNotice: null,
      },
    ];
    const steered = {
      ...userMessage("message-codex-retry-steer"),
      message: { kind: "user" as const, content, browserAnnotations: [] },
      timestamp: 2002,
    };

    const { result } = renderRenderedMessages({
      messages: [assistant, steered],
    });
    expect(result.current.map((message) => message.id)).toEqual([
      "message-codex-retry-steer",
      "assistant:turn-codex-steer-retry:part:1",
    ]);
    expect(
      result.current.some((message) => message.id.endsWith("part:0")),
    ).toBe(false);
    expect(result.current[1]?.segments).toMatchObject([
      { kind: "text", markdown: "Answer after retry." },
    ]);
  });

  it("retains a hidden trailing retry boundary below a steer while the turn is still running", () => {
    const content = {
      type: "doc" as const,
      content: [{ type: "paragraph" as const, content: [] }],
    };
    const assistant = codexAssistantMessage("turn-retry-boundary", 2000);
    assistant.blocks = [
      plainTextBlock("answer-before-steer", 2001, "Answer before steer."),
      {
        type: "steer",
        blockId: "steer:retry-boundary",
        status: "completed",
        timestamp: 2002,
        queueItemId: "queue-retry-boundary",
        messageId: "message-retry-boundary",
        mode: "safe_point",
        sender: null,
        content,
      },
      codexRetryBlock({
        blockId: "retry-ended-boundary",
        timestamp: 2003,
        code: RETRY_ENDED_ERROR_CODE,
        message: "The Codex retry attempt ended.",
      }),
    ];
    const steered = {
      ...userMessage("message-retry-boundary"),
      message: { kind: "user" as const, content, browserAnnotations: [] },
      timestamp: 2002,
    };

    const { result } = renderRenderedMessages({
      messages: [assistant, steered],
      activeTurn: {
        agentMode: "regular",
        sameTurnSteeringSupported: false,
        turnId: "turn-retry-boundary",
        status: "running",
        harnessId: "codex",
        model: "gpt-5-codex",
        profileId: null,
        userMessageId: null,
        startedAt: 2000,
        updatedAt: 2003,
        reasoningEffort: null,
        serviceTier: null,
      },
      runStatus: "running",
    });

    expect(result.current.map((message) => message.id)).toEqual([
      "assistant:turn-retry-boundary:part:0",
      "message-retry-boundary",
      "assistant:turn-retry-boundary:part:1",
    ]);
    expect(result.current[1]?.steeredAfterRowId).toBe(result.current[0]?.id);
    expect(
      result.current.filter(
        (message) => message.steeredAfterRowId !== undefined,
      ),
    ).toEqual([result.current[1]]);
    expect(result.current[2]).toMatchObject({
      id: "assistant:turn-retry-boundary:part:1",
      role: "assistant",
      runState: "running",
      segments: [],
    });
  });

  it("keeps the completion footer below a steer on the hidden trailing retry slice", () => {
    const content = {
      type: "doc" as const,
      content: [{ type: "paragraph" as const, content: [] }],
    };
    const assistant = {
      ...codexAssistantMessage("turn-complete-boundary", 2000),
      timestamp: 2004,
    };
    assistant.blocks = [
      plainTextBlock(
        "answer-before-complete-steer",
        2001,
        "Answer before steer.",
      ),
      {
        type: "steer",
        blockId: "steer:complete-boundary",
        status: "completed",
        timestamp: 2002,
        queueItemId: "queue-complete-boundary",
        messageId: "message-complete-boundary",
        mode: "safe_point",
        sender: null,
        content,
      },
      codexRetryBlock({
        blockId: "retry-ended-complete-boundary",
        timestamp: 2003,
        code: RETRY_ENDED_ERROR_CODE,
        message: "The Codex retry attempt ended.",
      }),
    ];
    const steered = {
      ...userMessage("message-complete-boundary"),
      message: { kind: "user" as const, content, browserAnnotations: [] },
      timestamp: 2002,
    };
    const completedEvent: ChatEvent = {
      eventId: "event:turn.completed:turn-complete-boundary",
      type: "turn.completed",
      timestamp: 2004,
      clientActionId: null,
      actor: null,
      message: "Turn completed.",
      turnId: "turn-complete-boundary",
      messageId: null,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: null,
    };

    const { result } = renderRenderedMessages({
      messages: [assistant, steered],
      events: [completedEvent],
    });

    expect(result.current.map((message) => message.id)).toEqual([
      "assistant:turn-complete-boundary:part:0",
      "message-complete-boundary",
      "assistant:turn-complete-boundary:part:1",
    ]);
    expect(result.current[2]).toMatchObject({
      id: "assistant:turn-complete-boundary:part:1",
      role: "assistant",
      segments: [],
      showCompletionFooter: true,
      completedAt: 2004,
    });
  });

  it("caches user-message renders by Message reference identity", () => {
    const u1 = userMessage("m1");
    const u2 = userMessage("m2");
    const messages = [u1, u2];
    const input = renderedMessagesInput({
      messages,
    });

    const driver = renderRenderedMessages(input);
    const first = driver.result.current;

    // Re-render with same input - every model should be the same reference.
    driver.rerender();
    const second = driver.result.current;
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
  });

  it("invalidates only the changed message slot when messages array is replaced", () => {
    const u1 = userMessage("m1");
    const u2 = userMessage("m2");
    const initial = renderedMessagesInput({
      messages: [u1, u2],
    });

    const driver = renderRenderedMessages(initial);
    const first = driver.result.current;

    // Replace `u2` with a new reference (simulating the streaming-row
    // replaceMessageAt path). `u1` reference is preserved so its cached
    // model survives.
    const u2Replaced = userMessage("m2");
    driver.patch({ messages: [u1, u2Replaced] });
    const second = driver.result.current;
    expect(second[0]).toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
  });

  it("returns assistant rows when an assistant message exists", () => {
    const a = {
      ...assistantMessage("turn-1", 2000),
      messageId: "assistant-message-1",
    };
    const { result } = renderRenderedMessages({
      messages: [a],
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.role).toBe("assistant");
    expect(result.current[0]?.id).toBe("assistant:turn-1");
    expect(result.current[0]?.persistentMessageId).toBe("assistant-message-1");
  });

  it("uses the latest assistant message id for a coalesced assistant turn", () => {
    const first = {
      ...assistantMessage("turn-1", 2000),
      messageId: "assistant-message-1",
    };
    const second = {
      ...assistantMessage("turn-1", 2400),
      messageId: "assistant-message-2",
    };
    const { result } = renderRenderedMessages({
      messages: [first, second],
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.persistentMessageId).toBe("assistant-message-2");
  });

  it("preserves structured agent-message payloads without changing row identity", () => {
    const message: Extract<Message, { role: "user" }> = {
      ...userMessage("agent-message-1"),
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "agent-sender-1",
        displayName: "Review Agent",
        reply: { expectsReply: true, responseId: "response-1" },
        inReplyTo: null,
      },
      message: {
        kind: "agent",
        content: CONTENT,
        fromAgentId: "agent-sender-1",
        senderTitle: "Review Agent",
        senderHarnessId: "harness-1",
        reply: { expectsReply: true, responseId: "response-1" },
      },
      sessionAnchor: {
        profileId: null,
        labelSnapshot: null,
        accountUuid: null,
        accentColor: null,
        harnessId: "codex",
        hostId: "host-1",
        sessionId: "session-1",
        sessionWorkspaceSnapshot: {
          workspaceKind: "session-snapshot",
          primaryWorkspace: "/repo",
          secondaryWorkspaces: [],
        },
        codexTurnId: "turn-1",
        codexUserMessageId: "codex-user-1",
        createdAt: 1000,
        coveredUntilMessageId: null,
      },
    };

    const { result } = renderRenderedMessages({
      messages: [message],
    });

    expect(result.current[0]).toMatchObject({
      id: "agent-message-1",
      persistentMessageId: "agent-message-1",
      role: "user",
      agentMessage: message.message.kind === "agent" ? message.message : null,
      sessionAnchor: message.sessionAnchor,
    });
  });

  it("carries the message a member's row replies to onto the row, and leaves the key off a row that replies to none", () => {
    const replying = {
      ...userMessageAt("message-reply", 1000),
      repliesTo: "message-target",
    };
    const plain = userMessageAt("message-plain", 2000);

    const { result } = renderRenderedMessages({ messages: [replying, plain] });

    expect(result.current[0]).toMatchObject({
      persistentMessageId: "message-reply",
      repliesTo: "message-target",
    });
    expect(result.current[1]).toMatchObject({
      persistentMessageId: "message-plain",
    });
    expect(result.current[1]).not.toHaveProperty("repliesTo");
  });

  it("threads per-turn run metadata onto the assistant row's assistantMeta", () => {
    // Distinct turnId so this turn doesn't reuse another test's cached model
    // (the per-turn cache keys on the shared display context + turnKey).
    const a: Extract<Message, { role: "assistant" }> = {
      ...assistantMessage("turn-meta", 2000),
      reasoningEffort: "high",
      serviceTier: "priority",
    };
    const { result } = renderRenderedMessages({
      messages: [a],
    });
    // `provider` comes from the sender's harnessId; the labels come from the
    // display context; reasoningEffort/serviceTier flow from the persisted
    // message through the turn accumulator.
    expect(result.current[0]?.assistantMeta).toEqual({
      provider: "claude",
      providerLabel: "Claude Code",
      profileLabel: null,
      modelLabel: null,
      reasoningEffort: "high",
      reasoningEffortLabel: "Resolved high",
      serviceTier: "priority",
      serviceTierLabel: "Resolved priority",
      // Null, not absent: this fixture's record carries no env credential, and
      // that IS the claim "the profile sign-in ran the turn".
      envCredentialVar: null,
      costUsd: null,
      costEstimated: false,
    });
  });

  it("threads the provider-session profile snapshot onto its assistant turns", () => {
    const anchoredUser = {
      ...userMessage("profile-user"),
      sessionAnchor: claudeSessionAnchor("work-profile", "Work"),
    };
    const continuationUser = userMessageAt("continuation-user", 3000);
    const { result } = renderRenderedMessages({
      messages: [
        anchoredUser,
        assistantMessage("turn-profile-1", 2000),
        continuationUser,
        assistantMessage("turn-profile-2", 4000),
      ],
    });

    const assistantRows = result.current.filter(
      (message) => message.role === "assistant",
    );
    expect(
      assistantRows.map((message) => message.assistantMeta?.profileLabel),
    ).toEqual(["Work", "Work"]);
  });

  it("takes the session anchor from the projection when the anchoring user row is cold", () => {
    // The running `currentAnchor` walk is exactly the "look at the rows around
    // this one" derivation a bounded window cannot make: hydrate the assistant
    // turn alone and the walk starts with nothing, so the saved profile label
    // disappears from a turn that had one. The host carries the anchor it used.
    const withoutContext = renderRenderedMessages({
      messages: [assistantMessage("turn-cold-anchor", 2000)],
    });
    expect(
      withoutContext.result.current.find(
        (message) => message.role === "assistant",
      )?.assistantMeta?.profileLabel,
    ).toBeNull();

    const { result } = renderRenderedMessages({
      messages: [assistantMessage("turn-cold-anchor-2", 2000)],
      rowContext: {
        "assistant:turn-cold-anchor-2": {
          sessionAnchor: claudeSessionAnchor("work-profile", "Work"),
        },
      },
    });
    expect(
      result.current.find((message) => message.role === "assistant")
        ?.assistantMeta?.profileLabel,
    ).toBe("Work");
  });

  it("anchors a legacy turn's elapsed counter on the projection's own anchor", () => {
    // A turn persisted before `startedAt` existed takes its anchor from the
    // preceding user record. A span that does not reach that record leaves the
    // walk's `lastUserTimestamp` null, and the anchor collapses onto the
    // assistant record's COMPLETION stamp - a row whose elapsed time reads
    // zero. The projection carries the anchor it actually used.
    const legacy: Extract<Message, { role: "assistant" }> = {
      ...assistantMessage("turn-legacy-anchor", 9000),
      startedAt: null,
    };
    const withoutContext = renderRenderedMessages({ messages: [legacy] });
    expect(
      withoutContext.result.current.find(
        (message) => message.role === "assistant",
      )?.createdAt,
    ).toBe(9000);

    const legacyTwo: Extract<Message, { role: "assistant" }> = {
      ...assistantMessage("turn-legacy-anchor-2", 9000),
      startedAt: null,
    };
    const { result } = renderRenderedMessages({
      messages: [legacyTwo],
      rowContext: {
        "assistant:turn-legacy-anchor-2": { legacyRowAnchorAt: 4000 },
      },
    });
    expect(
      result.current.find((message) => message.role === "assistant")?.createdAt,
    ).toBe(4000);
  });

  it("shows the initiating profile on the active turn before output starts", () => {
    const initiatingUser = {
      ...userMessage("active-profile-user"),
      sessionAnchor: claudeSessionAnchor("work-profile", "Work"),
    };
    const { result } = renderRenderedMessages({
      messages: [initiatingUser],
      activeTurn: {
        agentMode: "regular",
        sameTurnSteeringSupported: false,
        turnId: "turn-active-profile",
        status: "starting",
        harnessId: "claude",
        model: "claude-sonnet-4-5",
        reasoningEffort: "high",
        serviceTier: null,
        profileId: "work-profile",
        userMessageId: initiatingUser.messageId,
        startedAt: 2000,
        updatedAt: 2000,
      },
      runStatus: "running",
    });

    expect(
      result.current.find((message) => message.role === "assistant")
        ?.assistantMeta?.profileLabel,
    ).toBe("Work");
  });

  it("threads the turn's cost onto assistantMeta for the completion footer", () => {
    const a: Extract<Message, { role: "assistant" }> = {
      ...assistantMessage("turn-cost", 2000),
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        costUsd: 0.0456,
      },
    };
    const { result } = renderRenderedMessages({
      messages: [a],
    });
    expect(result.current[0]?.assistantMeta?.costUsd).toBe(0.0456);
  });

  it("renders confirmed steer blocks even before the persisted user row arrives", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "steer",
          blockId: "steer:queue-1",
          status: "completed",
          timestamp: 2001,
          queueItemId: "queue-1",
          messageId: "message-queue-1",
          mode: "safe_point",
          sender: null,
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "run lint next" }],
              },
            ],
          },
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    expect(result.current).toHaveLength(1);
    expect(result.current[0]).toMatchObject({
      id: "steer:queue-1",
      role: "user",
      content: "run lint next",
      persistentMessageId: null,
      steerBadge: { status: "steered", mode: "safe_point" },
    });
  });

  it("splits assistant output around steered user bubbles", () => {
    const content = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "follow up" }],
        },
      ],
    };
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "text",
          blockId: "before",
          text: "Before steer",
          status: "completed",
          timestamp: 2001,
          providerNotice: null,
        },
        {
          type: "steer",
          blockId: "steer:queue-1",
          status: "completed",
          timestamp: 2002,
          queueItemId: "queue-1",
          messageId: "message-queue-1",
          mode: "safe_point",
          sender: null,
          content,
        },
        {
          type: "text",
          blockId: "after",
          text: "After steer",
          status: "completed",
          timestamp: 2003,
          providerNotice: null,
        },
      ],
    };
    const steered: Message = {
      ...userMessage("message-queue-1"),
      message: {
        kind: "user",
        content,
        browserAnnotations: [],
      },
      timestamp: 2002,
    };

    const { result } = renderRenderedMessages({
      messages: [assistant, steered],
    });

    expect(result.current.map((message) => message.role)).toEqual([
      "assistant",
      "user",
      "assistant",
    ]);
    expect(result.current[0]?.segments).toMatchObject([
      { kind: "text", markdown: "Before steer" },
    ]);
    expect(result.current[1]).toMatchObject({
      id: "message-queue-1",
      role: "user",
      content: "follow up",
      persistentMessageId: "message-queue-1",
      steerBadge: { status: "steered", mode: "safe_point" },
    });
    expect(result.current[2]?.segments).toMatchObject([
      { kind: "text", markdown: "After steer" },
    ]);
  });

  it("renders persisted steered user messages at the steer point", () => {
    const content = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "follow up" }],
        },
      ],
    };
    const before: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "text",
          blockId: "before",
          text: "Before steer",
          status: "completed",
          timestamp: 2001,
          providerNotice: null,
        },
      ],
    };
    const steered: Message = {
      ...userMessage("message-queue-1"),
      message: {
        kind: "user",
        content,
        browserAnnotations: [],
      },
      timestamp: 2002,
    };
    const after: Message = {
      ...assistantMessage("turn-1", 2003),
      blocks: [
        {
          type: "steer",
          blockId: "steer:queue-1",
          status: "completed",
          timestamp: 2002,
          queueItemId: "queue-1",
          messageId: "message-queue-1",
          mode: "safe_point",
          sender: null,
          content,
        },
        {
          type: "text",
          blockId: "after",
          text: "After steer",
          status: "completed",
          timestamp: 2003,
          providerNotice: null,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [before, steered, after],
    });

    expect(result.current.map((message) => message.role)).toEqual([
      "assistant",
      "user",
      "assistant",
    ]);
    expect(result.current[1]).toMatchObject({
      id: "message-queue-1",
      role: "user",
      content: "follow up",
      persistentMessageId: "message-queue-1",
      steerBadge: { status: "steered", mode: "safe_point" },
    });
  });

  it("does not render unconfirmed queue steers as in-chat user bubbles", () => {
    const { result } = renderRenderedMessages({
      messages: [assistantMessage("turn-1", 2000)],
      activeTurn: {
        agentMode: "regular",
        sameTurnSteeringSupported: false,
        turnId: "turn-1",
        status: "running",
        harnessId: "claude",
        model: "claude-sonnet-4-5",
        profileId: null,
        userMessageId: null,
        startedAt: 1,
        updatedAt: 2,
        reasoningEffort: null,
        serviceTier: null,
      },
      runStatus: "running",
    });

    expect(
      result.current.some((message) => message.id === "steer:queue-1"),
    ).toBe(false);
    expect(result.current.map((message) => message.role)).toEqual([
      "assistant",
    ]);
  });

  it("badges interrupt-restart queued user rows as steered", () => {
    const requested = steerRequestedQueueItem(
      "queue-interrupt",
      "message-interrupt",
      "interrupt_restart",
    );

    const { result } = renderRenderedMessages({
      messages: [userMessage("message-interrupt")],
      events: [
        queueEvent({
          type: "queue.steerRequested",
          timestamp: 2000,
          messageId: "message-interrupt",
          queueItemId: "queue-interrupt",
          metadata: { items: [requested] },
        }),
      ],
    });

    expect(result.current[0]).toMatchObject({
      role: "user",
      persistentMessageId: "message-interrupt",
      steerBadge: { status: "steered", mode: null },
    });
  });

  it("does not badge downgraded safe-point fallback rows as steered", () => {
    const requested = steerRequestedQueueItem(
      "queue-safe",
      "message-safe",
      "safe_point",
    );
    const fallback = fallbackQueueItem(requested);

    const { result } = renderRenderedMessages({
      messages: [userMessage("message-safe")],
      events: [
        queueEvent({
          type: "queue.steerRequested",
          timestamp: 2000,
          messageId: "message-safe",
          queueItemId: "queue-safe",
          metadata: { items: [requested] },
        }),
        queueEvent({
          type: "queue.fallback",
          timestamp: 2100,
          messageId: "message-safe",
          queueItemId: "queue-safe",
          metadata: { item: fallback },
        }),
      ],
    });

    expect(result.current[0]).toMatchObject({
      role: "user",
      persistentMessageId: "message-safe",
      steerBadge: null,
    });
  });
  it("invalidates assistant turn cache when a non-last block status changes", () => {
    const streamingAssistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "text",
          blockId: "text-1",
          text: "Thinking aloud",
          status: "streaming",
          timestamp: 2001,
          providerNotice: null,
        },
        {
          type: "command",
          blockId: "command-1",
          command: "pwd",
          cwd: "/repo",
          exitCode: null,
          status: "streaming",
          timestamp: 2002,
          backgroundTask: null,
          stopped: false,
        },
      ],
    };
    const completedTextAssistant: Message = {
      ...streamingAssistant,
      blocks: [
        {
          type: "text",
          blockId: "text-1",
          text: "Thinking aloud",
          status: "completed",
          timestamp: 2003,
          providerNotice: null,
        },
        streamingAssistant.blocks[1],
      ],
    };
    const input = renderedMessagesInput({
      messages: [streamingAssistant],
      runStatus: "running",
    });

    const driver = renderRenderedMessages(input);
    const streamingSegment = driver.result.current[0].segments[0];
    expect(streamingSegment.kind).toBe("text");
    if (streamingSegment.kind !== "text") {
      throw new Error("expected text segment");
    }
    expect(streamingSegment.isStreaming).toBe(true);

    driver.patch({ messages: [completedTextAssistant] });

    const completedSegment = driver.result.current[0].segments[0];
    expect(completedSegment.kind).toBe("text");
    if (completedSegment.kind !== "text") {
      throw new Error("expected text segment");
    }
    expect(completedSegment.isStreaming).toBe(false);
  });

  it("carries a bot row's feedback draft projection onto the rendered row and refreshes it when the stamp settles", () => {
    const sent = {
      ...draftProjection,
      draft: { ...PENDING, state: "sent" as const, decidedAt: 5000 },
    };
    const row: Message = {
      ...assistantMessage("turn-1", 2000),
      feedbackDraft: draftProjection,
    };

    const driver = renderRenderedMessages({ messages: [row] });
    expect(driver.result.current[0].feedbackDraft).toEqual(draftProjection);

    // Same row id and timestamp, only the mirrored stamp changed: the cached
    // turn must not hide it.
    driver.patch({ messages: [{ ...row, feedbackDraft: sent }] });

    expect(driver.result.current[0].feedbackDraft).toEqual(sent);
  });

  describe("a bot turn's feedback draft across split rows", () => {
    const steerContent = {
      type: "doc" as const,
      content: [{ type: "paragraph" as const, content: [] }],
    };

    function steerBlock(id: string, timestamp: number) {
      return {
        type: "steer" as const,
        blockId: `steer:${id}`,
        status: "completed" as const,
        timestamp,
        queueItemId: `queue-${id}`,
        messageId: `message-${id}`,
        mode: "safe_point" as const,
        sender: null,
        content: steerContent,
      };
    }

    function steeredUser(id: string, timestamp: number): Message {
      return {
        ...userMessage(`message-${id}`),
        message: {
          kind: "user" as const,
          content: steerContent,
          browserAnnotations: [],
        },
        timestamp,
      };
    }

    function rowsCarryingDraft(
      rows: ReadonlyArray<{ readonly feedbackDraft?: unknown }>,
    ): number {
      return rows.filter((row) => row.feedbackDraft !== undefined).length;
    }

    it("renders the draft on exactly one row when a steer splits the turn", () => {
      const assistant: Message = {
        ...assistantMessage("turn-draft-split", 2000),
        feedbackDraft: draftProjection,
        blocks: [
          plainTextBlock("before-draft-split", 2001, "Before steer."),
          steerBlock("draft-split", 2002),
          plainTextBlock("after-draft-split", 2003, "After steer."),
        ],
      };

      const { result } = renderRenderedMessages({
        messages: [assistant, steeredUser("draft-split", 2002)],
      });

      expect(
        result.current.filter((row) => row.role === "assistant"),
      ).toHaveLength(2);
      expect(rowsCarryingDraft(result.current)).toBe(1);
    });

    it("renders the draft on exactly one row when a trailing steer ends the turn", () => {
      const assistant: Message = {
        ...codexAssistantMessage("turn-draft-trailing", 2000),
        timestamp: 2004,
        feedbackDraft: draftProjection,
        blocks: [
          plainTextBlock("before-draft-trailing", 2001, "Before steer."),
          steerBlock("draft-trailing", 2002),
          codexRetryBlock({
            blockId: "retry-ended-draft-trailing",
            timestamp: 2003,
            code: RETRY_ENDED_ERROR_CODE,
            message: "The Codex retry attempt ended.",
          }),
        ],
      };
      const completedEvent: ChatEvent = {
        eventId: "event:turn.completed:turn-draft-trailing",
        type: "turn.completed",
        timestamp: 2004,
        clientActionId: null,
        actor: null,
        message: "Turn completed.",
        turnId: "turn-draft-trailing",
        messageId: null,
        queueItemId: null,
        approvalId: null,
        blockId: null,
        severity: "info",
        metadata: null,
      };

      const { result } = renderRenderedMessages({
        messages: [assistant, steeredUser("draft-trailing", 2002)],
        events: [completedEvent],
      });

      expect(result.current.map((row) => row.role)).toEqual([
        "assistant",
        "user",
        "assistant",
      ]);
      expect(rowsCarryingDraft(result.current)).toBe(1);
    });
  });

  it("invalidates assistant turn cache when text changes without a timestamp change", () => {
    const partialAssistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "text",
          blockId: "text-1",
          text: "Hel",
          status: "streaming",
          timestamp: 2001,
          providerNotice: null,
        },
      ],
    };
    const expandedAssistant: Message = {
      ...partialAssistant,
      blocks: [
        {
          type: "text",
          blockId: "text-1",
          text: "Hello",
          status: "streaming",
          timestamp: 2001,
          providerNotice: null,
        },
      ],
    };
    const input = renderedMessagesInput({
      messages: [partialAssistant],
      runStatus: "running",
    });

    const driver = renderRenderedMessages(input);

    driver.patch({ messages: [expandedAssistant] });

    const segment = driver.result.current[0].segments[0];
    expect(segment.kind).toBe("text");
    if (segment.kind !== "text") {
      throw new Error("expected text segment");
    }
    expect(segment.markdown).toBe("Hello");
  });

  it("invalidates the cached provider_notice segment when its title changes without a length or timestamp change", () => {
    const providerNoticeBlock = (title: string) => ({
      type: "text" as const,
      blockId: "text-1",
      // Fixed fallback text: only the enriched notice fields change below, so
      // `block.text.length` alone (the ordinary text-block signature) would
      // NOT catch this update.
      text: "Notice.",
      status: "completed" as const,
      timestamp: 2001,
      providerNotice: {
        harnessId: "codex" as const,
        noticeKind: "model_rerouted" as const,
        tone: "warning" as const,
        title,
        message: null,
        details: [],
        metadata: null,
      },
    });
    const before: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [providerNoticeBlock("Model changed")],
    };
    const after: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [providerNoticeBlock("Model re-verified")],
    };
    const input = renderedMessagesInput({
      messages: [before],
    });

    const driver = renderRenderedMessages(input);
    const firstSegment = driver.result.current.at(0)?.segments.at(0);
    if (firstSegment === undefined || firstSegment.kind !== "provider_notice") {
      throw new Error("expected a provider_notice segment");
    }
    expect(firstSegment.title).toBe("Model changed");

    driver.patch({ messages: [after] });

    const secondSegment = driver.result.current.at(0)?.segments.at(0);
    if (
      secondSegment === undefined ||
      secondSegment.kind !== "provider_notice"
    ) {
      throw new Error("expected a provider_notice segment");
    }
    expect(secondSegment.title).toBe("Model re-verified");
  });

  it("invalidates the cached provider_notice segment when only its noticeKind changes", () => {
    // The kind is NOT a block identity: `provider_notice.upsert` replaces the
    // whole `providerNotice` object for an existing `blockId`, so a repeat
    // upsert can land a different kind on the same block. Everything else the
    // turn signature hashes is pinned equal here - same `text` (so the
    // ordinary length signature is blind), same `timestamp`, same `status`,
    // same tone/title/message/details - which is the only shape that can
    // reach the stale-cache path: two upserts inside one millisecond.
    const providerNoticeBlock = (noticeKind: ProviderNoticeKind) => ({
      type: "text" as const,
      blockId: "text-1",
      text: "Notice.",
      status: "completed" as const,
      timestamp: 2001,
      providerNotice: {
        harnessId: "codex" as const,
        noticeKind,
        tone: "info" as const,
        title: "Fallback",
        message: null,
        details: [],
        metadata: null,
      },
    });
    const before: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [providerNoticeBlock("fallback_applied")],
    };
    const after: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [providerNoticeBlock("fallback_wait_resumed")],
    };
    const input = renderedMessagesInput({ messages: [before] });

    const driver = renderRenderedMessages(input);
    const firstSegment = driver.result.current.at(0)?.segments.at(0);
    if (firstSegment === undefined || firstSegment.kind !== "provider_notice") {
      throw new Error("expected a provider_notice segment");
    }
    expect(firstSegment.noticeKind).toBe("fallback_applied");

    driver.patch({ messages: [after] });

    const secondSegment = driver.result.current.at(0)?.segments.at(0);
    if (
      secondSegment === undefined ||
      secondSegment.kind !== "provider_notice"
    ) {
      throw new Error("expected a provider_notice segment");
    }
    expect(secondSegment.noticeKind).toBe("fallback_wait_resumed");
  });

  it("uses host-supplied blocksVersion to invalidate assistant turn cache", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocksVersion: 1,
      blocks: [
        {
          type: "text",
          blockId: "text-1",
          text: "Hello",
          status: "completed",
          timestamp: 2001,
          providerNotice: null,
        },
      ],
    };
    const input = renderedMessagesInput({
      messages: [assistant],
    });

    const driver = renderRenderedMessages(input);
    const first = driver.result.current[0];

    driver.patch({ messages: [{ ...assistant, blocksVersion: 2 }] });

    expect(driver.result.current[0]).not.toBe(first);
  });

  it("keeps operational assistant blocks flat for display-time grouping", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "text",
          blockId: "text-1",
          text: "Checking.",
          status: "completed",
          timestamp: 2001,
          providerNotice: null,
        },
        {
          type: "tool_call",
          blockId: "tool-1",
          toolName: "read_file",
          ...toolCallInputFields("read_file", { path: "/repo/src/app.ts" }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "completed",
          timestamp: 2002,
          startedAt: 2002,
          endedAt: 2002,
          imageResults: [],
        },
        {
          type: "command",
          blockId: "command-1",
          command: "bun test",
          cwd: "/repo",
          exitCode: 0,
          status: "completed",
          timestamp: 2003,
          backgroundTask: null,
          stopped: false,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    expect(result.current[0]?.segments.map((segment) => segment.kind)).toEqual([
      "text",
      "tool",
      "command",
    ]);
  });

  it("carries a non-null agentMessageReceipt through to the projected tool segment", () => {
    const agentMessageSend = {
      receiverAgentId: "agent-receiver-1",
      message: "ping",
      responseId: null,
      expectReply: false,
    };
    const agentMessageReceipt = {
      receiverAgentId: "agent-receiver-1",
      messageId: "agent-msg-receipt-1",
    };
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "tool-1",
          toolName: "traycer_a2a/traycer_send_message",
          ...toolCallInputFields("traycer_a2a/traycer_send_message", {
            toAgentId: "agent-receiver-1",
            message: "ping",
          }),
          error: null,
          agentMessageSend,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "completed",
          timestamp: 2002,
          startedAt: 2002,
          endedAt: 2002,
          imageResults: [],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    const tool = (result.current[0]?.segments ?? []).find(
      (segment): segment is ToolSegment => segment.kind === "tool",
    );

    expect(tool?.agentMessageReceipt).toEqual(agentMessageReceipt);
    expect(tool?.agentMessageSend).toEqual(agentMessageSend);
  });

  describe("sent-message card stamps", () => {
    const A2A_TOOL = "traycer_a2a/traycer_send_message";
    const SHARED_IMAGE_RESOLUTIONS: Extract<
      Message,
      { role: "assistant" }
    >["imageResolutions"] = [];
    const SEND = {
      receiverAgentId: "agent-receiver-1",
      message: "ping",
      responseId: null,
      expectReply: false,
    };
    const QUEUED = {
      targetHostId: "host-b",
      eventId: "evt-1",
      state: "queued" as const,
      targetHostOffline: false,
    };
    const RECEIPT = {
      receiverAgentId: "agent-receiver-1",
      messageId: "agent-msg-receipt-1",
    };

    function sendBlock(overrides: {
      readonly delivery: typeof QUEUED | { state: "delivered" } | null;
      readonly receipt: typeof RECEIPT | null;
    }): Extract<
      Extract<Message, { role: "assistant" }>["blocks"][number],
      { type: "tool_call" }
    > {
      const delivery =
        overrides.delivery === null
          ? null
          : { ...QUEUED, ...overrides.delivery };
      return {
        type: "tool_call",
        blockId: "tool-1",
        toolName: A2A_TOOL,
        ...toolCallInputFields(A2A_TOOL, {
          toAgentId: "agent-receiver-1",
          message: "ping",
        }),
        error: null,
        agentMessageSend: SEND,
        managedCommand: null,
        sandbox: null,
        agentMessageReceipt: overrides.receipt,
        agentMessageDelivery: delivery,
        botSendReceipt: null,
        artifact: null,
        mcpApp: null,
        feedbackDraft: null,
        request: null,
        progress: null,
        backgroundOutput: null,
        backgroundTask: false,
        stopped: false,
        status: "completed",
        timestamp: 2002,
        startedAt: 2002,
        endedAt: 2002,
        imageResults: [],
      };
    }

    // The turn cache is shared across this file's tests (one display context)
    // and keyed by turn id, so each case gets its own turn.
    function recordWith(
      block: Extract<Message, { role: "assistant" }>["blocks"][number],
      turnId: string,
    ): Message {
      // One shared array: the turn cache keys on the identity of
      // `imageResolutions`, so a fresh `[]` per record would defeat the very
      // cache hit these cases are about.
      return {
        ...assistantMessage(turnId, 2000),
        imageResolutions: SHARED_IMAGE_RESOLUTIONS,
        blocks: [block],
      };
    }

    function toolSegmentOf(messages: ReadonlyArray<ChatMessage>): ToolSegment {
      const tool = (messages[0]?.segments ?? []).find(
        (segment): segment is ToolSegment => segment.kind === "tool",
      );
      if (tool === undefined) throw new Error("expected a tool segment");
      return tool;
    }

    it("reads stamps a stored block never had as null, not undefined", () => {
      // The shallow snapshot parse path runs no zod defaults, so a block
      // stored before a field existed arrives with the key genuinely absent.
      const block = sendBlock({ delivery: null, receipt: null });
      Reflect.deleteProperty(block, "agentMessageDelivery");
      Reflect.deleteProperty(block, "agentMessageReceipt");

      const { result } = renderRenderedMessages({
        messages: [recordWith(block, "turn-stamps-1")],
      });

      const tool = toolSegmentOf(result.current);
      expect(tool.agentMessageDelivery).toBeNull();
      expect(tool.agentMessageReceipt).toBeNull();
      expect(tool.agentMessageSend).toEqual(SEND);
    });

    it("reads an absent agentMessageSend as null", () => {
      const block = {
        ...sendBlock({ delivery: null, receipt: null }),
        // Not an A2A tool, so no send is derived from the input either.
        toolName: "read_file",
        ...toolCallInputFields("read_file", { path: "/repo/a.ts" }),
      };
      Reflect.deleteProperty(block, "agentMessageSend");

      const { result } = renderRenderedMessages({
        messages: [recordWith(block, "turn-stamps-2")],
      });

      expect(toolSegmentOf(result.current).agentMessageSend).toBeNull();
    });

    it("re-renders a delivery that moves queued to delivered without a blocksVersion", () => {
      const queued = recordWith(
        sendBlock({ delivery: QUEUED, receipt: null }),
        "turn-stamps-3",
      );
      if (queued.role === "assistant") {
        expect(queued.blocksVersion).toBeUndefined();
      }
      const driver = renderRenderedMessages({ messages: [queued] });
      expect(toolSegmentOf(driver.result.current).agentMessageDelivery).toEqual(
        QUEUED,
      );

      // Same status, same timestamp, a NEW record object.
      driver.patch({
        messages: [
          recordWith(
            sendBlock({ delivery: { state: "delivered" }, receipt: null }),
            "turn-stamps-3",
          ),
        ],
      });

      expect(
        toolSegmentOf(driver.result.current).agentMessageDelivery?.state,
      ).toBe("delivered");
    });

    it("re-renders a receipt that arrives on an otherwise identical block", () => {
      const driver = renderRenderedMessages({
        messages: [
          recordWith(
            sendBlock({ delivery: QUEUED, receipt: null }),
            "turn-stamps-4",
          ),
        ],
      });
      expect(
        toolSegmentOf(driver.result.current).agentMessageReceipt,
      ).toBeNull();

      driver.patch({
        messages: [
          recordWith(
            sendBlock({ delivery: QUEUED, receipt: RECEIPT }),
            "turn-stamps-4",
          ),
        ],
      });

      expect(toolSegmentOf(driver.result.current).agentMessageReceipt).toEqual(
        RECEIPT,
      );
    });

    it("re-renders a tool_call request stamp when it opens and settles without a blocksVersion", () => {
      const opened = {
        requestId: "req-versionless-1",
        input: { title: "Pick one", fields: [] },
        secret: null,
        settlement: null,
      };
      const settled = {
        ...opened,
        settlement: {
          outcome: "answered" as const,
          at: 2010,
          by: "owner" as const,
          answers: [],
          note: null,
        },
      };
      const plain = recordWith(
        sendBlock({ delivery: null, receipt: null }),
        "turn-stamps-request",
      );
      if (plain.role === "assistant") {
        expect(plain.blocksVersion).toBeUndefined();
      }
      const driver = renderRenderedMessages({ messages: [plain] });
      expect(toolSegmentOf(driver.result.current).request).toBeUndefined();

      driver.patch({
        messages: [
          recordWith(
            {
              ...sendBlock({ delivery: null, receipt: null }),
              request: opened,
            },
            "turn-stamps-request",
          ),
        ],
      });
      expect(toolSegmentOf(driver.result.current).request).toEqual(opened);

      driver.patch({
        messages: [
          recordWith(
            {
              ...sendBlock({ delivery: null, receipt: null }),
              request: settled,
            },
            "turn-stamps-request",
          ),
        ],
      });
      expect(toolSegmentOf(driver.result.current).request).toEqual(settled);
    });

    it("renders a tool call with none of the stamps the same, and reuses its turn", () => {
      const plain = (): Message =>
        recordWith(
          {
            ...sendBlock({ delivery: null, receipt: null }),
            toolName: "read_file",
            ...toolCallInputFields("read_file", { path: "/repo/a.ts" }),
            agentMessageSend: null,
          },
          "turn-stamps-5",
        );
      const driver = renderRenderedMessages({ messages: [plain()] });
      const first = driver.result.current[0];
      const firstJson = JSON.stringify(first);

      // A new record object with identical content is a cache hit.
      driver.patch({ messages: [plain()] });
      expect(driver.result.current[0]).toBe(first);
      expect(JSON.stringify(driver.result.current[0])).toBe(firstJson);
      expect(toolSegmentOf(driver.result.current)).toMatchObject({
        agentMessageSend: null,
        agentMessageReceipt: null,
        agentMessageDelivery: null,
        botSendReceipt: null,
      });

      // The same input again serves the cached model by identity.
      const settled = driver.result.current[0];
      driver.rerender();
      expect(driver.result.current[0]).toBe(settled);
    });
  });

  it("drops a resume trigger whose blockId is the immediately preceding tool segment", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "tool-1",
          toolName: "Bash",
          ...toolCallInputFields("Bash", { command: "bun run compile" }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: true,
          stopped: false,
          status: "completed",
          timestamp: 2002,
          startedAt: 2002,
          endedAt: 2002,
          imageResults: [],
        },
        {
          type: "autonomous_resume",
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed",
          timestamp: 2003,
          triggers: [
            {
              kind: "command",
              title: "bun run compile",
              status: "completed",
              summary: "Command finished",
              blockId: "tool-1",
              outputFile: null,
              mcp: null,
              managedCommand: null,
              conversationMessage: null,
              live: false,
            },
          ],
        },
        {
          type: "text",
          blockId: "text-1",
          text: "Now let's type-check.",
          status: "completed",
          timestamp: 2004,
          providerNotice: null,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    expect(result.current[0]?.segments.map((segment) => segment.kind)).toEqual([
      "tool",
      "text",
    ]);
  });

  it("keeps a wakeup resume trigger even when its blockId is the immediately preceding tool segment", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "wake-tool",
          toolName: "ScheduleWakeup",
          ...toolCallInputFields("ScheduleWakeup", {
            reason: "Review the deployment",
            prompt: "Check the health dashboard.",
          }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "completed",
          timestamp: 2002,
          startedAt: 2002,
          endedAt: 2002,
          imageResults: [],
        },
        {
          type: "autonomous_resume",
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed",
          timestamp: 2003,
          triggers: [
            {
              kind: "wakeup",
              title: "Review the deployment",
              status: "completed",
              summary: "Check the health dashboard.",
              blockId: "wake-tool",
              outputFile: null,
              mcp: null,
              managedCommand: null,
              conversationMessage: null,
              live: false,
            },
          ],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    expect(result.current[0]?.segments.map((segment) => segment.kind)).toEqual([
      "tool",
      "autonomous_resume",
    ]);
  });

  it("keeps a resume trigger whose blockId is not the immediately preceding segment", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "tool-1",
          toolName: "Bash",
          ...toolCallInputFields("Bash", { command: "bun run compile" }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: true,
          stopped: false,
          status: "completed",
          timestamp: 2002,
          startedAt: 2002,
          endedAt: 2002,
          imageResults: [],
        },
        {
          type: "text",
          blockId: "text-1",
          text: "Now let's also check this other thing.",
          providerNotice: null,
          status: "completed",
          timestamp: 2003,
        },
        {
          type: "autonomous_resume",
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed",
          timestamp: 2004,
          triggers: [
            {
              kind: "command",
              title: "bun run compile",
              status: "completed",
              summary: "Command finished",
              blockId: "tool-1",
              outputFile: null,
              mcp: null,
              managedCommand: null,
              conversationMessage: null,
              live: false,
            },
          ],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    expect(result.current[0]?.segments.map((segment) => segment.kind)).toEqual([
      "tool",
      "text",
      "autonomous_resume",
    ]);
  });

  it("drops a resume trigger for a subagent whose last raw child segment differs from the visible parent card", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-1",
          name: "Investigate lifecycle",
          task: "Investigate the lifecycle.",
          progressUpdates: [],
          result: "Done.",
          status: "completed",
          timestamp: 2001,
          startedAt: 2000,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
        {
          type: "tool_call",
          blockId: "child-tool-1",
          parentBlockId: "agent-1",
          toolName: "read_file",
          ...toolCallInputFields("read_file", { path: "/repo/src/app.ts" }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "completed",
          timestamp: 2002,
          startedAt: 2002,
          endedAt: 2002,
          imageResults: [],
        },
        {
          // The resume trigger's blockId targets the subagent itself, but in
          // raw block order the immediately preceding block is the child tool
          // call nested under it - the scenario suppressRedundantResumeMarkers
          // must catch by comparing against the visible (post-nesting) order.
          type: "autonomous_resume",
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed",
          timestamp: 2003,
          triggers: [
            {
              kind: "subagent",
              title: "Investigate lifecycle",
              status: "completed",
              summary: "Subagent finished",
              blockId: "agent-1",
              outputFile: null,
              mcp: null,
              managedCommand: null,
              conversationMessage: null,
              live: false,
            },
          ],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    expect(result.current[0]?.segments.map((segment) => segment.kind)).toEqual([
      "subagent",
    ]);
  });

  it("drops prompt-less subagent blocks from background command tasks", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-1",
          name: "Explore Sentry structure",
          task: "Explore Sentry usage across the repo.",
          progressUpdates: ["Reading sentry.ts"],
          result: null,
          status: "streaming",
          timestamp: 2001,
          startedAt: 2001,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
        {
          type: "subagent",
          agentType: null,
          blockId: "background-command-1",
          name: 'find /repo -name "*sentry*"',
          task: null,
          progressUpdates: [],
          result: 'find /repo -name "*sentry*"',
          status: "completed",
          timestamp: 2002,
          startedAt: 2002,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
      runStatus: "running",
    });

    const subagents =
      result.current[0]?.segments.filter(
        (segment) => segment.kind === "subagent",
      ) ?? [];

    expect(subagents).toHaveLength(1);
    expect(subagents[0]?.id).toBe("agent-1");
  });

  it("suppresses the spawn tool_call row in favor of the sub-agent card", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "toolu_1",
          toolName: "Agent",
          ...toolCallInputFields("Agent", {
            description: "Codex app-server lifecycle in host",
            prompt: "Investigate the lifecycle.",
          }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "streaming",
          timestamp: 2001,
          startedAt: 2001,
          endedAt: null,
          imageResults: [],
        },
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-1",
          name: "Codex app-server lifecycle in host",
          task: "Investigate the lifecycle.",
          progressUpdates: ["Running find ..."],
          result: null,
          status: "streaming",
          timestamp: 2002,
          startedAt: 2001,
          spawnToolCallId: "toolu_1",
          stopped: false,
          workflowMeta: null,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
      runStatus: "running",
    });

    const segments = result.current[0]?.segments ?? [];
    // The duplicate spawn tool row is dropped (parity with file-edit tool calls).
    expect(
      segments.some(
        (segment) => segment.kind === "tool" && segment.id === "toolu_1",
      ),
    ).toBe(false);
    // The card remains as the sole representation, carrying the timer anchor.
    const subagent = segments.find((segment) => segment.kind === "subagent");
    expect(subagent?.id).toBe("agent-1");
  });

  it("computes subagent durationMs only for completed blocks, not interrupted ones", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-done",
          name: "done",
          task: "Investigate.",
          progressUpdates: [],
          result: "ok",
          status: "completed",
          timestamp: 5000,
          startedAt: 2000,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-interrupted",
          name: "interrupted",
          task: "Investigate.",
          progressUpdates: [],
          result: null,
          status: "interrupted",
          timestamp: 9000,
          startedAt: 2000,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
      runStatus: "running",
    });

    const subagents = (result.current[0]?.segments ?? []).filter(
      (segment): segment is SubagentSegment => segment.kind === "subagent",
    );
    const done = subagents.find((segment) => segment.id === "agent-done");
    const interrupted = subagents.find(
      (segment) => segment.id === "agent-interrupted",
    );
    // Completed: spawn -> completion total.
    expect(done?.durationMs).toBe(3000);
    // Interrupted: `timestamp` is the turn-end, not the real finish, so the
    // builder leaves durationMs null (the end-state badge conveys the outcome).
    expect(interrupted?.durationMs).toBeNull();
  });

  it("computes background tool durationMs only from explicit start and end", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "background-done",
          status: "completed",
          timestamp: 6_000,
          toolName: "Bash",
          ...toolCallInputFields("Bash", {
            command: "sleep 60",
            run_in_background: true,
          }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: { stdout: "", stderr: "", truncated: false },
          backgroundTask: true,
          stopped: false,
          startedAt: 5_000,
          endedAt: 70_000,
          imageResults: [],
        },
        {
          type: "tool_call",
          blockId: "background-old",
          status: "completed",
          timestamp: 5000,
          toolName: "Bash",
          ...toolCallInputFields("Bash", {
            command: "true",
            run_in_background: true,
          }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: { stdout: "", stderr: "", truncated: false },
          backgroundTask: true,
          stopped: false,
          startedAt: null,
          endedAt: 70_000,
          imageResults: [],
        },
        {
          type: "tool_call",
          blockId: "background-stopped",
          status: "errored",
          timestamp: 70_000,
          toolName: "Bash",
          ...toolCallInputFields("Bash", {
            command: "sleep 60",
            run_in_background: true,
          }),
          error: "stopped: user requested stop",
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: true,
          // Modeling a block persisted before `stopped` existed - the legacy
          // string-prefix error is the only signal, parsed false per the
          // schema default. Exercises the GUI's fallback sniff.
          stopped: false,
          startedAt: 5_000,
          endedAt: 70_000,
          imageResults: [],
        },
        {
          type: "tool_call",
          blockId: "background-failed",
          status: "errored",
          timestamp: 67_000,
          toolName: "Bash",
          ...toolCallInputFields("Bash", {
            command: "sleep 60",
            run_in_background: true,
          }),
          error: "failed: command exited with code 1",
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: true,
          stopped: false,
          startedAt: 5_000,
          endedAt: 67_000,
          imageResults: [],
        },
        {
          type: "tool_call",
          blockId: "regular-tool",
          status: "completed",
          timestamp: 5000,
          toolName: "Bash",
          ...toolCallInputFields("Bash", { command: "pwd" }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          startedAt: 2000,
          endedAt: 5000,
          imageResults: [],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
      runStatus: "running",
    });

    const tools = (result.current[0]?.segments ?? []).filter(
      (segment): segment is ToolSegment => segment.kind === "tool",
    );
    const backgroundDone = tools.find(
      (segment) => segment.id === "background-done",
    );
    const backgroundOld = tools.find(
      (segment) => segment.id === "background-old",
    );
    const backgroundStopped = tools.find(
      (segment) => segment.id === "background-stopped",
    );
    const backgroundFailed = tools.find(
      (segment) => segment.id === "background-failed",
    );
    const regularTool = tools.find((segment) => segment.id === "regular-tool");

    expect(backgroundDone?.startedAt).toBe(5_000);
    expect(backgroundDone?.durationMs).toBe(65_000);
    expect(backgroundOld?.durationMs).toBeNull();
    expect(backgroundStopped?.durationMs).toBe(65_000);
    expect(backgroundFailed?.durationMs).toBe(62_000);
    expect(regularTool?.durationMs).toBeNull();
  });

  it("nests a subagent's command under its block via parentBlockId", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-1",
          name: "explorer",
          task: "Investigate the bug.",
          progressUpdates: [],
          result: null,
          status: "streaming",
          timestamp: 2001,
          startedAt: 2001,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
        {
          type: "command",
          blockId: "command-1",
          command: "rg TODO",
          cwd: "/repo",
          exitCode: 0,
          status: "completed",
          timestamp: 2002,
          backgroundTask: null,
          stopped: false,
          parentBlockId: "agent-1",
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    const top = result.current[0]?.segments ?? [];
    // The command nests under the subagent rather than appearing top-level.
    expect(top.map((segment) => segment.kind)).toEqual(["subagent"]);
    const subagent = top[0];
    if (subagent.kind !== "subagent") {
      throw new Error("expected a subagent segment");
    }
    expect(subagent.children.map((child) => child.kind)).toEqual(["command"]);
    const child = subagent.children[0];
    if (child.kind !== "command") {
      throw new Error("expected a command child");
    }
    expect(child.command).toBe("rg TODO");
  });

  it("keeps a nested image generation visible as a top-level card", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-1",
          name: "artist",
          task: "Create an image.",
          progressUpdates: [],
          result: null,
          status: "streaming",
          timestamp: 2001,
          startedAt: 2001,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
        {
          type: "tool_call",
          blockId: "image-1",
          toolName: "image_generation",
          ...toolCallInputFields("image_generation", { prompt: "a cat" }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "completed",
          timestamp: 2002,
          startedAt: 2002,
          endedAt: 2002,
          imageResults: [],
          parentBlockId: "agent-1",
        },
      ],
    };

    const { result } = renderRenderedMessages({ messages: [assistant] });
    const top = result.current[0]?.segments ?? [];
    expect(top.map((segment) => segment.kind)).toEqual(["subagent", "tool"]);
    const image = top[1];
    if (image.kind !== "tool") throw new Error("expected image tool segment");
    expect(image.toolName).toBe("image_generation");
    expect(image.parentId).toBe("agent-1");
  });
  it("keeps a nested subagent top-level when its parentBlockId doesn't resolve", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-1",
          name: "root",
          task: "Plan the refactor.",
          progressUpdates: [],
          result: null,
          status: "streaming",
          timestamp: 2001,
          startedAt: 2001,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-orphan",
          name: "orphan",
          task: "Investigate stray work.",
          progressUpdates: [],
          result: null,
          status: "streaming",
          timestamp: 2002,
          startedAt: 2002,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
          // References a parent id never present in this turn's blocks (the
          // owning subagent.started was dropped/never arrived) - the fallback
          // is honest top-level placement, never vanishing or misattaching.
          parentBlockId: "agent-missing",
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    const top = result.current[0]?.segments ?? [];
    expect(top.map((segment) => segment.kind)).toEqual([
      "subagent",
      "subagent",
    ]);
    expect(top.map((segment) => segment.id)).toEqual([
      "agent-1",
      "agent-orphan",
    ]);
    const root = top[0];
    if (root.kind !== "subagent") {
      throw new Error("expected a subagent segment");
    }
    expect(root.children).toEqual([]);
  });

  it("keeps a nested child attached across a parent name re-emit", () => {
    // `timestamp` must advance with the rename, exactly as a real host re-emit
    // always bumps it - otherwise the per-turn render cache (keyed on each
    // block's blockId/type/status/timestamp) reuses the stale model and the
    // test would pass or fail for the wrong reason.
    const buildAssistant = (
      parentName: string,
      timestamp: number,
    ): Message => ({
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-1",
          name: parentName,
          task: "Plan the refactor.",
          progressUpdates: [],
          result: null,
          status: "streaming",
          timestamp,
          startedAt: 2001,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-2",
          name: "child",
          task: "Sweep call sites.",
          progressUpdates: [],
          result: null,
          status: "streaming",
          timestamp: 2002,
          startedAt: 2002,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
          parentBlockId: "agent-1",
        },
      ],
    });
    const inputFor = (
      parentName: string,
      timestamp: number,
    ): RenderedMessagesInput =>
      renderedMessagesInput({
        messages: [buildAssistant(parentName, timestamp)],
      });

    const driver = renderRenderedMessages(inputFor("root", 2001));

    const before = driver.result.current[0]?.segments ?? [];
    expect(before.map((segment) => segment.kind)).toEqual(["subagent"]);

    driver.set(inputFor("root (renamed)", 2005));

    const after = driver.result.current[0]?.segments ?? [];
    expect(after.map((segment) => segment.kind)).toEqual(["subagent"]);
    const root = after[0];
    if (root.kind !== "subagent") {
      throw new Error("expected a subagent segment");
    }
    expect(root.name).toBe("root (renamed)");
    expect(root.children.map((child) => child.id)).toEqual(["agent-2"]);
  });

  it("builds the workflow card model from a workflowMeta-bearing subagent block, suppressing its spawn tool row", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "toolu_workflow",
          toolName: "Workflow",
          ...toolCallInputFields("Workflow", { script: "..." }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "completed",
          timestamp: 2000,
          startedAt: 2000,
          endedAt: 2000,
          imageResults: [],
        },
        {
          type: "subagent",
          agentType: null,
          blockId: "workflow-1",
          name: "max-effort-review",
          task: "Max-effort review of the refusal-handling changeset",
          progressUpdates: ["Phase: Find", "find:host-core"],
          result: null,
          status: "streaming",
          timestamp: 2001,
          startedAt: 2001,
          spawnToolCallId: "toolu_workflow",
          stopped: false,
          workflowMeta: {
            name: "max-effort-review",
            intent: "Max-effort review of the refusal-handling changeset",
            activity: [
              { kind: "phase", text: "Phase — Find (16 agents)" },
              { kind: "label", text: "find:host-core" },
            ],
            agentsStarted: 16,
            agentsFinished: 3,
            totalTokens: 412_000,
          },
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
      runStatus: "running",
    });

    const segments = result.current[0]?.segments ?? [];
    const workflow = segments.find((segment) => segment.kind === "subagent");
    if (workflow === undefined) {
      throw new Error("expected a subagent segment");
    }
    expect(workflow.workflowMeta).not.toBeNull();
    expect(workflow.workflowMeta?.agentsStarted).toBe(16);
    expect(workflow.workflowMeta?.agentsFinished).toBe(3);
    expect(workflow.workflowMeta?.totalTokens).toBe(412_000);
    expect(workflow.workflowMeta?.activity).toEqual([
      { kind: "phase", text: "Phase — Find (16 agents)" },
      { kind: "label", text: "find:host-core" },
    ]);
    // The spawning Workflow tool call is suppressed via spawnToolCallId - the
    // same policy the plain subagent card already uses.
    expect(
      segments.some(
        (segment) => segment.kind === "tool" && segment.id === "toolu_workflow",
      ),
    ).toBe(false);
  });

  it("leaves a plain subagent block's workflowMeta null", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "subagent",
          agentType: null,
          blockId: "agent-1",
          name: "explorer",
          task: "Investigate the bug.",
          progressUpdates: [],
          result: null,
          status: "streaming",
          timestamp: 2001,
          startedAt: 2001,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    const segment = (result.current[0]?.segments ?? []).find(
      (candidate) => candidate.kind === "subagent",
    );
    if (segment === undefined) {
      throw new Error("expected a subagent segment");
    }
    expect(segment.workflowMeta).toBeNull();
  });

  it("drops the live assistant when the persisted assistant for the same turn exists", () => {
    const a = assistantMessage("turn-1", 2000);
    const { result } = renderRenderedMessages({
      messages: [a],
      liveAssistantMessage: {
        turnId: "turn-1",
        blocks: [],
        startedAt: 2500,
        blocksVersion: 0,
        imageResolutions: [],
        imageResolutionsVersion: 0,
        timestamp: 2500,
        sender: ASSISTANT_SENDER,
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.id).toBe("assistant:turn-1");
  });

  it("keeps persisted rows stable while only the live row streams", () => {
    const u1 = userMessage("m1");
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: "m1",
      startedAt: 1,
      updatedAt: 2,
      reasoningEffort: null,
      serviceTier: null,
    };
    const firstLive = renderedMessagesInput({
      messages: [u1],
      liveAssistantMessage: {
        turnId: "turn-1",
        blocks: [
          {
            type: "text",
            blockId: "text-1",
            text: "a",
            status: "streaming",
            timestamp: 10,
            providerNotice: null,
          },
        ],
        startedAt: 2000,
        blocksVersion: 1,
        imageResolutions: [],
        imageResolutionsVersion: 0,
        timestamp: 2000,
        sender: ASSISTANT_SENDER,
        reasoningEffort: null,
        serviceTier: null,
      },
      activeTurn,
      runStatus: "running",
    });

    const driver = renderRenderedMessages(firstLive);
    const firstUserRow = driver.result.current.find(
      (message) => message.role === "user",
    );

    // A streamed delta: same `messages` reference, a brand-new live row object
    // with one more token. The live turn has no persisted assistant message, so
    // the persisted render must NOT re-derive - the user row keeps its identity.
    driver.patch({
      liveAssistantMessage: {
        turnId: "turn-1",
        blocks: [
          {
            type: "text",
            blockId: "text-1",
            text: "ab",
            status: "streaming",
            timestamp: 11,
            providerNotice: null,
          },
        ],
        startedAt: 2000,
        blocksVersion: 2,
        imageResolutions: [],
        imageResolutionsVersion: 0,
        timestamp: 2001,
        sender: ASSISTANT_SENDER,
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    const secondUserRow = driver.result.current.find(
      (message) => message.role === "user",
    );

    expect(secondUserRow).toBe(firstUserRow);
  });

  it("subtracts completed approval wait time from assistant turn accounting", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 40_000,
      blocks: [
        {
          type: "text" as const,
          blockId: "text-1",
          status: "completed" as const,
          timestamp: 40_000,
          text: "Done",
          providerNotice: null,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        waitEvent({
          type: "approval.requested",
          timestamp: 15_000,
          turnId: "turn-1",
          approvalId: "approval-1",
          blockId: null,
        }),
        waitEvent({
          type: "approval.resolved",
          timestamp: 25_000,
          turnId: "turn-1",
          approvalId: "approval-1",
          blockId: null,
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.createdAt).toBe(10_000);
    expect(row?.completedAt).toBe(40_000);
    expect(row?.pausedDurationMs).toBe(10_000);
    expect(row?.pausedSinceMs).toBeNull();
  });
  it("freezes the live assistant timer while an approval is pending", () => {
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: "m1",
      startedAt: 10_000,
      updatedAt: 20_000,
      reasoningEffort: null,
      serviceTier: null,
    };
    const liveAssistant: LiveAssistantMessage = {
      turnId: "turn-1",
      sender: ASSISTANT_SENDER,
      blocks: [],
      startedAt: 10_000,
      blocksVersion: 0,
      imageResolutions: [],
      imageResolutionsVersion: 0,
      timestamp: 20_000,
      reasoningEffort: null,
      serviceTier: null,
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],
      events: [
        waitEvent({
          type: "approval.requested",
          timestamp: 15_000,
          turnId: "turn-1",
          approvalId: "approval-1",
          blockId: null,
        }),
      ],
      liveAssistantMessage: liveAssistant,
      activeTurn,
      pendingApprovals: [
        {
          approvalId: "approval-1",
          toolName: "Edit",
          description: "Apply edit",
          input: null,
          requestedAt: 15_000,
          reason: null,
          reviewing: null,
          kind: "tool",
          planId: null,
          actions: [],
        },
      ],
      runStatus: "running",
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.pausedDurationMs).toBe(0);
    expect(row?.pausedSinceMs).toBe(15_000);
  });
  it("keeps the assistant row id stable from live turn to completion", () => {
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: null,
      startedAt: 1,
      updatedAt: 2,
      reasoningEffort: null,
      serviceTier: null,
    };
    const liveInput = renderedMessagesInput({
      messages: [userMessage("m1")],
      liveAssistantMessage: {
        turnId: "turn-1",
        blocks: [],
        startedAt: 2000,
        blocksVersion: 0,
        imageResolutions: [],
        imageResolutionsVersion: 0,
        timestamp: 2000,
        sender: ASSISTANT_SENDER,
        reasoningEffort: null,
        serviceTier: null,
      },
      activeTurn,
      runStatus: "running",
    });

    const driver = renderRenderedMessages(liveInput);
    const liveAssistantId = driver.result.current.find(
      (message) => message.role === "assistant",
    )?.id;

    driver.patch({
      messages: [userMessage("m1"), assistantMessage("turn-1", 2000)],
      liveAssistantMessage: null,
      activeTurn: null,
      runStatus: "idle",
    });

    expect(liveAssistantId).toBe("assistant:turn-1");
    expect(
      driver.result.current.find((message) => message.role === "assistant")?.id,
    ).toBe(liveAssistantId);
  });

  it("keeps an accepted pending user before the pre-turn assistant row", () => {
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-2",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: "m2",
      startedAt: 2500,
      updatedAt: 2500,
      reasoningEffort: null,
      serviceTier: null,
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistantMessage("turn-1", 2000)],
      pendingUserMessages: [
        {
          clientActionId: "action-2",
          messageId: "m2",
          content: CONTENT,
          attachments: [],
          sender: { type: "user", userId: "owner-1" },
          settings: SETTINGS,
          accountContext: { type: "PERSONAL" },
          deliveryPolicy: null,
          timestamp: 3000,
          restore: { content: CONTENT, browserAnnotations: [] },
          restoreWorktreeIntent: null,
          hostAcknowledged: false,
        },
      ],
      activeTurn,
      runStatus: "running",
    });

    expect(result.current.map((message) => message.id)).toEqual([
      "m1",
      "assistant:turn-1",
      "m2",
      "assistant:turn-2",
    ]);
  });

  it("attaches checkpoint manifests to file change groups by assistant turn id", () => {
    const manifest = checkpointManifest("turn-1", "/repo/src/app.ts");
    const laterManifest = checkpointManifest("turn-2", "/repo/src/app.ts");
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "file_change",
          blockId: "file-1",
          filePath: "/repo/src/app.ts",
          operation: "edit",
          diffSource: "snapshot",
          beforeHash: "a".repeat(64),
          afterHash: "b".repeat(64),
          additions: 1,
          deletions: 1,
          reason: "snapshot",
          request: null,
          status: "completed",
          timestamp: 2001,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
      events: [checkpointEvent(manifest), checkpointEvent(laterManifest)],
    });

    // The aggregate file_change_group is appended at the END of the
    // assistant message; inline file_change segments stay flat in their
    // conversational position for display-time grouping.
    const segments = result.current[0]?.segments ?? [];
    const group = segments[segments.length - 1];

    expect(group.kind).toBe("file_change_group");
    if (group.kind !== "file_change_group") {
      throw new Error("expected file change group");
    }
    expect(group.checkpointManifest?.checkpointId).toBe("turn-1");
    expect(group.hasLaterOverlappingChanges).toBe(true);
  });

  it("bundles each html and canvas artifact's changed files into one entry and drops a no-op member", () => {
    const tagged = (
      filePath: string,
      artifact: { artifactId: string; kind: "html" | "canvas"; title: string },
      hashes: { beforeHash: string; afterHash: string },
    ) => ({
      filePath,
      operation: "edit" as const,
      ...hashes,
      undoable: true,
      reason: null,
      artifact,
    });
    const cart = { artifactId: "html-1", kind: "html", title: "Cart" } as const;
    const board = {
      artifactId: "canvas-1",
      kind: "canvas",
      title: "Board",
    } as const;
    const changed = { beforeHash: "before", afterHash: "after" };
    const manifest: TurnCheckpointManifest = {
      ...checkpointManifest("turn-1", "/repo/unused"),
      entries: [
        tagged("/repo/cart/index.html", cart, changed),
        tagged("/repo/board/canvas.json", board, changed),
        tagged("/repo/cart/style.css", cart, changed),
        tagged("/repo/board/touched.md", board, {
          beforeHash: "same",
          afterHash: "same",
        }),
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistantMessage("turn-1", 2000)],
      events: [checkpointEvent(manifest)],
    });

    const segments = result.current[0]?.segments ?? [];
    const group = segments[segments.length - 1];
    if (group.kind !== "file_change_group") {
      throw new Error("expected file change group");
    }
    expect(
      group.artifacts.map((entry) =>
        entry.kind === "bundle"
          ? [entry.artifactId, entry.members.length]
          : entry.item.filePath,
      ),
    ).toEqual([
      ["html-1", 2],
      ["canvas-1", 1],
    ]);
  });

  it("detects a later overlapping change across an intervening unrelated turn", () => {
    // turn-1 edits app.ts, turn-2 edits an unrelated file, turn-3 edits app.ts
    // again. The overlap for turn-1 is non-adjacent (it is separated from the
    // later touch by turn-2), so the warning must still surface.
    const manifest = checkpointManifest("turn-1", "/repo/src/app.ts");
    const unrelatedManifest = checkpointManifest(
      "turn-2",
      "/repo/src/other.ts",
    );
    const laterManifest = checkpointManifest("turn-3", "/repo/src/app.ts");
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [fileChangeBlock("/repo/src/app.ts")],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
      events: [
        checkpointEvent(manifest),
        checkpointEvent(unrelatedManifest),
        checkpointEvent(laterManifest),
      ],
    });

    const segments = result.current[0]?.segments ?? [];
    const group = segments[segments.length - 1];

    expect(group.kind).toBe("file_change_group");
    if (group.kind !== "file_change_group") {
      throw new Error("expected file change group");
    }
    expect(group.checkpointManifest?.checkpointId).toBe("turn-1");
    expect(group.hasLaterOverlappingChanges).toBe(true);
  });

  it("holds back the file change group until the assistant turn completes", () => {
    const manifest = checkpointManifest("turn-1", "/repo/src/app.ts");
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [fileChangeBlock("/repo/src/app.ts")],
    };
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: null,
      startedAt: 1,
      updatedAt: 2,
      reasoningEffort: null,
      serviceTier: null,
    };
    const baseInput = renderedMessagesInput({
      messages: [assistant],
      events: [checkpointEvent(manifest)],
      activeTurn,
      runStatus: "running",
    });

    const driver = renderRenderedMessages(baseInput);
    const activeSegments = driver.result.current[0]?.segments ?? [];
    expect(
      activeSegments.some((segment) => segment.kind === "file_change_group"),
    ).toBe(false);
    // The inline file edit still shows while the turn streams.
    expect(
      activeSegments.some((segment) => segment.kind === "file_change"),
    ).toBe(true);

    driver.patch({ activeTurn: null, runStatus: "idle" });
    const doneSegments = driver.result.current[0]?.segments ?? [];
    expect(
      doneSegments.some((segment) => segment.kind === "file_change_group"),
    ).toBe(true);
  });

  it("shows a successful edit inline and in the group (tool suppressed)", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "edit-2",
          toolName: "edit",
          ...toolCallInputFields("edit", { file_path: "/repo/src/app.ts" }),
          error: null,
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "completed",
          timestamp: 2001,
          startedAt: 2001,
          endedAt: 2001,
          imageResults: [],
        },
        {
          type: "file_change",
          blockId: "edit-2:file-edit:file-change:0",
          filePath: "/repo/src/app.ts",
          operation: "edit",
          diffSource: "snapshot",
          beforeHash: "a".repeat(64),
          afterHash: "b".repeat(64),
          additions: 1,
          deletions: 1,
          reason: "snapshot",
          request: null,
          status: "completed",
          timestamp: 2002,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    const segments = result.current[0]?.segments ?? [];
    // The edit's tool_call is suppressed; the file_change shows inline (the
    // edit activity) and the aggregated group is appended at completion.
    expect(segments.some((segment) => segment.kind === "tool")).toBe(false);
    expect(segments.some((segment) => segment.kind === "file_change")).toBe(
      true,
    );
    expect(
      segments.some((segment) => segment.kind === "file_change_group"),
    ).toBe(true);
  });

  it("keeps a denied edit inline as a file change (tool suppressed, no group)", () => {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        {
          type: "tool_call",
          blockId: "edit-1",
          toolName: "edit",
          ...toolCallInputFields("edit", { file_path: "/repo/src/app.ts" }),
          error: "Permission denied by user",
          agentMessageSend: null,
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          artifact: null,
          mcpApp: null,
          feedbackDraft: null,
          request: null,
          progress: null,
          backgroundOutput: null,
          backgroundTask: false,
          stopped: false,
          status: "errored",
          timestamp: 2001,
          startedAt: 2001,
          endedAt: 2001,
          imageResults: [],
        },
        {
          type: "file_change",
          blockId: "edit-1:file-edit:file-change:0",
          filePath: "/repo/src/app.ts",
          operation: "edit",
          diffSource: "none",
          beforeHash: null,
          afterHash: null,
          additions: 0,
          deletions: 0,
          reason: "denied",
          request: null,
          status: "completed",
          timestamp: 2002,
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant],
    });

    const segments = result.current[0]?.segments ?? [];
    // Redundant Edit tool_call is suppressed; the denied edit stays inline as a
    // file_change (with status) and is never grouped as a "change".
    expect(segments.some((segment) => segment.kind === "tool")).toBe(false);
    expect(segments.some((segment) => segment.kind === "file_change")).toBe(
      true,
    );
    expect(
      segments.some((segment) => segment.kind === "file_change_group"),
    ).toBe(false);
  });

  it("keeps a streaming file change before it completes", () => {
    const { result } = renderRenderedMessages({
      liveAssistantMessage: {
        turnId: "turn-1",
        blocks: [
          {
            type: "file_change",
            blockId: "file-streaming",
            filePath: "/repo/src/app.ts",
            operation: "edit",
            diffSource: "none",
            beforeHash: null,
            afterHash: null,
            additions: 0,
            deletions: 0,
            reason: "capture_failed",
            request: null,
            status: "streaming",
            timestamp: 2001,
          },
        ],
        startedAt: 1,
        blocksVersion: 1,
        imageResolutions: [],
        imageResolutionsVersion: 0,
        timestamp: 2001,
        sender: ASSISTANT_SENDER,
        reasoningEffort: null,
        serviceTier: null,
      },
      activeTurn: {
        agentMode: "regular",
        sameTurnSteeringSupported: false,
        turnId: "turn-1",
        status: "running",
        harnessId: "claude",
        model: "claude-sonnet-4-5",
        profileId: null,
        userMessageId: null,
        startedAt: 1,
        updatedAt: 2,
        reasoningEffort: null,
        serviceTier: null,
      },
      runStatus: "running",
    });
    const segments = result.current[0]?.segments ?? [];
    expect(segments.some((segment) => segment.kind === "file_change")).toBe(
      true,
    );
  });

  it("holds back the file change group for the streaming live assistant", () => {
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: null,
      startedAt: 1,
      updatedAt: 2,
      reasoningEffort: null,
      serviceTier: null,
    };
    const { result } = renderRenderedMessages({
      liveAssistantMessage: {
        turnId: "turn-1",
        blocks: [fileChangeBlock("/repo/src/app.ts")],
        startedAt: 2500,
        blocksVersion: 1,
        imageResolutions: [],
        imageResolutionsVersion: 0,
        timestamp: 2500,
        sender: ASSISTANT_SENDER,
        reasoningEffort: null,
        serviceTier: null,
      },
      activeTurn,
      runStatus: "running",
    });
    const segments = result.current[0]?.segments ?? [];
    expect(
      segments.some((segment) => segment.kind === "file_change_group"),
    ).toBe(false);
    expect(segments.some((segment) => segment.kind === "file_change")).toBe(
      true,
    );
  });
});

function setupEvent(input: {
  readonly eventId: string;
  readonly type: Extract<
    ChatEvent["type"],
    | "setup.creating"
    | "setup.running"
    | "setup.succeeded"
    | "setup.failed"
    | "setup.cancelled"
    | "worktree.missing"
  >;
  readonly timestamp: number;
  readonly metadata: Record<string, unknown>;
}): ChatEvent {
  return {
    eventId: input.eventId,
    type: input.type,
    timestamp: input.timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: input.metadata,
  };
}

function forkEvent(input: {
  readonly eventId: string;
  readonly timestamp: number;
  readonly metadata: Record<string, unknown>;
}): ChatEvent {
  const assistantTurnKey = input.metadata["assistantTurnKey"];
  return {
    eventId: input.eventId,
    type: "chat.forked",
    timestamp: input.timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: typeof assistantTurnKey === "string" ? assistantTurnKey : null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: input.metadata,
  };
}

const RUNNING_ACTIVE_TURN: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: false,
  turnId: "turn-setup",
  status: "running",
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  profileId: null,
  userMessageId: null,
  startedAt: 1,
  updatedAt: 2,
  reasoningEffort: null,
  serviceTier: null,
};

function withdrawnPendingMessage(
  clientActionId: string,
  messageId: string,
  timestamp: number,
): PendingUserMessage {
  return {
    clientActionId,
    messageId,
    content: CONTENT,
    attachments: [],
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: null,
    timestamp,
    restore: { content: CONTENT, browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged: false,
  };
}

describe("useRenderedMessages: withdrawn opening", () => {
  it("hides a withdrawn message's PERSISTED row, leaving other persisted rows untouched", () => {
    const messages = [userMessage("message-1"), userMessage("message-2")];
    const control = renderRenderedMessages({ messages });
    const withdrawn = renderRenderedMessages({
      messages,
      withdrawnMessageId: "message-1",
    });
    expect(control.result.current.map((message) => message.id)).toEqual([
      "message-1",
      "message-2",
    ]);
    expect(withdrawn.result.current.map((message) => message.id)).toEqual([
      "message-2",
    ]);
  });

  it("hides a withdrawn message's OPTIMISTIC (pending) row, leaving other pending rows untouched", () => {
    const pendingUserMessages = [
      withdrawnPendingMessage("action-1", "message-1", 1000),
      withdrawnPendingMessage("action-2", "message-2", 2000),
    ];
    const control = renderRenderedMessages({ pendingUserMessages });
    const withdrawn = renderRenderedMessages({
      pendingUserMessages,
      withdrawnMessageId: "message-1",
    });
    expect(control.result.current.map((message) => message.id)).toEqual([
      "message-1",
      "message-2",
    ]);
    expect(withdrawn.result.current.map((message) => message.id)).toEqual([
      "message-2",
    ]);
  });

  it("hides a withdrawn message's ACTIVE-TURN (nested steer) row, leaving the surrounding assistant parts untouched", () => {
    // Mirrors "retains a hidden trailing retry boundary..." above: a steer
    // block during a still-running turn nests a user row inside the
    // activeTurn-sourced rendering, not the persisted one - this is the only
    // way a "user" row lands in that bucket, so it is the one that proves the
    // gate applies there too, not only to the ordinary persisted/pending rows.
    const content = {
      type: "doc" as const,
      content: [{ type: "paragraph" as const, content: [] }],
    };
    const assistant = codexAssistantMessage("turn-withdrawn-steer", 2000);
    assistant.blocks = [
      plainTextBlock("answer-before-steer", 2001, "Answer before steer."),
      {
        type: "steer",
        blockId: "steer:withdrawn",
        status: "completed",
        timestamp: 2002,
        queueItemId: "queue-withdrawn",
        messageId: "message-1",
        mode: "safe_point",
        sender: null,
        content,
      },
    ];
    const steered = {
      ...userMessage("message-1"),
      message: { kind: "user" as const, content, browserAnnotations: [] },
      timestamp: 2002,
    };
    const baseInput = {
      messages: [assistant, steered],
      activeTurn: { ...RUNNING_ACTIVE_TURN, turnId: "turn-withdrawn-steer" },
      runStatus: "running" as const,
    };

    const control = renderRenderedMessages(baseInput);
    const withdrawn = renderRenderedMessages({
      ...baseInput,
      withdrawnMessageId: "message-1",
    });

    const controlIds = control.result.current.map((message) => message.id);
    const withdrawnIds = withdrawn.result.current.map((message) => message.id);
    expect(controlIds).toContain("message-1");
    expect(withdrawnIds).not.toContain("message-1");
    // Nothing else moved: the withdrawn gate removes exactly that one row and
    // leaves the surrounding assistant parts in place, at the same ids.
    expect(withdrawnIds).toEqual(controlIds.filter((id) => id !== "message-1"));
  });

  it("draws no record-less stopped boundary for a withdrawn message: the event that names it anchors nothing", () => {
    // A legacy chat can carry a `turn.stopped` naming the opening from a stop
    // in the old setup window; on upgrade the opening is withdrawn. Without
    // the withdrawn id, the event synthesizes a stopped assistant row anchored
    // to the (hidden) user row - an orphan boundary under an empty transcript.
    const stopped: ChatEvent = {
      eventId: "event:turn.stopped:turn-pre-setup:11000",
      type: "turn.stopped",
      timestamp: 11_000,
      clientActionId: null,
      actor: null,
      message: "Stop requested by owner.",
      turnId: "turn-pre-setup",
      messageId: "message-1",
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "warning",
      metadata: { reason: "Stop requested by owner." },
    };
    const control = renderRenderedMessages({
      messages: [userMessage("message-1")],
      events: [stopped],
    });
    expect(control.result.current.map((message) => message.id)).toEqual([
      "message-1",
      "assistant:turn-pre-setup",
    ]);
    const withdrawn = renderRenderedMessages({
      messages: [userMessage("message-1")],
      events: [stopped],
      withdrawnMessageId: "message-1",
    });
    expect(withdrawn.result.current).toEqual([]);
  });

  it("a withdrawn id naming no row in this chat changes nothing", () => {
    const messages = [userMessage("message-1"), userMessage("message-2")];
    const control = renderRenderedMessages({ messages });
    const withdrawn = renderRenderedMessages({
      messages,
      withdrawnMessageId: "message-does-not-exist",
    });
    expect(withdrawn.result.current.map((message) => message.id)).toEqual(
      control.result.current.map((message) => message.id),
    );
  });

  it("a null view renders identically to passing no withdrawnMessageId at all", () => {
    const messages = [userMessage("message-1"), userMessage("message-2")];
    const withDefault = renderRenderedMessages({ messages });
    const withExplicitNull = renderRenderedMessages({
      messages,
      withdrawnMessageId: null,
    });
    expect(
      withExplicitNull.result.current.map((message) => message.id),
    ).toEqual(withDefault.result.current.map((message) => message.id));
  });
});

describe("useRenderedMessages fork link integration", () => {
  it("projects chat.forked events into fork-source link rows", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistantMessage("turn-1", 2000)],
      events: [
        forkEvent({
          eventId: "fork-1",
          timestamp: 2500,
          metadata: {
            sourceChatId: "source-chat-1",
            sourceChatTitle: "Original chat",
            sourceHostId: "source-host-1",
            assistantTurnKey: "turn-1",
          },
        }),
      ],
    });

    expect(result.current.map((message) => message.id)).toEqual([
      "m1",
      "assistant:turn-1",
      "forked-chat-link:fork-1",
    ]);
    const forkRow = result.current[2];
    expect(forkRow.role).toBe("system");
    expect(forkRow.createdAt).toBe(2500);
    const segment = forkRow.segments[0];
    expect(segment.kind).toBe("forked-chat-link");
    if (segment.kind !== "forked-chat-link") {
      throw new Error("expected forked-chat-link");
    }
    expect(segment.sourceChatId).toBe("source-chat-1");
    expect(segment.sourceChatTitle).toBe("Original chat");
    expect(segment.sourceHostId).toBe("source-host-1");
    expect(segment.viewTabId).toBe("tab-1");
  });

  it("skips malformed chat.forked metadata", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],
      events: [
        forkEvent({
          eventId: "fork-bad",
          timestamp: 2500,
          // Missing sourceChatId — required field absent → row skipped
          metadata: {
            sourceChatTitle: "Some chat",
            sourceHostId: "source-host-1",
          },
        }),
      ],
    });

    expect(result.current.map((message) => message.id)).toEqual(["m1"]);
  });
});

function importedEvent(input: {
  readonly eventId: string;
  readonly timestamp: number;
  readonly metadata: Record<string, unknown> | null;
}): ChatEvent {
  return {
    eventId: input.eventId,
    type: "chat.imported",
    timestamp: input.timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: input.metadata,
  };
}

describe("useRenderedMessages imported chat marker integration", () => {
  it("projects a well-formed chat.imported event into a single provenance row", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],
      events: [
        importedEvent({
          eventId: "import-1",
          timestamp: 500,
          metadata: {
            sourceProvider: "claude",
            nativeSessionId: "native-session-1",
            importedAt: 1234,
            sourceCwd: "/repo/work",
          },
        }),
      ],
    });

    const importedRows = result.current.filter(
      (message) => message.segments[0]?.kind === "imported-chat-marker",
    );
    expect(importedRows).toHaveLength(1);
    const row = importedRows[0];
    expect(row.id).toBe("imported-chat-marker:import-1");
    expect(row.role).toBe("system");
    expect(row.createdAt).toBe(500);
    expect(row.segments).toHaveLength(1);
    const segment = row.segments[0];
    expect(segment.kind).toBe("imported-chat-marker");
    if (segment.kind !== "imported-chat-marker") {
      throw new Error("expected imported-chat-marker");
    }
    expect(segment.sourceProvider).toBe("claude");
    expect(segment.importedAt).toBe(1234);
    expect(segment.sourceCwd).toBe("/repo/work");
  });

  it("pins the provenance row at the top, above the transcript it introduces", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), userMessage("m2")],
      events: [
        importedEvent({
          eventId: "import-1",
          // The import necessarily happened AFTER every message it carries in,
          // which is what a plain `createdAt` sort files at the very bottom.
          timestamp: 9_000,
          metadata: {
            sourceProvider: "claude",
            nativeSessionId: "native-session-1",
            importedAt: 9_000,
            sourceCwd: "/repo/work",
          },
        }),
      ],
    });

    expect(result.current.map((message) => message.id)).toEqual([
      "imported-chat-marker:import-1",
      "m1",
      "m2",
    ]);
  });

  it("sits above even a pinned genesis setup card", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],
      events: [
        setupEvent({
          eventId: "s-running",
          type: "setup.running",
          timestamp: 1500,
          metadata: { workspacePath: "/repo", terminalSessionId: "term-1" },
        }),
        importedEvent({
          eventId: "import-1",
          timestamp: 9_000,
          metadata: {
            sourceProvider: "claude",
            nativeSessionId: "native-session-1",
            importedAt: 9_000,
            sourceCwd: "/repo/work",
          },
        }),
      ],
    });

    // Provenance first: the workspace the card describes was bound to this
    // chat after the transcript already existed somewhere else.
    expect(result.current.map((message) => message.id)).toEqual([
      "imported-chat-marker:import-1",
      "setup-card:owner-1:0:1500",
      "m1",
    ]);
  });

  it("derives distinct row ids from the event id so two imports never collide", () => {
    const { result } = renderRenderedMessages({
      messages: [],
      events: [
        importedEvent({
          eventId: "import-1",
          timestamp: 500,
          metadata: {
            sourceProvider: "claude",
            nativeSessionId: "native-session-1",
            importedAt: 1234,
            sourceCwd: "/repo/one",
          },
        }),
        importedEvent({
          eventId: "import-2",
          timestamp: 600,
          metadata: {
            sourceProvider: "codex",
            nativeSessionId: "native-session-2",
            importedAt: 5678,
            sourceCwd: "/repo/two",
          },
        }),
      ],
    });

    const ids = result.current.map((message) => message.id);
    expect(ids).toEqual([
      "imported-chat-marker:import-1",
      "imported-chat-marker:import-2",
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("renders no row when metadata is null", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],
      events: [
        importedEvent({
          eventId: "import-null",
          timestamp: 500,
          metadata: null,
        }),
      ],
    });

    expect(result.current.map((message) => message.id)).toEqual(["m1"]);
  });

  it("ignores events of other types", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],
      events: [
        forkEvent({
          eventId: "fork-1",
          timestamp: 500,
          metadata: {
            sourceChatId: "source-chat-1",
            sourceChatTitle: "Original chat",
            sourceHostId: "source-host-1",
          },
        }),
      ],
    });

    expect(
      result.current.some(
        (message) => message.segments[0]?.kind === "imported-chat-marker",
      ),
    ).toBe(false);
  });
});

describe("useRenderedMessages setup card integration", () => {
  it("pins the genesis setup card above the first user message", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],
      events: [
        setupEvent({
          eventId: "s-running",
          type: "setup.running",
          timestamp: 1500,
          metadata: { workspacePath: "/repo", terminalSessionId: "term-1" },
        }),
      ],
    });

    // The genesis card is PINNED first - above the first user message (m1,
    // createdAt 1002) - regardless of its (late) genesis timestamp (1500). The
    // id carries the window ordinal (0) before the genesis so two windows can
    // never collide on the React/virtualizer key.
    expect(result.current.map((message) => message.id)).toEqual([
      "setup-card:owner-1:0:1500",
      "m1",
    ]);
    const card = result.current[0];
    expect(card.role).toBe("system");
    expect(card.createdAt).toBe(1500);
    expect(card.segments).toHaveLength(1);
    const segment = card.segments[0];
    expect(segment.kind).toBe("setup-card");
    if (segment.kind !== "setup-card") throw new Error("expected setup-card");
    expect(segment.viewTabId).toBe("tab-1");
    expect(segment.model.aggregate.state).toBe("setting-up");
    expect(segment.model.aggregate.ownerId).toBe("owner-1");
  });

  it("pins only the genesis card; a re-bind window stays inline at its timestamp", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistantMessage("turn-1", 2000)],
      events: [
        setupEvent({
          eventId: "g-running",
          type: "setup.running",
          timestamp: 1500,
          metadata: { workspacePath: "/repo", terminalSessionId: "term-1" },
        }),
        setupEvent({
          eventId: "g-succeeded",
          type: "setup.succeeded",
          timestamp: 1600,
          metadata: { workspacePath: "/repo" },
        }),
        setupEvent({
          eventId: "rebind-missing",
          type: "worktree.missing",
          timestamp: 2100,
          metadata: { workspacePath: "/repo", priorWorktreePath: "/repo" },
        }),
        setupEvent({
          eventId: "rebind-running",
          type: "setup.running",
          timestamp: 2200,
          metadata: { workspacePath: "/repo", terminalSessionId: "term-2" },
        }),
      ],
    });

    // Genesis (window 0, ts 1500) is pinned to the very top; the re-bind window
    // (window 1, ts 2200) interleaves inline AFTER the assistant turn (2000).
    expect(result.current.map((message) => message.id)).toEqual([
      "setup-card:owner-1:0:1500",
      "m1",
      "assistant:turn-1",
      "setup-card:owner-1:1:2200",
    ]);
  });

  it("anchors a mid-chat FIRST creation above its triggering send (window 0 not pinned)", () => {
    const { result } = renderRenderedMessages({
      messages: [
        userMessage("m1"),
        assistantMessage("turn-1", 2000),
        userMessageAt("create", 2400),
      ],
      events: [
        setupEvent({
          eventId: "midchat-creating",
          type: "setup.creating",
          timestamp: 2500,
          metadata: {
            workspacePath: "/repo",
            branch: "feature",
            triggeringMessageId: "create",
          },
        }),
        setupEvent({
          eventId: "midchat-running",
          type: "setup.running",
          timestamp: 2600,
          metadata: { workspacePath: "/repo", terminalSessionId: "term-1" },
        }),
        setupEvent({
          eventId: "midchat-succeeded",
          type: "setup.succeeded",
          timestamp: 2700,
          metadata: { workspacePath: "/repo" },
        }),
      ],
    });

    // Card sits immediately above its `create` send: NOT pinned above m1, and not
    // floated to its own 2500 stamp BELOW the send (which a createdAt sort gives).
    expect(result.current.map((message) => message.id)).toEqual([
      "m1",
      "assistant:turn-1",
      "setup-card:owner-1:0:2500",
      "create",
    ]);
  });
  it("anchors a mid-chat card directly above its triggering message, overriding createdAt", () => {
    const { result } = renderRenderedMessages({
      messages: [
        userMessage("m0"),
        userMessage("trigger-msg"),
        assistantMessage("turn-1", 6000),
      ],
      events: [
        // The card is announced (`setup.creating`) BEFORE the slow git
        // worktree add, but its server `createdAt` (5000) lands AFTER the
        // triggering message's stamp (1011) - the clock-skew / persisted-
        // later case. A pure createdAt sort would drop the card BELOW
        // `trigger-msg`; the messageId anchor keeps it directly ABOVE.
        setupEvent({
          eventId: "creating",
          type: "setup.creating",
          timestamp: 5000,
          metadata: {
            workspacePath: "/repo",
            branch: "feat",
            triggeringMessageId: "trigger-msg",
          },
        }),
      ],
    });

    // Card sits immediately above `trigger-msg` (not floated to its 5000 stamp
    // between the message and the assistant turn, and not pinned to the top).
    expect(result.current.map((message) => message.id)).toEqual([
      "m0",
      "setup-card:owner-1:0:5000",
      "trigger-msg",
      "assistant:turn-1",
    ]);
  });

  it("anchors the card above the optimistic pending echo before the message persists", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m0")],
      events: [
        setupEvent({
          eventId: "creating",
          type: "setup.creating",
          timestamp: 5000,
          metadata: {
            workspacePath: "/repo",
            branch: "feat",
            triggeringMessageId: "echo-msg",
          },
        }),
      ],
      pendingUserMessages: [
        {
          clientActionId: "action-1",
          messageId: "echo-msg",
          content: CONTENT,
          attachments: [],
          sender: { type: "user", userId: "owner-1" },
          settings: SETTINGS,
          accountContext: { type: "PERSONAL" },
          deliveryPolicy: null,
          timestamp: 1010,
          restore: { content: CONTENT, browserAnnotations: [] },
          restoreWorktreeIntent: null,
          hostAcknowledged: false,
        },
      ],
    });

    expect(result.current.map((message) => message.id)).toEqual([
      "m0",
      "setup-card:owner-1:0:5000",
      "echo-msg",
    ]);
  });

  it("drops a pending user echo whose messageId is already persisted", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],

      pendingUserMessages: [
        {
          clientActionId: "action-1",
          messageId: "m1",
          content: CONTENT,
          attachments: [],
          sender: { type: "user", userId: "owner-1" },
          settings: SETTINGS,
          accountContext: { type: "PERSONAL" },
          deliveryPolicy: null,
          timestamp: 3000,
          restore: { content: CONTENT, browserAnnotations: [] },
          restoreWorktreeIntent: null,
          hostAcknowledged: false,
        },
      ],
    });

    const m1Rows = result.current.filter((message) => message.id === "m1");
    expect(m1Rows).toHaveLength(1);
    // The persisted row wins (real send metadata, statusLabel null), not the
    // pending echo (statusLabel "Sending").
    expect(m1Rows[0].statusLabel).toBeNull();
  });

  it("drops a pending user echo whose messageId is already queued", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m0")],
      pendingUserMessages: [
        {
          clientActionId: "action-1",
          messageId: "echo-msg",
          content: CONTENT,
          attachments: [],
          sender: { type: "user", userId: "owner-1" },
          settings: SETTINGS,
          accountContext: { type: "PERSONAL" },
          deliveryPolicy: null,
          timestamp: 1010,
          restore: { content: CONTENT, browserAnnotations: [] },
          restoreWorktreeIntent: null,
          hostAcknowledged: false,
        },
      ],
      queuedPromptMessageIds: new Set(["echo-msg"]),
    });

    expect(result.current.map((message) => message.id)).toEqual(["m0"]);
  });

  it("suppresses the pre-turn Working indicator while setup gates", () => {
    const { result } = renderRenderedMessages({
      events: [
        setupEvent({
          eventId: "g-running",
          type: "setup.running",
          timestamp: 1000,
          metadata: { workspacePath: "/repo", terminalSessionId: "tg" },
        }),
      ],
      activeTurn: RUNNING_ACTIVE_TURN,
      runStatus: "running",
    });

    // The gating card stands in for the indicator: no synthetic assistant row.
    expect(result.current.some((message) => message.role === "assistant")).toBe(
      false,
    );
    const card = result.current.find((message) =>
      message.id.startsWith("setup-card:"),
    );
    const segment = card?.segments[0];
    if (segment?.kind !== "setup-card") throw new Error("expected setup-card");
    expect(segment.model.aggregate.state).toBe("setting-up");
  });

  it("still shows the pre-turn Working indicator for a normal turn (no active setup)", () => {
    const { result } = renderRenderedMessages({
      activeTurn: RUNNING_ACTIVE_TURN,
      runStatus: "running",
    });

    const indicator = result.current.find(
      (message) => message.role === "assistant",
    );
    expect(indicator?.runState).toBe("running");
    expect(indicator?.id).toBe("assistant:turn-setup");
  });

  it("threads the active turn's real startedAt onto the pre-turn indicator, distinct from its createdAt list anchor", () => {
    const { result } = renderRenderedMessages({
      activeTurn: { ...RUNNING_ACTIVE_TURN, startedAt: 5000 },
      runStatus: "running",
    });

    const indicator = result.current.find(
      (message) => message.role === "assistant",
    );
    // `createdAt` stays the list anchor (`max(rendered.createdAt) + 1`, here
    // `0 + 1` on an empty transcript) - it must not be reused as the elapsed
    // clock's start, which is why 5000 was chosen to be unmistakably not 1.
    expect(indicator?.createdAt).toBe(1);
    expect(indicator?.elapsedStartedAt).toBe(5000);
    expect(indicator?.elapsedStartedAt).not.toBe(indicator?.createdAt);
  });

  it("times the pre-turn indicator from the send's own sentAt when no active turn exists yet", () => {
    const { result } = renderRenderedMessages({
      activeTurn: null,
      runStatus: "running",
      pendingTurn: { messageId: "m-sent", sentAt: 4200, settings: SETTINGS },
    });

    const indicator = result.current.find(
      (message) => message.role === "assistant",
    );
    expect(indicator?.createdAt).toBe(1);
    expect(indicator?.elapsedStartedAt).toBe(4200);
  });

  it("still shows the Working indicator when setup has already completed", () => {
    const { result } = renderRenderedMessages({
      events: [
        setupEvent({
          eventId: "done-running",
          type: "setup.running",
          timestamp: 1000,
          metadata: { workspacePath: "/repo", terminalSessionId: "td" },
        }),
        setupEvent({
          eventId: "done-succeeded",
          type: "setup.succeeded",
          timestamp: 1100,
          metadata: { workspacePath: "/repo" },
        }),
      ],
      activeTurn: RUNNING_ACTIVE_TURN,
      runStatus: "running",
    });

    // Setup is `ready`, not gating, so the awaited turn's indicator returns.
    expect(
      result.current.some(
        (message) =>
          message.role === "assistant" && message.runState === "running",
      ),
    ).toBe(true);
  });

  it("shows the pre-turn Working indicator when a running setup was reset by worktree.missing", () => {
    // Regression: a `setup.running` closed by `worktree.missing` (worktree
    // vanished mid-setup) strands a historical card at `setting-up`. Because the
    // window is closed it reads inactive, so it must NOT suppress the indicator
    // for a later normal turn - only the LIVE lifecycle gates.
    const { result } = renderRenderedMessages({
      events: [
        setupEvent({
          eventId: "stranded-running",
          type: "setup.running",
          timestamp: 1000,
          metadata: { workspacePath: "/repo", terminalSessionId: "ts" },
        }),
        setupEvent({
          eventId: "stranded-missing",
          type: "worktree.missing",
          timestamp: 1100,
          metadata: { workspacePath: "/repo", priorWorktreePath: "/repo" },
        }),
      ],
      activeTurn: RUNNING_ACTIVE_TURN,
      runStatus: "running",
    });

    // The awaited turn's "Working…" indicator returns despite the stranded card.
    const indicator = result.current.find(
      (message) => message.role === "assistant",
    );
    expect(indicator?.runState).toBe("running");
    expect(indicator?.id).toBe("assistant:turn-setup");
    // And the stranded card stays in the transcript as a historical record.
    expect(
      result.current.some((message) => message.id.startsWith("setup-card:")),
    ).toBe(true);
  });

  it("suppresses the Working indicator while a multi-repo window has a failed and a still-setting-up repo", () => {
    // Regression: the rollup ranks `failed` above `setting-up`, so a
    // multi-repo window with one failed + one in-flight repo rolls up to
    // `failed`. Suppression must key off any-workspace-setting-up, NOT the
    // aggregate, so the live card still stands in for the awaited turn (no
    // duplicate "Working…" beside it).
    const { result } = renderRenderedMessages({
      events: [
        setupEvent({
          eventId: "mr-a-running",
          type: "setup.running",
          timestamp: 1000,
          metadata: { workspacePath: "/repoA", terminalSessionId: "ta" },
        }),
        setupEvent({
          eventId: "mr-b-running",
          type: "setup.running",
          timestamp: 1010,
          metadata: { workspacePath: "/repoB", terminalSessionId: "tb" },
        }),
        setupEvent({
          eventId: "mr-a-failed",
          type: "setup.failed",
          timestamp: 1100,
          metadata: {
            workspacePath: "/repoA",
            setupExitCode: 1,
            terminalSessionId: "ta",
          },
        }),
      ],
      activeTurn: RUNNING_ACTIVE_TURN,
      runStatus: "running",
    });

    // No synthetic assistant "Working…" row: the live card (still in flight via
    // /repoB) stands in for it, even though the aggregate rolled up to failed.
    expect(result.current.some((message) => message.role === "assistant")).toBe(
      false,
    );
    const card = result.current.find((message) =>
      message.id.startsWith("setup-card:"),
    );
    const segment = card?.segments[0];
    if (segment?.kind !== "setup-card") throw new Error("expected setup-card");
    expect(segment.model.aggregate.state).toBe("failed");
    expect(
      segment.model.workspaces.some(
        (workspace) => workspace.state === "setting-up",
      ),
    ).toBe(true);
  });
});

describe("useRenderedMessages head/tail partition", () => {
  function turnTextBlock(
    blockId: string,
    timestamp: number,
    text: string,
  ): Extract<Message, { role: "assistant" }>["blocks"][number] {
    return {
      blockId,
      status: "completed",
      timestamp,
      parentBlockId: null,
      type: "text",
      text,
      providerNotice: null,
    };
  }

  function turnErrorBlock(
    blockId: string,
    timestamp: number,
    code: string | null,
  ): Extract<Message, { role: "assistant" }>["blocks"][number] {
    return {
      blockId,
      status: "completed",
      timestamp,
      parentBlockId: null,
      type: "error",
      message: "Claude is signed out. Reconnect your account to continue.",
      recoverable: true,
      code,
      failure: null,
    };
  }

  function turnSteerBlock(
    blockId: string,
    messageId: string,
    timestamp: number,
    sender: UserMessageSender | null,
  ): Extract<Message, { role: "assistant" }>["blocks"][number] {
    return {
      blockId,
      status: "completed",
      timestamp,
      parentBlockId: null,
      type: "steer",
      queueItemId: `queue:${blockId}`,
      messageId,
      content: CONTENT,
      mode: "safe_point",
      sender,
    };
  }

  function liveTurn(
    turnId: string,
    blocks: ReadonlyArray<
      Extract<Message, { role: "assistant" }>["blocks"][number]
    >,
    startedAt: number,
  ): LiveAssistantMessage {
    return {
      turnId,
      sender: ASSISTANT_SENDER,
      blocks,
      startedAt,
      blocksVersion: blocks.length,
      imageResolutions: [],
      imageResolutionsVersion: 0,
      timestamp: startedAt + blocks.length,
      reasoningEffort: null,
      serviceTier: null,
    };
  }

  function partitionInput(
    messages: ReadonlyArray<Message>,
    live: LiveAssistantMessage | null,
  ): RenderedMessagesInput {
    return renderedMessagesInput({
      messages,
      liveAssistantMessage: live,
    });
  }

  it("draws only published records and announces their completion once", ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({ toFake: ["queueMicrotask"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const first = {
      ...assistantMessage("foreground", 2000),
      blocks: [turnTextBlock("one", 2001, "Same")],
    };
    const second = {
      ...first,
      messageId: "second",
      blocks: [turnTextBlock("two", 2002, "Same")],
    };
    const background = {
      ...assistantMessage("background", 1000),
      blocks: [turnTextBlock("other", 1001, "Background")],
    };
    const driver = renderRenderedMessages({
      messages: [background, first, second],
      recordView: "detailed",
      activeTurn: { ...RUNNING_ACTIVE_TURN, turnId: "foreground" },
      runStatus: "running",
      liveAssistantMessage: liveTurn(
        "foreground",
        [turnTextBlock("old", 2003, "Old copy")],
        2000,
      ),
    });
    expect(driver.result.current.map((row) => row.runState)).toEqual([
      null,
      "running",
    ]);
    expect(collectAssistantReplyText(driver.result.current[1].segments)).toBe(
      "Same\n\nSame",
    );
    const announcement = renderHook(
      ({ messages }) =>
        useChatAnnouncements({
          messages,
          baselineEpoch: 1,
          hydrationSequence: 0,
          coldRewrittenMessageIds: new Set(),
        }),
      { initialProps: { messages: driver.result.current } },
    );
    const listen = () => {
      announcement.rerender({ messages: driver.result.current });
      act(() => {
        vi.runAllTicks();
      });
      return announcement.result.current;
    };
    driver.patch({
      activeTurn: null,
      runStatus: "idle",
      liveAssistantMessage: null,
    });
    expect(listen()).toEqual({ sequence: 1, kind: "turn-completed" });
    driver.patch({ messages: [background, first, { ...second }] });
    expect(listen()).toEqual({ sequence: 1, kind: "turn-completed" });
    driver.patch({
      recordView: null,
      liveAssistantMessage: liveTurn(
        "foreground",
        [turnTextBlock("two", 2002, "Same and more")],
        2000,
      ),
    });
    expect(collectAssistantReplyText(driver.result.current[1].segments)).toBe(
      "Same\n\nSame and more",
    );
  });

  it("keeps unindexed turns in publication order across a tied settlement", () => {
    const driver = renderRenderedMessages({
      recordView: "detailed",
      messages: ["first", "second"].map((id) => ({
        ...assistantMessage(id, 100),
        blocks: [turnTextBlock(id, 101, id)],
      })),
      activeTurn: { ...RUNNING_ACTIVE_TURN, turnId: "first" },
      runStatus: "running",
    });
    const order = () => driver.result.current.map((row) => row.id);
    const running = order();
    driver.patch({ activeTurn: null, runStatus: "idle" });
    expect(running).toEqual(["assistant:first", "assistant:second"]);
    expect(order()).toEqual(running);
  });

  it.each([
    ["focused", "current"],
    ["detailed", "current"],
    ["focused", "other"],
    ["detailed", "other"],
    ["focused", null],
    ["detailed", null],
  ] as const)(
    "keeps the settled head out of %s draft updates with foreground %s",
    (recordView, foreground) => {
      let touches = 0;
      const head = Array.from({ length: 500 }, (_, i) => ({
        ...assistantMessage("settled-" + i, i),
        get blocks() {
          touches++;
          return [turnTextBlock("past", i, "History")];
        },
      }));
      const base = assistantMessage("current", 1000);
      const draft = (text: string) => ({
        ...base,
        blocks: [
          {
            ...turnTextBlock("draft", 1000, text),
            status: "streaming" as const,
          },
        ],
      });
      if (foreground === "other")
        head.push({
          ...assistantMessage("other", 999),
          blocks: [turnTextBlock("other", 999, "Working")],
        });
      const update = { turnId: "current", rest: {}, indices: [head.length] };
      const driver = renderRenderedMessages({
        recordView,
        activeTurn: foreground
          ? { ...RUNNING_ACTIVE_TURN, turnId: foreground }
          : null,
        runStatus: foreground ? "running" : "idle",
        messages: [...head, draft("A")],
        messageUpdate: foreground === "current" ? undefined : update,
      });
      const initial = driver.result.current;
      expect(touches).toBeGreaterThan(0);
      touches = 0;
      driver.patch({
        messages: [...head, draft("A draft")],
        messageUpdate: update,
      });
      let headReads = 0;
      const messages = [...head, draft("AB")];
      Object.defineProperty(messages, 0, {
        get() {
          headReads++;
          return head[0];
        },
      });
      driver.patch({ messages });
      expect(headReads).toBe(0);
      expect(touches).toBe(0);
      expect(
        driver.result.current
          .filter((row) => row.runState === "running")
          .map((row) => row.turnId),
      ).toEqual(foreground ? [foreground] : []);
      if (recordView === "focused" && foreground === "current")
        expect(driver.result.current).toBe(initial);
      else
        expect(driver.result.current.at(-1)?.segments).toMatchObject([
          { markdown: "AB" },
        ]);
      driver.patch({
        messages: [
          ...head,
          { ...base, blocks: [turnTextBlock("draft", 1002, "Done")] },
        ],
      });
      expect(driver.result.current.at(-1)?.segments).toMatchObject([
        { markdown: "Done", isStreaming: false },
      ]);
    },
  );

  it.each(["focused", "detailed"] as const)(
    "leaves unrelated bodies and rows alone on every alternating %s word",
    (recordView) => {
      const reads = new Set<string>();
      const record = (id: string, at: number) => {
        const base = assistantMessage(id, at);
        return (text: string, status: "completed" | "streaming") => {
          const blocks = [{ ...turnTextBlock(id, at, text), status }];
          return {
            ...base,
            get blocks() {
              reads.add(id);
              return blocks;
            },
          };
        };
      };
      const history = Array.from({ length: 500 }, (_, i) =>
        record("history-" + i, i)("History", "completed"),
      );
      const writers = [record("front", 600), record("back", 700)];
      const drafts = writers.map((write) => write("start", "streaming"));
      const driver = renderRenderedMessages({
        recordView,
        messages: [...history, ...drafts],
        activeTurn: { ...RUNNING_ACTIVE_TURN, turnId: "front" },
        runStatus: "running",
      });
      expect(reads.size).toBe(502);
      const counts = [];
      const words = [];
      for (const [step, index] of [1, 0, 1, 0].entries()) {
        const before = driver.result.current;
        const turnId = index === 0 ? "front" : "back";
        const slot = history.length + index;
        drafts[index] = writers[index]("word-" + step, "streaming");
        reads.clear();
        driver.patch({
          messages: [...history, ...drafts],
          messageUpdate: { turnId, rest: {}, indices: [slot] },
        });
        const after = driver.result.current;
        reads.delete(turnId);
        counts.push({
          bodies: reads.size,
          rows: before.filter((row, i) => i !== slot && row !== after[i])
            .length,
        });
        words.push(after[slot].segments[0]);
      }
      expect(counts).toEqual(Array(4).fill({ bodies: 0, rows: 0 }));
      expect(words).toMatchObject([
        { markdown: "word-0" },
        { markdown: recordView === "focused" ? "start" : "word-1" },
        { markdown: "word-2" },
        { markdown: recordView === "focused" ? "start" : "word-3" },
      ]);

      // React skipped a publication. The last delta names only one writer.
      reads.clear();
      driver.patch({
        messages: [
          ...history,
          writers[0]("front latest", "streaming"),
          writers[1]("back latest", "streaming"),
        ],
        messageUpdate: { turnId: "back", rest: {}, indices: [501] },
      });
      expect(reads).toEqual(new Set(["front", "back"]));
      expect(driver.result.current.slice(-2)).toMatchObject([
        {
          segments: [
            { markdown: recordView === "focused" ? "start" : "front latest" },
          ],
        },
        { segments: [{ markdown: "back latest" }] },
      ]);
      driver.patch({ activeTurn: null, runStatus: "idle" });
      expect(driver.result.current[500].segments[0]).toMatchObject({
        markdown: "front latest",
      });
    },
  );

  it("keeps command and approval with a shared id and the published answer", () => {
    const commands: ContentBlock[] = [
      {
        type: "command",
        blockId: "cmd",
        command: "pwd",
        cwd: "/repo",
        exitCode: 0,
        status: "completed",
        timestamp: 2002,
        backgroundTask: null,
        stopped: false,
      },
      {
        type: "approval",
        blockId: "cmd",
        status: "completed",
        timestamp: 2001,
        toolName: "Shell",
        description: "Run command",
        ...approvalInputFields("Shell", { command: "pwd" }),
        decision: null,
        request: null,
      },
    ];
    const base = assistantMessage("tools", 2000);
    const answer = (value: string) => ({
      ...base,
      blocks: [
        ...commands,
        {
          ...waitingInterview,
          status: "completed" as const,
          outcome: "answered" as const,
          answers: [
            {
              questionId: null,
              question: "Which database?",
              values: [value],
              notes: null,
              selection: null,
            },
          ],
        },
      ],
    });
    const driver = renderRenderedMessages({
      recordView: "focused",
      messages: [answer("PostgreSQL")],
      liveAssistantMessage: liveTurn("tools", [waitingInterview], 2000),
    });
    expect(driver.result.current[0]?.segments).toMatchObject([
      { kind: "command", id: "cmd" },
      { kind: "approval", id: "cmd" },
      {
        kind: "interview",
        outcome: "answered",
        answers: [{ values: ["PostgreSQL"] }],
      },
    ]);
    driver.patch({ messages: [answer("SQLite")] });
    expect(driver.result.current[0]?.segments.at(-1)).toMatchObject({
      kind: "interview",
      answers: [{ values: ["SQLite"] }],
    });
  });

  it("keeps settled rows referentially stable across a streaming delta into a multi-record turn", () => {
    const settledAssistant = {
      ...assistantMessage("turn-1", 2000),
      blocks: [turnTextBlock("block-1", 2000, "settled prose")],
    };
    const activeRecord = {
      ...assistantMessage("turn-2", 4000),
      blocks: [turnTextBlock("block-2", 4000, "first chunk")],
    };
    const messages = [userMessage("u1"), settledAssistant, activeRecord];

    const driver = renderRenderedMessages(
      partitionInput(
        messages,
        liveTurn("turn-2", [turnTextBlock("block-3", 4100, "streaming")], 4000),
      ),
    );
    const first = driver.result.current;

    // Same `messages` array identity; only the live turn advances so settled
    // rows must stay referentially stable while the active row recomputes.
    driver.set(
      partitionInput(
        messages,
        liveTurn(
          "turn-2",
          [
            turnTextBlock("block-3", 4100, "streaming"),
            turnTextBlock("block-4", 4200, "more streaming"),
          ],
          4000,
        ),
      ),
    );
    const second = driver.result.current;

    const firstSettledRow = first.find((row) => row.id === "assistant:turn-1");
    const secondSettledRow = second.find(
      (row) => row.id === "assistant:turn-1",
    );
    expect(firstSettledRow).toBeDefined();
    expect(secondSettledRow).toBe(firstSettledRow);

    const firstUserRow = first.find((row) => row.id === "u1");
    expect(second.find((row) => row.id === "u1")).toBe(firstUserRow);

    const firstActiveRow = first.find((row) => row.id === "assistant:turn-2");
    const secondActiveRow = second.find((row) => row.id === "assistant:turn-2");
    expect(firstActiveRow).toBeDefined();
    expect(secondActiveRow).not.toBe(firstActiveRow);
    expect(
      secondActiveRow?.segments.some((segment) =>
        segment.id.startsWith("block-4"),
      ),
    ).toBe(true);
  });

  it("nests a user message steered into the live merging turn without duplicating its row", () => {
    const steered = userMessage("steered-user-1");
    const activeRecord = {
      ...assistantMessage("turn-2", 4000),
      blocks: [turnTextBlock("block-2", 4000, "before steer")],
    };
    const messages = [userMessage("u1"), steered, activeRecord];
    const live = liveTurn(
      "turn-2",
      [turnSteerBlock("steer-1", "steered-user-1", 4100, null)],
      4000,
    );

    const { result } = renderRenderedMessages(partitionInput(messages, live));

    const steeredRows = result.current.filter(
      (row) => row.id === "steered-user-1",
    );
    expect(steeredRows).toHaveLength(1);
    // The single row is the NESTED form (anchored at the turn start), not the
    // standalone user row at its own send timestamp.
    expect(steeredRows[0]?.createdAt).toBe(4000);
    expect(steeredRows[0]?.steerBadge).not.toBeNull();
  });

  // An ORPHANED steer block - one whose steered user row is absent from
  // `messages` - falls back to rendering the block's own content. These three
  // pin the provenance of that fallback: it is the only thing standing between
  // an agent-to-agent message and a bubble that looks like the user typed it.
  const AGENT_STEER_SENDER: UserMessageSender = {
    type: "agent",
    harnessId: "claude",
    agentId: "agent-7",
    displayName: "Reviewer",
    reply: { expectsReply: true, responseId: "resp-1" },
    inReplyTo: null,
  };

  // `turnKey` must be unique per case: rendered rows are memoized by turn/block
  // id, so reusing one would hand back the previous case's row.
  function orphanedSteerRow(turnKey: string, sender: UserMessageSender | null) {
    // Deliberately NOT including the steered user row in `messages` - this is a
    // chat whose mid-turn reload dropped it.
    const activeRecord = {
      ...assistantMessage(turnKey, 4000),
      blocks: [turnTextBlock(`block:${turnKey}`, 4000, "before steer")],
    };
    const live = liveTurn(
      turnKey,
      [
        turnSteerBlock(
          `steer:${turnKey}`,
          `steered-user:${turnKey}`,
          4100,
          sender,
        ),
      ],
      4000,
    );
    const { result } = renderRenderedMessages(
      partitionInput([userMessage("u1"), activeRecord], live),
    );
    return result.current.find((row) => row.steerBadge?.status === "steered");
  }

  it("renders an orphaned AGENT steer as an agent card, never as a user-authored row", () => {
    const row = orphanedSteerRow("turn-orphan-agent", AGENT_STEER_SENDER);

    expect(row).toBeDefined();
    // Without sender attribution an agent steer would appear to come from you.
    expect(row?.agentSenderInfo).toEqual({
      agentId: "agent-7",
      senderTitle: "Reviewer",
      expectReply: true,
      responseId: "resp-1",
    });
  });

  it("keeps an orphaned HUMAN steer a user row", () => {
    const row = orphanedSteerRow("turn-orphan-human", {
      type: "user",
      userId: "owner-1",
    });

    expect(row).toBeDefined();
    expect(row?.agentSenderInfo).toBeNull();
  });

  it("renders an orphaned steer block persisted before the sender field as a user row", () => {
    // Legacy blocks parse with `sender: null` (the schema default), which must
    // keep the pre-fix behavior rather than inventing provenance.
    const row = orphanedSteerRow("turn-orphan-legacy", null);

    expect(row).toBeDefined();
    expect(row?.agentSenderInfo).toBeNull();
    expect(row?.senderLabel).toBeNull();
  });

  it("re-interleaves settled and active-turn rows in transcript order", () => {
    const settledAssistant = {
      ...assistantMessage("turn-1", 2000),
      blocks: [turnTextBlock("block-1", 2000, "settled")],
    };
    const laterUser = { ...userMessage("u2"), timestamp: 3000 };
    const activeRecord = {
      ...assistantMessage("turn-2", 4000),
      blocks: [turnTextBlock("block-2", 4000, "active")],
    };
    const messages = [
      userMessage("u1"),
      settledAssistant,
      laterUser,
      activeRecord,
    ];
    const live = liveTurn(
      "turn-2",
      [turnTextBlock("block-3", 4100, "streaming")],
      4000,
    );

    const { result } = renderRenderedMessages(partitionInput(messages, live));

    expect(result.current.map((row) => row.id)).toEqual([
      "u1",
      "assistant:turn-1",
      "u2",
      "assistant:turn-2",
    ]);
  });

  it("renders code:auth error segments alongside other errors (no suppression)", () => {
    const assistant = {
      ...assistantMessage("turn-1", 2000),
      blocks: [
        turnTextBlock("block-1", 2000, "before the failure"),
        turnErrorBlock("block-2", 2001, "auth"),
        turnErrorBlock("block-3", 2002, "RUNTIME_THROWN"),
      ],
    };

    const { result } = renderRenderedMessages(
      partitionInput([userMessage("u1"), assistant], null),
    );

    const row = result.current.find((r) => r.id === "assistant:turn-1");
    expect(row?.segments.some((s) => s.kind === "text")).toBe(true);
    // Auth errors render like any other error: suppressing them made headless
    // (A2A-triggered) auth failures invisible once the transient re-auth
    // banner cleared.
    const errorSegments = row?.segments.filter((s) => s.kind === "error") ?? [];
    expect(errorSegments.map((segment) => segment.code)).toEqual([
      "auth",
      "RUNTIME_THROWN",
    ]);
  });

  it("keeps an auth-only turn's error segment as its durable record", () => {
    const assistant = {
      ...assistantMessage("turn-1", 2000),
      blocks: [turnErrorBlock("block-1", 2000, "auth")],
    };

    const { result } = renderRenderedMessages(
      partitionInput([userMessage("u1"), assistant], null),
    );

    const row = result.current.find((r) => r.id === "assistant:turn-1");
    const segments = row?.segments ?? [];
    expect(segments).toHaveLength(1);
    expect(segments[0]?.kind).toBe("error");
  });
});

describe("Session ended after a later turn", () => {
  const stopped = "Stopped when Traycer closed.";
  const waiting =
    "Stopped when Traycer closed. It continues when Traycer opens again.";

  function cutTurn(
    turnId: string,
    code: string,
    message: string,
  ): Extract<Message, { role: "assistant" }> {
    return {
      ...assistantMessage(turnId, 2000),
      blocks: [
        {
          type: "error",
          blockId: turnId + "-ending",
          timestamp: 2000,
          status: "completed",
          message,
          code,
          recoverable: true,
          failure: null,
        },
      ],
    };
  }

  const start: ChatEvent = {
    eventId: "start",
    type: "turn.started",
    turnId: "another",
    timestamp: 1000,
    actor: null,
    clientActionId: null,
    message: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
  };
  const moved = "This answer stopped when the chat moved to another computer.";

  const cut = cutTurn("cut", "HOST_SHUTDOWN", moved);
  const cutStart = { ...start, turnId: "cut", messageId: "original" };
  const history = [userMessage("original"), cut];
  const continuing = {
    ...RUNNING_ACTIVE_TURN,
    userMessageId: "original",
    startedAt: 3000,
    updatedAt: 3000,
  };
  it("hides just the interrupted reply badge with the live move ending", () => {
    const tools = ["mcp__traycer_a2a__traycer_reply", "Read"].map((name) =>
      savedToolCall(name, name, 1900, {
        detail: "",
        stamps: { status: "interrupted" },
      }),
    );
    const row = { ...cut, blocks: [...tools, ...cut.blocks] };
    const hook = renderRenderedMessages({
      messages: [row],
      events: [cutStart],
    });
    const badges = () =>
      hook.result.current.flatMap((item) =>
        item.segments.flatMap((segment) =>
          segment.kind === "tool" ? [segment.endState] : [],
        ),
      );
    expect(badges()).toEqual(["interrupted", "interrupted"]);
    hook.patch({ runStatus: "running" });
    expect(badges()).toEqual([null, "interrupted"]);
    hook.patch({ activeTurn: continuing });
    expect(badges()).toEqual([null, "interrupted"]);
    hook.patch({ activeTurn: { ...continuing, userMessageId: "another" } });
    expect(badges()).toEqual(["interrupted", "interrupted"]);
    hook.patch({ activeTurn: null, runStatus: "idle" });
    expect(badges()).toEqual(["interrupted", "interrupted"]);
    const interrupted: ChatEvent = {
      ...cutStart,
      type: "turn.interrupted",
      eventId: "move",
      timestamp: 2000,
      messageId: null,
      metadata: { moved: true },
    };
    hook.patch({
      messages: [{ ...cut, blocks: tools }],
      events: [
        cutStart,
        interrupted,
        { ...cutStart, eventId: "resume", turnId: "resume", timestamp: 3000 },
      ],
    });
    expect(badges()).toEqual([null, "interrupted"]);
    hook.patch({
      events: [
        cutStart,
        {
          ...interrupted,
          type: "turn.stopped",
          metadata: null,
          messageId: "original",
        },
      ],
    });
    expect(badges()).toEqual(["interrupted", "interrupted"]);
  });

  it.each(["original", "different"])(
    "only hides the cut while the %s request runs",
    (userMessageId) => {
      const messages =
        userMessageId === "original"
          ? history
          : [...history, userMessageAt(userMessageId, 2500)];
      const hook = renderRenderedMessages({ messages, events: [cutStart] });
      const warning = () =>
        hook.result.current
          .flatMap((row) => row.segments)
          .some(
            (segment) => segment.kind === "error" && segment.message === moved,
          );
      expect(warning()).toBe(true);
      hook.patch({
        runStatus: "running",
        activeTurn: { ...continuing, userMessageId },
      });
      expect(warning()).toBe(userMessageId !== "original");
      const next = {
        ...start,
        eventId: "next",
        turnId: continuing.turnId,
        messageId: userMessageId,
        timestamp: 3000,
      };
      hook.patch({
        runStatus: "idle",
        activeTurn: null,
        events: [
          cutStart,
          next,
          { ...next, type: "turn.completed", eventId: "done", timestamp: 4000 },
        ],
      });
      expect(warning()).toBe(true);
      hook.patch({
        messages: [
          ...messages,
          {
            ...assistantMessage(next.turnId, 4000),
            blocks: [plainTextBlock("answer", 4000, "Done")],
          },
        ],
      });
      expect(warning()).toBe(true);
    },
  );

  it("keeps a moved ending without the original request id even with a later index boundary", () => {
    const hook = renderRenderedMessages({
      messages: [cut],
      events: [{ ...cutStart, messageId: null }],
      latestForkable: "offscreen",
      skeleton: [{ rowId: "assistant:cut" }, { rowId: "assistant:later" }],
    });
    expect(hook.result.current[0].segments).toMatchObject([{ message: moved }]);
    hook.patch({ runStatus: "running", activeTurn: continuing });
    expect(hook.result.current[0].segments).toMatchObject([{ message: moved }]);
  });

  it("hides a moved ending from the first Working row and restores it if stopped before start", () => {
    const hook = renderRenderedMessages({
      messages: [cut],
      events: [cutStart],
    });
    const found = () =>
      buildChatFindRows(
        hook.result.current,
        "tile",
        new Set(),
        PLAIN_FIND_RENDERING,
      )
        .flatMap((row) => row.units.map((unit) => unit.text))
        .join(" ");
    expect(found()).toContain("Session ended");
    hook.patch({ runStatus: "running" });
    expect(hook.result.current).toMatchObject([{ runState: "running" }]);
    expect(found()).toBe("");
    hook.patch({ activeTurn: continuing });
    expect(hook.result.current).toMatchObject([{ runState: "running" }]);
    hook.patch({
      activeTurn: null,
      runStatus: "idle",
      messages: [cut, assistantMessage(continuing.turnId, 3000)],
      events: [
        cutStart,
        {
          ...start,
          eventId: "stop",
          type: "turn.stopped",
          timestamp: 3000,
          turnId: RUNNING_ACTIVE_TURN.turnId,
          message: "Stop requested by owner.",
          severity: "warning",
        },
      ],
    });
    expect(found()).toContain("Session ended");
  });

  it("keeps words before the move without a divider and leaves other endings alone", () => {
    const { result } = renderRenderedMessages({
      messages: [
        {
          ...cut,
          blocks: [
            plainTextBlock("draft", 1900, "Partial answer"),
            ...cut.blocks,
          ],
        },
      ],
      events: [cutStart],
      activeTurn: continuing,
      runStatus: "running",
    });
    expect(result.current[0]?.segments).toMatchObject([
      { kind: "text", markdown: "Partial answer" },
    ]);
  });

  it("keeps real failures and near matches during activation", () => {
    const { result } = renderRenderedMessages({
      messages: [
        cutTurn("failed", "CHAT_MOVE_INTERRUPTED", moved),
        cutTurn("other", "HOST_SHUTDOWN", moved + " More."),
      ],
      runStatus: "running",
    });
    expect(result.current.flatMap((row) => row.segments)).toMatchObject([
      { kind: "error", code: "CHAT_MOVE_INTERRUPTED" },
      { kind: "error", message: moved + " More." },
    ]);
  });

  it("does not announce a blank cut turn during the live continuation", ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({ toFake: ["queueMicrotask"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const hook = renderRenderedMessages({});
    const listener = renderHook(
      ({ messages }) =>
        useChatAnnouncements({
          messages,
          baselineEpoch: 1,
          hydrationSequence: 0,
          coldRewrittenMessageIds: new Set(),
        }),
      { initialProps: { messages: hook.result.current } },
    );
    hook.patch({
      messages: [cut],
      events: [cutStart],
      activeTurn: continuing,
      runStatus: "running",
    });
    listener.rerender({ messages: hook.result.current });
    act(() => {
      vi.runAllTicks();
    });
    expect(listener.result.current).toBeNull();
    expect(hook.result.current).toMatchObject([{ runState: "running" }]);
  });

  it.each(["HOST_SHUTDOWN", "TURN_ENDING_UNRECORDED"])(
    "keeps %s until the next turn starts, including before its first token",
    (code) => {
      const cut = cutTurn("cut", code, waiting);
      const messages = [cut, userMessageAt("next", 3000)];
      const hook = renderRenderedMessages({ messages });
      const ending = () => hook.result.current[0]?.segments[0];
      expect(ending()).toMatchObject({ message: waiting });
      hook.patch({ runStatus: "running" });
      expect(ending()).toMatchObject({ message: waiting });
      hook.patch({
        runStatus: "idle",
        activeTurn: {
          ...RUNNING_ACTIVE_TURN,
          turnId: "next-turn",
          startedAt: 3100,
          updatedAt: 3100,
        },
      });
      expect(ending()).toMatchObject({ message: stopped });
      hook.patch({
        activeTurn: null,
        messages: [
          ...messages,
          {
            ...assistantMessage("next-turn", 3100),
            blocks: [plainTextBlock("answer", 3200, "All done.")],
          },
        ],
      });
      expect(ending()).toMatchObject({ message: stopped });
      hook.patch({ messages: [cut] });
      expect(ending()).toMatchObject({ message: waiting });
    },
  );

  it("recognizes a later turn outside the loaded window and ignores slices of the cut turn", () => {
    const skeleton = [
      { rowId: "assistant:cut:part:0" },
      { rowId: "assistant:cut:part:1" },
      { rowId: "user-next" },
    ];
    const hook = renderRenderedMessages({
      messages: [cutTurn("cut", "HOST_SHUTDOWN", waiting)],
      skeleton,
    });
    const ending = () => hook.result.current[0]?.segments[0];
    expect(ending()).toMatchObject({ message: waiting });
    hook.patch({
      skeleton: [...skeleton, undefined, { rowId: "assistant:later" }],
    });
    expect(ending()).toMatchObject({ message: stopped });
  });

  it("uses a later turn.started even without an answer record", () => {
    const hook = renderRenderedMessages({
      messages: [cutTurn("cut", "HOST_SHUTDOWN", waiting)],
      events: [start],
    });
    const ending = () => hook.result.current[0]?.segments[0];
    expect(ending()).toMatchObject({ message: waiting });
    hook.patch({ events: [{ ...start, timestamp: 3000 }] });
    expect(ending()).toMatchObject({ message: stopped });
  });

  it("shortens only the earlier promise in a reopened chat", () => {
    const manual = "Stopped when Traycer closed. Send a message to continue.";
    const { result } = renderRenderedMessages({
      messages: [
        cutTurn("first", "HOST_SHUTDOWN", waiting),
        cutTurn("other", "CLAUDE_RUNTIME_DISPOSED", waiting),
        cutTurn("manual", "HOST_SHUTDOWN", manual),
        cutTurn("latest", "TURN_ENDING_UNRECORDED", waiting),
      ],
    });
    expect(result.current.map((row) => row.segments[0])).toMatchObject([
      { message: stopped },
      { message: waiting },
      { message: manual },
      { message: waiting },
    ]);
  });
});

describe("useRenderedMessages turn.stopped", () => {
  function terminalEvent(input: {
    readonly type: Extract<
      ChatEvent["type"],
      "turn.started" | "turn.stopped" | "turn.interrupted" | "turn.completed"
    >;
    readonly timestamp: number;
    readonly turnId: string | null;
    readonly message: string | null;
    readonly severity: ChatEvent["severity"];
    readonly metadata: ChatEvent["metadata"];
  }): ChatEvent {
    return {
      eventId: `event:${input.type}:${input.turnId ?? "none"}:${input.timestamp}`,
      type: input.type,
      timestamp: input.timestamp,
      clientActionId: null,
      actor: null,
      message: input.message,
      turnId: input.turnId,
      messageId: "m1",
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: input.severity,
      metadata: input.metadata,
    };
  }

  function textBlock(
    blockId: string,
    timestamp: number,
    text: string,
  ): Extract<Message, { role: "assistant" }>["blocks"][number] {
    return {
      type: "text",
      blockId,
      status: "completed",
      timestamp,
      text,
      providerNotice: null,
    };
  }

  function errorBlock(
    blockId: string,
    timestamp: number,
  ): Extract<Message, { role: "assistant" }>["blocks"][number] {
    return {
      type: "error",
      blockId,
      status: "completed",
      timestamp,
      message: "The provider stream ended unexpectedly.",
      recoverable: true,
      code: "PROVIDER_STREAM_ERROR",
      failure: null,
    };
  }

  function steerBlock(
    blockId: string,
    messageId: string,
    timestamp: number,
  ): Extract<Message, { role: "assistant" }>["blocks"][number] {
    return {
      blockId,
      status: "completed",
      timestamp,
      type: "steer",
      queueItemId: `queue:${blockId}`,
      messageId,
      content: CONTENT,
      mode: "safe_point",
      sender: null,
    };
  }

  it("keeps one card from live start through settlement, cache reuse and reopen", () => {
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: "m1",
      startedAt: 10000,
      updatedAt: 11000,
      reasoningEffort: null,
      serviceTier: null,
    };
    const liveAssistantMessage: LiveAssistantMessage = {
      turnId: "turn-1",
      sender: ASSISTANT_SENDER,
      blocks: [],
      startedAt: 10000,
      blocksVersion: 0,
      imageResolutions: [],
      imageResolutionsVersion: 0,
      timestamp: 11000,
      reasoningEffort: null,
      serviceTier: null,
    };
    const driver = renderRenderedMessages({
      messages: [userMessage("m1")],
      activeTurn,
      liveAssistantMessage,
      runStatus: "running",
    });
    const start = terminalEvent({
      type: "turn.started",
      timestamp: 11000,
      turnId: "turn-1",
      message: null,
      severity: "info",
      metadata: {
        connectorOmissions: [{ reason: "name", keys: ["traycer_a2a"] }],
      },
    });
    function countCards(rows: typeof driver.result.current) {
      const focused = projectCourierTranscript({
        messages: rows,
        judgingApprovalIds: new Set(),
        exchangePeers: NO_EXCHANGE_PEERS,
      });
      return [rows, focused].map(
        (view) =>
          view
            .flatMap((row) => row.segments)
            .filter((part) => part.kind === "provider_notice").length,
      );
    }
    expect(countCards(driver.result.current)).toEqual([0, 0]);
    driver.patch({ events: [start] });
    expect(countCards(driver.result.current)).toEqual([1, 1]);
    const saved = renderedMessagesInput({
      messages: [
        userMessage("m1"),
        {
          ...assistantMessage("turn-1", 10000),
          timestamp: 15000,
          blocks: [textBlock("b", 14000, "Done")],
        },
      ],
      events: [
        start,
        terminalEvent({
          type: "turn.completed",
          timestamp: 15000,
          turnId: "turn-1",
          message: null,
          severity: "info",
          metadata: null,
        }),
      ],
    });
    driver.set(saved);
    expect(countCards(driver.result.current)).toEqual([1, 1]);
    driver.patch({ events: [...saved.events] });
    expect(countCards(driver.result.current)).toEqual([1, 1]);
    expect(countCards(renderRenderedMessages(saved).result.current)).toEqual([
      1, 1,
    ]);
  });

  it.each([false, true])(
    "deduplicates two starts above a split answer, catalogue service %s",
    (known) => {
      const { result } = renderRenderedMessages({
        messages: [
          userMessage("m1"),
          {
            ...assistantMessage("turn-1", 10_000),
            timestamp: 15_000,
            blocks: [
              textBlock("block-1", 12_000, "Private"),
              steerBlock("steer", "m2", 13_000),
              textBlock("block-2", 14_000, "Done"),
            ],
          },
        ],
        events: [11000, 11001].map((timestamp) =>
          terminalEvent({
            type: "turn.started",
            timestamp,
            turnId: "turn-1",
            message: null,
            severity: "info",
            metadata: {
              connectorOmissions: [
                {
                  reason: "settings",
                  provider: "claude-code",
                  keys: ["linear"],
                  ...(known ? { services: { linear: "linear" } } : {}),
                },
              ],
            },
          }),
        ),
      });
      const detailed = result.current;
      const focused = projectCourierTranscript({
        messages: detailed,
        judgingApprovalIds: new Set(),
        exchangePeers: NO_EXCHANGE_PEERS,
      });
      for (const rows of [detailed, focused]) {
        const segments = rows
          .filter((row) => row.role === "assistant")
          .flatMap((row) => row.segments);
        expect(
          segments.filter((part) => part.kind === "provider_notice"),
        ).toEqual([
          expect.objectContaining({
            title:
              (known ? "Linear" : "linear") +
              " isn't available for this message.",
            connectorMark: {
              name: "linear",
              catalogueId: known ? "linear" : null,
            },
            message: "Claude Code's settings could not be read.",
          }),
        ]);
        expect(segments[0]?.kind).toBe("provider_notice");
      }
    },
  );

  it.each([
    [["linear"], "Linear isn't available for this message."],
    [
      ["gitlab", "linear"],
      "GitLab and Linear aren't available for this message.",
    ],
  ])("says which connectors were not confirmed: %s", (keys, title) => {
    const { result } = renderRenderedMessages({
      messages: [
        userMessage("m1"),
        {
          ...assistantMessage("turn-1", 10_000),
          blocks: [textBlock("block-1", 12_000, "Done")],
        },
      ],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 11_000,
          turnId: "turn-1",
          message: null,
          severity: "info",
          metadata: {
            connectorOmissions: [
              {
                reason: "unconfirmed",
                keys,
                services: { gitlab: "gitlab", linear: "linear" },
              },
            ],
          },
        }),
      ],
    });

    expect(
      result.current
        .flatMap((row) => row.segments)
        .filter((part) => part.kind === "provider_notice"),
    ).toEqual([
      expect.objectContaining({
        title,
        message: "Traycer couldn't check whether the bot has its own.",
      }),
    ]);
  });

  it("stamps the stopped marker and uses its event time for turn completion", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 14_000,
      blocks: [textBlock("block-1", 14_000, "Partial answer")],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 15_000,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.completedAt).toBe(15_000);
    expect(row?.stopped).toMatchObject({
      stoppedAt: 15_000,
      reason: "Stop requested by owner.",
      turnHadOutput: true,
    });
    expect(
      collectAssistantReplyText(row?.stopped?.turnReplySegments ?? []),
    ).toBe("Partial answer");
  });

  it("leaves the stopped marker null for a turn that completed naturally", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 15_000,
      blocks: [textBlock("block-1", 15_000, "Done")],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId: "turn-1",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.completedAt).toBe(15_000);
    expect(row?.stopped).toBeNull();
  });

  it.each([false, true])("times a silent resume (warning %s)", (warning) => {
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };
    const interveningUser = userMessageAt("m2", 12_500);

    const driver = renderRenderedMessages({
      messages: [userMessage("m1"), assistant, interveningUser],
    });

    const notificationRow = driver.result.current.find(
      (message) => message.role === "assistant",
    );
    expect(notificationRow?.segments.map((segment) => segment.kind)).toEqual([
      "autonomous_resume",
    ]);
    expect(notificationRow).toMatchObject({
      createdAt: 10_000,
      showCompletionFooter: false,
      completedAt: 12_000,
    });
    expect(notificationRow?.elapsedStartedAt).toBeUndefined();

    driver.patch({
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 13_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: warning
            ? {
                connectorOmissions: [{ reason: "name", keys: ["traycer_a2a"] }],
              }
            : null,
        }),
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const resumedRow = driver.result.current.find(
      (message) => message.role === "assistant",
    );
    expect(resumedRow).toMatchObject({
      createdAt: 10_000,
      elapsedStartedAt: 13_000,
      turnHasOnlyAutonomousResumeSegments: true,
      showCompletionFooter: true,
      completedAt: 15_000,
    });
    expect(
      driver.result.current.findIndex(
        (message) => message.id === resumedRow?.id,
      ),
    ).toBeLessThan(
      driver.result.current.findIndex((message) => message.id === "m2"),
    );
  });

  it("infers an in-turn placement when legacy delivery follows assistant work", () => {
    const steeredUser = userMessageAt("steered-placement", 11_500);
    const assistant = {
      ...assistantMessage("turn-legacy-placement", 10_000),
      timestamp: 12_000,
      blocks: [
        textBlock("text-before-delivery", 11_000, "Still working."),
        steerBlock("steer-before-delivery", steeredUser.messageId, 11_500),
        {
          type: "autonomous_resume" as const,
          blockId: "resume-in-turn",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant, steeredUser],
    });
    const deliveryRow = result.current.find(
      (message) =>
        message.role === "assistant" &&
        message.segments.some(
          (segment) => segment.kind === "autonomous_resume",
        ),
    );
    const delivery = deliveryRow?.segments.find(
      (segment) => segment.kind === "autonomous_resume",
    );
    expect(delivery?.kind).toBe("autonomous_resume");
    if (delivery?.kind === "autonomous_resume") {
      expect(delivery.deliveryPlacement).toBe("in_turn");
    }
  });

  it("honors an explicit turn-start placement after assistant prose", () => {
    const assistant = {
      ...assistantMessage("turn-explicit-placement", 10_000),
      timestamp: 12_000,
      blocks: [
        textBlock("text-before-start", 11_000, "Previous response."),
        {
          type: "autonomous_resume" as const,
          blockId: "resume-at-start",
          status: "completed" as const,
          timestamp: 12_000,
          deliveryPlacement: "turn_start" as const,
          triggers: [],
        },
      ],
    };

    const { result } = renderRenderedMessages({ messages: [assistant] });
    const row = result.current.find((message) => message.role === "assistant");
    const delivery = row?.segments.find(
      (segment) => segment.kind === "autonomous_resume",
    );
    expect(delivery?.kind).toBe("autonomous_resume");
    if (delivery?.kind === "autonomous_resume") {
      expect(delivery.deliveryPlacement).toBe("turn_start");
    }
  });

  const legacyPlacementBlocks: Array<[string, ContentBlock]> = [
    ["file_change", fileChangeBlock("/repo/src/app.ts")],
    [
      "subagent",
      {
        type: "subagent" as const,
        agentType: null,
        blockId: "agent-placement",
        name: "Investigate placement",
        task: "Check the placement regression.",
        progressUpdates: [],
        result: "Done.",
        status: "completed" as const,
        timestamp: 11_500,
        startedAt: 11_000,
        spawnToolCallId: null,
        stopped: false,
        workflowMeta: null,
      },
    ],
    [
      "approval",
      {
        type: "approval" as const,
        blockId: "approval-placement",
        status: "completed" as const,
        timestamp: 11_500,
        toolName: "Shell",
        description: "Run the placement check",
        ...approvalInputFields("Shell", { command: "pwd" }),
        decision: null,
        request: null,
      },
    ],
    [
      "plan",
      persistedPlanBlock({
        contentHash: "placement-plan",
        revision: 1,
        preview: "## Placement plan",
        timestamp: 11_500,
      }),
    ],
  ];

  it.each(legacyPlacementBlocks)(
    "infers in-turn placement after a visible %s block",
    (_, workBlock) => {
      const assistant = {
        ...assistantMessage(
          `turn-legacy-${String(workBlock.type)}-placement`,
          10_000,
        ),
        timestamp: 12_000,
        blocks: [
          workBlock,
          {
            type: "autonomous_resume" as const,
            blockId: `resume-after-${String(workBlock.type)}`,
            deliveryPlacement: null,
            status: "completed" as const,
            timestamp: 12_000,
            triggers: [],
          },
        ],
      };

      const { result } = renderRenderedMessages({ messages: [assistant] });
      const row = result.current.find(
        (message) => message.role === "assistant",
      );
      const delivery = row?.segments.find(
        (segment) => segment.kind === "autonomous_resume",
      );
      expect(delivery?.kind).toBe("autonomous_resume");
      if (delivery?.kind === "autonomous_resume") {
        expect(delivery.deliveryPlacement).toBe("in_turn");
      }
    },
  );

  const nonRenderablePlacementBlocks: Array<[string, ContentBlock]> = [
    [
      "empty text",
      {
        type: "text",
        blockId: "empty-text-placement",
        status: "completed",
        timestamp: 11_500,
        text: "",
        providerNotice: null,
      },
    ],
    [
      "empty reasoning",
      {
        type: "reasoning",
        blockId: "empty-reasoning-placement",
        status: "completed",
        timestamp: 11_500,
        content: "",
        startedAt: null,
      },
    ],
    [
      "empty plan",
      {
        ...persistedPlanBlock({
          contentHash: "empty-plan-placement",
          revision: 1,
          preview: "",
          timestamp: 11_500,
        }),
        fullContentRef: null,
        steps: [],
      },
    ],
    [
      "non-renderable subagent",
      {
        type: "subagent",
        agentType: null,
        blockId: "empty-subagent-placement",
        name: "background command",
        task: null,
        progressUpdates: [],
        result: "finished",
        status: "completed",
        timestamp: 11_500,
        startedAt: 11_000,
        spawnToolCallId: null,
        stopped: false,
        workflowMeta: null,
      },
    ],
  ];

  it.each(nonRenderablePlacementBlocks)(
    "keeps legacy placement at turn start after a non-renderable %s block",
    (_, nonRenderableBlock) => {
      const assistant = {
        ...assistantMessage(
          `turn-legacy-empty-${String(nonRenderableBlock.type)}-placement`,
          10_000,
        ),
        timestamp: 12_000,
        blocks: [
          nonRenderableBlock,
          {
            type: "autonomous_resume" as const,
            blockId: `resume-after-empty-${String(nonRenderableBlock.type)}`,
            deliveryPlacement: null,
            status: "completed" as const,
            timestamp: 12_000,
            triggers: [],
          },
        ],
      };

      const { result } = renderRenderedMessages({ messages: [assistant] });
      const row = result.current.find(
        (message) => message.role === "assistant",
      );
      const delivery = row?.segments.find(
        (segment) => segment.kind === "autonomous_resume",
      );
      expect(delivery?.kind).toBe("autonomous_resume");
      if (delivery?.kind === "autonomous_resume") {
        expect(delivery.deliveryPlacement).toBe("turn_start");
      }
    },
  );

  it("ignores steer and notification blocks when inferring legacy placement", () => {
    const steeredUser = userMessageAt("legacy-steer-placement", 11_500);
    const assistant = {
      ...assistantMessage("turn-legacy-notification-placement", 10_000),
      timestamp: 12_000,
      blocks: [
        steerBlock("steer-only-placement", steeredUser.messageId, 11_000),
        {
          type: "autonomous_resume" as const,
          blockId: "resume-before-notification",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 11_500,
          triggers: [],
        },
        {
          type: "autonomous_resume" as const,
          blockId: "resume-after-notification",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [assistant, steeredUser],
    });
    const row = result.current.find(
      (message) =>
        message.role === "assistant" &&
        message.segments.some(
          (segment) => segment.kind === "autonomous_resume",
        ),
    );
    const deliveries =
      row?.segments.filter((segment) => segment.kind === "autonomous_resume") ??
      [];
    expect(deliveries).toHaveLength(2);
    expect(deliveries.map((segment) => segment.deliveryPlacement)).toEqual([
      "turn_start",
      "turn_start",
    ]);
  });

  it.each([
    {
      placement: "in_turn",
      withLaterProse: false,
      includeStart: true,
      showFooter: true,
      turnHasOnlyAutonomousResumeSegments: false,
    },
    {
      placement: "in_turn",
      withLaterProse: true,
      includeStart: true,
      showFooter: true,
      turnHasOnlyAutonomousResumeSegments: false,
    },
    {
      placement: "in_turn",
      withLaterProse: false,
      includeStart: false,
      showFooter: false,
      turnHasOnlyAutonomousResumeSegments: false,
    },
    {
      placement: "turn_start",
      withLaterProse: false,
      includeStart: false,
      showFooter: false,
      turnHasOnlyAutonomousResumeSegments: true,
    },
  ] as const)(
    "uses the correct lifecycle for each placement case",
    (testCase) => {
      const {
        placement,
        withLaterProse,
        includeStart,
        showFooter,
        turnHasOnlyAutonomousResumeSegments,
      } = testCase;
      const turnId = `turn-explicit-${placement}-${withLaterProse}`;
      const assistant = {
        ...assistantMessage(turnId, 10_000),
        timestamp: 15_000,
        blocks: [
          {
            type: "autonomous_resume" as const,
            blockId: `resume-explicit-${placement}`,
            deliveryPlacement: placement,
            status: "completed" as const,
            timestamp: 12_000,
            triggers: [
              {
                kind: "monitor" as const,
                title: "Build watch",
                status: "completed" as const,
                summary: "2 new log lines",
                blockId: "watched-command",
                live: true,
                outputFile: null,
                mcp: null,
                managedCommand: null,
                conversationMessage: null,
              },
            ],
          },
          ...(withLaterProse
            ? [textBlock("text-after-explicit-resume", 14_000, "Finished.")]
            : []),
        ],
      };

      const events = [
        ...(includeStart
          ? [
              terminalEvent({
                type: "turn.started" as const,
                turnId,
                timestamp: 10_000,
                message: null,
                severity: "info" as const,
                metadata: null,
              }),
            ]
          : []),
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId,
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ];

      const { result } = renderRenderedMessages({
        messages: [assistant],
        events,
      });

      const row = result.current.find(
        (message) => message.role === "assistant",
      );
      expect(row?.elapsedStartedAt ?? row?.createdAt).toBe(10_000);
      expect(row?.showCompletionFooter).toBe(showFooter);
      expect(row?.turnHasOnlyAutonomousResumeSegments).toBe(
        turnHasOnlyAutonomousResumeSegments,
      );
      if (showFooter) {
        expect(row?.completedAt).toBe(15_000);
      }
    },
  );

  it("keeps an adopted start without a terminal event footerless", () => {
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    // A fatal connection close clears the active turn while the provider may
    // still be running: turn.started exists, its terminal event does not. A
    // start alone must not fabricate a "No reply · 0s" ending.
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 13_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      createdAt: 10_000,
      showCompletionFooter: false,
      completedAt: 12_000,
    });
    // The live timer still seeds from the provider start.
    expect(row?.elapsedStartedAt).toBe(13_000);
  });

  it("keeps lifecycle timing after the adopted resume produces output", () => {
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
        textBlock("block-1", 14_000, "Resumed answer"),
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 13_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    // The first response block must not switch the turn back to the
    // pre-resume persisted start - the elapsed interval stays the provider
    // window.
    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      createdAt: 10_000,
      elapsedStartedAt: 13_000,
      turnHasOnlyAutonomousResumeSegments: false,
      showCompletionFooter: true,
      completedAt: 15_000,
    });
  });

  it("measures a steered continuation from the resumed attempt's start", () => {
    const steeredUser = userMessageAt("m2", 12_500);
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
        steerBlock("steer-1", "m2", 12_500),
      ],
    };

    // Safe-point steering continuations reuse the turnId, so the turn can
    // carry a pre-steer turn.started. The resumed attempt is the LATEST
    // window; collapsing starts to their minimum would stretch the silent
    // resume's elapsed across both attempts.
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant, steeredUser],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 8_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        terminalEvent({
          type: "turn.started",
          timestamp: 13_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      elapsedStartedAt: 13_000,
      showCompletionFooter: true,
      completedAt: 15_000,
    });
  });

  it("scopes pause accounting to the resumed attempt's window", () => {
    const approvalEvent = (
      type: "approval.requested" | "approval.resolved",
      approvalId: string,
      timestamp: number,
    ): ChatEvent => ({
      eventId: `event:${type}:${approvalId}:${timestamp}`,
      type,
      timestamp,
      clientActionId: null,
      actor: null,
      message: null,
      turnId: "turn-resume",
      messageId: "m1",
      queueItemId: null,
      approvalId,
      blockId: null,
      severity: "info",
      metadata: null,
    });
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    // Attempt 1 pauses 8.5s → 9s; the resumed attempt (13s → 15s) pauses
    // 13.5s → 14s. Only the in-window wait may subtract from the resumed
    // attempt's duration.
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 8_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        approvalEvent("approval.requested", "appr-1", 8_500),
        approvalEvent("approval.resolved", "appr-1", 9_000),
        terminalEvent({
          type: "turn.started",
          timestamp: 13_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        approvalEvent("approval.requested", "appr-2", 13_500),
        approvalEvent("approval.resolved", "appr-2", 14_000),
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      elapsedStartedAt: 13_000,
      completedAt: 15_000,
    });
    expect(row?.pausedDurationMs).toBe(500);
  });

  it("ignores a completed attempt window that predates the resume divider", () => {
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    // The reused turnId completed an attempt BEFORE the notification was
    // persisted, and the provider never started again. That window predates
    // the divider it would prove adopted - the row must stay a footerless
    // notification instead of rendering "No reply" with the
    // stale window's timing.
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 8_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        terminalEvent({
          type: "turn.completed",
          timestamp: 9_000,
          turnId: "turn-resume",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      createdAt: 10_000,
      showCompletionFooter: false,
      completedAt: 12_000,
    });
    expect(row?.elapsedStartedAt).toBeUndefined();
  });

  it("adopts a window whose start ties the resume divider timestamp", () => {
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    // The host stamps the divider before launching the adopting provider
    // turn, so a same-millisecond `turn.started` is the resumed attempt, not
    // pre-resume history.
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 12_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      createdAt: 10_000,
      elapsedStartedAt: 12_000,
      showCompletionFooter: true,
      completedAt: 15_000,
    });
  });

  it("does not seed the live timer from a pre-resume start without a terminal", () => {
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    // A stale open window from before the notification (a connection close
    // never delivered the terminal event) must not adopt the live timer -
    // unlike a start AFTER the divider, which legitimately seeds it.
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 8_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      createdAt: 10_000,
      showCompletionFooter: false,
      completedAt: 12_000,
    });
    expect(row?.elapsedStartedAt).toBeUndefined();
  });

  it("keeps an autonomous-resume notification terminal but footerless when only an end event exists", () => {
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.interrupted",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "The background continuation ended before producing output.",
          severity: "info",
          metadata: {
            reason:
              "The background continuation ended before producing output.",
            code: "AUTONOMOUS_RESUME_LOST",
            recoverable: true,
          },
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      createdAt: 10_000,
      showCompletionFooter: false,
      completedAt: 12_000,
    });
    expect(row?.elapsedStartedAt).toBeUndefined();
  });

  describe("owed autonomous resume", () => {
    function notificationOnlyAssistant() {
      return {
        ...assistantMessage("turn-resume", 10_000),
        timestamp: 12_000,
        blocks: [
          {
            type: "autonomous_resume" as const,
            blockId: "resume-1",
            deliveryPlacement: null,
            status: "completed" as const,
            timestamp: 12_000,
            triggers: [],
          },
        ],
      };
    }

    it("marks a tail notification-only row as owed while the chat is working", () => {
      const { result } = renderRenderedMessages({
        messages: [userMessage("m1"), notificationOnlyAssistant()],
        chatWorking: true,
      });

      expect(result.current.at(-1)).toMatchObject({
        role: "assistant",
        turnHasOnlyAutonomousResumeSegments: true,
        showCompletionFooter: false,
        autonomousResumeOwed: true,
      });
    });

    it("leaves the row unmarked when the chat is idle or the input is absent", () => {
      const idle = renderRenderedMessages({
        messages: [userMessage("m1"), notificationOnlyAssistant()],
        chatWorking: false,
      });
      const absent = renderRenderedMessages({
        messages: [userMessage("m1"), notificationOnlyAssistant()],
      });

      expect(idle.result.current.at(-1)?.autonomousResumeOwed).toBeUndefined();
      expect(
        absent.result.current.at(-1)?.autonomousResumeOwed,
      ).toBeUndefined();
    });

    it("never marks a row that something follows", () => {
      const { result } = renderRenderedMessages({
        messages: [
          userMessage("m1"),
          notificationOnlyAssistant(),
          userMessageAt("m2", 20_000),
        ],
        chatWorking: true,
      });

      for (const row of result.current) {
        expect(row.autonomousResumeOwed).toBeUndefined();
      }
    });

    it("never marks a resume row whose provider turn completed", () => {
      const { result } = renderRenderedMessages({
        messages: [userMessage("m1"), notificationOnlyAssistant()],
        events: [
          terminalEvent({
            type: "turn.started",
            timestamp: 12_000,
            turnId: "turn-resume",
            message: null,
            severity: "info",
            metadata: null,
          }),
          terminalEvent({
            type: "turn.completed",
            timestamp: 15_000,
            turnId: "turn-resume",
            message: "Turn completed.",
            severity: "info",
            metadata: null,
          }),
        ],
        chatWorking: true,
      });

      const row = result.current.at(-1);
      expect(row?.showCompletionFooter).toBe(true);
      expect(row?.autonomousResumeOwed).toBeUndefined();
    });
  });

  it("retains a stopped boundary on an autonomous-resume notification without a start event", () => {
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 12_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      createdAt: 10_000,
      turnHasOnlyAutonomousResumeSegments: true,
      completedAt: 15_000,
      stopped: {
        stoppedAt: 15_000,
        reason: "Stop requested by owner.",
        turnHadOutput: false,
      },
    });
  });

  it("checks every assistant slice before classifying an autonomous resume as silent", () => {
    const steeredUser = userMessageAt("m2", 12_000);
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 14_000,
      blocks: [
        textBlock("block-1", 11_000, "Earlier response"),
        steerBlock("steer-1", steeredUser.messageId, 12_000),
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 14_000,
          triggers: [],
        },
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant, steeredUser],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 10_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const assistantRows = result.current.filter(
      (message) => message.role === "assistant",
    );
    const completedRow = assistantRows.find(
      (message) => message.completedAt !== null,
    );
    expect(completedRow?.segments.map((segment) => segment.kind)).toEqual([
      "autonomous_resume",
    ]);
    expect(completedRow?.turnHasOnlyAutonomousResumeSegments).toBe(false);
  });

  it("uses lifecycle timing for a silent autonomous resume that contains a steer", () => {
    const steeredUser = userMessageAt("m2", 14_000);
    const assistant = {
      ...assistantMessage("turn-resume", 10_000),
      timestamp: 14_000,
      blocks: [
        {
          type: "autonomous_resume" as const,
          blockId: "resume-1",
          deliveryPlacement: null,
          status: "completed" as const,
          timestamp: 12_000,
          triggers: [],
        },
        steerBlock("steer-1", steeredUser.messageId, 14_000),
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant, steeredUser],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 13_000,
          turnId: "turn-resume",
          message: null,
          severity: "info",
          metadata: null,
        }),
        terminalEvent({
          type: "turn.completed",
          timestamp: 15_000,
          turnId: "turn-resume",
          message: "Turn completed.",
          severity: "info",
          metadata: null,
        }),
      ],
    });

    const completedRow = result.current.find(
      (message) => message.role === "assistant" && message.completedAt !== null,
    );
    expect(completedRow).toMatchObject({
      createdAt: 10_000,
      elapsedStartedAt: 13_000,
      turnHasOnlyAutonomousResumeSegments: true,
      showCompletionFooter: true,
      completedAt: 15_000,
    });
  });

  it("does not produce a stopped marker for a steer-restart turn.interrupted event", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 15_000,
      blocks: [textBlock("block-1", 15_000, "Partial answer")],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.interrupted",
          timestamp: 15_000,
          turnId: "turn-1",
          message: "Restarted by a same-turn steer.",
          severity: "info",
          metadata: {
            reason: "Restarted by a same-turn steer.",
            code: "STEER_RESTART",
          },
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.completedAt).toBe(15_000);
    expect(row?.stopped).toBeNull();
  });

  it("does not produce a stopped marker for an autonomous-resume-lost turn.interrupted event", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 15_000,
      blocks: [textBlock("block-1", 15_000, "Partial answer")],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.interrupted",
          timestamp: 15_000,
          turnId: "turn-1",
          message: "The background continuation ended before producing output.",
          severity: "info",
          metadata: {
            reason:
              "The background continuation ended before producing output.",
            code: "AUTONOMOUS_RESUME_LOST",
            recoverable: true,
          },
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.completedAt).toBe(15_000);
    expect(row?.stopped).toBeNull();
  });

  it("stamps the stopped marker even when the turn's last segment is an error", () => {
    // A turn can carry an in-flight failure (e.g. a tool error) and still end
    // via a user Stop rather than the error itself terminating the turn - the
    // host resolves to `turn.stopped` whenever a stop was requested, even from
    // its catch-block path. The derivation must not let error content suppress
    // the marker; the error-vs-stopped precedence is a UI-layer decision
    // (`shouldShowElapsedFooter`), not a derivation-layer one.
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 15_000,
      blocks: [
        textBlock("block-1", 14_000, "Working on it"),
        errorBlock("block-2", 15_000),
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 15_000,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.segments.at(-1)?.kind).toBe("error");
    expect(row?.stopped).toMatchObject({
      stoppedAt: 15_000,
      reason: "Stop requested by owner.",
      turnHadOutput: true,
    });
    expect(
      collectAssistantReplyText(row?.stopped?.turnReplySegments ?? []),
    ).toBe("Working on it");
  });

  it("keeps a connector warning separate from a stop before the first word", () => {
    const { result } = renderRenderedMessages({
      messages: [
        userMessage("m1"),
        {
          ...assistantMessage("turn-1", 10_000),
          timestamp: 11_000,
          blocks: [],
        },
      ],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 10_000,
          turnId: "turn-1",
          message: null,
          severity: "info",
          metadata: {
            connectorOmissions: [{ reason: "name", keys: ["traycer_a2a"] }],
          },
        }),
        terminalEvent({
          type: "turn.stopped",
          timestamp: 11_000,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });
    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.segments).toMatchObject([
      { kind: "provider_notice", connectorMark: { name: "traycer_a2a" } },
    ]);
    expect(row?.stopped).toMatchObject({
      turnHadOutput: false,
      turnReplySegments: [],
    });
    expect(collectAssistantReplyText(row?.segments ?? [])).toBe("");
  });

  it("renders an empty completed turn with the stopped marker (stopped before responding)", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 11_000,
      blocks: [],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 11_000,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row?.segments ?? []).toHaveLength(0);
    expect(row?.completedAt).toBe(11_000);
    expect(row?.stopped).toMatchObject({
      stoppedAt: 11_000,
      reason: "Stop requested by owner.",
      turnHadOutput: false,
    });
    expect(
      collectAssistantReplyText(row?.stopped?.turnReplySegments ?? []),
    ).toBe("");
  });

  it("synthesizes a stopped boundary when no assistant record ever materialized", () => {
    const { result } = renderRenderedMessages({
      messages: [userMessage("m1")],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 11_000,
          turnId: "turn-pre-setup",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const row = result.current.find((message) => message.role === "assistant");
    expect(row).toMatchObject({
      id: "assistant:turn-pre-setup",
      segments: [],
      createdAt: 11_000,
      completedAt: 11_000,
      persistentMessageId: null,
      runState: null,
      stopped: {
        stoppedAt: 11_000,
        reason: "Stop requested by owner.",
        turnHadOutput: false,
        turnReplySegments: [],
      },
    });
  });

  it("does not resurrect an event-only stopped turn whose user message was removed", () => {
    const { result } = renderRenderedMessages({
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 11_000,
          turnId: "turn-removed",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    expect(result.current).toHaveLength(0);
  });

  it("keeps an event-only stopped boundary behind the active-turn snapshot gate", () => {
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-pre-setup",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: "m1",
      startedAt: 10_000,
      updatedAt: 11_000,
      reasoningEffort: null,
      serviceTier: null,
    };
    const baseInput = renderedMessagesInput({
      messages: [userMessage("m1")],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 11_000,
          turnId: "turn-pre-setup",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
      activeTurn,
      runStatus: "stopping",
    });

    const driver = renderRenderedMessages(baseInput);

    const stopping = driver.result.current.find(
      (message) => message.role === "assistant",
    );
    expect(stopping?.runState).toBe("stopping");
    expect(stopping?.stopped).toBeNull();

    driver.patch({
      activeTurn: null,
      runStatus: "idle",
    });

    const settled = driver.result.current.find(
      (message) => message.role === "assistant",
    );
    expect(settled?.runState).toBeNull();
    expect(settled?.stopped).toMatchObject({
      stoppedAt: 11_000,
      turnHadOutput: false,
    });
  });

  it("scopes the stopped marker to its own turnId, not a sibling turn", () => {
    const stoppedAssistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 12_000,
      blocks: [textBlock("block-1", 12_000, "Partial")],
    };
    const completedAssistant = {
      ...assistantMessage("turn-2", 20_000),
      timestamp: 22_000,
      blocks: [textBlock("block-2", 22_000, "Done")],
    };

    const { result } = renderRenderedMessages({
      messages: [
        userMessage("m1"),
        stoppedAssistant,
        userMessageAt("m2", 15_000),
        completedAssistant,
      ],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 12_000,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const assistantRows = result.current.filter(
      (message) => message.role === "assistant",
    );
    const stoppedRow = assistantRows.find(
      (row) => row.id === "assistant:turn-1",
    );
    const completedRow = assistantRows.find(
      (row) => row.id === "assistant:turn-2",
    );
    expect(stoppedRow?.stopped).not.toBeNull();
    expect(completedRow?.stopped).toBeNull();
  });

  it("places the stopped marker at the turn boundary after a trailing steer, not on the row above it", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 13_000,
      blocks: [
        textBlock("block-1", 11_000, "Working on it"),
        steerBlock("block-2", "steer-msg-1", 13_000),
      ],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 13_000,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const rows = result.current;
    const assistantRows = rows.filter((row) => row.role === "assistant");
    expect(assistantRows).toHaveLength(2);
    // The chunk holding the actual text must NOT carry the marker - it isn't
    // the turn's true end, the steer bubble comes after it.
    const textRow = assistantRows.find((row) =>
      row.segments.some((segment) => segment.kind === "text"),
    );
    expect(textRow?.stopped).toBeNull();
    expect(textRow?.completedAt).toBeNull();
    // A trailing empty chunk, synthesized after the steer bubble, carries it.
    const trailingRow = assistantRows.find((row) => row !== textRow);
    expect(trailingRow?.segments ?? []).toHaveLength(0);
    expect(trailingRow?.completedAt).toBe(13_000);
    // createdAt anchors to the turn's true startedAt (not an ordering-only
    // bumped timestamp), so completedAt - createdAt measures the whole turn.
    expect(trailingRow?.createdAt).toBe(10_000);
    expect(trailingRow?.stopped).toMatchObject({
      stoppedAt: 13_000,
      reason: "Stop requested by owner.",
      // The turn DID produce output (the text chunk above the steer) even
      // though this specific boundary row's own segments are empty.
      turnHadOutput: true,
      // The turn's copyable reply text, aggregated from the text chunk
      // above the steer even though this boundary row's own segments are
      // empty - the copy control needs somewhere to source it from.
    });
    expect(
      collectAssistantReplyText(trailingRow?.stopped?.turnReplySegments ?? []),
    ).toBe("Working on it");
    // The trailing row sorts after the nested steer bubble, not before it.
    const steerIndex = rows.findIndex(
      (row) => row.id === "steer:queue:block-2",
    );
    const trailingIndex = rows.findIndex((row) => row.id === trailingRow?.id);
    expect(steerIndex).toBeGreaterThanOrEqual(0);
    expect(trailingIndex).toBeGreaterThan(steerIndex);
  });

  it("keeps one connector card with the stop note after a steer before any reply", () => {
    const { result } = renderRenderedMessages({
      messages: [
        userMessage("m1"),
        {
          ...assistantMessage("turn-1", 10_000),
          timestamp: 10_500,
          blocks: [steerBlock("block-1", "steer-msg-1", 10_500)],
        },
      ],
      events: [
        terminalEvent({
          type: "turn.started",
          timestamp: 10_000,
          turnId: "turn-1",
          message: null,
          severity: "info",
          metadata: {
            connectorOmissions: [{ reason: "name", keys: ["traycer_a2a"] }],
          },
        }),
        terminalEvent({
          type: "turn.stopped",
          timestamp: 10_500,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });
    const focused = projectActivityTranscript({
      messages: result.current,
      judgingApprovalIds: new Set(),
      exchangePeers: NO_EXCHANGE_PEERS,
    });
    for (const rows of [result.current, focused]) {
      const replies = rows.filter((row) => row.role === "assistant");
      expect(replies).toMatchObject([
        {
          segments: [
            { kind: "provider_notice", connectorMark: { name: "traycer_a2a" } },
          ],
          stopped: { turnHadOutput: false, turnReplySegments: [] },
        },
      ]);
      expect(replies[0].stopped?.earlierReply).toBeFalsy();
      expect(collectAssistantReplyText(replies[0].segments)).toBe("");
    }
  });

  it("still renders a stopped marker when the turn ends immediately after a steer with no further assistant content", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 10_500,
      blocks: [steerBlock("block-1", "steer-msg-1", 10_500)],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 10_500,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    // A steer-only turn needs an assistant row to show why it stopped.
    const assistantRows = result.current.filter(
      (row) => row.role === "assistant",
    );
    expect(assistantRows).toHaveLength(1);
    const trailingRow = assistantRows[0];
    expect(trailingRow.segments).toHaveLength(0);
    expect(trailingRow.completedAt).toBe(10_500);
    // createdAt anchors to startedAt here too - there's no earlier chunk.
    expect(trailingRow.createdAt).toBe(10_000);
    expect(trailingRow.stopped).toMatchObject({
      stoppedAt: 10_500,
      reason: "Stop requested by owner.",
      turnHadOutput: false,
    });
    expect(
      collectAssistantReplyText(trailingRow.stopped?.turnReplySegments ?? []),
    ).toBe("");
  });

  it("preserves the real send instant on an orphaned steer row's sentAt while re-anchoring createdAt to the turn start", () => {
    // No persisted user message for "steer-msg-1" - renderSteerBlockUserMessage
    // falls through to the orphaned (renderSteeredUserMessage) branch.
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 100_500,
      blocks: [steerBlock("block-1", "steer-msg-1", 100_000)],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant],
    });

    const steerRow = result.current.find(
      (row) => row.id === "steer:queue:block-1",
    );
    // A turn that started at 10_000 carries a steer actually sent at 100_000 -
    // the gap is deliberately large so the two values can never be confused.
    expect(steerRow?.sentAt).toBe(100_000);
    // createdAt still anchors to the turn start (the sort position), not the
    // real send time - re-deriving it from sentAt would reorder the row out
    // of its turn.
    expect(steerRow?.createdAt).toBe(10_000);
    expect(steerRow?.sentAt).not.toBe(steerRow?.createdAt);
  });

  it("preserves the real send instant on a persisted-message steer row's sentAt while re-anchoring createdAt to the turn start", () => {
    // A persisted user message for the steer exists - renderSteerBlockUserMessage
    // takes the renderUserMessage branch instead of the orphaned one above.
    const steeredUser = userMessageAt("m2", 100_000);
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 100_500,
      blocks: [steerBlock("block-1", steeredUser.messageId, 100_000)],
    };

    const { result } = renderRenderedMessages({
      messages: [userMessage("m1"), assistant, steeredUser],
    });

    const steerRow = result.current.find(
      (row) => row.id === steeredUser.messageId,
    );
    // Same large, unmistakable gap between the turn's start and the steer's
    // real send time as the orphaned-branch case above.
    expect(steerRow?.sentAt).toBe(100_000);
    expect(steerRow?.createdAt).toBe(10_000);
    expect(steerRow?.sentAt).not.toBe(steerRow?.createdAt);
  });

  it("shows the stopped marker only once the turn.stopped event actually lands, across a rerender", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 15_000,
      blocks: [textBlock("block-1", 15_000, "Partial answer")],
    };
    const baseInput = renderedMessagesInput({
      messages: [userMessage("m1"), assistant],
    });

    const driver = renderRenderedMessages(baseInput);

    const before = driver.result.current.find(
      (row) => row.role === "assistant",
    );
    expect(before?.completedAt).toBe(15_000);
    expect(before?.stopped).toBeNull();

    driver.patch({
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 15_000,
          turnId: "turn-1",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const after = driver.result.current.find((row) => row.role === "assistant");
    expect(after?.stopped).toMatchObject({
      stoppedAt: 15_000,
      reason: "Stop requested by owner.",
      turnHadOutput: true,
    });
    expect(
      collectAssistantReplyText(after?.stopped?.turnReplySegments ?? []),
    ).toBe("Partial answer");
  });

  it("suppresses the stopped marker while the turn is still active, even once its event has landed, then shows it once the snapshot catches up", () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 15_000,
      blocks: [textBlock("block-1", 15_000, "Partial answer")],
    };
    const activeTurn: ChatActiveTurn = {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: "m1",
      startedAt: 10_000,
      updatedAt: 15_000,
      reasoningEffort: null,
      serviceTier: null,
    };
    const stoppedEvent = terminalEvent({
      type: "turn.stopped",
      timestamp: 15_000,
      turnId: "turn-1",
      message: "Stop requested by owner.",
      severity: "warning",
      metadata: { reason: "Stop requested by owner." },
    });
    const messages = [userMessage("m1"), assistant];

    const driver = renderRenderedMessages({
      messages,
      activeTurn,
      runStatus: "stopping",
    });

    const active = driver.result.current.find(
      (row) => row.role === "assistant",
    );
    expect(active?.completedAt).toBeNull();
    expect(active?.stopped).toBeNull();

    // Race: the event lands in the log before a snapshot clears the active turn.
    driver.set(
      renderedMessagesInput({
        messages,
        events: [stoppedEvent],
        activeTurn,
        runStatus: "stopping",
      }),
    );
    const stillActive = driver.result.current.find(
      (row) => row.role === "assistant",
    );
    expect(stillActive?.completedAt).toBeNull();
    expect(stillActive?.stopped).toBeNull();

    // The snapshot catches up: the turn is no longer active.
    driver.set(
      renderedMessagesInput({
        messages,
        events: [stoppedEvent],
      }),
    );
    const settled = driver.result.current.find(
      (row) => row.role === "assistant",
    );
    expect(settled?.completedAt).toBe(15_000);
    expect(settled?.stopped).toMatchObject({
      stoppedAt: 15_000,
      reason: "Stop requested by owner.",
      turnHadOutput: true,
    });
    expect(
      collectAssistantReplyText(settled?.stopped?.turnReplySegments ?? []),
    ).toBe("Partial answer");
  });

  it("keeps an unrelated turn's row reference stable when a sibling turn's turn.stopped event is appended", () => {
    const untouchedAssistant = {
      ...assistantMessage("turn-1", 2000),
      timestamp: 2000,
      blocks: [textBlock("block-1", 2000, "Untouched")],
    };
    const stoppedAssistant = {
      ...assistantMessage("turn-2", 5000),
      timestamp: 6000,
      blocks: [textBlock("block-2", 6000, "Partial")],
    };
    const baseInput = renderedMessagesInput({
      messages: [
        userMessage("m1"),
        untouchedAssistant,
        userMessageAt("m2", 4000),
        stoppedAssistant,
      ],
    });

    const driver = renderRenderedMessages(baseInput);

    const untouchedBefore = driver.result.current.find(
      (row) => row.id === "assistant:turn-1",
    );

    driver.patch({
      events: [
        terminalEvent({
          type: "turn.stopped",
          timestamp: 6000,
          turnId: "turn-2",
          message: "Stop requested by owner.",
          severity: "warning",
          metadata: { reason: "Stop requested by owner." },
        }),
      ],
    });

    const untouchedAfter = driver.result.current.find(
      (row) => row.id === "assistant:turn-1",
    );
    const stoppedAfter = driver.result.current.find(
      (row) => row.id === "assistant:turn-2",
    );
    expect(untouchedAfter).toBe(untouchedBefore);
    expect(stoppedAfter?.stopped).not.toBeNull();
  });
  it("merges a multi-record turn without mutating the source record's blocks", () => {
    // The accumulator now ALIASES the first record's block array and clones
    // only on the first append. If that clone-on-write is ever lost, merging
    // a sibling record would grow the persisted record's own array in place.
    const first = {
      ...assistantMessage("turn-merge", 2000),
      messageId: "record-1",
      blocks: [plainTextBlock("block-a", 2000, "first half")],
    };
    const second = {
      ...assistantMessage("turn-merge", 2100),
      messageId: "record-2",
      blocks: [plainTextBlock("block-b", 2100, "second half")],
    };
    const firstBlocksRef = first.blocks;

    const { result } = renderRenderedMessages({
      messages: [first, second],
    });

    // Source record untouched...
    expect(first.blocks).toBe(firstBlocksRef);
    expect(first.blocks).toHaveLength(1);
    expect(second.blocks).toHaveLength(1);
    // ...and the rendered turn still carries both records' content, in order.
    expect(
      collectAssistantReplyText(
        result.current.flatMap((row) =>
          row.role === "assistant" ? row.segments : [],
        ),
      ),
    ).toBe("first half\n\nsecond half");
  });
});
describe("assistant turn render cache invalidation", () => {
  it("re-renders a single-record turn whose blocks are replaced at the same blocksVersion", () => {
    // An authoritative snapshot can rebuild a record with the SAME messageId,
    // timestamp and persisted counter (counters restart at 0 on a rebuild).
    // Keying on the counter alone then serves the previous render forever and
    // the transcript stays visibly frozen at the older content.
    const first = assistantMessage("turn-1", 10_000);
    const firstRecord = {
      ...first,
      blocksVersion: 0,
      blocks: [plainTextBlock("b1", 10_000, "original answer")],
    };

    const driver = renderRenderedMessages({
      messages: [userMessage("m1"), firstRecord],
    });

    const textOf = (
      row: { readonly segments: ReadonlyArray<MessageSegment> } | undefined,
    ): string =>
      (row?.segments ?? [])
        .map((segment) => (segment.kind === "text" ? segment.markdown : ""))
        .join("");

    const before = driver.result.current.find(
      (row) => row.role === "assistant",
    );
    expect(textOf(before)).toContain("original answer");

    // Same id, same timestamp, same counter - only the blocks array is new.
    const replaced = {
      ...firstRecord,
      blocks: [plainTextBlock("b1", 10_000, "corrected answer")],
    };
    driver.patch({
      messages: [userMessage("m1"), replaced],
    });

    const after = driver.result.current.find((row) => row.role === "assistant");
    expect(textOf(after)).toContain("corrected answer");
  });
});

describe("useRenderedMessages: a subagent's own conversation nests under its card", () => {
  type AssistantBlock = Extract<
    Message,
    { role: "assistant" }
  >["blocks"][number];

  function subagentBlock(
    blockId: string,
    spawnToolCallId: string | null,
  ): AssistantBlock {
    return {
      type: "subagent",
      agentType: null,
      blockId,
      name: "worker",
      task: "Do the thing.",
      progressUpdates: [],
      result: null,
      status: "completed",
      timestamp: 2001,
      startedAt: 2001,
      spawnToolCallId,
      stopped: false,
      workflowMeta: null,
    };
  }

  function childText(
    blockId: string,
    parentBlockId: string,
    text: string,
  ): AssistantBlock {
    return { ...plainTextBlock(blockId, 2002, text), parentBlockId };
  }

  function childReasoning(
    blockId: string,
    parentBlockId: string,
  ): AssistantBlock {
    return {
      type: "reasoning",
      blockId,
      status: "completed",
      timestamp: 2003,
      content: "thinking it over",
      startedAt: null,
      parentBlockId,
    };
  }

  function childError(blockId: string, parentBlockId: string): AssistantBlock {
    return {
      type: "error",
      blockId,
      status: "completed",
      timestamp: 2004,
      parentBlockId,
      message: "aborted",
      recoverable: false,
      code: null,
      failure: null,
    };
  }

  function toolBlock(
    blockId: string,
    toolName: string,
    parentBlockId: string | null,
    error: string | null,
  ): AssistantBlock {
    return {
      type: "tool_call",
      blockId,
      toolName,
      ...toolCallInputFields(toolName, { description: "run it" }),
      error,
      agentMessageSend: null,
      managedCommand: null,
      sandbox: null,
      agentMessageReceipt: null,
      agentMessageDelivery: null,
      botSendReceipt: null,
      artifact: null,
      mcpApp: null,
      feedbackDraft: null,
      request: null,
      progress: null,
      backgroundOutput: null,
      backgroundTask: false,
      stopped: false,
      status: "completed",
      timestamp: 2005,
      startedAt: 2005,
      endedAt: 2006,
      imageResults: [],
      ...(parentBlockId === null ? {} : { parentBlockId }),
    };
  }

  function edit(
    blockId: string,
    parentBlockId: string,
    beforeHash: string,
    afterHash: string,
  ): AssistantBlock {
    return editAtPath(blockId, parentBlockId, "/repo/src/a.ts", [
      beforeHash,
      afterHash,
    ]);
  }

  function childSubagent(
    blockId: string,
    parentBlockId: string,
  ): AssistantBlock {
    return { ...subagentBlock(blockId, null), parentBlockId };
  }

  function editAtPath(
    blockId: string,
    parentBlockId: string,
    filePath: string,
    [beforeHash, afterHash]: readonly [string, string],
  ): AssistantBlock {
    return {
      type: "file_change",
      blockId,
      filePath,
      operation: "edit",
      diffSource: "snapshot",
      beforeHash: beforeHash.repeat(64),
      afterHash: afterHash.repeat(64),
      additions: 1,
      deletions: 1,
      reason: "snapshot",
      request: null,
      status: "completed",
      timestamp: 2007,
      parentBlockId,
    };
  }

  function segmentsFor(blocks: ReadonlyArray<AssistantBlock>) {
    const assistant: Message = {
      ...assistantMessage("turn-1", 2000),
      blocks: [...blocks],
    };
    return renderRenderedMessages({ messages: [assistant] }).result.current;
  }

  function onlyCard(segments: ReadonlyArray<MessageSegment>): SubagentSegment {
    const card = segments.find((segment) => segment.kind === "subagent");
    if (card === undefined) {
      throw new Error("expected a subagent card");
    }
    return card;
  }

  it("nests a Claude live record's text, reasoning and tool children in block order", () => {
    const rows = segmentsFor([
      subagentBlock("task-1", null),
      childText("t1", "task-1", "first words"),
      childReasoning("r1", "task-1"),
      toolBlock("tool-1", "Read", "task-1", null),
    ]);
    const segments = rows[0]?.segments ?? [];
    const card = onlyCard(segments);
    expect(card.children.map((child) => child.id)).toEqual([
      "t1",
      "r1",
      "tool-1",
    ]);
    expect(card.children.map((child) => child.kind)).toEqual([
      "text",
      "reasoning",
      "tool",
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual(["subagent"]);
  });

  it("nests a Codex import's parented text and reasoning under the thread-id card", () => {
    const rows = segmentsFor([
      subagentBlock("thread-abc", null),
      childReasoning("r1", "thread-abc"),
      childText("t1", "thread-abc", "codex answer"),
    ]);
    const segments = rows[0]?.segments ?? [];
    expect(onlyCard(segments).children.map((child) => child.kind)).toEqual([
      "reasoning",
      "text",
    ]);
    expect(
      segments.some((s) => s.kind === "text" || s.kind === "reasoning"),
    ).toBe(false);
  });

  it("nests an OpenCode import's parented text and error under the card", () => {
    const rows = segmentsFor([
      subagentBlock("child-session", null),
      childText("t1", "child-session", "partial work"),
      childError("e1", "child-session"),
    ]);
    const segments = rows[0]?.segments ?? [];
    expect(onlyCard(segments).children.map((child) => child.kind)).toEqual([
      "text",
      "error",
    ]);
    expect(segments.some((s) => s.kind === "text" || s.kind === "error")).toBe(
      false,
    );
  });

  it("re-casts a Skill tool that owns children as a subagent card with the tool's id", () => {
    const rows = segmentsFor([
      toolBlock("toolu_skill", "Skill", null, null),
      childText("t1", "toolu_skill", "skill prose"),
      toolBlock("tool-1", "Read", "toolu_skill", null),
    ]);
    const segments = rows[0]?.segments ?? [];
    expect(segments.map((segment) => segment.kind)).toEqual(["subagent"]);
    const card = onlyCard(segments);
    expect(card.id).toBe("toolu_skill");
    expect(card.name).toBe("Skill");
    expect(card.children.map((child) => child.id)).toEqual(["t1", "tool-1"]);
  });

  it("appends a failed Skill tool's error as the card's trailing error child", () => {
    const rows = segmentsFor([
      toolBlock("toolu_skill", "Skill", null, "boom"),
      childText("t1", "toolu_skill", "skill prose"),
    ]);
    const card = onlyCard(rows[0]?.segments ?? []);
    const last = card.children.at(-1);
    expect(last?.kind).toBe("error");
    expect(last?.id).toBe("toolu_skill:error");
    if (last?.kind === "error") expect(last.message).toBe("boom");
  });

  it("serves the nested shape when only a text block's parentBlockId changes", () => {
    const build = (textParent: string | null): Message => ({
      ...assistantMessage("turn-1", 2000),
      blocks: [
        subagentBlock("task-1", null),
        textParent === null
          ? plainTextBlock("t1", 2002, "same words")
          : childText("t1", textParent, "same words"),
      ],
    });
    const driver = renderRenderedMessages({ messages: [build(null)] });
    expect(
      (driver.result.current[0]?.segments ?? []).map((s) => s.kind),
    ).toEqual(["subagent", "text"]);

    driver.patch({ messages: [build("task-1")] });
    const segments = driver.result.current[0]?.segments ?? [];
    expect(segments.map((s) => s.kind)).toEqual(["subagent"]);
    expect(onlyCard(segments).children.map((child) => child.id)).toEqual([
      "t1",
    ]);
  });

  it("still drops the Agent spawn row when the card has text children", () => {
    const rows = segmentsFor([
      toolBlock("toolu_1", "Agent", null, null),
      subagentBlock("agent-1", "toolu_1"),
      childText("t1", "agent-1", "prose"),
    ]);
    const segments = rows[0]?.segments ?? [];
    expect(segments.some((s) => s.kind === "tool" && s.id === "toolu_1")).toBe(
      false,
    );
    expect(onlyCard(segments).children.map((c) => c.id)).toEqual(["t1"]);
  });

  it.each(["direct", "nested"])(
    "includes a %s subagent edit in Changes and keeps its inline card",
    (depth) => {
      const rows = segmentsFor([
        subagentBlock("agent-1", null),
        ...(depth === "nested" ? [childSubagent("child", "agent-1")] : []),
        edit("fc-1", depth === "nested" ? "child" : "agent-1", "a", "b"),
      ]);
      const root = onlyCard(rows[0].segments);
      const author = depth === "nested" ? onlyCard(root.children) : root;
      expect(author.children.map((child) => child.kind)).toEqual([
        "file_change",
      ]);
      const group = (rows[0]?.segments ?? []).find(
        (segment) => segment.kind === "file_change_group",
      );
      if (group === undefined) {
        throw new Error("expected a file change group");
      }
      expect(group.files.map((file) => file.filePath)).toEqual([
        "/repo/src/a.ts",
      ]);
    },
  );

  it("merges a parent edit and a later child edit in event order across the spawn", () => {
    const rows = segmentsFor([
      subagentBlock("agent-1", null),
      childSubagent("child", "agent-1"),
      edit("parent-edit", "agent-1", "a", "b"),
      edit("child-edit", "child", "b", "c"),
    ]);
    const group = rows[0].segments.find(
      (segment) => segment.kind === "file_change_group",
    );
    expect(group?.files).toMatchObject([
      {
        filePath: "/repo/src/a.ts",
        beforeHash: "a".repeat(64),
        afterHash: "c".repeat(64),
      },
    ]);
  });

  it("still merges two same-path file changes inside a card into one row", () => {
    const rows = segmentsFor([
      subagentBlock("agent-1", null),
      edit("fc-1", "agent-1", "a", "b"),
      edit("fc-2", "agent-1", "b", "c"),
    ]);
    const card = onlyCard(rows[0]?.segments ?? []);
    const files = card.children.filter((child) => child.kind === "file_change");
    expect(files).toHaveLength(1);
    expect(files[0]?.filePath).toBe("/repo/src/a.ts");
  });

  function childShape(card: SubagentSegment): ReadonlyArray<string> {
    return card.children.map((child) => `${child.kind}:${child.id}`);
  }

  it("keeps a subagent's prose between two same-path edits, so the later edit is not pulled above it", () => {
    const rows = segmentsFor([
      subagentBlock("agent-1", null),
      edit("fc-1", "agent-1", "a", "b"),
      childText("t1", "agent-1", "now the second change"),
      edit("fc-2", "agent-1", "b", "c"),
    ]);
    const card = onlyCard(rows[0]?.segments ?? []);
    expect(childShape(card)).toEqual([
      "file_change:fc-1",
      "text:t1",
      "file_change:fc-2",
    ]);
    const files = card.children.filter((child) => child.kind === "file_change");
    expect(files.map((file) => file.filePath)).toEqual([
      "/repo/src/a.ts",
      "/repo/src/a.ts",
    ]);
  });

  const boundaries: ReadonlyArray<{
    name: string;
    kind: string;
    build: (blockId: string, parentBlockId: string) => AssistantBlock;
  }> = [
    { name: "a reasoning child", kind: "reasoning", build: childReasoning },
    { name: "an error child", kind: "error", build: childError },
    { name: "a nested subagent card", kind: "subagent", build: childSubagent },
  ];

  it.each(boundaries)(
    "treats $name as a boundary that two same-path edits do not merge across",
    ({ kind, build }) => {
      const rows = segmentsFor([
        subagentBlock("agent-1", null),
        edit("fc-1", "agent-1", "a", "b"),
        build("boundary-1", "agent-1"),
        edit("fc-2", "agent-1", "b", "c"),
      ]);
      const card = onlyCard(rows[0]?.segments ?? []);
      expect(childShape(card)).toEqual([
        "file_change:fc-1",
        `${kind}:boundary-1`,
        "file_change:fc-2",
      ]);
    },
  );

  it("does not treat a tool row as a boundary: same-path edits around it merge where the first edit was", () => {
    const rows = segmentsFor([
      subagentBlock("agent-1", null),
      edit("fc-1", "agent-1", "a", "b"),
      toolBlock("tool-1", "Read", "agent-1", null),
      edit("fc-2", "agent-1", "b", "c"),
    ]);
    const card = onlyCard(rows[0]?.segments ?? []);
    expect(childShape(card)).toEqual(["file_change:fc-1+fc-2", "tool:tool-1"]);
    const merged = card.children.at(0);
    if (merged?.kind !== "file_change") {
      throw new Error("expected the merged file row first");
    }
    expect(merged.filePath).toBe("/repo/src/a.ts");
    expect(merged.beforeHash).toBe("a".repeat(64));
    expect(merged.afterHash).toBe("c".repeat(64));
  });

  it("lists a path once in the completed turn's Changes group even when the card keeps its edits in separate runs", () => {
    const rows = segmentsFor([
      subagentBlock("agent-1", null),
      edit("fc-1", "agent-1", "a", "b"),
      childText("t1", "agent-1", "now the second change"),
      edit("fc-2", "agent-1", "b", "c"),
    ]);
    const group = (rows[0]?.segments ?? []).find(
      (segment) => segment.kind === "file_change_group",
    );
    if (group === undefined) {
      throw new Error("expected a file change group");
    }
    expect(group.files.map((file) => file.filePath)).toEqual([
      "/repo/src/a.ts",
    ]);
  });

  it("keeps different files' runs apart and still merges same-path edits inside the second run", () => {
    const rows = segmentsFor([
      subagentBlock("agent-1", null),
      edit("fc-1", "agent-1", "a", "b"),
      childText("t1", "agent-1", "on to the next file"),
      editAtPath("fc-2", "agent-1", "/repo/src/b.ts", ["a", "b"]),
      editAtPath("fc-3", "agent-1", "/repo/src/b.ts", ["b", "c"]),
    ]);
    const card = onlyCard(rows[0]?.segments ?? []);
    expect(childShape(card)).toEqual([
      "file_change:fc-1",
      "text:t1",
      "file_change:fc-2+fc-3",
    ]);
    const files = card.children.filter((child) => child.kind === "file_change");
    expect(files.map((file) => file.filePath)).toEqual([
      "/repo/src/a.ts",
      "/repo/src/b.ts",
    ]);
  });

  it("resolves a parented text child's block id to its row for jump-to-block", () => {
    const rows = segmentsFor([
      subagentBlock("agent-1", null),
      childText("t1", "agent-1", "prose"),
    ]);
    expect(messageIdForBlock(rows, "t1")).toBe(rows[0]?.id);
    expect(messageIdForBlock(rows, "t1")).not.toBeNull();
  });

  function steerBlock(blockId: string, timestamp: number): AssistantBlock {
    return {
      blockId,
      status: "completed",
      timestamp,
      parentBlockId: null,
      type: "steer",
      queueItemId: `queue:${blockId}`,
      messageId: `steered:${blockId}`,
      content: CONTENT,
      mode: "safe_point",
      sender: null,
    };
  }

  it("shows a turn's artifact checkpoint once after a steer", () => {
    const checkpoint = checkpointManifest("turn-1", "/repo/guide.md");
    const manifest: TurnCheckpointManifest = {
      ...checkpoint,
      entries: [
        {
          ...checkpoint.entries[0],
          artifact: { artifactId: "guide", kind: "spec", title: "Guide" },
        },
      ],
    };
    const { result } = renderRenderedMessages({
      messages: [
        {
          ...assistantMessage("turn-1", 2000),
          blocks: [
            plainTextBlock("first", 2001, "Before"),
            steerBlock("steer", 2002),
            plainTextBlock("final", 2003, "After"),
          ],
        },
      ],
      events: [checkpointEvent(manifest)],
    });
    const groups = result.current.flatMap((row) =>
      row.segments.filter((segment) => segment.kind === "file_change_group"),
    );
    expect(groups).toMatchObject([
      {
        artifacts: [{ kind: "single", item: { artifactId: "guide" } }],
        checkpointManifest: { checkpointId: "turn-1" },
      },
    ]);
  });

  it("homes a parented child into the first slice's card and hides the slice it emptied, renumbering nothing", () => {
    const build = (childParent: string | null): Message => ({
      ...assistantMessage("turn-steer", 2000),
      blocks: [
        subagentBlock("task-1", null),
        steerBlock("S1", 2010),
        childParent === null
          ? plainTextBlock("child", 2011, "child prose")
          : childText("child", childParent, "child prose"),
        steerBlock("S2", 2020),
        plainTextBlock("final", 2021, "final answer"),
      ],
    });
    const withParent = renderRenderedMessages({ messages: [build("task-1")] })
      .result.current;
    const without = renderRenderedMessages({ messages: [build(null)] }).result
      .current;

    // (a) the same rows under the same ids, less the one slice homing emptied:
    // the plan is not renumbered, the emptied slice hides like a slice of
    // hidden retries.
    const withoutAssistants = without.filter((row) => row.role === "assistant");
    expect(withoutAssistants).toHaveLength(3);
    const emptiedId = withoutAssistants[1]?.id;
    expect(withParent.map((row) => row.id)).toEqual(
      without.map((row) => row.id).filter((id) => id !== emptiedId),
    );
    expect(withParent.map((row) => row.role)).toEqual(
      without.filter((row) => row.id !== emptiedId).map((row) => row.role),
    );

    const assistants = withParent.filter((row) => row.role === "assistant");
    expect(assistants).toHaveLength(2);
    // (b) the child prose is inside the FIRST assistant row's card only.
    const card = onlyCard(assistants[0]?.segments ?? []);
    expect(card.children.map((child) => child.id)).toEqual(["child"]);
    for (const row of withParent) {
      expect(
        row.segments.some(
          (segment) => segment.kind === "text" && segment.id === "child",
        ),
      ).toBe(false);
    }
    // (c) no bare row between the two steers: they are adjacent.
    const steerIndices = withParent.flatMap((row, index) =>
      row.role === "assistant" ? [] : [index],
    );
    expect(steerIndices).toHaveLength(2);
    expect(steerIndices[1]).toBe((steerIndices[0] ?? -2) + 1);
    // (d) the unparented final answer stays top-level in the last row.
    const last = assistants.at(-1);
    expect(last?.id).toBe(withoutAssistants[2]?.id);
    expect(
      (last?.segments ?? []).some(
        (segment) =>
          segment.kind === "text" && segment.markdown === "final answer",
      ),
    ).toBe(true);
  });
});

describe("useRenderedMessages: the working row is built from the pending turn", () => {
  const SENT_AT = 5000;
  const pendingTurn: PendingTurn = {
    messageId: "m-sent",
    sentAt: SENT_AT,
    settings: SETTINGS,
  };
  const sentMessage = withdrawnPendingMessage("action-sent", "m-sent", SENT_AT);

  function workingRow(
    rows: ReadonlyArray<ChatMessage>,
  ): ChatMessage | undefined {
    return rows.find((row) => row.role === "assistant");
  }

  it("draws the message and a fully populated working row on the first frame of a send into an idle chat", () => {
    const { result } = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn,
      runStatus: "idle",
      activeTurn: null,
    });

    expect(result.current.map((row) => row.role)).toEqual([
      "user",
      "assistant",
    ]);
    const working = workingRow(result.current);
    expect(working?.runState).toBe("running");
    expect(working?.elapsedStartedAt).toBe(SENT_AT);
    expect(working?.assistantMeta?.provider).toBe(SETTINGS.harnessId);
    expect(working?.createdAt).toBeGreaterThan(SENT_AT);
  });

  it("transcriptShowsWorkingRow reads true with the trailing working row and false without it", () => {
    const withRow = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn,
      runStatus: "idle",
      activeTurn: null,
    });
    expect(workingRow(withRow.result.current)).toBeDefined();
    expect(transcriptShowsWorkingRow(withRow.result.current)).toBe(true);

    const withoutRow = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn: null,
      runStatus: "idle",
      activeTurn: null,
    });
    expect(workingRow(withoutRow.result.current)).toBeUndefined();
    expect(transcriptShowsWorkingRow(withoutRow.result.current)).toBe(false);
  });

  it("shows no working row for the same pending message once there is no pendingTurn and the chat is idle", () => {
    const { result } = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn: null,
      runStatus: "idle",
      activeTurn: null,
    });

    expect(workingRow(result.current)).toBeUndefined();
  });

  it("keeps the timer origin and provider when the host's activeTurn arrives naming the send", () => {
    const driver = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn,
      runStatus: "idle",
      activeTurn: null,
    });
    const before = workingRow(driver.result.current);

    driver.patch({
      runStatus: "running",
      activeTurn: {
        ...RUNNING_ACTIVE_TURN,
        turnId: "turn-1",
        userMessageId: "m-sent",
        harnessId: SETTINGS.harnessId,
        startedAt: SENT_AT + 40,
      },
    });
    const after = workingRow(driver.result.current);

    expect(after?.elapsedStartedAt).toBe(before?.elapsedStartedAt);
    expect(after?.assistantMeta?.provider).toBe(
      before?.assistantMeta?.provider,
    );
    expect(driver.result.current.map((row) => row.role)).toEqual([
      "user",
      "assistant",
    ]);
  });

  it("switches the icon only when the host really started a different provider", () => {
    const driver = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn,
      runStatus: "idle",
      activeTurn: null,
    });

    driver.patch({
      runStatus: "running",
      activeTurn: {
        ...RUNNING_ACTIVE_TURN,
        userMessageId: "m-sent",
        harnessId: "codex",
        startedAt: SENT_AT + 40,
      },
    });

    expect(workingRow(driver.result.current)?.assistantMeta?.provider).toBe(
      "codex",
    );
  });

  it("orders the working row below its own local message even when the host's start predates the local clock", () => {
    const { result } = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn,
      runStatus: "running",
      activeTurn: {
        ...RUNNING_ACTIVE_TURN,
        userMessageId: "m-sent",
        startedAt: SENT_AT - 3000,
      },
    });

    expect(result.current.map((row) => row.role)).toEqual([
      "user",
      "assistant",
    ]);
  });

  it("times a send that waited in the dock from its drain instant, unchanged when activeTurn arrives", () => {
    const drained: PendingTurn = {
      ...pendingTurn,
      timerOrigin: SENT_AT + 300_000,
    };
    const driver = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn: drained,
      runStatus: "idle",
      activeTurn: null,
    });
    expect(workingRow(driver.result.current)?.elapsedStartedAt).toBe(
      SENT_AT + 300_000,
    );

    driver.patch({
      runStatus: "running",
      activeTurn: {
        ...RUNNING_ACTIVE_TURN,
        userMessageId: "m-sent",
        startedAt: SENT_AT + 300_040,
      },
    });

    expect(workingRow(driver.result.current)?.elapsedStartedAt).toBe(
      SENT_AT + 300_000,
    );
  });

  it("times a turn that is not this send's from the host's start, not from the pending send", () => {
    const { result } = renderRenderedMessages({
      pendingUserMessages: [sentMessage],
      pendingTurn,
      runStatus: "running",
      activeTurn: {
        ...RUNNING_ACTIVE_TURN,
        userMessageId: "someone-elses-message",
        startedAt: 1234,
      },
    });

    expect(workingRow(result.current)?.elapsedStartedAt).toBe(1234);
  });
});

describe("useRenderedMessages: object artifact creation cards", () => {
  type AssistantBlock = Extract<
    Message,
    { role: "assistant" }
  >["blocks"][number];

  function commandBlockAt(blockId: string, timestamp: number): AssistantBlock {
    return {
      type: "command",
      blockId,
      command: "bun test",
      cwd: "/repo",
      exitCode: 0,
      status: "completed",
      timestamp,
      backgroundTask: null,
      stopped: false,
    };
  }

  function artifactBlockAt(
    blockId: string,
    timestamp: number,
    kind: "html" | "canvas" | "spec",
    operation: "create" | "update" | "delete",
  ): AssistantBlock {
    return {
      type: "artifact_operation",
      blockId,
      status: "completed",
      timestamp,
      operation,
      kind,
      artifactId: `${blockId}-artifact`,
      title: blockId,
      beforeHash: null,
      afterHash: null,
    };
  }

  function segmentOrder(blocks: AssistantBlock[]): string[] {
    const { result } = renderRenderedMessages({
      messages: [{ ...assistantMessage("turn-1", 2000), blocks }],
    });
    return (result.current[0]?.segments ?? []).map((segment) => {
      if (segment.kind === "artifact_operation")
        return `card:${segment.artifactKind}`;
      if (segment.kind === "text") return `text:${segment.markdown}`;
      return segment.kind;
    });
  }

  it("places an HTML creation card right after the activity that preceded it, before the closing reply", () => {
    expect(
      segmentOrder([
        plainTextBlock("t1", 2001, "Working"),
        commandBlockAt("c1", 2002),
        plainTextBlock("t2", 2005, "Done"),
        artifactBlockAt("a1", 2003, "html", "create"),
      ]),
    ).toEqual(["text:Working", "command", "card:html", "text:Done"]);
  });

  it("keeps canvas cards in creation order after the same activity", () => {
    expect(
      segmentOrder([
        commandBlockAt("c1", 2001),
        plainTextBlock("t1", 2005, "Done"),
        artifactBlockAt("a1", 2002, "html", "create"),
        artifactBlockAt("a2", 2002, "canvas", "create"),
      ]),
    ).toEqual(["command", "card:html", "card:canvas", "text:Done"]);
  });

  it("leaves non-object cards and object deletions in place", () => {
    expect(
      segmentOrder([
        commandBlockAt("c1", 2001),
        plainTextBlock("t1", 2005, "Done"),
        artifactBlockAt("a1", 2003, "spec", "create"),
        artifactBlockAt("a2", 2002, "html", "delete"),
      ]),
    ).toEqual(["command", "text:Done", "card:spec", "card:html"]);
  });

  it("places an HTML update card emitted at turn end beside the activity that wrote it", () => {
    expect(
      segmentOrder([
        commandBlockAt("c1", 2001),
        plainTextBlock("t1", 2005, "Done"),
        artifactBlockAt("a1", 2002, "html", "update"),
      ]),
    ).toEqual(["command", "card:html", "text:Done"]);
  });

  function readToolBlockAt(
    blockId: string,
    timestamp: number,
  ): Extract<AssistantBlock, { type: "tool_call" }> {
    return {
      type: "tool_call",
      blockId,
      toolName: "read_file",
      ...toolCallInputFields("read_file", { path: "/repo/src/app.ts" }),
      error: null,
      agentMessageSend: null,
      managedCommand: null,
      sandbox: null,
      agentMessageReceipt: null,
      agentMessageDelivery: null,
      botSendReceipt: null,
      artifact: null,
      mcpApp: null,
      feedbackDraft: null,
      request: null,
      progress: null,
      backgroundOutput: null,
      backgroundTask: false,
      stopped: false,
      status: "completed",
      timestamp,
      startedAt: timestamp,
      endedAt: timestamp,
      imageResults: [],
    };
  }

  it("anchors a card after the last preceding block of any kind, so a closing reply that streamed before the create is still last", () => {
    expect(
      segmentOrder([
        readToolBlockAt("r1", 10),
        plainTextBlock("w1", 20, "writing"),
        plainTextBlock("t-final", 40, "closing"),
        artifactBlockAt("a1", 30, "html", "create"),
      ]),
    ).toEqual(["tool", "text:writing", "card:html", "text:closing"]);
  });

  it("anchors a card after text when only text precedes it (a hidden Write has no tool block)", () => {
    expect(
      segmentOrder([
        plainTextBlock("w1", 20, "writing"),
        plainTextBlock("t-final", 40, "closing"),
        artifactBlockAt("a1", 30, "html", "create"),
      ]),
    ).toEqual(["text:writing", "card:html", "text:closing"]);
  });

  it("puts a card with no preceding block before the final text", () => {
    expect(
      segmentOrder([
        plainTextBlock("t-final", 40, "closing"),
        artifactBlockAt("a1", 30, "html", "create"),
      ]),
    ).toEqual(["card:html", "text:closing"]);
  });

  it("places a legacy terminal-sweep card after the last activity before the closing text, not by its drain timestamp", () => {
    expect(
      segmentOrder([
        commandBlockAt("c1", 10),
        plainTextBlock("t-final", 40, "closing"),
        artifactBlockAt("artifact-create-sweep:x", 900, "html", "create"),
      ]),
    ).toEqual(["command", "card:html", "text:closing"]);
  });

  it("puts a legacy terminal-sweep card before the final text when no activity precedes it", () => {
    expect(
      segmentOrder([
        plainTextBlock("t-final", 40, "closing"),
        artifactBlockAt("artifact-create-sweep:x", 900, "canvas", "create"),
      ]),
    ).toEqual(["card:canvas", "text:closing"]);
  });

  it("keeps an on-time canvas create after the text that preceded it when closing text follows", () => {
    expect(
      segmentOrder([
        plainTextBlock("w1", 20, "writing"),
        artifactBlockAt("a1", 30, "canvas", "create"),
        plainTextBlock("t-final", 40, "closing"),
      ]),
    ).toEqual(["text:writing", "card:canvas", "text:closing"]);
  });
  it.each([
    ["completed", "completed", 100],
    ["still running", "streaming", 60],
  ] as const)(
    "keeps a card created mid-tool after that tool when the tool's timestamp advanced past it (%s)",
    (_name, status, advancedTimestamp) => {
      const tool = {
        ...readToolBlockAt("r1", advancedTimestamp),
        startedAt: 20,
        status,
        endedAt: status === "completed" ? advancedTimestamp : null,
      };
      expect(
        segmentOrder([
          plainTextBlock("w1", 10, "writing"),
          tool,
          plainTextBlock("t-final", 110, "closing"),
          artifactBlockAt("a1", 50, "html", "create"),
          artifactBlockAt("a2", 50, "canvas", "create"),
        ]),
      ).toEqual([
        "text:writing",
        "tool",
        "card:html",
        "card:canvas",
        "text:closing",
      ]);
    },
  );

  describe("with a native tool start recorded before the host's receipt", () => {
    const RECEIPT = 100;
    const NATIVE_START = 40;

    function placementWith(
      toolStartedAt: number,
      artifactTimestamp: number,
      kind: "html" | "canvas",
    ): { order: string[]; rowIds: string[] } {
      const { result } = renderRenderedMessages({
        messages: [
          {
            ...assistantMessage("turn-1", 2000),
            blocks: [
              plainTextBlock("w1", 10, "writing"),
              { ...readToolBlockAt("r1", RECEIPT), startedAt: toolStartedAt },
              plainTextBlock("t-final", 300, "closing"),
              artifactBlockAt("a1", artifactTimestamp, kind, "create"),
            ],
          },
        ],
      });
      return {
        order: (result.current[0]?.segments ?? []).map((segment) => {
          if (segment.kind === "artifact_operation")
            return `card:${segment.artifactKind}`;
          if (segment.kind === "text") return `text:${segment.markdown}`;
          return segment.kind;
        }),
        rowIds: result.current.map((row) => row.id),
      };
    }

    it.each(["html", "canvas"] as const)(
      "moves a %s card created between the native start and the receipt to the far side of the tool",
      (kind) => {
        const receiptStart = placementWith(RECEIPT, 70, kind);
        const nativeStart = placementWith(NATIVE_START, 70, kind);

        expect(receiptStart.order).toEqual([
          "text:writing",
          `card:${kind}`,
          "tool",
          "text:closing",
        ]);
        expect(nativeStart.order).toEqual([
          "text:writing",
          "tool",
          `card:${kind}`,
          "text:closing",
        ]);
        expect(nativeStart.rowIds).toEqual(receiptStart.rowIds);
      },
    );

    it.each([
      ["before the native start", 20],
      ["after the receipt", 150],
    ] as const)(
      "keeps a card created %s where it was",
      (_name, artifactTimestamp) => {
        const receiptStart = placementWith(RECEIPT, artifactTimestamp, "html");
        const nativeStart = placementWith(
          NATIVE_START,
          artifactTimestamp,
          "html",
        );

        expect(nativeStart.order).toEqual(receiptStart.order);
        expect(nativeStart.rowIds).toEqual(receiptStart.rowIds);
      },
    );

    it("compares a native start that is later than the receipt as recorded, without clamping it", () => {
      const receiptStart = placementWith(RECEIPT, 150, "html");
      const futureStart = placementWith(200, 150, "html");

      expect(receiptStart.order).toEqual([
        "text:writing",
        "tool",
        "card:html",
        "text:closing",
      ]);
      expect(futureStart.order).toEqual([
        "text:writing",
        "card:html",
        "tool",
        "text:closing",
      ]);
      expect(futureStart.rowIds).toEqual(receiptStart.rowIds);
    });
  });
});

describe("useRenderedMessages: a bot's messages and reactions", () => {
  type AssistantRecord = Extract<Message, { role: "assistant" }>;
  type RecordBlock = AssistantRecord["blocks"][number];

  /** A tool call block; `to` names the receiver of a send, `reaction` a stamped reaction. */
  function toolBlock(
    blockId: string,
    timestamp: number,
    extra: {
      readonly to?: string;
      readonly reaction?: { messageId: string; emoji: "👍" | "✅" | null };
      readonly parentBlockId?: string;
    },
  ): RecordBlock {
    const toolName =
      extra.reaction === undefined
        ? "mcp__traycer_a2a__traycer_send_message"
        : "mcp__traycer_a2a__traycer_react";
    return {
      type: "tool_call",
      blockId,
      toolName,
      ...toolCallInputFields(toolName, {}),
      error: null,
      agentMessageSend:
        extra.to === undefined
          ? null
          : {
              receiverAgentId: extra.to,
              message: "Hello",
              responseId: `${blockId}-response`,
              expectReply: false,
            },
      request: null,
      managedCommand: null,
      sandbox: null,
      agentMessageReceipt: null,
      agentMessageDelivery: null,
      botSendReceipt: null,
      artifact: null,
      mcpApp: null,
      feedbackDraft: null,
      progress: null,
      backgroundOutput: null,
      backgroundTask: false,
      stopped: false,
      status: "completed",
      timestamp,
      startedAt: timestamp,
      endedAt: timestamp,
      imageResults: [],
      ...(extra.reaction === undefined
        ? {}
        : { personReaction: extra.reaction }),
      ...(extra.parentBlockId === undefined
        ? {}
        : { parentBlockId: extra.parentBlockId }),
    };
  }

  function record(
    messageId: string,
    timestamp: number,
    blocks: ReadonlyArray<RecordBlock>,
  ): AssistantRecord {
    return {
      ...assistantMessage("turn-1", timestamp),
      messageId,
      blocks: [...blocks],
    };
  }

  function cardBlock(): RecordBlock {
    return {
      type: "subagent",
      blockId: "card-1",
      name: "worker",
      task: "Work",
      agentType: null,
      progressUpdates: [],
      result: null,
      status: "completed",
      timestamp: 2001,
      startedAt: 2001,
      spawnToolCallId: null,
      stopped: false,
      workflowMeta: null,
    };
  }

  it("maps each send to the person to the record that held it, for a turn folded from two records", () => {
    const first = record("record-first", 2000, [
      toolBlock("send-a", 2001, { to: COURIER_PERSON_RECIPIENT }),
      toolBlock("other-tool", 2002, { to: "agent-2" }),
    ]);
    const second = record("record-second", 2400, [
      toolBlock("send-b", 2401, { to: COURIER_PERSON_RECIPIENT }),
    ]);

    const { result } = renderRenderedMessages({ messages: [first, second] });

    expect(result.current).toHaveLength(1);
    const row = result.current[0];
    expect(row.persistentMessageId).toBe("record-second");
    // Only the sends to the person are mapped: the send to another agent is not.
    expect([...(row.sendRecordIds ?? [])]).toEqual([
      ["send-a", "record-first"],
    ]);
    expect(row.turnMessageIds).toEqual(["record-first", "record-second"]);
  });

  function pictureAndSend(hash: string) {
    const tool = toolBlock("same", 2001, {});
    if (tool.type !== "tool_call") throw new Error("Missing tool");
    const images = [
      {
        attachmentHash: hash,
        mediaType: "image/png" as const,
        byteLength: 150,
        width: 96,
        height: 48,
        filePath: null,
        alt: "chart",
        revisedPrompt: null,
      },
    ];
    const first = record("chart", 2000, [
      { ...tool, toolName: "image_generation", imageResults: images },
    ]);
    const second = record("send", 2400, [
      toolBlock("same", 2401, { to: COURIER_PERSON_RECIPIENT }),
    ]);
    return { first, second, images };
  }

  it("keeps a changed picture on its own record in a published turn", () => {
    const before = pictureAndSend("a".repeat(64));
    const next = pictureAndSend("b".repeat(64));
    const driver = renderRenderedMessages({
      recordView: "detailed",
      messages: [before.first, before.second],
      activeTurn: { ...RUNNING_ACTIVE_TURN, turnId: "turn-1" },
      runStatus: "running",
    });
    const row = () => driver.result.current[0];
    expect(row().imageRecordIds?.get(before.images)).toBe("chart");
    driver.patch({
      messages: [next.first, before.second],
      messageUpdate: { turnId: "turn-1", rest: {}, indices: [0, 1] },
    });
    expect(row().imageRecordIds?.get(next.images)).toBe("chart");
    expect(row().imageRecordIds?.has(before.images)).toBe(false);
    expect(row().persistentMessageId).toBe("send");
  });

  it("keeps both picture sources when two records share one result array and tool ID", () => {
    const { first, images } = pictureAndSend("a".repeat(64));
    const second = record("second", 2400, first.blocks);
    const { result } = renderRenderedMessages({
      recordView: "detailed",
      messages: [first, second],
    });
    const row = result.current[0];
    expect(row.imageRecordIds?.get(images)).toBe("chart");
    const tools = row.segments.filter((s) => s.kind === "tool");
    expect(tools.map((tool) => tool.sourceMessageId)).toEqual([
      "chart",
      "second",
    ]);
    for (const tool of tools) expect(tool.imageResults).toBe(images);
  });

  it("keeps the image owner separate from a later reaction target with the same id", () => {
    const { first, second, images } = pictureAndSend("a".repeat(64));
    const { result } = renderRenderedMessages({ messages: [first, second] });
    const row = result.current[0];
    expect(row.imageRecordIds?.get(images)).toBe("chart");
    expect(row.sendRecordIds?.get("same") ?? row.persistentMessageId).toBe(
      "send",
    );
  });

  it("maps a send in each of three records to its own record", () => {
    const records = [
      record("record-1", 2000, [
        toolBlock("send-1", 2001, { to: COURIER_PERSON_RECIPIENT }),
      ]),
      record("record-2", 2200, [
        toolBlock("send-2", 2201, { to: COURIER_PERSON_RECIPIENT }),
      ]),
      record("record-3", 2400, [
        toolBlock("send-3", 2401, { to: COURIER_PERSON_RECIPIENT }),
      ]),
    ];

    const { result } = renderRenderedMessages({ messages: records });

    // The last record's sends are the row's own `persistentMessageId`, so
    // only the earlier ones are mapped.
    expect([...(result.current[0]?.sendRecordIds ?? [])]).toEqual([
      ["send-1", "record-1"],
      ["send-2", "record-2"],
    ]);
  });

  it("gives a single-record turn no sendRecordIds", () => {
    const only = record("record-only", 2000, [
      toolBlock("send-a", 2001, { to: COURIER_PERSON_RECIPIENT }),
    ]);

    const { result } = renderRenderedMessages({ messages: [only] });

    expect(result.current[0]?.sendRecordIds).toBeUndefined();
  });

  it("carries a tool block's personReaction onto the tool segment, a clear included", () => {
    const reacts = record("record-react", 2000, [
      toolBlock("react-1", 2001, {
        reaction: { messageId: "m-1", emoji: "👍" },
      }),
      toolBlock("react-2", 2002, {
        reaction: { messageId: "m-1", emoji: null },
      }),
      toolBlock("plain", 2003, { to: COURIER_PERSON_RECIPIENT }),
    ]);

    const { result } = renderRenderedMessages({ messages: [reacts] });

    const tools = (result.current[0]?.segments ?? []).flatMap((segment) =>
      segment.kind === "tool" ? [segment] : [],
    );
    expect(tools.map((tool) => tool.personReaction)).toEqual([
      { messageId: "m-1", emoji: "👍" },
      { messageId: "m-1", emoji: null },
      undefined,
    ]);
  });

  it("pairs a top-level 👍 and a nested clear in saved block order", () => {
    const assistant = record("record-react-turn", 2000, [
      cardBlock(),
      toolBlock("top-react", 2002, {
        reaction: { messageId: "person-1", emoji: "👍" },
      }),
      toolBlock("nested-clear", 2003, {
        reaction: { messageId: "person-1", emoji: null },
        parentBlockId: "card-1",
      }),
    ]);
    const { result } = renderRenderedMessages({
      messages: [userMessage("person-1"), assistant],
    });

    const reactions = pairCourierReactions(result.current);
    expect(reactions.botReactionByMessageId.size).toBe(0);
    expect(reactions.reactedMessageSenders.has("person-1")).toBe(true);
  });

  it("pairs a nested 👍 and a top-level ✅ in saved block order", () => {
    const assistant = record("record-react-turn", 2000, [
      cardBlock(),
      toolBlock("nested-react", 2002, {
        reaction: { messageId: "person-1", emoji: "👍" },
        parentBlockId: "card-1",
      }),
      toolBlock("top-react", 2003, {
        reaction: { messageId: "person-1", emoji: "✅" },
      }),
    ]);
    const { result } = renderRenderedMessages({
      messages: [userMessage("person-1"), assistant],
    });

    expect(
      pairCourierReactions(result.current).botReactionByMessageId.get(
        "person-1",
      ),
    ).toBe("✅");
  });

  it("uses saved order when a clear is drawn in a card row before a steer", () => {
    const assistant = record("record-first", 2000, [
      cardBlock(),
      {
        type: "steer",
        blockId: "steer:queue-1",
        status: "completed",
        timestamp: 2200,
        queueItemId: "queue-1",
        messageId: "steer-message-1",
        mode: "safe_point",
        sender: null,
        content: CONTENT,
      },
      toolBlock("top-react", 2401, {
        reaction: { messageId: "person-1", emoji: "👍" },
      }),
      toolBlock("nested-clear", 2402, {
        reaction: { messageId: "person-1", emoji: null },
        parentBlockId: "card-1",
      }),
    ]);
    const steerMessage: Message = {
      ...userMessage("steer-message-1"),
      message: { kind: "user", content: CONTENT, browserAnnotations: [] },
      timestamp: 2200,
    };
    const { result } = renderRenderedMessages({
      messages: [userMessage("person-1"), assistant, steerMessage],
    });
    const firstAssistantRow = result.current.find(
      (message) =>
        message.role === "assistant" &&
        message.segments.some((segment) => segment.kind === "subagent"),
    );

    const card = firstAssistantRow?.segments.find(
      (segment) => segment.kind === "subagent",
    );
    expect(card?.kind).toBe("subagent");
    if (card?.kind === "subagent") {
      expect(
        card.children.find((segment) => segment.id === "nested-clear"),
      ).toMatchObject({
        kind: "tool",
        personReaction: { messageId: "person-1", emoji: null },
      });
    }
    const reactions = pairCourierReactions(result.current);
    expect(reactions.botReactionByMessageId.has("person-1")).toBe(false);
  });

  it("does not carry savedReactions for a turn with only top-level reactions", () => {
    const assistant = record("record-top-only", 2000, [
      toolBlock("top-react", 2001, {
        reaction: { messageId: "person-1", emoji: "👍" },
      }),
    ]);
    const { result } = renderRenderedMessages({
      messages: [userMessage("person-1"), assistant],
    });

    expect(
      result.current.find((message) => message.role === "assistant")
        ?.savedReactions,
    ).toBeUndefined();
  });

  it("maps every send of a turn of four records, each with several, to the record that held it", () => {
    const records = ["a", "b", "c", "d"].map((letter, index) =>
      record(`record-${letter}`, 2000 + index * 100, [
        toolBlock(`send-${letter}1`, 2001 + index * 100, {
          to: COURIER_PERSON_RECIPIENT,
        }),
        toolBlock(`other-${letter}`, 2002 + index * 100, { to: "agent-2" }),
        toolBlock(`send-${letter}2`, 2003 + index * 100, {
          to: COURIER_PERSON_RECIPIENT,
        }),
      ]),
    );

    const { result } = renderRenderedMessages({ messages: records });

    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.persistentMessageId).toBe("record-d");
    // The last record's sends are the row's own record, so only the earlier
    // records' are mapped, each to its own.
    expect([...(result.current[0]?.sendRecordIds ?? [])]).toEqual([
      ["send-a1", "record-a"],
      ["send-a2", "record-a"],
      ["send-b1", "record-b"],
      ["send-b2", "record-b"],
      ["send-c1", "record-c"],
      ["send-c2", "record-c"],
    ]);
  });

  it("reads an early record's sends no more often for a turn of more records", () => {
    function readsOfFirstSend(records: number): number {
      let reads = 0;
      const first = toolBlock("send-first", 2001, {
        to: COURIER_PERSON_RECIPIENT,
      });
      const counted = Object.defineProperty({ ...first }, "agentMessageSend", {
        enumerable: true,
        get: () => {
          reads += 1;
          return first.type === "tool_call" ? first.agentMessageSend : null;
        },
      });
      const messages = [
        record("record-0", 2000, [counted]),
        ...Array.from({ length: records - 1 }, (_unused, index) =>
          record(`record-${String(index + 1)}`, 2100 + index * 100, [
            toolBlock(`send-${String(index + 1)}`, 2101 + index * 100, {
              to: COURIER_PERSON_RECIPIENT,
            }),
          ]),
        ),
      ];
      renderRenderedMessages({ messages });
      return reads;
    }

    expect(readsOfFirstSend(8)).toBe(readsOfFirstSend(3));
  });
});
