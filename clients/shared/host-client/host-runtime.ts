import type { Disposable } from "../platform/uri-callback";
import { liveRemoteSessionHostIds } from "../host-transport/remote/active-remote-sessions";
import { forgetHostTokensOnSignOut } from "../auth/host-token-sign-out";
import { startHostTokenRenewals } from "../auth/host-token-renewals";
import type { IRunnerHost } from "../platform/runner-host";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type {
  AuthEra,
  RequestContextProvider,
} from "../auth/request-context-provider";
import type { IHostMessenger } from "../host-transport/host-messenger";
import type { RemoteRegistration } from "../host-transport/remote/remote-registration";
import { HostClient, type IHostQueryInvalidator } from "./host-client";
import { POOL_HOST_ID, type HostDirectoryEntry } from "./host-directory";
import {
  settleProcessHostRpcTierPlan,
  type HostServingDecision,
} from "./host-rpc-routing";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistry,
  type HostConnectionRegistrySource,
} from "./host-connection-registry";
import { HostBindingAuthorityRegistry } from "./host-binding-authority-registry";
import { HostRequestCoordinator } from "./host-request-coordinator";
import type { RpcSchedulingPolicy } from "./rpc-scheduling-policy";

/**
 * The selection authority chooses the serving peer. This directory resolves
 * host IDs, including pinned destinations.
 */
export interface IHostDirectoryService {
  list(): Promise<readonly HostDirectoryEntry[]>;
  findById(hostId: string): HostDirectoryEntry | null;
  /** See `HostClientOptions.registrationOf`. Absent where none is kept. */
  registrationOf?(
    row: HostDirectoryEntry,
  ): RemoteRegistration | null | undefined;
  /** Names the access open work on a computer belongs to. Absent where none is kept. */
  accessOf?(hostId: string): number | null;
  /** Whether a later registration or key than `row`'s is known already. */
  hasMovedOn?(row: HostDirectoryEntry): boolean;
  refresh(): Promise<readonly HostDirectoryEntry[]>;
  /**
   * Refresh on behalf of an explicitly named {@link AuthEra}. The
   * context-change path uses this rather than `refresh()`: an era assembled
   * from ambient accessors inside an emission is a mix of state that has
   * already moved and state that has not, and the implementation needs the
   * SAME era for its memo key, its commit stamp, its destructive fence and
   * the credential its fetch runs under.
   */
  refreshForEra(era: AuthEra): Promise<readonly HostDirectoryEntry[]>;
  /** Drop any in-flight refresh — used when the credential rotates. */
  invalidateInFlightRefresh(): void;
}

export interface HostRuntimeOptions<Registry extends VersionedRpcRegistry> {
  readonly runnerHost: IRunnerHost;
  /**
   * `delayed`: authn could not be reached, for the host's own token or for the
   * sign-in it is renewed with; the host keeps its held token until a later
   * renewal.
   */
  readonly onHostTokenRenewal: (hostId: string, delayed: boolean) => void;
  readonly registry: Registry;
  readonly messenger: IHostMessenger<Registry>;
  /**
   * `null` only when `messenger` already sends once per call. Required so a shell
   * cannot silently retry a call promised to go out once.
   */
  readonly singleAttemptMessenger: IHostMessenger<Registry> | null;
  /**
   * Apply the current context on start and rebind on identity changes.
   * Same-user rotation updates the lease in place, preserving the host
   * cache. Refresh the directory on session verification too because a
   * context change can be silent or precede the committed verdict.
   */
  readonly requestContextProvider: RequestContextProvider;
  readonly directory: IHostDirectoryService;
  readonly invalidator: IHostQueryInvalidator;
  readonly schedulingPolicy: RpcSchedulingPolicy<Registry>;
  /**
   * Require an explicit registry or null for standalone shells. Missing
   * row-change signals would silently leave pinned consumers stale.
   */
  readonly connectionRegistry: HostConnectionRegistrySource | null;
  /**
   * Provider-owned binding registry. `null` keeps the standalone-runtime
   * convenience path for tests and non-React shells.
   */
  readonly authorityRegistry?: HostBindingAuthorityRegistry | null;
  /** Provider-owned in GUI; standalone runtimes may create one. */
  readonly requestCoordinator: HostRequestCoordinator<Registry> | null;
  /**
   * The effective computer at dispatch for `selected-host` input-device
   * methods, independent of the caller's target.
   */
  readonly selectedHostId: () => string | null;
  /**
   * The app's serving peer and what it negotiated, read at dispatch: decides
   * where an account-wide call goes (`host-rpc-routing.ts`).
   */
  readonly servingDecision: () => HostServingDecision;
}

