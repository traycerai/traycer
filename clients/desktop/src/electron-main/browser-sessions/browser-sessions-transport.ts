import { randomUUID } from "node:crypto";
import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  type FirstPartyClientIdentity,
  type SchemaVersion,
} from "@traycer/protocol/framework/index";
import type {
  BrowserSessionsClientFrame,
  BrowserSessionsServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  EGRESS_TUNNEL_OPEN_METHOD,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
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
import { isTeamComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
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
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "@traycer-clients/shared/host-transport/remote/index";
import type {
  ParamsOf,
  StreamMethodSupport,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import { isPersonalRemoteHost } from "@traycer-clients/shared/host-client/personal-remote-host";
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
   * Host ids in the most recent adopted registry read for the active account,
   * or `null` before the first registry read has been adopted (or after `reset`).
   * Used to clean up persisted partitions whose home has left the account.
   */
  listedHostIds?: () => ReadonlySet<string> | null;
  /**
   * Adopts a registry host list already fetched and key-pinned by main for the
   * active account, without triggering a duplicate `GET /api/v3/hosts`.
   */
  adoptRegisteredHosts?: (hosts: readonly HostListItem[]) => void;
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
  let inFlight: Promise<void> | null = null;
  let lastRefreshAt: number | null = null;
  let forced = false;
  /** Registry reads that completed and were adopted. */
  let readsAdopted = 0;
  /** Whether the current `generation` has adopted an authoritative registry list. */
  let hasAdoptedCurrentRead = false;
  /**
   * Bumped by `reset`. A read started under an earlier identity answers for
   * that identity: it is not adopted, joined or counted against the floor.
   */
  let generation = 0;
  const listeners = new Set<() => void>();

  const adoptHosts = (hosts: readonly HostListItem[]): void => {
    const next = new Map<string, HostDirectoryEntry>();
    for (const item of hosts) {
      next.set(
        item.hostId,
        hostListItemToDirectoryEntry(item, deps.relayBaseUrl),
      );
    }
    cachedRemote = next;
    hasAdoptedCurrentRead = true;
    readsAdopted += 1;
    for (const listener of Array.from(listeners)) listener();
  };

  const refresh = async (): Promise<void> => {
    const startedIn = generation;
    const bearerToken = deps.bearerToken();
    if (bearerToken === null) return;
    const result = await deps.listRegisteredHosts(
      deps.authnBaseUrl(),
      bearerToken,
    );
    if (startedIn !== generation || result.kind !== "ok") return;
    adoptHosts(result.response.hosts);
  };

  const refreshOnce = (): Promise<void> => {
    const running = inFlight;
    if (running !== null) return running;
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

  return {
    peek: (hostId) => localEntryFor(hostId) ?? cachedRemote.get(hostId) ?? null,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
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
    listedHostIds: () =>
      hasAdoptedCurrentRead ? new Set(cachedRemote.keys()) : null,
    adoptRegisteredHosts: (hosts) => {
      adoptHosts(hosts);
    },
    reset: () => {
      generation += 1;
      inFlight = null;
      cachedRemote = new Map();
      hasAdoptedCurrentRead = false;
      lastRefreshAt = null;
      forced = true;
    },
    // The local entry wins. Main reaches a host id through the relay only when
    // it has no local entry for that id. Main then observes no process for the
    // id, so its `HostInstance` stays as the local path last left it.
    endpoint: (hostId) => {
      const entry = localEntryFor(hostId) ?? cachedRemote.get(hostId) ?? null;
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
      const cached = cachedRemote.get(hostId);
      if (cached !== undefined) return cached;
      await refreshOnce();
      return cachedRemote.get(hostId) ?? null;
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
  // sandbox's kernel would hold the Noise session before any
  // application-level refusal could run, so no jar transport is ever built
  // for one: the renderer reads a sandbox's browser sessions over its own
  // jar-free stream instead (`useBrowserSessions`). The server pool serves no
  // `browser.*` at all.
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

/** Kind of remote home served over a jar-free desktop connection. */
export type JarFreeRemoteHomeKind = "personal-sandbox" | "team";

export const JAR_FREE_SERVER_FRAME_KINDS = [
  "snapshot",
  "sessionCreated",
  "sessionUpdated",
  "sessionClosed",
  "tabOpened",
  "actionAck",
  "openTabResult",
  "openTabOnWindowResult",
  "tabPreviewResult",
  "burstStarted",
  "burstEnded",
  "caption",
  "viewportState",
  "remoteDesktopLifecycleAcceptance",
  "createElectronTab",
  "electronTabAccepted",
  "releaseElectronTab",
  "releaseStaleElectronGuest",
  "electronViewportRequest",
] as const satisfies readonly BrowserSessionsServerFrame["kind"][];

const JAR_FREE_SERVER_FRAME_KIND_SET: ReadonlySet<string> = new Set(
  JAR_FREE_SERVER_FRAME_KINDS,
);

type RawCreateElectronTabFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "createElectronTab" }
>;

export type JarFreeCreateElectronTabFrame = Omit<
  RawCreateElectronTabFrame,
  "seedStorageState"
> & {
  readonly seedStorageState: null;
};

/**
 * Every `browser.sessions` server frame permitted on a jar-free connection:
 * closed to UX/window frames, readiness acceptance, native demand ack, and
 * tab lifecycle/viewport (with `createElectronTab.seedStorageState` narrowed to
 * `null`). Every cookie-jar, identity, capture, dialog, and CDP command frame
 * is impossible at both type and runtime levels.
 */
export type JarFreeBrowserSessionsServerFrame =
  | Exclude<
      Extract<
        BrowserSessionsServerFrame,
        { readonly kind: (typeof JAR_FREE_SERVER_FRAME_KINDS)[number] }
      >,
      { readonly kind: "createElectronTab" }
    >
  | JarFreeCreateElectronTabFrame;

export const JAR_FREE_CLIENT_FRAME_KINDS = [
  "requestSnapshot",
  "openTab",
  "openTabOnWindow",
  "closeTab",
  "attachTab",
  "moveTab",
  "captureTabPreview",
  "setViewport",
  "reportViewport",
  "remoteDesktopLifecycleReady",
  "nativeGuestReleaseRouteCapability",
  "electronTabProvisioned",
  "electronTabCreateFailed",
  "electronTabState",
  "electronViewportResult",
] as const satisfies readonly BrowserSessionsClientFrame["kind"][];

const JAR_FREE_CLIENT_FRAME_KIND_SET: ReadonlySet<string> = new Set(
  JAR_FREE_CLIENT_FRAME_KINDS,
);

/**
 * Every `browser.sessions` client frame permitted on a jar-free connection:
 * closed to UX/window frames, native demand, Mode B readiness declaration,
 * route guest release capability, and tab lifecycle/viewport responses.
 */
export type JarFreeBrowserSessionsClientFrame = Extract<
  BrowserSessionsClientFrame,
  { readonly kind: (typeof JAR_FREE_CLIENT_FRAME_KINDS)[number] }
>;

/** Stream methods permitted on a jar-free connection (zero grant/capture verbs). */
export type JarFreeHostStreamMethod =
  | "browser.sessions.subscribe"
  | typeof LOOPBACK_SESSION_TUNNEL_OPEN_METHOD
  | typeof EGRESS_TUNNEL_OPEN_METHOD;

const JAR_FREE_ALLOWED_STREAM_METHODS: ReadonlySet<string> = new Set<string>([
  "browser.sessions.subscribe",
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  EGRESS_TUNNEL_OPEN_METHOD,
]);

const JAR_FREE_ALLOWED_TUNNEL_METHODS: ReadonlySet<string> = new Set<string>([
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  EGRESS_TUNNEL_OPEN_METHOD,
]);

// Compile-time guarantees: no jar frame, primaryProfileDelta, command frame,
// capture/dialog frame, seed payload, or disallowed tunnel grant can type into
// the jar-free contract.
type DisallowedJarFreeServerMaterial = Extract<
  JarFreeBrowserSessionsServerFrame,
  | { readonly kind: "capturePrimaryProfile" }
  | { readonly kind: "primaryProfileObserved" }
  | { readonly kind: "storeKeyWrapRequest" }
  | { readonly kind: "storeKeyUnwrapRequest" }
  | { readonly kind: "desktopIdentityChallenge" }
  | { readonly kind: "primaryProfileCaptureAck" }
  | { readonly kind: "primaryProfileForgetLedgerAck" }
  | { readonly kind: "cdpRequest" }
  | { readonly kind: "startNativeCapture" }
  | { readonly kind: "stopNativeCapture" }
  | { readonly kind: "resetNativeInput" }
  | { readonly kind: "electronDialogOwner" }
  | { readonly kind: "answerElectronDialog" }
  | { readonly cookies: unknown }
  | { readonly storageState: unknown }
  | { readonly rawKey: unknown }
  | { readonly wrappedKey: unknown }
  | { readonly nonce: unknown }
  | { readonly signature: unknown }
>;
const assertNoDisallowedJarFreeServerFrame: DisallowedJarFreeServerMaterial extends never
  ? true
  : never = true;
const assertJarFreeSeedIsAlwaysNull: JarFreeCreateElectronTabFrame["seedStorageState"] extends null
  ? true
  : never = true;
type DisallowedJarFreeClientMaterial = Extract<
  JarFreeBrowserSessionsClientFrame,
  | { readonly kind: "primaryProfileCaptured" }
  | { readonly kind: "primaryProfileDelta" }
  | { readonly kind: "desktopIdentityAttest" }
  | { readonly kind: "storeKeyWrapped" }
  | { readonly kind: "storeKeyUnwrapped" }
  | { readonly kind: "clearSite" }
  | { readonly kind: "forgetLogins" }
  | { readonly kind: "primaryProfileForgetLedger" }
  | { readonly kind: "electronTabLifecycleReady" }
  | { readonly kind: "electronTabLifecycleReadyOnDemand" }
  | { readonly kind: "desktopDevToolsPort" }
  | { readonly kind: "nativeCaptureRouteCapability" }
  | { readonly kind: "nativeCaptureBindingCapability" }
  | { readonly kind: "nativeCaptureStopped" }
  | { readonly kind: "electronTabTakeover" }
  | { readonly kind: "electronDialogOpened" }
  | { readonly kind: "electronDialogClosed" }
  | { readonly kind: "cdpResult" }
  | { readonly cookies: unknown }
  | { readonly storageState: unknown }
  | { readonly rawKey: unknown }
  | { readonly wrappedKey: unknown }
  | { readonly signature: unknown }
>;
const assertNoDisallowedJarFreeClientFrame: DisallowedJarFreeClientMaterial extends never
  ? true
  : never = true;
type DisallowedJarFreeMethod = Extract<
  JarFreeHostStreamMethod,
  "host.tunnel.open" | "loopbackTunnel.open" | "nativeCapture.open"
>;
const assertNoDisallowedJarFreeMethod: DisallowedJarFreeMethod extends never
  ? true
  : never = true;
void assertNoDisallowedJarFreeServerFrame;
void assertJarFreeSeedIsAlwaysNull;
void assertNoDisallowedJarFreeClientFrame;
void assertNoDisallowedJarFreeMethod;

export function sanitizeJarFreeServerFrame(
  frame: BrowserSessionsServerFrame,
): JarFreeBrowserSessionsServerFrame | null {
  switch (frame.kind) {
    case "snapshot":
    case "sessionCreated":
    case "sessionUpdated":
    case "sessionClosed":
    case "tabOpened":
    case "actionAck":
    case "openTabResult":
    case "openTabOnWindowResult":
    case "tabPreviewResult":
    case "burstStarted":
    case "burstEnded":
    case "caption":
    case "viewportState":
    case "remoteDesktopLifecycleAcceptance":
    case "electronTabAccepted":
    case "releaseElectronTab":
    case "releaseStaleElectronGuest":
    case "electronViewportRequest":
      return frame;
    case "createElectronTab":
      return {
        ...frame,
        seedStorageState: null,
      };
    case "capturePrimaryProfile":
    case "primaryProfileObserved":
    case "storeKeyWrapRequest":
    case "storeKeyUnwrapRequest":
    case "desktopIdentityChallenge":
    case "primaryProfileCaptureAck":
    case "primaryProfileForgetLedgerAck":
    case "cdpRequest":
    case "startNativeCapture":
    case "stopNativeCapture":
    case "resetNativeInput":
    case "electronDialogOwner":
    case "answerElectronDialog":
      return null;
    default:
      frame satisfies never;
      return null;
  }
}

export function sanitizeJarFreeClientFrame(
  frame: BrowserSessionsClientFrame,
): JarFreeBrowserSessionsClientFrame | null {
  switch (frame.kind) {
    case "requestSnapshot":
    case "openTab":
    case "openTabOnWindow":
    case "closeTab":
    case "attachTab":
    case "moveTab":
    case "captureTabPreview":
    case "setViewport":
    case "reportViewport":
    case "nativeGuestReleaseRouteCapability":
    case "electronTabProvisioned":
    case "electronTabCreateFailed":
    case "electronTabState":
    case "electronViewportResult":
      return frame;
    case "remoteDesktopLifecycleReady":
      return frame.egressContained ? frame : null;
    case "primaryProfileCaptured":
    case "primaryProfileDelta":
    case "desktopIdentityAttest":
    case "storeKeyWrapped":
    case "storeKeyUnwrapped":
    case "clearSite":
    case "forgetLogins":
    case "primaryProfileForgetLedger":
    case "electronTabLifecycleReady":
    case "electronTabLifecycleReadyOnDemand":
    case "desktopDevToolsPort":
    case "nativeCaptureRouteCapability":
    case "nativeCaptureBindingCapability":
    case "nativeCaptureStopped":
    case "electronTabTakeover":
    case "electronDialogOpened":
    case "electronDialogClosed":
    case "cdpResult":
      return null;
    default:
      frame satisfies never;
      return null;
  }
}

function createClosedJarFreeSession(method: string): IStreamSession {
  const unsupportedReason: StreamCloseReason = {
    kind: "fatalError",
    details: {
      code: "INCOMPATIBLE",
      reason: `Stream method "${method}" is not allowed on a jar-free connection.`,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
    signInVerdict: null,
  };
  return {
    sendClientFrame: () => undefined,
    onServerFrame: () => undefined,
    onStatusChange: (handler) => {
      queueMicrotask(() => {
        handler("closed", unsupportedReason, null, null);
      });
    },
    requestReconnect: () => undefined,
    hasSentOpenRequest: () => false,
    getNegotiatedSchemaVersion: () => null,
    close: () => undefined,
  };
}

function createJarFreeSessionsBridgeSession(
  inner: IStreamSession,
  hostId: string,
  logOnce: (
    key: string,
    message: string,
    fields: Record<string, unknown>,
  ) => void,
): IStreamSession {
  return {
    ...(inner.getPoolStreamHandshake === undefined
      ? {}
      : {
          getPoolStreamHandshake: () =>
            inner.getPoolStreamHandshake?.() ?? null,
        }),
    sendClientFrame: (envelope, binaryPayload) => {
      if (
        binaryPayload !== null ||
        !JAR_FREE_CLIENT_FRAME_KIND_SET.has(envelope.kind)
      ) {
        logOnce(
          `outbound:${envelope.kind}`,
          "[browser-sessions] refused disallowed outbound frame on jar-free connection",
          { hostId, kind: envelope.kind },
        );
        return;
      }
      if (
        envelope.kind === "remoteDesktopLifecycleReady" &&
        (!("egressContained" in envelope) || envelope.egressContained !== true)
      ) {
        logOnce(
          "outbound:remoteDesktopLifecycleReady-uncontained",
          "[browser-sessions] refused uncontained remoteDesktopLifecycleReady on jar-free connection",
          { hostId },
        );
        return;
      }
      inner.sendClientFrame(envelope, null);
    },
    onServerFrame: (handler) => {
      const filtered: ServerFrameHandler = (envelope, binaryPayload) => {
        if (
          binaryPayload !== null ||
          !JAR_FREE_SERVER_FRAME_KIND_SET.has(envelope.kind)
        ) {
          logOnce(
            `inbound:${envelope.kind}`,
            "[browser-sessions] refused disallowed inbound frame on jar-free connection",
            { hostId, kind: envelope.kind },
          );
          return;
        }
        if (envelope.kind === "createElectronTab") {
          const stripped: StreamFrameEnvelope & {
            readonly seedStorageState: null;
          } = {
            ...envelope,
            seedStorageState: null,
          };
          handler(stripped, null);
          return;
        }
        handler(envelope, null);
      };
      inner.onServerFrame(filtered);
    },
    onStatusChange: (handler) => {
      inner.onStatusChange(handler);
    },
    requestReconnect: () => {
      inner.requestReconnect();
    },
    hasSentOpenRequest: () => inner.hasSentOpenRequest(),
    getNegotiatedSchemaVersion: () => inner.getNegotiatedSchemaVersion(),
    close: () => {
      inner.close();
    },
  };
}

function createJarFreeStreamClient(
  inner: IHostStreamClient<HostStreamRpcRegistry>,
  hostId: string,
): IHostStreamClient<HostStreamRpcRegistry> {
  const loggedKeys = new Set<string>();
  const logOnce = (
    key: string,
    message: string,
    fields: Record<string, unknown>,
  ): void => {
    if (loggedKeys.has(key)) return;
    loggedKeys.add(key);
    log.warn(message, fields);
  };

  const wrapSubscribedSession = (
    method: string,
    session: IStreamSession,
  ): IStreamSession =>
    method === "browser.sessions.subscribe"
      ? createJarFreeSessionsBridgeSession(session, hostId, logOnce)
      : session;

  const refuseMethod = (method: string): IStreamSession => {
    logOnce(
      `method:${method}`,
      "[browser-sessions] refused disallowed stream method on jar-free connection",
      { hostId, method },
    );
    return createClosedJarFreeSession(method);
  };

  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    instanceId: inner.instanceId,
    subscribe: <Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
      params: ParamsOf<HostStreamRpcRegistry, Method>,
    ): IStreamSession => {
      if (!JAR_FREE_ALLOWED_STREAM_METHODS.has(method)) {
        return refuseMethod(method);
      }
      return wrapSubscribedSession(method, inner.subscribe(method, params));
    },
    ...(inner.subscribeAtVersion === undefined
      ? {}
      : {
          subscribeAtVersion: <
            Method extends keyof HostStreamRpcRegistry & string,
          >(
            method: Method,
            schemaVersion: SchemaVersion,
            params: ParamsOf<HostStreamRpcRegistry, Method>,
          ): IStreamSession => {
            if (!JAR_FREE_ALLOWED_STREAM_METHODS.has(method)) {
              return refuseMethod(method);
            }
            const raw = inner.subscribeAtVersion?.(
              method,
              schemaVersion,
              params,
            );
            return raw === undefined
              ? refuseMethod(method)
              : wrapSubscribedSession(method, raw);
          },
        }),
    subscribeWithParamsProvider: <
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
      paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
    ): IStreamSession => {
      if (!JAR_FREE_ALLOWED_STREAM_METHODS.has(method)) {
        return refuseMethod(method);
      }
      return wrapSubscribedSession(
        method,
        inner.subscribeWithParamsProvider(method, paramsProvider),
      );
    },
    ...(inner.subscribeWithParamsProviderAtVersion === undefined
      ? {}
      : {
          subscribeWithParamsProviderAtVersion: <
            Method extends keyof HostStreamRpcRegistry & string,
          >(
            method: Method,
            schemaVersion: SchemaVersion,
            paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
          ): IStreamSession => {
            if (!JAR_FREE_ALLOWED_STREAM_METHODS.has(method)) {
              return refuseMethod(method);
            }
            const raw = inner.subscribeWithParamsProviderAtVersion?.(
              method,
              schemaVersion,
              paramsProvider,
            );
            return raw === undefined
              ? refuseMethod(method)
              : wrapSubscribedSession(method, raw);
          },
        }),
    getMethodSchemaVersion: <
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
    ): SchemaVersion | null =>
      JAR_FREE_ALLOWED_STREAM_METHODS.has(method)
        ? inner.getMethodSchemaVersion(method)
        : null,
    getMethodSupport: <Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
    ): StreamMethodSupport =>
      JAR_FREE_ALLOWED_STREAM_METHODS.has(method)
        ? inner.getMethodSupport(method)
        : "unsupported",
    subscribeMethodSupport: (listener) =>
      inner.subscribeMethodSupport(listener),
    subscribeAvailabilityRecovered: (listener) =>
      inner.subscribeAvailabilityRecovered(listener),
    close: (reason) => {
      inner.close(reason);
    },
    isClosed: () => inner.isClosed(),
    getClosedReason: () => inner.getClosedReason(),
    onClosed: (listener) => inner.onClosed(listener),
    notifyBearerRotated: () => {
      inner.notifyBearerRotated();
    },
    notifyCloudVerdictChanged: () => {
      inner.notifyCloudVerdictChanged();
    },
    reconnectAll: (reason, options) => {
      inner.reconnectAll(reason, options);
    },
    isReady: () => inner.isReady(),
    ...(inner.noteHostMayHaveRestarted === undefined
      ? {}
      : {
          noteHostMayHaveRestarted: (reason: string) => {
            inner.noteHostMayHaveRestarted?.(reason);
          },
        }),
    ...(inner.isSilentFor === undefined
      ? {}
      : {
          isSilentFor: (ms: number) => inner.isSilentFor?.(ms) ?? false,
        }),
    ...(inner.getReadyPoolStreamHandshake === undefined
      ? {}
      : {
          getReadyPoolStreamHandshake: () =>
            inner.getReadyPoolStreamHandshake?.() ?? null,
        }),
  };
  return client;
}

const jarFreeKindByTransport = new WeakMap<
  BrowserSessionsHostTransport,
  JarFreeRemoteHomeKind
>();

/**
 * Reports whether `transport` was opened as a jar-free sandbox or team
 * connection, or `null` for an ordinary jar-capable connection.
 */
export function jarFreeTransportKindOf(
  transport: BrowserSessionsHostTransport,
): JarFreeRemoteHomeKind | null {
  return jarFreeKindByTransport.get(transport) ?? null;
}

/**
 * Classifies a remote sandbox or team home for the jar-free transport lane, or
 * `null` for local, mock, pool, and personal remote targets.
 */
export function jarFreeTransportLane(target: HostDirectoryEntry): {
  readonly kind: JarFreeRemoteHomeKind;
  readonly entry: RemoteHostDirectoryEntry;
} | null {
  if (target.kind !== "remote" || !isRemoteHostDirectoryEntry(target)) {
    return null;
  }
  if (isPersonalRemoteHost(target)) return null;
  return {
    kind: isTeamComputer(target) ? "team" : "personal-sandbox",
    entry: target,
  };
}

function acquireJarFreeRemoteTransport(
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
    bearer: deps.bearer,
    hostTokens: deps.hostTokens,
    // Never present a user sign-in bearer or jar credential to a sandbox or team home.
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: () => Promise.resolve(false),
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
    // Never let idle or system-resume wake sweeps keep a suspended sandbox awake.
    proactiveWakeEligible: false,
  });
}

