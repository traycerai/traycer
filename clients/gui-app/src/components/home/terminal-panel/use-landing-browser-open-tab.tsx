import type { BrowserLinkSelection } from "@/lib/browser-view/tiles/window-focus-restore";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { toastSaveFailure } from "@/lib/host-error-toast";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { openBrowserTabFromSessions } from "@/lib/browser-view/tiles/pending-browser-tab";
import { browserSessionsRefusal } from "@traycer-clients/shared/platform/browser-view";
import { browserMutationKeys } from "@/lib/query-keys/browser-mutation-keys";
import { DEFAULT_BROWSER_TILE_URL } from "@/stores/epics/canvas/tile-schema/browser-tile";
import {
  useLandingPanelStore,
  type LandingBrowserTabRef,
} from "@/stores/home/landing-panel-store";
import { landingBrowserOpenBudgetMessage } from "./landing-browser-presentation";
import {
  releaseLandingBrowserOpen,
  reserveLandingBrowserOpen,
  useLandingBrowserOpenReservations,
  type LandingBrowserOpenHold,
} from "./landing-browser-open-reservations";
import type { LandingBrowserSessionEntries } from "./landing-terminal-authority-fleet";
import { LandingBrowserLinkOpener } from "./landing-browser-link-opener";
import { defaultLandingBrowserTitle } from "./use-landing-browser-reconciliation";

/**
 * How many Start Page browser tabs one device holds.
 *
 * This is the HOST's limit restated, not a second policy: the host enforces
 * `DEFAULT_BROWSER_TAB_MAX_PER_SESSION` (also 8) in
 * `traycer-host/src/domain/browser/session/browser-session-manager.ts`, and the
 * Start Page puts every one of a device's panel browsers in a SINGLE
 * independent session - so per-session and per-device are the same number here
 * and the chooser can present the host's refusal before the user meets it.
 *
 * The two must move together. If the host's constant changes, this reads as a
 * cap the device does not actually have, in whichever direction: too low hides
 * capacity, too high shows an enabled card whose click fails.
 */
export const LANDING_BROWSER_TAB_CAP = 8;

/**
 * The device's own count of Start Page browser tabs, from its inventory rather
 * than from the panel's list.
 *
 * The inventory is the side the host counts, and it is the side that answers
 * for tabs another WINDOW opened: the panel strip is shared across windows, so
 * a store-side count would let two windows each believe there is room.
 * `null` while the device has not published one - the cap cannot be checked and
 * the caller shows the connecting state instead of guessing.
 */
export function landingBrowserTabCount(
  sessions: BrowserSessionsState | null,
  hostId: string | null,
): number | null {
  if (sessions === null || hostId === null || !sessions.inventoryReady) {
    return null;
  }
  return sessions.items
    .filter(
      (item) => item.hostId === hostId && item.scope.kind === "independent",
    )
    .reduce((total, item) => total + item.tabs.length, 0);
}

/**
 * What one ask was answering, carried WITH that ask.
 *
 * The opener's pending state is keyed by device, so a request on one device and
 * a later one on another can both be in flight - and a panel-level slot holding
 * "the row this is for" would be read by whichever answered first, whatever it
 * had recorded. Mutation variables travel with their own request by
 * construction, which is what makes each answer act on its own row.
 */
export interface LandingBrowserOpenRequest {
  /**
   * The chooser row the ask was made from, read at DISPATCH, or `null` when
   * there was none. A chord names one too when the strip is showing one - what
   * it must not do is name a row that appeared while the device was answering,
   * which is a choice the reader made after this ask.
   */
  readonly placeholderInstanceId: string | null;
}

/**
 * What one `open()` hands its mutation: the request, and the device it was
 * made on. The device's stream state is deliberately NOT carried: it is read
 * when the mutation runs, from what the panel holds for that device then.
 */
interface LandingBrowserDispatch {
  readonly request: LandingBrowserOpenRequest;
  readonly hostId: string | null;
  /** This ask's own claim, released by whichever settle answers THIS ask. */
  readonly hold: LandingBrowserOpenHold | null;
}

interface LandingBrowserOpenContext {
  readonly hostId: string | null;
  readonly hold: LandingBrowserOpenHold | null;
}

/** The method a Start Page open's failure names. */
export const LANDING_BROWSER_OPEN_METHOD = "browser.sessions";

