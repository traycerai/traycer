import { listenForOwnChatDeletions } from "@/hooks/chats/deleted-chat-tile-observer";
import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { use, useEffect, useRef } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  matchMutation,
  QueryClientContext,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
  type TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { EpicDeletedAttribution } from "@traycer-clients/shared/epic/epic-status";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  isMachineHostDirectoryEntry,
  isTeamComputer,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  cloudEpicTasksQueryKeyMatchesScope,
  markCloudEpicTasksResettingInvalidationForScope,
  recheckTaskContextAnswers,
  removeDeletedEpicsFromCloudTaskCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { recordAmbiguousHistoryDelete } from "@/lib/cloud-epic-tasks-query/history-read-fence";
import { appLogger } from "@/lib/logger";
import { epicAccessToast } from "@/lib/toast/channels";
import {
  subscribeDeletedEpicNotifications,
  type DeletedEpicNotification,
} from "@/lib/epics/deleted-epic-events";
import {
  clearDeletedEpicRunSettings,
  epicIdsLostInWindow,
} from "@/lib/epics/deleted-epic-scope";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { readHostOwner } from "@/lib/host/host-owner";
import { activeHostIdOrNull, getHostBindingSnapshot } from "@/lib/host/runtime";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { chatDraftAddressFromKey } from "@/lib/drafts/chat-draft-address";
import { notifyDraftTargetsGone } from "@/lib/drafts/draft-local-edits";
import {
  hasDraftMirrorSession,
  readLandingAdoptionHostId,
} from "@/lib/drafts/draft-mirror-coordinator";
import { isUnavailableEpicCode } from "@/lib/epics/unavailable-epic";
import {
  CREATED_EPIC_UNAVAILABLE_RETRY_DELAYS_MS,
  wasEpicCreatedRecentlyThisSession,
} from "@/lib/epics/session-created-epics";
import { liveEpicTitleFromHandle } from "@/lib/epic-selectors";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";
import { poolDraftListOptions } from "@/hooks/drafts/use-pool-drafts";
import { readPendingDeleteEpicIds } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { searchTaskHolder } from "@/lib/epics/search-task-holder";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
  type EpicSessionPresentationState,
  type EpicSessionUnserved,
} from "@/lib/registries/epic-session-registry";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";
import { taskMoveFor } from "@/stores/epics/open-epic/task-move";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { processReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { LANDING_ROUTE, readActiveEpicIdFromPath } from "@/lib/routes";
import {
  collectOpenEpicIds,
  epicTabName,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import { liveHandleHasUnsyncedEdits } from "@/stores/epics/open-epic/session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * App-level coordinator that force-closes an epic tab when the user loses
 * access to it, and redirects to the landing page when the closed tab was the
 * one being viewed. It is the single reactor to three "this epic is gone"
 * signals:
 *
 *  - **Revoke** - `permissionChanged(null)` → `accessLost` on the session. A
 *    team computer also says so of a task its team cannot open, so there the
 *    toast first asks whether the person can.
 *  - **Delete** - a remote `epicDeleted` frame → `epicDeleted` on the session.
 *  - **Unavailable on open** - a `snapshotFetchError` with the `NOT_FOUND`
 *    protocol code (deleted/removed room discovered when the
 *    session reconnects or is opened offline). Because that signal cannot tell
 *    a delete apart from a revoke, it gets a neutral "no longer available"
 *    toast rather than asserting either cause.
 *
 * A task that has not loaded since its tab was opened and is the one on screen
 * is not closed when it is refused: the server in use is only one of those that
 * could have it. Traycer cloud and the person's other computers are asked first
 * (`searchTaskHolder`). It opens where one of them has it, and otherwise its
 * tab and address stay and the page says why.
 *
 * It also undoes one: a session whose stream the host closed `FORBIDDEN`
 * re-opens once that epic's chat-records read succeeds again after failing,
 * so a re-granted epic recovers without Retry.
 *
 * It generalizes the former `useCloseUnavailableEpicTab`: it observes EVERY
 * live session through the module-scoped session registry, not just the active
 * route, so a background tab whose epic is revoked/deleted closes live too.
 *
 * Behavior:
 *  - Active tab → `closeTabsForEpics` + redirect to the landing page + toast.
 *  - Background tab → silent close + toast, no navigation.
 *  - A role downgrade (editor/owner → viewer) is NOT a loss of access: the
 *    session keeps the tab open read-only and never raises these signals, so a
 *    downgrade never reaches this coordinator.
 *
 * Must be mounted INSIDE the router subtree - it calls `navigate`. Live
 * background close is guaranteed only for sessions resident in the registry's
 * MRU window; a session pruned out of that window has no live stream and is
 * caught by the same signals on its next open.
 */
export function EpicAccessCoordinator() {
  const navigate = useNavigate();
  const queryClient = use(QueryClientContext);
  // Track which epic (if any) the user is currently viewing, off the route -
  // read at close time to decide whether to redirect. Kept in a ref so the
  // long-lived subscriptions below see the latest value without re-running the
  // effect on every navigation.
  const activeEpicId = useRouterState({
    select: (state) => readActiveEpicIdFromPath(state.location.pathname),
  });
  const activeEpicIdRef = useRef<string | null>(activeEpicId);
  const syncSearchesRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    activeEpicIdRef.current = activeEpicId;
    syncSearchesRef.current();
  }, [activeEpicId]);

  useEffect(() => {
    const registry = getOpenEpicRegistry();
    // The session each open epic is watched through. The session controller
    // can mount a successor for the same epic in place (`replaceMounted`), and
    // only the mounted session reports access loss or deletion from then on.
    const watchedSessions = new Map<
      string,
      { readonly handle: OpenEpicStoreHandle; readonly unsubscribe: () => void }
    >();
    const moveOwnsAccess = (epicId: string) => {
      const handle = registry.peek(epicId);
      if (!handle) return false;
      const task = taskMoveFor(handle);
      const move = task.read();
      if (!move) return false;
      if (move.answer === "waiting" && task.ownsAccess()) return true;
      // The old accessLost flag remains set until the host grants a role.
      // Silence leaves Retry, not a second verdict on that old refusal.
      return (
        (move.answer === "refused" ||
          (move.answer === "waiting" && move.returningFromRefusal)) &&
        deadEpicReason(handle.store.getState())?.kind === "revoked"
      );
    };
    const handled = new Set<string>();
    // Epics that have loaded under the tabs open now. Kept here because a
    // session starts a fresh load by resetting its own flag, and forgotten
    // with the last tab: the controller drops the host the epic was opened on
    // then, so a reopened epic is looked for again.
    const loaded = new Set<string>();
    // Set by the effect's cleanup. `evaluate` defers its verdict to a
    // microtask, so a signal that lands just before unmount can fire that
    // microtask AFTER teardown - where acting would navigate/mutate stores
    // from a dead coordinator, or park a grace timer in a map teardown has
    // already swept. The replacement coordinator instance re-walks every open
    // session on mount (`reconcile` + its dead-at-subscribe catch), so a
    // bailed verdict is re-derived, never lost.
    let disposed = false;
    // Attempts already spent (and the pending timer, if any) of the
    // created-this-session `unavailable` grace. Attempts are deliberately
    // never reset on recovery: the budget exists to absorb ONE create's
    // replication lag, and a session that later turns `unavailable` again
    // with the budget spent gets the ordinary eject.
    const createGraceAttempts = new Map<string, number>();
    const createGraceTimers = new Map<string, number>();
    const clearCreateGraceTimer = (epicId: string): void => {
      const timer = createGraceTimers.get(epicId);
      if (timer === undefined) return;
      window.clearTimeout(timer);
      createGraceTimers.delete(epicId);
    };
    // An epic whose stream the host closed `FORBIDDEN` (access lost while it
    // was open). The client never reopens that stream on its own, so a
    // re-granted epic would hold the removal-time error until Retry. Its
    // chat-records read keeps polling the same host, and the host answering
    // it again after a failure is the proof access is back: on that first
    // failure-to-success switch the session re-opens once. A real revoke never
    // answers, and nothing new polls.
    const forbiddenWatches = new Map<string, () => void>();
    const disarmForbiddenRecovery = (epicId: string): void => {
      const unsubscribe = forbiddenWatches.get(epicId);
      if (unsubscribe === undefined) return;
      unsubscribe();
      forbiddenWatches.delete(epicId);
    };
    const armForbiddenRecovery = (epicId: string): void => {
      if (
        queryClient === undefined ||
        forbiddenWatches.has(epicId) ||
        moveOwnsAccess(epicId)
      )
        return;
      const cache = queryClient.getQueryCache();
      // Per query, whether it has failed since the error landed: a success
      // already in flight when access went away proves nothing.
      const failed = new Set<string>();
      for (const query of cache.findAll({
        predicate: (candidate) => {
          const queryKey: unknown = candidate.queryKey;
          return isEpicChatRecordsKey(queryKey, epicId);
        },
      })) {
        if (query.state.status === "error") failed.add(query.queryHash);
      }
      const unsubscribe = cache.subscribe((event) => {
        if (event.type !== "updated") return;
        const queryKey: unknown = event.query.queryKey;
        if (!isEpicChatRecordsKey(queryKey, epicId)) return;
        const actionType = event.action.type;
        if (actionType === "failed" || actionType === "error") {
          failed.add(event.query.queryHash);
          return;
        }
        if (actionType !== "success" || !failed.has(event.query.queryHash)) {
          return;
        }
        disarmForbiddenRecovery(epicId);
        // Out of the cache's notify: re-opening publishes into the store.
        queueMicrotask(() => {
          if (disposed) return;
          const live = registry.peek(epicId);
          if (live === null || moveOwnsAccess(epicId)) return;
          const liveState = live.store.getState();
          if (liveState.snapshotFetchError?.code !== "FORBIDDEN") return;
          // `requestFreshSnapshot` replaces the replica; local work the person
          // has not synced stays theirs to keep, behind the banner's Retry.
          if (holdsUnsyncedWork(liveState)) return;
          live.requestFreshSnapshot();
        });
      });
      forbiddenWatches.set(epicId, unsubscribe);
    };
    const syncForbiddenRecovery = (
      epicId: string,
      state: OpenEpicState,
    ): void => {
      if (state.snapshotFetchError?.code === "FORBIDDEN") {
        armForbiddenRecovery(epicId);
      } else {
        disarmForbiddenRecovery(epicId);
      }
    };

    interface PendingPoolCheck {
      readonly userId: string;
      readonly disposalGeneration: number;
    }
    const pendingPoolChecks = new Map<string, PendingPoolCheck>();
    // The one check per task whose answer still counts. Any newer loss and a
    // task that opens again end it.
    const currentPoolChecks = new Map<string, PendingPoolCheck>();
    // Questions ended here, which a read of the device begun before may still
    // report as open.
    const endedQuestions = new Set<string>();
    const keepAccessQuestion = (userId: string, epicId: string): void => {
      endedQuestions.delete(JSON.stringify([userId, epicId]));
      registry.openAccessQuestion(userId, epicId);
    };
    const endAccessQuestion = (userId: string, epicId: string): void => {
      endedQuestions.add(JSON.stringify([userId, epicId]));
      registry.closeAccessQuestion(userId, epicId);
    };
    let unsubscribePoolWake: (() => void) | null = null;
    let poolFlushInFlight = false;
    let poolFlushQueued = false;

    const stopPoolWake = (): void => {
      if (unsubscribePoolWake === null) return;
      unsubscribePoolWake();
      unsubscribePoolWake = null;
    };

    const dropPendingPoolCheck = (epicId: string): void => {
      currentPoolChecks.delete(epicId);
      if (!pendingPoolChecks.delete(epicId)) return;
      if (pendingPoolChecks.size === 0) stopPoolWake();
    };

    const hasHealthyLiveSession = (epicId: string, userId: string): boolean => {
      const live = registry.peek(epicId);
      return (
        live !== null &&
        live.userId === userId &&
        !live.store.getState().accessLost &&
        live.store.getState().epicDeleted === null
      );
    };

    const collectPendingPoolBatch = (
      currentUserId: string,
    ): ReadonlyArray<readonly [string, PendingPoolCheck]> => {
      const currentGeneration = registry.getDisposalGeneration();
      const batch: Array<readonly [string, PendingPoolCheck]> = [];
      let isForgotten = false;
      for (const [epicId, entry] of [...pendingPoolChecks.entries()]) {
        const stale =
          entry.userId !== currentUserId ||
          entry.disposalGeneration !== currentGeneration;
        if (stale) isForgotten = true;
        if (stale || hasHealthyLiveSession(epicId, entry.userId)) {
          pendingPoolChecks.delete(epicId);
          continue;
        }
        if (!moveOwnsAccess(epicId)) batch.push([epicId, entry]);
      }
      if (pendingPoolChecks.size === 0) stopPoolWake();
      // What the memory held of the account is gone; its device copy is not.
      if (isForgotten) resumeAccessQuestions(currentUserId);
      return batch;
    };

    const applyBatchPoolVerdicts = (
      batch: ReadonlyArray<readonly [string, PendingPoolCheck]>,
      tasks: Readonly<Record<string, TaskContextResult | undefined>>,
    ): void => {
      const currentGeneration = registry.getDisposalGeneration();
      for (const [epicId, entry] of batch) {
        if (pendingPoolChecks.get(epicId) !== entry || moveOwnsAccess(epicId))
          continue;
        // No longer about what this window holds: the next flush asks anew.
        if (entry.disposalGeneration !== currentGeneration) {
          poolFlushQueued = true;
          continue;
        }
        const result = tasks[epicId];
        if (isFoundTaskContext(result)) {
          pendingPoolChecks.delete(epicId);
          endAccessQuestion(entry.userId, epicId);
        } else if (isDeniedTaskContext(result)) {
          pendingPoolChecks.delete(epicId);
          registry.purgeEpicDrafts(
            entry.userId,
            epicId,
            entry.disposalGeneration,
          );
        }
      }
      if (pendingPoolChecks.size === 0) stopPoolWake();
    };

    /** With `connects`, a cloud that isn't connected yet is asked as well. */
    const flushPendingPoolChecks = (connects: boolean): void => {
      if (disposed || pendingPoolChecks.size === 0) return;
      const auth = useAuthStore.getState();
      const currentUserId = auth.profile?.userId ?? null;
      if (
        currentUserId === null ||
        !authorizesCloudCapability(auth.status) ||
        (!connects && !hasReadyRemoteSession(POOL_HOST_ID))
      ) {
        return;
      }
      if (poolFlushInFlight) {
        poolFlushQueued = true;
        return;
      }
      const batch = collectPendingPoolBatch(currentUserId);
      if (batch.length === 0) return;

      poolFlushInFlight = true;
      poolFlushQueued = false;
      const askGroup = async (group: typeof batch): Promise<void> => {
        const taskIds = group.map(([epicId]) => epicId);
        const tasks = await readPoolTaskContexts(
          queryClient,
          taskIds,
          uuidv4(),
        );
        if (!disposed && tasks !== null) applyBatchPoolVerdicts(group, tasks);
      };
      // One request takes only so many tasks. Each group has its own answer.
      const groups = Array.from(
        { length: Math.ceil(batch.length / GET_TASK_CONTEXTS_MAX_IDS) },
        (_, index) =>
          batch.slice(
            index * GET_TASK_CONTEXTS_MAX_IDS,
            (index + 1) * GET_TASK_CONTEXTS_MAX_IDS,
          ),
      );
      void Promise.all(groups.map(askGroup)).finally(() => {
        poolFlushInFlight = false;
        if (poolFlushQueued && !disposed) {
          poolFlushQueued = false;
          flushPendingPoolChecks(false);
        }
      });
    };

    const ensurePoolWake = (): void => {
      if (disposed || pendingPoolChecks.size === 0) {
        stopPoolWake();
        return;
      }
      if (unsubscribePoolWake !== null) return;
      const unsubReadiness = subscribeRemoteSessionReadiness(() => {
        if (disposed) return;
        if (hasReadyRemoteSession(POOL_HOST_ID)) flushPendingPoolChecks(false);
      });
      const unsubAuth = useAuthStore.subscribe((next, prev) => {
        if (disposed) return;
        const prevUserId = prev.profile?.userId ?? null;
        const nextUserId = next.profile?.userId ?? null;
        if (
          next.status === "signed-out" ||
          (prevUserId !== null && nextUserId !== prevUserId)
        ) {
          pendingPoolChecks.clear();
          stopPoolWake();
          return;
        }
        if (authorizesCloudCapability(next.status))
          flushPendingPoolChecks(!authorizesCloudCapability(prev.status));
      });
      unsubscribePoolWake = () => {
        unsubReadiness();
        unsubAuth();
      };
    };

    /**
     * Asks again what the device still has open for the account: from before a
     * restart, or before a sign-out. It waits for the cloud as any other does.
     */
    const resumeAccessQuestions = (userId: string): void => {
      void registry
        .tasksWithOpenAccessQuestion(userId)
        .then((epicIds) => {
          if (disposed || epicIds.length === 0) return;
          if ((useAuthStore.getState().profile?.userId ?? null) !== userId)
            return;
          const disposalGeneration = registry.getDisposalGeneration();
          for (const epicId of epicIds) {
            if (
              pendingPoolChecks.has(epicId) ||
              endedQuestions.has(JSON.stringify([userId, epicId]))
            )
              continue;
            pendingPoolChecks.set(epicId, { userId, disposalGeneration });
          }
          ensurePoolWake();
          flushPendingPoolChecks(true);
        })
        .catch((error: unknown) => {
          appLogger.warn("[epic-access] open questions could not be read", {
            name: error instanceof DOMException ? error.name : "storage error",
          });
        });
    };

    const applyPoolDraftVerdict = (
      epicId: string,
      entry: PendingPoolCheck,
      tasks: Readonly<Record<string, TaskContextResult | undefined>> | null,
    ): void => {
      if (
        disposed ||
        currentPoolChecks.get(epicId) !== entry ||
        moveOwnsAccess(epicId)
      )
        return;
      if (registry.getDisposalGeneration() !== entry.disposalGeneration) return;
      if ((useAuthStore.getState().profile?.userId ?? null) !== entry.userId) {
        return;
      }
      const result = tasks?.[epicId];
      if (isFoundTaskContext(result)) {
        dropPendingPoolCheck(epicId);
        endAccessQuestion(entry.userId, epicId);
        return;
      }
      if (hasHealthyLiveSession(epicId, entry.userId)) {
        dropPendingPoolCheck(epicId);
        return;
      }
      if (isDeniedTaskContext(result)) {
        dropPendingPoolCheck(epicId);
        registry.purgeEpicDrafts(
          entry.userId,
          epicId,
          entry.disposalGeneration,
        );
        return;
      }
      pendingPoolChecks.set(epicId, entry);
      // An answer to an earlier check may have closed it on the device.
      keepAccessQuestion(entry.userId, epicId);
      ensurePoolWake();
    };

    // Toast only - no layout/source mutation, and no settings: each caller
    // clears a deleted epic's composer settings in its deletion's scope.
    // Kept separate from the mutation so a genuine multi-epic batch (see
    // `applyDeletedEpicNotification`) can announce each epic individually
    // while still routing the mutation through ONE coordinated
    // `handleEpicAccessLoss` call. Two sequential single-epic calls would
    // placeholder each side of a shared split independently, leaving BOTH
    // sides stuck as `unavailable` instead of collapsing the group - only a
    // single call carrying every lost epicId resolves both sides at once.
    const announceEpicLoss = (
      epicId: string,
      reason: DeadEpicReason,
      keptLocalChatDraft: boolean,
    ): void => {
      // One channel per epic, so a duplicate "epic is gone" signal (e.g. a
      // delete that also trips the unavailable-on-reconnect path) replaces the
      // eject toast instead of stacking a second.
      const channel = epicAccessToast(epicId);
      if (reason.kind === "deleted") {
        const subject = deletedEpicSubject(epicId, reason.title);
        const by = reason.attribution?.deletedByDisplayName ?? null;
        channel.info(
          by !== null && by.length > 0
            ? `${subject} was deleted by ${by}`
            : `${subject} was deleted`,
        );
      } else if (reason.kind === "revoked") {
        const lost = `You no longer have access to ${objectEpicSubject(epicId)}`;
        showRevokedEpicAccessNotice(epicId, lost, channel, keptLocalChatDraft);
      } else {
        channel.info(`${sentenceEpicSubject(epicId)} is no longer available`);
      }
    };

    const scheduleDraftVerification = (
      epicId: string,
      entry: PendingPoolCheck,
      draftsPromise: Promise<boolean>,
      existingPoolCheck: PoolVerdict | undefined,
    ): void => {
      currentPoolChecks.set(epicId, entry);
      if (existingPoolCheck !== undefined) {
        void Promise.all([draftsPromise, existingPoolCheck]).then(
          ([hasDrafts, tasks]) => {
            if (hasDrafts) applyPoolDraftVerdict(epicId, entry, tasks);
          },
        );
        return;
      }
      void draftsPromise.then((hasDrafts) => {
        if (!hasDrafts || disposed) return;
        if (registry.getDisposalGeneration() !== entry.disposalGeneration)
          return;
        if ((useAuthStore.getState().profile?.userId ?? null) !== entry.userId)
          return;
        if (hasHealthyLiveSession(epicId, entry.userId)) {
          dropPendingPoolCheck(epicId);
          return;
        }
        void readPoolTaskContexts(queryClient, [epicId], uuidv4()).then(
          (tasks) => {
            applyPoolDraftVerdict(epicId, entry, tasks);
          },
        );
      });
    };

    interface LostEpicDrafts {
      readonly entry: PendingPoolCheck;
      readonly present: Promise<boolean>;
    }

    interface LostEpicSession {
      readonly handle: OpenEpicStoreHandle | null;
      readonly isPool: boolean;
      readonly keptLocalChatDraft: boolean;
      /** Set when only the person's own access can say the drafts may go. */
      readonly keptDrafts: LostEpicDrafts | null;
    }

    /** Read before the close, which disposes the live handle. */
    const captureLostEpic = (
      epicId: string,
      reason: DeadEpicReason,
      viewerUserId: string | null,
    ): LostEpicSession => {
      const handle = registry.peek(epicId);
      const hostId =
        handle === null
          ? null
          : (getEpicSessionHandleHostId(handle) ?? handle.hostId);
      const isPool = hostId === POOL_HOST_ID;
      const userId = handle?.userId ?? viewerUserId;
      // A computer that can't open the task has not said the person lost it:
      // its drafts stay whatever the cloud answers, so it is not asked.
      const asksCloud =
        reason.kind === "revoked" &&
        !isPool &&
        !registry.followedEpics.has(epicId);
      return {
        handle,
        isPool,
        keptLocalChatDraft:
          reason.kind === "revoked" &&
          hasKeptOwnComputerChatDraft(epicId, queryClient, viewerUserId),
        keptDrafts:
          asksCloud && userId !== null
            ? {
                entry: {
                  userId,
                  disposalGeneration: registry.getDisposalGeneration(),
                },
                present: registry.hasEpicDrafts(userId, epicId),
              }
            : null,
      };
    };

    const forgetLostEpic = (
      epicId: string,
      reason: DeadEpicReason,
      lost: LostEpicSession,
      viewerUserId: string | null,
    ): void => {
      const deleted = reason.kind === "deleted";
      dropPendingPoolCheck(epicId);
      // An earlier refusal's question must not decide over what stays now.
      if (reason.kind === "unavailable" && viewerUserId !== null)
        endAccessQuestion(viewerUserId, epicId);
      if (queryClient !== undefined && viewerUserId !== null) {
        if (deleted) {
          removeDeletedSessionFromHistory(
            queryClient,
            viewerUserId,
            epicId,
            lost.handle,
          );
        } else {
          recheckTaskContextAnswers(
            queryClient,
            { hostId: null, userId: viewerUserId },
            [epicId],
          );
        }
      }
      if (deleted) {
        // Another computer can hold a task of its own with the same id.
        const { cloudHome, localHome, hostId } = deletedSessionHome(
          lost.handle,
        );
        const hostScoped = localHome && !cloudHome;
        clearDeletedEpicRunSettings({
          accountWideIds: hostScoped ? [] : [epicId],
          hostScopedIds: hostScoped ? [epicId] : [],
          deletingHostId: hostId,
        });
        notifyDraftTargetsGone({
          hostId: cloudHome ? null : hostId,
          includes: (target, computer) =>
            target.epicId === epicId &&
            (cloudHome || (hostId !== null && computer === hostId)),
        });
      }
    };

    const runClose = (
      epicId: string,
      reason: DeadEpicReason,
      verdict: PoolVerdict | undefined,
    ): void => {
      const ownerUserId = registry.peek(epicId)?.userId ?? null;
      const viewerUserId = useAuthStore.getState().profile?.userId ?? null;
      if (ownerUserId !== null && viewerUserId !== ownerUserId) return;
      if (queryClient !== undefined) void refreshConnectorUsage(queryClient);
      const lost = captureLostEpic(epicId, reason, viewerUserId);
      if (reason.kind === "revoked") {
        useAppLocalNotificationsStore
          .getState()
          .noteEpicClosedForLostAccess(epicId);
      }
      const wasActive = activeEpicIdRef.current === epicId;
      announceEpicLoss(epicId, reason, lost.keptLocalChatDraft);
      const retireChats = captureLostChats(lost.handle, viewerUserId, reason);
      forgetLostEpic(epicId, reason, lost, viewerUserId);
      if (reason.kind === "deleted" || lost.isPool) {
        tabCommandCoordinator.handleEpicAccessLoss([epicId], ownerUserId);
      } else {
        tabCommandCoordinator.handleEpicAccessLossKeepingDrafts(
          [epicId],
          ownerUserId,
        );
      }
      retireChats?.();
      if (lost.keptDrafts !== null) {
        keepAccessQuestion(lost.keptDrafts.entry.userId, epicId);
        scheduleDraftVerification(
          epicId,
          lost.keptDrafts.entry,
          lost.keptDrafts.present,
          verdict,
        );
      }
      if (wasActive) {
        // `handleEpicAccessLoss` recomputes `activeTabId` to a neighbor as a
        // side effect; clear it so the route-driven strip highlight and the
        // canvas store agree once we leave the epic for landing.
        useEpicCanvasStore.setState({ activeTabId: null });
        void navigate({ ...LANDING_ROUTE, replace: true });
      }
    };

    const applyDeletedEpicNotification = (
      notification: DeletedEpicNotification,
    ): void => {
      const { epicIds, userId, epicTitlesById } = notification;
      // The scopes the deleting window tombstoned in: a local-homed Task
      // under the host that deleted it, the rest account-wide.
      const hostScoped = new Set(notification.hostScopedEpicIds);
      const scopes = {
        accountWideIds: epicIds.filter((id) => !hostScoped.has(id)),
        hostScopedIds: [...hostScoped],
        deletingHostId: notification.hostId,
      };
      if (queryClient !== undefined) {
        void refreshConnectorUsage(queryClient);
        if (scopes.hostScopedIds.length > 0) {
          removeDeletedEpicsFromCloudTaskCaches(
            queryClient,
            { hostId: notification.hostId, userId },
            scopes.hostScopedIds,
          );
        }
        if (scopes.accountWideIds.length > 0) {
          removeDeletedEpicsFromCloudTaskCaches(
            queryClient,
            { hostId: null, userId },
            scopes.accountWideIds,
          );
        }
      }
      // Settings in each deletion's scope, resident tab or not: a deleted
      // epic's settings must not silently survive it, and a same-id Task on
      // another host keeps its own - matching `useEpicBatchDelete`.
      clearDeletedEpicRunSettings(scopes);
      // Only what this window lost: a same-id Task it holds on a host that
      // did not delete it stays open (`epicIdsLostInWindow`).
      const lostIds = epicIdsLostInWindow(scopes, activeHostIdOrNull());
      const openEpicIds = new Set(collectOpenEpicIds());
      let anyWasActive = false;
      for (const epicId of lostIds) {
        if (!openEpicIds.has(epicId) && activeEpicIdRef.current !== epicId) {
          continue;
        }
        if (activeEpicIdRef.current === epicId) anyWasActive = true;
        announceEpicLoss(
          epicId,
          {
            kind: "deleted",
            attribution: deleterOfOwnNotification(notification),
            title: readEpicTitle(epicTitlesById, epicId),
          },
          false,
        );
      }
      // One coordinated call over the WHOLE notification batch - not a loop
      // of single-epic calls - so a pair of Epics that are both sides of the
      // same split (or that duplicate a ref across groups) collapse in one
      // coordinator transaction instead of firing a separate transaction
      // (and a separate persistence flush) per epic for what is semantically
      // one event.
      for (const epicId of lostIds) dropPendingPoolCheck(epicId);
      tabCommandCoordinator.handleEpicAccessLoss(lostIds, notification.userId);
      if (anyWasActive) {
        useEpicCanvasStore.setState({ activeTabId: null });
        void navigate({ ...LANDING_ROUTE, replace: true });
      }
    };

    const controller = getEpicSessionController();
    const searches = new Map<string, HolderSearch>();
    const dropSearch = (epicId: string): void => {
      searches.get(epicId)?.abort.abort();
      searches.delete(epicId);
    };
    const searchAfterRefusal = (
      epicId: string,
      refusedBy: string | null,
      reason: "revoked" | "unavailable" | "computer",
    ): void => {
      if (queryClient === undefined) return;
      const heldByComputer = reason === "computer";
      // Kept across the opens one search leads to, so a server that says it
      // has the task and then refuses it is not tried again and again.
      const refusedHostIds = new Set(searches.get(epicId)?.refusedHostIds);
      dropSearch(epicId);
      if (refusedBy !== null) refusedHostIds.add(refusedBy);
      const userId = signedInViewer();
      const search: HolderSearch = {
        refusedHostIds,
        abort: new AbortController(),
        opening: false,
      };
      searches.set(epicId, search);
      controller.presentRefusal(epicId, { unserved: "looking", computers: [] });
      void searchTaskHolder(
        { queryClient, taskId: epicId, refusedHostIds, heldByComputer },
        search.abort.signal,
      ).then((outcome) => {
        if (search.abort.signal.aborted || signedInViewer() !== userId) return;
        if (outcome.kind === "open") {
          search.opening = true;
          controller.openOnHost(epicId, outcome.hostId);
          return;
        }
        // A refusal can belong to just one computer. Once the lookup rules
        // out another holder, a confirmed loss of role ends the tab.
        if (
          outcome.kind === "no-access" &&
          (reason === "revoked" || outcome.denied) &&
          !heldByComputer
        ) {
          if (
            unservedOf(controller.readPresentation(epicId)) !== "looking" ||
            !collectOpenEpicIds().includes(epicId)
          )
            return;
          dropSearch(epicId);
          runClose(epicId, { kind: "revoked" }, undefined);
          return;
        }
        controller.presentRefusal(epicId, {
          unserved: heldByComputer ? "computer" : outcome.kind,
          computers: outcome.kind === "not-found" ? outcome.computers : [],
        });
      });
    };
    /**
     * Ends the searches whose page is gone (a Retry, a closed tab, another
     * account) and starts one for the task on screen that Traycer cloud knows
     * and leaves to its computer.
     */
    const syncSearches = (): void => {
      for (const [epicId, search] of Array.from(searches)) {
        const presentation = controller.readPresentation(epicId);
        if (
          presentation === null ||
          (!search.opening && unservedOf(presentation) === undefined)
        )
          dropSearch(epicId);
      }
      const epicId = activeEpicIdRef.current;
      if (epicId === null || loaded.has(epicId)) return;
      if (searches.get(epicId)?.opening === false) return;
      if (unservedOf(controller.readPresentation(epicId)) !== "computer")
        return;
      searchAfterRefusal(epicId, POOL_HOST_ID, "computer");
    };
    let syncQueued = false;
    const queueSyncSearches = (): void => {
      if (syncQueued) return;
      syncQueued = true;
      queueMicrotask(() => {
        syncQueued = false;
        if (!disposed) syncSearches();
      });
    };
    syncSearchesRef.current = queueSyncSearches;
    const unsubscribeController = controller.subscribe(queueSyncSearches);

    /** Refused on its first open here, on screen. */
    const isFirstOpen = (epicId: string): boolean =>
      queryClient !== undefined &&
      activeEpicIdRef.current === epicId &&
      !loaded.has(epicId);
    const goneReason = (
      epicId: string,
      state: OpenEpicState,
    ): DeadEpicReason | null =>
      deadEpicReason(state) ??
      (state.snapshotFetchError?.code === "FORBIDDEN" && isFirstOpen(epicId)
        ? { kind: "revoked" }
        : null);

    /** Starts the search that answers a first open's refusal, if this is one. */
    const searchesInstead = (
      epicId: string,
      handle: OpenEpicStoreHandle | null,
      reason: DeadEpicReason,
    ): boolean => {
      if (
        handle === null ||
        reason.kind === "deleted" ||
        !isFirstOpen(epicId) ||
        holdsUnsyncedWork(handle.store.getState())
      )
        return false;
      searchAfterRefusal(
        epicId,
        getEpicSessionHandleHostId(handle),
        reason.kind,
      );
      return true;
    };

    // Only the viewer-scoped pool can distinguish a team refusal from a
    // revocation. Keep the outgoing handle for the normal edit-carrying swap.
    const checks = new Map<string, () => void>();
    const checkTeamRefusal = (
      handle: OpenEpicStoreHandle | null,
      reason: DeadEpicReason,
    ): boolean => {
      if (reason.kind !== "revoked" || handle === null) return false;
      const { epicId, userId } = handle;
      if (
        queryClient === undefined ||
        userId === null ||
        handle.hostId === POOL_HOST_ID
      )
        return false;
      const retry = () => {
        if (!current() || timer === undefined) return;
        window.clearTimeout(timer);
        void check();
      };
      const redirect = controller.redirectTeamRefusal(handle, {
        kind: "checking",
        retry,
      });
      if (redirect !== "checking") return redirect === "handled";
      const pacer = processReconnectEngine().createRebuildPacer();
      pacer.markBuilt(Date.now(), POOL_HOST_ID);
      pacer.nextRebuildDelayMs(Date.now());
      let timer: number | undefined;
      let redirected = false;
      const stop = () => {
        window.clearTimeout(timer);
        checks.delete(epicId);
      };
      checks.set(epicId, stop);
      const current = () => {
        const active = watchedSessions.get(epicId)?.handle;
        return (
          !disposed &&
          checks.get(epicId) === stop &&
          !moveOwnsAccess(epicId) &&
          active?.userId === userId &&
          registry.peek(epicId) === active &&
          useAuthStore.getState().profile?.userId === userId &&
          deadEpicReason(active.store.getState())?.kind === "revoked"
        );
      };
      const check = async (): Promise<void> => {
        if (!current()) return;
        timer = undefined;
        const verdict = readPoolTaskContexts(queryClient, [epicId], uuidv4());
        const result = (await verdict)?.[epicId];
        if (!current()) return;
        // A missing task can still be racing its first cloud write. Outside
        // that window, absence settles the tab but cannot authorize a draft purge.
        const missing =
          result?.status === "confirmed-absent" ||
          (result?.status === "unknown" &&
            result.reason === "not-found-or-not-permitted");
        if (
          isDeniedTaskContext(result) ||
          (missing && !wasEpicCreatedRecentlyThisSession(epicId))
        ) {
          stop();
          runClose(epicId, { kind: "revoked" }, verdict);
          return;
        }
        if (!redirected && isFoundTaskContext(result)) {
          const computers = await readPersonalTaskComputers(
            queryClient,
            epicId,
            userId,
          );
          if (!current()) return;
          if (computers !== null) {
            // A positive lookup may race deletion. Route once, but keep
            // checking until the registry publishes the replacement.
            redirected = true;
            controller.redirectTeamRefusal(handle, {
              kind: "found",
              computers: computers.filter((id) => id !== handle.hostId),
            });
            if (!current()) return;
          }
        }
        // Space out restored tasks even when they all started together.
        pacer.markBuilt(Date.now(), POOL_HOST_ID);
        timer = window.setTimeout(
          () => void check(),
          pacer.nextRebuildDelayMs(Date.now()) * (1 + Math.random() * 0.25),
        );
      };
      void check();
      return true;
    };

    const deferClose = (
      epicId: string,
      current: OpenEpicStoreHandle | null,
      currentState: OpenEpicState | null,
      reason: DeadEpicReason,
    ): boolean => {
      // A team revocation needs a viewer-scoped verdict before any reroute.
      if (
        currentState &&
        deadEpicReason(currentState)?.kind === "revoked" &&
        checkTeamRefusal(current, reason)
      )
        return true;
      if (searchesInstead(epicId, current, reason)) {
        handled.delete(epicId);
        return true;
      }
      return false;
    };

    const ownDeletePending = (epicId: string) =>
      queryClient !== undefined &&
      readPendingDeleteEpicIds(queryClient).has(epicId);
    const evaluate = (epicId: string): void => {
      if (moveOwnsAccess(epicId) || handled.has(epicId)) return;
      const handle = registry.peek(epicId);
      if (handle === null) return;
      if (goneReason(epicId, handle.store.getState()) === null) return;
      handled.add(epicId);
      // Defer out of the firing store-subscription callback: `runClose` mutates
      // the canvas store and disposes the session, which must not run
      // re-entrantly inside the emit that triggered it.
      queueMicrotask(() => {
        if (disposed || moveOwnsAccess(epicId)) return;
        // Re-derive at fire time: the tab may have been closed by the user, the
        // session released, or a TRANSIENT `unavailable` error cleared on a
        // successful reconnect between scheduling and now. Acting on the stale
        // captured reason would force-close a tab that recovered (or toast for
        // one already gone). Drop the latch so a fresh signal re-evaluates.
        const current = registry.peek(epicId);
        const currentState = current === null ? null : current.store.getState();
        const reason =
          currentState === null ? null : goneReason(epicId, currentState);
        const stillOpen = collectOpenEpicIds().includes(epicId);
        if (reason === null || !stillOpen) {
          handled.delete(epicId);
          return;
        }
        // This window's own delete closes the tab from its answer, with its
        // own toast and navigation. A host that this app's transports told
        // `CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1` also tells every window of
        // the task, this one included, so acting here would close it twice. The
        // delete settling re-evaluates, so a deletion it did not close (its
        // answer lost) still closes here.
        if (reason.kind === "deleted" && ownDeletePending(epicId)) {
          handled.delete(epicId);
          return;
        }
        // Create-race grace: an `unavailable` (cloud NOT_FOUND) on an epic
        // this renderer created SECONDS AGO is far more likely the create
        // host's background cloud connect still in flight than a real
        // delete, so spend the bounded retry schedule re-subscribing before
        // believing it. The latch is dropped so the retry's own failure (a
        // fresh `snapshotFetchError`) re-enters this evaluation and takes
        // the next slot; past the last slot, the eject below runs as usual.
        //
        // Scoped to the race window, not the session: `requestFreshSnapshot`
        // is DESTRUCTIVE (it clears the unsynced queue and replaces the
        // replica), and an epic created hours ago has had every chance to
        // accumulate work a transient NOT_FOUND must not silently erase.
        // `holdsUnsyncedWork` is the second half of that guarantee - inside
        // the window there is nothing to lose yet, and if there somehow is,
        // the ordinary announced close runs instead of a silent discard.
        if (
          reason.kind === "unavailable" &&
          wasEpicCreatedRecentlyThisSession(epicId) &&
          !holdsUnsyncedWork(currentState)
        ) {
          // A pending retry owns this epic's verdict until it fires; a signal
          // landing meanwhile must neither double-schedule nor fall through
          // to the eject below.
          if (createGraceTimers.has(epicId)) {
            handled.delete(epicId);
            return;
          }
          const attempts = createGraceAttempts.get(epicId) ?? 0;
          if (attempts < CREATED_EPIC_UNAVAILABLE_RETRY_DELAYS_MS.length) {
            const delay = CREATED_EPIC_UNAVAILABLE_RETRY_DELAYS_MS[attempts];
            createGraceAttempts.set(epicId, attempts + 1);
            handled.delete(epicId);
            const timer = window.setTimeout(() => {
              createGraceTimers.delete(epicId);
              const live = registry.peek(epicId);
              if (live === null || moveOwnsAccess(epicId)) return;
              // Re-derive at fire time, exactly like the eject path above: a
              // session that recovered (or died for a DIFFERENT, first-hand
              // reason) must not be torn down and re-dialed by a stale grace.
              const liveState = live.store.getState();
              const liveReason = deadEpicReason(liveState);
              if (liveReason === null || liveReason.kind !== "unavailable") {
                return;
              }
              // Re-check the destructive precondition too: local work can
              // appear during the delay (an offline edit, a dirty artifact
              // room), and `requestFreshSnapshot` would discard it with no
              // trace. Hand the verdict back to the announced close instead -
              // what this epic would have got without the grace.
              if (holdsUnsyncedWork(liveState)) {
                if (!collectOpenEpicIds().includes(epicId)) return;
                // Re-arm the latch the grace dropped, so `runClose` stays
                // once-per-epic against the emits its own teardown fires.
                handled.add(epicId);
                runClose(epicId, liveReason, undefined);
                return;
              }
              live.requestFreshSnapshot();
            }, delay);
            createGraceTimers.set(epicId, timer);
            return;
          }
        }
        if (deferClose(epicId, current, currentState, reason)) return;
        runClose(epicId, reason, undefined);
      });
    };

    // The controller also installs refused candidates. Keep the same read
    // and backoff through a second refusal while the pool opens.
    const settleCheckOnReplacement = (
      handle: OpenEpicStoreHandle,
      state: OpenEpicState,
    ): void => {
      const { epicId } = handle;
      if (
        handle.hostId !== POOL_HOST_ID &&
        handle.userId === watchedSessions.get(epicId)?.handle.userId &&
        !state.snapshotLoaded &&
        deadEpicReason(state)?.kind === "revoked"
      )
        return;
      checks.get(epicId)?.();
    };

    const stopWatchingClosedTasks = (openSet: ReadonlySet<string>): void => {
      for (const epicId of loaded) {
        if (!openSet.has(epicId)) loaded.delete(epicId);
      }
      for (const [epicId, watched] of [...watchedSessions.entries()]) {
        if (openSet.has(epicId) && registry.peek(epicId) !== null) continue;
        watched.unsubscribe();
        useAppLocalNotificationsStore.getState().stopWatchingEpicAccess(epicId);
        watchedSessions.delete(epicId);
        checks.get(epicId)?.();
        // Allow a reopened (e.g. re-granted) epic to be evaluated afresh.
        handled.delete(epicId);
        // A departed tab's pending grace retry must not re-dial a session the
        // user already left; the spent-attempts record goes with it so a
        // reopen starts the schedule over.
        clearCreateGraceTimer(epicId);
        createGraceAttempts.delete(epicId);
        disarmForbiddenRecovery(epicId);
      }
    };

    const observeMove = (handle: OpenEpicStoreHandle) => {
      const { epicId } = handle;
      return taskMoveFor(handle).watchAccess((held) => {
        handled.delete(epicId);
        if (held) {
          dropSearch(epicId);
          disarmForbiddenRecovery(epicId);
          clearCreateGraceTimer(epicId);
          dropPendingPoolCheck(epicId);
          if (checks.has(epicId)) {
            checks.get(epicId)?.();
            getEpicSessionController().redirectTeamRefusal(handle, null);
          }
          return;
        }
        if (disposed || registry.peek(epicId) !== handle) return;
        syncForbiddenRecovery(epicId, handle.store.getState());
        evaluate(epicId);
      });
    };

    const reconcile = (): void => {
      const openEpicIds = collectOpenEpicIds();
      const openSet = new Set(openEpicIds);

      // The registry also emits on every keystroke's eligibility change; an
      // epic still watched through its mounted session costs one lookup.
      for (const epicId of openEpicIds) {
        const handle = registry.peek(epicId);
        if (handle === null) continue;
        const initialState = handle.store.getState();
        if (!initialState.accessLost && initialState.epicDeleted === null) {
          dropPendingPoolCheck(epicId);
        }
        const watched = watchedSessions.get(epicId);
        if (watched?.handle === handle) continue;
        watched?.unsubscribe();
        settleCheckOnReplacement(handle, initialState);
        handled.delete(epicId);
        // Claim the notice as soon as the task admits the viewer. A chat can
        // be refused and its notification displayed before the task reports
        // revocation. A fresh link without admission keeps the chat verdict.
        const { setEpicAccessNoticeOwner } =
          useAppLocalNotificationsStore.getState();
        if (watched === undefined && initialState.permissionRole === null) {
          setEpicAccessNoticeOwner(
            epicId,
            actingPermissionRole(initialState) === null ? "chat" : "task",
          );
        }
        // A computer that lets the person in answers an open question.
        const noteAccess = (state: OpenEpicState): void => {
          if (
            state.permissionRole === null ||
            state.accessLost ||
            state.epicDeleted !== null
          ) {
            return;
          }
          if (checks.has(epicId)) {
            checks.get(epicId)?.();
            getEpicSessionController().redirectTeamRefusal(handle, null);
          }
          setEpicAccessNoticeOwner(epicId, "task");
          if (handle.userId !== null) endAccessQuestion(handle.userId, epicId);
        };
        noteAccess(initialState);
        const noteLoaded = (state: OpenEpicState): void => {
          if (state.snapshotLoaded && !loaded.has(epicId)) {
            loaded.add(epicId);
            dropSearch(epicId);
          }
        };
        noteLoaded(initialState);
        const stopMove = observeMove(handle);
        const stopStore = handle.store.subscribe((state, prev) => {
          noteLoaded(state);
          if (prev.permissionRole === null || prev.accessLost)
            noteAccess(state);
          // Only the four "epic is gone" signals matter; skip the per-edit
          // store churn so `evaluate` isn't re-run on every keystroke.
          if (
            state.accessLost === prev.accessLost &&
            state.epicDeleted === prev.epicDeleted &&
            state.aheadTakenBack === prev.aheadTakenBack &&
            state.snapshotFetchError === prev.snapshotFetchError
          ) {
            return;
          }
          if (!state.accessLost && state.epicDeleted === null) {
            dropPendingPoolCheck(epicId);
          }
          if (deadEpicReason(state)?.kind !== "revoked") {
            if (state.epicDeleted !== null) checks.get(epicId)?.();
            handled.delete(epicId);
          }
          syncForbiddenRecovery(epicId, state);
          evaluate(epicId);
        });
        watchedSessions.set(epicId, {
          handle,
          unsubscribe: () => {
            stopStore();
            stopMove();
          },
        });
        // Catch a session already dead at subscribe time (signal landed before
        // this coordinator observed the session).
        syncForbiddenRecovery(epicId, initialState);
        evaluate(epicId);
      }
      stopWatchingClosedTasks(openSet);
    };

    const signedInUserId = useAuthStore.getState().profile?.userId ?? null;
    if (signedInUserId !== null) resumeAccessQuestions(signedInUserId);
    const unsubscribeAccount = useAuthStore.subscribe((next, prev) => {
      const userId = next.profile?.userId ?? null;
      if (userId === (prev.profile?.userId ?? null)) return;
      for (const stop of checks.values()) stop();
      if (userId !== null) resumeAccessQuestions(userId);
    });

    reconcile();
    const unsubscribeRegistry = registry.subscribe(reconcile);
    const unsubscribeCanvas = useEpicCanvasStore.subscribe((next, prev) => {
      if (next.openTabOrder === prev.openTabOrder) return;
      reconcile();
    });
    const unsubscribeOwnDeletes =
      queryClient === undefined
        ? () => undefined
        : queryClient.getMutationCache().subscribe((event) => {
            if (
              event.type !== "updated" ||
              event.mutation.state.status === "pending" ||
              !matchMutation(
                { mutationKey: epicMutationKeys.batchDelete() },
                event.mutation,
              )
            ) {
              return;
            }
            for (const epicId of collectOpenEpicIds()) evaluate(epicId);
          });
    const unsubscribeChats = listenForOwnChatDeletions();
    const unsubscribeDeletedEpicNotifications =
      subscribeDeletedEpicNotifications((notification) => {
        const currentUserId =
          useAuthStore.getState().contextMetadata?.userId ?? null;
        if (currentUserId === null || notification.userId !== currentUserId) {
          return;
        }
        applyDeletedEpicNotification(notification);
      });

    return () => {
      disposed = true;
      syncSearchesRef.current = () => undefined;
      unsubscribeController();
      for (const epicId of Array.from(searches.keys())) dropSearch(epicId);
      unsubscribeAccount();
      unsubscribeRegistry();
      unsubscribeCanvas();
      unsubscribeOwnDeletes();
      unsubscribeChats();
      unsubscribeDeletedEpicNotifications();
      for (const [epicId, watched] of watchedSessions) {
        watched.unsubscribe();
        useAppLocalNotificationsStore.getState().stopWatchingEpicAccess(epicId);
      }
      watchedSessions.clear();
      for (const stop of checks.values()) stop();
      for (const timer of createGraceTimers.values()) {
        window.clearTimeout(timer);
      }
      createGraceTimers.clear();
      for (const unsubscribe of forbiddenWatches.values()) unsubscribe();
      forbiddenWatches.clear();
      stopPoolWake();
      pendingPoolChecks.clear();
    };
  }, [navigate, queryClient]);

  return null;
}

