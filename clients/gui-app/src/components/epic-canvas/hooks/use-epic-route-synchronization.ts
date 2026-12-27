import { knownChatTabOwner } from "@/lib/chats/known-chat-tile-owner";
import { useLandingDecision } from "../first-landing-state";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { openTileHit } from "@/lib/canvas/tile-open/resolve-tile-open";
import {
  publishedChatOwner,
  type PublishedChatRecords,
} from "@/lib/chats/published-chat-owner";
import { pruneRecoveryTiles } from "@/lib/tab-recovery/history";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
import { readOptionalFocusRequest } from "@/lib/optional-focus-requests";
import { retireStaleTerminalTiles } from "@/lib/canvas/tile-open/retire-stale-terminal-tiles";
import {
  observeOpenedAgentTile,
  pendingAgentTileIn,
} from "@/components/chat/focus-loading-agent-tile";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  useChatLookupRevision,
  useRequestedChat,
  type RequestedChat,
} from "@/hooks/chats/use-chat-lookups";
import {
  continuedChatTitle,
  isListedAsAnothers,
  publicationOf,
  useContinuedChat,
  type ContinuedChat,
} from "@/hooks/chats/use-continued-chat";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import { queryClient } from "@/lib/query-client";
import { publishedUnderAnotherId } from "@/lib/chats/chat-publication-answers";
import { chatFactClosesTab, chatGoneFact } from "@/lib/chats/ensure-chats-held";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import {
  useActiveEpicArtifactId,
  useActiveEpicArtifactRef,
  useEpicCanvas,
  useEpicCanvasStore,
  type PlacedFocusTarget,
} from "@/stores/epics/canvas/store";
import { setLandingHeld } from "@/stores/epics/canvas/held-landing-store";
import { agentOpenTaskServed } from "@/components/chat/agent-artifact-record-hold";
import {
  agentFocusRefusalNoticeId,
  canSpendAgentFocusAnswer,
  latchedAgentFocusMatch,
  markAgentFocusRequestApplied,
  returnToAgentFocusRequest,
  useRouteFocusRequest,
  type AgentFocusOpen,
  type AgentFocusTarget,
} from "@/components/epic-canvas/hooks/use-agent-focus-request";
import { isTileRefRecordLive } from "@/stores/epics/canvas/canvas-selectors";
import {
  isPublishedChatTileRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
  type TileLayoutNode,
} from "@/stores/epics/canvas/types";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPins } from "@/stores/epics/artifact-index/use-artifact-pins";
import type { ArtifactPinView } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { chatPowers } from "@/lib/bots-in-tasks/chat-powers";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { useHeldArtifactRecordIds } from "@/components/epic-canvas/hooks/use-held-artifact-record-ids";
import {
  isEpicArtifactKind,
  isMarkdownArtifactKind,
} from "@/lib/artifacts/node-display";
import {
  MANUAL_TILE_OPEN,
  openTileExistingInstanceId,
  opensPendingMove,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  cloudChatListAuthorizesRecordSweep,
  isCloudChatListSettled,
  useCloudChatHasCloudAuthorization,
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useNegotiatedStreamMethodVersion } from "@/hooks/host/use-host-supports-method";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";
import {
  forgetNotifiedRemovedArtifacts,
  supportsRemovedArtifactAttribution,
  sweepRemovedCanvasTabs,
  takeRestoredOwnDeletions,
} from "@/components/epic-canvas/hooks/removed-artifact-tab-notice";
import { noteRecordsOfFinishedMoves } from "@/lib/chats/chat-live-move-state";
import {
  projectedTitleOfTab,
  readCachedCloudChatsForTask,
  replaceMovedChatTabsInEpic,
  resolveMovedChatOwnerHostId,
  unseenTransferDeltaRefetchKey,
} from "@/lib/chats/chat-tab-ownership";
import { useAuthStore } from "@/stores/auth/auth-store";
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
import {
  TILE_NOT_PLACED,
  type TilePlacement,
} from "@/stores/epics/canvas/actions";
import { toast } from "sonner";
import {
  listedAgentMatchIn,
  listedRefusesNewOpen,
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
  landingCloudChatKey,
} from "@/lib/chats/unified-chat-list";
import {
  cloudChatOpensLive,
  makeChatOpenTileRef,
  makeCloudChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { displayTitle } from "@/lib/display-title";
import { useHostBinding } from "@/lib/host";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { readChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { poolChatOpenerRef } from "@/lib/commands/sources/open/chats-subpage";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { projectionHasArtifactRecords } from "@/lib/registries/artifact-index-seam";
import {
  collectPanes,
  seededOpenerPaneId,
} from "@/stores/epics/canvas/tile-tree";
import {
  epicNodeRecency,
  useEpicArtifactRecords,
  useEpicChatRecordListAuthoritative,
  useEpicChatRecordListFailed,
  useEpicLastFocusedArtifactId,
  useEpicShown,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import {
  resolveAutoOpenTarget,
  resolveIndexAutoOpenTarget,
  type AutoOpenAwaitingIndex,
  type AutoOpenFirstOpenable,
  type AutoOpenIndexLanding,
  type AutoOpenLanding,
  type AutoOpenLandingChats,
  type AutoOpenRecord,
  type AutoOpenRequest,
  type AutoOpenTarget,
} from "@/lib/epic-auto-open";
import {
  hasChatLinkRequest,
  takeChatLinkRequest,
} from "@/lib/chat-link-requests";
import { chatLinkMissingToast } from "@/lib/toast/channels";
import {
  useLandingFirstOpenable,
  useLandingIndexArtifacts,
} from "@/components/epic-canvas/hooks/use-landing-index-artifacts";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { usesModalTaskPanel } from "@/stores/tabs/tab-split-mode";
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
  nestedFocusRequestIdentity,
  subscribeExplicitNestedFocusIntents,
} from "@/lib/nested-focus-navigation-intent";
import { shouldYieldPaneActivationRouteFocus } from "@/components/epic-canvas/pane-activation";
import { findHostedTileElement } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import {
  chatTileIntent,
  type RequestedChatTile,
  type TileOpenIntent,
} from "@/lib/canvas/tile-open/intent";
import {
  chatOpensOnTab,
  giveCopysTab,
  taskChatPlaceNow,
} from "@/lib/canvas/tile-open/chat-open-gate";
import { copyMovedByRecords } from "@/lib/canvas/tile-open/chat-placement";
import { recordedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import {
  classifiableChat,
  isSettledBot,
  settledTaskChatRole,
} from "@/lib/bots-in-tasks";
import {
  landingBotTiles,
  legacyTaskPaneRoles,
} from "@/lib/bots-in-tasks/bot-tabs";
import {
  chatPowersIn,
  readChatPowersFacts,
} from "@/lib/bots-in-tasks/use-chat-powers";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { isCurrentEpicTabRoute } from "@/lib/epic-nested-focus-navigation";
import { statedChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import type { TaskChatCensus } from "@/lib/bots-in-tasks";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useStore } from "zustand";

const PRIMARY_CHAT_COMPOSER_SELECTOR =
  "[data-chat-composer] [data-composer-editor]";
const ARTIFACT_EDITOR_SELECTOR = "[data-artifact-editor]";
const NO_CHAT_IDS: ReadonlySet<string> = new Set();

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

// A saved URL and the per-account task preference predate typed targets.
// Only this task's synthetic phase chat can be identified from the ID alone.
function restoredFocus<T extends string | null | undefined>(
  epicId: string,
  id: T,
): string | T {
  return id === `${epicId}-phase-conversation` ? cloudChatIdOf(id) : id;
}

// A link to a chat's second cloud id opens the chat under its first. The
// request is still the one the route names: the lookup answering does not make
// it a new one, so what the person did meanwhile still counts against it.
function useRestoredRouteFocus(
  handle: OpenEpicStoreHandle,
  epicId: string,
  routeFocus: string | undefined,
): {
  readonly namedFocus: string | undefined;
  readonly focusArtifactId: string | undefined;
  /** The chat, where the link named it by its second id. */
  readonly continued: ContinuedChat | null;
  /** The first id of a chat named by its second one is still being asked. */
  readonly firstIdWaiting: boolean;
} {
  const namedFocus = restoredFocus(epicId, routeFocus);
  const { chat: continued, waiting } = useContinuedChat(
    handle,
    namedFocus ?? null,
  );
  return {
    namedFocus,
    focusArtifactId: continued?.chatId ?? namedFocus,
    continued,
    firstIdWaiting: waiting,
  };
}

function focusRequestKeyOf(request: {
  readonly epicId: string;
  readonly namedFocus: string | undefined;
  readonly requestKeyId: string | undefined;
  readonly focusedAt: number | undefined;
}): string | null {
  const { epicId, namedFocus, requestKeyId, focusedAt } = request;
  if (requestKeyId === undefined) return null;
  return `${epicId}|${namedFocus ?? requestKeyId}|${focusedAt ?? ""}`;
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
    focusArtifactId: routeFocus,
    focusAgentPublicId,
    focusThreadId,
    focusPaneId,
    focusTileInstanceId,
  } = intent;
  const router = useRouter();
  const navigate = useNavigate();
  const handle = useOpenEpicHandle();
  const snapshotLoaded = useEpicSnapshotLoaded();
  // For back and forward, which need the canvas and no current records.
  const taskShown = useEpicShown();
  const { namedFocus, focusArtifactId, continued, firstIdWaiting } =
    useRestoredRouteFocus(handle, epicId, routeFocus);
  const persistedFocus = restoredFocus(epicId, useEpicLastFocusedArtifactId());
  const records = useEpicArtifactRecords();
  // A status answer can settle a bot without changing its record.
  const census = useStore(handle.store, taskChatCensus);
  const heldRecordIds = useHeldArtifactRecordIds(snapshotLoaded);
  const chatRecordListAuthoritative = useEpicChatRecordListAuthoritative();
  const chatRecordListFailed = useEpicChatRecordListFailed();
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
  const {
    chats: armChats,
    settled: armChatsSettled,
    interrupted: armInterrupted,
  } = useEnvironmentArmChatState(epicId);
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
    const epicState = handle.store.getState();
    const candidates = autoOpenCandidates(
      records,
      false,
      epicState,
      sessionHostId,
    );
    return {
      chats: uniteTaskChats(poolRows, armRows),
      // The viewer's own pool chat ends the wait for the arm only when the
      // landing could open it, as a projected chat does.
      answered:
        intent.poolChats !== null &&
        intent.poolChats !== undefined &&
        (armChatsSettled ||
          candidates.some((record) => record.type === "chat") ||
          landingCloudChatAmong({
            cloudChatList: { chats: poolRows.filter(cloudRowIsViewersOwn) },
            records,
            candidates,
            epicState,
            laneHostId: sessionHostId,
          }) !== null),
    };
  }, [
    poolServesTask,
    intent.poolChats,
    armChats,
    armChatsSettled,
    chatDeletions,
    records,
    handle,
    sessionHostId,
  ]);
  // The cloud chats a landing chooses among: the pool's own and the arm's
  // while the pool serves the task, the session host's cloud list otherwise.
  const cloudChatList = useMemo(
    () =>
      poolLanding === null ? cloudChats.data : { chats: poolLanding.chats },
    [poolLanding, cloudChats.data],
  );
  // Whether the cloud has any chat a landing could open. The landing itself
  // picks again below, leaving out the chats whose records it left out.
  const cloudLandingChat = useMemo(
    () => landingCloudChat(cloudChatList?.chats ?? [], NO_CHAT_IDS),
    [cloudChatList],
  );
  // A task read through the index lane holds no artifact list: the landing
  // pins the artifacts it is asked for, and asks the serving computer for the
  // first openable one once it reaches that step (below).
  const [firstOpenableWait, setFirstOpenableWait] =
    useState<FirstOpenableWait | null>(null);
  const [askingFirstOpenable, setAskingFirstOpenable] = useState(false);
  const landingIndex = useLandingIndexArtifacts({
    requestedArtifactId: focusArtifactId,
    automatic: ![routeFocus, focusAgentPublicId, focusThreadId].some(
      (id) => id !== undefined,
    ),
    persistedFocus,
    records,
  });
  const landingRecords = useMemo(
    () =>
      landingIndex.records.length === 0
        ? records
        : [...records, ...landingIndex.records],
    [records, landingIndex.records],
  );
  const hasLandingCandidate =
    landingRecords.length > 0 ||
    cloudLandingChat !== null ||
    landingIndex.hasArtifacts;
  // Only the chats a landing may choose count as an answer: an agent, a
  // thread or a pending conversion projected here must not stop the wait for
  // the cloud's chats. Read from the store as the landing reads it, not
  // subscribed: the records and the cloud list re-render this hook whenever
  // the answer can change, and a subscription would rerun the census at the
  // token rate.
  const landingChatsAnswered = areLandingChatsAnswered({
    chatRecordListAuthoritative,
    hasLandingChat: () =>
      landingHasChat(records, handle.store.getState(), sessionHostId),
    cloudChats,
    poolLandingAnswered: poolLanding?.answered,
  });
  const directory = useLandingDirectory();
  const { requestableCloudChats, chatListsAnswered } = requestChatLists({
    chatRecordListAuthoritative,
    chatRecordListFailed,
    armChatsSettled,
    cloudChats,
    cloudChatsCloudAuthorized,
    cloudChatList,
    poolServesTask,
    poolChats: intent.poolChats,
  });
  const tellMissingLinkedChat = useMissingLinkedChatNotice({
    chatListsAnswered,
    firstIdWaiting,
    cloudChats,
    poolServesTask,
  });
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
    boundHostId: boundHostOfRequest(epicId, focusArtifactId, focusedAt),
  });
  // The entry held at the address the answer's expectation names. An open
  // refused because another expectation was held there is decided again when
  // that entry changes, so this is a dependency of the opening effect.
  const heldAgentExpectation = useHeldChatOpenExpectation(
    answerExpectationAddress(epicId, agentAnswer),
  );
  const canvas = useEpicCanvas(tabId);
  const indexSession = useArtifactIndexSession();
  const projectionHasArtifacts = useStore(
    handle.store,
    projectionHasArtifactRecords,
  );
  const deletedArtifacts = useStore(
    handle.store,
    (state) => state.deletedArtifacts,
  );
  const stateStreamVersion = useNegotiatedStreamMethodVersion(
    sessionHostId,
    "epic.state.subscribe",
  );
  const removalNoticesSupported =
    supportsRemovedArtifactAttribution(stateStreamVersion);
  const viewerUserId = useCloudChatViewerId();
  const resolvePerson = usePersonIdentityResolver();
  const artifactTabPins = useOpenArtifactTabPins(indexSession, canvas);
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
  const landingAwaitsFirstRecords = useCanvasAwaitsLanding(tabId, canvas.root);
  useLegacyTaskPaneRoles({
    tabId,
    root: canvas.root,
    ready: snapshotLoaded && chatRecordListAuthoritative,
    records,
    census,
    handle,
  });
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
  const focusRequestKey = focusRequestKeyOf({
    epicId,
    namedFocus,
    requestKeyId,
    focusedAt,
  });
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
  const routeRequest = nestedFocusRequestIdentity({
    focusArtifactId: namedFocus,
    focusAgentPublicId,
    focusedAt,
  });
  // The other half of the same question, read the same way. Two numbers rather
  // than one object because a snapshot has to be referentially stable between
  // renders; stamped from one sequence so the higher of the two is simply what
  // happened last. Only returns to this route's own request count: a return is
  // stamped before the router commits where it lands, so the request being
  // left reads the stamp too, and a return to another must not move its
  // standing.
  const lastReturnSeq = useSyncExternalStore(
    subscribeExplicitNestedFocusIntents,
    () =>
      routeRequest === null
        ? 0
        : lastReturnedToNestedFocusRequestSeq(epicId, tabId, routeRequest),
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

  const awaitsRequestedChat = useRequestedChat(
    handle,
    requestedChatOf({
      epicId,
      focusArtifactId,
      focusedAt,
      requestKey: focusRequestKey,
      requestRetired: focusRequestRetired,
      returnSeq: focusRequestRestored ? lastReturnSeq : null,
      chatRecordsAnswered: chatRecordListAuthoritative,
      artifactsAnswered:
        snapshotLoaded && !landingIndex.requestedArtifactPending,
      records: landingRecords,
      sessionHostId: handle.hostId,
    }),
  );
  // The bare id or the public id's answer, less an optional request no chat
  // answers. A public-id request is never optional.
  const requestedArtifactId = awaitedFocusArtifactId({
    epicId,
    focusArtifactId: routeRequestedArtifactId,
    focusedAt,
    requestRetired: focusRequestRetired,
    chatRecordsAnswered: chatRecordListAuthoritative,
    awaitsRequestedChat,
    records: landingRecords,
  });
  const requestedBoundHostId = boundHostOfRequest(
    epicId,
    requestedArtifactId,
    focusedAt,
  );
  const {
    persistedFocus: rememberedForLanding,
    awaitingAutomaticPlacement,
    awaitingRememberedPin,
    passRememberedFocus,
    readForPlacement,
  } = landingIndex;
  const autoOpenKey = landingKeyOf({
    epicId,
    agentAnswer,
    routeRequestedArtifactId,
    requestKeyId,
    focusedAt,
  });
  // Asked while the landing effect's last run ended waiting on it, and while
  // this render's inputs still lead there: a chat that wins, or a tile the
  // person opens, can arrive in the same update that would send the ask, and
  // that render must not send it.
  const {
    offered: offeredFirstOpenable,
    confirmation: indexConfirmation,
    fetching: fetchingFirstOpenable,
  } = useLandingFirstOpenable({
    epicId,
    asking: landingAsksFirstOpenable({
      asking: askingFirstOpenable,
      gates: {
        snapshotLoaded,
        awaitingAutomaticPlacement,
        agentRequestHoldsLanding,
        suppression: {
          agentRequestAsking,
          nestedFocusEnabled,
          nestedRouteTarget,
          focusArtifactId: requestedArtifactId,
          hasLandingCandidate,
          requestOutrunsNestedRoute: focusRequestOutrunsNestedRoute,
          landingAwaitsFirstRecords,
        },
        canvasHoldsTiles,
      },
      landing: () => ({
        epicState: handle.store.getState(),
        agentTarget,
        landingRecords,
        records,
        requestedArtifactId,
        requestedBoundHostId,
        persistedFocus: rememberedForLanding,
        landingChatsAnswered,
        cloudChatList,
        sessionHostId,
      }),
    }),
  });
  const settleLanding = useLandingDecision({
    taskShown,
    listFailed: chatRecordListFailed,
    listAnswered: chatRecordListAuthoritative,
    handle,
    awaitingIndex: landingIndex.awaitingIndex,
    chatsAnswered: landingChatsAnswered,
    pool: poolServesTask,
    hasPoolAnswer: Array.isArray(intent.poolChats),
    armInterrupted,
    fetchingCloud: cloudChats.isFetching,
    cloudFailures: cloudChats.failureCount,
    askingFirstOpenable,
    fetchingFirstOpenable,
    passRememberedFocus,
  });
  const firstOpenable = adoptedFirstOpenable(
    firstOpenableWait,
    { landingKey: autoOpenKey, confirmation: indexConfirmation },
    offeredFirstOpenable,
  );
  const artifactRequestOpen = routeRequestsFocus(
    requestKeyId,
    focusAgentPublicId,
    requestedArtifactId,
  );

  // Dropped when this surface goes, so the per-tab stamps stay bounded by the
  // tabs actually mounted. Unconditional, and safe to run while this surface
  // still holds a baseline taken from the dropped stamp - see
  // `forgetExplicitNestedFocusIntents`.
  useEffect(() => {
    return () => forgetExplicitNestedFocusIntents(epicId, tabId);
  }, [epicId, tabId]);

  useEffect(() => {
    if (!taskShown) {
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
      if (!applyNestedRouteFocus(tabId, resolved)) {
        // Back changed the URL before the draft could be saved. Retire the
        // refused destination so a later claim cannot replay that navigation.
        replaceNestedFocusRoute(
          navigate,
          { epicId, tabId },
          getCurrentNestedFocusTarget(canvas),
        );
      }
      return;
    }
  }, [
    taskShown,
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
    if (!taskShown) return;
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
    taskShown,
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
    // It may name no chat, and would replace the focus the landing falls back
    // to.
    if (awaitsRequestedChat) return;
    const target = requestedArtifactId ?? persistedFocus;
    if (target === null) return;
    handle.store.getState().setLastFocusedArtifactId(target);
  }, [
    snapshotLoaded,
    requestedArtifactId,
    awaitsRequestedChat,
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
    const type = landingRecords.find(
      (record) => record.id === focusArtifactId,
    )?.type;
    // Its kind decides where the thread shows. A task read through the index
    // lane knows it only from a live pin: until one answers, and for an
    // artifact the index does not hold, the link waits unconsumed.
    if (type === undefined && landingIndex.readsIndex) return;
    lastDeepLinkRef.current = key;
    showRoutedComment({
      epicId,
      tabId,
      artifactId: focusArtifactId,
      threadId: focusThreadId,
      inPlace: type === "html" || type === "canvas",
    });
  }, [
    snapshotLoaded,
    focusThreadId,
    focusArtifactId,
    focusedAt,
    activeArtifactId,
    legacyFocusHonorableAfterArtifactActivation,
    epicId,
    tabId,
    landingRecords,
    landingIndex.readsIndex,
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
  // A public-id request the person moved away from is not placed once its
  // answer opens: its wait releases its hold at once, even while a nested
  // target keeps the landing from running. A return to the request restores
  // it (`retired` is false again) and the landing releases it to decide anew.
  useEffect(() => {
    if (focusRequestRetired && agentAnswer !== null) {
      markAgentFocusRequestApplied(agentRequest);
    }
  }, [focusRequestRetired, agentAnswer, agentRequest]);
  useEffect(() => {
    // Each public-id request spends its own key, even when two requests
    // resolve to the same artifact.
    const key = autoOpenKey;
    // The first openable artifact is asked for only while a run ends waiting
    // on it (below); every other run withdraws the ask. The landing that
    // waited takes the answer it is offered and keeps it, so it goes on
    // reading it, settled empty included, rather than asking again; another
    // landing's is dropped.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- whether the landing waits on the first openable artifact is decided here, past gates render cannot read (the spent-key ref, bot seeding); the one render it costs enables or withdraws the question.
    setAskingFirstOpenable(false);
    setFirstOpenableWait((wait) =>
      keptFirstOpenableWait(
        wait,
        { landingKey: key, confirmation: indexConfirmation },
        offeredFirstOpenable,
      ),
    );
    if (!snapshotLoaded) {
      settleLanding("snapshot");
      return;
    }
    const placement = readForPlacement({
      confirmation: indexConfirmation,
      answer: firstOpenable,
    });
    if (placement.awaitingAutomaticPlacement) return;
    // A retirement SPENT this key (below), which is what stops a late record
    // reviving a request the person left. Coming back to the request's own
    // entry is them asking for it again, so the spend is released - once per
    // return, tracked by the stamp itself, because `restored` stays true for as
    // long as that return is the latest signal and clearing on every run would
    // reopen the artifact endlessly. Ahead of the landing's holds, so a
    // public-id request whose refusal holds the landing is asked again too.
    if (focusRequestRestored && lastReturnSeq > honouredReturnSeq.current) {
      honouredReturnSeq.current = lastReturnSeq;
      if (lastAutoOpenKey.current === key) lastAutoOpenKey.current = null;
      returnToAgentFocusRequest(agentRequest);
    }
    if (agentRequestHoldsLanding) {
      settleLanding("finished");
      return;
    }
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
      settleLanding("no-target");
      return;
    }

    const hasExplicitFocus = requestedArtifactId !== undefined;
    const gate = gateLegacyAutoOpen({
      hasExplicitFocus,
      canvasHoldsTiles,
      keyAlreadySpent: lastAutoOpenKey.current === key,
      anyKeySpent: lastAutoOpenKey.current !== null,
    });
    if (
      autoOpenGateStops(gate, () => {
        lastAutoOpenKey.current = key;
      })
    ) {
      settleLanding("finished");
      return;
    }

    // A task with no saved layout opens one tab per bot chat, before the
    // single-target opener, so the two cannot both fire. `true` means this
    // run must stop: either the records have not answered yet (the key stays
    // unspent) or the bots pane was just seeded.
    if (
      holdForLandingBotTabs({
        hasExplicitFocus,
        landingAwaitsFirstRecords,
        chatRecordsAnswered: chatRecordListAuthoritative,
        chatRecordListFailed,
        tabId,
        handle,
        session: { epicId, sessionHostId, directory },
        spendKey: (placed) => {
          if (placed) settleLanding({ placed });
          lastAutoOpenKey.current = key;
        },
      })
    ) {
      settleLanding("no-target");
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
    const epicState = handle.store.getState();
    const { candidates, chats } = landingChoices({
      epicState,
      landingRecords: placement.landingRecords,
      records,
      hasExplicitFocus,
      landingChatsAnswered,
      cloudChatList,
      sessionHostId,
    });
    const target = routeAutoOpenTarget({
      agentTarget,
      records: candidates,
      index: placement.index,
      focusArtifactId: requestedArtifactId,
      focusBoundHostId: requestedBoundHostId,
      persistedFocus: placement.persistedFocus,
      chats,
      requestableCloudChats,
      session: {
        epicId,
        chats: epicState.chats,
        chatRecordRefs: epicState.chatRecordRefs,
        chatRecordHeads: epicState.chatRecordHeads,
        evictedChatIds: epicState.evictedChatIds,
        sessionHostId,
        directory,
      },
      continued,
      agentAnswer,
    });
    // The person acted while this request was waiting, so it is theirs to lose
    // rather than ours to honour over whatever they moved to. Spend the key so
    // a later arrival of the same record cannot revive it.
    if (hasExplicitFocus && focusRequestRetired) {
      lastAutoOpenKey.current = key;
      return;
    }
    // The index lane has not answered what the landing needs: the key stays
    // unspent, and the answer arrives on this effect's own dependencies.
    if (target !== null && "askFirstOpenable" in target) {
      setFirstOpenableWait((wait) =>
        wait?.landingKey === key ? wait : { landingKey: key, adopted: null },
      );
      setAskingFirstOpenable(true);
      settleLanding(target);
      return;
    }
    if (target === null) {
      settleLanding("no-target");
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
      // The one request that says so is a link's, once every list has
      // answered without its chat. It stays pending like the others.
      // Under the id the link named, which is how it is marked.
      tellMissingLinkedChat(epicId, namedFocus, focusedAt);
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
      observeOpened: (answer: AgentFocusOpen, instanceId: string) =>
        observeOpenedAgentTile(
          handle,
          answeredAgentOf(epicId, answer),
          instanceId,
        ),
      readPendingTile: (answer: AgentFocusOpen): string | null =>
        pendingAgentTileIn(
          tabId,
          answeredAgentOf(epicId, answer),
          handle,
          sessionHostId,
        ),
      // Read at install and at placement: a match the request's wait latched
      // since the answer was read stands over it, and a handle no longer
      // serving the task proves nothing.
      readListed: (answer: AgentFocusOpen): ListedAgentMatch => {
        const latched = latchedAgentFocusMatch(agentRequest);
        if (latched !== null) return latched;
        if (!agentOpenTaskServed(handle)) return "pending";
        const hostId = getEpicSessionHandleHostId(handle) ?? sessionHostId;
        return hostId === null
          ? "absent"
          : listedRouteAgent(handle, epicId, answer, hostId);
      },
    };
    // A bound request names a chat (`findRequestedRecord`): a stale terminal
    // tile of it on that host gives the chat its place, as the notice does.
    retireStaleTerminalTiles(epicId, target.node.id, requestedBoundHostId);
    const previousCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const alreadyActive = routeTargetPlaced({
      target,
      agentTarget,
      activeArtifactId,
      activeSatisfiesRequest,
      boundHostId: requestedBoundHostId,
      hasExplicitFocus,
      landingAwaitsFirstRecords,
      tabId,
      canvas: previousCanvas,
      epicState: handle.store.getState(),
    });
    const placed = placeRouteAutoOpen({
      decision,
      tabId,
      alreadyActive,
      previousCanvas,
      refusalNoticeId: agentFocusRefusalNoticeId(agentRequest),
      spend: (applied) => {
        lastAutoOpenKey.current = key;
        if (applied) markAgentFocusRequestApplied(agentRequest);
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
    settleLanding({ placed });
  }, [
    settleLanding,
    snapshotLoaded,
    // Coverage and non-live receipts can wake placement without adding a row.
    awaitingAutomaticPlacement,
    awaitingRememberedPin,
    records,
    // Pin answers schedule placement. The effect reads them under current standing.
    landingRecords,
    readForPlacement,
    firstOpenable,
    autoOpenKey,
    offeredFirstOpenable,
    indexConfirmation,
    handle,
    focusArtifactId,
    agentRequest,
    agentRequestAsking,
    agentRequestHoldsLanding,
    routeRequestedArtifactId,
    requestKeyId,
    requestedArtifactId,
    requestedBoundHostId,
    agentTarget,
    agentAnswer,
    heldAgentExpectation,
    activeSatisfiesRequest,
    focusedAt,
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
    chatRecordListAuthoritative,
    chatRecordListFailed,
    requestableCloudChats,
    tellMissingLinkedChat,
    landingChatsAnswered,
    hasLandingCandidate,
    cloudChatList,
    sessionHostId,
    directory,
    census,
    namedFocus,
    continued,
  ]);

  // After the landing above, which opens the bot on a canvas with no layout.
  useAssistantFixedChat({
    tabId,
    root: canvas.root,
    ready: snapshotLoaded && chatRecordListAuthoritative,
    records,
    census,
    handle,
    epicId,
    sessionHostId,
    directory,
  });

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
  // is a different ignorance and still stops the projection's verdicts, as
  // before. An artifact tab's pin is not one of them: where the task has an
  // index session, its `deleted` answer closes the tab whatever the list says.
  const cloudChatsAuthorizeSweep = cloudChatListAuthorizesRecordSweep(
    cloudChats,
    cloudChatsCloudAuthorized,
  );
  const recordSweepRuns =
    cloudChatsAuthorizeSweep || !cloudChatsCloudAuthorized;
  const cloudChatsAnswered = cloudChats.isSuccess;
  const chatLookups = useChatLookupRevision(handle);
  useEffect(() => {
    const projectionDecides = snapshotLoaded && recordSweepRuns;
    if (!projectionDecides && indexSession === null) return;
    const liveIds = new Set(records.map((record) => record.id));
    const hasLiveRecord = (id: string) => liveIds.has(id);
    if (projectionDecides && projectionHasArtifacts) {
      forgetNotifiedRemovedArtifacts(epicId, liveIds);
      const { selfDeletedArtifactIds, unmarkArtifactSelfDeleted } =
        useEpicCanvasStore.getState();
      takeRestoredOwnDeletions(
        epicId,
        selfDeletedArtifactIds,
        liveIds,
        deletedArtifacts.byId,
      ).forEach(unmarkArtifactSelfDeleted);
    }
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
    const isChatGone = (id: string) =>
      cloudChatsAuthorizeSweep &&
      chatFactClosesTab(chatGoneFact(handle, id), cloudChatsAnswered);
    // Where the task is read through the index lane, the projection holds no
    // artifact rows: an artifact tab closes only on its pin's `deleted`
    // answer. One not answered yet, or unknown to the computer, stays and its
    // tile says so, as does one being created. A closed tile is pinned by
    // nobody, so the recovery prune below keeps it.
    const keepsArtifactTab = (tile: EpicCanvasTileRef) =>
      pendingCreateArtifactIds.has(tile.id) ||
      artifactTabPins.get(tile.id)?.state !== "deleted" ||
      (indexSession !== null && !indexSession.pinAnswerConfirmed(tile.id));
    const keepsTile = (tile: EpicCanvasTileRef) => {
      if (isEpicArtifactKind(tile.type)) {
        if (indexSession !== null) return keepsArtifactTab(tile);
        if (!projectionHasArtifacts) return true;
      }
      return (
        !projectionDecides ||
        (isMarkdownArtifactKind(tile.type) && heldRecordIds.has(tile.id)) ||
        isTileRefRecordLive(
          tile,
          pendingCreateArtifactIds,
          { hasLiveRecord, isCloudKnown, isChatGone },
          activeHostId,
        )
      );
    };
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
    const canvasState = useEpicCanvasStore.getState();
    sweepRemovedCanvasTabs({
      epicId,
      tabId,
      canvas,
      indexSessionActive: indexSession !== null,
      keepsTile,
      hasLiveRecord,
      liveArtifactsById: handle.store.getState().artifacts.byId,
      deletedById: deletedArtifacts.byId,
      selfDeletedIds: canvasState.selfDeletedArtifactIds,
      removalNoticesSupported,
      viewerUserId,
      resolvePerson,
      closeCanvasTab,
      replaceArtifactTileInTab: canvasState.replaceArtifactTileInTab,
      createInstanceId: uuidv4,
      notify: (message) => {
        toast(message);
      },
    });
  }, [
    snapshotLoaded,
    recordSweepRuns,
    chatRecordListAuthoritative,
    cloudChatsAuthorizeSweep,
    cloudChatsAnswered,
    chatLookups,
    canvas,
    records,
    heldRecordIds,
    cloudChats.data,
    pendingCreateArtifactIds,
    activeHostId,
    epicId,
    tabId,
    closeCanvasTab,
    indexSession,
    projectionHasArtifacts,
    artifactTabPins,
    deletedArtifacts,
    handle,
    removalNoticesSupported,
    viewerUserId,
    resolvePerson,
  ]);

  useHeldLanding(
    tabId,
    focusRequestKey,
    optionalRequestHoldsLanding({
      landingAwaitsFirstRecords,
      epicId,
      focusArtifactId,
      focusedAt,
      requestRetired: focusRequestRetired,
      awaitsRequestedChat,
      chatRecordsAnswered: chatRecordListAuthoritative,
      chatRecordListFailed,
    }),
  );

  useReconcileMovedChatTabs({
    epicId,
    tabId,
    handle,
    ...movedChatListOf(cloudChats),
    armChats,
  });
}

/** What the moved-chat reconcile reads of the task's cloud chat list. */
function movedChatListOf(list: {
  readonly data: { readonly chats: readonly CloudChatSummary[] } | undefined;
  readonly isFetching: boolean;
  readonly refetch: () => Promise<unknown>;
}): {
  readonly cloudChats: readonly CloudChatSummary[] | undefined;
  readonly cloudChatsFetching: boolean;
  readonly refetchCloudChats: () => Promise<unknown>;
} {
  return {
    cloudChats: list.data?.chats,
    cloudChatsFetching: list.isFetching,
    refetchCloudChats: list.refetch,
  };
}

function useReconcileMovedChatTabs(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly handle: OpenEpicStoreHandle;
  readonly cloudChats: readonly CloudChatSummary[] | undefined;
  readonly cloudChatsFetching: boolean;
  readonly refetchCloudChats: () => Promise<unknown>;
  readonly armChats: readonly CloudChatSummary[];
}): void {
  const {
    epicId,
    tabId,
    handle,
    cloudChats,
    cloudChatsFetching,
    refetchCloudChats,
    armChats,
  } = input;
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const canvas = useEpicCanvas(tabId);
  const refetchedMoveRef = useRef<{
    epicId: string;
    keys: Set<string>;
  }>({ epicId, keys: new Set() });

  useEffect(() => {
    const reconcile = (epicState: OpenEpicState): void => {
      const latestCanvas =
        useEpicCanvasStore.getState().canvasByTabId[tabId] ?? canvas;
      reconcileMovedChatTabsInCanvas({
        epicId,
        canvas: latestCanvas,
        epicState,
        viewerUserId,
        cloudChats,
        cloudChatsFetching,
        refetchCloudChats,
        armChats,
        refetchedMoveRef,
      });
      followMovedCopies({
        epicId,
        tabId,
        epicState,
        viewerUserId,
        rows: [...(cloudChats ?? []), ...armChats],
      });
    };
    reconcile(handle.store.getState());
    return handle.store.subscribe((state, previous) => {
      if (
        state.chats !== previous.chats ||
        state.chatRecordRefs !== previous.chatRecordRefs ||
        state.chatRecordListAuthoritative !==
          previous.chatRecordListAuthoritative
      ) {
        reconcile(state);
      }
    });
  }, [
    epicId,
    tabId,
    handle,
    canvas,
    viewerUserId,
    cloudChats,
    cloudChatsFetching,
    refetchCloudChats,
    armChats,
  ]);
}

function recordUnseenTransferRefetchKey(
  ref: { current: { epicId: string; keys: Set<string> } },
  epicId: string,
  refetchKey: string | null,
): boolean {
  if (ref.current.epicId !== epicId) {
    ref.current = { epicId, keys: new Set() };
  }
  if (refetchKey === null || ref.current.keys.has(refetchKey)) return false;
  ref.current.keys.add(refetchKey);
  return true;
}

interface MovedChatCanvasReconciliation {
  readonly epicId: string;
  readonly canvas: EpicCanvasState;
  readonly epicState: OpenEpicState;
  readonly viewerUserId: string | null;
  readonly cloudChats: readonly CloudChatSummary[] | undefined;
  readonly cloudChatsFetching: boolean;
  readonly refetchCloudChats: () => Promise<unknown>;
  readonly armChats: readonly CloudChatSummary[];
  readonly refetchedMoveRef: { current: { epicId: string; keys: Set<string> } };
}

function reconcileMovedChatTabsInCanvas(
  input: MovedChatCanvasReconciliation,
): void {
  const {
    epicId,
    canvas,
    epicState,
    viewerUserId,
    cloudChats,
    cloudChatsFetching,
    armChats,
  } = input;
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (tile?.type !== "chat") continue;
      const ownerUserId = knownChatTabOwner({
        epicId,
        chatId: tile.id,
        hostId: tile.hostId,
        instanceId,
        ownerUserId: tile.ownerUserId,
      });
      if (ownerUserId === null) continue;
      const projectedChat = Object.hasOwn(epicState.chats.byId, tile.id)
        ? epicState.chats.byId[tile.id]
        : null;
      const movedHostId = resolveMovedChatOwnerHostId({
        epicId,
        chatId: tile.id,
        tileInstanceId: tile.instanceId,
        tileHostId: tile.hostId,
        tileOwnerUserId: ownerUserId,
        viewerUserId,
        projectedChat,
        chatRecordRefs: epicState.chatRecordRefs.byKey,
        cloudChats,
        cloudChatsFetching,
        armChats,
        witnessOwnerHostId: undefined,
        publishedUnderAnotherId: publishedUnderAnotherId(
          queryClient,
          tile.hostId,
          epicId,
          { chatId: tile.id, ownerUserId, viewerUserId },
        ),
      });
      if (movedHostId !== null) {
        replaceMovedChatTabsInEpic({
          epicId,
          chatId: tile.id,
          ownerHostId: movedHostId,
          sourceHostId: tile.hostId,
          ownerUserId,
          name: projectedTitleOfTab(projectedChat, ownerUserId, viewerUserId),
        });
      }
    }
  }
  refetchUnseenChatTransfers(input);
}

function refetchUnseenChatTransfers(
  input: MovedChatCanvasReconciliation,
): void {
  const {
    epicId,
    canvas,
    epicState,
    viewerUserId,
    cloudChats,
    cloudChatsFetching,
    refetchCloudChats,
    refetchedMoveRef,
  } = input;
  if (cloudChatsFetching) return;
  let shouldRefetchCloudChats = false;
  for (const tile of Object.values(canvas.tilesByInstanceId)) {
    if (
      tile === undefined ||
      (tile.type !== "chat" && !isPublishedChatTileRef(tile))
    )
      continue;
    const ownerUserId = isPublishedChatTileRef(tile)
      ? tile.ownerUserId
      : knownChatTabOwner({
          epicId,
          chatId: tile.id,
          hostId: tile.hostId,
          instanceId: tile.instanceId,
          ownerUserId: tile.ownerUserId,
        });
    if (ownerUserId === null) continue;
    const refetchKey = unseenTransferDeltaRefetchKey({
      epicId,
      chatId: isPublishedChatTileRef(tile) ? tile.chatId : tile.id,
      tileOwnerUserId: ownerUserId,
      viewerUserId,
      chatRecordRefs: epicState.chatRecordRefs.byKey,
      cloudChats,
    });
    // Once per unseen transfer delta, so a lagging cloud list catches up
    // from the server without looping.
    if (recordUnseenTransferRefetchKey(refetchedMoveRef, epicId, refetchKey)) {
      shouldRefetchCloudChats = true;
    }
  }
  if (shouldRefetchCloudChats) {
    void refetchCloudChats();
  }
}

/**
 * Puts the copies whose chat the task's records have on another computer there.
 * Until the list of them is in, a record that is missing says nothing.
 */
function followMovedCopies(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly epicState: OpenEpicState;
  readonly viewerUserId: string | null;
  readonly rows: readonly CloudChatSummary[];
}): void {
  const { epicId, tabId, epicState, viewerUserId, rows } = input;
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined || !epicState.chatRecordListAuthoritative) return;
  const refs = epicState.chatRecordRefs.byKey;
  noteRecordsOfFinishedMoves(epicId, refs);
  // The list as it is now: a row can be in before this tab is drawn with it.
  const listed = [
    ...rows,
    ...(readCachedCloudChatsForTask(queryClient, epicId, null) ?? []),
  ];
  for (const tile of Object.values(canvas.tilesByInstanceId)) {
    if (tile === undefined || !isPublishedChatTileRef(tile)) continue;
    const { taskId, chatId, ownerUserId, ownerHostId } = tile;
    // What bears the copy's id on another computer is then another chat.
    if (
      publishedUnderAnotherId(queryClient, ownerHostId, taskId, {
        chatId,
        ownerUserId,
        viewerUserId,
      })
    )
      continue;
    const moved = copyMovedByRecords(tile, refs, listed);
    if (moved !== null) giveCopysTab(tabId, moved);
  }
}

