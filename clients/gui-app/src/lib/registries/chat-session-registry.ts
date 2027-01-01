import {
  hasReturningOwner,
  canRetryOwnerRead,
  computerReturnPossible,
  markOwnerReadRetried,
} from "@/stores/chats/chat-owner-return";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { useShallow } from "zustand/react/shallow";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { subscribeHostAdmission } from "@/lib/host/host-door-observer";
import { TEAM_MEMBER_REMOVED_FATAL_CODE } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { useChatPeer, type ChatPeerState } from "@/lib/chats/chat-peer-state";
import { usePublishedChatOwner } from "@/lib/chats/published-chat-owner";
import { useRecordHostOlderThanDataRefusal } from "@/hooks/chats/use-host-refuses-epic-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import { isEditableRole } from "@/lib/epic-permissions";
import { useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import {
  hostDoorStateFor,
  useHostDoorState,
} from "@/stores/host/host-door-state-store";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import {
  actingPermissionRole,
  taskRefusesAccess,
} from "@/stores/epics/open-epic/task-access";
import {
  clearChatOwnerRetry,
  holdsPoolReader,
  holdsRefusedReader,
  readChatOwnerRetry,
  recordPoolReader,
} from "@/stores/chats/chat-tile-load-waits";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  ChatStreamClient,
  PoolChatHandshakeChanged,
} from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { PoolChatStreamHandshake } from "@/lib/chats/pool-chat-copy-fallback";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import {
  POOL_HOST_ID,
  type HostKind,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { signInRecoveryForStream } from "@/lib/host/stream-presents-sign-in";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useAuthService, useHostClient } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  hostRefusesEpicStore,
  readHostOlderThanDataRefusalVersion,
} from "@/lib/chats/host-older-than-data-refusals";
import type { AuthService } from "@/lib/auth/auth-service";
import { hostQueryKeys } from "@/lib/query-keys";
import { useOpenSessionPeer } from "@/hooks/host/use-open-session-peer";
import {
  followComputer,
  hostAccessOf,
  noteOpenedRow,
} from "@/lib/host/open-session-connection";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { hostStreamTransportKeyFor } from "@/hooks/host/use-host-stream-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { isLocalHostBootingEntry } from "@/lib/host/transport-key";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { openOwnedDurableStreamClient } from "@/lib/host/owned-durable-stream-client";
import { useChatById, useOpenEpicId } from "@/lib/epic-selectors";
import {
  isEpicParked,
  retryDeferredEpicParks,
  subscribeEpicParking,
} from "@/lib/epics/epic-parking";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  appLogger,
  describeLogError,
  describeLogErrorSummary,
} from "@/lib/logger";
import {
  getChatLiveMove,
  settleChatLiveMoveFromStream,
} from "@/lib/chats/chat-live-move-state";
import { CHAT_MOVE_FAILED } from "@/lib/chats/fatal-close-copy";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  accessRefusesSend,
  connectionChatAccessVerdict,
  effectiveChatAccessVerdict,
  createChatSessionStore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
  type ChatStreamClientFactory,
  type ChatStreamClientHandle,
  type ProductionChatStream,
} from "@/stores/chats/chat-session-store";
import {
  hydrateSkeletonForResume,
  primeDurableSkeletonsForResume,
  shouldLoadDurableSkeletonForResume,
} from "@/stores/chats/skeleton-resume-cache";
import {
  ChatSessionRegistry,
  DEFAULT_CHAT_IDLE_TTL_MS,
  chatCapHasActiveWork,
  type ChatSessionAddress,
} from "@/stores/chats/session-registry";
import {
  BROWSER_STREAM_FLUSH_TIMERS,
  createStreamFlushCoordinator,
} from "@/stores/chats/stream-flush-coordinator";
import { transcriptIndexToOpen } from "@/lib/chats/transcript-index-to-open";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { setEpicChatWorkProbe } from "@/stores/epics/open-epic/session-registry";
import { subscribeAgentActivity } from "@/stores/agent-activity-store";
import { getRetentionProfile } from "@/stores/replica-memory/retention-profile";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  chatPowersIn,
  readChatPowers,
  readChatPowersFacts,
} from "@/lib/bots-in-tasks/use-chat-powers";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import {
  type ChatOpenExpectationEntry,
  isOwnerlessReferenceTile,
  markChatOpenExpectationChecked,
  markChatOpenInstanceMatched,
  readUnconfirmedChatOpenMember,
  useAdmittedChatOpenMember,
  readChatOpenExpectation,
  useChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import {
  noteChatOpenOnItsHost,
  noteHostListRead,
} from "@/lib/chats/chat-continuing-on-host";
import { setMovedChatSessionHooks } from "@/lib/chats/chat-tab-ownership";
import { createManagedDataByteBudget } from "@/stores/replica-memory/managed-data-byte-budget";
import {
  readProcessMemoryRuntime,
  subscribeProcessMemorySettlements,
  subscribeProcessMemoryProvisionalCharges,
} from "@/stores/replica-memory/process-memory-accountant";

const registry = new ChatSessionRegistry({
  idleTtlMs: DEFAULT_CHAT_IDLE_TTL_MS,
  // The shell's retention profile (desktop: `DEFAULT_MAX_WARM_CHAT_SESSIONS`),
  // read on every cap walk so the phone's smaller pool applies whenever its
  // bootstrap selected it.
  maxWarmSessions: () => getRetentionProfile().maxWarmChatSessions,
});

export function readChatOwnerEntry({ epicId, chatId, hostId }: ChatServingKey) {
  return registry.peekOwner(epicId, chatId, hostId);
}

const managedDataByteBudget = createManagedDataByteBudget({
  readAccountedBytes: () =>
    readProcessMemoryRuntime()?.accountant.snapshot().totalChargedBytes ?? null,
  readLimitBytes: () => getRetentionProfile().maxManagedDataBytes,
  evictOldestChat: () => registry.evictOldestEligibleForByteBudget(),
  evictOldestTask: () =>
    getOpenEpicRegistry().evictOldestEligibleForByteBudget(),
  scheduleMicrotask: (callback) => queueMicrotask(callback),
});
let byteGraceTimer: number | null = null;
let byteGraceDeadlineMs: number | null = null;
function scheduleByteGraceWake(): void {
  const deadlineMs = getOpenEpicRegistry().nextByteEvictionGraceDeadlineMs();
  if (deadlineMs === byteGraceDeadlineMs) return;
  if (byteGraceTimer !== null) clearTimeout(byteGraceTimer);
  byteGraceTimer = null;
  byteGraceDeadlineMs = deadlineMs;
  if (deadlineMs === null) return;
  byteGraceTimer = window.setTimeout(
    () => {
      byteGraceTimer = null;
      byteGraceDeadlineMs = null;
      managedDataByteBudget.noteEligibilityChange();
      scheduleByteGraceWake();
    },
    Math.max(0, deadlineMs - performance.now()),
  );
}
subscribeProcessMemorySettlements(() => {
  managedDataByteBudget.noteSettlement();
  scheduleByteGraceWake();
});
subscribeProcessMemoryProvisionalCharges(() => {
  // The budget coalesces a burst into one microtask. Grace eligibility did
  // not change, so avoid scanning task sessions on every hot-doc edit.
  managedDataByteBudget.noteSettlement();
});
registry.subscribe(() => managedDataByteBudget.noteEligibilityChange());
getOpenEpicRegistry().subscribe(() => {
  managedDataByteBudget.noteEligibilityChange();
  scheduleByteGraceWake();
});

// The app normally knows its account before a chat tab mounts. Load its tiny
// set of hinted entries then, off the chat-open path. A slow/missing IndexedDB
// answer can only lose the byte saving; it cannot delay the subscribe.
const initialSkeletonCacheUserId = useAuthStore.getState().profile?.userId;
if (initialSkeletonCacheUserId !== undefined) {
  primeDurableSkeletonsForResume(initialSkeletonCacheUserId);
}
useAuthStore.subscribe((state, previous) => {
  const userId = state.profile?.userId;
  if (userId !== undefined && userId !== previous.profile?.userId) {
    primeDurableSkeletonsForResume(userId);
  }
});

/**
 * Coalesce streamed `blockDelta` events onto the animation frame so a fast
 * turn renders at the display refresh rate instead of once per token - the
 * fix for the renderer heap sawtooth during streaming. One process-wide
 * coordinator serves every chat store: N concurrently-streaming chats share a
 * single rAF tick, a 500ms timeout fallback keeps draining buffers while the
 * window is hidden/minimized (rAF is starved there), and chats whose surfaces
 * are all hidden flush at the slow tier instead of every frame.
 */
const STREAM_FLUSH_COORDINATOR = createStreamFlushCoordinator(
  BROWSER_STREAM_FLUSH_TIMERS,
);
const CHAT_SESSION_SCOPE_SEPARATOR = "\u0000";
const NO_EXPECTATION_SCOPE = "no-expectation";

/** Passed to `reconnectAll` so a hand-driven wake is distinguishable in logs. */
const CHAT_SESSION_WAKE_REASON = "user-retry";

// A computer stream can stay warm after all tiles have moved to the pool.
const computerExpectationReaders = new WeakMap<
  ChatSessionStoreHandle,
  number
>();

type TestChatStreamClientFactory = (
  epicId: string,
  chatId: string,
  callbacks: ProductionChatStream["callbacks"],
  servingHostId: string,
) => ChatStreamClientHandle;

let streamClientFactoryOverride: TestChatStreamClientFactory | null = null;

export function __setChatStreamClientFactoryForTests(
  factory: TestChatStreamClientFactory | null,
): void {
  streamClientFactoryOverride = factory;
}

export function __getChatSessionRegistryForTests(): ChatSessionRegistry {
  return registry;
}

/**
 * The process-wide chat session registry for this window. Used by the
 * agent-activity monitor to aggregate run state across every live chat
 * session.
 */
export function getChatSessionRegistry(): ChatSessionRegistry {
  return registry;
}

/** The mounted `useFollowedChatSessionHandle`s, each a hold on its epic. */
const follows = new Set<{ readonly epicId: string }>();

// The cross-plane wiring for a park verdict, both halves anchored HERE because
// this module is downstream of both: it already imports `epic-parking`, which
// imports the open-epic registry, so it can reach either without closing a
// cycle - and neither of them can reach the chat registry without one.
//
// Registering the probe is what lets `canPark` see a chat holding work before
// the epic-level decision force-disposes it; the subscription is the other half
// and is not optional. A park refused for chat work waits on the OPEN-EPIC
// registry's signal, which an epic with no session entry never emits, so
// without this the refusal is permanent for exactly the epics whose chats
// caused it.
setEpicChatWorkProbe((epicId) => {
  const chats = registry.unsettledWorkForEpic(epicId);
  const followed = [...follows].some((follow) => follow.epicId === epicId);
  return { ...chats, unsettled: chats.unsettled || followed };
});

/**
 * Evicts any cached `CHAT_NOT_VISIBLE` session for `(epicId, chatId, hostId)`
 * (shared or instance-keyed) so moving a bot back onto a host it previously
 * left opens a fresh live `chat.subscribe` instead of reusing a dead handle.
 */
export function evictStaleNotVisibleChatSessions(
  epicId: string,
  chatId: string,
  hostId: string,
): void {
  registry.forceReleaseWhere(
    epicId,
    (entryChatId, entryHostId, handle) =>
      entryChatId === chatId &&
      entryHostId === hostId &&
      handle.store.getState().fatalClose?.code === "CHAT_NOT_VISIBLE",
  );
}

/**
 * Opens the chat's sessions at `hostId` again that an earlier move there
 * closed. Only once the host has taken the new move: before that, it answers
 * that it has no such chat.
 */
export function reopenFailedMoveChatSessions(
  epicId: string,
  chatId: string,
  hostId: string,
): void {
  for (const handle of registry.listHandlesForHost(epicId, hostId)) {
    const session = handle.store.getState();
    if (
      handle.chatId !== chatId ||
      session.fatalClose?.code !== CHAT_MOVE_FAILED
    ) {
      continue;
    }
    try {
      session.retryFromUser();
    } catch (error) {
      // The store is back in its closed state, and the tile offers its retry.
      appLogger.warn("[chat] reopening a moved chat failed", {
        epicId,
        chatId,
        error: describeLogErrorSummary(error),
      });
    }
  }
}

/**
 * Whether `hostId` currently holds a cached session for `(epicId, chatId)`
 * (shared or instance-keyed) that terminated fatally with `CHAT_NOT_VISIBLE`.
 */
export function hasNotVisibleChatSession(
  epicId: string,
  chatId: string,
  hostId: string,
): boolean {
  return registry.hasSessionWhere(
    epicId,
    (entryChatId, entryHostId, handle) =>
      entryChatId === chatId &&
      entryHostId === hostId &&
      handle.store.getState().fatalClose?.code === "CHAT_NOT_VISIBLE",
  );
}

setMovedChatSessionHooks({
  evictStaleNotVisible: evictStaleNotVisibleChatSessions,
  hasNotVisibleSession: hasNotVisibleChatSession,
});

/**
 * The registry reports membership and demand changes. Chat work can
 * settle with only an inner store write, so a registry-only listener
 * can leave a park waiting indefinitely.
 *
 * So watch the stores themselves, rebinding on every membership change because
 * membership is precisely what changes the set of live handles. Firing on
 * every store write is deliberate and cheap: `retryDeferredEpicParks` walks
 * this window's open-tab entries and returns immediately for every epic not
 * sitting on a refused park, which is all of them almost all of the time.
 */
interface ChatStoreWatch {
  unsubscribe: () => void;
  capHasActiveWork: boolean;
}

const chatStoreWatches = new Map<ChatSessionStoreHandle, ChatStoreWatch>();

function refreshChatCapEligibility(
  handle: ChatSessionStoreHandle,
  watch: ChatStoreWatch,
): boolean {
  const next = chatCapHasActiveWork(handle, registry.hostIdForHandle(handle));
  if (next === watch.capHasActiveWork) return false;
  watch.capHasActiveWork = next;
  return true;
}

function rebindChatStoreWatches(): void {
  const live = new Set(registry.listHandles());
  for (const [handle, watch] of Array.from(chatStoreWatches)) {
    if (live.has(handle)) continue;
    watch.unsubscribe();
    chatStoreWatches.delete(handle);
  }
  for (const handle of live) {
    if (chatStoreWatches.has(handle)) continue;
    const watch: ChatStoreWatch = {
      capHasActiveWork: chatCapHasActiveWork(
        handle,
        registry.hostIdForHandle(handle),
      ),
      unsubscribe: () => undefined,
    };
    watch.unsubscribe = handle.store.subscribe((state, previous) => {
      const chat = chatOpenFromItsHost(handle);
      if (chat !== null) noteChatOpenOnItsHost(chat);
      // Only a new outcome on the destination stream can settle this move.
      // A cached failure may belong to an earlier attempt at the same host.
      if (
        (chat !== null &&
          ownerStreamVerdict(previous, undefined) !== "snapshot") ||
        (state.fatalClose?.code === CHAT_MOVE_FAILED &&
          state.fatalClose !== previous.fatalClose)
      ) {
        const move = getChatLiveMove(handle.epicId, handle.chatId);
        if (
          move?.accepted &&
          move.targetHostId === handle.servingHostId &&
          move.targetHostId === registry.hostIdForHandle(handle)
        )
          settleChatLiveMoveFromStream(move, state.fatalClose);
      }
      retryDeferredEpicParks();
      if (refreshChatCapEligibility(handle, watch)) {
        managedDataByteBudget.noteEligibilityChange();
      }
    });
    chatStoreWatches.set(handle, watch);
  }
}

registry.subscribe(() => {
  rebindChatStoreWatches();
  retryDeferredEpicParks();
});
rebindChatStoreWatches();

// Agent turns are reported on a separate stream. A warm chat can become
// evictable when that stream removes its turn without a chat-store write or a
// live epic session to relay the change. Wake the byte budget on that edge.
subscribeAgentActivity(() => {
  let changed = false;
  for (const [handle, watch] of chatStoreWatches) {
    if (refreshChatCapEligibility(handle, watch)) changed = true;
  }
  if (changed) managedDataByteBudget.noteEligibilityChange();
});

export function getChatSessionHandleHostId(
  handle: ChatSessionStoreHandle,
): string | null {
  return registry.hostIdForHandle(handle);
}

export function disposeAllChatSessions(): void {
  registry.disposeAll();
}

/**
 * Renderer parking: a parked epic holds no
 * `chat.subscribe`.
 *
 * Wired here, on the plane that OWNS chat sessions, rather than called from
 * the parking module - so that module stays a near-leaf that knows about
 * visibility, a clock and the epic session registry, and each plane answers
 * for its own subscriptions. It is also what makes the release complete
 * without the tiles' cooperation: a chat tile releasing its lease leaves the
 * session WARM with its websocket open for `DEFAULT_CHAT_IDLE_TTL_MS`, and one
 * surviving subscription keeps the epic visible-leased on the host, which is
 * the whole thing parking exists to end.
 *
 * Module-scoped and never torn down, matching the registry singleton it acts
 * on. `isEpicParked` is re-read rather than trusted from the notification: the
 * signal fires on both edges and only the parked one releases anything.
 */
subscribeEpicParking((epicId) => {
  if (!isEpicParked(epicId)) return;
  dropTileSessionAddresses((_instanceId, entry) => entry.epicId === epicId);
  registry.disposeForEpic(epicId);
});

/**
 * The host a session's chat lives on, for a session that reads it from
 * another: the diff of a published copy the pool serves. Its reason is that
 * host's, not the reading host's.
 */
const sessionChatHostIds = new WeakMap<ChatSessionStoreHandle, string>();

export function noteChatSessionChatHost(
  handle: ChatSessionStoreHandle,
  chatHostId: string,
): void {
  sessionChatHostIds.set(handle, chatHostId);
}

export interface MovedChatSessionReleaseTarget {
  readonly ownerHostId: string;
  readonly canReleaseSession: (
    hostId: string,
    ownerUserId: string | null,
  ) => boolean;
}

/**
 * Ends every session of a moved chat (`targets`: chat to its new computer and
 * eligible origin-session predicate) that reads it from another computer in the
 * moved chat's ownership or lineage: leased, warm, or kept for one tile. A
 * staying third owner's namesake session is left untouched.
 */
export function releaseMovedChatSessions(
  epicId: string,
  targets: ReadonlyMap<string, MovedChatSessionReleaseTarget>,
): void {
  registry.forceReleaseWhere(epicId, (chatId, hostId, session) => {
    const target = targets.get(chatId);
    if (target === undefined) return false;
    const sessionHostId = sessionChatHostIds.get(session) ?? hostId;
    const sessionOwnerUserId =
      session.store.getState().access?.ownerUserId ?? null;
    return (
      sessionHostId !== target.ownerHostId &&
      target.canReleaseSession(sessionHostId, sessionOwnerUserId)
    );
  });
}

/**
 * A chat set aside reads nothing, so every session of it ends when the reason
 * arrives on its task's status lane: leased, warm, or kept for one tile. A
 * surface mounted then ends its own (`useSetAsideChat`); this ends the rest,
 * above all a warm session whose last surface has already gone, whose stream
 * would otherwise stay open until it aged out.
 */
function releaseSetAsideChats(
  handle: OpenEpicStoreHandle,
  state: OpenEpicState,
): void {
  const laneHostId = getEpicSessionHandleHostId(handle);
  registry.forceReleaseWhere(handle.epicId, (chatId, hostId, session) => {
    const chatHostId = sessionChatHostIds.get(session) ?? hostId;
    return (
      chatPowersIn(
        state,
        { chatId, hostId: chatHostId },
        laneHostId,
        readChatPowersFacts(chatId, chatHostId, laneHostId),
      ) === "set-aside"
    );
  });
}

function chatOpenFromItsHost(
  handle: ChatSessionStoreHandle,
): ChatServingKey | null {
  const hostId = registry.hostIdForHandle(handle);
  if (hostId === null || handle.servingHostId !== hostId) return null;
  if (ownerStreamVerdict(handle.store.getState(), undefined) !== "snapshot")
    return null;
  return { epicId: handle.epicId, chatId: handle.chatId, hostId };
}

function noteTaskListRead(task: OpenEpicStoreHandle): void {
  const hostId = getEpicSessionHandleHostId(task);
  if (hostId === null) return;
  const openNow = new Set<string>();
  for (const handle of registry.listHandles()) {
    if (handle.epicId !== task.epicId) continue;
    const chat = chatOpenFromItsHost(handle);
    if (chat?.hostId === hostId) openNow.add(chat.chatId);
  }
  noteHostListRead(hostId, task.epicId, openNow);
}

const openTaskWatches = new Map<OpenEpicStoreHandle, () => void>();

/**
 * A chat asked for before its task could be opened is refused, and its stream
 * waits longer after each refusal. Once the task has loaded, each refused chat
 * asks again at once instead of sitting out that wait: one try, and a further
 * refusal waits as before. A chat still on its first try, one that has loaded
 * and one closed for good are left alone. So is one whose computer never
 * answered: the task can load from elsewhere, which says nothing about it.
 *
 * A session no tile holds asks too: while the task's own screen covers the
 * canvas its chat is one of those, and the tile that comes back joins the
 * stream as it stands.
 */
function retryRefusedChats(epicId: string): void {
  for (const handle of registry.listHandles()) {
    if (handle.epicId !== epicId) continue;
    const state = handle.store.getState();
    if (
      state.snapshotLoaded ||
      state.connectionStatus !== "reconnecting" ||
      !handle.awaitingRetryAfterRefusal?.() ||
      state.fatalClose !== null
    )
      continue;
    askRefusedChatAgain(handle);
  }
}

function askRefusedChatAgain(handle: ChatSessionStoreHandle): boolean {
  try {
    handle.store.getState().retry();
    return true;
  } catch (cause) {
    // The session is back in its closed state, where the tile offers a retry.
    // The other chats, and whatever asked, go on.
    appLogger.warn("[chat-session] asking a refused chat again failed", {
      epicId: handle.epicId,
      chatId: handle.chatId,
      error: describeLogError(cause),
    });
    return false;
  }
}

function returnedChats(
  state: OpenEpicState,
  prior: OpenEpicState,
): { readonly chatId: string; readonly hostId: string }[] {
  return Object.entries(prior.chatRetractions).flatMap(([chatId, byHost]) =>
    Object.entries(byHost).flatMap(([hostId, byOwner]) => {
      const returned = Object.entries(byOwner).some(
        ([ownerUserId, reason]) =>
          reason === "revoked" &&
          chatRetractionReason(state, { chatId, hostId, ownerUserId }) === null,
      );
      return returned ? [{ chatId, hostId }] : [];
    }),
  );
}

/**
 * The host closes a chat's stream for good when access to it goes, and the
 * session can outlast its tile. Once the task lists the chat for this person
 * again, that session asks again, so the tab does not come back to the closed
 * one. What was typed there stays.
 */
function reopenReturnedChats(
  epicId: string,
  state: OpenEpicState,
  prior: OpenEpicState,
): void {
  for (const { chatId, hostId } of returnedChats(state, prior)) {
    for (const handle of registry.listHandlesForHost(epicId, hostId)) {
      if (
        handle.chatId === chatId &&
        handle.store.getState().fatalClose?.code === "CHAT_NOT_VISIBLE"
      ) {
        askRefusedChatAgain(handle);
      }
    }
  }
}

getOpenEpicRegistry().subscribe(() => {
  const live = new Set(getOpenEpicRegistry().liveHandles());
  for (const [handle, unwatch] of Array.from(openTaskWatches)) {
    if (live.has(handle)) continue;
    unwatch();
    openTaskWatches.delete(handle);
  }
  for (const handle of live) {
    if (openTaskWatches.has(handle)) continue;
    const unwatchState = handle.store.subscribe((state, prior) => {
      if (state.chatMigration.result !== prior.chatMigration.result)
        releaseSetAsideChats(handle, state);
      if (state.evictedChatIds !== prior.evictedChatIds)
        noteTaskListRead(handle);
      if (state.snapshotLoaded && !prior.snapshotLoaded)
        retryRefusedChats(handle.epicId);
      if (state.chatRetractions !== prior.chatRetractions)
        reopenReturnedChats(handle.epicId, state, prior);
    });
    // A list that repeats itself changes no state, and is read anew all the same.
    const unwatchList = handle.store
      .getState()
      .chatRecordListAnswerSequence.subscribe(() => noteTaskListRead(handle));
    openTaskWatches.set(handle, () => {
      unwatchState();
      unwatchList();
    });
    if (handle.store.getState().snapshotLoaded)
      retryRefusedChats(handle.epicId);
  }
});

export function useChatSessionHandle(
  chatId: string,
  hostId: string,
  acquisition: boolean | ChatTileSessionAcquisition,
): ChatSessionStoreHandle | null {
  const { binding } = useChatTileSessionBinding(chatId, hostId, acquisition);
  return binding?.handle ?? null;
}

/** The selected prewarm can acquire the shared lease before the task opens. */
export function useChatPrewarmSessionHandle(
  epicId: string,
  chatId: string,
  hostId: string,
  enabled: boolean,
): void {
  useChatSessionHandleInContainer({
    epicId,
    chatId,
    hostId,
    enabled,
    fatalCloseNotification: "raise",
  });
}

/** The binding selected by this mount, even if another mount probes the same tile. */
export function useChatTileSessionBinding(
  chatId: string,
  hostId: string,
  acquisition: boolean | ChatTileSessionAcquisition,
): SelectedChatSessionBinding {
  const epicId = useOpenEpicId();
  const tile: Partial<ChatTileSessionAcquisition> & {
    readonly enabled: boolean;
  } = typeof acquisition === "boolean" ? { enabled: acquisition } : acquisition;
  const { instanceId } = tile;
  // Admitted, confirmed or not: a fresh by-reference instance reads the pool
  // qualified by its drawn owner from placement on.
  const member = useAdmittedChatOpenMember(
    { epicId, chatId, hostId },
    instanceId,
  );
  const ownerUserId = tile.ownerUserId ?? member?.expected.ownerUserId;
  const backgroundRecovery =
    tile.ownerProbe === true || tile.poolRecoveryHandshake !== undefined;
  const tileOverride = tileServingHostOverride(hostId, tile);
  const readerOverride = useReaderServingHostOverride(
    { epicId, chatId, hostId },
    instanceId === undefined,
  );
  const selection = useChatSessionHandleInContainer({
    epicId,
    chatId,
    hostId,
    enabled: tile.enabled,
    fatalCloseNotification: "raise",
    instanceId,
    ownerUserId,
    ownerPoolState: tile.ownerPoolState,
    servingHostOverride: tileOverride ?? readerOverride,
    poolRecoveryHandshake: tile.poolRecoveryHandshake,
    backgroundRecovery,
    ownerProbe: tile.ownerProbe,
    ownerProbeReady: tile.ownerProbeReady,
    holdOwnerReturn: tile.holdOwnerReturn,
  });
  useRecordTileSession(
    epicId,
    instanceId,
    tile.recordedOnceShown === true ||
      (backgroundRecovery && ownerUserId !== undefined)
      ? null
      : selection.binding,
  );
  return selection;
}

/** Records the session a tile has selected, for those who read it from outside. */
export function useRecordTileSession(
  epicId: string,
  instanceId: string | undefined,
  selected: AcquiredChatSessionBinding | null,
): void {
  useLayoutEffect(() => {
    if (instanceId !== undefined && selected !== null) {
      recordTileSessionAddress(epicId, instanceId, selected);
    }
  }, [epicId, instanceId, selected]);
}

/**
 * The last session each chat tile selected, whether shared or instance-keyed.
 * Kept past the tile's unmount, so a tab that replaced the tile can read the
 * session the tile last held. Dropped
 * when the instance leaves every canvas (closed, or retired by a refusal) or
 * its task parks: at most one entry per chat tile on a canvas. A restore that
 * reuses an instance id therefore starts with no entry.
 */
interface TileSessionEntry {
  readonly epicId: string;
  readonly address: ChatSessionAddress;
  readonly sessionGeneration: number;
}
const tileSessionAddresses = new Map<string, TileSessionEntry>();
const tileSessionListeners = new Set<() => void>();
let canvasWatchInstalled = false;

function notifyTileSessionAddresses(): void {
  for (const listener of [...tileSessionListeners]) listener();
}

function sameSessionAddress(
  a: ChatSessionAddress,
  b: ChatSessionAddress,
): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  return a.chatId === b.chatId && a.tileInstanceId === b.tileInstanceId;
}

