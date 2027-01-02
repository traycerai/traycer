import { FoldClock } from "./activity-fold-motion";
import {
  ActivityReserve,
  glideTarget,
  type FoldExit,
} from "./activity-fold-reserve";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  LegendListReaderAnchor,
  LegendListReaderAnchorHeld,
  LegendListRef,
  LegendListState,
} from "@legendapp/list/react";
import { activityPartTargetKey } from "@/components/courier/outside-fold-open";
import { VIEWPORT_ACTIVE_ANCHOR_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";
import type { AppLogFields } from "@/lib/logger";
import { LIVE_ASSISTANT_ROW_ID } from "@/stores/chats/rendered-messages";
import { SANDBOX_SCROLL_GESTURE_EVENT } from "@/lib/sandbox/bridge-host";
import {
  isUnplacedRowKey,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

/** Matches the library's own strict-edge tolerance (`EDGE_POSITION_EPSILON`
 *  in `@legendapp/list`), so "at the strict bottom" means the same thing on
 *  both sides. */
export const CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX = 1;

/** The class `@legendapp/list` gives the element it sizes to the content,
 *  the scroll node's child. Not exported; the library finds it by this too. */
const LEGEND_LIST_CONTENT_CONTAINER_CLASS = "legend-list-content-container";
const LEGEND_LIST_SCROLL_SETTLED_EVENT = "legend-list-scroller-settled";

function isEndRemainder(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isSettledHeldDetail(
  value: unknown,
): value is LegendListReaderAnchorHeld {
  return (
    typeof value === "object" &&
    value !== null &&
    "generation" in value &&
    typeof value.generation === "number" &&
    "candidate" in value &&
    typeof value.candidate === "number" &&
    Number.isInteger(value.candidate) &&
    value.candidate >= 0 &&
    "key" in value &&
    typeof value.key === "string" &&
    "remainder" in value &&
    isEndRemainder(value.remainder) &&
    "pending" in value &&
    value.pending === false &&
    "refused" in value &&
    value.refused === false
  );
}

interface HeldReaderEvidence {
  readonly remainder: number;
  readonly node: HTMLElement;
  readonly generation: number;
  readonly key: string;
  readonly geometry: ChatTimelineScrollGeometry;
  readonly capture: ChatTimelineReaderAnchorCapture;
  readonly needsRecheck: boolean;
}

interface SuppliedReaderCandidate {
  readonly key: string;
  readonly captureKey: string;
}

function heldReaderMatches(
  held: HeldReaderEvidence | null,
  node: HTMLElement | null | undefined,
  owner: {
    readonly generation: number;
    readonly supplied: number | null;
    readonly capture: ChatTimelineReaderAnchorCapture | null;
  },
): held is HeldReaderEvidence {
  if (
    held === null ||
    held.needsRecheck ||
    node !== held.node ||
    held.generation !== owner.generation ||
    owner.supplied !== owner.generation ||
    held.capture !== owner.capture
  )
    return false;
  const current = readScrollGeometry(held.node);
  return (
    current.scrollTop === held.geometry.scrollTop &&
    current.scrollHeight === held.geometry.scrollHeight &&
    current.clientHeight === held.geometry.clientHeight
  );
}

/** How far reader input can move the view: not at all (toward an edge the
 *  view is already at), a pixel at most (a wheel of under a pixel: the
 *  browser carries the fraction over to the next one), or any distance. */
type ReaderInputReach = "none" | "pixel" | "any";

function readerInputReach(
  mayMove: boolean,
  wheel: WheelEvent | null,
): ReaderInputReach {
  if (!mayMove) return "none";
  return wheel?.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
    Math.abs(wheel.deltaY) < 1
    ? "pixel"
    : "any";
}

type ReaderAnchorTravel =
  | {
      readonly kind: "gesture";
      accountedTop: number | null;
      observedScrollEnd: number | null;
      credited: boolean;
    }
  | { readonly kind: "touch"; lifted: boolean };

export interface ChatTimelineScrollGeometry {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

/**
 * A `display:none` (or not-yet-laid-out) pane reports `scrollTop=
 * scrollHeight=clientHeight=0`. That is UNKNOWN geometry, never a confirmed
 * edge - treating it as "at the bottom" would let a restored free-reading
 * position get silently overwritten the moment the pane becomes visible
 * again.
 */
export function isChatTimelineGeometryMeasurable(
  geometry: ChatTimelineScrollGeometry,
): boolean {
  return geometry.clientHeight > 0;
}

export function isChatTimelineAtStrictBottom(
  geometry: ChatTimelineScrollGeometry,
): boolean {
  return (
    geometry.scrollHeight - geometry.scrollTop - geometry.clientHeight <=
    CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  );
}

/** Where a write that takes the view to the end should land. While the DOM
 *  lags the size the list laid out, its position adjustment holds padding
 *  past the content for a frame, written inline on the content container
 *  (the timeline sets none there itself); an offset inside it paints an
 *  empty viewport. Then the end is the list's own, and the write never
 *  moves the view back from where the list put it. */
export function chatTimelineEndScrollTop(
  list: LegendListRef,
  node: HTMLElement,
): number {
  const end = chatTimelineContentEnd(list, node);
  return isEndPadded(node) ? Math.max(node.scrollTop, end) : end;
}

/** Where the content ends, the list's padding past it left out. The view can
 *  stand beyond it until that padding goes. */
function chatTimelineContentEnd(
  list: LegendListRef,
  node: HTMLElement,
): number {
  const domEnd = Math.max(0, node.scrollHeight - node.clientHeight);
  if (!isEndPadded(node)) return domEnd;
  const listEnd = list.getState().contentLength - node.clientHeight;
  return Math.max(0, Math.min(domEnd, listEnd));
}

function isEndPadded(node: HTMLElement): boolean {
  const content = node.querySelector<HTMLElement>(
    `:scope > .${LEGEND_LIST_CONTENT_CONTAINER_CLASS}`,
  );
  return content !== null && content.style.paddingBottom !== "";
}

/**
 * What moved the view, which decides what a contact's reference owes it.
 *
 *  - `offset`: a write of the offset itself, which the list makes to hold
 *    content still as it grows. The content moved with it, so a reference
 *    measured against the content (a finger's, against its row and the
 *    element on the edge) has already netted it out and must not be moved
 *    again.
 *  - `range`: a write that moves the view only by changing what the scroller
 *    can reach, so the browser clamps it onto the new end. **No content
 *    position moves**, so there is nothing to net against and every
 *    reference owes it, the finger's included.
 */
type ChatTimelineScrollerMoveCause = "offset" | "range";

/** A write to the scroll node, announced as it lands: the offset before and
 *  after it, the end before it, the offset it asked for within the scroll
 *  range, and what moved the view. iOS holds back a write made while a finger
 *  is down and lands it after the lift, so `to` can fall short of
 *  `intended`. */
interface ChatTimelineScrollerMove {
  readonly from: number;
  readonly fromEnd: number;
  readonly to: number;
  readonly intended: number;
  readonly cause: ChatTimelineScrollerMoveCause;
  /** Revealing an answer is a layout adjustment within a held editor. */
  readonly source: "app" | "answer" | "list";
}

/** Dispatched on the scroll node for every write the app or the list makes to
 *  it. `@legendapp/list` (patched) announces each of its own. */
export const CHAT_TIMELINE_SCROLLER_MOVED_EVENT = "legend-list-scroller-moved";

/** Writes a scroll node and announces the write, as the list announces its
 *  own. On the transcript's, the latch reads a movement nobody announced as
 *  the reader's. `intendedTop` is the offset the write asks for. */
export function moveChatTimelineScroller(
  node: HTMLElement,
  intendedTop: number,
  move: () => void,
): void {
  announceScrollerWrite(node, intendedTop, move, "app");
}

export function revealChatTimelineAnswer(node: HTMLElement, top: number): void {
  announceScrollerWrite(
    node,
    top,
    () => {
      node.scrollTop = top;
    },
    "answer",
  );
}

function announceScrollerWrite(
  node: HTMLElement,
  intendedTop: number,
  move: () => void,
  source: "app" | "answer",
): void {
  const from = node.scrollTop;
  const fromEnd = node.scrollHeight - node.clientHeight;
  move();
  const detail: ChatTimelineScrollerMove = {
    from,
    fromEnd,
    to: node.scrollTop,
    intended: Math.max(0, Math.min(intendedTop, fromEnd)),
    // The app writes the offset; only the list changes the range under the
    // view (its end pad), and it says so itself.
    cause: "offset",
    source,
  };
  node.dispatchEvent(
    new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, { detail }),
  );
}

interface LeavingQuestion {
  readonly gap: number;
  readonly blockId: string;
  readonly height: number;
  readonly generation: number;
}

function questionAtEndShrank(
  previous: LeavingQuestion,
  held: HeldReaderEvidence,
): boolean {
  if (
    previous.generation !== held.generation ||
    !isChatTimelineGeometryMeasurable(held.geometry) ||
    !isChatTimelineAtStrictBottom(held.geometry)
  )
    return false;
  const card = held.node.querySelector(
    `[data-block-id="${CSS.escape(previous.blockId)}"] [data-request-card]`,
  );
  if (!card) return false;
  // Another row can shrink in the same layout pass. The card alone must
  // account for the gap the reader left before either change.
  const shrink = previous.height - card.getBoundingClientRect().height;
  return (
    shrink > 0 &&
    previous.gap - shrink <= CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  );
}

const QUESTION_PAGE_LEAVING = "chat-question-page-leaving";

export function announceQuestionPageLeaving(page: Element): void {
  page.dispatchEvent(new Event(QUESTION_PAGE_LEAVING, { bubbles: true }));
}

const CHAT_TIMELINE_APP_REVEAL_EVENT = "chat-timeline-app-reveal";

/** Says, on the element about to be scrolled into view, that the app is
 *  about to move the transcript to reveal it. Dispatched before the
 *  `scrollIntoView` it precedes: a reader's anchor is retired before the
 *  view moves, so nothing holds the view against the reveal. */
export function announceChatTimelineReveal(element: Element): void {
  element.dispatchEvent(
    new Event(CHAT_TIMELINE_APP_REVEAL_EVENT, { bubbles: true }),
  );
}

function wheelRangeContinues(
  before: ChatTimelineScrollGeometry,
  after: ChatTimelineScrollGeometry,
) {
  return (
    before.scrollHeight === after.scrollHeight &&
    before.clientHeight === after.clientHeight &&
    before.scrollTop <= after.scrollTop
  );
}

function maxScrollTop(geometry: ChatTimelineScrollGeometry): number {
  return Math.max(0, geometry.scrollHeight - geometry.clientHeight);
}

/** Where the view rests: iOS reports an elastic overscroll past either edge,
 *  and the browser springs it back by itself. */
function restingScrollTop(geometry: ChatTimelineScrollGeometry): number {
  return Math.max(0, Math.min(geometry.scrollTop, maxScrollTop(geometry)));
}

// Account for the range on every geometry read. A transient clamp can
// precede the report that would otherwise make it look like reader travel.
function accountReaderAnchorRange(
  travel: ReaderAnchorTravel | null,
  geometry: ChatTimelineScrollGeometry | null,
  droppedEndWrite: boolean,
): void {
  if (
    travel?.kind !== "gesture" ||
    travel.credited ||
    geometry === null ||
    !isChatTimelineGeometryMeasurable(geometry)
  )
    return;
  accountReaderAnchorEnd(travel, maxScrollTop(geometry));
  if (droppedEndWrite) travel.accountedTop = restingScrollTop(geometry);
}

function accountReaderAnchorViewportClamp(
  travel: ReaderAnchorTravel | null,
  clampEnd: number,
): void {
  if (travel?.kind !== "gesture" || travel.credited) return;
  const reference = travel.accountedTop;
  if (reference !== null) {
    // The previous content imposed this ceiling even if the live range grew.
    travel.accountedTop = Math.min(reference, clampEnd);
  }
}

function accountReaderAnchorEnd(
  travel: Extract<ReaderAnchorTravel, { kind: "gesture" }>,
  end: number,
): void {
  const previousEnd = travel.observedScrollEnd;
  travel.observedScrollEnd = end;
  const reference = travel.accountedTop;
  if (reference !== null && previousEnd !== null && end < previousEnd) {
    travel.accountedTop = Math.min(reference, end);
  }
}

/** Whether the list may hold the anchor in force while `travel` runs: with no
 *  travel, or one that kept the anchor (a wheel of under a pixel) while the
 *  view stands where it accounts it. Any other travel is moving the view, or
 *  is a touch, under which a write lands only after the lift. */
function travelLeavesAnchorHolding(
  travel: ReaderAnchorTravel | null,
  node: HTMLElement | undefined,
): boolean {
  if (travel === null) return true;
  if (travel.kind !== "gesture" || travel.credited || !node) return false;
  const geometry = readScrollGeometry(node);
  accountReaderAnchorRange(travel, geometry, false);
  const reference = travel.accountedTop;
  return (
    reference !== null &&
    isChatTimelineGeometryMeasurable(geometry) &&
    Math.abs(restingScrollTop(geometry) - reference) <=
      CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  );
}

// Only the native report credits the residual against the accounted offset.
function creditReaderAnchorTravel(
  travel: ReaderAnchorTravel | null,
  resting: number,
): void {
  if (travel?.kind !== "gesture" || travel.credited) return;
  const reference = travel.accountedTop;
  if (reference === null) {
    travel.accountedTop = resting;
    return;
  }
  travel.credited = resting !== reference;
}

function uncreditedTravelClampedToEnd(
  travel: ReaderAnchorTravel | null,
  previous: ChatTimelineScrollGeometry,
  geometry: ChatTimelineScrollGeometry,
): boolean {
  return (
    travel?.kind === "gesture" &&
    !travel.credited &&
    isChatTimelineAtStrictBottom(geometry) &&
    maxScrollTop(geometry) <
      restingScrollTop(previous) - CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  );
}

function gestureAccountedOrigin(
  travel: ReaderAnchorTravel | null,
): number | null {
  return travel?.kind === "gesture" ? travel.accountedTop : null;
}

/** Whether a view stands over the end `write` landed on, or a lower one the
 *  content has shrunk to since, in the viewport the write was made in. A
 *  write's landing can be clamped down that way before the browser drops it;
 *  an end that grew past it is content the write never reached. */
function isEndAtOrBelowLanding(
  write: EndWrite,
  geometry: ChatTimelineScrollGeometry,
): boolean {
  return (
    geometry.clientHeight === write.clientHeight &&
    geometry.scrollHeight - geometry.clientHeight <= write.landedEnd
  );
}

function scrollerMoveSource(
  detail: object,
): ChatTimelineScrollerMove["source"] {
  // The list's own announcements name no source.
  if (!("source" in detail)) return "list";
  return detail.source === "app" || detail.source === "answer"
    ? detail.source
    : "list";
}

function scrollerMoveOf(event: Event): ChatTimelineScrollerMove | null {
  if (!(event instanceof CustomEvent)) return null;
  const detail: unknown = event.detail;
  if (
    typeof detail !== "object" ||
    detail === null ||
    !("from" in detail) ||
    !("fromEnd" in detail) ||
    !("to" in detail) ||
    !("intended" in detail)
  ) {
    return null;
  }
  const { from, fromEnd, to, intended } = detail;
  if (
    typeof from !== "number" ||
    typeof fromEnd !== "number" ||
    typeof to !== "number" ||
    typeof intended !== "number"
  ) {
    return null;
  }
  // Treat moves without an explicit range cause as offset writes.
  const cause: ChatTimelineScrollerMoveCause =
    "cause" in detail && detail.cause === "range" ? "range" : "offset";
  const source = scrollerMoveSource(detail);
  return { from, fromEnd, to, intended, cause, source };
}

/**
 * The browser can clamp scrollTop between two layout changes. A taller
 * viewport meets the old content before rows remeasure. When narrowing a
 * pane, the responsive header can shrink against the old viewport before
 * the shell makes the pane shorter. Neither intermediate layout is observed.
 *
 * Only credit a landing on that exact intermediate end. A different offset
 * still belongs to the reader, and a bounce past the end is not a resize.
 */
function viewportResizeClamp(
  reference: ChatTimelineScrollGeometry,
  geometry: ChatTimelineScrollGeometry,
  readerTravelPending: () => boolean,
): number | null {
  const epsilon = CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
  const grew = geometry.clientHeight > reference.clientHeight + epsilon;
  // If the pane shrank first there was no clamp. A drag can land on
  // the same offset, so let the pending reader movement account for it.
  const shrankAtEnd =
    geometry.clientHeight < reference.clientHeight - epsilon &&
    geometry.scrollHeight < reference.scrollHeight &&
    Math.abs(reference.scrollTop - maxScrollTop(reference)) <= epsilon &&
    !readerTravelPending();
  if (!grew && !shrankAtEnd) return null;
  const end = grew
    ? reference.scrollHeight - geometry.clientHeight
    : geometry.scrollHeight - reference.clientHeight;
  const clamped = Math.max(0, end);
  if (clamped >= reference.scrollTop - epsilon) return null;
  if (Math.abs(geometry.scrollTop - clamped) > epsilon) return null;
  return clamped - reference.scrollTop;
}

export interface ChatTimelineFollowLatch {
  readonly canFoldActivity: () => boolean;
  readonly holdFoldArrival: () => () => void;
  readonly beginActivityFold: (
    node: HTMLElement,
    carried: boolean,
    exit: FoldExit,
  ) => () => void;
  readonly releaseActivityFold: (terminal: boolean) => void;
  /**
   * Reconciles fresh strict-bottom geometry, otherwise re-issues
   * `list.scrollToEnd()` iff the latch currently grants permission. Call this
   * from every real LegendList maintain trigger (data change, item resize,
   * footer/header resize, viewport resize, content-inset change) - never from
   * a component's render body.
   */
  readonly followEndIfPermitted: () => void;
  /** Explicit controller transition (pill click / navigation fallback). */
  readonly setFollowIntent: (isFollowing: boolean) => void;
  /** Replay a prior follow only while the current owner and tail still permit it. */
  readonly requestPassiveReplay: (
    cause: PassiveReplayCause,
    isCurrent: () => boolean,
    onGranted: () => void,
  ) => void;
  /** Cancels any app-owned correction and supersedes a pending LegendList
   *  end command before a real reader gesture. */
  readonly noteReaderGesture: (intent: ChatTimelineReaderGestureIntent) => void;
  readonly isScrollbarPressed: () => boolean;
  /**
   * Holds the view as a finger resting on the transcript does, for a surface
   * the person is reading it through (a tapped message's actions), and
   * returns the release. The hold arms the contact `touchstart` arms; the
   * release ends it as a lift ends a touch, once no finger is down and no
   * other holder remains, so follow resumes exactly as after a still tap.
   * Holders and fingers are counted apart: a finger lifting while held ends
   * nothing, and the last release ends the contact even where a finger's
   * lift went to the holding surface rather than the transcript.
   */
  readonly holdContact: () => () => void;
  /** A handled toward-end key moved nothing at its scroll limit. */
  readonly noteReaderKeyAtEnd: (keyEndScrollTop: number | undefined) => void;
  /** Owns an explicit animated/non-animated "go live" operation. */
  readonly beginOwnedEndNavigation: () => void;
  /** Arms an explicit programmatic navigation to publish free-scrolling only
   *  if its live geometry actually leaves the strict bottom. */
  readonly beginOwnedFreeNavigation: () => void;
  /** Records the strict-bottom `maxScroll` an owned free navigation's latest
   *  command clamped to, or `null` when its target lies above the tail. */
  readonly noteOwnedFreeNavigationTargetEnd: (targetEnd: number | null) => void;
  /** Keep the block at this landing's reading line until the reader moves. */
  readonly completeOwnedFreeNavigation: (
    readingOffsetPx: number | undefined,
  ) => void;
  /** Releases a free navigation cancelled with no landing to decide; whatever
   *  cancelled it decides the view. */
  readonly cancelOwnedFreeNavigation: () => void;
  /** Resolves owned navigation without letting its intermediate reports flap. */
  readonly completeOwnedEndNavigation: (didLandAtEnd: boolean) => void;
  /** Fresh DOM validation for explicit-navigation settle loops. */
  readonly isAtStrictEnd: () => boolean;
  /** Whether an end correction's LegendList `scrollToEnd` is still queued or
   *  in flight - geometry the library has yet to apply. */
  readonly hasPendingEndCorrection: () => boolean;
  /** What turned follow on last, once: the path, the geometry and the holds
   *  at that moment. `null` when nothing has since it was last taken. */
  readonly takeFollowGrant: () => AppLogFields | null;
  /** Routes every native or library scroll report through this authority. */
  readonly observeLiveGeometry: () => void;
  /** Recheck follow at the strict bottom when a turn ends. Pending reader
   *  departures and missing passive proof can still block reattachment. */
  readonly reconcileTurnAtRest: () => void;
  /** Whether the transcript window is voided: automatic correction is held
   *  from the void until its replacement index has returned, except during a
   *  retained-tail pass. */
  readonly setWindowInvalidated: (isInvalidated: boolean) => void;
  /** A commit changed the row shape: automatic correction is held until
   *  `closeStructuralHold`. */
  readonly openStructuralHold: () => void;
  /** A commit in a voided window kept the old last row while the rows around
   *  it changed: the void's hold is lifted until the window is valid again or
   *  `closeStructuralHold`, whichever comes first, so the view can follow
   *  before the commit paints. A structural hold still holds. */
  readonly openRetainedTailPass: () => void;
  /** The frame after that commit's: once the window is not voided either,
   *  the correction the hold kept back is issued once. */
  readonly closeStructuralHold: () => void;
  /** What a reader away from the end was last reading, taken where their
   *  view settled under the owner generation then in force. Read with
   *  `useSyncExternalStore`. */
  readonly readerAnchor: ChatTimelineReaderAnchorSource;
  /** The list was given the anchor taken under `generation`: when the view
   *  next changes hands, the list retires it too (`retireReaderAnchor`). */
  readonly noteReaderAnchorSupplied: (
    generation: number | null,
    candidates: readonly SuppliedReaderCandidate[] | undefined,
    projection: LegendListReaderAnchor | undefined,
  ) => void;
  readonly canHoldReaderAnchor: (generation: number) => boolean;
  /** A restore is about to write the view, which it owns until it lands. */
  readonly noteRestoreIssued: () => void;
  /** A restore landed on its saved position: the reader's anchor is taken
   *  where it put them. */
  readonly noteRestoreLanded: () => void;
  readonly noteRestoreEnded: () => void;
  readonly captureBeforeTranscriptChange: () => void;
  readonly captureBeforeTurnPublication: (
    survives: (id: string) => boolean,
    recordFor: ReadingRecord | null,
  ) => void;
  /** Whether the tile is concealed. A detached reader's scroll reports and
   *  maintenance there neither retire their anchor, take one, nor follow:
   *  nothing the reader did moved that view. */
  readonly setConcealed: (concealed: boolean) => void;
}

/** A row on screen when a reader's anchor was taken: named by what a
 *  re-index keeps, the host row id and, for a later slice of a long turn,
 *  the text segment the slice starts at; and its top, down from the
 *  viewport's. */
interface ChatTimelineReaderAnchorRow {
  /** A part that survives rekeying a synthetic line or preview on prepend. */
  readonly activity?: {
    readonly key: string;
    readonly suffix: string;
  };
  readonly rowId: string;
  readonly segmentId: string | null;
  readonly screenTop: number;
}

type ReadingRecord = (
  rowId: string,
  blockId: string,
  head: string,
) => string | null;

/** Where the reader was reading: the row the reading line falls in, the block
 *  at that line inside it with the first characters of its text, and that
 *  block's top (the line's, when the row has no block there) in the row and
 *  down from the viewport's top; and the row's width, which laid that block
 *  out where it is in the row. */
interface ChatTimelineReaderAnchorReading {
  /** Assigned at a turn publication, before the old row can disappear. */
  readonly recordId?: string | null;
  readonly localBlockId?: string | undefined;
  readonly holdRowTop?: true;
  readonly row: ChatTimelineReaderAnchorRow;
  readonly element: Element | null;
  readonly blockId: string | null;
  readonly head: string;
  readonly occurrence?: number;
  readonly offsetInRow: number;
  readonly screenOffset: number;
  readonly rowWidth: number;
}

interface ReaderView {
  readonly focused: boolean;
  readonly index: ReadonlyMap<string, number>;
}

export interface ChatTimelineReaderAnchorCapture {
  /** The last drawn order and viewport before a late change of view. */
  readonly view?: ReaderView & { readonly top: number };
  /** The owner generation it was taken under. */
  readonly generation: number;
  /** Null when the reading line falls on no row a re-index keeps. */
  readonly reading: ChatTimelineReaderAnchorReading | null;
  /** Every such row on screen, top down. */
  readonly rows: ReadonlyArray<ChatTimelineReaderAnchorRow>;
}

interface ChatTimelineReaderAnchorSnapshot {
  readonly detached: boolean;
  /** Null until the reader's view has settled after the view last changed
   *  hands, and while they follow. */
  readonly capture: ChatTimelineReaderAnchorCapture | null;
}

export interface ChatTimelineReaderAnchorSource {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ChatTimelineReaderAnchorSnapshot;
}

export type ChatTimelineReaderScrollDirection =
  | "away-from-end"
  | "toward-end"
  | "indeterminate";

export interface ChatTimelineReaderGestureIntent {
  /** Distance requested by a keyboard step, before the browser clamps it. */
  readonly stepPx?: number;
  /** Instant downward keys stop at the content end, before temporary list padding. */
  readonly keyEndScrollTop?: number | undefined;
  readonly direction: ChatTimelineReaderScrollDirection;
  readonly freezeInFlightScroll: boolean;
  readonly publishesReaderPosition: boolean;
}

/**
 * A gesture as the latch reports it onward: the intent it was given, and what
 * only the latch can say about it - whether the viewport could answer it. The
 * intent cannot carry that, because the callers that raise one (a wheel, a
 * key, a pointer) know what the reader asked for and not where the view
 * stands.
 */
export interface ChatTimelineReaderGesture extends ChatTimelineReaderGestureIntent {
  /**
   * False when the view could not move the way the gesture asked - a wheel up
   * at the top, one toward the end at the strict bottom - so it left the
   * reader exactly where they already were. True when the geometry could not
   * be measured: it cannot prove a no-op.
   */
  readonly viewportCanAnswer: boolean;
  readonly listCommandAlreadyCancelled?: true;
}

function readerGestureReport(
  intent: ChatTimelineReaderGestureIntent,
  viewportCanAnswer: boolean,
  listCommandAlreadyCancelled: boolean,
): ChatTimelineReaderGesture {
  return {
    ...intent,
    viewportCanAnswer,
    ...(listCommandAlreadyCancelled
      ? { listCommandAlreadyCancelled: true }
      : {}),
  };
}

/** How long the space a fold leaves takes to close when no row fills it. */
const ACTIVITY_FOLD_RELEASE_MS = 300;
/** The latest end of the glide to the next row, however much it grows. */
const ACTIVITY_FOLD_GLIDE_MS = 200;

// Paying for the arrival may synchronously commit another size update.
function guardFoldCommit(commit: () => void) {
  let paying = false;
  return () => {
    if (paying) return;
    paying = true;
    try {
      commit();
    } finally {
      paying = false;
    }
  };
}

// Round the absolute visible height, not each change. A strip that leaves
// and comes back has covered nothing unless the browser actually clamped.
function visibleHeight(node: HTMLElement) {
  const inset = node.style.getPropertyValue("--transcript-end-inset");
  return node.clientHeight - Math.round(Number.parseFloat(inset) || 0);
}

function accountVisibleRange(
  reference: ChatTimelineScrollGeometry,
  geometry: ChatTimelineScrollGeometry,
  fold: ActivityFold | null,
  pending: () => boolean,
) {
  let delta = viewportResizeClamp(reference, geometry, pending);

  if (fold) {
    const height = visibleHeight(fold.node);
    const uncovered = height - fold.observedHeight;
    fold.observedHeight = height;
    // A dock change can clamp the view without changing clientHeight.
    // Only an exact landing on the exposed edge proves a range change.
    if (uncovered > 0 && !pending()) {
      const edge = Math.max(0, maxScrollTop(reference) - uncovered);
      if (geometry.scrollTop === edge && edge < reference.scrollTop)
        delta = edge - reference.scrollTop;
      if (delta !== null)
        fold.paidHeight = Math.min(height, fold.paidHeight - delta);
    }
  }
  return delta;
}

interface ActivityFold {
  paidHeight: number;
  observedHeight: number;
  recheck?: () => void;
  readonly node: HTMLElement;
  readonly end: (transfer: boolean) => void;
  readonly retainClearance: (list: LegendListRef) => void;
  readonly budget: ActivityReserve;
  readonly commit: () => void;
  readonly getList: () => LegendListRef;
  readonly wake: () => void;
  readonly exits: Set<AbortController>;
  readonly close: () => void;
  readonly pause: () => void;
}

interface ActiveEndCorrection {
  fold?: ActivityFold;
  readonly generation: number;
  readonly readerGestureGeneration: number;
  attempts: number;
  animationFrameId: number | null;
}

/** A write of the app's or the list's that landed the view on the end: where
 *  the view stood before it, the end it landed on, and the viewport it was
 *  made in. */
interface EndWrite {
  readonly fromScrollTop: number;
  readonly landedEnd: number;
  readonly clientHeight: number;
}

/** The offset iOS WebKit put the view back at by dropping an end write, and
 *  the viewport it did so in. */
interface HeldOffset {
  readonly scrollTop: number;
  readonly clientHeight: number;
}

interface ListRowTop {
  readonly key: string;
  readonly top: number;
  /** How many rows the list held. A row the list no longer names is still
   *  the row standing last when the count has not changed - a turn re-keyed
   *  in place - and is a row the list has replaced when it has. */
  readonly rowCount: number;
}

/** What the list can say about the size of the row a lift recorded. Three
 *  answers, and `readerEndShift` compares them for equality, so they must
 *  stay distinct:
 *
 *  - a number: the list has measured that row, and this is its size;
 *  - `undefined`: the list has never measured it, so it has none to give.
 *    `sizeAtIndex` reads `sizesKnown`, which holds measured rows only, and
 *    does not fall back to the estimate the row is laid out with;
 *  - `null`: the row the lift recorded is neither the row standing last nor
 *    a turn re-keyed in place, so no row here is the one to size.
 *
 *  Collapsing `undefined` into `null` would make a lift whose row was never
 *  measured compare equal once the transcript grows past it, admitting an
 *  arrival at an end that may have moved. */
type UnreadRowSize = number | null | undefined;

/** What a gesture's end is tracked by: the block of the content it was
 *  thrown at, or the row that content sits in. Shared by the momentum a
 *  lift records and the candidate a toward-end gesture arms, which read it
 *  the same way (`readerEndShift`). */
interface ReaderEndTracking {
  /** The content end at input. Growth below the tracked block must not
   *  move the destination of a gesture already in flight. */
  readonly targetContentEnd: number;
  readonly wheelEnds?: readonly number[];
  readonly tailBlock: TailBlock | null;
  readonly lastRow: ListRowTop | null;
  /** How tall the list held `lastRow` when there was no tail block to
   *  capture, and null when there was one. A row that is no longer this
   *  tall has moved the end by an amount nothing can read back. */
  readonly unreadRowSize: UnreadRowSize;
}

interface ReaderEndCandidate {
  readonly keyStep: boolean;
  /** A remeasurement invalidated the old target before the step landed. */
  readonly lostRow?: true;
  readonly shorterBottom?: number;
  readonly stepPx: number | undefined;
  readonly readerGestureGeneration: number;
  readonly viewportAtGesture: number;
  readonly scrollTopAtGesture: number;
  /** Null when the last row at the gesture was only a slice boundary. */
  readonly end: ReaderEndTracking | null;
  /** The reader reached the strict bottom while a recovering transcript held
   *  reattachment off; the settle that lifts the hold lets them follow. */
  readonly reached: boolean;
}

/** The end a lifted finger's momentum can reach, and the lift it travels
 *  from. The two are read in different ways because the list moves them in
 *  different ways. */
interface ReaderMomentumEnd {
  /** Null when the actual chat end was outside the slice at lift. */
  readonly end: ReaderEndTracking | null;
  /** Where the view stood at the lift, carried with every announced write
   *  since (`noteScrollerMoved`), so it stays an offset this view can be
   *  read against. Momentum travels from the lift toward the end: a view
   *  standing where it was lifted has not travelled, however the end moved
   *  to meet it. */
  readonly liftScrollTop: number;
}

/** The offset that reaches content standing `contentEnd` down the transcript,
 *  for a view of this height. Held apart from the content because a view can
 *  change height under a reader on its way there - a keyboard opening, a
 *  phone browser's chrome collapsing as the finger flings - which moves every
 *  offset without moving a row. */
function endScrollTopOf(
  contentEnd: number,
  geometry: ChatTimelineScrollGeometry,
  shift: number,
): number {
  return Math.max(0, contentEnd + shift - geometry.clientHeight);
}

type ArmedReaderDeparture =
  | {
      readonly source: "gesture";
      readonly direction: ChatTimelineReaderScrollDirection;
      /** False when fresh issue-time geometry proves this gesture cannot move
       *  in its requested direction (for example, wheel-up at scrollTop=0
       *  where the ledger had it, `readerGestureMayMove`). */
      readonly blocksAutomaticCorrection: boolean;
      /** Live geometry at the gesture's event, carried with every announced
       *  write since (`noteScrollerMoved`); null when unmeasurable. Its own
       *  movement is measured from here. */
      readonly geometryAtGesture: ChatTimelineScrollGeometry | null;
      /** The element a wheel was over; null for any other gesture. A nested
       *  scroller holding it may own the wheel's whole sequence. */
      readonly wheelTarget: Element | null;
      /** A wheel or relayed frame gesture away from the end: while it
       *  blocks correction, the tail moving away from the reader is their
       *  departure (`followEndIfPermitted`). */
      readonly departsOnGrowth: boolean;
    }
  | { readonly source: "owned-navigation" }
  | {
      /** A finger is on the transcript. Armed at `touchstart`, released at
       *  `touchend`/`touchcancel`, and never by a pointer edge or a strict-
       *  bottom report: iOS WebKit stops delivering `touchmove` (and fires
       *  `pointercancel` at once) when its native pan owns the touch, so the
       *  contact itself is the only reader evidence the page can count on. */
      readonly source: "touch";
      /** Fresh `scrollTop` at contact, or at the latest report the finger
       *  moved a following reader toward the end: the finger's next step is
       *  measured from here. A report that did not move past it is a tap. */
      readonly scrollTopAtStep: number;
      /** A row that started below the viewport's top edge at that step, or
       *  the last row, with its top where the list placed it
       *  (`placedRowTop`): the list moves it with any growth above it that
       *  it compensates, so the finger's movement is the view's net of it. */
      readonly rowAtStep: ListRowTop | null;
      /** The element at the viewport's top edge at that step: the list's
       *  compensation holds it still on screen, so only the finger moves it. */
      readonly edgeAtStep: EdgeMark | null;
    }
  | null;

/** One immediate issue plus four measured reissues, each after two frames.
 *  Exhaustion ends only the current correction burst; reader intent is never
 *  inferred from a layout operation failing to settle inside this window. */
export const CHAT_TIMELINE_FOLLOW_CORRECTION_MAX_ATTEMPTS = 5;

interface ChatTimelineFollowLatchOptions {
  readonly readerView?: ReaderView | undefined;
  /** Whether the current reader anchor and rendered transcript prove the tail. */
  readonly isPassiveReattachProven?: (anchorKey: string) => boolean;
  readonly onFollowIntentChange: ((isFollowing: boolean) => void) | undefined;
  readonly onReaderGesture:
    | ((gesture: ChatTimelineReaderGesture) => void)
    | undefined;
  readonly isCorrectionSuppressed: (() => boolean) | undefined;
  readonly resolveSuppressedEndLanding: (() => boolean) | undefined;
  /**
   * True while the transcript is structurally recovering (a void, a carried
   * skeleton, a key-sequence commit whose layout has not settled). Its
   * strict-bottom landings are the list's, not the reader's, so they must not
   * grant follow to a detached reader. Reader evidence - a touch reaching the
   * tail, a reader end candidate, explicit go-live - still grants, and a
   * reader already following is unaffected, which is what separates this from
   * `isCorrectionSuppressed`.
   */
  readonly isReattachSuppressed: (() => boolean) | undefined;
  /**
   * True while the list holds a slice of the transcript that ends before its
   * latest row (`transcript-row-slice.ts`). The list's bottom is then not the
   * transcript's, so nothing grants follow, explicit go-live included: the
   * owner moves the slice to the tail before it asks for the end. A reader
   * who reaches the list's bottom is the slice's to extend.
   */
  readonly isTailOutsideList: (() => boolean) | undefined;
  /**
   * Reader input `onReaderGesture` does not report: a touch contact, a Tab
   * that moves focus into the transcript, or a movement of the view nobody
   * announced. The host drops what it was about to move the view for (a
   * block reveal still waiting for its row).
   */
  readonly onReaderContact: (() => void) | undefined;
}

type ChatTimelineFollowGrantCause =
  | "explicit"
  | "owned-end-navigation"
  | "owned-end-navigation-landed"
  | "free-navigation-landed-at-end"
  | "strict-bottom-report"
  | "strict-bottom-maintenance"
  | "reader-wheel-at-end"
  | "reader-key-at-end"
  | "reader-end-candidate"
  | "reader-momentum-arrival"
  | "reader-end-reached-before-settle"
  | "typed-field-left"
  | PassiveReplayCause;

type PassiveReplayCause = "visibility-replay" | "saved-anchor-gone";

function strictEndArrival(observed: boolean, momentum: boolean): boolean {
  return observed || momentum;
}

function strictEndCause(
  fallback: "strict-bottom-report" | "strict-bottom-maintenance",
  momentum: boolean,
): ChatTimelineFollowGrantCause {
  return momentum ? "reader-momentum-arrival" : fallback;
}

function strictReaderGrantCause(
  arrived: boolean,
  cause: ChatTimelineFollowGrantCause,
): ChatTimelineFollowGrantCause {
  if (!arrived || cause === "reader-momentum-arrival") return cause;
  return "reader-end-candidate";
}

function isPassiveFollowCause(cause: ChatTimelineFollowGrantCause): boolean {
  return (
    cause === "strict-bottom-report" ||
    cause === "strict-bottom-maintenance" ||
    cause === "visibility-replay" ||
    cause === "saved-anchor-gone"
  );
}

function isDetachedPassiveGrant(
  following: boolean,
  cause: ChatTimelineFollowGrantCause,
): boolean {
  return !following && isPassiveFollowCause(cause);
}

function deferRecoveryReattach(
  owned: boolean,
  touch: boolean,
  following: boolean,
  suppressed: (() => boolean) | undefined,
): boolean {
  return !owned && !touch && !following && suppressed?.() === true;
}

function readerReachedStrictEnd(input: {
  readonly touch: boolean;
  readonly traveled: boolean;
  readonly candidateArrived: boolean;
}): boolean {
  return input.touch || input.traveled || input.candidateArrived;
}

function deferredReaderArrival(input: {
  readonly traveled: boolean;
  readonly candidate: ReaderEndCandidate | null;
  readonly geometry: ChatTimelineScrollGeometry;
  readonly arm: ArmedReaderDeparture;
  readonly list: LegendListRef | null;
  readonly generation: number;
  readonly candidateArrived: boolean;
}): ReaderEndCandidate | null {
  const arrived = input.traveled
    ? readerEndCandidateFor({
        direction: "toward-end",
        geometry: input.geometry,
        arm: input.arm,
        list: input.list,
        tailOutside: false,
        readerGestureGeneration: input.generation,
      })
    : input.candidate;
  return input.traveled || input.candidateArrived
    ? reachedReaderEnd(arrived, input.generation)
    : arrived;
}

// Programmatic navigation is the one gesture that does not freeze, and it is
// not the reader's input.
function noteReaderInputTime(
  lastReaderInputAt: { current: number | null },
  intent: ChatTimelineReaderGestureIntent,
): void {
  if (intent.freezeInFlightScroll) {
    lastReaderInputAt.current = performance.now();
  }
}

function readScrollGeometry(node: HTMLElement): ChatTimelineScrollGeometry {
  return {
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  };
}

function readerInputGeometry(
  node: HTMLElement,
  keyEndScrollTop: number | undefined,
): ChatTimelineScrollGeometry {
  if (keyEndScrollTop === undefined) return readScrollGeometry(node);
  return {
    scrollTop: node.scrollTop,
    scrollHeight: keyEndScrollTop + node.clientHeight,
    clientHeight: node.clientHeight,
  };
}

function sameScrollGeometry(
  a: ChatTimelineScrollGeometry,
  b: ChatTimelineScrollGeometry,
): boolean {
  return (
    a.scrollTop === b.scrollTop &&
    a.scrollHeight === b.scrollHeight &&
    a.clientHeight === b.clientHeight
  );
}

function armBlocksAutomaticCorrection(arm: ArmedReaderDeparture): boolean {
  if (arm === null) return false;
  if (arm.source === "gesture") return arm.blocksAutomaticCorrection;
  return true;
}

type ReaderGestureArm = Extract<
  NonNullable<ArmedReaderDeparture>,
  { readonly source: "gesture" }
>;

/** A wheel or relayed frame gesture away from the end still awaiting its
 *  scroll: the tail moving away from its reader is their departure. */
function armDepartsOnGrowth(
  arm: ArmedReaderDeparture,
): arm is ReaderGestureArm {
  return (
    arm?.source === "gesture" &&
    arm.blocksAutomaticCorrection &&
    arm.departsOnGrowth
  );
}

/** A gesture away from the end whose scroll may still land. Following its
 *  reader would retire the arm (`setFollowIntent`), and that scroll would
 *  then read as the list's and be corrected. A gesture toward the end is
 *  the reader asking for it. */
function armAwaitsScrollAway(
  arm: ArmedReaderDeparture,
): arm is ReaderGestureArm {
  return (
    arm?.source === "gesture" &&
    arm.blocksAutomaticCorrection &&
    arm.direction === "away-from-end"
  );
}

/** A scrollbar press still held. It publishes a reading position but no
 *  direction, so `canReaderGestureMove` reports it movable and it always
 *  blocks correction: the flag would say nothing here, and the direction is
 *  what names the contact. */
function armHoldsPressContact(
  arm: ArmedReaderDeparture,
): arm is ReaderGestureArm {
  return arm?.source === "gesture" && arm.direction === "indeterminate";
}

/** Whether a scrollbar press stands after this intent.
 *
 *  A pointer contact is the only intent with no direction of its own, so it
 *  both names a press beginning and ends whichever stood before it: one on the
 *  scroller publishes a reading position and holds its button down, while any
 *  other contact - or an owned navigation - says the last press is over. A
 *  directional intent, a key or a wheel, leaves the press as it was, because
 *  the button is still down through them. */
function pressStandsAfterIntent(
  intent: ChatTimelineReaderGestureIntent,
  pressStands: boolean,
): boolean {
  if (intent.direction !== "indeterminate") return pressStands;
  return intent.publishesReaderPosition;
}

/** Whether a gesture intent replaces the contact standing before it.
 *
 *  A touch contact outlives every intent during it: neither a delivered
 *  `touchmove` nor a pointer preflight ends it. Replacing it with a gesture
 *  arm would let a strict-bottom report release that arm, leaving the rest of
 *  the contact - which iOS may deliver as bare scroll reports - unprotected.
 *  Only the lift ends the contact.
 *
 *  A held press outlives an intent that cannot move the view. The button is
 *  still down, and a key that moves nothing at the edge is not the reader
 *  letting go of it: at the end a toward-end key steps nowhere, so it leaves
 *  no report to judge the press by. Replacing the press's arm there drops it -
 *  toward the end `readerGestureArm` returns none at all while follow holds -
 *  and the drag that follows then reads as layout-owned, its report correcting
 *  the view away from where the press stands. An intent that can move the view
 *  is the reader's own movement, and takes the arm as any gesture does. */
function intentReplacesArm(
  arm: ArmedReaderDeparture,
  blocksAutomaticCorrection: boolean,
): boolean {
  if (arm?.source === "touch") return false;
  return !(armHoldsPressContact(arm) && !blocksAutomaticCorrection);
}

/** The arm a gesture outside a touch contact leaves: none for one that
 *  publishes no reading position, or that continues follow. */
function readerGestureArm(
  intent: ChatTimelineReaderGestureIntent,
  continuesFollow: boolean,
  blocksAutomaticCorrection: boolean,
  geometryAtGesture: ChatTimelineScrollGeometry | null,
): ArmedReaderDeparture {
  if (!intent.publishesReaderPosition || continuesFollow) return null;
  return {
    source: "gesture",
    direction: intent.direction,
    // Unknown/hidden geometry cannot safely prove a no-op. When it is
    // measurable, an edge-directed gesture that cannot move must not strand
    // follow if no native scroll event is emitted.
    blocksAutomaticCorrection,
    geometryAtGesture,
    wheelTarget: null,
    departsOnGrowth: false,
  };
}

/** The view's distance from the end at its resting offset: an elastic
 *  overscroll and its spring back are no movement. */
function distanceFromEnd(geometry: ChatTimelineScrollGeometry): number {
  return (
    geometry.scrollHeight - geometry.clientHeight - restingScrollTop(geometry)
  );
}

/**
 * Whether strict-bottom geometry ends a gesture's arm: one that cannot move
 * the view, one whose own movement it shows - the view moved up from where
 * the gesture began and away from the end, without leaving the edge's
 * epsilon (`gestureScrollLanded`; announced writes carry where it began).
 * Nothing else is the gesture's: a clamp lowers the offset with the end,
 * growth moves the end alone, and a report queued by an earlier write,
 * or one that comes before a smooth scroll's first frame, has not moved the
 * view at all. No strict-bottom report tells a wheel whose movement the end
 * came up to absorb from one that has not moved yet: the browser applies a
 * wheel's delta to the offset of the frame it lands in, after any clamp. A
 * movable gesture with no such evidence keeps its arm until its scroll
 * reports (for a free reader, a report that shows it landed:
 * `noteFreeReportAway`), the tail grows away from a wheel's reader (their
 * departure), a nested scroller it was latched to ends its scroll
 * (`gestureScrollEndUnblocks`), a press's own pointer release ends it
 * (`completePointerPreflight`), the turn rests after a report has followed
 * it (`reconcileTurnAtRest`), or the next reader input replaces it: a
 * browser that scrolls a wheel frames after its event has no bound to wait
 * out.
 */
function strictBottomReleasesGestureArm(
  arm: ArmedReaderDeparture,
  geometry: ChatTimelineScrollGeometry,
): boolean {
  if (arm?.source !== "gesture") return false;
  if (!arm.blocksAutomaticCorrection) return true;
  return gestureScrollLanded(arm, geometry);
}

/** Whether the view stands where a gesture away from the end moves it:
 *  above its offset at the gesture, at resting offsets. Off the end that is
 *  the gesture's: the list's and the app's writes carry the offset, and a
 *  clamp only ever lands a view on the end, so the end coming toward the
 *  reader meanwhile (a pad dropping, a row below collapsing) changes
 *  nothing. On the end a clamp lowers the offset with the end, so the view
 *  must also stand farther from it than at the gesture. */
function gestureScrollLanded(
  arm: ReaderGestureArm,
  geometry: ChatTimelineScrollGeometry,
): boolean {
  const start = arm.geometryAtGesture;
  if (start === null) return false;
  if (restingScrollTop(geometry) >= restingScrollTop(start)) return false;
  return (
    !isChatTimelineAtStrictBottom(geometry) ||
    distanceFromEnd(geometry) > distanceFromEnd(start)
  );
}

/** A gesture's geometry with an announced write applied: its offset moves
 *  with the view, and its distance from the end stays the reader's. */
function geometryMovedBy(
  geometry: ChatTimelineScrollGeometry,
  delta: number,
): ChatTimelineScrollGeometry {
  return {
    ...geometry,
    scrollTop: geometry.scrollTop + delta,
    scrollHeight: geometry.scrollHeight + delta,
  };
}

/**
 * The geometry a later clamp is recognised against, moved by an announced
 * write. Not where the view IS - where the view would be from everything this
 * latch knows about, so that a movement it does not know about is still there
 * to be found as the difference between the two.
 *
 * The content height has to come out exactly, because it is what the clamp is
 * predicted from. An OFFSET write moved the content with the view, by as much.
 * A RANGE move took content away, and `fromEnd` and `to` are both ends measured
 * in the same viewport, so their difference is exactly how much - which is more
 * than the view moved whenever the view sat below the old end. Taking the
 * view's own delta for the content's there would overstate the height left, and
 * an overstated height predicts the clamp at the reference offset itself, which
 * reads as no clamp at all and charges the drop to the reader.
 */
function geometryAfterAnnouncedMove(
  geometry: ChatTimelineScrollGeometry,
  move: ChatTimelineScrollerMove,
): ChatTimelineScrollGeometry {
  const delta = move.to - move.from;
  if (move.cause === "offset") return geometryMovedBy(geometry, delta);
  return {
    ...geometry,
    scrollTop: geometry.scrollTop + delta,
    scrollHeight: geometry.scrollHeight - (move.fromEnd - move.to),
  };
}

/**
 * Whether an indeterminate gesture arm still holds its reader's follow: a
 * press (the scrollbar's) that has not scrolled yet. It arms before anything
 * moves, and the press itself says nothing about which way it will go, so
 * only its own scroll landing makes a view off the end the reader's. While it
 * blocks correction, a row that grows or an end pad that opens moves the end
 * alone and leaves the view behind it; departing on that would detach a
 * reader who never moved, whose intent is still the tail.
 *
 * With no measurable offset at the press there is nothing to measure against,
 * and the report is the first moment the reader's position is known: it
 * departs, as any gesture's backstop does.
 */
function indeterminateArmHoldsFollow(
  arm: ReaderGestureArm,
  geometry: ChatTimelineScrollGeometry,
): boolean {
  return (
    arm.direction === "indeterminate" &&
    arm.geometryAtGesture !== null &&
    !gestureScrollLanded(arm, geometry)
  );
}

/**
 * Where a press stands after this observation, or null while it stands where
 * it already did. The press is measured a step at a time, as a finger is
 * (`touchStep`), and this is what ends a step: the offset it is measured from
 * becomes this one, and its landing is measured from there.
 *
 * Two ways, each with its own answer, because each knows a different thing:
 *
 *  - The view stands past that offset, toward the end. The view really is
 *    there, so that is where the press stands, and a step away from it is
 *    the reader leaving it - which is what a single measurement from the
 *    first offset cannot see: a press that drags to the end and back has
 *    returned to the very offset it pressed at. An announced write is not
 *    one of these; it carries the offset along with the view
 *    (`noteScrollerMoved`).
 *  - The end has fallen below that offset - an end pad dropping, a row below
 *    collapsing, a pane growing. The browser brings the view down with it
 *    without announcing it, and an offset past the end is one the view can
 *    no longer hold, so keeping it would read the clamp as the press's own
 *    scroll the moment the end grew back. But a clamp only ever lands the
 *    view ON the end, so the press stands at the new end and no lower: a
 *    view below it in the same observation - one report carries the frame's
 *    whole movement, the reader's drag with the pad's drop - is the press's
 *    own scroll, and taking the view here would swallow it and yank them
 *    back to the tail.
 *
 * Ending a step departs nothing by itself. A press dragging toward the tail
 * is asking for it, and one that stops short never steps away again, so the
 * release follows it there.
 */
function pressArmReferenceAfter(
  arm: ReaderGestureArm,
  geometry: ChatTimelineScrollGeometry,
): ChatTimelineScrollGeometry | null {
  const start = arm.geometryAtGesture;
  if (start === null) return null;
  const reference = restingScrollTop(start);
  const epsilon = CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
  if (restingScrollTop(geometry) > reference + epsilon) return geometry;
  const end = Math.max(0, geometry.scrollHeight - geometry.clientHeight);
  if (reference > end + epsilon) return { ...geometry, scrollTop: end };
  return null;
}

/**
 * Whether a `scrollend` ends a blocking wheel arm's wait for its scroll: one
 * from a nested scroller holding the wheel's target. The browser latched the
 * wheel's sequence to that scroller, which reached its edge, so the
 * transcript never moves for it. The transcript's own `scrollend` says
 * nothing of the kind: a clamp ahead of a smooth scroll's first frame ends
 * with one too.
 *
 * The arm then stops blocking correction but stays: a later report off the
 * end is still the reader's.
 */
function gestureScrollEndUnblocks(
  arm: ArmedReaderDeparture,
  target: EventTarget | null,
  scrollNode: HTMLElement,
): boolean {
  if (arm?.source !== "gesture" || !arm.blocksAutomaticCorrection) {
    return false;
  }
  return nestedScrollEndHoldsWheel(target, scrollNode, arm.wheelTarget);
}

/** Whether a `scrollend` is a nested scroller's that holds the element a
 *  wheel was over: that scroller owned the wheel's sequence, and it is over. */
function nestedScrollEndHoldsWheel(
  target: EventTarget | null,
  scrollNode: HTMLElement,
  wheelTarget: Element | null,
): boolean {
  return (
    target !== scrollNode &&
    target instanceof Element &&
    wheelTarget !== null &&
    scrollNode.contains(target) &&
    target.contains(wheelTarget)
  );
}

/** A departure published ahead of the report of the gesture that made it,
 *  with the element a wheel was over when a wheel made it. */
type DepartureAwaitingReport = { readonly wheelTarget: Element | null } | null;

/** Whether `target` is an element whose box lies wholly inside the scroll
 *  node's viewport: the browser scrolls the transcript to focus it only when
 *  it does not. */
function isInFullView(
  target: EventTarget | null,
  scrollNode: HTMLElement,
): boolean {
  if (!(target instanceof Element) || !scrollNode.contains(target)) {
    return false;
  }
  const box = target.getBoundingClientRect();
  const top = scrollNode.getBoundingClientRect().top + scrollNode.clientTop;
  return box.top >= top && box.bottom <= top + scrollNode.clientHeight;
}

/** What the latch keeps of the text field in the transcript that last took
 *  the caret. Never the field: it can be a secret's, and must go from memory
 *  with its card. */
interface TypedField {
  /** The request card the field answers, or the field itself when it is in
   *  none. The person is done with the field once this leaves the page. */
  readonly owner: WeakRef<Element>;
  /** The content below it when it took the caret, or when the reader last
   *  started to follow (`contentBelowField`). Taking the caret in a held view,
   *  only what fits below it in the view. */
  readonly contentBelowPx: number;
  /** The same at the last write that left the view at the end. Its card can
   *  settle by a pixel after the field takes the caret, which is no reply. */
  readonly shownBelowPx: number;
  /** What the list lays out below it, read at the same time. */
  readonly listedBelow: ListedBelow | null;
  /** Follow stopped to keep it in place, and the reader has not moved the
   *  view since. */
  readonly held: boolean;
}

/** The Deny form takes focus as it opens, before the list measures its taller
 * row. Include that growth in the baseline so the buttons below the field
 * don't look like an incoming reply when the measurement lands. */
function endAtFieldFocus(
  field: HTMLElement,
  list: LegendListRef,
  node: HTMLElement,
): number {
  const end = chatTimelineContentEnd(list, node);
  if (!field.hasAttribute("data-request-deny-note")) return end;
  const key = field.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
  if (!key) return end;
  const state = list.getState();
  const index = state.indexByKey(key);
  if (index === undefined) return end;
  const measured = state.sizeAtIndex(index);
  const row: unknown = state.elementAtIndex(index);
  if (
    measured === undefined ||
    !(row instanceof HTMLElement) ||
    !row.contains(field)
  )
    return end;
  const growth = row.getBoundingClientRect().height - measured;
  if (growth <= 0) return end;
  const nextEnd = Math.max(
    end,
    state.contentLength + growth - node.clientHeight,
  );
  // Opening an earlier card can put its field near the top. If following
  // the new end would clip it, let the existing field hold keep it in place.
  const roomAbove =
    field.getBoundingClientRect().top -
    node.getBoundingClientRect().top -
    node.clientTop;
  // On narrow cards the field replaces a stack of buttons and can start
  // above the viewport. Bring just that missing part back into view.
  return nextEnd - node.scrollTop > roomAbove
    ? Math.min(end, node.scrollTop + roomAbove)
    : nextEnd;
}

/** How far the foot of `field` stands above the end of the content, less the
 *  space kept for the message box: the field growing as it is typed in, or
 *  the message box growing, leaves it unchanged. */
function contentBelowField(
  field: HTMLElement,
  node: HTMLElement,
  end: number,
): number {
  // Measured to the end of the content. The list can be holding temporary
  // padding when the field takes focus or a reply arrives, and older messages
  // that came in shorter than expected leave the view inside it: counted, it
  // would read as something new below the field.
  return (
    end - node.scrollTop + node.clientHeight - fieldFootFromEdge(field, node)
  );
}

/** The rows below the row a field is in, and their height once the list has
 *  measured the last of them. */
interface ListedBelow {
  readonly rows: number;
  readonly heightPx: number | null;
}

/** What the list lays out below the row `field` is in. Unlike the distance on
 *  screen, neither room to spare in the view nor a row that has changed size
 *  and is yet to be measured adds to it: only what comes in below does. */
function listedBelowField(
  list: LegendListRef,
  field: HTMLElement,
): ListedBelow | null {
  const state = list.getState();
  const footOf = (index: number): number | null => {
    const top = state.positionAtIndex(index);
    const size = state.sizeAtIndex(index);
    return top === undefined || size === undefined ? null : top + size;
  };
  for (
    let index = state.startBuffered;
    index <= state.endBuffered;
    index += 1
  ) {
    const row: unknown = state.elementAtIndex(index);
    if (!(row instanceof HTMLElement) || !row.contains(field)) continue;
    const last = state.data.length - 1;
    const foot = footOf(index);
    const end = footOf(last);
    return {
      rows: last - index,
      heightPx: foot === null || end === null ? null : end - foot,
    };
  }
  return null;
}

/** From the top of the view to the foot of `field`, plus the space kept for
 *  the message box at the foot of the view. */
function fieldFootFromEdge(field: HTMLElement, node: HTMLElement): number {
  const messageBoxPx = Number.parseFloat(
    getComputedStyle(node).scrollPaddingBottom,
  );
  return (
    field.getBoundingClientRect().bottom -
    node.getBoundingClientRect().top -
    node.clientTop +
    (Number.isNaN(messageBoxPx) ? 0 : messageBoxPx)
  );
}

/** The field `typed` is about, while it has the caret. */
function focusedField(typed: TypedField | null): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement &&
    isEditableEventTarget(active) &&
    typed?.owner.deref()?.contains(active) === true
    ? active
    : null;
}

/** `typed` with where its field stands now, if the view is at the end and that
 *  is at most a pixel from where the field took the caret. */
function typedFieldShownAtEnd(
  typed: TypedField | null,
  list: LegendListRef | null,
  node: HTMLElement,
): TypedField | null {
  const field = focusedField(typed);
  if (typed === null || field === null || list === null) return typed;
  const shownBelowPx = node.clientHeight - fieldFootFromEdge(field, node);
  const isAtEnd =
    Math.abs(chatTimelineContentEnd(list, node) - node.scrollTop) <=
    CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
  const isSettling =
    Math.abs(shownBelowPx - typed.contentBelowPx) <=
    CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
  return isAtEnd && isSettling ? { ...typed, shownBelowPx } : typed;
}

/** The space below a held field at the place it is kept in. Its card can have
 *  settled by a pixel at the end (`shownBelowPx`), and the person can have seen
 *  it before or after: halfway between is within a pixel of both, also once the
 *  browser rounds to a pixel of the screen. Zoomed out, that pixel is too coarse
 *  for it, and only the place where the field took the caret counts. */
function heldFieldBelowPx(typed: TypedField): number {
  return window.devicePixelRatio < 1
    ? typed.contentBelowPx
    : (typed.contentBelowPx + typed.shownBelowPx) / 2;
}

/** How far down from where the browser shows it a held field's place is: the
 *  part of a pixel lost to rounding. An anchor taken without it would add the
 *  rounding of the next write to this one. Zoomed out, a field may be left a
 *  part of a pixel off (`keepTypedFieldInPlace`), and is held where it shows. */
function heldFieldOffsetPx(
  typed: TypedField | null,
  node: HTMLElement,
): number {
  const field = focusedField(typed);
  if (typed?.held !== true || field === null) return 0;
  if (window.devicePixelRatio < 1) return 0;
  const offsetPx =
    node.clientHeight -
    fieldFootFromEdge(field, node) -
    heldFieldBelowPx(typed);
  // Further off, the field has grown or moved since.
  return Math.abs(offsetPx) <= CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
    ? offsetPx
    : 0;
}

/** Whether content came in below a field the person is typing in, which
 *  going to the end would carry away. */
function endLeavesTypedField(
  typed: TypedField,
  field: HTMLElement,
  node: HTMLElement,
  end: number,
): boolean {
  const box = field.getBoundingClientRect();
  const top = node.getBoundingClientRect().top + node.clientTop;
  return (
    // On a phone the card can be the only visible content. Older rows
    // measuring above it can move it outside the view in the same frame
    // that the first reply grows below it. Keep that editor anchored too.
    ((box.bottom > top && box.top < top + node.clientHeight) ||
      field.hasAttribute("data-request-deny-note") ||
      field.closest("[data-mobile-question-editing-card]") !== null) &&
    contentBelowField(field, node, end) >
      typed.contentBelowPx + CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  );
}

/** Whether the list lays out more below the field than when it took the caret. */
function isMoreListedBelow(
  list: LegendListRef,
  typed: TypedField | null,
): boolean {
  const field = focusedField(typed);
  const before = typed?.listedBelow ?? null;
  if (field === null || before === null) return false;
  const now = listedBelowField(list, field);
  if (now === null) return false;
  if (now.rows > before.rows) return true;
  return (
    now.heightPx !== null &&
    before.heightPx !== null &&
    now.heightPx > before.heightPx + CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  );
}

/** Whether the person is done with the field: its card was answered, its
 *  editor closed, or the caret is outside the transcript. A press on the
 *  transcript's own text leaves the caret nowhere, which is none of these. */
function isTypedFieldLeft(typed: TypedField, node: HTMLElement): boolean {
  if (typed.owner.deref()?.isConnected !== true) return true;
  const active = document.activeElement;
  return active !== null && active !== document.body && !node.contains(active);
}

/** Whether a nested scroller between the target of a wheel or a finger and the
 *  transcript takes it: the browser scrolls that element, and the transcript
 *  does not move. */
function nestedScrollerTakes(
  target: EventTarget | null,
  scrollNode: HTMLElement,
  direction: ChatTimelineReaderScrollDirection,
): boolean {
  for (
    let element =
      target instanceof Element && scrollNode.contains(target) ? target : null;
    element !== null && element !== scrollNode;
    element = element.parentElement
  ) {
    const { overflowY } = getComputedStyle(element);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    if (
      direction === "away-from-end"
        ? element.scrollTop > 0
        : element.scrollHeight - element.clientHeight - element.scrollTop > 0
    ) {
      return true;
    }
  }
  return false;
}

interface EndBeforeGrowth {
  geometry: ChatTimelineScrollGeometry;
  readonly frame: CSSNumberish | null;
  readonly replacedAt: number;
}

// Chrome can clamp a passive wheel to the last painted range and deliver
// it several frames later. Keep a bounded history only while stationary.
// Multiple measurements in one frame include intermediate, unpainted sizes.
const RECENT_WHEEL_ENDS = 8;

interface WheelEndHistory {
  readonly ends: EndBeforeGrowth[];
  last: ReaderEndTracking | null;
  adjustment: { readonly before: EndBeforeGrowth; delta: number } | null;
  translated: boolean;
}

function forgetWheelEnds(history: WheelEndHistory): void {
  history.ends.length = 0;
  history.last = null;
  history.adjustment = null;
  history.translated = false;
}

function beforeGrowth(geometry: ChatTimelineScrollGeometry): EndBeforeGrowth {
  const frame = "timeline" in document ? document.timeline.currentTime : null;
  return { geometry, frame, replacedAt: performance.now() };
}

function hasAdjustmentPad(list: LegendListRef): boolean {
  const content = contentContainerOf(list.getScrollableNode());
  return content instanceof HTMLElement && content.style.paddingBottom !== "";
}

// The list can write before it places the rows. Keep the last stationary
// view until a read (possibly the wheel itself) can check what moved. The
// difference between one write's end and the next one's start may be native
// travel, so add only the distance each write actually moved the view.
function noteWheelAdjustment(
  history: WheelEndHistory,
  from: ChatTimelineScrollGeometry | null,
  move: ChatTimelineScrollerMove,
): void {
  if (!history.last) return;
  if (
    !from ||
    !history.last.tailBlock ||
    move.source !== "list" ||
    move.cause !== "offset" ||
    Math.abs(move.intended - move.to) > CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  ) {
    forgetWheelEnds(history);
    return;
  }
  if (move.to === move.from) return;
  history.adjustment ??= { before: beforeGrowth(from), delta: 0 };
  history.adjustment.delta += move.to - move.from;
}

function sameWheelTarget(
  list: LegendListRef | null,
  last: ReaderEndTracking,
  delta: number,
): boolean {
  if (!list || !last.lastRow || !last.tailBlock) return false;
  const state = list.getState();
  const index = state.data.length - 1;
  if (index < 0 || state.keyAtIndex(index) !== last.lastRow.key) return false;
  const row: unknown = state.elementAtIndex(index);
  if (!(row instanceof HTMLElement) || !row.contains(last.tailBlock.element))
    return false;
  const rowTop = state.positionAtIndex(index);
  const shift = tailBlockShift(list, last.tailBlock);
  if (
    rowTop === undefined ||
    shift === null ||
    Math.abs(rowTop - last.lastRow.top - shift) >= 1
  )
    return false;
  // scrollTop rounds the difference between two fractional positions.
  return delta === 0
    ? shift === 0
    : Math.abs(shift - delta) < 1 && shift * delta > 0;
}

function wheelTargetStayed(
  list: LegendListRef | null,
  last: ReaderEndTracking,
  translated: boolean,
): boolean {
  return translated
    ? sameWheelTarget(list, last, 0)
    : readerEndShift(list, last) === 0;
}

// A row re-keyed in place or an estimated row is not evidence here. The
// recorded paragraph must still be in the same row and have moved with the
// list. Translate both origin and end once, preserving the input cutoff.
function applyWheelAdjustment(
  history: WheelEndHistory,
  live: ChatTimelineScrollGeometry,
  list: LegendListRef | null,
): void {
  const { adjustment, last, ends } = history;
  if (!adjustment) return;
  history.adjustment = null;
  const { before, delta } = adjustment;
  const shifted = geometryMovedBy(before.geometry, delta);
  const height =
    list && hasAdjustmentPad(list)
      ? Math.round(list.getState().contentLength)
      : live.scrollHeight;
  if (
    !last ||
    delta === 0 ||
    last.targetContentEnd !== before.geometry.scrollHeight ||
    live.clientHeight !== shifted.clientHeight ||
    height < shifted.scrollHeight ||
    !sameWheelTarget(list, last, delta)
  ) {
    forgetWheelEnds(history);
    return;
  }
  if (height > shifted.scrollHeight) recordWheelEnd(ends, before);
  for (const sample of ends)
    sample.geometry = geometryMovedBy(sample.geometry, delta);
  history.translated = ends.length > 0;
  history.last = readerEndTrackingFor(live, list, undefined);
}

function sameWheelView(
  from: ChatTimelineScrollGeometry | null,
  to: ChatTimelineScrollGeometry,
): from is ChatTimelineScrollGeometry {
  return (
    from !== null &&
    from.scrollTop === to.scrollTop &&
    from.clientHeight === to.clientHeight
  );
}

function noteEndBeforeGrowth(
  history: WheelEndHistory,
  from: ChatTimelineScrollGeometry | null,
  to: ChatTimelineScrollGeometry,
  list: LegendListRef | null,
): void {
  if (history.adjustment) {
    if (!sameWheelView(from, to)) {
      forgetWheelEnds(history);
      return;
    }
    // The temporary end pad precedes the row placement and outlives it.
    // Neither the short range nor the padded one was a painted destination.
    if (list && hasAdjustmentPad(list)) return;
    applyWheelAdjustment(history, to, list);
    return;
  }
  const { ends, last } = history;
  if (last?.targetContentEnd !== to.scrollHeight) {
    history.last = readerEndTrackingFor(to, list, undefined);
  }
  if (from && sameScrollGeometry(from, to)) return;
  // An image resolving above the final paragraph can move it without
  // moving scrollTop. Only retain ranges whose content stayed in place.
  if (
    !sameWheelView(from, to) ||
    from.scrollHeight >= to.scrollHeight ||
    last?.targetContentEnd !== from.scrollHeight ||
    !wheelTargetStayed(list, last, history.translated)
  ) {
    ends.length = 0;
    history.translated = false;
    return;
  }
  recordWheelEnd(ends, beforeGrowth(from));
}

function recordWheelEnd(
  ends: EndBeforeGrowth[],
  sample: EndBeforeGrowth,
): void {
  if (sample.frame !== null && ends.at(-1)?.frame === sample.frame) return;
  if (ends.length === RECENT_WHEEL_ENDS) ends.shift();
  ends.push(sample);
}

function queuedWheelEnds(input: {
  readonly live: ChatTimelineScrollGeometry | null;
  readonly wheel: WheelEvent | null;
  readonly history: WheelEndHistory;
  readonly origin: number | null;
  readonly list: LegendListRef | null;
}): number[] | undefined {
  const { live, wheel, origin, list, history } = input;
  if (live) applyWheelAdjustment(history, live, list);
  const { ends, last } = history;
  if (
    ends.length === 0 ||
    !live ||
    origin === null ||
    wheel?.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
    wheel.deltaY <= 0 ||
    // Layout can change again before the listener runs.
    !last ||
    !wheelTargetStayed(list, last, history.translated)
  )
    return undefined;
  return ends
    .filter(
      ({ geometry, replacedAt }) =>
        wheel.timeStamp < replacedAt &&
        geometry.scrollTop === origin &&
        geometry.clientHeight === live.clientHeight &&
        geometry.scrollHeight < live.scrollHeight &&
        !isChatTimelineAtStrictBottom(geometry) &&
        origin + wheel.deltaY >= maxScrollTop(geometry),
    )
    .map(({ geometry }) => geometry.scrollHeight);
}

// Only an exact landing can identify the range the browser used. Crossing
// an older end isn't enough. The movement still has to be the reader's.
function readerEndOffset(
  end: ReaderEndTracking,
  geometry: ChatTimelineScrollGeometry,
  shift: number,
  keyStep: boolean,
): number {
  const landed = end.wheelEnds?.find(
    (height) =>
      Math.abs(geometry.scrollTop - endScrollTopOf(height, geometry, shift)) <=
      CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX,
  );
  const offset = endScrollTopOf(
    landed ?? end.targetContentEnd,
    geometry,
    shift,
  );
  // Subtracting DOM rects can move the measured end by a fraction of a
  // pixel even when only scrollTop changed. Compare an instant key's target
  // in the same whole pixels as its step and the scroll range.
  return keyStep ? Math.round(offset) : offset;
}

/** The end a toward-end gesture may reattach at by reaching it. None under a
 *  touch contact: the end recorded there goes stale as streaming grows the
 *  tail, and the finger crossing that old offset while still above the live
 *  end would reattach and start a correction under the finger. A contact
 *  reattaches only at the live strict end (`reconcileStrictBottom`). */
function readerEndCandidateFor(input: {
  readonly keyStep?: boolean;
  readonly stepPx?: number | undefined;
  readonly direction: ChatTimelineReaderScrollDirection;
  readonly geometry: ChatTimelineScrollGeometry | null;
  readonly arm: ArmedReaderDeparture;
  readonly readerGestureGeneration: number;
  readonly list: LegendListRef | null;
  readonly tailOutside: boolean;
  readonly accountedOrigin?: number | null;
  readonly wheelEnds?: readonly number[];
}): ReaderEndCandidate | null {
  const { geometry } = input;
  if (
    input.direction !== "toward-end" ||
    input.arm?.source === "touch" ||
    geometry === null ||
    !isChatTimelineGeometryMeasurable(geometry)
  ) {
    return null;
  }
  return {
    readerGestureGeneration: input.readerGestureGeneration,
    viewportAtGesture: geometry.clientHeight,
    keyStep: input.keyStep === true,
    stepPx: input.stepPx,
    scrollTopAtGesture: input.accountedOrigin ?? geometry.scrollTop,
    end: input.tailOutside
      ? null
      : readerEndTrackingFor(geometry, input.list, input.wheelEnds),
    reached: false,
  };
}

// The browser may clamp a wheel to a shorter range and report its
// movement only after the next chunk has grown past that range.
function noteShorterRange(
  candidate: ReaderEndCandidate | null,
  geometry: ChatTimelineScrollGeometry,
): ReaderEndCandidate | null {
  if (
    !candidate?.end ||
    candidate.stepPx === undefined ||
    candidate.reached ||
    geometry.clientHeight !== candidate.viewportAtGesture ||
    geometry.scrollTop !== candidate.scrollTopAtGesture ||
    geometry.scrollHeight >= candidate.end.targetContentEnd
  )
    return candidate;
  const bottom = maxScrollTop(geometry);
  if (
    bottom <= geometry.scrollTop ||
    bottom > geometry.scrollTop + candidate.stepPx ||
    bottom === candidate.shorterBottom
  )
    return candidate;
  return { ...candidate, shorterBottom: bottom };
}

function landedOnShorterRange(
  candidate: ReaderEndCandidate,
  geometry: ChatTimelineScrollGeometry,
): boolean {
  return (
    geometry.clientHeight === candidate.viewportAtGesture &&
    geometry.scrollTop === candidate.shorterBottom
  );
}

// A streamed row can get shorter between input and the browser's landing.
// At the live bottom the step must cover the original or current gap.
// A shorter intermediate range instead needs an exact observed landing.
function stepCoversShorterEnd(
  candidate: ReaderEndCandidate,
  geometry: ChatTimelineScrollGeometry,
): boolean {
  return (
    candidate.end !== null &&
    candidate.stepPx !== undefined &&
    geometry.scrollHeight < candidate.end.targetContentEnd &&
    isChatTimelineAtStrictBottom(geometry) &&
    candidate.scrollTopAtGesture + candidate.stepPx >=
      Math.min(
        candidate.end.targetContentEnd - candidate.viewportAtGesture,
        maxScrollTop(geometry),
      )
  );
}

function readerEndArrivalProven(input: {
  readonly candidate: ReaderEndCandidate | null;
  readonly geometry: ChatTimelineScrollGeometry;
  readonly list: LegendListRef | null;
  readonly generation: number;
  readonly travel: ReaderAnchorTravel | null;
}): boolean {
  const { candidate, geometry, list, generation, travel } = input;
  if (
    candidate === null ||
    readerEndCandidateMet(candidate, geometry, list, generation) !== "met"
  )
    return false;
  if (candidate.reached) return true;
  if (travel?.kind !== "gesture" || travel.accountedTop === null) return false;
  return readerTravelReachedEnd(candidate, geometry, list, travel.accountedTop);
}

function readerTravelReachedEnd(
  candidate: ReaderEndCandidate,
  geometry: ChatTimelineScrollGeometry,
  list: LegendListRef | null,
  accountedTop: number,
): boolean {
  const residual = geometry.scrollTop - accountedTop;
  if (stepCoversShorterEnd(candidate, geometry)) return residual > 0;
  if (landedOnShorterRange(candidate, geometry))
    return residual > 0 && accountedTop === candidate.scrollTopAtGesture;
  if (candidate.end === null)
    return residual > CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
  const shift = readerEndShift(list, candidate.end);
  if (shift === null) return false;
  // Only movement shared by the target and accounted origin translates both
  // into the same frame. Unrelated list writes cannot reduce required travel.
  const accountedShift = accountedTop - candidate.scrollTopAtGesture;
  const sharedShift =
    Math.sign(shift) *
    Math.min(Math.abs(shift), Math.max(0, Math.sign(shift) * accountedShift));
  const requiredTravel = Math.max(
    0,
    readerEndOffset(candidate.end, geometry, shift, candidate.keyStep) -
      candidate.scrollTopAtGesture -
      sharedShift,
  );
  if (
    residual > CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX &&
    residual >= requiredTravel - CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  )
    return true;
  return (
    Math.abs(residual) <= CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX &&
    Math.abs(shift) <= CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX &&
    requiredTravel <= CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX &&
    geometry.clientHeight > candidate.viewportAtGesture &&
    geometry.scrollHeight >= candidate.end.targetContentEnd
  );
}

/** Whether this view has reached the end a toward-end gesture asked for, with
 *  that end moved by what the list has moved the rows under it since. As the
 *  momentum's arrival reads it: an end the list may have moved by an unknown
 *  amount is not an end this view can be said to reach.
 *
 *  Both observation paths judge it here. A wheel that moves the view nothing -
 *  the viewport grew and the end came up to meet it - emits no scroll report,
 *  so a read is the only observation the arrival has, and a tail growing past
 *  it afterwards would otherwise leave the reader free at an end they
 *  reached.
 *
 *  `unreadable` is not `short`: the end moved by an amount nothing can read
 *  back, so it can never be judged again and the caller retires it. Keeping
 *  it would let a row that returns to the size it was - a block collapsed
 *  and reopened - read as an arrival on the next observation. */
function readerEndCandidateMet(
  candidate: ReaderEndCandidate | null,
  geometry: ChatTimelineScrollGeometry,
  list: LegendListRef | null,
  readerGestureGeneration: number,
): "met" | "short" | "unreadable" {
  if (
    candidate === null ||
    candidate.readerGestureGeneration !== readerGestureGeneration
  ) {
    return "short";
  }
  if (candidate.reached) return "met";
  if (candidate.end === null)
    return isChatTimelineAtStrictBottom(geometry) ? "met" : "short";
  if (
    stepCoversShorterEnd(candidate, geometry) ||
    landedOnShorterRange(candidate, geometry)
  )
    return "met";
  if (candidate.lostRow) return "short";
  const shift = readerEndShift(list, candidate.end);
  if (shift === null) return "unreadable";
  return geometry.scrollTop >=
    readerEndOffset(candidate.end, geometry, shift, candidate.keyStep) -
      CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
    ? "met"
    : "short";
}

/** The current gesture's end candidate, marked as reached; none for an
 *  earlier gesture's. */
function reachedReaderEnd(
  candidate: ReaderEndCandidate | null,
  readerGestureGeneration: number,
): ReaderEndCandidate | null {
  if (candidate?.readerGestureGeneration !== readerGestureGeneration) {
    return null;
  }
  return { ...candidate, reached: true };
}

/** The last block of the content that ended the transcript, and where it
 *  stood. The end a reader is thrown at is the end of that content, and only
 *  this block moves with it: the row's top does not, because the row can grow
 *  from the inside - an image in it resolving taller above a trailing
 *  paragraph moves the paragraph and leaves the row where it was. */
interface TailBlock {
  readonly element: Element;
  /** Its top in the list's content container's coordinates. Measured there
   *  rather than against the row, so rows above remeasuring move it too and
   *  the row's own shift needs no separate reading. */
  readonly contentTop: number;
  /** The first 64 characters of its text, in tree order, as the list's own
   *  edge anchor reads them (`edgeAnchorHead`). The list reuses row
   *  containers, and a reused one says nothing about the content this was
   *  thrown at (`tailBlockHolds`). */
  readonly head: string;
}

const TAIL_BLOCK_HEAD_LENGTH = 64;

export function tailBlockHead(node: Element): string {
  // 4 | 8 is NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION, spelled as
  // values so no global is needed, as the list spells it.
  const walker = node.ownerDocument.createTreeWalker(node, 4 | 8);
  let head = "";
  for (
    let part = walker.nextNode();
    part !== null && head.length < TAIL_BLOCK_HEAD_LENGTH;
    part = walker.nextNode()
  ) {
    head += part.nodeValue ?? "";
  }
  return head.slice(0, TAIL_BLOCK_HEAD_LENGTH);
}

/** The block still holds the content it was recorded with: the head it reads
 *  now begins with the head it read then. A paragraph the reply is still
 *  writing starts shorter than the head's 64 characters, and the tokens that
 *  follow are the same content, so they extend that head rather than replace
 *  it. A recycled element's text does not begin with another message's, and
 *  one with no text at all (an image, a rule) has an empty head, which only
 *  an empty head matches - a recycled element cannot pass by having none. */
function tailBlockHolds(current: string, captured: string): boolean {
  return (
    current === captured ||
    (captured.length > 0 && current.startsWith(captured))
  );
}

export function readerAnchorNodeMatches(node: Element, head: string): boolean {
  return tailBlockHolds(tailBlockHead(node), head);
}

export function matchingReaderAnchorNodes(
  block: Element,
  element: Element,
  head: string,
): Element[] {
  return [block, ...block.querySelectorAll("*")].filter(
    (node) =>
      node.tagName === element.tagName && readerAnchorNodeMatches(node, head),
  );
}

function contentContainerOf(node: HTMLElement): Element | null {
  return node.querySelector(`:scope > .${LEGEND_LIST_CONTENT_CONTAINER_CLASS}`);
}

/** The last child with a box of its own; one with no box (`display: contents`,
 *  as markdown and component wrappers use) lays its children out in its place,
 *  so it is searched in its stead. */
function lastBoxedChild(parent: Element): Element | null {
  for (
    let child = parent.lastElementChild;
    child !== null;
    child = child.previousElementSibling
  ) {
    // The running indicator follows new text. Track the reply itself, so
    // a new line below its last paragraph doesn't move a wheel's target.
    if (child.hasAttribute("data-run-state")) continue;
    if (child.getBoundingClientRect().height > 0) return child;
    const inner = lastBoxedChild(child);
    if (inner !== null) return inner;
  }
  return null;
}

/** The tail block of the transcript's last row, as it stands now. None when
 *  the list has not rendered that row: the lowest thing laid out is then a
 *  row in the middle of the transcript, whose movement is not the end's, and
 *  the list names no container for a row it has not rendered. */
function tailBlockOf(list: LegendListRef | null): TailBlock | null {
  if (list === null) return null;
  const content = contentContainerOf(list.getScrollableNode());
  if (content === null) return null;
  const state = list.getState();
  const last = state.data.length - 1;
  if (last < 0) return null;
  // The list's own container-to-key mapping, so a spacer the app's end inset
  // renders, or a footer, is never mistaken for the last row: their tops move
  // with a tail that grows, and the end a reader was thrown at does not. It
  // answers for a rendered row only, which is the whole of that guard.
  const row: unknown = state.elementAtIndex(last);
  if (!(row instanceof HTMLElement) || !content.contains(row)) return null;
  let element: Element = row;
  for (;;) {
    const next = lastBoxedChild(element);
    if (next === null) break;
    element = next;
  }
  if (element === row && row.getBoundingClientRect().height === 0) return null;
  return {
    element,
    contentTop:
      element.getBoundingClientRect().top - content.getBoundingClientRect().top,
    head: tailBlockHead(element),
  };
}

/** How far the tail block has moved since it was recorded, and null when it
 *  cannot be told: the block is gone, or the list has reused its element for
 *  other content. The caller then falls back to the row's own shift. */
function tailBlockShift(
  list: LegendListRef | null,
  tail: TailBlock | null,
): number | null {
  if (tail === null || list === null) return null;
  const content = contentContainerOf(list.getScrollableNode());
  if (
    content === null ||
    !tail.element.isConnected ||
    !content.contains(tail.element) ||
    !tailBlockHolds(tailBlockHead(tail.element), tail.head)
  ) {
    return null;
  }
  return (
    tail.element.getBoundingClientRect().top -
    content.getBoundingClientRect().top -
    tail.contentTop
  );
}

/** For a lift without a tail block, size the recorded last row,
 *  including a turn re-keyed in place.
 *  An unmeasured row yields `undefined` (see `UnreadRowSize`). */
function lastRowSizeOf(
  list: LegendListRef | null,
  row: ListRowTop | null,
): UnreadRowSize {
  if (list === null || row === null) return null;
  const state = list.getState();
  const last = state.data.length - 1;
  if (last < 0) return null;
  // The row the lift recorded, named as `listRowShift` names it and in the
  // same order: by its key, and only where the key is gone entirely by the
  // row standing last under an unchanged count, which is a turn re-keyed in
  // place. A key still present but no longer last means the transcript ends
  // below the end this gesture was thrown at, and the row standing there is
  // not the one to size.
  if (state.keyAtIndex(last) === row.key) return state.sizeAtIndex(last);
  const reKeyedInPlace =
    state.positionByKey(row.key) === undefined &&
    state.data.length === row.rowCount;
  return reKeyedInPlace ? state.sizeAtIndex(last) : null;
}

/** How far the end a gesture was thrown at has moved, and null when that
 *  cannot be told - which declines arrival, as an unreadable shift does
 *  everywhere else.
 *
 *  A lift whose last row the list had not rendered captures no tail block,
 *  and the row's top alone is blind to the reply growing *inside* the row:
 *  content above its final paragraph pushes the end down while the row's
 *  top stands still. The list reports one size for that row and cannot say
 *  whether growth fell above the final paragraph, moving the end, or into
 *  it, which leaves the end's content where it was. So a row that is no
 *  longer the size it was is an end that moved by an unknown amount, and
 *  this stops guessing that it moved by nothing.
 *
 *  The cost is a reader far enough up that the list had not rendered the
 *  last row, flinging to an end that then moves: they are left to the pill
 *  rather than carried to content they never reached. A reader near the
 *  tail has that row rendered at the lift, so their end is tracked by its
 *  own block and none of this runs. */
function readerEndShift(
  list: LegendListRef | null,
  tracking: ReaderEndTracking,
): number | null {
  const moved = tailBlockShift(list, tracking.tailBlock);
  if (moved !== null) return moved;
  if (
    tracking.tailBlock === null &&
    lastRowSizeOf(list, tracking.lastRow) !== tracking.unreadRowSize
  ) {
    return null;
  }
  return listRowShift(list, tracking.lastRow);
}

function lastListRowTop(list: LegendListRef | null): ListRowTop | null {
  if (list === null) return null;
  const state = list.getState();
  const last = state.data.length - 1;
  if (last < 0) return null;
  const top = state.positionAtIndex(last);
  return typeof top === "number"
    ? { key: state.keyAtIndex(last), top, rowCount: state.data.length }
    : null;
}

function readerEndTrackingFor(
  geometry: ChatTimelineScrollGeometry,
  list: LegendListRef | null,
  wheelEnds: readonly number[] | undefined,
): ReaderEndTracking {
  const tailBlock = tailBlockOf(list);
  const lastRow = lastListRowTop(list);
  return {
    targetContentEnd: geometry.scrollHeight,
    wheelEnds,
    tailBlock,
    lastRow,
    unreadRowSize: tailBlock === null ? lastRowSizeOf(list, lastRow) : null,
  };
}

/** How far the list has moved a row since its recorded top, and null when
 *  the list has moved it by an amount nothing left can tell. Read as zero,
 *  a move the list made is the reader's own movement, which is what
 *  follows them.
 *
 *  A row the list no longer names is still read when the list holds the
 *  same rows: a turn re-keyed in place - an optimistic row taking the
 *  server's id - leaves the row standing last where the recorded one was,
 *  and what moved the view is still there to read. Only a list that has
 *  gained or lost rows under the view moved its end for reasons of its own
 *  that no row left can account for.
 *
 *  With no row recorded at all there is nothing the list can have moved
 *  since, and the answer is zero, as it is for a row that has not moved. */
function listRowShift(
  list: LegendListRef | null,
  row: ListRowTop | null,
): number | null {
  if (list === null || row === null) return 0;
  const top = list.getState().positionByKey(row.key);
  if (top !== undefined) return top - row.top;
  const standingLast = lastListRowTop(list);
  return standingLast !== null && standingLast.rowCount === row.rowCount
    ? standingLast.top - row.top
    : null;
}

/** Where the list placed a row it positions at `position`. An adjust the
 *  list holds in its layout - an animated scroll's, or a touch scroll's
 *  until it ends - places every row that much short of its position and
 *  leaves the offset unwritten, so a row's position alone moves with growth
 *  above it while the view does not, and reads as the finger moving away. */
function placedRowTop(state: LegendListState, position: number): number {
  return position - state.scrollAdjustPending;
}

/** The first row whose top is below the viewport's top edge; the last row
 *  when one row spans the whole view. Its top is where the list placed it. */
function touchReferenceRow(
  list: LegendListRef | null,
  geometry: ChatTimelineScrollGeometry,
): ListRowTop | null {
  if (list === null) return null;
  const state = list.getState();
  // Positions omit the list header, so a row placed past `scrollTop` starts
  // below the edge whatever the header's size.
  for (
    let index = Math.max(0, state.start);
    index < state.data.length && index <= state.end + 1;
    index += 1
  ) {
    const position = state.positionAtIndex(index);
    if (position === undefined) continue;
    const top = placedRowTop(state, position);
    if (top > geometry.scrollTop) {
      return {
        key: state.keyAtIndex(index),
        top,
        rowCount: state.data.length,
      };
    }
  }
  const last = lastListRowTop(list);
  return last === null ? null : { ...last, top: placedRowTop(state, last.top) };
}

/** An element at or just below the scroll node's top edge, and where it sat
 *  on screen. The list keeps the element there still while it compensates
 *  a re-measure, so its movement on screen is the reader's own. */
interface EdgeMark {
  readonly element: Element;
  readonly top: number;
}

/** The first child box that crosses or follows the edge. A child with no
 *  box of its own (`display: contents`) lays its children out in its place,
 *  so they are searched in its stead. */
function edgeChild(
  parent: Element,
  edgeY: number,
  skipStickySubtrees: boolean,
): { readonly element: Element; readonly below: boolean } | null {
  for (
    let child = parent.firstElementChild;
    child !== null;
    child = child.nextElementSibling
  ) {
    if (
      skipStickySubtrees &&
      child.hasAttribute("data-legend-list-anchor-skip")
    )
      continue;
    const rect = child.getBoundingClientRect();
    if (rect.height === 0) {
      const inner = edgeChild(child, edgeY, skipStickySubtrees);
      if (inner !== null) return inner;
      continue;
    }
    if (rect.bottom > edgeY) {
      return { element: child, below: rect.top > edgeY };
    }
  }
  return null;
}

function edgeMarkOf(node: HTMLElement): EdgeMark | null {
  const edgeY = node.getBoundingClientRect().top;
  const content = node.querySelector(
    `:scope > .${LEGEND_LIST_CONTENT_CONTAINER_CLASS}`,
  );
  if (content === null) return null;
  // The list positions its row containers absolutely, in no particular DOM
  // order: the one that crosses the edge, then down through its content.
  let element: Element | null = null;
  for (const container of Array.from(content.children)) {
    const rect = container.getBoundingClientRect();
    if (rect.height > 0 && rect.top <= edgeY && rect.bottom > edgeY) {
      element = container;
      break;
    }
  }
  if (element === null) return null;
  for (;;) {
    const next = edgeChild(element, edgeY, false);
    if (next === null) break;
    element = next.element;
    if (next.below) break;
  }
  return { element, top: element.getBoundingClientRect().top };
}

/** How far the content has risen on screen since the mark (toward the end);
 *  null once its element is gone. */
function edgeMarkRise(mark: EdgeMark | null): number | null {
  if (mark === null || !mark.element.isConnected) return null;
  return mark.top - mark.element.getBoundingClientRect().top;
}

function isTranscriptListRow(value: unknown): value is TranscriptListRow {
  return (
    typeof value === "object" &&
    value !== null &&
    "key" in value &&
    typeof value.key === "string" &&
    "kind" in value &&
    (value.kind === "hydrated" || value.kind === "placeholder")
  );
}

/** What names a row across a re-index, or null for a row nothing does: a
 *  placeholder keyed by its ordinal because no entry describes it, or the
 *  live turn before it has an id. A placeholder an entry describes is keyed
 *  by that row's id, which its hydrated row keeps. A later slice of a long
 *  turn is keyed `${rowId}#${segmentId}`. */
function readerAnchorRowIdentity(
  item: TranscriptListRow,
): Omit<ChatTimelineReaderAnchorRow, "screenTop"> | null {
  if (item.kind === "placeholder") {
    return isUnplacedRowKey(item.key)
      ? null
      : { rowId: item.key, segmentId: null };
  }
  // The fold stands for rows, not one of them: nothing can be anchored to it.
  if (item.kind === "fold") return null;
  const rowId = item.model.id;
  const activity = item.activity;
  if (activity && activity.content.kind !== "thread") {
    const key = activityPartTargetKey(activity.line.conversations[0].parts[0]);
    const suffix = item.key.slice(activity.line.id.length);
    return { rowId, segmentId: null, activity: { key, suffix } };
  }
  if (rowId === LIVE_ASSISTANT_ROW_ID) return null;
  if (item.key === rowId) return { rowId, segmentId: null };
  const partPrefix = `${rowId}#`;
  return item.key.startsWith(partPrefix)
    ? { rowId, segmentId: item.key.slice(partPrefix.length) }
    : { rowId: item.key, segmentId: null };
}

/** Where the reading line and the viewport's top stand on screen. */
interface ReaderAnchorLine {
  readonly readingY: number;
  readonly viewportTop: number;
}

/** A row of a bot's conversation: its day heading, then what it says. */
const COURIER_ROW_SELECTOR = "[data-courier-row-box] > [data-row-key]";

/** The element at the reading line, or right below it, down through the row's
 *  content; null for a row with none. */
function elementAtReadingLine(
  rowElement: Element,
  readingY: number,
): Element | null {
  let element: Element | null = null;
  let parent: Element = rowElement;
  for (;;) {
    const next = edgeChild(parent, readingY, true);
    if (next === null) break;
    element = next.element;
    if (next.below) break;
    parent = next.element;
  }
  if (!element?.matches(COURIER_ROW_SELECTOR)) return element;
  // The line is in the space under the message. The row's own top is its day
  // heading's, which goes once earlier messages load: hold the message.
  return edgeChild(element, Number.NEGATIVE_INFINITY, true)?.element ?? element;
}

/** The block at the reading line inside a row, found down through the row's
 *  content as the edge mark is (`edgeChild`), and that point's place. */
function readerAnchorReadingAt(
  row: ChatTimelineReaderAnchorRow,
  rowElement: Element,
  rowBox: DOMRect,
  { readingY, viewportTop }: ReaderAnchorLine,
): ChatTimelineReaderAnchorReading {
  const element = elementAtReadingLine(rowElement, readingY);
  const pointTop =
    element === null ? readingY : element.getBoundingClientRect().top;
  const ancestor = element?.closest<HTMLElement>("[data-block-id]");
  const block = ancestor && rowElement.contains(ancestor) ? ancestor : null;
  const head = element === null ? "" : tailBlockHead(element);
  const occurrence =
    block !== null && element !== null
      ? matchingReaderAnchorNodes(block, element, head).indexOf(element)
      : undefined;
  return {
    row,
    element,
    blockId: block?.dataset.blockId ?? null,
    localBlockId: block?.dataset.localBlockId,
    head,
    ...(occurrence === undefined ? {} : { occurrence }),
    offsetInRow: pointTop - rowBox.top,
    screenOffset: pointTop - viewportTop,
    rowWidth: rowBox.width,
  };
}

// The preview grows above an open conversation when another event arrives.
// If both are visible, keep the first message in place. The preview remains
// a fallback when the thread closes or leaves the window.
function readingPointInRow(
  item: TranscriptListRow,
  rect: DOMRect,
  readingY: number,
  anchor: {
    reading: ChatTimelineReaderAnchorReading | null;
    firstVisible: ChatTimelineReaderAnchorRow;
  },
): number | null {
  if (rect.top <= readingY && rect.bottom > readingY) return readingY;
  const edge = anchor.reading?.row ?? anchor.firstVisible;
  if (!edge.activity || item.kind !== "hydrated") return null;
  const activity = item.activity;
  if (activity?.content.kind !== "thread") return null;
  return edge.rowId === activity.line.id + edge.activity.suffix
    ? rect.top
    : null;
}

// Ordinary scrolling keeps the block at the viewport edge, as the list does.
// A jump or restore keeps the block at the line the app landed it on until
// the reader moves the view again.
function captureReaderAnchor(
  list: LegendListRef,
  view: ReaderView | undefined,
  {
    generation,
    landingOffset,
    typed,
  }: {
    readonly generation: number;
    readonly landingOffset: number | null;
    readonly typed: TypedField | null;
  },
): ChatTimelineReaderAnchorCapture | null {
  const node = list.getScrollableNode();
  if (node.clientHeight <= 0) return null;
  const viewport = node.getBoundingClientRect();
  const viewportTop = viewport.top - heldFieldOffsetPx(typed, node);
  const readingY =
    viewport.top + Math.min(landingOffset ?? 0, node.clientHeight - 1);
  const state = list.getState();
  const rows: ChatTimelineReaderAnchorRow[] = [];
  let reading: ChatTimelineReaderAnchorReading | null = null;
  for (
    let index = state.startBuffered;
    index <= state.endBuffered;
    index += 1
  ) {
    const element: unknown = state.elementAtIndex(index);
    const item: unknown = state.data[index];
    if (!(element instanceof HTMLElement) || !isTranscriptListRow(item)) {
      continue;
    }
    const rect = element.getBoundingClientRect();
    if (
      rect.height <= 0 ||
      rect.bottom <= viewport.top ||
      rect.top >= viewport.bottom
    ) {
      continue;
    }
    const identity = readerAnchorRowIdentity(item);
    if (identity === null) continue;
    const row = { ...identity, screenTop: rect.top - viewportTop };
    rows.push(row);
    const point = readingPointInRow(item, rect, readingY, {
      reading,
      firstVisible: rows[0],
    });
    if (point !== null) {
      // A landing on a named placeholder targets the row itself. Its top
      // survives loading even when the placeholder and every block in it go
      // away. A reader scrolling through the gap still gets the usual fallback.
      reading =
        landingOffset !== null &&
        item.kind === "placeholder" &&
        row.screenTop >= 0
          ? {
              row,
              holdRowTop: true,
              element: null,
              blockId: null,
              head: "",
              offsetInRow: 0,
              screenOffset: row.screenTop,
              rowWidth: rect.width,
            }
          : readerAnchorReadingAt(row, element, rect, {
              readingY: point,
              viewportTop,
            });
    }
  }
  if (rows.length === 0) return null;
  rows.sort((a, b) => a.screenTop - b.screenTop);
  return {
    generation,
    reading,
    rows,
    ...capturedView(view, viewport.top),
  };
}

function capturedView(view: ReaderView | undefined, top: number) {
  return view ? { view: { ...view, top } } : {};
}

function nearestPublishedNeighbour(
  list: LegendListRef,
  survives: (id: string) => boolean,
): ChatTimelineReaderAnchorRow | null {
  const state = list.getState();
  const top = list.getScrollableNode().getBoundingClientRect().top;
  let nearest: ChatTimelineReaderAnchorRow | null = null;
  for (let index = state.startBuffered; index <= state.endBuffered; index++) {
    const item: unknown = state.data[index];
    if (!isTranscriptListRow(item) || item.kind !== "hydrated") continue;
    const identity = readerAnchorRowIdentity(item);
    if (!identity || !survives(identity.rowId)) continue;
    const element: unknown = state.elementAtIndex(index);
    if (!(element instanceof HTMLElement)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0) continue;
    const screenTop = rect.top - top;
    if (!nearest || Math.abs(screenTop) <= Math.abs(nearest.screenTop))
      nearest = { ...identity, screenTop };
  }
  return nearest;
}

interface ReaderAnchorStore {
  readonly source: ChatTimelineReaderAnchorSource;
  readonly publish: (snapshot: ChatTimelineReaderAnchorSnapshot) => void;
}

function createReaderAnchorStore(detached: boolean): ReaderAnchorStore {
  let snapshot: ChatTimelineReaderAnchorSnapshot = { detached, capture: null };
  const listeners = new Set<() => void>();
  return {
    source: {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getSnapshot: () => snapshot,
    },
    publish: (next) => {
      snapshot = next;
      for (const listener of listeners) listener();
    },
  };
}

type ReaderTouchArm = Extract<
  NonNullable<ArmedReaderDeparture>,
  { readonly source: "touch" }
>;

function touchArmAt(
  geometry: ChatTimelineScrollGeometry,
  list: LegendListRef | null,
): ReaderTouchArm {
  const node = list?.getScrollableNode();
  return {
    source: "touch",
    scrollTopAtStep: geometry.scrollTop,
    rowAtStep: touchReferenceRow(list, geometry),
    edgeAtStep: node ? edgeMarkOf(node) : null,
  };
}

/** Which way the finger moved a following reader since the arm's step. The
 *  list can move `scrollTop` under the finger to compensate growth, so the
 *  finger's own movement has two measures, and neither alone is fooled into
 *  reading it as toward the end:
 *  - the view's movement net of the reference row's, which moves with any
 *    growth above it - but not with growth inside the row above the edge,
 *    which the list compensates too;
 *  - how far the edge element rose on screen, which the list's compensation
 *    holds still - unless the list anchored a row below it instead, whose
 *    move the reference row then shares.
 *  Toward the end when both agree; still when neither moved beyond the
 *  edge's epsilon, as under a compensation alone; away when either did, or
 *  when either is gone and there is no such measure. */
function touchStep(
  arm: ReaderTouchArm,
  geometry: ChatTimelineScrollGeometry,
  list: LegendListRef | null,
): "toward-end" | "still" | "away" {
  const row = arm.rowAtStep;
  if (list === null || row === null) return "away";
  const state = list.getState();
  const position = state.positionByKey(row.key);
  const rise = edgeMarkRise(arm.edgeAtStep);
  if (position === undefined || rise === null) return "away";
  const top = placedRowTop(state, position);
  const net = geometry.scrollTop - arm.scrollTopAtStep - (top - row.top);
  const epsilon = CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
  if (net > epsilon && rise > epsilon) return "toward-end";
  if (net >= -epsilon && rise >= -epsilon) return "still";
  return "away";
}

/** An armed departure's references carried by a view movement that was none of
 *  the reader's, announced (`noteScrollerMoved`) or recognised
 *  (`noteViewportResizeClamp`).
 *
 *  A gesture's geometry is a view offset and owes every such movement. A
 *  finger's references owe only a RANGE move: measured against the content,
 *  they have already netted out an offset write, which moved the content with
 *  the view. An owned navigation holds no offset of its own. */
function armCarriedBy(
  arm: ArmedReaderDeparture,
  delta: number,
  cause: ChatTimelineScrollerMoveCause,
): ArmedReaderDeparture {
  if (arm === null || arm.source === "owned-navigation") return arm;
  if (arm.source === "gesture") {
    return arm.geometryAtGesture === null
      ? arm
      : {
          ...arm,
          geometryAtGesture: geometryMovedBy(arm.geometryAtGesture, delta),
        };
  }
  return cause === "range" ? touchArmCarriedBy(arm, delta) : arm;
}

function clampOwnedFreeNavigationTargetEnd(
  targetEnd: number | null,
  geometry: ChatTimelineScrollGeometry,
): number | null {
  return targetEnd === null
    ? null
    : Math.min(targetEnd, maxScrollTop(geometry));
}

function carryOwnedFreeNavigationTargetEnd(
  ownsFreeNavigation: boolean,
  targetEnd: number | null,
  delta: number,
  cause: ChatTimelineScrollerMoveCause,
): number | null {
  return ownsFreeNavigation && cause === "range" && targetEnd !== null
    ? targetEnd + delta
    : targetEnd;
}

function classifyOwnedFreeNavigationEndLanding(
  geometry: ChatTimelineScrollGeometry | null,
  targetEnd: number | null,
): "none" | "at-end" | "tail-grew-past-end" {
  if (geometry === null || !isChatTimelineGeometryMeasurable(geometry)) {
    return "none";
  }
  if (isChatTimelineAtStrictBottom(geometry)) return "at-end";
  if (
    targetEnd !== null &&
    restingScrollTop(geometry) >=
      targetEnd - CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX &&
    maxScrollTop(geometry) >= targetEnd
  ) {
    return "tail-grew-past-end";
  }
  return "none";
}

/**
 * A finger's step with a range move applied: the view's offset moves by it,
 * the edge element's recorded place on screen moves against it (lowering the
 * offset carries the content down the screen by as much), and the reference
 * row is untouched, because a range move leaves every content position where
 * it was.
 *
 * Carried, not re-measured. A step re-armed at the live geometry would take
 * the reader's own movement into its baseline and forget it: a step at 6, an
 * own move to 5 that has not reported, then a clamp 5 -> 4, re-armed at 4,
 * reads as a reader who never moved. Carried to 5, the step still sees their
 * own pixel.
 */
function touchArmCarriedBy(arm: ReaderTouchArm, delta: number): ReaderTouchArm {
  return {
    ...arm,
    scrollTopAtStep: arm.scrollTopAtStep + delta,
    edgeAtStep:
      arm.edgeAtStep === null
        ? null
        : { ...arm.edgeAtStep, top: arm.edgeAtStep.top - delta },
  };
}

function canReaderGestureMove(
  geometry: ChatTimelineScrollGeometry,
  direction: ChatTimelineReaderScrollDirection,
): boolean {
  if (direction === "indeterminate") return true;
  if (direction === "away-from-end") return geometry.scrollTop > 0;
  return geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop > 0;
}

/** Whether a reader gesture can move the view, judged on fresh geometry; an
 *  unmeasurable view cannot prove it cannot. A gesture away from the end that
 *  finds the view at the top, below which the ledger last had it, has already
 *  moved it: a passive wheel can scroll before its dispatch, and its report is
 *  still to come. Off the end, nothing else moves the view unannounced
 *  (`expectedScrollTopRef`). */
function readerGestureMayMove(
  geometry: ChatTimelineScrollGeometry | null,
  accountedBeforeInput: number | null,
  direction: ChatTimelineReaderScrollDirection,
): boolean {
  if (geometry === null || canReaderGestureMove(geometry, direction)) {
    return true;
  }
  return (
    direction === "away-from-end" &&
    accountedBeforeInput !== null &&
    !isChatTimelineAtStrictBottom(geometry) &&
    restingScrollTop(geometry) <
      accountedBeforeInput - CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
  );
}

/**
 * Leave LegendList's `maintainScrollAtEnd` unset. Its cached threshold
 * updates on coalesced scroll reports, but data, row, footer and viewport
 * callbacks can run between renders. A reader can detach and drift down
 * without reaching the end, so checking movement against an old offset
 * cannot establish follow. Check fresh edge geometry instead.
 *
 * The app owns bottom-follow through the latch below.
 *
 * - `permissionRef` is the single live follow authority. Native and LegendList
 *   scroll delivery both route through the same fresh DOM geometry observer.
 *   Armed reader input or unexplained movement away can revoke permission.
 *   Layout-owned reports preserve intent. While a movable gesture or free
 *   navigation is armed, maintain callbacks must not mask its pending scroll.
 *   `initialScrollAtEnd` seeds the ref once and never resets it.
 * - An app-owned correction carries a generation and reader-gesture token.
 *   Its intermediate non-bottom scroll reports cannot revoke permission;
 *   validation reissues after two-frame measurement windows with a bounded
 *   retry budget. Wheel/touch/key/pointer intent cancels ownership before its
 *   scroll report. A movable publishing gesture also cancels any pending
 *   LegendList `scrollToEnd` so a queued end command cannot restore the tail
 *   before or after that report. Scroll direction during an owned
 *   correction is never used as reader-intent evidence because MVCP,
 *   ResizeObserver delivery, browser clamping, and content-inset compensation
 *   can all move `scrollTop` in the opposite direction without reader input.
 * - A touch arms at `touchstart`, not at `touchmove`. iOS WebKit hands the
 *   touch to its native pan and stops delivering `touchmove` to the page
 *   (`pointercancel` fires at once), and a touch that lands during a fling
 *   fires no touch or pointer event at all; the page only ever sees the
 *   `scroll` reports. With no arm those reports read as layout-owned, the
 *   latch corrects toward the tail, and because iOS ignores a `scrollTop`
 *   write while a finger is down the correction lands only after the lift -
 *   or, with permission still held, on the next message. So a finger on the
 *   transcript blocks automatic correction for as long as it is down; a
 *   report that moved past the contact offset detaches, and a lift that
 *   never moved releases the arm as a tap. A delivered `touchmove` publishes
 *   its direction without ending the contact.
 * - `followEndIfPermitted` is the one automatic path that turns permission
 *   into an actual scroll. Explicit go-live navigation declares its own
 *   ownership through the same latch and uses the same fresh-DOM authority.
 *   Every real maintain trigger funnels through `followEndIfPermitted` - see
 *   `chat-timeline.tsx`'s wiring.
 * - A send's voided window and the row-shape commit that replaces it through
 *   its next frame hold every automatic correction at `startEndCorrection`,
 *   unless that commit kept the old last row (`openRetainedTailPass`).
 *   The reader is still judged as ever; only the write waits, and the one
 *   correction owed is issued when the hold ends.
 * - iOS WebKit can drop a write after it has landed the view on the end -
 *   the hold's close correction, an ordinary correction, or the list's own
 *   write as a reply's row enters below the view: the view falls back to
 *   where it was written from, over the end the write reached or a lower one
 *   the content has since shrunk to. WebKit then holds that offset, and can
 *   drop later writes back to it, the correction issued over the fall-back
 *   among them. A return there is the browser's, not the reader leaving, and
 *   is corrected again each time, until reader input or an unannounced move
 *   anywhere else.
 * - Both the listener and the observer skip unmeasurable geometry
 *   (`clientHeight === 0`, e.g. a `display:none` pane) rather than treating it
 *   as a confirmed edge - the permission ref is simply left as whatever it
 *   last legitimately was.
 *
 * Nothing here reads or writes `permissionRef` during render - the ref is
 * only ever touched inside an event handler (`scroll`/`ResizeObserver`
 * callback) or an effect, so there is no "which speculative render committed
 * this write" ambiguity for React to retry or abandon.
 */
export function useChatTimelineFollowLatch(
  listRef: RefObject<LegendListRef | null>,
  initialScrollAtEnd: boolean,
  hasRows: boolean,
  options: ChatTimelineFollowLatchOptions,
): ChatTimelineFollowLatch {
  const {
    onFollowIntentChange,
    onReaderGesture,
    isCorrectionSuppressed,
    resolveSuppressedEndLanding,
    isReattachSuppressed,
    isTailOutsideList,
    onReaderContact,
    isPassiveReattachProven,
  } = options;
  const permissionRef = useRef(initialScrollAtEnd);
  const onReaderContactRef = useRef(onReaderContact);
  const readerViewRef = useRef(options.readerView);
  useLayoutEffect(() => {
    readerViewRef.current = options.readerView;
  }, [options.readerView]);
  const [scrollNode, setScrollNode] = useState<HTMLElement | null>(null);
  const onFollowIntentChangeRef = useRef(onFollowIntentChange);
  const onReaderGestureRef = useRef(onReaderGesture);
  const correctionGenerationRef = useRef(0);
  const readerGestureGenerationRef = useRef(0);
  const lastReaderInputAtRef = useRef<number | null>(null);
  const lastFollowGrantRef = useRef<AppLogFields | null>(null);
  // Where a reader's own departure stands, until it ends: they follow again,
  // arrive at the end, gesture toward it, or the turn's rest finds them at
  // the strict bottom with no report of theirs owed. Each report of theirs off the strict bottom moves it
  // to where they are, so the list clamping its end to meet that offset is
  // not the reader returning, while one past it is. A write the app or the
  // list announces moves it with the view: that write is not the reader
  // moving either.
  const readerDepartureScrollTopRef = useRef<number | null>(null);
  // A reader detached with no report of theirs (a mount off the end, a
  // navigation's landing, a restore) owes a departure, so an end that comes
  // to them is the list's. On the strict bottom none can be taken: a detached
  // latch there is stale, and maintenance heals it. A gesture toward the end
  // forgives it, as it ends a departure.
  const departureOwedRef = useRef(!initialScrollAtEnd);
  // Whether the departure was published ahead of its gesture's report (the
  // tail moving away from a wheel up no report has followed, or a read
  // seeing a pan before its scroll event), until a report arrives. Only then
  // may a report of the reader's own still come, so only then does the turn's
  // rest leave them held at the strict bottom (`reconcileTurnAtRest`). A wheel
  // a nested scroller owned may never move the transcript: that scroller's
  // `scrollend` ends the wait instead (`handleScrollEnd`).
  const departureAwaitsReportRef = useRef<DepartureAwaitingReport>(null);
  // Whether an unannounced departure is retiring the list's end command.
  // Retiring it can finish the list's first-paint scroll, which releases the
  // scroll report the list held back while it painted: that report is the
  // departure's own move, arriving before the reader is published as detached.
  const publishingDepartureRef = useRef(false);
  const armedReaderDepartureRef = useRef<ArmedReaderDeparture>(null);
  const activeCorrectionRef = useRef<ActiveEndCorrection | null>(null);
  const pendingEndCorrectionScrollRef = useRef<Promise<void> | null>(null);
  // Whether a scrollbar press is still held. A drag under it moves the view
  // and reports late, so a correction that leaves the list a queued end
  // command can land it after the drag has moved on - see `startEndCorrection`.
  // The press's own release is not reliable evidence on its own: it can be
  // delivered to another element entirely, so every clear below stands for it.
  const pressIsDownRef = useRef(false);
  const typedFieldRef = useRef<TypedField | null>(null);
  const readerEndCandidateRef = useRef<ReaderEndCandidate | null>(null);
  const shortReaderGestureRef = useRef<number | null>(null);
  const retirePartialWheel = useCallback((continues: boolean) => {
    if (continues) return;
    if (
      shortReaderGestureRef.current === readerGestureGenerationRef.current &&
      !readerEndCandidateRef.current?.reached
    )
      readerEndCandidateRef.current = null;
  }, []);
  // From a touch lift until the next reader input or owned navigation: the
  // momentum after the lift is the reader's own motion, with no touch event
  // to say where it is heading.
  const readerMomentumEndRef = useRef<ReaderMomentumEnd | null>(null);
  // Under a finger whose last delivered `touchmove` went away from the end:
  // the lowest the view has rested since that `touchmove`, carried with every
  // announced write. Null when the contact's last movement is not known to be
  // away. A reversal may deliver no `touchmove`, so it is the view rising off
  // this floor that says the finger turned back (`noteReaderLift`).
  const touchAwayFloorRef = useRef<number | null>(null);
  // Where the view would be had only the app, the list and the browser moved
  // it since the latest scroll report, or read of it. A finger landing on a
  // fling gives iOS no touch event for its whole contact, so its pan shows
  // only as scroll reports: a report above this is that pan, and so is a
  // view read above it before its report arrives. The app and the list
  // announce every write they make (`CHAT_TIMELINE_SCROLLER_MOVED_EVENT`),
  // and the browser moves the view only by clamping it onto a lower end,
  // which leaves it on the end, or by dropping a write that landed it on the
  // end (`isDroppedEndWrite`). Null while the movement is announced
  // reader input's, until the next report or the touch's lift; from a lift a
  // held-back write may land after, until the next report; and before the
  // first.
  const expectedScrollTopRef = useRef<number | null>(null);
  // The follow ledger can rebase on a report while a wheel's first movement
  // is still owed. That rebase cannot make a pre-wheel reading point current.
  const readerAnchorTravelRef = useRef<ReaderAnchorTravel | null>(null);
  // A box with no area (a `display:none` ancestor) has no offset to keep:
  // collapsing resets it with no report, so the expected offset would
  // describe a view that is gone, and the first read once the box is laid out
  // again would charge the reset to the reader as a departure. Unknown, that
  // read finds nothing moved; only a report starts the ledger again, as after
  // reader input. Maintenance calls this when it finds the box unmeasurable,
  // and the latch's own resize observer runs maintenance when the box goes to
  // zero, so a box that collapses at its hide or later while hidden is
  // covered alike.
  const forgetCollapsedView = useCallback((): void => {
    expectedScrollTopRef.current = null;
  }, []);
  // The whole geometry this latch last saw, which the ledger above keeps only
  // the offset of. A viewport resize can clamp the view with nothing to announce
  // it, and the only way to know the browser did that is to compare the end
  // the content and the viewport reached then against the one they reach now
  // (`viewportResizeClamp`).
  const lastObservedGeometryRef = useRef<ChatTimelineScrollGeometry | null>(
    null,
  );
  const wheelHistoryRef = useRef<WheelEndHistory>({
    ends: [],
    last: null,
    adjustment: null,
    translated: false,
  });
  // A write announced under a finger read back short of what it asked for:
  // iOS holds it back and lands it after the lift, unannounced.
  const touchWriteMayLandRef = useRef(false);
  // From such a lift until the next scroll report: the offsets a late landing
  // would shift (the ledger, a published departure) are taken from that
  // report, not from the view the lift saw.
  const liftAwaitsLandingRef = useRef(false);
  const lastTouchClientYRef = useRef<number | null>(null);
  /** Whether a finger is on the transcript now (its last touch left one). */
  const fingerDownRef = useRef(false);
  /** Surfaces holding the contact (`holdContact`), apart from fingers. */
  const contactHoldersRef = useRef(0);
  /** The arm and release `holdContact` uses, from the effect that owns the
   *  transcript's touch listeners. */
  const contactRef = useRef<{
    readonly arm: () => void;
    readonly release: () => void;
  } | null>(null);
  // Whether an owned free navigation still owns the view: from its begin
  // until its completion, reader input, an end navigation or unmount. Its
  // arm cannot say so - the navigation's own first report may consume it.
  const ownsFreeNavigationRef = useRef(false);
  // The strict end an owned free navigation's latest offset write aimed at,
  // carried with range moves until the navigation finishes or changes hands.
  const ownedFreeNavigationTargetEndRef = useRef<number | null>(null);
  // The send's void and replacement hold automatic correction: while the
  // transcript window is voided, and through a replacement commit that brings
  // a new last row and the frame after it. The list's content is estimates
  // then, and WebKit reverts, clamps or reorders a write issued in a frame
  // whose scrollable size changes - a write the ledger would read back as the
  // reader leaving. Each bit is set and cleared by its own signal
  // (`setWindowInvalidated`, `openStructuralHold`, `closeStructuralHold`).
  const windowInvalidatedRef = useRef(false);
  const structuralHoldRef = useRef(false);
  const carryHoldRef = useRef<symbol | null>(null);
  // Lifts the void's bit for a commit that kept the old last row, until the
  // window is valid again or `closeStructuralHold`.
  const retainedTailPassRef = useRef(false);
  // A correction the hold kept from being issued, issued once when both bits
  // clear (`flushOwedCorrection`).
  const owedCorrectionRef = useRef(false);
  // The latest announced write, the app's or the list's, that landed the view
  // on the end, until a scroll report finds the view anywhere but on that end
  // or a lower one, or reader input. A newer such write replaces it; a hold
  // opening does not, since the browser can drop the write in the very frame
  // a send voids the window. iOS WebKit can drop such a write after it has
  // landed: the view is back at the offset it was written from, over the end
  // the write reached or one the content has shrunk to since. The ledger
  // expects the end the write reached, so it would read that fall-back as the
  // reader leaving (`isDroppedEndWrite`).
  const endWriteRef = useRef<EndWrite | null>(null);
  // The offset the browser dropped an end write back to, from that fall-back
  // until reader input or an unannounced move anywhere else. WebKit holds the
  // view there: it can drop later writes back to it, the correction issued
  // over the fall-back among them, and one two writes on over an end that has
  // grown since (`isAtHeldOffset`). A strict-end report does not end it - the
  // page can read a write as landed while WebKit still holds the offset - and
  // neither does a hold opening.
  const heldOffsetRef = useRef<HeldOffset | null>(null);
  // Who owns the view, as a generation that moves each time it changes hands:
  // the reader takes it, follow is granted, a navigation or a restore starts.
  // A reader's anchor is taken under the generation in force and is good for
  // that generation only.
  const ownerGenerationRef = useRef(1);
  const questionClampGenerationRef = useRef<number | null>(null);
  // The generation of the anchor the list was last given, until the
  // generation moves past it.
  const suppliedGenerationRef = useRef<number | null>(null);
  const suppliedCandidatesRef = useRef<readonly SuppliedReaderCandidate[]>([]);
  const suppliedProjectionRef = useRef<LegendListReaderAnchor | undefined>(
    undefined,
  );
  const heldReaderRef = useRef<HeldReaderEvidence | null>(null);
  const evaluatingHeldReaderRef = useRef(false);
  const schedulePassiveRecheckRef = useRef<(() => void) | null>(null);
  const passiveProofRef = useRef(isPassiveReattachProven);
  const pendingReplayRef = useRef<{
    readonly owner: number;
    readonly gesture: number;
    readonly cause: PassiveReplayCause;
    readonly isCurrent: () => boolean;
    readonly onGranted: () => void;
  } | null>(null);
  const [readerAnchorStore] = useState(() =>
    createReaderAnchorStore(!initialScrollAtEnd),
  );
  // The frame that checks whether a detached reader's view has settled, and
  // whether a report arrived since the last check.
  const readerAnchorRejectedGenerationRef = useRef<number | null>(null);
  const readerLandingOffsetRef = useRef<number | null>(null);
  const readerAnchorSettleFrameRef = useRef<number | null>(null);
  const reportSinceSettleCheckRef = useRef(false);
  const concealedRef = useRef(false);

  useLayoutEffect(
    () => () => {
      ownsFreeNavigationRef.current = false;
      ownedFreeNavigationTargetEndRef.current = null;
      if (readerAnchorSettleFrameRef.current !== null) {
        cancelAnimationFrame(readerAnchorSettleFrameRef.current);
        readerAnchorSettleFrameRef.current = null;
      }
    },
    [],
  );

  const isLayoutHeld = useCallback(
    (): boolean =>
      structuralHoldRef.current ||
      carryHoldRef.current !== null ||
      (windowInvalidatedRef.current && !retainedTailPassRef.current),
    [],
  );

  useLayoutEffect(() => {
    onFollowIntentChangeRef.current = onFollowIntentChange;
  }, [onFollowIntentChange]);

  useLayoutEffect(() => {
    onReaderGestureRef.current = onReaderGesture;
  }, [onReaderGesture]);

  useLayoutEffect(() => {
    onReaderContactRef.current = onReaderContact;
  }, [onReaderContact]);

  useLayoutEffect(() => {
    passiveProofRef.current = isPassiveReattachProven;
    schedulePassiveRecheckRef.current?.();
  }, [isPassiveReattachProven]);

  // The view changes hands. An anchor the list was given under the generation
  // that ends is retired there at once, with any command the list holds: a
  // pass between now and the next commit must not write the reader back.
  const moveOwnerGeneration = useCallback((): boolean => {
    readerLandingOffsetRef.current = null;
    const retired = ownerGenerationRef.current;
    ownerGenerationRef.current = retired + 1;
    heldReaderRef.current = null;
    pendingReplayRef.current = null;
    schedulePassiveRecheckRef.current?.();
    const wasSupplied = suppliedGenerationRef.current === retired;
    if (wasSupplied) {
      suppliedGenerationRef.current = null;
      suppliedProjectionRef.current = undefined;
      listRef.current?.retireReaderAnchor(retired);
    }
    readerAnchorStore.publish({
      detached: !permissionRef.current,
      capture: null,
    });
    return wasSupplied;
  }, [listRef, readerAnchorStore]);

  const hasCurrentReaderAnchor = useCallback(
    (): boolean =>
      readerAnchorStore.source.getSnapshot().capture?.generation ===
      ownerGenerationRef.current,
    [readerAnchorStore],
  );

  // Takes the reader's anchor where the view stands now, under the generation
  // in force. Only a detached reader has one.
  const captureReaderAnchorNow = useCallback((): void => {
    if (
      permissionRef.current ||
      concealedRef.current ||
      readerAnchorTravelRef.current !== null
    )
      return;
    const list = listRef.current;
    if (!list || list.getState().readerAnchorCaptureBlocked) return;
    const capture = captureReaderAnchor(list, readerViewRef.current, {
      generation: ownerGenerationRef.current,
      landingOffset: readerLandingOffsetRef.current,
      typed: typedFieldRef.current,
    });
    if (capture === null) return;
    expectedScrollTopRef.current ??= restingScrollTop(
      readScrollGeometry(list.getScrollableNode()),
    );
    readerAnchorStore.publish({ detached: true, capture });
  }, [listRef, readerAnchorStore]);

  // Whether a detached reader's anchor may be taken where the view settles:
  // nothing else owns the view (an owned navigation, a restore, concealment)
  // and no contact is still moving it (a finger down, a scrollbar press).
  const readerAnchorMayCapture = useCallback(
    (): boolean =>
      !permissionRef.current &&
      !hasCurrentReaderAnchor() &&
      readerAnchorTravelRef.current === null &&
      !ownsFreeNavigationRef.current &&
      isCorrectionSuppressed?.() !== true &&
      !concealedRef.current &&
      armedReaderDepartureRef.current?.source !== "touch" &&
      !pressIsDownRef.current,
    [hasCurrentReaderAnchor, isCorrectionSuppressed],
  );

  const captureReaderAnchorIfFree = useCallback((): void => {
    if (readerAnchorSettleFrameRef.current !== null) {
      cancelAnimationFrame(readerAnchorSettleFrameRef.current);
      readerAnchorSettleFrameRef.current = null;
    }
    if (readerAnchorMayCapture()) captureReaderAnchorNow();
  }, [captureReaderAnchorNow, readerAnchorMayCapture]);

  // A single tall message can fill the entire viewport. When it is really
  // deleted there is no surviving visible candidate. Keep the nearest
  // mounted neighbour at its measured offset under the same generation.
  const captureBeforeTurnPublication = useCallback(
    (
      survives: (id: string) => boolean,
      recordFor: ReadingRecord | null,
    ): void => {
      captureReaderAnchorIfFree();
      const capture = readerAnchorStore.source.getSnapshot().capture;
      const list = listRef.current;
      if (
        !list ||
        !capture ||
        permissionRef.current ||
        capture.generation !== ownerGenerationRef.current
      )
        return;
      let { reading, rows } = capture;
      // The row may survive with a different paragraph. Preserve the old
      // owner once, even through a second publication before the next paint.
      if (reading?.blockId && reading.recordId === undefined) {
        const recordId = recordFor?.(
          reading.row.rowId,
          reading.blockId,
          reading.head,
        );
        reading = { ...reading, recordId: recordId ?? null };
      }
      if (!rows.some((row) => survives(row.rowId))) {
        const neighbour = nearestPublishedNeighbour(list, survives);
        if (neighbour) rows = [...rows, neighbour];
      }
      if (reading !== capture.reading || rows !== capture.rows)
        readerAnchorStore.publish({
          detached: true,
          capture: { ...capture, reading, rows },
        });
    },
    [captureReaderAnchorIfFree, listRef, readerAnchorStore],
  );

  // A detached reader with no anchor under this generation: the view may
  // still be moving. Their anchor is taken once a whole frame passes with no
  // scroll report, if nothing else owns the view by then; whatever ends that
  // ownership (a lift, a release, a landing, the tile shown) looks again.
  const noteReaderAnchorActivity = useCallback((): void => {
    if (
      permissionRef.current ||
      hasCurrentReaderAnchor() ||
      readerAnchorTravelRef.current !== null
    )
      return;
    reportSinceSettleCheckRef.current = true;
    if (readerAnchorSettleFrameRef.current !== null) return;
    const check = (): void => {
      readerAnchorSettleFrameRef.current = null;
      if (reportSinceSettleCheckRef.current) {
        reportSinceSettleCheckRef.current = false;
        readerAnchorSettleFrameRef.current = requestAnimationFrame(check);
        return;
      }
      if (!readerAnchorMayCapture()) return;
      if (listRef.current?.getState().readerAnchorCaptureBlocked) {
        readerAnchorSettleFrameRef.current = requestAnimationFrame(check);
      } else {
        captureReaderAnchorNow();
      }
    };
    readerAnchorSettleFrameRef.current = requestAnimationFrame(check);
  }, [
    captureReaderAnchorNow,
    hasCurrentReaderAnchor,
    listRef,
    readerAnchorMayCapture,
  ]);

  const finishReaderAnchorTravel = useCallback((): void => {
    if (readerAnchorTravelRef.current === null) return;
    readerAnchorTravelRef.current = null;
    noteReaderAnchorActivity();
  }, [noteReaderAnchorActivity]);

  // Reader input that will move the view, or a move the app is about to make
  // or has just made for a detached reader: the anchor under this generation
  // is retired before anything can hold the view against it, and a new one is
  // taken where the view settles.
  const retireReaderAnchorForMove = useCallback(
    (reason: "move" | "answer" | "touch-contact"): boolean => {
      const keepLanding =
        reason === "touch-contact" ? readerLandingOffsetRef.current : null;
      if (permissionRef.current) return false;
      if (reason === "move" && typedFieldRef.current !== null) {
        typedFieldRef.current = { ...typedFieldRef.current, held: false };
      }
      const cancelled = hasCurrentReaderAnchor() && moveOwnerGeneration();
      readerLandingOffsetRef.current = keepLanding;
      noteReaderAnchorActivity();
      return cancelled;
    },
    [hasCurrentReaderAnchor, moveOwnerGeneration, noteReaderAnchorActivity],
  );

  // Input that can move the view retires the anchor. Input that cannot keeps
  // it: a gesture toward an edge the view is already at, and a wheel of under
  // a pixel, which its travel retires only once a report shows the view moved
  // (`noteReportMovement`). The ledger restarts at that gesture's report, as
  // for any input that can move the view. A content press keeps the anchor
  // and its expected offset, so a native reveal that preceded the press can
  // still be detected once its scroll report arrives.
  const prepareReaderAnchorForIntent = useCallback(
    (
      intent: ChatTimelineReaderGestureIntent,
      reach: ReaderInputReach,
    ): boolean => {
      const moves = intent.publishesReaderPosition && reach !== "none";
      const cancelled =
        moves && reach === "any" && retireReaderAnchorForMove("move");
      if (moves || !hasCurrentReaderAnchor()) {
        expectedScrollTopRef.current = null;
      }
      return cancelled;
    },
    [hasCurrentReaderAnchor, retireReaderAnchorForMove],
  );

  // The app moved a detached reader's view (an inline editor keeping its
  // caret in view): their anchor gives way to it. The list's own writes are
  // what holds the anchor.
  const noteReaderAnchorWrite = useCallback(
    (
      move: ChatTimelineScrollerMove,
      geometry: ChatTimelineScrollGeometry | null,
      droppedEndWrite: boolean,
    ): void => {
      if (move.source !== "list") {
        readerAnchorTravelRef.current = null;
        // A resize or history load can displace the sole visible card.
        // Revealing it must not cancel the hold that resumes follow on exit.
        retireReaderAnchorForMove(move.source === "answer" ? "answer" : "move");
        return;
      }
      const travel = readerAnchorTravelRef.current;
      if (travel?.kind === "gesture" && travel.accountedTop !== null) {
        if (geometry !== null && isChatTimelineGeometryMeasurable(geometry)) {
          accountReaderAnchorEnd(travel, Math.max(0, move.fromEnd));
        }
        travel.accountedTop = droppedEndWrite
          ? move.to
          : travel.accountedTop + move.to - move.from;
      }
      accountReaderAnchorRange(travel, geometry, false);
    },
    [retireReaderAnchorForMove],
  );

  // A concealed tile's view is nothing a detached reader did: no reading of
  // it retires their anchor, takes one, or follows them (`setConcealed`).
  const isConcealedFromReader = useCallback(
    (): boolean => concealedRef.current && !permissionRef.current,
    [],
  );

  const spaceRef = useRef<ActivityFold | null>(null);
  const checkActivityFold = useCallback(() => spaceRef.current?.wake(), []);
  const cancelActiveCorrection = useCallback((): void => {
    const correction = activeCorrectionRef.current;
    if (correction !== null && correction.animationFrameId !== null) {
      cancelAnimationFrame(correction.animationFrameId);
    }
    activeCorrectionRef.current = null;
    correction?.fold?.pause();
  }, []);

  // LegendList holds a correction's scrollToEnd behind data/layout readiness,
  // and clearing retry bookkeeping does not retire it. Cancel it, and write
  // nothing: an offset command would be held the same way, then land the
  // offset read here over wherever the reader has moved since.
  //
  // A jump can replace a queued correction in the same task. Match the
  // exact end promise before retiring anything from the list's queue.
  const supersedePendingEndCorrection = useCallback((): void => {
    const expected = pendingEndCorrectionScrollRef.current;
    if (expected === null) return;
    pendingEndCorrectionScrollRef.current = null;
    listRef.current?.cancelPendingEndScroll(expected);
  }, [listRef]);

  // Reader input: the view is the reader's to move from here, so no fall-back
  // is excused.
  const retireEndWrites = useCallback((): void => {
    endWriteRef.current = null;
    heldOffsetRef.current = null;
  }, []);

  // A write that landed the view on the end becomes the latest end write.
  const noteEndWrite = useCallback(
    (
      move: ChatTimelineScrollerMove,
      geometry: ChatTimelineScrollGeometry,
    ): void => {
      const fromScrollTop = Math.max(0, Math.min(move.from, move.fromEnd));
      if (
        !isChatTimelineGeometryMeasurable(geometry) ||
        !isChatTimelineAtStrictBottom(geometry) ||
        restingScrollTop(geometry) <=
          fromScrollTop + CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
      ) {
        return;
      }
      endWriteRef.current = {
        fromScrollTop,
        landedEnd: geometry.scrollHeight - geometry.clientHeight,
        clientHeight: geometry.clientHeight,
      };
    },
    [],
  );

  // Either hold bit rising. The correction in flight would reissue into the
  // held frames, and the end command it queued would land in them, so both
  // are retired. They are checked apart: a strict-bottom observation ends the
  // active correction while its queued command stays recorded. A following
  // reader is owed the correction they lose here.
  const holdOpened = useCallback((): void => {
    if (
      activeCorrectionRef.current !== null &&
      !activeCorrectionRef.current.fold &&
      !ownsFreeNavigationRef.current
    ) {
      cancelActiveCorrection();
    }
    supersedePendingEndCorrection();
    if (permissionRef.current) owedCorrectionRef.current = true;
  }, [cancelActiveCorrection, supersedePendingEndCorrection]);

  // A fall-back is excused only for a reader still following under no arm or
  // owned navigation: anyone else's view is theirs to judge.
  const isFollowingUnarmed = useCallback(
    (): boolean =>
      permissionRef.current &&
      armedReaderDepartureRef.current === null &&
      !ownsFreeNavigationRef.current,
    [],
  );

  // Whether this view is WebKit holding the view at the offset it dropped an
  // end write back to: there again, off the end, in the viewport it did that
  // in, whatever was written since and wherever the end has gone. Any other
  // unannounced move ends the hold: off the end anywhere else, which is then
  // judged as any view is, or onto the end with no write that took it there,
  // which is WebKit landing the write itself. `expected` is where the ledger
  // has the view; a view still standing there has not moved, and neither has
  // one the content clamped onto a lower end.
  const isAtHeldOffset = useCallback(
    (
      geometry: ChatTimelineScrollGeometry,
      expected: number | null,
    ): boolean => {
      const held = heldOffsetRef.current;
      if (held === null) return false;
      const resting = restingScrollTop(geometry);
      const atStrictBottom = isChatTimelineAtStrictBottom(geometry);
      if (
        !atStrictBottom &&
        geometry.clientHeight === held.clientHeight &&
        Math.abs(resting - held.scrollTop) <=
          CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
      ) {
        return isFollowingUnarmed();
      }
      const moved =
        expected !== null &&
        (atStrictBottom
          ? resting > expected + CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
          : Math.abs(resting - expected) >
            CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX);
      if (moved) heldOffsetRef.current = null;
      return false;
    },
    [isFollowingUnarmed],
  );

  // Whether this view is the browser dropping an end write, which is not the
  // reader leaving. Either it is back at the offset WebKit already holds it
  // at, or it is the latest end write's fall-back: back at the offset that
  // write was made from, off an end that is the one it reached or a lower one
  // the content has shrunk to, the reader still following under no arm or
  // owned navigation. That spends the record and makes its offset the one
  // WebKit holds. Otherwise only a scroll report spends the record - the
  // report is the movement the write answers for - unless it finds the view
  // still on the end the write reached or a lower one, which a fall-back may
  // yet follow. A read, or another write's origin, can fall between the
  // list's own writes at heights the write never left, and settles nothing.
  const isDroppedEndWrite = useCallback(
    (
      geometry: ChatTimelineScrollGeometry,
      isReport: boolean,
      expected: number | null,
    ): boolean => {
      if (isAtHeldOffset(geometry, expected)) return true;
      const write = endWriteRef.current;
      if (write === null) return false;
      const endAtOrBelowLanding = isEndAtOrBelowLanding(write, geometry);
      const resting = restingScrollTop(geometry);
      if (
        endAtOrBelowLanding &&
        Math.abs(resting - write.fromScrollTop) <=
          CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX &&
        !isChatTimelineAtStrictBottom(geometry) &&
        isFollowingUnarmed()
      ) {
        endWriteRef.current = null;
        heldOffsetRef.current = {
          scrollTop: resting,
          clientHeight: geometry.clientHeight,
        };
        return true;
      }
      if (
        isReport &&
        !(endAtOrBelowLanding && isChatTimelineAtStrictBottom(geometry))
      ) {
        endWriteRef.current = null;
      }
      return false;
    },
    [isAtHeldOffset, isFollowingUnarmed],
  );

  // Whether a write found the view at `from` because the browser dropped an
  // end write, seen before any read or report of it. Only a write that left
  // the content end as it found it says which end that offset stood over.
  const isDroppedEndWriteAtOrigin = useCallback(
    (
      move: ChatTimelineScrollerMove,
      geometry: ChatTimelineScrollGeometry,
    ): boolean =>
      move.fromEnd === geometry.scrollHeight - geometry.clientHeight &&
      isDroppedEndWrite(
        { ...geometry, scrollTop: move.from },
        false,
        expectedScrollTopRef.current,
      ),
    [isDroppedEndWrite],
  );

  /** Returns whether the reader follows now: a grant is refused while the
   *  chat's tail is outside the list. */
  const setFollowIntent = useCallback(
    (requested: boolean): boolean => {
      const isFollowing = requested && isTailOutsideList?.() !== true;
      if (!isFollowing) cancelActiveCorrection();
      // Disarm only on an actual intent TRANSITION. An owned free navigation
      // (minimap/find/deep-link) arms departure while the viewport is still
      // latched at the bottom; an animated jump's first smooth-scroll frame
      // can report geometry still inside the strict-bottom epsilon, and that
      // report must not consume the armed flag - otherwise every subsequent
      // (genuinely departing) report reads as layout-owned and the latch
      // yanks the jump straight back to the tail.
      if (permissionRef.current === isFollowing) return isFollowing;
      if (isFollowing) {
        readerDepartureScrollTopRef.current = null;
        departureOwedRef.current = false;
      }
      // A touch arm outlives intent transitions: a finger that reaches the
      // strict bottom and keeps dragging is still the reader's, and only the
      // lift says the contact is over.
      if (armedReaderDepartureRef.current?.source !== "touch") {
        armedReaderDepartureRef.current = null;
      }
      permissionRef.current = isFollowing;
      // A reader who follows owns no anchor, and the view changes hands; one
      // who stops is given an anchor where their view lands or settles.
      if (isFollowing) {
        readerAnchorTravelRef.current = null;
        checkActivityFold();
        moveOwnerGeneration();
        const typed = typedFieldRef.current;
        const field = focusedField(typed);
        const list = listRef.current;
        const node = list?.getScrollableNode();
        if (typed !== null && field !== null && list && node) {
          const contentBelowPx = contentBelowField(
            field,
            node,
            chatTimelineContentEnd(list, node),
          );
          typedFieldRef.current = {
            ...typed,
            contentBelowPx,
            shownBelowPx: contentBelowPx,
            listedBelow: listedBelowField(list, field),
            held: false,
          };
        } else {
          typedFieldRef.current = null;
        }
      }
      readerAnchorStore.publish({ detached: !isFollowing, capture: null });
      if (!isFollowing) noteReaderAnchorActivity();
      onFollowIntentChangeRef.current?.(isFollowing);
      return isFollowing;
    },
    [
      cancelActiveCorrection,
      checkActivityFold,
      isTailOutsideList,
      listRef,
      moveOwnerGeneration,
      noteReaderAnchorActivity,
      readerAnchorStore,
    ],
  );

  const passiveFollowAllowed = useCallback((): boolean => {
    const held = heldReaderRef.current;
    const node = listRef.current?.getScrollableNode();
    return (
      evaluatingHeldReaderRef.current &&
      questionClampGenerationRef.current !== ownerGenerationRef.current &&
      !concealedRef.current &&
      heldReaderMatches(held, node, {
        generation: ownerGenerationRef.current,
        supplied: suppliedGenerationRef.current,
        capture: readerAnchorStore.source.getSnapshot().capture,
      }) &&
      isChatTimelineGeometryMeasurable(held.geometry) &&
      isChatTimelineAtStrictBottom(held.geometry) &&
      isCorrectionSuppressed?.() !== true &&
      isReattachSuppressed?.() !== true &&
      passiveProofRef.current?.(held.key) === true
    );
  }, [
    isCorrectionSuppressed,
    isReattachSuppressed,
    listRef,
    readerAnchorStore,
  ]);

  // A detached reader becoming a following one is the transition a reader
  // feels. What made it is kept for the host, which knows the chat, to log
  // from `onFollowIntentChange` (`takeFollowGrant`).
  const grantFollow = useCallback(
    (cause: ChatTimelineFollowGrantCause): boolean => {
      if (isTailOutsideList?.() === true) return setFollowIntent(true);
      if (
        isDetachedPassiveGrant(permissionRef.current, cause) &&
        !passiveFollowAllowed()
      )
        return false;
      if (!permissionRef.current) {
        const node = listRef.current?.getScrollableNode();
        const lastReaderInputAt = lastReaderInputAtRef.current;
        lastFollowGrantRef.current = {
          cause,
          scrollTop: node?.scrollTop ?? null,
          scrollHeight: node?.scrollHeight ?? null,
          clientHeight: node?.clientHeight ?? null,
          msSinceReaderInput:
            lastReaderInputAt === null
              ? null
              : Math.round(performance.now() - lastReaderInputAt),
          reattachSuppressed: isReattachSuppressed?.() === true,
          correctionSuppressed: isCorrectionSuppressed?.() === true,
          layoutHeld: isLayoutHeld(),
        };
      }
      return setFollowIntent(true);
    },
    [
      isCorrectionSuppressed,
      isLayoutHeld,
      isReattachSuppressed,
      isTailOutsideList,
      listRef,
      passiveFollowAllowed,
      setFollowIntent,
    ],
  );

  const noteReaderKeyAtEnd = useCallback(
    (keyEndScrollTop: number | undefined): void => {
      const node = listRef.current?.getScrollableNode();
      if (!node) return;
      const geometry = readerInputGeometry(node, keyEndScrollTop);
      if (
        isChatTimelineGeometryMeasurable(geometry) &&
        isChatTimelineAtStrictBottom(geometry)
      ) {
        grantFollow("reader-key-at-end");
      }
    },
    [grantFollow, listRef],
  );

  const requestPassiveReplay = useCallback(
    (
      cause: PassiveReplayCause,
      isCurrent: () => boolean,
      onGranted: () => void,
    ): void => {
      if (!isCurrent()) return;
      if (permissionRef.current) {
        if (grantFollow(cause)) onGranted();
        return;
      }
      pendingReplayRef.current = {
        owner: ownerGenerationRef.current,
        gesture: readerGestureGenerationRef.current,
        cause,
        isCurrent,
        onGranted,
      };
      schedulePassiveRecheckRef.current?.();
    },
    [grantFollow],
  );

  // A departure a reader owes stands at the first view off the strict bottom.
  const takeOwedDeparture = useCallback(
    (geometry: ChatTimelineScrollGeometry): void => {
      if (
        !departureOwedRef.current ||
        !isChatTimelineGeometryMeasurable(geometry) ||
        isChatTimelineAtStrictBottom(geometry)
      ) {
        return;
      }
      departureOwedRef.current = false;
      readerDepartureScrollTopRef.current = geometry.scrollTop;
    },
    [],
  );

  // A view seen in passing, which a restore still in progress may yet move.
  const noteOwedDeparture = useCallback(
    (geometry: ChatTimelineScrollGeometry): void => {
      if (isCorrectionSuppressed?.() !== true) takeOwedDeparture(geometry);
    },
    [isCorrectionSuppressed, takeOwedDeparture],
  );

  // A transition that leaves the reader detached where the view stands.
  const oweDepartureAtView = useCallback((): void => {
    if (permissionRef.current) return;
    departureOwedRef.current = true;
    const node = listRef.current?.getScrollableNode();
    if (node) takeOwedDeparture(readScrollGeometry(node));
  }, [listRef, takeOwedDeparture]);

  const takeFollowGrant = useCallback((): AppLogFields | null => {
    const grant = lastFollowGrantRef.current;
    lastFollowGrantRef.current = null;
    return grant;
  }, []);

  const setExplicitFollowIntent = useCallback(
    (isFollowing: boolean): void => {
      const wasFollowing = permissionRef.current;
      if (isFollowing) grantFollow("explicit");
      else setFollowIntent(false);
      oweDepartureAtView();
      // The host stopped a following reader where an end navigation landed
      // short: what they read is taken there.
      if (!isFollowing && wasFollowing) captureReaderAnchorIfFree();
    },
    [
      captureReaderAnchorIfFree,
      grantFollow,
      oweDepartureAtView,
      setFollowIntent,
    ],
  );

  const startReaderAnchorTravel = useCallback(
    (
      intent: ChatTimelineReaderGestureIntent,
      geometry: ChatTimelineScrollGeometry | null,
      accountedBeforeInput: number | null,
      mayMove: boolean,
    ): void => {
      if (
        !intent.publishesReaderPosition ||
        readerAnchorTravelRef.current?.kind === "touch"
      )
        return;
      // A passive wheel can have moved the viewport before dispatch. Use
      // the preceding observation so its native report can still credit it.
      const reference =
        accountedBeforeInput === null
          ? (geometry ?? lastObservedGeometryRef.current)
          : (lastObservedGeometryRef.current ?? geometry);
      readerAnchorTravelRef.current =
        mayMove && intent.direction !== "indeterminate"
          ? {
              kind: "gesture",
              accountedTop:
                accountedBeforeInput ??
                (reference === null ? null : restingScrollTop(reference)),
              observedScrollEnd:
                reference === null ? null : maxScrollTop(reference),
              credited: false,
            }
          : null;
    },
    [],
  );

  const noteReaderInput = useCallback(
    (
      intent: ChatTimelineReaderGestureIntent,
      wheel: WheelEvent | null,
      stepPx: number | undefined,
    ): void => {
      const accountedBeforeInput = expectedScrollTopRef.current;
      const node = listRef.current?.getScrollableNode();
      const liveGeometry = node
        ? readerInputGeometry(node, intent.keyEndScrollTop)
        : null;
      const geometry =
        liveGeometry !== null && isChatTimelineGeometryMeasurable(liveGeometry)
          ? liveGeometry
          : null;
      const blocksAutomaticCorrection = readerGestureMayMove(
        geometry,
        accountedBeforeInput,
        intent.direction,
      );
      // Releasing a supplied anchor also cancels any command it owns.
      const listCommandAlreadyCancelled = prepareReaderAnchorForIntent(
        intent,
        readerInputReach(blocksAutomaticCorrection, wheel),
      );
      readerGestureGenerationRef.current += 1;
      noteReaderInputTime(lastReaderInputAtRef, intent);
      readerMomentumEndRef.current = null;
      retireEndWrites();
      if (intent.direction === "toward-end") {
        readerDepartureScrollTopRef.current = null;
        departureOwedRef.current = false;
      }
      pressIsDownRef.current = pressStandsAfterIntent(
        intent,
        pressIsDownRef.current,
      );
      const readerGestureGeneration = readerGestureGenerationRef.current;
      ownsFreeNavigationRef.current = false;
      ownedFreeNavigationTargetEndRef.current = null;
      cancelActiveCorrection();
      const isTouchContact =
        armedReaderDepartureRef.current?.source === "touch";
      startReaderAnchorTravel(
        intent,
        geometry,
        accountedBeforeInput,
        blocksAutomaticCorrection,
      );
      // A gesture toward the end never departs from it: while follow holds,
      // a report short of the tail means the tail grew before the report
      // arrived. It arms no departure - replacing one armed before it, whose
      // report would now detach a reader asking for the tail - and leaves a
      // queued end command to land.
      const continuesFollow =
        permissionRef.current &&
        intent.direction === "toward-end" &&
        !isTouchContact;
      if (
        intentReplacesArm(
          armedReaderDepartureRef.current,
          blocksAutomaticCorrection,
        )
      ) {
        armedReaderDepartureRef.current = readerGestureArm(
          intent,
          continuesFollow,
          blocksAutomaticCorrection,
          geometry,
        );
      }
      // A slice edge can stay mounted when the list extends. Track the
      // gesture's travel, but only the live chat bottom can finish it.
      const origin = gestureAccountedOrigin(readerAnchorTravelRef.current);
      readerEndCandidateRef.current = readerEndCandidateFor({
        keyStep: intent.keyEndScrollTop !== undefined,
        stepPx,
        direction: intent.direction,
        geometry,
        wheelEnds: queuedWheelEnds({
          live: geometry,
          wheel,
          history: wheelHistoryRef.current,
          origin,
          list: listRef.current,
        }),
        arm: armedReaderDepartureRef.current,
        readerGestureGeneration,
        list: listRef.current,
        tailOutside: isTailOutsideList?.() === true,
        accountedOrigin: origin,
      });
      wheelHistoryRef.current.ends.length = 0;
      wheelHistoryRef.current.adjustment = null;
      wheelHistoryRef.current.translated = false;
      if (
        intent.publishesReaderPosition &&
        blocksAutomaticCorrection &&
        !continuesFollow &&
        geometry !== null
      ) {
        supersedePendingEndCorrection();
      }
      onReaderGestureRef.current?.(
        readerGestureReport(
          intent,
          blocksAutomaticCorrection,
          listCommandAlreadyCancelled,
        ),
      );
    },
    [
      cancelActiveCorrection,
      isTailOutsideList,
      listRef,
      retireEndWrites,
      startReaderAnchorTravel,
      prepareReaderAnchorForIntent,
      supersedePendingEndCorrection,
    ],
  );

  const noteReaderGesture = useCallback(
    (intent: ChatTimelineReaderGestureIntent): void => {
      noteReaderInput(intent, null, intent.stepPx);
    },
    [noteReaderInput],
  );

  // Whether a read of the view outside a scroll report finds it moved away
  // from the end past everything announced since the ledger's last offset:
  // a scroll the browser applied ahead of its report, which a task between
  // the two (a resize, a commit, a correction's frame) can read. The next is
  // measured from it, as from a report. The ledger is left null: only a
  // report starts it again after reader input, whose arm decides until then.
  // A detached reader's view found somewhere nothing announced, in either
  // direction: their own scroll by input the app never saw (Space handled by
  // the browser, autoscroll, a drag's edge scroll), or one the list's hold
  // already wrote back, which `noteScrollerMoved` carries as the difference.
  // Their anchor is retired so it stops holding against them. The browser's
  // own moves are not theirs: dropping an end write, or clamping the view onto
  // an end that came down to it, which only ever lowers the offset.
  const detachedOffsetMovedWithoutReport = useCallback(
    (
      geometry: ChatTimelineScrollGeometry,
      expected: number | null,
    ): boolean => {
      if (
        permissionRef.current ||
        concealedRef.current ||
        expected === null ||
        !isChatTimelineGeometryMeasurable(geometry)
      ) {
        return false;
      }
      const resting = restingScrollTop(geometry);
      return (
        Math.abs(resting - expected) > CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX &&
        (!isChatTimelineAtStrictBottom(geometry) || resting > expected)
      );
    },
    [],
  );

  const noteUnannouncedDetachedMove = useCallback(
    (
      geometry: ChatTimelineScrollGeometry,
      expected: number | null,
      droppedEndWrite: boolean,
    ): void => {
      if (
        !droppedEndWrite &&
        detachedOffsetMovedWithoutReport(geometry, expected)
      ) {
        retireReaderAnchorForMove("move");
        onReaderContactRef.current?.();
      }
    },
    [detachedOffsetMovedWithoutReport, retireReaderAnchorForMove],
  );

  // A native scroll can move the detached view before its report reaches
  // the latch. Decline that generation synchronously, then publish the
  // retirement after the list finishes choosing and applying its writer.
  const canHoldReaderAnchor = useCallback(
    (generation: number): boolean => {
      const node = listRef.current?.getScrollableNode();
      if (
        generation !== ownerGenerationRef.current ||
        generation === readerAnchorRejectedGenerationRef.current ||
        !travelLeavesAnchorHolding(readerAnchorTravelRef.current, node) ||
        permissionRef.current ||
        concealedRef.current
      ) {
        return false;
      }
      const expected = expectedScrollTopRef.current;
      if (
        !node ||
        expected === null ||
        Math.abs(node.scrollTop - expected) <=
          CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX ||
        !detachedOffsetMovedWithoutReport(readScrollGeometry(node), expected)
      ) {
        return true;
      }
      readerAnchorRejectedGenerationRef.current = generation;
      queueMicrotask(() => {
        if (generation !== ownerGenerationRef.current) return;
        retireReaderAnchorForMove("move");
        onReaderContactRef.current?.();
      });
      return false;
    },
    [detachedOffsetMovedWithoutReport, listRef, retireReaderAnchorForMove],
  );

  const noteViewRead = useCallback(
    (geometry: ChatTimelineScrollGeometry): boolean => {
      // A read can see the browser drop an end write before the report of it
      // arrives, as a report can (`noteReportMovement`).
      const expected = expectedScrollTopRef.current;
      const droppedEndWrite = isDroppedEndWrite(geometry, false, expected);
      accountReaderAnchorRange(
        readerAnchorTravelRef.current,
        geometry,
        droppedEndWrite,
      );
      if (expected === null) return false;
      const resting = restingScrollTop(geometry);
      noteUnannouncedDetachedMove(geometry, expected, droppedEndWrite);
      expectedScrollTopRef.current = resting;
      return (
        !droppedEndWrite &&
        resting < expected - CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
      );
    },
    [isDroppedEndWrite, noteUnannouncedDetachedMove],
  );

  // A following reader under no arm whose view moved away from the end,
  // unannounced, is moving it themselves - a pan no touch event announced,
  // or a wheel's scroll that outlived the arm it shared: their departure,
  // published as a delivered `touchmove` would have.
  const publishUnannouncedDeparture = useCallback(
    (geometry: ChatTimelineScrollGeometry, movedAway: boolean): boolean => {
      if (
        // A retained hidden pane can report layout movement, but no reader pan.
        concealedRef.current ||
        !movedAway ||
        !permissionRef.current ||
        armedReaderDepartureRef.current !== null ||
        ownsFreeNavigationRef.current
      ) {
        return false;
      }
      readerDepartureScrollTopRef.current = geometry.scrollTop;
      departureAwaitsReportRef.current = null;
      publishingDepartureRef.current = true;
      supersedePendingEndCorrection();
      publishingDepartureRef.current = false;
      onReaderGestureRef.current?.({
        direction: "away-from-end",
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
        // The view is already off the end, unannounced: it moved.
        viewportCanAnswer: true,
      });
      setFollowIntent(false);
      return true;
    },
    [setFollowIntent, supersedePendingEndCorrection],
  );

  const createActiveCorrection = useCallback((): ActiveEndCorrection => {
    cancelActiveCorrection();
    const correction: ActiveEndCorrection = {
      generation: correctionGenerationRef.current + 1,
      readerGestureGeneration: readerGestureGenerationRef.current,
      attempts: 0,
      animationFrameId: null,
    };
    correctionGenerationRef.current = correction.generation;
    activeCorrectionRef.current = correction;
    return correction;
  }, [cancelActiveCorrection]);

  // A native pan can own the whole contact without delivering touchmove.
  // Its scroll reports may keep arriving after the lift until the list settles.
  const readerTravelPending = useCallback(
    (purpose: "follow" | "clearance"): boolean => {
      const arm = armedReaderDepartureRef.current;
      // A passive wheel can land before dispatch. Its departure arm then
      // outlives the travel it guards. After rest it still blocks follow,
      // but cannot prevent removing space below a detached reader.
      const away =
        purpose === "clearance" &&
        !permissionRef.current &&
        armAwaitsScrollAway(arm);
      return (
        (!away && armBlocksAutomaticCorrection(arm)) ||
        pressIsDownRef.current ||
        readerAnchorTravelRef.current !== null ||
        readerMomentumEndRef.current !== null
      );
    },
    [],
  );

  /**
   * The browser clamping the view during resize, absorbed as the
   * announced writes above are: every reference that judges the reader against
   * a stored offset moves by what the clamp moved the view, and this
   * observation charges the reader with none of it.
   *
   * It runs before the ledger is read on every path that reads it - a scroll
   * report, a maintenance read, and a correction's validation frame - because a
   * lower offset is what the ledger turns into the reader having moved away.
   *
   * The ends a reader is headed for are left, here as at an announced write:
   * they name content, and the clamp moved none.
   */
  const noteViewportResizeClamp = useCallback(
    (geometry: ChatTimelineScrollGeometry): void => {
      const reference = lastObservedGeometryRef.current;
      lastObservedGeometryRef.current = geometry;
      // A slice can lose the tail without changing its measured height.
      // Its edge cannot be a wheel destination when the slice extends.
      if (permissionRef.current || isTailOutsideList?.() === true) {
        forgetWheelEnds(wheelHistoryRef.current);
      } else {
        noteEndBeforeGrowth(
          wheelHistoryRef.current,
          reference,
          geometry,
          listRef.current,
        );
      }
      if (reference === null) return;
      retirePartialWheel(wheelRangeContinues(reference, geometry));
      if (
        readerEndCandidateRef.current?.reached === false &&
        isReattachSuppressed?.() === true &&
        uncreditedTravelClampedToEnd(
          readerAnchorTravelRef.current,
          reference,
          geometry,
        )
      ) {
        // Recovery consumed the viewport's movement before the wheel reported
        // any. A later unattributed offset cannot revive that wheel's arrival.
        readerEndCandidateRef.current = null;
        shortReaderGestureRef.current = readerGestureGenerationRef.current;
      }
      const delta = accountVisibleRange(
        reference,
        geometry,
        spaceRef.current,
        () => readerTravelPending("follow"),
      );
      if (delta === null) return;
      accountReaderAnchorViewportClamp(
        readerAnchorTravelRef.current,
        reference.scrollTop + delta,
      );
      const departure = readerDepartureScrollTopRef.current;
      if (departure !== null) {
        readerDepartureScrollTopRef.current = departure + delta;
      }
      armedReaderDepartureRef.current = armCarriedBy(
        armedReaderDepartureRef.current,
        delta,
        "range",
      );
      if (ownedFreeNavigationTargetEndRef.current !== null) {
        ownedFreeNavigationTargetEndRef.current += delta;
      }
      // The lift a momentum travels from, as at an announced write: the clamp
      // moved the view it is read against, so travel across the clamp is the
      // same travel it was. Left behind, the clamp's own pixels would come off
      // a lifted finger's momentum and a tail regrowing over the clamp - the
      // frame this absorbs - is where that would be read.
      const momentum = readerMomentumEndRef.current;
      if (momentum !== null) {
        readerMomentumEndRef.current = {
          ...momentum,
          liftScrollTop: momentum.liftScrollTop + delta,
        };
      }
      const awayFloor = touchAwayFloorRef.current;
      if (awayFloor !== null) {
        touchAwayFloorRef.current = awayFloor + delta;
      }
      const expected = expectedScrollTopRef.current;
      if (expected !== null) {
        expectedScrollTopRef.current = expected + delta;
      }
    },
    [
      isReattachSuppressed,
      isTailOutsideList,
      listRef,
      readerTravelPending,
      retirePartialWheel,
    ],
  );

  // Puts a field the person types in back where it stood with the view at the
  // end and nothing yet come in below it (`heldFieldBelowPx`).
  const keepTypedFieldInPlace = useCallback(
    (typed: TypedField, field: HTMLElement, node: HTMLElement): void => {
      const belowPx = node.clientHeight - fieldFootFromEdge(field, node);
      const shownBelowPx =
        window.devicePixelRatio < 1 ? typed.contentBelowPx : typed.shownBelowPx;
      const isInPlace = [typed.contentBelowPx, shownBelowPx].every(
        (seenPx) =>
          Math.abs(belowPx - seenPx) <= CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX,
      );
      if (isInPlace) return;
      const top = node.scrollTop + heldFieldBelowPx(typed) - belowPx;
      moveChatTimelineScroller(node, top, () => {
        node.scrollTop = top;
      });
      // The write is announced as the app's, which ends a hold.
      typedFieldRef.current = typed;
    },
    [],
  );

  const holdTypedFieldOnGrowth = useCallback(
    (list: LegendListRef, node: HTMLElement): boolean => {
      const typed = typedFieldRef.current;
      const field = focusedField(typed);
      if (
        typed !== null &&
        field !== null &&
        endLeavesTypedField(
          typed,
          field,
          node,
          chatTimelineContentEnd(list, node),
        )
      ) {
        // The list may hold an end command, or still be opening at the end:
        // both are retired before they can write. Finishing the opening
        // releases a scroll report, which is not the reader's.
        const retired = ownerGenerationRef.current;
        moveOwnerGeneration();
        publishingDepartureRef.current = true;
        list.retireReaderAnchor(retired);
        publishingDepartureRef.current = false;
        keepTypedFieldInPlace(typed, field, node);
        // Held first: stopping takes the reader's anchor.
        typedFieldRef.current = { ...typed, held: true };
        setExplicitFollowIntent(false);
        return true;
      }
      return false;
    },
    [keepTypedFieldInPlace, moveOwnerGeneration, setExplicitFollowIntent],
  );

  const canFoldActivity = useCallback(() => {
    const node = listRef.current?.getScrollableNode();
    return (
      !!node &&
      node.scrollHeight > node.clientHeight &&
      permissionRef.current &&
      !concealedRef.current &&
      !ownsFreeNavigationRef.current &&
      !readerTravelPending("follow") &&
      !fingerDownRef.current &&
      !contactHoldersRef.current &&
      isCorrectionSuppressed?.() !== true
    );
  }, [isCorrectionSuppressed, listRef, readerTravelPending]);

  const releaseActivityFold = useCallback((terminal: boolean) => {
    const space = spaceRef.current;
    if (terminal) space?.close();
    else space?.end(false);
  }, []);

  // The timeline can survive an empty list or a replacement scroll node.
  // Discard the old surface before any ordinary correction can wake it.
  const currentFold = useCallback(() => {
    const fold = spaceRef.current;
    const list = listRef.current;
    if (
      !fold ||
      (list &&
        fold.getList() === list &&
        list.getScrollableNode() === fold.node)
    )
      return fold;
    if (
      list &&
      (!permissionRef.current ||
        fingerDownRef.current ||
        contactHoldersRef.current ||
        readerTravelPending("follow")) &&
      list.getScrollableNode() === fold.node
    )
      fold.retainClearance(list);
    else fold.end(false);
    return spaceRef.current;
  }, [listRef, readerTravelPending]);

  useLayoutEffect(() => {
    currentFold();
  });

  const beginActivityFold = useCallback(
    (steer: HTMLElement, carried: boolean, exit: FoldExit) => {
      const initialList = listRef.current;
      const node = initialList?.getScrollableNode();
      if (!initialList || !node || !canFoldActivity()) {
        exit.reveal?.();
        return () => {};
      }
      let list: LegendListRef = initialList;
      const prior = currentFold();
      prior?.end(true);
      if (
        spaceRef.current ||
        listRef.current !== list ||
        list.getScrollableNode() !== node
      ) {
        exit.reveal?.();
        return () => {};
      }
      const exits = prior ? prior.exits : new Set<AbortController>();
      const id = exit.controller ?? new AbortController();
      exits.add(id);
      const budget = new ActivityReserve(
        exit,
        steer.dataset.rowKey ?? "",
        carried,
        { prior: list.getRowExtent().reserve, previous: prior?.budget },
      );
      let arrival = carried;
      const stagedRows = new Map<HTMLElement, string>();
      const stage = () => {
        const state = list.getState();
        const at = state.indexByKey(budget.steer);
        if (at === undefined) return;
        for (const [row, opacity] of stagedRows) {
          const key = row.dataset.rowKey;
          if (key && (state.indexByKey(key) ?? -1) >= at) continue;
          row.style.opacity = opacity;
          stagedRows.delete(row);
        }
        for (let i = at; i < state.data.length; i++) {
          const container: unknown = state.elementAtIndex(i);
          if (!(container instanceof HTMLElement)) continue;
          const row = container.querySelector<HTMLElement>("[data-row-key]");
          if (!row || stagedRows.has(row)) continue;
          stagedRows.set(row, row.style.opacity);
          row.style.opacity = "0";
        }
      };
      const reveal = () => {
        if (!arrival) return;
        arrival = false;
        for (const [row, opacity] of stagedRows) row.style.opacity = opacity;
        stagedRows.clear();
        exit.reveal?.();
      };
      let correction = createActiveCorrection();
      supersedePendingEndCorrection();
      const width = node.clientWidth;
      let clearanceOnly = false;
      let glideClock = new FoldClock();
      const releaseClock = new FoldClock();
      let releaseHeight: number | undefined;
      let terminal = false;
      let scheduled: number | null = null;
      const canStillFollow = () =>
        correction.readerGestureGeneration ===
          readerGestureGenerationRef.current &&
        listRef.current === list &&
        list.getScrollableNode() === node &&
        canFoldActivity();
      const owns = () =>
        spaceRef.current === fold &&
        activeCorrectionRef.current === correction &&
        canStillFollow();
      const wake = () => {
        if (spaceRef.current === fold && scheduled === null)
          scheduled = requestAnimationFrame(frame);
      };
      // A late size can describe the closed row. Once the open split
      // is lost, that size cannot authorize a move through inherited space.
      let abandoned = false;
      const observeLoss = () => {
        if (!carried || abandoned) return abandoned;
        const waiting = budget.awaitingArrival;
        if (!arrival && !waiting) return false;
        const lost =
          budget.lost ||
          !exits.has(id) ||
          !node.contains(steer) ||
          steer.dataset.rowKey !== budget.steer ||
          (exit.grid !== null && !node.contains(exit.grid)) ||
          (terminal && waiting);
        if (lost && waiting) abandoned = true;
        return lost;
      };
      const pause = () => {
        if (scheduled !== null) cancelAnimationFrame(scheduled);
        scheduled = null;
        releaseClock.suspend();
        glideClock = new FoldClock();
        observeLoss();
        reveal();
      };
      const commit = guardFoldCommit(() => {
        if (!arrival) {
          observeLoss();
          return;
        }
        if (currentFold() !== fold) return;
        stage();
        if (scheduled !== null) cancelAnimationFrame(scheduled);
        frame(undefined);
      });
      const endFold = (transfer: boolean) => {
        if (spaceRef.current !== fold) return;
        // Invalidate before invoking any callbacks, including reveal.
        spaceRef.current = null;
        if (activeCorrectionRef.current?.fold === fold)
          activeCorrectionRef.current = null;
        pause();
        if (transfer) return;
        for (const controller of exits) controller.abort();
        if (currentFold()) return;
        list.setRowReserve(0);
      };
      const observedHeight = visibleHeight(node);
      const fold: ActivityFold = {
        node,
        observedHeight,
        paidHeight: prior ? prior.paidHeight : observedHeight,
        end: endFold,
        // A new handle on the same scroller must preserve the physical range
        // until dropping the old padding cannot clamp a detached reader.
        retainClearance(next) {
          const old = list;
          const reserve = old.getRowExtent().reserve;
          if (!reserve) return endFold(false);
          list = next;
          clearanceOnly = true;
          pause();
          for (const controller of exits) controller.abort();
          if (spaceRef.current !== fold) return;
          // Track estimates on the replacement surface solely for clearance.
          // Never let measurements here grant follow or spend the old padding.
          list.setRowReserve<TranscriptListRow>(
            reserve,
            undefined,
            (...args) => {
              if (spaceRef.current !== fold || list !== next) return 0;
              budget.measure(...args);
              wake();
              return reserve;
            },
            { anchor: () => undefined, committed: wake },
          );
          // Two handles can expose the same underlying list.
          if (old.getState().sizes !== next.getState().sizes)
            old.setRowReserve(0);
          wake();
        },
        budget,
        commit,
        getList() {
          return list;
        },
        exits,
        wake,
        pause,
        close: () => {
          terminal = true;
          wake();
        },
      };
      correction.fold = spaceRef.current = fold;

      // The virtual suffix may need us to scroll before it can mount.
      // It contributes neither a target nor clearance until measured.
      const endWithout = (pixels: number) =>
        Math.max(0, chatTimelineContentEnd(list, node) - pixels);
      const measuredEnd = (discount: number) =>
        endWithout(budget.unmeasuredSuffix + discount);
      const advance = (target: number) => {
        const before = node.scrollTop;
        if (Math.round(target) > before && owns()) {
          moveChatTimelineScroller(node, target, () => {
            node.scrollTop = target;
          });
          if (owns()) list.recordRowLanding(before);
        }
      };
      const release = (now: number | undefined, reduced: boolean) => {
        if (releaseHeight === undefined)
          releaseHeight = list.getRowExtent().reserve;
        const releasedMs = releaseClock.tick(now, true);
        const progress = reduced
          ? 1
          : Math.min(1, releasedMs / ACTIVITY_FOLD_RELEASE_MS);
        const pixels = releaseHeight * (1 - progress) ** 3;
        if (!owns()) return;
        // A reply can land on the last release tick. Finish its glide
        // without letting the old padding contribute to the target.
        if (
          pixels < 0.5 &&
          measuredEnd(list.getRowExtent().reserve) <= node.scrollTop
        )
          return endFold(false);
        list.setRowReserve(pixels < 0.5 ? 0 : pixels, owns);
        // The write itself can exhaust the scroll range.
        wake();
      };
      const glide = (
        now: number | undefined,
        reduced: boolean,
        gap: number,
      ) => {
        const end = measuredEnd(gap);
        const from = node.scrollTop;
        // New growth shares the remaining budget. It never restarts the glide.
        const last = glideClock.elapsed;
        const elapsed = glideClock.tick(now, true);
        const done = reduced || elapsed >= ACTIVITY_FOLD_GLIDE_MS;
        const remain = done
          ? 0
          : (ACTIVITY_FOLD_GLIDE_MS - elapsed) /
            (ACTIVITY_FOLD_GLIDE_MS - last);
        advance(glideTarget(from, end, remain));
        if (!owns()) return;
        if (!done && end > node.scrollTop) wake();
        else if (!gap && !budget.unmeasuredSuffix) endFold(false);
        else glideClock = new FoldClock();
      };
      const settle = (now: number | undefined, gap: number) => {
        const height = visibleHeight(node);
        const reduced = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;

        if (arrival) {
          const target = measuredEnd(budget.spent);
          advance(target);
          if (!owns()) return;
          // The viewport can grow past the paid target during a hold.
          // Never reverse the reader or refund already measured growth.
          if (node.scrollTop + 1 < target) {
            if (
              ++correction.attempts >=
              CHAT_TIMELINE_FOLLOW_CORRECTION_MAX_ATTEMPTS
            )
              endFold(false);
            else wake();
            return;
          }
          fold.paidHeight = height;
          reveal();
          if (!owns()) return;
        }
        // Pay only newly covered pixels. Growth below the closing row
        // still belongs to the glide, even if the dock changes mid-frame.
        const covered = fold.paidHeight - height;
        if (covered > 0) {
          const before = node.scrollTop;
          advance(Math.min(before + covered, measuredEnd(0)));
          if (!owns()) return;
          fold.paidHeight -= node.scrollTop - before;
        }
        if (fold.exits.size) return;
        if (!gap || measuredEnd(gap) > node.scrollTop) glide(now, reduced, gap);
        if (terminal && gap > 0 && owns()) release(now, reduced);
      };
      // Clearance can disappear on the next frame while a window is
      // closing. A provisional replacement cannot prove clearance either.
      const safeToRemove = (reserve: number) =>
        !fold.exits.size &&
        !fingerDownRef.current &&
        !contactHoldersRef.current &&
        !readerTravelPending("clearance") &&
        endWithout(budget.provisional + reserve) >= node.scrollTop;
      const yieldToReader = (reserve: number) => {
        if (activeCorrectionRef.current === correction)
          cancelActiveCorrection();
        if (!permissionRef.current && safeToRemove(reserve)) endFold(false);
      };
      const readyForMotion = (reserve: number) => {
        if (!canFoldActivity()) {
          yieldToReader(reserve);
          return false;
        }
        if (!owns()) {
          correction = createActiveCorrection();
          correction.fold = fold;
          supersedePendingEndCorrection();
        }
        if (isLayoutHeld()) {
          owedCorrectionRef.current = true;
          return false;
        }
        const geometry = readScrollGeometry(node);
        noteViewportResizeClamp(geometry);
        if (
          publishUnannouncedDeparture(geometry, noteViewRead(geometry)) ||
          holdTypedFieldOnGrowth(list, node) ||
          !owns()
        )
          return false;
        return true;
      };
      const committedExtent = () => {
        const extent = list.getRowExtent();
        if (
          extent.natural !== extent.committed ||
          extent.reserve !== (extent.committedReserve ?? extent.reserve) ||
          extent.adjusting ||
          isEndPadded(node)
        )
          return null;
        return extent;
      };
      const noOverflow = () =>
        node.clientHeight > 0 &&
        node.scrollHeight <= node.clientHeight &&
        node.scrollTop === 0;
      // A resize or a lost split can retire the fold before it follows
      // a measured reply. Clearing zero reserve won't wake the observer.
      // Explicit cancellation (for example navigation) must never replay it.
      const retire = () => {
        const recheck =
          fold.recheck && owns() && list.getRowExtent().reserve === 0
            ? fold.recheck
            : undefined;
        endFold(false);
        if (
          recheck &&
          !currentFold() &&
          !activeCorrectionRef.current &&
          canStillFollow() &&
          measuredEnd(0) > node.scrollTop
        )
          recheck();
      };
      const frame = (now: number | undefined) => {
        scheduled = null;
        if (currentFold() !== fold) return;
        if (node.clientWidth !== width) clearanceOnly = true;
        if ((observeLoss() || clearanceOnly) && arrival) {
          reveal();
          if (currentFold() !== fold) return;
        }
        const extent = committedExtent();
        const skipMotion = () => {
          glideClock.tick(now, false);
          releaseClock.tick(now, false);
        };
        if (!extent) {
          skipMotion();
          wake();
          return;
        }
        if (noOverflow()) return endFold(false);
        if (arrival && budget.awaitingArrival) {
          // Check again after React finishes the current layout pass.
          if (now === undefined) wake();
          return skipMotion();
        }
        if (!readyForMotion(extent.reserve) || !owns()) return skipMotion();
        // A tap may already have revealed the split. Remove inherited
        // space only against committed geometry, before any follow step.
        if (clearanceOnly || abandoned) return retire();
        settle(now, extent.reserve);
      };
      list.setRowReserve<TranscriptListRow>(
        budget.prior,
        owns,
        (...args) => {
          if (spaceRef.current !== fold || initialList !== list) return 0;
          if (node.clientWidth !== width) clearanceOnly = true;
          observeLoss();
          const amount = budget.measure(...args);
          if (budget.lost && !terminal) fold.close();
          wake();
          return clearanceOnly || releaseHeight !== undefined
            ? list.getRowExtent().reserve
            : amount;
        },
        { anchor: () => budget.anchor, committed: commit },
      );
      commit();
      return () => {
        if (
          exits.delete(id) &&
          spaceRef.current?.exits === exits &&
          !exits.size
        )
          spaceRef.current.wake();
      };
    },
    [
      listRef,
      canFoldActivity,
      createActiveCorrection,
      supersedePendingEndCorrection,
      cancelActiveCorrection,
      readerTravelPending,
      isLayoutHeld,
      noteViewportResizeClamp,
      publishUnannouncedDeparture,
      noteViewRead,
      holdTypedFieldOnGrowth,
      currentFold,
    ],
  );

  const startEndCorrection = useCallback(
    (list: LegendListRef, node: HTMLElement): void => {
      // Every automatic correction starts here, after its caller has judged
      // the reader, so the layout hold is checked once, here: held, nothing
      // is written or queued, and the correction is owed.
      if (isLayoutHeld()) {
        owedCorrectionRef.current = true;
        return;
      }
      const fold = currentFold();
      if (fold) {
        fold.wake();
        return;
      }
      const correction = createActiveCorrection();

      const isCurrent = (): boolean =>
        activeCorrectionRef.current?.generation === correction.generation &&
        permissionRef.current &&
        readerGestureGenerationRef.current ===
          correction.readerGestureGeneration;

      const validateAndReissue = (): void => {
        correction.animationFrameId = null;
        if (!isCurrent()) return;
        const liveGeometry = readScrollGeometry(node);
        if (!isChatTimelineGeometryMeasurable(liveGeometry)) {
          cancelActiveCorrection();
          return;
        }
        // This frame reads the view and can publish a departure from it, so it
        // is a third observation of the geometry and owes the same absorption
        // the other two do - and it is the one most likely to see a viewport
        // change, running two frames after a write while the layout settles.
        noteViewportResizeClamp(liveGeometry);
        const movedAway = noteViewRead(liveGeometry);
        if (isChatTimelineAtStrictBottom(liveGeometry)) {
          cancelActiveCorrection();
          return;
        }
        // A scroll the reader made between the frames, not yet reported: the
        // reissue would write the end over it. The view moved, so that report
        // is coming.
        if (publishUnannouncedDeparture(liveGeometry, movedAway)) {
          departureAwaitsReportRef.current = { wheelTarget: null };
          return;
        }
        if (isLayoutHeld()) {
          owedCorrectionRef.current = true;
          cancelActiveCorrection();
          return;
        }
        issue();
      };

      const scheduleValidation = (): void => {
        correction.animationFrameId = requestAnimationFrame(() => {
          if (!isCurrent()) return;
          correction.animationFrameId =
            requestAnimationFrame(validateAndReissue);
        });
      };

      const issue = (): void => {
        if (!isCurrent()) return;
        if (
          correction.attempts >= CHAT_TIMELINE_FOLLOW_CORRECTION_MAX_ATTEMPTS
        ) {
          // LegendList may still be settling a deferred web shrink, MVCP
          // adjustment, streaming row resize, or content-inset change. A
          // bounded correction is a CPU-safety mechanism, not evidence that
          // the reader left the tail. Retain permission; the final layout
          // callback (or the next stream mutation) will start a fresh burst.
          cancelActiveCorrection();
          return;
        }
        // A new message can arrive between the first write and its recheck.
        if (holdTypedFieldOnGrowth(list, node)) return;
        const end = chatTimelineEndScrollTop(list, node);
        correction.attempts += 1;
        // Every caller runs before the frame paints (a resize or mutation
        // callback, a layout effect, the row-measure callback, a frame), but
        // the list holds its command until its layout has been still for two
        // frames after a data change. Land the end now so the painted frame
        // shows it; the command then brings the list's own offset along.
        moveChatTimelineScroller(node, end, () => {
          node.scrollTop = end;
        });
        if (pressIsDownRef.current) {
          // Under a held press the queued command is the one write that can
          // outlive the reader's next movement: the list releases it once its
          // layout has been still for two frames, and a drag reports late, so
          // it can land after the drag has carried the view away and take it
          // back to an end the reader has already left. The immediate write
          // above still lands this correction's end, and the retry below still
          // follows the content as it grows; only the queued copy, which exists
          // to bring the list's own offset along, waits for the release.
          supersedePendingEndCorrection();
        } else {
          const pendingScroll = list.scrollToEnd({ animated: false });
          pendingEndCorrectionScrollRef.current = pendingScroll;
          const clearPendingScroll = (): void => {
            if (pendingEndCorrectionScrollRef.current === pendingScroll) {
              pendingEndCorrectionScrollRef.current = null;
            }
          };
          void pendingScroll.then(clearPendingScroll, clearPendingScroll);
        }
        // Outside the branch on purpose: this burst is what follows content
        // that grows after the write above, so gating the queued command must
        // never stop it being scheduled.
        scheduleValidation();
      };

      issue();
    },
    [
      currentFold,
      cancelActiveCorrection,
      createActiveCorrection,
      holdTypedFieldOnGrowth,
      isLayoutHeld,
      noteViewRead,
      noteViewportResizeClamp,
      publishUnannouncedDeparture,
      supersedePendingEndCorrection,
    ],
  );

  const isAtStrictEnd = useCallback((): boolean => {
    const node = listRef.current?.getScrollableNode();
    if (!node) return false;
    const geometry = readScrollGeometry(node);
    return (
      isChatTimelineGeometryMeasurable(geometry) &&
      isChatTimelineAtStrictBottom(geometry)
    );
  }, [listRef]);

  const hasPendingEndCorrection = useCallback(
    (): boolean => pendingEndCorrectionScrollRef.current !== null,
    [],
  );

  const beginOwnedEndNavigation = useCallback((): void => {
    const node = listRef.current?.getScrollableNode();
    if (!node) return;
    // Explicit go-live supersedes any pending reader/free-navigation arm.
    readerAnchorTravelRef.current = null;
    armedReaderDepartureRef.current = null;
    readerMomentumEndRef.current = null;
    ownsFreeNavigationRef.current = false;
    ownedFreeNavigationTargetEndRef.current = null;
    if (grantFollow("owned-end-navigation")) createActiveCorrection();
  }, [createActiveCorrection, grantFollow, listRef]);

  const beginOwnedFreeNavigation = useCallback((): void => {
    // The navigation owns the view from here: the reader's anchor goes before
    // its first write, and a new one is taken where it lands.
    readerAnchorTravelRef.current = null;
    retireReaderAnchorForMove("move");
    cancelActiveCorrection();
    readerEndCandidateRef.current = null;
    readerMomentumEndRef.current = null;
    armedReaderDepartureRef.current = { source: "owned-navigation" };
    ownedFreeNavigationTargetEndRef.current = null;
    ownsFreeNavigationRef.current = true;
  }, [cancelActiveCorrection, retireReaderAnchorForMove]);

  const noteOwnedFreeNavigationTargetEnd = useCallback(
    (targetEnd: number | null): void => {
      if (!ownsFreeNavigationRef.current) return;
      ownedFreeNavigationTargetEndRef.current = targetEnd;
    },
    [],
  );

  const completeOwnedEndNavigation = useCallback(
    (didLandAtEnd: boolean): void => {
      cancelActiveCorrection();
      if (didLandAtEnd) grantFollow("owned-end-navigation-landed");
      else setFollowIntent(false);
      oweDepartureAtView();
      if (!didLandAtEnd) captureReaderAnchorIfFree();
    },
    [
      cancelActiveCorrection,
      captureReaderAnchorIfFree,
      grantFollow,
      oweDepartureAtView,
      setFollowIntent,
    ],
  );

  // A correction suppression (a hydration restore's) lets a strict-bottom
  // landing follow only once that landing resolves it.
  const suppressionLetsStrictBottomFollow = useCallback(
    (): boolean =>
      isCorrectionSuppressed?.() !== true ||
      resolveSuppressedEndLanding?.() === true,
    [isCorrectionSuppressed, resolveSuppressedEndLanding],
  );

  // A report or a maintenance read can see a slice edge during recovery.
  // Only travel beyond that edge can take the reader to the actual end.
  const observeSliceEdge = useCallback(
    (geometry: ChatTimelineScrollGeometry): boolean => {
      if (permissionRef.current || isTailOutsideList?.() !== true) return false;
      if (armedReaderDepartureRef.current?.source === "touch")
        armedReaderDepartureRef.current = touchArmAt(geometry, listRef.current);
      const candidate = readerEndCandidateRef.current;
      const travel = readerAnchorTravelRef.current;
      if (candidate !== null) {
        if (travel?.kind === "gesture")
          travel.accountedTop = restingScrollTop(geometry);
        readerEndCandidateRef.current = {
          ...candidate,
          end: null,
          reached: false,
        };
      }
      if (readerMomentumEndRef.current !== null) {
        readerMomentumEndRef.current = {
          liftScrollTop: geometry.scrollTop,
          end: null,
        };
      }
      return true;
    },
    [isTailOutsideList, listRef],
  );

  const retireSettledCorrection = useCallback(() => {
    // Reaching the temporary end is expected throughout a fold.
    if (!activeCorrectionRef.current?.fold) cancelActiveCorrection();
  }, [cancelActiveCorrection]);

  const reconcileStrictBottom = useCallback(
    (
      geometry: ChatTimelineScrollGeometry,
      isOwnedLanding: boolean,
      cause: ChatTimelineFollowGrantCause,
      observedReaderTravel: boolean,
    ): void => {
      retireSettledCorrection();
      if (observeSliceEdge(geometry)) return;
      const readerCandidate = readerEndCandidateRef.current;
      const candidateArrived = readerEndArrivalProven({
        candidate: readerCandidate,
        geometry,
        list: listRef.current,
        generation: readerGestureGenerationRef.current,
        travel: readerAnchorTravelRef.current,
      });
      readerEndCandidateRef.current = null;
      const armedDeparture = armedReaderDepartureRef.current;
      // An owned free navigation's own frames can pass the strict edge (an
      // animated jump's first frame, a landing clamped at the tail), and its
      // arm may already be spent on a report that arrived late. While it owns
      // the view, its completion reconciles the geometry it settles on.
      if (ownsFreeNavigationRef.current && !isOwnedLanding) {
        ownedFreeNavigationTargetEndRef.current =
          clampOwnedFreeNavigationTargetEnd(
            ownedFreeNavigationTargetEndRef.current,
            geometry,
          );
        return;
      }
      const isTouchContact = armedDeparture?.source === "touch";
      const touchArrived =
        armedDeparture?.source === "touch" &&
        touchStep(armedDeparture, geometry, listRef.current) === "toward-end";
      if (isTouchContact) {
        // The view is on the tail mid-contact, by the finger (streaming grew
        // it past the contact offset) or by a clamp a read saw before its
        // report: later movement is measured from here. Otherwise a drag back
        // to the original offset would read as a tap, and the lift would
        // correct the reader to the tail; and the clamp's report, with the
        // end moved again, would read as the finger leaving.
        armedReaderDepartureRef.current = touchArmAt(geometry, listRef.current);
      }
      // A finger reaching the tail is the reader's (a read under a finger
      // never gets here while a recovery holds a detached reader: the
      // maintain path leaves them first).
      if (
        deferRecoveryReattach(
          isOwnedLanding,
          isTouchContact,
          permissionRef.current,
          isReattachSuppressed,
        )
      ) {
        // A recovering transcript's clamp can land a detached reader at the
        // strict bottom for a frame. That landing is the list's, so it leaves
        // the reader detached and every arm in place; the settle that lifts
        // the suppression reconciles whatever geometry remains. A completed
        // navigation's landing is the reader's own. So is one the reader's
        // own request for the end reached: it survives as reached, and the
        // settle follows it even after the tail has grown past it.
        readerEndCandidateRef.current = deferredReaderArrival({
          traveled: observedReaderTravel,
          candidate: readerCandidate,
          geometry,
          arm: armedDeparture,
          list: listRef.current,
          generation: readerGestureGenerationRef.current,
          candidateArrived,
        });
        return;
      }
      if (strictBottomReleasesGestureArm(armedDeparture, geometry)) {
        // A movable gesture can still be awaiting its own scroll, so
        // unchanged geometry here is no proof it stayed: a maintain
        // correction would then mask the reader's departure.
        armedReaderDepartureRef.current = null;
      }
      // A free reader's own scroll away may still land: the strict bottom
      // under them is not their asking for the end, and they stay free with
      // the pill until it lands, the turn rests after a report has followed
      // it (`reconcileTurnAtRest`), or their next input.
      if (
        !isOwnedLanding &&
        !permissionRef.current &&
        armAwaitsScrollAway(armedReaderDepartureRef.current)
      ) {
        return;
      }
      const readerArrived = readerReachedStrictEnd({
        touch: touchArrived,
        traveled: observedReaderTravel,
        candidateArrived,
      });
      if (suppressionLetsStrictBottomFollow()) {
        if (!grantFollow(strictReaderGrantCause(readerArrived, cause))) {
          readerEndCandidateRef.current = readerCandidate;
          return;
        }
      } else {
        setFollowIntent(false);
        if (candidateArrived) {
          readerEndCandidateRef.current = reachedReaderEnd(
            readerCandidate,
            readerGestureGenerationRef.current,
          );
        }
      }
      oweDepartureAtView();
    },
    [
      retireSettledCorrection,
      grantFollow,
      isReattachSuppressed,
      listRef,
      observeSliceEdge,
      oweDepartureAtView,
      setFollowIntent,
      suppressionLetsStrictBottomFollow,
    ],
  );

  // The landing decides. At the strict bottom - the target sat in the last
  // screenful - the reader follows again. Anywhere else they stay where the
  // navigation put them, though no report may have published the departure:
  // a landing that needed no scroll, or a tail that grew while the arm held
  // correction off. A navigation that reader input abandoned no longer owns
  // the view, so completing it changes nothing: follow stays as that input
  // left it.
  const completeOwnedFreeNavigation = useCallback(
    (readingOffsetPx: number | undefined): void => {
      if (!ownsFreeNavigationRef.current) return;
      ownsFreeNavigationRef.current = false;
      const targetEnd = ownedFreeNavigationTargetEndRef.current;
      ownedFreeNavigationTargetEndRef.current = null;
      if (armedReaderDepartureRef.current?.source === "owned-navigation") {
        armedReaderDepartureRef.current = null;
      }
      const list = listRef.current;
      const node = list?.getScrollableNode();
      const geometry = node ? readScrollGeometry(node) : null;
      const endLanding = classifyOwnedFreeNavigationEndLanding(
        geometry,
        targetEnd,
      );
      if (endLanding !== "none" && geometry !== null) {
        reconcileStrictBottom(
          geometry,
          true,
          "free-navigation-landed-at-end",
          false,
        );
        if (
          endLanding === "tail-grew-past-end" &&
          permissionRef.current &&
          isCorrectionSuppressed?.() !== true &&
          list !== null &&
          node !== undefined
        ) {
          startEndCorrection(list, node);
        }
        return;
      }
      setFollowIntent(false);
      oweDepartureAtView();
      readerLandingOffsetRef.current =
        readingOffsetPx ?? VIEWPORT_ACTIVE_ANCHOR_OFFSET_PX;
      captureReaderAnchorIfFree();
      if (!hasCurrentReaderAnchor()) noteReaderAnchorActivity();
    },
    [
      captureReaderAnchorIfFree,
      hasCurrentReaderAnchor,
      isCorrectionSuppressed,
      listRef,
      noteReaderAnchorActivity,
      oweDepartureAtView,
      reconcileStrictBottom,
      setFollowIntent,
      startEndCorrection,
    ],
  );

  const cancelOwnedFreeNavigation = useCallback((): void => {
    if (!ownsFreeNavigationRef.current) return;
    ownsFreeNavigationRef.current = false;
    ownedFreeNavigationTargetEndRef.current = null;
    if (armedReaderDepartureRef.current?.source === "owned-navigation") {
      armedReaderDepartureRef.current = null;
    }
    // Whatever cancelled it decides the view; a detached reader's anchor is
    // taken where it settles.
    noteReaderAnchorActivity();
  }, [noteReaderAnchorActivity]);

  const tryReattachReader = useCallback(
    (node: HTMLElement, geometry: ChatTimelineScrollGeometry): boolean => {
      readerEndCandidateRef.current = noteShorterRange(
        readerEndCandidateRef.current,
        geometry,
      );
      const met = readerEndCandidateMet(
        readerEndCandidateRef.current,
        geometry,
        listRef.current,
        readerGestureGenerationRef.current,
      );
      if (met === "unreadable") {
        // Retire the old row even if it later returns to the same size.
        // An outstanding wheel or key step may still reach the live end.
        const candidate = readerEndCandidateRef.current;
        readerEndCandidateRef.current =
          candidate?.stepPx === undefined
            ? null
            : { ...candidate, lostRow: true };
      }
      if (
        met !== "met" ||
        !readerEndArrivalProven({
          candidate: readerEndCandidateRef.current,
          geometry,
          list: listRef.current,
          generation: readerGestureGenerationRef.current,
          travel: readerAnchorTravelRef.current,
        })
      ) {
        return false;
      }
      if (
        !permissionRef.current &&
        (isCorrectionSuppressed?.() === true ||
          isReattachSuppressed?.() === true)
      ) {
        readerEndCandidateRef.current = reachedReaderEnd(
          readerEndCandidateRef.current,
          readerGestureGenerationRef.current,
        );
        return false;
      }
      readerEndCandidateRef.current = null;
      if (!grantFollow("reader-end-candidate")) return false;
      const list = listRef.current;
      if (list) startEndCorrection(list, node);
      return true;
    },
    [
      grantFollow,
      isCorrectionSuppressed,
      isReattachSuppressed,
      listRef,
      startEndCorrection,
    ],
  );

  /** Whether a non-bottom report under this arm is the reader leaving the
   *  tail, with the side effects a confirmed departure carries. */
  const publishArmedDeparture = useCallback(
    (
      armedDeparture: NonNullable<ArmedReaderDeparture>,
      geometry: ChatTimelineScrollGeometry,
    ): boolean => {
      if (armedDeparture.source === "touch") {
        // A report at the step's offset is not the finger moving the view:
        // the correction the contact cancelled may have left the DOM a hair
        // off the tail, and the lift resolves that as a tap. Keep the arm.
        if (
          Math.abs(geometry.scrollTop - armedDeparture.scrollTopAtStep) <=
          CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
        ) {
          return false;
        }
        // A following reader's finger is decided a step at a time. A step
        // toward the end never departs from it: the tail grew under the held
        // correction, and the lift's catch-up brings them to it. The next
        // step is measured from here, so a reversal is still their departure
        // though it stays past the contact offset. A step the list alone
        // moved is no step of the finger's. Keep the arm.
        if (permissionRef.current) {
          const step = touchStep(armedDeparture, geometry, listRef.current);
          if (step === "toward-end") {
            armedReaderDepartureRef.current = touchArmAt(
              geometry,
              listRef.current,
            );
            return false;
          }
          if (step === "still") return false;
        }
        // The finger moved the view: this is the published reader position a
        // delivered `touchmove` would have reported.
        readerDepartureScrollTopRef.current = geometry.scrollTop;
        departureAwaitsReportRef.current = null;
        supersedePendingEndCorrection();
        onReaderGestureRef.current?.({
          direction: "indeterminate",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
          // The finger moved the view, which is why this reports at all.
          viewportCanAnswer: true,
        });
      } else if (armedDeparture.source === "gesture") {
        // A press that has not scrolled is not a departure: the view sits off
        // the end because the arm held correction off while the list grew.
        if (indeterminateArmHoldsFollow(armedDeparture, geometry)) return false;
        // Backstop if arm-time geometry was unmeasurable or a later native
        // report is the first moment the reader's offset is known.
        readerDepartureScrollTopRef.current = geometry.scrollTop;
        departureAwaitsReportRef.current = null;
        supersedePendingEndCorrection();
      } else {
        // A command explicitly clamped to the tail never departs from it when
        // streaming grows `maxScroll` past `targetEnd` before its report arrives.
        const targetEnd = ownedFreeNavigationTargetEndRef.current;
        if (
          targetEnd !== null &&
          restingScrollTop(geometry) >=
            targetEnd - CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
        ) {
          return false;
        }
        ownedFreeNavigationTargetEndRef.current = null;
      }
      return true;
    },
    [listRef, supersedePendingEndCorrection],
  );

  // A free reader's finger that moved the view is their reading position too.
  // iOS delivers no `touchmove` to publish it, so while a restore still holds
  // the saved one, this report does - once: the host's release lifts the
  // suppression.
  const publishFreeTouchWhileSuppressed = useCallback(
    (geometry: ChatTimelineScrollGeometry): void => {
      const armedDeparture = armedReaderDepartureRef.current;
      if (armedDeparture?.source !== "touch") return;
      if (isCorrectionSuppressed?.() !== true) return;
      publishArmedDeparture(armedDeparture, geometry);
    },
    [isCorrectionSuppressed, publishArmedDeparture],
  );

  const noteTypedFieldShown = useCallback(
    (node: HTMLElement | null): void => {
      if (node === null || !permissionRef.current) return;
      typedFieldRef.current = typedFieldShownAtEnd(
        typedFieldRef.current,
        listRef.current,
        node,
      );
    },
    [listRef],
  );

  // An announced write moves the ledger, a published departure and a
  // gesture's offset by what it moved the view: none of it is the reader's,
  // so a gesture whose scroll has not landed still awaits it. A view on the
  // end before it may have been clamped there since: that was the browser's.
  // A lifted finger's lift moves with it for the same reason: it is the
  // offset the view's travel is read from, so a write that moved the view
  // moved what that travel is measured against. The ends a reader is headed
  // for are left: they name content, and move only with the content they
  // name, which the list can push down by growing a row in view without
  // writing anything (`tailBlockShift`, `listRowShift`). What the arms owe
  // turns on what moved the view, which is why the write says (`armCarriedBy`).
  // A write that lands the view on the end is recorded, so that the browser
  // dropping it is not read as the reader leaving (`isDroppedEndWrite`).
  const noteScrollerMoved = useCallback(
    (event: Event): void => {
      const move = scrollerMoveOf(event);
      if (move === null) return;
      const node =
        event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
      const geometry = node === null ? null : readScrollGeometry(node);
      const droppedEndWrite =
        geometry !== null && isDroppedEndWriteAtOrigin(move, geometry);
      if (
        armedReaderDepartureRef.current?.source === "touch" &&
        Math.abs(move.intended - move.to) >
          CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
      ) {
        touchWriteMayLandRef.current = true;
      }
      const delta = move.to - move.from;
      const departure = readerDepartureScrollTopRef.current;
      if (departure !== null) {
        // Exactly `to` for a departure at `from`: a reader held on the end
        // stays at no greater offset than the write's own report.
        readerDepartureScrollTopRef.current = move.to - (move.from - departure);
      }
      armedReaderDepartureRef.current = armCarriedBy(
        armedReaderDepartureRef.current,
        delta,
        move.cause,
      );
      ownedFreeNavigationTargetEndRef.current =
        carryOwnedFreeNavigationTargetEnd(
          ownsFreeNavigationRef.current,
          ownedFreeNavigationTargetEndRef.current,
          delta,
          move.cause,
        );
      const momentum = readerMomentumEndRef.current;
      if (momentum !== null) {
        readerMomentumEndRef.current = {
          ...momentum,
          liftScrollTop: momentum.liftScrollTop + delta,
        };
      }
      const awayFloor = touchAwayFloorRef.current;
      if (awayFloor !== null) {
        touchAwayFloorRef.current = awayFloor + delta;
      }
      // The geometry a later clamp is recognised against moves by what this write
      // moved the view, whichever kind of write it was. It is not where the view
      // IS - it is where the view would be from everything this latch knows
      // about, so that a movement it does not know about is still there to be
      // found as the difference between the two. Snapping it onto `to` would
      // assert the whole of the view's offset as accounted for, and an unobserved
      // viewport clamp before this write - whose growth this remembered
      // `clientHeight` has not even seen - would be swallowed by that assertion
      // and charged to the reader at the next read. The content height each kind
      // of write leaves behind is in `geometryAfterAnnouncedMove`.
      const lastObserved = lastObservedGeometryRef.current;
      noteWheelAdjustment(wheelHistoryRef.current, lastObserved, move);
      if (lastObserved !== null) {
        lastObservedGeometryRef.current = geometryAfterAnnouncedMove(
          lastObserved,
          move,
        );
      }
      const expected = expectedScrollTopRef.current;
      if (expected !== null) {
        // The browser put the view at `from` by dropping an end write: the
        // ledger stands there before this write moves it.
        const base =
          droppedEndWrite ||
          move.fromEnd - move.from <= CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
            ? move.from
            : expected;
        expectedScrollTopRef.current = base + delta;
      }
      if (geometry !== null) noteEndWrite(move, geometry);
      noteReaderAnchorWrite(move, geometry, droppedEndWrite);
      noteTypedFieldShown(node);
    },
    [
      isDroppedEndWriteAtOrigin,
      noteEndWrite,
      noteReaderAnchorWrite,
      noteTypedFieldShown,
    ],
  );

  // The first report after a lift that a held-back write may land after: a
  // published departure stands where the view now is. The ledger, left null
  // at the lift, re-bases at this report too (`noteReportMovement`), and so
  // does the lift a momentum travels from: that write moved the view and is
  // the one write `noteScrollerMoved` cannot carry it by, because it was
  // announced as moving nothing and lands after the lift reads the view.
  // Credited as travel it would arrive a reader the app moved. Momentum the
  // finger did leave is not lost, only uncredited for this interval: it
  // travels from where this report leaves them.
  const noteReportAfterLiftLanding = useCallback(
    (geometry: ChatTimelineScrollGeometry): void => {
      if (!liftAwaitsLandingRef.current) return;
      liftAwaitsLandingRef.current = false;
      if (readerDepartureScrollTopRef.current !== null) {
        readerDepartureScrollTopRef.current = geometry.scrollTop;
      }
      const momentum = readerMomentumEndRef.current;
      if (momentum !== null) {
        readerMomentumEndRef.current = {
          ...momentum,
          liftScrollTop: geometry.scrollTop,
        };
      }
    },
    [],
  );

  // Whether this scroll report moved the view away from the end past
  // everything the app, the list and the browser moved it since the previous
  // one; the next is measured from it. The browser dropping an end write
  // moved it, not the reader: the report goes on as a layout-owned one, which
  // corrects again.
  const noteReportMovement = useCallback(
    (geometry: ChatTimelineScrollGeometry): boolean => {
      const expected = expectedScrollTopRef.current;
      const droppedEndWrite = isDroppedEndWrite(geometry, true, expected);
      const resting = restingScrollTop(geometry);
      const travel = readerAnchorTravelRef.current;
      accountReaderAnchorRange(travel, geometry, droppedEndWrite);
      creditReaderAnchorTravel(travel, resting);
      // A travel that kept the anchor moved the view after all.
      if (
        travel?.kind === "gesture" &&
        travel.credited &&
        hasCurrentReaderAnchor()
      ) {
        retireReaderAnchorForMove("move");
      }
      noteUnannouncedDetachedMove(geometry, expected, droppedEndWrite);
      expectedScrollTopRef.current = resting;
      return (
        !droppedEndWrite &&
        expected !== null &&
        resting < expected - CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
      );
    },
    [
      hasCurrentReaderAnchor,
      isDroppedEndWrite,
      noteUnannouncedDetachedMove,
      retireReaderAnchorForMove,
    ],
  );

  // A detached reader whose departure is published. Whether the strict
  // bottom under them is the list's end meeting them rather than the reader
  // returning is decided at a report (`noteReportAfterDeparture`), at a read
  // (`reconcileMaintenanceAtStrictBottom`) and at the turn's rest
  // (`reconcileTurnAtRest`).
  const holdsDepartedReaderAtEnd = useCallback(
    (): boolean =>
      !permissionRef.current && readerDepartureScrollTopRef.current !== null,
    [],
  );

  // Whether strict-bottom geometry is the end come to a departed reader, by
  // shrinking onto them or clamping them: at no greater offset than their
  // departure, so they did not move toward it. They stay detached, whether
  // or not a turn runs: the end may grow back, and only their own scroll or
  // the jump to the end re-attaches them. Any greater offset is theirs,
  // however small the step: the browser only lowers the offset (a clamp), and
  // an announced write carries the departure with it.
  const endMetDepartedReader = useCallback(
    (geometry: ChatTimelineScrollGeometry): boolean => {
      const departure = readerDepartureScrollTopRef.current;
      return (
        departure !== null &&
        holdsDepartedReaderAtEnd() &&
        geometry.scrollTop <= departure
      );
    },
    [holdsDepartedReaderAtEnd],
  );

  // Whether this report is the end clamping a departed reader, which leaves
  // them held. A report at the strict bottom, at no greater offset than the
  // departure stood at before it, is the end dropping under the reader (a
  // temporary end pad reset). The departure then stands where the clamp put
  // them. One at a greater offset is the reader arriving, and follows. Any
  // report off the strict bottom is the reader's own scroll, either way: the
  // departure stands where it put them, so only an end that comes to them
  // there is the list's.
  const noteReportAfterDeparture = useCallback(
    (geometry: ChatTimelineScrollGeometry): boolean => {
      departureAwaitsReportRef.current = null;
      if (isChatTimelineAtStrictBottom(geometry)) {
        if (!endMetDepartedReader(geometry)) {
          // They arrived: they follow, though a restore may hold that off for
          // now, and nothing holds them later.
          readerDepartureScrollTopRef.current = null;
          return false;
        }
        readerDepartureScrollTopRef.current = geometry.scrollTop;
        cancelActiveCorrection();
        return true;
      }
      if (readerDepartureScrollTopRef.current !== null) {
        readerDepartureScrollTopRef.current = geometry.scrollTop;
      } else {
        noteOwedDeparture(geometry);
      }
      return false;
    },
    [cancelActiveCorrection, endMetDepartedReader, noteOwedDeparture],
  );

  // Whether a lifted finger's momentum has reached the end it was heading
  // for, by travelling there itself. The two halves are read apart because
  // the list moves them apart:
  // - the lift is where the view stood, and every write the list or the app
  //   has made since has moved it with the view (`noteScrollerMoved`), so
  //   what is left between it and this view is the reader's own travel. An
  //   end that came to a standing view is no write at all, and moves it not
  //   at all;
  // - the end is where the content the finger was thrown at then stood, and
  //   it moves with that content's row. A row growing in view pushes that
  //   content down without moving the view, so the view reaching the offset
  //   the lift recorded would be the reader stopping short of it.
  // A chunk can grow the tail after the momentum reaches the end and before
  // its scroll report, so no report reads the strict bottom: that growth is
  // below the content the reader headed for, leaves its row where it stood,
  // and this is the reader arriving all the same.
  //
  // An observation only reads them, and reads nothing when what the list
  // moved the row by is unknown: the view sitting at the end would read as a
  // reader who travelled there. A recovering or restoring transcript's
  // geometry is the list's, not where the momentum is headed: while it holds
  // reattachment or correction off, no observation arrives.
  const noteReaderMomentum = useCallback(
    (geometry: ChatTimelineScrollGeometry): boolean => {
      const momentum = readerMomentumEndRef.current;
      if (momentum === null) return false;
      if (
        isReattachSuppressed?.() === true ||
        isCorrectionSuppressed?.() === true
      ) {
        return false;
      }
      // A write the contact held back has not landed yet: the view the lift
      // read is not where it will rest, so nothing here is travel. Both the
      // maintain read and the report reach this, and only the report
      // re-bases the lift (`noteReportAfterLiftLanding`), so the guard has
      // to be here rather than at either caller.
      if (liftAwaitsLandingRef.current) return false;
      const traveled =
        geometry.scrollTop >
        momentum.liftScrollTop + CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
      if (momentum.end === null)
        return traveled && isChatTimelineAtStrictBottom(geometry);
      const shift = readerEndShift(listRef.current, momentum.end);
      // Unreadable once is unreadable for the rest of the gesture, as the
      // candidate's `unreadable` is: an end nothing can place does not
      // become placeable because the row went back to the size it was.
      if (shift === null) {
        readerMomentumEndRef.current = null;
        return false;
      }
      return (
        traveled &&
        geometry.scrollTop >=
          endScrollTopOf(momentum.end.targetContentEnd, geometry, shift) -
            CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
      );
    },
    [isCorrectionSuppressed, isReattachSuppressed, listRef],
  );

  // What an observation owes the momentum and the finger, read before it asks
  // whether momentum arrived. Momentum travels only toward the end, so the
  // reader's own travel away from it is not that momentum: it is an away
  // fling, which never arrives, or a contact on the fling that delivered no
  // touch event, whose later stop must not read as the fling's arrival. An
  // offset lowered onto the strict bottom is the end dropping under the view,
  // and says nothing about either.
  const noteObservedTravel = useCallback(
    (geometry: ChatTimelineScrollGeometry, movedAway: boolean): void => {
      const awayFloor = touchAwayFloorRef.current;
      if (awayFloor !== null) {
        touchAwayFloorRef.current = Math.min(
          awayFloor,
          restingScrollTop(geometry),
        );
      }
      if (movedAway && !isChatTimelineAtStrictBottom(geometry)) {
        readerMomentumEndRef.current = null;
        if (readerEndCandidateRef.current?.reached === true) {
          readerEndCandidateRef.current = null;
        }
      }
    },
    [],
  );

  // The end a lifted finger's momentum heads for: the one the lift sees,
  // unless a recovering or restoring transcript holds it (`noteReaderMomentum`).
  // A finger whose last movement went away throws nothing at the end: any later
  // arrival on this record could only be a contact no touch event announced.
  const noteReaderLift = useCallback((): void => {
    const node = listRef.current?.getScrollableNode();
    const geometry = node ? readScrollGeometry(node) : null;
    const awayFloor = touchAwayFloorRef.current;
    touchAwayFloorRef.current = null;
    const liftedAway =
      geometry !== null &&
      awayFloor !== null &&
      restingScrollTop(geometry) <=
        awayFloor + CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
    readerMomentumEndRef.current =
      geometry !== null &&
      !liftedAway &&
      !concealedRef.current &&
      isChatTimelineGeometryMeasurable(geometry) &&
      isReattachSuppressed?.() !== true &&
      isCorrectionSuppressed?.() !== true
        ? {
            liftScrollTop: geometry.scrollTop,
            end:
              isTailOutsideList?.() === true
                ? null
                : readerEndTrackingFor(geometry, listRef.current, undefined),
          }
        : null;
  }, [
    isCorrectionSuppressed,
    isReattachSuppressed,
    isTailOutsideList,
    listRef,
  ]);

  // A detached reader whose momentum arrived follows, as a reader end
  // candidate reached does (`tryReattachReader`).
  const followReaderMomentumArrival = useCallback(
    (node: HTMLElement, momentumArrived: boolean): boolean => {
      if (
        !momentumArrived ||
        permissionRef.current ||
        isCorrectionSuppressed?.() === true
      ) {
        return false;
      }
      readerMomentumEndRef.current = null;
      if (!grantFollow("reader-momentum-arrival")) return false;
      const list = listRef.current;
      if (list) startEndCorrection(list, node);
      return true;
    },
    [grantFollow, isCorrectionSuppressed, listRef, startEndCorrection],
  );

  // A free reader's gesture away from the end awaits nothing once its scroll
  // has landed: the strict bottom they reach after it, however they reach
  // it, is theirs to follow (`reconcileStrictBottom`). The report is their
  // departure from where it landed, as a following reader's is
  // (`publishArmedDeparture`), so an end that comes up to them is the list's
  // (`endMetDepartedReader`).
  const noteFreeReportAway = useCallback(
    (geometry: ChatTimelineScrollGeometry): void => {
      const armedDeparture = armedReaderDepartureRef.current;
      if (!armAwaitsScrollAway(armedDeparture)) return;
      if (!gestureScrollLanded(armedDeparture, geometry)) return;
      armedReaderDepartureRef.current = null;
      readerDepartureScrollTopRef.current = geometry.scrollTop;
      departureAwaitsReportRef.current = null;
    },
    [],
  );

  // Where a press is measured from, as the view leaves it: the step it is
  // on ends, and the next is measured from where the view now stands
  // (`pressArmReferenceAfter`). Every path that observes the view notes it,
  // a report and a maintain read alike - a touch arm re-bases on both too
  // (`reconcileStrictBottom`), and a press's step can be the one a read sees
  // before its report.
  const notePressView = useCallback(
    (geometry: ChatTimelineScrollGeometry): void => {
      const arm = armedReaderDepartureRef.current;
      if (arm?.source !== "gesture" || arm.direction !== "indeterminate") {
        return;
      }
      const reference = pressArmReferenceAfter(arm, geometry);
      if (reference === null) return;
      armedReaderDepartureRef.current = {
        ...arm,
        geometryAtGesture: reference,
      };
    },
    [],
  );

  // A following reader's non-bottom report under their arm: the departure,
  // once the arm says it is one.
  const publishArmedReport = useCallback(
    (
      armedDeparture: NonNullable<ArmedReaderDeparture>,
      geometry: ChatTimelineScrollGeometry,
    ): void => {
      if (!publishArmedDeparture(armedDeparture, geometry)) return;
      // A touch contact is not consumed by one departure: the finger may
      // reach the strict bottom (which re-grants follow) and keep dragging,
      // and that later report is still the reader's. Only the lift ends it.
      if (armedDeparture.source !== "touch") {
        armedReaderDepartureRef.current = null;
      }
      setFollowIntent(false);
    },
    [publishArmedDeparture, setFollowIntent],
  );

  const readerTraveledToEnd = useCallback(
    (geometry: ChatTimelineScrollGeometry): boolean => {
      const previous = lastObservedGeometryRef.current;
      const expected = expectedScrollTopRef.current;
      const departure = readerDepartureScrollTopRef.current;
      const candidate = readerEndCandidateRef.current;
      return (
        shortReaderGestureRef.current !== readerGestureGenerationRef.current &&
        previous !== null &&
        expected !== null &&
        departure !== null &&
        geometry.scrollTop > expected &&
        geometry.scrollTop > departure &&
        geometry.scrollHeight === previous.scrollHeight &&
        geometry.clientHeight <= previous.clientHeight &&
        (candidate === null ||
          readerEndCandidateMet(
            candidate,
            geometry,
            listRef.current,
            readerGestureGenerationRef.current,
          ) === "met")
      );
    },
    [listRef],
  );

  const retireShortReaderCandidate = useCallback(
    (geometry: ChatTimelineScrollGeometry): void => {
      const travel = readerAnchorTravelRef.current;
      if (
        readerEndCandidateRef.current !== null &&
        !readerEndCandidateRef.current.reached &&
        travel?.kind === "gesture" &&
        travel.credited &&
        readerEndCandidateMet(
          readerEndCandidateRef.current,
          geometry,
          listRef.current,
          readerGestureGenerationRef.current,
        ) === "short"
      ) {
        shortReaderGestureRef.current = readerGestureGenerationRef.current;
        // WebKit can deliver one wheel in several reports. During a fold,
        // keep its original target only while the wheel can cover the gap
        // and the range stands still. The landing still needs reader travel.
        const candidate = readerEndCandidateRef.current;
        if (
          spaceRef.current &&
          candidate.end &&
          candidate.stepPx !== undefined &&
          candidate.stepPx >=
            maxScrollTop(geometry) - candidate.scrollTopAtGesture &&
          candidate.viewportAtGesture === geometry.clientHeight &&
          candidate.end.targetContentEnd === geometry.scrollHeight &&
          candidate.scrollTopAtGesture < geometry.scrollTop
        )
          return;
        readerEndCandidateRef.current = null;
      }
    },
    [listRef],
  );

  const judgeLiveGeometry = useCallback((): void => {
    const node = listRef.current?.getScrollableNode();
    if (!node) return;
    const geometry = readScrollGeometry(node);
    if (!isChatTimelineGeometryMeasurable(geometry)) return;
    const observedReaderTravel = readerTraveledToEnd(geometry);
    // A resize can move the browser's offset before this report arrives.
    noteViewportResizeClamp(geometry);
    noteReportAfterLiftLanding(geometry);
    const movedAway = noteReportMovement(geometry);
    noteObservedTravel(geometry, movedAway);
    if (noteReportAfterDeparture(geometry)) return;
    // Before the strict bottom reconciles or the arm decides: a press's drag
    // to the end is a step of its own, and the end it reaches is not where
    // the next step is measured from.
    notePressView(geometry);
    const momentumArrived = noteReaderMomentum(geometry);
    if (isChatTimelineAtStrictBottom(geometry)) {
      retireShortReaderCandidate(geometry);
      // The view reached the end: a correction the hold kept back has
      // nothing left to correct.
      owedCorrectionRef.current = false;
      reconcileStrictBottom(
        geometry,
        false,
        strictEndCause("strict-bottom-report", momentumArrived),
        strictEndArrival(observedReaderTravel, momentumArrived),
      );
      return;
    }
    // Ahead of a correction in flight: its own writes only move the view
    // toward the end.
    if (publishUnannouncedDeparture(geometry, movedAway)) return;

    const correction = activeCorrectionRef.current;
    if (
      correction !== null &&
      correction.readerGestureGeneration === readerGestureGenerationRef.current
    ) {
      return;
    }
    if (tryReattachReader(node, geometry)) return;
    if (followReaderMomentumArrival(node, momentumArrived)) return;
    if (!permissionRef.current) {
      retireShortReaderCandidate(geometry);
      publishFreeTouchWhileSuppressed(geometry);
      noteFreeReportAway(geometry);
      return;
    }
    const armedDeparture = armedReaderDepartureRef.current;
    if (armedDeparture !== null) {
      publishArmedReport(armedDeparture, geometry);
      return;
    }
    // A non-bottom scroll report with no publishing reader input is layout-
    // owned (MVCP, deferred row measurement, browser clamp, or inset
    // compensation). Preserve intent and immediately correct; waiting for a
    // separate maintain callback can leave the DOM parked away from the tail.
    if (isCorrectionSuppressed?.() === true) return;
    const list = listRef.current;
    if (list) startEndCorrection(list, node);
  }, [
    followReaderMomentumArrival,
    isCorrectionSuppressed,
    listRef,
    noteFreeReportAway,
    noteObservedTravel,
    noteReaderMomentum,
    noteReportAfterDeparture,
    noteReportAfterLiftLanding,
    noteReportMovement,
    noteViewportResizeClamp,
    notePressView,
    publishArmedReport,
    publishFreeTouchWhileSuppressed,
    publishUnannouncedDeparture,
    readerTraveledToEnd,
    retireShortReaderCandidate,
    reconcileStrictBottom,
    startEndCorrection,
    tryReattachReader,
  ]);

  const observeLiveGeometry = useCallback((): void => {
    if (isConcealedFromReader()) return;
    noteReaderAnchorActivity();
    // Judged as a following reader's drift, the departure's own move would
    // take the reader back to the end they are leaving.
    if (!publishingDepartureRef.current) judgeLiveGeometry();
  }, [isConcealedFromReader, judgeLiveGeometry, noteReaderAnchorActivity]);

  // The reader reached the end they asked for while the transcript held
  // reattachment off. It has settled, and the tail may have grown past them
  // without a scroll report: they follow from here.
  const followReachedReaderEnd = useCallback(
    (list: LegendListRef, node: HTMLElement): boolean => {
      const readerCandidate = readerEndCandidateRef.current;
      if (
        permissionRef.current ||
        readerCandidate?.reached !== true ||
        readerCandidate.readerGestureGeneration !==
          readerGestureGenerationRef.current ||
        isCorrectionSuppressed?.() === true ||
        isReattachSuppressed?.() === true
      ) {
        return false;
      }
      readerEndCandidateRef.current = null;
      if (!grantFollow("reader-end-reached-before-settle")) return false;
      startEndCorrection(list, node);
      return true;
    },
    [
      grantFollow,
      isCorrectionSuppressed,
      isReattachSuppressed,
      startEndCorrection,
    ],
  );

  // Older messages can come in shorter by more than a reply adds: the browser
  // then takes the view down to the new end by itself, past the field, and no
  // correction is left to notice the reply. The view is at its end here for
  // many other reasons, so the list has to say that something came in.
  const holdTypedFieldAtEnd = useCallback(
    (readerArrived: boolean): boolean => {
      const list = listRef.current;
      const node = list?.getScrollableNode();
      return (
        list !== null &&
        node !== undefined &&
        !readerArrived &&
        permissionRef.current &&
        !isLayoutHeld() &&
        !armBlocksAutomaticCorrection(armedReaderDepartureRef.current) &&
        isMoreListedBelow(list, typedFieldRef.current) &&
        holdTypedFieldOnGrowth(list, node)
      );
    },
    [holdTypedFieldOnGrowth, isLayoutHeld, listRef],
  );

  const reconcileMaintenanceAtStrictBottom = useCallback(
    (
      geometry: ChatTimelineScrollGeometry,
      observedReaderTravel: boolean,
      momentumArrived: boolean,
    ): void => {
      if (observeSliceEdge(geometry)) return;
      if (isCorrectionSuppressed?.() === true) {
        // A partial hydration restore may be temporarily clamped to its own
        // short snapshot's end. Maintenance is not reader evidence and must
        // not resolve that pending transaction; only a live scroll report can
        // validate its frozen target through `reconcileStrictBottom`.
        cancelActiveCorrection();
        if (
          !permissionRef.current &&
          readerEndArrivalProven({
            candidate: readerEndCandidateRef.current,
            geometry,
            list: listRef.current,
            generation: readerGestureGenerationRef.current,
            travel: readerAnchorTravelRef.current,
          })
        ) {
          readerEndCandidateRef.current = reachedReaderEnd(
            readerEndCandidateRef.current,
            readerGestureGenerationRef.current,
          );
        }
        return;
      }
      if (
        endMetDepartedReader(geometry) &&
        (!evaluatingHeldReaderRef.current ||
          departureAwaitsReportRef.current !== null ||
          armAwaitsScrollAway(armedReaderDepartureRef.current))
      ) {
        // The end meeting a departed reader (a temporary end pad dropped) is
        // the list's, not the reader returning. The departure stands where
        // it put them, as at the report of it (`noteReportAfterDeparture`):
        // that report may come after a write has carried the view on.
        readerDepartureScrollTopRef.current = geometry.scrollTop;
        cancelActiveCorrection();
        return;
      }
      if (!permissionRef.current && isReattachSuppressed?.() === true) {
        // Maintenance is never reader evidence, and a recovering transcript's
        // clamp is not the reader arriving: leave a detached reader detached,
        // unless their own request for the end is what brought them here.
        cancelActiveCorrection();
        if (
          readerEndArrivalProven({
            candidate: readerEndCandidateRef.current,
            geometry,
            list: listRef.current,
            generation: readerGestureGenerationRef.current,
            travel: readerAnchorTravelRef.current,
          })
        ) {
          readerEndCandidateRef.current = reachedReaderEnd(
            readerEndCandidateRef.current,
            readerGestureGenerationRef.current,
          );
        }
        return;
      }
      if (holdTypedFieldAtEnd(observedReaderTravel || momentumArrived)) return;
      // Maintenance can be the only observable boundary after a collapsing
      // row or end-inset change passively clamps the DOM to the strict edge.
      // Reconcile before consulting permission so a stale false latch cannot
      // leave a jump pill visible when there is no useful bottom to reach.
      // This performs no imperative navigation, preserving destructive-clamp
      // behavior while allowing subsequent streaming growth to stay latched.
      reconcileStrictBottom(
        geometry,
        false,
        strictEndCause("strict-bottom-maintenance", momentumArrived),
        strictEndArrival(observedReaderTravel, momentumArrived),
      );
    },
    [
      cancelActiveCorrection,
      endMetDepartedReader,
      holdTypedFieldAtEnd,
      isCorrectionSuppressed,
      isReattachSuppressed,
      listRef,
      observeSliceEdge,
      reconcileStrictBottom,
    ],
  );

  // A held field the person is done with lets the chat follow again. Until
  // then the reader's anchor holds the view, once it can be taken: the rows
  // that came in may still be being measured.
  const maintainTypedFieldHold = useCallback(
    (
      list: LegendListRef,
      node: HTMLElement,
      geometry: ChatTimelineScrollGeometry,
    ): void => {
      const typed = typedFieldRef.current;
      if (typed === null || isLayoutHeld()) return;
      if (!typed.held) {
        // A resting finger blocks our end correction, but the list can still
        // repeat its opening scroll. Retire that scroll on the first reply too.
        const arm = armedReaderDepartureRef.current;
        if (
          permissionRef.current &&
          fingerDownRef.current &&
          arm?.source === "touch" &&
          touchStep(arm, geometry, list) === "still"
        ) {
          holdTypedFieldOnGrowth(list, node);
        }
        return;
      }
      if (isTypedFieldLeft(typed, node)) {
        if (isReattachSuppressed?.() !== true) grantFollow("typed-field-left");
        return;
      }
      const field = focusedField(typed);
      if (field !== null && !hasCurrentReaderAnchor()) {
        keepTypedFieldInPlace(typed, field, node);
      }
    },
    [
      grantFollow,
      hasCurrentReaderAnchor,
      holdTypedFieldOnGrowth,
      isLayoutHeld,
      isReattachSuppressed,
      keepTypedFieldInPlace,
    ],
  );

  const maintainFollow = useCallback((): void => {
    const list = listRef.current;
    const node = list?.getScrollableNode();
    if (!list || !node) return;
    const geometry = readScrollGeometry(node);
    if (!isChatTimelineGeometryMeasurable(geometry)) {
      forgetCollapsedView();
      return;
    }
    // A maintenance read can observe the resize before the scroll event.
    const observedReaderTravel = readerTraveledToEnd(geometry);
    noteViewportResizeClamp(geometry);
    const movedAway = noteViewRead(geometry);
    noteObservedTravel(geometry, movedAway);
    // A press's step, or the clamp of an end that dropped under it, can be
    // what this read sees before any report of it arrives: the view it finds
    // is where the press now stands, whichever observed it first.
    notePressView(geometry);
    const momentumArrived = noteReaderMomentum(geometry);
    if (isChatTimelineAtStrictBottom(geometry)) {
      reconcileMaintenanceAtStrictBottom(
        geometry,
        observedReaderTravel,
        momentumArrived,
      );
      return;
    }
    // A scroll applied ahead of its report: correcting it would undo it. The
    // view moved, so that report is coming.
    if (publishUnannouncedDeparture(geometry, movedAway)) {
      departureAwaitsReportRef.current = { wheelTarget: null };
      return;
    }
    noteOwedDeparture(geometry);
    // A resize can bring the end to the reader without a scroll report.
    // Judge the gesture here by the same rule as on a native scroll.
    if (tryReattachReader(node, geometry)) return;
    if (followReachedReaderEnd(list, node)) return;
    if (followReaderMomentumArrival(node, momentumArrived)) return;
    if (isCorrectionSuppressed?.() === true) return;
    maintainTypedFieldHold(list, node, geometry);
    if (!permissionRef.current) return;
    // Reader/free-navigation intent published before its native scroll
    // report, or a finger still on the transcript: starting a correction here
    // would inherit that gesture's generation and then mask the departure as
    // correction-owned - and under a finger iOS drops the write anyway, only
    // to land it after the lift.
    const armedDeparture = armedReaderDepartureRef.current;
    if (armDepartsOnGrowth(armedDeparture)) {
      // The tail moved away from a reader whose wheel up has not reported:
      // they are leaving it, whether the wheel's movement comes later or the
      // end came up to absorb it, and no report tells the two apart. Their
      // scroll-up holds; the tail does not drag them.
      publishArmedDeparture(armedDeparture, geometry);
      // With no report since the wheel, its scroll is still to come, and
      // would read as layout. After one, the ledger reads a later frame as
      // theirs, so no report is owed.
      departureAwaitsReportRef.current =
        expectedScrollTopRef.current === null
          ? { wheelTarget: armedDeparture.wheelTarget }
          : null;
      armedReaderDepartureRef.current = null;
      setFollowIntent(false);
      return;
    }
    if (armBlocksAutomaticCorrection(armedDeparture)) return;

    startEndCorrection(list, node);
  }, [
    followReachedReaderEnd,
    tryReattachReader,
    followReaderMomentumArrival,
    forgetCollapsedView,
    isCorrectionSuppressed,
    listRef,
    maintainTypedFieldHold,
    noteOwedDeparture,
    noteObservedTravel,
    noteReaderMomentum,
    notePressView,
    noteViewRead,
    noteViewportResizeClamp,
    publishArmedDeparture,
    publishUnannouncedDeparture,
    readerTraveledToEnd,
    reconcileMaintenanceAtStrictBottom,
    setFollowIntent,
    startEndCorrection,
  ]);

  const followEndIfPermitted = useCallback((): void => {
    checkActivityFold();
    if (!isConcealedFromReader()) {
      if (spaceRef.current) spaceRef.current.recheck = maintainFollow;
      maintainFollow();
    }
    if (!evaluatingHeldReaderRef.current && heldReaderRef.current !== null) {
      schedulePassiveRecheckRef.current?.();
    }
  }, [checkActivityFold, isConcealedFromReader, maintainFollow]);

  // Either hold bit falling: once neither holds, the correction owed is one
  // ordinary maintenance pass, judged against the view as it now stands. Its
  // write is recorded as any end write is (`noteScrollerMoved`).
  const flushOwedCorrection = useCallback((): void => {
    if (isLayoutHeld()) return;
    if (!owedCorrectionRef.current) return;
    owedCorrectionRef.current = false;
    spaceRef.current?.commit();
    followEndIfPermitted();
  }, [followEndIfPermitted, isLayoutHeld]);

  const setWindowInvalidated = useCallback(
    (isInvalidated: boolean): void => {
      if (windowInvalidatedRef.current === isInvalidated) return;
      windowInvalidatedRef.current = isInvalidated;
      if (isInvalidated) {
        holdOpened();
      } else {
        // The pass lifted this void's hold; a later void holds from its start.
        retainedTailPassRef.current = false;
        flushOwedCorrection();
        schedulePassiveRecheckRef.current?.();
      }
    },
    [flushOwedCorrection, holdOpened],
  );

  // The first split first measures a closed row, then restores the window
  // before paint. Only the latter height is an arrival target.
  const holdFoldArrival = useCallback(() => {
    const hold = Symbol();
    carryHoldRef.current = hold;
    holdOpened();
    return () => {
      // The exit's layout effect owns this arrival. Flushing here, during
      // mutation, would write the interim collapsed end before it.
      if (carryHoldRef.current !== hold) return;
      carryHoldRef.current = null;
      // A parent layout update can unmount the split before it starts
      // an exit. Recheck after mutation, once the exit could take ownership.
      if (!isLayoutHeld() && owedCorrectionRef.current)
        queueMicrotask(flushOwedCorrection);
    };
  }, [flushOwedCorrection, holdOpened, isLayoutHeld]);

  const openStructuralHold = useCallback((): void => {
    if (structuralHoldRef.current) return;
    structuralHoldRef.current = true;
    holdOpened();
  }, [holdOpened]);

  const openRetainedTailPass = useCallback((): void => {
    retainedTailPassRef.current = true;
  }, []);

  const closeStructuralHold = useCallback((): void => {
    if (retainedTailPassRef.current) {
      retainedTailPassRef.current = false;
      if (windowInvalidatedRef.current) holdOpened();
    }
    if (!structuralHoldRef.current) return;
    structuralHoldRef.current = false;
    flushOwedCorrection();
    schedulePassiveRecheckRef.current?.();
  }, [flushOwedCorrection, holdOpened]);

  const reconcileTurnAtRest = useCallback((): void => {
    // The strict bottom cannot tell a wheel whose scroll is still coming from
    // one the end absorbed, and the one still coming must be the reader's
    // departure when it lands. One no report has followed may still be
    // coming, and would read as the list's: a reader held at the strict
    // bottom with it stays held, as at any follow the latch starts itself
    // (`reconcileStrictBottom`). That is so whether the wheel's arm still
    // waits for it or the tail's growth already published the departure
    // ahead of it, as it is for a pan a read published ahead of its scroll
    // event (`departureAwaitsReportRef`); the report ends either.
    // An arm a report has followed is spent here: nothing grows past the
    // reader now to start a correction that would mask what is left of it,
    // and that report restarted the ledger, so a later frame reads as their
    // own (`publishUnannouncedDeparture`).
    if (departureAwaitsReportRef.current !== null) return;
    if (armAwaitsScrollAway(armedReaderDepartureRef.current)) {
      if (expectedScrollTopRef.current === null) return;
      armedReaderDepartureRef.current = null;
    } else if (!holdsDepartedReaderAtEnd()) {
      return;
    }
    const node = listRef.current?.getScrollableNode();
    if (!node) return;
    const geometry = readScrollGeometry(node);
    if (
      !isChatTimelineGeometryMeasurable(geometry) ||
      !isChatTimelineAtStrictBottom(geometry)
    ) {
      return;
    }
    noteViewRead(geometry);
    // Nothing will grow past them now. What still holds a detached reader at
    // the strict bottom (a suppression, a recovering transcript) still
    // decides.
    readerDepartureScrollTopRef.current = null;
    reconcileMaintenanceAtStrictBottom(geometry, false, false);
  }, [
    holdsDepartedReaderAtEnd,
    listRef,
    noteViewRead,
    reconcileMaintenanceAtStrictBottom,
  ]);

  // The empty state does not mount LegendList. Re-resolve when the rendered
  // timeline crosses that boundary so the first row attaches the listener,
  // and returning to empty cleans it up.
  useLayoutEffect(() => {
    const current = listRef.current?.getScrollableNode() ?? null;
    setScrollNode((previous) => (previous === current ? previous : current));
  }, [listRef, hasRows]);

  useLayoutEffect(
    () => () => {
      readerAnchorTravelRef.current = null;
    },
    [scrollNode],
  );

  useLayoutEffect(() => {
    const node = scrollNode;
    if (!node) return;

    let questionExpiry: number | null = null;
    let leavingQuestion: LeavingQuestion | null = null;
    const watchingQuestion = (): boolean =>
      !!readerViewRef.current?.focused &&
      !permissionRef.current &&
      !typedFieldRef.current?.held &&
      !concealedRef.current;
    const handleQuestionLeaving = (event: Event): void => {
      if (!watchingQuestion() || !(event.target instanceof Element)) return;
      const card = event.target.closest("[data-request-card]");
      if (!card) return;
      const blockId =
        card.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
      if (!blockId) return;
      const rect = card.getBoundingClientRect();
      const viewport = node.getBoundingClientRect();
      if (rect.top >= viewport.bottom || rect.bottom <= viewport.top) return;
      const generation = ownerGenerationRef.current;
      if (
        leavingQuestion?.blockId !== blockId ||
        leavingQuestion.generation !== generation ||
        leavingQuestion.height < rect.height
      ) {
        leavingQuestion = {
          blockId,
          height: rect.height,
          gap: distanceFromEnd(readScrollGeometry(node)),
          generation,
        };
      }

      // Away from the end a quiet hold may never be reported again. Allow
      // the row measurement, content resize and held-reader check to run,
      // then discard the change before an unrelated shrink can claim it.
      if (questionExpiry !== null) cancelAnimationFrame(questionExpiry);
      let frames = 4;
      const expire = (): void => {
        questionExpiry = null;
        if (leavingQuestion === null) return;
        frames -= 1;
        if (frames === 0) leavingQuestion = null;
        else questionExpiry = requestAnimationFrame(expire);
      };
      questionExpiry = requestAnimationFrame(expire);
    };
    node.addEventListener(QUESTION_PAGE_LEAVING, handleQuestionLeaving);

    let heldFrame: number | null = null;
    let renderedContentObserver: MutationObserver | null = null;
    const content = node.querySelector(
      `:scope > .${LEGEND_LIST_CONTENT_CONTAINER_CLASS}`,
    );
    const markHeldDirty = (): void => {
      const held = heldReaderRef.current;
      if (held !== null && !held.needsRecheck) {
        heldReaderRef.current = { ...held, needsRecheck: true };
      }
    };
    const refreshHeldEvidence = (): void => {
      const held = heldReaderRef.current;
      const list = listRef.current;
      if (held === null || list === null || held.node !== node) return;
      const geometry = readScrollGeometry(node);
      if (!held.needsRecheck && sameScrollGeometry(geometry, held.geometry))
        return;
      // The return value means the list owned the pass; it does not prove a
      // held report was published. Only a fresh report can clear this flag.
      if (!held.needsRecheck) markHeldDirty();
      const projection = suppliedProjectionRef.current;
      if (
        !isChatTimelineGeometryMeasurable(geometry) ||
        !isChatTimelineAtStrictBottom(geometry) ||
        projection?.generation !== held.generation ||
        (expectedScrollTopRef.current === null &&
          geometry.scrollTop !== held.geometry.scrollTop) ||
        projection.canHold?.() === false
      )
        return;
      list.recheckReaderAnchor(held.generation, projection);
    };
    const scheduleHeldRecheck = (): void => {
      if (heldReaderRef.current === null) {
        renderedContentObserver?.disconnect();
        renderedContentObserver = null;
        if (heldFrame !== null) cancelAnimationFrame(heldFrame);
        heldFrame = null;
        return;
      }
      if (renderedContentObserver === null && content !== null) {
        renderedContentObserver = new MutationObserver(() => {
          markHeldDirty();
          scheduleHeldRecheck();
        });
        renderedContentObserver.observe(content, {
          attributes: true,
          attributeFilter: [
            "data-follow-stamp",
            "data-row-key",
            "data-chat-image-unreserved",
          ],
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
      if (heldFrame !== null) return;
      heldFrame = requestAnimationFrame(() => {
        heldFrame = null;
        refreshHeldEvidence();
        const previous = leavingQuestion;
        const held = heldReaderRef.current;
        if (previous && held && !held.needsRecheck) {
          leavingQuestion = null;
          if (watchingQuestion() && questionAtEndShrank(previous, held)) {
            // The card brought the end to the reader. Retire the unreachable
            // position so that later replies cannot restore it. Even an exact
            // fit is not evidence the reader chose to follow.
            if (held.remainder > 0) retireReaderAnchorForMove("move");
            questionClampGenerationRef.current = ownerGenerationRef.current;
            return;
          }
        }
        evaluatingHeldReaderRef.current = true;
        try {
          const replay = pendingReplayRef.current;
          if (replay !== null) {
            if (
              replay.owner !== ownerGenerationRef.current ||
              !replay.isCurrent()
            ) {
              pendingReplayRef.current = null;
              heldReaderRef.current = null;
              return;
            }
            if (replay.gesture !== readerGestureGenerationRef.current) {
              pendingReplayRef.current = null;
            } else if (grantFollow(replay.cause)) {
              replay.onGranted();
              return;
            }
          }
          followEndIfPermitted();
        } finally {
          evaluatingHeldReaderRef.current = false;
        }
      });
    };
    schedulePassiveRecheckRef.current = scheduleHeldRecheck;
    const onReaderAnchorHeld = (event: Event): void => {
      if (!(event instanceof CustomEvent) || event.target !== node) return;
      const detail: unknown = event.detail;
      const capture = readerAnchorStore.source.getSnapshot().capture;
      if (
        !isSettledHeldDetail(detail) ||
        detail.key === null ||
        detail.generation !== ownerGenerationRef.current ||
        detail.generation !== suppliedGenerationRef.current ||
        capture?.generation !== detail.generation ||
        suppliedCandidatesRef.current[detail.candidate]?.key !== detail.key ||
        !capture.rows.some(
          (row) =>
            (row.segmentId === null
              ? row.rowId
              : `${row.rowId}#${row.segmentId}`) ===
            suppliedCandidatesRef.current[detail.candidate]?.captureKey,
        )
      ) {
        heldReaderRef.current = null;
        scheduleHeldRecheck();
        return;
      }
      heldReaderRef.current = {
        node,
        generation: detail.generation,
        remainder: detail.remainder,
        key: detail.key,
        geometry: readScrollGeometry(node),
        capture,
        needsRecheck: false,
      };
      scheduleHeldRecheck();
    };
    node.addEventListener("legend-list-reader-anchor-held", onReaderAnchorHeld);
    node.addEventListener("load", scheduleHeldRecheck, true);
    node.addEventListener("error", scheduleHeldRecheck, true);

    const handleObservedScroll = (): void => {
      checkActivityFold();
      const previousHeld = heldReaderRef.current;
      if (previousHeld !== null && expectedScrollTopRef.current === null) {
        const geometry = readScrollGeometry(node);
        if (!sameScrollGeometry(geometry, previousHeld.geometry)) {
          // With no accounted position (for example after a concealed view
          // returns), this report can be reader movement. Do not ask the list
          // to restore the old anchor over it.
          heldReaderRef.current = null;
        }
      }
      observeLiveGeometry();
      const held = heldReaderRef.current;
      if (held !== null) {
        const geometry = readScrollGeometry(node);
        if (!sameScrollGeometry(geometry, held.geometry)) markHeldDirty();
      }
      scheduleHeldRecheck();
    };
    node.addEventListener("scroll", handleObservedScroll, {
      passive: true,
    });
    node.addEventListener(
      CHAT_TIMELINE_SCROLLER_MOVED_EVENT,
      noteScrollerMoved,
    );
    // A wheel toward the end may be the only sign of it: at the strict bottom
    // it moves nothing and no scroll event comes, so a detached reader there
    // follows again now; a following reader short of a tail that grew is
    // corrected now rather than at the next token.
    const noteWheelGesture = (
      direction: ChatTimelineReaderScrollDirection,
      wheel: WheelEvent | null,
    ): void => {
      noteReaderInput(
        {
          direction,
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        },
        wheel,
        wheel?.deltaMode === WheelEvent.DOM_DELTA_PIXEL
          ? wheel.deltaY
          : undefined,
      );
      const arm = armedReaderDepartureRef.current;
      if (arm?.source === "gesture" && direction === "away-from-end") {
        armedReaderDepartureRef.current = { ...arm, departsOnGrowth: true };
      }
      if (
        direction === "toward-end" &&
        (permissionRef.current ||
          !isChatTimelineAtStrictBottom(readScrollGeometry(node)))
      )
        followEndIfPermitted();
    };
    // LegendList flushes reports before announcing rest. A leftover
    // scrollend has no claim on a wheel that has yet to move this view.
    const handleListScrollSettled = (event: Event): void => {
      if (!(event instanceof CustomEvent) || event.target !== node) return;
      const travel = readerAnchorTravelRef.current;
      if (
        event.detail === "touch" &&
        armedReaderDepartureRef.current?.source !== "touch"
      ) {
        readerMomentumEndRef.current = null;
      }
      if (
        (event.detail === "scroll" &&
          travel?.kind === "gesture" &&
          travel.credited) ||
        (event.detail === "touch" && travel?.kind === "touch" && travel.lifted)
      ) {
        retirePartialWheel(false);
        finishReaderAnchorTravel();
        checkActivityFold();
      }
      scheduleHeldRecheck();
    };
    let wheelTravel: { event: WheelEvent; travel: ReaderAnchorTravel } | null =
      null;
    // The wheel this handler last armed, until its dispatch ends.
    let wheelArm: {
      readonly event: WheelEvent;
      readonly arm: ArmedReaderDeparture;
    } | null = null;
    let wheelAtEnd: {
      readonly event: WheelEvent;
      readonly generation: number;
    } | null = null;
    const handleWheel = (event: WheelEvent): void => {
      // A canceled wheel scrolls nothing (a history swipe's opening tick is
      // canceled before it reaches here).
      if (concealedRef.current || event.deltaY === 0 || event.defaultPrevented)
        return;
      const direction = event.deltaY > 0 ? "toward-end" : "away-from-end";
      // The wheel scrolls a nested element, not the transcript: no gesture
      // of the transcript's, and no arm waiting for a scroll that will not
      // come.
      if (nestedScrollerTakes(event.target, node, direction)) return;
      noteWheelGesture(direction, event);
      if (
        direction === "toward-end" &&
        !permissionRef.current &&
        isChatTimelineAtStrictBottom(readScrollGeometry(node))
      ) {
        wheelAtEnd = { event, generation: readerGestureGenerationRef.current };
      }
      const travel = readerAnchorTravelRef.current;
      wheelTravel = travel === null ? null : { event, travel };
      const arm = armedReaderDepartureRef.current;
      if (arm?.source !== "gesture") return;
      armedReaderDepartureRef.current = {
        ...arm,
        wheelTarget: event.target instanceof Element ? event.target : null,
      };
      wheelArm = { event, arm: armedReaderDepartureRef.current };
    };
    // Last in the wheel's dispatch: a listener after ours that canceled it
    // (an ancestor's, in the bubble phase) means it scrolls nothing, and
    // the arm it left would wait for a report that never comes.
    const handleWheelDispatched = (event: WheelEvent): void => {
      if (wheelAtEnd?.event === event) {
        const candidate = wheelAtEnd;
        wheelAtEnd = null;
        if (
          !event.defaultPrevented &&
          candidate.generation === readerGestureGenerationRef.current &&
          isChatTimelineGeometryMeasurable(readScrollGeometry(node)) &&
          isChatTimelineAtStrictBottom(readScrollGeometry(node))
        )
          grantFollow("reader-wheel-at-end");
      }
      if (wheelTravel?.event === event) {
        if (
          event.defaultPrevented &&
          readerAnchorTravelRef.current === wheelTravel.travel
        ) {
          finishReaderAnchorTravel();
        }
        wheelTravel = null;
      }
      const armed = wheelArm;
      if (armed?.event !== event) return;
      wheelArm = null;
      if (!event.defaultPrevented) return;
      if (armedReaderDepartureRef.current !== armed.arm) return;
      armedReaderDepartureRef.current = null;
      readerEndCandidateRef.current = null;
      if (permissionRef.current) followEndIfPermitted();
    };
    const handleScrollEnd = (event: Event): void => {
      // The transcript's own scroll ended: a detached reader's view has
      // settled, and their anchor is taken there.
      if (event.target === node) captureReaderAnchorIfFree();
      // A wheel whose departure the tail published ahead of its report, and
      // whose nested scroller owned its whole sequence: no report of the
      // transcript's will come, so the wait for one is over. The same
      // gesture's later wheels may have armed again since; that arm's wait
      // is over too.
      const awaiting = departureAwaitsReportRef.current;
      const endsWait =
        awaiting !== null &&
        nestedScrollEndHoldsWheel(event.target, node, awaiting.wheelTarget);
      if (endsWait) departureAwaitsReportRef.current = null;
      const arm = armedReaderDepartureRef.current;
      const unblocksArm =
        arm?.source === "gesture" &&
        gestureScrollEndUnblocks(arm, event.target, node);
      if (unblocksArm) {
        armedReaderDepartureRef.current = {
          ...arm,
          blocksAutomaticCorrection: false,
        };
      }
      if (endsWait || unblocksArm) followEndIfPermitted();
    };
    // A wheel or swipe over an agent page or MCP App happens in the frame's
    // document, so the listeners above never see it, yet it chains to this
    // node. The frame relays its direction, which arms the wheel rules. A
    // scroll chained out of a frame with no relayed gesture is the reader's
    // (only their input can chain one out; the frame's own programmatic
    // scrolls are contained in the frame); it departs like any pan.
    const handleFrameScrollGesture = (event: Event): void => {
      if (concealedRef.current || !(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      const wheel =
        typeof detail === "object" &&
        detail !== null &&
        "source" in detail &&
        detail.source === "wheel" &&
        "direction" in detail;
      const direction: unknown = wheel ? detail.direction : detail;
      if (direction !== "toward-end" && direction !== "away-from-end") return;
      noteWheelGesture(direction, null);
      if (
        wheel &&
        direction === "toward-end" &&
        !permissionRef.current &&
        isChatTimelineGeometryMeasurable(readScrollGeometry(node)) &&
        isChatTimelineAtStrictBottom(readScrollGeometry(node))
      ) {
        grantFollow("reader-wheel-at-end");
      }
    };
    // Whether the finger scrolls a nested element (a long answer in its field),
    // decided at its first move: the browser keeps to that element until the
    // lift, also past its edge. Should the transcript move after all, its
    // scroll report says so.
    let nestedTakesTouch: boolean | null = null;
    let contactTop: number | undefined;
    const handleTouchStart = (event: TouchEvent): void => {
      nestedTakesTouch = null;
      lastTouchClientYRef.current = event.touches.item(0)?.clientY ?? null;
      fingerDownRef.current = true;
      armContact();
    };
    const armContact = (): void => {
      touchAwayFloorRef.current = null;
      contactTop = node.scrollTop;
      const liveNode = listRef.current?.getScrollableNode();
      const geometry = liveNode ? readScrollGeometry(liveNode) : null;
      if (geometry === null || !isChatTimelineGeometryMeasurable(geometry)) {
        return;
      }
      if (!concealedRef.current) {
        // Relinquish the hold before contact can move the view. A tap
        // retains the landing line for the next capture.
        readerAnchorTravelRef.current = { kind: "touch", lifted: false };
        retireReaderAnchorForMove("touch-contact");
        onReaderContactRef.current?.();
      }
      // The contact is the reader's, whether or not a `touchmove` follows
      // (see the hook's doc comment): cancel any correction, retire a queued
      // LegendList end command so it cannot land after the finger has moved
      // the view, and hold automatic correction until the lift. The host is
      // told at the first report that moved the view, not here - a tap
      // publishes no reading position.
      readerGestureGenerationRef.current += 1;
      lastReaderInputAtRef.current = performance.now();
      ownsFreeNavigationRef.current = false;
      ownedFreeNavigationTargetEndRef.current = null;
      cancelActiveCorrection();
      readerEndCandidateRef.current = null;
      readerMomentumEndRef.current = null;
      retireEndWrites();
      armedReaderDepartureRef.current = touchArmAt(geometry, listRef.current);
      supersedePendingEndCorrection();
    };
    const handleTouchMove = (event: TouchEvent): void => {
      const clientY = event.touches.item(0)?.clientY;
      const previousClientY = lastTouchClientYRef.current;
      if (clientY === undefined || previousClientY === null) return;
      lastTouchClientYRef.current = clientY;
      if (clientY === previousClientY) return;
      const direction =
        clientY < previousClientY ? "toward-end" : "away-from-end";
      nestedTakesTouch ??= nestedScrollerTakes(event.target, node, direction);
      if (nestedTakesTouch) return;
      const liveNode = listRef.current?.getScrollableNode();
      const liveGeometry = liveNode ? readScrollGeometry(liveNode) : null;
      // This frame's scroll has not applied yet: the view is where the finger
      // leaves from.
      touchAwayFloorRef.current =
        clientY > previousClientY &&
        liveGeometry !== null &&
        isChatTimelineGeometryMeasurable(liveGeometry)
          ? restingScrollTop(liveGeometry)
          : null;
      noteReaderGesture({
        direction,
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
      });
    };
    const clearLandingAfterUnreportedTouch = (
      departure: ArmedReaderDeparture,
      geometry: ChatTimelineScrollGeometry | null,
    ): void => {
      if (
        readerLandingOffsetRef.current !== null &&
        !permissionRef.current &&
        departure?.source === "touch" &&
        geometry !== null &&
        isChatTimelineGeometryMeasurable(geometry) &&
        Math.abs(restingScrollTop(geometry) - departure.scrollTopAtStep) >
          CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
      ) {
        retireReaderAnchorForMove("move");
      }
    };
    const observeDetachedTouchAtLift = (
      armedDeparture: ArmedReaderDeparture,
      liveGeometry: ChatTimelineScrollGeometry | null,
    ): void => {
      if (
        !permissionRef.current &&
        armedDeparture?.source === "touch" &&
        liveGeometry !== null &&
        isChatTimelineAtStrictBottom(liveGeometry) &&
        touchStep(armedDeparture, liveGeometry, listRef.current) ===
          "toward-end"
      ) {
        // Judge a final unreported move before losing the contact's witnesses.
        observeLiveGeometry();
      }
    };
    const clearTouch = (event: TouchEvent): void => {
      lastTouchClientYRef.current = null;
      const lifted = event.touches.length === 0;
      if (lifted) fingerDownRef.current = false;
      // A surface still holds the contact: its release ends it.
      if (contactHoldersRef.current > 0) return;
      releaseContact(lifted);
    };
    const releaseContact = (lifted: boolean): void => {
      checkActivityFold();
      const travel = readerAnchorTravelRef.current;
      if (travel?.kind === "touch" && lifted) {
        travel.lifted = true;
      }
      const liveNode = listRef.current?.getScrollableNode();
      const liveGeometry = liveNode ? readScrollGeometry(liveNode) : null;
      const armedDeparture = armedReaderDepartureRef.current;
      observeDetachedTouchAtLift(armedDeparture, liveGeometry);
      clearLandingAfterUnreportedTouch(armedDeparture, liveGeometry);
      // Everything up to the lift was the reader's movement, so the ledger
      // resumes from the view as it stands rather than waiting on a report
      // the contact may never have produced.
      if (
        liveGeometry !== null &&
        isChatTimelineGeometryMeasurable(liveGeometry)
      ) {
        expectedScrollTopRef.current = restingScrollTop(liveGeometry);
      }
      // The contact is over; momentum may still carry the view, and the
      // anchor is taken once it rests.
      noteReaderAnchorActivity();
      if (armedDeparture?.source !== "touch") {
        touchAwayFloorRef.current = null;
        return;
      }
      if (
        permissionRef.current &&
        liveGeometry !== null &&
        isChatTimelineGeometryMeasurable(liveGeometry) &&
        !isChatTimelineAtStrictBottom(liveGeometry) &&
        Math.abs(liveGeometry.scrollTop - armedDeparture.scrollTopAtStep) >
          CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
      ) {
        // The finger moved the view since its last decided step, and that
        // scroll report has not arrived (or arrived before the lift could be
        // read). Decide it now, while the arm is intact: a departure is
        // published, so the next maintain trigger cannot classify it as
        // layout-owned; a following reader's drag toward the end is not one,
        // and the catch-up below follows it.
        observeLiveGeometry();
      }
      // The lift ends the contact. After a departure, follow is already off
      // and the catch-up is a no-op; after a tap it lets streaming follow
      // again and corrects any growth the contact held back.
      armedReaderDepartureRef.current = null;
      followEndIfPermitted();
      if (touchWriteMayLandRef.current) {
        // A write the contact held back may land now, unannounced: the view
        // the lift saw is not where it will rest. The next report says.
        touchWriteMayLandRef.current = false;
        expectedScrollTopRef.current = null;
        liftAwaitsLandingRef.current = true;
      }
      finishContact(lifted);
    };
    const finishContact = (lifted: boolean) => {
      // A still tap has no scrollend report to resume the reserve.
      if (
        spaceRef.current &&
        lifted &&
        nestedTakesTouch === null &&
        node.scrollTop === contactTop
      ) {
        finishReaderAnchorTravel();
        checkActivityFold();
      } else noteReaderLift();
    };
    // Every clear of `pressIsDownRef` publishes nothing and reads no geometry:
    // the press ending is not itself reader movement, and the correction that
    // follows decides what to do from live geometry as it always has. A
    // detached reader's anchor, which a held press keeps from being taken, is
    // taken once the view rests after it.
    const releasePress = (): void => {
      if (!pressIsDownRef.current) return;
      pressIsDownRef.current = false;
      checkActivityFold();
      noteReaderAnchorActivity();
    };
    const clearPressIsDown = (): void => {
      releasePress();
    };
    // A pointer event with no button down cannot belong to a held press, so it
    // stands for a release this node never saw: one delivered to another
    // element, or swallowed while the window was not focused.
    const clearPressIsDownIfNoButtons = (event: PointerEvent): void => {
      if (event.buttons !== 0) return;
      releasePress();
    };
    const completePointerPreflight = (): void => {
      // Ahead of the arm test below, which is a no-op once the arm is spent:
      // the release ends the press whether or not an arm is still standing.
      releasePress();
      const armedDeparture = armedReaderDepartureRef.current;
      if (
        armedDeparture?.source === "gesture" &&
        armedDeparture.direction === "indeterminate"
      ) {
        const liveNode = listRef.current?.getScrollableNode();
        const liveGeometry = liveNode ? readScrollGeometry(liveNode) : null;
        if (
          liveGeometry !== null &&
          isChatTimelineGeometryMeasurable(liveGeometry) &&
          !isChatTimelineAtStrictBottom(liveGeometry)
        ) {
          // A scrollbar drag can update live scrollTop before main-thread
          // pressure allows its coalesced native scroll event through. Publish
          // the already-visible departure now, while its arm is intact, so an
          // intervening ResizeObserver cannot classify it as layout-owned and
          // yank the viewport back to the tail.
          observeLiveGeometry();
          // Whichever way that read decided, the press is over and its arm
          // goes with it. A departure spent the arm and turned follow off,
          // so the catch-up below is a no-op; a press still following here
          // never scrolled away from the offset it was last measured from
          // (`indeterminateArmHoldsFollow` held its departure), so the view
          // sits off the end because the arm held correction off while the
          // list grew, and the correction now takes them to it.
          armedReaderDepartureRef.current = null;
          followEndIfPermitted();
          return;
        }
        // A click/release whose live geometry stayed at the strict edge was a
        // no-op and may emit no scroll event. Release only that preflight so a
        // later stream mutation can continue following normally.
        armedReaderDepartureRef.current = null;
      }
    };
    // The app is about to scroll an element into view for a detached reader
    // (`announceChatTimelineReveal`).
    const handleAppReveal = (): void => {
      readerAnchorTravelRef.current = null;
      retireReaderAnchorForMove("move");
    };
    // A Tab moves focus, and the browser scrolls the focused element into
    // view as part of that same default action, after `focusin`. The key is
    // seen first, in the window's capture phase; the focus it moves into the
    // transcript is the reader's, so their anchor goes before the scroll. Not
    // a gesture of its own: a pointer-less contact with no direction is the
    // scrollbar press shape (`pressStandsAfterIntent`), which no release would
    // end here.
    let tabPending = false;
    let tabPendingTimer: number | null = null;
    const clearTabPending = (): void => {
      tabPending = false;
      if (tabPendingTimer !== null) {
        window.clearTimeout(tabPendingTimer);
        tabPendingTimer = null;
      }
    };
    const handleTabKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab") return;
      clearTabPending();
      tabPending = true;
      tabPendingTimer = window.setTimeout(clearTabPending, 0);
    };
    const handleFocusIn = (event: FocusEvent): void => {
      const { target } = event;
      const list = listRef.current;
      if (
        list &&
        target instanceof HTMLElement &&
        isEditableEventTarget(target)
      ) {
        const held = typedFieldRef.current?.held === true;
        // A held view stands above the end, and stays there.
        const contentBelowPx = held
          ? node.clientHeight - fieldFootFromEdge(target, node)
          : contentBelowField(
              target,
              node,
              endAtFieldFocus(target, list, node),
            );
        typedFieldRef.current = {
          owner: new WeakRef(target.closest("[data-request-card]") ?? target),
          contentBelowPx,
          shownBelowPx: contentBelowPx,
          listedBelow: listedBelowField(list, target),
          held,
        };
      }
      if (!tabPending) return;
      clearTabPending();
      if (concealedRef.current || node.clientHeight <= 0) return;
      // Focus on an element already in full view scrolls nothing. A scroll
      // that comes anyway is the reader's, unannounced
      // (`noteUnannouncedDetachedMove`).
      if (!isInFullView(event.target, node)) retireReaderAnchorForMove("move");
      onReaderContactRef.current?.();
    };
    node.addEventListener(CHAT_TIMELINE_APP_REVEAL_EVENT, handleAppReveal);
    window.addEventListener("keydown", handleTabKeyDown, { capture: true });
    window.addEventListener("keyup", clearTabPending, { capture: true });
    node.addEventListener("focusin", handleFocusIn, { capture: true });
    node.addEventListener(
      LEGEND_LIST_SCROLL_SETTLED_EVENT,
      handleListScrollSettled,
    );
    node.addEventListener("wheel", handleWheel, { passive: true });
    window.addEventListener("wheel", handleWheelDispatched, { passive: true });
    // `scrollend` does not bubble: a nested scroller's reaches this node only
    // in the capture phase.
    node.addEventListener("scrollend", handleScrollEnd, {
      capture: true,
      passive: true,
    });
    node.addEventListener(
      SANDBOX_SCROLL_GESTURE_EVENT,
      handleFrameScrollGesture,
    );
    // A pan can start on the floating pill and move the transcript beneath it.
    // The browser keeps delivering the contact to the pill, a sibling of the list.
    const touchRoot =
      node.closest<HTMLElement>("[data-chat-transcript]") ?? node;
    const onTranscriptTouch = (event: TouchEvent): void => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        (!node.contains(target) && !target.closest("[data-chat-scroll-pill]"))
      )
        return;
      if (event.type === "touchstart") handleTouchStart(event);
      else if (event.type === "touchmove") handleTouchMove(event);
      else clearTouch(event);
    };
    touchRoot.addEventListener("touchstart", onTranscriptTouch, {
      passive: true,
    });
    contactRef.current = {
      arm: armContact,
      release: () => {
        releaseContact(true);
      },
    };
    touchRoot.addEventListener("touchmove", onTranscriptTouch, {
      passive: true,
    });
    touchRoot.addEventListener("touchend", onTranscriptTouch, {
      passive: true,
    });
    touchRoot.addEventListener("touchcancel", onTranscriptTouch, {
      passive: true,
    });
    node.addEventListener("pointerup", completePointerPreflight, {
      passive: true,
    });
    node.addEventListener("pointercancel", completePointerPreflight, {
      passive: true,
    });
    // A scrollbar press releases wherever the pointer happens to be, and the
    // capture phase is the only place this node is guaranteed to hear it. The
    // window loses focus with the button still down (an OS drag, a tab switch),
    // and a later pointer event with no button down proves the release
    // happened unseen. Together these stand for a node release that never
    // comes, so the press cannot be left standing after it is over.
    window.addEventListener("pointerup", clearPressIsDown, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointercancel", clearPressIsDown, {
      capture: true,
      passive: true,
    });
    window.addEventListener("blur", clearPressIsDown);
    window.addEventListener("pointermove", clearPressIsDownIfNoButtons, {
      passive: true,
    });
    window.addEventListener("pointerover", clearPressIsDownIfNoButtons, {
      passive: true,
    });
    // Viewport-layout trigger (divider drag / pane resize): fires with no
    // ChatTimeline render at all. Like every maintain trigger, it may heal a
    // stale false latch only when fresh geometry is already at the strict
    // edge; non-bottom geometry still preserves a detached reader's position.
    // The content element is observed too: the list re-sizes it when it
    // re-estimates rows it has never measured, with no row layout callback
    // and no scroll event, and a tail moved that way is still the latch's to
    // follow.
    const resizeObserver = new ResizeObserver(() => {
      markHeldDirty();
      followEndIfPermitted();
      scheduleHeldRecheck();
    });
    resizeObserver.observe(node);
    // The list writes its new content height in a commit just after it
    // measures a grown row. That resize sits shallower than the row it
    // follows, so its observer callback comes a frame late. The style write
    // itself is seen before that frame paints.
    const contentStyleObserver = new MutationObserver(() => {
      markHeldDirty();
      followEndIfPermitted();
      scheduleHeldRecheck();
    });
    if (content !== null) {
      resizeObserver.observe(content);
      contentStyleObserver.observe(content, {
        attributes: true,
        attributeFilter: ["style"],
        subtree: true,
      });
    }
    followEndIfPermitted();

    return () => {
      node.removeEventListener(
        "legend-list-reader-anchor-held",
        onReaderAnchorHeld,
      );
      node.removeEventListener("load", scheduleHeldRecheck, true);
      node.removeEventListener("error", scheduleHeldRecheck, true);
      if (heldFrame !== null) cancelAnimationFrame(heldFrame);
      if (schedulePassiveRecheckRef.current === scheduleHeldRecheck)
        schedulePassiveRecheckRef.current = null;
      if (heldReaderRef.current?.node === node) heldReaderRef.current = null;
      node.removeEventListener("scroll", handleObservedScroll);
      node.removeEventListener(
        CHAT_TIMELINE_SCROLLER_MOVED_EVENT,
        noteScrollerMoved,
      );
      if (questionExpiry !== null) cancelAnimationFrame(questionExpiry);
      node.removeEventListener(QUESTION_PAGE_LEAVING, handleQuestionLeaving);
      node.removeEventListener(CHAT_TIMELINE_APP_REVEAL_EVENT, handleAppReveal);
      window.removeEventListener("keydown", handleTabKeyDown, {
        capture: true,
      });
      window.removeEventListener("keyup", clearTabPending, { capture: true });
      node.removeEventListener("focusin", handleFocusIn, { capture: true });
      clearTabPending();
      node.removeEventListener(
        LEGEND_LIST_SCROLL_SETTLED_EVENT,
        handleListScrollSettled,
      );
      node.removeEventListener("wheel", handleWheel);
      window.removeEventListener("wheel", handleWheelDispatched);
      node.removeEventListener("scrollend", handleScrollEnd, { capture: true });
      node.removeEventListener(
        SANDBOX_SCROLL_GESTURE_EVENT,
        handleFrameScrollGesture,
      );
      touchRoot.removeEventListener("touchstart", onTranscriptTouch);
      contactRef.current = null;
      touchRoot.removeEventListener("touchmove", onTranscriptTouch);
      touchRoot.removeEventListener("touchend", onTranscriptTouch);
      touchRoot.removeEventListener("touchcancel", onTranscriptTouch);
      node.removeEventListener("pointerup", completePointerPreflight);
      node.removeEventListener("pointercancel", completePointerPreflight);
      window.removeEventListener("pointerup", clearPressIsDown, {
        capture: true,
      });
      window.removeEventListener("pointercancel", clearPressIsDown, {
        capture: true,
      });
      window.removeEventListener("blur", clearPressIsDown);
      window.removeEventListener("pointermove", clearPressIsDownIfNoButtons);
      window.removeEventListener("pointerover", clearPressIsDownIfNoButtons);
      resizeObserver.disconnect();
      contentStyleObserver.disconnect();
      renderedContentObserver?.disconnect();
      cancelActiveCorrection();
    };
  }, [
    scrollNode,
    checkActivityFold,
    cancelActiveCorrection,
    captureReaderAnchorIfFree,
    finishReaderAnchorTravel,
    retirePartialWheel,
    followEndIfPermitted,
    grantFollow,
    listRef,
    noteReaderAnchorActivity,
    noteReaderGesture,
    noteReaderInput,
    noteReaderLift,
    noteScrollerMoved,
    observeLiveGeometry,
    readerAnchorStore,
    retireEndWrites,
    retireReaderAnchorForMove,
    supersedePendingEndCorrection,
  ]);

  const holdContact = useCallback((): (() => void) => {
    contactHoldersRef.current += 1;
    // A finger already down holds the view with its own arm.
    if (contactHoldersRef.current === 1 && !fingerDownRef.current) {
      contactRef.current?.arm();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      contactHoldersRef.current -= 1;
      if (contactHoldersRef.current > 0) return;
      // The last hold ends the contact. A finger's lift may have gone to the
      // surface that held it, never to the transcript, so its down state is
      // not waited on; a finger still down arms again at its next touch.
      fingerDownRef.current = false;
      contactRef.current?.release();
    };
  }, []);

  const noteReaderAnchorSupplied = useCallback(
    (
      generation: number | null,
      candidates: readonly SuppliedReaderCandidate[] | undefined,
      projection: LegendListReaderAnchor | undefined,
    ): void => {
      if (generation === null) {
        suppliedCandidatesRef.current = [];
        suppliedProjectionRef.current = undefined;
        heldReaderRef.current = null;
        schedulePassiveRecheckRef.current?.();
        return;
      }
      if (generation !== ownerGenerationRef.current) return;
      const next = candidates ?? [];
      // A new supplied anchor can change offsets even when its keys do not.
      heldReaderRef.current = null;
      schedulePassiveRecheckRef.current?.();
      suppliedGenerationRef.current = generation;
      suppliedCandidatesRef.current = [...next];
      suppliedProjectionRef.current = projection;
    },
    [],
  );

  const noteRestoreIssued = useCallback((): void => {
    readerEndCandidateRef.current = null;
    readerAnchorTravelRef.current = null;
    retireReaderAnchorForMove("move");
  }, [retireReaderAnchorForMove]);

  // Taken where the restore landed even if its suppression has yet to lift:
  // the restore is done with the view.
  const noteRestoreLanded = useCallback((): void => {
    if (readerAnchorSettleFrameRef.current !== null) {
      cancelAnimationFrame(readerAnchorSettleFrameRef.current);
      readerAnchorSettleFrameRef.current = null;
    }
    if (hasCurrentReaderAnchor()) return;
    readerLandingOffsetRef.current = VIEWPORT_ACTIVE_ANCHOR_OFFSET_PX;
    if (listRef.current?.getState().readerAnchorCaptureBlocked) {
      noteReaderAnchorActivity();
    } else {
      captureReaderAnchorNow();
    }
  }, [
    captureReaderAnchorNow,
    hasCurrentReaderAnchor,
    listRef,
    noteReaderAnchorActivity,
  ]);

  const setConcealed = useCallback(
    (concealed: boolean): void => {
      if (concealedRef.current === concealed) return;
      concealedRef.current = concealed;
      if (concealed) {
        releaseActivityFold(false);
        forgetWheelEnds(wheelHistoryRef.current);
        readerAnchorTravelRef.current = null;
        readerEndCandidateRef.current = null;
        readerMomentumEndRef.current = null;
        heldReaderRef.current = null;
        pendingReplayRef.current = null;
        schedulePassiveRecheckRef.current?.();
      }
      if (concealed || permissionRef.current) return;
      // Shown again. The detached reader's reports were not read while
      // concealed, so the next one re-bases the ledger rather than being
      // judged against it.
      expectedScrollTopRef.current = null;
      noteReaderAnchorActivity();
    },
    [noteReaderAnchorActivity, releaseActivityFold],
  );

  return useMemo(
    () => ({
      canFoldActivity,
      holdFoldArrival,
      beginActivityFold,
      releaseActivityFold,
      followEndIfPermitted,
      requestPassiveReplay,
      setFollowIntent: setExplicitFollowIntent,
      noteReaderGesture,
      isScrollbarPressed: () => pressIsDownRef.current,
      holdContact,
      noteReaderKeyAtEnd,
      beginOwnedEndNavigation,
      beginOwnedFreeNavigation,
      noteOwnedFreeNavigationTargetEnd,
      completeOwnedFreeNavigation,
      cancelOwnedFreeNavigation,
      completeOwnedEndNavigation,
      isAtStrictEnd,
      hasPendingEndCorrection,
      takeFollowGrant,
      observeLiveGeometry,
      reconcileTurnAtRest,
      setWindowInvalidated,
      openStructuralHold,
      openRetainedTailPass,
      closeStructuralHold,
      readerAnchor: readerAnchorStore.source,
      noteReaderAnchorSupplied,
      canHoldReaderAnchor,
      noteRestoreIssued,
      noteRestoreLanded,
      noteRestoreEnded: noteReaderAnchorActivity,
      captureBeforeTranscriptChange: captureReaderAnchorIfFree,
      captureBeforeTurnPublication,
      setConcealed,
    }),
    [
      beginOwnedEndNavigation,
      beginOwnedFreeNavigation,
      noteOwnedFreeNavigationTargetEnd,
      cancelOwnedFreeNavigation,
      canHoldReaderAnchor,
      closeStructuralHold,
      completeOwnedFreeNavigation,
      completeOwnedEndNavigation,
      canFoldActivity,
      holdFoldArrival,
      beginActivityFold,
      releaseActivityFold,
      followEndIfPermitted,
      requestPassiveReplay,
      hasPendingEndCorrection,
      holdContact,
      isAtStrictEnd,
      noteReaderAnchorSupplied,
      noteReaderGesture,
      noteReaderKeyAtEnd,
      noteRestoreIssued,
      noteRestoreLanded,
      noteReaderAnchorActivity,
      captureReaderAnchorIfFree,
      captureBeforeTurnPublication,
      observeLiveGeometry,
      openRetainedTailPass,
      openStructuralHold,
      readerAnchorStore,
      reconcileTurnAtRest,
      setConcealed,
      setExplicitFollowIntent,
      setWindowInvalidated,
      takeFollowGrant,
    ],
  );
}
