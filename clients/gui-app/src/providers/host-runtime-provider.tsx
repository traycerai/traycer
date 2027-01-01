import { withListTrigger } from "@/lib/list-reads";
import {
  createContext,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Context,
  type ReactNode,
} from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import type {
  HostClient,
  IHostQueryInvalidator,
} from "@traycer-clients/shared/host-client/host-client";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import { createAuthAwareMessenger } from "@traycer-clients/shared/host-transport/auth-aware-messenger";
import type { RefusalAwareAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import { hostTokenUnaryRevalidator } from "@traycer-clients/shared/auth/host-token-lease";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  clearDoorStatesOnNewHostToken,
  noteHostTokenRefusal,
  noteHostTokenRenewal,
} from "@/lib/host/host-door-observer";
import {
  createDoorAwareRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { hostNobodySignedIn } from "@/stores/host/host-door-state-store";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { HostBindingAuthorityRegistry } from "@traycer-clients/shared/host-client/host-binding-authority-registry";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import type { RpcSchedulingPolicy } from "@traycer-clients/shared/host-client/rpc-scheduling-policy";
import type { CredentialRenewalProbe } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { AuthService } from "@/lib/auth/auth-service";
import { createStreamAuthRevalidator } from "@/lib/auth/stream-auth-revalidator";
import {
  createAuthBoundHostDirectory,
  seedRememberedHosts,
} from "@/lib/host/auth-bound-host-directory";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { confirmRowWhenHidden } from "@/lib/host/hidden-window-row-confirm";
import {
  buildRuntimeHostMessenger,
  defaultHostRpcRequestId,
  type RuntimeHostMessengerBinding,
} from "@/lib/host/host-messenger";
import { subscribeTaskHostRefusalReset } from "@/hooks/epic/use-task-hosts-query";
import { subscribeTaskListRecovery } from "@/lib/host/task-list-recovery";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { recordingRefusedHost } from "@/lib/host/refused-host";
import { createAwakeChatSandboxes } from "@/lib/host/awake-chat-sandboxes";
import { mountReturnWatch } from "@/lib/host/return-watch";
import { acquireRendererSelectionKernel } from "@/lib/host/renderer-selection-kernel";
import {
  mountSelectionAuthorityBridge,
  type SelectionAuthorityBridge,
} from "@/lib/host/selection-authority-bridge";
import {
  createSessionRetirementSweep,
  retireAllRemoteSessionsAndDiscovery,
} from "@/lib/host/session-retirement";
import { buildHostKeyRotationSweep } from "@/lib/host/host-key-rotation-sweep";
import { buildRuntimeChangeScopeHandler } from "@/lib/host/runtime-change-scope";
import { appLogger } from "@/lib/logger";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import {
  readEffectiveHostIdSnapshot,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { authQueryKeys } from "@/lib/query-keys";
import { refreshHostListOnSandboxFrozen } from "@/lib/sandboxes/sandbox-frozen-terminal";
import {
  runnerHostQueryScopeId,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";
import { useRunnerHost } from "@/providers/use-runner-host";
import { resolveDesktopWindowsBridge } from "@/lib/windows/desktop-capabilities";

export interface HostRuntimeBinding<Registry extends VersionedRpcRegistry> {
  readonly runtime: HostRuntime<Registry>;
  readonly hostClient: HostClient<Registry>;
  readonly directory: HostDirectoryService;
  readonly auth: AuthService;
  /**
   * Keep the host ID paired with its client, as in `StreamRuntimeBinding`.
   * A null ID follows the effective host. Rebuilding a requester from the
   * ambient ID would bypass a subtree's pin. Never infer the ID from
   * `getActiveHostId()`. It returns `null` while a pinned directory row is
   * unresolved and would lose the pin mid-dial.
   */
  readonly hostId: string | null;
}

export interface HostRuntimeState<Registry extends VersionedRpcRegistry> {
  readonly context: Context<HostRuntimeBinding<Registry> | null>;
  readonly bindingSnapshot: {
    value: HostRuntimeBinding<Registry> | null;
  };
  /** Called each time `bindingSnapshot` is published or withdrawn. */
  readonly bindingSnapshotListeners: Set<() => void>;
}

export function createHostRuntimeState<
  Registry extends VersionedRpcRegistry,
>(): HostRuntimeState<Registry> {
  return {
    context: createContext<HostRuntimeBinding<Registry> | null>(null),
    bindingSnapshot: { value: null },
    bindingSnapshotListeners: new Set(),
  };
}

export type MessengerFactory<Registry extends VersionedRpcRegistry> = (args: {
  readonly registry: Registry;
}) => IHostMessenger<Registry>;

interface HostRuntimeProviderProps<Registry extends VersionedRpcRegistry> {
  readonly registry: Registry;
  readonly children: ReactNode;
  readonly fallback: ReactNode;
  /**
   * Optional override that lets tests / mock mode substitute the messenger.
   * Production desktop omits this so the runtime builds a `WsRpcClient`
   * from the selected host's advertised WebSocket endpoint.
   */
  readonly messengerFactory: MessengerFactory<Registry> | null;
  /**
   * Optional override for the query invalidator. Production uses the app's
   * TanStack `queryClient`; tests pass a stub so assertions can observe
   * invalidation without spinning up a real client.
   */
  readonly invalidator: IHostQueryInvalidator | null;
  /** Optional request-id generator. Defaults to `uuid` v4. */
  readonly requestId: (() => string) | null;
  /**
   * Optional override for the remote-host fetcher. When `null`, the shared
   * stubbed `fetchRemoteHosts` is used via `HostDirectoryService`'s
   * default. Dev runners (gui-app-dev) inject a custom fetcher so scenario
   * fixtures drive the mounted picker / list.
   */
  readonly remoteFetcher: RemoteHostFetcher | null;
}

export interface TypedHostRuntime<Registry extends VersionedRpcRegistry> {
  readonly HostRuntimeProvider: (
    props: HostRuntimeProviderProps<Registry>,
  ) => ReactNode;
  readonly HostRuntimeContext: Context<HostRuntimeBinding<Registry> | null>;
  readonly useHostClient: () => HostClient<Registry>;
  readonly useHostDirectory: () => HostDirectoryService;
  readonly useAuthService: () => AuthService;
  readonly useHostBinding: () => HostRuntimeBinding<Registry> | null;
  readonly getBindingSnapshot: () => HostRuntimeBinding<Registry> | null;
  /**
   * For a surface mounted above the provider, which the binding's context
   * does not reach: `listener` runs each time the snapshot changes. Returns
   * the unsubscribe.
   */
  readonly subscribeBindingSnapshot: (listener: () => void) => () => void;
}

/**
 * Bind typed hooks to this registry. Start auth first so desktop can
 * check main's persisted session. Seed the directory so first paint
 * need not wait for the remote listing. Start the runtime, then publish
 * the binding. Dispose the runtime and services on unmount.
 */
export function createHostRuntime<Registry extends VersionedRpcRegistry>(
  schedulingPolicy: RpcSchedulingPolicy<Registry>,
  runtimeState: HostRuntimeState<Registry>,
  credentialRenewalProbe: CredentialRenewalProbe<Registry> | null,
  onRuntimeStarted: ((hostClient: HostClient<Registry>) => void) | null,
): TypedHostRuntime<Registry> {
  const {
    context,
    bindingSnapshot: latestBindingSnapshot,
    bindingSnapshotListeners,
  } = runtimeState;
  const setLatestBindingSnapshot = (
    binding: HostRuntimeBinding<Registry> | null,
  ): void => {
    latestBindingSnapshot.value = binding;
    for (const listener of bindingSnapshotListeners) listener();
  };

  function HostRuntimeProvider(
    props: HostRuntimeProviderProps<Registry>,
  ): ReactNode {
    // Depend on individual inputs so unrelated props cannot restart the effect.
    const {
      registry,
      children,
      fallback,
      messengerFactory,
      invalidator: invalidatorProp,
      requestId: requestIdProp,
      remoteFetcher,
    } = props;

    const runnerHost = useRunnerHost();
    const queryClient = useQueryClient();
    const authorityRegistryRef = useRef<HostBindingAuthorityRegistry | null>(
      null,
    );
    const requestCoordinatorRef =
      useRef<HostRequestCoordinator<Registry> | null>(null);
    const authorityRegistryDisposalGeneration = useRef(0);
    if (authorityRegistryRef.current === null) {
      authorityRegistryRef.current = new HostBindingAuthorityRegistry();
    }
    const authorityRegistry = authorityRegistryRef.current;
    if (requestCoordinatorRef.current === null) {
      requestCoordinatorRef.current = new HostRequestCoordinator({
        registry,
        schedulingPolicy,
      });
    }
    const requestCoordinator = requestCoordinatorRef.current;
    const [binding, setBinding] = useState<HostRuntimeBinding<Registry> | null>(
      null,
    );

    const invalidator = useMemo<IHostQueryInvalidator>(() => {
      if (invalidatorProp !== null) {
        return invalidatorProp;
      }
      return createHostQueryInvalidator(queryClient);
    }, [invalidatorProp, queryClient]);

    const requestId = requestIdProp ?? defaultHostRpcRequestId;

    useEffect(() => {
      const lifecycle: { disposed: boolean } = { disposed: false };
      const isDisposed = (): boolean => lifecycle.disposed;

      const auth = new AuthService({ runnerHost });
      const stopClearingDoorStates = clearDoorStatesOnNewHostToken(
        runnerHost.hostTokens,
      );
      // Share the actual auth accessors with tests so doubles cannot mask
      // errors at the credential boundary.
      const directory = createAuthBoundHostDirectory({
        auth,
        runnerHost,
        remoteFetcher,
        localHostIdSeeder: () =>
          queryClient.fetchQuery(localHostIdQueryOptions(runnerHost)),
        // Share the directory's poll. Invalidate registered hosts so observers
        // use their own credential checks without a second 60s timer.
        onRegistryPollTick: (reason) => {
          void withListTrigger(queryClient, `account-refresh:${reason}`, () =>
            queryClient.invalidateQueries({
              queryKey: authQueryKeys.registeredHostsAll(),
            }),
          );
        },
      });

      let runtime: HostRuntime<Registry> | null = null;
      // Publish into the authority store for the lifetime of the runtime.
      let selectionBridge: SelectionAuthorityBridge | null = null;

      // Acquire before the first dial. The buffering client drops evidence
      // produced before attach begins, and the bridge mounts only after auth
      // and directory startup.
      //
      // The authority client attaches once per renderer load. Reuse the kernel
      // across StrictMode remounts or a second attach will be superseded.
      // The relay shares the remote session pool's module lifetime.
      const selectionKernel = acquireRendererSelectionKernel(
        runnerHost.selectionAuthority,
      );

      // Request authorities carry endpoint and bearer. Resolve kind and public
      // key across the whole directory. An active-only lookup would send a
      // non-active host's relay URL straight to the local WebSocket client.
      const resolveTarget = (hostId: string) =>
        runtime === null ? null : runtime.hostClient.resolveHostById(hostId);

      let runtimeMessenger: RuntimeHostMessengerBinding<Registry> | null = null;
      const rawMessenger: IHostMessenger<Registry> =
        messengerFactory !== null
          ? messengerFactory({ registry })
          : (runtimeMessenger = buildRuntimeHostMessenger({
              registry,
              resolveTarget,
              registrationOf: (hostId) => directory.registrationOf(hostId),
              confirmRowBeforeSignIn: confirmRowWhenHidden(() => directory),
              // UNAUTHORIZED session-fatal recovery for the shared remote
              // session: revalidate + redial with the fresh bearer instead of
              // terminally closing (the same recovery the stream transports
              // wire via `useStreamAuthRevalidator`).
              auth: createStreamAuthRevalidator(auth),
              authnBaseUrl: runnerHost.authnBaseUrl,
              hostTokens: runnerHost.hostTokens,
              credentialRenewal:
                credentialRenewalProbe === null
                  ? null
                  : {
                      probe: credentialRenewalProbe,
                      signIn: () =>
                        auth.getRequestContextProvider().current()
                          ?.credentials ?? null,
                    },
              requestId,
              // Silently retry this host's queries stranded during dial.
              // Avoid signaling recovery from the binding itself. The
              // stream runtime handles steady-state recovery over the
              // shared session.
              onRemoteAvailabilityRecovered: (hostId) => {
                if (runtime === null) {
                  return;
                }
                runtime.hostClient.invalidateHostScopeUnannounced(hostId);
              },
              // A frozen sandbox's refused attach grant ends its session on
              // `SANDBOX_FROZEN`. The frozen tile frame and picker row read
              // the host list, so re-read it (the directory, the picker's
              // registry query and the sandbox list, which sits under the same
              // prefix) instead of leaving the host looking awake.
              onRemoteSessionTerminal: (_hostId, fatal) => {
                refreshHostListOnSandboxFrozen(fatal, {
                  refreshDirectory: () => directory.refresh(),
                  invalidateRegisteredHosts: () =>
                    withListTrigger(queryClient, "reconcile", () =>
                      queryClient.invalidateQueries(
                        { queryKey: authQueryKeys.registeredHostsAll() },
                        { cancelRefetch: false },
                      ),
                    ),
                });
              },
            })).messenger;
      // Wrap auth recovery with transport retries. RetryableTransportError
      // covers dial failures and host-attested post-openAck timeouts. Even
      // a legacy UNAUTHORIZED timeout must bypass credential recovery.
      //
      // For a credential refusal, recover the host token or, for the pool,
      // the sign-in. A rejected sign-in refresh can sign the user out. Retry
      // once after bearer rotation here because some usage-limit queries
      // disable TanStack retries.
      const hostTokenRecovery = hostTokenUnaryRevalidator({
        tokens: runnerHost.hostTokens,
        hosts: processReleasedHosts,
        currentUserId: () =>
          auth.getRequestContextProvider().current()?.identity.userId ?? null,
        signInRecovery: createStreamAuthRevalidator(auth),
        onState: noteHostTokenRefusal,
        now: Date.now,
      });
      const unaryRecovery: RefusalAwareAuthRevalidator = {
        revalidateExpectedBearer: (expected) =>
          auth.revalidateExpectedBearer(expected),
        revalidateRefusedBearer: (expected, hostId, refusal, callSignal) => {
          if (hostId !== POOL_HOST_ID)
            return hostTokenRecovery.revalidateRefusedBearer(
              expected,
              hostId,
              refusal,
              callSignal,
            );
          if (refusal !== null && refusal.code !== "UNAUTHORIZED")
            return Promise.resolve("rejected");
          return auth.revalidateExpectedBearer(expected);
        },
        admissionOf: (expected, hostId) =>
          hostId === POOL_HOST_ID
            ? () => undefined
            : hostTokenRecovery.admissionOf(expected, hostId),
      };
      // Outermost, so the error a caller catches is the one whose host is recorded.
      // A host where nobody is signed in ends a call at its first retryable
      // failure: its session keeps redialing on its ladder and parks each
      // attempt until the next dial, up to 30 s away.
      const messenger: IHostMessenger<Registry> = recordingRefusedHost(
        createDoorAwareRetryingMessenger(
          createAuthAwareMessenger(rawMessenger, unaryRecovery, "always"),
          DEFAULT_TRANSPORT_RETRY_POLICY,
          hostNobodySignedIn,
          new Set([
            "host.update.install",
            "host.update.continue",
            "host.update.activate",
          ]),
        ),
      );

      runtime = new HostRuntime<Registry>({
        runnerHost,
        onHostTokenRenewal: noteHostTokenRenewal,
        registry,
        messenger,
        // Below both resending layers: `requestSingleAttemptFor` sends once and never again.
        singleAttemptMessenger: rawMessenger,
        requestContextProvider: auth.getRequestContextProvider(),
        directory,
        invalidator,
        authorityRegistry,
        schedulingPolicy,
        requestCoordinator,
        // The computer that serves the app: the only host the person's input
        // devices are served by (`selected-host` in the routing table), the
        // same one dictation reads its availability from.
        selectedHostId: readEffectiveHostIdSnapshot,
        // Where an account-wide call goes: the serving peer when it negotiated
        // the method and may answer it for this caller, the pool otherwise.
        servingDecision: () =>
          readHostServingDecision((hostId) => directory.findById(hostId)),
        // Read directory rows and leases at the source. The registry detects
        // changes for consumers pinned to each host without copying either.
        connectionRegistry: {
          directory: {
            findById: (hostId) => directory.findById(hostId),
            onDirectoryChanged: (listener) => directory.onChange(listener),
          },
          leases: {
            leaseFor: (hostId) =>
              useSelectionAuthorityStore
                .getState()
                .leases.find((lease) => lease.hostId === hostId) ?? null,
            onLeasesChanged: (listener) => {
              const unsubscribe =
                useSelectionAuthorityStore.subscribe(listener);
              return { dispose: unsubscribe };
            },
          },
        },
      });

      const activeRuntime = runtime;
      const requestContextProvider = auth.getRequestContextProvider();
      // Sweep retired sessions and discovery by auth context reference, not
      // user ID. Reset the messenger first to release bindings before closure.
      // Subscribe before runtime startup and child mounts so no consumer can
      // acquire a new session earlier in the same emission and lose it to the
      // sweep.
      const sweepRetiredContextSessions = createSessionRetirementSweep({
        currentContext: () => requestContextProvider.current(),
        retire: retireAllRemoteSessionsAndDiscovery,
      });
      // Keep the auth-change filter independently testable. Availability
      // recovery must not reset bindings.
      const runtimeTransportUnsubscribe = activeRuntime.hostClient.onChange(
        buildRuntimeChangeScopeHandler({
          resetMessenger: () => runtimeMessenger?.reset(),
          sweepRetiredSessions: sweepRetiredContextSessions,
        }),
      );
      // A task-host refusal is terminal, so the verdict's return is what
      // clears it; see `subscribeTaskHostRefusalReset`.
      const taskHostRefusalResetSubscription = subscribeTaskHostRefusalReset({
        requestContextProvider,
        queryClient,
      });
      const signInReadsReaskSubscription = subscribeSignInReadsReask({
        auth,
        queryClient,
      });
      // A changed key under the same ID invalidates cached host data. Sweep
      // silently because rotation is not an availability recovery. Watch the
      // directory because connection records expire 60s after the last holder
      // and a host can still have cached data without a live transport. Keep
      // the diff independently testable outside provider startup.
      const sweepRotatedHostScopes = buildHostKeyRotationSweep({
        cache: queryClient,
        sweepHostScope: (hostId) => {
          if (runtime === null) {
            return;
          }
          runtime.hostClient.invalidateHostScopeAfterKeyRotation(hostId);
        },
      });
      // A computer that comes back is reached only through a session someone
      // holds; see `mountReturnWatch`. Mock mode substitutes the messenger
      // and dials nothing, so it watches nothing either.
      const returnWatch =
        messengerFactory === null
          ? mountReturnWatch({
              kernel: selectionKernel,
              directory,
              awakeChatSandboxes: createAwakeChatSandboxes({
                queryClient,
                auth,
                directory,
              }),
              requestContextProvider,
              registry,
              auth: createStreamAuthRevalidator(auth),
              authnBaseUrl: runnerHost.authnBaseUrl,
              hostTokens: runnerHost.hostTokens,
              requestId,
            })
          : null;
      const rotationSweepSubscription = directory.onChange(
        sweepRotatedHostScopes,
      );
      // The same directory signal resumes reads cancelled below the minimum
      // after a local or remote update, and drops thawed sandbox verdicts.
      const thawedVerdictSubscription = directory.onChange(() => {
        runtimeMessenger?.hostListChanged();
      });
      void (async () => {
        let phase = "auth.start";
        try {
          appLogger.info("[host-runtime] startup begin", {
            hasCustomMessenger: messengerFactory !== null,
            hasRemoteFetcher: remoteFetcher !== null,
          });
          const desktop = resolveDesktopWindowsBridge(runnerHost);
          await auth.startWithMainSession(
            desktop === null ? null : () => desktop.authSession.get(),
          );
          if (isDisposed()) {
            auth.dispose();
            activeRuntime.dispose();
            directory.dispose();
            return;
          }
          phase = "directory.start";
          // Seed the local ID where applicable and subscribe before
          // publishing the binding. Let the registry listing finish later.
          // Mobile can show remembered hosts in the meantime. An empty
          // directory has unknown cardinality until the first listing.
          await directory.startSeeded();
          if (isDisposed()) {
            auth.dispose();
            activeRuntime.dispose();
            directory.dispose();
            return;
          }
          // Not awaited: only a key check stands before the rows, and a listing
          // that lands first wins.
          if (!runnerHost.nativeHostListings)
            void seedRememberedHosts(auth, runnerHost, directory);
          phase = "runtime.start";
          activeRuntime.start();
          // Start the runtime first so pinned consumers can hear directory
          // row arrivals as soon as the bridge publishes its first selection.
          phase = "selection-bridge.mount";
          selectionBridge = mountSelectionAuthorityBridge({
            client: runnerHost.selectionAuthority,
            kernel: selectionKernel,
            hostVersionOf: (hostId) =>
              directory.findById(hostId)?.version ?? null,
          });
          // Dial the pool immediately once auth, directory, runtime and the
          // selection bridge are wired, rather than waiting for the rest of
          // the React tree to mount `<PoolSessionMount />`.
          onRuntimeStarted?.(activeRuntime.hostClient);
          const nextBinding = {
            runtime: activeRuntime,
            hostClient: activeRuntime.hostClient,
            directory,
            auth,
            // Naming a host here would bypass selection for the whole window.
            hostId: null,
          };
          setLatestBindingSnapshot(nextBinding);
          setBinding(nextBinding);
          appLogger.info("[host-runtime] startup complete", {
            hostCardinality: directory.getCardinality(),
            hasLocalHost: directory.getLocalEntry() !== null,
          });
        } catch (error) {
          appLogger.error("[host-runtime] startup failed", { phase }, error);
          selectionBridge?.dispose();
          runtimeMessenger?.dispose();
          runtimeTransportUnsubscribe();
          taskHostRefusalResetSubscription();
          signInReadsReaskSubscription();
          returnWatch?.dispose();
          rotationSweepSubscription.dispose();
          thawedVerdictSubscription.dispose();
          auth.dispose();
          activeRuntime.dispose();
          directory.dispose();
          // The messenger's availability callback guards on `runtime === null`;
          // without this reset that guard could never fire.
          runtime = null;
          if (!isDisposed()) {
            setLatestBindingSnapshot(null);
            setBinding(null);
          }
          return;
        }
      })();

      return () => {
        lifecycle.disposed = true;
        stopClearingDoorStates();
        selectionBridge?.dispose();
        // Keep the renderer kernel and relay alive across remounts. Cleanup
        // here could detach the window and leave surviving pooled sessions
        // reporting to a disposed kernel.
        runtimeMessenger?.dispose();
        runtimeTransportUnsubscribe();
        taskHostRefusalResetSubscription();
        signInReadsReaskSubscription();
        returnWatch?.dispose();
        rotationSweepSubscription.dispose();
        thawedVerdictSubscription.dispose();
        activeRuntime.dispose();
        directory.dispose();
        auth.dispose();
        // The messenger's availability callback guards on `runtime === null`;
        // without this reset that guard could never fire.
        runtime = null;
        setLatestBindingSnapshot(null);
        setBinding(null);
      };
    }, [
      runnerHost,
      invalidator,
      requestId,
      registry,
      messengerFactory,
      remoteFetcher,
      authorityRegistry,
      requestCoordinator,
      queryClient,
    ]);

    // Pending claims outlive Settings, but only for the account that claimed them.
    useEffect(
      () =>
        useAuthStore.subscribe((next, previous) => {
          const userId = previous.contextMetadata?.userId;
          if (userId !== undefined && userId !== next.contextMetadata?.userId)
            queryClient.removeQueries({
              queryKey: authQueryKeys.claimPlacementsFor(userId),
            });
        }),
      [queryClient],
    );

    useEffect(() => {
      if (binding === null) return;
      return subscribeTaskListRecovery(binding, runnerHost, queryClient);
    }, [binding, runnerHost, queryClient]);

    // A frozen window's failures describe the freeze, not its hosts, so the
    // window's kernel holds them back while it sleeps (`noteSuspended`). An
    // audio interruption is not the window sleeping.
    useEffect(() => {
      const kernel = acquireRendererSelectionKernel(
        runnerHost.selectionAuthority,
      );
      const suspended = runnerHost.onSystemSuspended((cause) => {
        if (cause !== "interrupted") kernel.noteSuspended();
      });
      const resumed = runnerHost.onSystemResumed(() => {
        kernel.noteResumed();
      });
      return () => {
        suspended.dispose();
        resumed.dispose();
      };
    }, [runnerHost]);

    useEffect(() => {
      authorityRegistryDisposalGeneration.current += 1;
      return () => {
        const cleanupGeneration = ++authorityRegistryDisposalGeneration.current;
        queueMicrotask(() => {
          if (
            authorityRegistryDisposalGeneration.current === cleanupGeneration
          ) {
            authorityRegistry.dispose();
            requestCoordinator.dispose();
          }
        });
      };
    }, [authorityRegistry, requestCoordinator]);

    if (binding === null) {
      return <>{fallback}</>;
    }

    return <context.Provider value={binding}>{children}</context.Provider>;
  }

  function useBinding(): HostRuntimeBinding<Registry> {
    const value = use(context);
    if (value === null) {
      throw new Error(
        "Host runtime hooks must be used inside a <HostRuntimeProvider>.",
      );
    }
    return value;
  }

  return {
    HostRuntimeProvider,
    HostRuntimeContext: context,
    useHostClient: () => useBinding().hostClient,
    useHostDirectory: () => useBinding().directory,
    useAuthService: () => useBinding().auth,
    useHostBinding: () => use(context),
    getBindingSnapshot: () => latestBindingSnapshot.value,
    subscribeBindingSnapshot: (listener) => {
      bindingSnapshotListeners.add(listener);
      return () => {
        bindingSnapshotListeners.delete(listener);
      };
    },
  };
}

/**
 * The directory needs this machine's ID before its first emission.
 * A hook would arrive a render late. `fetchQuery` shares the cache, key
 * and in-flight read. Skip retry backoff because the directory already
 * falls back to its persisted ID.
 */
function localHostIdQueryOptions(runnerHost: IRunnerHost) {
  return queryOptions({
    queryKey: runnerQueryKeys.lastKnownLocalHostId(
      runnerHostQueryScopeId(runnerHost),
    ),
    queryFn: () => runnerHost.getLastKnownLocalHostId(),
    retry: false,
  });
}
