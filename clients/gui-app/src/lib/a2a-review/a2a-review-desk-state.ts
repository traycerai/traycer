import type { A2aReviewSummary } from "@traycer/protocol/host/a2a-review/schemas";
import {
  a2aReviewDecidedCount,
  a2aReviewDraftKey,
  a2aReviewMarks,
  a2aReviewRunReceipt,
  a2aReviewSettledIds,
  recordA2aReviewRun,
  settleA2aReviewDrafts,
  type A2aReviewReceipt,
  type A2aReviewSessionEntry,
} from "@/lib/a2a-review/a2a-review-desk";
import type { A2aReviewRowMark } from "@/lib/a2a-review/a2a-review-outcomes";
import {
  a2aReviewDecideLeftToDecide,
  reconcileA2aReviewSelection,
  settleA2aReviewDecide,
  toggleA2aReviewSelection,
  type A2aReviewDecideRun,
} from "@/lib/a2a-review/a2a-review-selection";

/** Which list the desk shows: what waits, or what this session decided. */
export type A2aReviewDeskTab = "waiting" | "decided";

/** Where the desk owes focus next; `serial` tells one request from the next. */
export interface A2aReviewDeskFocus {
  readonly target: "reader" | "list";
  readonly serial: number;
}

/**
 * The review desk as its reviewer left it. Ids, never row positions, name
 * every target, so a message arriving or leaving moves nothing anyone picked.
 */
export interface A2aReviewDeskState {
  /** The message the reader shows, until it leaves the list. */
  readonly currentId: string | null;
  /** Its place in the list, which the next message takes when it leaves. */
  readonly currentIndex: number;
  /**
   * The list's order while the reader's message was last in it: when that
   * message leaves, its first surviving successor here takes over.
   */
  readonly order: readonly string[];
  /** The selection, in the order it was picked. */
  readonly picked: readonly string[];
  /** A message read while a selection stands: read-only. */
  readonly inspecting: boolean;
  /** On a narrow window: the list is shown in place of the reader. */
  readonly listing: boolean;
  readonly tab: A2aReviewDeskTab;
  /** Selected messages opened in the selection panel. */
  readonly expanded: readonly string[];
  /** Messages the reviewer has had on screen. */
  readonly opened: ReadonlySet<string>;
  /**
   * Messages the list shows; `null` until the queue first answers. One the
   * queue lists that is not here is a new arrival, shown only on request.
   */
  readonly seen: ReadonlySet<string> | null;
  /** The page "Load more" asked for, until that page answers or is dropped. */
  readonly earmark: A2aReviewEarmark | null;
  /** Comment drafts, by decision target (`a2aReviewDraftKey`). */
  readonly drafts: ReadonlyMap<string, string>;
  /** What this session decided, or tried to; newest first. */
  readonly log: readonly A2aReviewSessionEntry[];
  /** The latest decision's one-line result. */
  readonly receipt: A2aReviewReceipt | null;
  /** A decision just landed: the next one waits a moment. */
  readonly cooldown: boolean;
  /**
   * The decision controls act on the target on screen. The list replacing
   * that target on its own disarms them, until the reviewer acts on the new
   * one; a target the reviewer chose, or reached by deciding, is armed.
   */
  readonly armed: boolean;
  /**
   * The message the reviewer's own decision just settled while they read it:
   * the one replacing exactly that message is their advance, not the list's
   * doing. Consumed by the next replacement, whatever it replaces.
   */
  readonly advancing: string | null;
  /** The list answer the selection was last pruned against. */
  readonly prunedRevision: string | null;
  readonly focus: A2aReviewDeskFocus | null;
}

/** A fresh desk; a narrow window starts on the list. */
export function initialA2aReviewDesk(listing: boolean): A2aReviewDeskState {
  return {
    currentId: null,
    currentIndex: 0,
    order: [],
    picked: [],
    inspecting: false,
    listing,
    tab: "waiting",
    expanded: [],
    opened: new Set(),
    seen: null,
    earmark: null,
    drafts: new Map(),
    log: [],
    receipt: null,
    cooldown: false,
    armed: true,
    advancing: null,
    prunedRevision: null,
    focus: null,
  };
}

/**
 * The page "Load more" asked for: its place in the list, and the generation
 * of the query that answers for it once the list assigns that page (`null`
 * until then).
 */
