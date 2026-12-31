import type { VerifiedDesktopAuthSessionSnapshot } from "../auth/desktop-auth-session";
import {
  beginDirectoryRead,
  checkDirectoryPins,
  eligibleDirectoryRows,
  registeredHostList,
  stillAdmitted,
} from "../host/registered-host-list";
import { listVolume } from "@traycer/protocol/common/list-volume";
import {
  acceptHostPqKeyForDial,
  admittedHostKeyIdentity,
  observeHostPqKeySignals,
  sameHostStaticKey,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { randomUUID } from "node:crypto";
import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  type FirstPartyClientIdentity,
} from "@traycer/protocol/framework/index";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  PAGE_EGRESS_OPEN_METHOD,
} from "@traycer/protocol/host/tunnel-stream";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import {
  hostTokenBearer,
  hostTokenStreamAuth,
  trackHostTokenMints,
} from "@traycer-clients/shared/auth/host-token-lease";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import { allowsBrowserLoginSync } from "@traycer-clients/shared/host-client/browser-login-ownership";
import type {
  HostDirectoryEntry,
  LocalHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import type { HostTransportEndpoint } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  fetchRegisteredHostsViaHttp,
  hostListItemToDirectoryEntry,
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  opensReleasedWay,
  releasedSignOnForLocalRow,
  processReleasedHosts,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { confirmRowWithin } from "@traycer-clients/shared/host-transport/row-confirmation";
import {
  DEFAULT_DIAL_TIMEOUT_MS,
  DEFAULT_INITIAL_BACKOFF_MS,
  DEFAULT_MAX_BACKOFF_MS,
  DEFAULT_OPEN_ACK_TIMEOUT_MS,
  DEFAULT_PING_INTERVAL_MS,
  DEFAULT_PONG_TIMEOUT_MS,
} from "@traycer-clients/shared/host-transport/transport-config";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { describeLogError, log } from "../app/logger";
import type { TunnelSessionPort } from "../browser-view/remote-network/remote-host-link";

const streamWebSocketFactory = createWhatwgStreamWebSocketFactory();

export interface BrowserSessionsHostTransport {
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  /**
   * Whether the host is attached right now. `false` inside a relay session's
   * resume mask: the stream still reads `open`, but a frame sent there only
   * queues, and a relink that finds a fresh session discards the queue. A
   * direct stream has no mask, so it always answers `true`.
   */
  readonly isHostAttached: () => boolean;
  readonly close: () => void;
}

/**
 * The one place main answers "which host is this id, and how do I dial it".
 *
 * The renderer passes an ID and nothing else. The directory row
 * carries the host's static Noise key, so accepting a renderer-supplied row
 * would let a compromised renderer point main's jar stream at a host it
 * controls - which is the whole ticket.
 */
export interface BrowserSessionsHostDirectory {
  resolve(hostId: string): Promise<HostDirectoryEntry | null>;
  /** The last trusted registry answer, without starting a read. */
  peek(hostId: string): HostDirectoryEntry | null;
  /** A completed registry refresh may change a live stream's owner. */
  subscribe(listener: () => void): () => void;
  /**
   * Every machine the last completed registry read named, one whose key is
   * blocked included; `null` before one. A new set for each read.
   */
  listedHostIds(): ReadonlySet<string> | null;
  /**
   * The address to dial RIGHT NOW, re-read on every (re)dial.
   *
   * A local host that respawns on a new port while a stream is warm is
   * ordinary - a `traycer host restart`, an update install - and a transport
   * holding the address it was built with would retry a dead port until the
   * renderer happened to re-open the stream. `null` while no address is known,
   * which the transport treats as "not dialable yet" and retries.
   */
  endpoint(hostId: string): HostTransportEndpoint | null;
  /**
   * Forgets what was cached for one host, so the next `resolve` re-reads the
   * registry.
   *
   * The cached row is not just an address: it carries the host's static Noise
   * key and its relay attach url, and both are frozen into a remote transport
   * when it is built. A rotated key or a deregistered host therefore strands
   * the stream for as long as the row survives, and nothing about a failed
   * dial would evict it - which is why the stream calls this on the way to a
   * restart rather than waiting for a miss.
   */
  invalidate(hostId: string): void;
  /**
   * Reads the registry again now, keeping the cached rows while it runs, and
   * answers whether a read that STARTED after this call, and after the latest
   * `reset`, completed: `false` on a failed read, or with no bearer to read
   * with. One already running may predate the question, so it is waited out
   * first, and a `reset` during the read is followed by another. Before each
   * read it asks `stillWaiting`; once that is false it starts none and answers
   * `false`. Once `ended` resolves it waits on no read and answers `false`.
   * Never throttled.
   */
  confirmRows(
    stillWaiting: () => boolean,
    ended: Promise<void>,
  ): Promise<boolean>;
  /**
   * Drops the whole cached registry, and the cooldown that guards refetching
   * it, because the identity it was read for has changed.
   *
   * The rows are per ACCOUNT - `listRegisteredHosts` answers for the bearer it
   * was given - but the cache is keyed by host id alone, so a sign-out or an
   * account switch would otherwise let the next account dial the previous
   * account's row for the same id. The cooldown goes with it: a fresh identity
   * is exactly the moment one read is owed rather than deferred. A read still
   * in flight was made for the previous identity, so its answer is dropped.
   */
  reset(): void;
}

export interface BrowserSessionsHostDirectoryDeps {
  readonly directorySession?: () => VerifiedDesktopAuthSessionSnapshot;
  /**
   * Read at call time, not at registration: the IPC layer is wired before the
   * bridge's options are anything a directory read could use, and a value
   * captured then would pin the process to whatever was configured first.
   */
  readonly authnBaseUrl: () => string;
  readonly relayBaseUrl: string;
  /** This machine's own host, or null while none is published. */
  readonly localHost: () => {
    readonly hostId: string;
    readonly websocketUrl: string;
    readonly version: string | null;
  } | null;
  readonly bearerToken: () => string | null;
  /** `fetchRegisteredHostsViaHttp` in production; a double in tests. */
  readonly listRegisteredHosts: typeof fetchRegisteredHostsViaHttp;
  readonly now: () => number;
}

/**
 * The floor between two registry reads a MISS provokes.
 *
 * A miss is renderer-triggered (it names the host id), so an unknown id is a
 * request this process makes to authn on someone else's say-so. One read per
 * window of unknown ids is enough to learn about a host that appeared; a
 * renderer looping ids gets the cached "no" instead of an amplifier. An
 * explicit `invalidate` is not a miss and is never throttled.
 */
const MISS_REFRESH_COOLDOWN_MS = 30_000;

/**
 * Resolves a host id against this machine's own published host first, then the
 * account's registry.
 *
 * The registry answer is CACHED and refetched on a miss (rate-limited) or when
 * a caller invalidates a row: a stream opens rarely, and the renderer's own
 * directory poll remains the app's cadence. No timer of its own, deliberately.
 */
export function createBrowserSessionsHostDirectory(
  deps: BrowserSessionsHostDirectoryDeps,
): BrowserSessionsHostDirectory {
  let cachedRemote = new Map<string, HostDirectoryEntry>();
  let listed: ReadonlySet<string> | null = null;
  let inFlight: Promise<void> | null = null;
  let readingSession: VerifiedDesktopAuthSessionSnapshot | undefined;
  let lastRefreshAt: number | null = null;
  let forced = false;
  /** Registry reads that completed and were adopted. */
  let readsAdopted = 0;
  /**
   * Bumped by `reset`. A read started under an earlier identity answers for
   * that identity: it is not adopted, joined or counted against the floor.
   */
  let generation = 0;
  const listeners = new Set<() => void>();
  let stopKeyObservation: (() => void) | null = null;

  const refresh = async (): Promise<void> => {
    const startedIn = generation;
    const session = deps.directorySession?.();
    const attempt = session && beginDirectoryRead(session);
    const bearerToken = deps.bearerToken();
    if (bearerToken === null) return;
    const result = await deps.listRegisteredHosts(
      deps.authnBaseUrl(),
      bearerToken,
    );
    if (
      startedIn !== generation ||
      deps.bearerToken() !== bearerToken ||
      result.kind !== "ok"
    )
      return;
    const isCurrent = (): boolean =>
      startedIn === generation &&
      deps.bearerToken() === bearerToken &&
      (!session ||
        (session.verified &&
          session.token === bearerToken &&
          deps.directorySession?.() === session &&
          attempt?.current() === true));
    if (!isCurrent() || (attempt && !attempt.observe())) return;
    const offered = result.response.hosts;
    const admitted = await checkDirectoryPins(
      session
        ? eligibleDirectoryRows(offered, session.profile?.userId)
        : offered,
      isCurrent,
    );
    if (!isCurrent()) return;
    admitted.notify();
    if (!isCurrent()) return;
    const hosts = admitted.hosts.filter(stillAdmitted);
    attempt?.publish(
      registeredHostList({
        hosts,
        offered,
        changedStaticKeys: admitted.changedStaticKeys,
        userId: session?.profile?.userId,
      }),
    );
    const next = new Map<string, HostDirectoryEntry>();
    for (const item of hosts) {
      next.set(
        item.hostId,
        hostListItemToDirectoryEntry(item, deps.relayBaseUrl),
      );
    }
    cachedRemote = next;
    listed = new Set(result.response.hosts.map((host) => host.hostId));
    readsAdopted += 1;
    listVolume.note("hosts", "accepted");
    for (const listener of Array.from(listeners)) listener();
  };

  const refreshOnce = (): Promise<void> => {
    const running = inFlight;
    if (running !== null && readingSession === deps.directorySession?.())
      return running;
    // No bearer, no read - and therefore nothing to spend. Checked HERE as
    // well as inside `refresh`, because reaching that early return still
    // consumed the forced flag and still stamped the cooldown from the
    // `finally` below: an account switch sets `forced = true`, and any resolve
    // landing before the new bearer is installed would burn the one fresh read
    // it asked for and arm the floor against the read that could have answered.
    if (deps.bearerToken() === null) return Promise.resolve();
    const since = lastRefreshAt;
    if (
      !forced &&
      since !== null &&
      deps.now() - since < MISS_REFRESH_COOLDOWN_MS
    ) {
      return Promise.resolve();
    }
    // Consumed when the forced read STARTS, not when it succeeds: an
    // invalidation asks for one fresh read, and a failing registry must not
    // turn that request into a standing exemption from the floor.
    forced = false;
    readingSession = deps.directorySession?.();
    const started = refresh()
      .catch((error: unknown) => {
        log.warn("[browser-sessions] host registry read failed", {
          error: describeLogError(error),
        });
      })
      .finally(() => {
        // Stamped on every completed ATTEMPT, not on success. The floor
        // exists because a miss is renderer-triggered, and an unhealthy authn
        // is exactly when a loop of unknown ids would otherwise become one
        // request each - the failure a rate limit is most needed for. Only
        // the read still in flight: one a `reset` set aside stamps nothing.
        if (inFlight !== started) return;
        lastRefreshAt = deps.now();
        inFlight = null;
        readingSession = undefined;
      });
    inFlight = started;
    return started;
  };

  const localEntryFor = (hostId: string): LocalHostDirectoryEntry | null => {
    const local = deps.localHost();
    if (local === null || local.hostId !== hostId) return null;
    return {
      hostId,
      label: hostId,
      kind: "local",
      owner: cachedRemote.get(hostId)?.owner ?? null,
      websocketUrl: local.websocketUrl,
      version: local.version,
      transportDialability: "dialable",
    };
  };

  const currentRemote = (hostId: string): RemoteHostDirectoryEntry | null => {
    const row = cachedRemote.get(hostId);
    if (row === undefined || !isRemoteHostDirectoryEntry(row)) return null;
    return row;
  };

  return {
    peek: (hostId) => localEntryFor(hostId) ?? currentRemote(hostId),
    listedHostIds: () => listed,
    subscribe: (listener) => {
      listeners.add(listener);
      stopKeyObservation ??= observeHostPqKeySignals((signal) => {
        const row = currentRemote(signal.hostId);
        if (
          row === null ||
          !sameHostStaticKey(row.hostId, row.publicKey, signal.publicKey)
        )
          return;
        if (signal.kind === "conflict") cachedRemote.delete(signal.hostId);
        else if (row.pqPublicKey === null) {
          const upgraded: RemoteHostDirectoryEntry = {
            ...row,
            pqPublicKey: signal.pqPublicKey,
          };
          cachedRemote.set(signal.hostId, upgraded);
        }
        for (const notify of listeners) notify();
      });
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stopKeyObservation?.();
          stopKeyObservation = null;
        }
      };
    },
    invalidate: (hostId) => {
      cachedRemote.delete(hostId);
      forced = true;
    },
    confirmRows: async (stillWaiting, ended) => {
      // A `reset` is a mark: a read started before one answers for the
      // identity before it, so another read follows, checked against the
      // generation as it stands once the read has settled. The loop lives no
      // longer than its confirmation: past that it starts no read, under any
      // identity, and waits on none.
      const over = ended.then((): true => true);
      const endsFirst = (read: Promise<void>): Promise<boolean> =>
        Promise.race([read.then((): false => false), over]);
      for (;;) {
        const running = inFlight;
        if (running !== null && (await endsFirst(running))) return false;
        if (!stillWaiting()) return false;
        const before = readsAdopted;
        const startedIn = generation;
        forced = true;
        if (await endsFirst(refreshOnce())) return false;
        if (generation === startedIn) return readsAdopted > before;
      }
    },
    reset: () => {
      generation += 1;
      inFlight = null;
      readingSession = undefined;
      cachedRemote = new Map();
      listed = null;
      lastRefreshAt = null;
      forced = true;
    },
    // The local entry wins. Main reaches a host id through the relay only when
    // it has no local entry for that id. Main then observes no process for the
    // id, so its `HostInstance` stays as the local path last left it.
    endpoint: (hostId) => {
      const entry = localEntryFor(hostId) ?? currentRemote(hostId);
      if (
        entry === null ||
        hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION)
      )
        return null;
      return { hostId, websocketUrl: entry.websocketUrl };
    },
    resolve: async (hostId) => {
      const local = localEntryFor(hostId);
      if (local !== null) {
        // Registry discovery must not delay the browser on this machine.
        if (!cachedRemote.has(hostId)) void refreshOnce();
        return local;
      }
      const cached = currentRemote(hostId);
      if (cached !== null) {
        if (
          acceptHostPqKeyForDial(
            cached.hostId,
            cached.publicKey,
            cached.pqPublicKey,
          )
        )
          return cached;
        forced = true;
      }
      await refreshOnce();
      const refreshed = currentRemote(hostId);
      return refreshed !== null &&
        acceptHostPqKeyForDial(
          refreshed.hostId,
          refreshed.publicKey,
          refreshed.pqPublicKey,
        )
        ? refreshed
        : null;
    },
  };
}