function recordTileSessionAddress(
  epicId: string,
  instanceId: string,
  binding: AcquiredChatSessionBinding,
): void {
  watchCanvasForTileSessions();
  const { address } = binding;
  const { sessionGeneration } = binding.handle;
  const held = tileSessionAddresses.get(instanceId);
  if (
    held?.sessionGeneration === sessionGeneration &&
    sameSessionAddress(held.address, address)
  )
    return;
  tileSessionAddresses.set(instanceId, { epicId, address, sessionGeneration });
  notifyTileSessionAddresses();
}

function dropTileSessionAddresses(
  drops: (instanceId: string, entry: TileSessionEntry) => boolean,
): void {
  let dropped = false;
  for (const [instanceId, entry] of tileSessionAddresses) {
    if (!drops(instanceId, entry)) continue;
    tileSessionAddresses.delete(instanceId);
    dropped = true;
  }
  if (dropped) notifyTileSessionAddresses();
}

/**
 * Drops the record of every instance that has left every canvas. Installed
 * once, by the first record before it is stored, and never removed, so no
 * record is ever held unwatched; importing the registry subscribes to nothing.
 */
function watchCanvasForTileSessions(): void {
  if (canvasWatchInstalled) return;
  canvasWatchInstalled = true;
  useEpicCanvasStore.subscribe((state) => {
    if (tileSessionAddresses.size === 0) return;
    const onCanvas = (instanceId: string): boolean =>
      Object.values(state.canvasByTabId).some(
        (canvas) => canvas?.tilesByInstanceId[instanceId] !== undefined,
      );
    dropTileSessionAddresses((instanceId) => !onCanvas(instanceId));
  });
}

