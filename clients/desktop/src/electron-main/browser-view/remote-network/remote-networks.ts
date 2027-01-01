import type { AuthInfo, Session } from "electron";
import type {
  BrowserCookieKey,
  BrowserPrimaryProfileDelta,
  BrowserRemotePartitionCookiesDelta,
  BrowserRemovedCookieKey,
  BrowserStorageCookie,
} from "@traycer/protocol/host/browser/contracts";
import { registrableDomain } from "@traycer/protocol/host/browser/registrable-domain";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  browserRegistrations,
  browserTransportState,
  sameBrowserOwner,
} from "../../browser-sessions/browser-host-binding";
import { describeLogError, log } from "../../app/logger";
import { ensureBrowserViewSessionForPartition } from "../browser-session";
import {
  BROWSER_COOKIE_DELTA_WINDOW_MS,
  BrowserCookieChangeObserver,
} from "../storage/browser-cookie-change-observer";
import {
  browserJarCookies,
  browserStorageCookies,
  clearBrowserSite,
  cookieKeyId,
} from "../storage/browser-storage-state";
import { SiteRemovalMarks } from "../storage/site-removal-marks";
import { isSiteJustUsed } from "../storage/site-use";
import type { RemoteEgressMode } from "./remote-destination";
import {
  REMOTE_CONNECT_TIMEOUT_MS,
  RemoteHostLink,
  type RemoteStreamSupport,
  type TunnelSessionPort,
} from "./remote-host-link";
import {
  isPersistedRemotePartition,
  isRemoteIsolatedPartition,
  isRemotePartition,
  pendingRemotePartitionRemovalSites,
  recordPendingRemotePartitionForget,
  recordPendingRemotePartitionRemovals,
  recordRemotePartition,
  remoteIsolatedPartitionFor,
  remotePartitionEntriesOfUser,
  remotePartitionEntryFor,
  remotePartitionFor,
  removeRemotePartitions,
  type RemotePartitionEntry,
} from "./remote-partition-store";
import {
  mintProxyCredential,
  RemoteProxyListener,
  type ProxyCredential,
  type ResolvedAddress,
} from "./remote-proxy-listener";
import {
  RemoteTrustAnchor,
  verifyAgainstTrustAnchor,
} from "./remote-trust-anchor";

/**
 * What `ensure` answers for one computer.
 *
 * - `ready`: the partition exists, its listener is up, its credential minted
 *   and its proxy set; a guest may be born into it.
 * - `unsupported`: the computer's session does not carry the streams its tabs
 *   need (it did not advertise tunnel streams, or its manifest lacks a
 *   method), or main builds no session to a computer of its owner. No
 *   partition, no credential: its tabs stay streamed.
 * - `unavailable`: no verified account, no directory row, or the session did
 *   not answer within the connect timeout.
 */
export type RemoteNetworkAnswer =
  | {
      readonly kind: "ready";
      readonly partition: string;
      readonly mode: RemoteEgressMode;
    }
  | { readonly kind: "unsupported" }
  | { readonly kind: "unavailable" };

export interface RemotePartitionObservedDelta {
  readonly userId: string;
  readonly hostId: string;
  readonly partition: string;
  readonly delta: BrowserRemotePartitionCookiesDelta;
  /** Whether the person had just used the site in this partition. */
  readonly justUsed: boolean;
}

export interface RemoteNetworksDeps {
  /** Main's verified account, never a renderer's word; `null` while none. */
  readonly userId: () => string | null;
  /** Main's own directory: the row a network is built for is main's record. */
  readonly directory: {
    resolve(hostId: string): Promise<HostDirectoryEntry | null>;
    peek(hostId: string): HostDirectoryEntry | null;
  };
  /**
   * Main's relay session to one computer for one account, or `null` for one
   * main builds no session to.
   */
  readonly openSession: (
    target: RemoteHostDirectoryEntry,
    userId: string,
  ) => TunnelSessionPort | null;
  /**
   * Closes every guest drawn in `partitionSession`, in every window.
   * `stillWanted` is whether the person still wants those tabs where they
   * were, so their homes are told once the partition is wiped: true only for
   * the store's removal of a partition whose account is still the one signed
   * in here. Never for an account no longer signed in, nor for an isolated
   * partition released after its last tab closed.
   */
  readonly closeGuests: (
    partitionSession: Session,
    stillWanted: boolean,
  ) => Promise<void>;
  readonly lookup: (host: string) => Promise<readonly ResolvedAddress[]>;
  /** The public certificate of `hostId`'s covered sites, `null` for none. */
  readonly fetchTrustAnchor: (hostId: string) => Promise<string | null>;
  /**
   * Delivers one coalesced delta from a persisted personal remote partition to
   * its home connection, or returns `false` when offline / unattached so
   * `removedKeys` are queued in the index.
   */
  readonly onPartitionDelta: (event: RemotePartitionObservedDelta) => boolean;
}

interface PartitionNetwork {
  readonly partition: string;
  readonly userId: string;
  readonly hostId: string;
  readonly isolated: boolean;
  readonly mode: RemoteEgressMode;
  readonly listener: RemoteProxyListener;
  readonly port: number;
  /** `setProxy` on the partition's session, once per app run. */
  readonly proxyReady: Promise<void>;
  credential: ProxyCredential | null;
  link: RemoteHostLink;
}

/**
 * The mode is main's, from the streams the home offers and main's own record of
 * the home. `null` is no native network: a sandbox that does not offer the
 * egress stream must never have a page loaded from the Mac instead.
 */
function egressModeFor(
  target: RemoteHostDirectoryEntry,
  support: RemoteStreamSupport,
): RemoteEgressMode | null {
  if (support.egress) return "via-home";
  return target.sandbox === null ? "direct" : null;
}

function stillOwned(
  opened: RemoteHostDirectoryEntry,
  current: RemoteHostDirectoryEntry | null,
): boolean {
  const grant = browserRegistrations.get(opened);
  if (grant && !grant.admission.access()) return false;
  return current === null ? !!grant : sameBrowserOwner(current, opened);
}

function asRemoteEntry(
  entry: HostDirectoryEntry | null,
): RemoteHostDirectoryEntry | null {
  return entry !== null &&
    entry.kind === "remote" &&
    isRemoteHostDirectoryEntry(entry)
    ? entry
    : null;
}

/**
 * Persisted personal remote homes (physical remotes and personal sandboxes) are
 * eligible for partition cookie observation and write-back; team homes and team
 * sandboxes never are.
 */
function isPersonalRemoteWriteBackTarget(
  entry: HostDirectoryEntry | null,
): entry is RemoteHostDirectoryEntry {
  const remote = asRemoteEntry(entry);
  if (remote === null) return false;
  if (remote.owner?.kind === "team") return false;
  if (remote.sandbox !== null && remote.sandbox.ownerTeamId !== null) {
    return false;
  }
  return true;
}

