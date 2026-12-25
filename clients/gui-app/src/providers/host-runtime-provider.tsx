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
import {
  queryOptions,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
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
import { createAuthBoundHostDirectory } from "@/lib/host/auth-bound-host-directory";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { confirmRowWhenHidden } from "@/lib/host/hidden-window-row-confirm";
import {
  buildRuntimeHostMessenger,
  defaultHostRpcRequestId,
  type RuntimeHostMessengerBinding,
} from "@/lib/host/host-messenger";
import { subscribeTaskHostRefusalReset } from "@/hooks/epic/use-task-hosts-query";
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
   * The host `hostClient` addresses, carried HERE rather than looked up beside
   * it — the unary twin of `StreamRuntimeBinding.hostId`, for the same reason
   * and after the same defect.
   *
   * `null` means "this binding names no host": read the app-wide effective one
   * instead. That is the APP-WIDE binding's answer, and the whole point of the
   * field is that a re-provided binding answers something else.
   *
   * Before this, a subtree that re-provided a pinned `hostClient` still had its
   * NAME read from `useEffectiveHostId()`, and `useHostClient()` composed the
   * two — so it rebuilt a requester for the ambient host off the pinned one and
   * handed that back. `createRequesterForHostId` is not one of the six members
   * `createPinnedRequester` intercepts, so the call fell through `Reflect.get`
   * to the spine and the pin was simply gone. Every host-scoped panel shipped
   * inert: the client moved, the name did not, and the name won.
   *
   * Do NOT infer this from `hostClient.getActiveHostId()`. A requester answers
   * `null` there while its directory row is unresolved, which would drop a
   * scoped subtree onto the ambient host for exactly that window — the same
   * defect, re-armed on a timing condition instead of a structural one.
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
  readonly prepare: (input: {
    readonly runnerHost: IRunnerHost;
    readonly registry: Registry;
    readonly remoteFetcher: RemoteHostFetcher | null;
    readonly queryClient: QueryClient;
  }) => Promise<void>;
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
 * Builds a typed host-runtime provider + hooks bound to a specific
 * versioned registry.
 *
 * Lifecycle on mount:
 *   1. Construct GUI-owned `AuthService` and `HostDirectoryService` over
 *      the runner host from context.
 *   2. Build the messenger (`WsRpcClient` by default; tests inject mocks).
 *   3. Construct the shared `HostRuntime` with the services + messenger.
 *   4. `await auth.startWithMainSession()` to rehydrate any persisted token
 *      (on the desktop, consulting main's session before showing one it
 *      cannot verify), then
 *      `await directory.startSeeded()` to subscribe to local-host snapshots -
 *      the registry listing is left in flight rather than waited on, because
 *      nothing that paints reads it - then `runtime.start()` to wire auth /
 *      selection / local-host transitions into `HostClient`.
 *   5. Publish the binding so descendants can read `hostClient` / `auth`
 *      / `directory` through typed hooks.
 *
 * Unmount disposes the runtime and services.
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

  interface RuntimeParts {
    readonly runnerHost: IRunnerHost;
    readonly invalidator: IHostQueryInvalidator;
    readonly requestId: () => string;
    readonly registry: Registry;
    readonly messengerFactory: MessengerFactory<Registry> | null;
    readonly remoteFetcher: RemoteHostFetcher | null;
    readonly authorityRegistry: HostBindingAuthorityRegistry;
    readonly requestCoordinator: HostRequestCoordinator<Registry>;
    readonly queryClient: QueryClient;
  }

  interface StartedRuntime {
    binding: HostRuntimeBinding<Registry> | null;
    publish: (binding: HostRuntimeBinding<Registry> | null) => void;
    stop: () => void;
  }

  /** What `prepare` started before the first drawing, until the provider takes it. */
  let prepared: {
    readonly authorityRegistry: HostBindingAuthorityRegistry;
    readonly requestCoordinator: HostRequestCoordinator<Registry>;
    runtime: StartedRuntime | null;
  } | null = null;

  /**
   * Starts the window's runtime before the app is drawn, so the provider's
   * first drawing already has it. Answers once the binding is published.
   */
  function prepare(input: {
    readonly runnerHost: IRunnerHost;
    readonly registry: Registry;
    readonly remoteFetcher: RemoteHostFetcher | null;
    readonly queryClient: QueryClient;
  }): Promise<void> {
    return new Promise((resolve) => {
      const started: StartedRuntime = {
        binding: null,
        publish: () => undefined,
        stop: () => undefined,
      };
      const authorityRegistry = new HostBindingAuthorityRegistry();
      const requestCoordinator = new HostRequestCoordinator({
        registry: input.registry,
        schedulingPolicy,
      });
      started.stop = startRuntime(
        {
          ...input,
          invalidator: createHostQueryInvalidator(input.queryClient),
          requestId: defaultHostRpcRequestId,
          messengerFactory: null,
          authorityRegistry,
          requestCoordinator,
        },
        (binding) => {
          started.binding = binding;
          started.publish(binding);
          if (binding !== null) resolve();
        },
      );
      // Last: a start that threw leaves nothing, and the provider's own shows it.
      prepared = { authorityRegistry, requestCoordinator, runtime: started };
    });
  }

  function startRuntime(
    {
      runnerHost,
      invalidator,
      requestId,
      registry,
      messengerFactory,
      remoteFetcher,
      authorityRegistry,
      requestCoordinator,
      queryClient,
    }: RuntimeParts,
    setBinding: (binding: HostRuntimeBinding<Registry> | null) => void,
  ): () => void {
    const lifecycle: { disposed: boolean } = { disposed: false };
    const isDisposed = (): boolean => lifecycle.disposed;

    const auth = new AuthService({ runnerHost });
    // The auth-derived wiring lives in `createAuthBoundHostDirectory` so a
    // test can exercise THESE accessors rather than plausible re-typings of
    // them; that substitution is how two auth-boundary defects survived four
    // rounds of green tests.
    const directory = createAuthBoundHostDirectory({
      auth,
      runnerHost,
      remoteFetcher,
      localHostIdSeeder: () =>
        queryClient.fetchQuery(localHostIdQueryOptions(runnerHost)),
      // F22: one liveness timer for the window. The directory's poll is it;
      // the registered-hosts observers refetch off this invalidation
      // through their own credential-fenced path instead of running a
      // second 60s interval against the same endpoint.
      onRegistryPollTick: () => {
        void queryClient.invalidateQueries({
          queryKey: authQueryKeys.registeredHostsAll(),
        });
      },
    });

    let runtime: HostRuntime<Registry> | null = null;
    // Mounted with the runtime and torn down with it (below), so the
    // window's kernel and the client it reports through can never outlive
    // each other. It no longer writes a selection anywhere: with the active
    // slot deleted (P4.2) the derivation lands in the authority store and is
    // resolved from there, so this bridge publishes rather than binds.
    let selectionBridge: SelectionAuthorityBridge | null = null;

    // THE window's evidence kernel (redesign P1.3), ACQUIRED rather than
    // constructed - it belongs to the renderer load, not to this effect.
    //
    // The transports below must be able to report into it from their very
    // first dial: the buffering client DROPS evidence produced before the
    // attach begins, and the bridge mounts only after `auth.start()` and
    // `directory.start()` have both resolved - a window that contains those
    // first dials. An engine deriving from an evidence vacuum is the exact
    // failure P1.1 refused to build. The relay it binds to is module-scoped
    // for the matching reason: the remote session POOL is (see
    // `transport-evidence`).
    //
    // Owning it here was the F2 defect. `SelectionAuthorityClient` is
    // attach-once per instance and is built once per renderer load, so
    // StrictMode's setup -> cleanup -> setup attached a second kernel
    // against a spent client, got `superseded`, and left the window
    // permanently detached. `renderer-selection-kernel` matches the two
    // lifetimes; this effect subscribes and never disposes.
    const selectionKernel = acquireRendererSelectionKernel(
      runnerHost.selectionAuthority,
    );

    // Endpoint + bearer now ride the per-request `HostRequestAuthority` the
    // coordinator mints, so neither is closed over here. The remote branch
    // still needs the FULL directory entry (`kind`/`publicKey`) behind the
    // hostId an authority names - that lookup is all this seam supplies.
    //
    // Resolved against the whole DIRECTORY, not just the active host: a
    // transient requester (`createRequester`, Settings ▸ Worktrees / the
    // My Hosts panel) issues authorities for a non-active host, and keying
    // this off `getActiveHost()` would drop those onto the local WS client -
    // i.e. dial a relay attach URL directly and never connect.
    const resolveTarget = (hostId: string) =>
      runtime === null ? null : runtime.hostClient.resolveHostById(hostId);

    let runtimeMessenger: RuntimeHostMessengerBinding<Registry> | null = null;
    const rawMessenger: IHostMessenger<Registry> =
      messengerFactory !== null
        ? messengerFactory({ registry })
        : (runtimeMessenger = buildRuntimeHostMessenger({
            registry,
            resolveTarget,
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
                      auth.getRequestContextProvider().current()?.credentials ??
                      null,
                  },
            requestId,
            // Un-strands queries that errored while this binding's remote
            // session was still dialing (a Settings host-picker selection
            // has no other session holder). ALWAYS the silent form: the
            // announcement's one subscriber here answers it with
            // `runtimeMessenger.reset()`, which would tear this very binding
            // down as a side effect of its own good news. Steady state for
            // the effective host is still owned by the stream-runtime wiring
            // over the SAME shared session; this path only covers the
            // dialing window, before that wiring exists to hear anything.
            //
            // This used to branch on whether the recovering host was the
            // bound one, and the branch was VACUOUS: the active arm called
            // the silent form directly, and the other arm reached
            // `notifyHostAvailabilityRecovered`, whose non-active path is
            // that same silent delivery. Both arms produced one host-scope
            // invalidation and no event. P4.2 deletes the slot the branch
            // read; the single call below is what it always did.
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
                  queryClient.invalidateQueries(
                    { queryKey: authQueryKeys.registeredHostsAll() },
                    { cancelRefetch: false },
                  ),
              });
            },
          })).messenger;
    // Closes the unary-RPC auth-recovery loop: a mid-call 401 from
    // the Traycer cloud backend is surfaced by the host as
    // `HostRpcError { code: "UNAUTHORIZED" }`, and this wrapper drives
    // `AuthService.revalidateCurrentContext()` so the GUI either rotates
    // the existing context's credential lease in place (refresh
    // succeeded) or signs the user out (refresh rejected) instead of
    // leaving them staring at a generic failure toast.
    // Retry is the outermost layer: a transport failure the host provably
    // never dispatched (`RetryableTransportError` - a pre-send dial/handshake
    // failure, or a host-attested post-`openAck` request timeout) re-dials on
    // a short backoff before the auth-aware wrapper or the query layer ever
    // see it. That includes the legacy `UNAUTHORIZED` spelling of the
    // post-open timeout, which is why the auth wrapper never sees it as a
    // credential rejection. The auth wrapper only acts on `UNAUTHORIZED`,
    // never a retryable transport error, so the two never contend. When auth revalidation really rotates the bearer,
    // retry the same RPC once against the fresh lease; some usage-limit
    // queries intentionally disable TanStack retry, so the refresh loop must
    // complete in the transport layer.
    // Every host but the server pool is reached with its host-only token,
    // and a refusal there recovers that token; the pool opens with the
    // sign-in, so its refusal recovers the sign-in.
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
      // The window's connection-registry wiring.
      // Both halves are READ PORTS: the registry keeps no copy of a row or
      // a lease, so there is still exactly one directory and exactly one
      // lease vocabulary in the app. What it adds is the per-host verdict -
      // "did THIS host's row move" - which neither source answers, and
      // which is what replaces the active slot's change event for
      // consumers pinned by host id (P4.2).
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
            const unsubscribe = useSelectionAuthorityStore.subscribe(listener);
            return { dispose: unsubscribe };
          },
        },
      },
    });

    const activeRuntime = runtime;
    const requestContextProvider = auth.getRequestContextProvider();
    // Retires the previous auth context's cached remote sessions (and its
    // discovery state - see `retireAllRemoteSessionsAndDiscovery`) on ANY
    // context transition - which transitions sweep (and why the key is the
    // context REFERENCE, not the userId) is `createSessionRetirementSweep`'s
    // pinned contract.
    //
    // Two ordering invariants this wiring provides:
    // `runtimeMessenger.reset()` runs FIRST in this callback, so the
    // messenger holds no binding over an entry the sweep is about to close;
    // and this listener is registered before `runtime.start()` and before
    // any child mounts, so no consumer can have acquired a NEW-context
    // session earlier in the same emit for the indiscriminate sweep to kill.
    const sweepRetiredContextSessions = createSessionRetirementSweep({
      currentContext: () => requestContextProvider.current(),
      retire: retireAllRemoteSessionsAndDiscovery,
    });
    // SCOPED BY REASON, and it was not before - see
    // `buildRuntimeChangeScopeHandler` for which reasons and why. The filter
    // lives there rather than inline here so that it is a thing a test can
    // hold: this provider's startup path has no integration coverage, so an
    // inline closure would be unobservable.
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
    // R-1: a remote host whose public key rotated under its OWN id was
    // rebuilt, so everything cached for that id describes a machine that no
    // longer exists. `bind()` swept it as a by-product of pointing at the
    // host; P4.2 deleted the slot and nothing swept it after.
    //
    // UNANNOUNCED on purpose: a rotation is not an availability recovery,
    // and the reason-scoped listener directly above would be answering an
    // event that did not happen. Subscribed to the DIRECTORY rather than the
    // connection registry because a registry record exists only for a host
    // someone named and lingers only 60s past the last holder - a host with
    // a populated scope and no live transport is exactly the case that needs
    // the sweep. The diffing lives in its own module for the same reason the
    // change-scope filter above does: a closure inside this provider's
    // startup path is a thing no suite can observe.
    const sweepRotatedHostScopes = buildHostKeyRotationSweep({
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
        // SEEDED, not listed. This resolves once the local-host subscription
        // is installed - which populates the row a launch actually binds to,
        // synchronously and with no I/O - and leaves `GET /api/v3/hosts` in
        // flight. Awaiting the listing held this shell on
        // `HostRuntimeBootFallback` for a cloud round trip that nothing here
        // reads, and it is the unbounded half of the 616 ms these two starts
        // cost of the 968 ms to first paint. The remote rows arrive on the
        // directory's own change notification, which fires unconditionally
        // when the listing lands; until then the directory reports
        // `"unknown"` rather than `"zero"`, which is a state it has always
        // been able to be in and every consumer already handles.
        await directory.startSeeded();
        if (isDisposed()) {
          auth.dispose();
          activeRuntime.dispose();
          directory.dispose();
          return;
        }
        phase = "runtime.start";
        activeRuntime.start();
        // AFTER `runtime.start()`: the runtime installs the connection
        // registry source there, and the registry is what tells a pinned
        // consumer its row arrived. Mounting the bridge first would publish
        // the opening derivation into a window whose consumers have no way
        // to hear the row that follows it.
        phase = "selection-bridge.mount";
        selectionBridge = mountSelectionAuthorityBridge({
          client: runnerHost.selectionAuthority,
          kernel: selectionKernel,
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
          // THE app-wide binding, and the only one that may answer `null`
          // here: `activeRuntime.hostClient` is the spine, which addresses no
          // host by design (P4.2 deleted the active slot). Naming a host
          // would pin every consumer in the window to it and make the
          // selection layer's `effectiveHostId` unreachable.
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
      selectionBridge?.dispose();
      // The kernel and its relay binding are NOT torn down here - they
      // belong to the renderer load (see `acquireRendererSelectionKernel`).
      // Releasing them on effect cleanup is what made a StrictMode remount
      // permanently detach the window, and it is also what left warm pooled
      // sessions reporting into a disposed kernel across any remount.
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
  }

  function HostRuntimeProvider(
    props: HostRuntimeProviderProps<Registry>,
  ): ReactNode {
    // Destructure so the effect deps list references stable identifiers
    // rather than `props.X` lookups - satisfies `react-hooks/exhaustive-deps`
    // without widening the dep to the whole `props` object.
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
      authorityRegistryRef.current =
        prepared?.authorityRegistry ?? new HostBindingAuthorityRegistry();
    }
    const authorityRegistry = authorityRegistryRef.current;
    if (requestCoordinatorRef.current === null) {
      requestCoordinatorRef.current =
        prepared?.requestCoordinator ??
        new HostRequestCoordinator({ registry, schedulingPolicy });
    }
    const requestCoordinator = requestCoordinatorRef.current;
    const [binding, setBinding] = useState<HostRuntimeBinding<Registry> | null>(
      () => prepared?.runtime?.binding ?? null,
    );

    const invalidator = useMemo<IHostQueryInvalidator>(() => {
      if (invalidatorProp !== null) {
        return invalidatorProp;
      }
      return createHostQueryInvalidator(queryClient);
    }, [invalidatorProp, queryClient]);

    const requestId = requestIdProp ?? defaultHostRpcRequestId;

    useEffect(() => {
      if (prepared !== null && prepared.runtime !== null) {
        const started = prepared.runtime;
        prepared.runtime = null;
        started.publish = setBinding;
        if (started.binding !== null) setBinding(started.binding);
        return started.stop;
      }
      return startRuntime(
        {
          runnerHost,
          invalidator,
          requestId,
          registry,
          messengerFactory,
          remoteFetcher,
          authorityRegistry,
          requestCoordinator,
          queryClient,
        },
        setBinding,
      );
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
    prepare,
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
 * The shell's durable answer to "which host id is THIS machine", the value
 * `HostDirectoryService` seeds itself with before its first emission.
 *
 * Query owns the read like every other `RunnerHost` request, but the directory
 * consumes it through `fetchQuery` rather than a hook: the service is
 * constructed inside the provider's effect and must recognise this machine
 * BEFORE it emits a directory, so a hook's value would arrive a render too
 * late to BE the seed. `fetchQuery` still gives it the centralized key, the
 * cache, and in-flight dedupe.
 *
 * `retry: false` deliberately. `start()` awaits this, and the service already
 * falls back to the persisted id when the shell cannot answer - so Query's
 * default backoff would delay the first directory the user sees in order to
 * reach a value there is already a fallback for.
 */
export function localHostIdQueryOptions(runnerHost: IRunnerHost) {
  return queryOptions({
    queryKey: runnerQueryKeys.lastKnownLocalHostId(
      runnerHostQueryScopeId(runnerHost),
    ),
    queryFn: () => runnerHost.getLastKnownLocalHostId(),
    retry: false,
  });
}
