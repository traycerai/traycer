import {
  isWrittenByPerson,
  outsideCategory,
} from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  isPersonReactionEntry,
  personReactionOfRow,
} from "@/lib/chat/person-reaction-rows";
import {
  MINIMAP_TRACK_END_HIT_PADDING,
  MINIMAP_TRACK_ITEM_SPACING,
  resolveMinimapTrackHeightStyle,
  resolveMinimapTrackTopStyle,
} from "@/components/minimap/minimap-track-geometry";
import type { MinimapListEntry } from "@/components/minimap/minimap-list-card";
import { CHAT_TRANSCRIPT_RAIL_ROOM_REM } from "@/components/chat/chat-transcript-column";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

/**
 * Whether the turn minimap mounts at all.
 *
 * A hidden minimap unmounts on a desktop viewport, exactly as before the phone
 * tile bar existed - the rail is the only consumer there, so nothing is left
 * to publish an outline for. On a phone viewport it stays mounted and
 * suppresses only its own rail, because the tile bar's button reads the
 * outline it registers and that button deliberately ignores the region's
 * `shown` value.
 *
 * A bot's channel and its threads mount it under the same rule: there the rail
 * lists the members' messages, the same human rows it lists in an agent chat.
 */
export function shouldMountChatTurnMinimap(input: {
  readonly hasContent: boolean;
  readonly shown: boolean;
  readonly mobileViewport: boolean;
}): boolean {
  if (!input.hasContent) return false;
  return input.shown || input.mobileViewport;
}

/**
 * Whether the hover rail can paint, and so whether its measure loop is worth
 * running.
 *
 * The rail is chrome for a pointer that can hover: the tile hides it below the
 * `md` breakpoint and its own markup is behind `@media(pointer:fine)`, so on a
 * phone it never draws a pixel. Its geometry effect (`ResizeObserver` +
 * `getBoundingClientRect` on the transcript container) is measured for that
 * rail alone, and a forced layout of the transcript while the virtualized list
 * is measuring its own rows makes the list commit sizes taken mid-reflow.
 * Rendering `null` further down is too late - the effect is above it.
 *
 * A pointer resolves to exactly one of `none`, `coarse` and `fine`, and the
 * question here is only whether a touch device is driving, so this asks the
 * negative: everything that is not coarse either paints the rail or has no
 * pointer at all.
 *
 * Registration of the turn outline is deliberately NOT gated on this - that is
 * the phone tile bar's data, and the whole point of publishing it.
 */
export function shouldRunChatTurnMinimapRail(input: {
  readonly shown: boolean;
  readonly coarsePointer: boolean;
  readonly mobileViewport: boolean;
}): boolean {
  return input.shown && !input.coarsePointer && !input.mobileViewport;
}

export const CHAT_TURN_MINIMAP_KEYBOARD_OWNER_ATTRIBUTE =
  "data-chat-turn-minimap-keyboard-owner";
export const CHAT_TURN_MINIMAP_KEYBOARD_OWNER_SELECTOR = `[${CHAT_TURN_MINIMAP_KEYBOARD_OWNER_ATTRIBUTE}]`;

export const CHAT_TURN_MINIMAP_PANE_MAX_HEIGHT_CSS =
  "max(1px, calc(100% - 1rem))";
export const CHAT_TURN_MINIMAP_EDGE_INSET_REM = 0.75;
export const CHAT_TURN_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;

export function resolveChatTurnMinimapHeightStyle(itemCount: number): string {
  return resolveMinimapTrackHeightStyle(
    {
      itemCount,
      itemSpacing: MINIMAP_TRACK_ITEM_SPACING,
      endHitPadding: MINIMAP_TRACK_END_HIT_PADDING,
    },
    [CHAT_TURN_MINIMAP_PANE_MAX_HEIGHT_CSS],
  );
}

export function resolveChatTurnMinimapTopStyle(
  index: number,
  itemCount: number,
): string {
  return resolveMinimapTrackTopStyle(
    index,
    itemCount,
    MINIMAP_TRACK_END_HIT_PADDING,
  );
}