/** What a Start Page open says when its sign-in ended before it was sent. */
export const LANDING_BROWSER_OPEN_FAILED = "Couldn't open the tab. Try again.";

export interface LandingBrowserOpenTab {
  /** A tab has been asked for and the device has not answered yet. */
  readonly isOpening: boolean;
  /**
   * The device's tab count, or `null` while it has not published one. The
   * chooser renders the cap from this; the opener re-checks it.
   */
  readonly tabCount: number | null;
  readonly open: (request: LandingBrowserOpenRequest) => void;
}

/**
 * Opens a browser tab in the Start Page panel on one device.
 *
 * Keyed by device the way `useAddBrowserAction` is, and for the same reason:
 * the count is shared across every surface adding on that host, so the chord
 * and the chooser cannot open two tabs between them. The panel is not inside a
 * `BrowserSessionsHostProvider` - its tabs can name several devices - so the
 * coordinator arrives as an argument rather than from context.
 *
 * The tab is added to the store from the ANSWER's ids, never optimistically:
 * the session and tab ids are the device's to mint, and a ref written before
 * they exist would be reconciled straight back out. `onOpened` receives that
 * ref, which is how the chooser turns its placeholder into the tab in place.
 */
export function useLandingBrowserOpenTab(args: {
  readonly hostId: string | null;
  /**
   * Every device's stream state, not only the target's: an open is made on
   * the device the panel targets at dispatch and runs later (see the ref
   * below), by which time the panel may target another device. Keyed by
   * device, the state the open needs is still here when it runs.
   */
  readonly browserSessions: LandingBrowserSessionEntries;
  /**
   * Runs once the device has answered, with the ref that was added and the
   * request it answers - never a slot some other request may have overwritten.
   */
  readonly onOpened: (
    tab: LandingBrowserTabRef,
    request: LandingBrowserOpenRequest,
  ) => void;
}): LandingBrowserOpenTab {
  const { hostId, browserSessions, onOpened } = args;
  const sessions = hostId === null ? null : (browserSessions[hostId] ?? null);
  /**
   * The devices with an open in flight, so `open()` is idempotent per tick.
   *
   * A SET, not one cell holding the device in flight. The panel's target host
   * can change while an open is unanswered, so two devices are routinely in
   * flight at once - and one cell cannot describe two. It failed in both
   * directions: B's dispatch overwrote A's entry, and then whichever settled
   * first cleared the other's latch, letting a second request on the still
   * pending device through both guards and open a duplicate tab.
   */
  const pendingHostsRef = useRef<Set<string | null>>(new Set());
  /**
   * Every device's stream state as of the LAST RENDER, for the mutation to
   * read when it actually runs. A `mutationFn` closes over the render `mutate`
   * was called in, and the shared scope below can hold this open behind a
   * popup's for as long as the device takes to answer that one - long enough
   * for the popup to take the device's last slot. Counting from the dispatching
   * render then sends a ninth open the device refuses, instead of this side's
   * cap refusing it first. The popup opener reads its inventory through a ref
   * for the same reason.
   *
   * All devices and not the target's alone, because the panel's target can
   * move while the open waits: a ref holding only the current target's state
   * would answer a queued open on the previous device with either the wrong
   * device's inventory or a snapshot from its own dispatch - which is the
   * stale count this ref exists to avoid.
   */
  const sessionsRef = useRef(browserSessions);
  useEffect(() => {
    sessionsRef.current = browserSessions;
  }, [browserSessions]);
  const openTabKey = browserMutationKeys.openTab(hostId);
  const tabCount = landingBrowserTabCount(sessions, hostId);
  const press = useWritePress();
  const openMutation = usePressCapturedMutation<
    LandingBrowserTabRef,
    Error,
    LandingBrowserDispatch,
    WritePress,
    LandingBrowserOpenContext
  >(press, {
    mutationKey: openTabKey,
    // Shared with the popup opener on this device, so the two cannot be in
    // flight at once and the cap re-check below reads a count that includes
    // whatever the other one just opened. See `openTabScope`.
    scope: { id: browserMutationKeys.openTabScope(hostId) },
    // Captured at `open()`: an open held behind the scope past its sign-in's
    // end is not sent.
    mutationFn: (dispatched, write) =>
      failedOnPress(
        write,
        LANDING_BROWSER_OPEN_METHOD,
        LANDING_BROWSER_OPEN_FAILED,
        async (): Promise<LandingBrowserTabRef> => {
          // The device this open is for was fixed at dispatch. Its stream state
          // is read NOW, from the latest render's entries for that device -
          // whatever device the panel targets by now.
          const target = dispatched.hostId;
          const live =
            target === null ? null : (sessionsRef.current[target] ?? null);
          // `inventoryReady` belongs in THIS guard rather than being left to
          // the cap check below: a live stream that has not published an
          // inventory has no count, so the cap check passes vacuously and the
          // open goes to a device whose tabs nobody has counted. The device has
          // not spoken yet - which is what the connecting refusal says, and it
          // is not the cap's sentence to say.
          if (
            target === null ||
            live === null ||
            live.lifecycle !== "live" ||
            !live.inventoryReady
          ) {
            throw new Error(browserSessionsRefusal(live));
          }
          // Re-checked here and not only at the affordance: the chord opens a
          // tab without ever rendering the chooser's disabled card, and the
          // count can move between the render that enabled a card and the
          // click on it - or, through the shared scope, between the dispatch
          // and this line.
          const count = landingBrowserTabCount(live, target);
          if (count !== null && count >= LANDING_BROWSER_TAB_CAP) {
            throw new Error(landingBrowserCapMessage());
          }
          const opened = await sendOnPress(
            write,
            LANDING_BROWSER_OPEN_METHOD,
            LANDING_BROWSER_OPEN_FAILED,
            () =>
              openBrowserTabFromSessions(live, null, DEFAULT_BROWSER_TILE_URL),
          );
          return {
            kind: "browser",
            instanceId: `landing-browser-${uuidv4()}`,
            hostId: target,
            sessionId: opened.sessionId,
            tabId: opened.tabId,
            name: defaultLandingBrowserTitle({
              title: null,
              url: DEFAULT_BROWSER_TILE_URL,
            }),
            titleSource: "default",
          };
        },
      ),
    // The device this request is for, captured at dispatch - the house rule for
    // a host-swap race, and here it is what lets the settle clear the right
    // latch. Reading `hostId` in `onSettled` instead would read the host of
    // whatever render the answer happened to arrive in.
    onMutate: (dispatched): LandingBrowserOpenContext => ({
      hostId: dispatched.hostId,
      hold: dispatched.hold,
    }),
    onSuccess: (tab, dispatched) => {
      onOpened(tab, dispatched.request);
    },
    onError: (cause) => {
      toastSaveFailure(cause, cause.message);
    },
    onSettled: (_tab, _cause, _request, context) => {
      if (context === undefined) return;
      pendingHostsRef.current.delete(context.hostId);
      // THIS ask's hold, from the context it was dispatched with - never "one
      // hold for this host". Every outcome, not only success: a refusal or a
      // rejection ends the claim exactly as an answer does. Options-level, so
      // it still runs when the panel unmounted mid-flight, which is precisely
      // the case where releasing by host would take a remounted panel's live
      // hold instead.
      releaseLandingBrowserOpen(context.hold);
    },
  });
  const isOpening = useIsMutatingOf({ mutationKey: openTabKey }) > 0;
  const mutate = openMutation.mutate;
  const open = useCallback(
    (request: LandingBrowserOpenRequest) => {
      // `isOpening` is RENDERED state: `useIsMutatingOf` publishes through the
      // query cache's subscription, so two `open()` calls in one tick both read
      // the value from the render they were dispatched in - `false` - and both
      // reach the mutation. Only a ref moves within the tick.
      //
      // It also only ever describes THIS device: the key it counts is
      // `openTab(hostId)`. So the ref below has to be per device too, or the
      // two guards disagree about which device they are talking about.
      if (isOpening) return;
      if (pendingHostsRef.current.has(hostId)) return;
      // Budget before dispatch: once accepted, this device's stream is held
      // until it settles, so the only place the bound can be enforced without
      // losing a tab is here.
      // Reserve-or-refuse, and the reservation is what the panel mounts from.
      // A host-less ask takes none: it has no device to hold and is refused by
      // the mutation below.
      const hold = hostId === null ? null : reserveLandingBrowserOpen(hostId);
      if (hostId !== null && hold === null) {
        toast.error(landingBrowserOpenBudgetMessage());
        return;
      }
      pendingHostsRef.current.add(hostId);
      mutate({ request, hostId, hold });
    },
    [hostId, isOpening, mutate],
  );
  return { isOpening, tabCount, open };
}