function subscribeTileSessionAddresses(listener: () => void): () => void {
  tileSessionListeners.add(listener);
  return () => {
    tileSessionListeners.delete(listener);
  };
}

/**
 * The key of the session a chat tile's binding selected, read from the
 * binding itself: its own session's key, or the chat's shared one. Null
 * until the tile's binding has selected one.
 */
export function useTileSessionAddress(
  instanceId: string,
): ChatSessionAddress | null {
  return useSyncExternalStore(
    subscribeTileSessionAddresses,
    () => tileSessionAddresses.get(instanceId)?.address ?? null,
  );
}

/**
 * Whether a tile of the chat is on a canvas now: a session kept warm after
 * its last tile closed does not count.
 */
export function useChatHasOpenTile(epicId: string, chatId: string): boolean {
  return useSyncExternalStore(subscribeTileSessionAddresses, () =>
    [...tileSessionAddresses.values()].some(
      (entry) =>
        entry.epicId === epicId &&
        (typeof entry.address === "string"
          ? entry.address
          : entry.address.chatId) === chatId,
    ),
  );
}

/**
 * Whether `handle` is still the session registered at `address` for `epicId`
 * on `hostId`, built under exactly `expectationToken` (null: none). Proof made
 * on a session holds only while both do: a rebuilt, evicted or re-scoped
 * session is another session.
 */
export function chatTileSessionStillServes(input: {
  readonly epicId: string;
  readonly address: ChatSessionAddress;
  readonly hostId: string;
  readonly handle: ChatSessionStoreHandle;
  readonly expectationToken: string | null;
}): boolean {
  const { epicId, address, hostId, handle, expectationToken } = input;
  return (
    registry.peek(epicId, address, hostId) === handle &&
    scopeStatesExpectation(
      registry.peekScopeKey(epicId, address, hostId),
      expectationToken,
    )
  );
}

/** Called when a chat session is created, rebuilt or disposed. */
export function subscribeChatSessionRegistry(listener: () => void): () => void {
  return registry.subscribe(listener);
}

function tileServingHostOverride(
  hostId: string,
  tile: Pick<
    ChatTileSessionAcquisition,
    "ownerProbe" | "poolRecoveryHandshake"
  >,
): string | undefined {
  if (tile.ownerProbe === true) return hostId;
  return tile.poolRecoveryHandshake === undefined ? undefined : POOL_HOST_ID;
}

const NO_CHAT: ChatServingKey = { hostId: "", epicId: "", chatId: "" };

/**
 * A reader that is no chat tile (a diff, a child's request) has no owner key of
 * its own: while the chat's host is away or has dropped the chat, it reads the
 * copy in Traycer cloud, if there is one.
 */
function useReaderServingHostOverride(
  chat: ChatServingKey,
  reads: boolean,
): string | undefined {
  const { epicId, chatId, hostId } = chat;
  const { state } = useChatPeer(reads ? chat : NO_CHAT);
  const record = useChatById(reads ? chatId : null);
  const publishedOwner = usePublishedChatOwner(epicId, {
    chatId,
    hostId,
    userId: record?.hostId === hostId ? record.userId : null,
  });
  return (state === "offline" || state === "dropped") && publishedOwner !== null
    ? POOL_HOST_ID
    : undefined;
}

interface ChatTileSessionAcquisition {
  readonly enabled: boolean;
  readonly instanceId: string;
  readonly ownerUserId: string | undefined;
  readonly ownerPoolState?: ChatPeerState;
  readonly ownerProbe?: boolean;
  /** The actual ready lease while composition keeps the visible route held. */
  readonly ownerProbeReady?: boolean;
  readonly holdOwnerReturn?: boolean;
  /** The tile shows the session later, and records it itself then. */
  readonly recordedOnceShown?: boolean;
  readonly poolRecoveryHandshake?: PoolChatStreamHandshake;
}

/** Keep a pool view while an admitted owner proves it can serve this chat. */
function useChatSessionHandleInContainer(
  input: ChatSessionBindingInput,
): SelectedChatSessionBinding {
  const { hostId, enabled } = input;
  const owner = input.ownerPoolState ?? "legacy";
  const runtime = useChatSessionRuntime();
  const [phase, setPhase] = useState<ChatRoutePhase>(() => {
    if (owner === "legacy" || input.instanceId === undefined) return "initial";
    if (retainedPoolSelection(input, runtime.userId)) return "pool";
    const prior = registry.peek(
      input.epicId,
      {
        chatId: input.chatId,
        tileInstanceId: input.instanceId,
      },
      hostId,
    );
    return prior?.servingHostId === POOL_HOST_ID ? "pool" : "initial";
  });
  const heldOnPool = holdsPoolView(phase, owner);
  const ownerBinding = usePrimaryChatSessionBinding(
    ownerSessionInput(input, owner, phase, heldOnPool),
    runtime,
  );
  const ownerCandidate = ownerBinding.binding;
  const ownerHandle =
    ownerCandidate?.servingHostId === hostId ? ownerCandidate.handle : null;
  useReturningOwnerRead({
    epicId: input.epicId,
    chatId: input.chatId,
    userId: runtime.userId,
    pool: phase === "pool",
    owner,
    leaseReady: ownerBinding.leaseReady,
    hostId,
    handle: ownerHandle,
    ownerUserId: input.ownerUserId,
  });
  const ownerVerdict = useOwnerStreamVerdict(
    owner === "legacy" && input.ownerProbe !== true ? null : ownerHandle,
    runtime.userId,
    input.ownerUserId,
  );
  const hostCannotOpen = useOwnerCannotOpen(
    ownerHandle,
    ownerAnswerStands(phase, owner),
    input,
  );
  const { usePool, nextPhase } = selectChatSessionRoute({
    owner,
    ownerVerdict,
    phase,
    heldOnPool,
    holdOwnerReturn: input.holdOwnerReturn === true,
    hostCannotOpen,
  });
  useRememberChatReader(
    input,
    runtime.userId,
    ownerVerdict,
    usePool && nextPhase === "pool",
  );
  const poolEntry = useHostDirectoryEntry(usePool ? POOL_HOST_ID : null);
  const poolBinding = useChatSessionBinding(
    { ...input, enabled: enabled && usePool },
    {
      servingHostId: POOL_HOST_ID,
      hostEntry: poolEntry,
      expectedRestart: false,
    },
    runtime,
  );
  const settledPhase = usePhaseWithoutCopy(
    nextPhase,
    hostCannotOpen,
    poolBinding.binding,
  );
  if (settledPhase !== phase) setPhase(settledPhase);
  const selected = usePool ? poolBinding : ownerBinding;
  const hostRefuses = useChatSessionFact(ownerHandle, hostRefusesChat);
  // The selected reader may still be the pool while the owner answers.
  const ownerRead = useCopyOwnerRead(ownerHandle, enabled);
  const retryRefusedOwner = useOwnerProbeStoreRefusal({
    hostId,
    epicId: input.epicId,
    hostVersion: ownerBinding.hostVersion,
    handle: ownerHandle,
    verdict: ownerVerdict,
    observing: usePool || input.ownerProbe === true,
    clearOnSnapshot: true,
    refusedCopyInstanceId: input.instanceId,
    recoveryReader: selected.binding,
  });
  const reacquireOwner = ownerBinding.reacquire;
  const expectedOwner = input.ownerUserId;
  const retryOwnerProbe = useCallback(() => {
    if (retryRefusedOwner !== null) {
      const lease = useSelectionAuthorityStore
        .getState()
        .leases.find((item) => item.hostId === hostId);
      if (lease?.status === "ready") retryRefusedOwner();
      return;
    }
    retryUnresolvedChatOwnerProbe(ownerHandle, expectedOwner, reacquireOwner);
  }, [hostId, ownerHandle, expectedOwner, reacquireOwner, retryRefusedOwner]);
  return {
    ...selected,
    ownerVerdict,
    ownerEnabled: ownerBinding.enabled,
    ownerSessionAllowed: ownerBinding.sessionAllowed,
    ownerScope: ownerBinding.hasScope,
    retryComputer: () => {
      if (ownerHandle) {
        ownerHandle.store.getState().retryFromUser();
        return;
      }
      redialHostForRetry(hostId);
      reacquireOwner();
    },
    ownerHandle,
    hostRefuses,
    hostCannotOpen,
    ownerRead,
    retryOwnerProbe:
      expectedOwner !== undefined &&
      (input.ownerProbe === true || (usePool && enabled))
        ? retryOwnerProbe
        : null,
  };
}