export interface A2aReviewEarmark {
  readonly index: number;
  readonly generation: number | null;
}

/** One loaded page as the desk sees it, by place in the list. */
export interface A2aReviewPageAnswer {
  /** The generation of the page's current assignment. */
  readonly generation: number;
  /** The page's own rows once it answered; `null` before. */
  readonly rowIds: readonly string[] | null;
  /** Its read failed with nothing to show. */
  readonly failed: boolean;
}

/** What the earmark does with the pages as they stand. */
export type A2aReviewEarmarkStep =
  | { readonly type: "bind"; readonly generation: number }
  | { readonly type: "accept"; readonly ids: readonly string[] }
  | { readonly type: "clear" };

/**
 * The next step for the page "Load more" asked for, or `null` while it waits.
 * The page is held to the generation first assigned to it, so a request
 * never accepts another assignment's answer: a reassigned or failed page
 * drops it, and a later arrival can never take it up. Rows waiting behind
 * "Show" stay there; only the asked-for page's own rows are shown.
 *
 * The boundary: a message that arrived after the request and lands inside
 * the asked-for page cannot be told from the page's other rows, so it is
 * shown with them, unselected like every row.
 */
export function a2aReviewEarmarkStep(
  earmark: A2aReviewEarmark | null,
  pages: ReadonlyArray<A2aReviewPageAnswer>,
  contiguous: boolean,
): A2aReviewEarmarkStep | null {
  if (earmark === null || earmark.index >= pages.length) return null;
  const page = pages[earmark.index];
  // A reassigned page drops the request before anything else is looked at,
  // and so does a failure of the very assignment it was bound to.
  if (earmark.generation !== null && page.generation !== earmark.generation) {
    return { type: "clear" };
  }
  if (earmark.generation !== null && page.failed) return { type: "clear" };
  // Only pages that each start where the one before ends are the queue's
  // current assignments; an answer beside a boundary still moving waits.
  if (!contiguous) return null;
  if (earmark.generation === null) {
    return { type: "bind", generation: page.generation };
  }
  return page.rowIds === null ? null : { type: "accept", ids: page.rowIds };
}

/** A finished decision, as the desk records it. */
export interface A2aReviewDeskDecision {
  readonly run: Pick<A2aReviewDecideRun, "results" | "unconfirmed" | "unsent">;
  readonly submitted: readonly string[];
  /** The rows as they were when it was sent. */
  readonly rowsById: ReadonlyMap<string, A2aReviewSummary>;
  /** It decided the selection, not the message being read. */
  readonly selection: boolean;
  readonly sentKey: string;
}

export type A2aReviewDeskAction =
  /** Read a message: always, whatever is selected. */
  | {
      readonly type: "open";
      readonly reviewId: string;
      readonly index: number;
      readonly focusReader: boolean;
    }
  /**
   * The reader's message moved in the list (`index`), or left it and the one
   * at its place takes over.
   */
  | {
      readonly type: "follow";
      readonly reviewId: string | null;
      readonly index: number;
      /** The list's order while `reviewId` is in it. */
      readonly order: readonly string[];
    }
  /** The reviewer takes up a target the list put in front of them. */
  | { readonly type: "arm" }
  /** Show these rows: the first answer, or the arrivals behind "Show". */
  | { readonly type: "see"; readonly ids: readonly string[] }
  /** "Load more" asked for the page at `index`. */
  | { readonly type: "earmark"; readonly index: number }
  | { readonly type: "earmarkBound"; readonly generation: number }
  | { readonly type: "earmarkCleared" }
  /** The asked-for page answered: show its own rows, and only those. */
  | { readonly type: "accepted"; readonly ids: readonly string[] }
  | { readonly type: "opened"; readonly reviewId: string }
  | { readonly type: "pick"; readonly reviewId: string }
  | { readonly type: "select"; readonly picked: readonly string[] }
  | { readonly type: "clear" }
  /** Back to the selection panel, from reading or from the list. */
  | { readonly type: "review" }
  | { readonly type: "expand"; readonly reviewId: string }
  /** A narrow window's list, in place of the reader. */
  | { readonly type: "list" }
  | { readonly type: "tab"; readonly tab: A2aReviewDeskTab }
  | { readonly type: "draft"; readonly key: string; readonly text: string }
  | {
      readonly type: "prune";
      readonly rows: readonly A2aReviewSummary[];
      readonly revision: string;
    }
  | { readonly type: "decided"; readonly decision: A2aReviewDeskDecision }
  | { readonly type: "cooled" }
  /** Everything this desk held goes: the queue stopped answering. */
  | { readonly type: "reset"; readonly listing: boolean };

