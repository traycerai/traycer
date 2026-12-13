import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  focusedUserRowClass,
  type FocusedRowClass,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  focusedTurnSlices,
  type FocusedSliceModel,
  type FocusedTurnSlice,
} from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import {
  buildTranscriptRecordLookup,
  type TranscriptRecordLookup,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import type {
  TranscriptRowDescriptor,
  TranscriptRowSource,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

type Lookup = TranscriptRecordLookup<OpenMessage, OpenChatEvent>;

/** A turn's slice models, or `unknown` when its inputs are not all present. */
export type FocusedTurnModels =
  | ReadonlyMap<number, FocusedSliceModel>
  | "unknown";

/**
 * The focused class of each row, parallel to `rows`, with each turn's slice
 * models by turn key.
 *
 * `messages` and `events` are the records the rows render from: a fold unit's
 * or a whole chat's. A turn is read from its own records only
 * (`source.messageIds`): a record a row names that is not among them makes
 * the turn's rows `full`, as does a block id used twice in it, or slices that
 * are not the turn's whole run (a chunk index repeated or skipped): a partial
 * turn can move a send's home or the turn's anchor.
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
  const slicesByTurn = new Map<string, FocusedTurnSlice[]>();
  const sourcesByTurn = new Map<
    string,
    Extract<TranscriptRowSource, { kind: "assistant-slice" }>
  >();
  for (const row of rows) {
    const { source } = row;
    if (source.kind !== "assistant-slice") continue;
    const slices = slicesByTurn.get(source.turnKey) ?? [];
    slices.push({
      chunkIndex: source.chunkIndex,
      split: source.split,
      blockIds: source.blockIds,
    });
    slicesByTurn.set(source.turnKey, slices);
    sourcesByTurn.set(source.turnKey, source);
  }
  const turns = new Map<string, FocusedTurnModels>();
  for (const [turnKey, slices] of slicesByTurn) {
    const source = sourcesByTurn.get(turnKey);
    if (source === undefined) continue;
    turns.set(turnKey, turnModels(source, slices, lookup));
  }
  return {
    classes: rows.map((row) => rowClass(row, lookup, turns)),
    turns,
  };
}

function turnModels(
  source: Extract<TranscriptRowSource, { kind: "assistant-slice" }>,
  slices: readonly FocusedTurnSlice[],
  lookup: Lookup,
): FocusedTurnModels {
  if (!isWholeRun(slices)) return "unknown";
  const blocks = turnBlocks(source.messageIds, lookup);
  if (blocks === "unknown") return "unknown";
  if (source.steeredMessageIds.some((id) => !lookup.messagesById.has(id))) {
    return "unknown";
  }
  const events: OpenChatEvent[] = [];
  for (const eventId of source.decoratingEventIds) {
    const event = lookup.eventsById.get(eventId);
    if (event === undefined) return "unknown";
    events.push(event);
  }
  return focusedTurnSlices({
    slices,
    blocksById: blocks.byId,
    harnessId: blocks.harnessId,
    events,
  });
}

/** Whether the slices' chunk indices are exactly 0, 1, 2, ... once each. */
function isWholeRun(slices: readonly FocusedTurnSlice[]): boolean {
  const indices = slices.map((slice) => slice.chunkIndex).sort((a, b) => a - b);
  return indices.every((chunkIndex, position) => chunkIndex === position);
}

/**
 * A turn's blocks by id and its harness, or `unknown` when a record the turn
 * names is missing or not an assistant record, or a block id repeats.
 */
function turnBlocks(
  messageIds: readonly string[],
  lookup: Lookup,
):
  | {
      readonly byId: ReadonlyMap<string, OpenContentBlock>;
      readonly harnessId: string | null;
    }
  | "unknown" {
  const byId = new Map<string, OpenContentBlock>();
  let harnessId: string | null = null;
  for (const messageId of messageIds) {
    const message = lookup.messagesById.get(messageId);
    if (message === undefined || message.role !== "assistant") {
      return "unknown";
    }
    harnessId ??= message.sender.harnessId;
    for (const block of message.blocks) {
      if (byId.has(block.blockId)) return "unknown";
      byId.set(block.blockId, block);
    }
  }
  return { byId, harnessId };
}

function rowClass(
  row: TranscriptRowDescriptor,
  lookup: Lookup,
  turns: ReadonlyMap<string, FocusedTurnModels>,
): FocusedRowClass {
  const { source } = row;
  switch (source.kind) {
    case "user":
    case "steer":
      return userRowClass(row, lookup);
    case "assistant-slice": {
      const models = turns.get(source.turnKey);
      if (models === undefined || models === "unknown") return "full";
      return models.get(source.chunkIndex)?.focusedClass ?? "full";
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
 * A user or steer row. A steer whose record survives reads its author from
 * the record; a steer orphaned by a rewrite (the projection names no record)
 * reads it from the steer block, and a steer block from before the block
 * carried its sender cannot say who wrote it: that row is `full`.
 */
function userRowClass(
  row: TranscriptRowDescriptor,
  lookup: Lookup,
): FocusedRowClass {
  const { source } = row;
  if (source.kind === "user") {
    const message = lookup.messagesById.get(source.messageId);
    if (message === undefined || message.role !== "user") return "full";
    const sentByAgent = message.sender.type === "agent";
    return focusedUserRowClass({
      rowId: row.rowId,
      sentByAgent,
      personReaction:
        !sentByAgent &&
        personReactionOfContent(message.message.content) !== null,
    });
  }
  if (source.kind !== "steer") return "full";
  if (source.steeredMessageId !== null) {
    const message = lookup.messagesById.get(source.steeredMessageId);
    if (message === undefined || message.role !== "user") return "full";
    const sentByAgent = message.sender.type === "agent";
    return focusedUserRowClass({
      rowId: row.rowId,
      sentByAgent,
      personReaction:
        !sentByAgent &&
        personReactionOfContent(message.message.content) !== null,
    });
  }
  const blocks = turnBlocks(source.messageIds, lookup);
  if (blocks === "unknown") return "full";
  const block = blocks.byId.get(source.blockId);
  if (block === undefined || block.type !== "steer" || block.sender === null) {
    return "full";
  }
  const sentByAgent = block.sender.type === "agent";
  return focusedUserRowClass({
    rowId: row.rowId,
    sentByAgent,
    personReaction:
      !sentByAgent && personReactionOfContent(block.content) !== null,
  });
}