/**
 * Opens main's jar-free `browser.sessions` connection to a remote sandbox or
 * team computer, or `null` when `target` is not in {@link jarFreeTransportLane}.
 */
export function openJarFreeBrowserSessionsTransport(
  target: HostDirectoryEntry,
  userId: string,
  deps: BrowserSessionsTransportDeps,
): BrowserSessionsHostTransport | null {
  if (hostDirectoryEntryNeedsUpdate(target, MINIMUM_HOST_VERSION)) return null;
  const lane = jarFreeTransportLane(target);
  if (lane === null || lane.entry.websocketUrl === null) return null;
  const clientIdentity: FirstPartyClientIdentity = {
    kind: "desktop",
    compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
    appVersion: deps.appVersion,
  };
  const remote = acquireJarFreeRemoteTransport(
    lane.entry,
    userId,
    deps,
    clientIdentity,
  );
  if (remote === null) return null;
  remote.session.start();
  const transport: BrowserSessionsHostTransport = {
    wsStreamClient: createJarFreeStreamClient(
      remote.streamClient,
      lane.entry.hostId,
    ),
    close: () => {
      remote.session.close();
    },
  };
  jarFreeKindByTransport.set(transport, lane.kind);
  return transport;
}

/**
 * Opens main's `browser.sessions` connection on whichever lane fits `target`:
 * jar-capable for personal homes, jar-free-by-construction for sandbox and team homes.
 */