/** Local eligibility and remote principal identity, independent of addresses. */
export function browserSessionsOwnerKey(
  entry: HostDirectoryEntry | null,
): string | null {
  if (entry === null) return null;
  if (entry.kind === "local") {
    return JSON.stringify([
      entry.kind,
      entry.hostId,
      allowsBrowserLoginSync(entry),
    ]);
  }
  return JSON.stringify([
    entry.kind,
    entry.hostId,
    entry.owner?.kind ?? null,
    entry.owner?.id ?? null,
  ]);
}

export function browserSessionsTransportKey(entry: HostDirectoryEntry): string {
  return isRemoteHostDirectoryEntry(entry)
    ? admittedHostKeyIdentity(entry.hostId, entry.publicKey, entry.pqPublicKey)
    : "local";
}

export interface BrowserSessionsTransportDeps {
  readonly authnBaseUrl: () => string;
  readonly bearer: BearerSourceProvider;
  /**
   * Whether the account currently holds a CLOUD capability, read live per
   * attach - main's answer is the jar-plane principal (a signed-in session
   * whose bearer main verified itself), so this and `bearer` are one fact.
   * See `CreateRemoteTransportOptions.cloudAuthorized`: it gates the attach
   * grant mint alone, and an unverified session must not spend one.
   */
  readonly cloudAuthorized: () => boolean;
  /** Re-read on every (re)dial, so a host that moved is followed. */
  readonly endpoint: () => HostTransportEndpoint | null;
  /**
   * The target's row in main's in-memory directory, never a cloud read; read
   * on every remote dial, so a row that left the person is sent no sign-in.
   */
  readonly liveRow: () => HostDirectoryEntry | null;
  /**
   * `BrowserSessionsHostDirectory.confirmRows`. `liveRow` is a cache nothing
   * keeps current, so a remote attach that would carry the sign-in reads the
   * registry again first; a local door never waits on it.
   */
  readonly confirmRow: (
    stillWaiting: () => boolean,
    ended: Promise<void>,
  ) => Promise<boolean>;
  readonly appVersion: string | null;
  /** Main's host-only tokens; the sign-in goes only where `opensReleasedWay` allows. */
  readonly hostTokens: HostTokenSource;
}

