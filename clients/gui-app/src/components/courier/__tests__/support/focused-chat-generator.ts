import { PERMISSION_WAITING_REASON_OPENING } from "@traycer/protocol/host/agent/gui/subscribe";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  RETRY_IN_PROGRESS_ERROR_CODE,
  RETRY_RECOVERED_ERROR_CODE,
} from "@traycer/protocol/host/agent/gui/retry-feedback";
import { UNCHECKED_COMMAND_NOTICE_PREFIX } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { SIBLING, WORKER } from "./focused-turn-fixtures";

export const PERSON_SENDER = { type: "user", userId: "u-1" } as const;

export const PLAIN_DOC = {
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

export const ARTIFACT_STAMP = {
  artifactId: "art-1",
  title: "Report",
  manifest: { files: {}, capturedAt: 10 },
  originChatId: "chat-1",
};

export const REACTION_STAMP = { messageId: "m-user-0", emoji: "\u{1F44D}" };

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

export type RawBlock = Record<string, unknown>;

export function agentSender(harnessId: "claude" | "codex") {
  return {
    type: "agent",
    harnessId,
    agentId: "agent-1",
    displayName: "Bot",
    reply: { expectsReply: false },
    inReplyTo: null,
  } as const;
}

export function makeUserMessage(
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

export function makeEvent(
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

export interface GeneratedChat {
  readonly seed: number;
  readonly harnessId: "claude" | "codex";
  readonly messages: readonly Message[];
  readonly events: readonly ChatEvent[];
  readonly rawBlocks: readonly RawBlock[];
  readonly hasNestedPrefixEditOverlap: boolean;
  readonly hasHomedAcrossSteer: boolean;
  readonly hasCodexRetryLifecycle: boolean;
}

export function generateChat(seed: number): GeneratedChat {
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

  const steerSender = (unsigned: boolean, fromAgent: boolean) => {
    if (unsigned) return null;
    return fromAgent ? agentSender(harnessId) : PERSON_SENDER;
  };

  const pushSteer = (): void => {
    const qId = nextId("q");
    const isRequestAnswer = rng.chance(0.2);
    const fromAgent = isRequestAnswer ? true : rng.chance(0.45);
    // A block from before it carried its sender, its record kept or lost.
    const unsigned = !isRequestAnswer && rng.chance(0.2);
    const orphaned = !isRequestAnswer && rng.chance(0.2);
    const msgId = isRequestAnswer ? `request-answer:${qId}` : nextId("m-steer");
    const steerTs = nextTs();
    if (!orphaned) {
      messages.push(makeUserMessage(msgId, fromAgent, steerTs));
    }
    rawBlocks.push(
      base("steer", nextId("steer"), {
        queueItemId: qId,
        messageId: msgId,
        content: PLAIN_DOC,
        mode: "safe_point",
        sender: steerSender(unsigned, fromAgent),
      }),
    );
  };

  const pushAgentSend = (): void => {
    const receiverAgentId = rng.pick([SIBLING, WORKER]);
    const blockId = nextId("asend");
    const outcome = rng.pick([
      "reached",
      "refused",
      "undelivered",
      "open",
    ] as const);
    rawBlocks.push(
      base("tool_call", blockId, {
        toolName: "traycer_send_message",
        error: outcome === "refused" ? "PRIVATE refusal" : null,
        ...(outcome === "refused" ? { status: "errored" } : {}),
        ...(outcome === "open" ? { status: "streaming" } : {}),
        agentMessageSend: {
          receiverAgentId,
          message: "PRIVATE to an agent",
          responseId: null,
          expectReply: false,
        },
        agentMessageReceipt:
          outcome === "reached"
            ? { receiverAgentId, messageId: `received-${blockId}` }
            : null,
        agentMessageDelivery:
          outcome === "undelivered"
            ? { targetHostId: "host-2", eventId: "event-2", state: "failed" }
            : null,
      }),
    );
  };

  // A page card the host wrote late, stamped with an earlier time.
  const pushLateCard = (): void => {
    const blockId = nextId("page");
    rawBlocks.push(
      base("artifact_operation", blockId, {
        timestamp: 100 + rng.int(Math.max(1, ts - 100)),
        operation: "create",
        kind: "html",
        artifactId: blockId,
        title: "Page",
        beforeHash: null,
        afterHash: null,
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
    pushAgentSend,
    pushAgentSend,
    pushAgentSend,
    pushLateCard,
  ];

  const pushBlock = (): void => {
    blockPushers[rng.int(blockPushers.length)]();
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
  } else if (shape === 6) {
    // The settled routing card: its notice beside the error it absorbs.
    rawBlocks.push(
      base("text", nextId("rnotice"), {
        text: "",
        providerNotice: RECEIPT_NOTICE,
      }),
      base("error", nextId("err"), {
        message: "boom",
        recoverable: true,
        code: null,
        failure: FAILURE_DETAIL,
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
