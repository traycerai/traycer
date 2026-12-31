import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import type { Message } from "@traycer/protocol/persistence/epic/messages";

import {
  foldTranscriptRows,
  foldTranscriptRowsInMemory,
  isTranscriptPauseOpenEvent,
  transcriptMessageFoldFacts,
  transcriptPauseCorrelationKey,
  type TranscriptFoldFullInput,
  type TranscriptRowDescriptor,
  type TranscriptRowProjectionInput,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  transcriptFoldUnitSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  canonicalFoldJson,
  compareTranscriptRowOrder,
  type CheckpointPathChange,
  type CheckpointTurnPaths,
  type PositionedMessage,
  type StoredCheckpointTurn,
  type TranscriptEventTouch,
  type TranscriptFoldChange,
  type TranscriptFoldLoad,
  type TranscriptFoldLoadResult,
  type TranscriptFoldResult,
  type TranscriptFoldRow,
  type TranscriptFoldState,
  type TranscriptMessageRemoval,
  type TranscriptMessageTouch,
  type TranscriptRowOrder,
} from "@traycer/protocol/persistence/chat-transcript/row-projection-fold-state";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";

/**
 * An in-memory mirror of what an SQLite-backed transcript-row-fold store must
 * do: apply one change at a time through `foldTranscriptRows`, answer its
 * loads from durable state, persist the returned state and per-unit rows, and
 * fall back to a full rebuild whenever the increment declines. It exists so
 * `row-fold-parity.test.ts` can drive thousands of changes against something
 * that behaves like the real store without a database.
 *
 * Message positions are `insert_seq`-shaped: a brand-new id or a re-upsert of
 * a removed id takes the next sequence number; an upsert of a still-live id
 * keeps its position. Events are append-or-replace-in-place by `eventId`, with
 * the SAME position kept on a replace - mirroring `chat_events` upserting a
 * row rewritten by the host rather than appending a duplicate.
 */

/**
 * The two entry points a build of `row-projection.ts` exports, so a store can
 * fold with either the live build or a pinned older one (a byte-for-byte copy
 * of an earlier `row-projection.ts`, imported under its own name so it never
 * collides with the live module).
 */
export interface RowFoldBuild {
  readonly name: string;
  readonly fold: (
    prior: TranscriptFoldState,
    change: TranscriptFoldChange,
  ) => Generator<
    TranscriptFoldLoad,
    TranscriptFoldResult,
    TranscriptFoldLoadResult
  >;
  readonly foldInMemory: (
    input: TranscriptFoldFullInput,
  ) => Extract<TranscriptFoldResult, { readonly continued: true }>;
}

/** The live build: what every existing caller of {@link RowFoldStore.apply} runs. */
export const CURRENT_ROW_FOLD_BUILD: RowFoldBuild = {
  name: "current",
  fold: foldTranscriptRows,
  foldInMemory: foldTranscriptRowsInMemory,
};

interface StoredMessageEntry {
  readonly position: number;
  readonly message: Message;
}

interface StoredEventEntry {
  readonly position: number;
  readonly event: ChatEvent;
  readonly rowTurnKey: string | null;
}

interface StoredUnit {
  readonly unitKey: string;
  /** Parallel to {@link skeleton} - same length, same index meaning. */
  readonly rows: readonly TranscriptFoldRow[];
  readonly skeleton: readonly RowSkeletonEntry[];
}

/** One change to apply, in the shape a caller assembles it (not yet positioned). */
export interface RowFoldChangeInput {
  readonly upserts: readonly Message[];
  readonly removes: readonly string[];
  readonly events: readonly ChatEvent[];
  readonly activeTurnId: string | null;
}