function retainedPoolSelection(
  input: ChatSessionBindingInput,
  viewer: string | null,
): boolean {
  const { epicId, chatId, hostId, instanceId, ownerUserId } = input;
  if (instanceId === undefined || ownerUserId === undefined) return false;
  return holdsPoolReader(
    { epicId, chatId, hostId, instanceId, ownerUserId },
    viewer,
  );
}

function useRememberChatReader(
  input: ChatSessionBindingInput,
  viewer: string | null,
  verdict: OwnerStreamVerdict,
  usePool: boolean,
): void {
  const { epicId, chatId, hostId, instanceId, ownerUserId, enabled } = input;
  useLayoutEffect(() => {
    if (!enabled || viewer === null) return;
    if (instanceId === undefined || ownerUserId === undefined) return;
    const scope = { epicId, chatId, hostId, instanceId, ownerUserId };
    if (usePool) {
      // A standalone renderer has no canvas eviction to end the hold.
      const canvases = useEpicCanvasStore.getState().canvasByTabId;
      if (
        Object.values(canvases).some(
          (canvas) => canvas?.tilesByInstanceId[instanceId] !== undefined,
        )
      ) {
        recordPoolReader(scope, viewer, true);
      }
      return;
    }
    if (verdict !== "snapshot") return;
    recordPoolReader(scope, viewer, false);
    const attempt = readChatOwnerRetry(scope, viewer);
    if (attempt !== null) clearChatOwnerRetry(scope, attempt);
  }, [
    epicId,
    chatId,
    hostId,
    instanceId,
    ownerUserId,
    enabled,
    viewer,
    verdict,
    usePool,
  ]);
}

/** Presentation only. A loaded stream's own permission can outlive the
 * legacy owner fields. Never use a retained answer to permit a send. */
export function useLiveEditorCanWait(
  handle: ChatSessionStoreHandle | null,
): boolean {
  return useChatSessionFact(handle, (state) => {
    if (
      handle === null ||
      !state.snapshotLoaded ||
      state.poolChatIdentityMismatch
    )
      return false;
    const verdict = effectiveChatAccessVerdict(state);
    if (verdict.kind === "refused" || verdict.kind === "inapplicable")
      return false;
    if (state.fatalClose === null && verdict.kind === "allowed") return true;
    return computerReturnPossible(handle, state);
  });
}

export function useComputerReturnPossible(
  handle: ChatSessionStoreHandle | null,
): boolean {
  return useChatSessionFact(
    handle,
    (state) => handle !== null && computerReturnPossible(handle, state),
  );
}

export function useAccessCheckAvailable(
  handle: ChatSessionStoreHandle,
): boolean {
  return useChatSessionFact(
    handle,
    (state) =>
      state.fatalClose?.code === "EPIC_ACCESS_DENIED" &&
      handle.servingHostId !== undefined &&
      handle.servingHostId !== POOL_HOST_ID &&
      canRetryOwnerRead(handle, state),
  );
}

// Subscribe at the close itself. Waiting for a render can miss an admission
// made in the same turn, and an admission before the close proves nothing.
function watchOwnerRefusal(
  handle: ChatSessionStoreHandle,
  hostId: string,
): () => void {
  let stop: (() => void) | null = null;
  const observe = (state: ChatSessionState) => {
    stop?.();
    stop = null;
    if (state.connectionStatus !== "closed") return;
    const access = state.fatalClose?.code === "EPIC_ACCESS_DENIED";
    if (!access && state.fatalClose?.code !== TEAM_MEMBER_REMOVED_FATAL_CODE)
      return;
    if (!hasReturningOwner(handle, state)) return;
    const observed = () =>
      processReleasedHosts.currentInstance(hostId).observed;
    const refusedProcess = observed();
    // The stopping host can still admit a sibling. Only a replacement
    // process, a new ready lease or the person can contradict a task refusal.
    const unsubscribe = subscribeHostAdmission(hostId, () => {
      if (!access) {
        reopenClosedOwnerRead(handle, "check");
        return;
      }
      const admitted = observed();
      if (admitted !== null && admitted !== refusedProcess)
        reopenClosedOwnerRead(handle, "return");
    });
    if (!access) {
      stop = unsubscribe;
      return;
    }
    const onFocus = () => {
      if (isDocumentVisible() && refusedProcess === null && observed() === null)
        reopenClosedOwnerRead(handle, "check");
    };
    window.addEventListener("focus", onFocus);
    const unwatch = subscribeDocumentVisibility(() => {
      if (document.hasFocus()) onFocus();
    });
    stop = () => {
      unsubscribe();
      window.removeEventListener("focus", onFocus);
      unwatch();
    };
  };
  observe(handle.store.getState());
  const dispose = handle.store.subscribe((state, before) => {
    if (
      state.connectionStatus !== before.connectionStatus ||
      state.fatalClose !== before.fatalClose
    )
      observe(state);
  });
  return () => {
    dispose();
    stop?.();
  };
}

function useReturningOwnerRead(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly userId: string | null;
  readonly pool: boolean;
  readonly owner: ChatPeerState;
  readonly leaseReady: boolean;
  readonly hostId: string;
  readonly handle: ChatSessionStoreHandle | null;
  readonly ownerUserId: string | undefined;
}): void {
  const { pool, owner, hostId, handle, ownerUserId } = input;
  const ready = owner === "ready" || (owner === "legacy" && input.leaseReady);
  const current =
    ready && (ownerUserId === undefined || ownerUserId === handle?.userId)
      ? handle
      : null;
  // A newly ready binding can find a closed warm handle, even when this
  // tile missed the entire outage. A late answer from the old subscription
  // counts for that return only until its first fresh snapshot.
  // The pool can release the owner binding for the entire outage. Remember
  // which chat lost its lease until its owner handle is reacquired.
  const { epicId, chatId, userId } = input;
  const close = useChatSessionValue(
    current,
    (state) => {
      if (state.connectionStatus !== "closed") return null;
      return state.fatalClose?.code === "EPIC_ACCESS_DENIED"
        ? "denied"
        : "other";
    },
    null,
  );
  const denied = close === "denied";
  const editable = useMaybeEpicStoreWhen(
    (task) => (task.epicId === epicId ? taskAllowsChatCheck(task) : null),
    null,
    denied,
  );
  const door = useHostDoorState(denied ? hostId : null);
  const waiting = useRef<{ scope: string; signal: "return" | "check" } | null>(
    null,
  );
  useEffect(() => {
    const scope = JSON.stringify([epicId, chatId, hostId, userId, ownerUserId]);
    if (!ready) {
      waiting.current = { scope, signal: "return" };
      return;
    }
    if (waiting.current?.scope !== scope) waiting.current = null;
    if (current === null) return;
    if (!denied) {
      waiting.current = null;
      return;
    }
    // The replacement computer can admit us before the task restores its
    // editable role. Keep that check until both answers permit a new read.
    if (editable === false) {
      waiting.current ??= { scope, signal: "check" };
      return;
    }
    if (waiting.current === null || door !== null) return;
    if (waiting.current.signal === "check" && editable !== true) return;
    const { signal } = waiting.current;
    waiting.current = null;
    reopenClosedOwnerRead(current, signal);
  }, [
    current,
    ready,
    epicId,
    chatId,
    hostId,
    userId,
    ownerUserId,
    denied,
    editable,
    door,
  ]);
  const returningBaseline = useRef<number | null>(null);
  useEffect(() => {
    const state = current?.store.getState();
    returningBaseline.current =
      state !== undefined &&
      (pool ||
        state.connectionStatus !== "open" ||
        state.transcriptBaselineEpoch !== state.connectionEpoch)
        ? state.transcriptBaselineEpoch
        : null;
  }, [current, pool]);
  const closed = close !== null;
  useEffect(() => {
    if (current !== null) return watchOwnerRefusal(current, hostId);
  }, [current, hostId]);
  useEffect(() => {
    if (current === null || !closed) return;
    if (
      returningBaseline.current ===
      current.store.getState().transcriptBaselineEpoch
    ) {
      reopenClosedOwnerRead(current, pool ? "pool" : "owner");
    }
  }, [current, closed, pool]);
}

export function retryChatAccess(handle: ChatSessionStoreHandle): void {
  const state = handle.store.getState();
  if (state.fatalClose?.code === "EPIC_ACCESS_DENIED") {
    reopenClosedOwnerRead(handle, "check");
    return;
  }
  if (
    state.isComputerSnapshotHeld() &&
    handle.userId === useAuthStore.getState().profile?.userId
  )
    retryUnresolvedChatOwnerProbe(handle, handle.userId, () => undefined);
}

export function useHeldComputerRead(handle: ChatSessionStoreHandle): boolean {
  return useChatSessionFact(
    handle,
    (state) =>
      state.connectionStatus === "connecting" && state.isComputerSnapshotHeld(),
  );
}

function taskAllowsChatCheck(task: OpenEpicState): boolean {
  return !taskRefusesAccess(task) && isEditableRole(actingPermissionRole(task));
}

function mayCheckChatAccess(handle: ChatSessionStoreHandle): boolean {
  const task = getOpenEpicRegistry().peek(handle.epicId)?.store.getState();
  const hostId = handle.servingHostId;
  return (
    task !== undefined &&
    taskAllowsChatCheck(task) &&
    hostId !== undefined &&
    hostId !== POOL_HOST_ID &&
    hostDoorStateFor(hostId) === null
  );
}

function reopenClosedOwnerRead(
  handle: ChatSessionStoreHandle,
  signal: "pool" | "owner" | "check" | "return",
): void {
  const state = handle.store.getState();
  const code = state.fatalClose?.code;
  const eligible =
    signal === "return"
      ? hasReturningOwner(handle, state)
      : canRetryOwnerRead(handle, state);
  if (code === "EPIC_ACCESS_DENIED") {
    if (
      (signal !== "check" && signal !== "return") ||
      !mayCheckChatAccess(handle)
    )
      return;
  } else if (signal !== "pool" && code !== TEAM_MEMBER_REMOVED_FATAL_CODE)
    return;
  if (
    state.connectionStatus !== "closed" ||
    handle.userId !== useAuthStore.getState().profile?.userId ||
    !eligible ||
    !ownerReadAllowed(handle, getOpenEpicRegistry().peek(handle.epicId)) ||
    !canRestartOwnerRead(state, "automatic")
  )
    return;
  markOwnerReadRetried(handle, state);
  try {
    state.retryAfterComputerReturn();
  } catch (cause) {
    appLogger.warn(
      "[chat-session] reopening a returning computer's chat failed",
      {
        epicId: handle.epicId,
        chatId: handle.chatId,
        error: describeLogError(cause),
      },
    );
  }
}

/** Start a missing or stalled owner read while preserving writes on the live connection. */
function retryUnresolvedChatOwnerProbe(
  handle: ChatSessionStoreHandle | null,
  expectedOwnerUserId: string | undefined,
  reacquire: () => void,
): void {
  if (handle === null) {
    reacquire();
    return;
  }
  const state = handle.store.getState();
  const verdict = ownerStreamVerdict(state, expectedOwnerUserId);
  if (
    (verdict !== "unproven" && !canRetryRefusalOnNewBuild(handle, verdict)) ||
    !ownerReadAllowed(handle, getOpenEpicRegistry().peek(handle.epicId)) ||
    !canRestartOwnerRead(state, "manual")
  ) {
    return;
  }
  state.retryKeepingTranscript();
}

function canRetryRefusalOnNewBuild(
  handle: ChatSessionStoreHandle,
  verdict: OwnerStreamVerdict,
): boolean {
  if (
    typeof verdict !== "object" ||
    verdict.code !== HOST_OLDER_THAN_DATA_FATAL_CODE
  ) {
    return false;
  }
  const refusedVersion = readHostOlderThanDataRefusalVersion(verdict);
  const currentVersion = handle.readServingHostVersion?.() ?? null;
  return (
    refusedVersion !== undefined &&
    currentVersion !== null &&
    currentVersion !== refusedVersion
  );
}

function ownerReadAllowed(
  handle: ChatSessionStoreHandle,
  epic: OpenEpicStoreHandle | null,
): boolean {
  return (
    !isEpicParked(handle.epicId) &&
    (epic?.epicId !== handle.epicId ||
      readChatPowers(epic, handle.chatId, handle.servingHostId ?? null) !==
        "set-aside")
  );
}