const KEPT_DRAFT_TOAST_DESCRIPTION = "Your unsent draft is in Drafts.";
const OPEN_DRAFTS_ACTION_LABEL = "Open Drafts";

function isOwnComputerHostId(hostId: string | null): boolean {
  if (hostId === null) return false;
  const entry = readHostDirectoryEntry(hostId);
  if (entry === null || !isMachineHostDirectoryEntry(entry)) return false;
  if (isTeamComputer(entry)) return false;
  return readHostOwner(hostId)?.kind !== "team";
}

function hasKeptOwnComputerChatDraft(
  epicId: string,
  queryClient: QueryClient | undefined,
  viewerUserId: string | null,
): boolean {
  const { drafts, pendingSubmittedDraftDeletes } =
    useComposerDraftStore.getState();
  for (const [key, draft] of Object.entries(drafts)) {
    if (draft === undefined || draft.draftId === null) continue;
    if (Object.hasOwn(pendingSubmittedDraftDeletes, draft.draftId)) continue;
    const address = chatDraftAddressFromKey(key);
    if (address === null || address.epicId !== epicId) continue;
    if (isEmptyLandingDraftContent(draft.content)) continue;
    // Drafts lists a local row only while its computer's mirror is held, and
    // the task's own mirrors are released as its tabs close.
    const { ownerHostId } = draft;
    if (
      ownerHostId !== null &&
      ownerHostId === readLandingAdoptionHostId() &&
      hasDraftMirrorSession(ownerHostId) &&
      isOwnComputerHostId(ownerHostId)
    ) {
      return true;
    }
  }
  if (queryClient === undefined || viewerUserId === null) return false;
  const poolList = queryClient.getQueryData(
    poolDraftListOptions(viewerUserId, null).queryKey,
  );
  if (poolList === undefined) return false;
  return poolList.drafts.some(
    (draft) =>
      draft.kind === "chat-composer" &&
      draft.target.epicId === epicId &&
      draft.target.chatId !== null &&
      !Object.hasOwn(pendingSubmittedDraftDeletes, draft.draftId) &&
      !isEmptyLandingDraftContent(draft.portable.content) &&
      isOwnComputerHostId(draft.ownerHostId),
  );
}

