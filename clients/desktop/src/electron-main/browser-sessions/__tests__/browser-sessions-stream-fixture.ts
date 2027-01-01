import { staticKeyHex } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { directoryLogin } from "../../host/registered-host-list";

export function verifiedDirectory(userId: string, token: () => string | null) {
  const session = new DesktopAuthSession();
  return () => {
    const bearer = token();
    if (!bearer) return null;
    if (session.get().token !== bearer)
      session.setVerified(
        {
          status: "signed-in",
          token: bearer,
          profile: { userId, userName: userId, email: userId + "@example.com" },
          credentialVersion: 0,
        },
        session.beginSet(),
      );
    return directoryLogin(session);
  };
}
import type {
  BrowserForgetLedger,
  BrowserPrimaryProfileDelta,
  BrowserPrimaryProfileRemovedCookieKey,
} from "@traycer/protocol/host/browser/contracts";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type {
  BrowserSessionsStreamEventEnvelope,
  BrowserViewNativeTabCapability,
  BrowserViewNativeTabStatusChange,
} from "@traycer-clients/shared/platform/browser-view";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { BrowserSessionsTabPort } from "../browser-sessions-electron-tabs";
import type {
  BrowserSessionsJarPort,
  BrowserSessionsRegistryDeps,
} from "../browser-sessions-owner";
import type { BrowserPrimaryUnansweredRemoval } from "../../browser-view/storage/browser-primary-unanswered-removals";
import type { BrowserPrimaryProfileCaptureResult } from "../../browser-view/storage/browser-storage-state";
import type { BrowserViewNativeTabReading } from "../../browser-view/browser-view-port";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
} from "@traycer/protocol/crypto/ml-dsa65";
export {
  FakeStreamClient,
  FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { BrowserSessionsHostTransport } from "../browser-sessions-transport";
import type {
  BrowserViewEnsureTab,
  BrowserViewNativeTabTransfer,
  BrowserViewOrphanTabRelease,
  BrowserViewTypedAddressLogins,
  BrowserViewPrimaryJarGate,
} from "../../browser-view/browser-view-port";

export interface JarRecorder {
  readonly observed: Array<{
    readonly connectionId: string;
    readonly forgetLedgerAcked: number;
    readonly primaryJar: BrowserViewPrimaryJarGate;
    readonly hostId: string;
    readonly domain: string;
    readonly cookieNames: readonly string[];
  }>;
  readonly acks: Array<{
    readonly hostId: string;
    readonly connectionId: string;
    readonly revision: number;
    readonly sentRevision: number;
  }>;
  readonly releasedConnectionIds: string[];
  readonly wrapped: string[];
  readonly unwrapped: string[];
  readonly attested: Array<{ readonly hostId: string; readonly nonce: string }>;
  captures: number;
  /** What `readRemovalGeneration` answers: the primary jar's removal count. */
  removalGeneration: number;
  /** The sites the primary jar removed whose delta has not gone out yet. */
  unsentRemovalSites: readonly string[];
  /** The primary jar's unanswered removals the port keeps, oldest first. */
  readonly primaryRemovals: BrowserPrimaryUnansweredRemoval[];
  ledger: BrowserForgetLedger;
  /** What the ledger every account shared still owes each home, or null. */
  legacyForgets: BrowserForgetLedger | null;
  /**
   * The account whose jar and ledger `primary` holds. The jar is read, and
   * its digest and deltas reach a stream, only for this account.
   */
  jarAccount: string;
  emitLedgerChange: () => void;
  /** A delta of the jar of {@link jarAccount}, ending no session cookie. */
  emitDelta: (delta: BrowserPrimaryProfileDelta) => void;
  /**
   * A delta of the jar of {@link jarAccount} as its observer emits it: the
   * `emit` a suite hands a real `BrowserCookieChangeObserver`.
   */
  emitObservedDelta: (
    delta: BrowserPrimaryProfileDelta,
    sessionCookieRemovals: readonly BrowserPrimaryProfileRemovedCookieKey[],
    justUsed: boolean,
  ) => void;
  readonly port: BrowserSessionsJarPort;
  /**
   * When true, `capturePrimaryProfile` returns a promise that only settles
   * once a suite calls {@link resolvePendingCapture} - a way to pin what a
   * stream does with a jar read that is still in flight when the connection
   * changes underneath it.
   */
  deferCaptures: boolean;
  /** Resolves the OLDEST still-pending deferred capture, in call order. */
  resolvePendingCapture: () => void;
  /**
   * When set, the NEXT `capturePrimaryProfile` call rejects with this error
   * instead of returning a result, then clears itself - once only, the way
   * one bad file read is.
   */
  failNextCapture: Error | null;
  /**
   * When true, `capturePrimaryProfileBehindBarrier` holds the gate closed
   * until a suite calls {@link releaseBarrier} - a way to pin what a
   * HOST-issued capture, or the final capture at close/quit, does while a
   * whole-jar barrier (a forget-all, a login import) is still pending.
   * Unlike {@link deferCaptures}, a barrier is not a per-call queue: every
   * awaiter blocked on it is released together, because that is what a
   * barrier is - one gate, not one slot per caller.
   */
  deferBarrier: boolean;
  /** Releases every awaiter currently blocked on the held barrier. */
  releaseBarrier: () => void;
  /**
   * How many `capturePrimaryProfileBehindBarrier` calls answered `null`
   * because the barrier was still held past their bounded `waitMs` - the
   * final capture's shutdown-budget path, never the host's unbounded ask.
   */
  boundedWaitTimeouts: number;
}

export function createJarRecorder(): JarRecorder {
  const ledgerListeners = new Set<() => void>();
  const deltaListeners = new Set<
    (
      delta: BrowserPrimaryProfileDelta,
      userId: string,
      sessionCookieRemovals: readonly BrowserPrimaryProfileRemovedCookieKey[],
      justUsed: boolean,
    ) => void
  >();
  const pendingCaptures: Array<() => void> = [];
  let barrierWaiters: Array<() => void> = [];
  /**
   * The read every jar-reading port method shares: counted in
   * `recorder.captures`, honors `failNextCapture` once, and defers behind
   * `deferCaptures` exactly like the un-barriered path did before.
   */
  function readPrimaryProfile(): Promise<BrowserPrimaryProfileCaptureResult> {
    recorder.captures += 1;
    if (recorder.failNextCapture !== null) {
      const error = recorder.failNextCapture;
      recorder.failNextCapture = null;
      return Promise.reject(error);
    }
    const result: BrowserPrimaryProfileCaptureResult = {
      status: "captured",
      storageState: { cookies: [], origins: [] },
      reason: null,
    };
    if (!recorder.deferCaptures) return Promise.resolve(result);
    return new Promise<BrowserPrimaryProfileCaptureResult>((resolve) => {
      pendingCaptures.push(() => {
        resolve(result);
      });
    });
  }
  const recorder: JarRecorder = {
    observed: [],
    acks: [],
    releasedConnectionIds: [],
    wrapped: [],
    unwrapped: [],
    attested: [],
    captures: 0,
    removalGeneration: 0,
    unsentRemovalSites: [],
    primaryRemovals: [],
    deferCaptures: false,
    failNextCapture: null,
    deferBarrier: false,
    boundedWaitTimeouts: 0,
    resolvePendingCapture: () => {
      const resolve = pendingCaptures.shift();
      if (resolve === undefined) {
        throw new Error("no pending capture to resolve");
      }
      resolve();
    },
    releaseBarrier: () => {
      const waiters = barrierWaiters;
      barrierWaiters = [];
      for (const resolve of waiters) resolve();
    },
    ledger: { forgetAllAt: null, domains: [], revision: 0 },
    legacyForgets: null,
    jarAccount: "user-1",
    emitLedgerChange: () => {
      for (const listener of ledgerListeners) listener();
    },
    emitDelta: (delta) => {
      recorder.emitObservedDelta(delta, [], false);
    },
    emitObservedDelta: (delta, sessionCookieRemovals, justUsed) => {
      for (const listener of deltaListeners) {
        listener(delta, recorder.jarAccount, sessionCookieRemovals, justUsed);
      }
    },
    port: {
      capturePrimaryProfile: (userId) =>
        userId === recorder.jarAccount
          ? readPrimaryProfile()
          : Promise.resolve(null),
      // No barrier held by default: a host-issued capture (and the final
      // capture) reads at once. A suite that sets `deferBarrier` holds every
      // awaiter open until it calls `releaseBarrier`. `waitMs === null` waits
      // however long the barrier holds; a bounded wait answers `null` - and
      // counts a bounded-wait timeout - if `releaseBarrier` has not been
      // called by then.
      capturePrimaryProfileBehindBarrier: (userId, waitMs) => {
        if (userId !== recorder.jarAccount) return Promise.resolve(null);
        if (!recorder.deferBarrier) return readPrimaryProfile();
        if (waitMs === null) {
          return new Promise<BrowserPrimaryProfileCaptureResult | null>(
            (resolve) => {
              barrierWaiters.push(() => {
                resolve(readPrimaryProfile());
              });
            },
          );
        }
        return new Promise<BrowserPrimaryProfileCaptureResult | null>(
          (resolve) => {
            let settled = false;
            const timer = setTimeout(() => {
              if (settled) return;
              settled = true;
              recorder.boundedWaitTimeouts += 1;
              resolve(null);
            }, waitMs);
            barrierWaiters.push(() => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              resolve(readPrimaryProfile());
            });
          },
        );
      },
      applyObservedProfile: (input) => {
        recorder.observed.push({
          connectionId: input.connectionId,
          forgetLedgerAcked: input.forgetLedgerAcked,
          primaryJar: input.primaryJar,
          hostId: input.hostId,
          domain: input.domain,
          cookieNames: input.cookies.map((cookie) => cookie.name),
        });
        return Promise.resolve();
      },
      wrapStoreKey: (rawKey, userId, hostId) => {
        // Both ids the wrap is matched on, so a suite can tell WHICH account
        // and host a wrap was priced against.
        recorder.wrapped.push(`${userId}:${hostId}:${rawKey}`);
        return "d3JhcHBlZA==";
      },
      unwrapStoreKey: (wrappedKey, userId) => {
        recorder.unwrapped.push(`${userId}:${wrappedKey}`);
        return "cmF3";
      },
      attestDesktopIdentity: (input) => {
        recorder.attested.push(input);
        return Promise.resolve({
          publicKey: "cHVibGlj",
          keystoreId: "keystore-1",
          signature: "c2ln",
          jarEligible: true,
        });
      },
      attestHybridDesktopIdentity: (input) => {
        recorder.attested.push(input);
        // This port is a structural stream fixture. The fixed zero bytes are
        // correctly sized wire fields, not cryptographic credentials.
        return Promise.resolve({
          publicKey: "cHVibGlj",
          keystoreId: "keystore-1",
          signature: "c2ln",
          jarEligible: true,
          mlDsaPublicKey: Buffer.alloc(ML_DSA_65_PUBLIC_KEY_BYTES).toString(
            "base64",
          ),
          mlDsaSignature: Buffer.alloc(ML_DSA_65_SIGNATURE_BYTES).toString(
            "base64",
          ),
        });
      },
      readForgetLedger: (userId) =>
        userId === recorder.jarAccount ? recorder.ledger : null,
      // The ledger's per-connection watermark: the highest ack this
      // connection made, worth no more than what it was sent.
      readForgetLedgerAck: (connectionId) =>
        Math.max(
          0,
          ...recorder.acks
            .filter((ack) => ack.connectionId === connectionId)
            .map((ack) => Math.min(ack.revision, ack.sentRevision)),
        ),
      readRemovalGeneration: () => recorder.removalGeneration,
      readUnsentRemovalSites: () => recorder.unsentRemovalSites,
      recordUnansweredPrimaryRemoval: (sent) => {
        const held = recorder.primaryRemovals.some(
          (kept) =>
            kept.userId === sent.userId &&
            kept.hostId === sent.hostId &&
            kept.removal.removalId === sent.removal.removalId,
        );
        if (!held) recorder.primaryRemovals.push(sent);
        return Promise.resolve();
      },
      unansweredPrimaryRemovals: (userId, hostId) =>
        recorder.primaryRemovals
          .filter((kept) => kept.userId === userId && kept.hostId === hostId)
          .map((kept) => kept.removal),
      retireUnansweredPrimaryRemoval: (userId, hostId, removalId) => {
        const index = recorder.primaryRemovals.findIndex(
          (kept) =>
            kept.userId === userId &&
            kept.hostId === hostId &&
            kept.removal.removalId === removalId,
        );
        if (index >= 0) recorder.primaryRemovals.splice(index, 1);
        return Promise.resolve();
      },
      recordForgetLedgerAck: ({ userId, ...ack }) => {
        if (userId === recorder.jarAccount) recorder.acks.push(ack);
        return Promise.resolve();
      },
      releaseForgetLedgerConnection: (connectionId) => {
        recorder.releasedConnectionIds.push(connectionId);
      },
      onForgetLedgerChanged: (listener) => {
        ledgerListeners.add(listener);
        return {
          dispose: () => {
            ledgerListeners.delete(listener);
          },
        };
      },
      readLegacyForgets: (userId) =>
        userId === recorder.jarAccount ? recorder.legacyForgets : null,
      recordLegacyForgetAck: () => Promise.resolve(),
      onPrimaryProfileDelta: (listener) => {
        deltaListeners.add(listener);
        return {
          dispose: () => {
            deltaListeners.delete(listener);
          },
        };
      },
    },
  };
  return recorder;
}

