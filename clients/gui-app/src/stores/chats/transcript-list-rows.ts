import { publishedRowOwners } from "./drawn-screen";
import type { ActivityItem } from "@/components/courier/outside-activity";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  isUnstoredLocalSend,
  type ChatMessage as ChatMessageModel,
} from "@/stores/composer/chat-store";
import {
  addRecordBackedRowIds,
  hydratedRecords,
  isSupersededSkeleton,
  skeletonOrdinalByRowId,
  spanEvents,
  spanMessages,
  staleSpansByFreshestServe,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  assistantRowId,
  assistantRowTurnKey,
  assistantSliceRowId,
  projectTranscriptRows,
  queueSteerRowId,
  type TranscriptRowDescriptor,
  type TranscriptRowSource,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import {
  isPersonReactionEntry,
  personReactionOfRow,
} from "@/lib/chat/person-reaction-rows";
import { courierGreetingEndRowId } from "@/lib/bots-in-tasks/bot-greeting-row";
import { rowBeforeRowBetweenTurns } from "@/components/chat/worker-skill-changes";
import { shouldSuppressSegment } from "@/components/chat/chat-pinned-todos";
import { segmentInOwnRow } from "@/stores/chats/rendered-messages";
import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import {
  isOldHistoryRow,
  oldHistoryOrdinalEnd,
  type OldHistoryCut,
} from "@/lib/chat/old-history-cut";
import {
  assistantTurnPartCuts,
  assistantTurnPartKey,
  type TranscriptRowPart,
} from "@/stores/chats/assistant-turn-parts";

import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

const NO_PART_CUTS: readonly string[] = [];

/**
 * # The list the transcript draws: hydrated rows and placeholders together
 *
 * On the windowed line the renderer holds bodies for only part of the
 * transcript, but the list has to be `rowCount` long anyway (less the rows
 * the skeleton names as a person's reaction, which are marks) - otherwise
 * scrolling up reaches the top of what happens to be loaded rather than the top
 * of the chat, and the viewport can never ask for anything it does not already
 * have. This module is the merge that makes the list full length.
 *
 * ## A placeholder is its own row type, never a partial `ChatMessage`
 *
 * Load-bearing rather than tidy. A partial
 * `ChatMessage` would have to lie about `content`, `segments` and `createdAt`,
 * and every consumer that reads those would silently get the lie. Worse, the
 * renderer's row comparators are keyed on `ChatMessage` fields: a row that went
 * from "empty content" to "real content" without changing any compared field
 * would keep its stale rendering, which is the `CHAT_MESSAGE_FIELD_UNCHANGED`
 * freeze-stale-row class this feature has already been bitten by. A distinct
 * `kind` sidesteps the whole class - a hydration transition changes the row's
 * `kind`, which nothing can compare its way past.
 *
 * ## Placement comes from the SPANS, not from the skeleton
 *
 * The obvious implementation reads `skeleton[ordinal].rowId` to decide which
 * rendered row belongs where. That breaks while chunks are still streaming: the
 * skeleton is deliberately SPARSE, so a hydrated row whose ordinal is still a
 * hole would fail to place, fall through to the live tail, and appear twice -
 * once as content at the bottom and once as a placeholder in its real position.
 *
 * `HydratedSpan.rowIds` carries "one row id per row served, in order", so the
 * spans already know the ordinal of every row the client holds a body for, and
 * they know it independently of how much skeleton has arrived. The skeleton is
 * consulted only for rows that are NOT hydrated, which is exactly what it is
 * for.
 *
 * One exception, and it is narrow by construction: a LIVE RECORD - a record the
 * host pushed whole, which `pruneSupersededLiveRecords` keeps precisely until a
 * span carries it - is seated at the ordinal the skeleton names for it. Between
 * the `indexChanged` that first names such a record and the range that serves
 * its body there is otherwise a gap in which it is neither placed nor unplaced,
 * and it disappears behind a placeholder for the length of that round trip.
 * This does not reopen the sparse-skeleton hazard above: a row with no skeleton
 * entry simply has no ordinal to be seated at and still falls through to the
 * live tail. Projected assistant rows are eligible only when their
 * `persistentMessageId` names a live record; that includes split slices from
 * the same delivered assistant record without treating projection alone as
 * proof that a body is held. A row whose whole body the window holds without
 * drawing it seats the same way ({@link heldRowLookup}): a person's message by
 * its own record, and a slice or a steer without a message record by the
 * records of its turn.
 *
 * ## What lands after the last ordinal
 *
 * Pending sends, the live assistant row, and records the index has not placed
 * yet (`TranscriptWindow.liveMessages`) all render without owning an ordinal.
 * They go after every ordinal, which is also where they belong
 * chronologically - an unplaced record is the newest thing the client has.
 *
 * "Unplaced" is decided by the SKELETON, not by absence from the spans. A
 * partially-hydrated steer-split turn renders rows the range never served
 * (its records back the whole turn), and those rows do own ordinals - they are
 * simply not hydrated. Appending them here would draw them twice, out of
 * order, alongside the placeholders still holding their real positions. Those
 * rows stay PLACEHOLDERS rather than being seated at their ordinals: the
 * renderer inferred them from a sibling row's records, so their bodies are this
 * client's guesses at ordinals the host declined to serve.
 *
 * The one case where the skeleton is overruled: a LIVE split turn the skeleton
 * still knows only in its unsplit shape. A same-turn steer renames every slice
 * of its turn (`assistant:<key>` becomes `assistant:<key>:part:<n>`) and nests
 * the steered user row between two of them, and the client can learn that from
 * a live record before the index naming the new shape arrives. Seating the
 * rows one by one against that skeleton puts the steered user at its old
 * top-level ordinal while the slices - ids the skeleton has never heard of -
 * fall to the tail, and the interjection draws ABOVE the turn it interrupted.
 * So the turn's rows are held together at the unsplit turn's former position,
 * in rendered order, and the ordinals the stale skeleton assigned them are
 * suppressed ({@link preSplitSkeletonTurnRows}). Narrow by construction: only
 * a turn whose slices a live record backs, which is the streaming turn.
 *
 * ## A hydrated row the renderer withheld is OMITTED, not placeholder'd
 *
 * `rendered` is post-filter: the pinned-todo pass drops an assistant row whose
 * only segments were lifted into the todo dock (`buildPinnedTodoRenderState`
 * returns `null` for it). For such a row the span proves the client HOLDS the
 * body - the model is missing because a renderer policy removed it, which is
 * the same removal the legacy line expresses by the row simply not being in
 * the list. Emitting a placeholder instead would draw a permanent skeleton
 * shimmer at an ordinal the reader is meant to see nothing at.
 *
 * ## A long assistant turn is several LIST ITEMS, still one row
 *
 * The last pass ({@link expandAssistantTurnParts}) draws a turn with several
 * text blocks as one item per text-led slice, so the list keeps only the
 * visible slices mounted INSIDE a turn as well as across turns. Everything
 * above it reasons about rows, and nothing below it has to: each part repeats
 * its row's ordinal, so {@link visibleOrdinalRange} - and with it hydration,
 * the skeleton and the host's own row projection - is untouched.
 */

/** A message the bot sent the person. */
export interface BotSend {
  readonly blockId: string;
  readonly at: number;
  /** The row it is a message of, also when a closed fold draws it. */
  readonly rowKey: string;
}

/** The space and day line above a row whose predecessor is off the saved screen. */
export interface HeldRowStart {
  readonly opensDay: boolean;
  readonly afterRunEnd: boolean;
}

export type TranscriptListRow =
  | {
      readonly kind: "hydrated";
      /**
       * Stable React/LegendList key. The row id for a placed row, and for part
       * 0 of a row drawn as several ({@link expandAssistantTurnParts}).
       */
      readonly key: string;
      /**
       * Its place in the transcript, or `null` for a row that owns no ordinal -
       * a pending send, the live turn, or a record the index has not placed.
       * Also `null` on the legacy line, which has no ordinal space at all.
       */
      readonly ordinal: number | null;
      readonly model: ChatMessageModel;
      /**
       * Which slice of a long assistant turn this item draws, or `null` for a
       * row drawn whole - which is every user row, every system row and every
       * assistant turn with at most one text block.
       */
      readonly part: TranscriptRowPart | null;
      readonly activity?: ActivityItem;
      readonly activityPieceOf?: string;
      readonly heldStart?: HeldRowStart;
    }
  | {
      readonly kind: "placeholder";
      readonly key: string;
      readonly ordinal: number;
      /**
       * The description of the row the placeholder DISPLAYS, or `null` when
       * nothing describes that ordinal yet. `null` means "a row exists here and
       * nothing about it has arrived yet" - never "no such row", which
       * `rowCount` alone decides.
       */
      readonly entry: RowSkeletonEntry | null;
      /**
       * Where `entry` came from. `"index"` is the authoritative skeleton - or,
       * with `entry: null`, a genuine hole. `"carried"` is
       * {@link TranscriptWindow.carriedSkeleton}: the voided index's entry,
       * at the ordinal it held THERE, standing in until the replacement index
       * reaches it. Display only - it validates no placement and promises no
       * hydration; anything asking about authority reads `window.skeleton`.
       */
      readonly provenance: "index" | "carried";
      /** The host declared this exact indexed row unavailable for this window. */
      readonly unavailable?: true;
    }
  | {
      /**
       * The old conversation of a chat from before bots in tasks, folded into
       * one block once the person writes again ({@link OldHistoryCut}). It
       * stands for every row the cut puts in the old part: while it is closed
       * none of them is listed, so none is drawn or hydrated; open, they follow
       * it as ordinary rows.
       */
      readonly kind: "fold";
      readonly key: string;
      readonly ordinal: null;
      readonly open: boolean;
      /** Exclusive end of the classic rows, including gaps in the index. */
      readonly ordinalEnd: number;
      /**
       * How many messages the old part holds as the reader would count them
       * opening it: the person's messages and the agent's reply turns, each
       * once (`foldMessageCount`); `null` while a row in it is not described
       * yet.
       */
      readonly messageCount: number | null;
    };

/** The fold's key: one per chat, so opening and closing it never remounts it. */
export const OLD_HISTORY_FOLD_KEY = "old-history-fold";

const UNPLACED_ROW_KEY_PREFIX = "unplaced-row:";

/** The key a placeholder takes before any skeleton entry describes it. */
export function unplacedRowKey(ordinal: number): string {
  return `${UNPLACED_ROW_KEY_PREFIX}${ordinal}`;
}

/**
 * Is this key a synthesized position rather than a row IDENTITY?
 *
 * The distinction matters to anything that PERSISTS a key. A real row key is
 * the row's id and names the same row forever; this one is an ordinal under an
 * epoch it does not carry, so after a reindex `unplaced-row:400` names whatever
 * row now sits at 400. A restore that treats it as an exact match therefore
 * lands on unrelated content and, because it believes it matched, never runs
 * the pending-hydration correction that would have noticed.
 *
 * Only an ordinal nothing can name takes one. A void does not rekey the rows
 * the client can still name: a placeholder the carried skeleton describes is
 * keyed by its real row id ({@link placeholderRowsFor}), which is safe to
 * persist for the same reason any row id is.
 */
export function isUnplacedRowKey(key: string): boolean {
  return key.startsWith(UNPLACED_ROW_KEY_PREFIX);
}

/**
 * Every row identity backed by a hydrated span, keyed by the spans array.
 *
 * An invalidated transcript still re-renders on every streaming token while
 * its retained spans change only when hydration/index state changes. Keep the
 * O(window) membership fold off that token path, just like the skeleton map.
 */
const spanRowIdCache = new WeakMap<
  TranscriptWindow["spans"],
  ReadonlySet<string>
>();

function spanRowIds(spans: TranscriptWindow["spans"]): ReadonlySet<string> {
  const cached = spanRowIdCache.get(spans);
  if (cached !== undefined) return cached;
  const rowIds = new Set<string>();
  for (const span of spans) {
    for (const rowId of span.rowIds) rowIds.add(rowId);
  }
  spanRowIdCache.set(spans, rowIds);
  return rowIds;
}

/**
 * Its own cache: a DIFFERENT set under the same key. Composite-keyed on the
 * spans array AND the ledger revision, because the fold below reads record
 * contents through the ledger: two spans of one steered turn hold the same
 * records under different `rowIds`, so a merge changes the answer without
 * changing membership - the spans array moves there - while a re-serve can
 * change what the records back without replacing the array - the revision
 * moves there. Both key parts are stable across in-place token rewrites, so
 * the per-token protection this cache exists for holds. (The one content read
 * the fold makes - `event.turnId` for the `turn.stopped` shape - is safe
 * under the key because events are never rewritten in place.)
 */
const spanBackedRowIdCache = new WeakMap<
  TranscriptWindow["spans"],
  { readonly revision: number; readonly rowIds: ReadonlySet<string> }
>();

/**
 * Every id a tier's contents can be rendered FROM - the mirror of
 * {@link liveRecordRowIds} over a hydrated tier, sharing its fold
 * ({@link addRecordBackedRowIds}, which lives beside the draws relation in
 * `transcript-window.ts` so the two cannot drift).
 *
 * Deliberately not {@link spanRowIds}, and the distinction is the point. Those
 * are the rows a span DRAWS. These are the identities its contents can back,
 * which is a larger set: one assistant record projects into every slice of its
 * turn while a partial range serves only some of them, and one event
 * materializes rows under two id shapes.
 *
 * Ask this only where the question is "what backs this model". Asking it where
 * the question is "is this row already drawn" over-suppresses - a record can
 * ride in a span's record set to render a DIFFERENT row of the same turn
 * without the span drawing a row for it at all.
 */
function spanBackedRowIds(
  window: TranscriptWindow,
  spans: TranscriptWindow["spans"],
): ReadonlySet<string> {
  const cached = spanBackedRowIdCache.get(spans);
  if (cached !== undefined && cached.revision === window.records.revision) {
    return cached.rowIds;
  }
  const rowIds = new Set<string>();
  for (const span of spans) {
    for (const rowId of span.rowIds) rowIds.add(rowId);
    addRecordBackedRowIds(
      rowIds,
      spanMessages(window, span),
      spanEvents(window, span),
    );
  }
  spanBackedRowIdCache.set(spans, {
    revision: window.records.revision,
    rowIds,
  });
  return rowIds;
}

/**
 * Which tier a backing channel may serve. The two tiers ask ONE question -
 * "is this rendered model backed by something you hold?" - and previously
 * answered it through two hand-written lookups held in step by doc
 * convention. The registry below is that convention made structural.
 */
type BackingTier = "live" | "stale";

/**
 * One tier's lazily-built answer sources for the backing channels.
 *
 * Lazy because the folds are O(records) or O(history) while most models
 * answer on the first membership test, and the lookups run on the per-token
 * path. Each source memoizes on first read, per lookup instance.
 */
interface BackingTierSources {
  readonly tier: BackingTier;
  /**
   * True when the tier holds nothing at all - the cheap short-circuit. The
   * live tier never short-circuits: its status-label channel answers about
   * the MODEL, so it must run even when the window holds no live record.
   */
  readonly holdsNothing: () => boolean;
  /** The tier's row ids plus derived backable shapes, one fold. */
  readonly rowIds: () => ReadonlySet<string>;
  /**
   * Setup-card rows the tier's event log materializes. `null` for a tier the
   * setup channel does not serve - the absence is typed rather than an empty
   * answer, so an ineligible tier cannot be handed the channel by accident.
   */
  readonly setupRowIds: (() => ReadonlySet<string>) | null;
  /** Steer rows projected from this tier's turn set. */
  readonly steerRowIds: () => ReadonlySet<string>;
}

/**
 * One way a tier's contents reach the renderer.
 *
 * `servesTiers` is declared PER CHANNEL because eligibility is a property of
 * the channel, not the tier: the active-or-pending shortcut is live-only BY
 * CONSTRUCTION (a model the renderer marks Pending, Streaming, or an active
 * assistant turn carrying a non-null `runState` is live whatever the record
 * plumbing says - and precisely because it says
 * nothing about records, it can never place a row in the stale tier, which
 * drives SUPPRESSION; handing it there is the over-suppression defect this
 * pass has been bitten by twice). A channel added without a tier declaration
 * does not exist, which is the point.
 */
interface BackingChannel {
  readonly servesTiers: readonly BackingTier[];
  readonly isBacked: (
    model: ChatMessageModel,
    sources: BackingTierSources,
  ) => boolean;
}

/**
 * The backing channels, in answer order (cheapest first, and the live
 * lookup's historical order is preserved exactly; the stale lookup's is the
 * same list with the live-only members filtered out).
 *
 * Two KEY KINDS, deliberately distinct channels: `model.id` is a ROW identity
 * - synthetic projections included - while `persistentMessageId` is a
 * PERSISTED-RECORD key. The same fold answers both memberships today, but the
 * questions differ ("which row is this" vs "which record was this projected
 * from"), and collapsing them into one disjunct is how a record key ends up
 * compared against row ids elsewhere.
 *
 * The persistent-record and steer channels are EXCLUSIVE by
 * `persistentMessageId`: a model carrying one was projected FROM a record, so
 * that id is where its backing lives; a model without one can only be an
 * inference the renderer drew from a sibling's blocks - `planAssistantTurnRows`
 * emits a steer entry for any turn holding a steer block, and when the steered
 * user record is absent the row takes a synthesized `steer:<queueItemId>` id
 * that appears in no fold. Neither test says anything about the other kind of
 * model.
 */
const BACKING_CHANNELS: readonly BackingChannel[] = [
  {
    servesTiers: ["live"],
    isBacked: (model) => isActiveOrPendingRow(model),
  },
  {
    servesTiers: ["live", "stale"],
    isBacked: (model, sources) => sources.rowIds().has(model.id),
  },
  {
    servesTiers: ["live"],
    isBacked: (model, sources) =>
      sources.setupRowIds !== null && sources.setupRowIds().has(model.id),
  },
  {
    servesTiers: ["live", "stale"],
    isBacked: (model, sources) =>
      model.persistentMessageId !== null &&
      sources.rowIds().has(model.persistentMessageId),
  },
  {
    servesTiers: ["live", "stale"],
    isBacked: (model, sources) =>
      model.persistentMessageId === null && sources.steerRowIds().has(model.id),
  },
];

/** The one lookup implementation both tiers instantiate. */
function backingLookup(
  sources: BackingTierSources,
): (model: ChatMessageModel) => boolean {
  const channels = BACKING_CHANNELS.filter((channel) =>
    channel.servesTiers.includes(sources.tier),
  );
  return (model) => {
    if (sources.holdsNothing()) return false;
    return channels.some((channel) => channel.isBacked(model, sources));
  };
}

/**
 * "Is this rendered model backed by the STALE tier?" - the same channel list
 * as {@link liveBackingLookup} with the live-only members filtered out,
 * because they are one question asked of two tiers.
 *
 * The steer source is scoped to turns the stale tier holds ALONE
 * ({@link staleOnlySteerRowIds}). A turn the live or fresh tier also holds is
 * not pre-rebase history, and suppressing its steer row would hide a current
 * one. The live gate downstream is a second guard, not the first.
 */
function staleBackingLookup(
  window: TranscriptWindow,
): (model: ChatMessageModel) => boolean {
  let rowIds: ReadonlySet<string> | null = null;
  let steerRowIds: ReadonlySet<string> | null = null;
  return backingLookup({
    tier: "stale",
    holdsNothing: () => window.staleSpans.length === 0,
    rowIds: () => (rowIds ??= spanBackedRowIds(window, window.staleSpans)),
    setupRowIds: null,
    steerRowIds: () => (steerRowIds ??= staleOnlySteerRowIds(window)),
  });
}

/**
 * The whole-history row projection, once per window.
 *
 * Both steer questions below want it, and `appendUnplacedRenderedRows` reaches
 * both for a single model - a synthesized steer row answers the stale question
 * through the projection, and is then asked the live one, which projects again.
 * So without sharing, one render pays this fold twice.
 *
 * That matters here specifically because this module runs per token (see
 * {@link placeholderRowsFor}) while `projectTranscriptRows` is O(history) - the
 * shape the rest of the module is arranged to keep off that path.
 *
 * Keyed on the WINDOW rather than on the records, because both inputs come out
 * of one {@link hydratedRecords} call and the window is what identifies the
 * pair. Every update spreads a new window object, so an identity's contents
 * never change and a hit can never be stale. Streaming replaces the window per
 * token, so this collapses the folds WITHIN a render rather than across them -
 * which is the duplication, the cross-render case being a genuinely different
 * projection each time.
 */
const projectedRowCache = new WeakMap<
  TranscriptWindow,
  readonly TranscriptRowDescriptor[]
>();

function projectedRowsFor(
  window: TranscriptWindow,
): readonly TranscriptRowDescriptor[] {
  const cached = projectedRowCache.get(window);
  if (cached !== undefined) return cached;
  const records = hydratedRecords(window);
  const rows = projectTranscriptRows({
    messages: records.messages,
    events: records.events,
    activeTurnId: null,
    chatId: "",
  });
  projectedRowCache.set(window, rows);
  return rows;
}

/**
 * The steer rows the projection draws for a given set of turns.
 *
 * The two tiers ask one question of one projection and differ only in the turn
 * set, so they share this rather than each carrying a copy of the filter.
 *
 * No turns, no fold: the filter could not match anything, so the answer is
 * empty without projecting. Worth stating because the caller cannot always tell
 * - {@link transientLiveSteerRowIds} builds a set that is empty whenever no
 * live assistant message is transient, which is most of the time.
 */
function steerRowIdsForTurnKeys(
  window: TranscriptWindow,
  turnKeys: ReadonlySet<string>,
): ReadonlySet<string> {
  if (turnKeys.size === 0) return new Set();
  return new Set(
    projectedRowsFor(window)
      .filter(
        (row) =>
          row.source.kind === "steer" && turnKeys.has(row.source.turnKey),
      )
      .map((row) => row.rowId),
  );
}

/**
 * Steer rows projected from a turn ONLY the stale tier holds.
 *
 * The stale-tier counterpart of {@link transientLiveSteerRowIds}: same
 * projection and same filter, reached through {@link steerRowIdsForTurnKeys},
 * with only the turn set differing. Keep the two in step.
 */
function staleOnlySteerRowIds(window: TranscriptWindow): ReadonlySet<string> {
  const turnKeys = new Set<string>();
  for (const span of window.staleSpans) {
    for (const message of spanMessages(window, span)) {
      if (message.role === "assistant") turnKeys.add(assistantTurnKey(message));
    }
  }
  const alsoCurrent = (message: OpenMessage): void => {
    if (message.role === "assistant")
      turnKeys.delete(assistantTurnKey(message));
  };
  for (const message of window.liveMessages) alsoCurrent(message);
  for (const span of window.spans) {
    for (const message of spanMessages(window, span)) alsoCurrent(message);
  }
  return steerRowIdsForTurnKeys(window, turnKeys);
}

/**
 * The row ids of the records this client holds LIVE - pushed whole by the host
 * and not yet superseded by a span.
 *
 * Rebuilt per call rather than cached, because it is proportional to the live
 * records and not to the transcript: `liveMessages` holds the handful of
 * records the index has not placed yet and `liveEvents` is capped outright, so
 * this is bounded work on the per-token path in a way a `rowCount` scan is not.
 *
 * Both event row-id shapes, because both are rows a live event can materialize
 * (`row-projection.ts` builds a forked-chat link and a notification anchor from
 * the event log, and the renderer mints the same two ids from the same
 * helpers). Reading only one would silently leave that kind of row behind a
 * placeholder.
 */
function liveRecordRowIds(window: TranscriptWindow): ReadonlySet<string> {
  const rowIds = new Set<string>();
  addRecordBackedRowIds(rowIds, window.liveMessages, window.liveEvents);
  return rowIds;
}

function transientLiveSteerRowIds(
  window: TranscriptWindow,
): ReadonlySet<string> {
  const transientTurnKeys = new Set<string>();
  for (const message of window.liveMessages) {
    if (
      message.role === "assistant" &&
      isTransientLiveAssistantMessageId(message.messageId)
    ) {
      transientTurnKeys.add(assistantTurnKey(message));
    }
  }
  return steerRowIdsForTurnKeys(window, transientTurnKeys);
}

function projectedLiveSetupRowIds(
  window: TranscriptWindow,
  rendered: readonly ChatMessageModel[],
): ReadonlySet<string> {
  if (!window.liveEvents.some((event) => event.type.startsWith("setup."))) {
    return new Set();
  }
  const liveCountByCreatedAt = new Map<string, number>();
  for (const createdAt of projectTranscriptRows({
    messages: window.liveMessages,
    events: window.liveEvents,
    activeTurnId: null,
    chatId: "",
  })
    .filter((row) => row.source.kind === "setup-card")
    .map((row) => row.rowId.slice(row.rowId.lastIndexOf(":") + 1))) {
    liveCountByCreatedAt.set(
      createdAt,
      (liveCountByCreatedAt.get(createdAt) ?? 0) + 1,
    );
  }
  const renderedByCreatedAt = new Map<
    string,
    { id: string; index: number }[]
  >();
  for (const model of rendered) {
    const match = model.id.match(/^setup-card:.*:(\d+):(\d+)$/);
    if (match === null || !liveCountByCreatedAt.has(match[2])) continue;
    const candidates = renderedByCreatedAt.get(match[2]) ?? [];
    candidates.push({ id: model.id, index: Number(match[1]) });
    renderedByCreatedAt.set(match[2], candidates);
  }
  const liveRowIds = new Set<string>();
  for (const [createdAt, count] of liveCountByCreatedAt) {
    const candidates = renderedByCreatedAt.get(createdAt) ?? [];
    candidates.sort((left, right) => right.index - left.index);
    for (const candidate of candidates.slice(0, count)) {
      liveRowIds.add(candidate.id);
    }
  }
  return liveRowIds;
}

function isActiveOrPendingRow(model: ChatMessageModel): boolean {
  return (
    isUnstoredLocalSend(model) ||
    model.statusLabel === "Streaming" ||
    (model.role === "assistant" && model.runState !== null)
  );
}

/**
 * "Is this rendered model backed by something the client holds LIVE?"
 *
 * One predicate, because three callers ask it about the same models for the
 * same reason and a second copy drifts: the invalidated merge asks it to
 * decide which unplaced records still belong at the tail,
 * {@link appendUnplacedRenderedRows} asks it to decide whether a model the
 * STALE tier also backs is nonetheless the newest thing the client holds, and
 * {@link seatLiveRecords} asks it to decide which models seat at the ordinals
 * the index has started naming. A narrower answer in any of them hides an
 * active row behind a placeholder until replacement hydration arrives, which
 * is the failure the stale tier exists to prevent - and consuming a channel
 * SUBSET was exactly how `seatLiveRecords` lost setup cards and steer splits.
 *
 * The channels are the live rows of {@link BACKING_CHANNELS}, in that order.
 */
export function liveBackingLookup(
  window: TranscriptWindow,
  rendered: readonly ChatMessageModel[],
): (model: ChatMessageModel) => boolean {
  let liveRowIds: ReadonlySet<string> | null = null;
  let setupRowIds: ReadonlySet<string> | null = null;
  let steerRowIds: ReadonlySet<string> | null = null;
  return backingLookup({
    tier: "live",
    holdsNothing: () => false,
    rowIds: () => (liveRowIds ??= liveRecordRowIds(window)),
    setupRowIds: () =>
      (setupRowIds ??= projectedLiveSetupRowIds(window, rendered)),
    steerRowIds: () => (steerRowIds ??= transientLiveSteerRowIds(window)),
  });
}

type Placeholder = Extract<TranscriptListRow, { kind: "placeholder" }>;

// A session keeps one slot per ordinal across chunks and panes. Only the
// value is shared. Each render still decides which row owns the slot.
const placeholderRowsByScope = new WeakMap<
  object,
  (Placeholder | undefined)[]
>();

/**
 * The placeholder for an ordinal no pass drew, for one render.
 *
 * In order, the first that applies:
 *
 * 1. The authoritative skeleton describes the ordinal: keyed by its row id.
 * 2. The carried skeleton does, under an id the authoritative skeleton names
 *    nowhere: keyed by that id, `provenance: "carried"`. A void therefore
 *    leaves the list's keys where they were, so LegendList keeps the sizes it
 *    measured under them and its position walk finds the prior rows intact.
 * 3. Otherwise `unplacedRowKey(ordinal)` with no entry.
 *
 * `isDrawn` answers whether this render already draws a row id as a hydrated
 * row anywhere - seated at an ordinal or appended after them. An entry for a
 * drawn id yields to rule 3, because two rows under one key is the one thing
 * the list cannot survive, and the hydrated row is the one carrying the
 * identity. For a carried entry that is how its old seat yields once the row
 * appears elsewhere; for an authoritative one it fires only in the
 * invalidated merge, whose live tail keeps rows the skeleton names.
 *
 * An id claims only the ordinal {@link skeletonOrdinalByRowId} gives it in its
 * own array, authoritative or carried; any other copy takes rule 3. A restream
 * merges into the array it replaces, so a chunk that moves a row earlier
 * leaves its old entry standing until the stream passes it, and a void
 * mid-stream carries both copies.
 *
 * The id checks are O(1) per ordinal, so the `rowCount` loop stays the only
 * whole-chat pass per render.
 */
function placeholderRowsFor(
  window: TranscriptWindow,
  isDrawn: (rowId: string) => boolean,
): (ordinal: number) => Placeholder {
  const scope = window.screenScope ?? window.skeleton;
  const current = !isSupersededSkeleton(window.skeleton);
  const rows = placeholderRowsByScope.get(scope) ?? [];
  if (current && rows.length !== window.rowCount) {
    rows.length = window.rowCount;
    placeholderRowsByScope.set(scope, rows);
  }
  const unavailableByOrdinal = new Map(
    window.unavailableRowOrdinals.map((ordinal, index) => [
      ordinal,
      window.unavailableRowIds[index],
    ]),
  );
  const skeletonOrdinals = skeletonOrdinalByRowId(window.skeleton);
  const carriedOrdinals = skeletonOrdinalByRowId(window.carriedSkeleton);
  function entryAt(
    ordinal: number,
    indexed: RowSkeletonEntry | undefined,
  ): RowSkeletonEntry | null {
    if (indexed !== undefined) {
      return skeletonOrdinals.get(indexed.rowId) === ordinal &&
        !isDrawn(indexed.rowId)
        ? indexed
        : null;
    }
    const carried = window.carriedSkeleton[ordinal];
    return carried !== undefined &&
      carriedOrdinals.get(carried.rowId) === ordinal &&
      !skeletonOrdinals.has(carried.rowId) &&
      !isDrawn(carried.rowId)
      ? carried
      : null;
  }
  return (ordinal) => {
    const indexed = window.skeleton[ordinal];
    const entry = entryAt(ordinal, indexed);
    const provenance =
      entry !== null && indexed === undefined ? "carried" : "index";
    const unavailable =
      entry !== null &&
      indexed !== undefined &&
      unavailableByOrdinal.get(ordinal) === entry.rowId;
    const cached = rows[ordinal];
    if (
      cached?.entry === entry &&
      cached.provenance === provenance &&
      (cached.unavailable === true) === unavailable
    )
      return cached;
    const row: Placeholder = {
      kind: "placeholder",
      key: entry?.rowId ?? unplacedRowKey(ordinal),
      ordinal,
      entry,
      provenance,
      ...(unavailable ? { unavailable: true as const } : {}),
    };
    // A discarded render of an older index must not repopulate the session.
    if (current) rows[ordinal] = row;
    return row;
  };
}

/**
 * Seat the carried stale bodies - the spans a rebase or void discarded, kept
 * for display while their replacement streams in.
 *
 * Placement is by REPLACEMENT-SKELETON name first: a stale row the new index
 * names renders at the ordinal it names, under the same key it had before the
 * rebase, which is what keeps LegendList's measurements and the reader's
 * position across a completion handoff. A row the skeleton has not named yet
 * falls back to its OLD ordinal, and only into an entry-less hole - the
 * moment an entry arrives for that ordinal, the guess yields to the
 * authority, so a mispositioned body can survive at most one skeleton chunk.
 *
 * Runs after the span and live passes and never displaces either: a fresh
 * body always outranks a carried one.
 *
 * Within the tier, the FRESHEST SERVE wins a row two carries both hold - the
 * same rule {@link hydratedRecords} and `hydratedRowContext` resolve bodies and
 * context by, applied to position. `staleSpans` is stored in ordinal order, so
 * a first-match scan would hand the row to whichever carry sits earlier in the
 * OLD space, which after a second rebase is the older one: an insertion earlier
 * in the transcript would then render the row at its pre-insertion position
 * until the skeleton chunk naming it arrives. Two carries can hold one row
 * because {@link boundedStaleSpans} admits a span for any single uncovered row
 * it contributes, duplicates beside it included.
 *
 * A carry that holds the body while the renderer withholds the MODEL suppresses
 * its ordinal, as the fresh-span pass does - but only for a row the
 * replacement index still NAMES. Withholding is a renderer policy about the row
 * (an assistant row whose only segments were lifted into the pinned-todo dock
 * is the standing example), not a statement about which tier holds it, so the
 * row is meant to draw nothing and the skeleton placeholder would make a rebase
 * materialize a row that was deliberately absent before it and after it. The
 * restriction is what keeps that apart from a row the rebase merely RENAMED;
 * see the branch itself.
 *
 * `excludedRowIds` protects a live pre-split unit from this fallback tier. Its
 * live projection replaces the stale row as one anchored unit, so seating even
 * one stale member would split the unit and make the later merge drop it as
 * already placed.
 */
function spanCarriesAssistantTurn(
  window: TranscriptWindow,
  span: TranscriptWindow["spans"][number],
  turnKey: string,
): boolean {
  return spanMessages(window, span).some(
    (message) =>
      message.role === "assistant" && assistantTurnKey(message) === turnKey,
  );
}

function matchesRemappedActiveCandidate(input: {
  readonly candidate: ChatMessageModel;
  readonly span: TranscriptWindow["spans"][number];
  readonly oldTurnKey: string;
  readonly oldSuffix: string;
  readonly placedRowIds: ReadonlySet<string>;
  readonly excludedRowIds: ReadonlyMap<string, number> | ReadonlySet<string>;
  readonly skeletonOrdinals: ReadonlyMap<string, number>;
  readonly allowedOrdinal: number | null;
}): boolean {
  const { candidate } = input;
  if (candidate.role !== "assistant" || candidate.runState === null) {
    return false;
  }
  if (
    candidate.persistentMessageId === null ||
    !input.span.messageIds.includes(candidate.persistentMessageId)
  ) {
    return false;
  }
  if (
    input.placedRowIds.has(candidate.id) ||
    input.excludedRowIds.has(candidate.id) ||
    input.span.rowIds.includes(candidate.id)
  ) {
    return false;
  }
  if (input.allowedOrdinal !== null) {
    const candidateSkeletonOrdinal = input.skeletonOrdinals.get(candidate.id);
    if (
      candidateSkeletonOrdinal !== undefined &&
      candidateSkeletonOrdinal !== input.allowedOrdinal
    ) {
      return false;
    }
  }
  const newTurnKey = assistantRowTurnKey(candidate.id);
  if (newTurnKey === null || newTurnKey === input.oldTurnKey) return false;
  return (
    candidate.id.slice(assistantRowId(newTurnKey).length) === input.oldSuffix
  );
}

/**
 * Display-only correspondence for an active assistant row whose `turnId` was
 * remapped locally (for example, a provisional launch id replaced by a provider
 * UUID on `turnStateChanged`) while the span holding its persisted record still
 * carries the pre-remap wire row id.
 *
 * Wire structures (`window.spans`, `window.staleSpans`, `window.skeleton`) stay
 * host-authoritative so in-flight range responses and resume digests continue
 * to validate against the server's epoch. This only seats the already rendered
 * active working model in place until the host's next index frame catches up.
 */
function remappedActiveModelForSpanRow(input: {
  readonly window: TranscriptWindow;
  readonly span: TranscriptWindow["spans"][number];
  readonly rowId: string;
  readonly allowedOrdinal: number | null;
  readonly rendered: readonly ChatMessageModel[];
  readonly placedRowIds: ReadonlySet<string>;
  readonly excludedRowIds: ReadonlyMap<string, number> | ReadonlySet<string>;
  readonly skeletonOrdinals: ReadonlyMap<string, number>;
}): ChatMessageModel | undefined {
  const oldTurnKey = assistantRowTurnKey(input.rowId);
  if (oldTurnKey === null) return undefined;
  // If any assistant record in this span still carries the span's turn key,
  // a missing model means the renderer intentionally withheld that row (e.g.
  // pinned-todo), not that the record's turnId was remapped in place.
  if (spanCarriesAssistantTurn(input.window, input.span, oldTurnKey)) {
    return undefined;
  }
  const oldSuffix = input.rowId.slice(assistantRowId(oldTurnKey).length);
  return input.rendered.find((candidate) =>
    matchesRemappedActiveCandidate({
      candidate,
      span: input.span,
      oldTurnKey,
      oldSuffix,
      placedRowIds: input.placedRowIds,
      excludedRowIds: input.excludedRowIds,
      skeletonOrdinals: input.skeletonOrdinals,
      allowedOrdinal: input.allowedOrdinal,
    }),
  );
}

// A send can be backed by a live acceptance, its own range, or the
// complete record carried by a sibling. Only the outgoing index tells us
// where it was displayed. A shrink can put that seat beyond the new end.
function carriedSendOrdinal(
  window: TranscriptWindow,
  model: ChatMessageModel,
): number | undefined {
  if (window.skeletonComplete || window.rowCount === 0) return undefined;
  return (
    window.interruptedSendOrdinals?.get(model.id)?.ordinal ??
    skeletonOrdinalByRowId(window.carriedSkeleton).get(model.id)
  );
}

function displacedSendLookup(window: TranscriptWindow) {
  const holdsRow = heldRowLookup(window);
  return (model: ChatMessageModel): boolean => {
    if (window.rowCount === 0) return false;
    // No index names it either: it is seated after the row it follows.
    if (rowBeforeRowBetweenTurns(model.id) !== null) return true;
    if (
      model.role === "user" &&
      window.snapshotProvisionalMessageIds.includes(model.id)
    )
      return true;
    const ordinal = carriedSendOrdinal(window, model);
    return ordinal !== undefined && holdsRow(model, ordinal);
  };
}

interface StaleRowSeats {
  readonly isLiveBacked: (model: ChatMessageModel) => boolean;
  readonly window: TranscriptWindow;
  readonly rendered: readonly ChatMessageModel[];
  readonly modelsById: ReadonlyMap<string, ChatMessageModel>;
  readonly skeletonOrdinals: ReadonlyMap<string, number>;
  readonly modelByOrdinal: Map<number, ChatMessageModel>;
  readonly placedRowIds: Set<string>;
  readonly suppressedOrdinals: Set<number>;
  readonly excludedRowIds: ReadonlyMap<string, number> | ReadonlySet<string>;
}
function seatStaleRows(input: StaleRowSeats): void {
  const { window } = input;
  // A sorted COPY (the STORED order is ordinal, which `hydratedRecords` relies
  // on for its linear merge), on the derived record-grain serve stamp - the
  // identical record-level figure `staleRowOwners` and the admission sort
  // read, which is what keeps the three passes awarding a contested row the
  // same way.
  const stale = staleSpansByFreshestServe(window);
  // A range can reveal a newer epoch before the reindex frame arrives.
  // It invalidates the index without moving fresh spans into the stale tier.
  // Draw those bodies first, by the same display-only rules as a carry.
  const retained =
    window.invalidated && window.spans.length > 0
      ? [...window.spans, ...stale]
      : stale;
  for (const span of retained) {
    span.rowIds.forEach((rowId, offset) => {
      // The empty string is a positionally-seated legacy tail's "identity
      // unverified" marker, not a row id - nothing can match it.
      if (rowId === "") return;
      if (input.placedRowIds.has(rowId)) return;
      const directModel = input.modelsById.get(rowId);
      const model =
        directModel ??
        remappedActiveModelForSpanRow({
          window,
          span,
          rowId,
          allowedOrdinal: null,
          rendered: input.rendered,
          placedRowIds: input.placedRowIds,
          excludedRowIds: input.excludedRowIds,
          skeletonOrdinals: input.skeletonOrdinals,
        });
      const effectiveRowId = model === undefined ? rowId : model.id;
      let ordinal =
        input.skeletonOrdinals.get(effectiveRowId) ??
        input.skeletonOrdinals.get(rowId);
      // Whether the REPLACEMENT index still names this id, which is the only
      // evidence here that it is a current row id and not a pre-rebase one.
      // Read below, where a missing model has to be told apart from a
      // renamed row.
      const namedByIndex = ordinal !== undefined;
      if (ordinal === undefined) {
        const oldOrdinal = span.fromOrdinal + offset;
        if (window.skeleton[oldOrdinal] !== undefined) return;
        ordinal = oldOrdinal;
      }
      if (ordinal >= window.rowCount) return;
      if (input.excludedRowIds.has(effectiveRowId)) {
        input.suppressedOrdinals.add(ordinal);
        return;
      }
      if (
        input.modelByOrdinal.has(ordinal) ||
        input.suppressedOrdinals.has(ordinal)
      ) {
        return;
      }
      if (model === undefined) {
        // The fresh-span pass reads a missing model as the renderer WITHHOLDING
        // the row and emits nothing, and it is entitled to: its row ids are the
        // current ones by construction, so the renderer projects under exactly
        // those ids. A stale span's are not, and the difference is the whole
        // reason this pass exists - a rebase re-slices a turn (the `split`
        // suffix is sticky for every row of it), so the same record now
        // projects under ids this span never listed. Reading THAT as
        // withholding blanks the turn's whole ordinal range for the length of
        // the carry, which is worse than the placeholder it removes.
        //
        // So only where the replacement index still names the id, which is the
        // one piece of evidence available here that it is current. Absent that,
        // fall through to the placeholder - transiently, until the skeleton
        // reaches the row. `withholds a sibling slice of a stale-held record
        // from the live tail` is the case this narrowing protects.
        if (namedByIndex) input.suppressedOrdinals.add(ordinal);
        return;
      }
      input.modelByOrdinal.set(ordinal, model);
      input.placedRowIds.add(effectiveRowId);
    });
  }

  seatCarriedRows(input);

  // A shorter history moves a reply into the replacement prefix before
  // the index reaches its former position. Its old slot is not another
  // missing reply. Leave any real model or new index entry there alone.
  if (!window.skeletonComplete && window.carriedSkeleton.length > 0) {
    const carried = skeletonOrdinalByRowId(window.carriedSkeleton);
    for (const id of input.placedRowIds) {
      const previous = carried.get(id);
      if (
        previous !== undefined &&
        window.skeleton[previous] === undefined &&
        input.skeletonOrdinals.has(id)
      )
        input.suppressedOrdinals.add(previous);
    }
  }
}

function seatCarriedRows(input: StaleRowSeats): void {
  const { window } = input;
  // A user or assistant row may have drawn from a sibling, or from its live
  // copy, before its own range was served. Keep the old seat until the
  // replacement index names the message or takes that ordinal for another row.
  if (
    window.carriedSkeleton.length === 0 &&
    window.interruptedSendOrdinals === null
  )
    return;
  const holdsRow = heldRowLookup(window);

  for (const model of input.rendered) {
    if (input.placedRowIds.has(model.id)) continue;
    const ordinal = carriedSendOrdinal(window, model);
    if (
      ordinal === undefined ||
      ordinal >= window.rowCount ||
      window.skeleton[ordinal] !== undefined ||
      input.skeletonOrdinals.has(model.id) ||
      input.excludedRowIds.has(model.id) ||
      input.modelByOrdinal.has(ordinal) ||
      input.suppressedOrdinals.has(ordinal)
    )
      continue;
    if (!input.isLiveBacked(model) && !holdsRow(model, ordinal)) continue;
    input.modelByOrdinal.set(ordinal, model);
    input.placedRowIds.add(model.id);
  }
}

function splitTurnBounds<T>(
  rows: readonly T[],
  modelOf: (row: T) => ChatMessageModel | null,
) {
  const sliceRangeByTurnKey = new Map<
    string,
    { first: number; last: number }
  >();
  rows.forEach((row, index) => {
    const model = modelOf(row);
    if (model === null) return;
    const turnKey = assistantRowTurnKey(model.id);
    // The bare `assistant:<key>` id is the unsplit row, not a slice.
    if (turnKey === null || model.id === assistantRowId(turnKey)) return;
    const range = sliceRangeByTurnKey.get(turnKey);
    if (range === undefined) {
      sliceRangeByTurnKey.set(turnKey, { first: index, last: index });
    } else {
      range.last = index;
    }
  });
  return sliceRangeByTurnKey;
}

/**
 * The rows of a live split turn the skeleton still names in its UNSPLIT shape,
 * held back from one-by-one seating so they can replace the unsplit turn as a
 * unit, in rendered order.
 *
 * A split is sticky for the whole turn (`assistantSliceRowId`): one steer block
 * renames every slice, and the steered user row moves from a top-level ordinal
 * to a nested position between two slices. The index that describes the new
 * shape arrives on its own frame, so there is a window in which the skeleton
 * names `assistant:<key>` and the steered user's messageId as neighbours while
 * the renderer - fed by the live assistant record that already carries the
 * marker - produces `assistant:<key>:part:0`, the steered user, and
 * `assistant:<key>:part:1`. Seated row by row, the steered user lands at its
 * stale ordinal and the slices, unnamed, fall to the tail: the interjection
 * draws above the turn it interrupted, beside the message before it.
 *
 * The evidence is exact: the records project to split slices for the turn, the
 * index names the turn's unsplit row and none of the slices, and a live record
 * backs one of the slices (so the split is the host's own, delivered whole, not
 * an inference from a partially-hydrated span; a slice before it can still draw
 * from the range that served the unsplit turn). Every projected row from the
 * turn's first slice to its last is the unit - a nested steer row is only ever
 * drawn between slices of its turn. The ordinals the stale index assigned to
 * the unit (the unsplit row's, and the steered user's old top-level one) are
 * suppressed so no placeholder holds a position the unit has left.
 *
 * The host answers a split by voiding the index, so the carried index counts as
 * the index here ({@link indexedOrdinalLookup}): the void is when the unsplit
 * row would otherwise come back as a placeholder.
 *
 * Reads only ids, no records: proportional to `projected`, not to the chat,
 * which keeps it off the per-token cost this module is arranged around.
 */
function preSplitSkeletonTurnRows(input: {
  readonly projected: readonly ChatMessageModel[];
  readonly isLiveBacked: (model: ChatMessageModel) => boolean;
  readonly indexedOrdinal: (rowId: string) => number | undefined;
  readonly suppressedOrdinals: Set<number>;
}): ReadonlyMap<string, number> {
  const sliceRangeByTurnKey = splitTurnBounds(
    input.projected,
    (model) => model,
  );
  const held = new Map<string, number>();
  for (const [turnKey, range] of sliceRangeByTurnKey) {
    const unsplitOrdinal = input.indexedOrdinal(assistantRowId(turnKey));
    if (unsplitOrdinal === undefined) continue;
    const unit = input.projected.slice(range.first, range.last + 1);
    const slices = unit.filter(
      (model) => assistantRowTurnKey(model.id) === turnKey,
    );
    if (slices.some((slice) => input.indexedOrdinal(slice.id) !== undefined))
      continue;
    if (!slices.some(input.isLiveBacked)) continue;
    input.suppressedOrdinals.add(unsplitOrdinal);
    for (const model of unit) {
      held.set(model.id, unsplitOrdinal);
      const ordinal = input.indexedOrdinal(model.id);
      if (ordinal !== undefined) input.suppressedOrdinals.add(ordinal);
    }
  }
  return held;
}

/**
 * Seat a turn still held UNSPLIT whose slices the skeleton already names: the
 * reverse of {@link preSplitSkeletonTurnRows}, when the index hears of a steer
 * before the turn's records do. The one held body stands at the first slice,
 * and the later slices, whose text it still contains, draw nothing until the
 * split records arrive.
 */
function seatUnsplitTurns(input: {
  readonly rowCount: number;
  readonly rendered: readonly ChatMessageModel[];
  readonly skeletonOrdinals: ReadonlyMap<string, number>;
  readonly modelByOrdinal: Map<number, ChatMessageModel>;
  readonly placedRowIds: Set<string>;
  readonly suppressedOrdinals: Set<number>;
}): void {
  const { skeletonOrdinals, modelByOrdinal } = input;
  for (const model of input.rendered) {
    const turnKey = assistantRowTurnKey(model.id);
    if (
      turnKey === null ||
      model.id !== assistantRowId(turnKey) ||
      skeletonOrdinals.has(model.id) ||
      input.placedRowIds.has(model.id)
    )
      continue;
    const sliceOrdinal = (slice: number): number | undefined =>
      skeletonOrdinals.get(assistantSliceRowId(turnKey, slice, true));
    const first = sliceOrdinal(0);
    // A stale entry past `rowCount` draws nothing, so a row seated there would
    // leave the screen instead of falling to the tail.
    if (
      first === undefined ||
      first >= input.rowCount ||
      modelByOrdinal.has(first)
    )
      continue;
    modelByOrdinal.set(first, model);
    input.placedRowIds.add(model.id);
    let slice = 1;
    let ordinal = sliceOrdinal(slice);
    while (ordinal !== undefined) {
      input.suppressedOrdinals.add(ordinal);
      slice += 1;
      ordinal = sliceOrdinal(slice);
    }
  }
}

/**
 * The ordinal the index gives a row: the authoritative skeleton's, or, where it
 * has not described that ordinal yet, the carried one's.
 */
function indexedOrdinalLookup(
  window: TranscriptWindow,
): (rowId: string) => number | undefined {
  const skeletonOrdinals = skeletonOrdinalByRowId(window.skeleton);
  const carriedOrdinals = skeletonOrdinalByRowId(window.carriedSkeleton);
  return (rowId) => {
    const ordinal = skeletonOrdinals.get(rowId);
    if (ordinal !== undefined) return ordinal;
    const carried = carriedOrdinals.get(rowId);
    return carried !== undefined && window.skeleton[carried] === undefined
      ? carried
      : undefined;
  };
}

/**
 * Where the ordinals the live tail stands for begin, while a replacement index
 * streams.
 *
 * A replacement longer than the index it replaces counts the rows added since,
 * which the client holds live and draws without an ordinal. Until the index
 * names them, the ordinals past the old index ARE those rows, so a placeholder
 * there would draw a row that is already on screen a second time.
 */
function liveTailStart(input: {
  readonly window: TranscriptWindow;
  readonly projected: readonly ChatMessageModel[];
  readonly isLiveBacked: (model: ChatMessageModel) => boolean;
  readonly indexedOrdinal: (rowId: string) => number | undefined;
  readonly heldPreSplitRows: ReadonlyMap<string, number>;
}): number {
  const { window, heldPreSplitRows } = input;
  if (window.skeletonComplete || window.carriedSkeleton.length === 0)
    return window.rowCount;
  // A held unit already takes its turn's one unsplit ordinal.
  let unnamed = -new Set(heldPreSplitRows.values()).size;
  for (const model of input.projected) {
    if (input.indexedOrdinal(model.id) !== undefined) continue;
    if (heldPreSplitRows.has(model.id) || input.isLiveBacked(model))
      unnamed += 1;
  }
  let start = window.rowCount;
  while (
    unnamed > 0 &&
    start > window.carriedSkeleton.length &&
    window.skeleton[start - 1] === undefined
  ) {
    start -= 1;
    unnamed -= 1;
  }
  return start;
}

/**
 * Whether the window holds this user row's own record whole.
 *
 * A person's message steered into a running turn is a row of its own, and
 * every range serving another row of that turn carries its record too. That
 * retires the live copy (a span now references the record) without any span
 * drawing the message's row, so the row would fall back to a placeholder
 * until a range serves it. Its body is the record itself, not a guess from a
 * sibling's, so it seats like a live record.
 */
function holdsPersonRecord(
  window: TranscriptWindow,
  row: RowIdentity,
): boolean {
  return (
    row.role === "user" &&
    window.records.messages.get(row.id)?.record.role === "user"
  );
}

/** What the held-row rule reads of a row, rendered or only projected. */
type RowIdentity = Pick<ChatMessageModel, "id" | "role" | "createdAt">;

function matchesAvailableRow(
  window: TranscriptWindow,
  row: RowIdentity,
  ordinal: number,
): boolean {
  if (
    window.unavailableRowOrdinals.includes(ordinal) ||
    window.unavailableRowIds.includes(row.id)
  )
    return false;
  const entry =
    window.skeleton[ordinal]?.rowId === row.id
      ? window.skeleton[ordinal]
      : window.carriedSkeleton[ordinal];
  if (entry?.rowId === row.id)
    return entry.role === row.role && entry.createdAt === row.createdAt;
  const interrupted = window.interruptedSendOrdinals?.get(row.id);
  // A named inline tail proves its own identities without an index time.
  return (
    interrupted?.ordinal === ordinal &&
    (interrupted.createdAt === null || interrupted.createdAt === row.createdAt)
  );
}

/** A turn, and the assistant records its rows are drawn from. */
interface TurnRecords {
  readonly key: string;
  readonly messageIds: readonly string[];
}

function sliceTurn(model: ChatMessageModel): TurnRecords | null {
  if (model.segments.length === 0 || model.persistentMessageId === null)
    return null;
  const key = assistantRowTurnKey(model.id);
  if (key === null || model.id === assistantRowId(key) || model.turnId !== key)
    return null;
  return {
    key,
    messageIds: model.turnMessageIds ?? [model.persistentMessageId],
  };
}

/**
 * The turn of each steer, by the id its row takes when the steer has no
 * message record. That row is drawn from the steer block alone, and the block
 * is in one of the turn's assistant records.
 */
function steerBlockTurns(
  window: TranscriptWindow,
): ReadonlyMap<string, TurnRecords> {
  const messageIdsByTurn = new Map<string, string[]>();
  const turnByRowId = new Map<string, TurnRecords>();
  const addRecord = (record: OpenMessage): void => {
    if (record.role !== "assistant") return;
    const key = assistantTurnKey(record);
    const messageIds = messageIdsByTurn.get(key) ?? [];
    messageIds.push(record.messageId);
    messageIdsByTurn.set(key, messageIds);
    for (const block of record.blocks) {
      if (block.type === "steer")
        turnByRowId.set(queueSteerRowId(block.queueItemId), {
          key,
          messageIds,
        });
    }
  };
  for (const { record } of window.records.messages.values()) addRecord(record);
  window.liveMessages.forEach(addRecord);
  return turnByRowId;
}

/**
 * Whether the window holds all a row is drawn from, though no span draws it.
 *
 * A person's message is its own record. A range serving one assistant slice,
 * or the turn before a steer split it, carries the durable records for the
 * entire turn: the other slices, and the steers that have no message record.
 * A running turn still needs its own range for each visible row. Draw the held
 * copy during that wait, including while an update has demoted the serving
 * span. Neither span coverage nor edit authority changes.
 */
function heldTurnRule(window: TranscriptWindow) {
  const served = new Map<string, boolean>();
  const servesTurn = (
    span: TranscriptWindow["spans"][number],
    turn: TurnRecords,
  ): boolean => {
    if (!span.rowIds.some((id) => assistantRowTurnKey(id) === turn.key))
      return false;
    const records = new Set(span.messageIds);
    return turn.messageIds.every((id) => {
      const record = window.records.messages.get(id)?.record;
      return (
        records.has(id) &&
        !isTransientLiveAssistantMessageId(id) &&
        record?.role === "assistant" &&
        assistantTurnKey(record) === turn.key
      );
    });
  };
  return (
    row: RowIdentity,
    ordinal: number,
    turnOf: () => TurnRecords | null,
  ): boolean => {
    if (holdsPersonRecord(window, row)) return true;
    if (!matchesAvailableRow(window, row, ordinal)) return false;
    const turn = turnOf();
    if (turn === null) return false;
    const known = served.get(turn.key);
    if (known !== undefined) return known;
    const held =
      window.spans.some((span) => servesTurn(span, turn)) ||
      window.staleSpans.some((span) => servesTurn(span, turn));
    served.set(turn.key, held);
    return held;
  };
}

/** {@link heldTurnRule}, asked of a rendered row. */
function heldRowLookup(window: TranscriptWindow) {
  const holds = heldTurnRule(window);
  let steerTurns: ReadonlyMap<string, TurnRecords> | null = null;
  const turnOf = (model: ChatMessageModel): TurnRecords | null => {
    if (model.role === "assistant") return sliceTurn(model);
    if (model.persistentMessageId !== null) return null;
    steerTurns ??= steerBlockTurns(window);
    return steerTurns.get(model.id) ?? null;
  };
  return (model: ChatMessageModel, ordinal: number): boolean =>
    holds(model, ordinal, () => turnOf(model));
}

/** A row the held records project to, before anything is rendered. */
interface ProjectedHeldRow extends RowIdentity {
  /** The record its rendered row would name as `persistentMessageId`. */
  readonly recordId: string | null;
  readonly turn: TurnRecords | null;
}

/**
 * Whether one of a slice's own blocks is sure to draw. Without one the renderer
 * may hide the slice, and the list then keeps its placeholder.
 */
function drawsOwnBlock(
  window: TranscriptWindow,
  slice: Extract<TranscriptRowSource, { kind: "assistant-slice" }>,
): boolean {
  const own = new Set(slice.blockIds);
  return slice.messageIds.some((id) => {
    const record =
      window.records.messages.get(id)?.record ??
      window.liveMessages.find(({ messageId }) => messageId === id);
    if (record?.role !== "assistant") return false;
    return record.blocks.some((block) => {
      const segment = own.has(block.blockId) ? segmentInOwnRow(block) : null;
      return segment !== null && !shouldSuppressSegment(segment, true);
    });
  });
}

/** Null for a row that only its own span, or the rendered row, can answer for. */
function projectedHeldRow(
  window: TranscriptWindow,
  { rowId: id, createdAt, source }: TranscriptRowDescriptor,
): ProjectedHeldRow | null {
  if (source.kind === "user")
    return { id, createdAt, role: "user", recordId: id, turn: null };
  if (source.kind === "steer") {
    const { turnKey: key, messageIds, steeredMessageId: recordId } = source;
    const turn = recordId === null ? { key, messageIds } : null;
    return { id, createdAt, role: "user", recordId, turn };
  }
  if (source.kind !== "assistant-slice" || !drawsOwnBlock(window, source))
    return null;
  const { turnKey: key, messageIds, split } = source;
  return {
    id,
    createdAt,
    role: "assistant",
    recordId: messageIds.at(-1) ?? null,
    turn: split ? { key, messageIds } : null,
  };
}

/**
 * Whether the list draws the row at this ordinal from records it holds, though
 * no span serves the row: what {@link seatLiveRecords} seats, asked before the
 * view is rendered. It reads the index alone, so an ordinal the index does not
 * name is not held, and says no wherever only a rendered row could tell. The
 * list seats no such row while its index is void.
 *
 * The first question projects the held records, in {@link projectedRowsFor}'s
 * cache.
 */
export function heldOrdinalLookup(
  window: TranscriptWindow,
): (ordinal: number) => boolean {
  if (window.invalidated) return () => false;
  const holds = heldTurnRule(window);
  let projected: ReadonlyMap<string, TranscriptRowDescriptor> | null = null;
  let live: ReadonlySet<string> | null = null;
  return (ordinal) => {
    const rowId = window.skeleton[ordinal]?.rowId;
    if (rowId === undefined) return false;
    projected ??= new Map(
      projectedRowsFor(window).map((row) => [row.rowId, row]),
    );
    const descriptor = projected.get(rowId);
    if (descriptor === undefined) return false;
    const row = projectedHeldRow(window, descriptor);
    if (row === null) return false;
    live ??= liveRecordRowIds(window);
    return (
      (row.recordId !== null && live.has(row.recordId)) ||
      holds(row, ordinal, () => row.turn)
    );
  };
}

/**
 * Seat the live records the index has started naming, in place.
 *
 * Extracted rather than inlined only because the merge below is already at the
 * lint's complexity ceiling; the reasoning for it lives at the call site.
 *
 * Consumes {@link liveBackingLookup}'s FULL channel set, not an id subset.
 * The two-channel version of this pass (row ids + persistent ids) left a
 * skeleton-named setup card, steer split, or active working / Pending model behind
 * its placeholder: not seated here, and not appended at the tail either,
 * because {@link appendUnplacedRenderedRows} skips every model the skeleton
 * names. Whether a model is live-backed is ONE question with one answer set;
 * which ordinal it seats at stays this pass's own judgement (the skeleton
 * gate below).
 *
 * Writes into `modelByOrdinal` and `placedRowIds` - the same two structures the
 * span pass fills - so everything downstream reads one answer per ordinal
 * regardless of which pass produced it.
 */
function seatLiveRecords(input: {
  readonly window: TranscriptWindow;
  readonly rendered: readonly ChatMessageModel[];
  readonly isLiveBacked: (model: ChatMessageModel) => boolean;
  readonly skeletonOrdinals: ReadonlyMap<string, number>;
  readonly modelByOrdinal: Map<number, ChatMessageModel>;
  readonly placedRowIds: Set<string>;
  readonly suppressedOrdinals: ReadonlySet<number>;
  readonly heldPreSplitRows: ReadonlyMap<string, number>;
}): void {
  const holdsRow = heldRowLookup(input.window);
  for (const model of input.rendered) {
    if (input.placedRowIds.has(model.id)) continue;
    if (input.heldPreSplitRows.has(model.id)) continue;
    const ordinal = input.skeletonOrdinals.get(model.id);
    if (ordinal === undefined || ordinal >= input.window.rowCount) continue;
    if (
      input.modelByOrdinal.has(ordinal) ||
      input.suppressedOrdinals.has(ordinal)
    ) {
      continue;
    }
    if (!input.isLiveBacked(model) && !holdsRow(model, ordinal)) continue;
    input.modelByOrdinal.set(ordinal, model);
    input.placedRowIds.add(model.id);
  }
}

/**
 * The invalidated-window merge, extracted for the complexity ceiling.
 *
 * The index identities are void, but the frame that voided them still
 * authoritatively announced how many rows exist in the replacement space.
 * Keep the virtualized list mounted with a placeholder per ordinal so a known
 * nonempty chat can never flash the brand-new-chat empty state or lose
 * LegendList's measurements/scroll position during the resnapshot. Only
 * genuinely unplaced rendered records remain after the ordinal space. Draw
 * both tiers of retained spans in place until the replacement index lands.
 *
 * The void does not rekey a row the client can still name. A placeholder
 * takes the replacement skeleton's id where a chunk has already arrived, and
 * otherwise the CARRIED skeleton's - the voided index's entry at its old
 * ordinal ({@link placeholderRowsFor}) - so every row keeps the key LegendList
 * measured it under. Only an ordinal neither describes is keyed by position.
 */
function invalidatedTranscriptListRows(
  window: TranscriptWindow,
  rendered: readonly ChatMessageModel[],
  projected: readonly ChatMessageModel[],
  splitLongTurns: boolean,
): readonly TranscriptListRow[] {
  const isLiveBacked = liveBackingLookup(window, rendered);
  const indexedOrdinal = indexedOrdinalLookup(window);
  const splitOrdinals = new Set<number>();
  const heldPreSplitRows = preSplitSkeletonTurnRows({
    projected,
    isLiveBacked,
    indexedOrdinal,
    suppressedOrdinals: splitOrdinals,
  });
  // The rows a retained span DRAWS, not what its records could back. A row
  // that already has a place must not also be appended at the tail;
  // a record merely riding in `span.messages` to render a sibling row is not
  // drawn at all, and suppressing on it would delete a live steer projection.
  const retainedSpanRowIds = spanRowIds(window.spans);
  const staleByOrdinal = new Map<number, ChatMessageModel>();
  const staleSeatedRowIds = new Set<string>();
  seatUnsplitTurns({
    rowCount: window.rowCount,
    rendered,
    skeletonOrdinals: skeletonOrdinalByRowId(window.skeleton),
    modelByOrdinal: staleByOrdinal,
    placedRowIds: staleSeatedRowIds,
    suppressedOrdinals: splitOrdinals,
  });
  seatStaleRows({
    isLiveBacked,
    window,
    rendered,
    modelsById: new Map(rendered.map((model) => [model.id, model])),
    skeletonOrdinals: skeletonOrdinalByRowId(window.skeleton),
    modelByOrdinal: staleByOrdinal,
    placedRowIds: staleSeatedRowIds,
    // Collected and DISCARDED, deliberately. Suppression means "draw nothing
    // at this ordinal", which the ordinal space below cannot honour: its rows
    // are identity-free spacers whose whole job is to keep the list as long
    // as the settled list (every ordinal but a known person's reaction, which
    // neither list draws) so LegendList keeps its measurements and the chat
    // cannot flash the empty state. Dropping one would shorten the list to buy
    // the absence of a row the reader cannot tell from its neighbours anyway.
    // The ordinals a split turn left are the exception: its unit draws there.
    suppressedOrdinals: new Set(splitOrdinals),
    excludedRowIds: heldPreSplitRows,
  });
  const isDisplacedSend = displacedSendLookup(window);
  const displaced: ChatMessageModel[] = [];
  const live: ChatMessageModel[] = [];
  const heldByOrdinal = new Map<number, ChatMessageModel[]>();
  const tailRowIds = new Set<string>();
  for (const model of rendered) {
    const heldOrdinal = heldPreSplitRows.get(model.id);
    if (heldOrdinal !== undefined) {
      holdAtOrdinal(heldByOrdinal, heldOrdinal, model);
      tailRowIds.add(model.id);
      continue;
    }
    if (staleSeatedRowIds.has(model.id) || retainedSpanRowIds.has(model.id))
      continue;
    if (isDisplacedSend(model)) displaced.push(model);
    else if (isLiveBacked(model)) live.push(model);
    else continue;
    tailRowIds.add(model.id);
  }
  const placeholderAt = placeholderRowsFor(
    window,
    (rowId) => staleSeatedRowIds.has(rowId) || tailRowIds.has(rowId),
  );
  const greetingEndRowId = courierGreetingEndRowId(window);
  const tailStart = liveTailStart({
    window,
    projected,
    isLiveBacked,
    indexedOrdinal,
    heldPreSplitRows,
  });
  const rows: TranscriptListRow[] = [];
  for (let ordinal = 0; ordinal < window.rowCount; ordinal += 1) {
    const model = staleByOrdinal.get(ordinal);
    if (model !== undefined) {
      rows.push({
        kind: "hydrated",
        key: model.id,
        ordinal,
        model,
        part: null,
      });
      continue;
    }
    // A row the skeleton names as a person's reaction is a mark, never a row,
    // here as in the settled list: the refresh keeps the settled list's
    // length rather than adding a spacer, and a target, the settled list
    // never draws.
    if (omitsReactionPlaceholder(window, ordinal, greetingEndRowId)) continue;
    if (splitOrdinals.has(ordinal) || ordinal >= tailStart) continue;
    rows.push(placeholderAt(ordinal));
  }
  appendUnplacedRenderedRows(
    window,
    { heldByOrdinal, displaced, unplaced: live, rowIds: tailRowIds },
    rows,
    rendered,
  );
  return expandAssistantTurnParts(splitLongTurns, rows);
}

/**
 * Merge what the renderer produced with what the window says exists.
 *
 * @param window The transcript window, or `null` on the legacy line - where
 * every row is hydrated by construction and this is the identity mapping.
 * @param rendered `useRenderedMessages` output: hydrated bodies plus the live
 * and pending rows, in display order.
 */
export function transcriptListRows(input: {
  readonly gaps?: PublishedGaps | null;
  readonly window: TranscriptWindow | null;
  readonly rendered: readonly ChatMessageModel[];
  /**
   * Every row the held records project to, for a view that hides some of them
   * from `rendered`: a hidden row still says which ordinals are accounted for.
   */
  readonly projected?: readonly ChatMessageModel[] | undefined;
  /**
   * Whether a long assistant turn may be drawn as several list items
   * ({@link expandAssistantTurnParts}). `false` for a bot's channel or thread:
   * it draws one framed, sender-lined message per row, which a part cannot be
   * half of - and it draws only text blocks, so the mounted DOM parts exist to
   * bound is not there to begin with.
   */
  readonly splitLongTurns: boolean;
  /**
   * An old chat's cut once the person has written again, and whether the
   * reader has opened the fold; `null` for every other chat, and for an old
   * chat with nothing new yet.
   */
  readonly oldHistory: OldHistoryFold | null;
}): readonly TranscriptListRow[] {
  const { window, rendered, splitLongTurns, oldHistory } = input;
  const gaps = input.gaps ?? publishedRowGaps(window, null);
  const rows = gaps
    ? publishedTranscriptRows(gaps, rendered, splitLongTurns)
    : unfoldedTranscriptListRows(
        window,
        rendered,
        input.projected ?? rendered,
        splitLongTurns,
      );
  return foldOldHistory(rows, oldHistory, window);
}

/** {@link transcriptListRows}' `oldHistory`. */
export interface OldHistoryFold {
  readonly cut: OldHistoryCut & { readonly kind: "fold" };
  readonly open: boolean;
}

/**
 * The fold, laid over the finished list: one item where the old part starts,
 * followed by the old rows only while it is open. A placeholder is placed by
 * its ordinal, every other row by its own time, which puts the old turn's
 * live rows inside the fold too.
 */
function foldOldHistory(
  rows: readonly TranscriptListRow[],
  oldHistory: OldHistoryFold | null,
  window: TranscriptWindow | null,
): readonly TranscriptListRow[] {
  if (oldHistory === null) return rows;
  const { cut, open } = oldHistory;
  let ordinalEnd = 0;
  if (window !== null) {
    const placedCreatedAt = new Map<number, number>();
    for (const row of rows) {
      if (row.kind === "hydrated" && row.ordinal !== null) {
        placedCreatedAt.set(row.ordinal, row.model.createdAt);
      }
    }
    ordinalEnd = oldHistoryOrdinalEnd({
      cut,
      window,
      createdAtOf: (ordinal) =>
        placedCreatedAt.get(ordinal) ??
        window.skeleton[ordinal]?.createdAt ??
        null,
    });
  }
  const inFold = (row: TranscriptListRow): boolean => {
    if (row.kind === "placeholder") return row.ordinal < ordinalEnd;
    if (row.kind === "fold") return false;
    return isOldHistoryRow(cut, row.model);
  };
  const folded = rows.filter(inFold);
  if (folded.length === 0) return rows;
  const fold: TranscriptListRow = {
    kind: "fold",
    key: OLD_HISTORY_FOLD_KEY,
    ordinal: null,
    open,
    ordinalEnd,
    messageCount: foldMessageCount(folded),
  };
  return [fold, ...(open ? rows : rows.filter((row) => !inFold(row)))];
}

/**
 * The messages a fold holds, as the reader would count them opening it: each
 * message of the person's or another agent's (a steer among them), and each
 * reply turn of the agent's once, however many rows it is drawn as. A turn is
 * known by its row id ({@link assistantRowTurnKey}), which a placeholder and
 * the row that hydrates it share, so the count does not move as rows load. A
 * reaction, a setup card or fork link (`system`) and an agent row that is no
 * turn, such as a send that failed before it was accepted, are not messages.
 * `null` while a row in it is described by nothing yet.
 */
function foldMessageCount(folded: readonly TranscriptListRow[]): number | null {
  const turns = new Set<string>();
  let messages = 0;
  for (const row of folded) {
    if (row.kind === "fold") continue;
    const described = row.kind === "placeholder" ? row.entry : row.model;
    if (described === null) return null;
    if (described.role === "assistant") {
      const turn = foldedTurnKey(described);
      if (turn !== null) turns.add(turn);
    } else if (described.role === "user" && !isPersonReactionRow(row)) {
      messages += 1;
    }
  }
  return messages + turns.size;
}

const foldedTurnKeys = new WeakMap<
  RowSkeletonEntry | ChatMessageModel,
  string | null
>();

/** Held by row: the count runs over the whole old part on every delta. */
function foldedTurnKey(
  row: RowSkeletonEntry | ChatMessageModel,
): string | null {
  const held = foldedTurnKeys.get(row);
  if (held !== undefined) return held;
  const turn = assistantRowTurnKey("rowId" in row ? row.rowId : row.id);
  foldedTurnKeys.set(row, turn);
  return turn;
}

// A tile remembers only the IDs which already take space: its opening
// history, published rows (even if evicted later), and explicit denials.
// Keep the last complete index unchanged while its replacement arrives.
// Two IDs can temporarily share an ordinal when a chunk splits a swap.
export interface PublishedGaps {
  readonly rowCount: number;
  readonly scope: object | undefined;
  readonly seats: NonNullable<TranscriptWindow["turnLayout"]>["rows"];
  readonly skeleton: TranscriptWindow["skeleton"];
  readonly unavailableRowOrdinals: TranscriptWindow["unavailableRowOrdinals"];
  readonly unavailableRowIds: TranscriptWindow["unavailableRowIds"];
  readonly before: ReadonlyMap<string | null, readonly Placeholder[]>;
  readonly waiting: ReadonlySet<number>;
  readonly history: ReadonlyMap<string, number>;
  /** A null entry suppresses a retired slice still in the carried index. */
  readonly working: ReadonlyMap<string, number | null> | null;
  readonly stream: TranscriptWindow["screenStream"];
  readonly epoch: number;
  readonly openingCount: number;
}

function sameIndexStream(
  last: PublishedGaps,
  window: TranscriptWindow,
): boolean {
  return last.stream === window.screenStream && last.epoch === window.epoch;
}

// On a body-only change the published seats are shared. Reuse all gaps
// without traversing the index or comparing the content of any row.
function sameGapInputs(last: PublishedGaps, window: TranscriptWindow): boolean {
  return (
    sameIndexStream(last, window) &&
    (last.working === null) === window.skeletonComplete &&
    last.rowCount === window.rowCount &&
    last.seats === window.turnLayout?.rows &&
    last.skeleton === window.skeleton &&
    last.unavailableRowOrdinals === window.unavailableRowOrdinals &&
    last.unavailableRowIds === window.unavailableRowIds
  );
}

// A new publication can retire an old slice before the replacement
// index reaches it. Only eviction restores its placeholder.
function retiredSlices(
  window: TranscriptWindow,
  previous: PublishedGaps | null,
  owners: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const retired = new Set<string>();
  for (const { rowId, turnId } of previous?.seats ?? []) {
    if (!owners.has(rowId) && window.turns?.published.has(turnId)) {
      retired.add(rowId);
    }
  }
  return retired;
}

function indexHistory(
  window: TranscriptWindow,
  previous: PublishedGaps | null,
  owners: ReadonlyMap<string, string>,
) {
  const retired = retiredSlices(window, previous, owners);
  const history = previous?.history ?? new Map<string, number>();
  const working =
    previous && sameIndexStream(previous, window) ? previous.working : null;
  // Record only additions and moves during this rebuild. The last chunk
  // records every known row and becomes the next complete history.
  const completed = window.skeletonComplete ? new Map<string, number>() : null;
  const changes = window.skeletonComplete
    ? null
    : new Map<string, number | null>();
  function remember(id: string, ordinal: number): void {
    if (completed) completed.set(id, ordinal);
    else if (history.get(id) !== ordinal) changes?.set(id, ordinal);
  }
  return {
    history: completed ?? history,
    working: changes,
    remember,
    known(id: string) {
      return working?.has(id) || history.has(id);
    },
    // The stream can restart before the last chunk. Only a row still
    // drawn can bring its position from that interrupted rebuild.
    drawnPosition(id: string) {
      if (
        previous?.working &&
        (working || publishedRowOwners(previous.seats).has(id))
      )
        return previous.working.get(id) ?? history.get(id);
      return history.get(id);
    },
    retired(id: string) {
      if (!retired.has(id) && working?.get(id) !== null) return false;
      changes?.set(id, null);
      return true;
    },
  };
}

export function publishedRowGaps(
  window: TranscriptWindow | null,
  last: PublishedGaps | null,
): PublishedGaps | null {
  if (!window?.turnLayout) return null;
  const { rows: seats } = window.turnLayout;
  const {
    screenScope: scope,
    skeleton,
    unavailableRowOrdinals,
    unavailableRowIds,
  } = window;
  const previous = last?.scope === scope ? last : null;
  if (previous && sameGapInputs(previous, window)) return previous;

  const owners = publishedRowOwners(seats);
  const placeholderAt = placeholderRowsFor(window, (id) => owners.has(id));
  const greetingEnd = courierGreetingEndRowId(window);
  const before = new Map<string | null, Placeholder[]>();
  const openingCount = previous?.openingCount ?? window.rowCount;
  const index = indexHistory(window, previous, owners);
  const waiting = new Set<number>();
  let next = 0;
  const fill = (id: string | null, end: number) => {
    const run: Placeholder[] = [];
    for (; next < end && next < window.rowCount; next++) {
      const indexed = skeleton[next] ?? window.carriedSkeleton[next];
      if (indexed && owners.has(indexed.rowId)) continue;
      if (omitsReactionPlaceholder(window, next, greetingEnd)) continue;
      const gap = placeholderAt(next);
      if (index.retired(gap.key)) continue;
      if (next >= openingCount && !index.known(gap.key) && !gap.unavailable) {
        waiting.add(next);
        continue;
      }
      index.remember(gap.key, next);
      run.push(gap);
    }
    if (run.length) before.set(id, run);
  };
  for (const { rowId, ordinal } of seats) {
    // Unconfirmed rows preserve history in front of them without
    // consuming an ordinal of the new index.
    const position = ordinal ?? index.drawnPosition(rowId);
    if (position !== undefined) {
      fill(rowId, position);
      index.remember(rowId, position);
    }
    if (ordinal !== null) next = Math.max(next, ordinal + 1);
  }
  fill(null, window.rowCount);
  return {
    scope,
    rowCount: window.rowCount,
    seats,
    skeleton,
    unavailableRowOrdinals,
    unavailableRowIds,
    before,
    waiting,
    history: index.history,
    working: index.working,
    stream: window.screenStream,
    epoch: window.epoch,
    openingCount: window.skeletonComplete ? 0 : openingCount,
  };
}

// A waiting run has no list items to report visibility. Request it with
// its visible neighbour so a missing body can still be read or refused.
export function includeWaitingRows(
  range: OrdinalRange | null,
  gaps: PublishedGaps | null,
): OrdinalRange | null {
  if (!range || !gaps?.waiting.size) return range;
  const { waiting } = gaps;
  function extend({ fromOrdinal, toOrdinal }: OrdinalRange) {
    while (waiting.has(fromOrdinal - 1)) fromOrdinal--;
    while (waiting.has(toOrdinal)) toOrdinal++;
    return { fromOrdinal, toOrdinal };
  }
  if (!range.runs) {
    // The ordinary tail has its own read. Including it in the viewport
    // can swallow a separate read for the last already visible turn.
    const expanded = extend(range);
    if (expanded.toOrdinal === gaps.rowCount)
      expanded.toOrdinal = range.toOrdinal;
    return expanded;
  }
  const runs: OrdinalRange[] = [];
  for (const run of range.runs) {
    const next = extend(run);
    const last = runs.at(-1);
    if (last && next.fromOrdinal <= last.toOrdinal)
      runs[runs.length - 1] = {
        fromOrdinal: last.fromOrdinal,
        toOrdinal: next.toOrdinal,
      };
    else runs.push(next);
  }
  return { ...extend(range), runs };
}

// The published manifest already names every slice of the turn and every
// steer. Only holes need the index. In particular a replacement index cannot
// move a frozen row to the tail or turn it into two placeholders.
function publishedTranscriptRows(
  gaps: PublishedGaps,
  rendered: readonly ChatMessageModel[],
  splitLongTurns: boolean,
): readonly TranscriptListRow[] {
  const models = new Map(rendered.map((model) => [model.id, model]));
  const { seats } = gaps;
  const names = publishedRowOwners(seats);
  const rows: TranscriptListRow[] = [];
  const append = (model: ChatMessageModel, ordinal: number | null) => {
    rows.push({ kind: "hydrated", key: model.id, model, ordinal, part: null });
  };
  const dependents = new Map<string, ChatMessageModel[]>();
  const pending: ChatMessageModel[] = [];
  for (const model of rendered) {
    if (names.has(model.id)) continue;
    const owner = rowBeforeRowBetweenTurns(model.id);
    if (owner !== null && names.has(owner)) {
      const following = dependents.get(owner) ?? [];
      following.push(model);
      dependents.set(owner, following);
    } else if (isUnstoredLocalSend(model) || model.persistentMessageId === null)
      pending.push(model);
  }
  function fillBefore(id: string | null) {
    const run = gaps.before.get(id);
    if (run) for (const gap of run) rows.push(gap);
  }
  for (const { rowId, ordinal, hidden } of seats) {
    fillBefore(rowId);
    if (hidden) continue;
    const model = models.get(rowId);
    if (model) append(model, ordinal);
    for (const extra of dependents.get(rowId) ?? []) append(extra, null);
  }
  fillBefore(null);
  for (const model of pending) append(model, null);
  return expandAssistantTurnParts(splitLongTurns, rows);
}

/** Whether a described row is a person's reaction, drawn or only described. */
function isPersonReactionRow(
  row: Exclude<TranscriptListRow, { readonly kind: "fold" }>,
): boolean {
  return row.kind === "placeholder"
    ? row.entry !== null && isPersonReactionEntry(row.entry)
    : personReactionOfRow(row.model) !== null;
}

function unfoldedTranscriptListRows(
  window: TranscriptWindow | null,
  rendered: readonly ChatMessageModel[],
  projected: readonly ChatMessageModel[],
  splitLongTurns: boolean,
): readonly TranscriptListRow[] {
  // The legacy line has no ordinal space at all.
  if (window === null) {
    return expandAssistantTurnParts(
      splitLongTurns,
      rendered.map((model) => ({
        kind: "hydrated",
        key: model.id,
        ordinal: null,
        model,
        part: null,
      })),
    );
  }

  if (window.invalidated) {
    return invalidatedTranscriptListRows(
      window,
      rendered,
      projected,
      splitLongTurns,
    );
  }

  const modelsById = new Map(rendered.map((model) => [model.id, model]));
  const modelByOrdinal = new Map<number, ChatMessageModel>();
  const suppressedOrdinals = new Set<number>();
  const placedRowIds = new Set<string>();
  const skeletonOrdinals = skeletonOrdinalByRowId(window.skeleton);
  const isLiveBacked = liveBackingLookup(window, rendered);
  // Decided BEFORE any seating, because it is a statement about which ordinals
  // are stale rather than about any one row - and because the span pass below
  // would otherwise place a held row first. A span that carries the steered
  // user row at its pre-split ordinal was served under the SAME pre-split
  // index the skeleton is stale against, so it is not newer evidence than the
  // live record that carries the marker.
  const indexedOrdinal = indexedOrdinalLookup(window);
  const heldPreSplitRows = preSplitSkeletonTurnRows({
    projected,
    isLiveBacked,
    indexedOrdinal,
    suppressedOrdinals,
  });
  // A notice folded into another row has no row of its own, whether or not a
  // span has served it yet and whether or not this view draws the other.
  for (const model of projected) {
    for (const notice of model.traycerNotices ?? []) {
      const ordinal = skeletonOrdinals.get(notice.id);
      if (notice.id !== model.id && ordinal !== undefined) {
        suppressedOrdinals.add(ordinal);
      }
    }
  }
  for (const span of window.spans) {
    span.rowIds.forEach((rowId, offset) => {
      const ordinal = span.fromOrdinal + offset;
      // A span reaching past `rowCount` would be a host/client disagreement
      // about length. Dropping the row here rather than emitting it beyond the
      // list keeps the list exactly `rowCount` long; the identity echo is what
      // reports the disagreement.
      if (ordinal >= window.rowCount) return;
      if (heldPreSplitRows.has(rowId)) {
        // The unit replaces these individual stale ordinals at the unsplit
        // turn's position. Suppress rather than place: seating one member here
        // would draw the interjection apart from its own turn, and
        // `placedRowIds` would then keep it out of the recovered unit - the
        // exact split the hold exists to prevent, reached through the span tier
        // instead of the skeleton.
        suppressedOrdinals.add(ordinal);
        return;
      }
      const model =
        modelsById.get(rowId) ??
        remappedActiveModelForSpanRow({
          window,
          span,
          rowId,
          allowedOrdinal: ordinal,
          rendered,
          placedRowIds,
          excludedRowIds: heldPreSplitRows,
          skeletonOrdinals,
        });
      if (model === undefined) {
        // An absent setup model can be waiting on ownership of its events.
        // Keep the ordinal visible so the rendered suffix cannot skip it.
        if (!rowId.startsWith("setup-card:")) suppressedOrdinals.add(ordinal);
        return;
      }
      modelByOrdinal.set(ordinal, model);
      placedRowIds.add(model.id);
    });
  }

  seatUnsplitTurns({
    rowCount: window.rowCount,
    rendered,
    skeletonOrdinals,
    modelByOrdinal,
    placedRowIds,
    suppressedOrdinals,
  });

  // A live record the index has just started naming, seated at the ordinal it
  // names rather than dropped.
  //
  // `placedRowIds` comes only from the SPANS, so between the `indexChanged`
  // that first names a live record's row id and the range response that
  // delivers its authoritative body there is a gap where the row is neither
  // placed (no span covers it) nor unplaced (the skeleton names it) - and the
  // trailing loop below, which drops every skeleton-named model, would drop the
  // one copy of the body this client has. What the user sees is a message they
  // just sent turning into a skeleton placeholder until the range lands.
  //
  // Live rows, held user records, and the slices and steers of a served turn
  // can draw before their own range lands. A projected row alone is
  // insufficient: it may be transient, incomplete or from another index.
  //
  // Written into `modelByOrdinal` rather than checked inside the `rowCount`
  // loop: that loop already runs per token over the whole chat, and this keeps
  // the addition proportional to the live records instead.
  //
  // A span always wins - it IS the authoritative copy - so an ordinal a span
  // already answered for is left alone, whether it placed a model or the
  // renderer withheld one.
  seatLiveRecords({
    window,
    rendered,
    isLiveBacked,
    skeletonOrdinals,
    modelByOrdinal,
    placedRowIds,
    suppressedOrdinals,
    heldPreSplitRows,
  });

  // Carried stale bodies fill whatever the fresh spans and live records did
  // not - by replacement-skeleton name, or into an entry-less hole at their
  // old ordinal. After the span and live passes so a fresh body always wins.
  if (window.staleSpans.length > 0 || window.carriedSkeleton.length > 0) {
    seatStaleRows({
      isLiveBacked,
      window,
      rendered,
      modelsById,
      skeletonOrdinals,
      modelByOrdinal,
      placedRowIds,
      suppressedOrdinals,
      excludedRowIds: heldPreSplitRows,
    });
  }

  // Decided before the ordinal loop, which reads it: a carried placeholder
  // yields its key to a row this render draws after the ordinals.
  const tail = unplacedRenderedRows({
    window,
    rendered,
    isLiveBacked,
    placedRowIds,
    skeletonOrdinals,
    heldPreSplitRows,
  });
  // Row objects are reused across deltas: see `placeholderRowsByScope`.
  const placeholderAt = placeholderRowsFor(
    window,
    (rowId) => placedRowIds.has(rowId) || tail.rowIds.has(rowId),
  );

  const tailStart = liveTailStart({
    window,
    projected,
    isLiveBacked,
    indexedOrdinal,
    heldPreSplitRows,
  });
  const rows: TranscriptListRow[] = [];
  const greetingEndRowId = courierGreetingEndRowId(window);
  for (let ordinal = 0; ordinal < window.rowCount; ordinal += 1) {
    const model = modelByOrdinal.get(ordinal);
    if (model !== undefined) {
      rows.push({
        kind: "hydrated",
        key: model.id,
        ordinal,
        model,
        part: null,
      });
      continue;
    }
    // Before the placeholder is chosen, so a held split-turn unit wins over
    // anything the carry still describes at its stale ordinals.
    if (suppressedOrdinals.has(ordinal)) continue;
    // A person's reaction is a mark under a bot's bubble, never a row: held,
    // the view withholds it after its projection; cold, its entry says so.
    if (omitsReactionPlaceholder(window, ordinal, greetingEndRowId)) continue;
    if (ordinal >= tailStart) continue;
    rows.push(placeholderAt(ordinal));
  }
  appendUnplacedRenderedRows(window, tail, rows, rendered);
  return expandAssistantTurnParts(splitLongTurns, rows);
}

/**
 * Whether the skeleton names a person's reaction at `ordinal`: the authoritative
 * entry, or the carried one standing in for it until it arrives.
 */
function skeletonEntryIsPersonReaction(
  window: TranscriptWindow,
  ordinal: number,
): boolean {
  const entry = window.skeleton[ordinal] ?? window.carriedSkeleton[ordinal];
  return entry !== undefined && isPersonReactionEntry(entry);
}

/**
 * Whether the list leaves out the placeholder at `ordinal`: a person's
 * reaction, never drawn - unless it is the row that ends a new bot's greeting
 * turn (`greetingEndRowId`), which must load for the bots view's projection to
 * read that boundary, and leaves the list only once loaded.
 */
export function omitsReactionPlaceholder(
  window: TranscriptWindow,
  ordinal: number,
  greetingEndRowId: string | null,
): boolean {
  if (!skeletonEntryIsPersonReaction(window, ordinal)) return false;
  const entry = window.skeleton[ordinal] ?? window.carriedSkeleton[ordinal];
  return entry?.rowId !== greetingEndRowId;
}

function holdAtOrdinal(
  heldByOrdinal: Map<number, ChatMessageModel[]>,
  ordinal: number,
  model: ChatMessageModel,
): void {
  const unit = heldByOrdinal.get(ordinal);
  if (unit === undefined) heldByOrdinal.set(ordinal, [model]);
  else unit.push(model);
}

/** What {@link unplacedRenderedRows} decided, for the merge after the loop. */
interface UnplacedRenderedRows {
  /** Held pre-split units by the unsplit turn's former ordinal. */
  readonly heldByOrdinal: ReadonlyMap<number, readonly ChatMessageModel[]>;
  /** Sends carried across a replacement without an available seat. */
  readonly displaced: readonly ChatMessageModel[];
  /** The live tail, in rendered order. */
  readonly unplaced: readonly ChatMessageModel[];
  /** Every row id either of the above draws. */
  readonly rowIds: ReadonlySet<string>;
}

/**
 * Append the rendered models that own no ordinal - the live tail.
 *
 * A row the SKELETON names owns an ordinal, so it is not an unplaced record
 * however it came to be rendered. Two ways to reach the skeleton check while
 * still naming one: the model is a PROJECTION the renderer inferred from a
 * sibling row's records rather than a record this client holds (the
 * steer-split turn), or a span already answered for its ordinal. Either way
 * the ordinal is accounted for, and appending a second, ordinal-less copy
 * would draw the row twice.
 *
 * A row the renderer marks as in progress (`Pending`, `Streaming`, or a
 * persisted active-turn assistant row carrying a non-null `runState`) is
 * neither: it is the send or turn in progress, built from the client's own live
 * copy rather than inferred from a sibling, and it is drawn in every state. Such a row is always
 * live-backed, so where the skeleton names a free ordinal below `rowCount`
 * {@link seatLiveRecords} has already seated it there. Reaching this point
 * therefore means its named ordinal draws nothing of its own: it is past
 * `rowCount`, another row holds it, or it is suppressed. The tail is then its
 * one copy; skipping it removes the working row from the list until a range
 * serves it.
 *
 * A model only a STALE span backs is pre-rebase history whose place in the
 * new space is not yet known - appending it to the tail would publish it at a
 * position it never had. It stays behind its placeholder unless it is also
 * LIVE-backed ({@link liveBackingLookup}), in which case it is the newest
 * thing the client holds and belongs at the tail exactly as any live record
 * does. "Also backed by stale" is extremely ordinary for an active row: the
 * turn that is streaming right now is the turn a rebase most recently
 * demoted, so the narrow reading of that test is how an active row disappears.
 *
 * A row {@link preSplitSkeletonTurnRows} held as part of a pre-split unit is
 * inserted at the unsplit turn's former ordinal even though the skeleton names
 * it: the individual ordinal it names is stale and was suppressed for exactly
 * that reason. Generic live-tail rows still follow the recovered unit.
 *
 * Decided apart from the merge ({@link appendUnplacedRenderedRows}) because
 * the ordinal loop between them needs the answer, and nothing here reads what
 * that loop writes. Proportional to `rendered`, not to the chat.
 */
function unplacedRenderedRows(input: {
  readonly window: TranscriptWindow;
  readonly rendered: readonly ChatMessageModel[];
  readonly isLiveBacked: (model: ChatMessageModel) => boolean;
  readonly placedRowIds: ReadonlySet<string>;
  readonly skeletonOrdinals: ReadonlyMap<string, number>;
  readonly heldPreSplitRows: ReadonlyMap<string, number>;
}): UnplacedRenderedRows {
  const { window } = input;
  const isStaleBacked = staleBackingLookup(window);
  const heldByOrdinal = new Map<number, ChatMessageModel[]>();
  const isDisplacedSend = displacedSendLookup(window);
  const displaced: ChatMessageModel[] = [];
  const unplaced: ChatMessageModel[] = [];
  const rowIds = new Set<string>();
  for (const model of input.rendered) {
    if (input.placedRowIds.has(model.id)) continue;
    if (
      input.skeletonOrdinals.has(model.id) &&
      !input.heldPreSplitRows.has(model.id) &&
      !isActiveOrPendingRow(model)
    ) {
      continue;
    }
    const heldOrdinal = input.heldPreSplitRows.get(model.id);
    if (heldOrdinal === undefined && isDisplacedSend(model)) {
      displaced.push(model);
      rowIds.add(model.id);
      continue;
    }
    if (isStaleBacked(model)) {
      // The SAME live-backed question the invalidated merge asks, from the
      // same predicate. Asking a narrower one here - row ids only - suppresses
      // a streaming assistant, a projected setup card or a steer split whose
      // pre-rebase copy happens to sit in the stale tier, and the row vanishes
      // from the tail until replacement hydration arrives.
      if (heldOrdinal === undefined && !input.isLiveBacked(model)) continue;
    }
    rowIds.add(model.id);
    if (heldOrdinal !== undefined) {
      holdAtOrdinal(heldByOrdinal, heldOrdinal, model);
      continue;
    }
    unplaced.push(model);
  }
  return { heldByOrdinal, displaced, unplaced, rowIds };
}

/**
 * Merge {@link unplacedRenderedRows}' answer into the ordinal rows: each held
 * unit at its anchor, then the live tail after every ordinal.
 */
function appendUnplacedRenderedRows(
  window: TranscriptWindow,
  tail: UnplacedRenderedRows,
  rows: TranscriptListRow[],
  rendered: readonly ChatMessageModel[],
): void {
  const heldUnits = [...tail.heldByOrdinal].sort(
    ([left], [right]) => left - right,
  );
  if (heldUnits.length > 0) {
    const merged: TranscriptListRow[] = [];
    let heldIndex = 0;
    function appendHeldThrough(ordinal: number): void {
      while (heldIndex < heldUnits.length) {
        const entry = heldUnits[heldIndex];
        if (entry[0] > ordinal) break;
        const [heldOrdinal, unit] = entry;
        for (const model of unit) {
          merged.push({
            kind: "hydrated" as const,
            key: model.id,
            // The unit is mid-transcript, not part of the live tail. Every
            // member shares its stale unsplit anchor so ANY virtualized slice
            // of a tall unit protects and hydrates the surrounding range.
            ordinal: heldOrdinal,
            model,
            part: null,
          });
        }
        heldIndex += 1;
      }
    }
    for (const row of rows) {
      if (row.ordinal !== null) appendHeldThrough(row.ordinal);
      merged.push(row);
    }
    appendHeldThrough(Number.POSITIVE_INFINITY);
    rows.length = merged.length;
    let mergedIndex = 0;
    for (const row of merged) {
      rows[mergedIndex] = row;
      mergedIndex += 1;
    }
  }
  appendRowsWithoutOrdinals(window, rows, tail, rendered);
}

function appendRowsWithoutOrdinals(
  window: TranscriptWindow,
  rows: TranscriptListRow[],
  { displaced, unplaced }: Pick<UnplacedRenderedRows, "displaced" | "unplaced">,
  rendered: readonly ChatMessageModel[],
): void {
  const appendWithoutOrdinal = (model: ChatMessageModel): void => {
    rows.push({
      kind: "hydrated",
      key: model.id,
      ordinal: null,
      model,
      part: null,
    });
  };
  // A replacement can already have supplied a newer suffix. Keep an
  // older displaced send before it, without assigning a hydration ordinal.
  if (displaced.length > 0) {
    // Steers and slices from one turn share a timestamp. Only the
    // projection knows which side of a sibling a displaced steer belongs on.
    const order = new Map(rendered.map((model, index) => [model.id, index]));
    const precedes = (
      send: ChatMessageModel,
      row: TranscriptListRow,
    ): boolean => {
      if (row.kind !== "placeholder" && row.kind !== "hydrated") return false;
      const before = rowBeforeRowBetweenTurns(send.id);
      if (before !== null) return standsAfter(window, row, before);
      const time =
        row.kind === "placeholder" ? row.entry?.createdAt : row.model.createdAt;
      if (time !== undefined && send.createdAt !== time)
        return send.createdAt < time;
      const ordinal = carriedSendOrdinal(window, send);
      // Only split rows share an ordering from the turn projection.
      // Equal-time ordinary sends can change storage order when a body
      // arrives, so use the same insertion point for both forms of a row.
      if (send.role === "assistant" || send.steerBadge?.status === "steered") {
        const split = splitSendPrecedes(window, order, send, row);
        if (split !== null) return split;
      }
      return (
        ordinal !== undefined && row.ordinal !== null && ordinal <= row.ordinal
      );
    };
    const seated = rows.splice(0);
    let next = 0;
    for (const row of seated) {
      while (next < displaced.length && precedes(displaced[next], row)) {
        appendWithoutOrdinal(displaced[next++]);
      }
      rows.push(row);
    }
    while (next < displaced.length) appendWithoutOrdinal(displaced[next++]);
  }
  const moved = insertSplitSiblings(rows, unplaced);
  // A steer takes its delivery time on acceptance. Until the split arrives
  // that can sort it below the next send, which still has its queue time.
  // Within each run of unplaced sends, emit accepted rows before waiting
  // ones, preserving the order of each and never crossing an assistant row.
  const waiting: ChatMessageModel[] = [];
  for (const model of unplaced) {
    if (moved?.has(model.id)) continue;
    if (model.queuedPrompt) {
      waiting.push(model);
      continue;
    }
    if (
      waiting.length &&
      (model.role !== "user" || model.persistentMessageId === null)
    ) {
      waiting.forEach(appendWithoutOrdinal);
      waiting.length = 0;
    }
    appendWithoutOrdinal(model);
  }
  waiting.forEach(appendWithoutOrdinal);
}

function siblingSeats(rows: readonly TranscriptListRow[]): ReadonlySet<string> {
  const seats = new Set<string>();
  for (const row of rows) {
    if (
      row.kind === "hydrated" ||
      (row.kind === "placeholder" &&
        row.entry !== null &&
        row.provenance === "index")
    ) {
      seats.add(row.key);
    }
  }
  return seats;
}

/**
 * A range serving the end of a split reply carries the whole turn. Before
 * the index catches up its earlier slices have bodies but no ordinals. Appending
 * them puts them after the served end, directly above the live continuation.
 *
 * A steer can be the only sibling with a seat. Use the same plan that names
 * both kinds of steer, including consecutive ones. A carried placeholder
 * cannot order a new body. Leave the moved rows without hydration ordinals.
 */
function insertSplitSiblings(
  rows: TranscriptListRow[],
  unplaced: readonly ChatMessageModel[],
): ReadonlySet<string> | null {
  // A live continuation can be followed by other new messages. Only look
  // for seats when a sibling follows an unplaced row in its own reply.
  const turns = new Set<readonly string[]>();
  for (const model of unplaced) {
    const order = model.splitTurnRowIds;
    if (order && order.at(-1) !== model.id) turns.add(order);
  }
  if (turns.size === 0) return null;

  const waiting = new Map(unplaced.map((model) => [model.id, model]));
  let seats: ReadonlySet<string> | undefined;
  const before = new Map<string, ChatMessageModel[]>();
  for (const order of turns) {
    let run: ChatMessageModel[] = [];
    for (const rowId of order) {
      const model = waiting.get(rowId);
      if (model !== undefined) {
        run.push(model);
      } else if (run.length > 0) {
        seats ??= siblingSeats(rows);
        if (!seats.has(rowId)) continue;
        before.set(rowId, run);
        run = [];
      }
    }
  }
  if (before.size === 0) return null;
  const moved = new Set<string>();
  for (const row of rows.splice(0)) {
    const run = before.get(row.key);
    if (run !== undefined) {
      for (const model of run) {
        rows.push({
          kind: "hydrated",
          key: model.id,
          model,
          ordinal: null,
          part: null,
        });
        moved.add(model.id);
      }
    }
    rows.push(row);
  }
  return moved;
}

/**
 * Whether `row` stands anywhere after the row `rowId` of the index, as every
 * row does when `rowId` is empty.
 */
function standsAfter(
  window: TranscriptWindow,
  row: Extract<TranscriptListRow, { kind: "placeholder" | "hydrated" }>,
  rowId: string,
): boolean {
  if (rowId === "") return true;
  const ordinal =
    skeletonOrdinalByRowId(window.skeleton).get(rowId) ??
    skeletonOrdinalByRowId(window.carriedSkeleton).get(rowId);
  return ordinal !== undefined && row.ordinal !== null && row.ordinal > ordinal;
}

// Two seats in the same outgoing index order a sibling the same way whether
// it is still a placeholder or its body has arrived. An interrupted seat can
// come from an older index, so only the carried skeleton is compared. Null
// leaves a placeholder sibling to the ordinal rule.
function splitSendPrecedes(
  window: TranscriptWindow,
  order: ReadonlyMap<string, number>,
  send: ChatMessageModel,
  row: Extract<TranscriptListRow, { kind: "placeholder" | "hydrated" }>,
): boolean | null {
  const seats = skeletonOrdinalByRowId(window.carriedSkeleton);
  const sendSeat = seats.get(send.id);
  const rowSeat = seats.get(row.key);
  // The same guard as carriedSendOrdinal: a complete index carries no seats.
  const carried = !window.skeletonComplete && window.rowCount > 0;
  if (carried && sendSeat !== undefined && rowSeat !== undefined)
    return sendSeat < rowSeat;
  if (row.kind !== "hydrated") return null;
  return (order.get(send.id) ?? Infinity) < (order.get(row.key) ?? Infinity);
}

/**
 * The final pass: a hydrated assistant row the reader would have to mount
 * whole becomes several list items, one per text-led slice.
 *
 * Runs over the FINISHED list, after every seating pass, so nothing above it
 * has to know parts exist: placement, suppression, the live tail and the
 * stale-carry tier all reason about rows, and a row is still exactly one
 * entry in `rowCount`'s space. Each part repeats its row's ordinal, which is
 * what leaves {@link visibleOrdinalRange} - and with it hydration - unchanged.
 *
 * Placeholders and user rows pass through untouched, as does an assistant turn
 * with nothing to cut at; those are the overwhelming majority, and the array is
 * returned unchanged (same identity) when no row splits.
 */
function expandAssistantTurnParts(
  splitLongTurns: boolean,
  rows: readonly TranscriptListRow[],
): readonly TranscriptListRow[] {
  if (!splitLongTurns) return rows;
  let expanded: TranscriptListRow[] | null = null;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const cuts =
      row.kind === "hydrated" && row.model.role === "assistant"
        ? assistantTurnPartCuts(row.model.segments)
        : NO_PART_CUTS;
    if (row.kind !== "hydrated" || cuts.length === 0) {
      expanded?.push(row);
      continue;
    }
    if (expanded === null) expanded = rows.slice(0, index);
    const count = cuts.length + 1;
    for (let part = 0; part < count; part += 1) {
      expanded.push({
        kind: "hydrated",
        key: assistantTurnPartKey(row.key, cuts, part),
        ordinal: row.ordinal,
        model: row.model,
        part: { index: part, count },
      });
    }
  }
  return expanded ?? rows;
}