/** One load the increment made while answering this change, for mechanism assertions. */
export interface LoadRecord {
  readonly kind: TranscriptFoldLoad["kind"];
  /** Only meaningful for `facts-from`: the requested position, `null` for a widen. */
  readonly position: number | null | undefined;
  readonly resultCount: number;
  /** Only meaningful for `events-by-type`: the event types requested. */
  readonly types?: readonly ChatEvent["type"][];
  /**
   * Only meaningful for `checkpoint-turns` / `checkpoint-last-changes`: how
   * many keys (turn keys / file paths) were requested, after the store's own
   * already-loaded-this-change dedupe. An answer can never carry more rows
   * than this.
   */
  readonly requestedCount?: number;
}

export interface ApplyResult {
  readonly continued: boolean;
  readonly reason: string | null;
  readonly loads: readonly LoadRecord[];
  /** The unit keys the increment re-described, empty on a decline or the first change. */
  readonly touchedUnitKeys: readonly string[];
}

export interface DeclineRecord {
  readonly op: number;
  readonly reason: string;
}

/**
 * The host hands its committed state object to the next append without copying
 * it, so a write in place must throw here.
 */
function frozen(state: TranscriptFoldState): TranscriptFoldState {
  deepFreeze(state);
  return state;
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  Object.freeze(value);
  for (const inner of Object.values(value)) deepFreeze(inner);
}

export class RowFoldStore {
  readonly chatId: string;

  private messageSeq = 0;
  private eventSeq = 0;
  private opIndex = 0;
  private readonly messagesMap = new Map<string, StoredMessageEntry>();
  private eventsArr: StoredEventEntry[] = [];
  private readonly units = new Map<string, StoredUnit>();
  /** Each turn's retained checkpoint paths, as `checkpointPaths` reported them. */
  private readonly checkpointPaths = new Map<string, CheckpointTurnPaths>();
  private state: TranscriptFoldState | null = null;
  private activeTurnId: string | null = null;

  readonly declines: DeclineRecord[] = [];
  /** Upserts that rewrote an assistant record this store already held. */
  assistantRewrites = 0;

  constructor(chatId: string) {
    this.chatId = chatId;
  }

  apply(change: RowFoldChangeInput): ApplyResult {
    return this.applyWith(CURRENT_ROW_FOLD_BUILD, change);
  }

