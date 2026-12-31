import {
  carryHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import type {
  InstalledSchemaVersion,
  SchemaVersion,
  VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import type {
  RequestOfMethodVersion,
  ResponseOfMethodVersion,
  UnaryCallerContract,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  HostRpcError,
  HostRequestAuthority,
  IHostMessenger,
  RequestOfMethod,
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "../host-transport/host-messenger";
import {
  HostRequestAbortedError,
  HostRpcError as HostRpcErrorCtor,
} from "../host-transport/host-messenger";
import { recordHostOfFailedCall } from "../host-transport/host-failure-peer";
import { getNegotiatedHostMethods } from "../host-transport/negotiated-manifest-registry";
import {
  mergeAvailabilityRecoveryKinds,
  type AvailabilityRecoveryKind,
} from "../host-transport/availability-recovery-kind";
import type { HostDirectoryEntry } from "./host-directory";
import { StaleHostBindingAuthorityError } from "./host-binding-authority-error";
import { HostBindingAuthorityRegistry } from "./host-binding-authority-registry";
import {
  HostRequestCoordinator,
  type HostCallerContract,
  type HostRequestAuthorityDomain,
} from "./host-request-coordinator";
import type { RpcSchedulingPolicy } from "./rpc-scheduling-policy";
import {
  callEnvironmentIdOf,
  decideHostRpcDispatch,
  hostRpcRouteOf,
  type HostRpcTierPlan,
  type HostServingDecision,
} from "./host-rpc-routing";

/**
 * Narrow port the client calls to invalidate host-scoped query state.
 *
 * `gui-app` wires this to `queryClient.invalidateQueries({ queryKey: ["host", hostId, …] })`.
 * Passing `null` means "no host selected" - consumers typically drop any
 * host-scoped entries entirely.
 */
export interface IHostQueryInvalidator {
  invalidateHostScope(
    hostId: string | null,
    options: HostQueryInvalidationOptions,
  ): void;
  /** Cancels observers before a binding/context change aborts their jobs. */
  readonly cancelHostScope?: (hostId: string | null) => Promise<void>;
}

/**
 * `refetchActive: false` marks the scope stale without refetching - an
 * identity transition, whose request context may already be gone.
 * `refetchActive: true` is a host-scope sweep. `recovery` names how much of
 * the scope it re-asks. A public-key rotation also invalidates replay-covered
 * worktree reads: the former stream cannot vouch for a replacement machine.
 */
export type HostQueryInvalidationOptions =
  | { readonly refetchActive: false }
  | {
      readonly refetchActive: true;
      readonly recovery: AvailabilityRecoveryKind;
      readonly ignoreWorktreeReplayCoverage?: true;
    };

/** One host-wide recovery sweep per window, with one trailing delivery. */
export const HOST_AVAILABILITY_SWEEP_WINDOW_MS = 10_000;

/**
 * A host-scope sweep queued as a microtask. Every report for the same host
 * that arrives before it runs merges into it: it announces if any of them
 * asked to, and it runs as a reconnect if any of them was one.
 */
interface PendingHostScopeSweep {
  emitChangeEvent: boolean;
  kind: AvailabilityRecoveryKind;
  ignoreWorktreeReplayCoverage: boolean;
}

/**
 * One host's recovery window. `sweep` is the sweep the window last delivered;
 * while that sweep is still pending, a report folds into it. `deferred` is the
 * widest kind among the reports the window has held back for its trailing
 * sweep, or `null` when it holds none.
 */
interface HostAvailabilitySweepGate {
  sweep: PendingHostScopeSweep;
  deferred: AvailabilityRecoveryKind | null;
}

/** Unsubscribe handle returned by `HostClient` event subscriptions. */
export type HostClientUnsubscribe = () => void;

/**
 * Everything a caller may ask of ONE unary dispatch, in one object.
 *
 * The narrow entry points below (`requestWithSignal`,
 * `requestWithIdempotencyKey`, `requestWithResponseTimeout`,
 * `requestWithSignalRequiringHostMethodVersion`) each hard-code the three
 * options they do not take, so no caller could combine a retry key with an
 * extended budget, or a key with a version floor. Both combinations are now
 * required by one flow: `drafts.putBlob` needs its digest key AND its 120 s
 * budget, and `epic.create` needs its `epicId` key AND the `@1.2` floor that
 * makes the keyed params byte-stable. This is that surface, and the narrow four
 * are thin wrappers over it so there is exactly one place the messenger is
 * called.
 *
 * The key, budget, floor and signal are required, `null`/`undefined` included. A defaulted option here
 * would be a silent policy: a caller that forgot the key would still dispatch,
 * and the difference between "this call is replay-safe" and "nobody thought
 * about it" is precisely what must not be inferred from an absent property.
 */
export interface HostRequestDispatchOptions {
  /**
   * Stable retry identity for a command. Read the allowlist note on
   * {@link HostRequester.requestWithIdempotencyKey} before adding a caller.
   */
  readonly idempotencyKey: string | null;
  /**
   * Extended response-frame budget, validated against the method's scheduling
   * policy entry. `null` keeps the transport default. A value the policy table
   * does not declare for this method is refused before dispatch.
   */
  readonly responseTimeoutMs: number | null;
  /**
   * Version floor this dispatch's own handshake must clear, refused pre-send
   * otherwise (`HostRequestOptions.requiredHostMethodVersion`).
   */
  readonly requiredHostMethodVersion: RequiredHostMethodVersion | null;
  /**
   * Caller cancellation. `undefined` is what the key and budget entry points
   * have always passed; the version-floor one threads a real signal.
   */
  readonly signal: AbortSignal | undefined;
  /** Cancels dispatch and transport retries, including work queued in FIFO. */
  readonly dispatchSignal?: AbortSignal;
  /** Local queue isolation for a stalled copy retry or one clone's settings
   * reads. Applies only to allowlisted `latest` reads and stays off the wire. */
  readonly copyReadRetryId?: string | undefined;
}

export interface HostClientChangeEvent {
  readonly previousHostId: string | null;
  readonly currentHostId: string | null;
  readonly reason: HostClientChangeReason;
}

/**
 * Two reasons, and there used to be five. `host-bound` / `host-updated` /
 * `host-unbound` were the active slot announcing itself; the slot is gone
 * (redesign D17 / P4.2) and a host becoming effective is a fact the selection
 * layer publishes, not an event this client emits.
 */
export type HostClientChangeReason = "auth-changed" | "availability-recovered";

export interface HostClientOptions<Registry extends VersionedRpcRegistry> {
  readonly registry: Registry;
  readonly messenger: IHostMessenger<Registry>;
  /**
   * One send per call, below every layer that resends. Defaults to `messenger`,
   * right only when that already sends once; a retrying shell passes the unwrapped one.
   */
  readonly singleAttemptMessenger?: IHostMessenger<Registry>;
  readonly invalidator: IHostQueryInvalidator;
  /** Registry-exhaustive unary scheduling policy supplied by the shell. */
  readonly schedulingPolicy?: RpcSchedulingPolicy<Registry>;
  /** Provider-owned in GUI; standalone callers may let this client own one. */
  readonly requestCoordinator?: HostRequestCoordinator<Registry> | null;
  /** Shared by default and routed clients created within one host runtime. */
  readonly authorityRegistry?: HostBindingAuthorityRegistry;
  /** Reads the live directory entry to reject stale routed captures. */
  readonly findHostById?: (hostId: string) => HostDirectoryEntry | null;
  /**
   * Which peer each method is sent to (`host-rpc-routing.ts`). Absent keeps
   * every call on the host its requester names: no pool, and `selected-host`
   * methods follow the caller. Only `HostRuntime` wires it; a client built
   * without it is a test or a standalone tool.
   */
  readonly routing?: HostClientRouting;
}

export interface HostClientRouting {
  /** Frozen at load from build configuration; see `HostRpcTierPlan`. */
  readonly plan: HostRpcTierPlan;
  /** The effective computer, read at dispatch. */
  readonly selectedHostId: () => string | null;
  /** The app's serving peer and its manifest, read at dispatch. */
  readonly serving: () => HostServingDecision;
}

/** Narrow request surface shared by the default client and routed facades. */
export interface HostRequester<Registry extends VersionedRpcRegistry> {
  getRegistry(): Registry;
  getActiveHost(): HostDirectoryEntry | null;
  getActiveHostId(): string | null;
  getRequestContext(): RequestContext | null;
  getRequestContextUserId(): string | null;
  onChange(
    handler: (event: HostClientChangeEvent) => void,
  ): HostClientUnsubscribe;
  /**
   * Sends without an idempotency key. A command that needs retry safety must
   * use {@link requestWithIdempotencyKey}; this path deliberately supplies
   * `null` to the same implementation.
   */
  request<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): Promise<ResponseOfMethod<Registry, Method>>;
  /**
   * Selects the transport-key path explicitly. A non-null key gives a command
   * a stable retry identity; `null` is the byte-equivalent no-key path used by
   * {@link request}.
   *
   * THE ALLOWLIST, which is a review rule rather than a type: the command
   * queue, the `epic.create` dispatch (keyed on the `epicId` it is creating,
   * which is only stable because hash-only content keeps the params
   * byte-identical across a replay), `drafts.putBlob` (keyed on the blob's
   * own sha256, so a replayed upload is the same upload), the writes a person
   * makes once - the comment writes, `epic.createArtifact` and
   * `epic.batchDelete` - keyed by `write-retry-keys.ts`: a create, reply or
   * delete on its request while unanswered, an edit or resolve per press, so
   * a key never covers a different intent - and `epic.finishArtifactImage`
   * (keyed on its operation id, with Commit and Abort apart and each Commit
   * attempt numbered, so a replay is the same step of the same operation). A
   * key is a promise that a SECOND arrival of these bytes is the same intent;
   * for anything else it is a way to have a command applied twice under one
   * name.
   *
   * The create and the upload reach it through {@link requestWithOptions},
   * because each also needs a second option this entry point hard-codes; the
   * person's writes and the image Finish reach it through `useHostMutation`'s
   * `idempotencyKey` or `dispatchHostMutation`.
   */
  requestWithIdempotencyKey<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    idempotencyKey: string | null,
  ): Promise<ResponseOfMethod<Registry, Method>>;
  /**
   * Every dispatch option at once (see {@link HostRequestDispatchOptions}), for
   * the callers that need a combination the four narrow entry points cannot
   * express - a retry key WITH an extended budget, or a retry key WITH a
   * version floor.
   *
   * On the narrow requester surface, not only on the class, for the same reason
   * `requestWithSignalRequiringHostMethodVersion` is: gui-app's mutation layer
   * holds a requester and no `HostDirectoryEntry`, so an option it cannot
   * express here is an option it silently does not apply.
   */
  requestWithOptions<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    options: HostRequestDispatchOptions,
  ): Promise<ResponseOfMethod<Registry, Method>>;
  requestWithSignal<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    signal: AbortSignal | undefined,
  ): Promise<ResponseOfMethod<Registry, Method>>;
  /**
   * `requestWithSignal` under a version floor the dispatch's own handshake
   * must clear, refused pre-send otherwise. On the narrow surface rather than
   * only on the class because the callers that need it reach their host
   * through a requester, and a floor a routed facade cannot express is a floor
   * that silently is not applied. See the implementation for why it is a
   * separate entry point.
   */
  requestWithSignalRequiringHostMethodVersion<
    Method extends keyof Registry & string,
  >(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    signal: AbortSignal | undefined,
    requiredHostMethodVersion: RequiredHostMethodVersion,
  ): Promise<ResponseOfMethod<Registry, Method>>;
  requestWithResponseTimeout<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    responseTimeoutMs: number,
  ): Promise<ResponseOfMethod<Registry, Method>>;
}

