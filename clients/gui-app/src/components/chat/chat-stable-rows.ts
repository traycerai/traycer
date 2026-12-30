import type { TranscriptRowPart } from "@/stores/chats/assistant-turn-parts";
import type {
  BackgroundEventEnding,
  ChatMessage,
} from "@/stores/composer/chat-store";
import { buildRowKeyToIndex } from "./chat-messages-scroll-helpers";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

/**
 * Structural-sharing state for the chat timeline: the last row array handed
 * to LegendList plus a lookup from message id to the row object it produced.
 * Kept separate from the component so row-reference stability is explicit
 * and unit-testable.
 */
export interface StableChatTimelineRowsState {
  readonly byId: ReadonlyMap<string, ChatMessage>;
  readonly result: ReadonlyArray<ChatMessage>;
}

export const EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE: StableChatTimelineRowsState =
  {
    byId: new Map(),
    result: [],
  };

/** The row keys in order, as the list will see them. */
export function chatTimelineKeySequence(
  rows: ReadonlyArray<ChatMessage>,
): ReadonlyArray<string> {
  return rows.map((row) => row.id);
}

/**
 * Whether `rows` presents a different sequence of row KEYS than `committed` -
 * a row inserted, removed, or moved, as opposed to a row whose content changed
 * in place. A streaming reply produces a continuous run of the latter, and
 * `ChatTimeline` reads this to decide whether that commit needs MVCP's data
 * channel.
 *
 * `committed` must be the sequence the list last actually RENDERED, never one
 * a render merely computed: React discards renders, and a baseline advanced by
 * a discarded one makes a real insertion that follows it look like settled
 * content. `undefined` is a first population, which no reader is positioned
 * within and so cannot have shifted.
 */
export function didChatTimelineKeySequenceChange(
  committed: ReadonlyArray<string> | undefined,
  rows: ReadonlyArray<ChatMessage>,
): boolean {
  if (committed === undefined || committed.length === 0) return false;
  if (committed.length !== rows.length) return true;
  // By INDEX, so a reorder counts even when the set of ids is identical - the
  // timeline moves rows as well as adding and dropping them.
  return rows.some((row, index) => committed[index] !== row.id);
}

/**
 * Reuses the previous message object reference wherever a message is
 * unchanged, so `ChatMessage`'s `memo` boundary (and LegendList's own item
 * diffing) can skip re-rendering rows a given store update didn't touch -
 * the store rebuilds the `messages` array wholesale on every change, so
 * without this every row would otherwise see a fresh object identity on
 * every keystroke of a streaming reply.
 */
export function computeStableChatTimelineRows(
  rows: ReadonlyArray<ChatMessage>,
  previous: StableChatTimelineRowsState,
): StableChatTimelineRowsState {
  const next = new Map<string, ChatMessage>();
  let anyChanged = rows.length !== previous.byId.size;

  const result = rows.map((row, index) => {
    const prevRow = previous.byId.get(row.id);
    const nextRow =
      prevRow !== undefined && isChatMessageUnchanged(prevRow, row)
        ? prevRow
        : row;
    next.set(row.id, nextRow);
    if (!anyChanged && previous.result[index] !== nextRow) {
      anyChanged = true;
    }
    return nextRow;
  });

  return anyChanged ? { byId: next, result } : previous;
}

type ChatMessageComparableField = Exclude<keyof ChatMessage, "id">;

/**
 * One `===` check per `ChatMessage` field except `id` (the dedup key, which
 * the caller has already matched via the `byId` lookup before this runs).
 * Keyed as a mapped-type record - not a bare array - so the compiler
 * enforces coverage: adding, removing, or renaming a `ChatMessage` field
 * fails this file's build until the table is updated. Mirrors the
 * `Record<U, true>` idiom `makeLiteralGuard` uses in `lib/type-guard.ts`,
 * adapted to comparators so `Object.values` below stays fully typed with no
 * cast (`Object.keys` widens to `string[]` and would need one).
 *
 * Deliberate audit disposition: keep this table because this codebase's
 * giant, heterogeneous assistant rows need per-field row-reference
 * stability. The compile-time
 * exhaustiveness this table buys (a field add/remove/rename fails the build
 * until this table is updated) is worth the upkeep, since silently missing a
 * field here would make an actually-changed row look unchanged to LegendList
 * and freeze a row's rendered content mid-stream.
 */