function focusOn(
  state: A2aReviewDeskState,
  target: A2aReviewDeskFocus["target"],
): A2aReviewDeskFocus {
  return { target, serial: (state.focus?.serial ?? 0) + 1 };
}

function withOpened(
  opened: ReadonlySet<string>,
  reviewId: string,
): ReadonlySet<string> {
  return opened.has(reviewId) ? opened : new Set([...opened, reviewId]);
}

/**
 * Where a decision's comment goes when it left something to decide: back to
 * the one message it was for, or, for a selection, to exactly what it left to
 * decide among the current picks, keyed as that target would be. A selection
 * that has since gained another message is another target, and gets nothing;
 * dropping that message again makes the target this one. A target with a
 * draft of its own, even an emptied one, keeps it (`settleA2aReviewDrafts`).
 */
function carryKeyFor(
  decision: A2aReviewDeskDecision,
  picked: readonly string[],
): string | null {
  const sent = new Set(decision.submitted);
  const left = new Set(
    a2aReviewDecideLeftToDecide(decision.run).filter((id) => sent.has(id)),
  );
  if (left.size === 0) return null;
  if (!decision.selection) return decision.sentKey;
  const remaining = picked.filter((id) => left.has(id));
  return remaining.length === 0 ? null : a2aReviewDraftKey(remaining, true);
}

function recordDecision(
  state: A2aReviewDeskState,
  decision: A2aReviewDeskDecision,
): A2aReviewDeskState {
  const log = recordA2aReviewRun(state.log, decision.run, decision.rowsById);
  const picked = decision.selection
    ? settleA2aReviewDecide(state.picked, decision.submitted, decision.run)
    : state.picked;
  const settled = a2aReviewSettledIds(log);
  const reading = decision.submitted.at(0);
  return {
    ...state,
    log,
    picked,
    inspecting: false,
    advancing:
      !decision.selection && reading !== undefined && settled.has(reading)
        ? reading
        : null,
    expanded: state.expanded.filter((id) => picked.includes(id)),
    drafts: settleA2aReviewDrafts(
      state.drafts,
      decision.sentKey,
      carryKeyFor(decision, picked),
      settled,
    ),
    receipt: a2aReviewRunReceipt(decision.run),
    cooldown: true,
    focus: focusOn(state, "reader"),
  };
}

/**
 * The reader's message after the list moved: its new place while it is still
 * listed, else the message now at its place. A replacement the reviewer's own
 * decision brought is their advance; any other disarms the decision controls
 * and takes focus off them, to the reader.
 */
function followCurrent(
  state: A2aReviewDeskState,
  action: Extract<A2aReviewDeskAction, { readonly type: "follow" }>,
): A2aReviewDeskState {
  // Replaced by another message, or by none (the queue went empty).
  const replaced =
    state.currentId !== null && action.reviewId !== state.currentId;
  const automatic = replaced && state.advancing !== state.currentId;
  return {
    ...state,
    currentId: action.reviewId,
    currentIndex: action.index,
    order: action.order,
    advancing: replaced ? null : state.advancing,
    armed: automatic ? false : state.armed,
    focus: automatic ? focusOn(state, "reader") : state.focus,
  };
}

/**
 * The selection after an authoritative answer: a pick that left the queue is
 * dropped for good. A selection that changed under the reviewer disarms the
 * decision controls until they act on what is left.
 */
function pruneSelection(
  state: A2aReviewDeskState,
  rows: readonly A2aReviewSummary[],
  revision: string,
): A2aReviewDeskState {
  const picked = reconcileA2aReviewSelection(state.picked, rows);
  const changed = picked.length !== state.picked.length;
  return {
    ...state,
    picked,
    expanded: state.expanded.filter((id) => picked.includes(id)),
    prunedRevision: revision,
    armed: changed ? false : state.armed,
    focus: changed ? focusOn(state, "reader") : state.focus,
  };
}