/**
 * A view that draws fewer rows than the transcript holds: the bot view of a
 * bot's chat. The full transcript passes `null` to
 * {@link transcriptRowsForView}.
 */
export interface TranscriptRowView {
  /**
   * Rows the renderer built that this view does not draw. Their bodies are
   * held (a live record, a span or a stale span), so the view has already
   * decided them and they take no placeholder.
   */
  readonly withheldRowIds: ReadonlySet<string>;
  /** Rows whose index metadata alone decides that the view omits them. */
  readonly hidesIndexedRow?: ((entry: RowSkeletonEntry) => boolean) | undefined;
  /** Omit only rows the view hides or the store loads without the viewport. */
  readonly hidesUnloadedRow: (
    entry: RowSkeletonEntry | null,
    ordinal: number,
  ) => boolean;
}

/** Filter placeholders only. Hydrated rows always keep their seats. */
export function transcriptRowsForView(
  rows: readonly TranscriptListRow[],
  view: TranscriptRowView | null,
): readonly TranscriptListRow[] {
  if (view === null) return rows;
  // Folding has already placed unknown rows on either side of the cut.
  // When opened, the classic part must keep its placeholders to hydrate.
  const classicEnd = rows[0]?.kind === "fold" ? rows[0].ordinalEnd : 0;
  // The eager tail normally needs no placeholders. But collapsing a known
  // hole between two visible parts of one reply joins unrelated text. Keep
  // that slot even when the host won't be able to answer another request.
  let bounds: Map<string, { first: number; last: number }> | undefined;
  function separatesParts(row: Placeholder, index: number): boolean {
    if (
      row.provenance !== "index" ||
      !row.entry ||
      row.entry.role !== "assistant" ||
      (!row.unavailable && row.entry.focusedClass !== "drawn") ||
      view?.hidesIndexedRow?.(row.entry)
    )
      return false;
    const turn = assistantRowTurnKey(row.key);
    if (turn === null || row.key === assistantRowId(turn)) return false;
    bounds ??= splitTurnBounds(rows, (item) =>
      item.kind === "hydrated" ? item.model : null,
    );
    const range = bounds.get(turn);
    return range !== undefined && range.first < index && index < range.last;
  }
  const drawsNothing = (row: TranscriptListRow, index: number): boolean => {
    if (row.kind !== "placeholder" || row.ordinal < classicEnd) return false;
    const entry = row.entry;
    const outside = entry?.outside;
    if (outside?.kind === "arrival") return false;
    if (outside?.kind === "work") {
      // A decoration can still supply the last unposted words of a turn.
      return outside.workerOnly === true;
    }
    if (
      entry?.focusedClass === "decoration" &&
      !entry.focusedExchangeAgentIds?.length &&
      outside?.kind !== "mixed"
    )
      return true;
    return (
      view.withheldRowIds.has(row.key) ||
      (view.hidesUnloadedRow(entry, row.ordinal) && !separatesParts(row, index))
    );
  };
  return rows.some(drawsNothing)
    ? rows.filter((row, index) => !drawsNothing(row, index))
    : rows;
}