function showRevokedEpicAccessNotice(
  epicId: string,
  message: string,
  channel: { readonly id: string; info: (text: string) => unknown },
  keptLocalChatDraft: boolean,
): void {
  useAppLocalNotificationsStore
    .getState()
    .recordEpicAccessLostNotification({ epicId, message });
  if (!keptLocalChatDraft) {
    channel.info(message);
    return;
  }
  toast.info(message, {
    id: channel.id,
    cancel: null,
    description: KEPT_DRAFT_TOAST_DESCRIPTION,
    action: {
      label: OPEN_DRAFTS_ACTION_LABEL,
      onClick: () => {
        useDesktopDialogStore.getState().openDrafts("menu");
      },
    },
  });
}

function isDeniedTaskContext(result: TaskContextResult | undefined): boolean {
  return result?.status === "unknown" && result.reason === "denied";
}

type PoolVerdict = Promise<Readonly<
  Record<string, TaskContextResult | undefined>
> | null>;

/**
 * Ask Traycer cloud (via the person-scoped `POOL_HOST_ID` client) for fresh
 * task-context resolutions for `taskIds`. Returns `null` when cloud is
 * unavailable, unauthorized, or the request fails. Each read uses its own
 * key so an earlier cached answer never settles a newer check.
 */
async function readPoolTaskContexts(
  queryClient: QueryClient | undefined,
  taskIds: readonly string[],
  checkId: string,
): PoolVerdict {
  if (taskIds.length === 0) return null;
  if (!authorizesCloudCapability(useAuthStore.getState().status)) return null;
  const cloud = resolveNamedHostClient(getHostBindingSnapshot(), POOL_HOST_ID);
  if (cloud === null || queryClient === undefined) return null;
  const params = { taskIds: [...taskIds] };
  const request = ({ signal }: { readonly signal: AbortSignal }) =>
    cloud.requestWithSignal("epic.getTaskContexts", params, signal);
  try {
    const { tasks } = await queryClient.fetchQuery({
      queryKey: [
        ...hostQueryKeys.scope(POOL_HOST_ID),
        "operation",
        "access-notice",
        checkId,
        "epic.getTaskContexts",
        params,
      ],
      queryFn: request,
      networkMode: "always",
      retry: false,
      staleTime: 0,
      gcTime: 0,
    });
    return tasks;
  } catch {
    return null;
  }
}