function canRestartOwnerRead(
  state: ChatSessionState,
  source: "manual" | "automatic",
): boolean {
  // Only a person's Retry can replace the recovery waiting on its first snapshot.
  const stalledReturn =
    source === "manual" &&
    state.connectionStatus === "connecting" &&
    state.isComputerSnapshotHeld();
  if (
    state.connectionStatus !== "open" &&
    state.connectionStatus !== "closed" &&
    !stalledReturn
  ) {
    return false;
  }
  const { connectionEpoch, pendingActions, acceptedActions } = state;
  if (
    Object.values(pendingActions).some(
      (action) => action.connectionEpoch >= connectionEpoch,
    )
  ) {
    return false;
  }
  // An authoritative snapshot reconciles older sends by message ID. A user
  // row without an action stamp could still be waiting for its dispatch.
  return !state.pendingUserMessages.some(({ clientActionId }) => {
    if (Object.hasOwn(pendingActions, clientActionId)) return false;
    return (
      !Object.hasOwn(acceptedActions, clientActionId) ||
      acceptedActions[clientActionId].connectionEpoch >= connectionEpoch
    );
  });
}

interface OwnerProbeStoreRefusal {
  readonly hostId: string;
  readonly epicId: string;
  readonly hostVersion: string | null;
  readonly handle: ChatSessionStoreHandle | null;
  readonly verdict: OwnerStreamVerdict;
  readonly observing: boolean;
  readonly clearOnSnapshot: boolean;
  readonly refusedCopyInstanceId?: string | undefined;
  /** The mounted pool reader, or the named owner probe mounted by a published copy. */
  readonly recoveryReader?: AcquiredChatSessionBinding | null;
}

function hasOwnerRetryReader(
  input: OwnerProbeStoreRefusal,
  handle: ChatSessionStoreHandle,
): boolean {
  const { refusedCopyInstanceId, recoveryReader, hostId, epicId } = input;
  if (refusedCopyInstanceId === undefined) return false;
  if (recoveryReader === undefined) {
    return holdsRefusedReader(refusedCopyInstanceId, handle.sessionGeneration);
  }
  if (recoveryReader === null) return false;
  const { address, handle: reader } = recoveryReader;
  if (typeof address === "string") {
    return (
      reader === handle &&
      address === handle.chatId &&
      reader.servingHostId === hostId
    );
  }
  return (
    address.tileInstanceId === refusedCopyInstanceId &&
    address.chatId === handle.chatId &&
    reader.userId === handle.userId &&
    reader.servingHostId === POOL_HOST_ID &&
    registry.peek(epicId, address, hostId) === reader
  );
}

function canRetryOwnerIndexRead(
  input: OwnerProbeStoreRefusal,
  handle: ChatSessionStoreHandle,
): boolean {
  const { verdict, hostId, epicId } = input;
  if (
    typeof verdict !== "object" ||
    verdict.code !== "CHAT_INDEX_UNAVAILABLE" ||
    !hasOwnerRetryReader(input, handle)
  ) {
    return false;
  }
  const expectation = readChatOpenExpectation({
    epicId,
    hostId,
    chatId: handle.chatId,
  });
  const hostVersion =
    handle.readServingHostVersion === undefined
      ? input.hostVersion
      : handle.readServingHostVersion();
  return (
    chatTileSessionStillServes({
      epicId,
      hostId,
      address: handle.chatId,
      handle,
      expectationToken: expectation?.token ?? null,
    }) && !hostRefusesEpicStore({ epicId, hostId, hostVersion })
  );
}

export function useOwnerProbeStoreRefusal(
  input: OwnerProbeStoreRefusal,
): (() => void) | null {
  const { hostId, epicId, hostVersion, handle, verdict, observing } = input;
  const epic = useMaybeOpenEpicHandle();
  const retry = useCallback((): boolean => {
    if (handle === null || !ownerReadAllowed(handle, epic)) return false;
    const state = handle.store.getState();
    if (
      state.fatalClose !== verdict ||
      !canRestartOwnerRead(state, "automatic")
    )
      return false;
    return state.retryKeepingTranscript() === true;
  }, [epic, handle, verdict]);
  useRecordHostOlderThanDataRefusal({
    hostId,
    epicId,
    hostVersion,
    fatalClose: typeof verdict === "object" ? verdict : null,
    snapshotLoaded: input.clearOnSnapshot && verdict === "snapshot",
    isLiveSession: observing && handle !== null,
    retry,
  });
  if (!observing || handle === null) return null;
  const mayRetry = () =>
    canRetryRefusalOnNewBuild(handle, verdict) ||
    canRetryOwnerIndexRead(input, handle);
  if (!mayRetry()) return null;
  // The click retries only this close, still owned by the signed-in viewer.
  return () => {
    if (
      useAuthStore.getState().profile?.userId !== handle.userId ||
      !mayRetry()
    )
      return;
    try {
      retry();
    } catch (cause) {
      appLogger.error(
        "[chat] Could not reopen the upgraded computer's chat",
        { hostId, epicId },
        cause,
      );
    }
  };
}

/**
 * `refused`: the copy is shown because the host cannot open the chat now.
 * `no-copy`: the host cannot open it, and the cloud refused its copy.
 */
type ChatRoutePhase = "initial" | "pool" | "owner" | "refused" | "no-copy";

/** Whether the host's last answer holds, with nothing newer known of the host. */
function ownerAnswerStands(
  phase: ChatRoutePhase,
  owner: ChatPeerState,
): boolean {
  return owner === "ready" || (phase === "refused" && owner === "holding");
}

function ownerSessionInput(
  input: ChatSessionBindingInput,
  owner: ChatPeerState,
  phase: ChatRoutePhase,
  heldOnPool: boolean,
): ChatSessionBindingInput {
  const ownerReady =
    ownerAnswerStands(phase, owner) || input.ownerProbeReady === true;
  return {
    ...input,
    enabled: input.enabled && (!heldOnPool || ownerReady),
    ownerProbe: input.ownerProbe === true || heldOnPool,
    servingHostOverride:
      heldOnPool || phase === "owner" || owner === "ready"
        ? input.hostId
        : input.servingHostOverride,
  };
}

function selectChatSessionRoute(input: {
  readonly owner: ChatPeerState;
  readonly ownerVerdict: OwnerStreamVerdict;
  readonly phase: ChatRoutePhase;
  readonly heldOnPool: boolean;
  readonly holdOwnerReturn: boolean;
  readonly hostCannotOpen: boolean;
}): { readonly usePool: boolean; readonly nextPhase: ChatRoutePhase } {
  const { owner, ownerVerdict, phase, heldOnPool, holdOwnerReturn } = input;
  const ownerProven = ownerVerdict === "snapshot";
  // A chat its host refuses for good has the host's own screen.
  const refusedForGood =
    phase === "refused" && !ownerProven && ownerVerdict !== "unproven";
  const returns = ownerProven
    ? owner === "ready" && !holdOwnerReturn
    : refusedForGood && ownerAnswerStands(phase, owner);
  if (heldOnPool && !returns) {
    const refused =
      phase === "refused" && owner !== "offline" && owner !== "dropped";
    return { usePool: true, nextPhase: refused ? "refused" : "pool" };
  }
  if (refusedForGood) return { usePool: false, nextPhase: "owner" };
  if (input.hostCannotOpen && phase !== "no-copy")
    return { usePool: true, nextPhase: "refused" };
  return { usePool: false, nextPhase: ownerProven ? "owner" : phase };
}

function holdsPoolView(phase: ChatRoutePhase, owner: ChatPeerState): boolean {
  return (
    owner !== "legacy" &&
    (phase === "pool" ||
      phase === "refused" ||
      owner === "offline" ||
      owner === "dropped" ||
      (phase === "initial" && owner === "connecting"))
  );
}

/**
 * Whether a chat's host was asked for the chat and says that it cannot open it
 * now. The session goes on asking; nothing of the chat has come from it yet.
 */
function useHostCannotOpen(handle: ChatSessionStoreHandle | null): boolean {
  return useChatSessionFact(handle, cannotOpenYet);
}

function cannotOpenYet(state: ChatSessionState): boolean {
  const code = state.preSnapshotRetries?.code ?? null;
  return (
    !state.snapshotLoaded &&
    (code === "CHAT_EVICTED_UNREACHABLE" || code === "CHAT_OPEN_FAILED")
  );
}

/** {@link useHostCannotOpen} for a chat whose copy a tile can read instead. */
function useOwnerCannotOpen(
  handle: ChatSessionStoreHandle | null,
  answerStands: boolean,
  chat: ChatSessionBindingInput,
): boolean {
  const cannotOpen = useHostCannotOpen(handle);
  return cannotOpen && answerStands && chat.ownerUserId !== undefined;
}

/** {@link useHostCannotOpen} for a chat's session with its own host. */
export function useChatHostCannotOpen(chat: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string | null;
}): boolean {
  const handle = useExistingChatSessionHandle(
    chat.epicId,
    chat.chatId,
    chat.hostId,
  );
  return useHostCannotOpen(
    handle?.servingHostId === chat.hostId ? handle : null,
  );
}

/** `next`, or `no-copy` once the cloud refused the copy the host cannot open. */
function usePhaseWithoutCopy(
  next: ChatRoutePhase,
  hostCannotOpen: boolean,
  copy: AcquiredChatSessionBinding | null,
): ChatRoutePhase {
  const refused = useChatSessionFact(
    copy?.handle ?? null,
    (state) => state.fatalClose !== null,
  );
  return hostCannotOpen && refused ? "no-copy" : next;
}

/** A fact read live from a session, `false` without one. */
function useChatSessionFact(
  handle: ChatSessionStoreHandle | null,
  read: (state: ChatSessionState) => boolean,
): boolean {
  return useChatSessionValue(handle, read, false);
}

function useChatSessionValue<T>(
  handle: ChatSessionStoreHandle | null,
  read: (state: ChatSessionState) => T,
  fallback: T,
): T {
  return useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        handle === null ? () => undefined : handle.store.subscribe(listener),
      [handle],
    ),
    () => (handle === null ? fallback : read(handle.store.getState())),
  );
}

export type CopyOwnerRead = "pending" | "missing" | "unknown";

/** Only the chat's own computer can confirm that its live history is gone. */
function useCopyOwnerRead(
  handle: ChatSessionStoreHandle | null,
  enabled: boolean,
): CopyOwnerRead {
  return useChatSessionValue<CopyOwnerRead>(
    enabled && handle?.servingHostId !== POOL_HOST_ID ? handle : null,
    copyOwnerRead,
    "unknown",
  );
}

function copyOwnerRead(state: ChatSessionState): CopyOwnerRead {
  if (state.fatalClose?.code === "CHAT_NOT_VISIBLE") return "missing";
  if (state.fatalClose !== null || state.connectionStatus === "closed")
    return "unknown";
  return ownerStreamVerdict(state, undefined) === "unproven"
    ? "pending"
    : "unknown";
}

// The existing copy-owner subscription wakes the tile when a pending
// read resolves. Its "unknown" result alone is not proof of a baseline.
export function legacyOwnerBaseline(
  handle: ChatSessionStoreHandle | null,
  read: CopyOwnerRead,
): boolean | "unknown" {
  if (!handle) return "unknown";
  if (read !== "unknown") return false;
  return ownerStreamVerdict(handle.store.getState(), undefined) === "snapshot";
}

type OwnerStreamVerdict =
  | "snapshot"
  | "unproven"
  | "failed"
  | FatalErrorDetails;

export function ownerStreamVerdict(
  state: ChatSessionState,
  expectedOwnerUserId: string | undefined,
): OwnerStreamVerdict {
  if (state.fatalClose !== null) {
    return state.fatalClose.code === HOST_OLDER_THAN_DATA_FATAL_CODE ||
      state.fatalClose.code === "CHAT_INDEX_UNAVAILABLE"
      ? state.fatalClose
      : "failed";
  }
  return state.connectionStatus === "open" &&
    state.snapshotLoaded &&
    state.transcriptBaselineEpoch === state.connectionEpoch &&
    (expectedOwnerUserId === undefined ||
      state.access?.ownerUserId === expectedOwnerUserId)
    ? "snapshot"
    : "unproven";
}

export function useOwnerStreamVerdict(
  handle: ChatSessionStoreHandle | null,
  viewerUserId: string | null,
  expectedOwnerUserId: string | undefined,
): OwnerStreamVerdict {
  return useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        handle === null ? () => undefined : handle.store.subscribe(listener),
      [handle],
    ),
    () => {
      if (handle === null || handle.userId !== viewerUserId) return "unproven";
      return ownerStreamVerdict(handle.store.getState(), expectedOwnerUserId);
    },
  );
}