/**
 * The rail's hit strip: the gutter beside the reading column, which is the
 * transcript's own inline padding when the column fills the tile. Measured
 * against the column's real width (`contentMaxWidth`, the reading width the
 * person picked), so in a wide column the strip stays out of the messages and
 * the actions on their edge.
 */
export function resolveChatTurnMinimapHitStripWidth(input: {
  readonly rootFontSize: number;
  readonly viewportWidth: number;
  readonly contentMaxWidth: number;
}): number {
  if (
    !Number.isFinite(input.viewportWidth) ||
    input.viewportWidth <= 0 ||
    !Number.isFinite(input.rootFontSize) ||
    input.rootFontSize <= 0
  ) {
    return 0;
  }

  // The column is capped by the transcript's gutter on the rail's side as
  // well as by its width: a wide column fills the tile, and then only that
  // gutter is left beside it. `viewportWidth` is the width the rows centre in,
  // the list's own less its scrollbar: on the scrollbar's side the bar only
  // adds room, but the far side's gutter is half of what the bar leaves.
  const padding = CHAT_TRANSCRIPT_RAIL_ROOM_REM * input.rootFontSize;
  const contentWidth = Math.min(
    input.viewportWidth - 2 * padding,
    input.contentMaxWidth,
  );
  const sideGutter = Math.max(
    padding,
    (input.viewportWidth - contentWidth) / 2,
  );
  const availableWidth = Math.floor(
    sideGutter - CHAT_TURN_MINIMAP_EDGE_INSET_REM * input.rootFontSize,
  );
  return Math.min(CHAT_TURN_MINIMAP_HIT_STRIP_MAX_WIDTH, availableWidth);
}

export interface ChatTurnMinimapListState {
  readonly scroll?: number;
  readonly scrollLength?: number;
  readonly positionAtIndex?: (index: number) => number | undefined;
  readonly sizeAtIndex?: (index: number) => number | undefined;
  readonly topOffsetAdjustment?: number;
  /**
   * Full-chat row range `[start, end)` currently held by the list when
   * transcript row slicing is active. Turns crossing either boundary stay
   * eligible by intersecting their row span with this range.
   */
  readonly sliceRange?: { readonly start: number; readonly end: number };
  /**
   * Whether the timeline is at its end: its follow mode, the same state that
   * hides the jump-to-latest pill. Never derived from the geometry here.
   */
  readonly atEnd: boolean;
}

export interface ChatTurnMinimapTurnRange {
  readonly rowIndex: number;
  readonly endRowIndex: number;
}