/** Only ask the person-scoped pool. A collaborator's chat host is not ours. */
async function readPersonalTaskComputers(
  queryClient: QueryClient,
  taskId: string,
  userId: string,
): Promise<string[] | null> {
  const cloud = resolveNamedHostClient(getHostBindingSnapshot(), POOL_HOST_ID);
  if (cloud === null) return null;
  try {
    const { hosts } = await queryClient.fetchQuery({
      queryKey: [
        ...hostQueryKeys.scope(POOL_HOST_ID),
        "operation",
        "access-notice",
        uuidv4(),
        "epic.listTaskHosts",
        { taskId },
      ],
      queryFn: ({ signal }) =>
        cloud.requestWithSignal("epic.listTaskHosts", { taskId }, signal),
      networkMode: "always",
      retry: false,
      gcTime: 0,
    });
    return hosts
      .filter(
        ({ principal, sandboxEnd, label }) =>
          principal.kind === "user" &&
          principal.id === userId &&
          sandboxEnd === null &&
          label === null,
      )
      .map((host) => host.hostId);
  } catch {
    // A refused list is not an empty list. Ask again after the next
    // viewer-scoped verdict, so a temporary refusal cannot pin us to the pool.
    return null;
  }
}

const EMAIL_SHAPED = /^\S+@\S+$/;