/**
 * Asks a chat's host again on each session it has refused. One that no tile
 * holds asks too: the tile that comes back joins it as it stands.
 */
export function reopenRefusedChat(chat: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}): boolean {
  let ok = true;
  for (const handle of registry.listHandles()) {
    if (
      handle.epicId !== chat.epicId ||
      handle.chatId !== chat.chatId ||
      handle.servingHostId !== chat.hostId
    )
      continue;
    if (
      hostRefusesChat(handle.store.getState()) &&
      !askRefusedChatAgain(handle)
    )
      ok = false;
  }
  return ok;
}

function hostRefusesChat(state: ChatSessionState): boolean {
  return (
    state.fatalClose !== null ||
    // Kept over a new attempt, so it counts once that attempt has failed too.
    (state.connectionStatus === "reconnecting" && cannotOpenYet(state)) ||
    (state.connectionStatus === "open" &&
      accessRefusesSend(connectionChatAccessVerdict(state)))
  );
}

/**
 * {@link useChatSessionHandle} with the chat's CONTAINER named by the caller
 * instead of read from the open epic.
 *
 * The session, its scope key and its `chat.subscribe` all key on
 * `(epicId, chatId, hostId)`, and nothing below this line reads anything else
 * off the epic: `epicId` is the string the stream opens with and the registry
 * files the session under. A bot's chats live under `task_id = botId` with no
 * epic open anywhere, so the bot tab passes the bot id here and gets the same
 * durable session every chat tile gets. A bot's view says its own
 * failures in the channel or thread, so these sessions raise no "Agent stream
 * closed unexpectedly" notification (`fatalCloseNotification: "silent"`).
 */
export function useChatSessionHandleForContainer(
  epicId: string,
  chatId: string,
  hostId: string,
  enabled: boolean,
): ChatSessionStoreHandle | null {
  const runtime = useChatSessionRuntime();
  return (
    usePrimaryChatSessionBinding(
      { epicId, chatId, hostId, enabled, fatalCloseNotification: "silent" },
      runtime,
    ).binding?.handle ?? null
  );
}

/**
 * The chat's session as the registry holds it now, kept open for as long as
 * the caller is mounted: until then its epic is not parked, however quiet the
 * chat is. It moves to the session that takes an ended one's place, and is
 * `null` while there is none.
 */
export function useFollowedChatSessionHandle(
  epicId: string,
  chatId: string,
  hostId: string,
): ChatSessionStoreHandle | null {
  const runtime = useChatSessionRuntime();
  const { binding, reacquire } = usePrimaryChatSessionBinding(
    { epicId, chatId, hostId, enabled: true, fatalCloseNotification: "silent" },
    runtime,
  );
  const leased = binding?.handle ?? null;
  const current = useExistingChatSessionHandle(epicId, chatId, hostId);
  useEffect(() => {
    if (leased !== null && current !== null && leased !== current) reacquire();
  }, [current, leased, reacquire]);
  useEffect(() => {
    const follow = { epicId };
    follows.add(follow);
    return () => {
      follows.delete(follow);
      retryDeferredEpicParks();
    };
  }, [epicId]);
  return current;
}

export interface AcquiredChatSessionBinding {
  readonly handle: ChatSessionStoreHandle;
  readonly servingHostId: string;
  readonly scopeKey: string;
  readonly address: ChatSessionAddress;
}

interface ChatSessionPeerBinding {
  readonly enabled: boolean;
  readonly sessionAllowed: boolean;
  readonly hasScope: boolean;
  readonly binding: AcquiredChatSessionBinding | null;
  readonly servingHostId: string;
  /** Re-runs this reader's gated acquisition when there is no store to retry. */
  readonly retryAcquisition: () => void;
  readonly reacquire: () => void;
}

interface SelectedChatSessionBinding extends ChatSessionPeerBinding {
  readonly ownerVerdict: OwnerStreamVerdict;
  readonly ownerEnabled: boolean;
  readonly ownerSessionAllowed: boolean;
  readonly ownerScope: boolean;
  readonly retryComputer: () => void;
  /** Only this session can decide access for messages waiting behind a cloud copy. */
  readonly ownerHandle: ChatSessionStoreHandle | null;
  /**
   * The chat's host was asked and refuses it, whether the tile shows the
   * host's session or the copy in Traycer cloud.
   */
  readonly hostRefuses: boolean;
  /** The chat's running host was asked and says that it cannot open it now. */
  readonly hostCannotOpen: boolean;
  readonly ownerRead: CopyOwnerRead;
  readonly retryOwnerProbe: (() => void) | null;
}

interface ChatSessionBindingInput {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly enabled: boolean;
  readonly fatalCloseNotification: "raise" | "silent";
  readonly servingHostOverride?: string | undefined;
  readonly poolRecoveryHandshake?: PoolChatStreamHandshake | undefined;
  readonly backgroundRecovery?: boolean;
  readonly instanceId?: string | undefined;
  readonly ownerUserId?: string | undefined;
  readonly ownerPoolState?: ChatPeerState | undefined;
  readonly ownerProbe?: boolean | undefined;
  readonly ownerProbeReady?: boolean | undefined;
  readonly holdOwnerReturn?: boolean | undefined;
}

function canAcquireChatSession(args: {
  readonly hostEntry: HostDirectoryEntry | null;
  readonly transportKey: string | null;
  readonly expectedRestart: boolean;
}): boolean {
  const { hostEntry, transportKey, expectedRestart } = args;
  return (
    (hostEntry === null ||
      !hostDirectoryEntryNeedsUpdate(hostEntry, MINIMUM_HOST_VERSION)) &&
    (transportKey !== null ||
      isLocalHostBootingEntry(hostEntry) ||
      expectedRestart)
  );
}

function usePrimaryChatSessionBinding(
  input: ChatSessionBindingInput,
  runtime: ChatSessionRuntime,
): ChatSessionPeerBinding & {
  readonly hostVersion: string | null;
  readonly leaseReady: boolean;
} {
  const { hostId, servingHostOverride } = input;
  // The peer that serves this chat's stream: its own host, or the server pool
  // where the reader says so. The registry still files the session under the
  // chat's own host, so every reader finds it wherever it is served from; the
  // transport and the session's scope follow the serving peer, so a change of
  // peer is a fresh subscribe on the other one.
  const servingHostId = servingHostOverride ?? hostId;
  const hostEntry = useHostDirectoryEntry(servingHostId);
  const lease = useHostLease(servingHostId);
  const binding = useChatSessionBinding(
    input,
    {
      servingHostId,
      hostEntry,
      expectedRestart: lease?.status === "restarting-expected",
    },
    runtime,
  );
  return {
    ...binding,
    hostVersion: hostEntry?.version ?? null,
    leaseReady: lease?.status === "ready",
  };
}

interface ChatSessionRuntime {
  readonly authServiceRef: RefObject<AuthService>;
  readonly hostClientRef: RefObject<HostClient<HostRpcRegistry>>;
  readonly userId: string | null;
  readonly openTransport: (
    hostId: string,
  ) => AttributableDurableStreamTransport;
  readonly queryClient: QueryClient;
  readonly requestContextUserId: string | null;
}

function useChatSessionRuntime(): ChatSessionRuntime {
  const globalClient = useHostClient();
  const hostClientRef = useRef(globalClient);
  const authService = useAuthService();
  const authServiceRef = useRef(authService);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  // The session owns the transport and auth/wake recovery until disposal.
  // Closing it on tile unmount would break sends after a warm reopen.
  const openTransport = useDurableStreamTransportFactory();
  const queryClient = useQueryClient();
  const requestContextUserId = useRequestContextUserId(globalClient);
  useEffect(() => {
    authServiceRef.current = authService;
    hostClientRef.current = globalClient;
  }, [authService, globalClient]);
  return {
    authServiceRef,
    hostClientRef,
    userId,
    openTransport,
    queryClient,
    requestContextUserId,
  };
}

/** What a pool open states: the qualifying owner, never the raw tag. */
function poolOpenExpectation(
  ownerUserId: string | undefined,
  fresh: ChatOpenExpectationEntry | null,
): ChatOpenExpectation | null {
  if (ownerUserId === undefined) return null;
  return {
    ownerUserId,
    publicId:
      fresh !== null && fresh.expected.ownerUserId === ownerUserId
        ? fresh.expected.publicId
        : null,
  };
}

/**
 * Whether the pool serves a tile for a stated owner, with a session keyed by
 * the tile instance.
 */
function chatSessionIsTileOwned(
  servingHostId: string | null,
  ownerUserId: string | undefined,
): boolean {
  return servingHostId === POOL_HOST_ID && ownerUserId !== undefined;
}

function isUnqualifiedReferenceOnPool(
  fromPool: boolean,
  ownerUserId: string | undefined,
  instanceId: string | undefined,
): boolean {
  return (
    fromPool &&
    ownerUserId === undefined &&
    instanceId !== undefined &&
    isOwnerlessReferenceTile(instanceId)
  );
}

function chatSessionPeerKeys(
  entry: HostDirectoryEntry | null,
  userId: string | null,
  scope: string | null,
): {
  readonly transportKey: string | null;
  readonly ownerIdentityKey: string | null;
} {
  if (streamClientFactoryOverride !== null) {
    return {
      transportKey: "test-stream-client-factory",
      ownerIdentityKey: "test-stream-client-factory",
    };
  }
  return {
    transportKey: hostStreamTransportKeyFor(entry, userId),
    ownerIdentityKey: scope,
  };
}

/**
 * A message typed under an owner or an access that ended is never sent again
 * by itself. It stays in its chat as "Not sent", to read, copy, edit or send.
 */
function keepSendsOfEndedScope(
  held: ChatSessionStoreHandle | null,
  sameScope: boolean,
): void {
  const userId = useAuthStore.getState().profile?.userId ?? null;
  if (held === null || sameScope || held.userId !== userId) return;
  held.store.getState().keepUnansweredSends();
}