function finiteValue(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function turnBounds(
  state: ChatTurnMinimapListState,
  turns: ReadonlyArray<ChatTurnMinimapTurnRange>,
  index: number,
): { readonly top: number; readonly bottom: number } | null {
  const turn = turns[index];
  let visibleStart = turn.rowIndex;
  let visibleEnd = turn.endRowIndex;
  if (state.sliceRange !== undefined) {
    if (state.sliceRange.end <= state.sliceRange.start) return null;
    visibleStart = Math.max(visibleStart, state.sliceRange.start);
    visibleEnd = Math.min(visibleEnd, state.sliceRange.end - 1);
    if (visibleStart > visibleEnd) return null;
  }
  const top = finiteValue(state.positionAtIndex?.(visibleStart));
  if (top === null) return null;

  const nextTop =
    index + 1 >= turns.length
      ? null
      : finiteValue(state.positionAtIndex?.(turns[index + 1].rowIndex));
  if (nextTop !== null) return { top, bottom: Math.max(top + 1, nextTop) };

  const endTop = finiteValue(state.positionAtIndex?.(visibleEnd)) ?? top;
  const endHeight =
    finiteValue(state.sizeAtIndex?.(visibleEnd)) ??
    finiteValue(state.sizeAtIndex?.(visibleStart)) ??
    1;
  return { top, bottom: Math.max(top + 1, endTop + Math.max(1, endHeight)) };
}

function mostVisibleQueryIndex(
  state: ChatTurnMinimapListState,
  turns: ReadonlyArray<ChatTurnMinimapTurnRange>,
  viewportTop: number,
  viewportBottom: number,
): number | null {
  let bestIndex: number | null = null;
  let bestOverlap = 0;
  for (let index = 0; index < turns.length; index += 1) {
    const top = finiteValue(state.positionAtIndex?.(turns[index].rowIndex));
    if (top === null) continue;
    const height = Math.max(
      1,
      finiteValue(state.sizeAtIndex?.(turns[index].rowIndex)) ?? 1,
    );
    const overlap = Math.max(
      0,
      Math.min(top + height, viewportBottom) - Math.max(top, viewportTop),
    );
    // Equal overlap keeps the earlier query current.
    if (overlap > bestOverlap) {
      bestIndex = index;
      bestOverlap = overlap;
    }
  }
  return bestIndex;
}

/**
 * At the end of the timeline the last turn is current, whatever queries are
 * visible above it: at the end, short queries over a long last reply all
 * show in full, and the tie below would hand the marker to the earliest of
 * them while the person reads the last reply.
 *
 * Elsewhere a visible user query is current. Otherwise, the reply occupying
 * most of the viewport keeps its triggering query current.
 */
export function resolveChatTurnMinimapCurrentIndex(
  state: ChatTurnMinimapListState,
  turns: ReadonlyArray<ChatTurnMinimapTurnRange>,
): number | null {
  if (turns.length === 0) return null;
  if (state.atEnd) return turns.length - 1;
  const topOffset = finiteValue(state.topOffsetAdjustment) ?? 0;
  const viewportTop = (finiteValue(state.scroll) ?? 0) - topOffset;
  const viewportBottom =
    viewportTop + Math.max(0, finiteValue(state.scrollLength) ?? 0);
  const visibleQuery = mostVisibleQueryIndex(
    state,
    turns,
    viewportTop,
    viewportBottom,
  );
  if (visibleQuery !== null) return visibleQuery;

  let bestIndex: number | null = null;
  let bestOverlap = -1;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index < turns.length; index += 1) {
    const bounds = turnBounds(state, turns, index);
    if (bounds === null) continue;
    const overlap = Math.max(
      0,
      Math.min(bounds.bottom, viewportBottom) -
        Math.max(bounds.top, viewportTop),
    );
    let distance = 0;
    if (overlap === 0 && bounds.bottom <= viewportTop) {
      distance = viewportTop - bounds.bottom;
    } else if (overlap === 0) {
      distance = bounds.top - viewportBottom;
    }
    if (
      overlap > bestOverlap ||
      (overlap === bestOverlap && distance < bestDistance)
    ) {
      bestIndex = index;
      bestOverlap = overlap;
      bestDistance = distance;
    }
  }
  return bestIndex;
}

/** Where the turns of the chat's rows stand in a saved picture of them. */
export interface ChatTurnMinimapPicturePlace {
  /** The rows the list holds, as a range of the chat's rows. Empty when the
   *  chat's rows have none of them. */
  readonly sliceRange: { readonly start: number; readonly end: number };
  /** Where a chat row is in the picture, or `null` where it is not drawn. */
  readonly pictureIndex: (rowIndex: number) => number | null;
}

/**
 * Finds the chat's rows in a saved picture by key: the picture can lack rows
 * and draw others in their place, so an index into one says nothing about the
 * other. One per rail. It keeps the last pair's lookup, which every scroll
 * event over the same picture reads.
 */
