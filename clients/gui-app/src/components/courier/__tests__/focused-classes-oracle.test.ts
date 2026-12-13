import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  RETRY_IN_PROGRESS_ERROR_CODE,
  RETRY_RECOVERED_ERROR_CODE,
} from "@traycer/protocol/host/agent/gui/retry-feedback";
import { PERMISSION_WAITING_REASON_OPENING } from "@traycer/protocol/host/agent/gui/subscribe";
import { UNCHECKED_COMMAND_NOTICE_PREFIX } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";

const TURN_COUNT = 240;

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Assistant",
    providerLabel: "Provider",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

const PERSON_SENDER = { type: "user", userId: "u-1" } as const;

const PLAIN_DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

const INPUT_REQUEST_STAMP = {
  requestId: "req-input-1",
  input: { title: "Question", fields: [] },
  secret: null,
  settlement: null,
};

const PERMISSION_REQUEST_STAMP = {
  requestId: "req-perm-1",
  input: null,
  secret: null,
  settlement: null,
};

const ARTIFACT_STAMP = {
  artifactId: "art-1",
  title: "Report",
  manifest: { files: {}, capturedAt: 10 },
  originChatId: "chat-1",
};

const REACTION_STAMP = { messageId: "m-user-0", emoji: "\u{1F44D}" };

const RECEIPT_NOTICE = {
  harnessId: "claude",
  noticeKind: "fallback_settled",
  tone: "warning",
  title: "Switched provider",
  message: null,
  details: [],
  metadata: null,
  receipt: { causeLabel: "Rate limited", steps: [] },
};

const PLAIN_NOTICE = {
  harnessId: "claude",
  noticeKind: "harness_message",
  tone: "warning",
  title: "Unchecked command",
  message: null,
  details: [],
  metadata: null,
  receipt: null,
};

const FAILURE_DETAIL = { reason: "rate_limit" };

interface Rng {
  next(): number;
  int(maxExclusive: number): number;
  chance(probability: number): boolean;
  pick<T>(items: readonly T[]): T;
}

function makeRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(maxExclusive: number): number {
      return Math.floor(next() * maxExclusive);
    },
    chance(probability: number): boolean {
      return next() < probability;
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)];
    },
  };
}

type RawBlock = Record<string, unknown>;

function agentSender(harnessId: "claude" | "codex") {
  return {
    type: "agent",
    harnessId,
    agentId: "agent-1",
    displayName: "Bot",
    reply: { expectsReply: false },
    inReplyTo: null,
  } as const;
}

function makeUserMessage(
  messageId: string,
  fromAgent: boolean,
  timestamp: number,
): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: fromAgent ? agentSender("claude") : PERSON_SENDER,
    message: fromAgent
      ? {
          kind: "agent",
          content: PLAIN_DOC,
          fromAgentId: "agent-1",
          senderTitle: null,
          senderHarnessId: null,
          reply: { expectsReply: false },
        }
      : { kind: "user", content: PLAIN_DOC },
    timestamp,
    sessionAnchor: null,
  });
}

function makeEvent(
  eventId: string,
  type: string,
  turnId: string,
  timestamp: number,
): ChatEvent {
  return chatEventSchema.parse({
    eventId,
    type,
    timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
  });
}

interface GeneratedChat {
  readonly seed: number;
  readonly harnessId: "claude" | "codex";
  readonly messages: readonly Message[];
  readonly events: readonly ChatEvent[];
  readonly rawBlocks: readonly RawBlock[];
  readonly hasNestedPrefixEditOverlap: boolean;
}