/** Why one person's access check of one host is delayed, if it is. */
interface HostRenewalRecord {
  /** The latest host-token renewal's place in the order of renewals. */
  readonly place: number;
  /** The last host-token renewal that answered was delayed. */
  readonly tokenDelay: boolean;
  /** A sign-in renewal failed, and none has succeeded since. */
  readonly signInDelay: boolean;
}

const NO_RENEWAL: HostRenewalRecord = {
  place: 0,
  tokenDelay: false,
  signInDelay: false,
};

function keyOf(userId: string, hostId: string): string {
  return `${userId}\u0000${hostId}`;
}

/**
 * Each shell supplies its messenger so the runtime needs no global fetch
 * and tests can use an in-memory transport. Keep the client and query cache
 * in sync with identity changes from start until disposal.
 */
export class HostRuntime<Registry extends VersionedRpcRegistry> {
  readonly hostClient: HostClient<Registry>;
  readonly requestContextProvider: RequestContextProvider;
  readonly directory: IHostDirectoryService;

  private readonly runnerHost: IRunnerHost;
  private readonly connectionRegistry: HostConnectionRegistrySource | null;
  readonly authorityRegistry: HostBindingAuthorityRegistry;
  readonly requestCoordinator: HostRequestCoordinator<Registry>;
  private readonly ownsAuthorityRegistry: boolean;
  private readonly ownsRequestCoordinator: boolean;
  private started = false;
  private disposed = false;
  private readonly disposables: Disposable[] = [];
  private contextUnsubscribe: (() => void) | null = null;
  private bearerRotationUnsubscribe: (() => void) | null = null;
  private bearerRenewalDelayedUnsubscribe: (() => void) | null = null;
  private cloudVerdictUnsubscribe: (() => void) | null = null;
  private sessionVerifiedUnsubscribe: (() => void) | null = null;
  private localHostId: string | null = null;
  private readonly onHostTokenRenewal: (
    hostId: string,
    delayed: boolean,
  ) => void;

  constructor(options: HostRuntimeOptions<Registry>) {
    this.runnerHost = options.runnerHost;
    this.onHostTokenRenewal = options.onHostTokenRenewal;
    this.requestContextProvider = options.requestContextProvider;
    this.directory = options.directory;
    this.connectionRegistry = options.connectionRegistry;
    this.ownsAuthorityRegistry =
      options.authorityRegistry === null ||
      options.authorityRegistry === undefined;
    this.authorityRegistry =
      options.authorityRegistry ?? new HostBindingAuthorityRegistry();
    this.ownsRequestCoordinator = options.requestCoordinator === null;
    this.requestCoordinator =
      options.requestCoordinator ??
      new HostRequestCoordinator({
        registry: options.registry,
        schedulingPolicy: options.schedulingPolicy,
      });
    this.hostClient = new HostClient<Registry>({
      registry: options.registry,
      messenger: options.messenger,
      singleAttemptMessenger:
        options.singleAttemptMessenger ?? options.messenger,
      invalidator: options.invalidator,
      authorityRegistry: this.authorityRegistry,
      schedulingPolicy: options.schedulingPolicy,
      requestCoordinator: this.requestCoordinator,
      findHostById: (hostId) => options.directory.findById(hostId),
      registrationOf: (row) => options.directory.registrationOf?.(row),
      routing: {
        // The directory synthesizes the pool's entry from the build's own
        // configuration, so this is the build's answer, frozen for the
        // process life.
        plan: settleProcessHostRpcTierPlan(
          options.directory.findById(POOL_HOST_ID),
        ),
        selectedHostId: options.selectedHostId,
        serving: options.servingDecision,
      },
    });
  }

