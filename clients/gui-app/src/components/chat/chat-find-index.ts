/**
 * The OLDER half of chat find on the windowed line (`chat.subscribe@1.8`).
 *
 * The client scan (`chat-find-adapter.ts`) is exact over the rows the tile
 * holds, and it stays the only answer for them: live rows, and every rendered
 * unit - reasoning, subagent bodies, tool output included. The rows it cannot
 * see are the unhydrated ones, and for those the host answers instead, from
 * the chat's records (`chat.find`). What the host names is called the INDEX
 * here: the matching older messages, not a search index.
 *
 * A hybrid rather than a switch, because the host looks in less text: it leaves
 * out reasoning, subagent bodies and tool output by design, so a pure switch
 * would drop matches the client scan finds today. The price of the hybrid is
 * stated in the caveat instead: an older match in excluded text is not found
 * until its row is hydrated.
 *
 * ## Which text, and who decides
 *
 * The client names the KINDS of text its view draws ({@link CONVERSATION_FIND_KINDS},
 * {@link TRANSCRIPT_FIND_KINDS}) and the host names the ones it looked in. The
 * host never learns of a view, so the two can be of different versions: a kind
 * the host does not search is said in the caveat, and a hit in text the view
 * does not draw is dropped by the scan below.
 *
 * An index hit is only ever a MESSAGE-level claim ("this older message
 * contains the text"), and not one find repeats unread: the host matches text
 * the transcript never paints (a hidden notice, an approval's input summary,
 * a link's target, a `$` chip read as `/name`), so a hit is a CANDIDATE
 * until its record has been read. Stepping onto one reads its rows without
 * moving the viewport (`ChatFindIndexRead`), and the client scan - the same
 * projection that decides what paints - confirms it into exact matches or
 * drops it. Only confirmed hits are counted; the rest are the caveat's "may
 * match".
 */
import {
  CHAT_FIND_KINDS,
  type ChatFindKind,
} from "@traycer/protocol/host/chat-find/schemas";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

/** The kinds of text a bot's conversation (the focused view) draws. */
export const CONVERSATION_FIND_KINDS: ReadonlyArray<ChatFindKind> = [
  "person",
  "reply",
  "question",
  "approval",
  "notice",
];

/** The kinds the full transcript draws: every one. */
export const TRANSCRIPT_FIND_KINDS: ReadonlyArray<ChatFindKind> =
  CHAT_FIND_KINDS;

/** The question the bar last searched, as the adapter ran it. */
export interface ChatFindSearch {
  readonly query: string;
  readonly matchCase: boolean;
}

/**
 * How much of the index one search may read.
 *
 * Pages are fetched on demand, never walked: a page can read much of a large
 * chat on the host. So page 1 is asked per settled query, and a further page
 * only when the reader steps back from the OLDEST stop - an older hit or, when
 * none is loaded yet, a loaded match - while the index has more (`pages` grows
 * then).
 */
export interface ChatFindIndexDemand {
  readonly search: ChatFindSearch;
  readonly pages: number;
}

/** A bound on memory, not on cost: the cost bound is that pages are on demand. */
export const CHAT_FIND_INDEX_MAX_PAGES = 10;

/**
 * Where the adapter publishes what the index should be asked, and the index
 * query reads it.
 *
 * External to React on purpose: the adapter is created and replaced inside a
 * layout effect, while the query runs in a component that has to subscribe
 * before any adapter exists - so the channel between them is this object,
 * created once per transcript, not the adapter.
 */
export class ChatFindIndexDemandSource {
  private demand: ChatFindIndexDemand | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): ChatFindIndexDemand | null => this.demand;

  /**
   * The bar's settled search, or `null` when it has none. A new question starts
   * over at page 1; the same one again keeps what the reader already paged to.
   * Clearing is what stops the index being asked at all - a closed bar reads
   * nothing.
   */
  setSearch(search: ChatFindSearch | null): void {
    const current = this.demand?.search ?? null;
    if (
      search === null
        ? current === null
        : current !== null &&
          current.query === search.query &&
          current.matchCase === search.matchCase
    ) {
      return;
    }
    this.demand = search === null ? null : { search, pages: 1 };
    this.notify();
  }

  /** Ask for the first `pages` pages of the current search; never fewer. */
  requestPages(pages: number): void {
    const current = this.demand;
    if (current === null) return;
    const next = Math.min(
      CHAT_FIND_INDEX_MAX_PAGES,
      Math.max(current.pages, pages),
    );
    if (next === current.pages) return;
    this.demand = { search: current.search, pages: next };
    this.notify();
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }
}