/**
 * One `browser.sessions` transport, owned by main.
 *
 * It opens with main's host-only token for the target and recovers a refused
 * or expired one by minting again in main; it never refreshes the sign-in
 * token, which is the renderer's single-flight machinery. A refusal it cannot
 * recover (a person not admitted, a refused sign-in) ends the stream: the
 * renderer sees `failed` and its own `retry()` re-opens it.
 * `hostCredentialMint: null` because provisioning the host's own credential is
 * the renderer's too.
 */
export function openBrowserSessionsTransport(
  target: HostDirectoryEntry,
  userId: string,
  deps: BrowserSessionsTransportDeps,
): BrowserSessionsHostTransport | null {
  if (hostDirectoryEntryNeedsUpdate(target, MINIMUM_HOST_VERSION)) return null;
  const clientIdentity: FirstPartyClientIdentity = {
    kind: "desktop",
    compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
    appVersion: deps.appVersion,
  };
  // This stream carries the desktop's whole cookie jar (snapshots, deltas,
  // host-requested captures), so it is built only for a target PROVEN to be
  // one of the person's own hosts - an allowlist, never a fall-through, since
  // a fall-through hands the jar to every kind nobody thought about. A
  // sandbox's stream carries it only once its host has accepted this desktop
  // (`openedJarAuthorized` in `browser-sessions-owner.ts`). The server pool
  // serves no `browser.*` at all.
  const lane = jarTransportLane(target);
  if (lane === null || target.websocketUrl === null) {
    return null;
  }
  if (lane.kind === "personal-remote") {
    const remote = acquirePersonalRemoteTransport(
      lane.entry,
      userId,
      deps,
      clientIdentity,
    );
    if (remote === null) return null;
    remote.session.start();
    return {
      wsStreamClient: remote.streamClient,
      isHostAttached: () => remote.session.isHostAttached(),
      close: () => {
        remote.session.close();
      },
    };
  }
  const hostTokens = trackHostTokenMints(deps.hostTokens, processReleasedHosts);
  const client = new WsStreamClient<HostStreamRpcRegistry>({
    registry: hostStreamRpcRegistry,
    hostId: target.hostId,
    endpoint: deps.endpoint,
    bearer: hostTokenBearer(
      hostTokens,
      deps.bearer,
      target.hostId,
      ignoreHostTokenState,
    ),
    // Main never refreshes the sign-in, so a refused one ends the stream too.
    releasedSignOn: releasedSignOnForLocalRow(
      deps.liveRow,
      target.hostId,
      userId,
      deps.bearer,
      null,
      hostTokens,
      processReleasedHosts,
    ),
    userId,
    ...hostTokenStreamAuth(
      {
        tokens: hostTokens,
        hosts: processReleasedHosts,
        currentUserId: () => deps.bearer()?.identity.userId ?? null,
        hostId: target.hostId,
        signInRecovery: null,
        onState: ignoreHostTokenState,
        now: Date.now,
      },
      null,
    ),
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: streamWebSocketFactory,
    dialTimeoutMs: DEFAULT_DIAL_TIMEOUT_MS,
    openAckTimeoutMs: DEFAULT_OPEN_ACK_TIMEOUT_MS,
    pingIntervalMs: DEFAULT_PING_INTERVAL_MS,
    pongTimeoutMs: DEFAULT_PONG_TIMEOUT_MS,
    initialBackoffMs: DEFAULT_INITIAL_BACKOFF_MS,
    maxBackoffMs: DEFAULT_MAX_BACKOFF_MS,
    clientIdentity,
  });
  // A renewed token reaches the open stream in place.
  const stopRenewals = deps.hostTokens.subscribe((change) => {
    if (change.userId === userId && change.hostId === target.hostId)
      client.notifyBearerRotated();
  });
  return {
    wsStreamClient: client,
    isHostAttached: () => true,
    close: () => {
      stopRenewals();
      client.close("browser-sessions-stream-closed");
    },
  };
}