  /**
   * Wires context / directory / local-host signals into `hostClient`.
   *
   * Safe to call multiple times: subsequent calls are no-ops. Callers that
   * need to rewire must `dispose()` and build a fresh runtime.
   */
  start(): void {
    if (this.disposed) {
      throw new Error("HostRuntime cannot be started after dispose().");
    }
    if (this.started) {
      return;
    }
    this.started = true;

    // Install first so pinned consumers subscribing during the opening
    // commit read live directory rows instead of an empty registry.
    if (this.connectionRegistry !== null) {
      installHostConnectionRegistrySource(this.connectionRegistry);
    }

    this.hostClient.setRequestContext(this.requestContextProvider.current());

    this.contextUnsubscribe = this.requestContextProvider.onChange(
      (ctx, era) => {
        this.latestRenewal.clear();
        this.hostClient.setRequestContext(ctx);
        // Pass the incoming era unchanged. During a switch, ambient reads
        // can mix accounts. On sign-out, the incoming null identity lets
        // the directory commit the clear.
        void this.directory.refreshForEra(era);
      },
    );

    // Forward changed bearers to open streams without reconnecting.
    // Keep verdicts separate. Promotion can leave the bearer unchanged,
    // ordinary refresh can leave the verdict unchanged, and demotion can
    // change both.
    this.cloudVerdictUnsubscribe =
      this.requestContextProvider.onCloudVerdictChanged(() => {
        this.hostClient.notifyCloudVerdictChanged();
      });

    this.bearerRotationUnsubscribe =
      this.requestContextProvider.onBearerRotated((bearerChanged) => {
        // A rotation is invisible to a user-id fence — same account, new
        // credential — so the in-flight refresh is dropped here rather than
        // joined. The pending request carries the OLD bearer, and if it comes
        // back 401 its `signed-out` outcome would clear a directory the new
        // credential had just legitimately filled.
        this.directory.invalidateInFlightRefresh();
        if (bearerChanged) this.hostClient.notifyBearerRotated();
        this.renewHostTokens();
      });

    // Host tokens are renewed only on a rotation, so a sign-in renewal that
    // cannot reach authn delays them as well.
    this.bearerRenewalDelayedUnsubscribe =
      this.requestContextProvider.onBearerRenewalDelayed(() => {
        const userId = this.requestContextProvider.current()?.identity.userId;
        if (userId === undefined) return;
        for (const hostId of this.hostsInUse(userId)) {
          this.latestRenewal.set(keyOf(userId, hostId), {
            ...this.renewalOf(userId, hostId),
            signInDelay: true,
          });
          this.onHostTokenRenewal(hostId, true);
        }
      });

    // Refresh after the verified verdict commits. Same-user promotion
    // can skip onChange and sign-in can fire it before cloud access is
    // allowed. Invalidate first or coalescing on the same era can reuse
    // the empty pre-verification response.
    this.sessionVerifiedUnsubscribe =
      this.requestContextProvider.onSessionVerified((era) => {
        this.directory.invalidateInFlightRefresh();
        void this.directory.refreshForEra(era);
      });

    this.disposables.push(
      this.runnerHost.onLocalHostChange((snapshot) => {
        this.localHostId = snapshot?.hostId ?? null;
        void this.directory.refresh();
      }),
    );
    // A mint, adoption or state write for a person that began before their era
    // advanced is dropped here, whichever process answers it.
    const provider = this.requestContextProvider;
    const stopForgetting = forgetHostTokensOnSignOut(
      {
        current: () =>
          Promise.resolve(provider.current()?.identity.userId ?? null),
        onChange: (listener) =>
          provider.onChange((ctx) => {
            listener(ctx?.identity.userId ?? null);
          }),
      },
      this.runnerHost.hostTokens,
    );
    this.disposables.push({ dispose: stopForgetting });
    // After the local-host listener above, so a move is read once recorded.
    const stopRenewals = startHostTokenRenewals({
      tokens: this.runnerHost.hostTokens,
      userId: () => provider.current()?.identity.userId ?? null,
      localHostId: () => this.localHostId,
      onAuthChanged: (listener) => provider.onChange(listener),
      onLocalHostChanged: (listener) => {
        const subscription = this.runnerHost.onLocalHostChange(listener);
        return () => {
          subscription.dispose();
        };
      },
      onSystemResumed: (listener) => {
        const subscription = this.runnerHost.onSystemResumed(listener);
        return () => {
          subscription.dispose();
        };
      },
    });
    this.disposables.push({ dispose: stopRenewals });
  }