interface PartitionObserverRecord {
  readonly userId: string;
  readonly hostId: string;
  readonly partition: string;
  readonly session: Session;
  readonly observer: BrowserCookieChangeObserver;
}

function hostKeyOf(userId: string, hostId: string): string {
  return `${userId}\u0000${hostId}`;
}

function siteRemovalKey(userId: string, hostId: string, site: string): string {
  return `${hostKeyOf(userId, hostId)}\u0000${registrableDomain(site) ?? site}`;
}

let active: RemoteNetworks | null = null;

/**
 * The tunnel network a partition drawn away from its home computer uses: one
 * proxy listener and one credential per partition, each connection one tunnel
 * stream on main's relay session to that computer. Being connected to the
 * computer as someone allowed to use it is the permission; there is no grant,
 * no task and no per-tab credential.
 */
export class RemoteNetworks {
  private readonly networks = new Map<string, PartitionNetwork>();
  private readonly networksByPort = new Map<number, PartitionNetwork>();
  /**
   * Ports whose listener has closed while its partition's session may still
   * point at them, by partition. A session names its port until its next
   * `setProxy`, and a page still in it keeps dialling there. A challenge is
   * answered by port alone, so a new listener on one of these ports would
   * answer that page with its own network's credential and carry it to that
   * network's home. No listener takes one until its session points elsewhere.
   */
  private readonly releasedPorts = new Map<number, string>();
  private readonly pending = new Map<string, Promise<RemoteNetworkAnswer>>();
  private readonly pendingIsolatedReleases = new Map<string, Promise<void>>();
  private readonly sessions = new WeakMap<object, Session>();
  private readonly observers = new Map<string, PartitionObserverRecord>();
  private readonly observersBySession = new WeakMap<
    object,
    BrowserCookieChangeObserver
  >();
  private readonly observersByHostKey = new Map<
    string,
    PartitionObserverRecord
  >();
  private readonly pendingEmitWrites = new Map<string, Set<Promise<void>>>();
  /**
   * Partitions whose removal is closing their guests, counted per partition.
   * A removal runs under the index store's chain, and a write this
   * partition's observer queued meanwhile waits behind that same chain.
   */
  private readonly removingPartitions = new Map<string, number>();
  private readonly forgetEpochs = new Map<string, number>();
  /** Told as each Remove all of a home's partition starts. */
  private readonly forgetListeners = new Set<() => void>();
  /** The latest Remove all made this run, by home. */
  private readonly forgetsMade = new Map<string, number>();
  /** The latest Remove all each home answered this run. */
  private readonly forgetsAnswered = new Map<string, number>();
  /** One-site removals from every home's partition, keyed by (home, site). */
  private readonly siteRemovals = new SiteRemovalMarks();
  /**
   * The origins each remote partition's pages showed this run. localStorage
   * is not enumerable, so these are the only names a site clear has for the
   * localStorage it must empty, as the primary capture's remembered origins
   * are for the shared jar. Kept apart from that capture, which a remote page
   * never enters.
   */
  private readonly visitedOrigins = new WeakMap<object, Set<string>>();
  /** By host id: a machine's shared and isolated partitions use one. */
  /** Each home's certificate, and the owner it was read for. */
  private readonly trustAnchors = new Map<
    string,
    { readonly anchor: RemoteTrustAnchor; target: RemoteHostDirectoryEntry }
  >();
  /** The partitions whose whole traffic leaves from their home. */
  private readonly viaHomeSessions = new WeakMap<object, RemoteTrustAnchor>();
  /** The row each link opened its session with. */
  private readonly openedRows = new WeakMap<
    RemoteHostLink,
    RemoteHostDirectoryEntry
  >();
  private disposed = false;

  constructor(private readonly deps: RemoteNetworksDeps) {
    active = this;
  }

  /**
   * The partition for `hostId` under main's verified account, with its
   * network in place before this resolves.
   */
  ensure(hostId: string): Promise<RemoteNetworkAnswer> {
    return this.ensureQueued(
      JSON.stringify(["home", this.deps.userId(), hostId]),
      (userId) =>
        this.ensurePartitionNow(
          userId,
          hostId,
          (resolvedHostId) => remotePartitionFor(userId, resolvedHostId),
          false,
          null,
        ),
    );
  }

  /**
   * A per-session in-memory partition for an `isolated` session whose home is
   * `hostId`, with its own proxy listener, credential, and the home's egress
   * mode.
   */
  ensureIsolated(
    hostId: string,
    sessionId: string,
  ): Promise<RemoteNetworkAnswer> {
    return this.ensureQueued(
      JSON.stringify(["isolated", this.deps.userId(), hostId, sessionId]),
      (userId) =>
        this.ensurePartitionNow(
          userId,
          hostId,
          (resolvedHostId) =>
            remoteIsolatedPartitionFor(userId, resolvedHostId, sessionId),
          true,
          null,
        ),
    );
  }

  private ensureQueued(
    key: string,
    run: (userId: string) => Promise<RemoteNetworkAnswer>,
  ): Promise<RemoteNetworkAnswer> {
    const userId = this.deps.userId();
    if (userId === null || this.disposed) {
      return Promise.resolve({ kind: "unavailable" });
    }
    const running = this.pending.get(key);
    if (running !== undefined) return running;
    const started = run(userId).finally(() => {
      if (this.pending.get(key) === started) this.pending.delete(key);
    });
    this.pending.set(key, started);
    return started;
  }