function reduceSelection(
  state: A2aReviewDeskState,
  action: Extract<
    A2aReviewDeskAction,
    { readonly type: "pick" | "select" | "clear" | "review" | "expand" }
  >,
): A2aReviewDeskState {
  switch (action.type) {
    case "pick": {
      const picked = toggleA2aReviewSelection(state.picked, action.reviewId);
      return {
        ...state,
        picked,
        inspecting: false,
        armed: true,
        receipt: null,
        expanded: state.expanded.filter((id) => picked.includes(id)),
      };
    }
    case "select":
      return {
        ...state,
        picked: action.picked,
        inspecting: false,
        armed: true,
        receipt: null,
        expanded: [],
      };
    case "clear":
      return {
        ...state,
        picked: [],
        expanded: [],
        inspecting: false,
        armed: true,
      };
    case "review":
      return {
        ...state,
        inspecting: false,
        armed: true,
        listing: false,
        tab: "waiting",
        focus: focusOn(state, "reader"),
      };
    case "expand":
      return {
        ...state,
        armed: true,
        expanded: toggleA2aReviewSelection(state.expanded, action.reviewId),
        opened: withOpened(state.opened, action.reviewId),
      };
  }
}

type DeskActionOf<T extends A2aReviewDeskAction["type"]> = Extract<
  A2aReviewDeskAction,
  { readonly type: T }
>;

type NavigationType = "open" | "follow" | "arm" | "list" | "tab";
type ListingType =
  | "see"
  | "earmark"
  | "earmarkBound"
  | "earmarkCleared"
  | "accepted"
  | "opened";
type SelectionType = "pick" | "select" | "clear" | "review" | "expand";

// Each group's action types, written out so the compiler holds every list to
// exactly its group's members.
const NAVIGATION: Readonly<Record<NavigationType, true>> = {
  open: true,
  follow: true,
  arm: true,
  list: true,
  tab: true,
};
const LISTING: Readonly<Record<ListingType, true>> = {
  see: true,
  earmark: true,
  earmarkBound: true,
  earmarkCleared: true,
  accepted: true,
  opened: true,
};
const SELECTION: Readonly<Record<SelectionType, true>> = {
  pick: true,
  select: true,
  clear: true,
  review: true,
  expand: true,
};

function isNavigation(
  action: A2aReviewDeskAction,
): action is DeskActionOf<NavigationType> {
  return Object.hasOwn(NAVIGATION, action.type);
}

function isListing(
  action: A2aReviewDeskAction,
): action is DeskActionOf<ListingType> {
  return Object.hasOwn(LISTING, action.type);
}

function isSelection(
  action: A2aReviewDeskAction,
): action is DeskActionOf<SelectionType> {
  return Object.hasOwn(SELECTION, action.type);
}

/** Moving the reader: opening a message, following the list, the panes. */
function reduceNavigation(
  state: A2aReviewDeskState,
  action: DeskActionOf<NavigationType>,
): A2aReviewDeskState {
  switch (action.type) {
    case "open":
      return {
        ...state,
        currentId: action.reviewId,
        currentIndex: action.index,
        inspecting: state.picked.length > 0,
        listing: false,
        tab: "waiting",
        receipt: null,
        armed: true,
        advancing: null,
        focus: action.focusReader ? focusOn(state, "reader") : state.focus,
      };
    case "follow":
      return followCurrent(state, action);
    case "arm":
      return { ...state, armed: true };
    case "list":
      return {
        ...state,
        listing: true,
        tab: "waiting",
        focus: focusOn(state, "list"),
      };
    case "tab":
      return { ...state, tab: action.tab, listing: false };
  }
}

/** What the list shows: seen rows, the asked-for page, opened messages. */
function reduceListing(
  state: A2aReviewDeskState,
  action: DeskActionOf<ListingType>,
): A2aReviewDeskState {
  switch (action.type) {
    case "see":
      return {
        ...state,
        seen: new Set([...(state.seen ?? []), ...action.ids]),
      };
    case "earmark":
      return { ...state, earmark: { index: action.index, generation: null } };
    case "earmarkBound":
      return state.earmark === null
        ? state
        : {
            ...state,
            earmark: { ...state.earmark, generation: action.generation },
          };
    case "earmarkCleared":
      return { ...state, earmark: null };
    case "accepted":
      return {
        ...state,
        seen: new Set([...(state.seen ?? []), ...action.ids]),
        earmark: null,
      };
    case "opened":
      return { ...state, opened: withOpened(state.opened, action.reviewId) };
  }
}

