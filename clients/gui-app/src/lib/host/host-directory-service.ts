import { observeHostRegistrations } from "@traycer-clients/shared/host-client/host-registration";
import type {
  DirectoryResult,
  HostLookup,
} from "@traycer-clients/shared/host-client/ordered-directory";
import type { ListRead } from "@traycer/protocol/common/list-read";
import { listActivity } from "@/lib/list-reads";
import { useHostCredentialStatusStore } from "@/stores/host/host-credential-status-store";
import { clearHostDoorStateOfKind } from "@/stores/host/host-door-state-store";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import {
  isHostReachable,
  poolHostDirectoryEntry,
  POOL_HOST_ID,
  type HostDirectoryEntry,
  type LocalHostDirectoryEntry,
  type PoolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { hostDirectoryEntryEquals } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  acceptHostPqKeyForDial,
  applyHostKeyPinsGuarded,
  directoryRegistrationStore,
  observeHostPqKeySignals,
  sameHostStaticKey,
  type HostPqKeySignal,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { connectionIdentity } from "@/lib/host/transport-key";
import type { RemoteRegistration } from "@traycer-clients/shared/host-transport/remote/remote-registration";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import {
  fetchRemoteHosts,
  hostRegistryUrl,
  hostListItemToDirectoryEntry,
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
  type RemoteHostFetchOutcome,
  type DirectoryRead,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { isSandboxFrozenInEffect } from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  IRunnerHost,
  LocalHostSnapshot,
} from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { rememberHosts } from "@/lib/host/remembered-hosts";
import type {
  HostListItem,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import { appLogger, describeLogError } from "@/lib/logger";
import { lastLocalHostIdKey } from "@/lib/persist";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { onWakeReconnect } from "@/lib/host/wake-reconnect";
import {
  beginListingRead,
  type ListingRead,
  installRemoteDialMarks,
} from "@/lib/perf/remote-connect-marks";

/**
 * Keep the background GET /api/v3/hosts interval in step with desktop's
 * `REGISTERED_HOSTS_POLL_MS`. Settings shares the tick. A clean relay
 * detach is pushed within seconds and a dirty one expires with the lease,
 * so faster polling adds load without shortening the lease. Picker opens,
 * auth changes and deregistrations can trigger a registry refresh. Local
 * snapshots update the directory directly.
 */
const HOST_DIRECTORY_REFRESH_POLL_MS = 60_000;
/**
 * The waits before a FAILED read is asked again, the last one repeating until
 * a read commits. The poll above is a cadence for news about a list this app
 * holds; a list it could not read keeps the person waiting.
 */
const FAILED_READ_RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];
const LAST_LOCAL_HOST_ID_STORAGE_KEY = lastLocalHostIdKey();

interface ListingObservation {
  readonly startedAt: number;
  readonly timing: ListingRead;
}

interface DiscoverySnapshot {
  readonly listedIds: ReadonlySet<string>;
  readonly covered: boolean;
  readonly observed: boolean;
  readonly concluded: boolean;
  readonly identity: string | null;
  readonly failed: boolean;
}

/** What one listing commit asks of the fleet; see `fleetStepFor`. */
type FleetStep = "none" | "request" | "hold-conclusion" | "held";

type DirectoryView = Extract<DirectoryResult, { kind: "complete" | "partial" }>;

// Withheld rows have no route, credentials or liveness verdict to reuse.
function displayOnly(
  hostId: string,
  decision: HostLookup,
  access: number | null,
): HostDirectoryEntry | null {
  if (decision.kind !== "withheld" || !decision.display) return null;
  const { displayName, owner, observedAt } = decision.display;
  return {
    hostId,
    label: displayName ?? hostId,
    owner,
    observedAt,
    ...(access !== null && { access }),
    withheld: true,
    kind: "remote",
    websocketUrl: null,
    version: null,
    transportDialability: "not-dialable",
  };
}

function projectListing(
  view: DirectoryView,
  relay: string,
  accessOf: (hostId: string, decision: HostLookup) => number | null,
): HostDirectoryEntry[] {
  const entries: HostDirectoryEntry[] = [];
  for (const id of view.ids) {
    const decision = view.lookup(id);
    const access = accessOf(id, decision);
    if (decision.kind === "present") {
      entries.push({
        ...hostListItemToDirectoryEntry(decision.row, relay),
        observedAt: decision.observedAt,
        ...(access !== null && { access }),
      });
    } else {
      const display = displayOnly(id, decision, access);
      if (display) entries.push(display);
    }
  }
  return entries;
}

interface NativeSubscription extends Disposable {
  readonly probe:
    | ((
        era: AuthEra,
        accept: (view: DirectoryView) => boolean,
      ) => Promise<boolean>)
    | null;
  readonly ready: Promise<void>;
  pendingRead(era: AuthEra): number | undefined;
}

type DirectoryAnswer = RemoteHostFetchOutcome & {
  readonly onCommit?: () => void;
};

function hasListing(outcome: RemoteHostFetchOutcome) {
  return outcome.kind === "hosts" || outcome.kind === "hosts-in-fleet";
}

export type DirectoryFetcher = (
  era: AuthEra,
  read: DirectoryRead | void,
  independent: true | void,
) => Promise<DirectoryAnswer>;

export interface HostDirectoryServiceOptions {
  readonly startNative?:
    | ((directory: HostDirectoryService) => NativeSubscription)
    | null;
  readonly runnerHost: IRunnerHost;
  /** `null` uses the shared empty listing stub. Tests can inject rows. */
  readonly remoteFetcher: DirectoryFetcher | null;
  readonly idleHostsReadVersion?: () => number | null;
  /**
   * Share the registry timer with Settings. An omitted callback silently
   * stops its liveness updates, so require explicit `null` from shells and
   * tests without a query cache.
   */
  readonly onRegistryPollTick:
    | ((reason: "timer" | "ring" | "focus") => void)
    | null;
  /**
   * Read the current user ID on demand. The bearer must stay in `AuthService`.
   * Only single-account tests may disable identity scoping with `null`.
   * The composition root supplies request context outside React.
   */
  readonly authContextId: (() => string | null) | null;
  /**
   * Monotonic counter that advances on every credential change, INCLUDING a
   * same-user rotation. `null` disables the credential fence — tests only.
   * An identity counter type-checks but misses stale 401s from same-user
   * rotations. A sign-out clear must still match the issuing credential.
   */
  readonly credentialGeneration: (() => number) | null;
  /**
   * The composition root supplies the durable local host ID because this
   * service cannot use hooks. `null` uses the runner-host bridge.
   */
  readonly localHostIdSeeder: (() => Promise<string | null>) | null;
}

export type HostDirectoryListener = (
  entries: readonly HostDirectoryEntry[],
  localEntry: HostDirectoryEntry | null,
) => void;

/**
 * The selection authority chooses the serving peer from fleet and lease
 * evidence. This directory resolves a host ID to its current entry, including
 * pinned destinations that differ from the serving peer.
 *
 * A failed fetch retains the same account's rows to keep its selection bound.
 *
 * Subscribing to `onLocalHostChange` fires synchronously with the current
 * snapshot, so `start()` does not need a separate seeding fetch.
 */
export class HostDirectoryService implements IHostDirectoryService {
  private readonly runnerHost: IRunnerHost;
  /**
   * Resolve the configured server pool by ID only. Excluding it from the
   * snapshot keeps it out of pickers, sweeps, counts and default selection.
   */
  private readonly poolEntry: PoolHostDirectoryEntry | null;
  private readonly remoteFetcher: DirectoryFetcher;
  private readonly idleHostsReadVersion: () => number | null;
  private readonly onRegistryPollTick:
    | ((reason: "timer" | "ring" | "focus") => void)
    | null;
  private readonly authContextId: () => string | null;
  private readonly credentialGeneration: () => number;
  private readonly localHostIdSeeder: () => Promise<string | null>;
  private localEntry: LocalHostDirectoryEntry | null = null;
  /**
   * During a restart only the registry may list this machine. Its presence
   * lease can still look live. Never dial our own host through the relay,
   * which would disable local provisioning and Retry. Project the twin as a
   * non-dialable local row so selection can still resolve and bind the ID.
   *
   * Start with the persisted ID, then prefer the shell's durable ID and
   * live snapshots. Keep the ID across outages to avoid dialing a registry
   * twin through the relay.
   *
   * Shells without a local host (including mobile and desktop `none` mode)
   * must ignore remembered IDs. An old row may now belong to a host moved
   * elsewhere and must remain reachable as a remote.
   */
  private lastKnownLocalHostId: string | null;
  /** `IRunnerHost.hasLocalHost`, fixed for the life of the shell. */
  private readonly hasLocalHost: boolean;
  private remoteEntries: readonly HostDirectoryEntry[] = [];
  private readonly startNative: HostDirectoryServiceOptions["startNative"];
  private native: NativeSubscription | null = null;
  private nativeTiming: {
    read: number;
    era: AuthEra;
    timing: ListingRead;
  } | null = null;
  private publishedNative: {
    readonly era: AuthEra;
    readonly read: number;
  } | null = null;
  private view: DirectoryView | null = null;
  private listedIds: ReadonlySet<string> = new Set();
  private viewNotice: number | undefined;
  /** The computers the last listing showed dialable, for its timing mark. */
  private listedDialable = new Set<string>();
  private stopPqSignals: (() => void) | null = null;
  private snapshotCache: {
    readonly local: LocalHostDirectoryEntry | null;
    readonly remote: readonly HostDirectoryEntry[];
    readonly lastKnownLocalHostId: string | null;
    readonly entries: readonly HostDirectoryEntry[];
    readonly byId: ReadonlyMap<string, HostDirectoryEntry>;
  } | null = null;
  /**
   * The snapshot most recently fanned out through `emit()`, kept so the poll
   * path (`emitIfSnapshotChanged`) can suppress no-change re-emits. `null`
   * only before the first emit.
   */
  private lastEmittedSnapshot: readonly HostDirectoryEntry[] | null = null;
  private lastEmittedDiscovery: DiscoverySnapshot | null = null;
  /**
   * An empty directory means zero hosts only after an actual listing.
   * `signed-out` clears both rows and this flag. A missing bearer while auth
   * settles says nothing about registry contents.
   */
  private hasObservedRemoteListing = false;
  /**
   * Failure concludes an attempt even without a listing so callers can
   * show an outage. Sign-out clears both flags. On relay-only shells,
   * discovery can also wait for the fleet refresh.
   */
  private hasConcludedRemoteAttempt = false;
  /**
   * Read with the attempt flag in {@link hasConcludedDiscovery}.
   * The service outlives account changes. The previous account's conclusion
   * must stop counting as soon as the authority clears its fleet.
   *
   * Scoped to this flag only. {@link hasObservedRemoteListing} keeps its own
   * identity lifecycle because `getCardinality()` reads it.
   */
  private concludedUnderIdentity: string | null = null;
  /**
   * Whether the conclusion above was a FAILURE: the registry read failed, or
   * the fleet the listing should have reached the selection authority with
   * could not be read. Meaningful only while {@link hasConcludedDiscovery}
   * holds; read through {@link hasFailedDiscovery}. Cleared once a fleet
   * refresh publishes for the same identity.
   */
  private concludedAsFailure = false;
  /**
   * Set when a fleet refresh came back `unavailable`, naming the identity it
   * was requested under; null when no fleet is known to be stale. While it
   * names the current identity, every listing commit re-requests the fleet
   * even when membership did not move - at most one request per commit, with
   * no timer of its own: the 60 s poll and Retry are what bound it. Cleared on
   * `published`; `superseded` neither sets nor clears it. Read through the
   * identity, like the conclusion, so another identity never sees it: a
   * return to this one concludes afresh with a fleet refresh of its own.
   */
  private staleFleet: { readonly identity: string | null } | null = null;
  private readonly listeners = new Set<HostDirectoryListener>();
  /**
   * Keep manual refresh state separate so snapshot subscribers avoid two
   * renders per poll when no entry changes.
   */
  private readonly refreshStateListeners = new Set<
    (refreshing: boolean) => void
  >();
  private localSubscription: Disposable | null = null;
  private started = false;
  private stopVisiblePoll: (() => void) | null = null;
  private stopNetworkReturn: (() => void) | null = null;
  private failedReadRetry: number | null = null;
  /** Failed reads since the last commit; picks the next retry's wait. */
  private failedReads = 0;
  /** The rows are {@link seedRememberedRows}'s, not a listing's. */
  private rowsAreRemembered = false;
  private stopPushVisibility: (() => void) | null = null;
  /** Shell pushes replace this window's regular registry poll timer. */
  private registrySubscription: Disposable | null = null;
  /**
   * Coalesce overlapping poll and picker reads only within one credential
   * era. See `refreshForEra`.
   */
  private refreshInFlight: {
    readonly era: AuthEra;
    readonly request: Promise<readonly HostDirectoryEntry[]>;
  } | null = null;
  /**
   * Credential generations increase monotonically. A read from before a
   * same-user rotation can still describe the right hosts, but must never
   * overwrite a newer generation's commit.
   */
  private lastCommitCredentialGeneration: number | null = null;
  /**
   * Advances when a fleet refresh is REQUESTED, and when a commit withdraws
   * the listing (`signed-out`). An outcome applies only while this still
   * names its own request; see {@link requestFleet}. It deliberately does not
   * advance on a commit that requests nothing - an unchanged listing landing
   * while a read is in flight - because that read is still the newest word on
   * the fleet, and dropping it would leave nothing to report its outcome.
   */
  private fleetRequestSequence = 0;
  /**
   * Retain rows on failure only for their owning account. Otherwise a failed
   * first read after a switch leaves the previous account's machines visible
   * and selectable.
   */
  private lastCommitIdentity: string | null = null;
  /**
   * Resume while riding the shell's registry push: no poll clock to rearm, so
   * a show acts only on a push skipped while hidden, applying it once. The
   * hide was a mark ({@link noteVisibility}), and so was each skipped push.
   */
  private readonly handleVisibilityChangeWhileRidingPushes = (): void => {
    this.noteVisibility();
    if (!isDocumentVisible()) return;
    if (
      this.pushSkippedThrough === null ||
      this.catchUpAppliedThrough === this.pushSkippedThrough
    ) {
      return;
    }
    this.catchUpAppliedThrough = this.pushSkippedThrough;
    this.refreshRegistry("focus");
  };
  /** The latest mark that was a skipped push: what a show catches up on. */
  private pushSkippedThrough: number | null = null;
  /** The skipped push a show has already applied its one catch-up push for. */
  private catchUpAppliedThrough: number | null = null;
  /**
   * Poll mode's poll stops while the window is hidden, and nothing tells the
   * window what changed meanwhile: a hidden span is a mark at both of its
   * edges ({@link noteVisibility}). No elapsed time decides it.
   */
  private readonly handleVisibilityChangeWhilePolling = (): void => {
    this.noteVisibility();
  };
  private stopPollVisibility: (() => void) | null = null;
  /** Whether the directory last observed the document hidden. */
  private observedHidden = false;
  /**
   * Each mark, owned read and confirmation begun while hidden takes the
   * next number for {@link catchUpAfterHidden}.
   */
  private order = 0;
  /** Probes count as listing starts for destroy answers, but cannot satisfy
   * a follow-up owed by a joined read. Keep them off the shared clock. */
  #listingStart = 0;
  /**
   * Each destroy answer records the latest listing start. Only a listing
   * started later can retire that answer when it commits.
   */
  private readonly answeredSandboxNotes = new Map<
    string,
    {
      readonly state: HostSandboxState;
      readonly identity: string | null;
      readonly order: number;
    }
  >();
  /**
   * The latest mark. Each observed visibility transition to hidden is a mark;
   * in poll mode each observed transition back to shown is one too. Each push
   * skipped while hidden marks itself, and so does every era change (a
   * rotation or an identity change).
   */
  private latestMark = 0;
  /** The era the latest era mark was taken for; see {@link noteEra}. */
  private markedEra: AuthEra;
  /**
   * The latest start among reads that settled, committed or failed, while
   * still the current read of the current era. A read a rotation abandoned or
   * an identity change superseded never counts.
   */
  private settledOwnedStart = 0;
  /** Woken by every read that settles and by every retirement of one. */
  private readEventWaiters: Array<() => void> = [];

  constructor(options: HostDirectoryServiceOptions) {
    // Installed with the directory: no computer is dialled before it is listed.
    installRemoteDialMarks();
    this.runnerHost = options.runnerHost;
    this.startNative = options.startNative;
    this.poolEntry = poolHostDirectoryEntry(options.runnerHost.poolBaseUrl);
    this.hasLocalHost = options.runnerHost.hasLocalHost;
    this.lastKnownLocalHostId = this.hasLocalHost
      ? loadPersistedLocalHostId()
      : null;
    this.onRegistryPollTick = options.onRegistryPollTick;
    this.idleHostsReadVersion = options.idleHostsReadVersion ?? (() => 0);
    this.remoteFetcher =
      options.remoteFetcher === null ? fetchRemoteHosts : options.remoteFetcher;
    this.localHostIdSeeder =
      options.localHostIdSeeder === null
        ? () => options.runnerHost.getLastKnownLocalHostId()
        : options.localHostIdSeeder;
    this.authContextId =
      options.authContextId === null ? () => null : options.authContextId;
    this.credentialGeneration =
      options.credentialGeneration === null
        ? () => 0
        : options.credentialGeneration;
    this.markedEra = {
      identity: this.authContextId(),
      credentialGeneration: this.credentialGeneration(),
    };
  }

  /**
   * Prefer {@link startSeeded} for first paint. Waiting for the registry can
   * delay startup. `refresh()` joins the initial request if it is
   * still running in the same era.
   *
   * Safe to call multiple times - subsequent calls are no-ops.
   */
  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    await this.startSeeded();
    // `startSeeded` gives up on a service disposed mid-seed; do not turn that
    // into a fetch nobody is waiting for.
    if (!this.isStarted()) {
      return;
    }
    await this.refresh();
  }

  /**
   * Start once without blocking first paint on the registry read.
   * `onLocalHostChange` synchronously replays the cached local snapshot, so
   * launch can bind a local host before the remote listing arrives.
   *
   * As with a failed first fetch, an empty directory has unknown cardinality
   * until a listing arrives. `performRefresh` emits when that flag changes
   * even if the first listing leaves the snapshot empty.
   */
  async startSeeded(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    const stopPq = observeHostPqKeySignals((signal) => {
      if (!this.view) this.applyPqSignalToCachedRows(signal);
    });
    const stopRecords = observeHostRegistrations((store, registry) => {
      if (
        this.view &&
        store === directoryRegistrationStore() &&
        registry === hostRegistryUrl(this.runnerHost.authnBaseUrl)
      )
        this.queueViewCheck();
    });
    this.stopPqSignals = () => {
      stopRecords();
      stopPq();
    };
    this.hasObservedRemoteListing = false;
    this.hasConcludedRemoteAttempt = false;
    this.concludedUnderIdentity = null;
    this.concludedAsFailure = false;
    this.native = this.startNative?.(this) ?? null;
    // Seed before the first refresh. During a reinstall there may be no
    // persisted ID or live snapshot. The shell can still identify the twin
    // from enrollment or, for legacy installs, PID metadata.
    if (this.hasLocalHost) {
      await this.seedLocalHostIdFromShell();
    }
    // Unmount or runner replacement can dispose the service while seeding.
    // Recheck before subscribing or the listener can outlive the service.
    // The later check comes too late to prevent that leak.
    if (!this.isStarted()) {
      return;
    }
    // Each local host's process instance, as its pid. The same id under
    // another pid is a restarted host, which may answer differently. Nothing
    // the earlier process answered applies to it, including answers still in
    // flight on its sockets. An absent host is not an instance. The snapshot
    // carries no start time, so a pid that the same host id reuses goes unseen.
    this.localSubscription = this.runnerHost.onLocalHostChange((snapshot) => {
      const local = this.localEntry;
      if (
        local !== null &&
        (local.hostId !== snapshot?.hostId ||
          local.websocketUrl !== snapshot.websocketUrl)
      )
        useHostCredentialStatusStore.getState().clear(local.hostId, null);
      if (snapshot !== null) {
        this.localAvailability = snapshot.availability;
        const previous = processReleasedHosts.currentInstance(snapshot.hostId);
        processReleasedHosts.observeInstance(
          snapshot.hostId,
          String(snapshot.pid),
        );
        if (!processReleasedHosts.isCurrent(previous)) {
          clearHostDoorStateOfKind(snapshot.hostId, "local-record-stalled");
          useHostCredentialStatusStore.getState().clear(snapshot.hostId, null);
        }
      } else {
        this.localAvailability = "missing";
      }
      // A shell with no local host has no local ENTRY either, whatever a
      // snapshot says: the directory answers for this launch's capability.
      this.recordLocalEntry(snapshot);
      if (
        this.hasLocalHost &&
        snapshot !== null &&
        snapshot.hostId !== this.lastKnownLocalHostId
      ) {
        this.adoptLocalHostId(snapshot.hostId);
      }
      appLogger.info("[host-directory] local host snapshot changed", {
        hostId: snapshot?.hostId ?? null,
        hasWebsocketUrl: snapshot !== null,
        status: snapshot === null ? "missing" : "available",
        version: snapshot?.version ?? null,
      });
      this.emit();
    });
    // Awaiting a rejection here would send startup through the provider's
    // failure path and dispose auth and the whole runtime. `fetchRemoteOutcome`
    // already handles fetcher rejections. Catch unexpected failures too,
    // since the seeded startup test cannot exercise that fallback.
    void this.refresh("registry-directory:cold-start")
      .then(() => {
        // Boot can report unknown cardinality while the listing is in flight.
        // Keep the settled counts at info level for field reports.
        appLogger.info("[host-directory] initial listing settled", {
          cardinality: this.getCardinality(),
          remoteCount: this.remoteEntries.length,
        });
      })
      .catch((error: unknown) => {
        appLogger.warn("[host-directory] initial refresh failed", {
          error: describeLogError(error),
        });
      });
    // Read through a method, not the bare field: a listener woken by the
    // synchronous local-host replay above can re-enter and `dispose()` this
    // service before we get here, but a direct `this.started` read is narrowed
    // by the compiler to the literal `true` assigned above and the guard is
    // flagged as dead code.
    if (!this.isStarted()) {
      return;
    }
    this.startRefreshPolling();
  }

  private isStarted(): boolean {
    return this.started;
  }

  /**
   * Rows from this account's last launch, shown until the registry answers.
   * They are not a listing: every "has the registry answered" flag stays as it
   * is, and the first listing replaces them whole.
   */
  seedRememberedRows(
    identity: string,
    entries: readonly HostDirectoryEntry[],
  ): void {
    if (
      !this.started ||
      this.hasObservedRemoteListing ||
      this.remoteEntries.length > 0 ||
      this.authContextId() !== identity
    ) {
      return;
    }
    const listings = this.runnerHost.nativeHostListings;
    this.remoteEntries = entries.map((entry) => {
      const access = this.accessUnder(
        entry.hostId,
        listings?.registrationOf?.(null, entry.hostId)?.admission,
      );
      return access === null ? entry : { ...entry, access };
    });
    this.rowsAreRemembered = true;
    this.lastCommitIdentity = identity;
    this.emitIfSnapshotChanged();
  }

  /**
   * Whether a computer's absence, or an "offline" beside its name, says
   * nothing yet: a shell with no local host whose registry has not answered.
   */
  awaitsFirstListing(): boolean {
    // A partial list can report individual computers even when the
    // directory cannot count the fleet.
    if (this.view) return this.lastCommitIdentity !== this.authContextId();
    return !this.hasLocalHost && !this.hasObservedRemoteListing;
  }

  /** A row can be missing from the UI while still listed or awaiting a
   * decision from another reader. Legacy shells keep their first-list rule. */
  hasSettledOmission(hostId: string): boolean {
    if (!this.view) {
      if (
        this.runnerHost.nativeHostListings?.directoryFor &&
        !this.hasObservedRemoteListing
      )
        return false;
      return !this.awaitsFirstListing();
    }
    const identity = this.authContextId();
    return (
      identity !== null &&
      this.lastCommitIdentity === identity &&
      this.view.lookup(hostId).kind === "absent"
    );
  }

  list(): Promise<readonly HostDirectoryEntry[]> {
    return Promise.resolve(this.snapshot());
  }

  /**
   * Read the ID from memory. Storage quota errors must never break selection,
   * so writes are best effort and a storage read can mislead the local boot
   * gate about whether to provision this host.
   */
  getLocalHostId(): string | null {
    return this.lastKnownLocalHostId;
  }

  /**
   * Use one credential era for coalescing, fetching and committing. A
   * bearer-keyed fetch cannot prevent the directory from joining a previous
   * account's pending poll. Guard the commit separately because an account
   * switch can also happen after a valid request starts.
   */
  refresh(
    trigger: ListRead | void | { readonly missing: () => boolean },
  ): Promise<readonly HostDirectoryEntry[]> {
    // An AMBIENT caller — the poll, a focus refetch, picker-open, a local-host
    // transition. Nothing is mid-transition, so reading both halves of the era
    // here reads one settled state. A caller reacting to a TRANSITION must not
    // come through here; see `refreshForEra`.
    const era = {
      identity: this.authContextId(),
      credentialGeneration: this.credentialGeneration(),
    };
    if (typeof trigger === "object")
      return this.refreshForArrival(era, trigger.missing);
    return this.refreshForEra(era, trigger ?? "registry-directory:user-action");
  }

  /** Charge the shared opportunity only to a read dispatched for this arrival.
   * The renderer, auth service and main may each have joined an older read. */
  private async refreshForArrival(
    era: AuthEra,
    missing: () => boolean,
  ): Promise<readonly HostDirectoryEntry[]> {
    const receipt = {
      stale: false,
      joined() {
        this.stale = true;
      },
    };
    const first = this.refreshForEra(era, receipt);
    const order = this.order;
    const result = await first;
    if (
      receipt.stale &&
      this.started &&
      this.isCurrentEra(era) &&
      this.order === order &&
      !this.refreshInFlight &&
      missing()
    ) {
      return this.refreshForEra(era, receipt);
    }
    return result;
  }

  /**
   * A registration may have appeared after a listing already in flight began.
   * Only that listing can owe a follow-up. The first caller to start it moves
   * the directory clock, satisfying all the other waiters on this read.
   */
  refreshAfterJoinedMiss(missing: () => boolean): void {
    const joined = this.refreshInFlight;
    if (!joined || !this.isCurrentEra(joined.era) || !missing()) return;
    const order = this.order;
    void joined.request.then(() => {
      if (
        this.started &&
        order === this.order &&
        this.isCurrentEra(joined.era) &&
        this.refreshInFlight === null &&
        missing()
      )
        void this.refresh("registry-directory:mismatch");
    });
  }

  /**
   * Auth change handlers must pass the era captured from committed state at
   * emission. Synchronous callbacks can see different objects on opposite
   * sides of the transition through the ambient accessors in `refresh()`.
   * Use that same era for joining, choosing credentials, committing rows and
   * authorizing a clear.
   */
  refreshForEra(
    era: AuthEra,
    trigger: DirectoryRead | void,
  ): Promise<readonly HostDirectoryEntry[]> {
    this.noteEra();
    // Remembered rows were never listed for anyone but their own account, so
    // they go before the next account's read, not when it answers.
    if (
      this.rowsAreRemembered &&
      era.identity === this.authContextId() &&
      this.dropForeignResidue(era)
    )
      this.emit();
    const inFlight = this.refreshInFlight;
    if (
      inFlight !== null &&
      inFlight.era.identity === era.identity &&
      inFlight.era.credentialGeneration === era.credentialGeneration
    ) {
      if (typeof trigger === "object") trigger.joined();
      listActivity.count(
        typeof trigger === "object"
          ? "registry-directory:ring"
          : (trigger ?? "registry-directory:mutation"),
        "join",
        1,
      );
      return inFlight.request;
    }
    this.order += 1;
    const startedAt = this.order;
    const request = this.performRefresh(
      era,
      trigger ?? "registry-directory:mutation",
    ).finally(() => {
      // A retired read (one a rotation abandoned, or an identity change
      // superseded) earns no settlement credit; the rows it read may already
      // be committed, by `performRefresh`'s own fences. Whether a credited
      // read satisfies a confirmation is decided by the clock alone.
      const owned =
        this.refreshInFlight?.request === request && this.isCurrentEra(era);
      // Only clear OUR slot: a request superseded by an identity change must
      // not clear the newer one when it finally settles.
      if (this.refreshInFlight?.request === request) {
        this.refreshInFlight = null;
      }
      if (owned && startedAt > this.settledOwnedStart)
        this.settledOwnedStart = startedAt;
      this.emitRefreshState();
      this.wakeReadEventWaiters();
    });
    this.refreshInFlight = { era, request };
    // After the assignment, so `isRefreshing()` already answers true for a
    // listener that reads it synchronously from this notification.
    this.emitRefreshState();
    return request;
  }

  /**
   * Drop any in-flight refresh so the next caller starts a fresh one.
   *
   * On rotation, spend one extra request to avoid inheriting the previous
   * bearer's 401. Emit immediately so manual Refresh unlocks without waiting
   * for the retired request to settle.
   */
  invalidateInFlightRefresh(): void {
    this.noteEra();
    this.refreshInFlight = null;
    this.emitRefreshState();
    this.wakeReadEventWaiters();
  }

  /**
   * Waits until a read has settled, as the current read of the current era,
   * that STARTED at or after the later of the latest mark and, when the
   * window is hidden as this is asked, this call's own start. So a hidden
   * window reads for every call, and calls that overlap share a read that
   * started after each began. It waits on that condition, never on one
   * read's promise: a retired read holds no waiter. When no read of the
   * current era is running it starts one; it never starts one beside a
   * running read. It stops starting reads once `stillWaiting` says no one
   * waits, or the directory stops, and stops waiting once `ended` resolves,
   * taking its own waiter with it. Resolves at once in a shown window with no
   * mark outstanding. Never rejects.
   */
  async catchUpAfterHidden(
    stillWaiting: () => boolean,
    ended: Promise<void>,
  ): Promise<void> {
    let ownStart = 0;
    if (!isDocumentVisible()) {
      this.order += 1;
      ownStart = this.order;
    }
    const satisfied = (): boolean => {
      this.noteEra();
      return this.settledOwnedStart >= Math.max(this.latestMark, ownStart);
    };
    while (!satisfied() && stillWaiting() && this.started) {
      let wake = (): void => undefined;
      const event = new Promise<void>((resolve) => {
        wake = resolve;
        this.readEventWaiters.push(resolve);
      });
      const running = this.refreshInFlight;
      if (running === null || !this.isCurrentEra(running.era))
        void this.refresh().then(
          () => undefined,
          () => undefined,
        );
      await Promise.race([event, ended]);
      const waiting = this.readEventWaiters.indexOf(wake);
      if (waiting !== -1) this.readEventWaiters.splice(waiting, 1);
    }
  }

  private wakeReadEventWaiters(): void {
    const waiters = this.readEventWaiters;
    this.readEventWaiters = [];
    for (const wake of waiters) wake();
  }

  private markMissedWhileHidden(): void {
    this.order += 1;
    this.latestMark = this.order;
  }

  /**
   * Mark era changes before starting, settling, retiring or checking reads.
   * No ordering of those events may let a pre-rotation or previous-account
   * read satisfy a later check.
   */
  private noteEra(): void {
    this.noteVisibility();
    const identity = this.authContextId();
    const credentialGeneration = this.credentialGeneration();
    if (
      identity === this.markedEra.identity &&
      credentialGeneration === this.markedEra.credentialGeneration
    ) {
      return;
    }
    this.markedEra = { identity, credentialGeneration };
    this.afterProbe = false;
    this.order += 1;
    this.latestMark = this.order;
  }

  /**
   * A hidden span is a mark, whoever observes it first: a visibility listener,
   * or a read's start, its settle, a retirement or a check sampling the
   * document ({@link noteEra} runs this first). Its start is a mark in both
   * modes. In poll mode its end is one too: the window learnt nothing of what
   * changed during the span, so a read that overlapped it satisfies no check
   * in the shown window after it. In push mode each skipped push marks itself.
   * A check while hidden is still met by a read started after the
   * confirmation began.
   */
  private noteVisibility(): void {
    const hidden = !isDocumentVisible();
    if (hidden === this.observedHidden) return;
    this.observedHidden = hidden;
    if (hidden || this.registrySubscription === null)
      this.markMissedWhileHidden();
  }

  private isCurrentEra(era: AuthEra): boolean {
    this.noteEra();
    return (
      era.identity === this.authContextId() &&
      era.credentialGeneration === this.credentialGeneration()
    );
  }

  /**
   * Manual Refresh stays pending for background polls too, since both
   * callers share the same in-flight request within an era.
   */
  isRefreshing(): boolean {
    return this.refreshInFlight !== null;
  }

  private probing = false;
  private afterProbe = false;

  hasCurrentListing(userId: string): boolean {
    return (
      this.started &&
      this.hasObservedRemoteListing &&
      !this.rowsAreRemembered &&
      this.lastCommitIdentity === userId &&
      this.authContextId() === userId &&
      this.lastCommitCredentialGeneration === this.credentialGeneration()
    );
  }

  /** Never lend a speculative answer to an arrival, push or manual refresh. */
  refreshIf(
    accept: (
      entries: readonly HostDirectoryEntry[],
      published: boolean,
    ) => boolean,
  ): boolean {
    if (this.probing || this.isRefreshing() || !this.started) return false;
    const era = {
      identity: this.authContextId(),
      credentialGeneration: this.credentialGeneration(),
    };
    const version = this.idleHostsReadVersion();
    if (version === null) return false;
    this.probing = true;
    const order = this.order;
    const acceptsProbe = (outcome: RemoteHostFetchOutcome) =>
      this.started &&
      this.isCurrentEra(era) &&
      order === this.order &&
      version === this.idleHostsReadVersion() &&
      (hasListing(outcome)
        ? accept(outcome.entries, false)
        : outcome.kind === "directory" &&
          accept(this.project(outcome.view), outcome.published));
    const probe = this.native?.probe;
    const pending = probe
      ? probe(era, (view) =>
          acceptsProbe({ kind: "directory", view, published: false }),
        ).then((published) => {
          if (published && this.isCurrentEra(era)) this.afterProbe = true;
        })
      : this.performRefresh(era, "registry-directory:timer", acceptsProbe);
    void pending
      .catch((error: unknown) =>
        appLogger.warn("[host-directory] probe failed", {
          error: describeLogError(error),
        }),
      )
      .finally(() => {
        this.probing = false;
      });
    return true;
  }

  onRefreshStateChange(listener: (refreshing: boolean) => void): Disposable {
    this.refreshStateListeners.add(listener);
    return {
      dispose: () => {
        this.refreshStateListeners.delete(listener);
      },
    };
  }

  findById(hostId: string): HostDirectoryEntry | null {
    if (hostId === POOL_HOST_ID) {
      return this.poolEntry;
    }
    return this.currentSnapshot(hostId).byId.get(hostId) ?? null;
  }

  private observedPid: number | null = null;
  private endpointSeq = 0;
  private endpointToken: symbol | undefined;

  // Sequence numbers restart with each directory. An opaque token also
  // distinguishes directory replacements and survives wall clock changes.
  get localEndpointToken(): symbol | undefined {
    return this.endpointToken;
  }

  private endpointAt: number | undefined;

  private localAvailability:
    | LocalHostSnapshot["availability"]
    | "missing"
    | "unknown" = "unknown";

  private recordLocalEntry(snapshot: LocalHostSnapshot | null) {
    const local = this.localEntry;
    const next = this.hasLocalHost ? toLocalEntry(snapshot) : null;
    const pid = next ? (snapshot?.pid ?? null) : null;
    // Count observations before row equality can hide a PID-only change.
    if (
      this.endpointAt === undefined ||
      local?.hostId !== next?.hostId ||
      local?.websocketUrl !== next?.websocketUrl ||
      this.observedPid !== pid
    ) {
      this.endpointSeq++;
      this.endpointToken = next ? Symbol() : undefined;
      this.endpointAt = Date.now();
      this.observedPid = pid;
    }
    this.localEntry = next;
  }

  localChatFacts(hostId: string, now: number) {
    const row = this.findById(hostId);
    const twin = this.remoteEntries.find((entry) => entry.hostId === hostId);
    return {
      endpointSeq: this.endpointSeq || "unknown",
      endpointAgeMs:
        this.endpointAt === undefined
          ? "unknown"
          : Math.max(0, now - this.endpointAt),
      row: !!row,
      urlPresent: row?.kind === "local" && !!row.websocketUrl,
      verdict: row?.transportDialability ?? "missing",
      process: this.localAvailability,
      booting: row?.kind === "local" && !row.websocketUrl,
      twin:
        twin && isRemoteHostDirectoryEntry(twin)
          ? twin.remoteStatus.connectivity
          : "missing",
      discovered: this.hasConcludedDiscovery(),
      discoveryFailed: this.hasFailedDiscovery(),
    };
  }

  getLocalEntry(): LocalHostDirectoryEntry | null {
    return this.localEntry && this.localFor(this.currentRows());
  }

  private localFor(
    remote: readonly HostDirectoryEntry[],
  ): LocalHostDirectoryEntry | null {
    const local = this.localEntry;
    if (local === null) return null;
    // The process snapshot proves locality. Only the registry names its owner.
    const twin = remote.find((entry) => entry.hostId === local.hostId);
    return { ...local, owner: twin?.owner ?? null };
  }

  /**
   * Describe the default without selecting or failing over. Those decisions
   * belong to the selection authority and failover engine. Prefer the live
   * local entry, then a sole row. Without either, mobile needs an explicit
   * choice so no arbitrary remote binds.
   */
  getDefaultEntry(): HostDirectoryEntry | null {
    const local = this.getLocalEntry();
    if (local !== null) {
      return local;
    }
    if (this.view && !this.hasSettledFleet()) return null;
    const entries = this.snapshot();
    if (entries.length === 1) {
      return entries[0];
    }
    return null;
  }

  /**
   * `list()` cannot distinguish an empty listing from no listing. Returning
   * `zero` before the registry answers would send relay-only users to the
   * no-host guidance even when a missing bearer or failed read hid live hosts.
   */
  getCardinality(): "unknown" | "zero" | "one" | "many" {
    if (this.view && !this.hasSettledFleet()) return "unknown";
    const total = this.snapshot().length;
    if (total === 0) {
      return this.hasObservedRemoteListing ? "zero" : "unknown";
    }
    if (total === 1) {
      return "one";
    }
    return "many";
  }

  /**
   * Only a listing establishes membership. Local and remembered rows can
   * make a snapshot nonempty after the first fetch fails. A null response
   * clears this flag when the auth era has no identity.
   *
   * A caller pairs this with the rows it already renders from. Those can be a
   * beat behind the flag, so this is for decisions a stale pairing merely
   * DELAYS - withholding a probe until the next snapshot. Anything that
   * destroys state on absence needs the fleet and the flag read together, which
   * this deliberately does not offer.
   */
  hasSettledFleet(): boolean {
    if (!this.view) return this.hasObservedRemoteListing;
    return (
      this.lastCommitIdentity === this.authContextId() &&
      this.view.kind === "complete" &&
      this.view.enumerate() !== null
    );
  }

  /** IDs already known to this account, including blocked slots and members
   * awaiting a decision. Only a current row can supply a route. */
  knownHostIds(): readonly string[] | null {
    const rows = this.listedEntries();
    if (rows === null) return null;
    const ids = new Set(rows.map((entry) => entry.hostId));
    for (const id of this.listedIds) ids.add(id);
    return [...ids];
  }

  /** Read coverage and rows together before acting on the whole fleet. */
  completeHostIds(): readonly string[] | null {
    if (!this.hasSettledFleet()) return null;
    return this.snapshot().map((entry) => entry.hostId);
  }

  /**
   * The computers in the signed-in account's own listing, and this machine also
   * where that lacks it. `null` until the registry has answered for that
   * account: until then the rows cannot say who owns this machine, and after a
   * switch they are still the previous account's. The directory emits nothing at
   * the switch itself. The same array until a row changes.
   */
  listedEntries(): readonly HostDirectoryEntry[] | null {
    return (this.view || this.hasObservedRemoteListing) &&
      this.lastCommitIdentity === this.authContextId()
      ? this.snapshot()
      : null;
  }

  /**
   * Use this to end a wait even on failure. {@link hasSettledFleet} can stay
   * false throughout an outage. A switch invalidates the previous account's
   * conclusion immediately. Use only where stale answers merely delay action,
   * never to infer membership.
   */
  hasConcludedDiscovery(): boolean {
    return (
      this.hasConcludedRemoteAttempt &&
      this.concludedUnderIdentity === this.authContextId()
    );
  }

  /**
   * Whether discovery concluded on a FAILURE for the current identity: the
   * registry read failed, or the fleet refresh a listing triggered came back
   * `unavailable`. A surface that would otherwise read an empty selection as
   * "no host" reads this first: the hosts were not ruled out, they could not
   * be read.
   */
  hasFailedDiscovery(): boolean {
    return this.hasConcludedDiscovery() && this.concludedAsFailure;
  }

  onChange(listener: HostDirectoryListener): Disposable {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  /**
   * The admission a connection to the computer `row` names is opened under.
   * `null` once the listing no longer admits that very row, also when it ended
   * and the same row came back: ask again, never use its successor. `undefined`
   * for an unnumbered computer where the shell keeps no admissions, which is
   * dialed as released.
   */
  registrationOf(
    row: HostDirectoryEntry,
  ): RemoteRegistration | null | undefined {
    if (!isRemoteHostDirectoryEntry(row)) return undefined;
    const listings = this.runnerHost.nativeHostListings;
    if (!listings?.registrationOf)
      return row.registrationRevision === undefined ? undefined : null;
    if (this.view && this.lastCommitIdentity !== this.authContextId())
      return null;
    const registration = listings.registrationOf(this.view, row.hostId);
    if (!registration)
      return this.view === null && row.registrationRevision === undefined
        ? undefined
        : null;
    const { admission, authority } = registration;
    const listed = {
      ...hostListItemToDirectoryEntry(
        admission.row,
        this.runnerHost.relayBaseUrl,
      ),
      access: this.accessUnder(row.hostId, admission) ?? undefined,
    };
    return connectionIdentity(row, authority.userId) ===
      connectionIdentity(listed, authority.userId) &&
      (row.registrationRevision !== undefined ||
        acceptHostPqKeyForDial(row.hostId, row.publicKey, row.pqPublicKey))
      ? registration
      : null;
  }

  private readonly accesses = new Map<
    string,
    { readonly stands: () => boolean; readonly id: number }
  >();
  private accessCount = 0;

  /**
   * Whether this app already knows a later registration or key of the computer
   * than `row` names. The listing that shows it can still be on its way.
   */
  hasMovedOn(row: HostDirectoryEntry): boolean {
    if (!isRemoteHostDirectoryEntry(row)) return false;
    const store = directoryRegistrationStore();
    const registry = hostRegistryUrl(this.runnerHost.authnBaseUrl);
    const held = store?.get(registry, row.hostId);
    const latest =
      held?.pending ?? held?.accepted ?? store?.legacy(registry, row.hostId);
    return (
      latest !== null &&
      latest !== undefined &&
      (latest.registrationRevision !== row.registrationRevision ||
        (latest.pqPublicKey ?? null) !== row.pqPublicKey ||
        !sameHostStaticKey(row.hostId, latest.publicKey, row.publicKey))
    );
  }

  /**
   * Names one access to a computer. It changes once that access ended, even
   * when the same row comes back.
   */
  private accessUnder(
    hostId: string,
    decision: HostLookup | undefined,
  ): number | null {
    const known = this.accesses.get(hostId);
    if (known?.stands()) return known.id;
    if (decision?.kind !== "present") return null;
    this.accessCount += 1;
    this.accesses.set(hostId, {
      stands: () => decision.access(),
      id: this.accessCount,
    });
    return this.accessCount;
  }

  private applyPqSignalToCachedRows(signal: HostPqKeySignal): void {
    if (!this.started || this.lastCommitIdentity !== this.authContextId())
      return;
    const next = this.remoteEntries.flatMap((entry) => {
      if (
        !isRemoteHostDirectoryEntry(entry) ||
        entry.hostId !== signal.hostId ||
        !sameHostStaticKey(entry.hostId, entry.publicKey, signal.publicKey)
      )
        return [entry];
      if (signal.kind === "conflict") {
        return [];
      }
      if (entry.pqPublicKey !== null) return [entry];
      return [{ ...entry, pqPublicKey: signal.pqPublicKey }];
    });
    if (
      next.length === this.remoteEntries.length &&
      next.every((entry, index) => entry === this.remoteEntries[index])
    )
      return;
    this.remoteEntries = next;
    this.emit();
  }

  dispose(): void {
    this.native?.dispose();
    this.native = null;
    this.nativeTiming = null;
    this.publishedNative = null;
    if (this.view) {
      this.remoteEntries = [];
      this.hasObservedRemoteListing = false;
      this.replaceView(null);
    }
    this.stopPqSignals?.();
    this.stopPqSignals = null;
    if (this.localSubscription !== null) {
      this.localSubscription.dispose();
      this.localSubscription = null;
    }
    this.stopRefreshPolling();
    this.listeners.clear();
    this.refreshStateListeners.clear();
    this.started = false;
  }

  private startRefreshPolling(): void {
    if (this.stopVisiblePoll !== null) {
      return;
    }
    if (typeof window === "undefined") {
      return;
    }
    // WHO OWNS THE CADENCE (redesign P4.1/F22).
    //
    // Desktop main polls once for all windows. A fallback timer alongside
    // pushes would duplicate reads invisibly to consumers. Only shells
    // without pushes need the window timer.
    if (this.subscribeToShellRegistryPushes()) {
      return;
    }
    this.armPollInterval();
    this.stopNetworkReturn = this.subscribeNetworkReturn();
    this.stopPollVisibility = subscribeDocumentVisibility(
      this.handleVisibilityChangeWhilePolling,
    );
    this.handleVisibilityChangeWhilePolling();
  }

  /**
   * Use shell pushes instead of a window timer. Visible windows refresh on
   * matching pushes. Hidden ones catch up on return. Invalidate the query
   * so active readers check their own credentials rather than reusing rows
   * fetched with another process's bearer.
   *
   * Compare the fetch-time user ID across processes because their credential
   * generation counters are independent.
   */
  private subscribeToShellRegistryPushes(): boolean {
    const subscription = this.runnerHost.onRegisteredHostsChange((push) => {
      const currentContext = this.authContextId();
      if (push.identityKey !== currentContext) {
        appLogger.debug("[host-directory] dropped a push for another account", {
          pushed: push.identityKey,
          current: currentContext,
        });
        return;
      }
      const generation = this.credentialGeneration();
      // Main already settled and published native rows. Only the active
      // account queries (including Settings) still need their poll tick.
      const native = this.runnerHost.nativeHostListings?.directoryFor?.(
        push.response,
      );
      if (!native)
        void applyHostKeyPinsGuarded(
          push.response.hosts,
          () =>
            this.started &&
            push.identityKey === this.authContextId() &&
            generation === this.credentialGeneration(),
        )
          .then((pinned) => {
            if (
              !this.isStarted() ||
              push.identityKey !== this.authContextId() ||
              generation !== this.credentialGeneration()
            )
              return;
            pinned.notify();
            if (
              !this.isStarted() ||
              push.identityKey !== this.authContextId() ||
              generation !== this.credentialGeneration()
            )
              return;
          })
          .catch((error: unknown) => {
            appLogger.warn("[host-directory] could not admit host keys", {
              error: describeLogError(error),
            });
          });
      if (
        !this.started ||
        push.identityKey !== this.authContextId() ||
        generation !== this.credentialGeneration()
      )
        return;
      // As with timer ticks, avoid a refetch per hidden window on each push.
      // Remember skipped pushes for one refresh on return.
      if (!isDocumentVisible()) {
        this.markMissedWhileHidden();
        this.pushSkippedThrough = this.latestMark;
        return;
      }
      if (native) this.onRegistryPollTick?.("ring");
      else this.refreshRegistry("ring");
    });
    if (subscription === null) {
      return false;
    }
    this.registrySubscription = subscription;
    this.stopPushVisibility = subscribeDocumentVisibility(
      this.handleVisibilityChangeWhileRidingPushes,
    );
    // Started hidden: the hidden span is already running.
    this.noteVisibility();
    return true;
  }

  /**
   * The one liveness tick, also used by pushes and visibility catch-up.
   * Invalidate the registered-hosts query through its own credential fence.
   * The directory only has projected rows and cannot seed that query.
   */
  private refreshRegistry(reason: "timer" | "ring" | "focus"): void {
    void this.refresh(`registry-directory:${reason}`);
    this.onRegistryPollTick?.(reason);
  }

  /**
   * The visible interval starts fresh on resume so the focus refresh cannot
   * be followed seconds later by an old scheduled tick.
   */
  private armPollInterval(): void {
    if (typeof window === "undefined") {
      return;
    }
    this.stopVisiblePoll?.();
    this.stopVisiblePoll = startVisibleInterval({
      onShow: () => this.refreshRegistry("focus"),
      tick: () => this.refreshRegistry("timer"),
      intervalMs: HOST_DIRECTORY_REFRESH_POLL_MS,
      fireOnShow: true,
    });
  }

  /**
   * Asks again soon after a read failed. Only where this window owns the
   * registry cadence: a window riding the shell's pushes gets the shell's next
   * one. A hidden page asks nothing; showing it reads at once.
   */
  private scheduleFailedReadRetry(): void {
    if (this.stopVisiblePoll === null) return;
    this.cancelFailedReadRetry();
    const step = Math.min(this.failedReads, FAILED_READ_RETRY_MS.length - 1);
    this.failedReads += 1;
    this.failedReadRetry = window.setTimeout(() => {
      this.failedReadRetry = null;
      if (isDocumentVisible()) void this.refresh("registry-directory:retry");
    }, FAILED_READ_RETRY_MS[step]);
  }

  private cancelFailedReadRetry(): void {
    if (this.failedReadRetry === null) return;
    window.clearTimeout(this.failedReadRetry);
    this.failedReadRetry = null;
  }

  /**
   * The network came back or moved while a retry was waiting: it has nothing
   * left to wait for. A read still in flight is left to end; its failure
   * schedules the next one. A list already held keeps its cadence.
   */
  private subscribeNetworkReturn(): () => void {
    const readAgain = (): void => {
      if (this.failedReadRetry === null || !isDocumentVisible()) return;
      this.cancelFailedReadRetry();
      void this.refresh("registry-directory:retry");
    };
    const offOnline = onWakeReconnect(readAgain);
    const path = this.runnerHost.onNetworkPathChanged(readAgain);
    return () => {
      offOnline();
      path.dispose();
    };
  }

  private stopRefreshPolling(): void {
    this.cancelFailedReadRetry();
    this.stopNetworkReturn?.();
    this.stopNetworkReturn = null;
    this.registrySubscription?.dispose();
    this.registrySubscription = null;
    this.stopVisiblePoll?.();
    this.stopVisiblePoll = null;
    this.stopPushVisibility?.();
    this.stopPushVisibility = null;
    this.stopPollVisibility?.();
    this.stopPollVisibility = null;
    // No mark is outstanding once nothing skips changes any more.
    if (this.latestMark > this.settledOwnedStart)
      this.settledOwnedStart = this.latestMark;
    this.pushSkippedThrough = null;
    this.wakeReadEventWaiters();
  }

  stageNativeListing(
    era: AuthEra,
    read: number,
    hosts: readonly HostListItem[] | DirectoryView,
  ): (() => void) | null {
    if (
      !this.started ||
      era.identity === null ||
      !this.isCurrentEra(era) ||
      (this.publishedNative !== null && read <= this.publishedNative.read)
    )
      return null;
    const entries =
      "lookup" in hosts
        ? this.project(hosts)
        : hosts.map((item) =>
            hostListItemToDirectoryEntry(item, this.runnerHost.relayBaseUrl),
          );
    this.publishedNative = { era, read };
    if (!("lookup" in hosts)) rememberHosts(era.identity, hosts);
    const pending = this.nativeTiming;
    const timing =
      pending?.read === read &&
      pending.era.identity === era.identity &&
      pending.era.credentialGeneration === era.credentialGeneration
        ? pending.timing
        : beginListingRead(null);
    const staged = this.stageCommittedOutcome(
      era,
      { startedAt: read, timing },
      {
        kind: "hosts-in-fleet",
        entries,
      },
      "lookup" in hosts ? hosts : null,
    );
    return () => {
      if (
        !this.started ||
        this.publishedNative === null ||
        this.publishedNative.read !== read ||
        !this.isCurrentEra(era)
      )
        return;
      this.releaseCommittedOutcome("hosts-in-fleet", staged.before);
    };
  }

  private isPublishedNativeRead(
    era: AuthEra,
    issued: number | undefined,
  ): boolean {
    return (
      issued !== undefined &&
      this.publishedNative !== null &&
      this.publishedNative.era.identity === era.identity &&
      this.publishedNative.era.credentialGeneration ===
        era.credentialGeneration &&
      this.publishedNative.read >= issued
    );
  }

  /**
   * Keep the same account's remote selection bound through transient errors.
   * `signed-out` clears remote rows without establishing an empty listing.
   */
  private async performRefresh(
    era: AuthEra,
    read: DirectoryRead,
    accept: ((outcome: RemoteHostFetchOutcome) => boolean) | void,
  ): Promise<readonly HostDirectoryEntry[]> {
    this.#listingStart += 1;
    const startedAt = this.#listingStart;
    // Pass the era down to the fetcher. Commit checks cannot detect a valid
    // answer fetched with the wrong account's credential.
    const listingRead = beginListingRead(read);
    const request = this.fetchRemoteOutcome(era, read, !!accept);
    // A refresh may have joined Settings after a newer fleet response arrived.
    // Compare the start of the underlying request dispatched or joined for this era.
    const issued = accept
      ? this.runnerHost.nativeHostListings?.started()
      : this.trackNativeRead(era, listingRead);
    const outcome = await request;
    if (issued !== undefined) await this.native?.ready;
    if (accept && !accept(outcome)) return this.snapshot();
    const observation = { startedAt: issued ?? startedAt, timing: listingRead };
    if (outcome.kind === "directory") {
      if (!this.started || !this.isCurrentEra(era)) return [];
      this.afterProbe = !!accept;
      return this.finishNativeRead(era, observation, issued, outcome);
    }
    if (outcome.kind === "published" || this.isPublishedNativeRead(era, issued))
      return this.snapshot();
    if (this.discardsOutcome(era, outcome)) {
      listActivity.count(
        typeof read === "object" ? "registry-directory:ring" : read,
        "discard",
        1,
      );
      return this.snapshot();
    }
    // After the ordering fence, so a FAILED read from an older credential
    // generation that lands after a newer commit is discarded like any other
    // stale result, rather than recording a failure over the newer success.
    if (outcome.kind === "failed") {
      this.scheduleFailedReadRetry();
      return this.retainOrDropAfterFailedRefresh(era);
    }
    this.afterProbe = !!accept;
    return this.commitListing(era, observation, outcome, null);
  }

  private async finishNativeRead(
    era: AuthEra,
    observation: ListingObservation,
    issued: number | undefined,
    outcome: Extract<RemoteHostFetchOutcome, { kind: "directory" }>,
  ): Promise<readonly HostDirectoryEntry[]> {
    const { view, published } = outcome;
    if (published || this.isPublishedNativeRead(era, issued))
      return this.directEntries(view, era, observation);
    if (issued !== undefined) this.publishedNative = { era, read: issued };
    return this.commitListing(
      era,
      observation,
      { kind: "hosts", entries: this.project(view) },
      view,
    );
  }

  private trackNativeRead(
    era: AuthEra,
    timing: ListingRead,
  ): number | undefined {
    const read = this.native?.pendingRead(era);
    if (read !== undefined && this.nativeTiming?.read !== read)
      this.nativeTiming = { read, era, timing };
    return read;
  }

  private replaceView(view: DirectoryView | null): void {
    this.view?.coverageLost?.removeEventListener("abort", this.queueViewCheck);
    if (this.viewNotice !== undefined) {
      window.clearTimeout(this.viewNotice);
      this.viewNotice = undefined;
    }
    this.view = view;
    // An excluded read can omit an existing member even from its slots.
    // Notify when that changes, including when the visible rows stay equal.
    const ids = new Set(view?.ids);
    if (view) {
      for (const [id] of view.membership.entries) ids.add(id);
    }
    const previous = this.lastEmittedDiscovery?.listedIds;
    this.listedIds =
      previous?.size === ids.size &&
      Array.from(ids).every((id) => previous.has(id))
        ? previous
        : ids;
    view?.coverageLost?.addEventListener("abort", this.queueViewCheck, {
      once: true,
    });
  }

  // Lookup fences a lost admission immediately. Give the same read a chance
  // to replace its view before notifying about an independent change.
  private readonly queueViewCheck = (): void => {
    if (this.viewNotice !== undefined) return;
    this.viewNotice = window.setTimeout(() => {
      this.viewNotice = undefined;
      if (this.hasObservedRemoteListing && !this.hasSettledFleet()) {
        this.hasObservedRemoteListing = false;
        this.emit();
      } else this.emitIfSnapshotChanged();
    }, 0);
  };

  private stageCommittedOutcome(
    era: AuthEra,
    observation: ListingObservation,
    outcome: DirectoryAnswer,
    view: DirectoryView | null,
  ): {
    readonly fleetStep: FleetStep;
    readonly before: DiscoverySnapshot | null;
  } {
    this.cancelFailedReadRetry();
    this.failedReads = 0;
    this.rowsAreRemembered = false;
    this.recordCommit(era, outcome.kind === "signed-out");
    // Captured BEFORE the overwrite: this is the only place that holds both
    // sides of a membership transition.
    const previousRemoteIds = new Set(
      this.remoteEntries.map((entry) => entry.hostId),
    );
    const listed = hasListing(outcome);
    this.remoteEntries = this.keepAnsweredSandboxNotes(
      listed ? [...outcome.entries] : [],
      era.identity,
      observation.startedAt,
      true,
    );
    outcome.onCommit?.();
    this.listedDialable = observation.timing.finish(
      this.listedDialable,
      this.remoteEntries,
      this.lastKnownLocalHostId,
    );
    // A push can replace a staged read during fleet work or local seeding.
    // Compare with what listeners saw before staging, even if the pending
    // read has already set the flags for a confirmed empty list.
    const before = this.lastEmittedDiscovery;
    const concludedBefore = this.hasConcludedDiscovery();
    const failedBefore = this.hasFailedDiscovery();
    this.replaceView(view);
    if (view && era.identity !== null)
      this.runnerHost.nativeHostListings?.save?.(era.identity, view);
    this.hasObservedRemoteListing =
      listed &&
      (!view || (view.kind === "complete" && view.enumerate() !== null));
    const fleetStep = this.fleetStepFor(
      outcome,
      previousRemoteIds,
      concludedBefore,
      failedBefore,
    );
    // Clear the conclusion on sign-out. A rejected bearer alone does not
    // establish sign-out. A listing can wait for the fleet before concluding.
    this.hasConcludedRemoteAttempt = listed && fleetStep !== "hold-conclusion";
    this.concludedUnderIdentity = this.hasConcludedRemoteAttempt
      ? era.identity
      : null;
    // A known failure stands until a fleet refresh publishes: a listing alone
    // does not put its hosts in front of the authority. A listing the fleet
    // already holds does, so it ends the failure itself.
    this.concludedAsFailure =
      this.hasConcludedRemoteAttempt && failedBefore && fleetStep !== "held";
    if (fleetStep === "held") this.settleFleetOnListing();
    return { fleetStep, before };
  }

  private releaseCommittedOutcome(
    outcomeKind: RemoteHostFetchOutcome["kind"],
    before: DiscoverySnapshot | null,
  ): void {
    if (
      !before ||
      before.observed !== this.hasObservedRemoteListing ||
      before.concluded !== this.hasConcludedDiscovery() ||
      before.identity !== this.concludedUnderIdentity ||
      before.failed !== this.hasFailedDiscovery()
    ) {
      this.emit();
    } else {
      this.emitIfSnapshotChanged();
    }
    appLogger.debug("[host-directory] refresh complete", {
      outcome: outcomeKind,
      localCount: this.localEntry === null ? 0 : 1,
      remoteCount: this.remoteEntries.length,
      totalCount: this.snapshot().length,
    });
  }

  private async commitListing(
    era: AuthEra,
    observation: ListingObservation,
    outcome: DirectoryAnswer,
    view: DirectoryView | null,
  ): Promise<readonly HostDirectoryEntry[]> {
    const staged = this.stageCommittedOutcome(era, observation, outcome, view);
    // A directory poll can be the first evidence of a new registration or
    // removal, including a sandbox whose destruction finished asynchronously.
    // The authority needs both changes to keep its fleet current.
    if (staged.fleetStep !== "held") {
      await this.takeFleetStep(era, staged.fleetStep);
    }
    if (this.hasLocalHost) await this.reseedLocalHostIdIfUnknown();
    if (era.identity !== this.authContextId()) return [];
    if (!view || this.view === view)
      this.releaseCommittedOutcome(outcome.kind, staged.before);
    if (!view) return this.snapshot();
    // A push or withdrawal can arrive during fleet work or local seeding.
    return this.started && this.isCurrentEra(era)
      ? this.directEntries(view, era, observation)
      : [];
  }

  private directEntries(
    view: DirectoryView,
    era: AuthEra,
    observation: ListingObservation,
  ): readonly HostDirectoryEntry[] {
    const entries = this.keepAnsweredSandboxNotes(
      this.project(view),
      era.identity,
      observation.startedAt,
      false,
    );
    return this.projectSnapshot(entries).entries;
  }

  private project(view: DirectoryView): HostDirectoryEntry[] {
    return projectListing(
      view,
      this.runnerHost.relayBaseUrl,
      (hostId, decision) => this.accessUnder(hostId, decision),
    );
  }

  /**
   * Keep the commit checks together to bound `performRefresh` complexity.
   * Return the snapshot without committing unasked or superseded results.
   */
  private discardsOutcome(
    era: AuthEra,
    outcome: RemoteHostFetchOutcome,
  ): boolean {
    // Nothing was asked, so nothing is known about this account: no
    // conclusion and no failure moves. Concluding here is what put "Couldn't
    // load your hosts" over a sign-in whose real reads were still in flight.
    // A previous account's rows still go, as the failed arm drops them: a
    // read for the current identity says whose directory this now is.
    if (outcome.kind === "not-asked") {
      appLogger.debug("[host-directory] refresh was not asked", {
        remoteCount: this.remoteEntries.length,
      });
      if (era.identity === this.authContextId() && this.dropForeignResidue(era))
        this.emit();
      return true;
    }
    // THE COMMIT GUARD. A switch triggers its own refresh. Discard the old
    // account's result so it cannot expose its machines or clear the new
    // account's rows with a stale 401.
    //
    // A same-user rotation keeps the identity but can invalidate a bearer.
    // A sign-out clear must match the current credential. Listings can
    // still describe the right hosts, subject to the ordering check below.
    if (
      outcome.kind === "signed-out" &&
      this.credentialGeneration() !== era.credentialGeneration
    ) {
      appLogger.debug(
        "[host-directory] ignoring a sign-out clear observed by a superseded credential",
        { remoteCount: this.remoteEntries.length },
      );
      return true;
    }
    if (this.authContextId() !== era.identity) {
      appLogger.debug(
        "[host-directory] discarding a refresh that resolved after an identity change",
        { outcome: outcome.kind },
      );
      return true;
    }
    // Accept valid pre-rotation listings until a newer generation commits.
    // Discarding them sooner can leave the directory stale until another read.
    // Accepting them later could roll back connectivity or lose a new host.
    if (
      this.lastCommitCredentialGeneration !== null &&
      era.credentialGeneration < this.lastCommitCredentialGeneration
    ) {
      appLogger.debug(
        "[host-directory] discarding a stale-generation result that resolved after a newer commit",
        { outcome: outcome.kind },
      );
      return true;
    }
    return false;
  }

  /**
   * The bookkeeping every success-path commit makes before touching rows: the
   * ordering watermark and the owning identity. A withdrawal also retires any
   * fleet read in flight - its outcome describes a listing that no longer
   * stands, including one withdrawn within the same era after the
   * session-verified path dropped the in-flight slot.
   */
  private recordCommit(era: AuthEra, withdraws: boolean): void {
    this.lastCommitCredentialGeneration = era.credentialGeneration;
    this.lastCommitIdentity = era.identity;
    if (withdraws) {
      this.fleetRequestSequence += 1;
      this.publishedNative = null;
    }
  }

  /**
   * On a shell without a local host, wait for the fleet if this listing
   * would conclude discovery. Otherwise the UI may show "No host is
   * available" over an empty fleet. Unchanged membership cannot prove
   * the authority has the listing. A newer request supersedes any pending
   * one, and another identity's response cannot conclude discovery here.
   *
   * `hosts-in-fleet` acknowledges this listing alone. The authority already
   * has it, so discovery can conclude without another refresh.
   *
   * Otherwise a listing requests a refresh when it moves membership, when the
   * last fleet refresh for this identity was `unavailable`, or when discovery
   * stands on a known failure - the last two are what let the 60 s poll and
   * Retry recover a fleet that could not be read, one request per commit.
   * The `hosts` check IS load-bearing for removals: `signed-out` commits an
   * empty set, which would otherwise read as every host removed (`failed`
   * returns before this).
   */
  private fleetStepFor(
    outcome: RemoteHostFetchOutcome,
    previousRemoteIds: ReadonlySet<string>,
    concludedBefore: boolean,
    failedBefore: boolean,
  ): FleetStep {
    if (outcome.kind === "hosts-in-fleet") return "held";
    if (outcome.kind !== "hosts") return "none";
    if (!concludedBefore && !this.hasLocalHost) return "hold-conclusion";
    const fleetStale =
      this.staleFleet !== null &&
      this.staleFleet.identity === this.authContextId();
    return failedBefore ||
      fleetStale ||
      listingMovesMembership(previousRemoteIds, outcome.entries)
      ? "request"
      : "none";
  }

  private async takeFleetStep(era: AuthEra, step: FleetStep): Promise<void> {
    if (step === "hold-conclusion") {
      await this.requestFleet(era, true);
    } else if (step === "request") {
      void this.requestFleet(era, false);
    }
  }

  /**
   * Retire pending reads so a late `unavailable` cannot mark a confirmed
   * fleet stale. The caller updates conclusion and failure flags.
   */
  private settleFleetOnListing(): void {
    this.fleetRequestSequence += 1;
    this.staleFleet = null;
  }

  /**
   * Apply the latest request for this identity unless the listing was
   * withdrawn or confirmed in the fleet. A newer request takes precedence,
   * but an unchanged listing requesting nothing must still let `unavailable`
   * mark the fleet stale for retry. Ignore `superseded` because the current
   * era handles its own refresh.
   *
   * `holdsConclusion`: this request is what discovery waits on (a phone's
   * first listing for the identity), so the outcome concludes it - `published`
   * as a listing, `unavailable` as a failure. Otherwise discovery has already
   * concluded and the outcome only moves the failure and stale marks: a fleet
   * that published ends a known failure, one that did not keeps or starts it.
   */
  private async requestFleet(
    era: AuthEra,
    holdsConclusion: boolean,
  ): Promise<void> {
    this.fleetRequestSequence += 1;
    const request = this.fleetRequestSequence;
    const fleet = await this.runnerHost.refreshHostFleet();
    if (
      fleet.kind === "superseded" ||
      this.authContextId() !== era.identity ||
      this.fleetRequestSequence !== request
    ) {
      return;
    }
    const published = fleet.kind === "published";
    this.staleFleet = published ? null : { identity: era.identity };
    if (holdsConclusion) {
      this.hasConcludedRemoteAttempt = true;
      this.concludedUnderIdentity = era.identity;
      this.concludedAsFailure = !published;
      return;
    }
    if (!this.hasConcludedDiscovery()) return;
    const failedBefore = this.concludedAsFailure;
    this.concludedAsFailure = !published;
    if (failedBefore !== this.concludedAsFailure) this.emit();
  }

  /**
   * The caller verifies the current identity and decides whether to emit.
   * Clear foreign rows and their listing flag without concluding discovery.
   * Even a previous account's empty listing would falsely report zero hosts.
   */
  private dropForeignResidue(era: AuthEra): boolean {
    const foreignIdentity = this.lastCommitIdentity !== era.identity;
    if (
      !foreignIdentity ||
      (this.remoteEntries.length === 0 && !this.hasObservedRemoteListing)
    ) {
      return false;
    }
    appLogger.debug(
      "[host-directory] dropping directory state committed under a previous identity",
      {
        remoteCount: this.remoteEntries.length,
        observedListing: this.hasObservedRemoteListing,
      },
    );
    this.remoteEntries = [];
    this.replaceView(null);
    this.listedDialable.clear();
    this.rowsAreRemembered = false;
    this.lastCommitIdentity = null;
    this.hasObservedRemoteListing = false;
    if (this.publishedNative?.era.identity !== era.identity) {
      this.publishedNative = null;
    }
    return true;
  }

  /**
   * Keep failure handling separate to bound `performRefresh` complexity.
   * Retain only the current account's rows and notify on flag changes.
   */
  private retainOrDropAfterFailedRefresh(
    era: AuthEra,
  ): readonly HostDirectoryEntry[] {
    // The era check confirmed the current account. A failed attempt supplies
    // no new listing but lets callers stop waiting and show the outage.
    // Compare scoped flags so a previous account's conclusion cannot hide
    // this account's first failure.
    const concludedBefore = this.hasConcludedDiscovery();
    const failedBefore = this.hasFailedDiscovery();
    this.hasConcludedRemoteAttempt = true;
    this.concludedUnderIdentity = era.identity;
    this.concludedAsFailure = true;
    const foreignObservedListing =
      this.lastCommitIdentity !== era.identity && this.hasObservedRemoteListing;
    if (this.dropForeignResidue(era)) {
      // In an empty directory, dropping a foreign listing changes zero to
      // unknown. Announce the first conclusion explicitly too. Remembered
      // rows can exist without a listing and snapshot comparison sees neither
      // flag.
      if (foreignObservedListing || !concludedBefore) {
        this.emit();
      } else {
        // Dropping rows always changes the snapshot, so this half can still
        // take the compared emit.
        this.emitIfSnapshotChanged();
      }
      return this.snapshot();
    }
    appLogger.debug(
      "[host-directory] refresh failed, retaining last-known remote entries",
      { remoteCount: this.remoteEntries.length },
    );
    // Retained rows hide both a failed first attempt and a later transition
    // to failure. Notify on those changes without waking every subscriber
    // on each failed 60 s poll.
    if (!concludedBefore || !failedBefore) {
      this.emit();
    }
    return this.snapshot();
  }

  /**
   * Treat rejected fetches, including IPC errors, as failures so startup
   * can retain the same account's rows and retry without tearing down the
   * runtime.
   *
   * The auth-bound fetcher returns `not-asked` on an era mismatch. That
   * must neither clear that account's hosts nor conclude discovery in
   * failure. The new era refreshes separately. A refusal thrown instead of
   * returned still counts as a failure.
   */
  private async fetchRemoteOutcome(
    era: AuthEra,
    read: DirectoryRead,
    independent: boolean,
  ): Promise<DirectoryAnswer> {
    try {
      if (independent) return await this.remoteFetcher(era, read, true);
      if (!this.afterProbe || typeof read !== "object")
        return await this.remoteFetcher(era, read);

      // Another window's arrival can predate the probe, even after cancellation.
      // The probe itself claimed any older unmarked verification read.
      const receipt = {
        stale: false,
        joined() {
          this.stale = true;
        },
      };
      const first = await this.remoteFetcher(era, receipt);
      if (!receipt.stale) return first;
      if (!this.started || !this.isCurrentEra(era))
        return { kind: "not-asked" };
      return await this.remoteFetcher(era, "registry-directory:timer", true);
    } catch (error) {
      appLogger.warn("[host-directory] remote fetcher threw", {
        error: describeLogError(error),
      });
      return { kind: "failed" };
    }
  }

  /**
   * Retry after a listing or sign-out if the local ID is still unknown.
   * The initial IPC query has no retries, can cache null for a minute and
   * may have no persisted fallback on a fresh profile.
   *
   * Without the ID the twin looks remote. An expired lease can make chats
   * read-only because neither the empty-directory nor booting-local guard
   * matches. Binding a dialable twin through the relay disables local
   * provisioning. See `lastKnownLocalHostId`.
   */
  private async reseedLocalHostIdIfUnknown(): Promise<void> {
    if (!this.hasLocalHost || this.lastKnownLocalHostId !== null) {
      return;
    }
    await this.seedLocalHostIdFromShell();
  }

  /**
   * Prefer the shell ID even with a warm cache. Re-enrollment while the
   * renderer was closed can leave the wrong twin protected and the current
   * one selectable through the relay. If the shell cannot answer, keep any
   * persisted ID. A seed error must never prevent startup and hide all hosts.
   */
  private async seedLocalHostIdFromShell(): Promise<void> {
    let hostId: string | null;
    try {
      hostId = await this.localHostIdSeeder();
    } catch (error) {
      appLogger.warn("[host-directory] local host id seed failed", {
        error: describeLogError(error),
      });
      return;
    }
    if (hostId === null || hostId === this.lastKnownLocalHostId) {
      return;
    }
    this.adoptLocalHostId(hostId);
    // A new ID can turn a remote twin into a booting local row. Unlike a
    // live snapshot, the shell seed has no surrounding emit to notify
    // listeners of that change.
    this.emit();
    appLogger.debug("[host-directory] seeded local host id from shell", {
      hostId,
    });
  }

  /**
   * Both shell seeds and live snapshots can reveal re-enrollment. The old
   * ID may still resolve to a dead relay target with local Retry disabled.
   *
   * The Settings viewing scope follows this computer across re-enrollment.
   * Existing tiles retain their original host IDs, as do notification origins.
   * The selection authority derives the serving peer from the updated fleet.
   *
   * Migration only fires when the PREVIOUS id is known and matches: with no
   * previous id there is no evidence the remembered selection meant "this
   * machine", and rewriting it would move a genuine remote selection.
   */
  private adoptLocalHostId(next: string): void {
    const previous = this.lastKnownLocalHostId;
    this.lastKnownLocalHostId = next;
    persistLocalHostId(next);
    if (previous === null || previous === next) {
      return;
    }
    // A pin to the old twin would show `vanished` once it deregisters.
    // Leave genuine remote pins alone.
    const settingsScope = useSettingsHostScopeStore.getState();
    settingsScope.adoptHostId(previous, next);
    appLogger.debug("[host-directory] local host id re-enrolled", {
      previous,
      next,
    });
  }

  /**
   * The destroy answer for one host, written onto the cached remote row in
   * the same turn the sandbox list records it. A refresh sent before the note
   * commits under it; a refresh sent after the note replaces it. No-ops until
   * `start()` and over rows committed for another identity, and never invents
   * a sandbox block for a computer that has none.
   */
  noteAnsweredSandboxState(hostId: string, state: HostSandboxState): void {
    if (!this.isStarted() || this.lastCommitIdentity !== this.authContextId())
      return;
    this.answeredSandboxNotes.set(hostId, {
      state,
      identity: this.lastCommitIdentity,
      order:
        this.runnerHost.nativeHostListings?.started() ?? this.#listingStart,
    });
    const next = rewriteAnsweredSandboxEntries(
      this.remoteEntries,
      hostId,
      state,
    );
    if (next === this.remoteEntries) return;
    this.remoteEntries = next;
    this.emit();
  }

  /**
   * The rows a refresh started at `startedAt` commits: a note taken after
   * that start, for the same identity, still stands over them. A note the
   * refresh postdates is retired, its host answered by this read, and so is
   * one taken for another identity.
   */
  private keepAnsweredSandboxNotes(
    entries: readonly HostDirectoryEntry[],
    identity: string | null,
    startedAt: number,
    prune: boolean,
  ): readonly HostDirectoryEntry[] {
    let next = entries;
    for (const [hostId, note] of this.answeredSandboxNotes) {
      if (note.order < startedAt || note.identity !== identity) {
        if (prune) this.answeredSandboxNotes.delete(hostId);
        continue;
      }
      next = rewriteAnsweredSandboxEntries(next, hostId, note.state);
    }
    return next;
  }

  /** The currently published entries, for synchronous action guards. */
  snapshot(): readonly HostDirectoryEntry[] {
    return this.currentSnapshot(null).entries;
  }

  // Recheck the captured admission even between notifications. Never take a
  // replacement row from a different reader or resurrect a withdrawn owner.
  private currentRows(): readonly HostDirectoryEntry[] {
    if (!this.view) return this.remoteEntries;
    if (this.lastCommitIdentity !== this.authContextId()) {
      this.remoteEntries = [];
      this.replaceView(null);
      this.hasObservedRemoteListing = false;
      return this.remoteEntries;
    }
    let next: HostDirectoryEntry[] | undefined;
    for (const [i, entry] of this.remoteEntries.entries()) {
      const result = this.view.lookup(entry.hostId);
      if (
        result.kind === "present" ||
        (result.kind === "withheld" &&
          result.display &&
          !isRemoteHostDirectoryEntry(entry))
      ) {
        next?.push(entry);
        continue;
      }
      next ??= this.remoteEntries.slice(0, i);
      const display = displayOnly(
        entry.hostId,
        result,
        this.accessUnder(entry.hostId, result),
      );
      if (display) next.push(display);
    }
    if (next) this.remoteEntries = next;
    return this.remoteEntries;
  }

  private currentSnapshot(hostId: string | null): {
    readonly entries: readonly HostDirectoryEntry[];
    readonly byId: ReadonlyMap<string, HostDirectoryEntry>;
  } {
    const cached = this.snapshotCache;
    if (
      cached !== null &&
      cached.local === this.localEntry &&
      cached.remote === this.remoteEntries &&
      cached.lastKnownLocalHostId === this.lastKnownLocalHostId
    ) {
      // A single-host read only needs its own admission. A snapshot must
      // recheck every retained row, including the local twin.
      if (
        !this.view ||
        (hostId !== null &&
          this.lastCommitIdentity === this.authContextId() &&
          this.view.lookup(hostId).kind === "present") ||
        this.currentRows() === cached.remote
      )
        return cached;
    }
    this.snapshotCache = this.projectSnapshot(this.currentRows());
    return this.snapshotCache;
  }

  private projectSnapshot(remote: readonly HostDirectoryEntry[]) {
    const entries: HostDirectoryEntry[] = [];
    const byId = new Map<string, HostDirectoryEntry>();
    const local = this.localFor(remote);
    if (local !== null) {
      entries.push(local);
      byId.set(local.hostId, local);
    }
    for (const entry of remote) {
      if (byId.has(entry.hostId)) {
        continue;
      }
      // While the local host boots, keep its ID resolvable for selection
      // without allowing a relay dial. See `lastKnownLocalHostId`.
      const projected =
        entry.hostId === this.lastKnownLocalHostId
          ? bootingLocalEntry(entry)
          : entry;
      entries.push(projected);
      byId.set(entry.hostId, projected);
    }
    return {
      local: this.localEntry,
      remote,
      lastKnownLocalHostId: this.lastKnownLocalHostId,
      entries,
      byId,
    };
  }

  private emit(): void {
    const snapshot = this.snapshot();
    this.lastEmittedSnapshot = snapshot;
    this.lastEmittedDiscovery = {
      listedIds: this.listedIds,
      covered: this.view?.coverageLost?.aborted === false,
      observed: this.hasObservedRemoteListing,
      concluded: this.hasConcludedDiscovery(),
      identity: this.concludedUnderIdentity,
      failed: this.hasFailedDiscovery(),
    };
    for (const listener of this.listeners) {
      listener(snapshot, this.getLocalEntry());
    }
  }

  private emitRefreshState(): void {
    const refreshing = this.isRefreshing();
    for (const listener of this.refreshStateListeners) {
      listener(refreshing);
    }
  }

  /**
   * Compare against the last emit, including local snapshots and ID changes,
   * so updates between polls are reflected in the baseline.
   */
  private emitIfSnapshotChanged(): void {
    if (
      this.lastEmittedSnapshot !== null &&
      this.lastEmittedDiscovery?.listedIds === this.listedIds &&
      this.lastEmittedDiscovery.covered ===
        (this.view?.coverageLost?.aborted === false) &&
      hostDirectorySnapshotsEqual(this.lastEmittedSnapshot, this.snapshot())
    ) {
      return;
    }
    this.emit();
  }
}

function rewriteAnsweredSandboxEntries(
  entries: readonly HostDirectoryEntry[],
  hostId: string,
  state: HostSandboxState,
): readonly HostDirectoryEntry[] {
  const next = entries.map((entry) =>
    rewriteAnsweredSandboxEntry(entry, hostId, state),
  );
  for (let index = 0; index < entries.length; index += 1) {
    if (next[index] !== entries[index]) return next;
  }
  return entries;
}

function rewriteAnsweredSandboxEntry(
  entry: HostDirectoryEntry,
  hostId: string,
  state: HostSandboxState,
): HostDirectoryEntry {
  if (
    !isRemoteHostDirectoryEntry(entry) ||
    entry.hostId !== hostId ||
    entry.sandbox === null ||
    entry.sandbox.state === state
  ) {
    return entry;
  }
  const sandbox = entry.sandbox;
  // A fresh object. Spreading `sandbox` onto a `HostDirectoryEntry` return
  // is a compile error: that type has no sandbox field.
  const next: RemoteHostDirectoryEntry = {
    ...entry,
    sandbox: {
      state,
      frozen: isSandboxFrozenInEffect(state, sandbox.frozen),
      profile: sandbox.profile,
      ownerTeamName: sandbox.ownerTeamName,
      ownerTeamId: sandbox.ownerTeamId,
    },
  };
  return next;
}

function loadPersistedLocalHostId(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(LAST_LOCAL_HOST_ID_STORAGE_KEY);
    return raw !== null && raw.length > 0 ? raw : null;
  } catch (error) {
    appLogger.warn("[host-directory] persisted local host id load failed", {
      storageKey: LAST_LOCAL_HOST_ID_STORAGE_KEY,
      error: describeLogError(error),
    });
    return null;
  }
}

