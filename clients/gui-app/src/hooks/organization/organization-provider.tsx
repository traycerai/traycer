import { captureOrganizationDialogOpener } from "@/components/organization/organization-dialog-focus";
import { useRegisteredEpicLocalHome } from "@/lib/epic-selectors";
import {
  OrganizationContext,
  useOrganizationTasks,
  organizationPreflight,
  type OrganizationCommandAction,
} from "./organization-context";
import {
  OrganizationDialogHost,
  type OrganizationDialog,
} from "@/components/organization/organization-dialogs";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useShallow } from "zustand/react/shallow";
import { toast } from "sonner";
import {
  organizationSubscribeV12,
  organizationSubscribeV13,
  type OrganizationCommand,
  type OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mayHaveReachedHost } from "@traycer-clients/shared/host-transport/host-messenger";
import { useAuthService, useHostClient } from "@/lib/host";
import {
  readServingTierHostId,
  useAppServingDecision,
} from "@/lib/host/app-serving-decision";
import { authMutationKeys } from "@/lib/query-keys/auth-mutation-keys";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { invalidateEpicListPinned } from "@/hooks/epic/use-epic-list-pinned-query";
import { useHostMutation, useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  useHostNegotiatedMethodVersion,
  type NegotiatedMethodVersion,
} from "@/hooks/host/use-host-negotiated-method-version";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import {
  usePoolTierHostClient,
  useRoutedStreamClient,
} from "@/hooks/host/use-pool-tier";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { answersShown } from "@/lib/query/answers-shown";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  keepDroppedBotsOrdering,
  storedBotsOrdering,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useTabsStore } from "@/stores/tabs/store";