export const CHAT_MESSAGE_FIELD_UNCHANGED: {
  readonly [K in ChatMessageComparableField]: (
    a: ChatMessage,
    b: ChatMessage,
  ) => boolean;
} = {
  workingVerbSeed: (a, b) => a.workingVerbSeed === b.workingVerbSeed,
  role: (a, b) => a.role === b.role,
  content: (a, b) => a.content === b.content,
  segments: (a, b) => a.segments === b.segments,
  structuredContent: (a, b) => a.structuredContent === b.structuredContent,
  attachments: (a, b) => a.attachments === b.attachments,
  browserAnnotations: (a, b) => a.browserAnnotations === b.browserAnnotations,
  settings: (a, b) => a.settings === b.settings,
  createdAt: (a, b) => a.createdAt === b.createdAt,
  sentAt: (a, b) => a.sentAt === b.sentAt,
  elapsedStartedAt: (a, b) => a.elapsedStartedAt === b.elapsedStartedAt,
  turnHasOnlyAutonomousResumeSegments: (a, b) =>
    a.turnHasOnlyAutonomousResumeSegments ===
    b.turnHasOnlyAutonomousResumeSegments,
  autonomousResumeOwed: (a, b) =>
    a.autonomousResumeOwed === b.autonomousResumeOwed,
  // Rebuilt by every fold pass, so compared by content, like `turnMessageIds`.
  foldedBackgroundEvents: (a, b) =>
    sameFoldedBackgroundEvents(
      a.foldedBackgroundEvents,
      b.foldedBackgroundEvents,
    ),
  // Rebuilt by every fold pass, so compared by content.
  traycerNotices: (a, b) =>
    sameTraycerNotices(a.traycerNotices, b.traycerNotices),
  closeToNext: (a, b) => a.closeToNext === b.closeToNext,
  turnId: (a, b) => a.turnId === b.turnId,
  manualRungAnchorId: (a, b) => a.manualRungAnchorId === b.manualRungAnchorId,
  routingSettledNoticeId: (a, b) =>
    a.routingSettledNoticeId === b.routingSettledNoticeId,
  showCompletionFooter: (a, b) =>
    a.showCompletionFooter === b.showCompletionFooter,
  completedAt: (a, b) => a.completedAt === b.completedAt,
  stopped: (a, b) => a.stopped === b.stopped,
  pausedDurationMs: (a, b) => a.pausedDurationMs === b.pausedDurationMs,
  pausedSinceMs: (a, b) => a.pausedSinceMs === b.pausedSinceMs,
  persistentMessageId: (a, b) =>
    a.persistentMessageId === b.persistentMessageId,
  // Rebuilt every pass for a multi-record turn, so compared by content: an
  // identity check would re-render that turn's rows on every token.
  turnMessageIds: (a, b) => sameMessageIds(a.turnMessageIds, b.turnMessageIds),
  splitTurnRowIds: (a, b) =>
    sameSplitOrder(a.splitTurnRowIds, b.splitTurnRowIds),
  // Rebuilt by every fold pass, so compared by content.
  sendRecordIds: (a, b) => sameSendRecordIds(a.sendRecordIds, b.sendRecordIds),
  imageRecordIds: (a, b) =>
    sameSendRecordIds(a.imageRecordIds, b.imageRecordIds),
  // Rebuilt by every fold pass, so compared by content.
  savedReactions: (a, b) =>
    sameSavedReactions(a.savedReactions, b.savedReactions),
  senderLabel: (a, b) => a.senderLabel === b.senderLabel,
  // A member's picture can resolve after the row first painted.
  senderAvatarUrl: (a, b) => a.senderAvatarUrl === b.senderAvatarUrl,
  senderUserId: (a, b) => a.senderUserId === b.senderUserId,
  // The row-level request state is carried by reference from the open
  // message, so a resolve arrives as a new object and identity is enough.
  conversationRequest: (a, b) =>
    a.conversationRequest === b.conversationRequest,
  // Written once with the row, so carried by reference.
  questionAnswers: (a, b) => a.questionAnswers === b.questionAnswers,
  slackMessage: (a, b) => a.slackMessage === b.slackMessage,
  excludedOutside: (a, b) => a.excludedOutside === b.excludedOutside,
  joiningOutside: (a, b) => a.joiningOutside === b.joiningOutside,
  outsideInputs: (a, b) => a.outsideInputs === b.outsideInputs,
  queuedPrompt: (a, b) => a.queuedPrompt === b.queuedPrompt,
  heldOutside: (a, b) => a.heldOutside === b.heldOutside,
  externalMessage: (a, b) => a.externalMessage === b.externalMessage,
  finishedInTurn: (a, b) => a.finishedInTurn === b.finishedInTurn,
  announcement: (a, b) => a.announcement === b.announcement,
  options: (a, b) => a.options === b.options,
  // A settlement arrives as a new question object on the same row.
  question: (a, b) => a.question === b.question,
  // A resolution arrives as a new surface object on the same row.
  surface: (a, b) => a.surface === b.surface,
  feedbackDraft: (a, b) => a.feedbackDraft === b.feedbackDraft,
  repliesTo: (a, b) => a.repliesTo === b.repliesTo,
  assistantMeta: (a, b) => a.assistantMeta === b.assistantMeta,
  statusLabel: (a, b) => a.statusLabel === b.statusLabel,
  agentSenderInfo: (a, b) => a.agentSenderInfo === b.agentSenderInfo,
  agentMessage: (a, b) => a.agentMessage === b.agentMessage,
  runState: (a, b) => a.runState === b.runState,
  sessionAnchor: (a, b) => a.sessionAnchor === b.sessionAnchor,
  steerBadge: (a, b) => a.steerBadge === b.steerBadge,
  waitingForTurn: (a, b) =>
    a.waitingForTurn?.queueItemId === b.waitingForTurn?.queueItemId,
};