export interface HostVersionedRequestOptions<Version extends SchemaVersion>
  extends
    Omit<HostRequestDispatchOptions, "idempotencyKey">,
    UnaryCallerContract<Version> {
  readonly idempotencyKey: null;
}

export interface VersionedHostRequester<
  Registry extends VersionedRpcRegistry,
> extends HostRequester<Registry> {
  /**
   * Speaks as the selected caller contract. A lower wire version requires
   * both an explicit fallback and an installed bridge. A keyed replay would
   * need to retain its original wire version across connections.
   */
  requestAsVersion<
    Method extends keyof Registry & string,
    const Version extends InstalledSchemaVersion<Registry[Method]>,
  >(
    method: Method,
    params: RequestOfMethodVersion<Registry[Method], NoInfer<Version>>,
    options: HostVersionedRequestOptions<Version>,
  ): Promise<ResponseOfMethodVersion<Registry[Method], Version>>;
}

/** The request id of a call this client refused before sending it to any host. */
export const CLIENT_PREFLIGHT_REQUEST_ID = "client-preflight";

/**
 * App-facing host client used by `gui-app`.
 *
 * Responsibilities:
 * 1. Hold the currently selected host and the active `RequestContext`.
 *    The context is the runtime auth authority below the auth boundary -
 *    raw bearer strings live only inside `ctx.credentials` and are
 *    extracted by final transport clients (`WsRpcClient`, stream clients)
 *    when opening a WS connection.
 * 2. Delegate typed unary requests to an `IHostMessenger` - the messenger
 *    performs the actual envelope/transport work (see `WsRpcClient`).
 * 3. Invalidate host-scoped TanStack Query state whenever the
 *    `RequestContext` identity transitions (sign-in / sign-out /
 *    cross-user), the selected host changes, or a previously
 *    unavailable endpoint reports availability recovery. Same-user
 *    credential rotation does NOT replace the context reference (the
 *    `RequestContextProvider` rotates the lease in place), so the cache
 *    is preserved across token refreshes - only identity transitions
 *    drop host-scoped entries.
 *
 * The messenger is constructed once with endpoint/context providers that
 * read `HostClient`'s state (see `WsRpcClient`), so swapping hosts or
 * minting a new context does not require rebuilding transport wiring.
 */