/**
 * Who deleted the epics of a notification this app's own windows sent: the
 * account signed in here, which is the only one whose notifications are
 * applied. Named as a computer names the deleter of its own delete, by the
 * profile's name (the account's name, else its provider handle), so this
 * window reads the same words whichever of the two closes it first. Never by
 * an email, which a profile without a name can fall back to, or the id.
 */
function deleterOfOwnNotification(
  notification: DeletedEpicNotification,
): EpicDeletedAttribution {
  const profile = useAuthStore.getState().profile;
  const own = profile?.userId === notification.userId ? profile : null;
  const name = own?.userName.trim() ?? "";
  const unnamed =
    name.length === 0 ||
    name === notification.userId ||
    EMAIL_SHAPED.test(name);
  return {
    deletedByTraycerUserId: notification.userId,
    deletedByDisplayName: unnamed ? null : name,
  };
}

/** One task being looked for after the server in use refused its first open. */
interface HolderSearch {
  readonly refusedHostIds: ReadonlySet<string>;
  readonly abort: AbortController;
  /** It was found, and is opening where it was. */
  opening: boolean;
}

function unservedOf(
  presentation: EpicSessionPresentationState | null,
): EpicSessionUnserved | undefined {
  return presentation?.kind === "failed" ? presentation.unserved : undefined;
}