function persistLocalHostId(hostId: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(LAST_LOCAL_HOST_ID_STORAGE_KEY, hostId);
  } catch (error) {
    appLogger.warn("[host-directory] persisted local host id write failed", {
      storageKey: LAST_LOCAL_HOST_ID_STORAGE_KEY,
      hostId,
      error: describeLogError(error),
    });
  }
}

function hostDirectorySnapshotsEqual(
  a: readonly HostDirectoryEntry[],
  b: readonly HostDirectoryEntry[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((entry, index) => hostDirectoryEntryEquals(entry, b[index]));
}

/**
 * A missing local snapshot can mean boot or restart. A busy host with a
 * live snapshot keeps its endpoint. Reuse the registry label and version
 * when the snapshot is missing. A null URL blocks relay dials in the app
 * and individual tabs. Local kind keeps provisioning and the loading or
 * Retry card available.
 *
 * A presence lease cannot supply the missing local URL. Keep the twin
 * non-dialable until an endpoint exists so terminal tombstone recovery
 * can detect when a pending kill has a route.
 *
 * Only a direct process observation can establish local availability. The
 * coarse `offline` result here means the snapshot is missing. The registry
 * can arrive first on every launch, so `useHostReachability` initially treats
 * a local row without a URL as `host-starting`. This avoids a premature
 * read-only lock on healthy chats.
 */
function bootingLocalEntry(twin: HostDirectoryEntry): LocalHostDirectoryEntry {
  return {
    hostId: twin.hostId,
    label: twin.label,
    observedAt: twin.observedAt,
    withheld: twin.withheld,
    kind: "local",
    owner: twin.owner ?? null,
    websocketUrl: null,
    version: twin.version,
    transportDialability: "not-dialable",
  };
}

/**
 * Use direct evidence from the local process for availability. A relay
 * verdict cannot establish local dialability.
 */
function toLocalEntry(
  snapshot: LocalHostSnapshot | null,
): LocalHostDirectoryEntry | null {
  if (snapshot === null) {
    return null;
  }
  return {
    hostId: snapshot.hostId,
    label: snapshot.displayName,
    kind: "local",
    owner: null,
    websocketUrl: snapshot.websocketUrl,
    version: snapshot.version,
    // Project shell availability here so a missed probe on a busy host
    // does not look like death. Both current live states are reachable,
    // but hardcoding that would silently misreport future states.
    transportDialability: isHostReachable(snapshot.availability)
      ? "dialable"
      : "not-dialable",
  };
}

function listingMovesMembership(
  previousIds: ReadonlySet<string>,
  entries: readonly HostDirectoryEntry[],
): boolean {
  const listedIds = new Set(entries.map((entry) => entry.hostId));
  return (
    entries.some((entry) => !previousIds.has(entry.hostId)) ||
    [...previousIds].some((id) => !listedIds.has(id))
  );
}