export interface TabRecorder {
  readonly ensured: Array<{
    readonly windowId: string;
    readonly input: BrowserViewEnsureTab;
  }>;
  readonly accepted: BrowserViewNativeTabCapability[];
  readonly released: BrowserViewNativeTabCapability[];
  readonly orphanReleases: Array<{
    readonly windowId: string;
    readonly input: BrowserViewOrphanTabRelease;
  }>;
  /** What `releaseOrphanTab` answers: the registration it closed, or null. */
  orphanAnswer: string | null;
  readonly cdp: Array<{
    readonly tabId: string;
    readonly sendsFingerPairs: boolean;
  }>;
  emitStatus: (change: BrowserViewNativeTabStatusChange) => void;
  emitTransferred: (transfer: BrowserViewNativeTabTransfer) => void;
  /** The person types `url` in `tab`: the first stream that answers for it. */
  typeAddress: BrowserViewTypedAddressLogins;
  readonly port: BrowserSessionsTabPort;
}

export function createTabRecorder(): TabRecorder {
  const statusListeners = new Set<
    (reading: BrowserViewNativeTabReading) => void
  >();
  const transferListeners = new Set<
    (transfer: BrowserViewNativeTabTransfer) => void
  >();
  const typedAddressSources = new Set<BrowserViewTypedAddressLogins>();
  const recorder: TabRecorder = {
    ensured: [],
    accepted: [],
    released: [],
    orphanReleases: [],
    orphanAnswer: null,
    cdp: [],
    emitStatus: (change) => {
      for (const listener of statusListeners) {
        listener({ ...change, inUse: false });
      }
    },
    emitTransferred: (transfer) => {
      for (const listener of transferListeners) listener(transfer);
    },
    typeAddress: (tab, url) => {
      for (const source of typedAddressSources) {
        const logins = source(tab, url);
        if (logins !== null) return logins;
      }
      return null;
    },
    port: {
      ensureTab: (windowId, input) => {
        recorder.ensured.push({ windowId, input });
        return Promise.resolve({
          hostId: input.hostId,
          sessionId: input.sessionId,
          tabId: input.tabId,
          registrationId: `registration-${recorder.ensured.length}`,
        });
      },
      acceptTab: (input) => {
        recorder.accepted.push(input);
        return Promise.resolve("activated");
      },
      releaseTab: (input) => {
        recorder.released.push(input);
        return Promise.resolve(true);
      },
      releaseOrphanTab: (windowId, input) => {
        recorder.orphanReleases.push({ windowId, input });
        return Promise.resolve(recorder.orphanAnswer);
      },
      dispatchElectronTabCdp: (input) => {
        recorder.cdp.push({
          tabId: input.tabId,
          sendsFingerPairs: input.sendsFingerPairs,
        });
        return Promise.resolve({
          kind: "cdpNavigate",
          ok: true,
          errorText: null,
        });
      },
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: (listener) => {
        statusListeners.add(listener);
        return () => {
          statusListeners.delete(listener);
        };
      },
      onNativeTabTransferred: (listener) => {
        transferListeners.add(listener);
        return () => {
          transferListeners.delete(listener);
        };
      },
      onTypedAddress: (source) => {
        typedAddressSources.add(source);
        return () => {
          typedAddressSources.delete(source);
        };
      },
    },
  };
  return recorder;
}

