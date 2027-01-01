import {
  BASE_COUNT,
  BASE_TOTAL_BYTES,
} from "@traycer/protocol/common/list-check";
import { ListCheckReader } from "@traycer/protocol/common/list-check-reader";
import { listVolume } from "@traycer/protocol/common/list-volume";
import {
  ListReadActivity,
  type ListRead,
} from "@traycer/protocol/common/list-read";
/**
 * Desktop composition of the selection authority's engine ports (P1.1).
 *
 * The engine is transport-agnostic; these four adapters are what main already
 * owns, expressed as the contract's ports:
 *
 *  - {@link DesktopAuthorityIdentitySource} - the auth-session state.
 *  - {@link DesktopHostFleetSource} - the registry list fetch main already
 *    runs for CORS reasons, plus this machine's durable local-host identity.
 *  - {@link DesktopLocalHostOutageSignal} - the `HostController` mutation
 *    lane (D5's expected-outage signal).
 *  - {@link createDesktopLocalHostEnsurePort} - the provisioning controller,
 *    wired but NOT invoked until P1.3.
 *
 * None of them is wire surface: they are constructor inputs to the engine.
 */
import {
  isWithinRelayFuseGrace,
  relayFleetRoute,
  type BlockedHost,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { sameHostStaticKey } from "@traycer-clients/shared/host-client/host-key-pin";
import { sameSignInSession } from "@traycer-clients/shared/auth/jwt-exp";
import type { FleetRefreshOutcome } from "@traycer-clients/shared/platform/runner-host";
import type {
  HostListItem,
  HostListResponse,
} from "@traycer/protocol/host/host-status";
import type {
  AuthorityIdentitySource,
  HostFleetEntry,
  HostFleetRoute,
  HostFleetSnapshot,
  HostFleetSource,
  LocalHostEnsurePort,
  LocalHostOutageSignal,
  SelectionSubscription,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { AuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import type { RegisteredHostsPush } from "../../ipc-contracts/host-types";
import type { DesktopAuthSessionSnapshot } from "../../ipc-contracts/window-types";
import type { HostControllerStatus } from "../host/host-controller-types";
import { readLastKnownLocalHostId } from "../host/local-host-identity";
import {
  directoryLogin,
  readDesktopDirectory,
  registeredHostList,
  type DesktopView,
  type ListTransport,
} from "../host/registered-host-list";
import { appliedLocalHostCapability } from "../host/local-host-capability";
import type {
  IpcDesktopAuthSession,
  IpcHostController,
  IpcHostLifecycle,
} from "../ipc/runner-ipc-bridge";

/**
 * The signed-in identity and the generation the engine uses for fleet membership.
 *
 * The generation increments ONLY when the local USER changes - never on a
 * token rotation or cloud verification. That distinction matters: the auth
 * session emits a change on every credential refresh, and bumping the
 * generation there would wipe every scrap of evidence (sessions, streaks,
 * compat, tombstones) and force every window to re-attach on a routine token
 * refresh. `signing-in` and `signed-out` both collapse to a null key, so
 * signing back in as the same user is one transition out and one back.
 */
export class DesktopAuthorityIdentitySource implements AuthorityIdentitySource {
  private readonly authSession: IpcDesktopAuthSession;
  private identityKey: string | null;
  private generation = 0;
  private readonly listeners = new Set<
    (identity: { identityKey: string | null; generation: number }) => void
  >();
  private readonly onAuthSessionChange: (
    snapshot: DesktopAuthSessionSnapshot,
  ) => void;

  constructor(authSession: IpcDesktopAuthSession) {
    this.authSession = authSession;
    this.identityKey = localSessionUserId(authSession.get());
    this.onAuthSessionChange = (snapshot: DesktopAuthSessionSnapshot) => {
      const nextKey = localSessionUserId(snapshot);
      if (nextKey === this.identityKey) return;
      this.identityKey = nextKey;
      this.generation += 1;
      const identity = this.current();
      for (const listener of Array.from(this.listeners)) {
        listener(identity);
      }
    };
    this.authSession.on("change", this.onAuthSessionChange);
  }

  current(): { identityKey: string | null; generation: number } {
    return { identityKey: this.identityKey, generation: this.generation };
  }

  onChanged(
    listener: (identity: {
      identityKey: string | null;
      generation: number;
    }) => void,
  ): SelectionSubscription {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  dispose(): void {
    this.authSession.off("change", this.onAuthSessionChange);
    this.listeners.clear();
  }
}

/** Local identity survives absent cloud verification, including a cold restore. */
function localSessionUserId(
  snapshot: DesktopAuthSessionSnapshot,
): string | null {
  return snapshot.status === "signed-in" || snapshot.status === "unverified"
    ? (snapshot.profile?.userId ?? null)
    : null;
}

/**
 * One registry answer, with the time of the read that PRODUCED it.
 *
 * `readAtMs` is metadata beside the response, never inside it: the response is
 * the cloud's own body and has no business carrying a reader's clock.
 *
 * The two producers stamp it from the same source, which is what makes the
 * comparison meaningful. A local fetch stamps `now()` when it STARTS - not
 * when it lands, because the question is which read OBSERVED the registry
 * first. A pushed snapshot carries `fetchedAtMs`, which is the local host's
 * clock at its own read: the host runs on THIS machine, so the two stamps come
 * from one clock and are directly comparable. A remote host's clock would not
 * be, and nothing here accepts one.
 */
export interface RegistryRead {
  readonly response: HostListResponse;
  readonly readAtMs: number;
}

/**
 * A registry answer this port did not fetch, with the identity generation the
 * SUBSCRIPTION that produced it was opened under.
 *
 * A stream speaks for one account for its whole life - the serving host bound
 * the subscribing user at subscribe time - so a snapshot that was already in
 * flight when this process changed accounts is A's rows arriving in B's world.
 * Stamping it with the generation current at adoption, as a fetch of our own
 * is stamped, would publish and adopt A's membership as B's. The producer
 * tears its stream down on an identity change; this field is what does not
 * depend on which callback ran first.
 */
export interface PushedRegistryRead extends RegistryRead {
  readonly openedAtGeneration: number;
}

export interface DesktopHostFleetSourceOptions {
  readonly authnBaseUrl: string;
  readonly identity: AuthorityIdentitySource;
  readonly authSession: IpcDesktopAuthSession;
  readonly host: IpcHostLifecycle;
  /** `fetchRegisteredHostsUnpinned` in production; a double in tests. */
  readonly listRegisteredHosts: ListTransport;
  readonly publishRegistryResponse: (push: RegisteredHostsPush) => void;
  /**
   * This machine's clock, for stamping when a registry read started.
   *
   * A port rather than a bare `Date.now()` because the ordering rule it feeds
   * - a read that observed the registry EARLIER never overwrites one that
   * observed it later - is otherwise only testable against wall time.
   */
  readonly now: () => number;
  readonly log: AuthorityLog;
  readonly reportListActivity?: (counts: Record<string, number>) => void;
}

export class DesktopHostFleetSource implements HostFleetSource {
  private readonly checks = new ListCheckReader({
    bytes: BASE_TOTAL_BYTES,
    count: BASE_COUNT,
  });
  private credentialGeneration = 0;
  private readonly activity = new ListReadActivity((counts) =>
    this.options.reportListActivity?.(counts),
  );
  private readonly options: DesktopHostFleetSourceOptions;
  private currentSnapshot: HostFleetSnapshot;
  private revisionCounter = 0;
  private publication: { revision: number; verifiedAt: number | null } = {
    revision: 0,
    verifiedAt: null,
  };
  private view: DesktopView | null = null;
  private rawIds = new Set<string>();
  private blocked: BlockedHost[] = [];
  private readonly status = new Map<string, HostListItem>();
  private observedAt = Number.NEGATIVE_INFINITY;
  private confirming: Promise<void> | null = null;
  private localHostId: string | null = null;
  private refreshSeq = 0;
  private localIdentitySeq = 0;
  private adoptedLocalIdentitySeq = 0;
  private readonly listeners = new Set<(snapshot: HostFleetSnapshot) => void>();
  private readonly readFailedListeners = new Set<
    (identityGeneration: number) => void
  >();
  private readonly identitySubscription: SelectionSubscription;
  private readonly onHostChange: () => void;
  private readonly onCredentialChange: () => void;
  private lastAuthVerified: boolean;
  private bearer: string | null;
  private disposed = false;

  constructor(options: DesktopHostFleetSourceOptions) {
    this.options = options;
    this.lastAuthVerified = options.authSession.get().verified;
    this.bearer = options.authSession.get().token;
    this.currentSnapshot = {
      revision: this.revisionCounter,
      identityGeneration: options.identity.current().generation,
      localHostId: null,
      hosts: [],
      registryComplete: false,
    };
    this.identitySubscription = options.identity.onChanged(() => {
      this.checks.clear();
      // Publish the empty fleet for the INCOMING generation immediately: the
      // outgoing account's membership must not be re-published under the new
      // identity, and the engine's own transition has already swapped to
      // empty. The local id is cleared too - this machine's host belongs to
      // the machine, but its MEMBERSHIP belongs to an account, and the new
      // one has not been read yet. The refresh that follows lands as an
      // ordinary fleet shift.
      this.clearDirectory();
      this.localHostId = null;
      this.bearer = this.options.authSession.get().token;
      this.lastAuthVerified = this.options.authSession.get().verified;
      this.publish();
      void this.refresh();
    });
    this.onHostChange = () => {
      void this.refreshLocalIdentity();
    };
    this.onCredentialChange = () => {
      this.credentialGeneration++;
      this.publication.verifiedAt = null;
      this.checks.clear();
      const snapshot = this.options.authSession.get();
      const replaced = !sameSignInSession(this.bearer, snapshot.token);
      const verified = this.lastAuthVerified;
      this.lastAuthVerified = snapshot.verified;
      this.bearer = snapshot.token;
      if (verified && (!snapshot.verified || replaced)) {
        const hadView = this.view !== null;
        this.clearDirectory();
        if (hadView) this.publish();
      }
      if (snapshot.verified && (!verified || replaced))
        void this.refresh("desktop-verify:cold-start");
    };
    options.authSession.on("change", this.onCredentialChange);
    options.host.on("change", this.onHostChange);
  }

  snapshot(): HostFleetSnapshot {
    return this.currentSnapshot;
  }

  onChanged(
    listener: (snapshot: HostFleetSnapshot) => void,
  ): SelectionSubscription {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  onReadFailed(
    listener: (identityGeneration: number) => void,
  ): SelectionSubscription {
    this.readFailedListeners.add(listener);
    return {
      dispose: () => {
        this.readFailedListeners.delete(listener);
      },
    };
  }

  private clearDirectory(): void {
    this.refreshSeq++;
    this.publication.verifiedAt = null;
    this.view = null;
    this.rawIds.clear();
    this.blocked = [];
    this.status.clear();
    this.confirming = null;
  }

  confirmsAbsent(id: string): boolean {
    return (
      this.view?.kind === "complete" &&
      !!this.view.enumerate() &&
      this.view.lookup(id).kind === "absent"
    );
  }

  async refresh(trigger: ListRead | void): Promise<FleetRefreshOutcome> {
    try {
      return await this.refreshWith(
        trigger ?? "desktop-fleet:reconcile",
        false,
      );
    } catch (error: unknown) {
      this.options.log.warn("[selection-fleet] registry refresh threw", {
        error: String(error),
      });
      return { kind: "unavailable" };
    }
  }

  // An inventory is a status hint. It cannot add, remove or change the
  // owner or registration of a computer, even an apparently local one.
  async acceptPushedRows(read: PushedRegistryRead): Promise<void> {
    const { generation } = this.options.identity.current();
    if (
      this.disposed ||
      read.openedAtGeneration !== generation ||
      read.readAtMs < this.observedAt
    )
      return;
    if (!directoryLogin(this.options.authSession))
      return this.refreshLocalIdentity();
    let confirm = false;
    let updated = false;
    const groups = Map.groupBy(read.response.hosts, (row) => row.hostId);
    for (const [id, group] of groups) {
      const admission = this.view?.lookup(id);
      const hint = group[0];
      if (
        group.length !== 1 ||
        admission?.kind !== "present" ||
        !sameInventoryRow(admission.row, hint)
      ) {
        confirm = true;
        continue;
      }
      this.status.set(id, { ...admission.row, status: hint.status });
      updated = true;
    }
    if (updated) {
      this.observedAt = read.readAtMs;
      this.publishListing(generation);
    }
    if (
      !confirm ||
      this.disposed ||
      generation !== this.options.identity.current().generation
    )
      return;
    if (!this.confirming) {
      const pending = this.refreshWith("desktop-fleet:reconcile", true)
        .then(
          () => undefined,
          () =>
            this.options.log.warn(
              "[selection-fleet] inventory confirmation failed",
              {},
            ),
        )
        .finally(() => {
          if (this.confirming === pending) this.confirming = null;
        });
      this.confirming = pending;
    }
    await this.confirming;
  }

  private async refreshWith(
    read: ListRead,
    unbased: boolean,
  ): Promise<FleetRefreshOutcome> {
    if (this.disposed) return { kind: "superseded" };
    const { identityKey, generation } = this.options.identity.current();
    const seq = ++this.refreshSeq;
    const identitySeq = ++this.localIdentitySeq;
    const { authSession } = this.options;
    const session = authSession.get();
    if (!session.token) {
      this.clearDirectory();
      this.adoptedLocalIdentitySeq = identitySeq;
      this.localHostId = null;
      this.publish();
      return { kind: "published" };
    }
    const login = directoryLogin(authSession);
    const localHostId = await this.readLocalHostId();
    const active = () =>
      !this.disposed &&
      generation === this.options.identity.current().generation;
    if (!active()) return { kind: "superseded" };
    if (!login) {
      this.adoptLocalIdentityRead(generation, identitySeq, localHostId);
      return { kind: "unavailable" };
    }
    const current = () =>
      active() && !login.authority.signal.aborted && seq === this.refreshSeq;
    const superseded = (): FleetRefreshOutcome => {
      // Losing cloud verification does not sign this machine out.
      const now = authSession.get();
      if (!now.verified && now.token === session.token)
        this.adoptLocalIdentityRead(generation, identitySeq, localHostId);
      return active() && this.view && !login.authority.signal.aborted
        ? { kind: "published" }
        : { kind: "superseded" };
    };
    if (!current()) return superseded();
    const readAtMs = this.options.now();
    const blocked: BlockedHost[] = [];
    const rawIds = new Set<string>();
    let published = 0;
    const result = await readDesktopDirectory({
      login,
      caller: this,
      current,
      read,
      blocked,
      rawIds,
      service: this.options.authnBaseUrl,
      transport: this.options.listRegisteredHosts,
      check:
        unbased || !identityKey
          ? undefined
          : {
              reader: this.checks,
              order: seq,
              current,
              authority: [
                "bearer",
                identityKey,
                generation,
                this.credentialGeneration,
              ],
              fallback: (reason) => {
                this.activity.count(read, `fallback-${reason}`, 1);
                listVolume.note("hosts", "fallbacks");
              },
            },
      changed: (view) => {
        if (!current()) return;
        if (identitySeq >= this.adoptedLocalIdentitySeq) {
          this.localHostId = localHostId;
          this.adoptedLocalIdentitySeq = identitySeq;
        }
        if (readAtMs >= this.observedAt) this.status.clear();
        this.observedAt = Math.max(readAtMs, this.observedAt);
        this.view = view;
        this.rawIds = new Set(rawIds);
        this.blocked = [...blocked];
        published = this.publication.revision + 1;
        this.publishListing(generation);
      },
    });
    if (!current() || result.kind === "discarded") {
      this.activity.count(read, "discard", 1);
      return superseded();
    }
    if (result.kind === "failed") {
      if (result.cause instanceof Error)
        this.options.log.warn("[selection-fleet] registry refresh threw", {});
      this.adoptLocalIdentityRead(generation, identitySeq, localHostId);
      for (const listener of [...this.readFailedListeners])
        if (current()) listener(generation);
      return { kind: "unavailable" };
    }
    // The live view can retain rows from earlier reads. Only the verification
    // answer itself can serve the first window, and only once it has settled.
    const live = this.view;
    if (
      read === "desktop-verify:cold-start" &&
      live &&
      published === this.publication.revision &&
      session === authSession.get() &&
      Array.from(live.ids).length === rawIds.size &&
      Array.from(rawIds).every((id) => {
        const own = result.lookup(id);
        const shown = live.lookup(id);
        return (
          own.kind === "present" &&
          shown.kind === "present" &&
          own.row === shown.row
        );
      })
    )
      this.publication.verifiedAt = this.options.now();
    return { kind: "published" };
  }

  claimVerifiedFleet() {
    const publication = this.publication;
    if (publication.verifiedAt === null) return null;
    const age = this.options.now() - publication.verifiedAt;
    publication.verifiedAt = null;
    if (age < 0 || age > 2_000 || !directoryLogin(this.options.authSession))
      return null;
    const listing = this.listing();
    if (
      !listing ||
      publication !== this.publication ||
      listing.response.hosts.length !== this.rawIds.size
    )
      return null;
    return { ...listing, adoptedInFleetRevision: publication.revision };
  }

  private listing() {
    if (!this.view) return null;
    const listing = registeredHostList(this.view, this.blocked);
    listing.response.hosts = listing.response.hosts.map((row) => {
      const hint = this.status.get(row.hostId);
      return hint &&
        sameInventoryRow(row, hint) &&
        row.registrationRevision === hint.registrationRevision
        ? { ...row, status: hint.status }
        : row;
    });
    return listing;
  }

  private publishListing(generation: number): void {
    const listing = this.listing();
    if (!listing) return;
    const revision = this.publication.revision + 1;
    this.publication = { revision, verifiedAt: null };
    try {
      this.options.publishRegistryResponse({
        identityKey: this.options.identity.current().identityKey,
        ...listing,
        fleetRevision: revision,
      });
    } catch {
      this.options.log.warn(
        "[selection-fleet] registry publication failed",
        {},
      );
    }
    if (
      !this.disposed &&
      revision === this.publication.revision &&
      generation === this.options.identity.current().generation
    )
      this.publish();
  }

  dispose(): void {
    this.checks.clear();
    this.activity.close();
    this.disposed = true;
    this.clearDirectory();
    this.identitySubscription.dispose();
    this.options.authSession.off("change", this.onCredentialChange);
    this.options.host.off("change", this.onHostChange);
    this.listeners.clear();
    this.readFailedListeners.clear();
  }

  private async refreshLocalIdentity(): Promise<void> {
    if (this.disposed) return;
    const generation = this.options.identity.current().generation;
    // ELIGIBILITY is captured with the generation, not just the generation.
    // The generation capture closes the RACE; it does not carry the rule.
    // After a sign-out has fully committed there is no race left, and a
    // later local-host change would still publish this machine's durable id
    // under the CURRENT (signed-out) generation - which the engine accepts,
    // repopulating a fleet that `refresh` has just declared empty. One
    // predicate for one rule: the same bearer check `refresh` uses for its
    // signed-out branch decides here too, so the two can never disagree
    // about what a signed-out fleet contains.
    const eligible = this.options.authSession.get().token !== null;
    // Stamped BEFORE the read, on the SAME counter a full refresh uses, so the
    // two writers of `localHostId` order by what each one observed.
    this.localIdentitySeq += 1;
    const identitySeq = this.localIdentitySeq;
    const localHostId = eligible ? await this.readLocalHostId() : null;
    if (this.disposed) return;
    if (generation !== this.options.identity.current().generation) {
      this.options.log.debug("[selection-fleet] stale local identity read", {
        generation,
      });
      return;
    }
    if (identitySeq < this.adoptedLocalIdentitySeq) {
      this.options.log.debug(
        "[selection-fleet] dropped a superseded identity",
        {
          identitySeq,
          adopted: this.adoptedLocalIdentitySeq,
        },
      );
      return;
    }
    // Recorded even when the value is unchanged: this read is still the newest
    // observation, and saying so is what stops an older in-flight refresh from
    // adopting the id it read before this one.
    this.adoptedLocalIdentitySeq = identitySeq;
    if (localHostId === this.localHostId) return;
    this.localHostId = localHostId;
    this.publish();
  }

  /**
   * Adopts a local-identity read that has no registry rows to travel with -
   * the failure arms of `refreshWith`. Same fences as
   * `refreshLocalIdentity`, in the same order: the generation guard drops a
   * read that straddled an account switch, the seq guard drops one a newer
   * writer has superseded, and the value guard keeps an unchanged id from
   * publishing a no-op revision.
   */
  private adoptLocalIdentityRead(
    generation: number,
    identitySeq: number,
    localHostId: string | null,
  ): void {
    if (this.disposed) return;
    if (generation !== this.options.identity.current().generation) return;
    if (identitySeq < this.adoptedLocalIdentitySeq) return;
    this.adoptedLocalIdentitySeq = identitySeq;
    if (localHostId === this.localHostId) return;
    this.localHostId = localHostId;
    this.publish();
  }

  private readLocalHostId(): Promise<string | null> {
    // A desktop booted in the lifecycle policy's `none` mode runs no local
    // host, so it names none: no `kind: "local"` entry is injected and a
    // registry row for this machine's host reads as the remote it now is.
    if (appliedLocalHostCapability() === "none") return Promise.resolve(null);
    return readLastKnownLocalHostId({
      identityEnrollmentFile: this.options.host.identityEnrollmentFile,
      pidMetadataFile: this.options.host.pidMetadataFile,
    }).catch((error: unknown) => {
      this.options.log.debug("[selection-fleet] local identity read failed", {
        error: String(error),
      });
      return null;
    });
  }

  private publish(): void {
    const listing = this.listing();
    this.currentSnapshot = {
      revision: ++this.revisionCounter,
      identityGeneration: this.options.identity.current().generation,
      localHostId: this.localHostId,
      hosts: composeFleetEntries(
        this.localHostId,
        projectFleetRows(listing?.response.hosts ?? [], this.options.now()),
      ),
      registryComplete: listing?.directory.complete ?? false,
      registryHostIds: [...this.rawIds],
    };
    for (const listener of [...this.listeners]) listener(this.currentSnapshot);
  }
}

function sameInventoryRow(row: HostListItem, hint: HostListItem): boolean {
  return (
    row.owner?.kind === "user" &&
    hint.owner?.kind === "user" &&
    row.owner.id === hint.owner.id &&
    row.kind === hint.kind &&
    row.createdAt === hint.createdAt &&
    sameHostStaticKey(row.hostId, row.publicKey, hint.publicKey) &&
    row.pqPublicKey === hint.pqPublicKey &&
    (hint.registrationRevision === undefined ||
      hint.registrationRevision === row.registrationRevision)
  );
}

interface FleetRow {
  readonly hostId: string;
  readonly sandbox: boolean;
  readonly teamOwned: boolean;
  readonly route: HostFleetRoute;
}

function projectFleetRows(
  rows: readonly HostListItem[],
  nowMs: number,
): readonly FleetRow[] {
  return rows.map((row) => ({
    hostId: row.hostId,
    sandbox: row.kind === "sandbox",
    teamOwned: row.owner?.kind === "team",
    route: relayFleetRoute(
      row.status.connectivity,
      isWithinRelayFuseGrace(row.status, nowMs),
    ),
  }));
}

function composeFleetEntries(
  localHostId: string | null,
  rows: readonly FleetRow[],
): readonly HostFleetEntry[] {
  const entries: HostFleetEntry[] = rows.map((row) => ({
    hostId: row.hostId,
    kind:
      row.hostId === localHostId ? "local" : row.sandbox ? "sandbox" : "remote",
    teamOwned: row.teamOwned,
    // This machine's own host is reached on its local socket whatever the
    // registry says about it.
    route: row.hostId === localHostId ? "direct" : row.route,
  }));
  if (localHostId !== null && !rows.some((row) => row.hostId === localHostId)) {
    entries.push({
      hostId: localHostId,
      kind: "local",
      teamOwned: false,
      route: "direct",
    });
  }
  return entries.sort((left, right) =>
    left.hostId < right.hostId ? -1 : left.hostId > right.hostId ? 1 : 0,
  );
}

export interface DesktopLocalHostOutageSignalOptions {
  /** Subscribe to mutation changes without polling the controller. */
  readonly subscribe: (
    listener: (status: Pick<HostControllerStatus, "mutation">) => void,
  ) => () => void;
  readonly readStatus: () => Promise<HostControllerStatus>;
  readonly log: AuthorityLog;
}

/**
 * D5's LOCAL expected-outage signal: true while the `HostController` mutation
 * lane has an operation in flight.
 *
 * Every mutation kind counts, not just restarts. The lane is busy exactly
 * when the desktop shell itself took the host down (ensure, apply, activate,
 * install, respawn, recovery, free-port-and-restart, uninstall), and in every
 * one of those the outage is deliberate - which is the whole predicate. The
 * engine caps how long it will hold a lease on this signal, so a lane that
 * never reports completion cannot pin a host in `restarting-expected`.
 */
export class DesktopLocalHostOutageSignal implements LocalHostOutageSignal {
  mutationKind:
    | NonNullable<HostControllerStatus["mutation"]>["kind"]
    | undefined;
  mutationStarted: string | undefined;
  lastClear: number | undefined;
  afterClear: (() => void) | undefined;

  private busy = false;
  // A mutation update supersedes the initial read even if it reports idle.
  private observedUpdate = false;
  private readonly listeners = new Set<(inExpectedOutage: boolean) => void>();
  private readonly unsubscribe: () => void;

  constructor(options: DesktopLocalHostOutageSignalOptions) {
    this.unsubscribe = options.subscribe((status) => {
      this.observedUpdate = true;
      this.apply(status.mutation);
    });
    void options
      .readStatus()
      .then((status) => {
        if (this.observedUpdate) return;
        this.apply(status.mutation);
      })
      .catch((error: unknown) => {
        // A failed read leaves the subscription in charge.
        options.log.debug("[selection-outage] initial status read failed", {
          error: String(error),
        });
      });
  }

  inExpectedOutage(): boolean {
    return this.busy;
  }

  onChanged(
    listener: (inExpectedOutage: boolean) => void,
  ): SelectionSubscription {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  dispose(): void {
    this.unsubscribe();
    this.listeners.clear();
  }

  private apply(mutation: HostControllerStatus["mutation"]): void {
    const busy = mutation !== null;
    if (mutation) {
      this.mutationKind = mutation.kind;
      this.mutationStarted = mutation.startedAt;
    }
    if (busy === this.busy) return;
    this.busy = busy;
    if (!busy) this.lastClear = Date.now();
    for (const listener of Array.from(this.listeners)) {
      listener(busy);
    }
    // The engine has now recomputed, even when no lease batch was emitted.
    if (!busy) this.afterClear?.();
  }
}

/**
 * The engine's one sanctioned process action (D14/C5), wired to the real
 * provisioning controller.
 *
 * P1.1 composes it and NEVER calls it: the caller is P1.3's derivation, which
 * requests `ensure` whenever the local host is down (target-independent by
 * decision, 2026-08-19), and surfaces the outcome as the local lease's own
 * status. Wiring it now means P1.3 adds a call site, not a port.
 */
export function createDesktopLocalHostEnsurePort(
  hostController: IpcHostController,
): LocalHostEnsurePort {
  return {
    ensureReady: async () => {
      // `none` mode: this desktop provisions nothing, for the life of the
      // process. The same refusal as a shell that cannot provision at all
      // (`unavailableLocalHostEnsurePort`), and for the same reason not a
      // deferral: nothing will ever run here, so pacing a retry would only
      // delay the honest answer. Nothing reaches the CLI.
      if (appliedLocalHostCapability() === "none") {
        return {
          ok: false,
          reason: "local-provisioning-unavailable",
          deferred: false,
        };
      }
      const outcome = await hostController.convergeReady(
        false,
        { kind: "background" },
        "keep-installed",
      );
      if (outcome.kind === "ok") {
        // `ok` ALONE IS NOT PROOF OF LIFE, and the engine reads this answer as
        // exactly that (`onHostProvedAlive`: it clears the refusal streak and
        // makes the lease usable). `HostController.convergeReady`
        // short-circuits `ok {running:false}` while the removal sentinel
        // stands - it starts nothing, by consent - so collapsing every `ok`
        // credited a host the user had removed with being alive. Harmless
        // while the ensure only fired for a WANTED local host; since it fires
        // whichever host is effective, a machine whose fleet still names its
        // removed local host (enrollment or a lingering `pid.json` outlives
        // the uninstall, and the fleet snapshot outlives both until it
        // refreshes) would hand failover a host that is not installed, and
        // every 30s the same no-op ensure would clear the refusal streak that
        // failing to dial it had just built.
        //
        // `running: false` reaches here from that short-circuit alone - every
        // other `ok` path returns a version it just proved reachable - so the
        // honest mapping is a plain failure: not deferred (nothing is going to
        // change on its own), and paced by the engine's cooldown, whose retry
        // costs one sentinel read until the user reinstalls.
        if (outcome.value.running) return { ok: true };
        return { ok: false, reason: "removed-by-user", deferred: false };
      }
      // NEITHER SURVIVING OUTCOME IS PROOF OF LIFE, and `busy` is the one that
      // looks like it. It reads as "a host that is up with active work", and
      // an earlier revision of this port resolved it `ok` on that reading, to
      // spare a non-target local host one CLI spawn per pacing hold. The
      // reading is wrong: `E_HOST_BUSY` is a FAIL-SAFE. `assertHostNotBusy`
      // raises it when a live PID's idle state CANNOT BE DETERMINED - the
      // `/activity` probe timed out, refused the connection, answered
      // malformed, or 404'd from a pre-feature host - as much as when the host
      // answers "I am working". A WEDGED host is exactly the first case, so
      // crediting it handed `onHostProvedAlive` a host that cannot serve:
      // refusal evidence cleared, the lease usable, failover free to pick it,
      // and every following ensure clearing the refusals the failed dials had
      // just rebuilt.
      //
      // So `busy` rejoins `deferred`: the lease is left alone and the request
      // is paced, which is the honest answer to "nothing here was
      // established". `failed` keeps its own answer - it ran and concluded, so
      // it stays the one arm allowed to arm the engine's dead-lease cooldown.
      // The cost is the spawn that reading was meant to avoid, once per hold
      // while a host stays busy - accepted, because it is bounded, it ends by
      // itself when real work finishes (the next converge answers `ok` with a
      // version it proved), and no amount of it can select a host that is not
      // serving. Only reachability independently confirmed could restore the
      // shortcut, and this port has no such evidence - the engine's own dial
      // is what has it.
      return {
        ok: false,
        reason: outcome.kind,
        deferred: outcome.kind === "deferred" || outcome.kind === "busy",
      };
    },
  };
}