/**
 * Where the task is read through the index lane, the row pins of the
 * artifacts this canvas has open as tabs, held while they are open. Empty
 * where the task has no index session.
 */
function useOpenArtifactTabPins(
  indexSession: ArtifactIndexSession | null,
  canvas: EpicCanvasState,
): ReadonlyMap<string, ArtifactPinView> {
  const artifactIds = useMemo(
    (): readonly string[] =>
      indexSession === null
        ? []
        : collectPanes(canvas.root).flatMap((pane) =>
            pane.tabInstanceIds.flatMap((instanceId) => {
              const tab = canvas.tilesByInstanceId[instanceId];
              return tab !== undefined && isEpicArtifactKind(tab.type)
                ? [tab.id]
                : [];
            }),
          ),
    [indexSession, canvas],
  );
  return useArtifactPins(indexSession, artifactIds, "row");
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
 * The records auto-open may choose. An explicit request may name any of
 * them; a landing leaves out the chats only the task panes open: a thread
 * opens beside its bot, and a bot's agents have no tab. It also leaves out a
 * bot that is not settled, as the bot-tab seeding does: its parent has not
 * arrived and may make it an agent. And it leaves out a chat
 * {@link landingMayChoose} does not admit as it chooses; a reason that
 * arrives later does not undo a landing already made.
 */
function autoOpenCandidates(
  records: ReadonlyArray<AutoOpenRecord>,
  hasExplicitFocus: boolean,
  epicState: OpenEpicState,
  laneHostId: string | null,
): ReadonlyArray<AutoOpenRecord> {
  if (hasExplicitFocus) return records;
  return records.filter(landingCandidate(epicState, laneHostId));
}

/**
 * Whether a landing's {@link autoOpenCandidates} hold a chat, read up to the
 * first one rather than over every record.
 */
function landingHasChat(
  records: ReadonlyArray<AutoOpenRecord>,
  epicState: OpenEpicState,
  laneHostId: string | null,
): boolean {
  const candidate = landingCandidate(epicState, laneHostId);
  return records.some((record) => record.type === "chat" && candidate(record));
}

/** Whether a landing keeps a record among {@link autoOpenCandidates}. */
function landingCandidate(
  epicState: OpenEpicState,
  laneHostId: string | null,
): (record: AutoOpenRecord) => boolean {
  const chats = epicState.chats.byId;
  const census = taskChatCensus(epicState);
  return (record) => {
    if (record.type !== "chat" || !Object.hasOwn(chats, record.id)) {
      return true;
    }
    const chat = chats[record.id];
    if (!landingMayChoose(epicState, record.id, chat.hostId, laneHostId)) {
      return false;
    }
    const role = settledTaskChatRole(classifiableChat(chat), census);
    return role !== null && role !== "thread" && role !== "agent";
  };
}

/**
 * Whether a landing may choose a chat, read on its own host: an open chat,
 * or a chat of the status lane's host (`laneHostId`, the task's own computer)
 * that is read-only only for now, which the landing opens showing why:
 * unchecked, being updated, not answered for yet, or on that computer while
 * it runs an older Traycer. A chat set aside is left out, and so is another
 * computer's chat that is not open.
 */
function landingMayChoose(
  epicState: Pick<OpenEpicState, "epicId" | "chats" | "chatMigration">,
  chatId: string,
  hostId: string | null,
  laneHostId: string | null,
): boolean {
  const powers = chatPowersIn(
    epicState,
    { chatId, hostId },
    laneHostId,
    readChatPowersFacts(chatId, hostId, laneHostId),
  );
  if (powers === "full") return true;
  if (hostId === null || hostId !== laneHostId) return false;
  return powers !== "set-aside";
}

/**
 * The cloud chat a landing may open. The cloud lists the same chats as the
 * records, so a chat whose record `autoOpenCandidates` left out is left out
 * here too, matched by its id and its owner: another owner's chat under the
 * same id is a different chat. A record that names no owner leaves nothing
 * out here; the parent rule still keeps its agents and threads out. The
 * person's own chat on another computer that the task holds no row of is read
 * by {@link landingMayChooseCloudRow}. A teammate's chat is one the person
 * only views, which the read-only rule does not close.
 */
function landingCloudChatAmong(args: {
  readonly cloudChatList:
    | { readonly chats: readonly CloudChatSummaryV13[] }
    | undefined;
  readonly records: ReadonlyArray<AutoOpenRecord>;
  readonly candidates: ReadonlyArray<AutoOpenRecord>;
  readonly epicState: Pick<OpenEpicState, "chats" | "chatMigration">;
  readonly laneHostId: string | null;
}): CloudChatSummary | null {
  const { cloudChatList, records, candidates, epicState, laneHostId } = args;
  const chats = epicState.chats.byId;
  const kept = new Set(candidates.map((record) => record.id));
  const leftOut = new Set<string>();
  for (const record of records) {
    if (record.type !== "chat" || kept.has(record.id)) continue;
    const owner = Object.hasOwn(chats, record.id)
      ? chats[record.id].userId
      : null;
    if (owner !== null) leftOut.add(landingCloudChatKey(record.id, owner));
  }
  const cloudChats = cloudChatList?.chats ?? [];
  const named = chatsNamedSetAside(epicState.chatMigration.result);
  for (const chat of cloudChats) {
    const { chatId, ownerUserId } = chat.identity;
    const key = landingCloudChatKey(chatId, ownerUserId);
    if (chat.ownerHostId === laneHostId) {
      if (named.has(key)) leftOut.add(key);
    } else if (
      cloudRowIsViewersOwn(chat) &&
      !Object.hasOwn(chats, chatId) &&
      !landingMayChooseCloudRow(epicState, chat, laneHostId)
    ) {
      leftOut.add(key);
    }
  }
  return landingCloudChat(cloudChats, leftOut);
}

/**
 * Whether a landing may choose the person's own chat on another computer that
 * only the cloud lists, read as a row stating the kind the cloud states: a bot
 * that is open there. A row the cloud states no kind for is left out unless
 * this window made it, and so are an agent's chat and a thread, which a
 * landing never chooses.
 */
function landingMayChooseCloudRow(
  epicState: Pick<OpenEpicState, "chatMigration">,
  chat: CloudChatSummaryV13,
  laneHostId: string | null,
): boolean {
  if (chat.chatKind === "agent" || chat.chatKind === "thread") return false;
  if (chat.threadOf !== undefined) return false;
  const { chatId, ownerUserId } = chat.identity;
  const hostId = chat.ownerHostId;
  return (
    chatPowers(
      {
        chatId,
        hostId,
        record: {
          chatId,
          ownerUserId,
          chatKind: chat.chatKind ?? null,
          threadOf: null,
        },
      },
      { laneHostId, result: epicState.chatMigration.result },
      readChatPowersFacts(chatId, hostId, laneHostId),
    ) === "full"
  );
}

/**
 * The chats the status lane's result names set aside, as
 * {@link landingCloudChatKey} of their own identity: known before the chat's
 * record arrives, for a listed chat of the lane's host. Every other state of
 * a chat of that host is read-only only for now, which a landing opens
 * ({@link landingMayChoose}).
 */
function chatsNamedSetAside(
  result: ChatMigrationResult | null,
): ReadonlySet<string> {
  const named = new Set<string>();
  if (result === null) return named;
  for (const chat of result.setAsideChatIds) {
    named.add(landingCloudChatKey(chat.chatId, chat.ownerUserId));
  }
  return named;
}

/**
 * Seed bot tabs on a landing that has no saved layout.
 *
 * Returns whether the auto-open effect must stop. A landing whose chat
 * records have not answered yet stops without spending its key. A seed that
 * changed the canvas spends the key and stops, so the single-target opener
 * does not also run. Anything else falls through, including a chat-record
 * read that failed: no answer is coming to seed from, and the single-target
 * opener can still restore the remembered chat or artifact.
 */
function holdForLandingBotTabs(args: {
  readonly hasExplicitFocus: boolean;
  readonly landingAwaitsFirstRecords: boolean;
  readonly chatRecordsAnswered: boolean;
  readonly chatRecordListFailed: boolean;
  readonly tabId: string;
  readonly handle: OpenEpicStoreHandle;
  readonly session: Omit<LandingSession, keyof LandingChatRecords>;
  readonly spendKey: (id: string | undefined) => void;
}): boolean {
  if (args.hasExplicitFocus || !args.landingAwaitsFirstRecords) return false;
  if (args.chatRecordListFailed) return false;
  if (!args.chatRecordsAnswered) return true;
  const nodes = landingBotNodes(args.handle, args.session);
  if (nodes.length === 0) return false;
  const canvasStore = useEpicCanvasStore.getState();
  const before = canvasStore.canvasByTabId[args.tabId];
  const target = canvasStore.prepareSeedBotTabsFocusTarget(
    args.tabId,
    seededOpenerPaneId(before?.root ?? null),
    nodes,
  );
  const after = useEpicCanvasStore.getState().canvasByTabId[args.tabId];
  if (before === after) return false;
  args.spendKey(target?.tileInstanceId ?? undefined);
  return true;
}

/**
 * The bot chats a landing opens. In a pool-served task a bot opens as the
 * landing opens any chat there: its published copy while its owner is not live
 * here.
 */
function landingBotNodes(
  handle: OpenEpicStoreHandle,
  lane: Omit<LandingSession, keyof LandingChatRecords>,
): ReadonlyArray<EpicCanvasTileRef> {
  const epicState = handle.store.getState();
  const session = {
    ...lane,
    chats: epicState.chats,
    chatRecordRefs: epicState.chatRecordRefs,
    chatRecordHeads: epicState.chatRecordHeads,
    evictedChatIds: epicState.evictedChatIds,
  };
  return landingBotTiles({
    taskId: lane.epicId,
    chats: landingChoosableChats(epicState, lane.sessionHostId),
    census: taskChatCensus(epicState),
    sessionHostId: handle.hostId,
  }).map((bot) => {
    const asked =
      poolChatLandingTileRef(bot.node, bot.chatOwnerUserId, session) ?? bot;
    return taskChatPlaceNow(lane.epicId, asked)?.tile ?? asked.node;
  });
}

/**
 * The task's chats with every chat {@link landingMayChoose} does not admit
 * left out, so the bot-tab seeding chooses among the rest, as
 * `autoOpenCandidates` does. Their roles are still read against the whole
 * task, so a chat under one of them stays that chat's agent or thread.
 */
function landingChoosableChats(
  epicState: OpenEpicState,
  laneHostId: string | null,
): OpenEpicState["chats"] {
  const { byId } = epicState.chats;
  const allIds = epicState.chats.allIds.filter(
    (id) =>
      !Object.hasOwn(byId, id) ||
      landingMayChoose(epicState, id, byId[id].hostId, laneHostId),
  );
  return allIds.length === epicState.chats.allIds.length
    ? epicState.chats
    : { ...epicState.chats, allIds };
}

/**
 * Whether a target that is not already active needs no tile opened for it: a
 * landing chose a settled bot, and seeding the task's bots pane with it, as
 * the bot-tab seeding does, changed the canvas. A bot gets here when that
 * seeding had nothing to seed. Any other chat (an artifact's, or one not
 * classified yet) opens as a tile. Whether it is active is
 * {@link routeTargetActive}'s call alone: a same-id tile of another host does
 * not answer a host-bound request.
 */
function targetOpenedWithoutTile(args: {
  readonly hasExplicitFocus: boolean;
  readonly landingAwaitsFirstRecords: boolean;
  readonly tabId: string;
  readonly target: RequestedChatTile;
  readonly epicState: OpenEpicState;
}): boolean {
  const { node, asksCopy } = args.target;
  if (
    args.hasExplicitFocus ||
    !args.landingAwaitsFirstRecords ||
    asksCopy === true ||
    node.type !== "chat" ||
    !isSettledBotChat(node.id, args.epicState)
  ) {
    return false;
  }
  const canvasStore = useEpicCanvasStore.getState();
  const before = canvasStore.canvasByTabId[args.tabId];
  canvasStore.prepareSeedBotTabsFocusTarget(
    args.tabId,
    seededOpenerPaneId(before?.root ?? null),
    [
      {
        id: node.id,
        instanceId: uuidv4(),
        type: "chat",
        name: node.name,
        hostId: node.hostId,
        // A team sandbox's environment owner, as `landingTileRef` keys it.
        ...(node.ownerUserId === undefined
          ? {}
          : { ownerUserId: node.ownerUserId }),
      },
    ],
  );
  return useEpicCanvasStore.getState().canvasByTabId[args.tabId] !== before;
}

function isSettledBotChat(chatId: string, epicState: OpenEpicState): boolean {
  const chats = epicState.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return false;
  const census = taskChatCensus(epicState);
  return isSettledBot(classifiableChat(chats[chatId]), census);
}

/**
 * Gives a layout saved before bots and threads panes their roles
 * (`withLegacyTaskPaneRoles`) once the task's agent records have answered,
 * which is what the bot-tab seeding waits for too: before then a chat's parent
 * may not have arrived, and it may be a child agent rather than a bot. Read
 * again as the layout and the task's records move, and a no-op once any pane
 * has a role.
 */
function useLegacyTaskPaneRoles(args: {
  readonly tabId: string;
  readonly root: TileLayoutNode | null;
  readonly ready: boolean;
  readonly records: ReadonlyArray<AutoOpenRecord>;
  /** Read again when it changes, which changes no record. */
  readonly census: TaskChatCensus;
  readonly handle: OpenEpicStoreHandle;
}): void {
  const { tabId, root, ready, records, census, handle } = args;
  useEffect(() => {
    if (!ready || root === null || records.length === 0) return;
    const epicState = handle.store.getState();
    useEpicCanvasStore.getState().stampLegacyTaskPanesInTab(
      tabId,
      legacyTaskPaneRoles({
        chats: epicState.chats,
        census: taskChatCensus(epicState),
      }),
    );
  }, [handle, ready, records, root, tabId, census]);
}

/**
 * Keeps the chat of the assistant's bot in its canvas's fixed pane
 * (`withFixedChatPane`), whatever the canvas held when the task's agent records
 * named that bot. Every other task's canvas is left alone.
 */
function useAssistantFixedChat(args: {
  readonly tabId: string;
  readonly root: TileLayoutNode | null;
  readonly ready: boolean;
  /** Read again when they change: a bot can be named, or replaced, later. */
  readonly records: ReadonlyArray<AutoOpenRecord>;
  readonly census: TaskChatCensus;
  readonly handle: OpenEpicStoreHandle;
  readonly epicId: string;
  readonly sessionHostId: string | null;
  readonly directory: LandingSession["directory"];
}): void {
  const { tabId, root, ready, records, census, handle } = args;
  const { epicId, sessionHostId, directory } = args;
  const assistantTask = useIsAssistantTask(epicId);
  useEffect(() => {
    if (!assistantTask || !ready) return;
    const bot = landingBotNodes(handle, {
      epicId,
      sessionHostId,
      directory,
    }).at(0);
    if (bot === undefined) return;
    const epicState = handle.store.getState();
    useEpicCanvasStore
      .getState()
      .fixChatPaneInTab(
        tabId,
        bot,
        (chatId) =>
          isSettledBotChat(chatId, epicState) &&
          epicState.chats.byId[chatId].archivedAt === null,
      );
  }, [
    assistantTask,
    ready,
    root,
    records,
    census,
    handle,
    tabId,
    epicId,
    sessionHostId,
    directory,
  ]);
}

/**
 * Whether the canvas has no layout, or still exactly the empty opener pane
 * seeded in place of one: a task opened for the first time on this machine,
 * whose chat records come later from the polled record list. Only that
 * landing is unanswered, across a reload too. The seed is marked on the pane
 * rather than inferred from an empty canvas, because a pane the person
 * emptied looks the same from here and must stay empty.
 *
 * One way: once the seeded pane has held a tile or shared the canvas its mark
 * is retired, so a pane that is empty later is the person's, whatever id it
 * carries.
 */
function useCanvasAwaitsLanding(
  tabId: string,
  root: TileLayoutNode | null,
): boolean {
  const retireSeededOpenerPane = useEpicCanvasStore(
    (s) => s.retireSeededOpenerPane,
  );
  const marked = collectPanes(root).some((pane) => pane.seededOpener === true);
  const awaitsLanding = root === null || seededOpenerPaneId(root) !== null;
  useEffect(() => {
    if (!marked || awaitsLanding) return;
    retireSeededOpenerPane(tabId);
  }, [marked, awaitsLanding, retireSeededOpenerPane, tabId]);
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

/** Whether this gate ends the effect before a target is resolved. */
function autoOpenGateStops(
  gate: LegacyAutoOpenGate,
  spendKey: () => void,
): boolean {
  if (gate === "skip") return true;
  if (gate === "spend-key") {
    spendKey();
    return true;
  }
  return false;
}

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
 * The bare-id request as a chat to read by id, which it is once the task's
 * records have answered without the id: the chats alone for an optional
 * request, which names no artifact. `null` for no request, for a retired one,
 * and for one a public id made, which asks on its own.
 */
function requestedChatOf(args: {
  readonly epicId: string;
  readonly focusArtifactId: string | undefined;
  readonly focusedAt: number | undefined;
  readonly requestKey: string | null;
  readonly requestRetired: boolean;
  /** The return that brought the request back, which asks anew. */
  readonly returnSeq: number | null;
  readonly chatRecordsAnswered: boolean;
  readonly artifactsAnswered: boolean;
  readonly records: ReadonlyArray<{ readonly id: string }>;
  readonly sessionHostId: string;
}): RequestedChat | null {
  const { epicId, focusArtifactId, focusedAt, requestKey } = args;
  if (
    focusArtifactId === undefined ||
    requestKey === null ||
    args.requestRetired
  ) {
    return null;
  }
  const mark = readOptionalFocusRequest({
    epicId,
    artifactId: focusArtifactId,
    focusedAt,
  });
  const missing =
    args.chatRecordsAnswered &&
    (mark !== null || args.artifactsAnswered) &&
    !args.records.some((record) => record.id === focusArtifactId);
  return {
    key: `${requestKey}|${args.returnSeq ?? ""}`,
    chatId: missing ? focusArtifactId : null,
    hostId: mark?.boundHostId ?? args.sessionHostId,
    optional: mark !== null,
  };
}

/**
 * Whether a landing with nothing on its canvas yet waits for the chat of an
 * optional request, which may name none: for the task's chat list, then for
 * the read by id.
 */
function optionalRequestHoldsLanding(args: {
  readonly landingAwaitsFirstRecords: boolean;
  readonly epicId: string;
  readonly focusArtifactId: string | undefined;
  readonly focusedAt: number | undefined;
  readonly requestRetired: boolean;
  readonly awaitsRequestedChat: boolean;
  readonly chatRecordsAnswered: boolean;
  readonly chatRecordListFailed: boolean;
}): boolean {
  const { epicId, focusArtifactId, focusedAt } = args;
  const awaitsList = !args.chatRecordsAnswered && !args.chatRecordListFailed;
  return (
    args.landingAwaitsFirstRecords &&
    focusArtifactId !== undefined &&
    !args.requestRetired &&
    (args.awaitsRequestedChat || awaitsList) &&
    readOptionalFocusRequest({
      epicId,
      artifactId: focusArtifactId,
      focusedAt,
    }) !== null
  );
}

/**
 * Has the tab's empty canvas show that it is loading while the landing waits
 * for the request `requestKey`, at most {@link CHAT_ANSWER_WAIT_MS} from when
 * it first waited: a list slower than that leaves the person the opener, and a
 * wait that begins again later does not take it back. The hold shows in the
 * frame it begins, and ends beside the landing it was for: ended any earlier,
 * the opener would show for a frame before what the landing opens.
 */
function useHeldLanding(
  tabId: string,
  requestKey: string | null,
  waits: boolean,
): void {
  const [heldFor, setHeldFor] = useState<string | null>(null);
  if (waits && heldFor !== requestKey) setHeldFor(requestKey);
  const late = useLoadDeadline(
    heldFor === requestKey ? requestKey : null,
    CHAT_ANSWER_WAIT_MS,
  );
  const held = waits && !late;
  useLayoutEffect(() => {
    if (held) setLandingHeld(tabId, true);
  }, [tabId, held]);
  useEffect(() => {
    if (!held) setLandingHeld(tabId, false);
  }, [tabId, held]);
  useEffect(() => () => setLandingHeld(tabId, false), [tabId]);
}

/**
 * The artifact the route still asks for. An optional request the task's
 * records do not answer, on the host the request names when it names one, is
 * over once nothing waits for its chat either, and the tab lands as it would
 * have without it. One the person has retired stays a request, so it spends
 * its key.
 */
function awaitedFocusArtifactId(args: {
  readonly epicId: string;
  readonly focusArtifactId: string | undefined;
  readonly focusedAt: number | undefined;
  readonly requestRetired: boolean;
  readonly chatRecordsAnswered: boolean;
  readonly awaitsRequestedChat: boolean;
  readonly records: ReadonlyArray<{
    readonly id: string;
    readonly hostId: string;
  }>;
}): string | undefined {
  const { focusArtifactId } = args;
  if (focusArtifactId === undefined) return undefined;
  if (!args.chatRecordsAnswered || args.requestRetired) return focusArtifactId;
  const mark = readOptionalFocusRequest({
    epicId: args.epicId,
    artifactId: focusArtifactId,
    focusedAt: args.focusedAt,
  });
  if (mark === null) return focusArtifactId;
  const held = args.records.some(
    (record) =>
      record.id === focusArtifactId &&
      (mark.boundHostId === null || record.hostId === mark.boundHostId),
  );
  return held || args.awaitsRequestedChat ? focusArtifactId : undefined;
}

/**
 * The host a bound optional request (a review decision's terminal sender) must
 * be answered on: only a chat of that id on that host answers it, while the
 * chat list is still answering as well as after. `null` for any other request.
 */
function boundHostOfRequest(
  epicId: string,
  artifactId: string | undefined,
  focusedAt: number | undefined,
): string | null {
  if (artifactId === undefined) return null;
  return (
    readOptionalFocusRequest({ epicId, artifactId, focusedAt })?.boundHostId ??
    null
  );
}

/**
 * Whether every chat a landing may choose has been heard of: this device's
 * chat records, and the chats only the cloud lists, a collaborator's above
 * all. The cloud list is waited for only when the records hold no chat a
 * landing may open (`hasLandingChat`, read only once the rest leaves it to
 * decide): the viewer's own chat wins whatever that list says.
 */
function areLandingChatsAnswered(args: {
  readonly chatRecordListAuthoritative: boolean;
  readonly hasLandingChat: () => boolean;
  readonly cloudChats: {
    readonly isEnabled: boolean;
    readonly isSuccess: boolean;
    readonly isError: boolean;
  };
  readonly poolLandingAnswered: boolean | undefined;
}): boolean {
  const {
    chatRecordListAuthoritative,
    hasLandingChat,
    cloudChats,
    poolLandingAnswered,
  } = args;
  if (!chatRecordListAuthoritative) return false;
  if (poolLandingAnswered !== undefined) return poolLandingAnswered;
  if (!cloudChats.isEnabled || cloudChats.isSuccess || cloudChats.isError)
    return true;
  return hasLandingChat();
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

function useLandingDirectory(): HostDirectoryService | null {
  return useHostBinding()?.directory ?? null;
}

/** The task's records a landing reads: its chats, and which have a saved copy. */
type LandingChatRecords = Pick<OpenEpicState, "chats" | "chatRecordRefs"> &
  PublishedChatRecords;

/** What a landing reads to choose how a chat opens. */
interface LandingSession extends LandingChatRecords {
  readonly epicId: string;
  readonly sessionHostId: string | null;
  readonly directory: HostDirectoryService | null;
}

/**
 * A chat record's tile in a pool-served task: bound to its owner while the
 * owner is live here, its published copy otherwise. `null` outside the pool,
 * and for a record that is not a chat or whose chat has no known owner.
 */
function poolChatLandingTileRef(
  record: {
    readonly id: string;
    readonly type: string;
    readonly name: string;
    readonly hostId: string;
  },
  ownerUserId: string | null,
  session: LandingSession,
): RequestedChatTile | null {
  if (
    session.sessionHostId !== POOL_HOST_ID ||
    record.type !== "chat" ||
    ownerUserId === null
  )
    return null;
  return makeChatOpenTileRef({
    taskId: session.epicId,
    chatId: record.id,
    ownerHostId: record.hostId,
    ownerUserId,
    ownerIsUnreachable:
      record.hostId === POOL_HOST_ID ||
      !cloudChatOpensLive(readHostDirectoryEntry(record.hostId)),
    ownerRefusesStore: false,
    ownerPoolState:
      publishedChatOwner(session, session.sessionHostId, {
        chatId: record.id,
        hostId: record.hostId,
        userId: ownerUserId,
      }) === null
        ? "legacy"
        : readChatOwnerPoolState(record.hostId, session.directory),
    name: record.name,
    sessionHostId: POOL_HOST_ID,
  });
}

/**
 * Bind a live chat to its owner, and read a published copy on the session host.
 * A cloud row's tile comes with the row's owner.
 */
function landingTileRef(
  landing: AutoOpenLanding<CloudChatSummary>,
  session: LandingSession,
): RequestedChatTile {
  if (landing.kind === "record")
    // A record is found by its id alone, which another person's chat can share.
    return recordTile(
      landing.record,
      recordedChatOwner(session, landing.record),
      session,
    );
  const { chat } = landing;
  const name = displayTitle(chat.title ?? "", statedChatTitleKind(chat));
  // Read as the landing opens: the owner can come or go while the lists are
  // still answering.
  return (
    poolChatOpenerRef({ chat, name, directory: session.directory }) ??
    makeCloudChatOpenTileRef({
      chat,
      name,
      opensLive:
        chat.ownerHostId !== POOL_HOST_ID &&
        cloudChatOpensLive(readHostDirectoryEntry(chat.ownerHostId)),
    })
  );
}

/** The tile of a record, whose chat is `ownerUserId`'s where it is known. */
function recordTile(
  record: AutoOpenTarget,
  ownerUserId: string | null,
  session: LandingSession,
): RequestedChatTile {
  const poolTile = poolChatLandingTileRef(record, ownerUserId, session);
  if (poolTile !== null) return poolTile;
  const publishedOwner =
    record.type === "chat" &&
    Object.hasOwn(session.chats.byId, record.id) &&
    session.chats.byId[record.id].hostId === record.hostId
      ? publishedChatOwner(session, session.sessionHostId, {
          chatId: record.id,
          hostId: record.hostId,
          userId: ownerUserId,
        })
      : null;
  return {
    node: {
      ...record,
      instanceId: uuidv4(),
      ...(publishedOwner === null ? {} : { ownerUserId: publishedOwner }),
    },
    chatOwnerUserId: ownerUserId,
  };
}

/**
 * The tile of the chat a link named by its second cloud id. The row the task
 * lists under the first one can be another chat, and where it is another
 * owner's the link opens the copy.
 */
function continuedChatTile(
  chat: ContinuedChat,
  session: LandingSession,
): RequestedChatTile {
  const { chatId, hostId, ownerUserId } = chat;
  const name = displayTitle(continuedChatTitle(session, chat) ?? "", "chat");
  const record = { id: chatId, type: "chat", name, hostId } as const;
  const tile = recordTile(record, ownerUserId, session);
  return {
    ...tile,
    asksCopy: tile.asksCopy === true || isListedAsAnothers(session, chat),
    publication: publicationOf(chat),
  };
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
  signals: {
    readonly lastIntentSeq: number;
    /** The latest return to this route's own request. */
    readonly lastReturnSeq: number;
  },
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

/** What decides whether the landing stands down before it resolves. */
interface LegacyAutoOpenSuppression {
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
   * Whether the canvas has no layout, or still the empty opener pane seeded
   * in its place. The nested-route effect writes that pane into the URL, so
   * the route names a target nobody chose, or it names a pane of a layout that
   * is gone; neither stands the landing down. Every other empty pane in a
   * route is one the person left empty, and governs as before, as does any
   * target once an explicit request is present.
   */
  readonly landingAwaitsFirstRecords: boolean;
}

/**
 * Whether the legacy auto-open effect should no-op: a committed nested route
 * target already governs focus, or there is nothing to auto-open yet.
 */
function shouldSuppressLegacyAutoOpen(
  args: LegacyAutoOpenSuppression,
): boolean {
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
 * The landing for `landingKey` waits, or waited, on the first openable
 * artifact, and the answer it took, with the index confirmation it took it
 * under, once it took one.
 */
interface FirstOpenableWait {
  readonly landingKey: string;
  readonly adopted: {
    readonly confirmation: string;
    readonly answer: AutoOpenFirstOpenable;
  } | null;
}

/** The landing and the index confirmation an adopted answer is read under. */
interface FirstOpenableReader {
  readonly landingKey: string;
  readonly confirmation: string | null;
}

/** The key one landing spends: see the auto-open effect. */
function landingKeyOf(args: {
  readonly epicId: string;
  readonly agentAnswer: AgentFocusOpen | null;
  readonly routeRequestedArtifactId: string | undefined;
  readonly requestKeyId: string | undefined;
  readonly focusedAt: number | undefined;
}): string {
  const requestId =
    args.agentAnswer === null
      ? args.routeRequestedArtifactId
      : args.requestKeyId;
  return `${args.epicId}|${requestId ?? ""}|${args.focusedAt ?? ""}`;
}

/**
 * `wait` as a run of the landing effect starts: another landing's is
 * dropped, and this one's takes the answer it is offered, once per index
 * confirmation.
 */
function keptFirstOpenableWait(
  wait: FirstOpenableWait | null,
  reader: FirstOpenableReader,
  offered: AutoOpenFirstOpenable | null,
): FirstOpenableWait | null {
  if (wait === null || wait.landingKey !== reader.landingKey) return null;
  const { confirmation } = reader;
  if (offered === null || confirmation === null) return wait;
  if (wait.adopted?.confirmation === confirmation) return wait;
  return {
    landingKey: reader.landingKey,
    adopted: { confirmation, answer: offered },
  };
}

/**
 * The answer the landing reads: the one it took under the confirmation still
 * in force, else the one offered. A new confirmation asks afresh, as the
 * question gate does.
 */
function adoptedFirstOpenable(
  wait: FirstOpenableWait | null,
  reader: FirstOpenableReader,
  offered: AutoOpenFirstOpenable | null,
): AutoOpenFirstOpenable | null {
  if (
    wait === null ||
    wait.landingKey !== reader.landingKey ||
    wait.adopted === null ||
    wait.adopted.confirmation !== reader.confirmation
  ) {
    return offered;
  }
  return wait.adopted.answer;
}

/**
 * Whether the first openable artifact is asked for in this render: the landing
 * effect's last run ended waiting on it, and this render's inputs still lead
 * there - past the gates that run before the landing resolves, and through
 * the resolver itself with the answer withheld.
 */
function landingAsksFirstOpenable(args: {
  readonly asking: boolean;
  readonly gates: {
    readonly snapshotLoaded: boolean;
    readonly awaitingAutomaticPlacement: boolean;
    readonly agentRequestHoldsLanding: boolean;
    readonly suppression: LegacyAutoOpenSuppression;
    readonly canvasHoldsTiles: boolean;
  };
  /** Read only once the gates pass. */
  readonly landing: () => LandingReachInputs;
}): boolean {
  const { asking, gates } = args;
  if (!asking) return false;
  if (
    !gates.snapshotLoaded ||
    gates.awaitingAutomaticPlacement ||
    gates.agentRequestHoldsLanding
  )
    return false;
  if (shouldSuppressLegacyAutoOpen(gates.suppression)) return false;
  const inputs = args.landing();
  // A landing with no explicit request stands down on a canvas with tiles.
  if (gates.canvasHoldsTiles && inputs.requestedArtifactId === undefined) {
    return false;
  }
  return landingReachesFirstOpenable(inputs);
}

/** What a landing chooses among, read from the task as the landing reads it. */
function landingChoices(args: {
  readonly epicState: OpenEpicState;
  /** The task's records with the artifacts its index pins. */
  readonly landingRecords: ReadonlyArray<AutoOpenRecord>;
  /** The task's own records. */
  readonly records: ReadonlyArray<AutoOpenRecord>;
  readonly hasExplicitFocus: boolean;
  readonly landingChatsAnswered: boolean;
  readonly cloudChatList:
    | { readonly chats: readonly CloudChatSummaryV13[] }
    | undefined;
  readonly sessionHostId: string | null;
}): {
  readonly candidates: ReadonlyArray<AutoOpenRecord>;
  readonly chats: AutoOpenLandingChats<CloudChatSummary> | null;
} {
  const candidates = autoOpenCandidates(
    args.landingRecords,
    args.hasExplicitFocus,
    args.epicState,
    args.sessionHostId,
  );
  return {
    candidates,
    chats: landingChats(
      args.epicState,
      args.landingChatsAnswered,
      landingCloudChatAmong({
        cloudChatList: args.cloudChatList,
        records: args.records,
        candidates,
        epicState: args.epicState,
        laneHostId: args.sessionHostId,
      }),
    ),
  };
}

/**
 * Whether the landing, on this render's inputs, still waits on the first
 * openable artifact: the resolver the auto-open effect runs, read with that
 * answer withheld.
 */
/** What {@link landingReachesFirstOpenable} reads. */
interface LandingReachInputs {
  readonly epicState: OpenEpicState;
  readonly agentTarget: AgentFocusTarget | null;
  readonly landingRecords: ReadonlyArray<AutoOpenRecord>;
  readonly records: ReadonlyArray<AutoOpenRecord>;
  readonly requestedArtifactId: string | undefined;
  readonly requestedBoundHostId: string | null;
  readonly persistedFocus: string | null;
  readonly landingChatsAnswered: boolean;
  readonly cloudChatList:
    | { readonly chats: readonly CloudChatSummaryV13[] }
    | undefined;
  readonly sessionHostId: string | null;
}

function landingReachesFirstOpenable(args: LandingReachInputs): boolean {
  if (args.agentTarget !== null) return false;
  const hasExplicitFocus = args.requestedArtifactId !== undefined;
  const { candidates, chats } = landingChoices({ ...args, hasExplicitFocus });
  const landing = resolveIndexAutoOpenTarget(
    {
      records: candidates,
      request:
        args.requestedArtifactId === undefined
          ? null
          : {
              artifactId: args.requestedArtifactId,
              boundHostId: args.requestedBoundHostId,
            },
      persistedFocus: args.persistedFocus,
      chats,
    },
    { firstOpenable: null },
  );
  return landing?.kind === "awaiting-index";
}

/**
 * What the auto-open effect opens: the address a public-id request was
 * answered with, which need not be in this task's list (another member's
 * chat) and so is not looked up there; else the tile the bare id or the
 * landing resolves to. A task read through the index lane (`index`) can
 * also answer that the landing waits on the lane.
 */
function routeAutoOpenTarget(args: {
  readonly agentTarget: AgentFocusTarget | null;
  readonly records: ReadonlyArray<AutoOpenRecord>;
  /** `null` where the task reads its own artifacts. */
  readonly index: AutoOpenIndexLanding | null;
  readonly focusArtifactId: string | undefined;
  /** The host a bound optional request's chat must be on; see `resolveAutoOpenTarget`. */
  readonly focusBoundHostId: string | null;
  readonly persistedFocus: string | null;
  readonly chats: AutoOpenLandingChats<CloudChatSummary> | null;
  /** The cloud's chats a request may name when no record answers it. */
  readonly requestableCloudChats: readonly CloudChatSummaryV13[];
  readonly session: LandingSession;
  /** The chat the request named by its second cloud id. */
  readonly continued: ContinuedChat | null;
  readonly agentAnswer: AgentFocusOpen | null;
}): RequestedChatTile | AutoOpenAwaitingIndex | null {
  if (args.agentTarget !== null) {
    return {
      node: { ...args.agentTarget, instanceId: uuidv4() },
      chatOwnerUserId: args.agentAnswer?.ownerUserId ?? null,
    };
  }
  const request =
    args.focusArtifactId === undefined
      ? null
      : {
          artifactId: args.focusArtifactId,
          boundHostId: args.focusBoundHostId,
        };
  if (
    args.continued !== null &&
    (args.focusBoundHostId === null ||
      args.focusBoundHostId === args.continued.hostId)
  )
    return continuedChatTile(args.continued, args.session);
  const landing =
    args.index === null
      ? resolveAutoOpenTarget(
          args.records,
          request,
          args.persistedFocus,
          args.chats,
        )
      : resolveIndexAutoOpenTarget(
          {
            records: args.records,
            request,
            persistedFocus: args.persistedFocus,
            chats: args.chats,
          },
          args.index,
        );
  if (landing === null)
    return requestedCloudChatTile(
      args.requestableCloudChats,
      request,
      args.session,
    );
  if (landing.kind === "awaiting-index") return landing;
  return landingTileRef(landing, args.session);
}

/**
 * The tile for the chat a request names among those the cloud lists. A
 * teammate's chat, or one of another computer's, never becomes a record of this
 * one, so its row is all there is to open. A request names a chat by its id
 * alone, so where the rows give that id several owners it opens live at their
 * address and names nobody, and where they give it several computers it opens
 * nothing.
 */
function requestedCloudChatTile(
  chats: readonly CloudChatSummaryV13[],
  request: AutoOpenRequest | null,
  session: LandingSession,
): RequestedChatTile | null {
  if (request === null) return null;
  const { artifactId, boundHostId } = request;
  const named = chats.filter(
    (chat) =>
      chat.identity.chatId === artifactId &&
      (boundHostId === null || chat.ownerHostId === boundHostId),
  );
  const chat = named.at(0);
  if (
    chat === undefined ||
    named.some((other) => other.ownerHostId !== chat.ownerHostId)
  )
    return null;
  if (named.length === 1)
    return landingTileRef({ kind: "cloud-chat", chat }, session);
  return {
    node: {
      id: artifactId,
      instanceId: uuidv4(),
      type: "chat",
      name: displayTitle("", "chat"),
      hostId: chat.ownerHostId,
    },
    chatOwnerUserId: null,
  };
}

const NO_CLOUD_CHATS: readonly CloudChatSummaryV13[] = [];

/**
 * The cloud's chats a request may open, and whether every list that could hold
 * the requested chat has answered.
 */
function requestChatLists(args: {
  readonly chatRecordListAuthoritative: boolean;
  readonly chatRecordListFailed: boolean;
  readonly armChatsSettled: boolean;
  readonly cloudChats: {
    readonly isEnabled: boolean;
    readonly isFetching: boolean;
    readonly isSuccess: boolean;
    readonly isError: boolean;
  };
  readonly cloudChatsCloudAuthorized: boolean;
  readonly cloudChatList:
    | { readonly chats: readonly CloudChatSummaryV13[] }
    | undefined;
  readonly poolServesTask: boolean;
  readonly poolChats: readonly CloudChatSummary[] | null | undefined;
}): {
  readonly requestableCloudChats: readonly CloudChatSummaryV13[];
  readonly chatListsAnswered: boolean;
} {
  // The person's own chat opens from its record, so the cloud's row waits
  // until this computer has said which records it holds.
  if (!args.chatRecordListAuthoritative && !args.chatRecordListFailed) {
    return { requestableCloudChats: NO_CLOUD_CHATS, chatListsAnswered: false };
  }
  const { cloudChats, poolChats } = args;
  const cloudAnswered =
    isCloudChatListSettled(cloudChats, args.cloudChatsCloudAuthorized) &&
    !cloudChats.isFetching;
  const poolAnswered = poolChats !== null && poolChats !== undefined;
  return {
    requestableCloudChats: args.cloudChatList?.chats ?? NO_CLOUD_CHATS,
    chatListsAnswered:
      args.armChatsSettled &&
      (args.poolServesTask ? poolAnswered : cloudAnswered),
  };
}

/**
 * Tells a person whose link named a chat that none of the lists hold. Nothing
 * polls the cloud's list of an open task, so one read before the press is read
 * again first: it may lack a chat made since, now and on every later press.
 */
function useMissingLinkedChatNotice(args: {
  readonly firstIdWaiting: boolean;
  readonly chatListsAnswered: boolean;
  readonly cloudChats: {
    readonly isEnabled: boolean;
    readonly dataUpdatedAt: number;
    readonly errorUpdatedAt: number;
    readonly refetch: (options: {
      readonly cancelRefetch: boolean;
    }) => Promise<unknown>;
  };
  readonly poolServesTask: boolean;
}): (
  epicId: string,
  chatId: string | undefined,
  focusedAt: number | undefined,
) => void {
  const { chatListsAnswered, firstIdWaiting, poolServesTask } = args;
  const { isEnabled, dataUpdatedAt, errorUpdatedAt, refetch } = args.cloudChats;
  const readAt =
    isEnabled && !poolServesTask
      ? Math.max(dataUpdatedAt, errorUpdatedAt)
      : null;
  const reread = useRef<number | null>(null);
  return useCallback(
    (epicId, chatId, focusedAt) => {
      // A chat named by its second id is missing only once that lookup is over.
      if (!chatListsAnswered || firstIdWaiting) return;
      if (chatId === undefined || focusedAt === undefined) return;
      const request = { epicId, chatId, focusedAt };
      if (!hasChatLinkRequest(request)) return;
      if (readAt !== null && readAt < focusedAt) {
        if (reread.current === focusedAt) return;
        reread.current = focusedAt;
        void refetch({ cancelRefetch: false });
        return;
      }
      takeChatLinkRequest(request);
      chatLinkMissingToast.info(
        "This chat couldn't be found in the task. Try the link again.",
      );
    },
    [chatListsAnswered, firstIdWaiting, readAt, refetch],
  );
}

/** Shows the comment a route names: on its artifact, or in the task's panel. */
function showRoutedComment(args: {
  readonly epicId: string;
  readonly tabId: string;
  readonly artifactId: string;
  readonly threadId: string;
  readonly inPlace: boolean;
}): void {
  const { epicId, tabId, artifactId, threadId, inPlace } = args;
  if (!inPlace) {
    useLeftPanelStore.getState().revealCommentsPanel(tabId);
    if (usesModalTaskPanel(tabId)) {
      useLeftPanelStore.getState().setActivePanelId(tabId, "comments");
      useMobileTaskPanelStore.getState().setOpen(tabId, true);
    } else {
      useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, "comments");
    }
  }
  useCommentThreadsStore.getState().setActiveThread(epicId, threadId);
  if (inPlace) {
    useCommentThreadsStore.getState().setFlashThread(epicId, threadId);
    requestCommentThreadAnchorReveal(epicId, artifactId, threadId);
  }
}

/** The route's open, carrying the owner an agent answer verified. */
function routeOpenIntent(
  target: RequestedChatTile,
  tabId: string,
  answer: AgentFocusOpen | null,
): TileOpenIntent {
  const intent = chatTileIntent(target, { tabId }, "single", "deep_link");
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
  if (answer.joinConnection || answer.pendingInstanceId !== undefined)
    return CHAT_OPEN_EXPECTATION_UNCHANGED;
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
  if (answer.pendingInstanceId !== undefined) {
    // One that shows its agent by now, or closed, is decided again.
    return args.readPendingTile(answer) === answer.pendingInstanceId
      ? checkRouteFocusReuse(address, answer, intent, readListed)
      : "retry";
  }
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
  if (listedRefusesNewOpen(readListed(answer)))
    return CHAT_OPEN_EXPECTATION_REFUSED;
  return (
    deferOccupiedChatOpenExpectation(
      address,
      answer.expected,
      answer.askedText,
    ) ?? installChatOpenExpectation(address, answer.expected, answer.askedText)
  );
}

/** The agent an answer opens, as the chip names one. */
function answeredAgentOf(
  epicId: string,
  answer: AgentFocusOpen,
): ReferencedAgent {
  return {
    identity: {
      taskId: epicId,
      chatId: answer.target.id,
      ownerUserId: answer.ownerUserId,
    },
    ownerHostId: answer.target.hostId,
    publicId: answer.publicId,
    title: answer.target.name,
  };
}

function listedRouteAgent(
  handle: OpenEpicStoreHandle,
  epicId: string,
  answer: AgentFocusOpen,
  sessionHostId: string,
) {
  return listedAgentMatchIn(
    handle,
    answeredAgentOf(epicId, answer),
    sessionHostId,
  );
}

interface RoutePlacementDecision {
  readonly epicId: string;
  readonly answer: AgentFocusOpen | null;
  readonly intent: TileOpenIntent;
  readonly readListed: (answer: AgentFocusOpen) => ListedAgentMatch;
  /** Judges what an opened tile shows against the agent, once it shows something. */
  readonly observeOpened: (answer: AgentFocusOpen, instanceId: string) => void;
  /** The agent's own tile open in this tab but showing no agent yet. */
  readonly readPendingTile: (answer: AgentFocusOpen) => string | null;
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

function seededInstance(
  tabId: string,
  previousCanvas: EpicCanvasState | undefined,
) {
  // A remembered bot can have seeded its pane in routeTargetPlaced.
  // An existing selection, including one the person made, owns its strip.
  const seeded = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (!seeded || seeded === previousCanvas) return;
  return getCurrentNestedFocusTarget(seeded)?.tileInstanceId ?? undefined;
}

function routeTargetOpened(placement: TilePlacement): boolean {
  return placement.kind === "created" || placement.kind === "focused-existing";
}

function placeRouteAutoOpen(args: {
  readonly decision: RoutePlacementDecision;
  readonly tabId: string;
  readonly previousCanvas: EpicCanvasState | undefined;
  readonly alreadyActive: boolean;
  readonly refusalNoticeId: string | undefined;
  readonly spend: (applied: boolean) => void;
  readonly open: (intent: TileOpenIntent) => PlacedFocusTarget;
}): string | undefined {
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
    if (keepFocus) {
      spend(decision.answer !== null);
      observePendingTile(decision);
    }
    discardUnplacedChatOpenExpectation(install, TILE_NOT_PLACED);
    return seededInstance(tabId, args.previousCanvas);
  }
  if (decision.answer === null) spend(false);
  const { placement } = placeChatOpenTile(install, () => open(intent));
  if (placement.kind !== "authority-refused") {
    spend(decision.answer !== null && routeTargetOpened(placement));
  }
  if (decision.answer?.joinConnection === true && placement.kind === "created")
    decision.observeOpened(decision.answer, placement.instanceId);
  if (placement.kind === "focused-existing") observePendingTile(decision);
  discardUnplacedChatOpenExpectation(install, placement);
  return placement.kind === "created" ? placement.instanceId : undefined;
}

function observePendingTile({
  answer,
  observeOpened,
}: RoutePlacementDecision): void {
  if (answer?.pendingInstanceId === undefined) return;
  observeOpened(answer, answer.pendingInstanceId);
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

/**
 * Lets the open select the agent's own tile, which shows no agent yet, and
 * nothing else: no surface vouches for that tile, so it is judged once shown.
 */
function withPendingTileAuthority(
  { epicId, intent, readListed, readPendingTile }: RoutePlacementDecision,
  answer: AgentFocusOpen,
  pendingInstanceId: string,
): TileOpenIntent {
  const address = {
    epicId,
    chatId: answer.target.id,
    hostId: answer.target.hostId,
  };
  const token = answer.heldToken ?? null;
  return {
    ...intent,
    addressAuthority: {
      address,
      token,
      focusOnly: true,
      isCurrent: () =>
        (readChatOpenExpectation(address)?.token ?? null) === token,
      allows: (_state, tabId, placement) =>
        placement.kind === "focused-existing" &&
        placement.instanceId === pendingInstanceId &&
        "tabId" in intent.target &&
        intent.target.tabId === tabId &&
        canSpendAgentFocusAnswer(answer.viewerUserId) &&
        readListed(answer) === "same" &&
        readPendingTile(answer) === pendingInstanceId,
    },
  };
}

function withRoutePlacementAuthority(
  args: RoutePlacementDecision & {
    readonly install: ChatOpenExpectationInstall;
  },
): TileOpenIntent {
  const { epicId, answer, intent, install, readListed } = args;
  if (answer === null) return intent;
  if (answer.pendingInstanceId !== undefined) {
    return withPendingTileAuthority(args, answer, answer.pendingInstanceId);
  }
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
        if (placement.kind === "created") return !listedRefusesNewOpen(listed);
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
/**
 * Whether the route's target needs no open: it is already active, or a landing
 * chose a settled bot and seeding the task's bots pane with it placed it
 * (`targetOpenedWithoutTile`).
 */
function routeTargetPlaced(
  args: Parameters<typeof routeTargetActive>[0] & {
    readonly hasExplicitFocus: boolean;
    readonly landingAwaitsFirstRecords: boolean;
    readonly epicState: OpenEpicState;
  },
): boolean {
  if (routeTargetActive(args)) return true;
  return (
    args.agentTarget === null &&
    targetOpenedWithoutTile({
      hasExplicitFocus: args.hasExplicitFocus,
      landingAwaitsFirstRecords: args.landingAwaitsFirstRecords,
      tabId: args.tabId,
      target: args.target,
      epicState: args.epicState,
    })
  );
}

/** An artifact or agent request is open for this route. */
function routeRequestsFocus(
  requestKeyId: string | undefined,
  focusAgentPublicId: string | undefined,
  requestedArtifactId: string | undefined,
): boolean {
  return (
    requestKeyId !== undefined &&
    (focusAgentPublicId !== undefined || requestedArtifactId !== undefined)
  );
}

function routeTargetActive(args: {
  readonly target: RequestedChatTile;
  readonly tabId: string;
  readonly canvas: EpicCanvasState | undefined;
  readonly agentTarget: AgentFocusTarget | null;
  readonly activeArtifactId: string | null;
  readonly activeSatisfiesRequest: boolean;
  /**
   * A bound optional request's host: a same-id tile is active for it only
   * when it is a chat on that host, which `activeSatisfiesRequest` decides.
   */
  readonly boundHostId: string | null;
}): boolean {
  if (args.agentTarget !== null) return args.activeSatisfiesRequest;
  const { target, tabId, canvas } = args;
  if (target.node.type === "chat") {
    // Another person's chat, or one on another computer, can share the id.
    const active =
      canvas === undefined
        ? undefined
        : getCurrentNestedFocusTarget(canvas)?.tileInstanceId;
    return (
      active !== undefined &&
      chatOpensOnTab({ ...target, tabId, fresh: false }, active)
    );
  }
  return (
    args.activeArtifactId === target.node.id &&
    (args.boundHostId === null || args.activeSatisfiesRequest)
  );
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
