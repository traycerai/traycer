import { isChatTabTileRef } from "@/stores/epics/canvas/types";
import { chatIdsForCanvasMatch } from "@/lib/chats/chat-open-tile-ref";
import type { RouterHistory } from "@tanstack/react-router";
import { getHistoryController } from "@/lib/persistent-history";
import { isTileInstanceUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import {
  findEligibleOffset,
  isHistoryEntryEligible,
  parseEpicTabHref,
} from "@/lib/history-navigation";
import {
  parseNestedFocusTargetFromHref,
  resolveNestedFocusTarget,
} from "@/lib/epic-nested-focus-route";
import {
  fillChatTilePublicId,
  useEpicCanvasStore,
  type ClosedTilePayload,
} from "@/stores/epics/canvas/store";
import { isTileRefRecordLive } from "@/stores/epics/canvas/canvas-selectors";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { findPaneTabForRef } from "@/stores/epics/canvas/actions";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { getAppHostClientSnapshot } from "@/lib/host/runtime";
import { queryClient } from "@/lib/query-client";
import { rejectClosedPlainTerminalRestore } from "@/lib/terminals/plain-terminal-presentation-invalidation";
import {
  cloudChatListAnswered,
  cloudChatViewerIdSnapshot,
  readCloudKnownChatIds,
} from "@/lib/chats/cloud-chat-list-cache";
import {
  buildRelocatedChatNode,
  evictMovedChatNotVisibleSessions,
  resolveCurrentChatOwnerHostId,
} from "@/lib/chats/chat-tab-ownership";
import {
  clearMovedChatStreamFailures,
  recordChatMovedOwner,
} from "@/lib/chats/chat-live-move-state";
import {
  chatAnswerIsComing,
  chatFactClosesTab,
  chatGoneFact,
  whenChatAnswered,
  type ChatGoneFact,
  type ChatLookupSession,
} from "@/lib/chats/ensure-chats-held";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";

/**
 * The single function every back/forward surface calls. Takes the **current**
 * router (the live instance in `<RouterProvider>`), never the module-level
 * `router` singleton from `@/router` - that throwaway carries a different,
 * inert history stack.
 *
 * Narrowed to the one field these helpers read (`history`) so callers pass
 * `useRouter()` directly and tests supply a tiny fake without an unsafe cast to
 * `AnyRouter`.
 */
export interface HistoryNavRouter {
  readonly history: RouterHistory;
}

/**
 * Step back to the previous entry in the current router's history.
 *
 * TWO BACKENDS, chosen by what the history can answer rather than by which
 * shell is asking. A history carrying the controller brand owns its entry list,
 * so the step can be semantic: closed-Task entries in between are skipped over
 * rather than landed on (see `findEligibleOffset`), the landing entry's tile is
 * restored first, and a step with no eligible entry is refused outright,
 * because an offset-less `go` would still notify → `router.load()` re-runs the
 * current route for nothing.
 *
 * A plain history exposes no entries and no index, so none of that is knowable
 * and none of it is attempted: the step is handed straight to the history, which
 * either moves or does nothing. That is the whole fallback, and it serves only
 * the browser web app - the desktop renderer and the installed mobile app both
 * run the branded history, so their steps are always the semantic kind.
 *
 * What the two backends no longer differ on is who the traversal belongs to.
 * Neither function claims it: `observeNestedFocusTraversals` watches committed
 * destinations on every backend, so a plain step - and, on that backend, the
 * browser's own back button, which reaches neither of these functions - is
 * accounted for by the same one policy.
 */
export function goBack(router: HistoryNavRouter): void {
  navigateHistory(router, -1);
}

/**
 * Step forward to the next entry. See `goBack` - same two backends, opposite
 * direction.
 */
export function goForward(router: HistoryNavRouter): void {
  navigateHistory(router, 1);
}

export interface EligibleHistoryTarget {
  /** Position in the controller's entry list, for the `go` offset. */
  readonly index: number;
  /**
   * The entry's stable identity, for keying per-entry state. `null` when the
   * entry's state carries no readable key - such an entry can still be landed
   * on, but nothing can be reliably filed against it.
   */
  readonly key: string | null;
}

/**
 * The entry a semantic step would land on, or `null` when the step would be
 * refused - no eligible entry in that direction, or a history that owns no
 * entry list (the plain backend, whose landing is unknowable before it moves).
 *
 * Read-only twin of the step itself, exported for the surface that must know
 * the landing BEFORE navigating: the swipe transition puts the destination
 * screen under the finger for the whole drag, and a destination assumed to be
 * "one entry over" shows the wrong screen whenever the step would actually
 * skip ineligible entries. Answering from the same scan `navigateHistory`
 * performs is what keeps the animated screen and the landed screen the same
 * screen.
 */
export function resolveEligibleHistoryTarget(
  router: HistoryNavRouter,
  direction: -1 | 1,
): EligibleHistoryTarget | null {
  const controller = getHistoryController(router.history);
  if (controller === null) return null;
  const index = controller.getIndex();
  const offset = findEligibleOffset(
    controller.getEntries(),
    index,
    direction,
    (href) => isHistoryEntryEligible(href, useEpicCanvasStore.getState()),
  );
  if (offset === null) return null;
  const target = index + offset;
  return { index: target, key: controller.getEntryKeys()[target] ?? null };
}

interface HistoryStep {
  readonly offset: number;
  /** The entry it leaves and the one it lands on, by their stable keys. */
  readonly sourceKey: string | null;
  readonly targetKey: string | null;
  readonly href: string;
}

/** The step asked for last. One that waited is taken only while it is this. */
let latestStep: HistoryStep | null = null;

function navigateHistory(router: HistoryNavRouter, direction: -1 | 1): void {
  if (getHistoryController(router.history) === null) {
    stepPlainHistory(router.history, direction);
    return;
  }
  const step = resolveStep(router, direction);
  if (step === null) {
    return;
  }
  latestStep = step;
  const awaited = landingAwaitsChat(step.href);
  if (awaited === null) {
    takeStep(router, direction, step);
    return;
  }
  void whenChatAnswered(awaited.session, awaited.chatId).then(() => {
    // Neither after another step, nor from or to another entry. The entries
    // may have been renumbered meanwhile.
    if (latestStep !== step) return;
    const now = resolveStep(router, direction);
    if (now?.sourceKey !== step.sourceKey || now.targetKey !== step.targetKey) {
      return;
    }
    takeStep(router, direction, now);
  });
}

function resolveStep(
  router: HistoryNavRouter,
  direction: -1 | 1,
): HistoryStep | null {
  const controller = getHistoryController(router.history);
  const target = resolveEligibleHistoryTarget(router, direction);
  if (controller === null || target === null) return null;
  const index = controller.getIndex();
  return {
    offset: target.index - index,
    sourceKey: controller.getEntryKeys()[index] ?? null,
    targetKey: target.key,
    href: controller.getEntries()[target.index],
  };
}

function takeStep(
  router: HistoryNavRouter,
  direction: -1 | 1,
  step: HistoryStep,
): void {
  // No focus-intent claim here, deliberately. `observeNestedFocusTraversals`
  // reads the destination the history actually committed to, and it is
  // subscribed before the router's own loader, so on this backend - whose
  // `go` notifies synchronously - it has already decided before the route
  // reacts. A prediction alongside it would be a second answer to one
  // question, and a prediction cannot tell a clamped or refused step from a
  // real one.
  reopenClosedTilePreview(step.href);
  router.history.go(step.offset);
  trackHistoryNavigationUsed(direction === -1 ? "back" : "forward");
}

/**
 * Whether a step waits before it lands: it would reopen a closed chat tab, and
 * a read by id is about to say whether the chat is gone. A surface that shows
 * the landing ahead of the step asks this too.
 */
export function historyStepWaits(
  router: HistoryNavRouter,
  direction: -1 | 1,
): boolean {
  const step = resolveStep(router, direction);
  return step !== null && landingAwaitsChat(step.href) !== null;
}

/** A chat a read by id is about to answer for. */
export interface AwaitedChat {
  readonly session: ChatLookupSession;
  readonly chatId: string;
}

function landingAwaitsChat(href: string): AwaitedChat | null {
  const closed = closedTileAt(href);
  const state = useEpicCanvasStore.getState();
  if (
    closed === null ||
    state.selfDeletedArtifactIds.has(closed.preserved.node.id)
  ) {
    return null;
  }
  return preservedTileAwaitsChat(
    closed.preserved,
    closed.epicId,
    state.pendingCreateArtifactIds,
  );
}

/**
 * The step a history with no controller brand can make.
 *
 * `canGoBack` is the one navigability question such a history answers - it
 * reads the index the router stamps into each entry's state - and it is asked
 * because a back at the first entry is not merely a no-op: under a WebView it
 * is a step out of the session's own stack.
 *
 * Forward has no counterpart to ask. The history exposes no length ahead of the
 * cursor, so "is there anything to go forward to" is UNKNOWABLE here, and the
 * step is issued unconditionally: the browser moves if there is somewhere to
 * move and does nothing if there is not. Guessing in either direction would be
 * worse than attempting - refusing would make forward permanently dead, and
 * reporting it as available would light up a control that leads nowhere.
 *
 * Analytics follows the same asymmetry. A back is counted only once it is
 * actually issued; a forward counts the attempt, because nothing here can tell
 * an attempt that moved from one that did not.
 *
 * The landing is still unknowable here, which is one of the two reasons focus
 * intent is claimed by observation instead: `observeNestedFocusTraversals`
 * reads the destination the history actually committed to, after the move
 * rather than before it, and so needs nothing from this function.
 */
function stepPlainHistory(history: RouterHistory, direction: -1 | 1): void {
  if (direction === -1) {
    if (!history.canGoBack()) {
      return;
    }
    history.back();
    trackHistoryNavigationUsed("back");
    return;
  }
  history.forward();
  trackHistoryNavigationUsed("forward");
}

/**
 * Whether the task's projected tree can prove a record gone. It lists no
 * artifacts while the task reads them through the index lane, whether or not
 * that lane can answer, so an artifact missing from it proves nothing then.
 */
function projectionAnswersFor(
  state: OpenEpicState,
  isArtifact: boolean,
): boolean {
  return (
    state.snapshotLoaded &&
    (!isArtifact || projectionDisplaysArtifactRecords(state))
  );
}

/**
 * Whether an open task's artifact index is withdrawn, so nothing can confirm
 * the preserved artifact now. Going back then neither opens the tile nor drops
 * it: the same step reopens it once the index can answer.
 */
function artifactAnswerWithheld(
  preserved: ClosedTilePayload,
  epicId: string,
): boolean {
  if (preserved.pendingCreate || !isEpicArtifactKind(preserved.node.type))
    return false;
  const state = getOpenEpicRegistry().peek(epicId)?.store.getState();
  return (
    state !== undefined &&
    state.snapshotLoaded &&
    !projectionDisplaysArtifactRecords(state) &&
    getEpicSessionController().readArtifactIndexSession(epicId) === null
  );
}

/**
 * Whether a preserved closed-tile payload still names a record worth
 * restoring. Lifted out of {@link reopenClosedTilePreview}, whose guard
 * sequence was over this repo's complexity ceiling; the checks and their order
 * are unchanged.
 */
export function preservedTileRecordIsLive(
  preserved: ClosedTilePayload,
  epicId: string,
  pendingCreateArtifactIds: ReadonlySet<string>,
): boolean {
  return preservedTileIsLive(
    preserved,
    epicId,
    pendingCreateArtifactIds,
    chatGoneFact,
  );
}

/**
 * The chat whose answer decides whether a preserved chat tile is live, `null`
 * when nothing on its way decides that.
 */
export function preservedTileAwaitsChat(
  preserved: ClosedTilePayload,
  epicId: string,
  pendingCreateArtifactIds: ReadonlySet<string>,
): AwaitedChat | null {
  const session = getOpenEpicRegistry().peek(epicId);
  const chatId = preserved.node.id;
  return session !== null &&
    preserved.node.type === "chat" &&
    chatAnswerIsComing(session, chatId) &&
    !preservedTileIsLive(
      preserved,
      epicId,
      pendingCreateArtifactIds,
      () => "absent",
    )
    ? { session, chatId }
    : null;
}

function preservedTileIsLive(
  preserved: ClosedTilePayload,
  epicId: string,
  pendingCreateArtifactIds: ReadonlySet<string>,
  goneFact: (session: ChatLookupSession, chatId: string) => ChatGoneFact | null,
): boolean {
  if (preserved.pendingCreate) return true;
  const epicHandle = getOpenEpicRegistry().peek(epicId);
  const indexSession =
    getEpicSessionController().readArtifactIndexSession(epicId);
  const isArtifact = isEpicArtifactKind(preserved.node.type);
  let hasLiveRecord: (id: string) => boolean = () => true;
  if (indexSession !== null && isArtifact) {
    // A deletion from the present confirmation is the only pin answer that
    // discards the preserved tile.
    hasLiveRecord = (id) =>
      !indexSession.pinAnswerConfirmed(id) ||
      readArtifactPin(indexSession, id, "row").state !== "deleted";
  } else if (
    epicHandle !== null &&
    projectionAnswersFor(epicHandle.store.getState(), isArtifact)
  ) {
    hasLiveRecord = (id) =>
      Object.hasOwn(epicHandle.store.getState().tree.nodeById, id);
  }
  // The host whose projection supplies `hasLiveRecord`: the Epic SESSION's
  // stamped host, falling back to the app-wide effective host only when no
  // session is live (the imperative twin of `useCanvasHostId`, and the same
  // identity `useEpicRouteSynchronization` polices with). The two differ for
  // the whole of a re-point that is establishing or one that failed - the
  // provider keeps the previous handle rendered, so `records` are still host
  // A's while the app-wide pointer says B. Reading B here would (a) trip
  // `isTileRefRecordLive`'s cross-host exemption for every A-bound chat, so the
  // record check this guard exists to run never runs, and (b) ask the
  // cloud-known cache under B, a slot no writer for this Epic fills any more.
  const activeHostId =
    (epicHandle === null ? null : getEpicSessionHandleHostId(epicHandle)) ??
    getAppHostClientSnapshot()?.getActiveHostId() ??
    null;
  const cloudList = {
    hostId: activeHostId,
    viewerUserId: cloudChatViewerIdSnapshot(),
    taskId: epicId,
  };
  return isTileRefRecordLive(
    preserved.node,
    pendingCreateArtifactIds,
    {
      hasLiveRecord,
      isCloudKnown: cloudKnownPredicate(cloudList),
      isChatGone: (id) =>
        epicHandle !== null &&
        chatFactClosesTab(
          goneFact(epicHandle, id),
          cloudChatListAnswered(queryClient, cloudList),
        ),
    },
    activeHostId,
  );
}

/**
 * The same-host cloud-known exemption, on the one path that has no hooks.
 *
 * The route-sync reap and the tab-group-view substitution both get this from a
 * mounted `useCloudChatList`. This path cannot: it runs inside a synchronous
 * `history.go` and must answer before the navigation fires. It therefore reads
 * the slot that hook has already filled - which is not a fallback so much as the
 * same answer, since the epic tab whose href we are landing on is by definition
 * open, and its route synchronization mounts that very query for this epic.
 *
 * `null` from the cache reader is "no answer that may be acted on", and it maps
 * to a predicate that says LIVE for every id. Absence of evidence is not
 * evidence here, and the asymmetry of the two mistakes is what decides it:
 * refusing the restore calls `discardClosedTilePayload`, which drops the
 * preserved payload permanently, while restoring a tile whose record really is
 * gone is loop-safe - route sync closes it and canonicalizes the URL, exactly as
 * documented for the remote-deletion case above. It is also the rule
 * `hasLiveRecord` already follows two lines up, where neither "no live session"
 * nor "snapshot not loaded yet" is allowed to prove a record gone.
 */
function cloudKnownPredicate(cloudList: {
  readonly hostId: string | null;
  readonly viewerUserId: string;
  readonly taskId: string;
}): (id: string) => boolean {
  const cloudKnownIds = readCloudKnownChatIds(queryClient, cloudList);
  if (cloudKnownIds === null) return () => true;
  return (id: string) => cloudKnownIds.has(id);
}

/**
 * When the landing entry targets a tile under an OPEN Task that no longer
 * resolves, reopens that tile as a preview BEFORE the router navigation
 * fires. Reuses the preserved payload's ORIGINAL `instanceId` (not a fresh
 * one) and prefers the href's own `paneId` when that pane still exists, so
 * the landing href's exact `(paneId, tileInstanceId)` resolves directly on
 * navigation - no URL-rewrite churn, and no risk of landing in an unrelated
 * pane and evicting its preview. Falls back to the active pane (and the
 * route's stale-target canonicalization) only when the original pane is
 * gone. This is the "closed sub-tab of an open Task" case from the behavior
 * spec.
 *
 * Before restoring, two checks can prove the payload permanently unusable
 * and drop it (`discardClosedTilePayload`), treating it as a cache miss -
 * navigation still proceeds, just without the reopen, and the existing
 * stale-route restore takes over exactly as it did before this feature
 * existed:
 *
 * 1. `state.selfDeletedArtifactIds` (global, content-id-keyed) - a
 *    successful LOCAL delete tombstones its id here regardless of whether
 *    the tile's epic session is currently live, so it's checked first and
 *    unconditionally.
 * 2. `isTileRefRecordLive` - the SAME predicate `useEpicRouteSynchronization`'s
 *    cleanup effect uses to close a tile whose backing record was deleted
 *    while it was OPEN. A record can just as well be deleted while the tile
 *    is CLOSED (no open tile for that effect to catch), so this is validated
 *    again here, at restore time, regardless of how or when the payload was
 *    captured. Presence is checked via the live open-Epic session's
 *    projected tree (`getOpenEpicRegistry().peek(epicId)` - `peek`, not
 *    `get`: this is a passive check, not a genuine session open, so it must
 *    not bump the session's MRU recency). Neither "no session live" NOR "a
 *    session exists but its snapshot hasn't loaded yet" (freshly
 *    (re)acquired handle, `tree` still empty) can prove the record is gone,
 *    or a payload captured while its record was still pending projection can
 *    prove the record is gone (the cache keeps that pending marker until the
 *    create flow explicitly clears it). Matching this codebase's conservative
 *    destroy-only-what-a-store-proves-dead liveness rule (`liveness.ts`) -
 *    both are treated as live rather than blocking the restore. A REMOTE
 *    deletion with no live session and no local tombstone is unknowable here
 *    - accepted: the stale restore that can follow is loop-safe (route sync
 *    closes it and canonicalizes once its session loads).
 *
 * An artifact of an open task whose index is withdrawn is a third case, not a
 * drop: see {@link artifactAnswerWithheld}.
 */
function resolveRestoredTileNode(
  epicId: string,
  tabId: string,
  preserved: ClosedTilePayload,
): ClosedTilePayload["node"] {
  if (preserved.node.type !== "chat") return preserved.node;
  const movedHostId = resolveCurrentChatOwnerHostId({
    queryClient,
    epicId,
    chatId: preserved.node.id,
    publicId: preserved.node.publicId,
    staleHostId: preserved.node.hostId,
    ownerUserId: preserved.node.ownerUserId,
  });
  if (movedHostId === null) return preserved.node;
  recordChatMovedOwner(epicId, preserved.node.id, movedHostId);
  evictMovedChatNotVisibleSessions(epicId, preserved.node.id, movedHostId);
  clearMovedChatStreamFailures({
    epicId,
    chatId: preserved.node.id,
    originHostId: preserved.node.hostId,
    excludeHostId: movedHostId,
  });
  // Never resurrect a closed tab bound to a stale host or mutate hostId on
  // its old instanceId: discard the stale payload and restore (or focus) a
  // fresh instance bound to the bot's current owning host.
  useEpicCanvasStore
    .getState()
    .discardClosedTilePayload(tabId, preserved.node.instanceId);
  return buildRelocatedChatNode({
    epicId,
    tile: preserved.node,
    ownerHostId: movedHostId,
  });
}

/**
 * Shows `node` in place of the closed tile. A moved bot may already be open on
 * its new computer: go to that tab rather than adding a second one for it.
 */
function showRestoredTile(
  tabId: string,
  preferredPaneId: string | null,
  closedNode: ClosedTilePayload["node"],
  node: ClosedTilePayload["node"],
): void {
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[tabId];
  if (node !== closedNode && canvas !== undefined) {
    const match = chatIdsForCanvasMatch({
      taskId: state.tabsById[tabId]?.epicId,
      canvas,
      node,
      state,
    });
    const openTab = findPaneTabForRef(match.canvas, match.node);
    if (openTab !== null) {
      const saved = canvas.tilesByInstanceId[openTab.instanceId];
      if (
        saved !== undefined &&
        isChatTabTileRef(saved) &&
        isChatTabTileRef(openTab.ref) &&
        typeof openTab.ref.publicId === "string"
      ) {
        fillChatTilePublicId(tabId, saved, openTab.ref.publicId);
      }
      state.setActiveTileTab(tabId, openTab.pane.id, openTab.instanceId);
      return;
    }
  }
  state.restoreClosedTilePreview(tabId, preferredPaneId, node);
}

interface ClosedTile {
  readonly epicId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly preserved: ClosedTilePayload;
}

/** The closed tile an entry names under an open Task, if it is preserved. */
function closedTileAt(href: string): ClosedTile | null {
  const epicTab = parseEpicTabHref(href);
  if (epicTab === null) {
    return null;
  }
  const { epicId, tabId } = epicTab;
  const nestedTarget = parseNestedFocusTargetFromHref(href);
  if (nestedTarget === null || nestedTarget.tileInstanceId === undefined) {
    return null;
  }
  const { paneId, tileInstanceId } = nestedTarget;
  const state = useEpicCanvasStore.getState();
  if (!state.openTabOrder.includes(tabId)) {
    return null;
  }
  const canvas = state.canvasByTabId[tabId];
  const alreadyResolves =
    canvas !== undefined &&
    resolveNestedFocusTarget(canvas, nestedTarget) !== null;
  if (alreadyResolves) {
    return null;
  }
  const preserved = state.closedTilePayloadsByTabId[tabId]?.[tileInstanceId];
  if (preserved === undefined || isTileInstanceUnrestorable(tileInstanceId)) {
    return null;
  }
  return { epicId, tabId, paneId, preserved };
}

function reopenClosedTilePreview(href: string): void {
  const closed = closedTileAt(href);
  if (closed === null) {
    return;
  }
  const { epicId, tabId, paneId, preserved } = closed;
  const state = useEpicCanvasStore.getState();
  const { instanceId } = preserved.node;
  if (state.selfDeletedArtifactIds.has(preserved.node.id)) {
    state.discardClosedTilePayload(tabId, instanceId);
    return;
  }
  if (
    rejectClosedPlainTerminalRestore({
      queryClient,
      epicId,
      node: preserved.node,
    })
  ) {
    return;
  }
  if (artifactAnswerWithheld(preserved, epicId)) return;
  if (
    !preservedTileRecordIsLive(
      preserved,
      epicId,
      state.pendingCreateArtifactIds,
    )
  ) {
    state.discardClosedTilePayload(tabId, instanceId);
    return;
  }
  const canvas = state.canvasByTabId[tabId];
  const preferredPaneId =
    canvas !== undefined && findPaneById(canvas.root, paneId) !== null
      ? paneId
      : null;
  showRestoredTile(
    tabId,
    preferredPaneId,
    preserved.node,
    resolveRestoredTileNode(epicId, tabId, preserved),
  );
}

type HistoryNavigationDirection = "back" | "forward";

function trackHistoryNavigationUsed(
  direction: HistoryNavigationDirection,
): void {
  globalThis.setTimeout(() => {
    try {
      Analytics.getInstance().track(AnalyticsEvent.HistoryNavigationUsed, {
        direction,
      });
    } catch {
      // Analytics is best-effort and must never affect navigation.
    }
  }, 0);
}