/** The chooser's disabled-card copy, and the chord's toast when it refuses. */
export function landingBrowserCapMessage(): string {
  return `This device has ${LANDING_BROWSER_TAB_CAP} browser tabs open`;
}

/** Where a popup the page raised should land relative to the reader. */
export type LandingBrowserLinkDisposition = "foreground" | "background";

/**
 * How many unanswered popup asks the panel holds FOR ONE DEVICE.
 *
 * {@link LANDING_BROWSER_TAB_CAP}, because that is the ceiling on what could
 * ever land there: a device holds eight panel tabs, so a ninth queued open is
 * one the cap re-check would refuse anyway. Overflow is dropped rather than
 * queued behind asks that cannot succeed - a page emitting popups faster than a
 * device can answer them is not a reader making eight requests.
 *
 * Per device, because the number describes a device's tab ceiling. A single
 * pool would let one noisy page spend another device's slots, and every ask it
 * dropped would be a popup that device had room for.
 */
const MAX_PENDING_LINK_OPENS_PER_HOST = LANDING_BROWSER_TAB_CAP;

export interface LandingBrowserLinkRequest {
  readonly select: BrowserLinkSelection;
  readonly hostId: string;
  readonly sessionId: string;
  readonly url: string;
  readonly disposition: LandingBrowserLinkDisposition;
  /**
   * `selectionRevision` as the page raised this ask, which is what decides
   * whether the answer may still take the selection. Recorded HERE and not
   * where the request is dispatched: asks are serialised per device, so a
   * popup waiting behind another one is dispatched after the reader may have
   * navigated, and reading the revision there would re-baseline against a row
   * this ask has nothing to do with.
   */
  readonly selectionRevision: number;
  /** Distinguishes a second identical ask from the first one. */
  readonly requestId: string;
  /**
   * This ask's own claim on its device, released by whoever removes THIS ask -
   * its settle, or the unmount cleanup - and by nobody else.
   */
  readonly hold: LandingBrowserOpenHold | null;
  /**
   * The sign-in the page raised this ask on, taken with the revision: an ask
   * queued behind another past its sign-in's end is not sent.
   */
  readonly press: WritePress;
}