/**
 * A view onto main's one relay session to a personal remote computer for one
 * account. The session itself is shared per `(host, account)` by the remote
 * session cache, so every main-process consumer of that computer - the jar
 * stream and the real tabs' tunnels - rides the same connection; `close()`
 * releases only the caller's view.
 */
function acquirePersonalRemoteTransport(
  target: RemoteHostDirectoryEntry,
  userId: string,
  deps: BrowserSessionsTransportDeps,
  clientIdentity: FirstPartyClientIdentity,
): RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry> | null {
  if (target.websocketUrl === null) return null;
  return createRemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>({
    hostId: target.hostId,
    userId,
    relayAttachUrl: target.websocketUrl,
    authnBaseUrl: deps.authnBaseUrl(),
    hostPublicKey: target.publicKey,
    hostPqPublicKey: target.pqPublicKey,
    bearer: deps.bearer,
    hostTokens: deps.hostTokens,
    opensReleasedWay: () => {
      const row = deps.liveRow();
      return row !== null && opensReleasedWay(row, userId);
    },
    // A read that committed has moved the row `liveRow` reads; a failed
    // read, or none by the ceiling, leaves the row last read.
    confirmRowBeforeSignIn: (attach) =>
      confirmRowWithin(deps.confirmRow, attach),
    door: null,
    showsNobodySignedIn: false,
    onState: ignoreHostTokenState,
    cloudAuthorized: deps.cloudAuthorized,
    auth: null,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: streamWebSocketFactory,
    requestId: () => randomUUID(),
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity,
    // The jar stream re-snapshots on replay, and a tunnel closes itself on a
    // reconnect, so the wake sweep may probe it.
    proactiveWakeEligible: true,
  });
}