export function createChatTurnMinimapPicturePlacer(): (
  rows: ReadonlyArray<TranscriptListRow>,
  picture: ReadonlyArray<TranscriptListRow>,
  /** The part of the picture the list holds, `[start, end)`. */
  held: { readonly start: number; readonly end: number },
) => ChatTurnMinimapPicturePlace {
  let last: {
    readonly rows: ReadonlyArray<TranscriptListRow>;
    readonly picture: ReadonlyArray<TranscriptListRow>;
    readonly inRows: ReadonlyMap<string, number>;
    readonly inPicture: ReadonlyMap<string, number>;
  } | null = null;
  return (rows, picture, held) => {
    if (last === null || last.rows !== rows || last.picture !== picture) {
      last = {
        rows,
        picture,
        inRows: new Map(rows.map((row, index) => [row.key, index])),
        inPicture: new Map(picture.map((row, index) => [row.key, index])),
      };
    }
    const { inRows, inPicture } = last;
    const drawn = picture
      .slice(held.start, held.end)
      .flatMap((row) => inRows.get(row.key) ?? []);
    const first = drawn.at(0);
    const end = drawn.at(-1);
    return {
      sliceRange:
        first === undefined || end === undefined
          ? { start: 0, end: 0 }
          : { start: first, end: end + 1 },
      pictureIndex: (rowIndex) =>
        inPicture.get(rows.at(rowIndex)?.key ?? "") ?? null,
    };
  };
}

export const CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS = 200;
const PREVIEW_SOURCE_SCAN_LIMIT = 16_384;
const WHITESPACE_RE = /\s/;