export const LOCAL_HOST_ENTRY: HostDirectoryEntry = {
  hostId: "host-1",
  label: "host-1",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:1234",
  version: "2.0.0",
  transportDialability: "dialable",
};

export function hostListResultForOwner(
  hostId: string,
  owner: HostOwnerPrincipal,
): HostListFetchResult {
  return {
    kind: "ok",
    response: {
      hosts: [
        {
          hostId,
          displayName: "Remote",
          platform: "linux",
          kind: "personal",
          publicKey: staticKeyHex(hostId),
          pqPublicKey: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatePolicy: "auto",
          status: {
            connectivity: "connectable",
            viewerReachability: "ok",
            clientCloud: "ok",
            updateState: "current",
            appVersion: "2.0.0",
            lastSeenAt: null,
          },
          owner,
        },
      ],
    },
  };
}

export interface RegistryHarness {
  deps: BrowserSessionsRegistryDeps;
  rotateBearer: () => void;
  /** This machine's host id, as main reads it; null before a host publishes. */
  localHostId: string | null;
  /** The signed-in user main reads for itself; null while signed out. */
  userId: string | null;
  /** The sites of a home's partition with a removal not yet sent home. */
  unsentPartitionRemovalSites: readonly string[];
  /** What every transport answers for `isHostAttached`; false is the resume mask. */
  hostAttached: boolean;
  publishLocalHost: (hostId: string) => void;
  /**
   * What the directory answers for a host id. Replaceable so a suite can hold
   * the read open (the resolve is one await wide, and an identity change
   * inside it is the race worth pinning) or answer `null` for a host that is
   * not in the account's registry.
   */
  resolveHost: (hostId: string) => Promise<HostDirectoryEntry | null>;
  /** How many times a fresh identity dropped the whole cached registry. */
  readonly directoryResets: { count: number };
  /** Each time the registry closed what a departed account left in main. */
  readonly departedAccountCloses: { count: number };
  readonly jar: JarRecorder;
  readonly tabs: TabRecorder;
  readonly clients: FakeStreamClient[];
  /** Resolves when the next transport has been created by a registry open. */
  readonly nextClient: () => Promise<FakeStreamClient>;
  /** A trusted directory publication for suites using the shared fake. */
  readonly publishDirectoryEntry: (
    hostId: string,
    entry: HostDirectoryEntry | null,
  ) => void;
  readonly emitted: Array<{
    readonly windowId: string;
    readonly envelope: BrowserSessionsStreamEventEnvelope;
  }>;
  readonly closedTransports: number[];
  /** Host ids whose cached directory row the stream threw away. */
  readonly invalidated: readonly string[];
}