function signedInViewer(): string | null {
  return useAuthStore.getState().profile?.userId ?? null;
}

type DeadEpicReason =
  | {
      readonly kind: "deleted";
      readonly attribution: EpicDeletedAttribution | null;
      readonly title: string | null;
    }
  | { readonly kind: "revoked" }
  | { readonly kind: "unavailable" };

// Closing the tabs drops their leases, but a shared chat can stay warm for
// ten minutes. Capture the old handles before closing so a replacement opened
// by a listener survives. A failed lookup alone says nothing about access.
function captureLostChats(
  task: OpenEpicStoreHandle | null,
  viewer: string | null,
  reason: DeadEpicReason,
): (() => void) | undefined {
  if (!task || viewer === null || reason.kind === "unavailable") return;
  const host = getEpicSessionHandleHostId(task) ?? task.hostId;
  const allHosts =
    host === POOL_HOST_ID ||
    (reason.kind === "deleted" && deletedSessionHome(task).cloudHome);
  const { chatRecords, chatRecordRefs } = task.store.getState();
  // The projected row can hide another host's same-id row. A restored tile
  // can already have subscribed before either list has arrived.
  const addresses = new Set<string>();
  if (!allHosts) {
    for (const ref of Object.values(chatRecordRefs.byKey)) {
      addresses.add(sessionKeyOf([ref.hostId, ref.chatId]));
    }
    const { tabsById, canvasByTabId } = useEpicCanvasStore.getState();
    for (const tab of Object.values(tabsById)) {
      if (tab?.epicId !== task.epicId) continue;
      const canvas = canvasByTabId[tab.tabId];
      if (!canvas) continue;
      for (const tile of Object.values(canvas.tilesByInstanceId)) {
        if (tile?.type === "chat")
          addresses.add(sessionKeyOf([tile.hostId, tile.id]));
      }
    }
  }
  const registry = getChatSessionRegistry();
  const lost = new Set(
    registry.listHandles().filter((session) => {
      if (session.epicId !== task.epicId || session.userId !== viewer)
        return false;
      // A computer can refuse a task that a different computer still serves.
      const chatHost = registry.hostIdForHandle(session);
      return (
        allHosts ||
        chatHost === host ||
        (chatHost !== null &&
          (chatRecords.byId[session.chatId]?.hostId === chatHost ||
            addresses.has(sessionKeyOf([chatHost, session.chatId]))))
      );
    }),
  );
  return () =>
    registry.forceReleaseWhere(task.epicId, (_id, _host, session) =>
      lost.has(session),
    );
}