function sliceWholeCodePoints(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text;
  const cut = text.slice(0, maxUnits);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

function collapseWhitespaceUpTo(text: string, maxOut: number): string {
  let out = "";
  let pendingSpace = false;
  const scanLimit = Math.min(text.length, PREVIEW_SOURCE_SCAN_LIMIT);
  for (let index = 0; index < scanLimit; index += 1) {
    const ch = text[index];
    if (WHITESPACE_RE.test(ch)) {
      if (out.length > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      out += " ";
      pendingSpace = false;
    }
    out += ch;
    if (out.length > maxOut + 1) break;
  }
  return out;
}

export function compactChatTurnMinimapPreview(
  text: string | null | undefined,
): string | null {
  if (text === null || text === undefined) return null;
  const compact = collapseWhitespaceUpTo(
    text,
    CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS,
  );
  if (compact.length === 0) return null;
  if (compact.length <= CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS) return compact;
  return `${sliceWholeCodePoints(
    compact,
    CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS,
  ).trimEnd()}…`;
}

/**
 * One rail entry: a human-sent turn, and the row span it covers.
 *
 * `rowIndex` / `endRowIndex` are LIST indexes - what `positionAtIndex` takes -
 * and not transcript ordinals, which on the windowed line differ wherever a
 * renderer policy withheld a row.
 */
export interface ChatTurnMinimapItem extends MinimapListEntry {
  readonly endRowIndex: number;
  readonly messageId: string;
  readonly rowIndex: number;
}

/**
 * Whether the index says an unloaded user row is a service's event. Its `end`
 * can be a service's notice, an answer to a request or a person's message the
 * agent never got, and an older host says nothing: those rows are known once
 * they load.
 */
function isServiceEventEntry({ outside }: RowSkeletonEntry): boolean {
  return outside?.kind === "arrival" && !isWrittenByPerson(outside.category);
}

/**
 * Whether a row is a HUMAN-sent user turn - the only kind the rail lists. A
 * person's reaction is no turn of theirs: it is a mark under a bot's message.
 * Nor is an event a connected service sent, though its row has the user role.
 * Answerable for unhydrated rows too: the skeleton carries `role`,
 * `sentByAgent` and `preview` precisely so the minimap can list a turn whose
 * body has not arrived (see `row-skeleton.ts`).
 */
function isHumanUserRow(row: TranscriptListRow): boolean {
  if (row.kind === "hydrated") {
    const { role, agentSenderInfo, externalMessage } = row.model;
    return (
      role === "user" &&
      agentSenderInfo === null &&
      (externalMessage === undefined ||
        isWrittenByPerson(outsideCategory(externalMessage))) &&
      personReactionOfRow(row.model) === null
    );
  }
  if (row.kind === "fold") return false;
  return (
    row.entry !== null &&
    row.entry.role === "user" &&
    row.entry.sentByAgent !== true &&
    !isServiceEventEntry(row.entry) &&
    !isPersonReactionEntry(row.entry)
  );
}

/**
 * What a row's rail label is made of. With `senderFirst` (a bot's channel or
 * thread, where several people post) a hydrated row leads with its sender's
 * name; a cold row keeps the preview alone, because the skeleton carries no
 * sender.
 */
function chatTurnMinimapLabelText(row: TranscriptListRow): string {
  if (row.kind === "hydrated") return row.model.content;
  if (row.kind === "placeholder") return row.entry?.preview ?? "";
  return "";
}

function chatTurnMinimapLabelSender(
  row: TranscriptListRow,
  senderFirst: boolean,
): string | null {
  return senderFirst && row.kind === "hydrated" ? row.model.senderLabel : null;
}

function chatTurnMinimapLabel(text: string, sender: string | null): string {
  const preview = compactChatTurnMinimapPreview(text) ?? "Untitled message";
  return sender === null ? preview : `${sender}: ${preview}`;
}

/**
 * The sender each hydrated item was labelled with, when the labels lead with
 * one. Cold items carry none: their label is the skeleton's preview alone, and
 * a cold row hydrates only in a range response, which rebuilds the window.
 */
type ChatTurnMinimapSenders = ReadonlyArray<{
  readonly rowIndex: number;
  readonly sender: string | null;
}>;

interface ChatTurnMinimapDerive {
  readonly items: ReadonlyArray<ChatTurnMinimapItem>;
  readonly senders: ChatTurnMinimapSenders;
}

/**
 * One turn as the last derive left it: the inputs its label was made from,
 * and the item. `seen` is the derive that last listed the turn, so turns that
 * left the rows can be dropped.
 */
interface ChatTurnMinimapTurnMemo {
  text: string;
  sender: string | null;
  item: ChatTurnMinimapItem;
  seen: number;
}

/**
 * What one rail remembers between derives, per label mode. A new window
 * re-runs the derive, but most turns in it are the ones the last window had:
 * the same text, the same sender, often the same list indexes. A label costs
 * a whitespace-collapsing pass and a new string per turn, so rebuilding every
 * label for every window made each range answer and each version of a
 * streamed reply cost the whole history. Here an unchanged turn keeps its
 * label, its item object when its indexes hold too, and an unchanged list
 * keeps its array.
 */
interface ChatTurnMinimapTurnMemory {
  /** The label mode this memory serves: each mode keeps its own. */
  readonly senderFirst: boolean;
  readonly turns: Map<string, ChatTurnMinimapTurnMemo>;
  items: ReadonlyArray<ChatTurnMinimapItem>;
  derives: number;
}

/** Navigation follows the original turn order. Several entries can share
 * one on-screen position while a line or a conversation is closed. */
export interface MinimapActivity {
  readonly source: readonly TranscriptListRow[];
  readonly opened: readonly string[];
  readonly targets: ReadonlyMap<string, { readonly line: string }>;
}

function deriveChatTurnMinimapItems(
  rows: ReadonlyArray<TranscriptListRow>,
  memory: ChatTurnMinimapTurnMemory,
  activity: MinimapActivity | undefined,
): ChatTurnMinimapDerive {
  memory.derives += 1;
  const derive = memory.derives;
  const previous = memory.items;
  // Stays `null` while every item so far is the previous array's item at the
  // same position, so an unchanged list allocates no array.
  let items: ChatTurnMinimapItem[] | null = null;
  let count = 0;
  const senders: Array<{ rowIndex: number; sender: string | null }> = [];

  // A turn's span ends where the next one starts.
  const source = activity?.source ?? rows;
  const positions = activity && {
    targets: activity.targets,
    byKey: new Map(rows.map((row, index) => [row.key, index])),
  };
  const position = (at: number): number => {
    if (at === -1) return rows.length;
    if (!positions) return at;
    const key = source[at].key;
    const line = positions.targets.get(key)?.line;
    return positions.byKey.get(key) ?? positions.byKey.get(line ?? key) ?? at;
  };
  let at = nextHumanRowIndex(source, 0);
  while (at !== -1) {
    const next = nextHumanRowIndex(source, at + 1);
    const row = source[at];
    const rowIndex = position(at);
    const endRowIndex = Math.max(rowIndex, position(next) - 1);
    // Positional, not an options object: this runs once per turn per window,
    // and the point of it is to allocate nothing for a turn that held still.
    const item = rememberedTurnItem(memory, row, rowIndex, endRowIndex);
    if (memory.senderFirst && row.kind === "hydrated") {
      senders.push({ rowIndex: at, sender: row.model.senderLabel });
    }
    if (items === null && previous[count] !== item) {
      items = previous.slice(0, count);
    }
    items?.push(item);
    count += 1;
    at = next;
  }

  if (memory.turns.size > count) {
    for (const [key, memo] of memory.turns) {
      if (memo.seen !== derive) memory.turns.delete(key);
    }
  }
  const result: ReadonlyArray<ChatTurnMinimapItem> =
    items ?? (count === previous.length ? previous : previous.slice(0, count));
  memory.items = result;
  return { items: result, senders };
}

function nextHumanRowIndex(
  rows: ReadonlyArray<TranscriptListRow>,
  from: number,
): number {
  for (let index = from; index < rows.length; index += 1) {
    if (isHumanUserRow(rows[index])) return index;
  }
  return -1;
}

/**
 * A turn's item, built only when what it shows moved: a new label only when
 * its text or sender changed, a new item only when the label or its row span
 * did. Marks the turn as listed by this derive.
 */
function rememberedTurnItem(
  memory: ChatTurnMinimapTurnMemory,
  row: TranscriptListRow,
  rowIndex: number,
  endRowIndex: number,
): ChatTurnMinimapItem {
  const text = chatTurnMinimapLabelText(row);
  const sender = chatTurnMinimapLabelSender(row, memory.senderFirst);
  const memo = memory.turns.get(row.key);
  if (memo === undefined) {
    const item = turnItem(
      row.key,
      chatTurnMinimapLabel(text, sender),
      rowIndex,
      endRowIndex,
    );
    memory.turns.set(row.key, { text, sender, item, seen: memory.derives });
    return item;
  }
  if (memo.text !== text || memo.sender !== sender) {
    // A text that compacts to the same label (a whitespace-only edit, or a
    // loaded body whose preview matches its cold row's) keeps the item.
    const label = chatTurnMinimapLabel(text, sender);
    memo.text = text;
    memo.sender = sender;
    if (label !== memo.item.label) {
      memo.item = turnItem(row.key, label, rowIndex, endRowIndex);
    }
  }
  if (
    memo.item.rowIndex !== rowIndex ||
    memo.item.endRowIndex !== endRowIndex
  ) {
    memo.item = turnItem(row.key, memo.item.label, rowIndex, endRowIndex);
  }
  memo.seen = memory.derives;
  return memo.item;
}

function turnItem(
  key: string,
  label: string,
  rowIndex: number,
  endRowIndex: number,
): ChatTurnMinimapItem {
  return { key, label, level: 1, messageId: key, rowIndex, endRowIndex };
}

/**
 * Whether a hydrated item's sender changed since the derive: a bot resolves a
 * member's name after the row first rendered, and that refresh re-renders
 * `messages` while the window keeps its identity. Bounded by the hydrated
 * member posts, and allocation-free, so it can run per token.
 */
function sendersMoved(
  rows: ReadonlyArray<TranscriptListRow>,
  senders: ChatTurnMinimapSenders,
): boolean {
  for (const { rowIndex, sender } of senders) {
    const row = rows[rowIndex];
    if (row.kind !== "hydrated" || row.model.senderLabel !== sender) {
      return true;
    }
  }
  return false;
}

/**
 * What must move for the derive to re-run, beyond the window's own identity.
 *
 * `rows.length` is here because a PLACED row can leave the list without the
 * window changing at all: `rendered` is post-filter, and the pinned-todo pass
 * drops an assistant row whose only segments were lifted into the dock
 * (`transcript-list-rows.ts` documents this as OMITTED, not placeholder'd).
 * That state is decided by the live turn, which folds into `messages` alone -
 * exactly the churn the window's identity is stable across - so the suppression
 * can flip per token while `TranscriptWindow` identity and the trailing
 * unplaced keys both hold still.
 *
 * The items cache LIST indexes (`rowIndex` / `endRowIndex`, see their doc), so
 * reusing a derive across that flip points `positionAtIndex` one row past every
 * turn below the omitted one - the rail's marks slide against the transcript
 * with nothing on screen to explain it.
 *
 * Both halves are bounded: the length is a number, and the unplaced keys are
 * the trailing run only.
 *
 * The fold's state is the third part: an old chat's "Earlier conversation"
 * fold leads the rows, and opening or closing it lists or drops the old rows
 * under the same window. Read from the first row, so it is O(1).
 */
function deriveCacheKey(rows: ReadonlyArray<TranscriptListRow>): string {
  const first = rows.at(0);
  let fold = "none";
  if (first?.kind === "fold") fold = first.open ? "open" : "closed";
  return `${fold}:${rows.length}:${unplacedRowKeys(rows)}`;
}

/**
 * The keys of the rows that own no ordinal - the live turn, pending sends, and
 * records the index has not placed yet.
 *
 * Bounded, and that is the whole reason it exists: `transcriptListRows` appends
 * every ordinal-less row AFTER all the placed ones, so this walks back from the
 * end and stops at the first placed row rather than scanning the transcript.
 */
function unplacedRowKeys(rows: ReadonlyArray<TranscriptListRow>): string {
  let key = "";
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row.ordinal !== null) break;
    key = key.length === 0 ? row.key : `${row.key} ${key}`;
  }
  return key;
}