  private async ensurePartitionNow(
    userId: string,
    hostId: string,
    partitionForTarget: (resolvedHostId: string) => string,
    isolated: boolean,
    replacement: RemoteHostDirectoryEntry | null,
  ): Promise<RemoteNetworkAnswer> {
    const target =
      replacement ?? asRemoteEntry(await this.deps.directory.resolve(hostId));
    if (target === null || this.disposed || this.deps.userId() !== userId)
      return { kind: "unavailable" };
    // Only a capability probe can follow a change while it waits, once. No
    // page traffic has started. It uses the row already observed, or one
    // fresh read when the change left none to open.
    const reprobe = async (): Promise<RemoteNetworkAnswer> => {
      const mayFollow = (): boolean =>
        !replacement &&
        browserRegistrations.get(target)?.admission.access() !== false &&
        !this.disposed &&
        this.deps.userId() === userId;
      if (!mayFollow()) return { kind: "unavailable" };
      const row =
        asRemoteEntry(this.deps.directory.peek(hostId)) ??
        asRemoteEntry(await this.deps.directory.resolve(hostId));
      return row && mayFollow() && stillOwned(target, row)
        ? this.ensurePartitionNow(
            userId,
            hostId,
            partitionForTarget,
            isolated,
            row,
          )
        : { kind: "unavailable" };
    };
    const partition = partitionForTarget(target.hostId);
    // A home partition is persisted or in memory by the saved-logins pref, so
    // turning saving on or off while this run waits makes its partition stale.
    // The run then starts again on the current one, under the same queued
    // promise, so a caller that joined it gets the current partition too.
    const isStale = (): boolean =>
      partitionForTarget(target.hostId) !== partition;
    const retry = (): Promise<RemoteNetworkAnswer> =>
      this.ensurePartitionNow(
        userId,
        hostId,
        partitionForTarget,
        isolated,
        null,
      );
    if (isolated) {
      let release = this.pendingIsolatedReleases.get(partition);
      while (release !== undefined) {
        await release;
        const next = this.pendingIsolatedReleases.get(partition);
        release = next === release ? undefined : next;
      }
      if (this.disposed || this.deps.userId() !== userId) {
        return { kind: "unavailable" };
      }
    }
    let existing = this.networks.get(partition);
    if (existing !== undefined && existing.credential !== null) {
      await existing.proxyReady;
      if (this.disposed || this.deps.userId() !== userId) {
        return { kind: "unavailable" };
      }
      if (isStale()) return retry();
      if (
        existing.credential === null ||
        this.networks.get(partition) !== existing
      ) {
        return { kind: "unavailable" };
      }
      const now = asRemoteEntry(this.deps.directory.peek(hostId));
      const opened = this.openedRow(existing);
      if (!stillOwned(opened, now)) return { kind: "unavailable" };
      if (browserTransportState(opened, now) === "ended") {
        this.tearDown(existing, "changed");
        return reprobe();
      }
      if (!isolated) {
        this.attachObserverIfPersonalPersisted(
          userId,
          target,
          partition,
          ensureBrowserViewSessionForPartition(partition),
        );
      }
      return { kind: "ready", partition, mode: existing.mode };
    }
    const link = this.createLink(userId, target, partition);
    const support = await link.probeSupport(REMOTE_CONNECT_TIMEOUT_MS);
    if (this.disposed || this.deps.userId() !== userId) {
      link.end();
      return { kind: "unavailable" };
    }
    const afterProbe = asRemoteEntry(this.deps.directory.peek(hostId));
    if (
      !afterProbe ||
      browserTransportState(target, afterProbe) !== "current"
    ) {
      link.end();
      return reprobe();
    }
    if (support === null || (support !== "no-session" && !link.hasSession())) {
      link.end();
      return { kind: "unavailable" };
    }
    const unsupported = (): RemoteNetworkAnswer => {
      link.end();
      log.info("[remote-network] computer has no tunnel network", {
        computer: target.label,
      });
      return { kind: "unsupported" };
    };
    if (support === "no-session" || !support.loopback) return unsupported();
    if (this.disposed || this.deps.userId() !== userId || link.isEnded()) {
      link.end();
      return { kind: "unavailable" };
    }
    if (isStale()) {
      link.end();
      return retry();
    }
    if (existing !== undefined && this.networks.get(partition) !== existing) {
      existing = undefined;
    }
    const mode = egressModeFor(afterProbe, support);
    if (existing !== undefined && existing.mode !== mode) {
      // The home's mode changed since this run built the listener: its
      // destination table is the old mode's, so it is replaced, not re-armed.
      this.retireListener(existing);
      existing = undefined;
    }
    if (mode === null) return unsupported();
    const network =
      existing ??
      (await this.createNetwork(
        userId,
        afterProbe,
        mode,
        partition,
        link,
        isolated,
      ));
    if (network === null) {
      link.end();
      return { kind: "unavailable" };
    }
    const built = network !== existing;
    // What ends this run at each of its two checks, or null to go on.
    const refused = async (): Promise<RemoteNetworkAnswer | null> => {
      if (isStale() && !this.disposed && this.deps.userId() === userId) {
        link.end();
        if (built) await this.retireStaleNetwork(network);
        else if (this.networks.get(partition) === network)
          this.tearDown(network, "stale");
        return retry();
      }
      const live = asRemoteEntry(this.deps.directory.peek(hostId));
      // A page can already have opened the winner while the proxy was set: the
      // link's own row and streams decide, never the probe's.
      const opened = this.openedRows.get(link) ?? target;
      const offered = opened === target ? support : link.support();
      const owned =
        !this.disposed &&
        this.deps.userId() === userId &&
        this.networks.get(partition) === network &&
        stillOwned(opened, live);
      if (
        owned &&
        (!link.hasSession() ||
          browserTransportState(opened, live) === "ended" ||
          offered === null)
      ) {
        link.end();
        this.tearDown(network, "changed");
        return reprobe();
      }
      if (
        owned &&
        offered !== null &&
        egressModeFor(live ?? opened, offered) === network.mode
      )
        return null;
      link.end();
      if (this.networks.get(partition) === network) {
        this.tearDown(network, "stale");
        if (this.disposed || this.deps.userId() !== userId) {
          this.retireListener(network);
        }
      }
      return { kind: "unavailable" };
    };
    const early = await refused();
    if (early !== null) return early;
    if (network.link !== link) {
      const prior = network.link;
      network.link = link;
      prior.end();
    }
    // Before the wait: a guest born while the proxy is being set is held for
    // it, and one that finds no credential is turned away.
    network.credential = mintProxyCredential();
    await network.proxyReady;
    if (!isStale() && network.credential === null)
      return { kind: "unavailable" };
    const late = await refused();
    if (late !== null) return late;
    if (!isolated) {
      this.attachObserverIfPersonalPersisted(
        userId,
        target,
        partition,
        ensureBrowserViewSessionForPartition(partition),
      );
    }
    log.info("[remote-network] partition network ready", {
      computer: target.label,
      partition,
    });
    return { kind: "ready", partition, mode: network.mode };
  }

  /**
   * Retires a network an ensure built for a partition that went stale before
   * any page was born into it: its listener and, for an in-memory partition,
   * its record with whatever its jar holds. A persisted one stays on disk
   * unused, as turning saving off leaves every one: turning saving on again
   * brings its saved sign-ins back, and Forget saved logins is what clears it.
   */
  private async retireStaleNetwork(network: PartitionNetwork): Promise<void> {
    if (this.networks.get(network.partition) === network) {
      this.tearDown(network, "stale");
      this.retireListener(network);
    }
    if (isPersistedRemotePartition(network.partition)) return;
    await removeRemotePartitions(
      (entry) =>
        entry.partition === network.partition &&
        entry.userId === network.userId,
    ).catch(() => undefined);
  }