  /** Applies one change with a given build's `fold`/`foldInMemory`, for mixed-build tests. */
  applyWith(build: RowFoldBuild, change: RowFoldChangeInput): ApplyResult {
    this.opIndex += 1;

    const removedMessages: TranscriptMessageRemoval[] = [];
    for (const messageId of change.removes) {
      const held = this.messagesMap.get(messageId);
      if (held === undefined) continue;
      this.messagesMap.delete(messageId);
      removedMessages.push({
        messageId,
        position: held.position,
        facts: transcriptMessageFoldFacts(held.message),
      });
    }

    const upsertedMessages: TranscriptMessageTouch[] = [];
    for (const message of change.upserts) {
      const held = this.messagesMap.get(message.messageId);
      if (held === undefined) {
        this.messageSeq += 1;
        this.messagesMap.set(message.messageId, {
          position: this.messageSeq,
          message,
        });
        upsertedMessages.push({
          position: this.messageSeq,
          message,
          previous: null,
        });
        continue;
      }
      if (message.role === "assistant") this.assistantRewrites += 1;
      this.messagesMap.set(message.messageId, {
        position: held.position,
        message,
      });
      upsertedMessages.push({
        position: held.position,
        message,
        previous: {
          position: held.position,
          facts: transcriptMessageFoldFacts(held.message),
        },
      });
    }

    const beforeEvents = this.eventsArr;
    const idToIndex = new Map<string, number>(
      this.eventsArr.map((entry, index) => [entry.event.eventId, index]),
    );
    const nextEvents = [...this.eventsArr];
    const appendedEvents: TranscriptEventTouch[] = [];
    for (const appended of change.events) {
      const index = idToIndex.get(appended.eventId);
      if (index !== undefined) {
        const old = nextEvents[index];
        // The fold skips an identical rewrite before it reports the event's
        // turn, so the association must survive it, as the host's upsert
        // leaves `row_turn_key` untouched. A changed row-relevant rewrite
        // declines and rebuilds anyway.
        nextEvents[index] = {
          position: old.position,
          event: appended,
          rowTurnKey: old.rowTurnKey,
        };
        appendedEvents.push({
          position: old.position,
          event: appended,
          previous: old.event,
        });
        continue;
      }
      this.eventSeq += 1;
      nextEvents.push({
        position: this.eventSeq,
        event: appended,
        rowTurnKey: null,
      });
      idToIndex.set(appended.eventId, nextEvents.length - 1);
      appendedEvents.push({
        position: this.eventSeq,
        event: appended,
        previous: null,
      });
    }
    this.eventsArr = nextEvents;
    this.activeTurnId = change.activeTurnId;

    if (this.state === null) {
      this.fullRebuild(build);
      return { continued: true, reason: null, loads: [], touchedUnitKeys: [] };
    }

    const loads: LoadRecord[] = [];
    const liveMessagesSorted = (): PositionedMessage[] =>
      this.liveMessagesSorted();
    const factsOf = (positioned: PositionedMessage) => ({
      position: positioned.position,
      messageId: positioned.message.messageId,
      facts: transcriptMessageFoldFacts(positioned.message),
    });

    const answer = (load: TranscriptFoldLoad): TranscriptFoldLoadResult => {
      switch (load.kind) {
        case "facts-from": {
          const facts = liveMessagesSorted()
            .filter(
              (positioned) =>
                load.position === null || positioned.position >= load.position,
            )
            .map(factsOf);
          loads.push({
            kind: load.kind,
            position: load.position,
            resultCount: facts.length,
          });
          return { kind: "facts", facts };
        }
        case "facts-of-turns": {
          const facts = liveMessagesSorted()
            .filter(
              (positioned) =>
                positioned.message.role === "assistant" &&
                load.turnKeys.includes(assistantTurnKey(positioned.message)),
            )
            .map(factsOf);
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: facts.length,
          });
          return { kind: "facts", facts };
        }
        case "messages-of-turns": {
          const messages = liveMessagesSorted().filter(
            (positioned) =>
              positioned.message.role === "assistant" &&
              load.turnKeys.includes(assistantTurnKey(positioned.message)),
          );
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: messages.length,
          });
          return { kind: "messages", messages };
        }
        case "messages-by-id": {
          const messages = liveMessagesSorted().filter((positioned) =>
            load.messageIds.includes(positioned.message.messageId),
          );
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: messages.length,
          });
          return { kind: "messages", messages };
        }
        case "events-of-turns": {
          const events = beforeEvents
            .filter(
              (entry) =>
                entry.rowTurnKey !== null &&
                load.turnKeys.includes(entry.rowTurnKey),
            )
            .sort((a, b) => a.position - b.position)
            .map((entry) => ({
              position: entry.position,
              event: entry.event,
              rowTurnKey: entry.rowTurnKey as string,
            }));
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: events.length,
          });
          return { kind: "turn-events", events };
        }
        case "events-by-type": {
          const events = this.eventsArr
            .filter((entry) => load.types.includes(entry.event.type))
            .map((entry) => ({ position: entry.position, event: entry.event }));
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: events.length,
            types: load.types,
          });
          return { kind: "events", events };
        }
        case "pause-open": {
          const hit = beforeEvents
            .filter(
              (entry) =>
                entry.position < load.beforePosition &&
                isTranscriptPauseOpenEvent(entry.event) &&
                entry.event.turnId !== null &&
                transcriptPauseCorrelationKey(entry.event) === load.pauseKey,
            )
            .at(-1);
          const turnId = hit === undefined ? null : hit.event.turnId;
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: turnId === null ? 0 : 1,
          });
          return { kind: "pause-open", turnId };
        }
        case "checkpoint-turns": {
          // Positions from the events AFTER this change, as the SQLite store
          // answers: the fold takes the earlier of this and its own.
          const turns: StoredCheckpointTurn[] = load.turnKeys.flatMap(
            (turnKey) => {
              const position = this.firstCheckpointPosition(turnKey);
              const stored = this.checkpointPaths.get(turnKey);
              if (position === null && stored === undefined) return [];
              return [{ turnKey, position, paths: stored?.paths ?? [] }];
            },
          );
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: turns.length,
            requestedCount: load.turnKeys.length,
          });
          return { kind: "checkpoint-turns", turns };
        }
        case "checkpoint-last-changes": {
          const excluded = new Set(load.excludeTurnKeys);
          const changes: CheckpointPathChange[] = load.filePaths.flatMap(
            (filePath) => {
              let last: CheckpointPathChange | null = null;
              for (const [turnKey, held] of this.checkpointPaths) {
                if (excluded.has(turnKey)) continue;
                if (!held.paths.includes(filePath)) continue;
                if (last === null || held.position > last.position) {
                  last = { filePath, turnKey, position: held.position };
                }
              }
              return last === null ? [] : [last];
            },
          );
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: changes.length,
            requestedCount: load.filePaths.length,
          });
          return { kind: "checkpoint-last-changes", changes };
        }
        case "unit-rows": {
          const rows = load.unitKeys.flatMap((unitKey) =>
            (this.units.get(unitKey)?.rows ?? []).map((row) => ({
              unitKey,
              rowId: row.descriptor.rowId,
              order: row.order,
              unitState: row.unitState,
            })),
          );
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: rows.length,
          });
          return { kind: "rows", rows };
        }
        case "rows-by-id": {
          const rows = [...this.units.values()].flatMap((unit) =>
            unit.rows
              .filter((row) => load.rowIds.includes(row.descriptor.rowId))
              .map((row) => ({
                unitKey: unit.unitKey,
                rowId: row.descriptor.rowId,
                order: row.order,
                unitState: row.unitState,
              })),
          );
          loads.push({
            kind: load.kind,
            position: undefined,
            resultCount: rows.length,
          });
          return { kind: "rows", rows };
        }
      }
    };

    const foldChange: TranscriptFoldChange = {
      chatId: this.chatId,
      activeTurnId: change.activeTurnId,
      upsertedMessages,
      removedMessages,
      appendedEvents,
    };

    const steps = build.fold(this.state, foldChange);
    let step = steps.next();
    while (step.done !== true) step = steps.next(answer(step.value));
    const result = step.value;

    if (!result.continued) {
      this.declines.push({ op: this.opIndex, reason: result.reason });
      this.fullRebuild(build);
      return {
        continued: false,
        reason: result.reason,
        loads,
        touchedUnitKeys: [],
      };
    }

    const touchedUnitKeys: string[] = [];
    for (const unit of result.units) {
      touchedUnitKeys.push(unit.unitKey);
      const skeleton = transcriptFoldUnitSkeleton(
        unit,
        transcriptPreviewProjection,
        null,
      );
      this.units.set(unit.unitKey, {
        unitKey: unit.unitKey,
        rows: unit.rows,
        skeleton,
      });
    }

    const roundtripped = JSON.parse(
      JSON.stringify(result.state),
    ) as TranscriptFoldState;
    if (canonicalFoldJson(roundtripped) !== canonicalFoldJson(result.state)) {
      throw new Error(
        "row-fold-store: the fold state lost information across a JSON roundtrip",
      );
    }
    this.state = frozen(roundtripped);
    this.recordCheckpointPaths(result.checkpointPaths);

    for (let index = 0; index < this.eventsArr.length; index += 1) {
      const entry = this.eventsArr[index];
      const turnKey = result.eventRowTurnKeys.get(entry.event.eventId);
      if (turnKey !== undefined) {
        this.eventsArr[index] = { ...entry, rowTurnKey: turnKey };
      }
    }

    return { continued: true, reason: null, loads, touchedUnitKeys };
  }

  private recordCheckpointPaths(
    replaced: ReadonlyMap<string, CheckpointTurnPaths>,
  ): void {
    for (const [turnKey, paths] of replaced) {
      this.checkpointPaths.set(turnKey, paths);
    }
  }

  private firstCheckpointPosition(turnKey: string): number | null {
    let first: number | null = null;
    for (const entry of this.eventsArr) {
      if (
        entry.event.type !== "checkpoint.captured" ||
        entry.event.turnId !== turnKey
      ) {
        continue;
      }
      if (first === null || entry.position < first) first = entry.position;
    }
    return first;
  }

  private liveMessagesSorted(): PositionedMessage[] {
    return [...this.messagesMap.values()]
      .sort((a, b) => a.position - b.position)
      .map((entry) => ({ position: entry.position, message: entry.message }));
  }

  private fullRebuild(build: RowFoldBuild): void {
    const result = build.foldInMemory({
      chatId: this.chatId,
      activeTurnId: this.activeTurnId,
      messages: this.liveMessagesSorted(),
      events: this.eventsArr.map((entry) => ({
        position: entry.position,
        event: entry.event,
      })),
    });
    this.units.clear();
    this.checkpointPaths.clear();
    this.recordCheckpointPaths(result.checkpointPaths);
    for (const unit of result.units) {
      const skeleton = transcriptFoldUnitSkeleton(
        unit,
        transcriptPreviewProjection,
        null,
      );
      this.units.set(unit.unitKey, {
        unitKey: unit.unitKey,
        rows: unit.rows,
        skeleton,
      });
    }
    this.state = frozen(
      JSON.parse(JSON.stringify(result.state)) as TranscriptFoldState,
    );
    for (let index = 0; index < this.eventsArr.length; index += 1) {
      const entry = this.eventsArr[index];
      const turnKey = result.eventRowTurnKeys.get(entry.event.eventId) ?? null;
      this.eventsArr[index] = { ...entry, rowTurnKey: turnKey };
    }
  }

  /** Every row's order and descriptor, paired 1:1 with {@link skeletonSorted}. */
  private pairsSorted(): readonly {
    readonly row: TranscriptFoldRow;
    readonly skeleton: RowSkeletonEntry;
  }[] {
    const pairs: { row: TranscriptFoldRow; skeleton: RowSkeletonEntry }[] = [];
    for (const unit of this.units.values()) {
      unit.rows.forEach((row, index) => {
        pairs.push({ row, skeleton: unit.skeleton[index] });
      });
    }
    pairs.sort((a, b) => compareTranscriptRowOrder(a.row.order, b.row.order));
    return pairs;
  }

  rowsSorted(): readonly TranscriptRowDescriptor[] {
    return this.pairsSorted().map((pair) => pair.row.descriptor);
  }

  skeletonSorted(): readonly RowSkeletonEntry[] {
    return this.pairsSorted().map((pair) => pair.skeleton);
  }

  /** Every stored row's order key, in NO particular order - for uniqueness checks. */
  allOrders(): readonly TranscriptRowOrder[] {
    const out: TranscriptRowOrder[] = [];
    for (const unit of this.units.values()) {
      for (const row of unit.rows) out.push(row.order);
    }
    return out;
  }

  /** The current persisted fold state, JSON-stringified. Throws before the first apply. */
  stateJson(): string {
    if (this.state === null) {
      throw new Error("row-fold-store: no fold state yet");
    }
    return JSON.stringify(this.state);
  }

  /** The chat as it stands, for driving the oracle / `buildRowSkeleton` / `projectTranscriptRows`. */
  projectionInput(): TranscriptRowProjectionInput {
    return {
      chatId: this.chatId,
      activeTurnId: this.activeTurnId,
      messages: this.liveMessagesSorted().map(
        (positioned) => positioned.message,
      ),
      events: this.eventsArr.map((entry) => entry.event),
    };
  }
}