/**
 * The last derive, per transcript window and per legacy `rows` array.
 *
 * `WeakMap`s, and one slot inside the windowed one, for the same reason
 * `transcript-list-rows.ts` caches placeholders per skeleton: the value is a
 * pure function of the key, it dies with the object it describes, and it needs
 * no invalidation beyond the senders `sendersMoved` re-checks. One slot rather than a map because the key it guards moves
 * only when an unplaced row is added or removed, which is not a churn pattern
 * worth retaining alternatives for.
 *
 * One pair per label mode: the same rail can be asked for either label, and a
 * shared slot would make each evict the other on every token.
 */
interface ChatTurnMinimapDeriveCaches {
  readonly byWindow: WeakMap<
    object,
    {
      readonly key: string;
      readonly opened: readonly string[] | undefined;
      readonly derive: ChatTurnMinimapDerive;
    }
  >;
  readonly byRows: WeakMap<object, ReadonlyArray<ChatTurnMinimapItem>>;
  /** What a miss derives against, so it rebuilds only the turns that moved. */
  readonly memory: ChatTurnMinimapTurnMemory;
}

/**
 * One rail's derive memory. Owned by each mounted rail, never shared: the bots
 * view and the Detailed view read the same window through different
 * projections, so their rows differ under one window, and a cache shared
 * across them hands one view the other's turns and list indexes.
 */