/**
 * Main's relay session to `target`, as the real tabs' tunnel network uses it,
 * or `null` for one main builds no session to: a team's, and this machine's own
 * host.
 */
export function openRemoteTunnelSession(
  target: HostDirectoryEntry,
  userId: string,
  deps: BrowserSessionsTransportDeps,
): TunnelSessionPort | null {
  if (hostDirectoryEntryNeedsUpdate(target, MINIMUM_HOST_VERSION)) return null;
  if (!allowsBrowserLoginSync(target) || !isRemoteHostDirectoryEntry(target)) {
    return null;
  }
  const remote = acquirePersonalRemoteTransport(target, userId, deps, {
    kind: "desktop",
    compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
    appVersion: deps.appVersion,
  });
  if (remote === null) return null;
  const session = remote.session;
  session.start();
  return {
    isReady: () => session.isReady(),
    isHostAttached: () => session.isHostAttached(),
    isClosed: () => session.isClosed(),
    tunnelSupport: () =>
      session.getMethodSupport(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD),
    egressSupport: () => session.getMethodSupport(PAGE_EGRESS_OPEN_METHOD),
    openTunnelStream: (request) =>
      session.subscribe(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD, request),
    openEgressStream: (request) =>
      session.subscribe(PAGE_EGRESS_OPEN_METHOD, request),
    onReady: (listener) => session.subscribeHostAttached(listener),
    onSupportChange: (listener) => session.subscribeMethodSupport(listener),
    onClosed: (listener) =>
      session.onClosed(() => {
        listener(session.terminalFatal() !== null);
      }),
    close: () => {
      session.close();
    },
  };
}

