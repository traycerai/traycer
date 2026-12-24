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
import { notificationAnchorRowSource } from "@traycer/protocol/persistence/chat-transcript/row-order";
import {
  accumulateDurableTurns,
  assistantTurnRowSources,
  decoratingEventIdsByTurn,
  planAssistantTurnRows,
  userMessagesById,
  type DurableTurnAccumulator,
  type TranscriptRowDescriptor,
  type TranscriptRowSource,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  setupEventsByWorkspace,
  setupFailureUnsettled,
} from "@traycer/protocol/persistence/chat-transcript/setup-card-windows";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

type Lookup = TranscriptRecordLookup<OpenMessage, OpenChatEvent>;
type SliceSource = Extract<TranscriptRowSource, { kind: "assistant-slice" }>;
type SteerSource = Extract<TranscriptRowSource, { kind: "steer" }>;
type SetupCardSource = Extract<TranscriptRowSource, { kind: "setup-card" }>;
type UserRecord = Extract<OpenMessage, { readonly role: "user" }>;
type AssistantRecord = Extract<OpenMessage, { readonly role: "assistant" }>;

/** A turn's slice models, or `unknown` when its inputs are not all present. */
export type FocusedTurnModels =
  | ReadonlyMap<number, FocusedSliceModel>
  | "unknown";

/** A turn as the records given make it (see {@link checkedTurn}). */
export interface FocusedCheckedTurn {
  /** The turn's assistant records, in the projection's order. */
  readonly records: readonly AssistantRecord[];
  /** Its slices as its records plan them (a stopped boundary where asked). */
  readonly slices: readonly FocusedTurnSlice[];
  readonly blocksById: ReadonlyMap<string, OpenContentBlock>;
  /** The steered user records given, by message id. */
  readonly steeredUsers: ReadonlyMap<string, UserRecord>;
  /** The events given that decorate the turn. */
  readonly events: readonly OpenChatEvent[];
  readonly models: ReadonlyMap<number, FocusedSliceModel>;
}

/**
 * The focused class of each row, parallel to `rows`, with each turn's slice
 * models by turn key (an empty map for a turn of steers alone, which plans no
 * slice).
 *
 * `messages` and `events` are the records the rows render from: a fold unit's
 * or a whole chat's. A turn is made from them, not from its rows: its records
 * are every assistant record given with its turn key, its plan is
 * `planAssistantTurnRows` of their blocks, and its decorating events are those
 * the events given decorate it with. Its rows only say which outputs are
 * wanted: a row whose source is not the one those records give it (a row
 * stored from other records, or the records given not the whole turn) makes
 * every row of the turn `full`, as does a record or event given twice.
 */
export function focusedRowClasses(
  rows: readonly TranscriptRowDescriptor[],
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): {
  readonly classes: readonly FocusedRowClass[];
  readonly turns: ReadonlyMap<string, FocusedTurnModels>;
  /**
   * Each turn as the records given made it, for what is sent of it: a
   * snapshot that shares nothing with the records given.
   */
  readonly checked: ReadonlyMap<string, FocusedCheckedTurn | "unknown">;
} {
  const lookup = buildTranscriptRecordLookup(messages, events);
  const repeated = repeatedRecordIds(messages, events);
  const given: GivenTurns = {
    turns: accumulateDurableTurns(messages),
    usersById: userMessagesById(messages),
    decorating: decoratingEventIdsByTurn(events),
    lookup,
    repeated,
  };
  const rowsByTurn = new Map<string, TranscriptRowDescriptor[]>();
  for (const row of rows) {
    const { source } = row;
    if (source.kind !== "assistant-slice" && source.kind !== "steer") continue;
    const turnRows = rowsByTurn.get(source.turnKey) ?? [];
    turnRows.push(row);
    rowsByTurn.set(source.turnKey, turnRows);
  }
  const checked = new Map<string, FocusedCheckedTurn | "unknown">();
  const turns = new Map<string, FocusedTurnModels>();
  for (const [turnKey, turnRows] of rowsByTurn) {
    const turn = checkedTurn(turnKey, turnRows, given);
    checked.set(turnKey, turn);
    turns.set(turnKey, turn === "unknown" ? "unknown" : turn.models);
  }
  return {
    classes: rows.map((row) => rowClass(row, lookup, repeated, checked)),
    turns,
    checked,
  };
}