/** The session's own record: drafts, pruning, decisions, and its reset. */
function reduceSession(
  state: A2aReviewDeskState,
  action: DeskActionOf<"draft" | "prune" | "decided" | "cooled" | "reset">,
): A2aReviewDeskState {
  switch (action.type) {
    case "draft": {
      const drafts = new Map(state.drafts);
      drafts.set(action.key, action.text);
      return { ...state, drafts, armed: true };
    }
    case "prune":
      return pruneSelection(state, action.rows, action.revision);
    case "decided":
      return recordDecision(state, action.decision);
    case "cooled":
      return { ...state, cooldown: false };
    case "reset":
      return initialA2aReviewDesk(action.listing);
  }
}

/** The desk after `action`. Pure: every effect is the caller's. */
export function reduceA2aReviewDesk(
  state: A2aReviewDeskState,
  action: A2aReviewDeskAction,
): A2aReviewDeskState {
  if (isNavigation(action)) return reduceNavigation(state, action);
  if (isListing(action)) return reduceListing(state, action);
  if (isSelection(action)) return reduceSelection(state, action);
  return reduceSession(state, action);
}

/** What the desk is deciding on, if anything. */
export type A2aReviewDeskMode =
  /** One message, read and decided on its own. */
  | "single"
  /** One message read while a selection stands; nothing is decided here. */
  | "inspect"
  /** The selection, decided together. */
  | "selection";

/** The queue as the desk takes it in. */
export interface A2aReviewDeskInput {
  /** Every loaded row, oldest first; `null` until the queue first answers. */
  readonly rows: readonly A2aReviewSummary[] | null;
  /** The rows are the queue as last stated (`a2aReviewPagesAuthoritative`). */
  readonly authoritative: boolean;
  /**
   * Rows the list confirms as current (`confirmedA2aReviewRowIds`): only these
   * may take over from a message that left while the list is incomplete.
   */
  readonly confirmed: ReadonlySet<string>;
  /** The window shows one pane at a time. */
  readonly narrow: boolean;
}

/** The desk as it draws, from its state and the queue. */
export interface A2aReviewDeskView {
  /** Rows the list shows, oldest first: seen, and not settled this session. */
  readonly shown: readonly A2aReviewSummary[];
  /** Rows that arrived since, behind "Show". */
  readonly arrivals: readonly A2aReviewSummary[];
  /** The reader's message. */
  readonly currentId: string | null;
  readonly current: A2aReviewSummary | undefined;
  readonly mode: A2aReviewDeskMode;
  /** The selection as it would be decided: selected rows shown, in order. */
  readonly selection: readonly A2aReviewSummary[];
  /**
   * Picks the list does not show right now (a page still loading). While any
   * is missing the selection is incomplete: it is neither edited nor decided.
   */
  readonly selectionMissing: number;
  /** The reader is on screen (always, unless a narrow window shows the list). */
  readonly readerShown: boolean;
  /** The messages on screen, and so the only ones read. */
  readonly onScreenIds: readonly string[];
  readonly marks: ReadonlyMap<string, A2aReviewRowMark>;
  /** Rows still listed that this session already settled. */
  readonly settledListed: number;
  /** Messages this session decided; one that was gone is not counted. */
  readonly decidedCount: number;
  /** The draft of what a decision would decide now; `null` when nothing. */
  readonly draftKey: string | null;
  /**
   * The reader's message left while the list is incomplete: the reader shows
   * its loading state, nothing is read for it, and nothing is decided. Never
   * while a selection stands: what the reviewer picked is their target, and
   * its panel shows. Clearing the selection brings the hold back if it still
   * applies.
   */
  readonly holding: boolean;
}

/** The reader's message, and whether the desk is holding for the list. */
interface A2aReviewCurrent {
  readonly id: string | null;
  /**
   * The message left and the list is mid-replacement: nothing is shown, read
   * or decided until a whole list says which message takes over.
   */
  readonly holding: boolean;
}