  private async createNetwork(
    userId: string,
    target: RemoteHostDirectoryEntry,
    mode: RemoteEgressMode,
    partition: string,
    link: RemoteHostLink,
    isolated: boolean,
  ): Promise<PartitionNetwork | null> {
    const networkRef: { current: PartitionNetwork | null } = { current: null };
    const newListener = (): RemoteProxyListener =>
      new RemoteProxyListener({
        partition,
        mode,
        credential: () => networkRef.current?.credential ?? null,
        connectHome: (connectTarget, handlers) =>
          (networkRef.current?.link ?? link).connect(connectTarget, handlers),
        lookup: this.deps.lookup,
      });
    let listener = newListener();
    let port: number;
    try {
      // A port a session still points at is passed over. It stays bound
      // until a clear one is found, so the OS cannot hand it back meanwhile.
      const passedOver: RemoteProxyListener[] = [];
      try {
        port = await listener.listen();
        while (this.releasedPorts.has(port)) {
          passedOver.push(listener);
          listener = newListener();
          port = await listener.listen();
        }
      } finally {
        for (const passed of passedOver) passed.close();
      }
      if (this.disposed || this.deps.userId() !== userId) {
        listener.close();
        return null;
      }
      if (!isolated) {
        await recordRemotePartition({
          userId,
          hostId: target.hostId,
          partition,
        });
        if (this.disposed || this.deps.userId() !== userId) {
          listener.close();
          if (this.deps.userId() !== userId) {
            await removeRemotePartitions(
              (entry) =>
                entry.partition === partition &&
                this.deps.userId() !== entry.userId,
            ).catch(() => undefined);
          }
          return null;
        }
      }
    } catch (error) {
      listener.close();
      log.warn("[remote-network] partition network could not start", {
        partition,
        error: describeLogError(error),
      });
      return null;
    }
    const partitionSession = ensureBrowserViewSessionForPartition(partition);
    this.sessions.set(partitionSession, partitionSession);
    if (!isolated) {
      this.attachObserverIfPersonalPersisted(
        userId,
        target,
        partition,
        partitionSession,
      );
    }
    if (mode === "via-home") {
      const anchor = this.trustAnchorOf(target);
      this.viaHomeSessions.set(partitionSession, anchor);
      anchor.read();
      partitionSession.setCertificateVerifyProc(
        verifyAgainstTrustAnchor(anchor),
      );
    }
    // Loopback is not bypassed and there is no direct fallback: every request
    // of the partition, loopback included, goes to this listener.
    const proxyReady = partitionSession.setProxy({
      mode: "fixed_servers",
      proxyRules: `127.0.0.1:${port}`,
      proxyBypassRules: "<-loopback>",
    });
    // Once the session points here, the ports it named before are free.
    const boundPort = port;
    void proxyReady.then(
      () => {
        this.forgetReleasedPortsOf(partition, boundPort);
      },
      () => undefined,
    );
    const network: PartitionNetwork = {
      partition,
      userId,
      hostId: target.hostId,
      isolated,
      mode,
      listener,
      port,
      proxyReady,
      credential: null,
      link,
    };
    networkRef.current = network;
    this.networks.set(partition, network);
    this.networksByPort.set(port, network);
    return network;
  }

  private trustAnchorOf(target: RemoteHostDirectoryEntry): RemoteTrustAnchor {
    const { hostId } = target;
    const known = this.trustAnchors.get(hostId);
    if (known !== undefined) {
      if (!stillOwned(known.target, target)) known.anchor.forget();
      known.target = target;
      return known.anchor;
    }
    const anchor = new RemoteTrustAnchor(() =>
      this.deps.fetchTrustAnchor(hostId),
    );
    this.trustAnchors.set(hostId, { anchor, target });
    return anchor;
  }

  /** A home that left the list or changed hands: its certificate goes. */
  private forgetTrustAnchorsOfOtherOwners(): void {
    for (const [hostId, known] of this.trustAnchors) {
      const row = asRemoteEntry(this.deps.directory.peek(hostId));
      if (stillOwned(known.target, row)) continue;
      known.anchor.forget();
      if (row) known.target = row;
    }
  }

  private createLink(
    userId: string,
    target: RemoteHostDirectoryEntry,
    partition: string,
  ): RemoteHostLink {
    const { hostId } = target;
    let opened = target;
    const rows = new WeakMap<TunnelSessionPort, RemoteHostDirectoryEntry>();
    const live = () => asRemoteEntry(this.deps.directory.peek(hostId));
    const link: RemoteHostLink = new RemoteHostLink({
      state: (session) =>
        this.deps.userId() === userId
          ? browserTransportState(rows.get(session) ?? opened, live())
          : "ended",
      reread: () =>
        this.deps.userId() === userId && stillOwned(opened, null)
          ? this.deps.directory.resolve(hostId)
          : null,
      openSession: () => {
        const network = this.networks.get(partition);
        const row = network?.link === link ? live() : target;
        if (!row || this.deps.userId() !== userId || !stillOwned(target, row))
          return null;
        const session = this.deps.openSession(row, userId);
        if (!session) return null;
        if (
          link.isEnded() ||
          browserTransportState(row, live()) !== "current"
        ) {
          session.close();
          return null;
        }
        opened = row;
        rows.set(session, row);
        this.openedRows.set(link, row);
        return session;
      },
      onEndedForGood: () => {
        const network = this.networks.get(partition);
        if (network !== undefined && network.link === link) {
          this.tearDown(network, "session-ended");
        }
      },
    });
    this.openedRows.set(link, target);
    return link;
  }

  /** The row `network`'s link opened its session with, and its owner. */
  private openedRow(network: PartitionNetwork): RemoteHostDirectoryEntry {
    const row = this.openedRows.get(network.link);
    if (!row) throw new Error("a remote link without its row");
    return row;
  }

  /**
   * Answers a challenge on one of this module's listeners with that port's
   * partition's credential, whether or not the challenge came with a
   * `webContents`; `cancel` once that credential has been invalidated. `null`
   * for any other proxy or port, which is left to behave as today.
   */
  answerChallenge(authInfo: AuthInfo): ProxyCredential | "cancel" | null {
    if (!authInfo.isProxy || authInfo.host !== "127.0.0.1") return null;
    const network = this.networksByPort.get(authInfo.port);
    if (network === undefined) return null;
    return network.credential ?? "cancel";
  }

  /**
   * The partition's proxy, settled, for a guest about to be released into it;
   * `null` for a partition that is not a remote one. A remote partition with
   * no live network in this run rejects, so no guest is released into it.
   */
  proxyReady(partition: string): Promise<() => boolean> | null {
    return isRemotePartition(partition) ? this.standingProxy(partition) : null;
  }

  private async standingProxy(partition: string): Promise<() => boolean> {
    const network = this.networks.get(partition);
    const credential = network?.credential ?? null;
    const standing = (): boolean =>
      network !== undefined &&
      credential !== null &&
      this.networks.get(partition) === network &&
      network.credential === credential &&
      !network.link.isEnded();
    if (standing()) await network?.proxyReady;
    if (!standing())
      throw new Error("the remote partition has no network in this run");
    return standing;
  }

