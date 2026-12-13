import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  focusedUserRowClass,
  type FocusedRowClass,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  focusedTurnSlices,
  type FocusedSliceModel,
} from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import {
  buildTranscriptRecordLookup,
  type TranscriptRecordLookup,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  planAssistantTurnRows,
  type TranscriptRowDescriptor,
  type TranscriptRowSource,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

type Lookup = TranscriptRecordLookup<OpenMessage, OpenChatEvent>;
type SliceSource = Extract<TranscriptRowSource, { kind: "assistant-slice" }>;
type SteerSource = Extract<TranscriptRowSource, { kind: "steer" }>;
type UserRecord = Extract<OpenMessage, { readonly role: "user" }>;

/** A turn's slice models, or `unknown` when its inputs are not all present. */
export type FocusedTurnModels =
  | ReadonlyMap<number, FocusedSliceModel>
  | "unknown";

/** A turn whose rows and records were checked whole (see {@link checkedTurn}). */
interface CheckedTurn {
  readonly blocksById: ReadonlyMap<string, OpenContentBlock>;
  readonly steeredUsers: ReadonlyMap<string, UserRecord>;
  readonly models: ReadonlyMap<number, FocusedSliceModel>;
}

/**
 * The focused class of each row, parallel to `rows`, with each turn's slice
 * models by turn key (an empty map for a checked turn of steers alone, which
 * plans no slice).
 *
 * `messages` and `events` are the records the rows render from: a fold unit's
 * or a whole chat's. Each turn is checked once, whole, before any of its rows
 * is classified ({@link checkedTurn}): when the turn's rows are not the turn's
 * whole plan, or a record or event they name is missing, repeated or of the
 * wrong kind, every row of the turn is `full`. A partial turn can move a
 * send's home or the turn's anchor, so no row of it is read on its own.
 */
export function focusedRowClasses(
  rows: readonly TranscriptRowDescriptor[],
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): {
  readonly classes: readonly FocusedRowClass[];
  readonly turns: ReadonlyMap<string, FocusedTurnModels>;
} {
  const lookup = buildTranscriptRecordLookup(messages, events);
  const repeated = repeatedRecordIds(messages, events);
  const sourcesByTurn = new Map<string, (SliceSource | SteerSource)[]>();
  for (const row of rows) {
    const { source } = row;
    if (source.kind !== "assistant-slice" && source.kind !== "steer") continue;
    const sources = sourcesByTurn.get(source.turnKey) ?? [];
    sources.push(source);
    sourcesByTurn.set(source.turnKey, sources);
  }
  const checked = new Map<string, CheckedTurn | "unknown">();
  for (const [turnKey, sources] of sourcesByTurn) {
    checked.set(turnKey, checkedTurn(sources, lookup, repeated));
  }
  const turns = new Map<string, FocusedTurnModels>();
  for (const [turnKey, turn] of checked) {
    turns.set(turnKey, turn === "unknown" ? "unknown" : turn.models);
  }
  return {
    classes: rows.map((row) => rowClass(row, lookup, repeated, checked)),
    turns,
  };
}

/** Message and event ids the given records hold more than once. */
function repeatedRecordIds(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): ReadonlySet<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const id of [
    ...messages.map((message) => message.messageId),
    ...events.map((event) => `event:${event.eventId}`),
  ]) {
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
  }
  return repeated;
}

/**
 * A turn checked whole, or `unknown`:
 *
 * - its rows agree on the turn's records, steered records and decorating
 *   events;
 * - each named record is present once and of its kind (assistant records,
 *   steered user records), with no block id used twice; each event is present
 *   once;
 * - its rows are exactly the turn's plan (`planAssistantTurnRows` over the
 *   turn's blocks): every slice with its chunk index, split flag and ordered
 *   block ids, every steer with its block, queue item and steered record, and
 *   at most a stopped turn's empty trailing boundary besides.
 */
function checkedTurn(
  sources: readonly (SliceSource | SteerSource)[],
  lookup: Lookup,
  repeated: ReadonlySet<string>,
): CheckedTurn | "unknown" {
  const [first] = sources;
  if (first === undefined) return "unknown";
  const slices = sources.filter(
    (source): source is SliceSource => source.kind === "assistant-slice",
  );
  const steers = sources.filter(
    (source): source is SteerSource => source.kind === "steer",
  );
  const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((id, index) => id === b[index]);
  if (
    sources.some(
      (source) =>
        !sameIds(source.messageIds, first.messageIds) ||
        !sameIds(source.steeredMessageIds, first.steeredMessageIds),
    ) ||
    slices.some(
      (slice) =>
        !sameIds(slice.decoratingEventIds, slices[0]?.decoratingEventIds ?? []),
    )
  ) {
    return "unknown";
  }

  const blocks: OpenContentBlock[] = [];
  const blocksById = new Map<string, OpenContentBlock>();
  let harnessId: string | null = null;
  for (const messageId of first.messageIds) {
    const message = lookup.messagesById.get(messageId);
    if (
      message === undefined ||
      message.role !== "assistant" ||
      repeated.has(messageId)
    ) {
      return "unknown";
    }
    harnessId ??= message.sender.harnessId;
    for (const block of message.blocks) {
      if (blocksById.has(block.blockId)) return "unknown";
      blocksById.set(block.blockId, block);
      blocks.push(block);
    }
  }
  const steeredUsers = new Map<string, UserRecord>();
  for (const messageId of first.steeredMessageIds) {
    const message = lookup.messagesById.get(messageId);
    if (
      message === undefined ||
      message.role !== "user" ||
      repeated.has(messageId)
    ) {
      return "unknown";
    }
    steeredUsers.set(messageId, message);
  }
  const events: OpenChatEvent[] = [];
  for (const eventId of slices[0]?.decoratingEventIds ?? []) {
    const event = lookup.eventsById.get(eventId);
    if (event === undefined || repeated.has(`event:${eventId}`)) {
      return "unknown";
    }
    events.push(event);
  }

  if (!matchesPlan(slices, steers, blocks, steeredUsers)) return "unknown";
  const models = focusedTurnSlices({
    slices: slices.map((slice) => ({
      chunkIndex: slice.chunkIndex,
      split: slice.split,
      blockIds: slice.blockIds,
    })),
    blocksById,
    harnessId,
    events,
  });
  if (models === "unknown") return "unknown";
  return { blocksById, steeredUsers, models };
}