/**
 * The reader's message: the one it shows while listed. Once it left (settled
 * here, or missing from a whole list), the first message after it in the
 * last whole order takes over, and only when none is left after it, the last
 * one before it. While the list is incomplete, a missing message is held;
 * and a settled one hands over only to the very next message in that order,
 * once a page in the list's current run confirms it. A row seen only on a
 * superseded or still-moving page never takes over: the desk holds until
 * the list is whole.
 */
function resolveCurrent(
  state: A2aReviewDeskState,
  shownIds: readonly string[],
  settled: ReadonlySet<string>,
  input: Pick<A2aReviewDeskInput, "authoritative" | "confirmed">,
): A2aReviewCurrent {
  const id = state.currentId;
  if (id === null || shownIds.includes(id)) {
    const first = shownIds.length === 0 ? null : shownIds[0];
    return { id: id ?? first, holding: false };
  }
  const { authoritative } = input;
  if (!settled.has(id) && !authoritative) return { id, holding: true };
  const listed = new Set(shownIds);
  const at = state.order.indexOf(id);
  const successors = at === -1 ? [] : state.order.slice(at + 1);
  if (!authoritative) {
    const next = successors.find((other) => !settled.has(other));
    const confirmed =
      next !== undefined && listed.has(next) && input.confirmed.has(next);
    return confirmed ? { id: next, holding: false } : { id, holding: true };
  }
  const after = successors.find((other) => listed.has(other));
  if (after !== undefined) return { id: after, holding: false };
  const before =
    at === -1
      ? undefined
      : state.order.slice(0, at).findLast((other) => listed.has(other));
  const fallback =
    shownIds.length === 0
      ? null
      : shownIds[Math.min(state.currentIndex, shownIds.length - 1)];
  return { id: before ?? fallback, holding: false };
}

function deskMode(state: A2aReviewDeskState): A2aReviewDeskMode {
  if (state.picked.length === 0) return "single";
  return state.inspecting ? "inspect" : "selection";
}

function onScreen(
  state: A2aReviewDeskState,
  mode: A2aReviewDeskMode,
  currentId: string | null,
  readerShown: boolean,
): readonly string[] {
  if (state.tab !== "waiting" || !readerShown) return [];
  if (mode === "selection") {
    return state.expanded.filter((id) => state.picked.includes(id));
  }
  return currentId === null ? [] : [currentId];
}

function draftKeyFor(
  state: A2aReviewDeskState,
  mode: A2aReviewDeskMode,
  currentId: string | null,
): string | null {
  if (mode === "selection") return a2aReviewDraftKey(state.picked, true);
  if (mode === "inspect" || currentId === null) return null;
  return a2aReviewDraftKey([currentId], false);
}

/** The desk as it draws now. Pure. */
export function deriveA2aReviewDesk(
  state: A2aReviewDeskState,
  input: A2aReviewDeskInput,
): A2aReviewDeskView {
  const rows = input.rows ?? [];
  const seen = state.seen ?? new Set<string>();
  const settled = a2aReviewSettledIds(state.log);
  const waiting = rows.filter((row) => !settled.has(row.reviewId));
  const shown = waiting.filter((row) => seen.has(row.reviewId));
  const shownIds = shown.map((row) => row.reviewId);
  const resolved = resolveCurrent(state, shownIds, settled, input);
  const currentId = resolved.id;
  // While holding, the message held is never shown, read or decided.
  const live = resolved.holding ? null : currentId;
  const mode = deskMode(state);
  const readerShown = !input.narrow || !state.listing;
  const selection = shown.filter((row) => state.picked.includes(row.reviewId));
  return {
    shown,
    arrivals: waiting.filter((row) => !seen.has(row.reviewId)),
    currentId,
    current:
      live === null ? undefined : rows.find((row) => row.reviewId === live),
    mode,
    selection,
    selectionMissing: state.picked.length - selection.length,
    readerShown,
    onScreenIds: onScreen(state, mode, live, readerShown),
    marks: a2aReviewMarks(state.log),
    settledListed: rows.length - waiting.length,
    decidedCount: a2aReviewDecidedCount(state.log),
    draftKey: draftKeyFor(state, mode, live),
    holding: resolved.holding && mode !== "selection",
  };
}