export interface ChatTurnMinimapItemsCache {
  readonly preview: ChatTurnMinimapDeriveCaches;
  readonly senderFirst: ChatTurnMinimapDeriveCaches;
}

export function createChatTurnMinimapItemsCache(): ChatTurnMinimapItemsCache {
  const caches = (senderFirst: boolean): ChatTurnMinimapDeriveCaches => ({
    byWindow: new WeakMap(),
    byRows: new WeakMap(),
    memory: { senderFirst, turns: new Map(), items: [], derives: 0 },
  });
  return { preview: caches(false), senderFirst: caches(true) };
}

/**
 * The rail's turn list, derived at most once per structural change.
 *
 * ## Why this is not `useMemo(..., [rows])`
 *
 * `rows` is rebuilt on every streaming token - `transcriptListRows` is memoized
 * on `[transcriptWindow, messages]` and `messages` moves per token - so keying
 * on it ran a whole-transcript scan, a per-turn object allocation and a
 * per-turn preview compaction dozens of times a second. On a 20k-row chat that
 * is O(history) work on the hottest path in the app, inside the structure
 * introduced to make long chats cheap. It was harmless while the rail listed
 * only hydrated messages, because that set was bounded; teaching it to list
 * COLD turns is exactly what widened the scan to the whole history.
 *
 * ## What the answer actually depends on
 *
 * The `TranscriptWindow` object, and the ordinal-less tail. A block delta - the
 * per-token event - folds into `messages` alone and never touches the window
 * (`applyBufferedDeltas`), so the window's identity is stable across exactly
 * the churn this is avoiding, while every input that CAN change a rail entry
 * moves it:
 *
 * - a row's label, and whether it is a human turn at all, comes from the
 *   skeleton entry for a cold row and from the model for a hydrated one - and a
 *   user row's body changes only by an edit, which arrives as an index
 *   `updated` and rebuilds the window;
 * - which ordinals a renderer policy withholds is decided by the models the
 *   spans hold, and those arrive in range responses, which rebuild the window;
 * - rows the index has not placed are an input the window does not version, so
 *   their keys are compared directly. They are bounded.
 *
 * Two inputs escape the window, not one, and the second is easy to miss
 * because it moves a row the window DOES version: a placed row can be dropped
 * from `rows` outright by the pinned-todo pass, which reads the live turn and
 * therefore moves per token. `deriveCacheKey` carries both, and the fold's
 * state. Which view projected the rows is not in the key: `cache` belongs to
 * one mounted rail, and a view switch mounts a new one.
 *
 * A third escapes it in a bot's channel and threads only: the sender a label
 * leads with is resolved from the bot's member directory as `messages` render,
 * so a name that resolves late re-labels a row the window still holds.
 * `sendersMoved` re-checks the hydrated items' senders on every hit.
 *
 * The legacy line has no window and no ordinals, so it keys on the `rows` array
 * itself - which is exactly the memo this replaced, and bounded there because
 * that line hydrates the whole transcript anyway.
 *
 * ## What a re-derive costs
 *
 * Each range answer makes a new window, and so can each version of a reply
 * while it streams, so a re-derive is frequent too. It walks the rows without
 * allocating and rebuilds only what moved, against the rail's
 * `ChatTurnMinimapTurnMemory`: a label when its turn's text or sender changed,
 * an item when its label or row span did, the array when an item did. A
 * window that changed one turn costs one label, not one per turn in the chat.
 *
 * `senderFirst` labels each item `<sender>: <preview>` (see
 * `chatTurnMinimapLabel`).
 */
