import { isBotGreetingMessage } from "@traycer/protocol/host/courier/constants";
import { isOutsideRecord } from "@traycer/protocol/persistence/chat-transcript/focused-outside";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  focusedUserRowClass,
  type FocusedRowClass,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  focusedTurnSlices,
  sliceExchangeAgentIds,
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
  setupWorkspaceState,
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

/**
 * A turn's slice models, or `unknown` when its rows are sent whole: its inputs
 * are not all present, or it is from before the old-history cut.
 */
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
  /**
   * A message from outside started the turn or was steered into it, so its
   * copy keeps more (`focused-outside`).
   */
  readonly outside: boolean;
  readonly models: ReadonlyMap<number, FocusedSliceModel>;
}

/**
 * The focused class of each row, parallel to `rows`, with the agents whose
 * being the task's bots would draw it, and each turn's slice models by turn
 * key (an empty map for a turn of steers alone, which plans no slice).
 *
 * `messages` and `events` are the records the rows render from: a fold unit's
 * or a whole chat's. A turn is made from them, not from its rows: its records
 * are every assistant record given with its turn key, its plan is
 * `planAssistantTurnRows` of their blocks, and its decorating events are those
 * the events given decorate it with. Its rows only say which outputs are
 * wanted: a row whose source is not the one those records give it (a row
 * stored from other records, or the records given not the whole turn) makes
 * every row of the turn `full`, as does a record or event given twice.
 *
 * `oldHistoryCut` is when the person's first message since bots in tasks was
 * made, in a chat converted from before them, and `null` in every other. The
 * app draws each row made before it in the classic view (`isOldHistoryRow` in
 * `old-history-cut.ts`), so such a row is `full`. A turn's rows share one
 * time, so a turn is wholly on one side.
 */