/**
 * A candidate's rows to hydrate WITHOUT moving the viewport, so the client
 * scan can confirm or drop it. `target` is what an index jump would take: the
 * row id when the window names the record's row, else the message id.
 */
export interface ChatFindIndexRead {
  readonly messageId: string;
  readonly target: string;
}

/** One older message the host says contains the text. */
export interface ChatFindIndexHit {
  /** The persisted message id - a record id, not a row id. */
  readonly messageId: string;
  /** The message body's own timestamp. */
  readonly createdAt: number;
}

export type ChatFindIndexAnswer =
  /**
   * Every way the index cannot answer: no query, nothing unhydrated, a host
   * that does not serve it, or a refused request. One state on purpose - find
   * then behaves exactly as it did without the index, caveat included, and no
   * error reaches the bar.
   */
  | { readonly kind: "absent" }
  /** The host has been asked and has not answered yet. */
  | { readonly kind: "pending"; readonly search: ChatFindSearch }
  | {
      readonly kind: "ready";
      /** The search these hits answer; any other search ignores them. */
      readonly search: ChatFindSearch;
      readonly hits: ReadonlyArray<ChatFindIndexHit>;
      /** Pages read so far. */
      readonly pages: number;
      /** The host has pages past the last one read. */
      readonly more: boolean;
      /** A further page is in flight. */
      readonly loadingMore: boolean;
      /** The kinds of text the view draws that the host did not look in. */
      readonly unsearched: ReadonlyArray<ChatFindKind>;
    };

export const CHAT_FIND_INDEX_ABSENT: ChatFindIndexAnswer = { kind: "absent" };

/**
 * Where an index hit's record sits in the transcript the tile holds.
 *
 * - `loaded`: every row that renders the record is hydrated, so the client
 *   scan has already seen all of its text and the hit adds nothing.
 * - `unhydrated`: some of it is not on screen. Either the window does not hold
 *   the record at all, or it holds it through a row of the same turn while
 *   other rows of that turn are still placeholders - hydrating any slice of a
 *   turn brings all of the turn's records into the ledger, so "held" alone
 *   does not mean "scanned".
 */
export type ChatFindIndexHitPlacement =
  | { readonly kind: "loaded" }
  | {
      readonly kind: "unhydrated";
      /** Whether the window holds the record through some hydrated row. */
      readonly held: boolean;
      /**
       * Transcript position in skeleton ordinals. Exact when the record's row
       * id is its own id (user and steer rows) or its rows are known; for any
       * other record, estimated from its timestamp - see
       * {@link chatFindTranscriptPlacement}.
       */
      readonly sortKey: number;
      /**
       * What navigation jumps to, in order: the record's unhydrated rows by
       * ROW id, nearest the hydrated part first, when the window can name
       * them; otherwise the record id, which the tile's jump resolves.
       */
      readonly targets: ReadonlyArray<string>;
    };

/** What find reads about the transcript's shape: the window, on its line. */
export interface ChatFindTranscriptPlacement {
  /**
   * The window's coordinate epoch; `null` on the legacy line. A re-base can
   * rewrite records, so a verdict reached in one epoch is not kept into the
   * next.
   */
  readonly epoch: number | null;
  /**
   * Whether the skeleton names every row. Only then does `loaded` mean a
   * record is held whole: over a partial skeleton a turn can have slices no
   * one has named yet, and a match in one of them is still out of reach.
   */
  readonly complete: boolean;
  /**
   * Changes whenever the skeleton names a row it did not name before
   * (`TranscriptWindow.skeletonRevision` - a chunk beyond a dropped one
   * included, which moves nothing else here), completes, or the transcript
   * gains rows - within an epoch. What could not be concluded over a partial
   * skeleton holds only while this is unchanged.
   */
  readonly skeletonState: string;
  placeHit(hit: ChatFindIndexHit): ChatFindIndexHitPlacement;
  /** A rendered row's skeleton ordinal; `null` for a row not placed yet. */
  rowSortKey(rowId: string): number | null;
}

