import type { AuthInfo, Session } from "electron";
import type { StreamMethodSupport } from "@traycer/protocol/host-transport/stream-session";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isPersonalRemoteHost } from "@traycer-clients/shared/host-client/personal-remote-host";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { describeLogError, log } from "../../app/logger";
import { ensureBrowserViewSessionForPartition } from "../browser-session";
import { clearBrowserSite } from "../storage/browser-storage-state";
import type { RemoteEgressMode } from "./remote-destination";
import {
  REMOTE_CONNECT_TIMEOUT_MS,
  RemoteHostLink,
  type RemoteHostSupport,
  type TunnelSessionPort,
} from "./remote-host-link";
import {
  isRemoteIsolatedPartition,
  isRemotePartition,
  recordedRemotePartitionMode,
  recordRemotePartition,
  remoteIsolatedPartitionFor,
  remotePartitionFor,
  remotePartitionsOfUser,
  removeRemotePartitions,
  setRemotePartitionMode,
} from "./remote-partition-store";
import {
  mintProxyCredential,
  RemoteProxyListener,
  type ProxyCredential,
  type ResolvedAddress,
} from "./remote-proxy-listener";

/**
 * What `ensure` answers for one computer.
 *
 * - `ready`: the partition exists, its listener is up, its credential minted
 *   and its proxy set; a guest may be born into it.
 * - `unsupported`: the computer's session does not carry the tunnel stream
 *   (it did not advertise tunnel streams, or its manifest lacks the method),
 *   or main builds no session to a computer of its kind. No partition, no
 *   credential: its tabs stay streamed.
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

export interface RemoteNetworksDeps {
  /** Main's verified account, never a renderer's word; `null` while none. */
  readonly userId: () => string | null;
  /** Main's own directory: the row a network is built for is main's record. */
  readonly directory: {
    resolve(hostId: string): Promise<HostDirectoryEntry | null>;
    peek(hostId: string): HostDirectoryEntry | null;
    listedHostIds?: () => ReadonlySet<string> | null;
  };
  /**
   * Main's relay session to one computer for one account, or `null` for a
   * kind main builds no session to.
   */
  readonly openSession: (
    target: RemoteHostDirectoryEntry,
    userId: string,
  ) => TunnelSessionPort | null;
  /** Closes every guest drawn in `partitionSession`, in every window. */
  readonly closeGuests: (partitionSession: Session) => Promise<void>;
  readonly lookup: (host: string) => Promise<readonly ResolvedAddress[]>;
}

interface PartitionNetwork {
  readonly partition: string;
  readonly userId: string;
  readonly hostId: string;
  readonly isolated: boolean;
  /** Committed egress mode after the latest settled setup or transition. */
  mode: RemoteEgressMode;
  /** Latest requested egress mode from directory/session support changes. */
  desiredMode: RemoteEgressMode;
  /** Monotonic per-network token; only the newest transition commits mode/disk state. */
  modeEpoch: number;
  upgradingToModeB: boolean;
  setupFailed: boolean;
  modeQueue: Promise<void>;
  readonly session: Session;
  readonly listener: RemoteProxyListener;
  readonly port: number;
  /** `setProxy` (plus any Mode A -> B SW/cache wipe and queued mode transitions). */
  proxyReady: Promise<void>;
  credential: ProxyCredential | null;
  link: RemoteHostLink;
  /** The row's owner, which a live network must keep. */
  ownerKey: string;
  /** The row's relay address and key the current session was opened with. */
  transportKey: string | null;
}

/**
 * Chosen by main from its record of the home's kind and the home's
 * `egressTunnel.open` support: sandbox/team homes are always `home-only`; a
 * personal computer runs Mode B (`home-only`) when it offers
 * `egressTunnel.open` and stays on Mode A (`direct`) when it does not.
 */
function egressModeFor(
  target: RemoteHostDirectoryEntry,
  egressSupport: StreamMethodSupport,
): RemoteEgressMode {
  if (!isPersonalRemoteHost(target)) return "home-only";
  return egressSupport === "supported" ? "home-only" : "direct";
}

