import { z } from "zod";
import { canCarryDeferredTrigger } from "@traycer/protocol/persistence/epic/connector-proposal";
import type {
  InterviewErroredEvent,
  InterviewResolvedEvent,
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimePlanAction,
  RuntimePlanStep,
  RuntimeTodoItem,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import type {
  ApprovalDecision as PersistenceApprovalDecision,
  ContentBlock,
  InterviewBlock,
  ParsedTaskTodoPersisted,
  PlanAction,
  PlanStep,
  ToolInputDetail,
  TodoItem,
  ToolCallQuotedPersonMessage,
  ToolCallPersonReaction,
  ToolCallNextSteps,
  ToolCallSkillChange,
  WorkflowActivityEntry,
  WorkflowMeta,
} from "@traycer/protocol/persistence/epic/schemas";
import {
  applyInterviewSettlement,
  isInterviewBlockSettled,
  type InterviewSettlement,
} from "@traycer/protocol/host/agent/gui/interview-settlement";
import { codexTraycerCommand } from "@traycer/protocol/host/agent/gui/codex-traycer-command";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { openContentBlockSchema } from "@traycer/protocol/persistence/epic/open-harness-records";
import { typedCommand } from "@traycer/protocol/host/agent/gui/shell-invocation";
import {
  isTaskTodoToolName,
  parseTaskTodoToolPayloads,
} from "@traycer/protocol/host/agent/gui/task-todo-tools";

import type {
  OpenContentBlock,
  OpenPlanBlock,
  OpenProviderNoticeMetadata,
  OpenRuntimeEvent,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";

// TWO signatures on every exported block function below, one body. The host
// feeds closed records and gets closed records back; a `chat.subscribe@1.22`
// client feeds open ones (`open-harness-wire.ts`) - a `plan.delta` from a
// harness it cannot name becomes a plan block naming it - and gets open ones
// back. The body is typed open, and the closed signature is sound because the
// body never introduces a harness id its input did not carry: every id it
// writes into a block is read off the event or the block beside it.
export interface TurnContentState {
  readonly blocks: ContentBlock[];
  readonly blocksVersion: number;
}
export interface OpenTurnContentState {
  readonly blocks: OpenContentBlock[];
  readonly blocksVersion: number;
}

/**
 * Finds a block by ID and type using a type predicate callback,
 * returning a narrowed result without any assertion.
 */
function findBlockOfType<T extends OpenContentBlock["type"]>(
  blocks: OpenContentBlock[],
  blockId: string,
  type: T,
): Extract<OpenContentBlock, { type: T }> | undefined {
  return blocks.find(
    (b): b is Extract<OpenContentBlock, { type: T }> =>
      b.blockId === blockId && b.type === type,
  );
}

/**
 * Replaces the block of `updated`'s TYPE under `blockId`, and no other.
 *
 * Every caller found its `existing` block by id AND type, and the type is part
 * of the match here for the same reason: one id can name two blocks. An ACP
 * permission is named after the call it gates and arrives after that call's
 * frame; Codex falls back to a command's `itemId` for its approval. Matching on
 * the id alone let resolving the approval overwrite the tool row (and a
 * command's completion overwrite its approval), drawing one block twice and
 * losing the other.
 */
function replaceBlock(
  blocks: OpenContentBlock[],
  blockId: string,
  updated: OpenContentBlock,
): OpenContentBlock[] {
  return blocks.map((b) =>
    b.blockId === blockId && b.type === updated.type ? updated : b,
  );
}

/**
 * The canonical-settlement fields of a brand-new interview block, at their
 * "nothing has happened yet" values.
 *
 * Written once here so every construction site in this file starts from the
 * same baseline - a missed field would type-check as an incomplete block only
 * where the schema demands it, and would silently diverge in the shapes the
 * reducer reads.
 */
function emptyInterviewBlockFacts(): Pick<
  InterviewBlock,
  | "answers"
  | "error"
  | "outcome"
  | "draftAnswers"
  | "settlement"
  | "diagnostics"
  | "delivery"
  | "settlementExtensions"
> {
  return {
    answers: [],
    error: null,
    outcome: null,
    draftAnswers: [],
    settlement: null,
    diagnostics: [],
    delivery: null,
    settlementExtensions: {},
  };
}

/**
 * A replay-safe settlement id for a RUNTIME-originated settlement.
 *
 * ARCHITECTURAL CONSTRAINT, stated rather than papered over: the runtime
 * interview events carry NO identity of their own.
 * `InterviewResolvedEvent`/`InterviewErroredEvent` are `{ blockId, timestamp,
 * parentBlockId, type }` plus their payload - there is no event id to key
 * settlement on. So this derives one from everything that does identify the
 * event, and the derivation has a known collision: two DISTINCT runtime events
 * of the same kind, for the same block, in the same millisecond produce the
 * same id, and the reducer reads the second as a replay of the first.
 *
 * That collision is contained rather than fixed, and deliberately not hidden
 * behind a random id. A random id would make every replay - hydration,
 * reconciliation, a reconnect re-delivering the same event - look like a NEW
 * settlement, which is a permanent correctness bug traded for a
 * same-millisecond edge case. The containment is the reducer's authority
 * rules: a colliding second event cannot install its own answers over a
 * canonical winner in any case (see `applyInterviewSettlement`'s payload
 * gating), so the observable loss is limited to a distinct diagnostic code
 * that lands in the same millisecond as its twin.
 *
 * The real fix is an id on the event itself, which is a change to the
 * runtime-event contract (a new `chat.subscribe` minor and an adapter
 * obligation), not something this function can invent. Until then, a
 * host-originated settlement supplies its own durable id and never comes here
 * - which is the path every user-visible settlement actually takes.
 */
function runtimeSettlementId(
  event: InterviewResolvedEvent | InterviewErroredEvent,
): string {
  return `runtime:${event.type}:${event.blockId}:${event.timestamp}`;
}

function applyRuntimeInterviewSettlement(
  blocks: OpenContentBlock[],
  event: InterviewResolvedEvent | InterviewErroredEvent,
  settlement: InterviewSettlement,
): OpenContentBlock[] {
  const existing = findBlockOfType(blocks, event.blockId, "interview");
  // A settlement can arrive for a block this accumulator never saw requested
  // (a resumed session, a detached interview whose request block was trimmed).
  // Reducing against a synthetic empty block keeps that path on the same rules
  // as every other, instead of a second hand-written block literal.
  const base: InterviewBlock = existing ?? {
    ...emptyInterviewBlockFacts(),
    type: "interview",
    blockId: event.blockId,
    parentBlockId: event.parentBlockId,
    status: "streaming",
    timestamp: event.timestamp,
    toolName: null,
    title: null,
    description: null,
    questions: [],
    metadata: null,
  };

  const { changed, patch } = applyInterviewSettlement(base, settlement);
  const metadata = event.metadata ?? base.metadata;
  if (existing !== undefined && !changed && metadata === existing.metadata) {
    return blocks;
  }

  const updated: InterviewBlock = { ...base, ...patch, metadata };
  return existing === undefined
    ? [...blocks, updated]
    : replaceBlock(blocks, event.blockId, updated);
}

/**
 * Resolve the owner (parent) block id for a block being created or updated.
 * Prefer the event's own `parentBlockId`; fall back to any value the existing
 * block already carries so a later lifecycle event (e.g. `file_change.completed`
 * arriving with the parent after a parent-less `file_change.started`) can adopt
 * it without dropping it. Absent on both ⇒ top-level (null).
 */
function resolveParentBlockId(
  event: { parentBlockId?: string | null },
  existing: { parentBlockId?: string | null } | undefined,
): string | null {
  if (event.parentBlockId !== undefined) return event.parentBlockId;
  return existing?.parentBlockId ?? null;
}

// Terminal status applied to an ACTION block (tool_call / command / file_change
// / subagent) that was still "streaming" when the turn ended. A normal finish
// completes it; a user Stop interrupts it; a steer-restart supersedes it.
// `text`/`reasoning` are content (a partial thought is not a failed action) and
// are always finalized as "completed".
export type FinalizedActionStatus = "completed" | "interrupted" | "superseded";

/** The block's `personReaction` key: present only when there is one. */
function withPersonReaction(reaction: ToolCallPersonReaction | undefined): {
  personReaction?: ToolCallPersonReaction;
} {
  return reaction === undefined ? {} : { personReaction: reaction };
}

/** The block's `quotedPersonMessage` key: present only when there is one. */
function withQuotedPersonMessage(
  quote: ToolCallQuotedPersonMessage | undefined,
): { quotedPersonMessage?: ToolCallQuotedPersonMessage } {
  return quote === undefined ? {} : { quotedPersonMessage: quote };
}

/** The block's `nextSteps` key: present only when there are some. */
function withNextSteps(steps: ToolCallNextSteps | undefined): {
  nextSteps?: ToolCallNextSteps;
} {
  return steps === undefined ? {} : { nextSteps: steps };
}

/** The block's `skillChange` key: present only when there is one. */
function withSkillChange(change: ToolCallSkillChange | undefined): {
  skillChange?: ToolCallSkillChange;
} {
  return change === undefined ? {} : { skillChange: change };
}

type OutsideStamps = Pick<
  Extract<RuntimeEvent, { type: "tool_call.completed" }>,
  "connectorPost" | "connectorLine" | "answersEvent"
>;

/** The outside message a block answers, only when there is one. */
function withAnswersEvent(
  answersEvent: OutsideStamps["answersEvent"],
): Pick<OutsideStamps, "answersEvent"> {
  return answersEvent === undefined ? {} : { answersEvent };
}

/**
 * What the call did in a conversation outside Traycer: each key only when there
 * is one. A `checking` that arrives after its post was confirmed changes
 * nothing.
 */
function withOutsideStamps(
  stamps: OutsideStamps,
  known: OutsideStamps["connectorPost"],
): OutsideStamps {
  const late =
    known?.status === "posted" &&
    stamps.connectorPost?.status === "checking" &&
    known.sendId === stamps.connectorPost.sendId;
  return {
    ...(stamps.connectorPost === undefined || late
      ? {}
      : { connectorPost: stamps.connectorPost }),
    ...(stamps.connectorLine === undefined
      ? {}
      : { connectorLine: stamps.connectorLine }),
    ...withAnswersEvent(stamps.answersEvent),
  };
}

// THE single rule for how a turn's terminal outcome maps to the status its
// still-open action blocks adopt. Every layer that has to finalize in-flight
// blocks (this accumulator, the host's `finishActiveTurn` belt, the GUI
// materialization net) routes through here so they can never diverge: a clean
// finish completes, a steer-restart supersedes, anything else interrupts.
export function resolveFinalizedActionStatus(
  terminalKind: "completed" | "stopped" | "interrupted",
  isSteerRestart: boolean,
): FinalizedActionStatus {
  if (terminalKind === "completed") return "completed";
  if (terminalKind === "stopped") return "interrupted";
  // interrupted: a steer-restart supersedes in-flight work; any other
  // interruption (error cascade, etc.) cut it off → interrupted.
  return isSteerRestart ? "superseded" : "interrupted";
}

// Map a terminal turn EVENT to the finalized action status (thin adapter over
// `resolveFinalizedActionStatus`).
export function finalizeStatusForTerminalEvent(
  event: Extract<
    OpenRuntimeEvent,
    { type: "turn.completed" | "turn.stopped" | "turn.interrupted" }
  >,
): FinalizedActionStatus {
  const kind =
    event.type === "turn.completed"
      ? "completed"
      : event.type === "turn.stopped"
        ? "stopped"
        : "interrupted";
  return resolveFinalizedActionStatus(
    kind,
    event.type === "turn.interrupted" && event.code === "STEER_RESTART",
  );
}

// Force-finalize blocks still "streaming" when a turn ends (completed / stopped
// / interrupted). A finished turn leaves nothing in flight, so any block whose
// terminal event was never delivered - e.g. a sub-agent or an in-progress file
// edit when the user hits Stop - would otherwise render "in progress" forever.
// Covers tool_call, command, file_change, subagent, text, reasoning, … but NOT
// `approval`/`interview`: those are resolved out-of-band (by user input or the
// host's abandon-cleanup, which emits their own terminal events) rather than
// by the turn ending, and their pending UI is driven by separate streams.
// Force-completing a pending interview here would flip it to "completed" for a
// frame before its `interview.errored` cleanup lands.
//
// `actionStatus` is applied to action blocks (tool_call/command/file_change/
// subagent); text/reasoning are always "completed".
export function finalizeStreamingActionBlocks(
  blocks: ContentBlock[],
  timestamp: number,
  actionStatus: FinalizedActionStatus,
): ContentBlock[];
export function finalizeStreamingActionBlocks(
  blocks: OpenContentBlock[],
  timestamp: number,
  actionStatus: FinalizedActionStatus,
): OpenContentBlock[];
export function finalizeStreamingActionBlocks(
  blocks: OpenContentBlock[],
  timestamp: number,
  actionStatus: FinalizedActionStatus,
): OpenContentBlock[] {
  let hasUpdates = false;

  const finalizedBlocks = blocks.map((block) => {
    if (
      block.status === "streaming" &&
      block.type !== "approval" &&
      block.type !== "interview"
    ) {
      hasUpdates = true;
      // For tool_call/command, keep the start timestamp stable. Tool calls also
      // carry immutable `startedAt`; `timestamp` advances only when their own
      // terminal event arrives, which lets background command cards derive a
      // post-completion duration.
      if (block.type === "tool_call" || block.type === "command") {
        return { ...block, status: actionStatus };
      }
      // file_change/subagent are action blocks too, but treat `timestamp` as
      // completion (no live elapsed anchor) - advance it to the turn-end time.
      if (block.type === "file_change" || block.type === "subagent") {
        return { ...block, status: actionStatus, timestamp };
      }
      // A plan left streaming at turn end never received an explicit
      // plan.completed. Flip its block status to completed AND promote
      // planStatus out of "drafting" to the terminal "ready" - otherwise the
      // card shows a frozen "Drafting" spinner forever. Keep the start
      // timestamp (plans carry no live elapsed anchor).
      if (block.type === "plan") {
        return {
          ...block,
          status: "completed" as const,
          planStatus:
            block.planStatus === "drafting" ? "ready" : block.planStatus,
        };
      }
      // A compaction still in flight at turn end never reported a boundary, so
      // it folded nothing. The content fallthrough below would mark it
      // "completed" and the bar would claim a result it never produced - the
      // silent version of a failed compaction, with no error line to contradict
      // it. Compaction is not an action block, so `interrupted`/`superseded` are
      // not in its schema; `errored` is the honest terminal state. No harness
      // leaves a compaction running across a turn end (each yields its own
      // terminal event first), so this only ever fires on a genuine cut-short.
      if (block.type === "compaction") {
        return {
          ...block,
          status: "errored" as const,
          error: block.error ?? "Compaction did not finish",
          timestamp,
        };
      }
      // text/reasoning are content, not actions: a partial thought/sentence is
      // not a failure. Always "completed", with `timestamp` advanced to turn-end
      // so a derived duration ("Thought for Xs") spans first delta → turn end.
      return { ...block, status: "completed" as const, timestamp };
    }

    return block;
  });

  return hasUpdates ? finalizedBlocks : blocks;
}

// Option B (backgrounded work): restore any subagent block, or any background-
// marked tool_call/command block, that `finalizeStreamingActionBlocks` just
// finalized but was "streaming" before, to its pre-finalize (streaming) state.
// Detached work still streaming at a CLEAN turn end outlives the turn that
// spawned it, so its card must keep reading "running" until its OWN completion
// finalizes it (the host's detached execution). Turn-scoped action blocks
// (unmarked tool_call/command, file_change) stay finalized. Only applied on
// `turn.completed` - a stopped/interrupted turn DOES finalize still-running
// detached work.
export function reopenStreamingSubagentBlocks(
  before: ContentBlock[],
  finalized: ContentBlock[],
): ContentBlock[];
export function reopenStreamingSubagentBlocks(
  before: OpenContentBlock[],
  finalized: OpenContentBlock[],
): OpenContentBlock[];
export function reopenStreamingSubagentBlocks(
  before: OpenContentBlock[],
  finalized: OpenContentBlock[],
): OpenContentBlock[] {
  if (finalized === before) return finalized;
  const streamingDetachedIds = streamingDetachedBlockIds(before);
  if (streamingDetachedIds.size === 0) return finalized;
  // By position: one id can name two blocks (see `replaceBlock`), and
  // finalizing keeps every block in its place.
  return finalized.map((block, index) =>
    streamingDetachedIds.has(block.blockId) ? (before[index] ?? block) : block,
  );
}

function streamingDetachedBlockIds(
  blocks: OpenContentBlock[],
): ReadonlySet<string> {
  const ids = new Set(
    blocks
      .filter(
        (block) =>
          block.status === "streaming" &&
          (block.type === "subagent" ||
            (block.type === "tool_call" && block.backgroundTask) ||
            (block.type === "command" && block.backgroundTask)),
      )
      .map((block) => block.blockId),
  );
  if (ids.size === 0) return ids;

  let changed = true;
  while (changed) {
    changed = false;
    blocks.forEach((block) => {
      if (block.status !== "streaming") return;
      const parentBlockId = block.parentBlockId ?? null;
      if (parentBlockId === null) return;
      if (!ids.has(parentBlockId) || ids.has(block.blockId)) return;
      ids.add(block.blockId);
      changed = true;
    });
  }

  return ids;
}

function finalizeBlock(
  blocks: OpenContentBlock[],
  event: {
    readonly blockId: string;
    readonly timestamp: number;
    readonly parentBlockId?: string | null;
  },
  type: "text" | "reasoning",
): OpenContentBlock[] {
  const existing = findBlockOfType(blocks, event.blockId, type);
  if (!existing) {
    return blocks;
  }
  const parentBlockId = resolveParentBlockId(event, existing);
  // Normalized: a block persisted before the key existed has none, and
  // `undefined !== null` would re-finalize it on every replayed completion,
  // restamping `timestamp` and so inflating its "Thought for" duration.
  if (
    existing.status === "completed" &&
    (existing.parentBlockId ?? null) === parentBlockId
  ) {
    return blocks;
  }
  const updated = {
    ...existing,
    status: "completed" as const,
    timestamp: event.timestamp,
    parentBlockId,
  };
  return replaceBlock(blocks, event.blockId, updated);
}

function nullableString(value: string | undefined): string | null {
  return value ?? null;
}

function nullableNumber(value: number | undefined): number | null {
  return value ?? null;
}

// Precomputed, capped display fields for a tool/approval input. The raw harness
// input is never persisted (for Edit/Write/apply_patch it is the full file body,
// the dominant chat-doc bloat); the host stores only the summary line + expand
// body the GUI renders. Computed here, the single block-build chokepoint, so the
// live broadcast and the persisted row carry identical fields.
function toolInputDisplay(
  toolName: string,
  input: unknown,
): { inputSummary: string | null; inputDetail: ToolInputDetail | null } {
  return {
    inputSummary: deriveToolInputSummary(toolName, input),
    inputDetail: deriveToolInputDetail(toolName, input),
  };
}

// A Codex command approval is named, in its input and its description alike,
// by the shell Codex runs it under; the card shows the command its model typed.
// A command run with a Traycer tool is shown as that command too.
export function approvalDisplay(
  toolName: string,
  description: string,
  input: unknown,
): {
  description: string;
  inputSummary: string | null;
  inputDetail: ToolInputDetail | null;
} {
  const traycer = codexTraycerCommand(toolName, description, input);
  if (traycer !== null) {
    const { command, detail, namesHost } = traycer;
    return {
      description: command,
      inputSummary: deriveToolInputSummary(traycer.toolName, { command }),
      inputDetail: namesHost ? detail : { kind: "command", command },
    };
  }
  const typed = typedCommand(toolName, input);
  if (typed === null || typeof input !== "object" || input === null) {
    return { description, ...toolInputDisplay(toolName, input) };
  }
  const named: unknown = Reflect.get(input, "command");
  const namedText = Array.isArray(named) ? named.join(" ") : named;
  return {
    description: description === namedText ? typed : description,
    ...toolInputDisplay(toolName, { ...input, command: typed }),
  };
}

// Task-todo tools (TaskCreate / TaskUpdate / …) carry their todo item(s) in the
// call input; parsed here so the GUI's pinned-todo stack reads structured items
// instead of the (no-longer-persisted) raw input. Null for every other tool.
function taskTodoItemsFromInput(
  toolName: string,
  input: unknown,
): ParsedTaskTodoPersisted[] | null {
  if (!isTaskTodoToolName(toolName)) return null;
  return parseTaskTodoToolPayloads({ toolName, payloads: [input] });
}

// One construction point for a freshly-opened sub-agent block, shared by the
// `subagent.started` open and the `progress`/`completed` orphan fallbacks (a
// block created when its `started` was dropped or arrived out of order), and
// by the `workflow.*` triple's dual-write onto this same block shape. Keeps
// the block shape - and the `type` discriminant - defined once.
function makeSubAgentBlock(fields: {
  blockId: string;
  status: "streaming" | "completed" | "errored";
  timestamp: number;
  parentBlockId: string | null;
  startedAt: number | null;
  name: string | null;
  agentType: string | null;
  task: string | null;
  progressUpdates: string[];
  result: string | null;
  spawnToolCallId: string | null;
  stopped: boolean;
  workflowMeta: WorkflowMeta | null;
}): Extract<OpenContentBlock, { type: "subagent" }> {
  return { type: "subagent", ...fields };
}

function isNewSubagentRun(
  incomingSpawnToolCallId: string | undefined,
  existingSpawnToolCallId: string | null,
): boolean {
  return (
    incomingSpawnToolCallId !== undefined &&
    existingSpawnToolCallId !== null &&
    incomingSpawnToolCallId !== existingSpawnToolCallId
  );
}

// Appends a new workflow activity entry, skipping a consecutive duplicate
// (the same aggregate `task_progress` line can re-arrive on repeated polls
// with no new milestone) so the persisted timeline reads as distinct steps.
function appendWorkflowActivity(
  activity: WorkflowActivityEntry[],
  entry: WorkflowActivityEntry | null,
): WorkflowActivityEntry[] {
  if (entry === null) return activity;
  const last = activity[activity.length - 1];
  if (
    last !== undefined &&
    last.kind === entry.kind &&
    last.text === entry.text
  ) {
    return activity;
  }
  return [...activity, entry];
}

function emptyWorkflowMeta(name: string | null): WorkflowMeta {
  return {
    name: name ?? "",
    intent: null,
    activity: [],
    agentsStarted: null,
    agentsFinished: null,
    totalTokens: null,
  };
}

function nullableMetadata(
  value: Record<string, unknown> | undefined,
): Record<string, unknown> | null {
  return value ?? null;
}

// Sticky-OR with a third "not yet known" state: only an explicit `true` ever
// changes the marker. `existing: null` ("unknown so far") and an `incoming`
// that doesn't confirm either way leave it `null`, rather than collapsing to a
// committed `false` - a later event (the SDK's own retroactive confirmation,
// or simply more of the streamed input parsing) can still resolve it to
// `true`, but nothing ever downgrades a `true` once set.
function mergeBackgroundTaskMarker(
  existing: boolean | null,
  incoming: boolean | undefined,
): boolean | null {
  if (existing === true || incoming === true) return true;
  return existing;
}

function normalizeApprovalDecision(
  decision: RuntimeApprovalDecision,
): PersistenceApprovalDecision {
  return {
    approved: decision.approved,
    reason: decision.reason ?? null,
  };
}

function normalizeTodoItem(item: RuntimeTodoItem): TodoItem {
  return {
    id: item.id ?? null,
    text: item.text,
    status: item.status,
    priority: item.priority ?? null,
    activeForm: item.activeForm ?? null,
  };
}

function normalizePlanStep(step: RuntimePlanStep): PlanStep {
  return {
    id: step.id,
    text: step.text,
    status: step.status,
    activeForm: step.activeForm,
  };
}

function normalizePlanAction(action: RuntimePlanAction): PlanAction {
  return {
    id: action.id,
    label: action.label,
    decision: action.decision,
    variant: action.variant,
  };
}

function findPlanBlock(
  blocks: OpenContentBlock[],
  blockId: string,
  planId: string,
): OpenPlanBlock | undefined {
  return blocks.find(
    (block): block is OpenPlanBlock =>
      block.type === "plan" &&
      (block.blockId === blockId || block.planId === planId),
  );
}

function statusForPlanStatus(
  planStatus: OpenPlanBlock["planStatus"],
): "streaming" | "completed" {
  return planStatus === "drafting" ? "streaming" : "completed";
}

function makePlanBlock(fields: {
  blockId: string;
  status: "streaming" | "completed";
  timestamp: number;
  parentBlockId: string | null;
  planStatus: OpenPlanBlock["planStatus"];
  planId: string;
  source: OpenPlanBlock["source"];
  title: string | null;
  summary: string | null;
  markdownPreview: string;
  fullContentRef: OpenPlanBlock["fullContentRef"];
  steps: PlanStep[];
  actions: PlanAction[];
  approvalId: string | null;
  supersededByPlanId: string | null;
  metadata: Record<string, unknown> | null;
}): OpenPlanBlock {
  return {
    type: "plan",
    harnessId: fields.source.harnessId,
    ...fields,
  };
}

function findResolvedApprovalDecision(
  blocks: OpenContentBlock[],
  approvalId: string | null,
): PersistenceApprovalDecision | undefined {
  if (approvalId === null) return undefined;
  const approval = findBlockOfType(blocks, approvalId, "approval");
  return approval?.decision ?? undefined;
}

function applyApprovalDecisionToPlan(
  block: OpenPlanBlock,
  decision: PersistenceApprovalDecision,
  timestamp: number,
): OpenPlanBlock {
  return {
    ...block,
    status: "completed",
    planStatus: decision.approved ? "approved" : "rejected",
    timestamp,
  };
}

function applyAlreadyResolvedApproval(
  blocks: OpenContentBlock[],
  block: OpenPlanBlock,
  timestamp: number,
): OpenPlanBlock {
  const decision = findResolvedApprovalDecision(blocks, block.approvalId);
  if (decision === undefined) return block;
  return applyApprovalDecisionToPlan(block, decision, timestamp);
}

function updatePlansForApprovalResolution(
  blocks: OpenContentBlock[],
  approvalId: string,
  decision: PersistenceApprovalDecision,
  timestamp: number,
): OpenContentBlock[] {
  let hasUpdates = false;
  const updatedBlocks = blocks.map((block) => {
    if (block.type !== "plan" || block.approvalId !== approvalId) return block;
    hasUpdates = true;
    return applyApprovalDecisionToPlan(block, decision, timestamp);
  });
  return hasUpdates ? updatedBlocks : blocks;
}

function plansShareSupersedeScope(
  left: OpenPlanBlock,
  right: OpenPlanBlock,
): boolean {
  if (left.harnessId !== right.harnessId) return false;
  if (left.source.kind !== right.source.kind) return false;
  if (left.source.sessionId !== null && right.source.sessionId !== null) {
    return left.source.sessionId === right.source.sessionId;
  }
  if (left.source.sessionId !== right.source.sessionId) return false;
  if (left.source.turnId !== null && right.source.turnId !== null) {
    return left.source.turnId === right.source.turnId;
  }
  return false;
}

function supersedeActivePeerPlans(
  blocks: OpenContentBlock[],
  current: OpenPlanBlock,
  timestamp: number,
): OpenContentBlock[] {
  if (
    current.planStatus !== "ready" &&
    current.planStatus !== "awaiting_approval"
  ) {
    return blocks;
  }

  let hasUpdates = false;
  const updatedBlocks = blocks.map((block) => {
    if (
      block.type !== "plan" ||
      block.planId === current.planId ||
      (block.planStatus !== "drafting" &&
        block.planStatus !== "ready" &&
        block.planStatus !== "awaiting_approval") ||
      !plansShareSupersedeScope(block, current)
    ) {
      return block;
    }

    hasUpdates = true;
    return {
      ...block,
      status: "completed" as const,
      planStatus: "superseded" as const,
      supersededByPlanId: current.planId,
      timestamp,
    };
  });

  return hasUpdates ? updatedBlocks : blocks;
}

function replaceAndSupersedePlanBlock(
  blocks: OpenContentBlock[],
  blockId: string,
  updated: OpenPlanBlock,
  timestamp: number,
): OpenContentBlock[] {
  const replaced = replaceBlock(blocks, blockId, updated);
  return supersedeActivePeerPlans(replaced, updated, timestamp);
}

export function createTurnContentState(): TurnContentState {
  return {
    blocks: [],
    blocksVersion: 0,
  };
}

export function accumulateTurnContent(
  state: TurnContentState,
  event: RuntimeEvent,
): TurnContentState;
export function accumulateTurnContent(
  state: OpenTurnContentState,
  event: OpenRuntimeEvent,
): OpenTurnContentState;
export function accumulateTurnContent(
  state: OpenTurnContentState,
  event: OpenRuntimeEvent,
): OpenTurnContentState {
  const blocks = accumulateEvent(state.blocks, event);
  if (blocks === state.blocks) return state;
  return {
    blocks,
    blocksVersion: state.blocksVersion + 1,
  };
}

export function accumulateEvent(
  blocks: ContentBlock[],
  event: RuntimeEvent,
): ContentBlock[];
export function accumulateEvent(
  blocks: OpenContentBlock[],
  event: OpenRuntimeEvent,
): OpenContentBlock[];
export function accumulateEvent(
  blocks: OpenContentBlock[],
  event: OpenRuntimeEvent,
): OpenContentBlock[] {
  const next = reduceEvent(blocks, event);
  if (next === blocks) return blocks;
  return next.map((block, index) =>
    block === blocks[index] ? block : inSchemaOrder(block),
  );
}

let schemaKeysByBlockType: ReadonlyMap<string, readonly string[]> | null = null;

function schemaKeys(type: OpenContentBlock["type"]): readonly string[] {
  // The resume divider is a pipe, not an object, and no event builds one.
  schemaKeysByBlockType ??= new Map(
    openContentBlockSchema.options.flatMap((option) =>
      option instanceof z.ZodObject
        ? [[option.shape.type.value, Object.keys(option.shape)] as const]
        : [],
    ),
  );
  return schemaKeysByBlockType.get(type) ?? [];
}

/**
 * The same block with its keys in the order a schema parse writes them.
 *
 * A row's `bodyDigest` is taken over the block's JSON encoding, so a live block
 * and its stored copy share a digest only while their keys agree in order.
 * Otherwise storing an unchanged block announces its row as rewritten.
 */
function inSchemaOrder(block: OpenContentBlock): OpenContentBlock {
  const present = schemaKeys(block.type).filter((key) =>
    Object.hasOwn(block, key),
  );
  const keys = Object.keys(block);
  if (present.every((key, index) => keys[index] === key)) return block;
  // A spread keeps the position of a key it has already seen.
  return {
    ...Object.fromEntries(present.map((key) => [key, undefined])),
    ...block,
  };
}

function reduceEvent(
  blocks: OpenContentBlock[],
  event: OpenRuntimeEvent,
): OpenContentBlock[] {
  switch (event.type) {
    case "session.created":
    case "session.resumed":
    case "turn.started":
    case "user_message.anchor_resolved":
    case "user_message.anchor_tail_updated":
    case "usage.updated":
      return blocks;

    // Updates the message-level `imageResolutions` record, not a content
    // block - out of scope for this block-only reducer (ticket 04 owns the
    // message-level accumulator that applies it).
    case "image_resolution.updated":
      return blocks;

    case "request.stamped": {
      const at = blocks.findIndex(
        (block) =>
          block.type === event.blockType && block.blockId === event.blockId,
      );
      const block = blocks[at];
      if (
        block === undefined ||
        (block.type === "tool_call" &&
          block.deferredTriggerProposal !== undefined) ||
        (block.type !== "tool_call" &&
          block.type !== "approval" &&
          block.type !== "file_change")
      ) {
        return blocks;
      }
      // Request stamps are monotonic per block (`null` -> open -> settled for
      // one `requestId`), matching `withRequestOpened` / `withRequestSettled`.
      // Returning `blocks` by identity on duplicates or regressions prevents
      // both reverting a settled card and inflating `blocksVersion`.
      const rawCurrent: unknown = block.request;
      const current = rawCurrent === undefined ? null : block.request;
      if (
        current !== null &&
        (current.requestId !== event.request.requestId ||
          current.settlement !== null ||
          event.request.settlement === null)
      ) {
        return blocks;
      }
      const next = [...blocks];
      next[at] = { ...block, request: event.request };
      return next;
    }

    case "connector_line.stamped": {
      const at = blocks.findIndex(
        (block) =>
          block.type === event.blockType && block.blockId === event.blockId,
      );
      const block = blocks[at];
      if (
        event.connectorLine === undefined ||
        block === undefined ||
        (block.type !== "tool_call" && block.type !== "approval") ||
        (block.type === "tool_call" &&
          block.deferredTriggerProposal !== undefined) ||
        block.connectorLine !== undefined
      ) {
        return blocks;
      }
      const next = [...blocks];
      next[at] = { ...block, connectorLine: event.connectorLine };
      return next;
    }

    case "steer.submitted":
      return [
        ...blocks,
        {
          type: "steer",
          blockId: event.blockId,
          status: "completed",
          timestamp: event.timestamp,
          queueItemId: event.queueItemId,
          messageId: event.messageId,
          content: event.content,
          mode: event.mode,
          // Provenance, so the block can stand in for the steered user row if
          // that row is ever missing (the two are not equally durable). `null`
          // from a pre-field host keeps the old "render as a user row" fallback.
          sender: event.sender,
        },
      ];

    case "turn.completed": {
      const finalized = finalizeStreamingActionBlocks(
        blocks,
        event.timestamp,
        finalizeStatusForTerminalEvent(event),
      );
      // Keep still-streaming detached work (backgrounded subagent/tool card)
      // "running" ONLY on a CLEAN completion. A degraded ending
      // (`event.reason` set - e.g. max_tokens, refusal) is a real termination:
      // the host does NOT keep the query alive for it, so detached work will not
      // continue. Finalize its card here rather than leaving a lying "running".
      return event.reason === undefined
        ? reopenStreamingSubagentBlocks(blocks, finalized)
        : finalized;
    }
    case "turn.stopped":
    case "turn.interrupted":
      // A cut-short turn finalizes everything still streaming, subagents
      // included - they cannot keep running once the turn is torn down.
      return finalizeStreamingActionBlocks(
        blocks,
        event.timestamp,
        finalizeStatusForTerminalEvent(event),
      );

    case "text.delta": {
      const existing = findBlockOfType(blocks, event.blockId, "text");
      if (existing) {
        const updated = {
          ...existing,
          text: existing.text + event.delta,
          parentBlockId: resolveParentBlockId(event, existing),
          ...(event.browserSession === undefined
            ? {}
            : { browserSession: event.browserSession }),
          ...withAnswersEvent(event.answersEvent),
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "text",
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          text: event.delta,
          ...(event.browserSession === undefined
            ? {}
            : { browserSession: event.browserSession }),
          ...withAnswersEvent(event.answersEvent),
          providerNotice: null,
        },
      ];
    }

    case "text.completed":
      return finalizeBlock(blocks, event, "text");

    case "provider_notice.upsert": {
      // Upserts a compatibility-safe `text` block (see
      // `persistence/epic/content-blocks.ts`'s `providerNotice` field) rather
      // than a distinct block type. A repeat for the same `blockId` REPLACES
      // the rendered fields and fallback text - not append-only like
      // `text.delta` - so a later `showBufferingUi` update or terminal
      // completion overwrites the prior rendering in place.
      const providerNotice: OpenProviderNoticeMetadata = {
        harnessId: event.harnessId,
        noticeKind: event.noticeKind,
        tone: event.tone,
        title: event.title,
        message: event.message,
        details: event.details,
        metadata: event.metadata,
      };
      const existing = findBlockOfType(blocks, event.blockId, "text");
      if (existing) {
        const updated = {
          ...existing,
          status: event.status,
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, existing),
          text: event.fallbackText,
          providerNotice,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "text",
          blockId: event.blockId,
          status: event.status,
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          text: event.fallbackText,
          providerNotice,
        },
      ];
    }

    case "reasoning.delta": {
      const existing = findBlockOfType(blocks, event.blockId, "reasoning");
      if (existing) {
        const updated = {
          ...existing,
          content: existing.content + event.delta,
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "reasoning",
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          // First delta = start of thinking. The `...existing` spread on later
          // deltas and on finalize preserves this, while `timestamp` advances.
          startedAt: event.timestamp,
          content: event.delta,
        },
      ];
    }

    case "reasoning.completed":
      return finalizeBlock(blocks, event, "reasoning");

    case "tool_call.started": {
      const startedAt = event.startedAt ?? event.timestamp;
      const existing = findBlockOfType(blocks, event.blockId, "tool_call");
      if (existing?.deferredTriggerProposal !== undefined) return blocks;
      if (existing) {
        const updated = {
          ...existing,
          toolName: event.toolName,
          // Recompute display fields only when this event carries input; a
          // bare progress/completion event keeps the existing computed fields.
          ...(event.input === undefined
            ? {}
            : {
                ...toolInputDisplay(event.toolName, event.input),
                taskTodoItems: taskTodoItemsFromInput(
                  event.toolName,
                  event.input,
                ),
              }),
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp: event.timestamp,
          startedAt: event.startedAt ?? existing.startedAt ?? startedAt,
          endedAt: existing.endedAt,
          agentMessageSend: event.agentMessageSend ?? existing.agentMessageSend,
          backgroundTask: mergeBackgroundTaskMarker(
            existing.backgroundTask,
            event.backgroundTask,
          ),
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "tool_call",
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          artifact: null,
          agentMessageDelivery: null,
          botSendReceipt: null,
          mcpApp: null,
          feedbackDraft: null,
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          toolName: event.toolName,
          ...toolInputDisplay(event.toolName, event.input),
          taskTodoItems: taskTodoItemsFromInput(event.toolName, event.input),
          error: null,
          agentMessageSend: event.agentMessageSend,
          progress: null,
          backgroundOutput: null,
          startedAt,
          endedAt: null,
          backgroundTask: event.backgroundTask ?? null,
          stopped: false,
          imageResults: [],
          request: null,
        },
      ];
    }

    case "tool_call.completed": {
      // Host-built events can reach the accumulator before wire validation.
      const deferred =
        event.deferredTriggerProposal !== undefined &&
        canCarryDeferredTrigger(event)
          ? event.deferredTriggerProposal
          : undefined;
      const existing = findBlockOfType(blocks, event.blockId, "tool_call");
      if (existing) {
        // A replay cannot turn an established card back into a waiting one.
        if (
          deferred !== undefined &&
          (existing.error !== null || !canCarryDeferredTrigger(existing))
        )
          return blocks;
        if (
          existing.deferredTriggerProposal !== undefined &&
          (existing.deferredTriggerProposal.state !== "waiting" ||
            event.triggerProposal === undefined)
        )
          return blocks;
        const { deferredTriggerProposal: _deferred, ...previous } = existing;
        const updated = {
          ...previous,
          status: "completed" as const,
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp: event.timestamp,
          agentMessageSend: event.agentMessageSend ?? existing.agentMessageSend,
          // The shell this call created, known only now that it has returned.
          // Kept if a later event does not re-send it, exactly like
          // `agentMessageSend`: re-completing a block must not erase identity
          // the first completion established.
          managedCommand: event.managedCommand ?? existing.managedCommand,
          sandbox: event.sandbox ?? existing.sandbox,
          // Same rule: the receipt is identity established by the completion
          // that carried it, and a re-completion without one keeps it.
          agentMessageReceipt:
            event.agentMessageReceipt ?? existing.agentMessageReceipt,
          // Where a cross-host send stands (`chat.subscribe@1.29`). A later
          // event that carries it moves the state; one without it keeps it.
          agentMessageDelivery:
            event.agentMessageDelivery ?? existing.agentMessageDelivery,
          // The post a bot's send wrote: identity the completion established,
          // kept by a re-completion without it.
          botSendReceipt: event.botSendReceipt ?? existing.botSendReceipt,
          // The host's artifact and MCP App stamps: identity
          // the completion established, kept by a re-completion without them.
          artifact: event.artifact ?? existing.artifact,
          mcpApp: event.mcpApp ?? existing.mcpApp,
          ...(event.sandboxSetupProposal === undefined
            ? {}
            : { sandboxSetupProposal: event.sandboxSetupProposal }),
          ...(event.connectorProposal === undefined
            ? {}
            : { connectorProposal: event.connectorProposal }),
          ...(event.triggerProposal === undefined
            ? {}
            : { triggerProposal: event.triggerProposal }),
          ...(deferred === undefined
            ? {}
            : { deferredTriggerProposal: deferred }),
          ...(event.webhook === undefined ? {} : { webhook: event.webhook }),
          backgroundOutput: event.backgroundOutput ?? existing.backgroundOutput,
          startedAt: event.backgroundStartedAt ?? existing.startedAt,
          endedAt: event.timestamp,
          backgroundTask: mergeBackgroundTaskMarker(
            existing.backgroundTask,
            event.backgroundTask,
          ),
          // Stamped explicitly in both completion branches (see the
          // no-existing-block branch below) so a persisted block always
          // carries the same shape the live broadcast did.
          imageResults:
            event.imageResults.length > 0
              ? event.imageResults
              : existing.imageResults,
          // The person's message a send to them answers: identity the
          // completion established, kept by a re-completion without it, and
          // absent from every other block.
          ...withQuotedPersonMessage(
            event.quotedPersonMessage ?? existing.quotedPersonMessage,
          ),
          ...withPersonReaction(
            event.personReaction ?? existing.personReaction,
          ),
          ...withNextSteps(event.nextSteps ?? existing.nextSteps),
          ...withSkillChange(event.skillChange ?? existing.skillChange),
          ...withOutsideStamps(event, existing.connectorPost),
          ...(event.externalReply === undefined
            ? {}
            : {
                externalReply:
                  existing.externalReply?.sendId ===
                    event.externalReply.sendId &&
                  existing.externalReply.status !== "queued" &&
                  event.externalReply.status === "queued"
                    ? existing.externalReply
                    : event.externalReply,
              }),
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "tool_call",
          blockId: event.blockId,
          status: "completed",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          toolName: event.toolName,
          inputSummary: null,
          inputDetail: null,
          taskTodoItems: null,
          error: null,
          agentMessageSend: event.agentMessageSend,
          managedCommand: event.managedCommand ?? null,
          sandbox: event.sandbox ?? null,
          agentMessageReceipt: event.agentMessageReceipt ?? null,
          artifact: event.artifact ?? null,
          agentMessageDelivery: event.agentMessageDelivery ?? null,
          botSendReceipt: event.botSendReceipt ?? null,
          mcpApp: event.mcpApp ?? null,
          ...(event.sandboxSetupProposal === undefined
            ? {}
            : { sandboxSetupProposal: event.sandboxSetupProposal }),
          ...(event.connectorProposal === undefined
            ? {}
            : { connectorProposal: event.connectorProposal }),
          ...(event.triggerProposal === undefined
            ? {}
            : { triggerProposal: event.triggerProposal }),
          ...(deferred === undefined
            ? {}
            : { deferredTriggerProposal: deferred }),
          ...(event.webhook === undefined ? {} : { webhook: event.webhook }),
          feedbackDraft: null,
          progress: null,
          backgroundOutput: event.backgroundOutput ?? null,
          startedAt: event.backgroundStartedAt ?? null,
          endedAt: event.timestamp,
          backgroundTask: event.backgroundTask ?? null,
          stopped: false,
          imageResults: event.imageResults,
          request: null,
          ...withQuotedPersonMessage(event.quotedPersonMessage),
          ...withPersonReaction(event.personReaction),
          ...withNextSteps(event.nextSteps),
          ...withSkillChange(event.skillChange),
          ...withOutsideStamps(event, undefined),
          ...(event.externalReply === undefined
            ? {}
            : { externalReply: event.externalReply }),
        },
      ];
    }

    case "tool_call.errored": {
      const existing = findBlockOfType(blocks, event.blockId, "tool_call");
      if (existing?.deferredTriggerProposal !== undefined) return blocks;
      if (existing) {
        const updated = {
          ...existing,
          status: "errored" as const,
          stopped: event.terminationReason === "stopped",
          error: event.error,
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp: event.timestamp,
          agentMessageSend: event.agentMessageSend ?? existing.agentMessageSend,
          botSendReceipt: event.botSendReceipt ?? existing.botSendReceipt,
          backgroundOutput: event.backgroundOutput ?? existing.backgroundOutput,
          startedAt: event.backgroundStartedAt ?? existing.startedAt,
          endedAt: event.timestamp,
          backgroundTask: mergeBackgroundTaskMarker(
            existing.backgroundTask,
            event.backgroundTask,
          ),
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "tool_call",
          managedCommand: null,
          sandbox: null,
          agentMessageReceipt: null,
          artifact: null,
          agentMessageDelivery: null,
          botSendReceipt: event.botSendReceipt ?? null,
          mcpApp: null,
          feedbackDraft: null,
          blockId: event.blockId,
          status: "errored",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          toolName: event.toolName,
          inputSummary: null,
          inputDetail: null,
          taskTodoItems: null,
          error: event.error,
          agentMessageSend: event.agentMessageSend,
          progress: null,
          backgroundOutput: event.backgroundOutput ?? null,
          startedAt: event.backgroundStartedAt ?? null,
          endedAt: event.timestamp,
          backgroundTask: event.backgroundTask ?? null,
          stopped: event.terminationReason === "stopped",
          imageResults: [],
          request: null,
        },
      ];
    }

    case "tool_call.progress": {
      // Replace-latest: stamp the most recent progress line onto the owning
      // tool_call block. Deliberately does NOT advance `timestamp`; while the
      // block streams, timestamp still matches immutable `startedAt`, and once
      // finalized timestamp becomes the completion time for duration derivation.
      // Progress for a tool_call that doesn't exist (or a block of another
      // type) is meaningless - drop it.
      const existing = findBlockOfType(blocks, event.blockId, "tool_call");
      if (!existing) return blocks;
      return replaceBlock(blocks, event.blockId, {
        ...existing,
        progress: event.update,
      });
    }

    case "approval.requested": {
      return [
        ...blocks,
        {
          type: "approval",
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          toolName: event.toolName,
          ...approvalDisplay(event.toolName, event.description, event.input),
          decision: null,
          request: null,
        },
      ];
    }

    case "approval.resolved": {
      const decision = normalizeApprovalDecision(event.decision);
      let blocksWithApproval: OpenContentBlock[];
      const existing = findBlockOfType(blocks, event.blockId, "approval");
      if (existing) {
        const updated = {
          ...existing,
          status: "completed" as const,
          decision,
          timestamp: event.timestamp,
        };
        blocksWithApproval = replaceBlock(blocks, event.blockId, updated);
      } else {
        blocksWithApproval = [
          ...blocks,
          {
            type: "approval",
            blockId: event.blockId,
            status: "completed",
            timestamp: event.timestamp,
            toolName: null,
            description: null,
            inputSummary: null,
            inputDetail: null,
            decision,
            request: null,
          },
        ];
      }
      return updatePlansForApprovalResolution(
        blocksWithApproval,
        event.blockId,
        decision,
        event.timestamp,
      );
    }

    case "todo.updated": {
      const existing = findBlockOfType(blocks, event.blockId, "todo");
      if (existing) {
        const updated = {
          ...existing,
          status: "completed" as const,
          items: event.items.map(normalizeTodoItem),
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "todo",
          blockId: event.blockId,
          status: "completed",
          timestamp: event.timestamp,
          items: event.items.map(normalizeTodoItem),
        },
      ];
    }

    case "plan.delta": {
      const existing = findPlanBlock(blocks, event.blockId, event.planId);
      if (existing) {
        const updated = applyAlreadyResolvedApproval(
          blocks,
          {
            ...existing,
            timestamp: event.timestamp,
            parentBlockId: resolveParentBlockId(event, existing),
            markdownPreview: existing.markdownPreview + event.delta,
          },
          event.timestamp,
        );
        return replaceBlock(blocks, existing.blockId, updated);
      }
      const created = applyAlreadyResolvedApproval(
        blocks,
        makePlanBlock({
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          planStatus: "drafting",
          planId: event.planId,
          source: event.source,
          title: null,
          summary: null,
          markdownPreview: event.delta,
          fullContentRef: null,
          steps: [],
          actions: [],
          approvalId: null,
          supersededByPlanId: null,
          metadata: null,
        }),
        event.timestamp,
      );
      return [...blocks, created];
    }

    case "plan.updated": {
      const existing = findPlanBlock(blocks, event.blockId, event.planId);
      if (existing) {
        const updated = applyAlreadyResolvedApproval(
          blocks,
          {
            ...existing,
            status: statusForPlanStatus(event.planStatus),
            timestamp: event.timestamp,
            parentBlockId: resolveParentBlockId(event, existing),
            planStatus: event.planStatus,
            planId: event.planId,
            harnessId: event.source.harnessId,
            source: event.source,
            title: event.title,
            summary: event.summary,
            markdownPreview: event.markdownPreview,
            fullContentRef: event.fullContentRef,
            steps: event.steps.map(normalizePlanStep),
            actions: event.actions.map(normalizePlanAction),
            approvalId: event.approvalId,
            supersededByPlanId: event.supersededByPlanId,
            metadata: event.metadata,
          },
          event.timestamp,
        );
        return replaceAndSupersedePlanBlock(
          blocks,
          existing.blockId,
          updated,
          event.timestamp,
        );
      }

      const created = applyAlreadyResolvedApproval(
        blocks,
        makePlanBlock({
          blockId: event.blockId,
          status: statusForPlanStatus(event.planStatus),
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          planStatus: event.planStatus,
          planId: event.planId,
          source: event.source,
          title: event.title,
          summary: event.summary,
          markdownPreview: event.markdownPreview,
          fullContentRef: event.fullContentRef,
          steps: event.steps.map(normalizePlanStep),
          actions: event.actions.map(normalizePlanAction),
          approvalId: event.approvalId,
          supersededByPlanId: event.supersededByPlanId,
          metadata: event.metadata,
        }),
        event.timestamp,
      );
      return supersedeActivePeerPlans(
        [...blocks, created],
        created,
        event.timestamp,
      );
    }

    case "plan.completed": {
      const existing = findPlanBlock(blocks, event.blockId, event.planId);
      if (existing) {
        const updated = applyAlreadyResolvedApproval(
          blocks,
          {
            ...existing,
            status: "completed",
            timestamp: event.timestamp,
            parentBlockId: resolveParentBlockId(event, existing),
            planStatus: event.planStatus,
            planId: event.planId,
            harnessId: event.source.harnessId,
            source: event.source,
            markdownPreview:
              event.markdownPreview === null
                ? existing.markdownPreview
                : event.markdownPreview,
            fullContentRef:
              event.fullContentRef === null
                ? existing.fullContentRef
                : event.fullContentRef,
            actions:
              event.actions.length === 0
                ? existing.actions
                : event.actions.map(normalizePlanAction),
            approvalId: event.approvalId ?? existing.approvalId,
          },
          event.timestamp,
        );
        return replaceAndSupersedePlanBlock(
          blocks,
          existing.blockId,
          updated,
          event.timestamp,
        );
      }

      const created = applyAlreadyResolvedApproval(
        blocks,
        makePlanBlock({
          blockId: event.blockId,
          status: "completed",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          planStatus: event.planStatus,
          planId: event.planId,
          source: event.source,
          title: null,
          summary: null,
          markdownPreview: event.markdownPreview ?? "",
          fullContentRef: event.fullContentRef,
          steps: [],
          actions: event.actions.map(normalizePlanAction),
          approvalId: event.approvalId,
          supersededByPlanId: null,
          metadata: null,
        }),
        event.timestamp,
      );
      return supersedeActivePeerPlans(
        [...blocks, created],
        created,
        event.timestamp,
      );
    }

    case "error": {
      const existing = findBlockOfType(blocks, event.blockId, "error");
      // The typed failure the emitter stamped. Threaded through BOTH arms
      // deliberately: this reducer is the only thing that turns an `error`
      // event into the durable block, so a member it drops here is a member
      // that never reaches persistence however many times the event carried
      // it. `?? null` and not `?? existing.failure` on the update arm - an
      // emitter that re-states an error without a failure is stating that
      // there is none, and silently retaining an earlier one would make the
      // block disagree with the event that last wrote it.
      const failure = event.failure ?? null;
      if (existing) {
        const updated = {
          ...existing,
          status: "errored" as const,
          message: event.message,
          recoverable: event.recoverable,
          code: event.code ?? null,
          failure,
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "error",
          blockId: event.blockId,
          status: "errored",
          timestamp: event.timestamp,
          message: event.message,
          recoverable: event.recoverable,
          code: event.code ?? null,
          failure,
        },
      ];
    }

    case "compaction.started": {
      const existing = findBlockOfType(blocks, event.blockId, "compaction");
      if (existing) {
        const updated = {
          ...existing,
          status: "streaming" as const,
          notApplied: false,
          trigger: event.trigger ?? existing.trigger,
          preTokens: event.preTokens ?? existing.preTokens,
          summary: event.summary ?? existing.summary,
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "compaction",
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          trigger: event.trigger ?? null,
          preTokens: nullableNumber(event.preTokens),
          postTokens: null,
          durationMs: null,
          summary: nullableString(event.summary),
          error: null,
          notApplied: false,
        },
      ];
    }

    case "compaction.completed": {
      const existing = findBlockOfType(blocks, event.blockId, "compaction");
      if (existing) {
        const updated = {
          ...existing,
          status: "completed" as const,
          notApplied: false,
          trigger: event.trigger ?? existing.trigger,
          preTokens: event.preTokens ?? existing.preTokens,
          postTokens: event.postTokens ?? existing.postTokens,
          durationMs: event.durationMs ?? existing.durationMs,
          summary: event.summary ?? existing.summary,
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "compaction",
          blockId: event.blockId,
          status: "completed",
          timestamp: event.timestamp,
          trigger: event.trigger ?? null,
          preTokens: nullableNumber(event.preTokens),
          postTokens: nullableNumber(event.postTokens),
          durationMs: nullableNumber(event.durationMs),
          summary: nullableString(event.summary),
          error: null,
          notApplied: false,
        },
      ];
    }

    case "compaction.errored": {
      const existing = findBlockOfType(blocks, event.blockId, "compaction");
      if (existing) {
        const updated = {
          ...existing,
          status: "errored" as const,
          trigger: event.trigger ?? existing.trigger,
          preTokens: event.preTokens ?? existing.preTokens,
          error: event.error,
          notApplied: event.notApplied ?? false,
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "compaction",
          blockId: event.blockId,
          status: "errored",
          timestamp: event.timestamp,
          trigger: event.trigger ?? null,
          preTokens: nullableNumber(event.preTokens),
          postTokens: null,
          durationMs: null,
          summary: null,
          error: event.error,
          notApplied: event.notApplied ?? false,
        },
      ];
    }

    case "interview.requested": {
      const existing = findBlockOfType(blocks, event.blockId, "interview");
      if (existing) {
        // A late or duplicate request never reopens a settled interview. Its
        // answer or Skip may already have reached a provider, so re-arming the
        // pending gate would ask the user to answer something the agent has
        // already consumed. Only the explicit pending-fork transform may clear
        // terminal facts (`clearInterviewSettlement`) and synthesize a fresh
        // request. The predicate is the shared union rule, so this agrees with
        // host hydration and notification reconciliation by construction.
        if (isInterviewBlockSettled(existing)) {
          // A settlement can be observed before its request (resume/replay or
          // transport reordering), producing a terminal synthetic block with
          // no framing. A late request must never REOPEN or rewrite that fact,
          // but it is authoritative framing evidence. Fill only fields that
          // are still absent, preserving terminal timestamp and every
          // settlement-owned field byte-for-value.
          const enriched = {
            ...existing,
            toolName: existing.toolName ?? event.toolName,
            title: existing.title ?? nullableString(event.title),
            description:
              existing.description ?? nullableString(event.description),
            questions:
              existing.questions.length === 0 && event.questions.length > 0
                ? [...event.questions]
                : existing.questions,
            metadata: existing.metadata ?? nullableMetadata(event.metadata),
            ...withAnswersEvent(existing.answersEvent ?? event.answersEvent),
          };
          const framingUnchanged =
            enriched.toolName === existing.toolName &&
            enriched.title === existing.title &&
            enriched.description === existing.description &&
            enriched.questions === existing.questions &&
            enriched.metadata === existing.metadata &&
            enriched.answersEvent === existing.answersEvent;
          return framingUnchanged
            ? blocks
            : replaceBlock(blocks, event.blockId, enriched);
        }
        const updated = {
          ...existing,
          status: "streaming" as const,
          toolName: event.toolName,
          title: event.title ?? existing.title,
          description: event.description ?? existing.description,
          questions: [...event.questions],
          metadata: event.metadata ?? existing.metadata,
          timestamp: event.timestamp,
          ...withAnswersEvent(event.answersEvent),
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          ...emptyInterviewBlockFacts(),
          type: "interview",
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          toolName: event.toolName,
          title: nullableString(event.title),
          description: nullableString(event.description),
          questions: [...event.questions],
          metadata: nullableMetadata(event.metadata),
          ...withAnswersEvent(event.answersEvent),
        },
      ];
    }

    // Both settlement arms below route through the shared protocol reducer
    // rather than switching on status/answers/error themselves. That is what
    // makes an adapter's late cleanup, a duplicate resolution and a replayed
    // event behave identically here and in the host - and it is where the
    // OpenCode empty-second-resolution protection now lives (as the reducer's
    // "non-empty beats empty" rule), rather than as a local special case.
    case "interview.resolved": {
      return applyRuntimeInterviewSettlement(blocks, event, {
        settlementId: runtimeSettlementId(event),
        outcome: "answered",
        // Normalized at the boundary: an adapter can emit an answer with no
        // `selection` key at all, and the reducer's `changed` detection reads
        // an absent key as different from an explicit null.
        answers: event.answers.map((answer) => ({
          ...answer,
          selection: answer.selection ?? null,
        })),
        draftAnswers: [],
        reason: null,
        source: "runtime",
        diagnostic: null,
        delivery: null,
        timestamp: event.timestamp,
      });
    }

    case "interview.errored": {
      return applyRuntimeInterviewSettlement(blocks, event, {
        settlementId: runtimeSettlementId(event),
        outcome: "failed",
        answers: [],
        draftAnswers: [],
        reason: event.error,
        source: "runtime",
        // Content-free, id-deduplicated, and recorded SEPARATELY from the
        // user-visible reason. When this settlement loses - an adapter
        // reporting failure after an accepted Skip - the code is retained
        // while `outcome`/`error` stay exactly what the user experienced.
        diagnostic: {
          diagnosticId: runtimeSettlementId(event),
          code: "runtime.interview_errored",
          source: "runtime",
        },
        delivery: null,
        timestamp: event.timestamp,
      });
    }

    case "file_change.started": {
      return [
        ...blocks,
        {
          type: "file_change",
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          filePath: event.filePath,
          operation: event.operation,
          diffSource: "none",
          beforeHash: null,
          afterHash: null,
          additions: 0,
          deletions: 0,
          reason: "capture_failed",
          request: null,
        },
      ];
    }

    case "file_change.completed": {
      const existing = findBlockOfType(blocks, event.blockId, "file_change");
      if (existing) {
        return replaceBlock(blocks, event.blockId, {
          ...existing,
          status: "completed",
          timestamp: event.timestamp,
          // `file_change.completed` may carry the owning subagent even when the
          // earlier `file_change.started` (emitted from the permission callback)
          // could not - adopt it so the finished card nests correctly.
          parentBlockId: resolveParentBlockId(event, existing),
          diffSource: event.diffSource,
          beforeHash: event.beforeHash,
          afterHash: event.afterHash,
          additions: event.additions,
          deletions: event.deletions,
          reason: event.reason,
        });
      }
      return [
        ...blocks,
        {
          type: "file_change",
          blockId: event.blockId,
          status: "completed",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          filePath: event.filePath,
          operation: event.operation,
          diffSource: event.diffSource,
          beforeHash: event.beforeHash,
          afterHash: event.afterHash,
          additions: event.additions,
          deletions: event.deletions,
          reason: event.reason,
          request: null,
        },
      ];
    }

    case "artifact_operation": {
      // A single terminal event - upsert one block keyed by `blockId`. A
      // re-emit (e.g. a late create-id resolution replacing an earlier emit
      // for the same action+index) overwrites in place rather than duplicating.
      const existing = findBlockOfType(
        blocks,
        event.blockId,
        "artifact_operation",
      );
      if (existing) {
        return replaceBlock(blocks, event.blockId, {
          ...existing,
          status: "completed",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, existing),
          operation: event.operation,
          kind: event.kind,
          artifactId: event.artifactId,
          title: event.title ?? null,
          beforeHash:
            event.beforeHash !== undefined
              ? event.beforeHash
              : existing.beforeHash,
          afterHash:
            event.afterHash !== undefined
              ? event.afterHash
              : existing.afterHash,
        });
      }
      return [
        ...blocks,
        {
          type: "artifact_operation",
          blockId: event.blockId,
          status: "completed",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          operation: event.operation,
          kind: event.kind,
          artifactId: event.artifactId,
          title: event.title ?? null,
          beforeHash: event.beforeHash ?? null,
          afterHash: event.afterHash ?? null,
        },
      ];
    }

    case "command.started": {
      // A harness that discovers backgrounding only after the card is open
      // (Codex promotes at the parent turn's end) re-emits this event to stamp
      // the marker, so an existing block is updated in place - appending would
      // duplicate the card. The open block's `timestamp` is its elapsed anchor
      // and its `status` may already be terminal, so neither is touched here.
      const existing = findBlockOfType(blocks, event.blockId, "command");
      if (existing) {
        return replaceBlock(blocks, event.blockId, {
          ...existing,
          command: event.command,
          cwd: event.cwd === undefined ? existing.cwd : event.cwd,
          parentBlockId: resolveParentBlockId(event, existing),
          backgroundTask: mergeBackgroundTaskMarker(
            existing.backgroundTask,
            event.backgroundTask,
          ),
        });
      }
      return [
        ...blocks,
        {
          type: "command",
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          command: event.command,
          cwd: nullableString(event.cwd),
          exitCode: null,
          parentBlockId: resolveParentBlockId(event, undefined),
          backgroundTask: event.backgroundTask ?? null,
          stopped: false,
        },
      ];
    }

    case "command.completed": {
      const stopped = event.terminationReason === "stopped";
      const existing = findBlockOfType(blocks, event.blockId, "command");
      if (existing) {
        const updated = {
          ...existing,
          status: "completed" as const,
          exitCode: event.exitCode ?? existing.exitCode,
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, existing),
          backgroundTask: mergeBackgroundTaskMarker(
            existing.backgroundTask,
            event.backgroundTask,
          ),
          stopped: existing.stopped || stopped,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        {
          type: "command",
          blockId: event.blockId,
          status: "completed",
          timestamp: event.timestamp,
          command: event.command,
          cwd: null,
          exitCode: nullableNumber(event.exitCode),
          parentBlockId: resolveParentBlockId(event, undefined),
          backgroundTask: event.backgroundTask ?? null,
          stopped,
        },
      ];
    }

    case "subagent.started": {
      // A sub-agent's name can be re-emitted after its block opens: Codex never
      // pushes the agent nickname, so the adapter fetches it asynchronously and
      // re-emits `subagent.started` once it resolves. Update the open block's
      // name/task in place rather than appending a duplicate card.
      const existing = findBlockOfType(blocks, event.blockId, "subagent");
      if (existing) {
        if (isNewSubagentRun(event.spawnToolCallId, existing.spawnToolCallId)) {
          return replaceBlock(blocks, event.blockId, {
            ...existing,
            status: "streaming",
            timestamp: event.timestamp,
            startedAt: event.timestamp,
            task: nullableString(event.task),
            progressUpdates: [],
            result: null,
            spawnToolCallId: event.spawnToolCallId ?? null,
            stopped: false,
            workflowMeta: null,
          });
        }
        return replaceBlock(blocks, event.blockId, {
          ...existing,
          name: event.name,
          // agentType resolves with the name (both come from the async fetch);
          // preserve the prior value when a re-emit omits it.
          agentType: event.agentType ?? existing.agentType,
          task: nullableString(event.task) ?? existing.task,
          parentBlockId: resolveParentBlockId(event, existing),
          // Advance `timestamp` only while still streaming. Codex re-emits
          // `subagent.started` (async nickname fetch) which can land AFTER the
          // sub-agent already completed; bumping a terminal block's timestamp
          // would push its completion anchor forward and inflate the card's
          // derived duration. `startedAt` is preserved via `...existing`.
          timestamp:
            existing.status === "streaming"
              ? event.timestamp
              : existing.timestamp,
          // Keep the first known spawn tool id; a re-emit (e.g. Codex's async
          // nickname fetch) carries no tool id and must not clear it.
          spawnToolCallId:
            existing.spawnToolCallId ?? event.spawnToolCallId ?? null,
        });
      }
      return [
        ...blocks,
        makeSubAgentBlock({
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          startedAt: event.timestamp,
          name: event.name,
          agentType: event.agentType ?? null,
          task: nullableString(event.task),
          progressUpdates: [],
          result: null,
          spawnToolCallId: event.spawnToolCallId ?? null,
          stopped: false,
          workflowMeta: null,
        }),
      ];
    }

    case "subagent.progress": {
      const existing = findBlockOfType(blocks, event.blockId, "subagent");
      if (existing) {
        const updated = {
          ...existing,
          progressUpdates: [...existing.progressUpdates, event.update].slice(
            -50,
          ),
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        makeSubAgentBlock({
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          // First signal we have for this card; the true spawn is earlier but
          // unknown, so anchor the live timer here.
          startedAt: event.timestamp,
          name: null,
          agentType: null,
          task: null,
          progressUpdates: [event.update],
          result: null,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        }),
      ];
    }

    case "subagent.completed": {
      const existing = findBlockOfType(blocks, event.blockId, "subagent");
      // `outcome` is defaulted "completed" on the wire (see agent-runtime.ts),
      // so an old emitter that never sets it reproduces today's shipped
      // behavior exactly. Only "failed"/"stopped" diverge from "completed".
      const status: "completed" | "errored" =
        event.outcome === "completed" ? "completed" : "errored";
      const stopped = event.outcome === "stopped";
      if (existing) {
        const updated = {
          ...existing,
          status,
          stopped,
          result: event.result ?? existing.result,
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        makeSubAgentBlock({
          blockId: event.blockId,
          status,
          stopped,
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          // No `started` was seen, so the spawn time is unknown. Leave it null
          // (rather than the completion time) so the card shows no duration
          // instead of a misleading "0s" total.
          startedAt: null,
          name: null,
          agentType: null,
          task: null,
          progressUpdates: [],
          result: nullableString(event.result),
          spawnToolCallId: null,
          workflowMeta: null,
        }),
      ];
    }

    case "workflow.started": {
      // Mirrors `subagent.started`: update the open card in place on a
      // re-emit (never clearing `parentBlockId`/`spawnToolCallId`), otherwise
      // open a fresh dual-written subagent block.
      const existing = findBlockOfType(blocks, event.blockId, "subagent");
      if (existing) {
        if (isNewSubagentRun(event.spawnToolCallId, existing.spawnToolCallId)) {
          return replaceBlock(blocks, event.blockId, {
            ...existing,
            status: "streaming",
            timestamp: event.timestamp,
            startedAt: event.timestamp,
            task: event.intent,
            progressUpdates: [],
            result: null,
            spawnToolCallId: event.spawnToolCallId ?? null,
            stopped: false,
            workflowMeta: {
              ...emptyWorkflowMeta(existing.name),
              intent: event.intent,
            },
          });
        }
        const meta = existing.workflowMeta ?? emptyWorkflowMeta(event.name);
        // A re-emit's `intent` is a required key but not necessarily a
        // meaningful one - only a genuine non-null value overwrites, mirroring
        // the preserve-on-omit policy every other re-emittable field here uses.
        const intent = event.intent ?? meta.intent;
        return replaceBlock(blocks, event.blockId, {
          ...existing,
          name: event.name,
          task: intent ?? existing.task,
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp:
            existing.status === "streaming"
              ? event.timestamp
              : existing.timestamp,
          spawnToolCallId:
            existing.spawnToolCallId ?? event.spawnToolCallId ?? null,
          workflowMeta: {
            ...meta,
            name: event.name,
            intent,
          },
        });
      }
      return [
        ...blocks,
        makeSubAgentBlock({
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          startedAt: event.timestamp,
          name: event.name,
          agentType: null,
          task: event.intent,
          progressUpdates: [],
          result: null,
          spawnToolCallId: event.spawnToolCallId ?? null,
          stopped: false,
          workflowMeta: {
            ...emptyWorkflowMeta(event.name),
            intent: event.intent,
          },
        }),
      ];
    }

    case "workflow.progress": {
      const existing = findBlockOfType(blocks, event.blockId, "subagent");
      const progressLine = event.activity !== null ? event.activity.text : null;
      if (existing) {
        const meta = existing.workflowMeta ?? emptyWorkflowMeta(existing.name);
        const updated = {
          ...existing,
          progressUpdates:
            progressLine !== null
              ? [...existing.progressUpdates, progressLine].slice(-50)
              : existing.progressUpdates,
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp: event.timestamp,
          workflowMeta: {
            ...meta,
            activity: appendWorkflowActivity(meta.activity, event.activity),
            agentsStarted: event.agentsStarted ?? meta.agentsStarted,
            agentsFinished: event.agentsFinished ?? meta.agentsFinished,
            totalTokens: event.totalTokens ?? meta.totalTokens,
          },
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      const meta = emptyWorkflowMeta(null);
      return [
        ...blocks,
        makeSubAgentBlock({
          blockId: event.blockId,
          status: "streaming",
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          // First signal we have for this card; the true spawn is earlier but
          // unknown, so anchor the live timer here.
          startedAt: event.timestamp,
          name: null,
          agentType: null,
          task: null,
          progressUpdates: progressLine !== null ? [progressLine] : [],
          result: null,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: {
            ...meta,
            activity: appendWorkflowActivity(meta.activity, event.activity),
            agentsStarted: event.agentsStarted ?? null,
            agentsFinished: event.agentsFinished ?? null,
            totalTokens: event.totalTokens ?? null,
          },
        }),
      ];
    }

    case "workflow.completed": {
      const existing = findBlockOfType(blocks, event.blockId, "subagent");
      // `outcome` is defaulted "completed", mirroring `subagent.completed`.
      const status: "completed" | "errored" =
        event.outcome === "completed" ? "completed" : "errored";
      const stopped = event.outcome === "stopped";
      if (existing) {
        const updated = {
          ...existing,
          status,
          stopped,
          result: event.result ?? existing.result,
          parentBlockId: resolveParentBlockId(event, existing),
          timestamp: event.timestamp,
        };
        return replaceBlock(blocks, event.blockId, updated);
      }
      return [
        ...blocks,
        makeSubAgentBlock({
          blockId: event.blockId,
          status,
          stopped,
          timestamp: event.timestamp,
          parentBlockId: resolveParentBlockId(event, undefined),
          // No `started` was seen, so the spawn time is unknown. Leave it null
          // (rather than the completion time) so the card shows no duration
          // instead of a misleading "0s" total.
          startedAt: null,
          name: null,
          agentType: null,
          task: null,
          progressUpdates: [],
          result: nullableString(event.result),
          spawnToolCallId: null,
          workflowMeta: emptyWorkflowMeta(null),
        }),
      ];
    }

    default: {
      const _exhaustive: never = event;
      void _exhaustive;
      return blocks;
    }
  }
}