function generateChat(seed: number): GeneratedChat {
  const rng = makeRng(seed);
  const harnessId: "claude" | "codex" = rng.chance(0.2) ? "codex" : "claude";
  const turnId = `t-${seed}`;
  let seq = 0;
  let ts = 100;
  const nextId = (prefix: string): string => {
    seq += 1;
    return `${prefix}-${seed}-${seq}`;
  };
  const nextTs = (): number => {
    ts += 10;
    return ts;
  };

  const base = (type: string, blockId: string, extra: RawBlock): RawBlock => ({
    blockId,
    status: "completed",
    timestamp: nextTs(),
    type,
    ...extra,
  });

  const messages: Message[] = [makeUserMessage("m-user-0", false, 10)];
  const rawBlocks: RawBlock[] = [];
  const cardIds: string[] = [];
  let hasNestedPrefixEditOverlap = false;

  const pushSteer = (): void => {
    const qId = nextId("q");
    const isRequestAnswer = rng.chance(0.2);
    const fromAgent = isRequestAnswer ? true : rng.chance(0.45);
    const msgId = isRequestAnswer ? `request-answer:${qId}` : nextId("m-steer");
    const steerTs = nextTs();
    messages.push(makeUserMessage(msgId, fromAgent, steerTs));
    rawBlocks.push(
      base("steer", nextId("steer"), {
        queueItemId: qId,
        messageId: msgId,
        content: PLAIN_DOC,
        mode: "safe_point",
        sender: fromAgent ? agentSender(harnessId) : PERSON_SENDER,
      }),
    );
  };

  const pushNestedChild = (parentId: string): void => {
    const kind = rng.int(7);
    switch (kind) {
      case 0:
        rawBlocks.push(
          base("text", nextId("ntxt"), {
            text: "subagent prose",
            providerNotice: null,
            parentBlockId: parentId,
          }),
        );
        break;
      case 1:
        rawBlocks.push(
          base("tool_call", nextId("nsend"), {
            toolName: "traycer_send_message",
            error: null,
            parentBlockId: parentId,
            agentMessageSend: {
              receiverAgentId: "person",
              message: "from subagent",
              responseId: null,
              expectReply: false,
            },
          }),
        );
        break;
      case 2:
        rawBlocks.push(
          base("tool_call", nextId("nart"), {
            toolName: "WriteArtifact",
            error: null,
            parentBlockId: parentId,
            artifact: ARTIFACT_STAMP,
          }),
        );
        break;
      case 3:
        rawBlocks.push(
          base("tool_call", nextId("nreq"), {
            toolName: "Ask",
            error: null,
            parentBlockId: parentId,
            request: INPUT_REQUEST_STAMP,
          }),
        );
        break;
      case 4:
        rawBlocks.push(
          base("error", nextId("nerr"), {
            message: "subagent failed",
            recoverable: true,
            code: null,
            parentBlockId: parentId,
          }),
        );
        break;
      case 5:
        rawBlocks.push(
          base("file_change", nextId("nfc"), {
            filePath: "sub.ts",
            operation: "edit",
            diffSource: "none",
            reason: "snapshot",
            request: PERMISSION_REQUEST_STAMP,
            parentBlockId: parentId,
          }),
        );
        break;
      default:
        rawBlocks.push(
          base("tool_call", nextId("nreact"), {
            toolName: "traycer_react",
            error: null,
            parentBlockId: parentId,
            personReaction: REACTION_STAMP,
          }),
        );
        break;
    }
  };

  const pushBlock = (): void => {
    const choice = rng.int(20);
    switch (choice) {
      case 0:
        rawBlocks.push(
          base("text", nextId("txt"), {
            text: rng.chance(0.2) ? "" : "agent prose",
            providerNotice: null,
          }),
        );
        break;
      case 1:
        rawBlocks.push(
          base("reasoning", nextId("rsn"), {
            content: rng.chance(0.2) ? "" : "thinking...",
          }),
        );
        break;
      case 2:
        rawBlocks.push(
          base("tool_call", nextId("tool"), {
            toolName: "Read",
            error: null,
          }),
        );
        break;
      case 3:
        rawBlocks.push(
          base("tool_call", nextId("send"), {
            toolName: "traycer_send_message",
            error: null,
            agentMessageSend: {
              receiverAgentId: "person",
              message: "hello person",
              responseId: null,
              expectReply: false,
            },
          }),
        );
        break;
      case 4:
        rawBlocks.push(
          base("tool_call", nextId("esend"), {
            toolName: "traycer_send_message",
            status: "errored",
            error: "refused",
            agentMessageSend: {
              receiverAgentId: "person",
              message: "failed send",
              responseId: null,
              expectReply: false,
            },
          }),
        );
        break;
      case 5:
        rawBlocks.push(
          base("tool_call", nextId("art"), {
            toolName: "WriteArtifact",
            error: null,
            artifact: ARTIFACT_STAMP,
          }),
        );
        break;
      case 6:
        rawBlocks.push(
          base("tool_call", nextId("qtool"), {
            toolName: "Ask",
            error: null,
            request: INPUT_REQUEST_STAMP,
          }),
        );
        break;
      case 7: {
        const prefix = nextId("ap");
        const hasReq = rng.chance(0.5);
        rawBlocks.push(
          base("file_change", `${prefix}:file-change:0`, {
            filePath: "a.ts",
            operation: "edit",
            diffSource: "none",
            reason: "snapshot",
            request: hasReq ? PERMISSION_REQUEST_STAMP : null,
          }),
        );
        if (rng.chance(0.5)) {
          rawBlocks.push(
            base("file_change", `${prefix}:file-change:1`, {
              filePath: "b.ts",
              operation: "edit",
              diffSource: "none",
              reason: "snapshot",
              request: null,
            }),
          );
        }
        break;
      }
      case 8: {
        const variant = rng.int(3);
        const decision =
          variant === 0
            ? null
            : variant === 1
              ? { approved: true, reason: null }
              : {
                  approved: false,
                  reason: `${PERMISSION_WAITING_REASON_OPENING} pending`,
                };
        rawBlocks.push(
          base("approval", nextId("ap"), {
            toolName: "Bash",
            description: null,
            decision,
          }),
        );
        break;
      }
      case 9: {
        const variant = rng.int(3);
        rawBlocks.push(
          base("interview", nextId("iv"), {
            toolName: null,
            title: null,
            description: null,
            questions: [],
            answers: [],
            error: null,
            status: variant === 0 ? "streaming" : "completed",
            outcome: variant === 1 ? "answered" : null,
            metadata: variant === 2 ? { forkedWithoutAnswer: true } : null,
          }),
        );
        break;
      }
      case 10: {
        const variant = rng.int(4);
        rawBlocks.push(
          base("error", nextId("err"), {
            message: variant === 3 ? "Reconnecting 1/3" : "boom",
            recoverable: true,
            code:
              variant === 2
                ? QUEUE_PAUSED_AFTER_ERROR_CODE
                : variant === 3 && harnessId === "codex"
                  ? rng.pick([
                      RETRY_IN_PROGRESS_ERROR_CODE,
                      RETRY_RECOVERED_ERROR_CODE,
                    ])
                  : null,
            failure: variant === 1 ? FAILURE_DETAIL : null,
          }),
        );
        break;
      }
      case 11:
        rawBlocks.push(
          base("text", nextId("rnotice"), {
            text: "",
            providerNotice: RECEIPT_NOTICE,
          }),
        );
        break;
      case 12:
        rawBlocks.push(
          base("text", `${UNCHECKED_COMMAND_NOTICE_PREFIX}${nextId("cmd")}`, {
            text: "",
            providerNotice: PLAIN_NOTICE,
          }),
        );
        break;
      case 13: {
        const cardId = nextId("sub");
        const spawnId = rng.chance(0.4) ? nextId("spawn") : null;
        if (spawnId !== null) {
          rawBlocks.push(
            base("tool_call", spawnId, {
              toolName: "Agent",
              error: null,
              artifact: rng.chance(0.5) ? ARTIFACT_STAMP : null,
            }),
          );
        }
        rawBlocks.push(
          base("subagent", cardId, {
            name: "helper",
            task: "work",
            progressUpdates: [],
            result: null,
            spawnToolCallId: spawnId,
          }),
        );
        cardIds.push(cardId);
        const childCount = 1 + rng.int(3);
        for (let i = 0; i < childCount; i += 1) {
          pushNestedChild(cardId);
        }
        break;
      }
      case 14: {
        const ownerId = nextId("own");
        const isSend = rng.chance(0.5);
        rawBlocks.push(
          base("tool_call", ownerId, {
            toolName: isSend ? "traycer_send_message" : "CustomTool",
            error: null,
            ...(isSend
              ? {
                  agentMessageSend: {
                    receiverAgentId: "person",
                    message: "promoted send",
                    responseId: null,
                    expectReply: false,
                  },
                }
              : {}),
          }),
        );
        rawBlocks.push(
          base("text", nextId("ownchild"), {
            text: "child text",
            providerNotice: null,
            parentBlockId: ownerId,
          }),
        );
        break;
      }
      case 15:
        rawBlocks.push(
          base("tool_call", nextId("react"), {
            toolName: "traycer_react",
            error: null,
            personReaction: REACTION_STAMP,
          }),
        );
        break;
      case 16: {
        const editId = nextId("edit");
        rawBlocks.push(
          base("tool_call", editId, {
            toolName: "Edit",
            error: null,
            artifact: rng.chance(0.5) ? ARTIFACT_STAMP : null,
          }),
        );
        rawBlocks.push(
          base("file_change", `${editId}:file-change:0`, {
            filePath: "e.ts",
            operation: "edit",
            diffSource: "none",
            reason: "snapshot",
            request: null,
          }),
        );
        break;
      }
      case 17:
        if (cardIds.length > 0) {
          pushNestedChild(rng.pick(cardIds));
        } else {
          rawBlocks.push(
            base("text", nextId("txt"), {
              text: "fallback prose",
              providerNotice: null,
            }),
          );
        }
        break;
      case 18: {
        const outerCardId = nextId("sub");
        rawBlocks.push(
          base("subagent", outerCardId, {
            name: "helper",
            task: "work",
            progressUpdates: [],
            result: null,
            spawnToolCallId: null,
          }),
        );
        cardIds.push(outerCardId);
        let targetCardId = outerCardId;
        if (rng.chance(0.5)) {
          const innerCardId = nextId("sub");
          rawBlocks.push(
            base("subagent", innerCardId, {
              name: "nested-helper",
              task: "nested work",
              progressUpdates: [],
              result: null,
              spawnToolCallId: null,
              parentBlockId: outerCardId,
            }),
          );
          cardIds.push(innerCardId);
          targetCardId = innerCardId;
        }
        const opId = nextId("op");
        rawBlocks.push(
          base("tool_call", opId, {
            toolName: "traycer_send_message",
            error: null,
            parentBlockId: targetCardId,
            agentMessageSend: {
              receiverAgentId: "person",
              message: "overlapped send",
              responseId: null,
              expectReply: false,
            },
          }),
        );
        rawBlocks.push(
          base("tool_call", `${opId}:2`, {
            toolName: "Edit",
            error: null,
            parentBlockId: targetCardId,
          }),
        );
        rawBlocks.push(
          base("file_change", `${opId}:2:file-change:0`, {
            filePath: "overlap.ts",
            operation: "edit",
            diffSource: "none",
            reason: "snapshot",
            request: null,
            parentBlockId: targetCardId,
          }),
        );
        hasNestedPrefixEditOverlap = true;
        break;
      }
      default:
        pushSteer();
        break;
    }
  };

  const count = rng.chance(0.25) ? 1 : 2 + rng.int(5);
  if (count === 1 && harnessId === "codex" && rng.chance(0.4)) {
    rawBlocks.push(
      base("error", nextId("retry"), {
        message: "Reconnecting 1/3",
        recoverable: true,
        code: rng.pick([
          RETRY_IN_PROGRESS_ERROR_CODE,
          RETRY_RECOVERED_ERROR_CODE,
        ]),
        failure: null,
      }),
    );
  } else {
    for (let i = 0; i < count; i += 1) {
      pushBlock();
    }
  }

  const assistant = messageSchema.parse({
    role: "assistant",
    messageId: `m-${turnId}`,
    sender: agentSender(harnessId),
    blocks: rawBlocks,
    startedAt: 50,
    timestamp: nextTs(),
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    imageResolutions: [],
  });
  messages.push(assistant);

  const events: ChatEvent[] = [];
  if (rng.chance(0.6)) {
    events.push(
      makeEvent(`e-done-${seed}`, "turn.completed", turnId, nextTs()),
    );
  }

  return {
    seed,
    harnessId,
    messages,
    events,
    rawBlocks,
    hasNestedPrefixEditOverlap,
  };
}

