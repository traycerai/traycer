import { openTileHit } from "@/lib/canvas/tile-open/resolve-tile-open";
import { teamSandboxOwnerIdentity } from "@/lib/chats/team-sandbox-owner-identity";
import { pruneRecoveryTiles } from "@/lib/tab-recovery/history";
import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useNavigate,
  useRouter,
  type UseNavigateResult,
} from "@tanstack/react-router";
import { v4 as uuidv4 } from "uuid";
import { isOptionalFocusRequest } from "@/lib/optional-focus-requests";
import { observeOpenedAgentTile } from "@/components/chat/focus-loading-agent-tile";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  useActiveEpicArtifactId,
  useActiveEpicArtifactRef,
  useEpicCanvas,
  useEpicCanvasStore,
  type PlacedFocusTarget,
} from "@/stores/epics/canvas/store";
import {
  agentFocusRefusalNoticeId,
  canSpendAgentFocusAnswer,
  setAgentFocusRequestApplied,
  useRouteFocusRequest,
  type AgentFocusOpen,
  type AgentFocusTarget,
} from "@/components/epic-canvas/hooks/use-agent-focus-request";
import { isTileRefRecordLive } from "@/stores/epics/canvas/canvas-selectors";
import type {
  EpicCanvasTileRef,
  TileLayoutNode,
} from "@/stores/epics/canvas/types";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { useHeldArtifactRecordIds } from "@/components/epic-canvas/hooks/use-held-artifact-record-ids";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import {
  MANUAL_TILE_OPEN,
  openTileExistingInstanceId,
  opensPendingMove,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  cloudChatListAuthorizesRecordSweep,
  useCloudChatHasCloudAuthorization,
  useCloudChatList,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentArmChatState } from "@/hooks/environment/use-environment-arms";
