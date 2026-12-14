import type { FocusedRowClass } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  anchorErrorCopy,
  artifactOperationCopy,
  assistantEnvelopeCopy,
  autonomousResumeCopy,
  decidedApprovalCopy,
  fileEditCopy,
  focusedEncodedBytes,
  focusedEventCopy,
  interviewCopy,
  neutralToolCallCopy,
  noticeCopy,
  openApprovalCopy,
  personRecordCopy,
  pullRequestCommandStandIn,
  steerSenderCopy,
  toolCallCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import type { FocusedSegment } from "@traycer/protocol/persistence/chat-transcript/focused-segments";
import type {
  FocusedSliceModel,
  FocusedTurnSlice,
} from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import {
  finishContentFingerprint,
  pushContentFingerprint,
  startContentFingerprint,
} from "@traycer/protocol/utils/text/digest";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # What the focused view is sent of a turn
 *
 * A turn's rows are sent as one shared REDUCED copy of the turn's records and
 * an explicit layout per row. The decisions are the turn model's
 * (`focused-turn.ts`), made on the original turn; this builds what they say:
 *
 * - every block a row draws, waits on or reads as a mark, copied by the kind
 *   of card it is (`focused-copies.ts`);
 * - the cards those blocks nest under, as stubs with a constant name, so the
 *   app nests and lifts as on the full turn;
 * - every steer: a person's with its text, Traycer's request answer with its
 *   identity; another agent's message is sent whole (`personRecordCopy`);
 * - an empty text block in place of each slice whose blocks were all left
 *   out, so every slice keeps its chunk index and row id;
 * - the decorating events, copied by type.
 *
 * Each row's `partIds` are the ids it shows, in the renderer's display order
 * (the artifact-card placement included), so the app draws exactly those, in
 * that order, from the reduced records. Each row's `version` digests what it
 * shows: its class, parts, their copies, and the turn's settled facts. The
 * records' moving counters, stub timestamps and private blocks are not in
 * it, so the agent's private work moves no version; nor are the steered
 * records, which their own steer rows show, so a steer moves no slice. The
 * facts every slice shares are digested once, keeping a turn of many steers
 * linear.
 */

type AssistantRecord = Extract<OpenMessage, { readonly role: "assistant" }>;
type UserRecord = Extract<OpenMessage, { readonly role: "user" }>;
type SteerBlock = Extract<OpenContentBlock, { readonly type: "steer" }>;

export interface FocusedTurnInput {
  readonly turnKey: string;
  readonly slices: readonly FocusedTurnSlice[];
  /** The turn's assistant records, in walk order. */
  readonly records: readonly AssistantRecord[];
  /** The turn's steered user records, by message id. */
  readonly steeredUsers: ReadonlyMap<string, UserRecord>;
  /** The turn's decorating events. */
  readonly events: readonly OpenChatEvent[];
  /** The turn model's slices (`focusedTurnSlices`). */
  readonly models: ReadonlyMap<number, FocusedSliceModel>;
}

export interface FocusedSliceLayout {
  readonly focusedClass: FocusedRowClass;
  /** The ids the row shows, in display order. */
  readonly partIds: readonly string[];
  readonly version: string;
}

export interface FocusedTurnBody {
  readonly turnKey: string;
  /** The reduced records: assistant records, then steered user records. */
  readonly records: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  readonly slices: ReadonlyMap<number, FocusedSliceLayout>;
  /** The UTF-8 size of `records` and `events`. */
  readonly bytes: number;
}

/**
 * The focused view's copy of a turn (see the module doc), or `null` for a
 * turn whose rows it sends whole: one with a record whose envelope it cannot
 * copy (`assistantEnvelopeCopy`).
 */