  isRemoteSession(candidate: object): boolean {
    return this.sessions.has(candidate);
  }

  mayBeSignedByHome(candidate: object, certificatePem: string): boolean {
    return (
      this.viaHomeSessions.get(candidate)?.mayHaveSigned(certificatePem) ??
      false
    );
  }

  isObservedSession(candidate: object): boolean {
    return this.observersBySession.has(candidate);
  }

  noteAppliedKeysForSession(
    candidate: object,
    keys: readonly BrowserCookieKey[],
  ): void {
    this.observersBySession.get(candidate)?.noteAppliedKeys(keys);
  }

  forgetAppliedKeysForSession(
    candidate: object,
    keys: readonly BrowserCookieKey[],
  ): void {
    this.observersBySession.get(candidate)?.forgetAppliedKeys(keys);
  }

  forgetEpoch(userId: string, hostId: string): number {
    return this.forgetEpochs.get(hostKeyOf(userId, hostId)) ?? 0;
  }

  /** A Remove all of this home's partition, made at `forgottenAt`, starts now. */
  bumpForgetEpoch(userId: string, hostId: string, forgottenAt: number): void {
    const key = hostKeyOf(userId, hostId);
    this.forgetEpochs.set(key, (this.forgetEpochs.get(key) ?? 0) + 1);
    this.forgetsMade.set(
      key,
      Math.max(this.forgetsMade.get(key) ?? forgottenAt, forgottenAt),
    );
    for (const listener of [...this.forgetListeners]) listener();
  }

  /** The home answered `remotePartitionForgetApplied` for `forgottenAt`. */
  noteForgetAnswered(
    userId: string,
    hostId: string,
    forgottenAt: number,
  ): void {
    const key = hostKeyOf(userId, hostId);
    this.forgetsAnswered.set(
      key,
      Math.max(this.forgetsAnswered.get(key) ?? forgottenAt, forgottenAt),
    );
  }

  /**
   * The latest Remove all of this home's partition that no connection has
   * heard answered, or `null`: one made this run from the moment it starts,
   * or one an earlier run left pending.
   */
  pendingForgetAt(userId: string, hostId: string): number | null {
    const key = hostKeyOf(userId, hostId);
    const latestMade = Math.max(
      this.forgetsMade.get(key) ?? Number.NEGATIVE_INFINITY,
      remotePartitionEntryFor(userId, hostId)?.pendingForgetAt ??
        Number.NEGATIVE_INFINITY,
    );
    return latestMade >
      (this.forgetsAnswered.get(key) ?? Number.NEGATIVE_INFINITY)
      ? latestMade
      : null;
  }

  /**
   * Calls `listener` after each removal from a remote partition, until the
   * returned stop: one site's, or a Remove all's as it starts.
   */
  onRemoval(listener: () => void): () => void {
    const stopSites = this.siteRemovals.subscribe(listener);
    this.forgetListeners.add(listener);
    return () => {
      stopSites();
      this.forgetListeners.delete(listener);
    };
  }

  /** Counts every one-site removal from a remote partition, of any home. */
  removalGeneration(): number {
    return this.siteRemovals.generation();
  }

  /**
   * The sites of `(userId, hostId)`'s partition with a removal not yet sent
   * home: in its observer's open window, or queued for a connection to carry.
   */
  unsentRemovalSites(userId: string, hostId: string): readonly string[] {
    const sites = new Set(pendingRemotePartitionRemovalSites(userId, hostId));
    for (const record of this.observers.values()) {
      if (record.userId !== userId || record.hostId !== hostId) continue;
      for (const site of record.observer.sitesWithUnsentRemovals()) {
        sites.add(site);
      }
    }
    return [...sites];
  }

  /** Whether `site` was removed from this home's partition after `generation`. */
  siteRemovedSince(
    userId: string,
    hostId: string,
    site: string,
    generation: number,
  ): boolean {
    return this.siteRemovals.removedSince(
      siteRemovalKey(userId, hostId, site),
      generation,
    );
  }

  async flushPartition(partition: string): Promise<void> {
    const record = this.observers.get(partition);
    if (record !== undefined) {
      await record.observer.flush();
    }
    // Its last tab closing during its own removal: the writes it has pending
    // queue behind that removal, which is waiting on this, and they are for
    // a row the removal is deleting anyway.
    if (this.removingPartitions.has(partition)) return;
    await this.awaitPendingEmitWrites(partition);
  }

  async flushPartitionByHost(userId: string, hostId: string): Promise<void> {
    const record = this.observersByHostKey.get(hostKeyOf(userId, hostId));
    if (record === undefined) return;
    await this.flushPartition(record.partition);
  }

  async flushAllPartitions(): Promise<void> {
    await Promise.allSettled(
      [...this.observers.keys()].map((partition) =>
        this.flushPartition(partition),
      ),
    );
  }

  async capturePersistedPartitionCookies(
    userId: string,
    hostId: string,
  ): Promise<readonly BrowserStorageCookie[] | null> {
    if (this.isKnownTeamHost(hostId)) return null;
    const entry = remotePartitionEntryFor(userId, hostId);
    if (entry === null) return null;
    const partitionSession = ensureBrowserViewSessionForPartition(
      entry.partition,
    );
    return browserStorageCookies(await partitionSession.cookies.get({}));
  }

  hasObserver(partition: string): boolean {
    return this.observers.has(partition);
  }

  observerForPartition(partition: string): BrowserCookieChangeObserver | null {
    return this.observers.get(partition)?.observer ?? null;
  }

  observerRecordForPartition(
    partition: string,
  ): PartitionObserverRecord | null {
    return this.observers.get(partition) ?? null;
  }

  isKnownTeamHost(hostId: string): boolean {
    const row = this.deps.directory.peek(hostId);
    return row !== null && !isPersonalRemoteWriteBackTarget(row);
  }

  dispatchOrQueueDelta(
    userId: string,
    hostId: string,
    partition: string,
    delta: BrowserRemotePartitionCookiesDelta,
    justUsed: boolean,
  ): Promise<void> {
    // The partition's observer marks a removal as the jar performs it; a
    // removal is marked here too, as it is sent. Marked whether or not it can
    // go home: a seed older than it, waiting in the site's queue behind the
    // clear that carries it, sees it.
    if (delta.removedKeys.length > 0) {
      this.siteRemovals.mark(siteRemovalKey(userId, hostId, delta.domain));
    }
    if (this.disposed || this.isKnownTeamHost(hostId)) return Promise.resolve();
    if (this.deps.userId() !== userId) return Promise.resolve();
    const sent = this.deps.onPartitionDelta({
      userId,
      hostId,
      partition,
      delta,
      justUsed,
    });
    if (sent) return Promise.resolve();
    const queued = recordPendingRemotePartitionRemovals({
      userId,
      hostId,
      domain: delta.domain,
      removedKeys: delta.removedKeys,
      presentCookies: delta.cookies,
      capturedAt: delta.capturedAt,
    });
    this.trackEmitWrite(partition, queued);
    return queued;
  }

