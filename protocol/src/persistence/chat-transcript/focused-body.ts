import {
  drawsRequestCard,
  sliceBlockIndicesHomedToCards,
  type FocusedRowClass,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type {
  CommandBlock,
  SubAgentBlock,
  ToolCallBlock,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  isOutsideRecord,
  lastWords,
  lastWordsCopy,
  leavesRequestOpen,
} from "@traycer/protocol/persistence/chat-transcript/focused-outside";
import {
  anchorErrorCopy,
  artifactOperationCopy,
  assistantEnvelopeCopy,
  browserSessionCopy,
  autonomousResumeCopy,
  decidedApprovalCopy,
  fileEditCopy,
  focusedEncodedBytes,
  focusedEventCopy,
  interviewCopy,
  neutralToolCallCopy,
  noticeCopy,
  outsideAnswerCopy,
  openApprovalCopy,
  openCallCopy,
  personRecordCopy,
  steerSenderCopy,
  toolCallCopy,
  type FocusedTurnDetails,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  transcriptRowBodies,
  type TranscriptRowBody,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { textLeftOut } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import {
  personMessageOf,
  personReactionOf,
} from "@traycer/protocol/persistence/chat-transcript/person-message";
import { profileLabelFromSnapshot } from "@traycer/protocol/host/agent/gui/profile-label";
import type { FocusedSegment } from "@traycer/protocol/persistence/chat-transcript/focused-segments";
import { blockStartedAt } from "@traycer/protocol/persistence/chat-transcript/focused-placement";
import {
  focusedTurnSlices,
  sliceExchangeAgentIds,
  type FocusedSliceModel,
  type FocusedTurnSlice,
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
 *   of card it is (`focused-copies.ts`), with the other edits a request
 *   card lists (`foldedEditIds`), whole until served;
 * - the cards those blocks nest under, as stubs with a constant name, so the
 *   app nests and lifts as on the full turn;
 * - every steer, with the record it steered in: a person's with its text,
 *   another agent's with its text marked left out, Traycer's own with its
 *   identity (`personRecordCopy`);
 * - an empty text block in place of each slice whose blocks were all left
 *   out, so every slice keeps its chunk index and row id;
 * - a stub of each block a late artifact card was placed by, with its times,
 *   so the app places the card where the full turn has it;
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
  /** A message from outside started the turn or was steered into it. */
  readonly outside: boolean;
  /**
   * Whether this is the chat's running turn: the chat's state, as the app
   * reads it (its active turn), not a guess from the turn's events.
   */
  readonly live: boolean;
}

export interface FocusedSliceLayout {
  readonly focusedClass: FocusedRowClass;
  /** The ids the row shows, in display order. */
  readonly partIds: readonly string[];
  /** The agents whose being the task's bots would draw the row (`sliceExchangeAgentIds`). */
  readonly exchangeAgentIds: readonly string[] | null;
  readonly version: string;
}

/**
 * Why the focused view sends a turn's rows whole rather than a reduced body:
 * a shape whose reduction would not draw exactly what the app draws.
 *
 * - `missing-input`: a block a row selects, or a slice's model, is missing;
 * - `envelope`: a record's envelope cannot be copied
 *   (`assistantEnvelopeCopy`);
 * - `folded-edits`: a slice holding two asking edits of one approval, whose
 *   other edits the app folds into one of them by a rule not mirrored here;
 * - `parent-cycle`: a folded edit whose chain of cards leads back to itself;
 * - `whole-row`: a slice only its whole row can draw (class `full`): the
 *   turn's rows share their records, so one whole row is the whole turn;
 * - `nested-reaction`: the bot's reaction, or its clear, on a call nested
 *   under a card, which the app pairs as it does a top-level one;
 * - `other-order`: the reduced turn would draw other parts than the full one,
 *   or draw them in another order;
 * - `unkept-request`: a settled request raised by a block the body does not
 *   keep, which an answer bubble anywhere in the chat looks up.
 */
export type FocusedTurnDeclineReason =
  | "missing-input"
  | "envelope"
  | "whole-row"
  | "folded-edits"
  | "parent-cycle"
  | "nested-reaction"
  | "other-order"
  | "unkept-request";

export interface FocusedTurnDeclined {
  readonly declined: FocusedTurnDeclineReason;
}

export interface FocusedTurnBody {
  readonly turnKey: string;
  /** The reduced records: assistant records, then steered user records. */
  readonly records: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  readonly slices: ReadonlyMap<number, FocusedSliceLayout>;
  /** The UTF-8 size of `records` and `events`. */
  readonly bytes: number;
  /**
   * The edits a request card lists beside its own, by block id. The card
   * shows each under the chat's workspace folders, which are the chat's
   * state, not its records': they are copied whole here, and shortened when
   * the body is served, with the folders the chat has then
   * (`foldedFileEditCopy`). Their whole paths are what the versions digest,
   * and the byte count is an upper bound for them.
   */
  readonly foldedEditIds: readonly string[];
}

/**
 * The focused view's copy of a turn (see the module doc), or the reason it
 * sends the turn's rows whole (`FocusedTurnDeclined`).
 */
export function focusedTurnBody(
  input: FocusedTurnInput,
): FocusedTurnBody | FocusedTurnDeclined {
  const blocks = input.records.flatMap((record) => record.blocks);
  const byId = new Map(blocks.map((block) => [block.blockId, block] as const));
  const turnEnded = !input.live;
  const turnStart =
    input.records.find((record) => record.startedAt !== null)?.startedAt ??
    input.records[0]?.timestamp ??
    0;

  // What rides, and as what.
  const parts = new Map<string, OpenContentBlock>();
  const stubs = new Set<string>();
  const anchors = new Set<string>();
  for (const model of input.models.values()) {
    if (model.focusedClass === "full") return { declined: "whole-row" };
    for (const id of model.cardAnchorIds) anchors.add(id);
    for (const id of shownIds(model)) {
      const block = byId.get(id);
      if (block === undefined) return { declined: "missing-input" };
      parts.set(id, partCopy(block, model));
    }
    for (const id of cardAncestorIds(model.segments, model.drawnIds)) {
      if (!byId.has(id)) return { declined: "missing-input" };
      stubs.add(id);
    }
  }
  if (
    input.slices.some(
      (slice) =>
        !input.models.has(slice.chunkIndex) ||
        slice.blockIds.some((id) => !byId.has(id)),
    )
  ) {
    return { declined: "missing-input" };
  }
  const folded = foldedSiblingIds(input.slices, blocks, parts);
  if (folded === "ambiguous") return { declined: "folded-edits" };
  const foldedEditIds: string[] = [];
  for (const id of folded) {
    const block = byId.get(id);
    if (block === undefined || block.type !== "file_change") {
      return { declined: "missing-input" };
    }
    parts.set(id, fileEditCopy(block));
    foldedEditIds.push(id);
    // The cards it nests under, so the app homes it to the same card's
    // slice as on the full turn.
    const chain = new Set<string>([id]);
    for (
      let parent = block.parentBlockId ?? null;
      parent !== null;
      parent = byId.get(parent)?.parentBlockId ?? null
    ) {
      if (chain.has(parent)) return { declined: "parent-cycle" };
      chain.add(parent);
      if (!byId.has(parent)) return { declined: "missing-input" };
      if (!parts.has(parent)) stubs.add(parent);
    }
  }
  if (input.outside) keepOutsideFacts(input.slices, blocks, byId, parts);
  const shape = declinedShape(blocks, parts);
  if (shape !== null) return { declined: shape };
  const emptied = firstBlocksOfEmptiedRuns(blocks, parts, stubs);
  const leadingResume = leadingAutonomousResumeId(blocks);
  const details = turnDetails(input, byId);

  const envelopes = input.records.map((record) =>
    assistantEnvelopeCopy(
      record,
      record.blocks.flatMap((block): OpenContentBlock[] => {
        const part = parts.get(block.blockId);
        if (part !== undefined) return [part];
        if (block.type === "steer") {
          return [steerCopy(block, input.steeredUsers)];
        }
        if (stubs.has(block.blockId)) {
          return [cardStub(block, blockStartedAt(block))];
        }
        if (
          block.blockId === leadingResume &&
          block.type === "autonomous_resume"
        ) {
          return [autonomousResumeCopy(block)];
        }
        if (anchors.has(block.blockId)) return [anchorStub(block)];
        if (emptied.has(block.blockId)) return [emptyStub(block, turnStart)];
        return [];
      }),
      details,
      !turnEnded,
    ),
  );
  const records = envelopes.flatMap((record) =>
    record === null ? [] : [record],
  );
  if (records.length !== envelopes.length) return { declined: "envelope" };
  const events = eventCopies(input.events, input.outside);
  if (!drawsAlike(input, records, events)) return { declined: "other-order" };

  // What every slice of the turn shows alike, digested once: the reduced
  // records whole (each part, its card chain, its record, the turn's times
  // and its resume divider) and the events.
  const turnFacts = versionOf([canonicalEmptied(records, emptied), events]);
  const slices = new Map<number, FocusedSliceLayout>();
  for (const slice of input.slices) {
    const model = input.models.get(slice.chunkIndex);
    if (model === undefined) continue;
    const partIds = displayOrder(model);
    slices.set(slice.chunkIndex, {
      focusedClass: model.focusedClass,
      partIds,
      exchangeAgentIds: sliceExchangeAgentIds(model),
      version: versionOf([model.focusedClass, partIds, turnFacts]),
    });
  }
  const reduced = [...records, ...steeredCopies(input.steeredUsers.values())];
  return {
    turnKey: input.turnKey,
    records: reduced,
    events,
    slices,
    bytes: focusedEncodedBytes(reduced) + focusedEncodedBytes(events),
    foldedEditIds,
  };
}

/** Adds to `parts` what only a turn with a message from outside keeps. */
function keepOutsideFacts(
  slices: readonly FocusedTurnSlice[],
  blocks: readonly OpenContentBlock[],
  byId: ReadonlyMap<string, OpenContentBlock>,
  parts: Map<string, OpenContentBlock>,
): void {
  for (const block of blocks) {
    if (parts.has(block.blockId) || !leavesRequestOpen(block, null)) continue;
    parts.set(block.blockId, openWorkStub(block));
  }
  for (const slice of slices) {
    const words = lastWords(
      slice.blockIds.flatMap((id) => {
        const block = byId.get(id);
        return block === undefined ? [] : [block];
      }),
    );
    if (words !== null) parts.set(words.blockId, lastWordsCopy(words));
  }
}

/** A block that keeps a turn open, as its status and no more. */
function openWorkStub(
  block: CommandBlock | SubAgentBlock | ToolCallBlock,
): OpenContentBlock {
  switch (block.type) {
    case "command":
      return {
        blockId: block.blockId,
        status: block.status,
        timestamp: block.timestamp,
        parentBlockId: null,
        type: "command",
        command: "",
        cwd: null,
        exitCode: null,
        backgroundTask: block.backgroundTask,
        stopped: block.stopped,
      };
    case "subagent": {
      const card = cardStub(block, block.timestamp);
      return card.type === "subagent"
        ? { ...card, status: block.status }
        : card;
    }
    case "tool_call":
      return openCallCopy(block);
  }
}

/**
 * Whether the reduced records and events draw each slice as the full turn
 * does: its parts in order, the agents its lines name, and the error and the
 * notice the recovery actions go by.
 */
function drawsAlike(
  input: FocusedTurnInput,
  records: readonly AssistantRecord[],
  events: readonly OpenChatEvent[],
): boolean {
  const kept = new Map(
    records
      .flatMap((record) => record.blocks)
      .map((block) => [block.blockId, block] as const),
  );
  const reduced = focusedTurnSlices({
    outside: input.outside,
    slices: input.slices.map((slice) => ({
      chunkIndex: slice.chunkIndex,
      split: slice.split,
      blockIds: slice.blockIds.filter((id) => kept.has(id)),
    })),
    blocksById: kept,
    harnessId: input.records[0]?.sender.harnessId ?? null,
    events,
  });
  if (reduced === "unknown") return false;
  for (const [chunkIndex, model] of input.models) {
    const other = reduced.get(chunkIndex);
    if (
      other === undefined ||
      other.focusedClass !== model.focusedClass ||
      other.manualRungAnchorId !== model.manualRungAnchorId ||
      other.routingSettledNoticeId !== model.routingSettledNoticeId ||
      !sameIds(other.exchangeAgentIds, model.exchangeAgentIds) ||
      !sameIds(displayOrder(other), displayOrder(model))
    ) {
      return false;
    }
  }
  return true;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** The turn's steered records as the focused view is sent them. */
function steeredCopies(steered: Iterable<UserRecord>): readonly OpenMessage[] {
  // A message from outside is read for more than what it shows.
  return Array.from(steered, (record) =>
    isOutsideRecord(record) ? record : (personRecordCopy(record) ?? record),
  );
}

/** The turn's decorating events as the focused view is sent them. */
function eventCopies(
  events: readonly OpenChatEvent[],
  outside: boolean,
): readonly OpenChatEvent[] {
  return events.flatMap((event) => {
    const copy = focusedEventCopy(event);
    if (copy === null) return [];
    return outside && event.type === "turn.started"
      ? [{ ...copy, messageId: event.messageId }]
      : [copy];
  });
}

/** Blocks of one assistant record that a settled part of its turn was stored with. */
export interface FocusedPartBlocks {
  readonly messageId: string;
  readonly blocks: readonly OpenContentBlock[];
}

export interface FocusedTurnPieces {
  /** The stored copies of the turn's settled parts, in the turn's order. */
  readonly parts: readonly (readonly FocusedPartBlocks[])[];
  /**
   * The turn's assistant records, in walk order, each with the blocks no
   * stored part holds: none once the turn has ended, the open part's whole
   * while it runs.
   */
  readonly envelopes: readonly AssistantRecord[];
  /** The turn's steered records and its events, as stored. */
  readonly steered: readonly UserRecord[];
  readonly events: readonly OpenChatEvent[];
}

export interface FocusedTurnRecords {
  /** Assistant records, then steered user records. */
  readonly records: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
}

/**
 * A turn stored part by part, as the records to serve; `null` when a part
 * names a record the envelopes do not hold, for which the turn is served whole.
 */
export function assembleFocusedTurn(
  input: FocusedTurnPieces,
): FocusedTurnRecords | null {
  const stored = new Map<string, OpenContentBlock[]>(
    input.envelopes.map((record) => [record.messageId, []]),
  );
  for (const { messageId, blocks } of input.parts.flat()) {
    const held = stored.get(messageId);
    if (held === undefined) return null;
    held.push(...blocks);
  }
  return {
    records: [
      ...input.envelopes.map((record) => ({
        ...record,
        blocks: [...(stored.get(record.messageId) ?? []), ...record.blocks],
      })),
      ...steeredCopies(input.steered),
    ],
    // A running turn folds nothing, so its event names no message.
    events: eventCopies(input.events, false),
  };
}

/**
 * The digest and size of each of a turn's rows over the records served for
 * them, by row id: what the app computes again from the serve, so an index
 * entry has to carry these. `rows` are the whole turn's, whose context is
 * served as it is. `null` when the served records do not project to those rows.
 */
export function focusedRowBodies(
  rows: readonly TranscriptRowDescriptor[],
  served: FocusedTurnRecords,
): ReadonlyMap<string, TranscriptRowBody> | null {
  const servedById = new Map(
    projectTranscriptRows({
      messages: served.records,
      events: served.events,
      activeTurnId: null,
      chatId: "",
    }).map((row) => [row.rowId, row.source]),
  );
  const drawn: TranscriptRowDescriptor[] = [];
  for (const row of rows) {
    const source = servedById.get(row.rowId);
    if (source === undefined) return null;
    drawn.push({ ...row, source });
  }
  return transcriptRowBodies(drawn, {
    messages: served.records,
    events: served.events,
  });
}

/**
 * A shape of the turn the body does not reduce (`FocusedTurnDeclineReason`),
 * or `null`.
 */
export function declinedShape(
  blocks: readonly OpenContentBlock[],
  parts: ReadonlyMap<string, OpenContentBlock>,
): FocusedTurnDeclineReason | null {
  for (const block of blocks) {
    if (
      block.type === "tool_call" &&
      personReactionOf(block) !== null &&
      (block.parentBlockId ?? null) !== null
    ) {
      return "nested-reaction";
    }
    const request = requestStampOf(block);
    if (request !== null && request.settlement !== null) {
      // The copy must keep the settlement itself, not only the block.
      const copied = parts.get(block.blockId);
      const kept = copied === undefined ? null : requestStampOf(copied);
      if (
        kept === null ||
        kept.requestId !== request.requestId ||
        kept.settlement === null
      ) {
        return "unkept-request";
      }
    }
  }
  return null;
}

type RequestStamp = NonNullable<
  Extract<OpenContentBlock, { readonly type: "tool_call" }>["request"]
>;

/** The request a block raised, if it raised one. */
function requestStampOf(block: OpenContentBlock): RequestStamp | null {
  switch (block.type) {
    case "tool_call":
    case "file_change":
    case "approval":
      return block.request ?? null;
    default:
      return null;
  }
}

/**
 * The reduced records as a version reads them: each empty stub for an
 * emptied run named by its place among them, not by the private block it
 * stands in for, so private work inside a run moves no version.
 */
function canonicalEmptied(
  records: readonly AssistantRecord[],
  emptied: ReadonlySet<string>,
): unknown {
  let place = 0;
  return records.map((record) => ({
    ...record,
    blocks: record.blocks.map((block) => {
      if (!emptied.has(block.blockId)) return block;
      place += 1;
      return { ...block, blockId: `empty:${place}` };
    }),
  }));
}

/** A block the turn model kept, copied by the card it draws. */
export function partCopy(
  block: OpenContentBlock,
  model: FocusedSliceModel,
): OpenContentBlock {
  switch (block.type) {
    case "tool_call":
      return toolCallCopy(block);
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
      if (block.providerNotice === null && block.browserSession !== undefined) {
        return browserSessionCopy(block, block.browserSession);
      }
      if (block.providerNotice === null && block.answersEvent !== undefined) {
        return outsideAnswerCopy(block);
      }
      // The settled routing card wins over the unchecked-command line.
      return (
        noticeCopy(
          block,
          block.blockId === model.routingSettledNoticeId
            ? "settled"
            : "unchecked",
        ) ?? emptyStub(block, block.timestamp)
      );
    case "command":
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
export function cardAncestorIds(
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

const FILE_EDIT_BLOCK_MARKER = ":file-change:";

function fileEditApprovalPrefix(blockId: string): string | null {
  const at = blockId.lastIndexOf(FILE_EDIT_BLOCK_MARKER);
  return at < 0 ? null : blockId.slice(0, at + FILE_EDIT_BLOCK_MARKER.length);
}

/**
 * The edits a kept request card lists: its approval's other edits without a
 * request, in the same slice as drawn (folding is per homed slice,
 * `dedupeAndFoldRequestRows`); `"ambiguous"` when a slice holds two asking
 * edits of one approval.
 */
export function foldedSiblingIds(
  slices: readonly FocusedTurnSlice[],
  blocks: readonly OpenContentBlock[],
  parts: ReadonlyMap<string, OpenContentBlock>,
): readonly string[] | "ambiguous" {
  const ordered = [...slices].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const indexOf = new Map(blocks.map((block, index) => [block.blockId, index]));
  const entries = ordered.map((slice) => ({
    kind: "slice" as const,
    chunkIndex: slice.chunkIndex,
    blockIndices: slice.blockIds.flatMap((id) => {
      const index = indexOf.get(id);
      return index === undefined ? [] : [index];
    }),
  }));
  const homed = sliceBlockIndicesHomedToCards(
    {
      split: ordered.some((slice) => slice.split),
      entries,
      nextChunkIndex: (ordered.at(-1)?.chunkIndex ?? -1) + 1,
    },
    blocks,
  );
  const out: string[] = [];
  for (const entry of entries) {
    const members = (homed.get(entry.chunkIndex) ?? entry.blockIndices).map(
      (index) => blocks[index],
    );
    const stamped = new Set<string>();
    const prefixes = new Set<string>();
    for (const block of members) {
      if (block.type !== "file_change") continue;
      if ((block.request ?? null) === null) continue;
      const prefix = fileEditApprovalPrefix(block.blockId);
      if (prefix === null) continue;
      // Two asking edits of one approval in a slice: the app folds the
      // others into one of them by a rule the copy does not mirror.
      if (stamped.has(prefix)) return "ambiguous";
      stamped.add(prefix);
      if (parts.has(block.blockId)) prefixes.add(prefix);
    }
    for (const block of members) {
      if (block.type !== "file_change" || (block.request ?? null) !== null) {
        continue;
      }
      const prefix = fileEditApprovalPrefix(block.blockId);
      if (prefix !== null && prefixes.has(prefix)) out.push(block.blockId);
    }
  }
  return out;
}

/**
 * The first block of each run between steers (a slice in the app's plan)
 * that keeps nothing: it becomes an empty text block, so the run still plans
 * as a slice.
 */
export function firstBlocksOfEmptiedRuns(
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
export function leadingAutonomousResumeId(
  blocks: readonly OpenContentBlock[],
): string | null {
  const first = blocks.find((block) => block.type !== "steer");
  return first !== undefined && first.type === "autonomous_resume"
    ? first.blockId
    : null;
}

/** A card a lifted part nests under: enough to nest and lift, nothing of the card. */
export function cardStub(
  block: OpenContentBlock,
  startedAt: number,
): OpenContentBlock {
  if (block.type === "tool_call") {
    return {
      ...neutralToolCallCopy(block),
      toolName: "card",
      timestamp: startedAt,
      status: "completed",
      startedAt: null,
      endedAt: null,
    };
  }
  if (block.type === "subagent") {
    return {
      blockId: block.blockId,
      status: "completed",
      timestamp: startedAt,
      parentBlockId: block.parentBlockId,
      type: "subagent",
      name: "subagent",
      agentType: null,
      // Non-empty so the app draws it as a card and lifts its children.
      task: "…",
      progressUpdates: [],
      result: null,
      startedAt,
      spawnToolCallId: null,
      stopped: false,
      workflowMeta: null,
    };
  }
  return emptyStub(block, startedAt);
}

/**
 * A left-out block a late artifact card was placed by: a text stays a text,
 * which a card may go before; any other is a call, which every card may go
 * after.
 */
function anchorStub(block: OpenContentBlock): OpenContentBlock {
  if (block.type === "text") return emptyStub(block, block.timestamp);
  return neutralToolCallCopy({
    blockId: block.blockId,
    status: "completed",
    timestamp: block.timestamp,
    parentBlockId: null,
    toolName: "card",
    startedAt: blockStartedAt(block),
    endedAt: null,
    stopped: false,
  });
}

export function emptyStub(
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
 * A steer block. Who wrote it comes from its steered record when one
 * survives, else from the block; a block from before it carried its sender
 * names no one, and the app draws it as a person's. A person's carries its
 * text whole, as their own message does. Another agent's has its text marked
 * left out, as its record does; one from Traycer is not drawn.
 */
export function steerCopy(
  block: SteerBlock,
  steeredUsers: ReadonlyMap<string, UserRecord>,
): SteerBlock {
  const steered = steeredUsers.get(block.messageId);
  const sender = steered?.sender ?? block.sender;
  let content: SteerBlock["content"] = { type: "doc" };
  if (sender?.type !== "agent") {
    content = block.content;
  } else if (sender.agentId !== TRAYCER_SYSTEM_SENDER_AGENT_ID) {
    content = textLeftOut();
  }
  return {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: block.parentBlockId,
    type: "steer",
    queueItemId: block.queueItemId,
    messageId: block.messageId,
    content,
    mode: block.mode,
    sender: steerSenderCopy(sender),
  };
}

type AssistantProfile = NonNullable<AssistantRecord["turnProfile"]>;

/**
 * The turn's details (`FocusedTurnDetails`), chosen from all its records as
 * the app's turn accumulator chooses them, or `null` when none of its rows
 * draws a bubble the person can open details on. Its latest recorded cost
 * rides whether the turn runs or not, as the app shows it.
 */
export function turnDetails(
  input: FocusedTurnInput,
  byId: ReadonlyMap<string, OpenContentBlock>,
): FocusedTurnDetails | null {
  const first = input.records.at(0);
  const showsBubble = [...input.models.values()].some(
    (model) =>
      !model.hidden &&
      model.drawnIds.some((id) => {
        const block = byId.get(id);
        return block !== undefined && isPersonBubble(block);
      }),
  );
  if (first === undefined || !showsBubble) return null;
  let reasoningEffort: string | null = null;
  let serviceTier: string | null = null;
  let envCredentialVar: string | null = null;
  let costUsd: number | null = null;
  let costEstimated = false;
  let recorded: AssistantProfile | null = null;
  for (const record of input.records) {
    reasoningEffort = reasoningEffort ?? record.reasoningEffort;
    serviceTier = serviceTier ?? record.serviceTier;
    envCredentialVar = envCredentialVar ?? record.envCredentialVar;
    if (record.usage?.costUsd !== undefined) {
      costUsd = record.usage.costUsd;
      costEstimated = record.usage.costEstimated === true;
    }
    if (record.turnProfile !== undefined) recorded = record.turnProfile;
  }
  return {
    agentId: first.sender.agentId,
    displayName: first.sender.displayName,
    reasoningEffort,
    serviceTier,
    envCredentialVar,
    profileLabel: recorded === null ? null : profileLabelFromSnapshot(recorded),
    costUsd,
    costEstimated,
  };
}

/**
 * A drawn call the bots view shows as a bubble the person can react to and
 * open details on: a send to the person that is not drawn as a request
 * instead (`projectToolSegment`'s precedence).
 */
export function isPersonBubble(block: OpenContentBlock): boolean {
  if (block.type !== "tool_call") return false;
  if (drawsRequestCard(block)) return false;
  return personMessageOf(block) !== null;
}

/** The blocks a slice's row draws, waits on or reads as a mark. */
export function shownIds(model: FocusedSliceModel): readonly string[] {
  return [
    ...model.drawnIds,
    ...model.pendingInterviewIds,
    ...model.pendingApprovalIds,
    ...model.decorationIds,
    ...model.exchangeIds,
  ];
}

/**
 * A row's part ids in the renderer's display order: its segments' order (the
 * artifact cards already placed, `focused-placement.ts`), a card's lifted
 * parts at the card's place.
 */
export function displayOrder(model: FocusedSliceModel): readonly string[] {
  const shown = new Set(shownIds(model));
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
