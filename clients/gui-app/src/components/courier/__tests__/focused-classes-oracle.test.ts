import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  RETRY_IN_PROGRESS_ERROR_CODE,
  RETRY_RECOVERED_ERROR_CODE,
} from "@traycer/protocol/host/agent/gui/retry-feedback";
import { PERMISSION_WAITING_REASON_OPENING } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  BOTS_VIEW_RULE_VERSION,
  UNCHECKED_COMMAND_NOTICE_PREFIX,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { focusedTurnBody } from "@traycer/protocol/persistence/chat-transcript/focused-body";
import { type FocusedSliceModel } from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import {
  courierSegmentTime,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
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
  readonly hasHomedAcrossSteer: boolean;
  readonly hasCodexRetryLifecycle: boolean;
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
  let hasHomedAcrossSteer = false;
  let hasCodexRetryLifecycle = false;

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

  const blockPushers: ReadonlyArray<() => void> = [
    (): void => {
      rawBlocks.push(
        base("text", nextId("txt"), {
          text: rng.chance(0.2) ? "" : "agent prose",
          providerNotice: null,
        }),
      );
    },
    (): void => {
      rawBlocks.push(
        base("reasoning", nextId("rsn"), {
          content: rng.chance(0.2) ? "" : "thinking...",
        }),
      );
    },
    (): void => {
      rawBlocks.push(
        base("tool_call", nextId("tool"), {
          toolName: "Read",
          error: null,
        }),
      );
    },
    (): void => {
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
    },
    (): void => {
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
    },
    (): void => {
      rawBlocks.push(
        base("tool_call", nextId("art"), {
          toolName: "WriteArtifact",
          error: null,
          artifact: ARTIFACT_STAMP,
        }),
      );
    },
    (): void => {
      rawBlocks.push(
        base("tool_call", nextId("qtool"), {
          toolName: "Ask",
          error: null,
          request: INPUT_REQUEST_STAMP,
        }),
      );
    },
    (): void => {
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
    },
    (): void => {
      const variant = rng.int(3);
      let decision: { approved: boolean; reason: string | null } | null;
      if (variant === 0) decision = null;
      else if (variant === 1) decision = { approved: true, reason: null };
      else {
        decision = {
          approved: false,
          reason: `${PERMISSION_WAITING_REASON_OPENING} pending`,
        };
      }
      rawBlocks.push(
        base("approval", nextId("ap"), {
          toolName: "Bash",
          description: null,
          decision,
        }),
      );
    },
    (): void => {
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
    },
    (): void => {
      const variant = rng.int(4);
      let code: string | null = null;
      if (variant === 2) code = QUEUE_PAUSED_AFTER_ERROR_CODE;
      else if (variant === 3 && harnessId === "codex") {
        code = rng.pick([
          RETRY_IN_PROGRESS_ERROR_CODE,
          RETRY_RECOVERED_ERROR_CODE,
        ]);
      }
      rawBlocks.push(
        base("error", nextId("err"), {
          message: variant === 3 ? "Reconnecting 1/3" : "boom",
          recoverable: true,
          code,
          failure: variant === 1 ? FAILURE_DETAIL : null,
        }),
      );
    },
    (): void => {
      rawBlocks.push(
        base("text", nextId("rnotice"), {
          text: "",
          providerNotice: RECEIPT_NOTICE,
        }),
      );
    },
    (): void => {
      rawBlocks.push(
        base("text", `${UNCHECKED_COMMAND_NOTICE_PREFIX}${nextId("cmd")}`, {
          text: "",
          providerNotice: PLAIN_NOTICE,
        }),
      );
    },
    (): void => {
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
    },
    (): void => {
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
    },
    (): void => {
      rawBlocks.push(
        base("tool_call", nextId("react"), {
          toolName: "traycer_react",
          error: null,
          personReaction: REACTION_STAMP,
        }),
      );
    },
    (): void => {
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
    },
    (): void => {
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
    },
    (): void => {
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
    },
    (): void => {
      pushSteer();
    },
  ];

  const pushBlock = (): void => {
    blockPushers[rng.int(20)]();
  };

  const events: ChatEvent[] = [];
  let effectiveHarnessId: "claude" | "codex" = harnessId;

  const shape = seed % 20;
  if (shape === 1 || shape === 2) {
    // Homed across steer: card -> steer -> nested child (send, artifact, or text)
    const cardId = nextId("sub");
    rawBlocks.push(
      base("subagent", cardId, {
        name: "helper",
        task: "work",
        progressUpdates: [],
        result: null,
        spawnToolCallId: null,
      }),
    );
    pushSteer();
    const childKind = rng.int(3);
    if (childKind === 0) {
      rawBlocks.push(
        base("tool_call", nextId("hsend"), {
          toolName: "traycer_send_message",
          error: null,
          parentBlockId: cardId,
          agentMessageSend: {
            receiverAgentId: "person",
            message: "homed across steer",
            responseId: null,
            expectReply: false,
          },
        }),
      );
    } else if (childKind === 1) {
      rawBlocks.push(
        base("tool_call", nextId("hart"), {
          toolName: "WriteArtifact",
          error: null,
          parentBlockId: cardId,
          artifact: ARTIFACT_STAMP,
        }),
      );
    } else {
      rawBlocks.push(
        base("text", nextId("htxt"), {
          text: "homed private text",
          providerNotice: null,
          parentBlockId: cardId,
        }),
      );
    }
    hasHomedAcrossSteer = true;
  } else if (shape === 3) {
    // Pending interview slice
    rawBlocks.push(
      base("interview", nextId("iv"), {
        toolName: null,
        title: null,
        description: null,
        questions: [],
        answers: [],
        error: null,
        status: "streaming",
        outcome: null,
        metadata: null,
      }),
    );
  } else if (shape === 4) {
    // Decoration-only reaction slice
    rawBlocks.push(
      base("tool_call", nextId("react"), {
        toolName: "traycer_react",
        error: null,
        personReaction: REACTION_STAMP,
      }),
    );
  } else if (shape === 5) {
    // Codex retry lifecycle: send with RETRY_IN_PROGRESS child + turn.completed
    effectiveHarnessId = "codex";
    const sendId = nextId("csend");
    rawBlocks.push(
      base("tool_call", sendId, {
        toolName: "traycer_send_message",
        error: null,
        agentMessageSend: {
          receiverAgentId: "person",
          message: "after retry",
          responseId: null,
          expectReply: false,
        },
      }),
    );
    rawBlocks.push(
      base("error", nextId("cretry"), {
        message: "Reconnecting 1/3",
        recoverable: true,
        code: RETRY_IN_PROGRESS_ERROR_CODE,
        failure: null,
        parentBlockId: sendId,
      }),
    );
    events.push(makeEvent(`e-start-${seed}`, "turn.started", turnId, nextTs()));
    events.push(
      makeEvent(`e-done-${seed}`, "turn.completed", turnId, nextTs()),
    );
    hasCodexRetryLifecycle = true;
  } else {
    const count = rng.chance(0.25) ? 1 : 2 + rng.int(5);
    if (count === 1 && effectiveHarnessId === "codex" && rng.chance(0.4)) {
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
    if (rng.chance(0.6)) {
      events.push(
        makeEvent(`e-done-${seed}`, "turn.completed", turnId, nextTs()),
      );
    }
  }

  const assistant = messageSchema.parse({
    role: "assistant",
    messageId: `m-${turnId}`,
    sender: agentSender(effectiveHarnessId),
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

  return {
    seed,
    harnessId: effectiveHarnessId,
    messages,
    events,
    rawBlocks,
    hasNestedPrefixEditOverlap,
    hasHomedAcrossSteer,
    hasCodexRetryLifecycle,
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

type SeedFact =
  | "liftedNestedSend"
  | "promotedToolCard"
  | "anchorOnNonLastSlice"
  | "suppressedSpawnOrEdit"
  | "hiddenCodexRetrySlice"
  | "receiptNoticeWithAnchor"
  | "nestedPrefixEditOverlap"
  | "homedAcrossSteer"
  | "pendingInterview"
  | "decorationOnlySlice"
  | "codexRetryLifecycle";

const SEED_FACTS: readonly SeedFact[] = [
  "liftedNestedSend",
  "promotedToolCard",
  "anchorOnNonLastSlice",
  "suppressedSpawnOrEdit",
  "hiddenCodexRetrySlice",
  "receiptNoticeWithAnchor",
  "nestedPrefixEditOverlap",
  "homedAcrossSteer",
  "pendingInterview",
  "decorationOnlySlice",
  "codexRetryLifecycle",
];

/**
 * What the oracle holds of the rows sent whole and of the bot's reactions
 * under a card: a `full` row is a recovery reply and one the app draws; a
 * slice with a reaction under a card is never `full` or `none`.
 */
function checkFullRows(input: {
  readonly seed: number;
  readonly rawBlocks: readonly RawBlock[];
  readonly descriptors: readonly TranscriptRowDescriptor[];
  readonly classByRowId: ReadonlyMap<string, string | undefined>;
  readonly drawnByApp: ReadonlySet<string>;
}): {
  readonly unexplained: string[];
  readonly hidden: string[];
  readonly nestedReactionSlices: number;
} {
  const rawById = new Map(
    input.rawBlocks.map((block) => [String(block["blockId"]), block]),
  );
  const hangsUnder = (block: RawBlock, ids: ReadonlySet<string>): boolean => {
    const seen = new Set<string>();
    let parent = block["parentBlockId"];
    while (typeof parent === "string" && !seen.has(parent)) {
      if (ids.has(parent)) return true;
      seen.add(parent);
      parent = rawById.get(parent)?.["parentBlockId"];
    }
    return false;
  };
  const isNestedReaction = (block: RawBlock): boolean =>
    block["type"] === "tool_call" &&
    block["personReaction"] !== undefined &&
    typeof block["parentBlockId"] === "string" &&
    rawById.has(block["parentBlockId"]);
  const isRecoveryReply = (block: RawBlock): boolean =>
    block["type"] === "text" && block["externalReply"] !== undefined;
  const unexplained: string[] = [];
  const hidden: string[] = [];
  let nestedReactionSlices = 0;
  for (const descriptor of input.descriptors) {
    const where = `seed=${input.seed} row=${descriptor.rowId}`;
    if (descriptor.source.kind !== "assistant-slice") {
      if (input.classByRowId.get(descriptor.rowId) === "full") {
        unexplained.push(where);
      }
      continue;
    }
    const own = new Set(descriptor.source.blockIds);
    const members = input.rawBlocks.filter(
      (block) => own.has(String(block["blockId"])) || hangsUnder(block, own),
    );
    const cls = input.classByRowId.get(descriptor.rowId);
    if (members.some(isNestedReaction)) {
      nestedReactionSlices += 1;
      if (cls === "none" || cls === "full") {
        unexplained.push(`${where}: nested reaction slice is ${cls}`);
      }
    }
    if (cls !== "full") continue;
    if (!members.some(isRecoveryReply)) unexplained.push(where);
    else if (!input.drawnByApp.has(descriptor.rowId)) hidden.push(where);
  }
  return { unexplained, hidden, nestedReactionSlices };
}

describe("focusedRowClasses oracle against rendered-messages + projectCourierTranscript", () => {
  it(`agrees with the real renderer across ${TURN_COUNT} generated turns`, () => {
    const mismatches: string[] = [];
    const unexplainedFull: string[] = [];
    const hiddenFull: string[] = [];
    let nestedReactionSlices = 0;
    let totalAssistantSlices = 0;
    let drawnAssistantSlices = 0;
    let hiddenAssistantSlices = 0;
    const seedCounts: Record<SeedFact, number> = {
      liftedNestedSend: 0,
      promotedToolCard: 0,
      anchorOnNonLastSlice: 0,
      suppressedSpawnOrEdit: 0,
      hiddenCodexRetrySlice: 0,
      receiptNoticeWithAnchor: 0,
      nestedPrefixEditOverlap: 0,
      homedAcrossSteer: 0,
      pendingInterview: 0,
      decorationOnlySlice: 0,
      codexRetryLifecycle: 0,
    };

    for (let seed = 1; seed <= TURN_COUNT; seed += 1) {
      const generated = generateChat(seed);
      const facts: Record<SeedFact, boolean> = {
        liftedNestedSend: false,
        promotedToolCard: false,
        anchorOnNonLastSlice: false,
        suppressedSpawnOrEdit: false,
        hiddenCodexRetrySlice: false,
        receiptNoticeWithAnchor: false,
        nestedPrefixEditOverlap: generated.hasNestedPrefixEditOverlap,
        homedAcrossSteer: generated.hasHomedAcrossSteer,
        pendingInterview: false,
        decorationOnlySlice: false,
        codexRetryLifecycle: generated.hasCodexRetryLifecycle,
      };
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
        exchangePeers: NO_EXCHANGE_PEERS,
        messages: rendered,
        judgingApprovalIds: new Set(),
      });
      const drawnByApp = new Set(drawn.map((row) => row.id));
      const drawnRowById = new Map(drawn.map((row) => [row.id, row] as const));
      const renderedRowById = new Map(
        rendered.map((row) => [row.id, row] as const),
      );

      const botReactionBlockIds = new Set(
        generated.rawBlocks
          .filter(
            (block) =>
              block["type"] === "tool_call" &&
              block["personReaction"] !== undefined,
          )
          .map((block) => String(block["blockId"])),
      );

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

      const fullRows = checkFullRows({
        seed,
        rawBlocks: generated.rawBlocks,
        descriptors,
        classByRowId,
        drawnByApp,
      });
      unexplainedFull.push(...fullRows.unexplained);
      hiddenFull.push(...fullRows.hidden);
      nestedReactionSlices += fullRows.nestedReactionSlices;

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

      const scanSliceContent = (
        slice: FocusedSliceModel,
        visibleIds: Set<string>,
      ): void => {
        for (const drawnId of slice.drawnIds) {
          if (nestedSendIds.has(drawnId)) facts.liftedNestedSend = true;
        }
        for (const segment of slice.segments) {
          visibleIds.add(segment.id);
          if (segment.kind === "card" && segment.block.type === "tool_call") {
            facts.promotedToolCard = true;
          }
          for (const child of segment.children) {
            visibleIds.add(child.id);
          }
        }
      };
      const scanSliceMarkers = (
        slice: FocusedSliceModel,
        isBeforeLastChunk: boolean,
      ): void => {
        if (slice.manualRungAnchorId === null) return;
        if (isBeforeLastChunk) facts.anchorOnNonLastSlice = true;
        if (
          slice.routingSettledNoticeId !== null &&
          slice.drawnIds.includes(slice.manualRungAnchorId) &&
          slice.drawnIds.includes(slice.routingSettledNoticeId)
        ) {
          facts.receiptNoticeWithAnchor = true;
        }
      };
      const scanTurn = (
        turnModel: ReadonlyMap<number, FocusedSliceModel>,
      ): void => {
        const maxChunk = Math.max(...turnModel.keys());
        const visibleIds = new Set<string>();
        for (const [chunkIndex, slice] of turnModel) {
          scanSliceContent(slice, visibleIds);
          scanSliceMarkers(slice, chunkIndex < maxChunk);
          if (
            generated.harnessId === "codex" &&
            slice.hidden &&
            slice.segments.length === 0
          ) {
            facts.hiddenCodexRetrySlice = true;
          }
        }
        for (const id of suppressibleToolIds) {
          if (!visibleIds.has(id)) facts.suppressedSpawnOrEdit = true;
        }
      };
      for (const turnModel of turns.values()) {
        if (turnModel === "unknown") continue;
        scanTurn(turnModel);
      }

      const checkDrawnSegments = (
        descriptor: TranscriptRowDescriptor,
        sliceModel: FocusedSliceModel,
      ): void => {
        // Per-row unordered set of drawn assistant segment ids.
        const drawnAppRow = drawnRowById.get(descriptor.rowId);
        if (drawnAppRow === undefined || drawnAppRow.role !== "assistant") {
          return;
        }
        const appSegIds = new Set(
          drawnAppRow.segments.map((segment) => segment.id),
        );
        const modelSegIds = new Set(sliceModel.drawnIds);
        const sameSize = appSegIds.size === modelSegIds.size;
        const allMatch =
          sameSize && [...appSegIds].every((id) => modelSegIds.has(id));
        if (!allMatch) {
          mismatches.push(
            `seed=${seed} row=${descriptor.rowId}: drawn segment set mismatch app=${JSON.stringify([...appSegIds])} model=${JSON.stringify([...modelSegIds])}`,
          );
        }
      };

      // Pending and decoration facts checked against rendered (pre-projection) rows.
      const checkRenderedFacts = (
        descriptor: TranscriptRowDescriptor,
        cls: string | undefined,
      ): void => {
        const renderedAppRow = renderedRowById.get(descriptor.rowId);
        if (
          renderedAppRow === undefined ||
          renderedAppRow.role !== "assistant"
        ) {
          return;
        }
        const appPendingIds = renderedAppRow.segments
          .filter(
            (segment) =>
              segment.kind === "interview" &&
              segment.status === "streaming" &&
              !segment.forkedWithoutAnswer,
          )
          .map((segment) => segment.id);
        const appReactionIds = renderedAppRow.segments
          .filter(
            (segment) =>
              segment.kind === "tool" && botReactionBlockIds.has(segment.id),
          )
          .map((segment) => segment.id);
        if (drawnByApp.has(descriptor.rowId)) return;
        if (appPendingIds.length > 0 && cls !== "pending") {
          mismatches.push(
            `seed=${seed} row=${descriptor.rowId}: app has pending interviews ${JSON.stringify(appPendingIds)} but class=${String(cls)}`,
          );
        }
        if (
          appPendingIds.length === 0 &&
          appReactionIds.length > 0 &&
          cls !== "decoration"
        ) {
          mismatches.push(
            `seed=${seed} row=${descriptor.rowId}: app has top-level bot reactions ${JSON.stringify(appReactionIds)} but class=${String(cls)}`,
          );
        }
      };

      for (const descriptor of descriptors) {
        if (descriptor.source.kind !== "assistant-slice") continue;
        const cls = classByRowId.get(descriptor.rowId);
        totalAssistantSlices += 1;
        if (drawnByApp.has(descriptor.rowId)) drawnAssistantSlices += 1;
        if (cls === "none" || cls === "decoration") hiddenAssistantSlices += 1;
        if (cls === "pending") facts.pendingInterview = true;
        if (cls === "decoration") facts.decorationOnlySlice = true;

        const turnModel = turns.get(descriptor.source.turnKey);
        if (turnModel === undefined || turnModel === "unknown") continue;
        const sliceModel = turnModel.get(descriptor.source.chunkIndex);
        if (sliceModel === undefined) continue;

        checkDrawnSegments(descriptor, sliceModel);
        checkRenderedFacts(descriptor, cls);
      }
      for (const fact of SEED_FACTS) {
        if (facts[fact]) seedCounts[fact] += 1;
      }

      const checkDrawnAgreement = (): void => {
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
          if (
            (cls === "none" || cls === "decoration") &&
            drawnByApp.has(rowId)
          ) {
            mismatches.push(
              `seed=${seed} harness=${generated.harnessId} row=${rowId}: class=${cls} but app drew it blocks=${summarizeBlocks(generated.rawBlocks)}`,
            );
          }
        }
      };
      checkDrawnAgreement();
    }

    expect(mismatches).toEqual([]);
    expect(unexplainedFull).toEqual([]);
    expect(hiddenFull).toEqual([]);
    expect(nestedReactionSlices).toBeGreaterThanOrEqual(1);
    expect(totalAssistantSlices).toBeGreaterThan(0);
    expect(drawnAssistantSlices / totalAssistantSlices).toBeGreaterThanOrEqual(
      0.2,
    );
    expect(hiddenAssistantSlices / totalAssistantSlices).toBeGreaterThanOrEqual(
      0.2,
    );
    expect(seedCounts.liftedNestedSend).toBeGreaterThanOrEqual(1);
    expect(seedCounts.promotedToolCard).toBeGreaterThanOrEqual(1);
    expect(seedCounts.anchorOnNonLastSlice).toBeGreaterThanOrEqual(1);
    expect(seedCounts.suppressedSpawnOrEdit).toBeGreaterThanOrEqual(1);
    expect(seedCounts.hiddenCodexRetrySlice).toBeGreaterThanOrEqual(1);
    expect(seedCounts.receiptNoticeWithAnchor).toBeGreaterThanOrEqual(1);
    expect(seedCounts.nestedPrefixEditOverlap).toBeGreaterThanOrEqual(10);
    expect(seedCounts.homedAcrossSteer).toBeGreaterThanOrEqual(20);
    expect(seedCounts.pendingInterview).toBeGreaterThanOrEqual(10);
    expect(seedCounts.decorationOnlySlice).toBeGreaterThanOrEqual(10);
    expect(seedCounts.codexRetryLifecycle).toBeGreaterThanOrEqual(10);
  });

  it("keeps stamped proposals, dashboard previews and created sandboxes in the full and reduced Focused view", () => {
    const triggerProposal = (dismissed: boolean) => ({
      catalogueId: "sentry",
      scopeKey: "project:checkout-web",
      scopeLabel: "checkout-web",
      eventKind: "issue.created",
      filters: { levels: ["fatal"] },
      reason: "Private trigger reason",
      installSnapshot: { state: "connected", installKeys: ["install-1"] },
      dismissed,
    });
    const connectorProposal = (dismissed: boolean) => ({
      catalogueId: "github",
      reason: "Private connector reason",
      dismissed,
    });
    const deferredTriggerProposal = (state: "waiting" | "dismissed") => ({
      catalogueId: "sentry",
      scopeKey: "project:checkout-web",
      eventKind: "issue.created",
      filters: { levels: ["fatal"] },
      reason: "Private deferred reason",
      state,
    });
    const setupProposal = {
      versionId: "00000000-0000-4000-8000-000000000001",
      environmentId: "environment-1",
      repositories: [{ owner: "traycerai", repo: "traycer" }],
    };
    const mixedSetupProposal = {
      versionId: "00000000-0000-4000-8000-000000000002",
      environmentId: "environment-private",
      repositories: [
        { owner: "traycerai", repo: "PRIVATE-MIXED-SETUP-DETAIL" },
      ],
    };
    const dashboardChange = (more: readonly RawBlock[]) => ({
      kind: "fields",
      entries: [{ key: "action", label: "Action", value: "change" }, ...more],
    });
    const secretRequest = {
      requestId: "req-secret-setup",
      input: null,
      secret: { name: "API_TOKEN", reason: "Connect the service" },
      settlement: null,
    };
    const sandbox = {
      sandboxId: "sandbox-1",
      hostId: "host-1",
      name: "Sandbox",
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
    };
    function calls(nested: boolean) {
      const where = nested ? "nested" : "top";
      const call = (id: string, toolName: string, stamp: RawBlock) => ({
        blockId: id + "-" + where,
        type: "tool_call",
        status: "completed",
        timestamp: nested ? 57 : 51,
        toolName,
        error: null,
        parentBlockId: nested ? "proposal-child" : null,
        inputSummary: "PRIVATE-FULL-INPUT",
        inputDetail: { kind: "command", command: "PRIVATE-COMMAND" },
        progress: "PRIVATE-PROGRESS",
        ...stamp,
      });
      return [
        call("raw-trigger", "traycer_propose_trigger", {}),
        call("trigger", "traycer_propose_trigger", {
          triggerProposal: triggerProposal(nested),
        }),
        call("trigger-line", "traycer_propose_trigger", {
          connectorLine: {
            kind: "receiver",
            provider: "sentry",
            receiver: { chatId: "worker-1", name: "Sentry triage" },
          },
        }),
        call("deferred", "traycer_propose_trigger", {
          deferredTriggerProposal: deferredTriggerProposal(
            nested ? "dismissed" : "waiting",
          ),
        }),
        call("connector", "traycer_propose_connector", {
          connectorProposal: connectorProposal(!nested),
        }),
        call("setup", "Propose", { sandboxSetupProposal: setupProposal }),
        call("mixed", "Propose", {
          sandboxSetupProposal: mixedSetupProposal,
          request: {
            ...secretRequest,
            requestId: secretRequest.requestId + "-" + where,
          },
        }),
        call("raw-setup", "Propose", {}),
        call("sandbox", "CreateSandbox", { sandbox }),
        call("raw-sandbox", "CreateSandbox", { sandbox: null }),
        call("image", "image_generation", { sandbox }),
        call("raw-connector", "traycer_propose_connector", {}),
        call("dashboard", "mcp__traycer_a2a__traycer_dashboard", {
          inputDetail: dashboardChange([
            { key: "requestId", label: "Request", value: "request-1" },
            { key: "edits", label: "Edits", value: "PRIVATE-EDITS" },
          ]),
        }),
        call("raw-dashboard", "mcp__traycer_a2a__traycer_dashboard", {
          inputDetail: dashboardChange([]),
        }),
      ];
    }
    const assistant = messageSchema.parse({
      role: "assistant",
      messageId: "m-t-proposals",
      sender: agentSender("claude"),
      blocks: [
        ...calls(false),
        {
          blockId: "proposal-card",
          status: "completed",
          timestamp: 56,
          type: "subagent",
          name: "helper",
          task: "work",
          progressUpdates: [],
          result: null,
          spawnToolCallId: null,
        },
        {
          type: "subagent",
          blockId: "proposal-child",
          parentBlockId: "proposal-card",
          status: "completed",
          timestamp: 56,
          name: null,
          task: "PRIVATE-SUBAGENT-TASK",
          progressUpdates: [],
          result: null,
        },
        ...calls(true),
      ],
      startedAt: 50,
      timestamp: 70,
      turnId: "t-proposals",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
    });
    const messages = [makeUserMessage("m-user-0", false, 10), assistant];
    const input: RenderedMessagesInput = {
      messages,
      events: [],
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
    function renderTurn(source: RenderedMessagesInput) {
      const { result, unmount } = renderHook(() =>
        useRenderedMessages(source, DISPLAY_CONTEXT),
      );
      const drawn = projectCourierTranscript({
        exchangePeers: NO_EXCHANGE_PEERS,
        messages: result.current,
        judgingApprovalIds: new Set(),
      });
      unmount();
      const row = drawn.find((message) => message.role === "assistant");
      if (!row || row.role !== "assistant")
        throw new Error("missing proposal row");
      return row;
    }
    const expected = [
      "trigger-top",
      "trigger-line-top",
      "deferred-top",
      "connector-top",
      "setup-top",
      "mixed-top",
      "sandbox-top",
      "dashboard-top",
      "trigger-nested",
      "trigger-line-nested",
      "deferred-nested",
      "connector-nested",
      "setup-nested",
      "sandbox-nested",
      "dashboard-nested",
    ];
    const view = renderHook(
      (props: RenderedMessagesInput) =>
        useRenderedMessages(props, DISPLAY_CONTEXT),
      { initialProps: input },
    );
    function deferredState() {
      return view.result.current.flatMap((row) =>
        row.role === "assistant"
          ? row.segments.flatMap((segment) =>
              segment.kind === "tool" && segment.id === "deferred-top"
                ? [segment.deferredTriggerProposal?.state]
                : [],
            )
          : [],
      );
    }
    expect(deferredState()).toEqual(["waiting"]);
    if (assistant.role !== "assistant") throw new Error("missing assistant");
    const settled = {
      ...assistant,
      blocks: assistant.blocks.map((block) =>
        block.type === "tool_call" &&
        block.blockId === "deferred-top" &&
        block.deferredTriggerProposal !== undefined
          ? {
              ...block,
              deferredTriggerProposal: {
                ...block.deferredTriggerProposal,
                state: "disconnected" as const,
              },
            }
          : block,
      ),
    };
    view.rerender({ ...input, messages: [messages[0], settled] });
    expect(deferredState()).toEqual(["disconnected"]);
    view.unmount();
    const appRow = renderTurn(input);
    expect(appRow.segments.map((segment) => segment.id)).toEqual(expected);
    const descriptors = projectTranscriptRows({
      messages,
      events: [],
      activeTurnId: null,
      chatId: "chat-1",
    });
    const { classes, checked } = focusedRowClasses(descriptors, messages, []);
    expect(BOTS_VIEW_RULE_VERSION).toBe(13);
    expect(
      classes[
        descriptors.findIndex((descriptor) => descriptor.rowId === appRow.id)
      ],
    ).toBe("drawn");
    const turnKey = "t-proposals";
    const turn = checked.get(turnKey);
    if (!turn || turn === "unknown")
      throw new Error("unclassified proposal turn");
    expect(turn.models.get(0)?.drawnIds).toEqual(expected);
    const reduced = focusedTurnBody({ ...turn, turnKey, live: false });
    if ("declined" in reduced) throw new Error(reduced.declined);
    expect(reduced.slices.get(0)?.partIds).toEqual(expected);
    const copied = renderTurn({
      ...input,
      messages: reduced.records.map((record) => messageSchema.parse(record)),
    });
    expect(copied.segments.map((segment) => segment.id)).toEqual(expected);
    for (const row of [appRow, copied]) {
      expect(row.segments.map(courierSegmentTime)).toEqual([
        51,
        51,
        51,
        51,
        51,
        null,
        51,
        51,
        57,
        57,
        57,
        57,
        null,
        null,
        57,
      ]);
      for (const parentId of [null, "proposal-child"]) {
        const where = parentId === null ? "top" : "nested";
        expect(row.segments).toContainEqual(
          expect.objectContaining({
            id: "setup-" + where,
            parentId,
            sandboxSetupProposal: setupProposal,
          }),
        );
        expect(row.segments).toContainEqual(
          expect.objectContaining({
            id: "sandbox-" + where,
            parentId,
            sandbox,
          }),
        );
      }
      const mixed = row.segments.find((segment) => segment.id === "mixed-top");
      if (!mixed) throw new Error("missing top mixed secret request");
      expect(mixed).toEqual(
        expect.objectContaining({
          parentId: null,
          request: { ...secretRequest, requestId: "req-secret-setup-top" },
        }),
      );
      expect(mixed).not.toHaveProperty("sandboxSetupProposal");
    }
    const serialized = JSON.stringify(reduced.records);
    expect(serialized).not.toContain("PRIVATE-");
    expect(serialized).not.toContain("Private connector reason");
    expect(serialized).not.toContain("Private trigger reason");
    expect(serialized).not.toContain("Private deferred reason");
  });

  it("homes a nested send across a steer onto part 0 in both the GUI and focusedRowClasses", () => {
    const steerUser = makeUserMessage("m-fixed-steer", true, 60);
    const assistant = messageSchema.parse({
      role: "assistant",
      messageId: "m-t-fixed-home",
      sender: agentSender("claude"),
      blocks: [
        {
          blockId: "card-fixed",
          status: "completed",
          timestamp: 55,
          type: "subagent",
          name: "helper",
          task: "work",
          progressUpdates: [],
          result: null,
          spawnToolCallId: null,
        },
        {
          blockId: "steer-fixed",
          status: "completed",
          timestamp: 60,
          type: "steer",
          queueItemId: "q-fixed",
          messageId: "m-fixed-steer",
          content: PLAIN_DOC,
          mode: "safe_point",
          sender: agentSender("claude"),
        },
        {
          blockId: "send-homed",
          status: "completed",
          timestamp: 70,
          type: "tool_call",
          toolName: "traycer_send_message",
          error: null,
          parentBlockId: "card-fixed",
          agentMessageSend: {
            receiverAgentId: "person",
            message: "homed reply",
            responseId: null,
            expectReply: false,
          },
        },
      ],
      startedAt: 50,
      timestamp: 80,
      turnId: "t-fixed-home",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
    });
    const messages = [
      makeUserMessage("m-user-0", false, 10),
      steerUser,
      assistant,
    ];

    const input: RenderedMessagesInput = {
      messages,
      events: [],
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
    const drawn = projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages: result.current,
      judgingApprovalIds: new Set(),
    });
    unmount();

    const part0App = drawn.find(
      (row) => row.id === "assistant:t-fixed-home:part:0",
    );
    expect(part0App).toBeDefined();
    expect(part0App?.segments.map((segment) => segment.id)).toEqual([
      "send-homed",
    ]);
    expect(
      drawn.some((row) => row.id === "assistant:t-fixed-home:part:1"),
    ).toBe(false);

    const descriptors = projectTranscriptRows({
      messages,
      events: [],
      activeTurnId: null,
      chatId: "chat-1",
    });
    const { classes, turns } = focusedRowClasses(descriptors, messages, []);
    const classById = new Map(
      descriptors.map((descriptor, index) => [
        descriptor.rowId,
        classes[index],
      ]),
    );
    expect(classById.get("assistant:t-fixed-home:part:0")).toBe("drawn");
    expect(classById.get("assistant:t-fixed-home:part:1")).toBe("none");
    const turnModel = turns.get("t-fixed-home");
    if (turnModel === undefined || turnModel === "unknown") {
      throw new Error("expected slice models for t-fixed-home");
    }
    expect(turnModel.get(0)?.drawnIds).toEqual(["send-homed"]);
    expect(turnModel.get(1)?.drawnIds).toEqual([]);
  });

  it("keeps the card the host wrote for a changed skill, and one a subagent made lifted out of its card, in order in both the GUI's line and focusedRowClasses", () => {
    const stamp = (operation: "update" | "delete", skillId: string) => ({
      operation,
      environmentId: "env-1",
      skillId,
      version: `${skillId}-v2`,
      name: skillId,
      waiting: false,
    });
    const assistant = messageSchema.parse({
      role: "assistant",
      messageId: "m-t-skill",
      sender: agentSender("claude"),
      blocks: [
        {
          blockId: "prose",
          status: "completed",
          timestamp: 51,
          type: "text",
          text: "agent prose",
          providerNotice: null,
        },
        {
          blockId: "skill-top",
          status: "completed",
          timestamp: 52,
          type: "tool_call",
          toolName: "traycer_save_skill",
          error: null,
          skillChange: stamp("update", "notes"),
        },
        {
          blockId: "card-skill",
          status: "completed",
          timestamp: 53,
          type: "subagent",
          name: "helper",
          task: "work",
          progressUpdates: [],
          result: null,
          spawnToolCallId: null,
        },
        {
          blockId: "skill-nested",
          status: "completed",
          timestamp: 54,
          type: "tool_call",
          toolName: "traycer_delete_skill",
          error: null,
          parentBlockId: "card-skill",
          skillChange: stamp("delete", "drafts"),
        },
        {
          blockId: "nested-prose",
          status: "completed",
          timestamp: 55,
          type: "text",
          text: "subagent prose",
          providerNotice: null,
          parentBlockId: "card-skill",
        },
      ],
      startedAt: 50,
      timestamp: 60,
      turnId: "t-skill",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
    });
    const messages = [makeUserMessage("m-user-0", false, 10), assistant];

    const input: RenderedMessagesInput = {
      messages,
      events: [],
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
    const drawn = projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages: result.current,
      judgingApprovalIds: new Set(),
    });
    unmount();

    const appRow = drawn.find((row) => row.role === "assistant");
    // The app draws the two as one line, on the first card's segment.
    expect(
      appRow?.segments.map((segment) =>
        courierSkillChangesOf(segment)?.map(({ skillId }) => skillId),
      ),
    ).toEqual([["notes", "drafts"]]);

    const descriptors = projectTranscriptRows({
      messages,
      events: [],
      activeTurnId: null,
      chatId: "chat-1",
    });
    const { classes, turns } = focusedRowClasses(descriptors, messages, []);
    const classById = new Map(
      descriptors.map((descriptor, index) => [
        descriptor.rowId,
        classes[index],
      ]),
    );
    expect(classById.get(appRow?.id ?? "")).toBe("drawn");
    const turnModel = turns.get("t-skill");
    if (turnModel === undefined || turnModel === "unknown") {
      throw new Error("expected slice models for t-skill");
    }
    expect(turnModel.get(0)?.drawnIds).toEqual(["skill-top", "skill-nested"]);
  });

  const running = ["setup.running", "repo-a"] as const;
  const failed = ["setup.failed", "repo-a"] as const;
  const succeeded = ["setup.succeeded", "repo-a"] as const;
  const cancelled = ["setup.cancelled", "repo-a"] as const;
  const missing = ["worktree.missing", "repo-a"] as const;

  it.each<
    readonly [
      string,
      ReadonlyArray<readonly [string, string]>,
      ReadonlyArray<"drawn" | "none">,
    ]
  >([
    ["running", [running], ["none"]],
    ["failed", [running, failed], ["drawn"]],
    ["failed then retried", [running, failed, running], ["drawn"]],
    [
      "failed, retried, failed again",
      [running, failed, running, failed],
      ["drawn"],
    ],
    [
      "failed, retried, then succeeded",
      [running, failed, running, succeeded],
      ["none"],
    ],
    ["failed then cancelled", [running, failed, cancelled], ["none"]],
    [
      "failed, cancelled, then run again",
      [running, failed, cancelled, running],
      ["none"],
    ],
    [
      "one repository retried to success and another on its first run",
      [running, ["setup.running", "repo-b"], failed, running, succeeded],
      ["none"],
    ],
    ["succeeded", [running, succeeded], ["none"]],
    [
      "one repository failed and another running",
      [running, ["setup.running", "repo-b"], failed],
      ["drawn"],
    ],
    ["failed then closed", [running, failed, missing], ["none"]],
    [
      "failed, retried, then closed",
      [running, failed, running, missing],
      ["none"],
    ],
    [
      "failed, closed, then a new window",
      [running, failed, missing, running],
      ["none", "none"],
    ],
  ])(
    "draws a setup row exactly when its class is drawn: %s",
    (_name, steps, expected) => {
      const messages = [makeUserMessage("m-user-0", false, 10)];
      const events = steps.map(([type, workspacePath], index): ChatEvent => ({
        ...makeEvent(`e-setup-${index}`, type, "t-setup", 20 + index),
        turnId: null,
        metadata: { workspacePath },
      }));
      const input: RenderedMessagesInput = {
        messages,
        events,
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
      const drawnByApp = new Set(
        projectCourierTranscript({
          exchangePeers: NO_EXCHANGE_PEERS,
          messages: rendered,
          judgingApprovalIds: new Set(),
        }).map((row) => row.id),
      );

      const descriptors = projectTranscriptRows({
        messages,
        events,
        activeTurnId: null,
        chatId: "chat-1",
      });
      const { classes } = focusedRowClasses(descriptors, messages, events);
      const setupRows = descriptors.flatMap((descriptor, index) =>
        descriptor.source.kind === "setup-card"
          ? [{ rowId: descriptor.rowId, rowClass: classes[index] }]
          : [],
      );

      expect(setupRows.map((row) => row.rowClass)).toEqual(expected);
      expect(rendered.map((row) => row.id)).toEqual(
        expect.arrayContaining(setupRows.map((row) => row.rowId)),
      );
      expect(setupRows.map((row) => drawnByApp.has(row.rowId))).toEqual(
        expected.map((rowClass) => rowClass === "drawn"),
      );
    },
  );
});