interface GivenTurns {
  readonly turns: ReadonlyMap<string, DurableTurnAccumulator>;
  readonly usersById: ReadonlyMap<string, UserRecord>;
  readonly decorating: ReadonlyMap<string, readonly string[]>;
  readonly lookup: Lookup;
  readonly repeated: ReadonlySet<string>;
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
 * The turn the records given make, or `unknown` when any of its rows is not
 * the row those records give (`assistantTurnRowSources`), or a record, event
 * or block id it uses is given twice.
 */
function checkedTurn(
  turnKey: string,
  turnRows: readonly TranscriptRowDescriptor[],
  given: GivenTurns,
): FocusedCheckedTurn | "unknown" {
  const turn = given.turns.get(turnKey);
  if (turn === undefined) return "unknown";
  const decoratingEventIds = given.decorating.get(turnKey) ?? [];
  if (
    turn.messageIds.some((id) => given.repeated.has(id)) ||
    decoratingEventIds.some((id) => given.repeated.has(`event:${id}`))
  ) {
    return "unknown";
  }
  const plan = planAssistantTurnRows(turn.blocks);
  const expected = assistantTurnRowSources({
    turn,
    plan,
    usersById: given.usersById,
    decoratingEventIds,
    // The records allow a stopped turn's boundary only after a trailing
    // steer.
    boundary: plan.entries.at(-1)?.kind === "steer",
  });
  const expectedById = new Map(
    expected.map(({ rowId, source }) => [rowId, source]),
  );
  for (const row of turnRows) {
    const source = expectedById.get(row.rowId);
    if (source === undefined || !sameTurnSource(source, row.source)) {
      return "unknown";
    }
  }

  const blocksById = new Map<string, OpenContentBlock>();
  for (const block of turn.blocks) {
    if (blocksById.has(block.blockId)) return "unknown";
    blocksById.set(block.blockId, block);
  }
  const steeredUsers = new Map<string, UserRecord>();
  for (const block of turn.blocks) {
    if (block.type !== "steer") continue;
    const user = given.usersById.get(block.messageId);
    if (user === undefined) continue;
    if (given.repeated.has(block.messageId)) return "unknown";
    steeredUsers.set(block.messageId, user);
  }
  const events = decoratingEventIds.flatMap((id) => {
    const event = given.lookup.eventsById.get(id);
    return event === undefined ? [] : [event];
  });
  const records = turn.messageIds.flatMap((id) => {
    const record = given.lookup.messagesById.get(id);
    return record !== undefined && record.role === "assistant" ? [record] : [];
  });
  // The boundary is modelled only where a row asks for it: whether a stopped
  // turn has one rests on its events, which the rows decide.
  const slices: readonly FocusedTurnSlice[] = expected.flatMap(
    ({ rowId, source }) =>
      source.kind === "assistant-slice" &&
      (!source.synthesizedBoundary ||
        turnRows.some((row) => row.rowId === rowId))
        ? [
            {
              chunkIndex: source.chunkIndex,
              split: source.split,
              blockIds: source.blockIds,
            },
          ]
        : [],
  );
  const models = focusedTurnSlices({
    slices,
    blocksById,
    harnessId: records[0]?.sender.harnessId ?? null,
    events,
  });
  if (models === "unknown") return "unknown";
  // One snapshot of it all, so nothing the caller is handed is shared with
  // the records given, and the copies keep pointing at one another.
  return structuredClone({
    records,
    slices,
    blocksById,
    steeredUsers,
    events,
    models,
  });
}

/** Whether a row's stored source is the one a turn's records give it. */
function sameTurnSource(
  expected: SliceSource | SteerSource,
  actual: TranscriptRowSource,
): boolean {
  const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((id, index) => id === b[index]);
  if (
    actual.kind !== expected.kind ||
    actual.turnKey !== expected.turnKey ||
    !sameIds(actual.messageIds, expected.messageIds) ||
    !sameIds(actual.steeredMessageIds, expected.steeredMessageIds)
  ) {
    return false;
  }
  if (expected.kind === "steer" && actual.kind === "steer") {
    return (
      actual.steeredMessageId === expected.steeredMessageId &&
      actual.blockId === expected.blockId &&
      actual.queueItemId === expected.queueItemId
    );
  }
  return (
    expected.kind === "assistant-slice" &&
    actual.kind === "assistant-slice" &&
    actual.chunkIndex === expected.chunkIndex &&
    actual.split === expected.split &&
    actual.synthesizedBoundary === expected.synthesizedBoundary &&
    sameIds(actual.blockIds, expected.blockIds) &&
    sameIds(actual.decoratingEventIds, expected.decoratingEventIds)
  );
}

function rowClass(
  row: TranscriptRowDescriptor,
  lookup: Lookup,
  repeated: ReadonlySet<string>,
  checked: ReadonlyMap<string, FocusedCheckedTurn | "unknown">,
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
    case "notification-anchor": {
      const event = lookup.eventsById.get(source.eventId);
      return event !== undefined &&
        !repeated.has(`event:${source.eventId}`) &&
        notificationAnchorRowSource(event) !== null
        ? "drawn"
        : "full";
    }
    case "setup-card":
      // A closed window keeps its last state: a failure there is history.
      return row.context.setupWindowIsActive === false
        ? "none"
        : liveSetupCardClass(source, lookup, repeated);
    case "stopped-turn":
    case "forked-chat-link":
    case "imported-chat-marker":
    case "auto-judge-unattended-denial":
    case "auto-judge-notice":
      return "none";
  }
}

/**
 * The live worktree setup line: drawn from a workspace's setup failing until
 * it settles, since the reason and Retry are the person's to act on and the
 * retry they started is theirs to follow.
 */
function liveSetupCardClass(
  source: SetupCardSource,
  lookup: Lookup,
  repeated: ReadonlySet<string>,
): FocusedRowClass {
  const events: OpenChatEvent[] = [];
  for (const id of source.eventIds) {
    const event = lookup.eventsById.get(id);
    if (event === undefined || repeated.has(`event:${id}`)) return "full";
    events.push(event);
  }
  return [...setupEventsByWorkspace(events).values()].some(
    setupFailureUnsettled,
  )
    ? "drawn"
    : "none";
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
  turn: FocusedCheckedTurn,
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
