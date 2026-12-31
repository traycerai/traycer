import { isBotGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { freshSpanNamesRow } from "@/components/chat/chat-follow-window-proof";
import {
  turnChangesKey,
  type WorkerSkillChangesByTurn,
} from "@/components/chat/worker-skill-changes";
import type { CourierExchangePeers } from "@/components/courier/courier-bot-exchanges";
import {
  courierRowPlaces,
  exchangeChatIdsOf,
  isLeftOutAt,
} from "@/components/courier/courier-transcript-projection";
import {
  finishedOutsideKeys,
  outsideKeysOfTexts,
} from "@/components/courier/outside-events";
import {
  courierGreetingEndRowId,
  isBotGreetingRow,
} from "@/lib/bots-in-tasks/bot-greeting-row";
import {
  isOldHistoryRow,
  type OldHistoryCut,
} from "@/lib/chat/old-history-cut";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";
import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import {
  skeletonOrdinalByRowId,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * Cap on remembered self-empty rows per mounted bot view, matching
 * `ChatTranscriptRowHeightMemory`. Dropping an older entry only costs one
 * reload if the reader returns to it.
 */
const MAX_REMEMBERED_OMITTED_ROWS = 4000;

/**
 * How often a row is loaded again for one outside message. Memory pressure can
 * drop that message as the row arrives, and the two must not take turns forever.
 */
const MAX_RELOADS_PER_OUTSIDE_MESSAGE = 3;

/**
 * Remembers settled rows that the bot-view projection dropped on their own
 * (`projectCourierTranscript` / `withholdPersonReactionRows`), keyed by row id
 * and the skeleton `bodyDigest` observed on a fresh unfenced span.
 *
 * Without this memory, evicting a hidden tool-only assistant row drops its
 * message out of `withheldRowIds` and resurrects it as an unloaded placeholder.
 * At the bottom of a following bot chat, that placeholder shifts the viewport's
 * visible range off the drawn chat rows, hydrates, vanishes again, and triggers
 * an eviction/re-hydration livelock.
 *
 * Any change to the row's body or context updates `bodyDigest` or fences the
 * row. A row hidden because it was exchanged with a chat outside
 * `exchangePeers` reloads once that chat joins them, and only that row does.
 * A row whose turn holds other changes of the bot's workers than it did then
 * reloads once as well: one of them can be drawn in it. A row whose text can
 * be the last words on an outside message reloads when that message is loaded.
 *
 * The remembered set outlives a new epoch and the void before it: rows are
 * keyed by id, not ordinal, and a body that changed with the epoch has a new
 * digest. Forgetting there would draw every evicted hidden row as a
 * placeholder until it reloads.
 */
export interface CourierOmittedRowMemory {
  observe(input: {
    readonly transcript: TranscriptWindow | null;
    readonly messages: readonly ChatMessage[];
    readonly keptBeforeJoin: readonly ChatMessage[];
    readonly exchangePeers: CourierExchangePeers;
    readonly workerChanges: WorkerSkillChangesByTurn;
    readonly cut: OldHistoryCut | null;
  }): void;
  isOmitted(input: {
    readonly entry: RowSkeletonEntry;
    readonly transcript: TranscriptWindow | null;
    readonly exchangePeers: CourierExchangePeers;
    readonly workerChanges: WorkerSkillChangesByTurn;
    /** {@link finishedOutsideKeys} of the loaded rows. */
    readonly finishedOutside: ReadonlySet<string>;
  }): boolean;
}

function hasUnsettledCourierSegment(message: ChatMessage): boolean {
  for (const segment of message.segments) {
    if (segment.kind === "approval" && segment.decision === null) return true;
    if (
      segment.kind === "interview" &&
      segment.status === "streaming" &&
      !segment.forkedWithoutAnswer
    ) {
      return true;
    }
    if (
      segment.kind === "tool" &&
      segment.agentMessageSend !== null &&
      segment.isStreaming
    ) {
      return true;
    }
  }
  return false;
}

function greetingBoundaryOrdinal(
  transcript: TranscriptWindow,
  ordinals: ReadonlyMap<string, number>,
): number {
  const opening = transcript.skeleton[0] ?? transcript.carriedSkeleton[0];
  if (opening === undefined || !isBotGreetingMessageId(opening.rowId)) {
    return -1;
  }
  const greetingEndRowId = courierGreetingEndRowId(transcript);
  if (greetingEndRowId === null) return Number.POSITIVE_INFINITY;
  return ordinals.get(greetingEndRowId) ?? Number.POSITIVE_INFINITY;
}

function freshRememberableEntry(input: {
  readonly transcript: TranscriptWindow;
  readonly ordinals: ReadonlyMap<string, number>;
  readonly message: ChatMessage;
  readonly greetingEndOrdinal: number;
  readonly cut: OldHistoryCut | null;
}): RowSkeletonEntry | null {
  const { transcript, ordinals, message, greetingEndOrdinal, cut } = input;
  if (isBotGreetingRow(message) || personReactionOfRow(message) !== null) {
    return null;
  }
  if (cut !== null && isOldHistoryRow(cut, message)) return null;
  const ordinal = ordinals.get(message.id);
  if (ordinal === undefined || ordinal <= greetingEndOrdinal) return null;
  const entry = transcript.skeleton[ordinal];
  if (
    entry === undefined ||
    entry.rowId !== message.id ||
    entry.personReaction === true
  ) {
    return null;
  }
  if (transcript.unavailableRowProofWithheld.get(ordinal) === entry.rowId) {
    return null;
  }
  return freshSpanNamesRow(transcript, ordinal, entry.rowId) ? entry : null;
}

function outsideTargetOf({ outside }: RowSkeletonEntry): string | undefined {
  return outside?.kind === "work" || outside?.kind === "mixed"
    ? outside.target
    : undefined;
}

interface RememberedOmittedRow {
  readonly bodyDigest: string;
  /** The chats that would make the row drawn by joining `exchangePeers`. */
  readonly undrawnChatIds: readonly string[];
  /** The workers' changes its turn held ({@link turnChangesKey}). */
  readonly turnChanges: string;
  /** The reloads left for each outside message that can have a text of it drawn. */
  readonly outsideReloads: ReadonlyMap<string, number>;
  /** The number of the observation that remembered it. */
  readonly observation: number;
}

function rememberOmittedRow(
  rememberedByRowId: Map<string, RememberedOmittedRow>,
  rowId: string,
  row: RememberedOmittedRow,
): void {
  rememberedByRowId.delete(rowId);
  rememberedByRowId.set(rowId, row);
  while (rememberedByRowId.size > MAX_REMEMBERED_OMITTED_ROWS) {
    const oldest = rememberedByRowId.keys().next();
    if (oldest.done) break;
    rememberedByRowId.delete(oldest.value);
  }
}

export function createCourierOmittedRowMemory(): CourierOmittedRowMemory {
  const rememberedByRowId = new Map<string, RememberedOmittedRow>();
  let observation = 0;
  const lastFinishedOutside = new Map<string, number>();
  let lastFencedMap: ReadonlyMap<number, string> | null = null;
  let fencedRowIds: ReadonlySet<string> | null = null;
  let lastWithheldMap: ReadonlyMap<number, string> | null = null;
  let withheldProofRowIds: ReadonlySet<string> | null = null;

  // Loaded next to its outside message, a row that still draws nothing has
  // nothing more to learn from it.
  const outsideReloadsOf = (
    message: ChatMessage,
    entry: RowSkeletonEntry,
  ): ReadonlyMap<string, number> => {
    const remembered = rememberedByRowId.get(entry.rowId);
    const known =
      remembered?.bodyDigest === entry.bodyDigest ? remembered : undefined;
    const reloadsLeft = (key: string): number => {
      const finishedAt = lastFinishedOutside.get(key) ?? 0;
      if (finishedAt === observation) return 0;
      const left = known?.outsideReloads.get(key);
      if (known === undefined || left === undefined)
        return MAX_RELOADS_PER_OUTSIDE_MESSAGE;
      return finishedAt > known.observation ? Math.max(0, left - 1) : left;
    };
    return new Map(
      outsideKeysOfTexts(message, outsideTargetOf(entry)).map((key) => [
        key,
        reloadsLeft(key),
      ]),
    );
  };

  const isRowFenced = (
    transcript: TranscriptWindow,
    rowId: string,
  ): boolean => {
    if (transcript.passiveFollowBodyFences.size > 0) {
      if (lastFencedMap !== transcript.passiveFollowBodyFences) {
        lastFencedMap = transcript.passiveFollowBodyFences;
        fencedRowIds = new Set(transcript.passiveFollowBodyFences.values());
      }
      if (fencedRowIds?.has(rowId) === true) return true;
    }
    if (transcript.unavailableRowProofWithheld.size > 0) {
      if (lastWithheldMap !== transcript.unavailableRowProofWithheld) {
        lastWithheldMap = transcript.unavailableRowProofWithheld;
        withheldProofRowIds = new Set(
          transcript.unavailableRowProofWithheld.values(),
        );
      }
      if (withheldProofRowIds?.has(rowId) === true) return true;
    }
    return false;
  };

  return {
    observe(input): void {
      const {
        transcript,
        messages,
        keptBeforeJoin,
        exchangePeers,
        workerChanges,
        cut,
      } = input;
      if (transcript === null || transcript.invalidated) return;
      observation += 1;
      for (const key of finishedOutsideKeys(messages))
        lastFinishedOutside.set(key, observation);
      const keptIds = new Set(keptBeforeJoin.map((row) => row.id));
      const ordinals = skeletonOrdinalByRowId(transcript.skeleton);
      const greetingEndOrdinal = greetingBoundaryOrdinal(transcript, ordinals);

      let inGreetingTurn = false;
      for (const message of messages) {
        if (message.role === "user") {
          inGreetingTurn = isBotGreetingRow(message);
        }
        if (
          keptIds.has(message.id) ||
          message.runState !== null ||
          hasUnsettledCourierSegment(message)
        ) {
          rememberedByRowId.delete(message.id);
          continue;
        }
        if (
          inGreetingTurn ||
          (message.persistentMessageId !== null &&
            isTransientLiveAssistantMessageId(message.persistentMessageId))
        ) {
          continue;
        }
        const entry = freshRememberableEntry({
          transcript,
          ordinals,
          message,
          greetingEndOrdinal,
          cut,
        });
        if (entry === null) continue;
        rememberOmittedRow(rememberedByRowId, entry.rowId, {
          bodyDigest: entry.bodyDigest,
          undrawnChatIds: exchangeChatIdsOf(message).filter(
            (chatId) => !exchangePeers.has(chatId),
          ),
          turnChanges: turnChangesKey(workerChanges, entry),
          outsideReloads: outsideReloadsOf(message, entry),
          observation,
        });
      }
    },

    isOmitted(input): boolean {
      const {
        entry,
        transcript,
        exchangePeers,
        workerChanges,
        finishedOutside,
      } = input;
      if (entry.personReaction === true) return false;
      if (transcript === null) return false;
      if (transcript.untrackedRetainedSiblingRows.has(entry.rowId)) {
        return false;
      }
      if (isRowFenced(transcript, entry.rowId)) return false;
      const remembered = rememberedByRowId.get(entry.rowId);
      return (
        remembered !== undefined &&
        remembered.bodyDigest === entry.bodyDigest &&
        !remembered.undrawnChatIds.some((chatId) =>
          exchangePeers.has(chatId),
        ) &&
        ![...remembered.outsideReloads].some(
          ([key, left]) => left > 0 && finishedOutside.has(key),
        ) &&
        remembered.turnChanges === turnChangesKey(workerChanges, entry)
      );
    },
  };
}

/**
 * Where the rows drawn right after `toIndex` start, which the rows a visible
 * line took in come before: `Infinity` when nothing placed is drawn after it.
 * `rows` is every row the chat draws, not a slice of them.
 */
export function nextDrawnOrdinal(
  rows: ReadonlyArray<{ readonly ordinal: number | null }>,
  toIndex: number,
): number {
  for (let index = toIndex; index < rows.length; index += 1) {
    const { ordinal } = rows[index];
    if (ordinal !== null) return ordinal;
  }
  return Number.POSITIVE_INFINITY;
}

/** The furthest end among the lines the rows in view draw, or 0 for none. */
export function visibleSandboxLineEnd(
  rows: ReadonlyArray<TranscriptListRow>,
  fromIndex: number,
  toIndex: number,
  lineEnds: ReadonlyMap<string, number>,
): number {
  if (lineEnds.size === 0) return 0;
  let end = 0;
  for (const row of rows.slice(Math.max(0, fromIndex), toIndex)) {
    if (row.kind !== "hydrated") continue;
    end = Math.max(end, lineEnds.get(row.model.id) ?? 0);
  }
  return end;
}

/**
 * Keep the hydrated rows that only vanished by collapsing into a drawn
 * neighbour (`joinSandboxesAcrossRows` / `joinCourierLinesAcrossRows` /
 * `withoutHiddenRequestAnswers`) inside the visible eviction-protection range
 * while that neighbour is the last row on screen: evicted, they would come
 * back as placeholders under a line that no longer counts them. Stops at the
 * next drawn row, or where a visible sandbox line ends when that is later: a
 * line reaches past rows drawn between its sandboxes. Stops at the first
 * unhydrated ordinal too, so unloaded agent chatter is never dragged into
 * hydration, but not at a row the Focused index leaves out: a line joins past
 * it.
 */
export function extendVisibleOrdinalRangeForHydratedOmittedRows(input: {
  readonly range: OrdinalRange | null;
  /** Where the next row drawn after `range` is. */
  readonly nextDrawnOrdinal: number;
  /** Where the sandbox lines drawn in `range` end ({@link visibleSandboxLineEnd}). */
  readonly sandboxLineEnd: number;
  readonly transcript: TranscriptWindow | null;
  readonly dependentOmittedRowIds: ReadonlySet<string>;
  readonly exchangePeers: CourierExchangePeers;
}): OrdinalRange | null {
  const {
    range,
    nextDrawnOrdinal,
    sandboxLineEnd,
    transcript,
    dependentOmittedRowIds,
    exchangePeers,
  } = input;
  if (range === null || range.runs || transcript === null) return range;
  const omittedEnd = dependentOmittedRowIds.size === 0 ? 0 : nextDrawnOrdinal;
  const end = Math.min(
    transcript.rowCount,
    Math.max(omittedEnd, sandboxLineEnd),
  );
  const { rowIdAt } = courierRowPlaces(transcript);
  let extendedTo = range.toOrdinal;
  for (let ordinal = range.toOrdinal; ordinal < end; ordinal += 1) {
    if (isLeftOutAt(transcript, ordinal, exchangePeers)) continue;
    const rowId = rowIdAt(ordinal);
    if (rowId === undefined || !freshSpanNamesRow(transcript, ordinal, rowId)) {
      break;
    }
    if (ordinal < sandboxLineEnd || dependentOmittedRowIds.has(rowId)) {
      extendedTo = ordinal + 1;
    }
  }
  return extendedTo === range.toOrdinal
    ? range
    : { fromOrdinal: range.fromOrdinal, toOrdinal: extendedTo };
}