export function chatTurnMinimapItems(input: {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly window: TranscriptWindow | null;
  readonly senderFirst: boolean;
  readonly cache: ChatTurnMinimapItemsCache;
  readonly activity?: MinimapActivity;
}): ReadonlyArray<ChatTurnMinimapItem> {
  const { rows, window, senderFirst, cache, activity } = input;
  const caches = senderFirst ? cache.senderFirst : cache.preview;
  if (window === null) {
    const cached = caches.byRows.get(rows);
    if (cached !== undefined) return cached;
    const { items } = deriveChatTurnMinimapItems(rows, caches.memory, activity);
    caches.byRows.set(rows, items);
    return items;
  }
  const key = activity
    ? `${deriveCacheKey(activity.source)}:${String(rows.length)}:${String(activity.targets.size)}`
    : deriveCacheKey(rows);
  const cached = caches.byWindow.get(window);
  if (
    cached !== undefined &&
    cached.key === key &&
    cached.opened === activity?.opened &&
    !sendersMoved(activity?.source ?? rows, cached.derive.senders)
  ) {
    return cached.derive.items;
  }
  const derive = deriveChatTurnMinimapItems(rows, caches.memory, activity);
  caches.byWindow.set(window, { key, derive, opened: activity?.opened });
  return derive.items;
}