  /**
   * "Clear" one site on a real tab: the site's cookies in that tab's own
   * partition, and nowhere else. An observed partition's clear reaches that
   * home's slice as an instruction (see {@link clearObservedSite}).
   */
  async clearSiteInTab(domain: string, guestSession: object): Promise<void> {
    const partitionSession = this.sessions.get(guestSession);
    if (partitionSession === undefined) return;
    const visitedOrigins = (): readonly string[] =>
      this.visitedOriginsOf(partitionSession);
    const record = [...this.observers.values()].find(
      (candidate) => candidate.session === partitionSession,
    );
    if (record === undefined) {
      await clearBrowserSite(domain, partitionSession, visitedOrigins);
      return;
    }
    await this.clearObservedSite(record, domain, visitedOrigins);
  }

  /**
   * A clear of one site in an observed partition. It is the person's
   * instruction, not a sign-out the jar witnessed, so it removes the home's
   * copy of each cookie whatever value that copy holds: the clear carries its
   * removals itself, naming no value, while the partition's observer is muted
   * for the site. Witnessed, they would name the partition's own copies, and
   * a newer copy in the home's slice would outlive the clear. What the
   * observer had already watched leave the site goes with them.
   */
  async clearObservedSite(
    record: PartitionObserverRecord,
    domain: string,
    visitedOrigins: () => readonly string[],
  ): Promise<void> {
    // Marked before the clear empties the site's localStorage: the muted
    // observer marks nothing, and a seeded page committing before the removals
    // are sent would write the home's copy back over the cleared origin.
    this.siteRemovals.mark(
      siteRemovalKey(record.userId, record.hostId, domain),
    );
    await record.observer.suppressSite(domain, (witnessedRemovals) =>
      clearSiteCarryingRemovals(
        domain,
        record.session,
        visitedOrigins,
        witnessedRemovals,
        (delta) =>
          this.dispatchOrQueueDelta(
            record.userId,
            record.hostId,
            record.partition,
            delta,
            false,
          ),
      ),
    );
  }

  /** A remote partition's page committed `url`: its origin is nameable now. */
  noteVisitedOrigin(guestSession: object, url: string): void {
    const partitionSession = this.sessions.get(guestSession);
    if (partitionSession === undefined) return;
    const origin = httpOriginOf(url);
    if (origin === null) return;
    const origins = this.visitedOrigins.get(partitionSession);
    if (origins === undefined) {
      this.visitedOrigins.set(partitionSession, new Set([origin]));
    } else {
      origins.add(origin);
    }
  }

  /** The origins {@link noteVisitedOrigin} recorded for this partition. */
  visitedOriginsOf(partitionSession: object): readonly string[] {
    return [...(this.visitedOrigins.get(partitionSession) ?? [])];
  }

  /**
   * Ends every network not of `userId` (every network for `null`): its
   * sockets are destroyed, its held connections fail, its credential is
   * invalidated, and its cookie observer is disposed. Listeners and data stay.
   */
  endNetworksExcept(userId: string | null): void {
    for (const network of [...this.networks.values()]) {
      if (network.userId !== userId) {
        this.disposeObserver(network.partition);
        this.tearDown(network, "account");
        if (network.isolated) this.retireListener(network);
      }
    }
    for (const record of [...this.observers.values()]) {
      if (record.userId !== userId) {
        this.disposeObserver(record.partition);
      }
    }
  }

  /**
   * Saving was turned on or off, and the recreate has moved the tabs off the
   * partitions the pref no longer names. Each home network still on one ends
   * once its cookie observer has flushed: its credential, its listener, its
   * observer, and its hold on main's session to that home, which would
   * otherwise keep that session connected with nothing using it. Its jar
   * stays as it is: a persisted one on disk, for turning saving back on to
   * build a network for again on demand, and an in-memory one until the next
   * saving-off period starts, which clears it before any tab is on it.
   */
  async endNetworksOffCurrentPartition(): Promise<void> {
    const isStale = (network: PartitionNetwork): boolean =>
      !network.isolated &&
      remotePartitionFor(network.userId, network.hostId) !== network.partition;
    for (const network of [...this.networks.values()].filter(isStale)) {
      await this.flushPartition(network.partition).catch(() => undefined);
      if (this.networks.get(network.partition) !== network) continue;
      if (!isStale(network)) continue;
      this.tearDown(network, "saving-toggled");
      this.retireListener(network);
    }
  }

  /**
   * Follows main's directory after a completed read: a computer that left the
   * account's list, changed owner, or lost personal write-back eligibility ends
   * its network and disposes its cookie observer; a new relay address or key
   * replaces its session. The certificate of one that left or changed owner is
   * dropped.
   */
  followDirectory(): void {
    this.forgetTrustAnchorsOfOtherOwners();
    for (const network of [...this.networks.values()]) {
      const row = asRemoteEntry(this.deps.directory.peek(network.hostId));
      const opened = this.openedRow(network);
      if (
        !stillOwned(opened, row) ||
        (row && !isPersonalRemoteWriteBackTarget(row))
      ) {
        this.disposeObserver(network.partition);
        if (network.credential !== null) {
          this.tearDown(network, "computer-removed");
          if (network.isolated) this.retireListener(network);
        }
        continue;
      }
      if (
        network.credential !== null &&
        browserTransportState(opened, row) === "ended"
      ) {
        network.link.replaceSession();
      }
    }
  }

  /**
   * Releases an isolated remote partition once its last tab closes: tears down
   * its network and listener, clears its in-memory storage, and publishes a
   * barrier awaited by any subsequent birth for the same session.
   */
  releaseIsolatedPartition(partition: string): Promise<void> {
    if (!isRemoteIsolatedPartition(partition)) {
      return Promise.reject(
        new Error(
          `Refusing to clear the non-isolated remote partition "${partition}".`,
        ),
      );
    }
    const clearing = (async (): Promise<void> => {
      try {
        // Its last tab has closed: nothing here is still wanted, and no
        // wiped hook follows this clear to report it.
        await this.endPartition(partition, false);
        const partitionSession =
          ensureBrowserViewSessionForPartition(partition);
        await partitionSession.clearStorageData();
        await partitionSession.clearCache();
      } catch (error) {
        log.warn("[remote-network] isolated partition clear failed", {
          partition,
          error: describeLogError(error),
        });
      }
    })();
    this.pendingIsolatedReleases.set(partition, clearing);
    return clearing.finally(() => {
      if (this.pendingIsolatedReleases.get(partition) === clearing) {
        this.pendingIsolatedReleases.delete(partition);
      }
    });
  }

