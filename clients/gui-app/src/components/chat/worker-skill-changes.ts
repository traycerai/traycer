import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type {
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/*
 * Where the skill changes of a bot's workers stand in the bot's own chat.
 *
 * No block of the chat holds one: the app lays each into the turn it was made
 * in, as the segment a skill change of the bot's own is. A row of its own would
 * not do. The list places rows by the host's numbering, and draws a row that
 * numbering does not know after every other.
 */

/** The changes each turn holds, by turn key. */
export type WorkerSkillChangesByTurn = ReadonlyMap<
  string,
  readonly WorkerSkillChange[]
>;

export const NO_WORKER_SKILL_CHANGES: WorkerSkillChangesByTurn = new Map();

interface Turn {
  readonly turnKey: string;
  readonly startedAt: number;
}

/** The turns an index names, by when they started. */
const turnsBySkeleton = new WeakMap<
  TranscriptWindow["skeleton"],
  readonly Turn[]
>();

function indexedTurns(skeleton: TranscriptWindow["skeleton"]): readonly Turn[] {
  const held = turnsBySkeleton.get(skeleton);
  if (held !== undefined) return held;
  const turns: Turn[] = [];
  for (const entry of skeleton) {
    const turnKey =
      entry === undefined ? null : assistantRowTurnKey(entry.rowId);
    if (entry === undefined || turnKey === null) continue;
    // A turn's rows share one start and stand together.
    if (turns.at(-1)?.turnKey === turnKey) continue;
    turns.push({ turnKey, startedAt: entry.createdAt });
  }
  turnsBySkeleton.set(skeleton, turns);
  return turns;
}

/**
 * The turns of the loaded rows, the newest of which the index may not name yet.
 * A row that runs with nothing in it yet is none: "Working…" stands last by a
 * time made for the list, not by when its turn began.
 */
function loadedTurns(rows: readonly ChatMessage[]): readonly Turn[] {
  return rows.flatMap((row) => {
    if (row.runState !== null && row.segments.length === 0) return [];
    const turnKey = assistantRowTurnKey(row.id);
    return turnKey === null ? [] : [{ turnKey, startedAt: row.createdAt }];
  });
}

/** The last of `turns`, sorted, that started at or before `at`. */
function turnAt(turns: readonly Turn[], at: number): Turn | null {
  let low = 0;
  let high = turns.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (turns[middle].startedAt <= at) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? null : turns[low - 1];
}

/** The one that started later, `first` when they started together. */
function laterStarted(first: Turn | null, second: Turn | null): Turn | null {
  if (first === null || second === null) return first ?? second;
  return second.startedAt > first.startedAt ? second : first;
}

/**
 * The changes each turn holds: those made while it ran, and after it until the
 * next one started. The turn need not be loaded. A change from before the first
 * turn is in none. While the index is replaced, the old one still names the
 * turns the new one does not yet: else their changes would stand in an earlier
 * turn until it does.
 */
export function workerSkillChangesByTurn(
  changes: readonly WorkerSkillChange[],
  rows: readonly ChatMessage[],
  window: TranscriptWindow | null,
): WorkerSkillChangesByTurn {
  if (changes.length === 0) return NO_WORKER_SKILL_CHANGES;
  const byTurn = new Map<string, WorkerSkillChange[]>();
  const known = [loadedTurns(rows)];
  if (window !== null)
    known.push(
      indexedTurns(window.skeleton),
      indexedTurns(window.carriedSkeleton),
    );
  for (const change of changes) {
    const turn = known
      .map((turns) => turnAt(turns, change.at))
      .reduce(laterStarted);
    if (turn === null) continue;
    const held = byTurn.get(turn.turnKey);
    if (held === undefined) byTurn.set(turn.turnKey, [change]);
    else held.push(change);
  }
  return byTurn;
}

/** A row of a turn, and when the message that steered the turn into it was sent. */
interface TurnSlice {
  readonly row: ChatMessage;
  readonly steeredAt: number;
}

/** Each turn's rows, in order. A steer stands between two of them, and all share one start. */
function slicesByTurn(
  rows: readonly ChatMessage[],
): ReadonlyMap<string, readonly TurnSlice[]> {
  const byTurn = new Map<string, TurnSlice[]>();
  let steeredAt = Number.NEGATIVE_INFINITY;
  let sinceSlice = false;
  for (const row of rows) {
    if (row.role === "user") {
      // Of several with nothing between them, the first ends the row before.
      if (!sinceSlice) steeredAt = row.sentAt ?? row.createdAt;
      sinceSlice = true;
      continue;
    }
    const turnKey = assistantRowTurnKey(row.id);
    if (turnKey === null) continue;
    const slices = byTurn.get(turnKey);
    if (slices === undefined)
      byTurn.set(turnKey, [{ row, steeredAt: Number.NEGATIVE_INFINITY }]);
    else slices.push({ row, steeredAt });
    sinceSlice = false;
  }
  return byTurn;
}

/**
 * The row of a turn a change at `at` was made in: the one after the last steer
 * sent by then. A turn that ends on a steer closes with an empty row, which
 * stands for the reply above it and so is left empty.
 */
function rowAt(slices: readonly TurnSlice[], at: number): ChatMessage {
  const reached = slices.filter(({ steeredAt }) => steeredAt <= at);
  return (reached.findLast(({ row }) => row.segments.length > 0) ?? slices[0])
    .row;
}

/**
 * `rows` with each change of `byTurn` in its turn. One whose turn is not loaded
 * is left out, and comes with the turn. Every other row stays the object it
 * was, and a row that holds changes does while neither it nor they change: the
 * list compares both on every streamed token.
 */
export function withWorkerSkillChanges(
  rows: readonly ChatMessage[],
  byTurn: WorkerSkillChangesByTurn,
): readonly ChatMessage[] {
  if (byTurn.size === 0) return rows;
  const slices = slicesByTurn(rows);
  const byRow = new Map<ChatMessage, WorkerSkillChange[]>();
  for (const [turnKey, ofTurn] of byTurn) {
    const ofRow = slices.get(turnKey);
    if (ofRow === undefined) continue;
    for (const change of ofTurn) {
      const row = rowAt(ofRow, change.at);
      const held = byRow.get(row);
      if (held === undefined) byRow.set(row, [change]);
      else held.push(change);
    }
  }
  if (byRow.size === 0) return rows;
  return rows.map((row) => {
    const held = byRow.get(row);
    return held === undefined ? row : rowWithChanges(row, held);
  });
}

const rowsWithChanges = new WeakMap<
  ChatMessage,
  {
    readonly changes: readonly WorkerSkillChange[];
    readonly row: ChatMessage;
  }
>();

function rowWithChanges(
  row: ChatMessage,
  changes: readonly WorkerSkillChange[],
): ChatMessage {
  const held = rowsWithChanges.get(row);
  if (
    held !== undefined &&
    held.changes.length === changes.length &&
    held.changes.every((change, index) => change === changes[index])
  )
    return held.row;
  const laid = { ...row, segments: laidBetween(row.segments, changes) };
  rowsWithChanges.set(row, { changes, row: laid });
  return laid;
}

/** `segments` with each change before the first that says it began later. */
function laidBetween(
  segments: readonly MessageSegment[],
  changes: readonly WorkerSkillChange[],
): readonly MessageSegment[] {
  const laid: MessageSegment[] = [];
  let next = 0;
  for (const segment of segments) {
    const began = beganAt(segment);
    while (
      began !== null &&
      next < changes.length &&
      changes[next].at < began
    ) {
      laid.push(segmentOf(changes[next]));
      next += 1;
    }
    laid.push(segment);
  }
  return [...laid, ...changes.slice(next).map(segmentOf)];
}

/** When a segment began, for those whose data says. */
function beganAt(segment: MessageSegment): number | null {
  switch (segment.kind) {
    case "tool":
    case "command":
    case "subagent":
      return segment.startedAt;
    case "artifact_operation":
      return segment.changedAt;
    case "text":
      return segment.sentAt ?? null;
    case "error":
      return segment.hostTimestamp;
    default:
      return null;
  }
}

const segments = new WeakMap<WorkerSkillChange, ToolSegment>();

function segmentOf(change: WorkerSkillChange): ToolSegment {
  const held = segments.get(change);
  if (held !== undefined) return held;
  const segment: ToolSegment = {
    id: `worker-skill:${change.change.version}`,
    kind: "tool",
    toolName: "",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: null,
    startedAt: change.at,
    durationMs: null,
    parentId: null,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    skillChange: change.change,
    skillChangeBy: change.worker,
    skillChangeSettles: change.settles,
  };
  segments.set(change, segment);
  return segment;
}

/** Which changes the turn of an indexed row holds, equal while they are the same. */
export function turnChangesKey(
  byTurn: WorkerSkillChangesByTurn,
  entry: RowSkeletonEntry,
): string {
  if (byTurn.size === 0) return "";
  const turnKey = assistantRowTurnKey(entry.rowId);
  const held = turnKey === null ? undefined : byTurn.get(turnKey);
  return held === undefined
    ? ""
    : held.map(({ change }) => change.version).join(",");
}