export function focusedRowClasses(
  rows: readonly TranscriptRowDescriptor[],
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  oldHistoryCut: number | null,
): {
  readonly classes: readonly FocusedRowClass[];
  /**
   * Parallel to `rows`: for a row not drawn by itself (`exchange`,
   * `decoration`, `pending`) that holds messages exchanged with other agents,
   * those agents' ids; `null` for every other row. The app draws the row when
   * one of them is a bot or a thread of the task.
   */
  readonly exchangeAgentIds: readonly (readonly string[] | null)[];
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
  const isOld = (row: TranscriptRowDescriptor): boolean =>
    oldHistoryCut !== null && row.createdAt < oldHistoryCut;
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
    const turn = turnRows.some(isOld)
      ? "unknown"
      : checkedTurn(turnKey, turnRows, given);
    checked.set(turnKey, turn);
    turns.set(turnKey, turn === "unknown" ? "unknown" : turn.models);
  }
  const answers = rows.map((row) =>
    isOld(row) ? settled("full") : rowAnswer(row, lookup, repeated, checked),
  );
  return {
    classes: answers.map((answer) => answer.focusedClass),
    exchangeAgentIds: answers.map((answer) => answer.exchangeAgentIds),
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
  const startedOn = events.flatMap(({ type, messageId }) => {
    const user =
      type === "turn.started" && messageId !== null
        ? given.usersById.get(messageId)
        : undefined;
    return user === undefined ? [] : [user];
  });
  const outside = [...startedOn, ...steeredUsers.values()].some(
    isOutsideRecord,
  );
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
    outside,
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
    outside,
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

/** A row's class, and the agents whose being the task's bots would draw it. */
export interface FocusedRowAnswer {
  readonly focusedClass: FocusedRowClass;
  readonly exchangeAgentIds: readonly string[] | null;
}

/** A row whose class no other agent bears on. */
function settled(focusedClass: FocusedRowClass): FocusedRowAnswer {
  return { focusedClass, exchangeAgentIds: null };
}

function rowAnswer(
  row: TranscriptRowDescriptor,
  lookup: Lookup,
  repeated: ReadonlySet<string>,
  checked: ReadonlyMap<string, FocusedCheckedTurn | "unknown">,
): FocusedRowAnswer {
  const { source } = row;
  switch (source.kind) {
    case "user": {
      const message = lookup.messagesById.get(source.messageId);
      if (
        message === undefined ||
        message.role !== "user" ||
        repeated.has(source.messageId)
      ) {
        return settled("full");
      }
      return authoredRowAnswer(
        row.rowId,
        message.sender,
        message.message.content,
      );
    }
    case "steer": {
      const turn = checked.get(source.turnKey);
      if (turn === undefined || turn === "unknown") return settled("full");
      return steerRowAnswer(row.rowId, source, turn);
    }
    case "assistant-slice": {
      const turn = checked.get(source.turnKey);
      if (turn === undefined || turn === "unknown") return settled("full");
      const model = turn.models.get(source.chunkIndex);
      return model === undefined
        ? settled("full")
        : {
            focusedClass: model.focusedClass,
            exchangeAgentIds: sliceExchangeAgentIds(model),
          };
    }
    case "notification-anchor": {
      const event = lookup.eventsById.get(source.eventId);
      return settled(
        event !== undefined &&
          !repeated.has(`event:${source.eventId}`) &&
          notificationAnchorRowSource(event) !== null
          ? "drawn"
          : "full",
      );
    }
    case "setup-card":
      // A closed window keeps its last state: a failure there is history.
      return settled(
        row.context.setupWindowIsActive === false
          ? "none"
          : liveSetupCardClass(source, lookup, repeated),
      );
    case "imported-chat-marker":
      // Never drawn, but the composer reads from it which model to offer.
      return settled("full");
    case "stopped-turn": {
      const trigger = lookup.messagesById.get(source.triggeringMessageId);
      return settled(
        trigger?.role === "user" && isOutsideRecord(trigger) ? "full" : "none",
      );
    }
    case "forked-chat-link":
    case "auto-judge-unattended-denial":
    case "auto-judge-notice":
      return settled("none");
  }
}

/**
 * The live worktree setup line: drawn from a workspace's setup failing until
 * it settles, since the reason and Retry are the person's to act on and the
 * retry they started is theirs to follow. One in flight is `pending`: the
 * bot's working line names its step.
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
  const workspaces = [...setupEventsByWorkspace(events).values()];
  if (workspaces.some(setupFailureUnsettled)) return "drawn";
  return workspaces.some((workspace) => {
    const state = setupWorkspaceState(workspace);
    return state === "creating" || state === "setting-up";
  })
    ? "pending"
    : "none";
}

/**
 * A steer row of a checked turn. A steer whose record survives reads its
 * author from the record; a steer orphaned by a rewrite (the projection names
 * no record) reads it from the steer block. A steer block from before the
 * block carried its sender names no author, and the app draws it as a
 * person's.
 */
function steerRowAnswer(
  rowId: string,
  source: SteerSource,
  turn: FocusedCheckedTurn,
): FocusedRowAnswer {
  if (source.steeredMessageId !== null) {
    const message = turn.steeredUsers.get(source.steeredMessageId);
    if (message === undefined) return settled("full");
    return authoredRowAnswer(rowId, message.sender, message.message.content);
  }
  const block = turn.blocksById.get(source.blockId);
  if (block === undefined || block.type !== "steer") return settled("full");
  return authoredRowAnswer(rowId, block.sender, block.content);
}

/** The answer for a row someone wrote: a user row's, or a steer's by its author. */
export function authoredRowAnswer(
  rowId: string,
  sender: UserRecord["sender"] | null,
  content: UserRecord["message"]["content"],
): FocusedRowAnswer {
  const agentId = sender?.type === "agent" ? sender.agentId : null;
  // Never drawn, but the projection has to read it to draw the greeting turn
  // after it.
  if (isBotGreetingMessage({ messageId: rowId, senderAgentId: agentId })) {
    return settled("full");
  }
  const focusedClass = focusedUserRowClass({
    rowId,
    sentByAgent: agentId !== null,
    personReaction:
      agentId === null && personReactionOfContent(content) !== null,
  });
  return {
    focusedClass,
    exchangeAgentIds:
      focusedClass === "exchange" && agentId !== null ? [agentId] : null,
  };
}