/** Where the task of a deleted session was kept, and the session's computer. */
function deletedSessionHome(handle: OpenEpicStoreHandle | null): {
  readonly cloudHome: boolean;
  readonly localHome: boolean;
  readonly hostId: string | null;
} {
  const state = handle?.store.getState();
  const durability =
    state?.durabilityStatus ?? state?.retainedDurabilityStatus ?? null;
  const pre16Cloud =
    state !== undefined &&
    durability === null &&
    state.hasFreshCloudSyncStatus &&
    !state.durabilityLegsNegotiated;
  return {
    cloudHome:
      durability === "cloud" ||
      durability === "offline" ||
      pre16Cloud ||
      // Only a cloud task's end is named before the task has opened.
      state?.aheadTakenBack === "deleted",
    localHome: durability === "local" || durability === "promoting",
    hostId: handle === null ? null : getEpicSessionHandleHostId(handle),
  };
}

function removeDeletedSessionFromHistory(
  queryClient: QueryClient,
  userId: string,
  epicId: string,
  handle: OpenEpicStoreHandle | null,
): void {
  const { cloudHome, localHome, hostId } = deletedSessionHome(handle);
  if (!cloudHome && !localHome) {
    recordAmbiguousHistoryDelete(queryClient, userId);
  }
  if (cloudHome || hostId !== null) {
    removeDeletedEpicsFromCloudTaskCaches(
      queryClient,
      { hostId: cloudHome ? null : hostId, userId },
      [epicId],
    );
  } else {
    recheckTaskContextAnswers(queryClient, { hostId: null, userId }, [epicId]);
  }
  if (!cloudHome && !localHome) {
    invalidateAmbiguousHistory(queryClient, userId);
  }
}