  /**
   * Before the store removes a partition's data: its network ends, its guests
   * close, its listener closes, and its credential is never accepted again.
   */
  async removePartition(partition: string): Promise<void> {
    await this.endPartition(partition, true);
  }

  /**
   * {@link removePartition}'s work. `byStoreRemoval` is whether the store's
   * removal asked for it: only that removal reports the guests it closed, from
   * its wiped hook, so any other caller passes false.
   */
  private async endPartition(
    partition: string,
    byStoreRemoval: boolean,
  ): Promise<void> {
    this.disposeObserver(partition);
    const network = this.networks.get(partition);
    if (network === undefined) return;
    this.tearDown(network, "removed");
    this.retireListener(network);
    this.removingPartitions.set(
      partition,
      (this.removingPartitions.get(partition) ?? 0) + 1,
    );
    try {
      await this.deps.closeGuests(
        ensureBrowserViewSessionForPartition(partition),
        byStoreRemoval && network.userId === this.deps.userId(),
      );
    } finally {
      const remaining = (this.removingPartitions.get(partition) ?? 1) - 1;
      if (remaining > 0) this.removingPartitions.set(partition, remaining);
      else this.removingPartitions.delete(partition);
    }
  }

  /**
   * The listener stops accepting and its port names no partition again. The
   * partition's session still points there, so the port is kept from every
   * new listener until that session is pointed elsewhere.
   */
  private retireListener(network: PartitionNetwork): void {
    this.disposeObserver(network.partition);
    this.networks.delete(network.partition);
    this.networksByPort.delete(network.port);
    this.releasedPorts.set(network.port, network.partition);
    network.listener.close();
  }

  /**
   * `partition`'s session points at `current` now: the other ports it was
   * kept from are free for any listener.
   */
  private forgetReleasedPortsOf(partition: string, current: number): void {
    for (const [port, owner] of this.releasedPorts) {
      if (owner === partition && port !== current) {
        this.releasedPorts.delete(port);
      }
    }
  }

  /** Quit: every network ends, every observer stops, and every listener closes; data stays on disk. */
  dispose(): void {
    this.disposed = true;
    for (const partition of [...this.observers.keys()]) {
      this.disposeObserver(partition);
    }
    for (const network of this.networks.values()) {
      this.tearDown(network, "quit");
      network.listener.close();
    }
    this.networks.clear();
    this.networksByPort.clear();
    if (active === this) active = null;
  }

  private attachObserverIfPersonalPersisted(
    userId: string,
    target: RemoteHostDirectoryEntry,
    partition: string,
    partitionSession: Session,
  ): void {
    if (
      this.disposed ||
      this.observers.has(partition) ||
      !isPersistedRemotePartition(partition) ||
      !isPersonalRemoteWriteBackTarget(target)
    ) {
      return;
    }
    const observer = new BrowserCookieChangeObserver({
      cookies: partitionSession.cookies,
      singleHome: true,
      coalesceWindowMs: BROWSER_COOKIE_DELTA_WINDOW_MS,
      now: () => Date.now(),
      removalGraceClock: null,
      onLocalCookieWrite: () => undefined,
      onSiteRemoval: (site) => {
        this.siteRemovals.mark(siteRemovalKey(userId, target.hostId, site));
      },
      isJustUsed: (site) => isSiteJustUsed(partition, site),
      emit: (delta: BrowserPrimaryProfileDelta, _removals, justUsed) => {
        if (this.observers.get(partition)?.observer !== observer) return;
        const observed: BrowserRemotePartitionCookiesDelta = {
          domain: delta.domain,
          cookies: delta.cookies,
          // A remote partition's removal carries no grace mark: its homes
          // never held one back, and the frame's strict key has no such field.
          removedKeys: delta.removedKeys.map(
            ({ domain, name, path, valueDigest }) => ({
              domain,
              name,
              path,
              valueDigest,
            }),
          ),
          capturedAt: delta.issuedAt,
          removalId: null,
        };
        void this.dispatchOrQueueDelta(
          userId,
          target.hostId,
          partition,
          observed,
          justUsed,
        );
      },
    });
    const record: PartitionObserverRecord = {
      userId,
      hostId: target.hostId,
      partition,
      session: partitionSession,
      observer,
    };
    this.observers.set(partition, record);
    this.observersBySession.set(partitionSession, observer);
    this.observersByHostKey.set(hostKeyOf(userId, target.hostId), record);
    observer.attach();
  }

  private disposeObserver(partition: string): void {
    const record = this.observers.get(partition);
    if (record === undefined) return;
    record.observer.dispose();
    this.observers.delete(partition);
    this.observersBySession.delete(record.session);
    const key = hostKeyOf(record.userId, record.hostId);
    if (this.observersByHostKey.get(key) === record) {
      this.observersByHostKey.delete(key);
    }
  }

  private trackEmitWrite(partition: string, promise: Promise<void>): void {
    let set = this.pendingEmitWrites.get(partition);
    if (set === undefined) {
      set = new Set();
      this.pendingEmitWrites.set(partition, set);
    }
    const tracked = promise.catch((error: unknown) => {
      log.warn("[remote-network] persisting pending removals failed", {
        partition,
        error: describeLogError(error),
      });
    });
    const entry = tracked.finally(() => {
      const current = this.pendingEmitWrites.get(partition);
      if (current === undefined) return;
      current.delete(entry);
      if (current.size === 0) this.pendingEmitWrites.delete(partition);
    });
    set.add(entry);
  }

  private async awaitPendingEmitWrites(partition: string): Promise<void> {
    const pending = this.pendingEmitWrites.get(partition);
    if (pending === undefined || pending.size === 0) return;
    await Promise.all([...pending]);
  }

  private tearDown(network: PartitionNetwork, reason: string): void {
    const wasLive = network.credential !== null;
    network.credential = null;
    network.link.end();
    network.listener.destroySockets();
    if (wasLive) {
      log.info("[remote-network] partition network ended", {
        partition: network.partition,
        reason,
      });
    }
  }
}

/**
 * Clears one site in one partition and hands `deliver` the delta that names
 * what the clear removed, from the partition's own before and after, with
 * `witnessedRemovals` (keys the partition's observer watched leave the site
 * and had not yet sent). Each removal names no value: a clear is an
 * instruction, so the home removes its copy whatever value that holds.
 */