async function clearModeAServiceWorkersAndCache(
  partitionSession: Session,
): Promise<void> {
  await partitionSession.clearStorageData({
    storages: ["serviceworkers", "cachestorage"],
  });
  await partitionSession.clearCache();
}

function ownerKeyOf(entry: RemoteHostDirectoryEntry): string {
  return JSON.stringify([entry.owner?.kind ?? null, entry.owner?.id ?? null]);
}

function transportKeyOf(entry: RemoteHostDirectoryEntry): string {
  return JSON.stringify([entry.publicKey, entry.websocketUrl]);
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
   * Partitions whose Mode B setup or upgrade wipe failed and were retired;
   * keeps `isHostEgressContained` false until a fresh `ensure` succeeds or the
   * partition/account/host is removed.
   */
  private readonly failedPartitions = new Map<
    string,
    { readonly userId: string; readonly hostId: string }
  >();
  private readonly pending = new Map<string, Promise<RemoteNetworkAnswer>>();
  private readonly pendingIsolatedReleases = new Map<string, Promise<void>>();
  private readonly sessions = new WeakMap<object, Session>();
  private readonly containmentListeners = new Set<() => void>();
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

  private async awaitSettledProxyReady(
    userId: string,
    partition: string,
    network: PartitionNetwork,
  ): Promise<boolean> {
    let readyPromise = network.proxyReady;
    while (true) {
      try {
        await readyPromise;
      } catch {
        return false;
      }
      if (
        this.disposed ||
        this.deps.userId() !== userId ||
        network.credential === null ||
        network.setupFailed ||
        this.networks.get(partition) !== network
      ) {
        return false;
      }
      if (network.proxyReady === readyPromise) return true;
      readyPromise = network.proxyReady;
    }
  }

  private async ensurePartitionNow(
    userId: string,
    hostId: string,
    partitionForTarget: (resolvedHostId: string) => string,
    isolated: boolean,
  ): Promise<RemoteNetworkAnswer> {
    const target = asRemoteEntry(await this.deps.directory.resolve(hostId));
    if (target === null) return { kind: "unavailable" };
    const partition = partitionForTarget(target.hostId);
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
      const liveTarget =
        asRemoteEntry(this.deps.directory.peek(hostId)) ?? target;
      const liveSupport = existing.link.currentSupport();
      if (
        liveSupport !== null &&
        liveSupport.ready &&
        liveSupport.loopback !== "unknown" &&
        liveSupport.egress !== "unknown"
      ) {
        if (
          !isPersonalRemoteHost(liveTarget) &&
          liveSupport.egress !== "supported"
        ) {
          this.tearDown(existing, "egress-unsupported");
          this.retireListener(existing);
          this.notifyContainmentChange();
          await this.deps.closeGuests(existing.session).catch(() => undefined);
          return { kind: "unsupported" };
        }
        const desiredMode = egressModeFor(liveTarget, liveSupport.egress);
        if (desiredMode !== existing.desiredMode) {
          void this.transitionNetworkMode(existing, desiredMode).catch(
            () => undefined,
          );
        }
      }
      if (!isPersonalRemoteHost(liveTarget) && existing.mode === "direct") {
        void this.transitionNetworkMode(existing, "home-only").catch(
          () => undefined,
        );
      }
      if (!(await this.awaitSettledProxyReady(userId, partition, existing))) {
        return { kind: "unavailable" };
      }
      if (!isPersonalRemoteHost(liveTarget) && existing.mode !== "home-only") {
        return { kind: "unavailable" };
      }
      return { kind: "ready", partition, mode: existing.mode };
    }
    const link = this.createLink(userId, target.hostId, partition);
    const probed = await link.probeSupport(REMOTE_CONNECT_TIMEOUT_MS);
    if (this.disposed || this.deps.userId() !== userId) {
      link.end();
      return { kind: "unavailable" };
    }
    if (probed.kind !== "settled" || probed.loopback !== "supported") {
      link.end();
      if (probed.kind === "no-session" || probed.kind === "settled") {
        log.info("[remote-network] computer has no tunnel network", {
          computer: target.label,
        });
        return { kind: "unsupported" };
      }
      return { kind: "unavailable" };
    }
    if (this.disposed || this.deps.userId() !== userId || link.isEnded()) {
      link.end();
      return { kind: "unavailable" };
    }
    const afterProbe = asRemoteEntry(this.deps.directory.peek(hostId));
    if (afterProbe === null) {
      link.end();
      return { kind: "unavailable" };
    }
    if (!isPersonalRemoteHost(afterProbe) && probed.egress !== "supported") {
      link.end();
      if (existing !== undefined && this.networks.get(partition) === existing) {
        this.tearDown(existing, "egress-unsupported");
        this.retireListener(existing);
        this.notifyContainmentChange();
        await this.deps.closeGuests(existing.session).catch(() => undefined);
      }
      log.info(
        "[remote-network] sandbox or team home does not offer egress tunnel",
        {
          computer: afterProbe.label,
        },
      );
      return { kind: "unsupported" };
    }
    const mode = egressModeFor(afterProbe, probed.egress);
    if (existing !== undefined && this.networks.get(partition) !== existing) {
      existing = undefined;
    }
    if (
      existing !== undefined &&
      (existing.setupFailed ||
        existing.upgradingToModeB ||
        existing.mode !== mode ||
        existing.desiredMode !== mode)
    ) {
      // The home's mode changed or prior setup failed since this run built the
      // listener: replace it rather than re-arming stale state.
      this.retireListener(existing);
      existing = undefined;
    }
    const createdFresh = existing === undefined;
    const network =
      existing ??
      (await this.createNetwork(
        userId,
        afterProbe,
        partition,
        link,
        isolated,
        mode,
      ));
    if (network === null) {
      link.end();
      return { kind: "unavailable" };
    }
    const liveTarget = asRemoteEntry(this.deps.directory.peek(hostId));
    const liveSupport = link.currentSupport();
    const liveMode =
      liveTarget === null
        ? null
        : egressModeFor(liveTarget, liveSupport?.egress ?? probed.egress);
    const nonPersonalWithoutEgress =
      liveTarget !== null &&
      !isPersonalRemoteHost(liveTarget) &&
      liveSupport !== null &&
      liveSupport.ready &&
      liveSupport.egress !== "supported";
    if (
      this.disposed ||
      this.deps.userId() !== userId ||
      this.networks.get(partition) !== network ||
      liveTarget === null ||
      nonPersonalWithoutEgress ||
      liveMode !== network.desiredMode ||
      link.isEnded()
    ) {
      link.end();
      if (this.networks.get(partition) === network) {
        this.tearDown(
          network,
          nonPersonalWithoutEgress ? "egress-unsupported" : "stale",
        );
        if (createdFresh || this.disposed || this.deps.userId() !== userId) {
          this.retireListener(network);
        }
      }
      if (nonPersonalWithoutEgress) {
        this.notifyContainmentChange();
        await this.deps.closeGuests(network.session).catch(() => undefined);
        return { kind: "unsupported" };
      }
      return { kind: "unavailable" };
    }
    if (network.link !== link) {
      network.link.end();
      network.link = link;
    }
    network.ownerKey = ownerKeyOf(liveTarget);
    network.transportKey = transportKeyOf(liveTarget);
    if (!network.setupFailed && this.networks.get(partition) === network) {
      network.credential = mintProxyCredential();
    }
    if (!(await this.awaitSettledProxyReady(userId, partition, network))) {
      if (this.networks.get(partition) === network) {
        this.tearDown(network, "setup-failed");
        this.retireListener(network);
      }
      return { kind: "unavailable" };
    }
    this.failedPartitions.delete(partition);
    this.notifyContainmentChange();
    log.info("[remote-network] partition network ready", {
      computer: liveTarget.label,
      partition,
    });
    return { kind: "ready", partition, mode: network.mode };
  }

  private async createNetwork(
    userId: string,
    target: RemoteHostDirectoryEntry,
    partition: string,
    link: RemoteHostLink,
    isolated: boolean,
    mode: RemoteEgressMode,
  ): Promise<PartitionNetwork | null> {
    const networkRef: { current: PartitionNetwork | null } = { current: null };
    const listener = new RemoteProxyListener({
      partition,
      mode,
      credential: () => networkRef.current?.credential ?? null,
      connectHome: (connectTarget, handlers) =>
        (networkRef.current?.link ?? link).connect(connectTarget, handlers),
      connectEgress: (connectTarget, handlers) =>
        (networkRef.current?.link ?? link).connectEgress(
          connectTarget,
          handlers,
        ),
      lookup: this.deps.lookup,
    });
    let port: number;
    try {
      port = await listener.listen();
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
    this.installDnsPrefetchHeaderPolicy(partition, partitionSession);
    const needsModeBWipe =
      mode === "home-only" &&
      !isolated &&
      recordedRemotePartitionMode(partition) !== "home-only";
    const network: PartitionNetwork = {
      partition,
      userId,
      hostId: target.hostId,
      isolated,
      mode,
      desiredMode: mode,
      modeEpoch: 1,
      upgradingToModeB: needsModeBWipe,
      setupFailed: false,
      modeQueue: Promise.resolve(),
      session: partitionSession,
      listener,
      port,
      proxyReady: Promise.resolve(),
      credential: null,
      link,
      ownerKey: ownerKeyOf(target),
      transportKey: null,
    };
    networkRef.current = network;
    this.networks.set(partition, network);
    this.networksByPort.set(port, network);
    const initialRun = this.runInitialSetup(network, needsModeBWipe);
    void initialRun.catch(() => undefined);
    network.modeQueue = initialRun.catch(() => undefined);
    network.proxyReady = initialRun;
    return network;
  }

  private async runInitialSetup(
    network: PartitionNetwork,
    needsModeBWipe: boolean,
  ): Promise<void> {
    const epoch = network.modeEpoch;
    const initialMode = network.mode;
    try {
      // Loopback is not bypassed and there is no direct fallback: every
      // request of the partition, loopback included, goes to this listener.
      await network.session.setProxy({
        mode: "fixed_servers",
        proxyRules: `127.0.0.1:${network.port}`,
        proxyBypassRules: "<-loopback>",
      });
      if (needsModeBWipe) {
        await network.session.closeAllConnections();
        await clearModeAServiceWorkersAndCache(network.session);
      }
      if (network.modeEpoch !== epoch) return;
      if (
        !network.isolated &&
        recordedRemotePartitionMode(network.partition) !== initialMode
      ) {
        await setRemotePartitionMode(network.partition, initialMode);
      }
      if (network.modeEpoch === epoch) {
        network.upgradingToModeB = false;
        this.notifyContainmentChange();
      }
    } catch (error) {
      network.setupFailed = true;
      network.upgradingToModeB = false;
      this.failedPartitions.set(network.partition, {
        userId: network.userId,
        hostId: network.hostId,
      });
      this.tearDown(network, "setup-failed");
      if (this.networks.get(network.partition) === network) {
        this.retireListener(network);
      }
      this.notifyContainmentChange();
      throw error;
    }
  }

  private installDnsPrefetchHeaderPolicy(
    partition: string,
    partitionSession: Session,
  ): void {
    partitionSession.webRequest.onHeadersReceived((details, callback) => {
      const network = this.networks.get(partition);
      if (
        network === undefined ||
        (network.mode !== "home-only" && network.desiredMode !== "home-only")
      ) {
        callback({});
        return;
      }
      const nextHeaders: Record<string, string | string[]> = {};
      for (const [key, value] of Object.entries(
        details.responseHeaders ?? {},
      )) {
        if (key.toLowerCase() === "x-dns-prefetch-control") continue;
        nextHeaders[key] = value;
      }
      nextHeaders["X-DNS-Prefetch-Control"] = ["off"];
      callback({ responseHeaders: nextHeaders });
    });
  }

  private createLink(
    userId: string,
    hostId: string,
    partition: string,
  ): RemoteHostLink {
    const link: RemoteHostLink = new RemoteHostLink({
      openSession: () => {
        if (this.deps.userId() !== userId) return null;
        const row = asRemoteEntry(this.deps.directory.peek(hostId));
        if (row === null) return null;
        const network = this.networks.get(partition);
        if (network !== undefined && network.link === link) {
          network.transportKey = transportKeyOf(row);
        }
        return this.deps.openSession(row, userId);
      },
      onEndedForGood: () => {
        const network = this.networks.get(partition);
        if (network !== undefined && network.link === link) {
          this.tearDown(network, "session-ended");
        }
      },
      onSupportChange: (support) => {
        this.handleLinkSupportChange(partition, link, support);
      },
    });
    return link;
  }

  private handleLinkSupportChange(
    partition: string,
    link: RemoteHostLink,
    support: RemoteHostSupport,
  ): void {
    const network = this.networks.get(partition);
    if (
      this.disposed ||
      network === undefined ||
      network.link !== link ||
      network.credential === null
    ) {
      return;
    }
    if (
      !support.ready ||
      support.loopback === "unknown" ||
      support.egress === "unknown"
    ) {
      return;
    }
    const row = asRemoteEntry(this.deps.directory.peek(network.hostId));
    if (row === null) return;
    if (!isPersonalRemoteHost(row) && support.egress !== "supported") {
      // Sandbox and team homes may never fall back to Mode A.
      this.tearDown(network, "egress-unsupported");
      this.retireListener(network);
      this.notifyContainmentChange();
      void this.deps.closeGuests(network.session).catch(() => undefined);
      return;
    }
    const desiredMode = egressModeFor(row, support.egress);
    if (desiredMode !== network.desiredMode) {
      void this.transitionNetworkMode(network, desiredMode).catch((error) => {
        log.warn("[remote-network] partition mode transition failed", {
          partition,
          error: describeLogError(error),
        });
      });
    }
  }

  private transitionNetworkMode(
    network: PartitionNetwork,
    targetMode: RemoteEgressMode,
  ): Promise<void> {
    network.desiredMode = targetMode;
    const epoch = (network.modeEpoch += 1);
    if (targetMode === "home-only") {
      network.upgradingToModeB = true;
      network.listener.setMode("home-only");
      network.listener.destroySockets();
      this.notifyContainmentChange();
    } else {
      // A newer Mode A fallback supersedes pending Mode B notification once committed,
      // while leaving existing listener containment intact until prior queued work settles.
      this.notifyContainmentChange();
    }
    const run = network.modeQueue.then(async () => {
      if (
        this.disposed ||
        this.networks.get(network.partition) !== network ||
        network.credential === null ||
        network.setupFailed
      ) {
        return;
      }
      if (network.modeEpoch !== epoch) return;
      if (targetMode === "home-only") {
        try {
          await this.deps.closeGuests(network.session);
          network.listener.destroySockets();
          await network.session.closeAllConnections();
          await clearModeAServiceWorkersAndCache(network.session);
          if (network.modeEpoch !== epoch) return;
          if (!network.isolated) {
            await setRemotePartitionMode(network.partition, "home-only");
          }
          if (network.modeEpoch !== epoch) return;
          network.mode = "home-only";
          network.listener.setMode("home-only");
          network.upgradingToModeB = false;
          this.failedPartitions.delete(network.partition);
          this.notifyContainmentChange();
          log.info("[remote-network] partition upgraded to mode B", {
            partition: network.partition,
          });
        } catch (error) {
          network.setupFailed = true;
          network.upgradingToModeB = false;
          this.failedPartitions.set(network.partition, {
            userId: network.userId,
            hostId: network.hostId,
          });
          this.tearDown(network, "upgrade-failed");
          if (this.networks.get(network.partition) === network) {
            this.networks.delete(network.partition);
            network.listener.close();
          }
          this.notifyContainmentChange();
          throw error;
        }
        return;
      }
      if (network.modeEpoch !== epoch) return;
      network.upgradingToModeB = false;
      network.mode = "direct";
      network.listener.setMode("direct");
      if (!network.isolated) {
        await setRemotePartitionMode(network.partition, "direct");
      }
      if (network.modeEpoch !== epoch) return;
      this.failedPartitions.delete(network.partition);
      this.notifyContainmentChange();
      log.info("[remote-network] partition fell back to mode A", {
        partition: network.partition,
      });
    });
    network.modeQueue = run.catch(() => undefined);
    const priorReady = network.proxyReady;
    const nextReady = priorReady.catch(() => undefined).then(() => run);
    void nextReady.catch(() => undefined);
    network.proxyReady = nextReady;
    return run;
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
  proxyReady(partition: string): Promise<void> | null {
    if (!isRemotePartition(partition)) return null;
    const network = this.networks.get(partition);
    if (network === undefined || network.credential === null) {
      return Promise.reject(
        new Error("the remote partition has no network in this run"),
      );
    }
    return network.proxyReady;
  }

  isRemoteSession(candidate: object): boolean {
    return this.sessions.has(candidate);
  }

  isPartitionEgressContained(partition: string): boolean {
    if (this.disposed) return false;
    const network = this.networks.get(partition);
    return (
      network !== undefined &&
      network.credential !== null &&
      !network.setupFailed &&
      network.desiredMode === "home-only"
    );
  }

  isSessionEgressContained(candidate: object): boolean {
    if (this.disposed) return false;
    for (const network of this.networks.values()) {
      if (
        network.session === candidate &&
        network.credential !== null &&
        !network.setupFailed &&
        network.desiredMode === "home-only"
      ) {
        return true;
      }
    }
    return false;
  }

  isHostEgressContained(input: {
    readonly userId: string;
    readonly hostId: string;
    readonly hostSupportsEgressTunnel: boolean;
  }): boolean {
    if (this.disposed || !input.hostSupportsEgressTunnel) return false;
    for (const failed of this.failedPartitions.values()) {
      if (failed.userId === input.userId && failed.hostId === input.hostId) {
        return false;
      }
    }
    for (const network of this.networks.values()) {
      if (network.userId !== input.userId || network.hostId !== input.hostId) {
        continue;
      }
      if (
        network.credential === null ||
        network.setupFailed ||
        network.mode !== "home-only" ||
        network.desiredMode !== "home-only" ||
        network.upgradingToModeB
      ) {
        return false;
      }
    }
    return true;
  }

  subscribeContainmentChange(listener: () => void): () => void {
    this.containmentListeners.add(listener);
    return () => {
      this.containmentListeners.delete(listener);
    };
  }

  private notifyContainmentChange(): void {
    if (this.disposed) return;
    for (const listener of [...this.containmentListeners]) {
      listener();
    }
  }

  /**
   * "Clear" one site on a real tab: the site's cookies in that tab's own
   * partition, and nowhere else.
   */
  async clearSiteInTab(domain: string, guestSession: object): Promise<void> {
    const partitionSession = this.sessions.get(guestSession);
    if (partitionSession === undefined) return;
    await clearBrowserSite(domain, partitionSession, () => []);
  }

  /**
   * Ends every network not of `userId` (every network for `null`): its
   * sockets are destroyed, its held connections fail, its credential is
   * invalidated. Listeners and data stay.
   */
  endNetworksExcept(userId: string | null): void {
    for (const [partition, failed] of this.failedPartitions) {
      if (failed.userId !== userId) {
        this.failedPartitions.delete(partition);
      }
    }
    for (const network of [...this.networks.values()]) {
      if (network.userId !== userId) {
        this.tearDown(network, "account");
        if (network.isolated) this.retireListener(network);
      }
    }
  }

  /**
   * Follows main's directory after a completed read: a computer that left the
   * account's list, or changed owner, ends its network for good; a new relay
   * address or key replaces its session.
   */
  followDirectory(): void {
    for (const [partition, failed] of this.failedPartitions) {
      if (asRemoteEntry(this.deps.directory.peek(failed.hostId)) === null) {
        this.failedPartitions.delete(partition);
      }
    }
    for (const network of [...this.networks.values()]) {
      if (network.credential === null) continue;
      const row = asRemoteEntry(this.deps.directory.peek(network.hostId));
      if (row === null || ownerKeyOf(row) !== network.ownerKey) {
        this.tearDown(network, "computer-removed");
        if (network.isolated) {
          this.retireListener(network);
          void this.deps.closeGuests(network.session).catch(() => undefined);
        }
        continue;
      }
      if (
        network.transportKey !== null &&
        transportKeyOf(row) !== network.transportKey
      ) {
        network.link.replaceSession();
      }
      if (!isPersonalRemoteHost(row) && network.desiredMode === "direct") {
        void this.transitionNetworkMode(network, "home-only").catch((error) => {
          log.warn("[remote-network] partition mode transition failed", {
            partition: network.partition,
            error: describeLogError(error),
          });
        });
      }
    }
    const userId = this.deps.userId();
    const listedHostIds = this.deps.directory.listedHostIds?.() ?? null;
    if (
      userId !== null &&
      listedHostIds !== null &&
      remotePartitionsOfUser(userId).length > 0
    ) {
      void removeRemotePartitions(
        (entry) => entry.userId === userId && !listedHostIds.has(entry.hostId),
      ).catch((error: unknown) => {
        log.warn("[remote-network] departed host partition removal failed", {
          error: describeLogError(error),
        });
      });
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
        await this.removePartition(partition);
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
   * Before a partition's data is removed: its network ends, its guests close,
   * its listener closes, and its credential is never accepted again.
   */
  async removePartition(partition: string): Promise<void> {
    this.failedPartitions.delete(partition);
    const network = this.networks.get(partition);
    if (network === undefined) return;
    this.tearDown(network, "removed");
    this.retireListener(network);
    await this.deps.closeGuests(
      ensureBrowserViewSessionForPartition(partition),
    );
  }

  /** The listener stops accepting and its port names no partition again. */
  private retireListener(network: PartitionNetwork): void {
    this.networks.delete(network.partition);
    this.networksByPort.delete(network.port);
    network.listener.close();
  }

  /** Quit: every network ends and every listener closes; data stays on disk. */
  dispose(): void {
    this.disposed = true;
    this.containmentListeners.clear();
    this.failedPartitions.clear();
    for (const network of this.networks.values()) {
      this.tearDown(network, "quit");
      network.listener.close();
    }
    this.networks.clear();
    this.networksByPort.clear();
    if (active === this) active = null;
  }

  private tearDown(network: PartitionNetwork, reason: string): void {
    const wasLive = network.credential !== null;
    network.credential = null;
    network.link.end();
    network.listener.destroySockets();
    if (wasLive) {
      this.notifyContainmentChange();
      log.info("[remote-network] partition network ended", {
        partition: network.partition,
        reason,
      });
    }
  }
}

/**
 * Settings' "Clear" for one site: its cookies in every remote partition of
 * `userId`, opened this run or not. Every partition is attempted; the first
 * failure is re-thrown at the end.
 */
export async function clearRemoteSiteForUser(
  userId: string,
  domain: string,
): Promise<void> {
  await everyPartitionOf(userId, (partitionSession) =>
    clearBrowserSite(domain, partitionSession, () => []),
  );
}

/** "Forget all browser logins": every remote partition of `userId`, emptied. */
export async function forgetRemoteLoginsForUser(userId: string): Promise<void> {
  await everyPartitionOf(userId, (partitionSession) =>
    partitionSession.clearStorageData(),
  );
}

async function everyPartitionOf(
  userId: string,
  action: (partitionSession: Session) => Promise<void>,
): Promise<void> {
  let failure: { readonly error: unknown } | null = null;
  for (const partition of remotePartitionsOfUser(userId)) {
    try {
      await action(ensureBrowserViewSessionForPartition(partition));
    } catch (error) {
      failure ??= { error };
      log.warn("[remote-network] clearing a remote partition failed", {
        partition,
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
): Promise<void> | null {
  if (active !== null) return active.proxyReady(partition);
  return isRemotePartition(partition)
    ? Promise.reject(new Error("no remote network in this run"))
    : null;
}

export function isRemotePartitionSession(candidate: object): boolean {
  return active?.isRemoteSession(candidate) ?? false;
}

export function isRemotePartitionEgressContained(partition: string): boolean {
  return active?.isPartitionEgressContained(partition) ?? false;
}

export function isRemoteSessionEgressContained(candidate: object): boolean {
  return active?.isSessionEgressContained(candidate) ?? false;
}