export function openBrowserSessionsConnection(
  target: HostDirectoryEntry,
  userId: string,
  deps: BrowserSessionsTransportDeps,
): BrowserSessionsHostTransport | null {
  return (
    openBrowserSessionsTransport(target, userId, deps) ??
    openJarFreeBrowserSessionsTransport(target, userId, deps)
  );
}

/**
 * Main's relay session to `target`, as the real tabs' tunnel network uses it,
 * or `null` for a computer main builds no session to. Personal remotes attach
 * on their personal session; sandbox and team homes attach jar-free and are
 * closed to the two tunnel streams (`loopbackTunnel.openForSession` and
 * `egressTunnel.open`).
 */
export function openRemoteTunnelSession(
  target: HostDirectoryEntry,
  userId: string,
  deps: BrowserSessionsTransportDeps,
): TunnelSessionPort | null {
  if (hostDirectoryEntryNeedsUpdate(target, MINIMUM_HOST_VERSION)) return null;
  const clientIdentity: FirstPartyClientIdentity = {
    kind: "desktop",
    compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
    appVersion: deps.appVersion,
  };
  const personalLane = jarTransportLane(target);
  const jarFreeLane =
    personalLane?.kind === "personal-remote"
      ? null
      : jarFreeTransportLane(target);
  const remote =
    personalLane?.kind === "personal-remote"
      ? acquirePersonalRemoteTransport(
          personalLane.entry,
          userId,
          deps,
          clientIdentity,
        )
      : jarFreeLane !== null
        ? acquireJarFreeRemoteTransport(
            jarFreeLane.entry,
            userId,
            deps,
            clientIdentity,
          )
        : null;
  if (remote === null) return null;
  const session = remote.session;
  const jarFree = jarFreeLane !== null;
  const warnedDisallowedMethods = new Set<string>();
  session.start();
  return {
    isReady: () => session.isReady(),
    isClosed: () => session.isClosed(),
    tunnelSupport: () =>
      session.getMethodSupport(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD),
    egressSupport: () => session.getMethodSupport(EGRESS_TUNNEL_OPEN_METHOD),
    subscribe: (method, params) => {
      if (jarFree && !JAR_FREE_ALLOWED_TUNNEL_METHODS.has(method)) {
        if (!warnedDisallowedMethods.has(method)) {
          warnedDisallowedMethods.add(method);
          log.warn(
            "[browser-sessions] refused disallowed tunnel stream method on jar-free session",
            { hostId: target.hostId, method },
          );
        }
        return createClosedJarFreeSession(method);
      }
      return session.subscribe(method, params);
    },
    onReady: (listener) => session.subscribeAvailabilityRecovered(listener),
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
 * are the whole allowlist: this machine's own host, and a registry host that
 * is a well-formed personal remote. Team-owned computers never receive the jar.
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
  if (
    target.kind === "remote" &&
    isRemoteHostDirectoryEntry(target) &&
    isPersonalRemoteHost(target)
  ) {
    return { kind: "personal-remote", entry: target };
  }
  return null;
}