export function focusedTurnBody(
  input: FocusedTurnInput,
): FocusedTurnBody | null {
  const blocks = input.records.flatMap((record) => record.blocks);
  const byId = new Map(blocks.map((block) => [block.blockId, block] as const));
  const turnEnded = turnHasEnded(input.events);
  const turnStart =
    input.records.find((record) => record.startedAt !== null)?.startedAt ??
    input.records[0]?.timestamp ??
    0;

  // What rides, and as what.
  const parts = new Map<string, OpenContentBlock>();
  const stubs = new Set<string>();
  for (const model of input.models.values()) {
    for (const id of [
      ...model.drawnIds,
      ...model.pendingInterviewIds,
      ...model.pendingApprovalIds,
      ...model.decorationIds,
    ]) {
      const block = byId.get(id);
      if (block === undefined) continue;
      parts.set(id, partCopy(block, model));
    }
    for (const id of cardAncestorIds(model.segments, model.drawnIds)) {
      stubs.add(id);
    }
  }
  const emptied = firstBlocksOfEmptiedRuns(blocks, parts, stubs);
  const leadingResume = leadingAutonomousResumeId(blocks);

  const envelopes = input.records.map((record) =>
    assistantEnvelopeCopy(
      record,
      record.blocks.flatMap((block): OpenContentBlock[] => {
        const part = parts.get(block.blockId);
        if (part !== undefined) return [part];
        if (block.type === "steer") {
          return [steerCopy(block, input.steeredUsers)];
        }
        if (stubs.has(block.blockId)) return [cardStub(block, turnStart)];
        if (
          block.blockId === leadingResume &&
          block.type === "autonomous_resume"
        ) {
          return [autonomousResumeCopy(block)];
        }
        if (emptied.has(block.blockId)) return [emptyStub(block, turnStart)];
        return [];
      }),
      null,
      !turnEnded,
    ),
  );
  const records = envelopes.flatMap((record) =>
    record === null ? [] : [record],
  );
  if (records.length !== envelopes.length) return null;
  // A steered record the focused view sends whole (another agent's message)
  // has no copy here, and its steer row is sent whole.
  const users = [...input.steeredUsers.values()].flatMap((record) => {
    const copy = personRecordCopy(record);
    return copy === null ? [] : [copy];
  });
  const events = input.events.flatMap((event) => {
    const copy = focusedEventCopy(event);
    return copy === null ? [] : [copy];
  });

  const settled = turnEnded
    ? records.map((record) => [record.messageId, record.timestamp])
    : null;
  // What every slice of the turn shows alike, digested once.
  const turnFacts = versionOf([
    records.map((record) => [
      record.messageId,
      record.sender,
      record.turnId,
      record.startedAt,
      record.reasoningEffort,
      record.serviceTier,
      record.envCredentialVar,
      record.usage,
      record.turnProfile ?? null,
    ]),
    events,
    settled,
  ]);
  const slices = new Map<number, FocusedSliceLayout>();
  for (const slice of input.slices) {
    const model = input.models.get(slice.chunkIndex);
    if (model === undefined) continue;
    const partIds = displayOrder(model);
    slices.set(slice.chunkIndex, {
      focusedClass: model.focusedClass,
      partIds,
      version: versionOf([
        model.focusedClass,
        partIds,
        partIds.map((id) => parts.get(id) ?? null),
        turnFacts,
      ]),
    });
  }
  const reduced: OpenMessage[] = [...records, ...users];
  return {
    turnKey: input.turnKey,
    records: reduced,
    events,
    slices,
    bytes: focusedEncodedBytes(reduced) + focusedEncodedBytes(events),
  };
}

/** A block the turn model kept, copied by the card it draws. */
function partCopy(
  block: OpenContentBlock,
  model: FocusedSliceModel,
): OpenContentBlock {
  switch (block.type) {
    case "tool_call":
      return toolCallCopy(block);
    case "command":
      return (
        pullRequestCommandStandIn(block) ?? emptyStub(block, block.timestamp)
      );
    case "artifact_operation":
      return artifactOperationCopy(block);
    case "interview":
      return interviewCopy(block);
    case "approval":
      return block.decision === null
        ? openApprovalCopy(block)
        : decidedApprovalCopy(block);
    case "file_change":
      return fileEditCopy(block);
    case "error":
      // The anchor's error is absorbed into the settled routing card when
      // the turn's settled notice is on the same row.
      return anchorErrorCopy(block, model.routingSettledNoticeId !== null);
    case "text":
      // The settled routing card wins over the unchecked-command line.
      return (
        noticeCopy(
          block,
          block.blockId === model.routingSettledNoticeId
            ? "settled"
            : "unchecked",
        ) ?? emptyStub(block, block.timestamp)
      );
    case "reasoning":
    case "subagent":
    case "steer":
    case "todo":
    case "plan":
    case "compaction":
    case "autonomous_resume":
      return emptyStub(block, block.timestamp);
  }
}

/** The cards a slice's lifted parts nest under, at any depth. */
function cardAncestorIds(
  segments: readonly FocusedSegment[],
  drawnIds: readonly string[],
): readonly string[] {
  const drawn = new Set(drawnIds);
  const out: string[] = [];
  const visit = (segment: FocusedSegment, path: readonly string[]): void => {
    if (segment.kind !== "card") {
      if (drawn.has(segment.id)) out.push(...path);
      return;
    }
    for (const child of segment.children) visit(child, [...path, segment.id]);
  };
  for (const segment of segments) visit(segment, []);
  return [...new Set(out)];
}

