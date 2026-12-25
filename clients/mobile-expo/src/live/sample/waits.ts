import {
  applyInterviewSettlement,
  type InterviewSettlement,
} from "@traycer/protocol/host/agent/gui/interview-settlement";
import type {
  RuntimeApprovalDecision,
  RuntimeEvent,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import type {
  ChatApprovalState,
  ChatFileEditApprovalState,
  ChatPendingInterviewState,
  ChatRequest,
  ChatSubscribeWindowedClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatRequestSettlement,
  ContentBlock,
} from "@traycer/protocol/persistence/epic/content-blocks";

/** What waits on the person in a sample chat, as its snapshot carries it. */
export interface SampleOpen {
  /** Asked by a finished turn. The chat goes on while they are open. */
  readonly requests: readonly ChatRequest[];
  /** These three hold the newest turn until the last of them is answered. */
  readonly approvals: readonly ChatApprovalState[];
  readonly fileEdits: readonly ChatFileEditApprovalState[];
  readonly interviews: readonly ChatPendingInterviewState[];
  /** Messages the person sent during the newest turn, which goes on. */
  readonly queued?: readonly string[];
}

export const nothingOpen: SampleOpen = {
  requests: [],
  approvals: [],
  fileEdits: [],
  interviews: [],
};

/** Whether the newest turn is still waiting on the person. */
export function holdsTurn(open: SampleOpen): boolean {
  return (
    open.approvals.length + open.fileEdits.length + open.interviews.length > 0
  );
}

type ClientFrame = ChatSubscribeWindowedClientFrame;
export type DecisionFrame = Extract<
  ClientFrame,
  { kind: "approvalDecision" | "fileEditApprovalDecision" }
>;
export type InterviewFrame = Extract<
  ClientFrame,
  { kind: "interviewAnswer" | "interviewError" }
>;
export type RequestFrame = Extract<
  ClientFrame,
  {
    kind:
      | "requestAnswer"
      | "requestDecide"
      | "requestProvideSecret"
      | "requestSecretSaved";
  }
>;

const decided = {
  allowOnce: "allowedOnce",
  allowInChat: "allowedInChat",
  allowAlways: "allowedAlways",
  deny: "denied",
} as const;

/** How the person's answer settles the request it is for. */
export function settlementOf(frame: RequestFrame): ChatRequestSettlement {
  const settled = { at: Date.now(), by: "owner" as const };
  switch (frame.kind) {
    case "requestAnswer":
      return {
        ...settled,
        outcome: frame.answers === null ? "skipped" : "answered",
        answers: frame.answers ?? [],
        note: null,
      };
    case "requestDecide":
      return {
        ...settled,
        outcome: decided[frame.decision],
        answers: [],
        note: frame.note,
      };
    case "requestProvideSecret":
      return {
        ...settled,
        outcome: frame.value === null ? "declined" : "provided",
        answers: [],
        note: null,
      };
    case "requestSecretSaved":
      return { ...settled, outcome: "provided", answers: [], note: null };
  }
}

type AskingBlock = Extract<
  ContentBlock,
  { type: "tool_call" | "approval" | "file_change" }
>;
type Asking = AskingBlock & {
  request: NonNullable<AskingBlock["request"]>;
};

function isFor(requestId: string) {
  return (block: ContentBlock): block is Asking =>
    (block.type === "tool_call" ||
      block.type === "approval" ||
      block.type === "file_change") &&
    block.request?.requestId === requestId;
}

/** Whether one of `blocks` asked for this request. */
export function asksFor(
  blocks: readonly ContentBlock[],
  requestId: string,
): boolean {
  return blocks.some(isFor(requestId));
}

/** `blocks` with the settlement on the one that asked. */
export function withSettlement(
  blocks: readonly ContentBlock[],
  requestId: string,
  settlement: ChatRequestSettlement,
): ContentBlock[] {
  const asked = isFor(requestId);
  return blocks.map((block) =>
    asked(block)
      ? { ...block, request: { ...block.request, settlement } }
      : block,
  );
}

/** What a decision does to the call or edit that `block` asked about. */
export function decisionEvent(
  block: ContentBlock,
  decision: RuntimeApprovalDecision,
): RuntimeEvent {
  const { blockId } = block;
  const timestamp = Date.now();
  if (block.type !== "file_change")
    return { type: "approval.resolved", blockId, timestamp, decision };
  return {
    type: "file_change.completed",
    blockId,
    timestamp,
    filePath: block.filePath,
    operation: block.operation,
    diffSource: "none",
    beforeHash: null,
    afterHash: null,
    additions: block.additions,
    deletions: block.deletions,
    reason: decision.approved ? "not_intercepted" : "denied",
  };
}

/** `blocks` with one question answered or skipped. */
export function withInterview(
  blocks: readonly ContentBlock[],
  blockId: string,
  settlement: InterviewSettlement,
): ContentBlock[] {
  return blocks.map((block) =>
    block.type === "interview" && block.blockId === blockId
      ? { ...block, ...applyInterviewSettlement(block, settlement).patch }
      : block,
  );
}