function useChatSessionBinding(
  input: ChatSessionBindingInput,
  peer: {
    readonly servingHostId: string;
    readonly hostEntry: HostDirectoryEntry | null;
    readonly expectedRestart: boolean;
  },
  runtime: ChatSessionRuntime,
): ChatSessionPeerBinding {
  const { epicId, chatId, hostId, enabled, fatalCloseNotification } = input;
  const backgroundRecovery = input.backgroundRecovery === true;
  const { servingHostId, expectedRestart } = peer;
  const {
    authServiceRef,
    hostClientRef,
    userId,
    openTransport,
    queryClient,
    requestContextUserId,
  } = runtime;
  const fromPool = servingHostId === POOL_HOST_ID;
  const recoveryHandshake = input.poolRecoveryHandshake;
  const expectedOwnerUserId = fromPool ? input.ownerUserId : undefined;
  const tileInstanceId = chatSessionIsTileOwned(
    servingHostId,
    input.ownerUserId,
  )
    ? input.instanceId
    : undefined;
  // What an open by address expects this chat to be (memory only). Its token,
  // never the owner, is part of the session's scope, so a new expectation is
  // a fresh subscribe that states it, on whichever peer serves it.
  const expectationToken =
    useChatOpenExpectation({ epicId, chatId, hostId })?.token ?? null;

  const {
    entry: hostEntry,
    scope: openScope,
    access,
  } = useOpenSessionPeer(peer.hostEntry, requestContextUserId);
  const hostEntryRef = useRef(hostEntry);
  useLayoutEffect(() => {
    hostEntryRef.current = hostEntry;
  }, [hostEntry]);
  // Dialability gates acquisition, without changing the scope on reconnect.
  // Another owner or access changes the scope and rebuilds the session; a new
  // registration, key or address of the same computer does not.
  const { transportKey, ownerIdentityKey } = chatSessionPeerKeys(
    hostEntry,
    requestContextUserId,
    openScope,
  );
  // The canonical pool peer is already known to be the pool even while its
  // directory entry is resolving. The arrival of that row is not a new peer.
  const hostKind = fromPool ? "pool" : (hostEntry?.kind ?? null);
  // Whether this chat may hold its session. A dialable host may. So may a host
  // that is coming back, which is what keeps the store and its transcript
  // through a restart while the owned transport re-dials underneath (it reads
  // the endpoint live on every dial): this machine's host in its booting
  // shape, and any host whose lease says `restarting-expected`, a hold the
  // lease's own bounds end. Everything else that nulls `transportKey` still
  // releases: identity loss, a missing entry, and a confirmed refusal with no
  // restart episode vouching for the host. The version floor applies before
  // both restart graces: an older host cannot own a session.
  // A tile an ownerless or role chip placed has no owner to qualify a pool
  // read by, so it never reads the pool, whichever peer it moved to.
  const ownerlessOnPool = isUnqualifiedReferenceOnPool(
    fromPool,
    input.ownerUserId,
    input.instanceId,
  );
  const sessionAllowed =
    ownerIdentityKey !== null &&
    !ownerlessOnPool &&
    canAcquireChatSession({
      hostEntry,
      transportKey,
      expectedRestart,
    });

  // The endpoint and version can change while the same session reconnects.
  const scopeKey =
    ownerIdentityKey === null
      ? null
      : chatSessionScopeKey({
          epicId,
          chatId,
          userId,
          hostId: servingHostId,
          hostKind,
          ownerIdentityKey,
          poolOwnerUserId: expectedOwnerUserId,
          expectationToken,
        });

  const [binding, setBinding] = useReducer(
    (
      _state: AcquiredChatSessionBinding | null,
      next: AcquiredChatSessionBinding | null,
    ) => next,
    null,
  );
  const [acquisitionAttempt, retryAcquire] = useReducer(
    (attempt: number) => attempt + 1,
    0,
  );
  const retryAcquisition = useCallback(() => {
    redialHostForRetry(servingHostId);
    retryAcquire();
  }, [servingHostId]);

  useEffect(() => {
    // Gate the subscribe on the caller's readiness (e.g. the chat record exists
    // in the epic projection). Until then we do not `registry.acquire`, so the
    // `ChatStreamClient` - and its eager `chat.subscribe` - is never constructed
    // and cannot open the epic before the create has seeded it.
    if (!enabled) {
      setBinding(null);
      return;
    }
    if (
      !sessionAllowed ||
      scopeKey === null ||
      hostAccessOf(servingHostId) !== access
    ) {
      setBinding(null);
      return;
    }

    // Admission can replace the entry while keeping its token. Only a new
    // token changes the acquired session's identity.
    const expectation = readChatOpenExpectation({ epicId, chatId, hostId });
    if ((expectation?.token ?? null) !== expectationToken) {
      setBinding(null);
      return;
    }

    // The session OWNS its transport: the factory builds it (socket + auth +
    // wake), and the returned handle's `close()` tears all of it down. Because
    // the registry only closes the handle when it DISPOSES the session (not on
    // tile unmount), the socket stays alive across close -> warm -> reopen, so a
    // revived session is never handed a dead transport. `retry()` re-invokes
    // this factory, rebuilding the transport with live deps.
    // The socket THIS chat's stream rides, captured as the transport is built.
    // A mutable slot rather than a value because `retry()` re-invokes the
    // factory and builds a new one: a wake must reach whichever socket is
    // current, not the one that existed when the session was first opened.
    // `null` until the first build, and on the override path, where no
    // transport of ours exists to wake.
    let boundStreamClient: IHostStreamClient<HostStreamRpcRegistry> | null =
      null;
    // The socket of the transcript window opened beside the session's own,
    // which a wake reaches too.
    let windowStreamClient: IHostStreamClient<HostStreamRpcRegistry> | null =
      null;
    let activeHandle: ChatSessionStoreHandle | null = null;
    let primarySend: ChatSessionStoreHandle["primarySend"];
    const readsComputerExpectation = !fromPool && expectation !== null;
    const openStream = (
      [
        factoryEpicId,
        factoryChatId,
        callbacks,
      ]: Parameters<ChatStreamClientFactory>,
      bind: (ws: IHostStreamClient<HostStreamRpcRegistry>) => void,
      primary: boolean,
    ): ChatStreamClientHandle => {
      if (streamClientFactoryOverride !== null) {
        return streamClientFactoryOverride(
          factoryEpicId,
          factoryChatId,
          callbacks,
          servingHostId,
        );
      }
      // What waits in this store belongs to the access it was typed under.
      // Another access gets a store of its own.
      if (hostAccessOf(servingHostId) !== access)
        throw new Error(`Access to host ${servingHostId} changed`);
      // `openOwnedDurableStreamClient` owns the transport for the typed
      // client's lifetime: `result.close` tears down both, and a synchronous
      // throw in `new ChatStreamClient` (it subscribes on the socket) closes
      // the half-built transport so its socket and wake listeners never leak.
      const result = openOwnedDurableStreamClient(
        openTransport,
        servingHostId,
        (ws) => {
          bind(ws);
          // The pool is never pinned: it states the owner the read is
          // qualified by, unpinned, so a pool below 1.49 never receives it.
          // Read when this client is built: a fresh instance states its
          // drawn public id, a matched or tagged read states none.
          const fresh =
            fromPool && tileInstanceId !== undefined
              ? readUnconfirmedChatOpenMember(
                  { epicId, chatId, hostId },
                  tileInstanceId,
                )
              : null;
          const currentExpectation = readChatOpenExpectation({
            epicId,
            chatId,
            hostId,
          });
          const checkedOnThisToken =
            currentExpectation !== null &&
            currentExpectation.token === expectationToken &&
            currentExpectation.checked;
          return new ChatStreamClient({
            wsStreamClient: ws,
            onSubscribeWritten:
              primary && primarySend
                ? (lane) => {
                    if (boundStreamClient !== ws || !primarySend) return;
                    primarySend.writtenAt = Date.now();
                    primarySend.lane = lane;
                    const directory = getHostBindingSnapshot()?.directory;
                    primarySend.localEndpointToken =
                      directory?.getLocalHostId() === servingHostId
                        ? directory.localEndpointToken
                        : undefined;
                  }
                : undefined,
            epicId: factoryEpicId,
            chatId: factoryChatId,
            expected: fromPool
              ? poolOpenExpectation(expectedOwnerUserId, fresh)
              : (expectation?.expected ?? null),
            expectationChecked:
              fromPool || checkedOnThisToken || expectation?.checked === true,
            onExpectationChecked: () => {
              const handle = activeHandle;
              if (
                !readsComputerExpectation ||
                boundStreamClient !== ws ||
                (handle !== null &&
                  (registry.peek(epicId, chatId, hostId) !== handle ||
                    !computerExpectationReaders.has(handle)))
              ) {
                return;
              }
              markChatOpenExpectationChecked(
                { epicId, chatId, hostId },
                expectation.token,
              );
            },
            callbacks:
              primary && primarySend
                ? {
                    ...callbacks,
                    onSubscribeAttempt: () => {
                      if (boundStreamClient === ws && primarySend)
                        primarySend.localEndpointToken = undefined;
                      callbacks.onSubscribeAttempt();
                    },
                  }
                : callbacks,
          });
        },
      );
      return {
        sendAction: (frame) => result.client.sendAction(frame),
        close: result.close,
        sameTurnSteeringProtocolSupported: () =>
          result.client.sameTurnSteeringProtocolSupported(),
        draftBlobBridgeSupported: () =>
          result.client.draftBlobBridgeSupported(),
        heldRecordsLine: () => result.client.heldRecordsLine(),
        requestTranscriptRange: (request) =>
          result.client.requestTranscriptRange(request),
        requestTurn: (frame) => result.client.requestTurn(frame),
        rejectRecordStream: () => result.client.rejectRecordStream(),
        requestResnapshot: () => result.client.requestResnapshot(),
        interviewSettlementActionsProtocolSupported: () =>
          result.client.interviewSettlementActionsProtocolSupported(),
        autoPermissionModeProtocolSupported: () =>
          result.client.autoPermissionModeProtocolSupported(),
        ultracodeProtocolSupported: () =>
          result.client.ultracodeProtocolSupported(),
        deferredTriggerProtocolSupported: () =>
          result.client.deferredTriggerProtocolSupported(),
        requestsProtocolSupported: () =>
          result.client.requestsProtocolSupported(),
        secretSavedProtocolSupported: () =>
          result.client.secretSavedProtocolSupported(),
        queuePauseReasonProtocolSupported: () =>
          result.client.queuePauseReasonProtocolSupported(),
        managedCommandsOpenOnlyProtocolSupported: () =>
          result.client.managedCommandsOpenOnlyProtocolSupported(),
        historyFactProtocolSupported: () =>
          result.client.historyFactProtocolSupported(),
        queuedSteerRestartConfirmationSupported: () =>
          result.client.queuedSteerRestartConfirmationSupported(),
        steerWithOtherSettingsEndsTurn: () =>
          result.client.steerWithOtherSettingsEndsTurn(),
        spokenSendProtocolSupported: () =>
          result.client.spokenSendProtocolSupported(),
        queuedWorktreeIntentProtocolSupported: () =>
          result.client.queuedWorktreeIntentProtocolSupported(),
        sendCheckProtocolSupported: () =>
          result.client.sendCheckProtocolSupported(),
        accessPublicationProtocolSupported: () =>
          result.client.accessPublicationProtocolSupported(),
        focusedIndexProtocolSupported: () =>
          result.client.focusedIndexProtocolSupported(),
      } satisfies ProductionChatStream["client"];
    };
    const factory: ChatStreamClientFactory = (
      factoryEpicId,
      factoryChatId,
      storeCallbacks,
    ) => {
      const callbacks: ProductionChatStream["callbacks"] = {
        ...storeCallbacks,
        onConnectionStatus: (status, reason, retryCause, continuity) => {
          // Before the store hears of it, which would tell the person. A
          // replaced stream reports only its own plain close, so it never ends
          // the session of the one that replaced it.
          if (
            status === "closed" &&
            reason?.kind === "fatalError" &&
            activeHandle !== null &&
            registry.endLeftSandboxSession(activeHandle, reason.details)
          ) {
            return;
          }
          storeCallbacks.onConnectionStatus(
            status,
            reason,
            retryCause,
            continuity,
          );
        },
      };
      return openStream(
        [factoryEpicId, factoryChatId, callbacks],
        (ws) => {
          boundStreamClient = ws;
        },
        true,
      );
    };
    const windowFactory: ChatStreamClientFactory = (...stream) =>
      openStream(
        stream,
        (ws) => {
          windowStreamClient = ws;
        },
        false,
      );

    // Decided on the host the stream is opened on, never the chat's own: a
    // chat at rest is served by the pool, which presents the sign-in.
    const onAuthError = signInRecoveryForStream(servingHostId, () => {
      void authServiceRef.current.revalidateCurrentContext();
    });

    // A `code: "auth"` error frame means the tab's provider CLI signed out. The
    // host has already poisoned its auth cache, so a PLAIN invalidate (not a
    // `forceAuthRefresh`, which would re-run the flaky probe) makes
    // `providers.list` refetch and read that poisoned `unauthenticated`. Scoped
    // to this chat's host - the host the turn runs on.
    const onProviderAuthError = (): void => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(hostId, "providers.list"),
      });
    };

    let cancelled = false;
    const acquire = (): void => {
      if (cancelled) return;
      keepSendsOfEndedScope(
        registry.peek(epicId, sessionAddress, hostId),
        registry.peekScopeKey(epicId, sessionAddress, hostId) === scopeKey,
      );
      const next = registry.acquire(
        {
          epicId,
          chatId,
          hostId,
          scopeKey,
          ...(tileInstanceId === undefined ? {} : { tileInstanceId }),
        },
        (factoryEpicId, factoryChatId) => {
          // A ready mux can write synchronously during construction.
          if (!fromPool && servingHostId === hostId)
            primarySend = {
              generation: 0,
              lane: "unknown",
              writtenAt: null,
              disposal: "unknown",
            };
          const handle = createChatSessionStore({
            hostId,
            epicId: factoryEpicId,
            chatId: factoryChatId,
            userId,
            servingHostId,
            readServingHostVersion: () => {
              const entry =
                readHostDirectoryEntry(servingHostId) ??
                resolveNamedHostClient(
                  { hostClient: hostClientRef.current },
                  servingHostId,
                )?.getActiveHost();
              return entry?.version ?? null;
            },
            environment: createRendererRuntimeEnvironment(),
            streamClientFactory: factory,
            streamFlushCoordinator: STREAM_FLUSH_COORDINATOR,
            onAuthError,
            onProviderAuthError,
            // THIS chat's socket, never the app-wide one. Each chat session owns
            // its own transport, so a wake resolved from `useWsStreamClient()`
            // would collapse the backoff on a different connection and leave
            // this one sitting out its delay - a button that appears to work and
            // does nothing. `probeFirst: false` because a person pressing it is
            // demanding a re-dial, and the probe-first flavour answers a
            // live-but-stuck socket with nothing.
            wakeTransport: () => {
              for (const client of [boundStreamClient, windowStreamClient]) {
                client?.reconnectAll(CHAT_SESSION_WAKE_REASON, {
                  probeFirst: false,
                  wakeProbe: null,
                });
              }
            },
            // The same socket the wake above reaches, asked instead whether it
            // is worth waking. `?? false` covers both "no transport of ours"
            // (the `streamClientFactoryOverride` path never assigns
            // `boundStreamClient`) and "this transport does not measure
            // silence" (the local `WsStreamClient` leaves the member absent):
            // neither is evidence of a dead session, so neither escalates.
            transportSilentFor: (ms) =>
              boundStreamClient?.isSilentFor?.(ms) ?? false,
            // The computer the transport above is opened on, not `hostId`.
            redialTransportHost: () => {
              redialHostForRetry(servingHostId);
            },
            fatalCloseNotification,
            chatDeleted: (ownerUserId) => {
              const epic = getOpenEpicRegistry().peek(factoryEpicId);
              return (
                epic !== null &&
                epic.userId === userId &&
                chatRetractionReason(epic.store.getState(), {
                  chatId: factoryChatId,
                  hostId,
                  ownerUserId,
                }) === "deleted"
              );
            },
            taskRefusesAccess: () => {
              const epic = getOpenEpicRegistry().peek(factoryEpicId);
              return epic === null || taskRefusesAccess(epic.store.getState());
            },
            openedByAddress: expectation !== null,
            backgroundRecovery,
            ...(fromPool
              ? {
                  poolRead: {
                    expectedOwnerUserId: expectedOwnerUserId ?? null,
                    onIdentityMatched: () => {
                      if (expectation === null || tileInstanceId === undefined)
                        return;
                      markChatOpenInstanceMatched(
                        { epicId, chatId, hostId },
                        expectation.token,
                        tileInstanceId,
                      );
                    },
                    ...(recoveryHandshake === undefined
                      ? {}
                      : { requiredHandshake: recoveryHandshake }),
                  },
                }
              : {
                  // The pool serves a chat at rest in its full index only.
                  transcriptViews: {
                    opensIn: transcriptIndexToOpen({ epicId, chatId, hostId }),
                    streamClientFactory: windowFactory,
                  },
                }),
          });
          if (primarySend) {
            primarySend.generation = handle.sessionGeneration;
            handle.primarySend = primarySend;
          }
          return handle;
        },
      );
      activeHandle = next;
      noteOpenedRow(next, hostEntryRef.current);
      if (readsComputerExpectation) {
        const readers = computerExpectationReaders.get(next) ?? 0;
        computerExpectationReaders.set(next, readers + 1);
      }
      // Scoped pool recovery holds the proven stream until the normal tile
      // acquires that same handle. Existing-lease acquires do not otherwise
      // publish a registry change.
      if (
        fromPool &&
        recoveryHandshake === undefined &&
        tileInstanceId !== undefined
      ) {
        registry.announcePoolLeaseTakeover(
          epicId,
          { chatId, tileInstanceId },
          hostId,
          next,
        );
      }
      setBinding({
        handle: next,
        servingHostId,
        scopeKey,
        address: sessionAddress,
      });
    };

    const sessionAddress =
      tileInstanceId === undefined ? chatId : { chatId, tileInstanceId };
    const cacheKey = { userId, hostId, epicId, chatId };
    if (
      expectedOwnerUserId === undefined &&
      registry.get(epicId, chatId, hostId, scopeKey) === null &&
      shouldLoadDurableSkeletonForResume(cacheKey)
    ) {
      void hydrateSkeletonForResume(cacheKey).catch(() => undefined);
    }
    try {
      acquire();
    } catch (cause) {
      if (!(cause instanceof PoolChatHandshakeChanged)) throw cause;
    }

    return () => {
      cancelled = true;
      if (activeHandle === null) return;
      if (readsComputerExpectation) {
        const readers = computerExpectationReaders.get(activeHandle) ?? 0;
        if (readers <= 1) computerExpectationReaders.delete(activeHandle);
        else computerExpectationReaders.set(activeHandle, readers - 1);
      }
      registry.releaseHandle(
        epicId,
        tileInstanceId === undefined ? chatId : { chatId, tileInstanceId },
        hostId,
        activeHandle,
      );
      if (access === null || hostAccessOf(servingHostId) === access) return;
      // The access ended, so no return to this chat may use the session again.
      const ended = activeHandle;
      keepSendsOfEndedScope(ended, false);
      registry.forceReleaseWhere(
        epicId,
        (_chat, _host, held) => held === ended,
      );
    };
    // The stable openTransport factory reads dependencies live and is included
    // below. `transportKey` is
    // deliberately absent: it moves with the endpoint, and only its share of
    // `sessionAllowed` may end the session. The effect below follows a change
    // of the computer's connection. `queryClient` is the stable
    // TanStack client used by the provider-reauth invalidation.
  }, [
    chatId,
    hostId,
    servingHostId,
    epicId,
    sessionAllowed,
    scopeKey,
    access,
    userId,
    enabled,
    openTransport,
    authServiceRef,
    hostClientRef,
    queryClient,
    fatalCloseNotification,
    backgroundRecovery,
    fromPool,
    recoveryHandshake,
    expectedOwnerUserId,
    tileInstanceId,
    expectationToken,
    acquisitionAttempt,
  ]);

  // The same computer on another connection: only the stream opens again, and
  // the transcript, the draft and what waits for an answer stay. A stream that
  // left "open" is looked at again, for a first post-quantum key.
  const openHandle = binding?.scopeKey === scopeKey ? binding.handle : null;
  useEffect(() => {
    if (openHandle === null || hostEntry === null || !sessionAllowed) return;
    const follow = (): void => {
      followComputer(
        openHandle,
        hostEntry,
        () => openHandle.store.getState().connectionStatus === "open",
        () => {
          try {
            openHandle.store.getState().retryKeepingTranscript();
          } catch (error) {
            // The store is closed again, where a wake or Retry opens it.
            appLogger.warn("[chat-session] could not follow its computer", {
              hostId: hostEntry.hostId,
              error: describeLogError(error),
            });
          }
        },
      );
    };
    follow();
    return openHandle.store.subscribe(({ connectionStatus }, previous) => {
      if (connectionStatus !== previous.connectionStatus) follow();
    });
  }, [openHandle, hostEntry, sessionAllowed]);

  // The desired peer moves before the acquisition effect replaces the handle.
  // Never render that prior peer's access as the new peer's verdict.
  return {
    servingHostId,
    enabled,
    sessionAllowed,
    hasScope: scopeKey !== null,
    retryAcquisition,
    reacquire: retryAcquire,
    binding: selectCurrentChatBinding(
      binding,
      servingHostId,
      { expectedOwnerUserId, ownerProbe: input.ownerProbe },
      { epicId, hostId, scopeKey, enabled: enabled && sessionAllowed },
    ),
  };
}