/**
 * The legacy line (`messages` is the whole transcript): everything is
 * loaded, and nothing asks the index there anyway.
 */
export const FULLY_LOADED_TRANSCRIPT: ChatFindTranscriptPlacement = {
  epoch: null,
  complete: true,
  skeletonState: "complete",
  placeHit: () => ({ kind: "loaded" }),
  rowSortKey: () => null,
};

interface SkeletonRow {
  readonly ordinal: number;
  readonly rowId: string;
}

interface WindowPlacementIndex {
  readonly ordinalByRowId: ReadonlyMap<string, number>;
  readonly hydrated: Uint8Array;
  /** Unhydrated assistant rows per turn key, in ordinal order. */
  readonly unhydratedByTurnKey: ReadonlyMap<string, ReadonlyArray<SkeletonRow>>;
  /** Hydrated assistant rows' ordinals per turn key, in ordinal order. */
  readonly hydratedOrdinalsByTurnKey: ReadonlyMap<
    string,
    ReadonlyArray<number>
  >;
  /** Running maximum of skeleton `createdAt`, per ordinal. */
  readonly createdAtCeiling: Float64Array;
}

function buildWindowPlacementIndex(
  window: TranscriptWindow,
): WindowPlacementIndex {
  const hydrated = new Uint8Array(window.rowCount);
  for (const span of window.spans) {
    const end = Math.min(
      window.rowCount,
      span.fromOrdinal + span.rowIds.length,
    );
    for (let ordinal = span.fromOrdinal; ordinal < end; ordinal += 1) {
      hydrated[ordinal] = 1;
    }
  }
  const ordinalByRowId = new Map<string, number>();
  const unhydratedByTurnKey = new Map<string, SkeletonRow[]>();
  const hydratedOrdinalsByTurnKey = new Map<string, number[]>();
  const createdAtCeiling = new Float64Array(window.rowCount);
  let ceiling = Number.NEGATIVE_INFINITY;
  for (let ordinal = 0; ordinal < window.rowCount; ordinal += 1) {
    const entry = window.skeleton[ordinal];
    if (entry !== undefined) {
      ordinalByRowId.set(entry.rowId, ordinal);
      ceiling = Math.max(ceiling, entry.createdAt);
      const turnKey = assistantRowTurnKey(entry.rowId);
      if (turnKey !== null && hydrated[ordinal] === 0) {
        const row = { ordinal, rowId: entry.rowId };
        const rows = unhydratedByTurnKey.get(turnKey);
        if (rows === undefined) unhydratedByTurnKey.set(turnKey, [row]);
        else rows.push(row);
      } else if (turnKey !== null) {
        const ordinals = hydratedOrdinalsByTurnKey.get(turnKey);
        if (ordinals === undefined) {
          hydratedOrdinalsByTurnKey.set(turnKey, [ordinal]);
        } else {
          ordinals.push(ordinal);
        }
      }
    }
    createdAtCeiling[ordinal] = ceiling;
  }
  return {
    ordinalByRowId,
    hydrated,
    unhydratedByTurnKey,
    hydratedOrdinalsByTurnKey,
    createdAtCeiling,
  };
}

const placementByWindow = new WeakMap<
  TranscriptWindow,
  ChatFindTranscriptPlacement
>();

/**
 * {@link ChatFindTranscriptPlacement} over a windowed transcript. Built once
 * per window identity, and lazily: a window changes identity on every
 * hydration and live record, and only a find with index hits asks.
 *
 * ## Placing an older hit
 *
 * A user or steer record's row id IS its message id, so the skeleton places
 * it exactly. An assistant record has no row id of its own (its rows are
 * turn-keyed) and the hit carries no turn id, so an unheld one is placed by
 * timestamp: before the first row whose `createdAt` is later. That is right
 * for an ordinary turn, whose rows sit at its start and whose records are
 * stamped during it. It is not for a turn adopted from a notification, which
 * keeps the notification's early position while its records carry the run's
 * time: such a hit orders by its run time. Accepted - the hit is still
 * counted and still lands on its row; only its place in the walk differs.
 */