export function createRegistryHarness(): RegistryHarness {
  const jar = createJarRecorder();
  const tabs = createTabRecorder();
  const clients: FakeStreamClient[] = [];
  const queuedClients: FakeStreamClient[] = [];
  const clientWaiters: Array<(client: FakeStreamClient) => void> = [];
  const emitted: RegistryHarness["emitted"] = [];
  const closedTransports: number[] = [];
  const directoryListeners = new Set<() => void>();
  const directoryEntries = new Map<string, HostDirectoryEntry>([
    [LOCAL_HOST_ENTRY.hostId, LOCAL_HOST_ENTRY],
  ]);
  const openTransport = (): BrowserSessionsHostTransport => {
    // The desktop suites drive the connection themselves - the attach burst,
    // a rotation, a terminal close - so a subscription must not be born open.
    const client = new FakeStreamClient(false);
    const index = clients.push(client) - 1;
    const waiter = clientWaiters.shift();
    if (waiter === undefined) queuedClients.push(client);
    else waiter(client);
    return {
      wsStreamClient: client,
      isHostAttached: () => harness.hostAttached,
      close: () => {
        closedTransports.push(index);
      },
    };
  };
  const localHostListeners = new Set<() => void>();
  const bearerListeners = new Set<() => void>();
  const invalidated: string[] = [];
  const harness: RegistryHarness = {
    jar,
    tabs,
    clients,
    nextClient: () => {
      const client = queuedClients.shift();
      if (client !== undefined) return Promise.resolve(client);
      return new Promise((resolve) => clientWaiters.push(resolve));
    },
    publishDirectoryEntry: (hostId, entry) => {
      if (entry === null) directoryEntries.delete(hostId);
      else directoryEntries.set(hostId, entry);
      for (const listener of directoryListeners) listener();
    },
    emitted,
    closedTransports,
    invalidated,
    localHostId: "host-1",
    userId: "user-1",
    unsentPartitionRemovalSites: [],
    hostAttached: true,
    resolveHost: () => Promise.resolve(LOCAL_HOST_ENTRY),
    directoryResets: { count: 0 },
    departedAccountCloses: { count: 0 },
    rotateBearer: () => {
      for (const listener of bearerListeners) listener();
    },
    publishLocalHost: (hostId) => {
      harness.localHostId = hostId;
      for (const listener of localHostListeners) listener();
    },
    deps: {
      directory: {
        peek: (hostId) => directoryEntries.get(hostId) ?? null,
        subscribe: (listener) => {
          directoryListeners.add(listener);
          return () => {
            directoryListeners.delete(listener);
          };
        },
        listedHostIds: () => null,
        hasCompleteListing: () => false,
        invalidate: (hostId) => {
          invalidated.push(hostId);
          directoryEntries.delete(hostId);
        },
        reset: () => {
          harness.directoryResets.count += 1;
          directoryEntries.clear();
          directoryEntries.set(LOCAL_HOST_ENTRY.hostId, LOCAL_HOST_ENTRY);
        },
        confirmRows: () => Promise.resolve(true),
        resolve: async (hostId) => {
          const entry = await harness.resolveHost(hostId);
          if (entry === null) directoryEntries.delete(hostId);
          else directoryEntries.set(hostId, entry);
          return entry;
        },
        endpoint: () => ({
          hostId: LOCAL_HOST_ENTRY.hostId,
          websocketUrl: LOCAL_HOST_ENTRY.websocketUrl,
        }),
      },
      openTransport,
      jar: jar.port,
      remotePartitions: {
        flushPartition: async () => undefined,
        forgetEpoch: () => 0,
        captureCookies: async () => null,
        flushPendingWriteBack: async () => true,
        recordPendingRemovals: async () => undefined,
        acknowledgeForget: async () => undefined,
        pendingForgetAt: () => null,
        removalGeneration: () => 0,
        unsentRemovalSites: () => harness.unsentPartitionRemovalSites,
        recordUnansweredRemoval: async () => undefined,
        unansweredRemovals: () => [],
        retireRemoval: async () => undefined,
        writerId: () => "desktop-writer",
      },
      tabs: tabs.port,
      nativeCapture: null,
      readDevToolsPort: async () => null,
      userId: () => harness.userId,
      localHostId: () => harness.localHostId,
      subscribeLocalHostChange: (listener) => {
        localHostListeners.add(listener);
        return () => {
          localHostListeners.delete(listener);
        };
      },
      subscribeBearerRotation: (listener) => {
        bearerListeners.add(listener);
        return () => {
          bearerListeners.delete(listener);
        };
      },
      closeDepartedAccountGuests: () => {
        harness.departedAccountCloses.count += 1;
      },
      readDeviceLabel: async () => null,
      emit: (windowId, envelope) => {
        emitted.push({ windowId, envelope });
      },
    },
  };
  return harness;
}