function summarizeBlocks(rawBlocks: readonly RawBlock[]): string {
  return JSON.stringify(
    rawBlocks.map((block) => ({
      id: block["blockId"],
      type: block["type"],
      parent: block["parentBlockId"] ?? null,
      code: block["code"] ?? null,
      status: block["status"],
    })),
  );
}

describe("focusedRowClasses oracle against rendered-messages + projectCourierTranscript", () => {
  it(`agrees with the real renderer across ${TURN_COUNT} generated turns`, () => {
    const mismatches: string[] = [];
    let fullCount = 0;
    let totalAssistantSlices = 0;
    let drawnAssistantSlices = 0;
    let hiddenAssistantSlices = 0;
    let liftedNestedSendSeeds = 0;
    let promotedToolCardSeeds = 0;
    let anchorOnNonLastSliceSeeds = 0;
    let suppressedSpawnOrEditSeeds = 0;
    let hiddenCodexRetrySliceSeeds = 0;
    let receiptNoticeWithAnchorSeeds = 0;
    let nestedPrefixEditOverlapSeeds = 0;

    for (let seed = 1; seed <= TURN_COUNT; seed += 1) {
      const generated = generateChat(seed);
      const input: RenderedMessagesInput = {
        messages: [...generated.messages],
        events: [...generated.events],
        rowContext: {},
        pendingUserMessages: [],
        withdrawnMessageId: null,
        liveAssistantMessage: null,
        activeTurn: null,
        runStatus: "idle",
        setupCardWindows: [],
        epicId: "epic-1",
        ownerId: "chat-1",
        ownerKind: "chat",
        viewTabId: "tab-1",
      };

      const { result, unmount } = renderHook(() =>
        useRenderedMessages(input, DISPLAY_CONTEXT),
      );
      const rendered = result.current;
      unmount();

      const drawn = projectCourierTranscript({
        messages: rendered,
        judgingApprovalIds: new Set(),
      });
      const drawnByApp = new Set(drawn.map((row) => row.id));

      const descriptors = projectTranscriptRows({
        messages: generated.messages,
        events: generated.events,
        activeTurnId: null,
        chatId: "chat-1",
      });
      const { classes, turns } = focusedRowClasses(
        descriptors,
        generated.messages,
        generated.events,
      );
      const classByRowId = new Map(
        descriptors.map((descriptor, index) => [
          descriptor.rowId,
          classes[index],
        ]),
      );

      for (const cls of classes) {
        if (cls === "full") fullCount += 1;
      }

      for (const descriptor of descriptors) {
        if (descriptor.source.kind !== "assistant-slice") continue;
        totalAssistantSlices += 1;
        const cls = classByRowId.get(descriptor.rowId);
        if (drawnByApp.has(descriptor.rowId)) drawnAssistantSlices += 1;
        if (cls === "none" || cls === "decoration") hiddenAssistantSlices += 1;
      }

      let hitLiftedSend = false;
      let hitPromotedCard = false;
      let hitNonLastAnchor = false;
      let hitSuppressedTool = false;
      let hitHiddenCodexRetry = false;
      let hitReceiptWithAnchor = false;

      const nestedSendIds = new Set(
        generated.rawBlocks
          .filter(
            (block) =>
              block["type"] === "tool_call" &&
              block["parentBlockId"] !== undefined &&
              block["agentMessageSend"] !== undefined,
          )
          .map((block) => String(block["blockId"])),
      );
      const suppressibleToolIds = new Set(
        generated.rawBlocks
          .filter(
            (block) =>
              block["type"] === "tool_call" &&
              (String(block["blockId"]).startsWith("spawn-") ||
                String(block["blockId"]).startsWith("edit-")),
          )
          .map((block) => String(block["blockId"])),
      );

      for (const turnModel of turns.values()) {
        if (turnModel === "unknown") continue;
        const maxChunk = Math.max(...turnModel.keys());
        const visibleIds = new Set<string>();
        for (const [chunkIndex, slice] of turnModel) {
          for (const drawnId of slice.drawnIds) {
            if (nestedSendIds.has(drawnId)) hitLiftedSend = true;
          }
          for (const segment of slice.segments) {
            visibleIds.add(segment.id);
            if (segment.kind === "card" && segment.block.type === "tool_call") {
              hitPromotedCard = true;
            }
            for (const child of segment.children) {
              visibleIds.add(child.id);
            }
          }
          if (slice.manualRungAnchorId !== null && chunkIndex < maxChunk) {
            hitNonLastAnchor = true;
          }
          if (
            generated.harnessId === "codex" &&
            slice.hidden &&
            slice.segments.length === 0
          ) {
            hitHiddenCodexRetry = true;
          }
          if (
            slice.manualRungAnchorId !== null &&
            slice.routingSettledNoticeId !== null &&
            slice.drawnIds.includes(slice.manualRungAnchorId) &&
            slice.drawnIds.includes(slice.routingSettledNoticeId)
          ) {
            hitReceiptWithAnchor = true;
          }
        }
        for (const id of suppressibleToolIds) {
          if (!visibleIds.has(id)) hitSuppressedTool = true;
        }
      }

      if (hitLiftedSend) liftedNestedSendSeeds += 1;
      if (hitPromotedCard) promotedToolCardSeeds += 1;
      if (hitNonLastAnchor) anchorOnNonLastSliceSeeds += 1;
      if (hitSuppressedTool) suppressedSpawnOrEditSeeds += 1;
      if (hitHiddenCodexRetry) hiddenCodexRetrySliceSeeds += 1;
      if (hitReceiptWithAnchor) receiptNoticeWithAnchorSeeds += 1;
      if (generated.hasNestedPrefixEditOverlap) {
        nestedPrefixEditOverlapSeeds += 1;
      }

      for (const rowId of drawnByApp) {
        const cls = classByRowId.get(rowId);
        if (cls !== "drawn" && cls !== "full") {
          mismatches.push(
            `seed=${seed} harness=${generated.harnessId} row=${rowId}: app drew row but class=${String(cls)} blocks=${summarizeBlocks(generated.rawBlocks)}`,
          );
        }
      }

      for (const [rowId, cls] of classByRowId) {
        if (cls === "drawn" && !drawnByApp.has(rowId)) {
          mismatches.push(
            `seed=${seed} harness=${generated.harnessId} row=${rowId}: class=drawn but app did not draw it blocks=${summarizeBlocks(generated.rawBlocks)}`,
          );
        }
        if ((cls === "none" || cls === "decoration") && drawnByApp.has(rowId)) {
          mismatches.push(
            `seed=${seed} harness=${generated.harnessId} row=${rowId}: class=${cls} but app drew it blocks=${summarizeBlocks(generated.rawBlocks)}`,
          );
        }
      }
    }

    expect(mismatches).toEqual([]);
    expect(fullCount).toBe(0);
    expect(totalAssistantSlices).toBeGreaterThan(0);
    expect(drawnAssistantSlices / totalAssistantSlices).toBeGreaterThanOrEqual(
      0.2,
    );
    expect(hiddenAssistantSlices / totalAssistantSlices).toBeGreaterThanOrEqual(
      0.2,
    );
    expect(liftedNestedSendSeeds).toBeGreaterThanOrEqual(1);
    expect(promotedToolCardSeeds).toBeGreaterThanOrEqual(1);
    expect(anchorOnNonLastSliceSeeds).toBeGreaterThanOrEqual(1);
    expect(suppressedSpawnOrEditSeeds).toBeGreaterThanOrEqual(1);
    expect(hiddenCodexRetrySliceSeeds).toBeGreaterThanOrEqual(1);
    expect(receiptNoticeWithAnchorSeeds).toBeGreaterThanOrEqual(1);
    expect(nestedPrefixEditOverlapSeeds).toBeGreaterThanOrEqual(10);
  });
});
