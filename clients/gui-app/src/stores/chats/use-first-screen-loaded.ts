import { useTileBodyVisibleWhile } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { screenFor, wasTranscriptShown } from "./drawn-screen";
import { savedAnchorIsInRow } from "./chat-tab-state-cache";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StoreApi } from "zustand";
import { shallow } from "zustand/shallow";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  openingScreenPlan,
  foldEnd,
  type ViewOpening,
} from "@/stores/chats/opening-screen";
import { outsideActivityView } from "@/stores/chats/outside-activity-view";
import {
  heldOrdinalLookup,
  sparseOrdinalRange,
} from "@/stores/chats/transcript-list-rows";
import {
  indexedActivity,
  isOrdinalSeated,
  isTailHydrated,
  MAX_HISTORY_READ_ROWS,
  transcriptHydrationGaps,
  type OrdinalRange,
  type TranscriptIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/** How long a lost or late answer keeps a loaded chat from being drawn. */
const FIRST_SCREEN_WAIT_MS = 2_000;

/**
 * What a store holds of the view that is to be drawn from it: the rows it opens
 * on, or some of them (`current`), its rows from before its stream ended
 * (`behind`), or none it can be told by yet (`unknown`). `held` rows are drawn
 * as they are, because no stream can bring others. A `shared` window serving
 * both views can be settled in one while missing the other opening.
 */
export type HeldRowsStanding =
  | "current"
  | "behind"
  | "unknown"
  | "held"
  | "shared";

/** The view to be drawn from a store. */
export interface FirstScreenView {
  readonly index: TranscriptIndex;
  readonly opening: ViewOpening;
  /** Whether it takes the place of a view on screen, or did so late. */
  readonly replaces: boolean;
  readonly standing: HeldRowsStanding;
  readonly firstPresentation?: boolean;
  readonly borrowsFullIndex?: boolean;
}

interface FirstScreen {
  readonly readAheadFrom?: number | undefined;
  readonly foldedTail?: boolean;
  readonly chatLoaded: boolean;
  readonly loaded: boolean;
  /** The rows to load, or two `null`s while the index does not name them. */
  readonly fromOrdinal: number | null;
  readonly toOrdinal: number | null;
  /** The rows of a Detailed screen to hold instead, oldest first. */
  readonly heldOrdinals: readonly number[];
  /** What numbers those. */
  readonly epoch: number;
}

/**
 * The oldest row held for a screen that is waited for. It stays in the screen
 * while rows are added to the chat: a read that starts one row later is another
 * read, and would go out beside the one on its way.
 */
interface OldestHeld {
  readonly store: StoreApi<ChatSessionState>;
  /** The screen of another place starts anew. */
  readonly opening: ViewOpening;
  readonly epoch: number;
  readonly ordinal: number;
}

/** What tells whether a view's first screen is held. */
type HeldTranscript = Pick<
  ChatSessionState,
  "snapshotLoaded" | "transcriptWindow"
>;

/**
 * Whether `state` holds the first screen of a view as it is, with nothing left
 * to load.
 */
export function holdsFirstScreen(
  state: HeldTranscript,
  index: TranscriptIndex,
  opening: ViewOpening,
): boolean {
  const view: FirstScreenView = {
    index,
    opening,
    replaces: true,
    standing: "current",
  };
  return firstScreenOf(state, view, null).loaded;
}

function openingActivityScreen(
  state: ChatSessionState,
  view: FirstScreenView,
): FirstScreen | null {
  const ahead = state.openingTranscript;
  // A mixed row can be the only body needed to draw the opening
  // transcript. The list cannot hold it until this screen is ready.
  if (
    !state.snapshotLoaded &&
    ahead !== null &&
    !ahead.frozen &&
    ahead.transcriptWindow.outsideView !== undefined &&
    ahead.transcriptWindow.skeletonComplete
  ) {
    // The store already asks for the tail. Reporting it as a moving
    // viewport would also fetch an older page before the list appears.
    if (!isTailHydrated(ahead.transcriptWindow)) return notHereYet(false);
    const screen = firstScreenOf(
      { snapshotLoaded: true, transcriptWindow: ahead.transcriptWindow },
      view,
      null,
    );
    return screen.loaded ? notHereYet(false) : { ...screen, chatLoaded: false };
  }
  return null;
}

/**
 * Whether the first screen of a view has its rows, so that the view can be
 * drawn without a grey one. Until then it loads them, as the list would once it
 * is drawn. The answer holds for the store: a row that arrives later without
 * its body does not take it back.
 *
 * The first mount needs the same screen as a view switch. The newest row
 * alone can leave placeholders between several already loaded replies.
 *
 * Only `current` rows are judged and added to. For rows that are `behind`, the
 * current ones are waited for as long as a late answer is, and not at all while
 * no connection can bring them.
 */
export function useFirstScreenLoaded(
  store: StoreApi<ChatSessionState>,
  view: FirstScreenView,
): boolean {
  const { standing, opening, firstPresentation } = view;
  const visible = useTileBodyVisibleWhile(view.borrowsFullIndex === true);
  // In an object, because a bound store is a function, which `setSettled` would
  // call for the next state.
  const [settled, setSettled] = useState<{
    readonly store: StoreApi<ChatSessionState>;
  } | null>(null);
  const [oldestHeld, setOldestHeld] = useState<OldestHeld | null>(null);
  const held =
    oldestHeld?.store === store && oldestHeld.opening === opening
      ? oldestHeld
      : null;
  const waits =
    standing !== "held" &&
    (standing === "unknown" ||
      settled?.store !== store ||
      standing === "shared");
  const screen = useStoreWithEqualityFn(
    store,
    (state) => {
      if (!waits) return NOTHING_TO_LOAD;
      if (holdsDrawnScreen(state.transcriptWindow, opening))
        return NOTHING_TO_LOAD;
      if (standing === "unknown") return notHereYet(false);
      const ahead = openingActivityScreen(state, view);
      if (ahead !== null) return ahead;
      const screen = firstScreenOf(state, view, held);

      // A hidden tile can still land a jump on a complete page. Defer only
      // the read for replies missing from its borrowed full window.
      if (
        view.borrowsFullIndex &&
        !visible &&
        !state.transcriptWindow.focused &&
        !screen.loaded
      )
        return notHereYet(false);
      if (standing === "behind" && state.connectionStatus === "open")
        return notHereYet(screen.loaded);
      // A lost connection may end the wait for an initial page. It cannot
      // make a partial page a replacement for a readable one.
      if (
        !screen.loaded &&
        (view.replaces || state.connectionStatus === "open")
      )
        return { ...screen, chatLoaded: false };
      return screen.foldedTail ? NOTHING_TO_LOAD : screen;
    },
    sameFirstScreen,
  );
  const {
    chatLoaded,
    loaded,
    fromOrdinal,
    toOrdinal,
    readAheadFrom,
    heldOrdinals,
  } = screen;
  if (waits && loaded && settled?.store !== store) setSettled({ store });
  const nowHeld = oldestHeldOf(store, opening, screen, held);
  if (!shallow(oldestHeld, nowHeld)) setOldestHeld(nowHeld);

  // A layout effect, so that its end does not take back the range the list
  // reports when it is drawn.
  useLayoutEffect(() => {
    if (loaded || fromOrdinal === null || toOrdinal === null) return;
    store
      .getState()
      .reportVisibleTranscriptRange({ fromOrdinal, toOrdinal, readAheadFrom });
    return () => store.getState().reportVisibleTranscriptRange(null);
  }, [fromOrdinal, loaded, readAheadFrom, store, toOrdinal]);
  useLayoutEffect(() => {
    if (!screen.foldedTail) return;
    const range = sparseOrdinalRange(heldOrdinals);
    if (!range) return;
    store
      .getState()
      .reportVisibleTranscriptRange({ ...range, openingEpoch: screen.epoch });
    return () => store.getState().reportVisibleTranscriptRange(null);
  }, [store, heldOrdinals, screen.foldedTail, screen.epoch]);
  useHeldRows(store, screen.foldedTail ? NO_ORDINALS : heldOrdinals);
  useEffect(() => {
    // A slow first page is still loading. A timeout can retire a view
    // switch, but cannot stand in for the first visible message bodies.
    if (loaded || !chatLoaded || firstPresentation) return;
    const timer = window.setTimeout(
      () => setSettled({ store }),
      FIRST_SCREEN_WAIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [chatLoaded, loaded, store, firstPresentation]);
  return loaded;
}

/** Holds the rows of `ordinals` in `store`, until it is given others. */
function useHeldRows(
  store: StoreApi<ChatSessionState>,
  ordinals: readonly number[],
): void {
  const release = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    // After the new hold: letting go of rows plans a read for what is held then.
    const releasePrevious = release.current;
    release.current =
      ordinals.length === 0
        ? null
        : store.getState().holdTranscriptOrdinals(ordinals);
    releasePrevious?.();
  }, [ordinals, store]);
  useLayoutEffect(
    () => () => {
      release.current?.();
      release.current = null;
    },
    [],
  );
}

const NO_ORDINALS: readonly number[] = [];

const NOTHING_TO_LOAD: FirstScreen = {
  chatLoaded: true,
  loaded: true,
  fromOrdinal: null,
  toOrdinal: null,
  heldOrdinals: NO_ORDINALS,
  epoch: 0,
};

function notHereYet(chatLoaded: boolean): FirstScreen {
  return { ...NOTHING_TO_LOAD, chatLoaded, loaded: false };
}

function sameFirstScreen(before: FirstScreen, now: FirstScreen): boolean {
  return (
    shallow(before.heldOrdinals, now.heldOrdinals) &&
    shallow(before, { ...now, heldOrdinals: before.heldOrdinals })
  );
}

// A remounted list can open directly on its last drawn replies. Reuse
// requires both the same reading place and the bodies in this session.
function holdsDrawnScreen(
  transcript: TranscriptWindow,
  opening: ViewOpening,
): boolean {
  const screen = drawnScreenAt(transcript, opening);
  return (
    !!screen &&
    (!transcript.skeletonComplete ||
      transcript.invalidated ||
      screen.stream !== transcript.screenStream ||
      screen.epoch !== transcript.epoch)
  );
}

// A healthy index still has to pass the ordinary first-page checks above.
// Only the second wait, for layout, can reuse an already shown current screen.
export function canResumeTranscript(
  session: StoreApi<ChatSessionState>,
  opening: ViewOpening,
): boolean {
  const { identity } = opening;
  const state = session.getState();
  if (!identity || !state.snapshotLoaded) return false;
  if (state.transcriptDerived === null)
    return (
      state.messages.length > 0 &&
      wasTranscriptShown(state.messages, identity, session)
    );
  const window = state.transcriptWindow;
  return (
    !!window.screenScope &&
    wasTranscriptShown(window.screenScope, identity, session) &&
    drawnScreenAt(window, opening) !== null
  );
}

function drawnScreenAt(
  transcript: TranscriptWindow,
  { identity, savedPlace, oldHistory }: ViewOpening,
) {
  if (!identity || !transcript.screenScope || !transcript.rowCount) return null;
  const screen = screenFor(transcript.screenScope, identity);
  if (
    !screen?.seats.length ||
    foldEnd(transcript, oldHistory) !== screen.foldEnd
  )
    return null;
  if (
    savedPlace?.mode === "free-scrolling"
      ? ![...screen.visibleIds].some((id) => savedAnchorIsInRow(savedPlace, id))
      : !screen.atEnd
  )
    return null;
  return screen.rows.length > 0 ? screen : null;
}

// The served end tells us how many rows are work between replies. Ask
// for the missing replies in one bounded read at that density. This only
// widens the request: the additional rows never gate the first paint.
function openingReadStart(
  window: TranscriptWindow,
  opening: ViewOpening,
  ordinals: readonly number[],
  lastGap: number,
): number | undefined {
  const first = ordinals[0];
  if (
    lastGap < 0 ||
    !window.focused ||
    window.skeletonComplete ||
    !opensAtTheNewest(opening)
  )
    return undefined;
  const end = ordinals[lastGap] + 1;
  const served = window.rowCount - end;
  const visible = ordinals.length - lastGap - 1;
  if (served <= visible || end <= window.skeletonStreamCoveredThrough)
    return undefined;
  const estimate = Math.ceil(((lastGap + 1) * served) / Math.max(1, visible));
  const start = Math.min(
    first,
    Math.max(
      window.skeletonStreamCoveredThrough,
      end - Math.min(estimate, MAX_HISTORY_READ_ROWS),
    ),
  );
  return start < first ? start : undefined;
}

function firstScreenOf(
  state: HeldTranscript,
  { index, opening, replaces, borrowsFullIndex }: FirstScreenView,
  held: OldestHeld | null,
): FirstScreen {
  const { snapshotLoaded: chatLoaded, transcriptWindow: transcript } = state;
  const unknown = notHereYet(chatLoaded);
  if (transcript.rowCount === 0) return chatLoaded ? NOTHING_TO_LOAD : unknown;
  // A deferred snapshot is waiting for the store's own tail read. The
  // final index chunk alone cannot give its viewport anything to draw.
  if (!chatLoaded && transcript.outsideView !== undefined) return unknown;
  const plan = openingScreenPlan({
    window: transcript,
    index,
    opening,
    filterFullIndex: replaces || borrowsFullIndex === true,
    screenHeightPx: window.innerHeight,
    exchangePeers: transcript.exchangePeers,
  });
  if (plan === null) return unknown;
  if (plan.unresolved) return { ...unknown, foldedTail: true };
  const { ordinals } = plan;
  if (plan.folded && chatLoaded) {
    if (transcript.openingReadExpired) return NOTHING_TO_LOAD;
    if (ordinals.some((ordinal) => lacksBody(transcript, ordinal))) {
      return {
        ...unknown,
        foldedTail: true,
        heldOrdinals: ordinals,
        epoch: transcript.epoch,
      };
    }
  }
  const last = ordinals.at(-1);
  if (last === undefined) return { ...unknown, loaded: chatLoaded };
  const outsideView = outsideActivityView(
    transcript.outsideView === "worker",
    index === "focused",
  );
  if (outsideView === undefined)
    return detailedScreenOf(state, opening, {
      from: Math.min(
        ordinals[0],
        held?.epoch === transcript.epoch ? held.ordinal : last,
      ),
      last,
    });
  return foldedScreenOf(state, opening, ordinals, last);
}

function foldedScreenOf(
  { snapshotLoaded: chatLoaded, transcriptWindow: transcript }: HeldTranscript,
  opening: ViewOpening,
  ordinals: readonly number[],
  last: number,
): FirstScreen {
  const unknown = notHereYet(chatLoaded);
  const lastGap = ordinals.findLastIndex((ordinal) =>
    lacksBody(transcript, ordinal),
  );
  if (
    lastGap >= 0 &&
    transcript.outsideView !== undefined &&
    !transcript.skeletonComplete
  )
    return unknown;
  if (
    lastGap >= 0 &&
    (transcript.outsideView === "worker" ||
      last - ordinals[0] + 1 > ordinals.length ||
      (transcript.outsideView === "focused" &&
        opening.savedPlace?.mode === "free-scrolling" &&
        ordinals.some((at) => indexedActivity(transcript.skeleton[at]))))
  ) {
    return { ...unknown, heldOrdinals: ordinals, epoch: transcript.epoch };
  }
  return {
    ...unknown,
    loaded: chatLoaded && lastGap < 0,
    fromOrdinal: ordinals[0],
    readAheadFrom: openingReadStart(transcript, opening, ordinals, lastGap),
    toOrdinal: last + 1,
  };
}

/**
 * A Detailed screen that replaces another view. Its rows are held, so that they
 * are one read: most of them can be parts of one running turn, and an answer
 * for any part brings the whole turn along. Rows the list already draws from
 * such a turn are left out, or a read for the rows around them would bring it
 * once more. Between two missing rows they stay in, because each of those would
 * be a read of its own.
 *
 * While the index is still arriving, an answer is thrown away as soon as the
 * index lists its rows. So rows are held early only where none is seated: the
 * first read of such a window waits for the index, and asks for a longer end of
 * the chat than one screen without them.
 */
function detailedScreenOf(
  state: HeldTranscript,
  opening: ViewOpening,
  { from, last }: { readonly from: number; readonly last: number },
): FirstScreen {
  const { snapshotLoaded: chatLoaded, transcriptWindow: transcript } = state;
  const { epoch, skeletonComplete, spans } = transcript;
  const ordinals = Array.from(
    { length: last + 1 - from },
    (_, at) => from + at,
  );
  const isDrawnFromHeld = heldOrdinalLookup(transcript);
  const missing = ordinals.filter(
    (ordinal) => lacksBody(transcript, ordinal) && !isDrawnFromHeld(ordinal),
  );
  const staysHere = skeletonComplete || opensAtTheNewest(opening);
  if (chatLoaded && staysHere && missing.length === 0) return NOTHING_TO_LOAD;
  if (!skeletonComplete && spans.length > 0) return notHereYet(chatLoaded);
  const firstMissing = missing.at(0) ?? Infinity;
  const lastMissing = missing.at(-1) ?? -Infinity;
  return {
    ...notHereYet(chatLoaded),
    heldOrdinals: ordinals.filter(
      (ordinal) =>
        (ordinal >= firstMissing && ordinal <= lastMissing) ||
        isOrdinalSeated(transcript, ordinal),
    ),
    epoch,
  };
}

/** Whether no index still on its way can name another row to open at. */
function opensAtTheNewest({ savedPlace, oldHistory }: ViewOpening): boolean {
  return savedPlace?.mode !== "free-scrolling" && oldHistory === null;
}

function oldestHeldOf(
  store: StoreApi<ChatSessionState>,
  opening: ViewOpening,
  { loaded, heldOrdinals, epoch }: FirstScreen,
  held: OldestHeld | null,
): OldestHeld | null {
  if (loaded) return null;
  const ordinal = heldOrdinals.at(0);
  return ordinal === undefined ? held : { store, opening, epoch, ordinal };
}

/** Whether no range serves the row a body, nor did one it was rewritten from. */
function lacksBody(transcript: TranscriptWindow, ordinal: number): boolean {
  const row: OrdinalRange = { fromOrdinal: ordinal, toOrdinal: ordinal + 1 };
  // The opening view has already chosen this row. Detailed can share a
  // full index with Focused, which did not need the same row's body.
  if (transcriptHydrationGaps(transcript, { ...row, runs: [row] }).length === 0)
    return false;
  const rowId = transcript.skeleton[ordinal]?.rowId;
  return (
    rowId === undefined ||
    !transcript.staleSpans.some(({ rowIds }) => rowIds.includes(rowId))
  );
}