const pendingHistoryRechecks = new WeakSet<Promise<unknown>>();

function invalidateAmbiguousHistory(
  queryClient: QueryClient,
  userId: string,
): void {
  markCloudEpicTasksResettingInvalidationForScope(queryClient, {
    hostId: null,
    userId,
  });
  const matchesHistory = (query: Query): boolean =>
    cloudEpicTasksQueryKeyMatchesScope(query.queryKey, {
      hostId: null,
      userId,
    });
  for (const query of queryClient
    .getQueryCache()
    .findAll({ predicate: matchesHistory })) {
    const pending =
      query.state.fetchStatus === "fetching" ? query.promise : undefined;
    if (pending !== undefined && !pendingHistoryRechecks.has(pending)) {
      pendingHistoryRechecks.add(pending);
      const recheck = (): Promise<void> => {
        const invalidation = queryClient.invalidateQueries(
          {
            queryKey: query.queryKey,
            exact: true,
            refetchType: "active",
          },
          { cancelRefetch: false },
        );
        pendingHistoryRechecks.delete(pending);
        return invalidation;
      };
      void pending.then(recheck, recheck);
    }
  }
  void queryClient.invalidateQueries(
    { predicate: matchesHistory },
    { cancelRefetch: false },
  );
}

function deadEpicReason(state: OpenEpicState): DeadEpicReason | null {
  if (state.epicDeleted !== null) {
    return { kind: "deleted", attribution: state.epicDeleted, title: null };
  }
  // Named by the opening of a chat, before the task itself was ever let in.
  if (state.aheadTakenBack === "deleted") {
    return { kind: "deleted", attribution: null, title: null };
  }
  if (state.accessLost || state.aheadTakenBack === "refused") {
    return { kind: "revoked" };
  }
  if (
    state.snapshotFetchError !== null &&
    isUnavailableEpicCode(state.snapshotFetchError.code)
  ) {
    // The host could not return a live room on (re)open. This surfaces a
    // delete OR a revoke indistinguishably, so the cause is left neutral.
    return { kind: "unavailable" };
  }
  return null;
}

/**
 * Whether the replica holds local work that has not reached the host -
 * offline-buffered ops (`unsyncedQueueSize`) or an un-flushed dirty signal
 * over the root doc or any artifact room. A fresh snapshot replaces only
 * the live handle's replica, so detached predecessors stay in the registry.
 */
function holdsUnsyncedWork(state: OpenEpicState | null): boolean {
  if (state === null) return false;
  return liveHandleHasUnsyncedEdits(state) || state.unsyncedQueueSize > 0;
}

const CHAT_RECORDS_METHOD = "epic.listChatRecords";

/** Whether `queryKey` is an `epic.listChatRecords` read of `epicId`, on any host. */
function isEpicChatRecordsKey(queryKey: unknown, epicId: string): boolean {
  if (
    !Array.isArray(queryKey) ||
    !hostQueryKeys.matchesMethodOnAnyHost(queryKey, CHAT_RECORDS_METHOD)
  ) {
    return false;
  }
  const params: unknown = queryKey[queryKey[1] === CHAT_RECORDS_METHOD ? 2 : 3];
  return (
    typeof params === "object" &&
    params !== null &&
    "epicId" in params &&
    params.epicId === epicId
  );
}

/**
 * Best-available live title for an epic: the projected Y.Doc/snapshot title,
 * else the active/MRU open-tab name (via the canvas store, so it matches the
 * strip), else `null` when nothing resolves.
 */
function resolveEpicTitle(epicId: string): string | null {
  return (
    liveEpicTitleFromHandle(getOpenEpicRegistry().peek(epicId)) ??
    epicTabName(epicId)
  );
}

function deletedEpicSubject(
  epicId: string,
  titleOverride: string | null,
): string {
  const title = titleOverride ?? resolveEpicTitle(epicId);
  return title === null ? "Task" : `Task "${title}"`;
}

// Sentence-initial subject for a toast: the quoted title, or a bare "This epic"
// when the title can't be resolved (never the quoted literal `"this epic"`).
function sentenceEpicSubject(epicId: string): string {
  const title = resolveEpicTitle(epicId);
  return title === null ? "This task" : `"${title}"`;
}

// Mid-sentence object form ("...access to <here>"): quoted title or lowercase
// "this epic" fallback.
function objectEpicSubject(epicId: string): string {
  const title = resolveEpicTitle(epicId);
  return title === null ? "this task" : `"${title}"`;
}

function readEpicTitle(
  titlesById: Readonly<Record<string, string | undefined>>,
  epicId: string,
): string | null {
  const title = titlesById[epicId];
  return title === undefined ? null : normalizeEpicTitle(title);
}

function normalizeEpicTitle(title: string): string | null {
  const trimmed = title.trim();
  return trimmed.length > 0 ? trimmed : null;
}