import { rememberBotOrders } from "@/stores/task-bots/bot-order-memory-store";
import {
  invalidateOrganizationFilteredCloudEpicTasks,
  refreshCloudEpicTasksOnHistoryInvalidation,
} from "@/lib/cloud-epic-tasks-query/cache";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import {
  isHostTransportFailure,
  isSilentHostError,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { overMenu } from "@/lib/toast/over-menu";
import {
  BOT_ORDER_CONFLICT_MESSAGE,
  botOrderAnswer,
  createBotOrderAnswers,
  upgradedBotOrders,
  isBotOrderScope,
  mergeBotOrders,
  nextBotOrderRequests,
  useServesBotOrders,
} from "./organization-bot-orders";
import {
  BotOrderEditsContext,
  createBotOrderEdits,
  type BotOrderEdits,
  type BotOrderSave,
  type BotOrderShown,
} from "./organization-bot-order-edits";

const EMPTY_TASK_IDS: string[] = [];

interface OrganizationLifecycle {
  readonly seenFailures: Set<string>;
  readonly commandsBeforeBaseline: Set<string>;
  failuresInitialized: boolean;
  confirmedView: OrganizationView | null;
  /** Bots orders answered before there was a view to hold them. */
  heldBotOrders: OrganizationView["botOrders"];
}

interface OrganizationIdentityScope {
  readonly hostId: string | null;
  readonly viewHostId: string | null;
  readonly userId: string | null;
  // `null` means no account-wide view has arrived; older hosts omit the token.
  historyInvalidation: string | undefined | null;
}

function mayMountOrganizationStreams(
  authorized: boolean,
  ownAccount: boolean,
  hostSupport: boolean | null,
): boolean {
  return (
    authorized &&
    ownAccount &&
    (readProcessHostRpcTierPlan().pool !== null || hostSupport === true)
  );
}

/** `organization.command` reads the catalog a created label names from 1.2 on. */
function commandNamesLabelCatalog(version: NegotiatedMethodVersion): boolean {
  if (version === null || version === false) return false;
  return version.major === 1 && version.minor >= 2;
}

/** One host-owned projection. React only subscribes and sends commands; it never queues edits. */
export function OrganizationProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [dialog, setDialog] = useState<{
    scope: string;
    value: OrganizationDialog;
    returnFocusTo: HTMLElement | null;
  } | null>(null);
  const client = usePoolTierHostClient(useHostClient());
  const readiness = useReactiveHostReadiness(client);
  const { hostId, requestContextUserId: userId } = readiness;
  const viewHostId = hostRpcServingTierHostId(
    "organization.read",
    hostId,
    readProcessHostRpcTierPlan(),
    null,
    useAppServingDecision("organization.read"),
    null,
  );
  const accountUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const auth = useAuthService();
  const identityScope = useRef<OrganizationIdentityScope | null>(null);
  useLayoutEffect(() => {
    identityScope.current = {
      hostId,
      viewHostId,
      userId: accountUserId === userId ? userId : null,
      historyInvalidation: null,
    };
    return () => {
      identityScope.current = null;
    };
  }, [hostId, viewHostId, userId, accountUserId]);
  const queryClient = useQueryClient();
  // Read at call time, so the re-read keeps one identity, and with it
  // `accept` and every subscription effect that depends on it.
  const latestAuth = useRef(auth);
  useLayoutEffect(() => {
    latestAuth.current = auth;
  }, [auth]);
  // A mutation with no observer: the cache still records it under its key,
  // but nothing here subscribes to its pending and settled states, which
  // during an import moved every few seconds and re-rendered this provider
  // and everything it draws on each time.
  const revalidateIdentity = useCallback(
    (expected: OrganizationIdentityScope): void => {
      void queryClient
        .getMutationCache()
        .build(queryClient, {
          mutationKey: authMutationKeys.revalidateContextAfterInvalidation(
            expected.userId,
          ),
          mutationFn: (scope: OrganizationIdentityScope) => {
            const account = useAuthStore.getState();
            if (
              identityScope.current !== scope ||
              scope.userId === null ||
              client.getActiveHostId() !== scope.hostId ||
              client.getRequestContextUserId() !== scope.userId ||
              account.contextMetadata?.userId !== scope.userId ||
              !authorizesCloudCapability(account.status)
            )
              return Promise.resolve(null);
            return latestAuth.current.revalidateCurrentContextAfterInvalidation();
          },
          retry: false,
        })
        .execute(expected)
        .catch(() => undefined);
    },
    [client, queryClient],
  );
  const scope = `${viewHostId}:${userId}`;
  const lifecycle = useRef<OrganizationLifecycle | null>(null);
  // The person's Bots-order saves belong to one computer and one person, as
  // the view does.
  const [edits] = useState(createBotOrderEdits);
  useLayoutEffect(() => {
    lifecycle.current = createLifecycle();
    edits.reset();
  }, [edits, scope]);
  const authorized = useAuthStore((s) => authorizesCloudCapability(s.status));
  const hostSupport = useHostMethodSupport(hostId, "organization.command");
  const createsTeamLabels = commandNamesLabelCatalog(
    useHostNegotiatedMethodVersion(client, "organization.command"),
  );
  // The projection is this account's or it is nobody's. Identity is the only
  // part of `supported` that governs whether the cached view may be SHOWN:
  // losing cloud authorization, or a handshake that has not landed, must not
  // empty a menu whose labels are still the signed-in account's, but a host
  // whose request context belongs to someone else must never be drawn.
  const ownAccount = userId !== null && userId === accountUserId;
  const supported = hostSupport === true && authorized && ownAccount;
  const streamAdmitted = mayMountOrganizationStreams(
    authorized,
    ownAccount,
    hostSupport,
  );
  const key = useMemo(
    () => organizationKeys.view(viewHostId, userId),
    [viewHostId, userId],
  );
  // A save the host could not save puts back, in the view, the order
  // confirmed before it, in place of what the host projected from it; through
  // `mergeBotOrders`, so a newer order the view holds stays.
  useLayoutEffect(
    () =>
      edits.onFailed((save) => {
        const view = queryClient.getQueryData<OrganizationView>(key);
        if (view === undefined) return;
        const botOrders = mergeBotOrders(
          view.botOrders,
          [
            {
              taskId: save.taskId,
              version: save.version,
              entries: [...save.shownBefore],
            },
          ],
          [save.taskId],
        );
        if (userId !== null)
          rememberBotOrders(userId, view.botOrders, botOrders);
        queryClient.setQueryData<OrganizationView>(key, { ...view, botOrders });
      }),
    [edits, key, queryClient, userId],
  );
  const [requests, setRequests] = useState<
    ReadonlyMap<string, readonly string[]>
  >(new Map());
  // One holder per open tab, so two tabs of one task are two holders and
  // the last to close releases it.
  const openTabIds = useEpicCanvasStore(
    useShallow((s) =>
      s.openTabOrder.flatMap((id) => (s.tabsById[id] ? [id] : [])),
    ),
  );
  const register = useCallback((id: string, ids: readonly string[]) => {
    setRequests((current) => new Map(current).set(id, ids));
    return () =>
      setRequests((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
  }, []);
  const requestedTasks = [...new Set([...requests.values()].flat())]
    .sort()
    .join(",");
  // Keyed on the set's contents, not on `requests`: a control registering a
  // task that is already subscribed must hand each subscription the same
  // array, or it reopens its stream and replays the answer it fetched at
  // mount over newer frames.
  const chunks = useMemo(() => {
    const taskIds = requestedTasks === "" ? [] : requestedTasks.split(",");
    const result: string[][] = [];
    for (let i = 0; i < taskIds.length; i += 100)
      result.push(taskIds.slice(i, i + 100));
    return [EMPTY_TASK_IDS, ...result];
  }, [requestedTasks]);
  // The open cloud tasks, apart from History's chunks: each is opted into its
  // Bots order by a request of its own few tasks.
  const [botOrderTasks, setBotOrderTasks] = useState<
    ReadonlyMap<string, string>
  >(new Map());
  const registerBotOrder = useCallback((id: string, taskId: string) => {
    setBotOrderTasks((current) => new Map(current).set(id, taskId));
    return () =>
      setBotOrderTasks((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
  }, []);
  const botOrderTaskKey = [...new Set(botOrderTasks.values())].sort().join(",");
  // Carried on from the requests made so far, so opening or closing one task
  // re-requests only the request it joins or leaves.
  const [botOrderRequests, setBotOrderRequests] = useState<{
    readonly taskKey: string;
    readonly requests: string[][];
  }>({ taskKey: "", requests: [] });
  if (botOrderRequests.taskKey !== botOrderTaskKey)
    setBotOrderRequests({
      taskKey: botOrderTaskKey,
      requests: nextBotOrderRequests(
        botOrderRequests.requests,
        botOrderTaskKey === "" ? [] : botOrderTaskKey.split(","),
      ),
    });
  const botOrderChunks = botOrderRequests.requests;
  const query = useHostQuery({
    client,
    method: "organization.read",
    params: { taskIds: [] },
    cacheKeyIdentity: [userId],
    options: { enabled: false, staleTime: Infinity },
  });
  const accept = useCallback(
    (next: OrganizationView, ids: readonly string[]) => {
      const current = identityScope.current;
      if (
        client.getRequestContextUserId() !== userId ||
        client.getActiveHostId() !== hostId ||
        current === null ||
        current.viewHostId !== viewHostId
      )
        return;
      // Task chunks can carry tokens from another subscription generation.
      // Keep only the account-wide baseline, including across reconnects.
      if (
        ids.length === 0 &&
        current.userId !== null &&
        useAuthStore.getState().contextMetadata?.userId === userId
      ) {
        const previous = current.historyInvalidation;
        current.historyInvalidation = next.historyInvalidation;
        if (previous !== null && previous !== next.historyInvalidation) {
          revalidateIdentity(current);
          void invalidateEpicListPinned(queryClient, hostId);
        }
      }
      // Failure history is durable. Only fresh subscription/refresh answers
      // establish the baseline; the read cache may predate this mount.
      const currentLifecycle = lifecycle.current;
      if (supported && currentLifecycle !== null) {
        const failures = next.failures.filter((failure) => {
          const id = failure.commandIds.join(",");
          if (currentLifecycle.seenFailures.has(id)) return false;
          currentLifecycle.seenFailures.add(id);
          return (
            currentLifecycle.failuresInitialized ||
            failure.commandIds.some((commandId) =>
              currentLifecycle.commandsBeforeBaseline.has(commandId),
            )
          );
        });
        currentLifecycle.failuresInitialized = true;
        currentLifecycle.commandsBeforeBaseline.clear();
        const failure = failures.at(-1);
        if (failure) toastOrganizationFailure(failure.reason, failure.message);
      }
      const requestedIds = new Set(ids);
      queryClient.setQueryData<OrganizationView>(key, (previous) => ({
        ...next,
        ready: previous?.ready || next.ready,
        // Task chunks can carry tokens from another subscription generation or
        // a slower upstream read, and an account-wide answer may omit the
        // optional marker; keep the last defined baseline marker.
        historyInvalidation:
          ids.length === 0
            ? (next.historyInvalidation ?? previous?.historyInvalidation)
            : previous?.historyInvalidation,
        taskLabels: {
          ...Object.fromEntries(
            Object.entries(previous?.taskLabels ?? {}).filter(
              ([id]) => !requestedIds.has(id),
            ),
          ),
          ...next.taskLabels,
        },
        // Bots orders come only from their own requests (`acceptBotOrders`).
        botOrders:
          previous === undefined
            ? currentLifecycle?.heldBotOrders
            : previous.botOrders,
      }));
    },
    [
      key,
      queryClient,
      client,
      userId,
      hostId,
      viewHostId,
      revalidateIdentity,
      supported,
    ],
  );
  // An answer to a Bots-order request brings the orders of the tasks it asked
  // about and nothing else: labels, History's state and pending edits stay
  // with the requests that own them. Orders answered before any view are held
  // for the first one.
  const acceptBotOrders = useCallback(
    (answered: OrganizationView["botOrders"], taskIds: readonly string[]) => {
      const current = identityScope.current;
      if (
        client.getRequestContextUserId() !== userId ||
        client.getActiveHostId() !== hostId ||
        current === null ||
        current.viewHostId !== viewHostId
      )
        return;
      if (answered === undefined) return;
      const view = queryClient.getQueryData<OrganizationView>(key);
      const currentLifecycle = lifecycle.current;
      const held =
        view === undefined ? currentLifecycle?.heldBotOrders : view.botOrders;
      const botOrders = mergeBotOrders(held, answered, taskIds);
      if (userId !== null) rememberBotOrders(userId, held, botOrders);
      if (view !== undefined)
        queryClient.setQueryData<OrganizationView>(key, { ...view, botOrders });
      else if (currentLifecycle !== null)
        currentLifecycle.heldBotOrders = botOrders;
    },
    [key, queryClient, client, userId, hostId, viewHostId],
  );
  // The one read after a pool save, when a stream answer came after it left:
  // only a newer version of an order the view still serves is taken.
  const upgradeBotOrders = useCallback(
    (answered: OrganizationView["botOrders"]) => {
      const current = identityScope.current;
      if (
        client.getRequestContextUserId() !== userId ||
        client.getActiveHostId() !== hostId ||
        current === null ||
        current.viewHostId !== viewHostId
      )
        return;
      const view = queryClient.getQueryData<OrganizationView>(key);
      if (view === undefined) return;
      const botOrders = upgradedBotOrders(view.botOrders, answered);
      if (botOrders === view.botOrders) return;
      if (userId !== null) rememberBotOrders(userId, view.botOrders, botOrders);
      queryClient.setQueryData<OrganizationView>(key, { ...view, botOrders });
    },
    [key, queryClient, client, userId, hostId, viewHostId],
  );
  const mutation = useHostMutation({
    client,
    method: "organization.command",
    mapVariables: (variables: {
      readonly command: OrganizationCommand;
      readonly userId: string | null;
      readonly hostId: string | null;
      /**
       * Called when the command ends with no answer; returns whether the
       * computer took it all the same, so that nothing is told as failed.
       */
      readonly noAnswer: (() => boolean) | null;
    }) => {
      organizationPreflight(client, variables.userId, "organization.command")();
      if (client.getActiveHostId() !== variables.hostId)
        throw new Error(
          "Organization device changed. Reopen this control to try again.",
        );
      return variables.command;
    },
    options: {
      mutationKey: organizationKeys.command(),
      onError: (error, variables) => {
        // A command with no answer that the computer took all the same has
        // not failed.
        if (
          mayHaveReachedHost(error) &&
          variables.noAnswer !== null &&
          variables.noAnswer()
        )
          return;
        // A Bots-order save the pool refused is told as the host tells the
        // same outcome, which it records as a failure: a conflict as one, any
        // other refusal with its own words. A request that never got an
        // answer, or was given up, is told as any other.
        if (
          variables.command.action.kind === "botOrder" &&
          !isSilentHostError(error) &&
          !isHostTransportFailure(error)
        ) {
          if (error.message.includes(BOT_ORDER_CONFLICT_MESSAGE))
            toastOrganizationFailure("conflict", BOT_ORDER_CONFLICT_MESSAGE);
          else toastOrganizationFailure("invalid", error.message);
          return;
        }
        overMenu(() =>
          toastFromHostError(error, "Couldn't save organization changes."),
        );
      },
    },
  });
  const { mutateAsync } = mutation;
  const sendCommand = useCallback(
    async (
      sent: OrganizationCommand,
      noAnswer: (() => boolean) | null,
    ): Promise<void> => {
      const current = lifecycle.current;
      if (current !== null && !current.failuresInitialized)
        current.commandsBeforeBaseline.add(sent.commandId);
      await mutateAsync({ command: sent, userId, hostId, noAnswer });
      if (
        client.getRequestContextUserId() !== userId ||
        client.getActiveHostId() !== hostId
      )
        throw new Error("Organization account changed.");
    },
    [mutateAsync, client, userId, hostId],
  );
  const command = useCallback(
    (action: OrganizationCommandAction): Promise<void> =>
      sendCommand({ commandId: crypto.randomUUID(), action }, null),
    [sendCommand],
  );
  // A saved drop keeps the task in Custom across later changes to the default.
  useLayoutEffect(
    () =>
      edits.onDropKept((save) => {
        keepDroppedBotsOrdering(save.taskId, save.orderingAtDrop);
      }),
    [edits],
  );
  const saveBotOrder = useCallback(
    (
      taskId: string,
      shown: BotOrderShown,
      entries: ReadonlyArray<string>,
      sorted: boolean,
    ) => {
      const save: BotOrderSave = {
        taskId,
        commandId: crypto.randomUUID(),
        version: shown.version,
        entries,
        shownBefore: shown.entries,
        orderingAtDrop: storedBotsOrdering(
          useLeftPanelStore.getState(),
          taskId,
        ),
        sorted,
      };
      if (!edits.begin(save)) return null;
      void sendBotOrder({
        save,
        edits,
        send: sendCommand,
        newestView: () => queryClient.getQueryData<OrganizationView>(key),
        viaPool: () =>
          readServingTierHostId(
            "organization.command",
            client.getActiveHostId(),
            null,
            null,
          ) === POOL_HOST_ID,
      });
      return save;
    },
    [client, edits, sendCommand, queryClient, key],
  );
  // A dropped order is held only while its task is shown, and the saves'
  // reads stop with the provider.
  const shownTasks = useShownTaskKey();
  useEffect(() => {
    edits.shown(shownTasks === "" ? [] : shownTasks.split("\n"));
  }, [edits, shownTasks]);
  useEffect(() => () => edits.reset(), [edits]);
  const botOrderEdits = useMemo(
    () => ({ edits, save: saveBotOrder }),
    [edits, saveBotOrder],
  );
  const refresh = useCallback(async () => {
    const auth = useAuthStore.getState();
    if (
      !supported ||
      hostId === null ||
      client.getActiveHostId() !== hostId ||
      client.getRequestContextUserId() !== userId ||
      auth.contextMetadata?.userId !== userId ||
      !authorizesCloudCapability(auth.status)
    )
      return;
    await queryClient.refetchQueries({
      queryKey: hostQueryKeys.methodScope(
        readServingTierHostId("organization.refresh", hostId, null, null),
        "organization.refresh",
      ),
      predicate: (entry) => entry.queryKey.at(-1) === userId,
      type: "active",
    });
  }, [supported, hostId, client, userId, queryClient]);
  useEffect(() => {
    const current = lifecycle.current;
    if (current === null) return;
    const view = query.data;
    // A Bots-order edit moves no History filter, and one retrying must not
    // hold History back.
    if (
      !supported ||
      !view?.ready ||
      view.pending.some((item) => !isBotOrderScope(item.scope))
    )
      return;
    const previous = current.confirmedView;
    if (previous !== null) {
      const contentChanged = organizationLabelContentChanged(previous, view);
      const markerMoved = organizationHistoryMarkerMoved(previous, view);
      if (contentChanged || markerMoved) {
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            readServingTierHostId("organization.history", hostId, null, null),
            "organization.history",
          ),
        });
      }
      if (markerMoved) {
        refreshCloudEpicTasksOnHistoryInvalidation(queryClient, {
          hostId: null,
          userId,
        });
      } else if (contentChanged) {
        invalidateOrganizationFilteredCloudEpicTasks(queryClient, {
          hostId: null,
          userId,
        });
      }
    }
    current.confirmedView = view;
  }, [query.data, supported, queryClient, lifecycle, hostId, userId]);
  const view = query.data;
  const [viewSource] = useState(createOrganizationViewSource);
  const shownView = ownAccount ? view : undefined;
  useLayoutEffect(() => {
    viewSource.publish(shownView);
  }, [viewSource, shownView]);
  useLayoutEffect(() => {
    edits.settle(view);
  }, [edits, view]);
  const openDialog = useCallback(
    (value: OrganizationDialog) => {
      const opener = captureOrganizationDialogOpener();
      setDialog((current) => ({
        scope,
        value,
        returnFocusTo:
          current?.scope === scope ? current.returnFocusTo : opener,
      }));
    },
    [scope],
  );
  const value = useMemo(
    () => ({
      supported,
      hostSupport,
      client,
      userId,
      createsTeamLabels,
      readView: viewSource.readView,
      subscribeView: viewSource.subscribeView,
      register,
      command,
      refresh,
      openDialog,
    }),
    [
      supported,
      hostSupport,
      client,
      userId,
      createsTeamLabels,
      viewSource,
      register,
      command,
      refresh,
      openDialog,
    ],
  );
  return (
    <OrganizationContext value={value}>
      <BotOrderEditsContext value={botOrderEdits}>
        {openTabIds.map((tabId) => (
          <OrganizationOpenTask
            key={tabId}
            tabId={tabId}
            registerBotOrder={registerBotOrder}
          />
        ))}
        {streamAdmitted
          ? chunks.map((ids) => (
              <OrganizationSubscription
                key={ids.join(",")}
                taskIds={ids}
                userId={userId}
                accept={accept}
              />
            ))
          : null}
        {streamAdmitted
          ? botOrderChunks.map((ids) => (
              <OrganizationBotOrderSubscription
                key={ids.join(",")}
                taskIds={ids}
                userId={userId}
                acceptBotOrders={acceptBotOrders}
                upgradeBotOrders={upgradeBotOrders}
                edits={edits}
              />
            ))
          : null}
        {children}
        <OrganizationDialogHost
          dialog={
            // The phone's Labels sheet is the desktop's Labels submenu, which
            // stays open, its label rows read-only, while edits can't be sent.
            // It is still never drawn for another account's host.
            dialog?.scope === scope &&
            (supported ||
              (ownAccount && dialog.value.kind === "task-labels-sheet"))
              ? dialog.value
              : null
          }
          onClose={() => setDialog(null)}
          returnFocusTo={dialog?.returnFocusTo}
        />
      </BotOrderEditsContext>
    </OrganizationContext>
  );
}

/**
 * What the person is told when the computer could not save an organization
 * edit it had taken (`view.failures`), or when the pool refused a Bots-order
 * save as the host records the same conflict.
 */
function toastOrganizationFailure(
  reason: OrganizationView["failures"][number]["reason"],
  message: string,
): void {
  overMenu(() =>
    toast.warning(
      reason === "conflict"
        ? "Organization changed elsewhere. Your pending edits were discarded."
        : "An organization edit couldn't be saved.",
      { description: message },
    ),
  );
}

/**
 * Sends one Bots-order save and ends it as the save lifecycle in
 * `organization-bot-order-edits.ts` says. The pool shows nothing of a save, so
 * any answer of its, taken or refused, is followed by one read of the task's
 * order, and the save is released once that read settles and the page has
 * heard its answer.
 * `viaPool` says whether the pool takes the command; read before the send and
 * again at the answer, either saying so is enough. A save the host took is
 * kept for its failure and released by the view that shows it; one it refused
 * is released here. A send that ended with no answer, where the computer may
 * still have the save, is told apart from a refusal, and everything decided
 * at its end, the notice and what becomes of the save, is read from one view:
 * `newestView`, the one the cache holds, which the page may not have drawn
 * yet. The pool's save ends after its read, so it reads that view again then.
 * A save the host took is handed that view too: what came of a save is never
 * read from a view the page drew before it.
 */
async function sendBotOrder(input: {
  readonly save: BotOrderSave;
  readonly edits: BotOrderEdits;
  readonly send: (
    command: OrganizationCommand,
    noAnswer: () => boolean,
  ) => Promise<void>;
  readonly newestView: () => OrganizationView | undefined;
  readonly viaPool: () => boolean;
}): Promise<void> {
  const { save, edits } = input;
  const sentToPool = input.viaPool();
  // Filled at the send's end with no answer. `newest` is the one view all
  // that is decided there is read from.
  const noAnswer: { ended: boolean; newest: OrganizationView | undefined } = {
    ended: false,
    newest: undefined,
  };
  let taken = true;
  try {
    await input.send(
      {
        commandId: save.commandId,
        action: {
          kind: "botOrder",
          taskId: save.taskId,
          expectedVersion: save.version,
          entries: [...save.entries],
        },
      },
      () => {
        noAnswer.ended = true;
        noAnswer.newest = input.newestView();
        return edits.shownTaken(save.commandId, noAnswer.newest);
      },
    );
  } catch {
    // `send` also throws for a save the computer took once the account or
    // the computer changed. That reads as refused here, and forgets nothing:
    // the same change resets the saves.
    taken = false;
  }
  if (sentToPool || input.viaPool()) {
    await edits.read(save.taskId).catch(() => undefined);
    // The page hears of the read's answer in a later turn. The held order
    // goes once it has, so the served order that takes its place is the
    // answer's, never the one from before the drop.
    await answersShown();
    if (taken) edits.kept(save);
    // The pool's save ends here, after its read.
    noAnswer.newest = input.newestView();
  } else if (taken) {
    edits.acknowledged(save, input.newestView());
    return;
  }
  if (noAnswer.ended) edits.unanswered(save, noAnswer.newest);
  else edits.release(save);
}

/**
 * The tasks the window shows, one per line: the active strip item's tabs, two
 * for a split. A task in a tab that is open and not shown is not among them.
 */
function useShownTaskKey(): string {
  const shownTabIds = useTabsStore((state) => {
    const item = state.items.find(
      (candidate) => candidate.id === state.activeItemId,
    );
    if (item === undefined) return "";
    const refs =
      item.kind === "tab"
        ? [item.ref]
        : [item.left, item.right].flatMap((side) =>
            side.kind === "tab" ? [side.ref] : [],
          );
    return refs
      .flatMap((ref) => (ref.kind === "epic" ? [ref.id] : []))
      .join("\n");
  });
  return useEpicCanvasStore((state) =>
    shownTabIds === ""
      ? ""
      : shownTabIds
          .split("\n")
          .flatMap((tabId) => {
            const tab = state.tabsById[tabId];
            return tab === undefined ? [] : [tab.epicId];
          })
          .join("\n"),
  );
}

function OrganizationSubscription(props: {
  readonly userId: string | null;
  readonly taskIds: string[];
  readonly accept: (view: OrganizationView, ids: readonly string[]) => void;
}) {
  const client = usePoolTierHostClient(useHostClient());
  const binding = useSurfaceHostStreamBinding(null);
  const streamClient = useRoutedStreamClient(
    "organization.subscribe",
    binding?.hostId ?? null,
    binding?.wsStreamClient ?? null,
    { userId: props.userId, computerScope: "app-serving-peer" },
  ).client;
  const { taskIds, accept, userId } = props;
  const lastFrame = useRef<OrganizationView | null>(null);
  const acceptFrame = useEffectEvent(
    (
      view: OrganizationView,
      source: NonNullable<typeof streamClient>,
      sourceUserId: string | null,
    ) => {
      if (source !== streamClient || sourceUserId !== userId) return;
      lastFrame.current = view;
      accept(view, taskIds);
    },
  );
  const poolBuild = readProcessHostRpcTierPlan().pool !== null;
  const { hostId } = useReactiveHostReadiness(client);
  const refreshSupported = useHostMethodSupport(hostId, "organization.refresh");
  const legacyClient = poolBuild ? null : client;
  const legacyAccept = poolBuild ? null : accept;
  const refresh = useHostQuery({
    client,
    method: "organization.refresh",
    params: { taskIds },
    cacheKeyIdentity: [props.userId],
    preflight: organizationPreflight(
      client,
      props.userId,
      "organization.refresh",
    ),
    options: {
      enabled: !poolBuild || refreshSupported === true,
      staleTime: Infinity,
      refetchOnMount: "always",
    },
  });
  // Only this mount's own successful answer is accepted. A task set that was
  // subscribed before keeps its earlier answer in the query cache, and a
  // remount is handed that answer at once, ahead of the refetch: labels
  // changed since then would be drawn as they were until the fresh view
  // lands. A failed refetch also counts as fetched after mount while `data`
  // stays the cached answer, so success is required too.
  const refreshedAfterMount = refresh.isFetchedAfterMount && refresh.isSuccess;
  useEffect(() => {
    if (refresh.data && refreshedAfterMount && lastFrame.current === null)
      accept(refresh.data, taskIds);
  }, [refresh.data, refreshedAfterMount, accept, taskIds]);
  useEffect(() => {
    // A new read key can show the existing subscription's latest view.
    const view = lastFrame.current;
    if (poolBuild && view !== null) accept(view, taskIds);
  }, [poolBuild, accept, taskIds]);
  useEffect(() => {
    if (streamClient === null) return;
    // A pool-free refresh yields to the previous frame through a transport
    // gap. A concrete subscription starts a fresh baseline.
    if (!poolBuild) lastFrame.current = null;
    let active = true;
    const session = streamClient.subscribe("organization.subscribe", {
      taskIds,
    });
    session.onServerFrame((envelope) => {
      const result =
        organizationSubscribeV13.serverFrameSchema.safeParse(envelope);
      if (active && result.success) {
        acceptFrame(result.data.view, streamClient, userId);
      }
    });
    return () => {
      active = false;
      if (poolBuild) lastFrame.current = null;
      session.close();
    };
  }, [legacyClient, legacyAccept, poolBuild, streamClient, userId, taskIds]);
  return null;
}

/**
 * A few open tasks opted into their Bots orders, sent only to a computer that
 * serves orders (`useServesBotOrders`) and never with no task. Its answers
 * hand the provider their orders alone (`acceptBotOrders`). A refresh answer
 * counts only while no stream answer arrived after it was sent, through a
 * stream reopened on the same computer too (`createBotOrderAnswers`).
 */
function OrganizationBotOrderSubscription(props: {
  readonly userId: string | null;
  readonly taskIds: string[];
  readonly acceptBotOrders: (
    answered: OrganizationView["botOrders"],
    taskIds: readonly string[],
  ) => void;
  readonly upgradeBotOrders: (answered: OrganizationView["botOrders"]) => void;
  readonly edits: BotOrderEdits;
}) {
  const { taskIds, acceptBotOrders, upgradeBotOrders, userId, edits } = props;
  const client = usePoolTierHostClient(useHostClient());
  const binding = useSurfaceHostStreamBinding(null);
  const routed = useRoutedStreamClient(
    "organization.subscribe",
    binding?.hostId ?? null,
    binding?.wsStreamClient ?? null,
    { userId, computerScope: "app-serving-peer" },
  );
  const streamClient = routed.client;
  const serves = useServesBotOrders(routed.peerHostId);
  const source = `${routed.peerHostId ?? ""}\n${userId ?? ""}`;
  const [answers] = useState(createBotOrderAnswers);
  const request = useMemo(
    () => ({ taskIds, botOrderTaskIds: taskIds }),
    [taskIds],
  );
  const poolBuild = readProcessHostRpcTierPlan().pool !== null;
  const { hostId } = useReactiveHostReadiness(client);
  const refreshSupported = useHostMethodSupport(hostId, "organization.refresh");
  const refreshes = serves && (!poolBuild || refreshSupported === true);
  // A real answer of this request, as it may be taken: it alone tells the
  // saves which of its tasks it served, and which it shows a save waiting on.
  const take = useEffectEvent((view: OrganizationView) => {
    const answer = botOrderAnswer(view, taskIds, edits.failed);
    edits.answered(
      answer.taskIds,
      answer.orders !== undefined,
      answer.projected,
    );
    return answer;
  });
  // The tasks the last stream answer was taken for, which its replay uses.
  const lastStreamedTaskIds = useRef<ReadonlyArray<string>>(taskIds);
  const refresh = useHostQuery({
    client,
    method: "organization.refresh",
    params: request,
    cacheKeyIdentity: [userId],
    preflight: () => {
      organizationPreflight(client, userId, "organization.refresh")();
      answers.refreshSent(source);
    },
    options: {
      enabled: refreshes,
      staleTime: Infinity,
      refetchOnMount: "always",
    },
  });
  // The one read after a pool save's answer: this request's own refresh,
  // awaited by its own promise, its answer taken from that promise rather
  // than from the query's data, which an unchanged answer leaves as it was.
  // Only while the query may run: a refetch runs even while it is disabled.
  const { refetch } = refresh;
  const readOnce = useEffectEvent(async (): Promise<void> => {
    const result = await refetch();
    if (!result.isSuccess) return;
    if (answers.refreshIsLatest(source)) {
      const answer = take(result.data);
      acceptBotOrders(answer.orders, answer.taskIds);
      return;
    }
    // A stream answer came after this read left, and stands: from the read,
    // only a newer version of an order still served.
    upgradeBotOrders(botOrderAnswer(result.data, taskIds, edits.failed).orders);
  });
  useEffect(
    () =>
      refreshes ? edits.registerRead(taskIds, () => readOnce()) : undefined,
    [edits, refreshes, taskIds],
  );
  // As `OrganizationSubscription`: only this mount's own successful answer.
  const refreshedAfterMount = refresh.isFetchedAfterMount && refresh.isSuccess;
  useEffect(() => {
    if (
      refresh.data !== undefined &&
      refreshedAfterMount &&
      answers.refreshIsLatest(source)
    ) {
      const answer = take(refresh.data);
      acceptBotOrders(answer.orders, answer.taskIds);
    }
  }, [acceptBotOrders, answers, refresh.data, refreshedAfterMount, source]);
  useEffect(() => {
    // A new read key shows the latest stream answer, when it is the latest.
    // Before any stream answer there is none, and nothing was answered.
    const streamed = answers.lastStreamed(source);
    if (!answers.refreshIsLatest(source) && streamed !== undefined)
      acceptBotOrders(streamed, lastStreamedTaskIds.current);
  }, [acceptBotOrders, answers, source]);
  const acceptFrame = useEffectEvent(
    (
      view: OrganizationView,
      from: NonNullable<typeof streamClient>,
      fromUserId: string | null,
    ) => {
      if (from !== streamClient || fromUserId !== userId) return;
      // What it shows of saves still waiting is decided before it counts as
      // the latest answer.
      const answer = take(view);
      answers.streamed(source, answer.orders);
      // Paired with the orders `answers` keeps, which only an answer that
      // carries orders replaces.
      if (answer.orders !== undefined)
        lastStreamedTaskIds.current = answer.taskIds;
      acceptBotOrders(answer.orders, answer.taskIds);
    },
  );
  useEffect(() => {
    if (streamClient === null || !serves) return;
    let active = true;
    const session = streamClient.subscribe("organization.subscribe", request);
    session.onServerFrame((envelope) => {
      const result =
        organizationSubscribeV12.serverFrameSchema.safeParse(envelope);
      if (active && result.success)
        acceptFrame(result.data.view, streamClient, userId);
    });
    return () => {
      active = false;
      session.close();
    };
  }, [request, serves, streamClient, userId]);
  return null;
}

/**
 * The view the provider's consumers read, outside the context value. Every
 * frame replaces the view, and only the consumers whose slice moved may
 * re-render (`useOrganizationView`).
 */
function createOrganizationViewSource() {
  let current: OrganizationView | undefined;
  const listeners = new Set<() => void>();
  return {
    readView: (): OrganizationView | undefined => current,
    subscribeView: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish: (view: OrganizationView | undefined): void => {
      if (view === current) return;
      current = view;
      for (const listener of [...listeners]) listener();
    },
  };
}

function organizationHistoryMarkerMoved(
  previous: OrganizationView,
  next: OrganizationView,
): boolean {
  // `undefined -> value` establishes the first baseline (e.g. when a task
  // chunk landed before the account-wide baseline) and is not a move.
  return (
    previous.historyInvalidation !== undefined &&
    next.historyInvalidation !== undefined &&
    previous.historyInvalidation !== next.historyInvalidation
  );
}

function organizationLabelContentChanged(
  previous: OrganizationView,
  next: OrganizationView,
): boolean {
  if (JSON.stringify(previous.catalog) !== JSON.stringify(next.catalog))
    return true;
  // Loading metadata for a new page must not invalidate the page that loaded it.
  return Object.entries(previous.taskLabels).some(
    ([id, labels]) =>
      Object.hasOwn(next.taskLabels, id) &&
      JSON.stringify(labels) !== JSON.stringify(next.taskLabels[id]),
  );
}

function createLifecycle(): OrganizationLifecycle {
  return {
    seenFailures: new Set(),
    commandsBeforeBaseline: new Set(),
    failuresInitialized: false,
    confirmedView: null,
    heldBotOrders: undefined,
  };
}
/**
 * An open tab's task's organization: its labels, and while the task is in
 * the cloud its Bots order. A task only on this computer has no order. A tab
 * reused for another task releases the one it held and takes the other.
 */
function OrganizationOpenTask(props: {
  readonly tabId: string;
  readonly registerBotOrder: (id: string, taskId: string) => () => void;
}) {
  const { tabId, registerBotOrder } = props;
  const taskId = useEpicCanvasStore((s) =>
    s.tabsById[tabId] ? s.tabsById[tabId].epicId : null,
  );
  const isLocal = useRegisteredEpicLocalHome(taskId);
  const cloudTaskId = isLocal ? null : taskId;
  useOrganizationTasks(cloudTaskId === null ? [] : [cloudTaskId]);
  const id = useId();
  useEffect(
    () =>
      cloudTaskId === null ? undefined : registerBotOrder(id, cloudTaskId),
    [cloudTaskId, id, registerBotOrder],
  );
  return null;
}