  // Each renewal's place in this process's order, and the latest started for
  // each person and host id: a renewal publishes a host's verdict only if no
  // later one for that host has started, so a late older answer never
  // replaces a newer renewal's verdict. A renewal is for a person and host id,
  // not for a host process, so no process is compared.
  private renewalsStarted = 0;
  private readonly latestRenewal = new Map<string, HostRenewalRecord>();

  private renewalOf(userId: string, hostId: string): HostRenewalRecord {
    return this.latestRenewal.get(keyOf(userId, hostId)) ?? NO_RENEWAL;
  }

  // Only this computer's host and hosts with a live connection; any other host's
  // token is minted when it is next opened.
  private hostsInUse(userId: string): readonly string[] {
    const hostIds = new Set(
      liveRemoteSessionHostIds(userId, "host-token-renewal"),
    );
    if (this.localHostId !== null) hostIds.add(this.localHostId);
    return Array.from(hostIds);
  }

  /**
   * Ends the delay the sign-in's failed renewals caused, also for a host no
   * longer in use. It does not wait for the host's renewal, which may not
   * answer until the next sign-in: another window renewed it first. A host
   * whose own renewal was delayed stays so until that succeeds.
   */
  private endSignInDelay(userId: string): void {
    const prefix = keyOf(userId, "");
    for (const [key, record] of Array.from(this.latestRenewal)) {
      if (!record.signInDelay || !key.startsWith(prefix)) continue;
      this.latestRenewal.set(key, { ...record, signInDelay: false });
      this.onHostTokenRenewal(key.slice(prefix.length), record.tokenDelay);
    }
  }

  private renewHostTokens(): void {
    const userId = this.requestContextProvider.current()?.identity.userId;
    if (userId === undefined) return;
    this.endSignInDelay(userId);
    const hostIds = this.hostsInUse(userId);
    if (hostIds.length === 0) return;
    const tokens = this.runnerHost.hostTokens;
    const era = tokens.era(userId);
    this.renewalsStarted += 1;
    const started = this.renewalsStarted;
    for (const hostId of hostIds)
      this.latestRenewal.set(keyOf(userId, hostId), {
        ...this.renewalOf(userId, hostId),
        place: started,
      });
    void tokens.renew(userId, hostIds).then(
      (renewal) => {
        // A renewal answered after this person left raises nothing for the
        // next one.
        if (renewal.kind !== "renewed" || tokens.era(userId) !== era) return;
        for (const hostId of hostIds) {
          const record = this.renewalOf(userId, hostId);
          if (record.place !== started) continue;
          const tokenDelay = renewal.delayed.includes(hostId);
          this.latestRenewal.set(keyOf(userId, hostId), {
            ...record,
            tokenDelay,
          });
          // The sign-in's own delay stays until the sign-in is renewed. It is
          // reported again: a state that blocked then may be gone.
          this.onHostTokenRenewal(hostId, tokenDelay || record.signInDelay);
        }
      },
      () => undefined,
    );
  }

  /** Releases every subscription `start()` installed. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    if (this.connectionRegistry !== null) {
      resetHostConnectionRegistry();
    }

    if (this.contextUnsubscribe !== null) {
      this.contextUnsubscribe();
      this.contextUnsubscribe = null;
    }
    if (this.bearerRotationUnsubscribe !== null) {
      this.bearerRotationUnsubscribe();
      this.bearerRotationUnsubscribe = null;
    }
    if (this.bearerRenewalDelayedUnsubscribe !== null) {
      this.bearerRenewalDelayedUnsubscribe();
      this.bearerRenewalDelayedUnsubscribe = null;
    }
    if (this.cloudVerdictUnsubscribe !== null) {
      this.cloudVerdictUnsubscribe();
      this.cloudVerdictUnsubscribe = null;
    }
    if (this.sessionVerifiedUnsubscribe !== null) {
      this.sessionVerifiedUnsubscribe();
      this.sessionVerifiedUnsubscribe = null;
    }
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    if (this.ownsAuthorityRegistry) {
      this.authorityRegistry.dispose();
    }
    if (this.ownsRequestCoordinator) {
      this.requestCoordinator.dispose();
    }
  }
}