export function chatFindTranscriptPlacement(
  window: TranscriptWindow,
): ChatFindTranscriptPlacement {
  const cached = placementByWindow.get(window);
  if (cached !== undefined) return cached;
  let index: WindowPlacementIndex | null = null;
  const placement: ChatFindTranscriptPlacement = {
    epoch: window.epoch,
    complete: window.skeletonComplete,
    skeletonState: `${window.skeletonRevision}:${window.rowCount}:${window.skeletonStreamCoveredThrough}:${window.skeletonComplete}`,
    placeHit: (hit) => {
      index ??= buildWindowPlacementIndex(window);
      return placeHitInWindow(window, index, hit);
    },
    rowSortKey: (rowId) => {
      index ??= buildWindowPlacementIndex(window);
      return index.ordinalByRowId.get(rowId) ?? null;
    },
  };
  placementByWindow.set(window, placement);
  return placement;
}

function heldRecord(
  window: TranscriptWindow,
  messageId: string,
): OpenMessage | null {
  return (
    window.records.messages.get(messageId)?.record ??
    window.liveMessages.find((message) => message.messageId === messageId) ??
    null
  );
}

function placeHitInWindow(
  window: TranscriptWindow,
  index: WindowPlacementIndex,
  hit: ChatFindIndexHit,
): ChatFindIndexHitPlacement {
  const record = heldRecord(window, hit.messageId);
  const ownOrdinal = index.ordinalByRowId.get(hit.messageId);
  if (record === null) {
    return {
      kind: "unhydrated",
      held: false,
      sortKey: ownOrdinal ?? timestampSortKey(index, hit.createdAt),
      targets: [hit.messageId],
    };
  }
  // Held: which of the rows that render it are still placeholders.
  const unhydrated = unhydratedRowsOfRecord(index, record);
  if (unhydrated.length === 0) return { kind: "loaded" };
  const nearestFirst = nearestHydratedFirst(index, record, unhydrated);
  return {
    kind: "unhydrated",
    held: true,
    sortKey: nearestFirst[0].ordinal,
    targets: nearestFirst.map((row) => row.rowId),
  };
}

/**
 * `rows` nearest the record's hydrated rows first - where the reader already
 * is, so the walk hydrates outward from there. The hydrated part can sit on
 * either side: scrolling up from the tail hydrates a turn's later slices
 * first, while a jump (or a scroll down from one) hydrates its earlier ones.
 * Equal distances take the later row first, which is also the whole order for
 * a record with no hydrated row of its own.
 */
function nearestHydratedFirst(
  index: WindowPlacementIndex,
  record: OpenMessage,
  rows: ReadonlyArray<SkeletonRow>,
): ReadonlyArray<SkeletonRow> {
  const hydrated =
    record.role === "assistant"
      ? (index.hydratedOrdinalsByTurnKey.get(assistantTurnKey(record)) ?? [])
      : [];
  const distance = (ordinal: number): number => {
    let nearest = Number.POSITIVE_INFINITY;
    for (const at of hydrated) {
      nearest = Math.min(nearest, Math.abs(at - ordinal));
    }
    return nearest;
  };
  return rows.toSorted((left, right) => {
    const byDistance = distance(left.ordinal) - distance(right.ordinal);
    return Number.isNaN(byDistance) || byDistance === 0
      ? right.ordinal - left.ordinal
      : byDistance;
  });
}

/**
 * The rows that render `record` and are still placeholders, in ordinal order.
 * A user or steer record renders in the one row named after it; an assistant
 * record in every row of its turn, since slices fold the turn's records.
 */
function unhydratedRowsOfRecord(
  index: WindowPlacementIndex,
  record: OpenMessage,
): ReadonlyArray<SkeletonRow> {
  if (record.role === "assistant") {
    return index.unhydratedByTurnKey.get(assistantTurnKey(record)) ?? [];
  }
  const ordinal = index.ordinalByRowId.get(record.messageId);
  if (ordinal === undefined || index.hydrated[ordinal] === 1) return [];
  return [{ ordinal, rowId: record.messageId }];
}