export class HostClient<
  Registry extends VersionedRpcRegistry,
> implements VersionedHostRequester<Registry> {
  private readonly registry: Registry;
  private readonly messenger: IHostMessenger<Registry>;
  private readonly singleAttemptMessenger: IHostMessenger<Registry>;
  private readonly invalidator: IHostQueryInvalidator;
  private readonly authorityRegistry: HostBindingAuthorityRegistry;
  private readonly findHostById: (hostId: string) => HostDirectoryEntry | null;
  private readonly routing: HostClientRouting | null;
  private readonly schedulingPolicy: RpcSchedulingPolicy<Registry>;
  private readonly requestCoordinator: HostRequestCoordinator<Registry>;
  private readonly ownsRequestCoordinator: boolean;

  private requestContext: RequestContext | null = null;
  private readonly changeHandlers = new Set<
    (event: HostClientChangeEvent) => void
  >();
  private readonly bearerRotationHandlers = new Set<() => void>();
  /**
   * Separate from `bearerRotationHandlers` because the two events are separate:
   * a verdict can change with no rotation (a demotion whose bearer is
   * untouched, a regain after a successful validation) and every ordinary
   * refresh rotates without touching the verdict. One handler set would make
   * each refresh re-assert a verdict and each verdict change look like a
   * refresh.
   */
  private readonly cloudVerdictHandlers = new Set<() => void>();

  constructor(options: HostClientOptions<Registry>) {
    this.registry = options.registry;
    this.messenger = options.messenger;
    this.singleAttemptMessenger =
      options.singleAttemptMessenger ?? options.messenger;
    this.invalidator = options.invalidator;
    this.schedulingPolicy =
      options.schedulingPolicy ?? createLatestSchedulingPolicy<Registry>();
    this.ownsRequestCoordinator =
      options.requestCoordinator === null ||
      options.requestCoordinator === undefined;
    this.requestCoordinator =
      options.requestCoordinator ??
      new HostRequestCoordinator({
        registry: options.registry,
        schedulingPolicy: this.schedulingPolicy,
      });
    this.authorityRegistry =
      options.authorityRegistry ?? new HostBindingAuthorityRegistry();
    // No fallback to a bound host: there is none. A client built without a
    // directory lookup resolves nothing, which is the honest answer now that
    // nothing is implicitly a host - and it is what makes an unrouted request
    // fail loudly at the preflight instead of landing on whatever was bound.
    this.findHostById = options.findHostById ?? (() => null);
    this.routing = options.routing ?? null;
  }

  /** Returns the registry this client was constructed with (for type callers). */
  getRegistry(): Registry {
    return this.registry;
  }

  /**
   * ∅ — this client addresses no host, and both accessors say so.
   *
   * They are not vestigial. Every requester is a Proxy over THIS object
   * (see {@link createPinnedRequester}) and intercepts these two, so the
   * members must exist for `HostClient` to be the type a requester is handed
   * out as. What is gone is the field they used to read: the spine owns the
   * messenger, the coordinator, the authority registry and the request
   * context, and none of those is a host. Asking the spine which host it is
   * on is the question redesign D17 removed, and ∅ is the answer.
   */
  getActiveHost(): HostDirectoryEntry | null {
    return null;
  }

  getActiveHostId(): string | null {
    return null;
  }

  /**
   * Returns the active `RequestContext`, or `null` when signed out / not
   * yet authenticated. Shared-core consumers thread the context itself past
   * the boundary.
   *
   * Composition roots also read `.credentials` off this to hand the LEASE
   * OBJECT to a transport as its `BearerSourceProvider` — that is the
   * injection pattern, and it is what the five `bearer: () =>
   * …getRequestContext()?.credentials ?? null` sites in gui-app are doing.
   * Handing over the lease is fine; EXTRACTING the token from it here is not.
   * `ctx.credentials.getBearerToken()` is lint-fenced
   * (`eslint/traycer-cloud-bearer-fence-rules.mjs`), because reaching a raw
   * bearer out of a context is how a call helps itself to a credential the
   * composition never authorized for cloud use.
   *
   * An earlier version of this comment said final transport clients call this
   * to extract a bearer when opening a WS frame. That was wrong in both halves:
   * they receive an `OpenFrameBearerSource` INJECTED and call
   * `source.getBearerToken()` on it (`ws-rpc-client.ts`,
   * `auth-aware-messenger.ts` — the fence's allowlist), and they never call
   * this method at all.
   */
  getRequestContext(): RequestContext | null {
    return this.requestContext;
  }

  /**
   * Returns the active request-context identity only when the context still
   * owns a usable credential lease. Query/stream UI uses this as the central
   * "host communication may start" signal; transports still extract the
   * bearer at the final WS boundary.
   */
  getRequestContextUserId(): string | null {
    if (this.requestContext === null) {
      return null;
    }
    if (this.requestContext.credentials.isReleased) {
      return null;
    }
    return this.requestContext.identity.userId;
  }

  /** The frozen serving-tier plan, or `null` for an unrouted client. */
  getRpcTierPlan(): HostRpcTierPlan | null {
    return this.routing?.plan ?? null;
  }

  getAuthorityRegistry(): HostBindingAuthorityRegistry {
    return this.authorityRegistry;
  }

  resolveHostById(hostId: string): HostDirectoryEntry | null {
    return this.findHostById(hostId);
  }

  createRequester(entry: HostDirectoryEntry): HostClient<Registry> {
    // Pins the host IDENTITY, not the transport snapshot. A host's directory
    // entry refreshes in place (status, version, endpoint) and
    // `captureAuthority` refuses a routed entry that no longer matches the
    // live directory - so a requester frozen on its creation-time entry would
    // fail every request after such a refresh until rebuilt, while a dialog
    // holding it stays open. Each property access resolves the current entry;
    // the creation-time one only serves once the host leaves the directory,
    // where capture rejects it as stale either way.
    //
    // The id stays FROZEN even then: a surface pinned to this host must keep
    // announcing which host it addresses while the row is missing, or a
    // placement re-validation reads `null` and mistakes a momentarily absent
    // row for "the caller moved".
    return this.createPinnedRequester(
      () => this.findHostById(entry.hostId) ?? entry,
      () => entry.hostId,
    );
  }

  /**
   * THE uniform `hostId -> client` resolution (redesign D17). Identical
   * machinery to {@link createRequester} - one pinned requester, one live
   * entry lookup per access - reached by ID rather than by a captured row, so
   * a window-global consumer resolves the selection layer's `effectiveHostId`
   * through exactly the path a pinned consumer resolves its own host through.
   * Nothing here reads the active slot, which is what lets P4.2 delete the
   * slot without a second resolution path having to be built first.
   *
   * `null` is ∅ - "no host is effective" - not "follow whatever is bound".
   * The id-pinned requester also reports `getActiveHostId() === null` while
   * the named row is UNRESOLVED, and its requests reject with the same
   * preflight error an unbound client has always produced. That is deliberate
   * rather than incidental: `HostDirectoryService.selectById` binds `null` for
   * an id it cannot resolve, so this reproduces the answer the active slot
   * gave, and a consumer gating on "is a host addressable yet" keeps gating on
   * the same value. A pinned requester freezes its id instead, because it was
   * handed a row that existed; this one was handed an intent that may not have
   * landed.
   *
   * Unresolved is not a dead end, and how it un-sticks is SETTLED (P4.1).
   * The requester re-reads the row on every access, so one that ARRIVES late
   * is picked up with nothing to re-resolve - but a React consumer still has
   * to be told to look again. That signal used to be `bind()`'s change event,
   * which is the active slot; it is now
   * `host-connection-registry.ts`'s `subscribeHostRowChanged` (per host) /
   * `subscribeAnyHostRowChanged` (for consumers that resolve their own id at
   * read time, which is every reactive projection over a pinned requester -
   * they cannot name the host at subscribe time, because the row not existing
   * yet is the thing they are waiting on).
   *
   * P4.2 DID THIS, and it was a deletion rather than a migration. The three
   * reactive projections (`useReactiveHostReadiness`,
   * `useReactiveOwnerIdentityKey`, and `stream-runtime.tsx`'s
   * `useReactiveHostTransportKey`) each subscribed to BOTH arms; the
   * `client.onChange` arm came out of all three and the registry arm already
   * carried them. It was proved rather than asserted: neutering `bind()`'s two
   * `emitChange` calls and re-running the row-arrival regression CAUGHT before
   * P4.1 and SURVIVED after, which is what made the arm removable.
   */
  createRequesterForHostId(hostId: string | null): HostClient<Registry> {
    const resolveEntry = (): HostDirectoryEntry | null =>
      hostId === null ? null : this.findHostById(hostId);
    return this.createPinnedRequester(resolveEntry, () =>
      resolveEntry() === null ? null : hostId,
    );
  }

  /**
   * The one requester mechanism both entry points above are built from.
   *
   * Every request-shaped member is re-pointed at its `...For` sibling with the
   * resolved entry supplied explicitly; everything else binds to this client,
   * which owns the messenger, the coordinator, the authority registry and the
   * request context. A requester is therefore a ROUTING view over one client,
   * never a second client - and the entry is resolved at property-access time
   * so an activation that lands mid-chain cannot silently redirect a call the
   * caller already aimed.
   */
  private createPinnedRequester(
    resolveEntry: () => HostDirectoryEntry | null,
    readActiveHostId: () => string | null,
  ): HostClient<Registry> {
    return new Proxy(this, {
      get: (target, property, receiver) => {
        if (property === "getActiveHost") {
          return () => resolveEntry();
        }
        if (property === "getActiveHostId") {
          return readActiveHostId;
        }
        if (property === "request") {
          // Capture the entry at property access, like the other request methods.
          const entry = resolveEntry();
          return <Method extends keyof Registry & string>(
            method: Method,
            params: RequestOfMethod<Registry, Method>,
          ) => target.requestForWithIdempotencyKey(entry, method, params, null);
        }
        if (property === "requestAsVersion") {
          const entry = resolveEntry();
          return <Method extends keyof Registry & string>(
            method: Method,
            params: unknown,
            options: HostVersionedRequestOptions<SchemaVersion>,
          ) => target.requestForCaller(entry, method, params, options);
        }
        if (property === "requestWithIdempotencyKey") {
          const entry = resolveEntry();
          return <Method extends keyof Registry & string>(
            method: Method,
            params: RequestOfMethod<Registry, Method>,
            idempotencyKey: string | null,
          ) =>
            target.requestForWithIdempotencyKey(
              entry,
              method,
              params,
              idempotencyKey,
            );
        }
        if (property === "requestWithOptions") {
          // Re-pointed like every other request member. Falling through to the
          // generic bind below would reach `requestWithOptions` on the TARGET,
          // which addresses no host (∅) and rejects at the preflight - i.e. the
          // combined entry point would be the one option a routed facade could
          // not express, which is exactly the failure its own doc warns about.
          return target.requestForWithOptions.bind(target, resolveEntry());
        }
        if (property === "requestWithSignal") {
          return target.requestForWithSignal.bind(target, resolveEntry());
        }
        if (property === "requestWithSignalRequiringHostMethodVersion") {
          return target.requestForWithSignalRequiringHostMethodVersion.bind(
            target,
            resolveEntry(),
          );
        }
        if (property === "requestWithResponseTimeout") {
          return target.requestForWithResponseTimeout.bind(
            target,
            resolveEntry(),
          );
        }
        if (property === "cancelActiveRead") {
          return target.cancelActiveReadFor.bind(target, resolveEntry());
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  /**
   * Reports that an endpoint recovered availability, for a NAMED host.
   *
   * The announcing form: it invalidates that host's scope so active observers
   * refetch, and emits the `"availability-recovered"` change event. `kind`
   * names the edge that fired: after a `"stall"` the sweep re-asks only the
   * reads that failed, after a `"reconnect"` every settled read too
   * (`AvailabilityRecoveryKind`). The change event is the same for both.
   *
   * There used to be a no-argument sibling that read the active slot to
   * decide whose queries to un-strand, and this method delegated to it when
   * the named host happened to be the bound one. Both are gone with the slot
   * (redesign P4.2). That is not a simplification for its own sake: the
   * no-arg form would have become a permanent no-op the moment nothing was
   * bound, and its one production caller - the app-wide stream's recovery
   * wiring - would have stopped un-stranding queries entirely, silently, with
   * nothing failing anywhere. Naming the host is what makes the recovery
   * expressible at all now.
   *
   * Delivery is coalesced per host both in the current microtask and across a
   * short time window. Streams can reconnect at different times after the
   * same outage. A reconnect takes precedence over a stall in the batch.
   */
  notifyHostAvailabilityRecovered(
    hostId: string,
    kind: AvailabilityRecoveryKind,
  ): void {
    const gate = this.hostAvailabilitySweepGates.get(hostId);
    if (gate === undefined) {
      const opened: HostAvailabilitySweepGate = {
        sweep: this.deliverHostScopeSweep(hostId, true, kind, false),
        deferred: null,
      };
      this.hostAvailabilitySweepGates.set(hostId, opened);
      this.armHostAvailabilitySweepGate(hostId, opened);
      return;
    }
    if (this.pendingHostScopeSweeps.get(hostId) === gate.sweep) {
      // The window's last sweep has not run yet, so this report is in its
      // tick: fold into it rather than owing a trailing sweep.
      this.deliverHostScopeSweep(hostId, true, kind, false);
      return;
    }
    gate.deferred = mergeAvailabilityRecoveryKinds(gate.deferred, kind);
  }

  /**
   * Sweeps one host's query scope WITHOUT announcing it - the same host-scope
   * invalidation {@link notifyHostAvailabilityRecovered} performs, with no
   * `"availability-recovered"` change event behind it.
   *
   * A remote binding uses this when it owes a ready boundary for a host whose
   * first dial was still in flight. Routing that through the announcing form
   * would emit `"availability-recovered"`, and the runtime answers a change
   * by resetting the very binding delivering the news. Dropping it instead
   * is not an option either: `subscribeAvailabilityRecovered` reports a
   * RECOVERY, not current state, so a runtime attaching afterwards to an
   * already-ready session gets no replay. This uses reconnect semantics but
   * may trust a live replay stream for unchanged worktree reads.
   */
  invalidateHostScopeUnannounced(hostId: string): void {
    this.deliverHostScopeSweep(hostId, false, "reconnect", false);
  }

  /** A replaced host invalidates even worktree reads covered by its old stream. */
  invalidateHostScopeAfterKeyRotation(hostId: string): void {
    this.deliverHostScopeSweep(hostId, false, "reconnect", true);
  }

  private readonly hostAvailabilitySweepGates = new Map<
    string,
    HostAvailabilitySweepGate
  >();

  private armHostAvailabilitySweepGate(
    hostId: string,
    gate: HostAvailabilitySweepGate,
  ): void {
    setTimeout(() => {
      if (this.hostAvailabilitySweepGates.get(hostId) !== gate) return;
      const deferred = gate.deferred;
      if (deferred === null) {
        this.hostAvailabilitySweepGates.delete(hostId);
        return;
      }
      gate.deferred = null;
      gate.sweep = this.deliverHostScopeSweep(hostId, true, deferred, false);
      this.armHostAvailabilitySweepGate(hostId, gate);
    }, HOST_AVAILABILITY_SWEEP_WINDOW_MS);
  }

  /**
   * The choke point every host-scope sweep funnels through, so one physical
   * trigger reaching N wirings costs ONE host-scope invalidation and at most
   * one change event. Reports for the same host in the same microtask tick
   * merge; a merged report emits the change event if ANY of its callers asked
   * for one (the availability report does, the unannounced sweep deliberately
   * does not). A rotation sweep landing in the same tick as a genuine
   * availability recovery therefore still announces, and that is correct: the
   * availability caller asked, and its announcement is true. Kinds merge the
   * same way: the sweep runs as a reconnect if any report in its tick was one,
   * so a rotation sweep merged with a stall still re-asks every settled read.
   * The rotation's replay-coverage exception also survives this merge.
   *
   * Returns the pending sweep the report landed in. The recovery window keeps
   * it, so a later report in the same tick can fold into it.
   */
  private readonly pendingHostScopeSweeps = new Map<
    string,
    PendingHostScopeSweep
  >();

  private deliverHostScopeSweep(
    hostId: string,
    emitChangeEvent: boolean,
    kind: AvailabilityRecoveryKind,
    ignoreWorktreeReplayCoverage: boolean,
  ): PendingHostScopeSweep {
    const pending = this.pendingHostScopeSweeps.get(hostId);
    if (pending !== undefined) {
      if (emitChangeEvent) {
        pending.emitChangeEvent = true;
      }
      pending.kind = mergeAvailabilityRecoveryKinds(pending.kind, kind);
      pending.ignoreWorktreeReplayCoverage ||= ignoreWorktreeReplayCoverage;
      return pending;
    }
    const entry: PendingHostScopeSweep = {
      emitChangeEvent,
      kind,
      ignoreWorktreeReplayCoverage,
    };
    this.pendingHostScopeSweeps.set(hostId, entry);
    queueMicrotask(() => {
      this.pendingHostScopeSweeps.delete(hostId);
      this.invalidator.invalidateHostScope(hostId, {
        refetchActive: true,
        recovery: entry.kind,
        ...(entry.ignoreWorktreeReplayCoverage
          ? { ignoreWorktreeReplayCoverage: true }
          : {}),
      });
      // No active-host gate: there is no active host. The event carries the
      // host it is about, and consumers that care which one filter on
      // `currentHostId` - which is what the gate was standing in for while a
      // privileged binding existed.
      if (entry.emitChangeEvent) {
        this.emitChange({
          previousHostId: hostId,
          currentHostId: hostId,
          reason: "availability-recovered",
        });
      }
    });
    return entry;
  }

  /**
   * Updates the `RequestContext` the messenger threads onto outgoing
   * requests. An identity transition (the previous and next contexts have
   * different `userId`s, OR one side is `null`) invalidates the
   * host-scoped cache so cached responses tied to the previous identity
   * are dropped. Reattaching the SAME context reference is a no-op.
   *
   * Same-user credential rotation does NOT pass through this method -
   * `RequestContextProvider.rotateCurrentBearer(...)` mutates the existing
   * lease in place and does not emit a fresh context. The cache therefore
   * survives token refreshes intact.
   */
  setRequestContext(ctx: RequestContext | null): void {
    if (this.requestContext === ctx) {
      return;
    }
    this.requestContext = ctx;
    // SCOPE-FREE, and that is the truthful statement rather than a widening.
    // An identity transition invalidates work on every host this client
    // serves, not on a privileged one: the context is shared by every
    // requester handed out, so a request issued under the outgoing credential
    // is stale wherever it was aimed. This used to name the bound host
    // because a bound host existed; with the slot gone there is no host to
    // name, and `null` is what both ports already document as "all
    // host-scoped".
    this.invalidator.invalidateHostScope(null, { refetchActive: false });
    this.cancelThenAbortAll();
    this.emitChange({
      previousHostId: null,
      currentHostId: null,
      reason: "auth-changed",
    });
  }

  onChange(
    handler: (event: HostClientChangeEvent) => void,
  ): HostClientUnsubscribe {
    this.changeHandlers.add(handler);
    return () => {
      this.changeHandlers.delete(handler);
    };
  }

  /**
   * Subscribes to in-place bearer rotations (same-user token refresh). Distinct
   * from `onChange`, which only fires on identity transitions; rotation keeps
   * the same context reference. Stream transports listen here to push the fresh
   * credential onto open connections (`credentialUpdate`) without a reconnect.
   */
  onBearerRotated(handler: () => void): HostClientUnsubscribe {
    this.bearerRotationHandlers.add(handler);
    return () => {
      this.bearerRotationHandlers.delete(handler);
    };
  }

  /**
   * Fires every `onBearerRotated` subscriber. Called by `HostRuntime` when the
   * `RequestContextProvider` rotates the active context's bearer in place.
   */
  notifyBearerRotated(): void {
    for (const handler of [...this.bearerRotationHandlers]) {
      handler();
    }
  }

  onCloudVerdictChanged(handler: () => void): HostClientUnsubscribe {
    this.cloudVerdictHandlers.add(handler);
    return () => {
      this.cloudVerdictHandlers.delete(handler);
    };
  }

  /**
   * Fires every `onCloudVerdictChanged` subscriber. Called by `HostRuntime`
   * when the auth boundary changes what the active context may SPEND, which is
   * a different event from rotating what it holds - see
   * `notifyBearerRotated` above, and the two wire frames they drive.
   */
  notifyCloudVerdictChanged(): void {
    for (const handler of [...this.cloudVerdictHandlers]) {
      handler();
    }
  }

  /**
   * Delegates to the messenger. The messenger reads the latest endpoint /
   * context state at call time, so any `bind` / `setRequestContext` update
   * that happened before `request` is resolved takes effect for this call.
   */
  async request<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.requestWithIdempotencyKey(method, params, null);
  }

  async requestAsVersion<
    Method extends keyof Registry & string,
    const Version extends InstalledSchemaVersion<Registry[Method]>,
  >(
    method: Method,
    params: RequestOfMethodVersion<Registry[Method], NoInfer<Version>>,
    options: HostVersionedRequestOptions<Version>,
  ): Promise<ResponseOfMethodVersion<Registry[Method], Version>> {
    return this.requestForCaller(null, method, params, options) as Promise<
      ResponseOfMethodVersion<Registry[Method], Version>
    >;
  }

  private requestForCaller<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: unknown,
    options: HostVersionedRequestOptions<SchemaVersion>,
  ): Promise<unknown> {
    // The scheduler validates params against the selected version before
    // handing the caller's payload to the wire codec.
    return this.dispatchRequest(
      entry,
      method,
      params as RequestOfMethod<Registry, Method>,
      options,
      {
        callerVersion: options.callerVersion,
        fallbackWireVersions: options.fallbackWireVersions,
      },
    );
  }

  async requestWithSignal<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    signal: AbortSignal | undefined,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    // ∅: the spine addresses no host, so an unrouted request rejects at the
    // preflight. Callers reach a host through a requester.
    return this.requestForWithSignal(null, method, params, signal);
  }

  async requestWithIdempotencyKey<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    idempotencyKey: string | null,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.requestForWithIdempotencyKey(
      null,
      method,
      params,
      idempotencyKey,
    );
  }

  /**
   * {@link HostRequester.requestWithOptions} - the instance-level face of
   * {@link requestForWithOptions}, for callers that hold a client rather than a
   * directory entry.
   */
  async requestWithOptions<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    options: HostRequestDispatchOptions,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    // ∅ — see `request`.
    return this.requestForWithOptions(null, method, params, options);
  }

  /**
   * Releases a cancelled TanStack Query's active latest/join raw call. This
   * is for bespoke query functions that predate `requestWithSignal`; normal
   * query builders propagate their cancellation signal directly.
   */
  cancelActiveRead<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): void {
    // ∅ — see `request`. A cancel with no host named releases nothing.
    this.cancelActiveReadFor(null, method, params);
  }

  /**
   * {@link cancelActiveRead} for an explicitly named host, so a requester
   * cancels the read IT issued rather than one on whatever the slot happens
   * to hold. The coordinator's cancellation key is `(hostId, userId, method,
   * params)`, so routing this through the slot would let a pinned surface's
   * cancel land on another host's identical read - or, once its own host
   * stopped being effective, on nothing at all.
   */
  cancelActiveReadFor<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): void {
    if (entry === null || this.requestContext === null) {
      return;
    }
    this.requestCoordinator.cancelActiveRead(
      entry.hostId,
      this.requestContext.identity.userId,
      method,
      params,
    );
  }

  /**
   * `request` with an extended response-frame budget for long-poll methods
   * whose contract is to stay silent until a domain event fires (see
   * `IHostMessenger.requestWithResponseTimeout`). Dial and handshake keep
   * the transport defaults so an unreachable host still fails fast.
   */
  async requestWithResponseTimeout<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    responseTimeoutMs: number,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    const expectedTimeout = this.schedulingPolicyTimeout(method);
    if (expectedTimeout === null || expectedTimeout !== responseTimeoutMs) {
      return Promise.reject(
        new Error(
          `Host method '${method}' does not permit response timeout ${responseTimeoutMs}`,
        ),
      );
    }
    return this.requestForWithResponseTimeout(
      // ∅ — see `request`.
      null,
      method,
      params,
      responseTimeoutMs,
    );
  }

  requestFor<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.requestForWithIdempotencyKey(entry, method, params, null);
  }

  requestForWithSignal<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    signal: AbortSignal | undefined,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.requestForWithOptions(entry, method, params, {
      idempotencyKey: null,
      responseTimeoutMs: null,
      // No floor: an ordinary caller dispatches whatever the handshake
      // negotiates. `requestWithSignalRequiringHostMethodVersion` is the
      // opt-in.
      requiredHostMethodVersion: null,
      signal,
    });
  }

  /**
   * The ONE place this client calls the messenger, and the entry point every
   * narrow variant above and below funnels into. See
   * {@link HostRequestDispatchOptions} for why the combination exists at all
   * and why nothing in it is defaulted.
   *
   * `responseTimeoutMs` is validated against the method's scheduling-policy
   * entry before anything is scheduled, exactly as the budget-only entry point
   * has always done: the policy table is where "this method may wait" is
   * declared, and a caller naming a budget the table does not know is refused
   * rather than granted one.
   */
  requestForWithOptions<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    options: HostRequestDispatchOptions,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.dispatchRequest(entry, method, params, options, undefined);
  }

  private dispatchRequest<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    options: HostRequestDispatchOptions,
    callerContract: UnaryCallerContract | undefined,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    const { idempotencyKey, responseTimeoutMs, requiredHostMethodVersion } =
      options;
    if (responseTimeoutMs !== null) {
      const expectedTimeout = this.schedulingPolicyTimeout(method);
      if (expectedTimeout === null || expectedTimeout !== responseTimeoutMs) {
        return Promise.reject(
          new Error(
            `Host method '${method}' does not permit response timeout ${responseTimeoutMs}`,
          ),
        );
      }
    }
    let schedulingContract: HostCallerContract | undefined;
    if (callerContract !== undefined)
      schedulingContract = { ...callerContract, requiredHostMethodVersion };
    else if (requiredHostMethodVersion !== null)
      schedulingContract = { requiredHostMethodVersion };
    return this.scheduleRequest(
      entry,
      method,
      params,
      options,
      schedulingContract,
      options.copyReadRetryId,
      (authority) => {
        const { abortSignal } = authority;
        const lifetime = options.dispatchSignal;
        if (lifetime !== undefined) {
          if (abortSignal.aborted) return Promise.reject(abortSignal.reason);
          if (!hostDispatchIsCurrent(lifetime))
            return Promise.reject(
              new HostRequestAbortedError({
                message: "Host write lifetime ended",
                requestId: "",
                method,
                mayHaveDispatched: false,
              }),
            );
          carryHostDispatch(abortSignal, lifetime);
        }

        const requestOptions = {
          idempotencyKey,
          authority,
          ...(callerContract === undefined ? {} : { callerContract }),
          // Every dispatch this client originates is a caller's FIRST attempt.
          // The replay requirement is raised one layer down, by
          // `createRetryingMessenger`, and only for the attempts that follow a
          // failure whose retryability a negotiated key earned.
          replayMustBeKeyed: false,
          requiredHostMethodVersion,
        };
        return responseTimeoutMs === null
          ? this.messenger.request(method, params, requestOptions)
          : this.messenger.requestWithResponseTimeout(
              method,
              params,
              responseTimeoutMs,
              requestOptions,
            );
      },
    );
  }

  /**
   * `requestWithSignal`, with a version floor the DISPATCH's own handshake
   * must clear or the request is refused pre-send
   * (`HostRequestOptions.requiredHostMethodVersion`, which documents the
   * window this closes).
   *
   * A separate entry point rather than a parameter on the existing ones
   * because the requirement is not a default any caller should acquire by
   * accident: it makes a call REFUSABLE on a host that would otherwise serve
   * it, and only a caller that knows why - one relying on an additive request
   * field an older peer would silently strip - should opt in.
   */
  requestWithSignalRequiringHostMethodVersion<
    Method extends keyof Registry & string,
  >(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    signal: AbortSignal | undefined,
    requiredHostMethodVersion: RequiredHostMethodVersion,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.requestForWithSignalRequiringHostMethodVersion(
      // ∅ — see `request`.
      null,
      method,
      params,
      signal,
      requiredHostMethodVersion,
    );
  }

  requestForWithSignalRequiringHostMethodVersion<
    Method extends keyof Registry & string,
  >(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    signal: AbortSignal | undefined,
    requiredHostMethodVersion: RequiredHostMethodVersion,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.requestForWithOptions(entry, method, params, {
      idempotencyKey: null,
      responseTimeoutMs: null,
      requiredHostMethodVersion,
      signal,
    });
  }

  requestForWithIdempotencyKey<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    idempotencyKey: string | null,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.requestForWithOptions(entry, method, params, {
      // A key the CALLER supplied, which is not the same as a replay that
      // requires one - see `requestForWithOptions`.
      idempotencyKey,
      responseTimeoutMs: null,
      // No floor: an ordinary caller dispatches whatever the handshake
      // negotiates. `requestWithSignalRequiringHostMethodVersion` is the
      // opt-in.
      requiredHostMethodVersion: null,
      signal: undefined,
    });
  }

  requestForWithResponseTimeout<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    responseTimeoutMs: number,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.requestForWithOptions(entry, method, params, {
      idempotencyKey: null,
      responseTimeoutMs,
      requiredHostMethodVersion: null,
      signal: undefined,
    });
  }

  /**
   * Never repeated, not even after a credential recovery: only for a best-effort
   * nudge whose caller promised it goes out once.
   */
  requestSingleAttemptFor<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    return this.scheduleRequest(
      entry,
      method,
      params,
      { signal: undefined },
      undefined,
      undefined,
      (authority) =>
        this.singleAttemptMessenger.request(method, params, {
          idempotencyKey: null,
          authority,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        }),
    );
  }

  private scheduleRequest<Method extends keyof Registry & string>(
    entry: HostDirectoryEntry | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    options: Pick<HostRequestDispatchOptions, "signal" | "dispatchSignal">,
    callerContract: HostCallerContract | undefined,
    copyReadRetryId: string | undefined,
    execute: (
      authority: HostRequestAuthority,
    ) => Promise<ResponseOfMethod<Registry, Method>>,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    try {
      // Routed before the preflight reads an entry: a requester bound to no
      // host still reaches the pool for an account-wide call, which is how
      // the app works while the pool serves it with no computer.
      const routed = this.routeRequest(method, entry, params);
      // A requester bound to no host while Traycer cloud serves is refused for
      // want of a computer, which the no-host preflight would otherwise hide.
      if (
        entry === null &&
        routed instanceof HostRpcErrorCtor &&
        routed.code === "E_COMPUTER_NEEDED"
      ) {
        return Promise.reject(routed);
      }
      const preflightError = this.readRequestPreflightError(
        method,
        routed instanceof HostRpcErrorCtor ? entry : routed,
      );
      if (preflightError !== null) {
        return Promise.reject(preflightError);
      }
      if (routed instanceof HostRpcErrorCtor) {
        return Promise.reject(routed);
      }
      if (routed === null || this.requestContext === null) {
        return Promise.reject(new StaleHostBindingAuthorityError("unbound"));
      }
      const context = this.requestContext;
      const captured = this.captureAuthority(routed, context);
      return this.requestCoordinator.request({
        hostId: routed.hostId,
        userId: context.identity.userId,
        method,
        params,
        ...(callerContract === undefined ? {} : { callerContract }),
        copyReadRetryId,
        authority: captured.authority,
        authorityDomain: captured.authorityDomain,
        lifetimes: {
          context: context.abortSignal,
          dispatch: options.dispatchSignal,
        },
        signal: options.signal,
        execute:
          routed.kind === "remote"
            ? (authority) => {
                if (
                  !this.authorityRegistry.mayDispatch(
                    routed.hostId,
                    captured.authorityDomain.bindingToken,
                    this.findHostById(routed.hostId),
                  )
                )
                  throw new StaleHostBindingAuthorityError(routed.hostId);
                return execute(authority);
              }
            : execute,
      });
    } catch (error) {
      return Promise.reject(error);
    }
  }

  dispose(): void {
    if (this.ownsRequestCoordinator) {
      this.requestCoordinator.dispose();
    }
  }

  /**
   * The peer this call is sent to, from the routing table, or the typed
   * refusal that ends it before anything leaves. Every unary call passes here,
   * whichever requester carried it, so no caller can reach a pool-only method
   * on a host or a host method on the pool, and an account-wide call reaches
   * the peer the serving decision names whichever requester carried it. A
   * refusal is terminal: nothing re-sends the call to another peer.
   */
  private routeRequest(
    method: string,
    target: HostDirectoryEntry | null,
    params: unknown,
  ): HostDirectoryEntry | null | HostRpcError {
    const route = hostRpcRouteOf(method);
    if (route === null || this.routing === null) {
      return target;
    }
    const selectedHostId = this.routing.selectedHostId();
    const decision = decideHostRpcDispatch(
      method,
      route,
      target,
      target === null ? null : getNegotiatedHostMethods(target.hostId),
      this.routing.plan,
      selectedHostId === null ? null : this.findHostById(selectedHostId),
      this.routing.serving(),
      callEnvironmentIdOf(params),
    );
    if (decision.kind === "dispatch") {
      return decision.entry;
    }
    const refusal = new HostRpcErrorCtor({
      code: decision.code,
      message: decision.message,
      requestId: CLIENT_PREFLIGHT_REQUEST_ID,
      method,
      fatalDetails: null,
    });
    if (target !== null) recordHostOfFailedCall(refusal, target.hostId);
    return refusal;
  }

  private captureAuthority(
    entry: HostDirectoryEntry,
    context: RequestContext,
  ): {
    readonly authority: HostRequestAuthority;
    readonly authorityDomain: HostRequestAuthorityDomain;
  } {
    const binding = this.authorityRegistry.capture(
      entry,
      this.findHostById(entry.hostId),
    );
    return {
      authority: {
        endpoint: binding.endpoint,
        bearer: context.credentials,
        abortSignal: binding.abortSignal,
        // A READER over this exact context, not its value at capture. The
        // earlier version snapshotted here and argued that pairing it with the
        // bearer made them "one snapshot"; that was wrong in the one direction
        // that matters. `bearer` above is a LIVE source read when the open
        // frame is built, while this was frozen at capture - so a request
        // queued by the coordinator and then parked on `session.dial()` sent a
        // stale verdict alongside a fresh bearer. Bound to the same context so
        // both answer for the same session.
        cloudAuthorized: () => context.cloudAuthorized,
      },
      authorityDomain: {
        bindingToken: binding.token,
        requestContext: context,
      },
    };
  }

  private schedulingPolicyTimeout<Method extends keyof Registry & string>(
    method: Method,
  ): number | null {
    return this.schedulingPolicy.joinResponseTimeoutMs(method);
  }

  /**
   * Cancels every host-scoped observer, then aborts the read jobs that
   * existed when the identity transition began.
   *
   * The ORDER is the contract and predates this change: Query observers must
   * consume cancellation before the coordinator aborts their jobs, or a
   * cancelled read settles as a failure the caller sees. What changed is the
   * SCOPE — this was `cancelThenAbortHost(hostId)`, reachable only through
   * the active slot, and the slot's deletion (redesign D17 / P4.2) leaves no
   * host to name. Nothing is lost by widening: the one surviving caller is
   * the identity transition, and a credential change invalidates work on
   * every host at once. The snapshot is still taken BEFORE the cancel so
   * work submitted while cancellation is in flight is spared.
   */
  private cancelThenAbortAll(): void {
    const transition = this.requestCoordinator.snapshotAllTransitions();
    const finishTransition = (): void => {
      this.requestCoordinator.abortHostTransition(transition);
    };
    const cancel = this.invalidator.cancelHostScope;
    if (cancel === undefined) {
      finishTransition();
      return;
    }
    void cancel(null).finally(() => {
      finishTransition();
    });
  }

  private readRequestPreflightError(
    method: string,
    entry: HostDirectoryEntry | null,
  ): HostRpcError | null {
    if (entry === null) {
      return new HostRpcErrorCtor({
        code: "RPC_ERROR",
        message: "Cannot call host RPC without an active host",
        requestId: CLIENT_PREFLIGHT_REQUEST_ID,
        method,
        fatalDetails: null,
      });
    }
    if (this.requestContext === null) {
      return new HostRpcErrorCtor({
        code: "RPC_ERROR",
        message:
          "Cannot call host RPC without an authenticated request context",
        requestId: CLIENT_PREFLIGHT_REQUEST_ID,
        method,
        fatalDetails: null,
      });
    }
    if (this.requestContext.credentials.isReleased) {
      return new HostRpcErrorCtor({
        code: "RPC_ERROR",
        message:
          "Cannot call host RPC with a released authenticated request context",
        requestId: CLIENT_PREFLIGHT_REQUEST_ID,
        method,
        fatalDetails: null,
      });
    }
    return null;
  }

  private emitChange(event: HostClientChangeEvent): void {
    for (const handler of this.changeHandlers) {
      handler(event);
    }
  }
}

function createLatestSchedulingPolicy<
  Registry extends VersionedRpcRegistry,
>(): RpcSchedulingPolicy<Registry> {
  return {
    modeFor: () => "latest",
    joinResponseTimeoutMs: () => null,
  };
}
