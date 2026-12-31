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
  applyHostKeyPinsGuarded,
  observeHostPqKeySignals,
  sameHostStaticKey,
  type HostPqKeySignal,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import {
  fetchRemoteHosts,
  hostListItemToDirectoryEntry,
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
  type RemoteHostFetchOutcome,
  type DirectoryRead,
  type RemoteHostFetcher,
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

/**
 * The app's ONE background cadence for `GET /api/v3/hosts`.
 *
 * This service is mounted globally, so its interval — not the Settings query's
 * — is what sets the app's steady-state load against that endpoint. It ran at
 * 15s, which meant the Settings poll's move to 60s changed nothing about the
 * real shape: an open GUI still issued ~5.8k liveness reads a day from here.
 *
 * 60s matches the Settings observer deliberately. Liveness is relay attachment
 * now: a clean detach is pushed to the cloud in seconds and a dirty one is
 * bounded by the lease TTL regardless of how often anyone asks, so polling
 * faster than the lease buys a fresher answer to nothing. What actually keeps
 * the directory current is the event set around this interval — a picker
 * opening, the request context changing, the local host publishing, a
 * deregister — all of which refresh immediately.
 *
 * Keep this in step with `REGISTERED_HOSTS_POLL_MS`. Two independent 60s
 * timers against one endpoint is not the goal either; they are separate only
 * because this one predates TanStack and lives outside its cache.
 */
const HOST_DIRECTORY_REFRESH_POLL_MS = 60_000;
/**
 * The waits before a FAILED read is asked again, the last one repeating until
 * a read commits. The poll above is a cadence for news about a list this app
 * holds; a list it could not read keeps the person waiting.
 */
const FAILED_READ_RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];
const LAST_LOCAL_HOST_ID_STORAGE_KEY = lastLocalHostIdKey();

/** What one listing commit asks of the fleet; see `fleetStepFor`. */
type FleetStep = "none" | "request" | "hold-conclusion" | "held";

interface NativeSubscription extends Disposable {
  readonly ready: Promise<void>;
  pendingRead(era: AuthEra): number | undefined;
}

export interface HostDirectoryServiceOptions {
  readonly startNative?:
    | ((directory: HostDirectoryService) => NativeSubscription)
    | null;
  readonly runnerHost: IRunnerHost;
  /**
   * Fetcher for remote hosts. Defaults to the shared stubbed
   * `fetchRemoteHosts` (returns an empty hosts result) so the composition is
   * the same in production and tests; tests can pass a custom fetcher to
   * assert merged directory behavior.
   */
  readonly remoteFetcher: RemoteHostFetcher | null;
  /**
   * Fired on each poll tick so the app's other registry readers can refresh
   * off this ONE timer (redesign P4.1 / F22). `null` for shells and tests
   * with no query cache to invalidate.
   *
   * Required rather than optional for the same reason `connectionRegistry`
   * is on `HostRuntimeOptions`: a construction site that forgets it produces
   * a window whose Settings liveness silently stops refreshing, which is not
   * a failure anything reports. A required field makes forgetting a compile
   * error.
   */
  readonly onRegistryPollTick:
    | ((reason: "timer" | "ring" | "focus") => void)
    | null;
  /**
   * Identity of the auth context a refresh is being made ON BEHALF OF, read at
   * the moment it is needed. `null` disables identity scoping — correct only
   * for tests with a single implicit account.
   *
   * Injected rather than read off `AuthService` inside the service for the same
   * reason `remoteFetcher` is: this class is constructed outside React and the
   * composition root stays the one place that decides how a shell request is
   * made. It must NOT be the bearer — that deliberately never leaves
   * `AuthService`; a user id is enough to tell two accounts apart.
   */
  readonly authContextId: (() => string | null) | null;
  /**
   * Monotonic counter that advances on every credential change, INCLUDING a
   * same-user rotation. `null` disables the credential fence — tests only.
   *
   * Separate from `authContextId` on purpose: a rotation is invisible to a
   * user-id fence, and only DESTRUCTIVE commits need to see it.
   *
   * Must be a real credential counter. Wiring an identity-transition counter
   * here type-checks and reads plausibly, and leaves the fence permanently
   * open on exactly the case it was built for — a same-user rotation, the only
   * way a still-matching user id can produce a stale 401.
   */
  readonly credentialGeneration: (() => number) | null;
  /**
   * Resolves this machine's durable local host id (see
   * `lastKnownLocalHostId`). Injected like `remoteFetcher` rather than read off
   * `runnerHost` inside the service: this class is constructed outside React
   * and cannot use hooks, so the composition root stays the one place that
   * decides HOW a shell request is made. `null` uses the runner-host bridge,
   * which is what every production shell wants; tests pass their own.
   */
  readonly localHostIdSeeder: (() => Promise<string | null>) | null;
}

export type HostDirectoryListener = (
  entries: readonly HostDirectoryEntry[],
  localEntry: HostDirectoryEntry | null,
) => void;

/**
 * GUI-owned host directory implementing the shared
 * `IHostDirectoryService` port consumed by `HostRuntime`.
 *
 * Composes the event-only `IRunnerHost.onLocalHostChange(...)` stream with
 * the shared stubbed `fetchRemoteHosts` so the merged directory has a
 * stable shape regardless of remote discovery progress.
 *
 * The selection authority chooses the serving peer from fleet and lease
 * evidence. This directory resolves a host ID to its current entry, including
 * pinned destinations that differ from the serving peer.
 *
 * `refresh()` only ever replaces `remoteEntries` on a genuine `hosts` or
 * `signed-out` fetcher outcome; a `failed` outcome retains the last-known
 * entries instead of unbinding an active remote selection (T20 / audit P4).
 *
 * The service never calls any `getLocalHost()` accessor; the current
 * snapshot is the most recent value delivered through the subscription.
 * Subscribing to `onLocalHostChange` fires synchronously with the current
 * snapshot, so `start()` does not need a separate seeding fetch.
 */