/** Just before the first row whose `createdAt` is later than `createdAt`. */
function timestampSortKey(
  index: WindowPlacementIndex,
  createdAt: number,
): number {
  const ceiling = index.createdAtCeiling;
  let low = 0;
  let high = ceiling.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ceiling[middle] > createdAt) high = middle;
    else low = middle + 1;
  }
  return low - 0.5;
}

/** An older message the index says contains the query, placed. */
export interface ChatFindOlderHit {
  readonly messageId: string;
  readonly held: boolean;
  readonly sortKey: number;
  readonly targets: ReadonlyArray<string>;
  /** The index's hit, to place again as its read hydrates the record. */
  readonly source: ChatFindIndexHit;
}

/**
 * The index's hits that describe text the client scan could NOT see, one per
 * message, in transcript order.
 *
 * A hit on a fully loaded record is dropped: the client scan counted it,
 * exactly, so keeping it would count it twice. (A HELD record with rows still
 * unhydrated is kept here; the adapter drops it only when the client scan
 * found a match in the rows it does have.)
 */
export function olderChatFindIndexHits(input: {
  readonly answer: ChatFindIndexAnswer;
  readonly search: ChatFindSearch;
  readonly placement: ChatFindTranscriptPlacement;
}): ReadonlyArray<ChatFindOlderHit> {
  const { answer, placement, search } = input;
  if (answer.kind !== "ready") return [];
  if (
    answer.search.query !== search.query ||
    answer.search.matchCase !== search.matchCase
  ) {
    return [];
  }
  const byMessage = new Map<string, ChatFindOlderHit>();
  const seen = new Set<string>();
  for (const hit of answer.hits) {
    if (seen.has(hit.messageId)) continue;
    seen.add(hit.messageId);
    const placed = placement.placeHit(hit);
    if (placed.kind === "loaded") continue;
    byMessage.set(hit.messageId, {
      messageId: hit.messageId,
      held: placed.held,
      sortKey: placed.sortKey,
      targets: placed.targets,
      source: hit,
    });
  }
  return [...byMessage.values()].sort(
    (left, right) =>
      left.sortKey - right.sortKey ||
      (left.messageId < right.messageId ? -1 : 1),
  );
}

/**
 * The bar's caveat once the index has named older messages that have not been
 * read. It replaces the "not loaded" caveat. "May" because an unread hit is a
 * candidate, not a match: the host matches text the transcript does not paint.
 * The tail names what the view draws and the host did not look in: over that,
 * the count is of a narrower corpus than the loaded rows were scanned in.
 *
 * `more` is "the index has pages past the last one read": the count is then
 * a floor, and says so.
 */
export function chatFindIndexCoverageMessage(
  olderMessages: number,
  more: boolean,
  unsearched: ReadonlyArray<ChatFindKind>,
): string {
  const count = olderMessages.toLocaleString();
  const noun = olderMessages === 1 ? "message" : "messages";
  const lead = more ? `At least ${count}` : count;
  const skipped = unsearchedWords(unsearched);
  return `${lead} older ${noun} may match${skipped === null ? "" : `; ${skipped}`}.`;
}

/** The bar's caveat once only the text the host does not look in is left. */
export function chatFindUnsearchedMessage(
  unsearched: ReadonlyArray<ChatFindKind>,
): string | null {
  const skipped = unsearchedWords(unsearched);
  return skipped === null ? null : `Partial results: ${skipped}.`;
}

function unsearchedWords(
  unsearched: ReadonlyArray<ChatFindKind>,
): string | null {
  if (unsearched.length === 0) return null;
  const words = unsearched.map((kind) => FIND_KIND_WORDS[kind]);
  const list =
    words.length === 1
      ? words[0]
      : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
  return `older ${list} are not searched`;
}

/** Each kind as the caveat names it, after "older". */
const FIND_KIND_WORDS: Readonly<Record<ChatFindKind, string>> = {
  person: "messages people wrote",
  reply: "bot messages",
  question: "question cards",
  approval: "approvals",
  notice: "notices",
  prose: "agent messages",
  work: "commands",
  agent: "messages from other agents",
  reasoning: "reasoning",
  subagent: "subagent",
  "tool-output": "tool output",
};

/** The caveat while a step waits on a candidate's read. */
export const CHAT_FIND_INDEX_CHECKING_MESSAGE = "Checking an older message…";