const CHAT_MESSAGE_FIELD_CHECKS = Object.values(CHAT_MESSAGE_FIELD_UNCHANGED);

function sameMessageIds(
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) {
    return false;
  }
  return a.every((id, index) => id === b[index]);
}

// Every slice and steer shares one immutable order. Compare each pair of
// orders once, otherwise comparing n rows of a streaming reply takes n²
// id checks. Neither side should keep a previous render alive.
const splitOrderMatches = new WeakMap<
  readonly string[],
  WeakMap<readonly string[], boolean>
>();

function sameSplitOrder(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  let matches = splitOrderMatches.get(a);
  if (!matches) {
    matches = new WeakMap();
    splitOrderMatches.set(a, matches);
  }
  const cached = matches.get(b);
  if (cached !== undefined) return cached;
  const same = sameMessageIds(a, b);
  matches.set(b, same);
  return same;
}

function sameSavedReactions(
  a: ChatMessage["savedReactions"],
  b: ChatMessage["savedReactions"],
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) {
    return false;
  }
  return a.every(
    (reaction, index) =>
      reaction.messageId === b[index].messageId &&
      reaction.emoji === b[index].emoji,
  );
}

function sameFoldedBackgroundEvents(
  a: ChatMessage["foldedBackgroundEvents"],
  b: ChatMessage["foldedBackgroundEvents"],
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) {
    return false;
  }
  return a.every((event, index) => {
    const other = b[index];
    return (
      event.key === other.key &&
      event.trigger === other.trigger &&
      sameBackgroundEventEnding(event.ending, other.ending)
    );
  });
}

function sameTraycerNotices(
  a: ChatMessage["traycerNotices"],
  b: ChatMessage["traycerNotices"],
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) {
    return false;
  }
  return a.every(
    (notice, index) =>
      notice.id === b[index].id &&
      notice.text === b[index].text &&
      notice.sentAt === b[index].sentAt,
  );
}

function sameBackgroundEventEnding(
  a: BackgroundEventEnding,
  b: BackgroundEventEnding,
): boolean {
  if (a.kind === "no-reply") {
    return b.kind === "no-reply" && a.elapsedMs === b.elapsedMs;
  }
  return a.kind === b.kind;
}

/** Shallow field comparison - avoids the cost of a deep equality check. */
function isChatMessageUnchanged(a: ChatMessage, b: ChatMessage): boolean {
  if (a === b) return true;
  return CHAT_MESSAGE_FIELD_CHECKS.every((isFieldUnchanged) =>
    isFieldUnchanged(a, b),
  );
}

// ---------------------------------------------------------------------------
// The windowed line: the same structural sharing over rows that may be
// placeholders.
//
// Added ALONGSIDE the `ChatMessage` functions above rather than replacing
// them. The field table is the part that must not be disturbed - it is
// compile-time exhaustive, and its whole purpose is that a missed field
// freezes a row's content mid-stream. So the hydrated case still runs through
// `isChatMessageUnchanged` unchanged, and this layer only decides which rows
// are comparable in the first place.
// ---------------------------------------------------------------------------

export interface IndexedTranscriptRows {
  readonly rows: readonly TranscriptListRow[];
  readonly byKey: ReadonlyMap<string, number>;
}

/** Hydration changes a row's kind without moving its navigation target. */
export function indexTranscriptRows(
  rows: readonly TranscriptListRow[],
  previous: IndexedTranscriptRows | undefined,
): IndexedTranscriptRows {
  const sameKeys =
    previous !== undefined &&
    previous.rows.length === rows.length &&
    rows.every((row, i) => row.key === previous.rows[i].key);
  return { rows, byKey: sameKeys ? previous.byKey : buildRowKeyToIndex(rows) };
}

export interface StableTranscriptListRowsState {
  readonly byKey: ReadonlyMap<string, number>;
  readonly result: ReadonlyArray<TranscriptListRow>;
}