export class HostDirectoryService implements IHostDirectoryService {
  private readonly runnerHost: IRunnerHost;
  /**
   * The server pool's entry, built once from this build's own configuration,
   * or `null` when it has none. RESOLVED by id like any host (`findById`) and
   * never ENUMERATED: it is not part of `snapshot()`, so `list()`, the
   * cardinality, the default entry and every surface that walks the directory
   * stay hosts only. That is what keeps the exclusion central - the pool is
   * addressable at the requester seam and absent from every list a person
   * picks from or a sweep walks.
   */
  private readonly poolEntry: PoolHostDirectoryEntry | null;
  private readonly remoteFetcher: RemoteHostFetcher;
  private readonly onRegistryPollTick:
    | ((reason: "timer" | "ring" | "focus") => void)
    | null;
  private readonly authContextId: () => string | null;
  private readonly credentialGeneration: () => number;
  private readonly localHostIdSeeder: () => Promise<string | null>;
  private localEntry: LocalHostDirectoryEntry | null = null;
  /**
   * The hostId this MACHINE's local host last published.
   *
   * The registry also lists this machine, so during a local restart
   * (reinstall, update, crash recovery) the merged directory's only entry for
   * that id is the registry's remote-kind twin: "available" by presence lease,
   * dialable on paper, but reached through the relay - the one transport that
   * must never carry this machine's own host. Binding it also flips
   * `localTarget` off, which DISABLES the local provisioning lifecycle exactly
   * when it is needed, leaving the dead-end "unavailable" card with no Retry.
   *
   * `snapshot()` therefore rewrites that twin into a NON-DIALABLE LOCAL entry
   * rather than dropping it. Dropping it looked simpler but silently broke
   * selection: the id then resolved to nothing, so the authority's verdict
   * for this machine bound nothing while the local host was booting - the
   * window sat unbound with a row for it sitting right there. Keeping the id
   * resolvable preserves the binding while still refusing the relay.
   *
   * Seeded widest-first: the persisted value, the shell's durable pid metadata
   * (which still answers while the host is DOWN - the case the persisted value
   * cannot cover on the first launch after the upgrade that introduced it),
   * and every live local snapshot. Never cleared, only replaced: the id is a
   * durable machine fact, and a stale value can only neutralise the twin of a
   * host this machine no longer runs - which nothing should relay-dial anyway.
   *
   * A shell with NO local host (`IRunnerHost.hasLocalHost === false`: the
   * phone, and a desktop launched in the `none` lifecycle mode) never holds
   * one. There is no host of this machine's to protect, and a remembered id
   * would rewrite this machine's OLD registry row - still listed, and now
   * possibly served by a host the person moved elsewhere - into a
   * non-dialable local entry. That row stays what the registry says it is.
   */
  private lastKnownLocalHostId: string | null;
  /** `IRunnerHost.hasLocalHost`, fixed for the life of the shell. */
  private readonly hasLocalHost: boolean;
  private remoteEntries: readonly HostDirectoryEntry[] = [];
  private readonly startNative: HostDirectoryServiceOptions["startNative"];
  private native: NativeSubscription | null = null;
  private publishedNative: {
    readonly era: AuthEra;
    readonly read: number;
  } | null = null;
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
  /**
   * True once a fetch has actually DELIVERED a registry listing (`hosts`),
   * empty or not. It is what separates "the registry says you own no hosts"
   * from "nobody has managed to ask the registry yet", which an empty
   * `remoteEntries` alone cannot say - see `getCardinality()`.
   *
   * `signed-out` CLEARS it: that outcome is the fetcher reporting it had no
   * bearer to ask WITH, which on a shell whose auth is still settling is a
   * race, not an answer - the registry was never reached, so its contents are
   * unknown again, including after an earlier listing, since the entries that
   * listing delivered are cleared by the same outcome.
   */
  private hasObservedRemoteListing = false;
  /**
   * True once an ATTEMPT to read the registry has finished under the current
   * identity - whatever it said. The strictly weaker sibling of
   * `hasObservedRemoteListing`, and the difference is the `failed` outcome:
   * that arm commits nothing and leaves the listing flag false, correctly,
   * because the registry's contents really are still unknown.
   *
   * The two answer different questions, and a caller that wants "has anyone
   * finished asking" must not use the listing flag for it. A registry that
   * cannot be reached at all never delivers, so `hasSettledFleet()` stays false
   * for as long as the outage lasts, and a surface that WAITS on it waits just
   * as long. This ends the wait at the first conclusion, which is what lets the
   * failure be narrated at all.
   *
   * `signed-out` clears it with the listing flag, for that flag's own reason:
   * the fetcher is reporting it had no bearer to ask WITH, so nothing was
   * asked and no attempt concluded. A `failed` fetch is the opposite - the
   * question was put and did not come back - which is why it sets this.
   */
  private hasConcludedRemoteAttempt = false;
  /**
   * The identity {@link hasConcludedRemoteAttempt} was set under, or null when
   * nothing has concluded.
   *
   * Read WITH the flag by {@link hasConcludedDiscovery}, never separately,
   * because the flag alone cannot survive an account switch honestly. This
   * service outlives the identity and nothing clears state on the switch
   * itself, so a `true` set under account A would otherwise stand until account
   * B's first outcome commits - telling B an attempt had concluded when nothing
   * had asked on its behalf, in exactly the window where the authority has
   * wiped its fleet.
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
   * Refresh-liveness subscribers, kept OFF the main `listeners` fan-out on
   * purpose: a refresh starting and finishing changes no entry, and the
   * directory snapshot feeds ~17 query call sites that would re-render twice
   * per poll tick for a signal only the manual-refresh affordance reads.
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
  /**
   * The shell's own registry cadence, when it has one (desktop's main process
   * — redesign P4.1/F22). Non-null means this window arms NO interval of its
   * own: the push IS the tick.
   */
  private registrySubscription: Disposable | null = null;
  /**
   * Coalesces concurrent `refresh()` callers onto a single in-flight fetch -
   * a foundation for the interval and open-time triggers, which would
   * otherwise stack requests.
   *
   * The in-flight refresh, WITH the credential era it was started for. Joining
   * is only legal for a caller in that same era — see `refreshForEra`.
   */
  private refreshInFlight: {
    readonly era: AuthEra;
    readonly request: Promise<readonly HostDirectoryEntry[]>;
  } | null = null;
  /**
   * The credential generation of the most recent COMMITTED outcome - the
   * ordering half of the commit guard. The era fences answer "may this
   * credential's observation be believed at all"; this watermark answers "has
   * a NEWER credential's observation already landed". Without it, commits are
   * last-write-wins across generations: a `hosts` read issued before a
   * same-user rotation, resolving after the post-rotation refresh has already
   * committed, would overwrite the newer list with the older one (the
   * generation counter only ever grows, which is what makes this a total
   * order worth fencing on).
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
   * The identity the committed `remoteEntries` belong to - the OWNERSHIP half
   * of the retention rule. The `failed` branch keeps the last-known list on
   * the grounds that a network blip should not blank a directory, but that
   * grounds only holds when the list describes the SAME account: after a
   * direct A -> B account switch whose first read under B fails, retaining
   * would keep A's machines visible - and A's selection bindable - under B's
   * signed-in session until a later read succeeds.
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
   * One ordered clock for {@link catchUpAfterHidden}. Each mark, each read's
   * start and each confirmation begun while hidden takes the next number.
   */
  private order = 0;
  /**
   * Sandbox states a verb's answer wrote onto a cached row, by host, with the
   * {@link order} reading when it was noted. A refresh started at or before
   * that reading cannot replace the note; the first one started after it
   * answers for the host and retires it.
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
    this.runnerHost = options.runnerHost;
    this.startNative = options.startNative;
    this.poolEntry = poolHostDirectoryEntry(options.runnerHost.poolBaseUrl);
    this.hasLocalHost = options.runnerHost.hasLocalHost;
    this.lastKnownLocalHostId = this.hasLocalHost
      ? loadPersistedLocalHostId()
      : null;
    this.onRegistryPollTick = options.onRegistryPollTick;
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
   * Initializes the service and RESOLVES ONCE THE REGISTRY HAS ANSWERED.
   *
   * Prefer {@link startSeeded} on any path that paints: this one additionally
   * waits out a `GET /api/v3/hosts` round trip, which is unbounded on a slow
   * network. The two share one implementation and one request - the awaited
   * `refresh()` below JOINS the background one `startSeeded` already issued
   * (`refreshForEra` single-flights by era), so this costs a wait, not a
   * second fetch.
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
   * Initializes the service and resolves as soon as it can ANSWER - which is
   * before the registry has said anything.
   *
   * Subscribes to local host changes via `IRunnerHost.onLocalHostChange` and
   * issues the initial remote fetch WITHOUT waiting for it. Safe to call
   * multiple times - subsequent calls are no-ops.
   *
   * This is what the renderer boot calls, and the reason is measured: the app
   * shell renders `HostRuntimeBootFallback` until `auth.start()` and
   * `directory.start()` both resolve, and those two accounted for 616 ms of
   * the 968 ms to first paint on the production bundle - the cloud round trip
   * being the unbounded half.
   *
   * Nothing that paints needs the listing. The row a launch binds to is the
   * LOCAL host, and it is already present: `onLocalHostChange` replays its
   * cached snapshot synchronously on subscribe, so `localEntry` is populated
   * with no I/O at all. What the listing adds is the REMOTE rows, and this
   * service already models their absence as a first-class state rather than
   * as "zero" - `hasObservedRemoteListing` stays false, `getCardinality()`
   * answers `"unknown"`, `hasSettledFleet()` answers false. That is the exact
   * window a FAILED first fetch has always produced, so every consumer of it
   * already exists and is already correct; this only makes the window happen
   * on the success path too.
   *
   * What makes it safe rather than merely quick is the notification.
   * `performRefresh` emits UNCONDITIONALLY when the observed flag flips,
   * precisely because an empty directory is byte-identical either side of
   * that crossing and the compared emit would swallow it - so consumers hear
   * the listing land whether or not any row moved.
   */
  async startSeeded(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    this.stopPqSignals = observeHostPqKeySignals((signal) => {
      this.applyPqSignalToCachedRows(signal);
    });
    this.hasObservedRemoteListing = false;
    this.hasConcludedRemoteAttempt = false;
    this.concludedUnderIdentity = null;
    this.concludedAsFailure = false;
    this.native = this.startNative?.(this) ?? null;
    // BEFORE the first refresh: the very first launch after the upgrade that
    // introduced the persisted key has nothing stored, and that launch is
    // exactly the reinstall this guard exists for - the host is down, so no
    // snapshot will seed it either. The shell's pid metadata is the one source
    // that still answers in that window. A shell without a local host (web,
    // mobile, a `none` desktop launch) is not asked at all: nothing of its own
    // exists to neutralise.
    if (this.hasLocalHost) {
      await this.seedLocalHostIdFromShell();
    }
    // The seed introduced an await BEFORE the subscription exists, so a
    // provider that unmounts or swaps its runner mid-flight can call
    // `dispose()` while nothing is registered yet. Without this recheck
    // `start()` would resume onto a disposed service and install a local-host
    // listener that no `dispose()` will ever remove - an orphan dispatching
    // stale callbacks for the life of the page. The later stopped-state guard
    // sits after the remote refresh, too far in to prevent that.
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
    // Issued, not awaited. See this method's doc for why nothing that paints
    // needs it.
    //
    // The `.catch` is DEFENCE, not a live path: `fetchRemoteOutcome` already
    // collapses every fetcher rejection into `{ kind: "failed" }`, so nothing
    // reaches it today. It is here for a future edit that lets one through -
    // on the awaited path such a rejection propagates into the runtime
    // provider's startup `try`, which logs `startup failed` and disposes auth,
    // the runtime and this service, so a directory fetch that threw took the
    // whole host runtime down with it. No test pins this, and the attempt is
    // recorded in `host-directory-service-seeded-start.test.ts`: the property
    // holds by construction (the `void`), which is a different claim from the
    // one this `catch` makes, and no ablation of the catch itself can go red.
    void this.refresh("registry-directory:cold-start")
      .then(() => {
        // Replaces a diagnostic this change would otherwise have deleted.
        // `[host-runtime] startup complete` logs `hostCardinality` at info,
        // and now reports `"unknown"` every time - truthfully, since the
        // listing is still in flight when boot completes, but uselessly. The
        // real answer arrives here instead, at the same level, so a field
        // report still says how many hosts the account had.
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
    this.remoteEntries = entries;
    this.rowsAreRemembered = true;
    this.lastCommitIdentity = identity;
    this.emitIfSnapshotChanged();
  }

  /**
   * Whether a computer's absence, or an "offline" beside its name, says
   * nothing yet: a shell with no local host whose registry has not answered.
   */
  awaitsFirstListing(): boolean {
    return !this.hasLocalHost && !this.hasObservedRemoteListing;
  }

  list(): Promise<readonly HostDirectoryEntry[]> {
    return Promise.resolve(this.snapshot());
  }

  /**
   * This machine's own local host id as the directory knows it: seeded from
   * the shell's durable pid metadata, then adopted from every local snapshot.
   * `null` only on a machine whose local host has never announced itself.
   *
   * In-memory ON PURPOSE. `persistLocalHostId` swallows write failures by
   * design (a blocked quota must never break selection), so a consumer that
   * re-read storage would see `null` on a machine that is very much running a
   * host - and the local-boot gate that reads this would then decide the
   * wrong thing about provisioning it.
   */
  getLocalHostId(): string | null {
    return this.lastKnownLocalHostId;
  }

  /**
   * Refresh the merged directory, coalescing concurrent callers.
   *
   * ERA-SCOPED, at every point that needs it — and needing it at more than one
   * point is the lesson. `AuthService.fetchRegisteredHosts` is bearer-keyed,
   * but this memo sits ABOVE it and returned before that key was ever
   * consulted: an account switch while A's poll was pending joined B's
   * mandatory refresh to A's promise, and A's hosts were committed into B's
   * long-lived directory.
   *
   * Keying this memo alone does not close it either. A refresh that STARTED
   * legally under A can still resolve after the switch, and `performRefresh`
   * writes `remoteEntries` and reconciles the selection unconditionally — so
   * the commit is guarded separately, inside `performRefresh`.
   *
   * The invariant, stated once because it keeps being rediscovered one layer
   * at a time: **an identity guard belongs at every layer that MEMOIZES,
   * FETCHES or COMMITS — and all of them must be guarding on the SAME value.**
   * Guarding each layer against its own ambient read is what produced four
   * consecutive fixes that were individually correct and jointly useless: the
   * memo asked one source, the commit asked another, and the fetch asked a
   * third. They now all take the era from one place, `refreshForEra`.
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
   * Refresh on behalf of an EXPLICITLY NAMED credential era.
   *
   * The context-change path must use this, not `refresh()`. An era assembled
   * from the ambient accessors during an auth emission is not one era: the
   * emission is synchronous, and the fields it names are updated by different
   * objects, so a refresh built that way gets some of its answer from after
   * the transition and some from before it. Every round of this bug has been
   * one more field caught on the wrong side of that line.
   *
   * The era passed here is captured once, at the emission, from committed
   * state — and it is then used for ALL FOUR decisions this refresh makes:
   * whether to join an in-flight request, which credential the fetch may run
   * under, whether the result may be committed, and whether a clearing result
   * may be believed. One value for four decisions is the property; they were
   * previously four reads that could disagree.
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
    // Keyed by the WHOLE era, not just the identity: a request issued before a
    // same-user rotation is answering for a credential this caller no longer
    // holds, and joining it is how a caller inherits somebody else's 401.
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
      startedAt,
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
   * Called on credential rotation: the pending request carries the OLD bearer,
   * so joining it hands a caller an answer the new credential never asked for
   * — and if that answer is a 401, a clear. Losing the coalescing here costs
   * one request.
   *
   * Emits the refresh state for the same reason the request's own `finally`
   * does: this is the other way `isRefreshing()` goes false, and the manual
   * Refresh affordance is driven by that subscription alone - without the
   * emit it stays locked in its pending state until the orphaned request
   * happens to settle.
   */
  invalidateInFlightRefresh(): void {
    this.noteEra();
    this.refreshInFlight = null;
    this.emitRefreshState();
    // A waiter on the retired read moves to the current one.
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
   * An era change is a mark, taken before the directory does anything else in
   * the new era: every entry that reads the era (a read's start, its settle,
   * a retirement, a confirmation's check) notes it first. So no read started
   * before a rotation or an identity change satisfies a check made after it,
   * whatever order a settle, a retirement and a wake run in.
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
   * Whether a registry fetch is in flight right now - a manual one or the
   * background poll, since `refresh()` coalesces both onto one request. Drives
   * the manual-refresh affordance's pending state on the readiness surfaces
   * that offer it.
   */
  isRefreshing(): boolean {
    return this.refreshInFlight !== null;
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
    return this.currentSnapshot().byId.get(hostId) ?? null;
  }

  private observedPid: number | null = null;
  private endpointSeq = 0;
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
    const local = this.localEntry;
    if (local === null) return null;
    // The process snapshot proves locality; only the registry names its owner.
    const twin = this.remoteEntries.find(
      (entry) => entry.hostId === local.hostId,
    );
    return { ...local, owner: twin?.owner ?? null };
  }

  /**
   * Resolves the host that should auto-bind when no explicit selection has
   * been made yet.
   *
   * Rules:
   *   - If a local-kind entry exists (desktop path), prefer it. A live local
   *     snapshot always publishes a websocket URL and `available` status, so
   *     this is already the "dialable local first" answer.
   *   - Else, if the merged directory has exactly one entry, return it.
   *   - Else, return `null` - the zero/many mobile paths require an
   *     explicit user gesture before binding.
   *
   * The `null` for a many-entry directory is a RULE, not a gap: falling
   * through to the first remote silently bound a host the user never picked.
   *
   * NOTHING in this class consumes this any more (redesign P1.2): "which
   * host should this app be on" is the authority's derivation, and "where
   * does an already-bound window go when its host dies" is the failover
   * engine's (P1.3). It survives as a directory READ - the shape of the
   * merged directory, answered in one place - for the surfaces that ask it.
   */
  getDefaultEntry(): HostDirectoryEntry | null {
    const local = this.getLocalEntry();
    if (local !== null) {
      return local;
    }
    const entries = this.snapshot();
    if (entries.length === 1) {
      return entries[0];
    }
    return null;
  }

  /**
   * Returns the cardinality of the merged directory.
   *
   * The host-readiness controller consumes this as `hasMobileNoHost`, which
   * resolves to the `mobile-no-host` readiness kind and its no-host guidance
   * surface. Consumers can alternatively compute the counts from `list()`;
   * this helper centralises the mapping - and the `unknown` distinction,
   * which `list()` cannot express at all.
   *
   * `unknown` is NOT "zero, provisionally". An empty merged directory means
   * "you have no hosts" only once a registry listing has actually been seen
   * (`hasObservedRemoteListing`); before that it means nobody has managed to
   * ask. On a relay-only shell the difference is the whole surface: reporting
   * `zero` while the first fetch had failed (or ran without a bearer) told a
   * user with a live, registered Mac to go connect a host, until the next 15s
   * poll quietly replaced the screen.
   */
  getCardinality(): "unknown" | "zero" | "one" | "many" {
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
   * Whether the fleet this directory reports is one the REGISTRY has actually
   * answered for - so a caller can tell "not in the list" apart from "nobody
   * has managed to ask".
   *
   * The rows alone cannot say. A snapshot is `localEntry` + `remoteEntries`, so
   * on any machine running a local host it is non-empty from the first local
   * snapshot onward, long before - or entirely without - a registry listing. A
   * `failed` first fetch therefore yields a perfectly ordinary-looking
   * LOCAL-ONLY snapshot, and absence from THAT means the registry was never
   * reached. Emptiness is no substitute: on desktop it is nearly unreachable,
   * so a caller guarding on it would read every remote host as departed.
   *
   * `signed-out` clears this with the entries (see `hasObservedRemoteListing`),
   * because it is the fetcher reporting it had no bearer to ask WITH - a race
   * on a shell whose auth is still settling, not an answer.
   *
   * A caller pairs this with the rows it already renders from. Those can be a
   * beat behind the flag, so this is for decisions a stale pairing merely
   * DELAYS - withholding a probe until the next snapshot. Anything that
   * destroys state on absence needs the fleet and the flag read together, which
   * this deliberately does not offer.
   */
  hasSettledFleet(): boolean {
    return this.hasObservedRemoteListing;
  }

  /**
   * Every host the account is known to have, or `null` while
   * {@link hasSettledFleet} is false: before the registry has answered, the
   * rows are a local-only snapshot that cannot say which other machines exist.
   * The flag and the rows are read together here, so a caller asking "is every
   * machine accounted for" never pairs one listing with another's flag.
   */
  knownHostIds(): readonly string[] | null {
    if (!this.hasObservedRemoteListing) return null;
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
    return this.hasObservedRemoteListing &&
      this.lastCommitIdentity === this.authContextId()
      ? this.snapshot()
      : null;
  }

  /**
   * Whether an attempt to read the registry has FINISHED under the current
   * identity, whatever it said - see {@link hasConcludedRemoteAttempt}.
   *
   * The identity half is enforced here rather than assumed: the flag and the
   * identity it was set under are read together (see
   * {@link concludedUnderIdentity}), so an account switch re-arms the answer
   * immediately instead of letting the previous account's conclusion stand
   * until the new one's first outcome lands.
   *
   * The question a surface asks before it stands aside for a start in
   * progress, and deliberately NOT {@link hasSettledFleet}. That one is about
   * the fleet's CONTENTS, so it stays false for the whole of an outage the
   * registry is never reached in, and a wait gated on it lasts as long as the
   * outage. This ends the wait at the first conclusion; what happens after is
   * the caller's own verdict to narrate.
   *
   * Like its sibling, this is for decisions a stale answer merely DELAYS. It
   * is a weaker claim than `hasSettledFleet()` in every state (a delivered
   * listing is also a concluded attempt), never a stronger one, so no caller
   * can read membership out of it.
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
    this.publishedNative = null;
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
    // When the shell polls the registry for the whole app - desktop's main
    // process does, so N windows make ONE `GET /api/v3/hosts` instead of N -
    // this window arms no timer at all and rides the push instead. When it
    // does not (browser/dev, the single-window topology D16 names, and every
    // test shell), the interval below is still THE app's one liveness timer,
    // exactly as before.
    //
    // Deliberately not "both": arming the interval as a safety net alongside
    // the push would recreate the twin timer F22 exists to collapse, and it
    // would do it invisibly, because two sources of the same refresh look
    // identical from every consumer downstream.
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
   * Rides the shell's registry cadence when it has one. Returns whether it
   * took ownership, so the caller knows not to arm a second source.
   *
   * A push drives the SAME two things the interval drives, through the same
   * paths: `refresh()`, whose projection and emit gate are untouched by this
   * change, and `onRegistryPollTick()`, which INVALIDATES the registry query
   * rather than seeding it. Seeding is what the pushed rows might seem to
   * enable, and it stays wrong for a reason this move strengthens rather than
   * weakens: that query reaches the registry through
   * `AuthService.fetchRegisteredHosts(era)`, whose issue-time credential fence
   * exists to refuse a fetch whose bearer belongs to a different era - and
   * these rows were fetched with the SHELL's bearer, one process over.
   * Invalidating lets it refetch through its own fence, and costs nothing when
   * nothing is observing.
   *
   * The account fence: a push carries the identity it was FETCHED under, and a
   * window showing another account drops it. Same key on both sides - a user
   * id - because a main-process generation counter means nothing here.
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
      // HIDDEN WINDOWS DO NOT REFETCH ON A PUSH, the same rule the timer path
      // applies to its own tick. Riding pushes returned from `start()` before
      // `visibilityDocument` was ever assigned, so `isDocumentHidden()` was
      // permanently false on desktop and every background window issued its
      // own `GET /api/v3/hosts` on each of main's 60 s ticks - the very fetch
      // the removed per-window timer used to skip. The push is remembered and
      // acted on when the window next becomes visible.
      if (!isDocumentVisible()) {
        this.markMissedWhileHidden();
        this.pushSkippedThrough = this.latestMark;
        return;
      }
      this.refreshRegistry("ring");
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
   * (Re)arms the poll timer from now. Called on initial setup and again on
   * every visibility resume, so a tab that was hidden gets a fresh
   * `HOST_DIRECTORY_REFRESH_POLL_MS` window from the moment it resumes
   * instead of also firing whatever tick was already scheduled seconds
   * later.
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
    hosts: readonly HostListItem[],
  ): (() => void) | null {
    if (
      !this.started ||
      era.identity === null ||
      !this.isCurrentEra(era) ||
      (this.publishedNative !== null && read <= this.publishedNative.read)
    )
      return null;
    const entries = hosts.map((item) =>
      hostListItemToDirectoryEntry(item, this.runnerHost.relayBaseUrl),
    );
    this.publishedNative = { era, read };
    rememberHosts(era.identity, hosts);
    const staged = this.stageCommittedOutcome(era, read, {
      kind: "hosts-in-fleet",
      entries,
    });
    return () => {
      if (
        !this.started ||
        this.publishedNative === null ||
        this.publishedNative.read !== read ||
        !this.isCurrentEra(era)
      )
        return;
      this.releaseCommittedOutcome("hosts-in-fleet", staged);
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
   * On `failed`, retains the last-known `remoteEntries` and does not
   * re-resolve the bound row - a transient blip must never unbind an active
   * remote selection (T20 / audit P4). `signed-out` clears remotes exactly
   * as a successful empty `hosts` result would.
   */
  private async performRefresh(
    era: AuthEra,
    startedAt: number,
    read: DirectoryRead,
  ): Promise<readonly HostDirectoryEntry[]> {
    // The era goes DOWN to the fetcher, not just into the guards below. A
    // guard can only decide whether to keep an answer; the fetcher is the
    // only layer that can decide which credential the question is asked with,
    // and asking with the wrong one is the failure the guards kept failing to
    // catch — the answer that comes back is perfectly valid, just for someone
    // else.
    const request = this.fetchRemoteOutcome(era, read);
    // A refresh may have joined Settings after a newer fleet response arrived.
    // Compare the start of the underlying request dispatched or joined for this era.
    const issued = this.native?.pendingRead(era);
    const outcome = await request;
    if (issued !== undefined) await this.native?.ready;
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
    return this.commitListing(era, issued ?? startedAt, outcome);
  }

  private stageCommittedOutcome(
    era: AuthEra,
    startedAt: number,
    outcome: RemoteHostFetchOutcome,
  ): {
    readonly fleetStep: FleetStep;
    readonly observedBefore: boolean;
    readonly concludedBefore: boolean;
    readonly failedBefore: boolean;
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
    const listed =
      outcome.kind === "hosts" || outcome.kind === "hosts-in-fleet";
    this.remoteEntries = this.keepAnsweredSandboxNotes(
      listed ? [...outcome.entries] : [],
      era.identity,
      startedAt,
    );
    // Tracks BOTH directions. `signed-out` un-observes the listing it once
    // saw: it clears `remoteEntries` without the registry having said a word,
    // so a bearer that rotates out from under a directory holding host A left
    // the historical flag standing and turned the clear into the claim "you
    // own no hosts" - the same lie the unknown state exists to prevent, just
    // reached from the other side.
    const observedBefore = this.hasObservedRemoteListing;
    // Captured THROUGH the scoping, like the failed arm's: an identity switch
    // re-arms the answer without any outcome committing, so the raw flag can
    // sit at `true` across a transition this commit is the conclusion of.
    const concludedBefore = this.hasConcludedDiscovery();
    const failedBefore = this.hasFailedDiscovery();
    this.hasObservedRemoteListing = listed;
    const fleetStep = this.fleetStepFor(
      outcome,
      previousRemoteIds,
      concludedBefore,
      failedBefore,
    );
    // Tracked with the listing flag and cleared by the same outcome: a
    // `signed-out` is the fetcher saying it had no bearer to ask WITH, so
    // nothing was asked and nothing concluded. Only the `failed` arm below
    // makes the two disagree.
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
    return {
      fleetStep,
      observedBefore,
      concludedBefore,
      failedBefore,
    };
  }

  private releaseCommittedOutcome(
    outcomeKind: RemoteHostFetchOutcome["kind"],
    staged: {
      readonly observedBefore: boolean;
      readonly concludedBefore: boolean;
      readonly failedBefore: boolean;
    },
  ): void {
    // The conclusion flag crosses on its own schedule, and the snapshot compare
    // cannot see it. Two empty listings either side of an account switch are
    // byte-identical rows with an identical observed flag, while the SCOPED
    // answer goes false -> true because the new identity's own attempt has now
    // concluded - so the compared emit would swallow the one notification its
    // subscribers exist to receive. Same rule and same reason as the failed
    // arm's emit: a flag nobody is told about is a flag no subscriber can act
    // on.
    const observedChanged =
      staged.observedBefore !== this.hasObservedRemoteListing;
    const concludedChanged =
      staged.concludedBefore !== this.hasConcludedDiscovery();
    // The failure flag crosses at commit too when a held listing ends it, and
    // over unchanged rows the snapshot compare would swallow that as well:
    // the card reads the flag on emit, so it would stay up over a list that
    // loaded.
    const failedChanged = staged.failedBefore !== this.hasFailedDiscovery();
    if (observedChanged || concludedChanged || failedChanged) {
      // Crossing between "unknown" and "zero" changes `getCardinality()`'s
      // answer while an EMPTY directory stays byte-for-byte identical either
      // way - so the snapshot compare below would swallow the one emit that
      // redraws the readiness gate.
      this.emit();
    } else {
      // Emit only when the merged snapshot actually changed. The 60s registry
      // poll lands here on every tick; an unconditional emit made every
      // `onChange` consumer (17 query call sites) re-render/refetch app-wide
      // each tick even when nothing changed.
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
    startedAt: number,
    outcome: RemoteHostFetchOutcome,
  ): Promise<readonly HostDirectoryEntry[]> {
    const staged = this.stageCommittedOutcome(era, startedAt, outcome);
    // A directory poll can be the first evidence of a new registration or
    // removal, including a sandbox whose destruction finished asynchronously.
    // The authority needs both changes to keep its fleet current.
    if (staged.fleetStep !== "held") {
      await this.takeFleetStep(era, staged.fleetStep);
    }
    if (this.hasLocalHost) await this.reseedLocalHostIdIfUnknown();
    this.releaseCommittedOutcome(outcome.kind, staged);
    return this.snapshot();
  }

  /**
   * Whether `performRefresh` must drop this outcome without committing it:
   * nothing was asked, or the answer belongs to a superseded identity,
   * credential or commit. Split out of `performRefresh` for the complexity
   * budget; every arm is a fence, and the caller returns the snapshot.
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
    // THE COMMIT GUARD. Everything below mutates a long-lived, app-wide object:
    // `remoteEntries`, the selection, the emit every consumer refetches on. A
    // read issued for account A must not write any of it after the user has
    // become account B — that is how A's machines appeared in B's directory,
    // and how a 401 earned by A's expired bearer cleared the list B had just
    // legitimately loaded.
    //
    // Discarding is the whole action: the switch itself triggers a fresh
    // refresh under the new identity, so there is nothing to salvage here and
    // nothing waiting on this write.
    // A CLEARING outcome is destructive, and a user-id fence cannot see the
    // case that produces it: a same-user bearer rotation. The old credential's
    // poll 401s, comes back `signed-out`, and the user id still matches — so
    // an expired token empties a directory the new token had just filled.
    //
    // Constructive commits stay fenced by user (a rotation mid-flight still
    // describes the right account's hosts); destructive ones additionally
    // require the credential that OBSERVED the failure to still be current.
    // Constructive commits are additionally ORDERED by the generation
    // watermark further down - believable is not the same as allowed to
    // overwrite something newer.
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
    // The ORDERING fence, completing the era fences above. A constructive
    // read issued under a superseded credential is still ALLOWED to commit -
    // it describes the right account's hosts, and discarding it outright
    // would trade a valid answer for a stale directory until the next poll.
    // What it must not do is land ON TOP of a commit a newer credential
    // already made: the reorder (old read resolving after the post-rotation
    // refresh committed) would silently replace the newer list with the
    // older one - resurrecting stale connectivity, or dropping a host
    // registered between the two reads - until the next poll happened by.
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
   * What this commit asks of the selection authority's fleet.
   *
   * On a shell with no local host the window narrator reads the discovery
   * conclusion against that fleet, and reads it on any render, not only on an
   * emit. So a listing that would conclude discovery there concludes it only
   * once a fleet refresh it triggered has settled; until then the narrator
   * would read "concluded" over an empty fleet as "No host is available".
   * That holds whether or not the listing moves membership: a newer era
   * listing the same hosts is no evidence the authority has the fleet, and an
   * older era's held refresh does not conclude for it (see
   * {@link concludeAfterFleetRefresh}).
   *
   * A `hosts-in-fleet` listing is `held`: the runner host acknowledged that
   * the fleet already stands on this very listing, which is the answer a
   * refresh would bring, so none is asked for and the listing concludes on
   * its own (see {@link settleFleetOnListing}). The acknowledgement is this
   * commit's alone; the next listing brings its own or none.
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

  /**
   * Carries out {@link fleetStepFor}'s answer: a held conclusion awaits its
   * refresh, a plain request runs behind the commit, and a `held` listing
   * settles the fleet marks on itself.
   */
  private async takeFleetStep(era: AuthEra, step: FleetStep): Promise<void> {
    if (step === "hold-conclusion") {
      await this.requestFleet(era, true);
    } else if (step === "request") {
      void this.requestFleet(era, false);
    }
  }

  /**
   * What a `held` listing does to the fleet marks, in place of the refresh it
   * did not need: the fleet is not stale, and any refresh still in flight is
   * retired, because whatever it brings back - an `unavailable` from a read
   * that failed included - describes the fleet no better than this listing
   * already proved it. The conclusion and failure flags are the caller's.
   */
  private settleFleetOnListing(): void {
    this.fleetRequestSequence += 1;
    this.staleFleet = null;
  }

  /**
   * Every fleet refresh this directory requests, held or not, and what its
   * outcome does - one rule in one place, so no path can ignore an
   * `unavailable` and leave the fleet stale with nothing re-asking.
   *
   * The outcome applies only while this is still the newest fleet request,
   * nothing has withdrawn the listing, and the identity is unchanged (see
   * {@link fleetRequestSequence}). A newer request - a newer era's own hold,
   * or a later membership change - owns the answer instead; a later commit
   * that requests nothing does not, so its read's `unavailable` still marks
   * the fleet stale. `superseded` applies nothing: nothing current came of
   * the read, and whichever era is current holds or requests its own.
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
   * Drops what a previous account left in this directory - its rows and its
   * observed-listing flag (see the failed arm's note on why both) - when they
   * were committed under an identity other than `era`'s, which the caller has
   * proven current. Touches no conclusion flag: dropping is not an outcome,
   * it clears the foreign list without claiming the registry said "empty".
   * Returns whether anything was dropped; the caller decides the emit.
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
    this.rowsAreRemembered = false;
    this.lastCommitIdentity = null;
    this.hasObservedRemoteListing = false;
    if (this.publishedNative?.era.identity !== era.identity) {
      this.publishedNative = null;
    }
    return true;
  }

  /**
   * The `failed` arm of `performRefresh`, split out for the complexity
   * budget: retention is only safe for the same identity, so a foreign
   * residue (rows OR a foreign observed-listing flag) is dropped rather than
   * retained, with the emit choice mirroring the commit path's
   * flag-flip rule.
   */
  private retainOrDropAfterFailedRefresh(
    era: AuthEra,
  ): readonly HostDirectoryEntry[] {
    // Retention is only safe for the SAME identity. The era fence above has
    // already proven `era.identity` is the CURRENT identity, so a mismatch
    // here means the retained list was committed by a previous account:
    // keeping it would show (and keep bindable) A's machines under B's
    // session until some later read succeeds. Dropping is not a genuine
    // outcome - it clears the foreign list without claiming the registry
    // said "empty".
    //
    // A previous account leaves behind TWO pieces of state, and the rows are
    // only one of them: it also leaves the record that the registry has been
    // read (`hasObservedRemoteListing`), which is what makes an empty merged
    // directory mean "you own no hosts" rather than "nobody has managed to
    // ask" (see `getCardinality`). Keying this branch on the rows alone
    // misses the account that legitimately owned NO hosts - it committed an
    // empty listing, so there is nothing to drop and the branch never ran,
    // and its observation went on answering `zero` for the next account. The
    // condition is therefore identity plus EITHER residue.
    // A FAILED FETCH IS STILL A CONCLUSION, and this is the one place the two
    // flags part company. The era fence above has already proven `era.identity`
    // is the current identity, so the attempt that just failed was made under
    // it: the question was put and did not come back. The registry's CONTENTS
    // stay unknown (`hasObservedRemoteListing` is untouched below, in both
    // branches), but "has anyone finished asking" is now yes - which is what
    // lets a surface stop waiting and narrate the failure instead of holding a
    // start-in-progress over an outage that may never end.
    // Compared THROUGH the scoping, not against the raw flag: a `true` left
    // standing by a previous account is not a conclusion this identity has
    // seen, so the crossing it would otherwise swallow is a real one.
    const concludedBefore = this.hasConcludedDiscovery();
    const failedBefore = this.hasFailedDiscovery();
    this.hasConcludedRemoteAttempt = true;
    this.concludedUnderIdentity = era.identity;
    this.concludedAsFailure = true;
    const foreignObservedListing =
      this.lastCommitIdentity !== era.identity && this.hasObservedRemoteListing;
    if (this.dropForeignResidue(era)) {
      // Un-observing moves `getCardinality()` between its unknown and zero
      // answers over a directory that is empty EITHER WAY, so the snapshot
      // compare would swallow the one emit that redraws the readiness gate -
      // the same reason the commit path emits unconditionally when the flag
      // flips.
      //
      // `concludedBefore` is DOCUMENTARY here, not load-bearing, and a mutation
      // probe proved it: removing it leaves the suite green. `remoteEntries` is
      // written in exactly two places and the committing one sets
      // `hasObservedRemoteListing` from the same outcome, so non-empty rows
      // imply an observed listing - and the outer condition's other disjunct IS
      // `foreignObservedListing`, which makes the unconditional arm the only
      // reachable one. This branch therefore always announces the conclusion
      // crossing it makes, today, by implication.
      //
      // It stays because an implication drawn from two distant assignments is
      // not a rule a future edit can see. The rule this surface's subscribers
      // depend on is the one the arm below states: a flag nobody is told about
      // is a flag no subscriber can act on. Same convention as the `hosts`
      // check further up - stated so an edit has to keep it, with no test
      // pinning it, because no mutation of it can go red.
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
    // The retain path changes no row by construction, so the compared emit
    // would swallow the one crossing that matters: a first attempt concluding
    // in failure. Same reasoning as the commit path's unconditional emit on the
    // observed flip - and gated on the FLIP, never on the outcome, because
    // every later poll tick lands here too and an unconditional emit would fan
    // a failed 60s poll out to every consumer of the snapshot. The failure flag
    // crossing (a good listing, then a failed poll) is the same kind of flip.
    if (!concludedBefore || !failedBefore) {
      this.emit();
    }
    return this.snapshot();
  }

  /**
   * Runs the fetcher, collapsing a REJECTED fetcher promise into the same
   * `failed` outcome a well-behaved fetcher returns. Without this a throwing
   * fetcher (a rejected IPC bridge call) would reject `refresh()` - and,
   * through `start()`'s await, tear down the whole host runtime with no
   * retry - instead of taking the designed retain-last-known path
   * (T20 / audit P4).
   *
   * A fetcher that REFUSES the era — the credential it holds belongs to a
   * different one — answers `not-asked` (the auth-bound fetcher catches its
   * own refusal). A refusal to ask is not an answer about the account's
   * hosts, so it must not clear them, nor conclude discovery as a failure;
   * the era that superseded this one issues its own refresh regardless. A
   * refusal that still escapes as a throw lands here as `failed`.
   */
  private async fetchRemoteOutcome(
    era: AuthEra,
    read: DirectoryRead,
  ): Promise<RemoteHostFetchOutcome> {
    try {
      return await this.remoteFetcher(era, read);
    } catch (error) {
      appLogger.warn("[host-directory] remote fetcher threw", {
        error: describeLogError(error),
      });
      return { kind: "failed" };
    }
  }

  /**
   * Re-attempt the shell seed while this machine's id is still UNKNOWN.
   *
   * `start()` asks exactly once, and the ask can come back `null` for reasons
   * that are all transient: the query is `retry: false` over an IPC boundary,
   * its result is cacheable for a minute, and on a fresh profile there is no
   * persisted value to fall back to. A single `null` used to be permanent for
   * the session - and a null id is not a harmless gap.
   *
   * It decides whether `snapshot()` recognises the registry's twin of THIS
   * machine. Unrecognised, the twin is published as-is: `kind: "remote"` with
   * the relay URL and whatever its presence lease says. Right after the host
   * was down - which is exactly when this matters - that lease reads expired,
   * so this machine's own row appears as a remote host marked `unavailable`,
   * which `useHostReachability` reports as `unreachable` and every chat owned
   * by it locks to a published copy. Both protections miss it: the
   * empty-directory arm because the directory is not empty, and the
   * booting-local arm because the row is not `kind: "local"`. Worse, that row
   * is relay-DIALABLE, so selection can bind our own machine through the relay
   * and disable the local provisioning lifecycle (see `lastKnownLocalHostId`).
   *
   * Cheap and self-retiring: it runs only while the id is unknown, on a poll
   * that is already happening, and stops for good on the first answer.
   */
  private async reseedLocalHostIdIfUnknown(): Promise<void> {
    if (!this.hasLocalHost || this.lastKnownLocalHostId !== null) {
      return;
    }
    await this.seedLocalHostIdFromShell();
  }

  /**
   * The shell's answer WINS over the persisted one whenever it has one.
   *
   * Consulting the shell only when the cache was empty made the persisted value
   * authoritative, and it is not: the host can be re-enrolled while the
   * renderer is not running, leaving a stale id behind. On the next launch that
   * stale value would neutralise an obsolete twin while THIS machine's current
   * registry entry stayed remote-kind - relay-dialable and auto-selectable -
   * which is the exact failure this seed exists to prevent, just pointed at a
   * different id.
   *
   * The persisted value survives only as the fallback for a shell that cannot
   * answer (web/mobile, or a machine that has never enrolled).
   *
   * Best-effort throughout: a shell that throws must not stop the directory
   * from starting. Failing closed here would trade a mislabelled row for an app
   * that lists no hosts at all.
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
    // THE SEED PATH IS A STATE CHANGE AND HAS TO SAY SO. `snapshot()` reads
    // `lastKnownLocalHostId` to neutralise this machine's registry twin into a
    // `bootingLocalEntry`, so adopting an id here changes what every listener
    // would compute - and this is the one caller of `adoptLocalHostId` with no
    // emit behind it (`onLocalHostChange` emits immediately after its own
    // call). Without this, the durable id could move from null to a real id
    // with nobody told, which `emit`'s own doc already promises cannot happen
    // for a re-enrollment.
    this.emit();
    appLogger.debug("[host-directory] seeded local host id from shell", {
      hostId,
    });
  }

  /**
   * The ONE place `lastKnownLocalHostId` moves from one id to another, for
   * both movers - the shell seed at start and a live snapshot re-enrollment.
   *
   * A re-enrollment does not just change which row `snapshot()` neutralises;
   * every other holder of the OLD id is now pointing at an obsolete twin that
   * the registry may keep listing as a remote-kind, relay-dialable row.
   * Updating only the field left every OTHER holder of the old id pointing at
   * that obsolete row: the app strands on a dead relay target with the local
   * Retry path disabled - the exact lockout the id tracking exists to
   * prevent. So the holders migrate with the id: "this machine" follows the
   * machine.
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
    // The Settings viewing scope is a holder too. A pin of this machine's
    // OLD id would keep Settings administering the dead registry twin (and
    // read `vanished` once the twin deregisters). A genuine remote pin never
    // matches `previous`, so it is left alone.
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
      order: this.runnerHost.nativeHostListings?.started() ?? this.order,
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
  ): readonly HostDirectoryEntry[] {
    let next = entries;
    for (const [hostId, note] of this.answeredSandboxNotes) {
      if (note.order < startedAt || note.identity !== identity) {
        this.answeredSandboxNotes.delete(hostId);
        continue;
      }
      next = rewriteAnsweredSandboxEntries(next, hostId, note.state);
    }
    return next;
  }

  /** The currently published entries, for synchronous action guards. */
  snapshot(): readonly HostDirectoryEntry[] {
    return this.currentSnapshot().entries;
  }

  private currentSnapshot(): {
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
      return cached;
    }
    const entries: HostDirectoryEntry[] = [];
    const byId = new Map<string, HostDirectoryEntry>();
    const local = this.getLocalEntry();
    if (local !== null) {
      entries.push(local);
      byId.set(local.hostId, local);
    }
    for (const entry of this.remoteEntries) {
      if (byId.has(entry.hostId)) {
        continue;
      }
      // This machine's own host id is served exclusively by the local arm.
      // While the local host is down/booting the registry twin is the only
      // entry carrying it, and it is remote-kind and relay-dialed. Present it
      // as a non-dialable LOCAL entry instead of dropping it, so the id stays
      // resolvable for selection while nothing can dial it through the relay
      // (see `lastKnownLocalHostId`).
      const projected =
        entry.hostId === this.lastKnownLocalHostId
          ? bootingLocalEntry(entry)
          : entry;
      entries.push(projected);
      byId.set(entry.hostId, projected);
    }
    const snapshot = {
      local: this.localEntry,
      remote: this.remoteEntries,
      lastKnownLocalHostId: this.lastKnownLocalHostId,
      entries,
      byId,
    };
    this.snapshotCache = snapshot;
    return snapshot;
  }

  private emit(): void {
    const snapshot = this.snapshot();
    this.lastEmittedSnapshot = snapshot;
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
   * Poll-path emit: skips the fan-out when the snapshot is value-equal to the
   * last one emitted. Every non-poll mutation (local host change, selection,
   * re-enrollment) still emits unconditionally and refreshes the baseline, so
   * a change landing between two polls can never be swallowed.
   */
  private emitIfSnapshotChanged(): void {
    if (
      this.lastEmittedSnapshot !== null &&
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
  // Index access is in-bounds for both arrays under the length check above.
  return a.every((entry, index) => hostDirectoryEntryEquals(entry, b[index]));
}

/**
 * Rewrites the registry's view of THIS machine into the local, not-yet-dialable
 * entry the local arm will publish once the host is up.
 *
 * `websocketUrl: null` is what makes it safe: `isHostDialable()` refuses it, so
 * no transport - app-wide or per-tab - can reach for the relay against our own
 * host. `kind: "local"` is what makes it useful: the readiness controller keeps
 * `localTarget` true, so the local provisioning lifecycle stays armed and the
 * surface offers the loading/Retry card instead of the dead-end one.
 *
 * The registry's label/version are kept: they are this machine's, and they are
 * the freshest description available while the host is down.
 *
 * `transportDialability` is forced to `not-dialable` rather than carried over
 * from the twin's presence lease. It is the truth about DIALABILITY - nothing
 * can reach this entry - and dialability transitions are an event other
 * surfaces subscribe to: the landing-terminal tombstone recovery bridge fires
 * its pending kill on a `not-dialable -> dialable` edge. Copying the lease's
 * `dialable` would make
 * it fire at boot against an entry with no `websocketUrl` (the mutation
 * rejects), and then see no edge when the real host publishes - stranding the
 * tombstone and leaving the host terminal alive.
 *
 * Written coarsely on purpose: this is a FABRICATED local entry, not a verdict
 * the cloud reached about a machine, so there is no reason to derive. The
 * derivation reads it back as `offline`, which is what "this machine's own host
 * process is down" means - and the comment on `hostUnavailability` says exactly
 * that locality is decided by a direct read of the process, never by a relay.
 *
 * What that `offline` must NOT be read as is "this machine's host is dead". It
 * is produced whenever the local snapshot is merely ABSENT, which covers boot,
 * a restart, and a host busy enough to lose a probe - and on 2026-08-11 it was
 * the row that locked a healthy machine's chats read-only, freshly derived on
 * every relaunch because the registry twin arrives from the cloud before the
 * local snapshot arrives from the shell. `useHostReachability` therefore
 * recognises this entry by its shape (`kind: "local"` with no `websocketUrl` -
 * nothing else in the directory can produce that pair) and reports
 * `host-starting`, the same verdict the empty directory has produced since
 * 2026-07-14 for the same "not published yet" reason.
 */
function bootingLocalEntry(twin: HostDirectoryEntry): LocalHostDirectoryEntry {
  return {
    hostId: twin.hostId,
    label: twin.label,
    kind: "local",
    owner: twin.owner ?? null,
    websocketUrl: null,
    version: twin.version,
    transportDialability: "not-dialable",
  };
}

/**
 * The local host, read DIRECTLY from the running process rather than from any
 * relay verdict — so the coarse bit is written, not derived. A local snapshot
 * exists only when this machine's host is up and serving, which is the whole
 * evidence needed for "dialable".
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
    // Projected from the shell, never assumed. This is the ONE place a
    // `HostAvailability` becomes a `HostTransportDialability`, and it is the
    // seam that keeps `busy` from ever reading as death downstream: the shell
    // used to drop the whole snapshot the moment a probe failed, so the
    // renderer's only two states were "available" and "no entry at all", which
    // is the vocabulary that turned a busy host into a dead one on 2026-08-11.
    //
    // A live snapshot is `available | busy` today, so this is total in
    // practice - written as a projection rather than a hardcoded "dialable" so
    // that widening `LiveHostAvailability` produces the right entry instead of
    // a silent false claim.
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