import {
  CHAT_OPEN_EXPECTATION_REFUSED,
  CHAT_OPEN_EXPECTATION_UNCHANGED,
  type ChatOpenAddress,
  type ChatOpenExpectationInstall,
  chatOpenPlacementBinding,
  chatPlacementAuthority,
  deferOccupiedChatOpenExpectation,
  hasUnprovenChatOccupant,
  conflictingChatOpenNotice,
  discardUnplacedChatOpenExpectation,
  installChatOpenExpectation,
  openAgreesWithHeldExpectation,
  placeChatOpenTile,
  readChatOpenExpectation,
  useHeldChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";
import { toast } from "sonner";
import {
  listedAgentMatch,
  type ListedAgentMatch,
} from "@/components/chat/located-agent-open";
import {
  armRowNamesHeldChat,
  uniteTaskChats,
} from "@/lib/chats/compose-task-chat-list";
import {
  filterDeletedCloudChats,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import {
  cloudRowIsViewersOwn,
  cloudRowKeepsChatTileLive,
  landingCloudChat,
} from "@/lib/chats/unified-chat-list";
import {
  cloudChatOpensLive,
  makeChatOpenTileRef,
  makeCloudChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { displayTitle } from "@/lib/display-title";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  epicNodeRecency,
  useEpicArtifactRecords,
  useEpicChatRecordListAuthoritative,
  useEpicLastFocusedArtifactId,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import {
  resolveAutoOpenTarget,
  type AutoOpenLanding,
  type AutoOpenLandingChats,
  type AutoOpenRecord,
} from "@/lib/epic-auto-open";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { requestCommentThreadAnchorReveal } from "@/lib/comments/comment-editor-registry";
import { getHistoryController } from "@/lib/persistent-history";
import { applyRouteBookkeeping } from "@/lib/tab-navigation/route-bookkeeping";
import {
  areNestedFocusTargetsEqual,
  buildNestedFocusSearchPatch,
  getCurrentNestedFocusTarget,
  parseNestedFocusTargetFromSearch,
  resolveNestedFocusTarget,
  type NestedFocusTarget,
} from "@/lib/epic-nested-focus-route";
import { consumeNestedRoutePrimaryEditorFocus } from "@/lib/nested-route-dom-focus";
import {
  beginNestedFocusNavigation,
  forgetExplicitNestedFocusIntents,
  getNestedRouteApplicationDeferralMs,
  lastExplicitNestedFocusIntentSeq,
  lastReturnedToNestedFocusRequestSeq,
  subscribeExplicitNestedFocusIntents,
} from "@/lib/nested-focus-navigation-intent";
import { shouldYieldPaneActivationRouteFocus } from "@/components/epic-canvas/pane-activation";
import { findHostedTileElement } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { tileIntent, type TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { isCurrentEpicTabRoute } from "@/lib/epic-nested-focus-navigation";

const PRIMARY_CHAT_COMPOSER_SELECTOR =
  "[data-chat-composer] [data-composer-editor]";
const ARTIFACT_EDITOR_SELECTOR = "[data-artifact-editor]";

type NavigateFn = UseNavigateResult<string>;

export interface EpicRouteFocusIntent {
  readonly epicId: string;
  readonly tabId: string;
  readonly focusedAt: number | undefined;
  readonly focusArtifactId: string | undefined;
  /** An agent named by its public id, asked here (`useRouteFocusRequest`). */
  readonly focusAgentPublicId: string | undefined;
  readonly focusThreadId: string | undefined;
  readonly focusPaneId: string | undefined;
  readonly focusTileInstanceId: string | undefined;
  readonly poolChats?: readonly CloudChatSummary[] | null;
}

/**
 * Keeps the route's focus intent, the live per-epic session store, and the
 * GUI-owned canvas/tab store synchronized after mount. These writes target
 * external stores backed by a live stream/Y.Doc, so they intentionally stay
 * in effects rather than being derived during render.
 */
export function useEpicRouteSynchronization(
  intent: EpicRouteFocusIntent,
): void {
  const {
    epicId,
    tabId,
    focusedAt,
    focusArtifactId,
    focusAgentPublicId,
    focusThreadId,
    focusPaneId,
    focusTileInstanceId,
  } = intent;
  const router = useRouter();
  const navigate = useNavigate();
  const handle = useOpenEpicHandle();
  const snapshotLoaded = useEpicSnapshotLoaded();
  const persistedFocus = useEpicLastFocusedArtifactId();
  const records = useEpicArtifactRecords();
  const heldRecordIds = useHeldArtifactRecordIds(snapshotLoaded);
  const chatRecordListAuthoritative = useEpicChatRecordListAuthoritative();
  // Same-host counterpart of the cross-host cloud fallback:
  // `epic.listCloudChats` already excludes anything this host's
  // own registry has tombstoned, so "still cloud-known" is what tells a
  // never-adopted chat apart from a genuinely deleted one for
  // `isTileRefRecordLive` below. `useCloudChatList`'s TanStack Query cache is
  // shared with the sidebar's own call for this same epic - no extra
  // network traffic from reading it a second time here - which holds only
  // because both resolve the SAME client: the Epic session's.
  const sessionHostClient = useEpicSessionHostClient();
  const cloudChats = useCloudChatList({
    client: sessionHostClient,
    taskId: epicId,
    enabled: epicId.length > 0,
  });
  // The same verdict the list above was gated on, read once and handed to the
  // sweep guard below. `useCloudChatList` disables itself without it, and a
  // DISABLED list is the guard's strongest authorizing arm - so this is not a
  // second opinion about authorization, it is the one answer travelling to both
  // halves of a read/destroy pair that must not disagree.
  const cloudChatsCloudAuthorized = useCloudChatHasCloudAuthorization();
  // The arm rows alone, from the lanes `useCloudChatList` above already holds
  // for this task, so this read opens no stream of its own.
  const { chats: armChats, settled: armChatsSettled } =
    useEnvironmentArmChatState(epicId);
  const activeHostId = useCanvasHostId();
  // The host whose projection feeds `records` - the EPIC SESSION's host, not
  // the app-wide active one this used to read. The two differ for the whole
  // of a re-point that is establishing and after one that failed: the
  // provider keeps the previous handle rendered, so `records` are still host
  // A's while the app-wide pointer says B. Policing against B closed the
  // wrong tabs - B-bound tiles judged against A's records read as deleted.
  // Cross-host chat tiles are exempt from record policing (see
  // `isTileRefRecordLive`); everything else is judged against the session
  // host's projection, and the policing identity moves WITH the records - on
  // a committed re-point both flip together, never one before the other.
  const sessionHostId = useEpicSessionHostId();
  const poolServesTask = sessionHostId === POOL_HOST_ID;
  const chatDeletions = useCloudChatDeletions();
  const poolLanding = useMemo(() => {
    if (!poolServesTask) return null;
    const poolRows = filterDeletedCloudChats(
      intent.poolChats ?? [],
      chatDeletions,
    );
    const armRows = filterDeletedCloudChats(armChats, chatDeletions);
    return {
      chat: landingCloudChat(uniteTaskChats(poolRows, armRows)),
      answered:
        intent.poolChats !== null &&
        intent.poolChats !== undefined &&
        (armChatsSettled ||
          records.some((record) => record.type === "chat") ||
          poolRows.some(cloudRowIsViewersOwn)),
    };
  }, [
    poolServesTask,
    intent.poolChats,
    armChats,
    armChatsSettled,
    chatDeletions,
    records,
  ]);
  const cloudLandingChat = useMemo(
    () =>
      poolLanding === null
        ? landingCloudChat(cloudChats.data?.chats ?? [])
        : poolLanding.chat,
    [poolLanding, cloudChats.data],
  );
  const hasLandingCandidate = records.length > 0 || cloudLandingChat !== null;
  const landingChatsAnswered = areLandingChatsAnswered({
    chatRecordListAuthoritative,
    records,
    cloudChats,
    poolLandingAnswered: poolLanding?.answered,
  });
  const servingWitnessPresent = use(ChatServingWitnessContext) !== null;
  // A chat a member creates on a team host is environment-owned, so its row
  // reaches this client only as the arm's published cloud row - never as a
  // record that would retire the stand-in filed under the creator. The arm
  // row names the same chat by `(chatId, ownerHostId)`, so a PUBLISHED one
  // retires it, and the click opens the environment's chat. The arm also
  // serves metadata-only rows, with no head: before first publication there
  // is no published row, so the stand-in stays and the click stays live.
  //
  // Re-checked when the store's chats move as well as when the arm does: a
  // create's answer can land after the arm row.
  useEffect(() => {
    if (armChats.length === 0) return;
    const retire = (chats: OpenEpicState["chats"]): void => {
      for (const row of armChats) {
        if (row.headSha256 === null) continue;
        const { chatId } = row.identity;
        if (!Object.hasOwn(chats.byId, chatId)) continue;
        if (!armRowNamesHeldChat(row, chats.byId[chatId])) continue;
        handle.store.getState().expirePendingChatCreationForCloudRow({
          chatId,
          ownerHostId: row.ownerHostId,
        });
      }
    };
    retire(handle.store.getState().chats);
    return handle.store.subscribe((state, previous) => {
      if (state.chats !== previous.chats) retire(state.chats);
    });
  }, [armChats, handle]);
  const applyNestedRouteFocus = useEpicCanvasStore(
    (s) => s.applyNestedRouteFocus,
  );
  const closeCanvasTab = useEpicCanvasStore((s) => s.closeCanvasTab);
  const [nestedRouteRetryToken, setNestedRouteRetryToken] = useState(0);
  const pendingCreateArtifactIds = useEpicCanvasStore(
    (s) => s.pendingCreateArtifactIds,
  );
  const activeArtifactId = useActiveEpicArtifactId(tabId);
  const activeArtifactRef = useActiveEpicArtifactRef(tabId);
  // The explicit request, as a bare id or as an agent's public id, which then
  // names an address (see `RouteFocusRequest`).
  const {
    agentTarget,
    agentAnswer,
    requestedArtifactId: routeRequestedArtifactId,
    requestKeyId,
    activeSatisfiesRequest,
    asking: agentRequestAsking,
    holdsLanding: agentRequestHoldsLanding,
  } = useRouteFocusRequest({
    epicId,
    tabId,
    focusArtifactId,
    focusAgentPublicId,
    focusedAt,
    activeArtifactId,
    activeArtifactRef,
  });
  // The entry held at the address the answer's expectation names. An open
  // refused because another expectation was held there is decided again when
  // that entry changes, so this is a dependency of the opening effect.
  const heldAgentExpectation = useHeldChatOpenExpectation(
    answerExpectationAddress(epicId, agentAnswer),
  );
  const canvas = useEpicCanvas(tabId);
  const hasRestoredCanvas = canvas.root !== null;
  // Whether the canvas shows anything. A canvas whose only pane is the empty
  // opener is NOT a layout to preserve: `EmptyEpicRoot` seeds that pane the
  // moment the snapshot lands with no layout, and on a task opened for the
  // first time on this machine the chat records arrive later, from the
  // polled record list. Gating auto-open on `root !== null` latched on that
  // seeded pane and left the task on the opener with its chats one click
  // away in the sidebar; a canvas with no tiles opens the auto-open target
  // exactly as a canvas with no root does.
  const canvasHoldsTiles = useMemo(
    () =>
      collectPanes(canvas.root).some((pane) => pane.tabInstanceIds.length > 0),
    [canvas.root],
  );
  const landingAwaitsFirstRecords = useCanvasAwaitsLanding(
    tabId,
    canvas.root,
    canvasHoldsTiles,
  );
  const nestedRouteTarget = useMemo(
    () =>
      parseNestedFocusTargetFromSearch({
        focusPaneId,
        focusTileInstanceId,
      }),
    [focusPaneId, focusTileInstanceId],
  );
  const nestedFocusEnabled = getHistoryController(router.history) !== null;
  const currentNestedTarget = useMemo(
    () => (hasRestoredCanvas ? getCurrentNestedFocusTarget(canvas) : null),
    [hasRestoredCanvas, canvas],
  );
  const resolvedNestedRouteTarget = useMemo(
    () =>
      nestedFocusEnabled && hasRestoredCanvas && nestedRouteTarget !== null
        ? resolveNestedFocusTarget(canvas, nestedRouteTarget)
        : null,
    [nestedFocusEnabled, hasRestoredCanvas, nestedRouteTarget, canvas],
  );
  const nestedRouteTargetApplied = isNestedRouteTargetApplied(
    resolvedNestedRouteTarget,
    currentNestedTarget,
  );
  const legacyFocusHonorableAfterArtifactActivation =
    !nestedFocusEnabled ||
    nestedRouteTarget === null ||
    (nestedRouteTargetApplied && activeSatisfiesRequest);

  // A pending artifact-focus request and whether the person has since retired
  // it. See `markExplicitNestedFocusIntent` for why the signal is a stamp taken
  // at the navigation boundary rather than anything read off the canvas.
  const focusRequestKey =
    requestKeyId === undefined
      ? null
      : `${epicId}|${requestKeyId}|${focusedAt ?? ""}`;
  // Subscribed rather than read imperatively, because one gesture this has to
  // catch moves nothing else: re-selecting the already-focused tile leaves the
  // canvas byte-identical, so a consumer watching canvas state would never
  // re-render to notice it.
  const lastIntentSeq = useSyncExternalStore(
    subscribeExplicitNestedFocusIntents,
    useCallback(
      () => lastExplicitNestedFocusIntentSeq(epicId, tabId),
      [epicId, tabId],
    ),
  );
  // The other half of the same question, read the same way. Two numbers rather
  // than one object because a snapshot has to be referentially stable between
  // renders; stamped from one sequence so the higher of the two is simply what
  // happened last.
  const lastReturnSeq = useSyncExternalStore(
    subscribeExplicitNestedFocusIntents,
    useCallback(
      () => lastReturnedToNestedFocusRequestSeq(epicId, tabId),
      [epicId, tabId],
    ),
  );
  // Sampled the first time this key is RENDERED - before any effect, so before
  // the `snapshotLoaded` gate below: the task can still be loading when the
  // person acts, and a baseline taken once the snapshot had landed would read
  // their action as having happened before the request and never retire it.
  // React's documented "adjust state when a prop changes" shape, not an effect.
  const [focusRequestBaseline, setFocusRequestBaseline] =
    useState<FocusRequestBaseline | null>(null);
  if ((focusRequestBaseline?.key ?? null) !== focusRequestKey) {
    // A later click on the same artifact carries a fresh `focusedAt`, so it is
    // a different key and therefore a new request, owed its own wait.
    setFocusRequestBaseline(
      focusRequestKey === null
        ? null
        : {
            key: focusRequestKey,
            lastIntentSeq,
            lastReturnSeq,
            nestedTargetPresent: nestedRouteTarget !== null,
          },
    );
  }
  const {
    retired: focusRequestRetired,
    restored: focusRequestRestored,
    outranksNestedRoute: focusRequestOutrunsNestedRoute,
  } = readFocusRequestState(focusRequestBaseline, focusRequestKey, {
    lastIntentSeq,
    lastReturnSeq,
  });

  // The bare id or the public id's answer, less an optional request the
  // answered list does not hold. A public-id request is never optional.
  const requestedArtifactId = awaitedFocusArtifactId({
    epicId,
    focusArtifactId: routeRequestedArtifactId,
    focusedAt,
    requestRetired: focusRequestRetired,
    chatRecordsAnswered: chatRecordListAuthoritative,
    records,
  });
  const artifactRequestOpen =
    requestKeyId !== undefined &&
    (focusAgentPublicId !== undefined || requestedArtifactId !== undefined);

  // Dropped when this surface goes, so the per-tab stamps stay bounded by the
  // tabs actually mounted. Unconditional, and safe to run while this surface
  // still holds a baseline taken from the dropped stamp - see
  // `forgetExplicitNestedFocusIntents`.
  useEffect(() => {
    return () => forgetExplicitNestedFocusIntents(epicId, tabId);
  }, [epicId, tabId]);

  useEffect(() => {
    if (!snapshotLoaded) {
      return;
    }
    if (!nestedFocusEnabled) {
      return;
    }
    if (!hasRestoredCanvas) {
      return;
    }
    const deferralMs = getNestedRouteApplicationDeferralMs(
      epicId,
      tabId,
      nestedRouteTarget,
    );
    if (deferralMs !== null) {
      const timeout = window.setTimeout(() => {
        setNestedRouteRetryToken((token) => token + 1);
      }, deferralMs);
      return () => window.clearTimeout(timeout);
    }

    if (nestedRouteTarget === null) {
      if (
        shouldDeferToLegacyArtifactFocus({
          hasArtifactRequest: artifactRequestOpen,
          focusThreadId,
          activeSatisfiesRequest,
          requestRetired: focusRequestRetired,
        })
      ) {
        return;
      }
      const target = getCurrentNestedFocusTarget(canvas);
      if (target === null) {
        return;
      }
      replaceNestedFocusRoute(navigate, { epicId, tabId }, target);
      return;
    }

    const resolved = resolveNestedFocusTarget(canvas, nestedRouteTarget);
    if (resolved === null) {
      const fallback = getCurrentNestedFocusTarget(canvas);
      replaceNestedFocusRoute(navigate, { epicId, tabId }, fallback);
      return;
    }

    if (!isNestedRouteTargetApplied(resolved, currentNestedTarget)) {
      applyNestedRouteFocus(tabId, resolved);
      return;
    }
  }, [
    snapshotLoaded,
    nestedFocusEnabled,
    hasRestoredCanvas,
    nestedRouteTarget,
    artifactRequestOpen,
    focusThreadId,
    activeSatisfiesRequest,
    focusRequestRetired,
    canvas,
    navigate,
    epicId,
    tabId,
    currentNestedTarget,
    applyNestedRouteFocus,
    nestedRouteRetryToken,
  ]);

  // The nested-route target we last moved DOM focus to. This effect re-runs on
  // every canvas mutation - a title rename gives `useEpicCanvas` a new identity
  // while the applied target stays byte-for-byte the same - and the restore is
  // only meant to service genuine pane/tab navigation. Gating on an actual
  // target change keeps a bare rename from re-focusing the tile, which would
  // eject a user typing in the body or paint a stray selection ring after a
  // tab-strip rename.
  const lastRestoredNestedTargetRef = useRef<NestedFocusTarget | null>(null);
  useEffect(() => {
    if (!snapshotLoaded) return;
    if (!nestedFocusEnabled) return;
    if (!hasRestoredCanvas) return;
    if (nestedRouteTarget === null) return;
    if (resolvedNestedRouteTarget === null) {
      return;
    }
    if (!nestedRouteTargetApplied) {
      return;
    }
    if (
      areNestedFocusTargetsEqual(
        lastRestoredNestedTargetRef.current,
        resolvedNestedRouteTarget,
      )
    ) {
      return;
    }
    const targetToFocus = resolvedNestedRouteTarget;
    const frame = window.requestAnimationFrame(() => {
      lastRestoredNestedTargetRef.current = targetToFocus;
      focusNestedRouteTarget(
        targetToFocus,
        consumeNestedRoutePrimaryEditorFocus(epicId, tabId, targetToFocus),
      );
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [
    snapshotLoaded,
    nestedFocusEnabled,
    hasRestoredCanvas,
    nestedRouteTarget,
    resolvedNestedRouteTarget,
    nestedRouteTargetApplied,
    currentNestedTarget,
    epicId,
    tabId,
  ]);

  useEffect(() => {
    if (!snapshotLoaded) return;
    if (
      requestedArtifactId !== undefined &&
      !legacyFocusHonorableAfterArtifactActivation
    ) {
      return;
    }
    const target = requestedArtifactId ?? persistedFocus;
    if (target === null) return;
    handle.store.getState().setLastFocusedArtifactId(target);
  }, [
    snapshotLoaded,
    requestedArtifactId,
    focusedAt,
    persistedFocus,
    legacyFocusHonorableAfterArtifactActivation,
    handle,
    epicId,
    tabId,
    activeArtifactId,
    nestedRouteTarget,
  ]);

  useEffect(() => {
    if (!snapshotLoaded) return;
    if (focusThreadId === undefined) return;
    if (!legacyFocusHonorableAfterArtifactActivation) {
      return;
    }
    handle.store.getState().setLastFocusedThreadId(focusThreadId);
  }, [
    snapshotLoaded,
    focusThreadId,
    focusedAt,
    legacyFocusHonorableAfterArtifactActivation,
    handle,
    epicId,
    tabId,
    focusArtifactId,
    activeArtifactId,
    nestedRouteTarget,
  ]);

  // When the route handed us a `focusThreadId`, show its comments surface
  // and activate the matching thread *after* the auto-open
  // effect has set the artifact active. Gating on `activeArtifactId ===
  // focusArtifactId` avoids racing active-artifact fallback behavior, which
  // reverts the panel when the active artifact stops supporting comments.
  // Each (focusedAt, threadId) combination fires once via the de-dupe ref so
  // manual user interactions (closing the comments panel) aren't fought by
  // stale route state.
  const lastDeepLinkRef = useRef<string | null>(null);
  useEffect(() => {
    if (!snapshotLoaded) return;
    if (focusThreadId === undefined) return;
    if (focusArtifactId === undefined) return;
    if (!legacyFocusHonorableAfterArtifactActivation) return;
    if (activeArtifactId !== focusArtifactId) return;
    const key = `${epicId}|${focusedAt ?? ""}|${focusThreadId}`;
    if (lastDeepLinkRef.current === key) return;
    lastDeepLinkRef.current = key;
    const type = records.find((record) => record.id === focusArtifactId)?.type;
    if (type !== "html" && type !== "canvas") {
      useLeftPanelStore.getState().revealCommentsPanel(tabId);
      useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, "comments");
    }
    useCommentThreadsStore.getState().setActiveThread(epicId, focusThreadId);
    if (type === "html" || type === "canvas") {
      useCommentThreadsStore.getState().setFlashThread(epicId, focusThreadId);
      requestCommentThreadAnchorReveal(epicId, focusArtifactId, focusThreadId);
    }
  }, [
    snapshotLoaded,
    focusThreadId,
    focusArtifactId,
    focusedAt,
    activeArtifactId,
    legacyFocusHonorableAfterArtifactActivation,
    epicId,
    tabId,
    records,
  ]);

  const lastAutoOpenKey = useRef<string | null>(null);
  /** The most recent return this effect has already released a key for. */
  const honouredReturnSeq = useRef(0);
  const agentRequest = useMemo(
    () =>
      focusArtifactId === undefined && focusAgentPublicId !== undefined
        ? { epicId, tabId, publicId: focusAgentPublicId, focusedAt }
        : null,
    [epicId, tabId, focusArtifactId, focusAgentPublicId, focusedAt],
  );
  useEffect(() => {
    if (!snapshotLoaded || agentRequestHoldsLanding) return;
    if (
      shouldSuppressLegacyAutoOpen({
        agentRequestAsking,
        nestedFocusEnabled,
        nestedRouteTarget,
        focusArtifactId: requestedArtifactId,
        hasLandingCandidate,
        requestOutrunsNestedRoute: focusRequestOutrunsNestedRoute,
        landingAwaitsFirstRecords,
      })
    ) {
      return;
    }

    // Each public-id request spends its own key, even when two requests
    // resolve to the same artifact.
    const autoOpenRequestId =
      agentAnswer === null ? routeRequestedArtifactId : requestKeyId;
    const key = `${epicId}|${autoOpenRequestId ?? ""}|${focusedAt ?? ""}`;
    const hasExplicitFocus = requestedArtifactId !== undefined;
    // A retirement SPENT this key (below), which is what stops a late record
    // reviving a request the person left. Coming back to the request's own
    // entry is them asking for it again, so the spend is released - once per
    // return, tracked by the stamp itself, because `restored` stays true for as
    // long as that return is the latest signal and clearing on every run would
    // reopen the artifact endlessly.
    if (focusRequestRestored && lastReturnSeq > honouredReturnSeq.current) {
      honouredReturnSeq.current = lastReturnSeq;
      if (lastAutoOpenKey.current === key) lastAutoOpenKey.current = null;
      setAgentFocusRequestApplied(agentRequest, false);
    }
    const gate = gateLegacyAutoOpen({
      hasExplicitFocus,
      canvasHoldsTiles,
      keyAlreadySpent: lastAutoOpenKey.current === key,
      anyKeySpent: lastAutoOpenKey.current !== null,
    });
    if (gate === "skip") return;
    if (gate === "spend-key") {
      lastAutoOpenKey.current = key;
      return;
    }

    // Auto-open's recency input, read HERE rather than subscribed to. Every
    // value in it moves on each streamed token, and this decision fires once
    // per key - a subscription would re-render this hook at the token rate to
    // feed a branch that has already run. The projection it reads is the same
    // one `records` comes from, so the two are always in step: whatever agent
    // rows this device has, it has their activity clocks, and an epic whose
    // projection carries no agent rows yields an empty map - the resolver's
    // "no recency available" input.
    const state = handle.store.getState();
    const target = routeAutoOpenTarget({
      agentTarget,
      records,
      focusArtifactId: requestedArtifactId,
      persistedFocus,
      chats: landingChats(state, landingChatsAnswered, cloudLandingChat),
      session: {
        epicId,
        chats: state.chats,
        sessionHostId,
        servingWitnessPresent,
      },
    });
    // The person acted while this request was waiting, so it is theirs to lose
    // rather than ours to honour over whatever they moved to. Spend the key so
    // a later arrival of the same record cannot revive it.
    if (hasExplicitFocus && focusRequestRetired) {
      lastAutoOpenKey.current = key;
      return;
    }
    if (target === null) {
      // An explicit REQUEST that cannot resolve yet stays PENDING rather than
      // spending its key: the artifact's record simply has not projected into
      // this device's session yet - a cold cross-task landing, or a record
      // created on another device moments before the click - and it arrives on
      // this effect's own `records` dependency, so the next run resolves it.
      // Spending the key here would drop the request for good: every later run
      // returns at `lastAutoOpenKey.current === key`.
      //
      // Nothing is retried on a schedule: there is no timer and no poll, only
      // the re-evaluation this effect already did. A request naming a record
      // that never arrives therefore opens nothing, quietly. It also names a real artifact: the cross-epic branch
      // of `openResolvedArtifact` only navigates once
      // `epic.resolveArtifactByPath` has confirmed one.
      //
      // A LANDING still spends its key on a null resolve, with the
      // exceptions `nullResolveSpendsKey` names.
      if (
        nullResolveSpendsKey({
          hasExplicitFocus,
          landingAwaitsFirstRecords,
          landingChatsAnswered,
        })
      ) {
        lastAutoOpenKey.current = key;
      }
      return;
    }
    const intent = routeOpenIntent(target, tabId, agentAnswer);
    // Otherwise the request decides again as a new open, and the key stays
    // unspent so that answer opens.
    const decision = {
      epicId,
      answer: agentAnswer,
      intent,
      observeCreated: (answer: AgentFocusOpen, instanceId: string) =>
        observeOpenedAgentTile(
          handle,
          {
            identity: {
              taskId: epicId,
              chatId: answer.target.id,
              ownerUserId: answer.ownerUserId,
            },
            ownerHostId: answer.target.hostId,
            publicId: answer.publicId,
            title: answer.target.name,
          },
          instanceId,
        ),
      readListed: (answer: AgentFocusOpen): ListedAgentMatch => {
        const hostId = getEpicSessionHandleHostId(handle) ?? sessionHostId;
        return hostId === null
          ? "absent"
          : listedRouteAgent(handle.store.getState(), epicId, answer, hostId);
      },
    };
    const alreadyActive = routeTargetActive({
      target,
      agentTarget,
      activeArtifactId,
      activeSatisfiesRequest,
    });
    placeRouteAutoOpen({
      decision,
      tabId,
      alreadyActive,
      refusalNoticeId: agentFocusRefusalNoticeId(agentRequest),
      spend: (applied) => {
        lastAutoOpenKey.current = key;
        if (applied) setAgentFocusRequestApplied(agentRequest, true);
      },
      open: (authorizedIntent) =>
        // Route landing uses the same gesture mapping as a link click, but
        // it is the LANDING itself: the focus params it derives belong on the
        // entry the user already navigated to, so the commit REPLACES rather than
        // pushing a second entry they would have to press Back through twice.
        openTileReportingPlacement(
          authorizedIntent,
          (targetEpicId, targetTabId, prepare) => {
            const focusTarget = prepare();
            if (focusTarget === null) return null;
            if (
              !isCurrentEpicTabRoute(
                router.state.location.pathname,
                targetEpicId,
                targetTabId,
              )
            ) {
              return focusTarget;
            }
            // Armed for the same reason the navigation boundary arms it: the
            // replace below is async, so until it commits the route still names
            // the PREVIOUS target, and the nested-route sync effect would reapply
            // it and bounce focus straight off the artifact just opened. A waiting
            // request can outrank a target committed during its wait, which is what
            // makes a stale target reachable here.
            //
            // It matters most where the commit does not land at all:
            // `replaceNestedFocusRoute` tolerates a rejected or superseded
            // navigation by design, and without this the artifact would open and
            // then sit unfocused behind the tile the route still named.
            beginNestedFocusNavigation(targetEpicId, targetTabId, focusTarget);
            replaceNestedFocusRoute(
              navigate,
              { epicId: targetEpicId, tabId: targetTabId },
              focusTarget,
            );
            return focusTarget;
          },
          // NOT the person: this is the route serving its own focus request, and
          // the request is the thing a human claim would retire. The navigator
          // above takes no provenance at all - it writes the route directly
          // rather than through the boundary that marks - so this is the value
          // that stays correct if it is ever routed through the boundary.
          { ...MANUAL_TILE_OPEN, provenance: "automatic" },
        ),
    });
  }, [
    snapshotLoaded,
    records,
    handle,
    focusArtifactId,
    agentRequest,
    agentRequestAsking,
    agentRequestHoldsLanding,
    routeRequestedArtifactId,
    requestKeyId,
    requestedArtifactId,
    agentTarget,
    agentAnswer,
    heldAgentExpectation,
    activeSatisfiesRequest,
    focusedAt,
    persistedFocus,
    canvasHoldsTiles,
    navigate,
    router,
    activeArtifactId,
    epicId,
    tabId,
    nestedFocusEnabled,
    nestedRouteTarget,
    focusRequestRetired,
    focusRequestRestored,
    lastReturnSeq,
    focusRequestOutrunsNestedRoute,
    landingAwaitsFirstRecords,
    landingChatsAnswered,
    hasLandingCandidate,
    cloudLandingChat,
    sessionHostId,
    servingWitnessPresent,
  ]);

  const lastSyncedFocus = useRef<string | null>(persistedFocus);
  useEffect(() => {
    if (!snapshotLoaded) return;
    // `activeArtifactId` is `null` for non-artifact tabs (terminal,
    // workspace-file). Don't sync that `null` into `lastFocusedArtifactId`
    // - it would wipe the epic's last artifact focus, breaking the
    // fallback-restore path when the user returns to an artifact tab.
    if (activeArtifactId === null) return;
    if (activeArtifactId === lastSyncedFocus.current) return;
    lastSyncedFocus.current = activeArtifactId;
    handle.store.getState().setLastFocusedArtifactId(activeArtifactId);
  }, [snapshotLoaded, activeArtifactId, handle]);

  // Close any open tab whose underlying record was removed (sidebar delete,
  // server-side cascade, or remote delete by another collaborator). The
  // sidebar's optimistic Y.Doc delete unmounts the row before the mutation's
  // per-call `onSuccess` can fire (TanStack Query v5 drops observer-attached
  // callbacks on unmount), so the close has to be driven by record→canvas
  // sync rather than by mutation callbacks. `isTileRefRecordLive` is the same
  // predicate back/forward's preview-reopen path uses before restoring a
  // closed tile, so "is this tile's record gone" is answered in one place.
  // An UNANSWERED cloud list is not an empty one, and this decision cannot
  // tell the difference from `data` alone: while the list is in flight (or
  // after it FAILED on a transient transport error) every cloud row reads as
  // absent, which is exactly the never-adopted same-host chat the exemption
  // below exists for - and closing its tab is not undoable by the response
  // that would have saved it.
  //
  // The predicate is the query's own, not flags spelled out here, and it is
  // the sweep-authorizing one rather than plain settledness: a transiently
  // failed list is settled but has produced no evidence about any chat, so it
  // must not authorize closing tabs. `E_HOST_UNSUPPORTED` and a DISABLED
  // query DO authorize - nothing will ever answer through either, and record
  // policing on local records alone is the correct degraded behavior.
  //
  // An UNVERIFIED session does not. Its list is disabled because it may not
  // spend the account's cloud capability, not because there is nothing to
  // learn - the cloud rows are there and this session simply cannot look - so
  // the guard fails closed on the authorization arm and no CHAT tab is closed
  // on that ignorance.
  //
  // Only the chat verdict is withheld, though, not the sweep. Artifacts are
  // doc-shared; an absent artifact outside a body hold can be closed without
  // consulting the cloud list. This keeps local deletion working for an
  // unverified user. The sweep runs for an unauthorized session
  // with chat absence marked NON-authoritative: `isTileRefRecordLive` keeps
  // every record-less chat on that flag alone, and the cloud-known set is
  // empty by construction. An authorized session whose list has not answered
  // is a different ignorance and still stops the whole sweep, as before.
  const cloudChatsAuthorizeSweep = cloudChatListAuthorizesRecordSweep(
    cloudChats,
    cloudChatsCloudAuthorized,
  );
  const recordSweepRuns =
    cloudChatsAuthorizeSweep || !cloudChatsCloudAuthorized;
  const chatAbsenceAuthoritative =
    chatRecordListAuthoritative && cloudChatsAuthorizeSweep;
  useEffect(() => {
    if (!snapshotLoaded) return;
    if (!recordSweepRuns) return;
    const liveIds = new Set(records.map((record) => record.id));
    const hasLiveRecord = (id: string) => liveIds.has(id);
    // Only rows that prove a same-host tile's chat, the predicate
    // `usePublishedChatFallbackRef` gates on too: `chatId` is host-minted and
    // the list carries collaborators' rows, so an id-only set could keep a
    // deleted viewer-owned tab open on the strength of another host's chat
    // that shares its id. Tiles bound to another host returned above in
    // `isTileRefRecordLive`, so the projection host is the tile's host here.
    const cloudKnownIds = new Set(
      activeHostId === null
        ? []
        : (cloudChats.data?.chats ?? [])
            .filter((chat) => cloudRowKeepsChatTileLive(chat, activeHostId))
            .map((chat) => chat.identity.chatId),
    );
    // A tab opened by address is evidence too while its expectation is held,
    // as in `chat-tile.tsx`'s gate. Asked only for a same-host ref, so the
    // projection's host is the tab's.
    const isCloudKnown = (id: string) =>
      cloudKnownIds.has(id) ||
      (activeHostId !== null &&
        readChatOpenExpectation({
          epicId,
          chatId: id,
          hostId: activeHostId,
        }) !== null);
    const recordContext = {
      hasLiveRecord,
      isCloudKnown,
      recordListAuthorizesChatAbsence: chatAbsenceAuthoritative,
    };
    const keepsTile = (tile: EpicCanvasTileRef) =>
      (isMarkdownArtifactKind(tile.type) && heldRecordIds.has(tile.id)) ||
      isTileRefRecordLive(
        tile,
        pendingCreateArtifactIds,
        recordContext,
        activeHostId,
      );
    const pendingClosedInstances = new Set(
      Object.values(useEpicCanvasStore.getState().closedTilePayloadsByTabId)
        .flatMap((payloads) => Object.entries(payloads ?? {}))
        .flatMap(([instanceId, payload]) =>
          payload?.pendingCreate ? [instanceId] : [],
        ),
    );
    // Apply the same authoritative verdict to older closed instances too.
    // Once the task session is released, missing records are no longer proof
    // of deletion, so recovery must forget them while that proof is available.
    pruneRecoveryTiles(
      (tile, ownerEpicId) =>
        ownerEpicId === epicId &&
        !pendingClosedInstances.has(tile.instanceId) &&
        !keepsTile(tile),
    );
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tab = canvas.tilesByInstanceId[instanceId];
        if (tab === undefined) continue;
        if (keepsTile(tab)) continue;
        closeCanvasTab(tabId, pane.id, tab.instanceId);
      }
    }
  }, [
    snapshotLoaded,
    recordSweepRuns,
    chatAbsenceAuthoritative,
    canvas,
    records,
    heldRecordIds,
    cloudChats.data,
    pendingCreateArtifactIds,
    activeHostId,
    epicId,
    tabId,
    closeCanvasTab,
  ]);
}

/**
 * Marked as route bookkeeping: this replace records view state onto the route
 * its tab is already showing, so the navigation controller must never read a
 * late-landing one as the user navigating back to this epic.
 *
 * Deliberately NOT de-duplicated behind an "at most one in flight" guard.
 * Suppressing a replace while another is in flight leaves the URL naming the
 * EARLIER focus target, and this effect's own branch selection is driven by
 * that URL: once it carries a resolvable target, the route drives the canvas
 * (`applyNestedRouteFocus`) instead of the canvas driving the route, so a
 * suppressed update is not merely delayed - it is inverted, pulling tile
 * focus back to where it had already moved from. Letting every update through
 * keeps the LAST one authoritative, which is the whole contract here.
 */
function replaceNestedFocusRoute(
  navigate: NavigateFn,
  tab: { readonly epicId: string; readonly tabId: string },
  target: NestedFocusTarget | null,
): void {
  navigate(
    applyRouteBookkeeping({
      to: "/epics/$epicId/$tabId",
      params: { epicId: tab.epicId, tabId: tab.tabId },
      search: (prev) => ({
        ...prev,
        focusedAt: prev.focusedAt,
        focusArtifactId: prev.focusArtifactId,
        focusAgentPublicId: prev.focusAgentPublicId,
        focusThreadId: prev.focusThreadId,
        migrationSource: prev.migrationSource,
        ...buildNestedFocusSearchPatch(target),
      }),
      replace: true,
    }),
    // Bookkeeping is best-effort by nature: a rejected commit (a blocked or
    // superseded navigation) leaves the URL without this focus target, and the
    // next canvas change re-derives it. Swallow it rather than surfacing an
    // unhandled rejection for something no caller is awaiting.
  ).catch(() => undefined);
}

/**
 * Whether the canvas has no layout, or still exactly the empty opener pane
 * this session seeded in place of one: a task opened for the first time on
 * this machine, whose chat records come later from the polled record list.
 * Only that landing is unanswered. The seed is recorded by the store rather
 * than inferred from an empty canvas, because a pane the person emptied and a
 * restored empty pane look the same from here and must stay empty.
 *
 * One way: once the seeded pane has held a tile or left the layout the record
 * is retired, so a pane that is empty later is the person's, whatever id it
 * carries.
 */
function useCanvasAwaitsLanding(
  tabId: string,
  root: TileLayoutNode | null,
  canvasHoldsTiles: boolean,
): boolean {
  const seededOpenerPaneId = useEpicCanvasStore(
    (s) => s.seededOpenerPaneIdByTabId[tabId],
  );
  const retireSeededOpenerPane = useEpicCanvasStore(
    (s) => s.retireSeededOpenerPane,
  );
  const awaitsLanding =
    root === null ||
    (seededOpenerPaneId !== undefined &&
      root.kind === "pane" &&
      root.id === seededOpenerPaneId &&
      !canvasHoldsTiles);
  useEffect(() => {
    if (seededOpenerPaneId === undefined) return;
    if (awaitsLanding) return;
    retireSeededOpenerPane(tabId);
  }, [seededOpenerPaneId, awaitsLanding, retireSeededOpenerPane, tabId]);
  return awaitsLanding;
}

/**
 * What this run of the legacy auto-open effect may do, before anything is
 * resolved: give up, spend the key without resolving, or go on and resolve.
 *
 * Extracted from the effect because it is the one part of that decision which
 * is pure bookkeeping over the key - a LANDING fires once per epic and an
 * explicit REQUEST once per key - and reading it as four flags here keeps the
 * effect itself about what to open.
 */
type LegacyAutoOpenGate = "skip" | "spend-key" | "resolve";

function gateLegacyAutoOpen(args: {
  readonly hasExplicitFocus: boolean;
  readonly canvasHoldsTiles: boolean;
  readonly keyAlreadySpent: boolean;
  readonly anyKeySpent: boolean;
}): LegacyAutoOpenGate {
  const { hasExplicitFocus, canvasHoldsTiles, keyAlreadySpent, anyKeySpent } =
    args;
  if (hasExplicitFocus) {
    return keyAlreadySpent ? "skip" : "resolve";
  }
  // A canvas with tiles already shows what the person left open, so a landing
  // records its key and chooses nothing. Empty seeded panes are still openers.
  if (canvasHoldsTiles) return "spend-key";
  return anyKeySpent ? "skip" : "resolve";
}

/**
 * The artifact the route still asks for. An optional request whose record the
 * answered chat list does not hold is over, and the tab lands as it would have
 * without it. One the person has retired stays a request, so it spends its key.
 */
function awaitedFocusArtifactId(args: {
  readonly epicId: string;
  readonly focusArtifactId: string | undefined;
  readonly focusedAt: number | undefined;
  readonly requestRetired: boolean;
  readonly chatRecordsAnswered: boolean;
  readonly records: ReadonlyArray<{ readonly id: string }>;
}): string | undefined {
  const { focusArtifactId } = args;
  if (focusArtifactId === undefined) return undefined;
  const over =
    args.chatRecordsAnswered &&
    !args.requestRetired &&
    isOptionalFocusRequest({
      epicId: args.epicId,
      artifactId: focusArtifactId,
      focusedAt: args.focusedAt,
    }) &&
    !args.records.some((record) => record.id === focusArtifactId);
  return over ? undefined : focusArtifactId;
}

/**
 * Whether every chat a landing may choose has been heard of: this device's
 * chat records, and the chats only the cloud lists, a collaborator's above
 * all. The cloud list is waited for only when the records hold no chat: the
 * viewer's own chat wins whatever that list says.
 */
function areLandingChatsAnswered(args: {
  readonly chatRecordListAuthoritative: boolean;
  readonly records: ReadonlyArray<{ readonly type: string }>;
  readonly cloudChats: {
    readonly isEnabled: boolean;
    readonly isSuccess: boolean;
    readonly isError: boolean;
  };
  readonly poolLandingAnswered: boolean | undefined;
}): boolean {
  const {
    chatRecordListAuthoritative,
    records,
    cloudChats,
    poolLandingAnswered,
  } = args;
  if (!chatRecordListAuthoritative) return false;
  if (poolLandingAnswered !== undefined) return poolLandingAnswered;
  if (records.some((record) => record.type === "chat")) return true;
  return !cloudChats.isEnabled || cloudChats.isSuccess || cloudChats.isError;
}

/** The resolver's chats input: `null` until the landing's chats are complete. */
function landingChats(
  state: Pick<OpenEpicState, "chats">,
  landingChatsAnswered: boolean,
  cloudChat: CloudChatSummary | null,
): AutoOpenLandingChats<CloudChatSummary> | null {
  if (!landingChatsAnswered) return null;
  return { recencyByNodeId: epicNodeRecency(state), cloudChat };
}

/** Bind a live chat to its owner, and read a published copy on the session host. */
function landingTileRef(
  landing: AutoOpenLanding<CloudChatSummary>,
  session: {
    readonly epicId: string;
    readonly chats: OpenEpicState["chats"];
    readonly sessionHostId: string | null;
    readonly servingWitnessPresent: boolean;
  },
): EpicCanvasTileRef {
  if (landing.kind === "record") {
    const { record } = landing;
    const poolChatOwnerUserId =
      session.sessionHostId === POOL_HOST_ID && record.type === "chat"
        ? (session.chats.byId[record.id]?.userId ?? null)
        : null;
    if (poolChatOwnerUserId !== null) {
      return makeChatOpenTileRef({
        taskId: session.epicId,
        chatId: record.id,
        ownerHostId: record.hostId,
        ownerUserId: poolChatOwnerUserId,
        ownerIsUnreachable:
          record.hostId === POOL_HOST_ID ||
          !cloudChatOpensLive(
            readHostDirectoryEntry(record.hostId),
            session.servingWitnessPresent,
          ),
        ownerRefusesStore: false,
        name: record.name,
        sessionHostId: POOL_HOST_ID,
      });
    }
    const projected = Object.hasOwn(session.chats.byId, record.id)
      ? session.chats.byId[record.id]
      : null;
    const sandboxOwner =
      record.type === "chat" &&
      projected !== null &&
      projected.hostId === record.hostId
        ? teamSandboxOwnerIdentity(record.hostId, projected.userId)
        : undefined;
    return {
      ...record,
      instanceId: uuidv4(),
      ...(sandboxOwner === undefined ? {} : { ownerUserId: sandboxOwner }),
    };
  }
  const { chat } = landing;
  return makeCloudChatOpenTileRef({
    chat,
    name: displayTitle(chat.title ?? "", "agent"),
    // Read as the landing opens: the owner can come or go while the lists
    // are still answering.
    opensLive:
      chat.ownerHostId !== POOL_HOST_ID &&
      cloudChatOpensLive(
        readHostDirectoryEntry(chat.ownerHostId),
        session.servingWitnessPresent,
      ),
    sessionHostId: session.sessionHostId ?? UNKNOWN_HOST_PLACEHOLDER,
  });
}

/**
 * Whether a resolve that found nothing ends the wait for this key.
 *
 * A request never does: its record has not projected yet. A landing does,
 * because it runs once per epic - except while the chats it chooses among are
 * unanswered, and on a canvas with no layout of its own, which is still waiting
 * for a record it may choose. A first batch holding only kinds a landing never
 * picks (html, canvas, file) must not close the door on the chat records that
 * follow it.
 */
function nullResolveSpendsKey(args: {
  readonly hasExplicitFocus: boolean;
  readonly landingAwaitsFirstRecords: boolean;
  readonly landingChatsAnswered: boolean;
}): boolean {
  return (
    !args.hasExplicitFocus &&
    !args.landingAwaitsFirstRecords &&
    args.landingChatsAnswered
  );
}

interface FocusRequestBaseline {
  readonly key: string;
  readonly lastIntentSeq: number;
  /** The return stamp when this request arrived. See {@link FocusRequestState.restored}. */
  readonly lastReturnSeq: number;
  /**
   * Whether the route ALREADY named a nested target when this request arrived.
   * See {@link readFocusRequestState}.
   */
  readonly nestedTargetPresent: boolean;
}

interface FocusRequestState {
  /**
   * The person acted after this request arrived, so it is theirs to lose rather
   * than ours to honour over whatever they moved to.
   *
   * Strictly NEWER, never merely different: the baseline outlives the stamp it
   * was taken from, because the sampling surface drops that stamp on every root
   * `StrictMode` replay while React retains the baseline. `>` reads a dropped
   * stamp as what it is - no intent newer than the baseline - where `!==` read
   * it as the person acting and retired a request nobody had touched.
   */
  readonly retired: boolean;
  /**
   * The person navigated BACK to this request's own entry after something had
   * retired it, so it is owed its wait again.
   *
   * Needed because retirement is otherwise permanent for the life of the key,
   * in two reinforcing ways: the baseline it is measured against is never
   * recut, and {@link lastAutoOpenKey} is SPENT on retirement so a late record
   * cannot revive it. Together those mean a person who asks for an artifact,
   * has tiles open automatically over it, and presses Back twice to get back to
   * it would find their own first Back had cancelled it for good.
   *
   * Ordered against {@link retired} rather than replacing it: both stamps come
   * from one sequence, so leaving and returning any number of times resolves to
   * whichever happened last.
   */
  readonly restored: boolean;
  /**
   * Whether this still-waiting request outranks the nested target in the route.
   *
   * A committed nested target normally governs focus outright, and it has to:
   * the route can carry a `focusArtifactId` long after that request was
   * answered, so honouring the artifact again would re-open it on every Back to
   * such a URL.
   *
   * But a target committed WHILE a request was waiting is a different thing
   * from one the request arrived to find. The waiting case is reachable without
   * the person doing anything - a host push surfacing an agent's or a page's
   * browser tab commits a target, and that commit preserves the pending
   * `focusArtifactId` in the URL exactly as it should - and precedence alone
   * then defeated the request: the artifact the person clicked never opened,
   * with nothing in the URL to show why.
   *
   * So only a request that arrived to a route naming NO target outranks one
   * committed later. Back and a cold load are untouched, because in both the
   * target is already there when the key is first seen.
   *
   * {@link retired} still wins over this, which is what keeps a PERSON's nested
   * navigation authoritative: their gesture stamps the tab, the request is
   * retired, and the target they chose governs. Only a commit nobody asked for
   * leaves a request alive to outrank it.
   */
  readonly outranksNestedRoute: boolean;
}

/**
 * Read a pending request's standing from its baseline. A baseline for a
 * different key is a baseline for a different request, and answers neither
 * question.
 */
function readFocusRequestState(
  baseline: FocusRequestBaseline | null,
  key: string | null,
  signals: { readonly lastIntentSeq: number; readonly lastReturnSeq: number },
): FocusRequestState {
  if (baseline === null || baseline.key !== key) {
    return { retired: false, restored: false, outranksNestedRoute: false };
  }
  const { lastIntentSeq, lastReturnSeq } = signals;
  // Newer than the baseline AND newer than the other signal: the first asks
  // whether it happened during this request's wait, the second which of the two
  // happened last.
  const retired =
    lastIntentSeq > baseline.lastIntentSeq && lastIntentSeq > lastReturnSeq;
  const restored =
    lastReturnSeq > baseline.lastReturnSeq && lastReturnSeq > lastIntentSeq;
  return {
    retired,
    restored,
    outranksNestedRoute: !baseline.nestedTargetPresent && !retired,
  };
}

/**
 * Whether the legacy auto-open effect should no-op: a committed nested route
 * target already governs focus, or there is nothing to auto-open yet.
 */
function shouldSuppressLegacyAutoOpen(args: {
  /**
   * A request by public id whose question is out (`RouteFocusRequest.asking`).
   * Suppressing spends no key: the answer arrives on the effect's own
   * dependencies.
   */
  readonly agentRequestAsking: boolean;
  readonly nestedFocusEnabled: boolean;
  readonly nestedRouteTarget: NestedFocusTarget | null;
  readonly focusArtifactId: string | undefined;
  /** A record, or a chat only the cloud lists, that something could open. */
  readonly hasLandingCandidate: boolean;
  /**
   * Whether a request that is still waiting outranks the committed nested
   * target, because the route named no target when the request arrived. See
   * `focusRequestOutrunsNestedRoute` - without this, a nested target committed
   * during the wait by something nobody asked for defeated the request on
   * precedence alone.
   */
  readonly requestOutrunsNestedRoute: boolean;
  /**
   * Whether the canvas has no layout, or still the empty opener pane this
   * session seeded. The nested-route effect writes that pane into the URL, so
   * the route names a target nobody chose, or it names a pane of a layout that
   * is gone; neither stands the landing down. Every other empty pane in a
   * route is one the person left empty, and governs as before, as does any
   * target once an explicit request is present.
   */
  readonly landingAwaitsFirstRecords: boolean;
}): boolean {
  const {
    agentRequestAsking,
    nestedFocusEnabled,
    nestedRouteTarget,
    focusArtifactId,
    hasLandingCandidate,
    requestOutrunsNestedRoute,
    landingAwaitsFirstRecords,
  } = args;
  if (agentRequestAsking) return true;
  const unansweredLanding =
    focusArtifactId === undefined && landingAwaitsFirstRecords;
  if (
    nestedFocusEnabled &&
    nestedRouteTarget !== null &&
    !requestOutrunsNestedRoute &&
    !unansweredLanding
  ) {
    return true;
  }
  if (!hasLandingCandidate && focusArtifactId === undefined) {
    return true;
  }
  return false;
}

/**
 * What the auto-open effect opens: the address a public-id request was
 * answered with, which need not be in this task's list (another member's
 * chat) and so is not looked up there; else the tile the bare id or the
 * landing resolves to.
 */
function routeAutoOpenTarget(args: {
  readonly agentTarget: AgentFocusTarget | null;
  readonly records: ReadonlyArray<AutoOpenRecord>;
  readonly focusArtifactId: string | undefined;
  readonly persistedFocus: string | null;
  readonly chats: AutoOpenLandingChats<CloudChatSummary> | null;
  readonly session: {
    readonly epicId: string;
    readonly chats: OpenEpicState["chats"];
    readonly sessionHostId: string | null;
    readonly servingWitnessPresent: boolean;
  };
}): EpicCanvasTileRef | null {
  if (args.agentTarget !== null) {
    return { ...args.agentTarget, instanceId: uuidv4() };
  }
  const landing = resolveAutoOpenTarget(
    args.records,
    args.focusArtifactId ?? null,
    args.persistedFocus,
    args.chats,
  );
  return landing === null ? null : landingTileRef(landing, args.session);
}

/** The route's open, carrying the owner an agent answer verified. */
function routeOpenIntent(
  target: EpicCanvasTileRef,
  tabId: string,
  answer: AgentFocusOpen | null,
): TileOpenIntent {
  const intent = tileIntent(target, { tabId }, "single", "deep_link");
  return answer === null
    ? intent
    : { ...intent, addressOwnerUserId: answer.ownerUserId };
}

function checkRouteFocusReuse(
  address: ChatOpenAddress,
  answer: AgentFocusOpen,
  intent: TileOpenIntent,
  readListed: RoutePlacementDecision["readListed"],
): ChatOpenExpectationInstall | "retry" {
  const held = readChatOpenExpectation(address);
  if (
    readListed(answer) !== "same" ||
    (held?.token ?? null) !== (answer.heldToken ?? null) ||
    !openAgreesWithHeldExpectation(held?.expected ?? null, {
      ownerUserId: answer.ownerUserId,
      publicId: answer.publicId,
    })
  )
    return CHAT_OPEN_EXPECTATION_REFUSED;
  if (answer.joinConnection) return CHAT_OPEN_EXPECTATION_UNCHANGED;
  return answer.existingInstanceId !== undefined &&
    openTileExistingInstanceId(intent) === answer.existingInstanceId
    ? CHAT_OPEN_EXPECTATION_UNCHANGED
    : "retry";
}

/**
 * Whether the route may open `intent` under the answer it holds, read where it
 * opens. An answer decided as reusing a tile open in this tab files no
 * expectation, so it needs agreement from the live list as well as the
 * placement and any expectation held at the address. An
 * answer with an expectation opens only while that expectation is held at the
 * address, installed here when a tile closing since the answer dropped it.
 */
function installAnswerExpectation(
  args: RoutePlacementDecision,
): ChatOpenExpectationInstall | "retry" {
  const { epicId, answer, intent, readListed } = args;
  if (answer === null) return CHAT_OPEN_EXPECTATION_UNCHANGED;
  if (!canSpendAgentFocusAnswer(answer.viewerUserId)) {
    return CHAT_OPEN_EXPECTATION_REFUSED;
  }
  const address = {
    epicId,
    chatId: answer.target.id,
    hostId: answer.target.hostId,
  };
  if (answer.joinConnection)
    return checkRouteFocusReuse(address, answer, intent, readListed);
  if (
    hasUnprovenChatOccupant(
      useEpicCanvasStore.getState(),
      address,
      answer.ownerUserId,
    )
  ) {
    return CHAT_OPEN_EXPECTATION_REFUSED;
  }
  if (answer.expected === null) {
    return checkRouteFocusReuse(address, answer, intent, readListed);
  }
  if (readListed(answer) === "collides") return CHAT_OPEN_EXPECTATION_REFUSED;
  return (
    deferOccupiedChatOpenExpectation(
      address,
      answer.expected,
      answer.askedText,
    ) ?? installChatOpenExpectation(address, answer.expected, answer.askedText)
  );
}

function listedRouteAgent(
  state: OpenEpicState,
  epicId: string,
  answer: AgentFocusOpen,
  sessionHostId: string,
) {
  return listedAgentMatch(
    state,
    {
      identity: {
        taskId: epicId,
        chatId: answer.target.id,
        ownerUserId: answer.ownerUserId,
      },
      ownerHostId: answer.target.hostId,
      publicId: answer.publicId,
    },
    sessionHostId,
  );
}

interface RoutePlacementDecision {
  readonly epicId: string;
  readonly answer: AgentFocusOpen | null;
  readonly intent: TileOpenIntent;
  readonly readListed: (answer: AgentFocusOpen) => ListedAgentMatch;
  readonly observeCreated: (answer: AgentFocusOpen, instanceId: string) => void;
}

function routePlacementRefusal({
  epicId,
  answer,
}: RoutePlacementDecision): string | undefined {
  return answer === null
    ? undefined
    : conflictingChatOpenNotice(
        useEpicCanvasStore.getState(),
        { epicId, chatId: answer.target.id, hostId: answer.target.hostId },
        { ownerUserId: answer.ownerUserId, publicId: answer.publicId },
      );
}

function placeRouteAutoOpen(args: {
  readonly decision: RoutePlacementDecision;
  readonly tabId: string;
  readonly alreadyActive: boolean;
  readonly refusalNoticeId: string | undefined;
  readonly spend: (applied: boolean) => void;
  readonly open: (intent: TileOpenIntent) => PlacedFocusTarget;
}): void {
  const { decision, tabId, alreadyActive, refusalNoticeId, spend, open } = args;
  if (decision.answer !== null && opensPendingMove(decision.intent)) {
    spend(false);
    return;
  }
  const install = installAnswerExpectation(decision);
  if (install === "retry") return;
  if (install.kind === "refused") {
    const notice = routePlacementRefusal(decision);
    if (notice !== undefined) toast.error(notice, { id: refusalNoticeId });
    return;
  }
  const intent = withRoutePlacementAuthority({ ...decision, install });
  if (alreadyActive) {
    const keepFocus = mayKeepRouteFocus(intent, tabId);
    if (keepFocus) spend(decision.answer !== null);
    discardUnplacedChatOpenExpectation(install, TILE_NOT_PLACED);

    return;
  }
  if (decision.answer === null) spend(false);
  const { placement } = placeChatOpenTile(install, () => open(intent));
  if (placement.kind !== "authority-refused") {
    spend(
      decision.answer !== null &&
        (placement.kind === "created" || placement.kind === "focused-existing"),
    );
  }
  if (decision.answer?.joinConnection === true && placement.kind === "created")
    decision.observeCreated(decision.answer, placement.instanceId);
  discardUnplacedChatOpenExpectation(install, placement);
}

function mayKeepRouteFocus(intent: TileOpenIntent, tabId: string): boolean {
  const authority = intent.addressAuthority;
  if (authority === undefined) return true;
  const existing = openTileExistingInstanceId(intent);
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[tabId];
  return (
    existing !== null &&
    canvas !== undefined &&
    getCurrentNestedFocusTarget(canvas)?.tileInstanceId === existing &&
    authority.isCurrent() &&
    authority.allows(state, tabId, {
      kind: "focused-existing",
      instanceId: existing,
    })
  );
}

function withRoutePlacementAuthority(
  args: RoutePlacementDecision & {
    readonly install: ChatOpenExpectationInstall;
  },
): TileOpenIntent {
  const { epicId, answer, intent, install, readListed } = args;
  if (answer === null) return intent;
  const existing =
    answer.existingInstanceId ?? openTileExistingInstanceId(intent);
  return {
    ...intent,
    addressAuthority: chatPlacementAuthority({
      address: {
        epicId,
        chatId: answer.target.id,
        hostId: answer.target.hostId,
      },
      ...chatOpenPlacementBinding(install, answer.heldToken ?? null),
      ownerUserId: answer.ownerUserId,
      focusOnly: answer.expected === null && !answer.joinConnection,
      ...(answer.joinConnection === true
        ? { joinConnection: true as const }
        : {}),
      checkDestination: (state, tabId, placement) => {
        if (!canSpendAgentFocusAnswer(answer.viewerUserId)) return false;
        if (!("tabId" in intent.target) || intent.target.tabId !== tabId)
          return false;
        const listed = readListed(answer);
        if (answer.joinConnection)
          return placement.kind === "created" && listed === "same";
        if (placement.kind === "created") return listed !== "collides";
        const canvas = state.canvasByTabId[tabId];
        return (
          listed === "same" &&
          canvas !== undefined &&
          placement.instanceId === existing &&
          openTileHit(intent, canvas)?.instanceId === existing
        );
      },
    }),
  };
}

/** The address an answer's expectation is held at; none for a reuse answer. */
function answerExpectationAddress(
  epicId: string,
  answer: AgentFocusOpen | null,
): ChatOpenAddress | null {
  if (answer === null || answer.expected === null) return null;
  return { epicId, chatId: answer.target.id, hostId: answer.target.hostId };
}

/**
 * Whether the active tab already shows the target: by id for a bare id or a
 * landing, at its address for a public-id request.
 */
function routeTargetActive(args: {
  readonly target: EpicCanvasTileRef;
  readonly agentTarget: AgentFocusTarget | null;
  readonly activeArtifactId: string | null;
  readonly activeSatisfiesRequest: boolean;
}): boolean {
  return args.agentTarget === null
    ? args.activeArtifactId === args.target.id
    : args.activeSatisfiesRequest;
}

/**
 * Whether the route-sync effect should defer canonicalizing the current
 * canvas focus into the route because a legacy (`focusArtifactId` /
 * `focusThreadId`) deep link is still pending activation.
 */
function shouldDeferToLegacyArtifactFocus(args: {
  /** An artifact request is on the route: a bare id, or an agent's public id. */
  readonly hasArtifactRequest: boolean;
  readonly focusThreadId: string | undefined;
  /** The active tab is the requested one, at its address for a public id. */
  readonly activeSatisfiesRequest: boolean;
  /**
   * Whether the person retired the artifact request by acting themselves. A
   * retired request will never activate its artifact, so deferring to it would
   * never end: the URL keeps naming an id that the active tab is now
   * deliberately not, and the route would never record where focus actually
   * went.
   */
  readonly requestRetired: boolean;
}): boolean {
  const {
    hasArtifactRequest,
    focusThreadId,
    activeSatisfiesRequest,
    requestRetired,
  } = args;
  if (!hasArtifactRequest && focusThreadId === undefined) {
    return false;
  }
  if (!hasArtifactRequest) {
    return true;
  }
  if (requestRetired) {
    return false;
  }
  return !activeSatisfiesRequest;
}

function isNestedRouteTargetApplied(
  routeTarget: NestedFocusTarget | null,
  currentTarget: NestedFocusTarget | null,
): boolean {
  if (routeTarget === null) return false;
  if (currentTarget === null) return false;
  if (routeTarget.tileInstanceId === undefined) {
    return currentTarget.paneId === routeTarget.paneId;
  }
  return areNestedFocusTargetsEqual(currentTarget, routeTarget);
}

function focusNestedRouteTarget(
  target: NestedFocusTarget,
  focusPrimaryEditor: boolean,
): void {
  const element =
    target.tileInstanceId === undefined
      ? findActivePaneElement(target.paneId)
      : findSelectedTileElement(target.tileInstanceId);
  if (element === null) {
    return;
  }
  if (!focusPrimaryEditor && shouldYieldPaneActivationRouteFocus(element)) {
    return;
  }
  if (focusPrimaryEditor) {
    const editor =
      element.querySelector<HTMLElement>(PRIMARY_CHAT_COMPOSER_SELECTOR) ??
      element.querySelector<HTMLElement>(ARTIFACT_EDITOR_SELECTOR);
    if (editor !== null) {
      editor.focus({ preventScroll: true });
      return;
    }
  }
  // The pane / tab container is an ancestor of the tile's editing surface, and
  // this effect re-runs on every canvas mutation (a title rename, for one). If
  // focus already lives inside the target, moving it up to the container would
  // blur that deeper element - ejecting a user mid-type from the artifact body.
  // Only pull focus up when it is currently elsewhere, i.e. a genuine
  // pane/tab switch that this restore is meant to service.
  if (element.contains(document.activeElement)) {
    return;
  }
  element.focus({ preventScroll: true });
}

function findActivePaneElement(paneId: string): HTMLElement | null {
  const elements = document.querySelectorAll<HTMLElement>(
    "[data-group-id][data-active='true']",
  );
  return (
    [...elements].find(
      (element) => element.getAttribute("data-group-id") === paneId,
    ) ?? null
  );
}

/**
 * A hosted chat's body no longer sits inside a `[data-tab-instance-id]`
 * pane-tab layer - `TabGroupView` still keeps that selected wrapper mounted
 * around `TileSurfaceSlot`'s bare geometry anchor (it carries layout, tab
 * strip, and DnD target duties independent of hosting), so it is always
 * found by the physical query and would shadow the hosted fallback if tried
 * second. The hosted record, when one
 * exists for this exact `tileInstanceId`, is therefore checked FIRST: its
 * presence unambiguously means the real body lives there, never in the
 * physical wrapper. With the stable-tile-surface-host switch off (or for a
 * non-hosted tile kind) no hosted record ever exists, so this falls straight
 * through to the same physical lookup as before - byte-equivalent.
 */
function findSelectedTileElement(tileInstanceId: string): HTMLElement | null {
  const hosted = findHostedTileElement(document, tileInstanceId);
  if (hosted !== null) return hosted;
  const elements = document.querySelectorAll<HTMLElement>(
    "[data-tab-instance-id][data-selected='true']",
  );
  return (
    [...elements].find(
      (element) =>
        element.getAttribute("data-tab-instance-id") === tileInstanceId,
    ) ?? null
  );
}
