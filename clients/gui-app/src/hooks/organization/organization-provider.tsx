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
  organizationSubscribeV11,
  type OrganizationAction,
  type OrganizationCommand,
  type OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useAuthService, useHostClient } from "@/lib/host";
import {
  readServingTierHostId,
  useAppServingDecision,
} from "@/lib/host/app-serving-decision";
import { authMutationKeys } from "@/lib/query-keys/auth-mutation-keys";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useHostMutation, useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import {
  usePoolTierHostClient,
  useRoutedStreamClient,
} from "@/hooks/host/use-pool-tier";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";

const EMPTY_TASK_IDS: string[] = [];

interface OrganizationLifecycle {
  readonly seenFailures: Set<string>;
  readonly commandsBeforeBaseline: Set<string>;
  failuresInitialized: boolean;
  confirmedView: OrganizationView | null;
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
    useAppServingDecision(),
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
  useLayoutEffect(() => {
    lifecycle.current = createLifecycle();
  }, [scope]);
  const authorized = useAuthStore((s) => authorizesCloudCapability(s.status));
  const hostSupport = useHostMethodSupport(hostId, "organization.command");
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
  const [requests, setRequests] = useState<
    ReadonlyMap<string, readonly string[]>
  >(new Map());
  const openIds = useEpicCanvasStore(
    useShallow((s) =>
      s.openTabOrder.flatMap((id) =>
        s.tabsById[id] ? [s.tabsById[id].epicId] : [],
      ),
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
        if (previous !== null && previous !== next.historyInvalidation)
          revalidateIdentity(current);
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
        if (failure)
          toast.warning(
            failure.reason === "conflict"
              ? "Organization changed elsewhere. Your pending edits were discarded."
              : "An organization edit couldn't be saved.",
            { description: failure.message },
          );
      }
      const requestedIds = new Set(ids);
      queryClient.setQueryData<OrganizationView>(key, (previous) => ({
        ...next,
        ready: previous?.ready || next.ready,
        taskLabels: {
          ...Object.fromEntries(
            Object.entries(previous?.taskLabels ?? {}).filter(
              ([id]) => !requestedIds.has(id),
            ),
          ),
          ...next.taskLabels,
        },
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
  const mutation = useHostMutation({
    client,
    method: "organization.command",
    mapVariables: (variables: {
      readonly command: OrganizationCommand;
      readonly userId: string | null;
      readonly hostId: string | null;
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
      onError: (error) =>
        toastFromHostError(error, "Couldn't save organization changes."),
    },
  });
  const { mutateAsync } = mutation;
  const send = useCallback(
    async (action: OrganizationAction): Promise<string> => {
      const commandId = crypto.randomUUID();
      const current = lifecycle.current;
      if (current !== null && !current.failuresInitialized)
        current.commandsBeforeBaseline.add(commandId);
      await mutateAsync({
        command: { commandId, action },
        userId,
        hostId,
      });
      if (
        client.getRequestContextUserId() !== userId ||
        client.getActiveHostId() !== hostId
      )
        throw new Error("Organization account changed.");
      return commandId;
    },
    [mutateAsync, client, userId, hostId],
  );
  const command = useCallback(
    async (action: OrganizationCommandAction): Promise<void> => {
      await send(action);
    },
    [send],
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
    if (!supported || !view?.ready || view.pending.length > 0) return;
    const previous = current.confirmedView;
    if (previous !== null && organizationFiltersChanged(previous, view)) {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(
          readServingTierHostId("organization.history", hostId, null, null),
          "organization.history",
        ),
      });
      void queryClient.invalidateQueries({
        predicate: (entry) =>
          entry.queryKey.includes("cloud.listTasks") &&
          entry.queryKey.includes(userId),
      });
    }
    current.confirmedView = view;
  }, [query.data, supported, queryClient, lifecycle, hostId, userId]);
  const view = query.data;
  const [viewSource] = useState(createOrganizationViewSource);
  const shownView = ownAccount ? view : undefined;
  useLayoutEffect(() => {
    viewSource.publish(shownView);
  }, [viewSource, shownView]);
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
      viewSource,
      register,
      command,
      refresh,
      openDialog,
    ],
  );
  return (
    <OrganizationContext value={value}>
      {openIds.map((taskId) => (
        <OrganizationOpenTask key={taskId} taskId={taskId} />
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
      {children}
      <OrganizationDialogHost
        dialog={
          // The phone's Labels sheet is the desktop's Labels submenu, which
          // stays open while edits can't be sent: its Factory row does not
          // go through organization, and its label rows turn read-only. It
          // is still never drawn for another account's host.
          dialog?.scope === scope &&
          (supported ||
            (ownAccount && dialog.value.kind === "task-labels-sheet"))
            ? dialog.value
            : null
        }
        onClose={() => setDialog(null)}
        returnFocusTo={dialog?.returnFocusTo}
      />
    </OrganizationContext>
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
        organizationSubscribeV11.serverFrameSchema.safeParse(envelope);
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

function organizationFiltersChanged(
  previous: OrganizationView,
  next: OrganizationView,
): boolean {
  if (previous.historyInvalidation !== next.historyInvalidation) return true;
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
  };
}
function OrganizationOpenTask({ taskId }: { readonly taskId: string }) {
  const isLocal = useRegisteredEpicLocalHome(taskId);
  useOrganizationTasks(isLocal ? [] : [taskId]);
  return null;
}