function selectCurrentChatBinding(
  binding: AcquiredChatSessionBinding | null,
  servingHostId: string,
  qualification: {
    readonly expectedOwnerUserId: string | undefined;
    readonly ownerProbe: boolean | undefined;
  },
  scope: {
    epicId: string;
    hostId: string;
    scopeKey: string | null;
    enabled: boolean;
  },
): AcquiredChatSessionBinding | null {
  if (binding?.servingHostId !== servingHostId) return null;
  return qualification.expectedOwnerUserId !== undefined ||
    qualification.ownerProbe === true
    ? currentQualifiedBinding(binding, scope)
    : binding;
}

function currentQualifiedBinding(
  binding: AcquiredChatSessionBinding,
  scope: {
    readonly epicId: string;
    readonly hostId: string;
    readonly scopeKey: string | null;
    readonly enabled: boolean;
  },
): AcquiredChatSessionBinding | null {
  return scope.enabled &&
    binding.scopeKey === scope.scopeKey &&
    registry.peek(scope.epicId, binding.address, scope.hostId) ===
      binding.handle
    ? binding
    : null;
}

export function usePoolChatLeaseTakenOver(
  epicId: string,
  chat: ChatSessionAddress,
  hostId: string,
  handle: ChatSessionStoreHandle | null,
): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      handle === null ? () => undefined : registry.subscribe(listener),
    [handle],
  );
  return useSyncExternalStore(
    subscribe,
    () => handle !== null && registry.sharesLease(epicId, chat, hostId, handle),
    () => false,
  );
}

/**
 * Peek an already-open session WITHOUT taking a lease.
 *
 * `hostId` is part of the session's identity (see `ChatSessionRegistry`), so
 * every caller has to name the host it means rather than inheriting whichever
 * host happens to be active: a tab-scoped surface passes its bound
 * `useTabHostId()`, a row-scoped surface passes the row's own owner host.
 * `null` means "this surface has no host for that chat yet" (an epic-projection
 * row that predates the field, or an id that resolves to nothing) and reads as
 * no session - never as "look it up on some other host", which is exactly the
 * substitution that would hand back a different machine's transcript.
 */
export function useExistingChatSessionHandle(
  epicId: string,
  chat: ChatSessionAddress,
  hostId: string | null,
): ChatSessionStoreHandle | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      hostId === null ? () => undefined : registry.subscribe(listener),
    [hostId],
  );
  const getSnapshot = useCallback(
    () => (hostId === null ? null : registry.peek(epicId, chat, hostId)),
    [chat, epicId, hostId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

export interface ChatSessionClosure {
  readonly ownerRead: CopyOwnerRead;
  readonly fatalClose: FatalErrorDetails | null;
  readonly poolIdentityMismatch: boolean;
}

const NO_CHAT_SESSION_CLOSURE: ChatSessionClosure = {
  ownerRead: "unknown",
  fatalClose: null,
  poolIdentityMismatch: false,
};

/** Observes refusal signals from the same qualified session used by the tile. */
export function useExistingChatSessionClosure(
  epicId: string,
  chat: ChatSessionAddress,
  hostId: string | null,
  scope: {
    readonly expectation: ChatOpenExpectationEntry | null;
    readonly qualification?: {
      readonly ownerUserId: string;
      readonly instanceId: string;
    };
  },
): ChatSessionClosure {
  const { expectation, qualification } = scope;
  const expectationToken = expectation === null ? null : expectation.token;
  const handle = useExistingChatSessionHandle(epicId, chat, hostId);
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  const selectedGeneration = useSyncExternalStore(
    subscribeTileSessionAddresses,
    () =>
      qualification === undefined
        ? null
        : (tileSessionAddresses.get(qualification.instanceId)
            ?.sessionGeneration ?? null),
  );
  const qualifiedOwner = qualification?.ownerUserId ?? null;
  const subscribe = useCallback(
    (listener: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(listener),
    [handle],
  );
  // A session kept warm from an open under another expectation is not this
  // open's: its close says nothing about the expectation held now.
  const getSnapshot = useCallback(
    () =>
      handle !== null &&
      hostId !== null &&
      (qualifiedOwner === null ||
        handle.servingHostId !== POOL_HOST_ID ||
        (handle.sessionGeneration === selectedGeneration &&
          handle.userId === viewer &&
          handle.poolOwnerUserId === qualifiedOwner)) &&
      scopeStatesExpectation(
        registry.peekScopeKey(epicId, chat, hostId),
        expectationToken,
      )
        ? handle.store.getState()
        : null,
    [
      handle,
      epicId,
      chat,
      hostId,
      expectationToken,
      qualifiedOwner,
      selectedGeneration,
      viewer,
    ],
  );
  const readClosure = useShallow((_unused: undefined): ChatSessionClosure => {
    const state = getSnapshot();
    if (state === null) return NO_CHAT_SESSION_CLOSURE;
    return {
      // The selected session can be a pool copy. Its refusal says nothing
      // about the computer that owns the chat.
      ownerRead:
        handle?.servingHostId === hostId && hostId !== POOL_HOST_ID
          ? copyOwnerRead(state)
          : "unknown",
      fatalClose: state.fatalClose,
      poolIdentityMismatch:
        qualifiedOwner !== null &&
        handle?.servingHostId === POOL_HOST_ID &&
        state.poolChatIdentityMismatch,
    };
  });
  return useSyncExternalStore(
    subscribe,
    () => readClosure(undefined),
    () => NO_CHAT_SESSION_CLOSURE,
  );
}

/** Whether a session scope was built under `expectationToken` (its last segment). */
function scopeStatesExpectation(
  scopeKey: string | null,
  expectationToken: string | null,
): boolean {
  return (
    scopeKey !== null &&
    scopeKey.split(CHAT_SESSION_SCOPE_SEPARATOR).at(-1) ===
      (expectationToken ?? NO_EXPECTATION_SCOPE)
  );
}

function chatSessionScopeKey(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly userId: string | null;
  readonly hostId: string;
  readonly hostKind: HostKind | null;
  readonly ownerIdentityKey: string;
  readonly poolOwnerUserId: string | undefined;
  readonly expectationToken: string | null;
}): string {
  return [
    input.epicId,
    input.chatId,
    input.userId ?? "anonymous",
    input.hostId,
    // `null` only on the test-factory seam, which binds no directory entry.
    input.hostKind ?? "none",
    input.ownerIdentityKey,
    ...(input.poolOwnerUserId === undefined ? [] : [input.poolOwnerUserId]),
    // Last: `scopeStatesExpectation` reads it there.
    input.expectationToken ?? NO_EXPECTATION_SCOPE,
  ].join(CHAT_SESSION_SCOPE_SEPARATOR);
}