export const EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE: StableTranscriptListRowsState =
  {
    byKey: new Map(),
    result: [],
  };

/** A placeholder can hydrate under the same key. That size change also
 * needs the list's structural anchor, even when no key moved. */
export function didTranscriptListKeySequenceChange(
  committed: readonly TranscriptListRow[] | undefined,
  rows: readonly TranscriptListRow[],
): boolean {
  if (committed === undefined || committed.length === 0 || committed === rows)
    return false;
  if (committed.length !== rows.length) return true;
  return rows.some(
    (row, index) =>
      committed[index].key !== row.key || committed[index].kind !== row.kind,
  );
}

function sameTurnPart(
  a: TranscriptRowPart | null,
  b: TranscriptRowPart | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.index === b.index && a.count === b.count;
}

/**
 * Whether two rows under the same key describe the same thing.
 *
 * The `kind` check is the load-bearing one and it comes first: a placeholder
 * that hydrated is NEVER unchanged, however its fields compare. That is the
 * whole reason a placeholder is its own row type - the alternative, a
 * `ChatMessage` whose content merely filled in, is a row the field table can
 * legitimately call unchanged, and LegendList would keep rendering the empty
 * one.
 */
export function isTranscriptListRowUnchanged(
  a: TranscriptListRow,
  b: TranscriptListRow,
): boolean {
  if (a === b) return true;
  if (a.ordinal !== b.ordinal) return false;
  if (a.kind === "hydrated") {
    if (b.kind !== "hydrated") return false;
    if (a.activity !== b.activity || a.activityPieceOf !== b.activityPieceOf)
      return false;
    if (!sameTurnPart(a.part, b.part)) return false;
    // A part is compared on the WHOLE turn, not on its own slice of segments.
    // `buildChatActivityTimeline` has whole-turn inputs - the question tools an
    // interview later in the turn suppresses, the trailing group it marks
    // active, the routing notice a part away from its error - so a later
    // segment can change what an EARLIER part draws, and a slice comparison
    // would freeze that part's body. See `assistant-turn-parts.ts`.
    return isChatMessageUnchanged(a.model, b.model);
  }
  if (a.kind === "fold" || b.kind === "fold") return isFoldRowUnchanged(a, b);
  if (b.kind !== "placeholder") return false;
  // Skeleton entries arrive whole and are never mutated in place, so reference
  // equality is the right test - and a redelivered chunk that genuinely
  // replaces an entry SHOULD re-render the row it describes. A void carries
  // the very entry objects the index held, so the same entry can come back as
  // a carried row: reusing the indexed row would publish a carried one as
  // authoritative.
  return (
    a.entry === b.entry &&
    a.provenance === b.provenance &&
    a.unavailable === b.unavailable
  );
}

/** Whether two rows are the same old-history fold, drawn the same. */
function isFoldRowUnchanged(
  a: TranscriptListRow,
  b: TranscriptListRow,
): boolean {
  return (
    a.kind === "fold" &&
    b.kind === "fold" &&
    a.open === b.open &&
    a.messageCount === b.messageCount
  );
}

/** {@link computeStableChatTimelineRows} for the windowed row union. */
export function computeStableTranscriptListRows(
  input: readonly TranscriptListRow[] | IndexedTranscriptRows,
  previous: StableTranscriptListRowsState,
): StableTranscriptListRowsState {
  const prior = previous.result;
  const { rows, byKey } =
    "byKey" in input
      ? input
      : indexTranscriptRows(input, { rows: prior, byKey: previous.byKey });
  // The index holds the last occurrence of each key. Only a unique sequence
  // can take the positional shortcut without changing which row is reused.
  const unique = prior.length === previous.byKey.size;
  let result: TranscriptListRow[] | null =
    rows.length === prior.length && unique
      ? null
      : new Array<TranscriptListRow>(rows.length);

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const sameKey = prior[i]?.key === row.key;
    const position = sameKey && unique ? i : previous.byKey.get(row.key);
    const candidate = position === undefined ? undefined : prior[position];
    const next =
      candidate !== undefined && isTranscriptListRowUnchanged(candidate, row)
        ? candidate
        : row;
    if (result === null && prior[i] !== next) result = prior.slice();
    if (result !== null) result[i] = next;
  }

  if (result !== null) return { result, byKey };
  return previous.byKey === byKey ? previous : { result: prior, byKey };
}

/** Whether two rows’ record maps hold the same entries. */
export function sameSendRecordIds<Key>(
  a: ReadonlyMap<Key, string> | undefined,
  b: ReadonlyMap<Key, string> | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.size !== b.size) return false;
  for (const [blockId, recordId] of a) {
    if (b.get(blockId) !== recordId) return false;
  }
  return true;
}