/** Unanswered asks per device, in the order the page raised them. */
type LandingBrowserLinkQueues = Readonly<
  Record<string, ReadonlyArray<LandingBrowserLinkRequest>>
>;

export interface LandingBrowserOpenLink {
  readonly open: (
    tab: LandingBrowserTabRef,
    url: string,
    disposition: LandingBrowserLinkDisposition,
    select: BrowserLinkSelection,
  ) => void;
  /**
   * One opener per device with unanswered asks. Render it - it paints nothing,
   * and without it the queue is never dispatched.
   *
   * The openers are components rather than one hook-level mutation because a
   * mutation carries ONE `mutationKey` and ONE `scope` per render, and both
   * name a device. A single mutation could therefore only ever serve one
   * device at a time, which is exactly the head-of-line blocking the per-device
   * queues exist to remove.
   */
  readonly openers: ReactNode;
  /**
   * Devices with an accepted, unanswered open - BOTH openers, queued asks
   * included.
   *
   * Read straight off `landing-browser-open-reservations`, and deliberately not
   * derived from this hook's queue or from the mutation cache. Those two were
   * consulted side by side once, and the gap between them was the defect: the
   * cache sees an ask only when its mutation is RUNNING, and a popup reaches it
   * one commit after `open()` queues it, so a pane hidden inside that commit
   * released a device whose popup was still coming. A hold is taken in the same
   * synchronous step that admits the ask, so there is no such commit - and the
   * set that bounds admission is then the same one the panel mounts from,
   * rather than a second list that has to be argued equal to it.
   *
   * Surfaced here because the panel mounts from it; the openers do not read it.
   */
  readonly pendingHostIds: ReadonlyArray<string>;
}

/**
 * A link the page asked to open in a new tab.
 *
 * Browser semantics, not the panel's: the popup belongs to the SAME session as
 * the tab that raised it, and a background open (middle / ctrl / cmd click)
 * must not take the selection from the tab being read.
 *
 * Asks are queued per device for one render and dispatched from there rather
 * than sent from `open()`: the mutation's key and scope are read off the render
 * it starts in, and a popup's device is the raising tab's rather than the
 * panel's active one.
 */