/**
 * The ordinal span a rendered index range covers, for viewport hydration.
 *
 * Rows without an ordinal (the live tail) contribute nothing: asking to hydrate
 * them is meaningless, and letting them widen the range would request ordinals
 * the viewport is not actually showing. `null` when the visible slice holds no
 * placed row at all, which is what a chat scrolled to its pending tail looks
 * like.
 */
export function visibleOrdinalRange(
  rows: readonly TranscriptListRow[],
  fromIndex: number,
  toIndex: number,
): OrdinalRange | null {
  const start = Math.max(0, fromIndex);
  const end = Math.min(rows.length, toIndex);
  let lowest: number | null = null;
  let highest: number | null = null;
  for (let index = start; index < end; index += 1) {
    // `number` on a placeholder, `number | null` on a hydrated row - the union
    // narrows to `number | null`, which is exactly the check below.
    const row = rows[index];
    if (row.kind === "hydrated" && row.activity)
      return activityOrdinalRange(rows, start, end);
    const ordinal = row.ordinal;
    if (ordinal === null) continue;
    if (lowest === null || ordinal < lowest) lowest = ordinal;
    if (highest === null || ordinal > highest) highest = ordinal;
  }
  if (lowest === null || highest === null) return null;
  return { fromOrdinal: lowest, toOrdinal: highest + 1 };
}

/** Even one run stays exact: speculative paging must not widen it into a closed line. */
export function sparseOrdinalRange(
  ordinals: readonly number[],
): OrdinalRange | null {
  const ordered = [...new Set(ordinals)].sort((a, b) => a - b);
  if (!ordered.length) return null;
  const runs: { fromOrdinal: number; toOrdinal: number }[] = [];
  for (const ordinal of ordered) {
    const last = runs.at(-1);
    if (last?.toOrdinal === ordinal) last.toOrdinal++;
    else runs.push({ fromOrdinal: ordinal, toOrdinal: ordinal + 1 });
  }
  return {
    fromOrdinal: runs[0].fromOrdinal,
    toOrdinal: runs[runs.length - 1].toOrdinal,
    runs,
  };
}

export function activityOrdinalRange(
  rows: readonly TranscriptListRow[],
  start: number,
  end: number,
): OrdinalRange | null {
  return sparseOrdinalRange(
    rows.slice(Math.max(0, start), end).flatMap((item) => {
      if (
        item.kind === "hydrated" &&
        item.activity &&
        item.activity.content.kind !== "thread"
      )
        return item.activity.demand;
      return item.ordinal === null ? [] : [item.ordinal];
    }),
  );
}