/** Whether a turn's slice and steer rows are exactly its plan's. */
function matchesPlan(
  slices: readonly SliceSource[],
  steers: readonly SteerSource[],
  blocks: readonly OpenContentBlock[],
  steeredUsers: ReadonlyMap<string, UserRecord>,
): boolean {
  const plan = planAssistantTurnRows(blocks);
  const planned = new Map<number, readonly string[]>();
  const plannedSteers = new Map<string, OpenContentBlock>();
  for (const entry of plan.entries) {
    if (entry.kind === "slice") {
      planned.set(
        entry.chunkIndex,
        entry.blockIndices.map((index) => blocks[index]?.blockId ?? ""),
      );
    } else {
      const block = blocks[entry.blockIndex];
      if (block !== undefined) plannedSteers.set(block.blockId, block);
    }
  }
  const seenChunks = new Set<number>();
  let boundary = false;
  for (const slice of slices) {
    if (seenChunks.has(slice.chunkIndex)) return false;
    seenChunks.add(slice.chunkIndex);
    if (slice.synthesizedBoundary) {
      // A stopped turn ending on a steer gets an empty row after its plan.
      if (
        boundary ||
        slice.blockIds.length > 0 ||
        slice.chunkIndex !== plan.nextChunkIndex ||
        !slice.split ||
        plan.entries.at(-1)?.kind !== "steer"
      ) {
        return false;
      }
      boundary = true;
      continue;
    }
    const ids = planned.get(slice.chunkIndex);
    if (
      ids === undefined ||
      slice.split !== plan.split ||
      ids.length !== slice.blockIds.length ||
      ids.some((id, index) => id !== slice.blockIds[index])
    ) {
      return false;
    }
  }
  if (seenChunks.size - (boundary ? 1 : 0) !== planned.size) return false;
  const seenSteers = new Set<string>();
  for (const steer of steers) {
    const block = plannedSteers.get(steer.blockId);
    if (
      block === undefined ||
      block.type !== "steer" ||
      seenSteers.has(steer.blockId) ||
      steer.queueItemId !== block.queueItemId ||
      steer.steeredMessageId !==
        (steeredUsers.has(block.messageId) ? block.messageId : null)
    ) {
      return false;
    }
    seenSteers.add(steer.blockId);
  }
  return seenSteers.size === plannedSteers.size;
}

function rowClass(
  row: TranscriptRowDescriptor,
  lookup: Lookup,
  repeated: ReadonlySet<string>,
  checked: ReadonlyMap<string, CheckedTurn | "unknown">,
): FocusedRowClass {
  const { source } = row;
  switch (source.kind) {
    case "user": {
      const message = lookup.messagesById.get(source.messageId);
      if (
        message === undefined ||
        message.role !== "user" ||
        repeated.has(source.messageId)
      ) {
        return "full";
      }
      return authoredClass(
        row.rowId,
        message.sender.type === "agent",
        message.message.content,
      );
    }
    case "steer": {
      const turn = checked.get(source.turnKey);
      if (turn === undefined || turn === "unknown") return "full";
      return steerRowClass(row.rowId, source, turn);
    }
    case "assistant-slice": {
      const turn = checked.get(source.turnKey);
      if (turn === undefined || turn === "unknown") return "full";
      return turn.models.get(source.chunkIndex)?.focusedClass ?? "full";
    }
    case "notification-anchor":
      return lookup.eventsById.has(source.eventId) ? "drawn" : "full";
    case "stopped-turn":
    case "forked-chat-link":
    case "imported-chat-marker":
    case "auto-judge-unattended-denial":
    case "auto-judge-notice":
    case "setup-card":
      return "none";
  }
}

/**
 * A steer row of a checked turn. A steer whose record survives reads its
 * author from the record; a steer orphaned by a rewrite (the projection names
 * no record) reads it from the steer block, and a steer block from before the
 * block carried its sender cannot say who wrote it: that row is `full`.
 */
function steerRowClass(
  rowId: string,
  source: SteerSource,
  turn: CheckedTurn,
): FocusedRowClass {
  if (source.steeredMessageId !== null) {
    const message = turn.steeredUsers.get(source.steeredMessageId);
    if (message === undefined) return "full";
    return authoredClass(
      rowId,
      message.sender.type === "agent",
      message.message.content,
    );
  }
  const block = turn.blocksById.get(source.blockId);
  if (block === undefined || block.type !== "steer" || block.sender === null) {
    return "full";
  }
  return authoredClass(rowId, block.sender.type === "agent", block.content);
}

function authoredClass(
  rowId: string,
  sentByAgent: boolean,
  content: UserRecord["message"]["content"],
): FocusedRowClass {
  return focusedUserRowClass({
    rowId,
    sentByAgent,
    personReaction: !sentByAgent && personReactionOfContent(content) !== null,
  });
}