/** Main draws no state of a host; the renderer's own connections raise it. */
function ignoreHostTokenState(): void {}

/**
 * Which jar transport `target` may have, or `null` for none. The two lanes
 * are the whole allowlist: this machine's own host, and a registry host no
 * team owns.
 */
function jarTransportLane(target: HostDirectoryEntry):
  | { readonly kind: "local" }
  | {
      readonly kind: "personal-remote";
      readonly entry: RemoteHostDirectoryEntry;
    }
  | null {
  if (!allowsBrowserLoginSync(target)) return null;
  if (target.kind === "local") {
    return { kind: "local" };
  }
  if (target.kind === "remote" && isRemoteHostDirectoryEntry(target)) {
    return { kind: "personal-remote", entry: target };
  }
  return null;
}

export function openMcpLoginSession(
  target: HostDirectoryEntry,
  userId: string,
  deps: BrowserSessionsTransportDeps,
): Pick<
  RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>["session"],
  | "isClosed"
  | "isHostAttached"
  | "getMethodSupport"
  | "subscribe"
  | "subscribeHostAttached"
  | "subscribeMethodSupport"
  | "start"
  | "onClosed"
  | "close"
> | null {
  if (
    !isRemoteHostDirectoryEntry(target) ||
    target.owner?.kind !== "user" ||
    target.owner.id !== userId
  )
    return null;
  return (
    acquirePersonalRemoteTransport(target, userId, deps, {
      kind: "desktop",
      compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
      appVersion: deps.appVersion,
    })?.session ?? null
  );
}