async function clearSiteCarryingRemovals(
  domain: string,
  partitionSession: Session,
  visitedOrigins: () => readonly string[],
  witnessedRemovals: readonly BrowserCookieKey[],
  deliver: (delta: BrowserRemotePartitionCookiesDelta) => Promise<void>,
): Promise<void> {
  const before = await browserJarCookies(domain, partitionSession.cookies);
  // A clear that fails part-way may already have taken cookies. What left the
  // jar still goes home before the failure is passed on: a retry finds those
  // cookies gone and would carry nothing.
  let failure: { readonly error: unknown } | null = null;
  try {
    await clearBrowserSite(domain, partitionSession, visitedOrigins);
  } catch (error) {
    failure = { error };
  }
  await deliverClearedRemovals(
    domain,
    partitionSession,
    before,
    witnessedRemovals,
    deliver,
  );
  if (failure !== null) throw failure.error;
}

async function deliverClearedRemovals(
  domain: string,
  partitionSession: Session,
  before: readonly BrowserCookieKey[],
  witnessedRemovals: readonly BrowserCookieKey[],
  deliver: (delta: BrowserRemotePartitionCookiesDelta) => Promise<void>,
): Promise<void> {
  if (before.length === 0 && witnessedRemovals.length === 0) return;
  const after = await browserJarCookies(domain, partitionSession.cookies);
  const afterIds = new Set(after.map((cookie) => cookieKeyId(cookie)));
  const seenRemoved = new Map<string, BrowserRemovedCookieKey>();
  for (const key of [...before, ...witnessedRemovals]) {
    const id = cookieKeyId(key);
    if (!afterIds.has(id) && !seenRemoved.has(id)) {
      seenRemoved.set(id, {
        domain: key.domain,
        name: key.name,
        path: key.path,
        valueDigest: null,
      });
    }
  }
  const removedKeys = [...seenRemoved.values()];
  if (removedKeys.length === 0) return;
  await deliver({
    domain,
    cookies: [...after],
    removedKeys,
    capturedAt: Date.now(),
    removalId: null,
  });
}

/**
 * Settings' "Clear" for one site: its cookies in every remote partition of
 * `userId`, opened this run or not. Every partition is attempted; the first
 * failure is re-thrown at the end. A persisted personal partition's removals
 * reach its home as an instruction, naming no value: carried by the clear
 * itself, with the partition's observer muted for the site when it has one.
 */
export async function clearRemoteSiteForUser(
  userId: string,
  domain: string,
): Promise<void> {
  await everyPartitionOf(userId, async (entry, partitionSession) => {
    const networks = active;
    const visitedOrigins = (): readonly string[] =>
      networks?.visitedOriginsOf(partitionSession) ?? [];
    const record =
      networks?.observerRecordForPartition(entry.partition) ?? null;
    if (networks !== null && record !== null) {
      await networks.clearObservedSite(record, domain, visitedOrigins);
      return;
    }
    if (
      !isPersistedRemotePartition(entry.partition) ||
      networks?.isKnownTeamHost(entry.hostId) === true
    ) {
      await clearBrowserSite(domain, partitionSession, visitedOrigins);
      return;
    }
    await clearSiteCarryingRemovals(
      domain,
      partitionSession,
      visitedOrigins,
      // No observer, so no witnessed removal is waiting to go with it.
      [],
      async (delta) => {
        if (networks !== null) {
          await networks.dispatchOrQueueDelta(
            entry.userId,
            entry.hostId,
            entry.partition,
            delta,
            false,
          );
          return;
        }
        await recordPendingRemotePartitionRemovals({
          userId: entry.userId,
          hostId: entry.hostId,
          domain,
          removedKeys: delta.removedKeys,
          presentCookies: delta.cookies,
          capturedAt: delta.capturedAt,
        });
      },
    );
  });
}

/**
 * "Forget all browser logins": empties every remote partition of `userId` under
 * whole-jar suppression and sends `forgetRemotePartitionCookies` to each
 * non-team home this account holds a partition for. A persisted partition's
 * forget is recorded as pending first and stays pending until that home
 * answers `remotePartitionForgetApplied`, so one lost with a held stream that
 * is rebuilt, or written while offline, is sent again at the next attach.
 * `holdForgetOnHost` is told as each home's forget starts, before its
 * partition is touched.
 */
export async function forgetRemoteLoginsForUser(
  userId: string,
  sendForgetToHost: (hostId: string, forgottenAt: number) => boolean,
  holdForgetOnHost: (hostId: string, forgottenAt: number) => void,
): Promise<void> {
  const forgottenAt = Date.now();
  await everyPartitionOf(userId, async (entry, partitionSession) => {
    active?.bumpForgetEpoch(userId, entry.hostId, forgottenAt);
    holdForgetOnHost(entry.hostId, forgottenAt);
    const observer = active?.observerForPartition(entry.partition) ?? null;
    if (observer !== null) {
      await observer.suppressAll(() => partitionSession.clearStorageData());
    } else {
      await partitionSession.clearStorageData();
    }
    if (active?.isKnownTeamHost(entry.hostId) === true) return;
    if (!isPersistedRemotePartition(entry.partition)) {
      sendForgetToHost(entry.hostId, forgottenAt);
      return;
    }
    await recordPendingRemotePartitionForget(userId, entry.hostId, forgottenAt);
    sendForgetToHost(entry.hostId, forgottenAt);
  });
}

/** The origin of an http(s) URL; `null` for any other. */
function httpOriginOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

async function everyPartitionOf(
  userId: string,
  action: (
    entry: RemotePartitionEntry,
    partitionSession: Session,
  ) => Promise<void>,
): Promise<void> {
  let failure: { readonly error: unknown } | null = null;
  for (const entry of remotePartitionEntriesOfUser(userId)) {
    try {
      await action(
        entry,
        ensureBrowserViewSessionForPartition(entry.partition),
      );
    } catch (error) {
      failure ??= { error };
      log.warn("[remote-network] clearing a remote partition failed", {
        partition: entry.partition,
        error: describeLogError(error),
      });
    }
  }
  if (failure !== null) throw failure.error;
}

/** For `app.on("login")`: see {@link RemoteNetworks.answerChallenge}. */
export function answerRemoteProxyChallenge(
  authInfo: AuthInfo,
): ProxyCredential | "cancel" | null {
  return active?.answerChallenge(authInfo) ?? null;
}

/** For the guest birth gate: see {@link RemoteNetworks.proxyReady}. */
export function remotePartitionProxyReady(
  partition: string,
): Promise<() => boolean> | null {
  if (active !== null) return active.proxyReady(partition);
  return isRemotePartition(partition)
    ? Promise.reject(new Error("no remote network in this run"))
    : null;
}

export function isRemotePartitionSession(candidate: object): boolean {
  return active?.isRemoteSession(candidate) ?? false;
}

/**
 * Whether a certificate Chromium refused as signed by an unknown authority is
 * signed by this partition's machine, or may be: main has not read that
 * machine's certificate, or read it only after the refusal.
 */
export function mayBeSignedByPartitionsMachine(
  candidate: object,
  certificatePem: string,
): boolean {
  return active?.mayBeSignedByHome(candidate, certificatePem) ?? false;
}