export function useLandingBrowserOpenLink(args: {
  readonly browserSessions: LandingBrowserSessionEntries;
}): LandingBrowserOpenLink {
  const { browserSessions } = args;
  // Read at EXECUTION rather than closed over at dispatch: an ask that arrives
  // while another open is running on its device is paused by the shared scope
  // and runs later, by which time the render it was queued in may name a
  // stream that has since been replaced.
  const sessionsRef = useRef(browserSessions);
  useEffect(() => {
    sessionsRef.current = browserSessions;
  }, [browserSessions]);
  // A QUEUE per device and not a slot: a page can emit two `window.open` calls
  // in one tick, and a single slot would let the second overwrite the first
  // before either was dispatched - losing a popup silently, which is worse than
  // opening it late.
  const [queues, setQueues] = useState<LandingBrowserLinkQueues>({});
  // Mirrored SYNCHRONOUSLY, unlike `queues` itself. The per-device cap below
  // used to be enforced inside the state updater, which is the same
  // read-a-snapshot shape as the budget check was: two asks in one batch both
  // saw the pre-batch queue. This ref is written in `open()` itself, so the
  // second ask of a batch sees the first.
  const queuesRef = useRef<LandingBrowserLinkQueues>({});
  const pendingHostIds = useLandingBrowserOpenReservations();
  const press = useWritePress();
  const settle = useCallback((hostId: string): void => {
    // Only a device's head is ever in flight, so the settled ask is the one
    // that leaves - and the render that follows dispatches the next.
    const queued = queuesRef.current[hostId] ?? [];
    const head = queued.at(0);
    // Releases the hold of the ask it actually REMOVES. A settle whose queue
    // was already cleared - an unmounted panel's popup answering after a
    // remount took a fresh hold on the same device - removes nothing and so
    // releases nothing, instead of decrementing the live ask's claim.
    if (head === undefined) return;
    const rest = queued.slice(1);
    const next = { ...queuesRef.current };
    if (rest.length === 0) delete next[hostId];
    else next[hostId] = rest;
    queuesRef.current = next;
    setQueues(next);
    releaseLandingBrowserOpen(head.hold);
  }, []);
  // A hook unmounted with asks still queued would otherwise hold their devices
  // for the life of the process: those asks never settle, so nothing else ever
  // releases them.
  useEffect(
    () => () => {
      for (const pending of Object.values(queuesRef.current)) {
        for (const ask of pending) releaseLandingBrowserOpen(ask.hold);
      }
      queuesRef.current = {};
    },
    [],
  );
  const open = useCallback(
    (
      tab: LandingBrowserTabRef,
      url: string,
      disposition: LandingBrowserLinkDisposition,
      select: BrowserLinkSelection,
    ): void => {
      // Both bounds decided against the SYNCHRONOUS view, and the reservation
      // taken in the same step as the decision - so a sibling `open()` in this
      // same batch cannot also be told it fits.
      const pending = queuesRef.current[tab.hostId] ?? [];
      if (pending.length >= MAX_PENDING_LINK_OPENS_PER_HOST) return;
      const hold = reserveLandingBrowserOpen(tab.hostId);
      if (hold === null) {
        toast.error(landingBrowserOpenBudgetMessage());
        return;
      }
      const selectionRevision =
        useLandingPanelStore.getState().selectionRevision;
      const next: LandingBrowserLinkQueues = {
        ...queuesRef.current,
        [tab.hostId]: [
          ...pending,
          {
            hostId: tab.hostId,
            sessionId: tab.sessionId,
            url,
            disposition,
            select,
            selectionRevision,
            requestId: uuidv4(),
            hold,
            press: press(),
          },
        ],
      };
      queuesRef.current = next;
      setQueues(next);
    },
    [press],
  );
  const openers = (
    <>
      {Object.entries(queues).map(([hostId, pending]) => {
        const head = pending.at(0);
        if (head === undefined) return null;
        return (
          <LandingBrowserLinkOpener
            key={hostId}
            hostId={hostId}
            head={head}
            sessionsRef={sessionsRef}
            onSettled={settle}
          />
        );
      })}
    </>
  );
  return { open, openers, pendingHostIds };
}