/**
 * The first block of each run between steers (a slice in the app's plan)
 * that keeps nothing: it becomes an empty text block, so the run still plans
 * as a slice.
 */
function firstBlocksOfEmptiedRuns(
  blocks: readonly OpenContentBlock[],
  parts: ReadonlyMap<string, OpenContentBlock>,
  stubs: ReadonlySet<string>,
): ReadonlySet<string> {
  const emptied = new Set<string>();
  let first: string | null = null;
  let keeps = false;
  const close = (): void => {
    if (first !== null && !keeps) emptied.add(first);
    first = null;
    keeps = false;
  };
  for (const block of blocks) {
    if (block.type === "steer") {
      close();
      continue;
    }
    first ??= block.blockId;
    if (parts.has(block.blockId) || stubs.has(block.blockId)) keeps = true;
  }
  close();
  return emptied;
}

/**
 * A turn that opens on an autonomous resume: the renderer reads that block to
 * place the turn's lifecycle window and elapsed time, so it rides, without
 * what triggered it.
 */
function leadingAutonomousResumeId(
  blocks: readonly OpenContentBlock[],
): string | null {
  const first = blocks.find((block) => block.type !== "steer");
  return first !== undefined && first.type === "autonomous_resume"
    ? first.blockId
    : null;
}

/** A card a lifted part nests under: enough to nest and lift, nothing of the card. */
function cardStub(
  block: OpenContentBlock,
  turnStart: number,
): OpenContentBlock {
  if (block.type === "tool_call") {
    return {
      ...neutralToolCallCopy(block),
      toolName: "card",
      timestamp: turnStart,
      status: "completed",
      startedAt: null,
      endedAt: null,
    };
  }
  if (block.type === "subagent") {
    return {
      blockId: block.blockId,
      status: "completed",
      timestamp: turnStart,
      parentBlockId: block.parentBlockId,
      type: "subagent",
      name: "subagent",
      agentType: null,
      // Non-empty so the app draws it as a card and lifts its children.
      task: "…",
      progressUpdates: [],
      result: null,
      startedAt: turnStart,
      spawnToolCallId: null,
      stopped: false,
      workflowMeta: null,
    };
  }
  return emptyStub(block, turnStart);
}

function emptyStub(
  block: OpenContentBlock,
  timestamp: number,
): OpenContentBlock {
  return {
    blockId: block.blockId,
    status: "completed",
    timestamp,
    parentBlockId: null,
    type: "text",
    text: "",
    providerNotice: null,
  };
}

/**
 * A steer block, its text only when a person wrote it. Who wrote it comes
 * from its steered record when one survives, else from the block.
 */
function steerCopy(
  block: SteerBlock,
  steeredUsers: ReadonlyMap<string, UserRecord>,
): SteerBlock {
  const steered = steeredUsers.get(block.messageId);
  const byPerson =
    steered !== undefined
      ? steered.sender.type !== "agent"
      : block.sender !== null && block.sender.type !== "agent";
  return {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "steer",
    queueItemId: block.queueItemId,
    messageId: block.messageId,
    content: byPerson ? richTextCopy(block.content) : { type: "doc" },
    mode: block.mode,
    sender: steerSenderCopy(block.sender),
  };
}

function turnHasEnded(events: readonly OpenChatEvent[]): boolean {
  return events.some(
    (event) =>
      event.type === "turn.completed" ||
      event.type === "turn.stopped" ||
      event.type === "turn.interrupted",
  );
}

/**
 * A row's part ids in the renderer's display order: its segments' order (the
 * artifact cards already placed, `focused-placement.ts`), a card's lifted
 * parts at the card's place.
 */
function displayOrder(model: FocusedSliceModel): readonly string[] {
  const shown = new Set([
    ...model.drawnIds,
    ...model.pendingInterviewIds,
    ...model.pendingApprovalIds,
    ...model.decorationIds,
  ]);
  const out: string[] = [];
  const visit = (segment: FocusedSegment): void => {
    if (segment.kind === "card") {
      for (const child of segment.children) visit(child);
      return;
    }
    if (shown.has(segment.id)) out.push(segment.id);
  };
  for (const segment of model.segments) visit(segment);
  return out;
}

function versionOf(value: unknown): string {
  const digest = startContentFingerprint();
  pushContentFingerprint(digest, JSON.stringify(value));
  return finishContentFingerprint(digest);
}
