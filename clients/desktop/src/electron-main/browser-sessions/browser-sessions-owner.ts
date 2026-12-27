import { randomUUID } from "node:crypto";
import type {
  BrowserForgetLedger,
  BrowserPrimaryProfileDelta,
  BrowserPrimaryProfileRemovedCookieKey,
  BrowserRemotePartitionCookiesDelta,
  BrowserSessionsClientFrame,
  BrowserSessionsServerFrame,
  BrowserSessionsUxClientFrame,
  BrowserSessionsUxServerFrame,
  BrowserStorageCookie,
  ElectronTabGuestClosedReason,
} from "@traycer/protocol/host/browser/contracts";
import {
  BROWSER_FORGET_LEDGER_MAX_DOMAINS,
  BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES,
  NATIVE_CAPTURE_MAX_FRAME_BYTES,
  isBrowserSessionsJarServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { allowsBrowserLoginSync } from "@traycer-clients/shared/host-client/browser-login-ownership";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  isRemoteHostDirectoryEntry,
  isSandboxHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { BrowserSessionsStreamClient } from "@traycer-clients/shared/host-transport/browser-sessions-stream-client";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE,
  BROWSER_SESSIONS_WINDOW_CAP_MESSAGE,
  browserSessionsError,
  browserSessionsLifecycle,
  browserSessionsStreamKeyId,
  type BrowserSessionsLifecycle,
  type BrowserSessionsStreamEventEnvelope,
  type BrowserSessionsStreamKey,
  type BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import { registrableDomain } from "@traycer/protocol/host/browser/registrable-domain";
import { describeLogError, log } from "../app/logger";
import type {
  BrowserViewHomePartitionGate,
  BrowserViewPrimaryJarGate,
} from "../browser-view/browser-view-port";
import type {
  BrowserPrimaryNamedRemoval,
  BrowserPrimaryUnansweredRemoval,
} from "../browser-view/storage/browser-primary-unanswered-removals";
import type { BrowserPrimaryProfileCaptureResult } from "../browser-view/storage/browser-storage-state";
import { forgetSiteUses } from "../browser-view/storage/site-use";
import type {
  DesktopIdentityAttestation,
  DesktopHybridIdentityAttestation,
} from "../browser-view/storage/browser-desktop-identity";
import {
  createElectronTabs,
  type BrowserSessionsNativeCapturePort,
  type BrowserSessionsTabPort,
  type ElectronTabs,
  type ElectronTabsNativeCapture,
} from "./browser-sessions-electron-tabs";
import { openNativeCaptureStream } from "./native-capture/native-capture-stream";
import type {
  BrowserSessionsHostDirectory,
  BrowserSessionsHostTransport,
} from "./browser-sessions-transport";
import {
  browserSessionsOwnerKey,
  browserSessionsTransportKey,
} from "./browser-sessions-transport";

/**
 * Bound on one final capture at a window's close or at quit, end to end: the
 * wait for a whole-jar barrier to release, the jar read, and the round trip
 * that proves the frame reached the host, all under ONE deadline - never
 * this much for the barrier and this much again for the ack. Also the ack
 * budget of every other capture.
 *
 * A liveness escape from a host that never acks, not an ordering device: the
 * quit path is already bounded by the shell's own budget, and this only has to
 * be shorter so a lost socket costs a beat rather than the whole wait.
 */
export const FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS = 5_000;

/**
 * `promise`'s own value if it settles within `waitMs`, else `fallback` - the
 * promise itself is left to settle on its own, its result unread. A settle
 * in the same turn as the timer cannot be mistaken: the value's continuation
 * is a microtask, the timer a macrotask after it.
 */
function settledWithin<T, F>(
  promise: Promise<T>,
  waitMs: number,
  fallback: F,
): Promise<T | F> {
  return new Promise<T | F>((resolve) => {
    const timer = setTimeout(() => {
      resolve(fallback);
    }, waitMs);
    timer.unref();
    void promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/**
 * What became of one capture on one stream. `unacked` is a frame that LEFT
 * and drew no ack in time; it is kept apart from `not-sent` because to the
 * once-per-host rule a frame that left is the host's capture, ack or no ack.
 */
/**
 * `acked`: the host took a jar. `unacked`: a jar left and drew no ack in time.
 * `sent-no-jar`: a frame left, but it carried no jar - the read failed or the
 * jar was unavailable - so whatever the host acked, it was not this machine's
 * logins. `not-sent`: nothing left at all.
 */
export type BrowserPrimaryProfileCaptureOutcome =
  | "acked"
  | "unacked"
  | "sent-no-jar"
  | "not-sent";

/**
 * One sent frame's place in the ack order under its request id. `settle` is
 * `null` once the slot is settled - acked, timed out, or torn down - and a
 * settled slot stays queued only to absorb the ack it is still owed.
 */
interface CaptureAckSlot {
  settle: ((acked: boolean) => void) | null;
}

/**
 * How many `browser.sessions` streams one window may hold.
 *
 * The renderer names the stream, and every distinct `identityKey` it names
 * costs a socket, a relay attach, a desktop identity attestation and a whole
 * contributed-set replay. A window drives one epic's browser surface at a time
 * plus whatever is warm behind it, so a dozen is far above any real shape and
 * still bounds a renderer that loops the key.
 *
 * Sandboxes have as many places of their own, so that they never take one from
 * a computer.
 */
const MAX_STREAMS_PER_WINDOW = 12;

// An offline directory can stay silent for the life of the app. Only
// recent pictures wait in memory. The removal journal is independent.
const MAX_WAITING_PRIMARY_DELTAS = 256;

interface PrimaryChange {
  readonly userId: string;
  readonly hostId: string;
  readonly delta: BrowserPrimaryProfileDelta;
  readonly sessionCookieRemovals: readonly BrowserPrimaryProfileRemovedCookieKey[];
  readonly removalId: string | null;
  readonly justUsed: boolean;
}

/**
 * How a capture's jar read is ordered against the whole-jar barriers: main's
 * own push reads `now` (it may be the barrier holder); a host's ask and the
 * final capture read behind any barrier, the latter for at most its
 * shutdown budget (`null` waits however long the barrier holds).
 */
type CaptureOrdering = "now" | { readonly behindBarrierFor: number | null };

/**
 * Everything the jar plane needs, in the process that owns the jar.
 *
 * Declared as a port rather than imported module-by-module so the suites drive
 * the REAL frame flow against real storage doubles - which process these run
 * in is the whole point, and a test that mocks the frame router instead would
 * pin nothing about that.
 *
 * Every read or write of the durable `primary` jar and its forget ledger
 * names the account the stream was opened for (`userId`), and is refused
 * while `primary` is another account's: after an account change, `primary`
 * stays the previous account's jar until the jar work queued ahead of the
 * switch has run.
 */
export interface BrowserSessionsJarPort {
  /** `null` while `primary` is not `userId`'s jar: nothing was read. */
  capturePrimaryProfile(
    userId: string,
  ): Promise<BrowserPrimaryProfileCaptureResult | null>;
  /**
   * The same read, taken behind any whole-jar barrier (a forget-all, a login
   * import) and holding the serializer's read lease through it, so the jar
   * it answers with is one before or after such a write, never one mid-way
   * through it - and no barrier requested during the read can open under
   * it. A HOST-issued capture reads this way, unbounded (`null`); the final
   * capture at a window's close or quit reads this way for at most its
   * shutdown budget, and `null` is the answer when the barrier still held at
   * the end of it: nothing was read, and nothing is sent. Main's own push
   * inside the import's barrier reads `capturePrimaryProfile` directly.
   *
   * A switch of `primary`'s account still queued is waited for first, so a
   * host of the account switched to is answered with that account's jar.
   */
  capturePrimaryProfileBehindBarrier(
    userId: string,
    waitMs: number | null,
  ): Promise<BrowserPrimaryProfileCaptureResult | null>;
  applyObservedProfile(input: {
    readonly connectionId: string;
    readonly forgetLedgerAcked: number;
    readonly primaryJar: BrowserViewPrimaryJarGate;
    readonly hostId: string;
    readonly domain: string;
    readonly cookies: BrowserSessionsObservedCookies;
  }): Promise<void>;
  /**
   * The store key is per USER, so both halves are matched on the account as
   * well as on the blob: this machine's own blob for another account is as
   * foreign as another machine's. The ids are main's own - the
   * stream passes what it opened for, and the host it opened to, which is the
   * wrap ledger's eviction key.
   */
  wrapStoreKey(rawKey: string, userId: string, hostId: string): string | null;
  unwrapStoreKey(wrappedKey: string, userId: string): string | null;
  attestDesktopIdentity(input: {
    readonly hostId: string;
    readonly nonce: string;
  }): Promise<DesktopIdentityAttestation | null>;
  attestHybridDesktopIdentity(input: {
    readonly hostId: string;
    readonly nonce: string;
  }): Promise<DesktopHybridIdentityAttestation | null>;
  /** `userId`'s digest for `hostId`, or `null` while it is not `primary`'s. */
  readForgetLedger(userId: string, hostId: string): BrowserForgetLedger | null;
  /**
   * The revision this connection has acked pruning through. Read as a frame
   * that writes to the jar arrives, and carried with that write.
   */
  readForgetLedgerAck(connectionId: string): number;
  /**
   * The count of removals the durable `primary` jar has performed. Read as a
   * frame that writes to the jar arrives, and carried with that write.
   */
  readRemovalGeneration(): number;
  /**
   * The sites the durable `primary` jar removed a cookie of whose delta has
   * not gone out yet. Read as a frame that writes to the jar arrives.
   */
  readUnsentRemovalSites(): readonly string[];
  /**
   * A removal from the durable `primary` jar named to a home, kept until that
   * home answers it, across restarts. Held at once; on disk once this
   * resolves.
   */
  recordUnansweredPrimaryRemoval(
    sent: BrowserPrimaryUnansweredRemoval,
  ): Promise<void>;
  /** The removals `(userId, hostId)` has not answered, oldest first. */
  unansweredPrimaryRemovals(
    userId: string,
    hostId: string,
  ): readonly BrowserPrimaryNamedRemoval[];
  retireUnansweredPrimaryRemoval(
    userId: string,
    hostId: string,
    removalId: string,
  ): Promise<void>;
  recordForgetLedgerAck(input: {
    readonly userId: string;
    readonly hostId: string;
    readonly connectionId: string;
    readonly revision: number;
    readonly sentRevision: number;
  }): Promise<void>;
  releaseForgetLedgerConnection(connectionId: string): void;
  /**
   * The ledger changed, or `primary` moved onto another account's: a stream
   * of the account current now sends its digest.
   */
  onForgetLedgerChanged(listener: () => void): { dispose: () => void };
  /**
   * What the ledger every account shared, before each had its own, still owes
   * this home, or null. It rides this home's own digest until the home acks
   * one that carried it.
   */
  readLegacyForgets(userId: string, hostId: string): BrowserForgetLedger | null;
  recordLegacyForgetAck(userId: string, hostId: string): Promise<void>;
  /**
   * Each delta of the durable `primary` jar, with the account whose it is and
   * the entries of its `removedKeys` that ended a session cookie.
   */
  onPrimaryProfileDelta(
    listener: (
      delta: BrowserPrimaryProfileDelta,
      userId: string,
      sessionCookieRemovals: readonly BrowserPrimaryProfileRemovedCookieKey[],
      justUsed: boolean,
    ) => void,
  ): { dispose: () => void };
}

type BrowserSessionsObservedCookies = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "primaryProfileObserved" }
>["cookies"];
type RemoteDesktopLifecycleAcceptanceFrame = Extract<
  BrowserSessionsUxServerFrame,
  { readonly kind: "remoteDesktopLifecycleAcceptance" }
>;

export interface BrowserRemotePartitionPendingWriteBack {
  readonly pendingForgetAt: number | null;
  readonly pendingRemovalDeltas: readonly BrowserRemotePartitionCookiesDelta[];
}

/** A removal this desktop sent a home's partition under its own id. */
export interface BrowserRemotePartitionNamedRemoval extends BrowserRemotePartitionCookiesDelta {
  readonly removalId: string;
}

export interface BrowserSessionsRemotePartitionPort {
  flushPartition(userId: string, hostId: string): Promise<void>;
  forgetEpoch(userId: string, hostId: string): number;
  captureCookies(
    userId: string,
    hostId: string,
  ): Promise<readonly BrowserStorageCookie[] | null>;
  flushPendingWriteBack(
    userId: string,
    hostId: string,
    send: (pending: BrowserRemotePartitionPendingWriteBack) => boolean,
  ): Promise<boolean>;
  recordPendingRemovals(input: {
    readonly userId: string;
    readonly hostId: string;
    readonly delta: BrowserRemotePartitionCookiesDelta;
  }): Promise<void>;
  /** The home answered `remotePartitionForgetApplied`: retire that pending forget. */
  acknowledgeForget(
    userId: string,
    hostId: string,
    forgottenAt: number,
  ): Promise<void>;
  /**
   * The latest Remove all of this home's partition no connection has heard
   * answered, or `null`.
   */
  pendingForgetAt(userId: string, hostId: string): number | null;
  /** The count of one-site removals from any home's partition. */
  removalGeneration(): number;
  /**
   * The sites of this home's partition with a removal not yet sent the home:
   * in its observer's open window, or queued for a connection to carry.
   */
  unsentRemovalSites(userId: string, hostId: string): readonly string[];
  /** Held at once; on disk once this resolves. */
  recordUnansweredRemoval(input: {
    readonly userId: string;
    readonly hostId: string;
    readonly removalId: string;
    readonly delta: BrowserRemotePartitionCookiesDelta;
  }): Promise<void>;
  /** Oldest first, each with no cookies. */
  unansweredRemovals(
    userId: string,
    hostId: string,
  ): readonly BrowserRemotePartitionNamedRemoval[];
  retireRemoval(
    userId: string,
    hostId: string,
    removalId: string,
  ): Promise<void>;
  /** This desktop install's id, the same for every home and window. */
  writerId(): string;
}

export interface BrowserSessionsRegistryDeps {
  readonly directory: BrowserSessionsHostDirectory;
  readonly openTransport: (
    target: HostDirectoryEntry,
    userId: string,
  ) => BrowserSessionsHostTransport | null;
  readonly jar: BrowserSessionsJarPort;
  readonly remotePartitions: BrowserSessionsRemotePartitionPort;
  readonly tabs: BrowserSessionsTabPort;
  /** `null` where this desktop offers no capture of its native tabs. */
  readonly nativeCapture: BrowserSessionsNativeCapturePort | null;
  /**
   * This run's DevTools loopback port, or `null` when none is open. Told to
   * the co-located host so it never hands that unauthenticated port to a
   * phone's loopback tunnel or a port forward.
   */
  readonly readDevToolsPort: () => Promise<number | null>;
  /**
   * The signed-in user main opens a stream FOR - read here, never taken from
   * the renderer: it is half of the relay attach grant's identity, and a
   * renderer that could name it could name someone else's.
   * `null` while the desktop is signed out, which opens nothing.
   */
  readonly userId: () => string | null;
  /** THIS machine's host id, or null while none is published. */
  readonly localHostId: () => string | null;
  /**
   * Fires when that id changes.
   *
   * This machine's own host is told of readiness once per connection and only
   * once a local host id exists, because a null locality can never be elected
   * and would stick for the whole connection. A host that starts AFTER the stream opened is
   * ordinary - the desktop launches its host beside itself - so the burst has
   * to be re-driven rather than waiting for a reconnect that may never come.
   */
  readonly subscribeLocalHostChange: (listener: () => void) => () => void;
  /**
   * Fires whenever this process is handed a fresh bearer.
   *
   * Main opens its streams with `auth: null` (the app-wide revalidator lives
   * in the renderer and must stay single-flight), so nothing here can RECOVER
   * an `UNAUTHORIZED`. What main does have is the rotated bearer itself: the
   * renderer pushes every one of them into the desktop auth session. Feeding
   * it forward is what keeps the host's per-connection expiry close from
   * ending the jar plane one token lifetime after launch.
   */
  readonly subscribeBearerRotation: (listener: () => void) => () => void;
  /**
   * The account main was signed in as has left - another signed in, or the
   * person signed out. Called once per departure, after each stream has
   * released its own guests: closes what that account left in main beyond
   * them, the guests no stream holds and the popups guests opened.
   */
  readonly closeDepartedAccountGuests: () => void;
  /**
   * OS human computer display label advertised on `remoteDesktopLifecycleReady`
   * when talking to a personal remote host (`null` if unavailable).
   */
  readonly readDeviceLabel: () => Promise<string | null>;
  readonly emit: (
    windowId: string,
    envelope: BrowserSessionsStreamEventEnvelope,
  ) => void;
}

/** One window's view of a stream identity, over the shared encoder. */
function streamKeyId(windowId: string, key: BrowserSessionsStreamKey): string {
  return JSON.stringify([windowId, browserSessionsStreamKeyId(key)]);
}

/**
 * Every main-owned `browser.sessions` stream, keyed by
 * `{windowId, scope, hostId, identityKey}`.
 *
 * NOT deduped across windows, deliberately: one subscriber is one Electron
 * lifecycle owner, so collapsing two windows onto one would put both windows'
 * native tabs on one route and give the second nothing to bind. One renderer
 * stream became one main stream; nothing was added.
 */
export class BrowserSessionsRegistry {
  private readonly streams = new Map<string, BrowserSessionsStream>();
  private readonly deps: BrowserSessionsRegistryDeps;
  private readonly stopLocalHostChanges: () => void;
  private readonly stopBearerRotations: () => void;
  /** The account main was signed in as at the last bearer it was handed. */
  private signedInUserId: string | null;
  /**
   * Each account that has left, with the homes that answered its jar's
   * removals as it last left. Its jar can still report a removal it made
   * before that switch, even once the account is back. A removal no stream
   * carries is kept for these homes instead of being lost.
   */
  private readonly homesAtLastDeparture = new Map<string, readonly string[]>();
  private readonly stopDirectoryChanges: () => void;
  private readonly primaryProfileDeltas: { dispose: () => void };
  private waitingPrimary: PrimaryChange[] = [];
  private readonly forgetChanges: { dispose(): void };
  private forgetLedgerAckOrder = 0;
  private disposed = false;
  private cachedDeviceLabel: {
    settled: boolean;
    value: string | null;
  } = {
    settled: false,
    value: null,
  };
  private readonly deviceLabelPromise: Promise<string | null>;

  constructor(deps: BrowserSessionsRegistryDeps) {
    this.deps = deps;
    this.deviceLabelPromise = Promise.resolve()
      .then(() => deps.readDeviceLabel())
      .catch(() => null)
      .then((label) => {
        this.cachedDeviceLabel = { settled: true, value: label };
        return label;
      });
    this.stopDirectoryChanges = deps.directory.subscribe(() => {
      this.waitingPrimary = this.waitingPrimary.filter(({ hostId }) =>
        allowsBrowserLoginSync(deps.directory.peek(hostId)),
      );
      for (const stream of this.streams.values()) stream.retireIfOwnerChanged();
    });
    this.forgetChanges = deps.jar.onForgetLedgerChanged(() => {
      this.waitingPrimary = this.waitingPrimary.filter(
        ({ userId, hostId, delta }) => {
          const ledger = deps.jar.readForgetLedger(userId, hostId);
          if (ledger === null) return true;
          if (
            ledger.forgetAllAt !== null &&
            ledger.forgetAllAt >= delta.issuedAt
          )
            return false;
          return !ledger.domains.some(
            ({ domain, forgottenAt }) =>
              domain === removalSiteOf(delta.domain) &&
              forgottenAt >= delta.issuedAt,
          );
        },
      );
    });
    this.primaryProfileDeltas = deps.jar.onPrimaryProfileDelta(
      (delta, userId, sessionCookieRemovals, justUsed) => {
        this.sendPrimaryProfileDelta(
          delta,
          userId,
          sessionCookieRemovals,
          justUsed,
        );
      },
    );
    this.stopLocalHostChanges = deps.subscribeLocalHostChange(() => {
      for (const stream of this.streams.values()) stream.retryLifecycleReady();
    });
    this.signedInUserId = deps.userId();
    this.stopBearerRotations = deps.subscribeBearerRotation(() => {
      const previous = this.signedInUserId;
      const userId = deps.userId();
      const departed = previous !== null && userId !== previous;
      // Read while the streams still carry the account that is leaving, and
      // before the directory they are checked against is reset.
      if (departed) {
        this.waitingPrimary = [];
        const homes = new Set<string>();
        for (const stream of this.streams.values()) {
          if (stream.carriesAnsweredRemovalsOf(previous)) {
            homes.add(stream.hostId);
          }
        }
        this.homesAtLastDeparture.set(previous, [...homes]);
      }
      // BEFORE the streams are told, so a restart that follows resolves
      // against the new identity's registry rather than the old one's cache.
      deps.directory.reset();
      this.signedInUserId = userId;
      for (const stream of this.streams.values()) stream.notifyBearerRotated();
      if (departed) deps.closeDepartedAccountGuests();
    });
  }

  notifySystemResumed(): void {
    forgetSiteUses();
    for (const stream of this.streams.values()) stream.notifySystemResumed();
  }

  open(windowId: string, key: BrowserSessionsStreamKey): void {
    this.ensureStream(windowId, key, false)?.retainRenderer();
  }

  /** A routed cell holds this until it settles; actual native births take over. */
  acquirePreparation(
    windowId: string,
    key: BrowserSessionsStreamKey,
    onUnavailable: () => void,
  ): (() => void) | null {
    return (
      this.ensureStream(windowId, key, true)?.retainPreparation(
        onUnavailable,
      ) ?? null
    );
  }

  private ensureStream(
    windowId: string,
    key: BrowserSessionsStreamKey,
    demandOnly: boolean,
  ): BrowserSessionsStream | null {
    if (this.disposed) return null;
    const id = streamKeyId(windowId, key);
    const existing = this.streams.get(id);
    if (existing !== undefined) return existing;
    if (
      this.countStreamsBeside(windowId, key.hostId) >= MAX_STREAMS_PER_WINDOW
    ) {
      log.warn("[browser-sessions] refused a stream over the per-window cap", {
        hostId: key.hostId,
        streams: MAX_STREAMS_PER_WINDOW,
      });
      // Reported as `failed`, exactly like a stream that could not reach a
      // socket: a silent refusal leaves the renderer's session in `connecting`
      // for the life of the window, with nothing to retry and nothing to show.
      //
      // The message is shared with the renderer rather than written here,
      // because this is the one `failed` that hands NO place back: the return
      // above is taken before a stream exists, so nothing was admitted and
      // nothing is being dropped. See {@link BROWSER_SESSIONS_WINDOW_CAP_MESSAGE}.
      this.deps.emit(windowId, {
        key,
        event: {
          kind: "status",
          continuity: null,
          lifecycle: "failed",
          errorMessage: BROWSER_SESSIONS_WINDOW_CAP_MESSAGE,
          remoteDesktopPlacementPending: false,
          supportsReopenTabHere: false,
          supportsNativeBrowserShape: false,
          supportsSharedAgentInput: false,
        },
      });
      return null;
    }
    const stream = new BrowserSessionsStream(
      windowId,
      key,
      this.deps,
      demandOnly,
      () =>
        this.cachedDeviceLabel.settled
          ? this.cachedDeviceLabel.value
          : this.deviceLabelPromise,
      () => ++this.forgetLedgerAckOrder,
      (ready, userId) => this.releaseWaitingPrimary(ready, userId),
      (removal) => {
        for (const candidate of this.streams.values()) {
          candidate.noteUnansweredRemoval(removal);
        }
      },
      (userId, hostId) =>
        [...this.streams.values()].flatMap((candidate) =>
          candidate.bufferedRemovalSites(userId, hostId),
        ),
      () => {
        // A stream that will never reach a socket stops holding a place under
        // the cap: it is dropped from the map by the same edge that reported
        // `failed` to the renderer, and re-opening it is one invoke away.
        //
        // It WAS holding one - `start()` records the identity before the
        // directory read that fails here, so `holdsConnection` is true
        // throughout - which makes this delete a place handed back to the
        // window without any renderer having released a stream. The renderer
        // reads that from the failure itself, by the message: this one is not
        // {@link BROWSER_SESSIONS_WINDOW_CAP_MESSAGE}, so a place freed.
        if (this.streams.get(id) !== stream) return;
        this.streams.delete(id);
        stream.dispose();
      },
    );
    this.streams.set(id, stream);
    stream.start();
    return stream;
  }

  /** The streams that share the places a new one to `hostId` would take. */
  private countStreamsBeside(windowId: string, hostId: string): number {
    const isSandbox = this.isSandbox(hostId);
    let count = 0;
    for (const stream of this.streams.values()) {
      // A stream that never opened for an identity holds no socket, no
      // attestation and no replay - the cap exists to bound those. Counting
      // it would let a window that opened keys while signed out reach the cap
      // with records that cost nothing, and the refusal would then fall on the
      // streams that do.
      if (
        stream.windowId === windowId &&
        stream.holdsConnection &&
        this.isSandbox(stream.hostId) === isSandbox
      ) {
        count += 1;
      }
    }
    return count;
  }

  private isSandbox(hostId: string): boolean {
    const row = this.deps.directory.peek(hostId);
    return row !== null && isSandboxHostDirectoryEntry(row);
  }

  close(windowId: string, key: BrowserSessionsStreamKey): void {
    this.streams.get(streamKeyId(windowId, key))?.releaseRenderer();
  }

  /**
   * The live guests of the streams `windowId` itself holds for task `epicId`.
   * Another window's streams, and every other task's, are not read.
   */
  liveTabsOfEpic(
    windowId: string,
    epicId: string,
  ): readonly BrowserViewNativeTabCapability[] {
    return [...this.streams.values()].flatMap((stream) =>
      stream.windowId === windowId && stream.isForEpic(epicId)
        ? stream.liveTabs()
        : [],
    );
  }

  send(
    windowId: string,
    key: BrowserSessionsStreamKey,
    frame: BrowserSessionsUxClientFrame,
  ): void {
    this.streams.get(streamKeyId(windowId, key))?.sendUxFrame(frame);
  }

  /**
   * A renderer went away. Its streams go with it, which reproduces today's
   * behaviour exactly - the renderer owning the socket meant a reload dropped
   * it - and the fresh renderer re-opens.
   */
  closeWindow(windowId: string): void {
    for (const [id, stream] of [...this.streams]) {
      if (stream.windowId !== windowId) continue;
      this.streams.delete(id);
      stream.dispose();
    }
  }

  /**
   * Drops every stream whose window is gone.
   *
   * A renderer reset is handled by {@link closeWindow}; this is the other
   * door - the window itself closing - and it matters more than a leaked
   * socket would: the subscriber is the Electron lifecycle owner for the tabs
   * that window held, so one left open keeps their placement alive against a
   * window that cannot paint them.
   */
  retainWindows(liveWindowIds: ReadonlySet<string>): void {
    for (const [id, stream] of [...this.streams]) {
      if (liveWindowIds.has(stream.windowId)) continue;
      this.streams.delete(id);
      stream.dispose();
    }
  }

  /**
   * One last primary-profile capture per live stream, before a desktop route
   * goes away (quit, window close).
   *
   * When a route disappears the host suspends the session to dormant and
   * re-materializes it later from the durable tab URLs plus the primary-profile
   * store, so that store is the only thing carrying login state across the gap.
   * EVERY stream is flushed, remote hosts included: the partition this machine
   * holds is the user's own jar.
   *
   * `windowId` null means every window (the quit path). Never rejects: a stream
   * that cannot answer is reported by not having refreshed the store, not by
   * stalling the quit.
   */
  async captureFinalPrimaryProfiles(windowId: string | null): Promise<void> {
    const targets = [...this.streams.values()].filter(
      (stream) => windowId === null || stream.windowId === windowId,
    );
    await Promise.allSettled(
      targets.map((stream) => stream.captureFinalPrimaryProfile()),
    );
  }

  /**
   * Fix the connections at the native prompt. A null result means all of
   * this computer's original main connections went away before a write.
   * Only then may a window's original direct connection take its place.
   */
  prepareForgetLogins(
    userId: string,
  ): () => ReadonlyMap<string, boolean | null> {
    const routes = new Map<string, Array<() => boolean | null>>();
    for (const stream of this.streams.values()) {
      const send = stream.prepareForgetLogins(userId);
      if (!send) continue;
      const group = routes.get(stream.hostId);
      if (group) group.push(send);
      else routes.set(stream.hostId, [send]);
    }
    return () => {
      const results = new Map<string, boolean | null>();
      for (const [hostId, group] of routes) {
        for (const send of group) {
          try {
            const sent = send();
            results.set(hostId, sent);
            if (sent !== null) break;
          } catch {
            // An uncertain write cannot be retried on another connection.
            results.set(hostId, false);
            break;
          }
        }
      }
      return results;
    };
  }

  /**
   * Retires a closed native tab's primary ownership on any matching stream
   * after last-tab partition flush work finishes.
   */
  notifyNativeTabClosed(capability: BrowserViewNativeTabCapability): void {
    for (const stream of this.streams.values()) {
      stream.notifyNativeTabClosed(capability);
    }
  }

  /**
   * Tells each guest's home that this desktop destroyed it, and why: for a
   * jar it switched or wiped, once that jar is in place, so the home places
   * the tab again (`replaced`), or for a task no longer editable in its
   * window, so it does not (`closedHere`). Only the stream holding the
   * guest's birth sends anything.
   */
  reportGuestsClosed(
    capabilities: readonly BrowserViewNativeTabCapability[],
    reason: ElectronTabGuestClosedReason,
  ): void {
    for (const capability of capabilities) {
      for (const stream of this.streams.values()) {
        stream.reportGuestClosed(capability, reason);
      }
    }
  }

  /**
   * Sends a coalesced remote partition cookie delta ONLY on an accepted
   * personal remote stream belonging to `(userId, hostId)` that currently
   * holds a live `primary` tab and whose attach sync has completed (or
   * queues behind an attach sync currently reading its initial snapshot).
   * Returns `false` otherwise so the caller queues removals offline, and
   * also when it sent the delta with the host away (the resume mask): there
   * the stream only queues it, and a relink that finds a fresh session
   * discards that queue, so the removals must outlive it on disk too.
   *
   * A stream still settling a host-requested release of a `primary` tab is
   * tried first, and keeps the delta even while its attach sync is still
   * reading its snapshot: queued there, it goes out ahead of the release's
   * `remotePartitionReleaseFlushed`. The home seeds the page it reopens in
   * that tab's place only after that answer, and the answer follows this
   * delta only on the same connection.
   */
  sendRemotePartitionCookiesDelta(
    userId: string,
    hostId: string,
    delta: BrowserRemotePartitionCookiesDelta,
    justUsed: boolean,
  ): boolean {
    let bufferingCandidate: BrowserSessionsStream | null = null;
    const releasingFirst = [...this.streams.values()].sort(
      (a, b) =>
        Number(b.isReleasingPrimaryTab()) - Number(a.isReleasingPrimaryTab()),
    );
    for (const stream of releasingFirst) {
      if (!stream.matchesRemotePartitionDeltaTarget(userId, hostId)) continue;
      if (stream.sendRemotePartitionCookiesDeltaIfSynced(delta, justUsed)) {
        // Sent with the host away, the delta is only queued, so the caller
        // keeps its removals for the next attach sync as well.
        return stream.isHostAttached();
      }
      if (
        stream.isReleasingPrimaryTab() &&
        stream.enqueueRemotePartitionAttachDelta(delta, justUsed)
      ) {
        return true;
      }
      if (
        bufferingCandidate === null &&
        stream.isBufferingRemotePartitionAttach()
      ) {
        bufferingCandidate = stream;
      }
    }
    return (
      bufferingCandidate !== null &&
      bufferingCandidate.enqueueRemotePartitionAttachDelta(delta, justUsed)
    );
  }

  /** A Remove all of `(userId, hostId)`'s partition started: every live connection to the home holds it. */
  holdRemotePartitionForget(
    userId: string,
    hostId: string,
    forgottenAt: number,
  ): void {
    for (const stream of this.streams.values()) {
      stream.holdForget(userId, hostId, forgottenAt);
    }
  }

  /**
   * Sends `forgetRemotePartitionCookies` to a live `@2.6` personal remote
   * stream belonging to `(userId, hostId)` whose remote lifecycle ready frame
   * has gone out.
   */
  sendForgetRemotePartitionCookies(
    userId: string,
    hostId: string,
    forgottenAt: number,
  ): boolean {
    for (const stream of this.streams.values()) {
      if (!stream.matchesRemotePartitionTarget(userId, hostId)) continue;
      if (stream.sendForgetRemotePartitionCookiesNow(forgottenAt)) return true;
    }
    return false;
  }

  /**
   * Pushes the jar as it stands to every host this process holds a live stream
   * to - once per host, for the same reason a forget is - and answers how many
   * ACKED, not how many were written to.
   *
   * The login import is the caller. It writes the durable jar with the
   * cookie-delta observer muted, so the coalesced deltas that carry an
   * ordinary sign-in never fire for it and a host would otherwise not see the
   * imported logins until it asked for a capture of its own.
   *
   * Hosts are pushed in parallel and a host's streams in order: one capture
   * per host, and a second stream is only tried when the first could not send
   * at all.
   * Never rejects, like every other capture path: a host that cannot take the
   * jar is reported by not being counted.
   *
   * `importedSites` are the registrable domains the import wrote: a host
   * counts them as just used here.
   */
  async capturePrimaryProfileOnEveryHost(
    importedSites: readonly string[],
  ): Promise<number> {
    const streamsByHost = new Map<string, BrowserSessionsStream[]>();
    for (const stream of this.streams.values()) {
      const forHost = streamsByHost.get(stream.hostId);
      if (forHost === undefined) streamsByHost.set(stream.hostId, [stream]);
      else forHost.push(stream);
    }
    const captured = await Promise.all(
      [...streamsByHost.values()].map(async (streams) => {
        for (const stream of streams) {
          const outcome = await stream.capturePrimaryProfileNow(importedSites);
          // A frame that LEFT is this host's one capture, acked or not - and
          // whether or not it carried a jar: a sibling stream is tried only
          // when nothing was sent, never after a timeout or a failed read
          // (the sibling reads the same jar), or the host would get a second
          // whole jar per stream. Only a host that acked a frame WITH the
          // jar in it is counted.
          if (outcome !== "not-sent") return outcome === "acked";
        }
        return false;
      }),
    );
    return captured.filter((acked) => acked).length;
  }

  dispose(): void {
    this.disposed = true;
    this.primaryProfileDeltas.dispose();
    this.forgetChanges.dispose();
    this.waitingPrimary = [];
    this.stopLocalHostChanges();
    this.stopBearerRotations();
    this.stopDirectoryChanges();
    for (const stream of this.streams.values()) stream.dispose();
    this.streams.clear();
  }

  /** A delta of `userId`'s jar, to that account's homes alone. */
  private sendPrimaryProfileDelta(
    delta: BrowserPrimaryProfileDelta,
    userId: string,
    sessionCookieRemovals: readonly BrowserPrimaryProfileRemovedCookieKey[],
    justUsed: boolean,
  ): void {
    const streams = [...this.streams.values()].filter(
      (stream) => stream.primaryProfileReady && stream.isOpenedFor(userId),
    );
    // A disconnected home cannot receive this replacement snapshot.
    // Never release the obsolete values when it comes back.
    if (this.waitingPrimary.length > 0) {
      this.waitingPrimary = this.waitingPrimary.filter(
        (held) =>
          held.userId !== userId ||
          held.delta.domain !== delta.domain ||
          streams.some((stream) => stream.hostId === held.hostId),
      );
    }
    if (streams.length === 0) {
      this.keepUncarriedRemovals(delta, userId);
      return;
    }
    const carriers = new Map<string, BrowserSessionsStream[]>();
    for (const stream of streams) {
      const siblings = carriers.get(stream.hostId);
      if (siblings) siblings.push(stream);
      else carriers.set(stream.hostId, [stream]);
    }
    const removalId = delta.removedKeys.length > 0 ? randomUUID() : null;
    for (const [hostId, siblings] of carriers) {
      // A ledger ack never authorizes values. Prefer a connection that
      // can already send the whole change, even before its first ack.
      const permitted = siblings.filter((stream) => stream.maySharePrimary);
      const routes = permitted.length > 0 ? permitted : siblings;
      const carrier = routes.reduce((best, stream) =>
        stream.lastAckOrder > best.lastAckOrder ? stream : best,
      );
      const change = {
        userId,
        hostId,
        delta,
        sessionCookieRemovals,
        removalId,
        justUsed,
      };
      if (permitted.length === 0) {
        if (delta.cookies.length === 0 && carrier.mayShareRemovals) {
          // A real empty snapshot supersedes held values for this domain.
          this.waitingPrimary = this.waitingPrimary.filter(
            (held) =>
              held.userId !== userId ||
              held.hostId !== hostId ||
              held.delta.domain !== delta.domain,
          );
        } else {
          this.waitingPrimary.push(change);
          if (this.waitingPrimary.length > MAX_WAITING_PRIMARY_DELTAS) {
            this.waitingPrimary.shift();
          }
        }
      }
      // Keep pre-ack fan-out, but journal just once per home. All its
      // connections must fence incoming seeds even while delivery waits.
      let named: BrowserPrimaryUnansweredRemoval | null = null;
      for (const stream of carrier.lastAckOrder > 0 ? [carrier] : routes) {
        named = stream.sendPrimaryProfileDelta(change) ?? named;
      }
      if (named !== null) this.keepUnansweredPrimaryRemoval(named);
    }
  }

  private releaseWaitingPrimary(
    stream: BrowserSessionsStream,
    userId: string,
  ): void {
    if (!stream.primaryProfileReady || !stream.mayShareRemovals) return;
    const waiting = this.waitingPrimary.filter(
      (change) => change.userId === userId && change.hostId === stream.hostId,
    );
    stream.resendUnansweredPrimaryRemovals(waiting);
    if (!stream.maySharePrimary) return;
    for (const change of waiting) {
      if (
        !stream.primaryProfileReady ||
        !stream.maySharePrimary ||
        !stream.isOpenedFor(userId)
      )
        break;
      const index = this.waitingPrimary.indexOf(change);
      if (index < 0) continue;
      this.waitingPrimary.splice(index, 1);
      // Keep the original claims, even after an early removal ack. A claim
      // can protect a different, newer value against deletion by absence.
      stream.sendPrimaryProfileDelta(change);
    }
  }

  /**
   * A delta of `userId`'s jar that no stream carries: the account has left,
   * or it is back and no connection carries its jar yet. Nothing is sent.
   * Each removal in it is kept unanswered for each home that answered the
   * account's removals as it last left, as a sent one is, so it is sent there
   * first once a connection carries the jar.
   */
  private keepUncarriedRemovals(
    delta: BrowserPrimaryProfileDelta,
    userId: string,
  ): void {
    if (delta.removedKeys.length === 0) return;
    const removal = {
      removalId: randomUUID(),
      delta: { ...delta, cookies: [] },
    };
    for (const hostId of this.homesAtLastDeparture.get(userId) ?? []) {
      this.keepUnansweredPrimaryRemoval({ userId, hostId, removal });
    }
  }

  /**
   * Keeps `sent` until its home answers. Every connection to that home holds
   * it too: the home answers on each one, and another window's connection may
   * carry a sign-in the home built before it applied this. A connection open
   * now and not yet carrying the jar sends it there once it does.
   */
  private keepUnansweredPrimaryRemoval(
    sent: BrowserPrimaryUnansweredRemoval,
  ): void {
    void this.deps.jar
      .recordUnansweredPrimaryRemoval(sent)
      .catch((error: unknown) => {
        log.warn("[browser-sessions] keeping a primary removal failed", {
          hostId: sent.hostId,
          error: describeLogError(error),
        });
      });
    for (const stream of this.streams.values()) stream.holdPrimaryRemoval(sent);
  }
}

/** One connection's attach sync, and the deltas it buffers while it reads. */
interface RemotePartitionAttachRun {
  readonly connectionId: string;
  readonly queue: {
    readonly delta: BrowserRemotePartitionCookiesDelta;
    readonly justUsed: boolean;
  }[];
  buffering: boolean;
}

/** A removal one connection sent a home's partition under its own id. */
interface SentRemotePartitionRemoval {
  readonly userId: string;
  readonly hostId: string;
  /** With no cookies, as it is sent again. */
  readonly removal: BrowserRemotePartitionNamedRemoval;
}

function removalSiteOf(domain: string): string {
  return registrableDomain(domain) ?? domain;
}

/** Whether two removal claims name one cookie key and the one value it ended. */
function sameRemovalClaim(
  a: BrowserPrimaryProfileRemovedCookieKey,
  b: BrowserPrimaryProfileRemovedCookieKey,
): boolean {
  return (
    a.domain === b.domain &&
    a.name === b.name &&
    a.path === b.path &&
    a.valueDigest === b.valueDigest
  );
}

/**
 * One `browser.sessions` stream, owned by main on behalf of one window.
 *
 * It is the renderer coordinator's stream half, moved: the socket, the attach
 * burst, the forget-ledger digest and ack, the store-key handshake, the desktop
 * identity attestation, the observed/capture jar traffic and the whole Electron
 * tab lifecycle. What crosses back to the renderer is the UX projection and two
 * identity-only tab events.
 */
class BrowserSessionsStream {
  readonly windowId: string;
  readonly hostId: string;
  private readonly key: BrowserSessionsStreamKey;
  private readonly deps: BrowserSessionsRegistryDeps;
  private readonly readCachedDeviceLabel: () =>
    | string
    | null
    | Promise<string | null>;
  private readonly nextForgetLedgerAckOrder: () => number;
  private readonly onPrimaryReady: (
    stream: BrowserSessionsStream,
    userId: string,
  ) => void;
  /** Tells every stream to the same home, this one too. */
  private readonly onRemovalSent: (removal: SentRemotePartitionRemoval) => void;
  /** What every stream to the same home holds back in its attach, this one's too. */
  private readonly bufferedRemovalSitesOfHome: (
    userId: string,
    hostId: string,
  ) => readonly string[];
  private readonly onReleaseRequested: () => void;
  /**
   * The removals from this home's partition the home has not answered on
   * this connection, by id, oldest first. Filled from the kept ones as the
   * connection opens and from each one any connection sends after; a home on
   * `browser.sessions@2.7` answers each on every connection it holds. This
   * connection sends each again at its attach, so it hears an answer of its
   * own even for one another connection's answer already retired. A create's
   * seed lands nothing for their sites.
   */
  private readonly unansweredRemovals = new Map<
    string,
    BrowserRemotePartitionNamedRemoval
  >();
  /**
   * The latest Remove all of this home's partition this connection has not
   * heard answered: held on every live connection as it starts, and on each
   * new one while no connection has heard it answered. Sent again at this
   * connection's attach, for the same reason a removal is.
   */
  private heldForgetAt: number | null = null;
  /**
   * The removals from this desktop's own jar the home has not answered on
   * this connection, by id. Held on every live connection to a home the
   * delta was named to, from when it was sent or from the connection's open,
   * and released only by this connection's own answer. A home's sign-in for
   * one of their sites, seeded or observed, lands nothing.
   */
  private readonly unansweredPrimaryRemovals = new Map<
    string,
    BrowserPrimaryNamedRemoval
  >();
  /** The connection the held removals were last sent again on. */
  private primaryRemovalsResentConnectionId: string | null = null;
  private rendererHeld = false;
  private tearingDown = false;
  private preparationUnavailable = false;
  private preparationUnavailableByAttestation = false;
  private nativeDemandSupported = false;
  private readonly preparationHolds = new Set<() => void>();
  private readonly demandOnly: boolean;

  private transport: BrowserSessionsHostTransport | null = null;
  private client: BrowserSessionsStreamClient | null = null;
  private openPeriod = 0;
  private electronTabs: ElectronTabs | null = null;
  private forgetLedgerChanges: { dispose: () => void } | null = null;

  private disposed = false;
  /**
   * The live incarnation of `start()`. Bumped by every teardown, so a
   * resolution that was in flight across one drops instead of attaching.
   */
  private generation = 0;
  /**
   * This stream's socket is not coming back on its own.
   *
   * `WsStreamClient` goes terminal on an `UNAUTHORIZED` when it holds no
   * revalidator, and the host closes a connection at its bearer's `exp`, so
   * "terminal" is the ORDINARY end of a stream that has run for one token
   * lifetime - not an exceptional state. The rotation that follows is what
   * restarts it.
   */
  private terminal = false;
  private connectionStatus: StreamConnectionStatus = "connecting";
  private streamHeld = false;
  private snapshotReady = false;
  private localLifecycleReadySent = false;
  private remoteLifecycleReadyConnectionId: string | null = null;
  private remoteLifecycleReadyInFlightConnectionId: string | null = null;
  private nativeGuestReleaseSentConnectionId: string | null = null;
  private remoteDesktopAcceptance: RemoteDesktopLifecycleAcceptanceFrame | null =
    null;
  /**
   * Identity of the live stream incarnation, minted on every open and dropped
   * on every close. The observed-frame rate limiter and the forget ledger's
   * per-connection ack watermark are both keyed by it: the host replays its
   * whole contributed set once per attach, so a reconnect is a NEW burst and
   * must not be charged to the last one's budget.
   */
  private connectionId: string | null = null;
  /**
   * The highest forget-ledger revision this connection was actually sent, and
   * the ceiling every ack from it is clamped to. It lives beside
   * {@link connectionId} and is reset with it, because it means nothing
   * without one: a new incarnation has been told nothing, whatever its
   * predecessor heard.
   */
  private sentForgetLedgerRevision: number | null = null;
  private jarGranted = false;
  private pendingKeyRequest: Extract<
    BrowserSessionsServerFrame,
    {
      kind: "storeKeyWrapRequest" | "storeKeyUnwrapRequest";
    }
  > | null = null;
  /**
   * Whether every digest this connection was sent carried what the shared
   * ledger owes this home, so its next ack is for one that did. Armed only by
   * the attach digest, and dropped by any digest that goes out without it; a
   * connection that becomes owed after its attach waits for its next one.
   */
  private legacyForgetsSent = false;
  /** An ack ranks carriers, but cannot grant permission to send values. */
  lastAckOrder = 0;
  /**
   * The `requestId` this host issued as its STANDING capture request.
   *
   * It arrives once per connection, when the host completes the store-key
   * handshake, and it means "capture nothing now, keep this id": from that
   * point the host refuses any capture that answers neither it nor an
   * outstanding request. The quit flush quotes it instead of minting one.
   * Held for the life of the connection - a quit flush is the last thing this
   * desktop sends, and there is nobody left to re-issue for - and dropped with
   * the connection, because a reconnect brings a new one.
   */
  private standingCaptureRequestId: string | null = null;
  /** The one capture running on this stream; see `capturePrimaryProfileNow`. */
  private captureInFlight: Promise<BrowserPrimaryProfileCaptureOutcome> | null =
    null;
  /** The one capture queued behind it, shared by everyone who arrived meanwhile. */
  private trailingCapture: {
    readonly importedSites: Set<string>;
    readonly outcome: Promise<BrowserPrimaryProfileCaptureOutcome>;
  } | null = null;
  /**
   * The account this stream was OPENED for, captured at `start()`.
   *
   * Every jar answer is priced against it rather than against a live read: a
   * sign-out or an account switch mid-handshake would otherwise wrap under one
   * account and unwrap under another, which is exactly the confusion the
   * ledger's per-user match exists to refuse. `null` only before the first
   * attach.
   */
  private openedUserId: string | null = null;
  /** The trusted directory owner this subscription and its frames belong to. */
  private openedOwnerKey: string | null = null;
  private openedTransportKey: string | null = null;
  /** Whether that owner is this machine's own host. */
  private openedLocally: boolean | null = null;
  /** Whether this machine's host can start a jar handshake. */
  private openedLocalJar = false;
  /** Whether the row is a cloud sandbox's. */
  private openedSandbox = false;
  /**
   * Whether this user owns that host: this machine's own, or a remote whose
   * owner is the signed-in user or unnamed. A collaborator's personal host is
   * personal, but hears this user's forget digest only once its jar plane is
   * ready.
   */
  private openedOwnedByUser = false;
  /** Whether the route targets a personal remote host/sandbox eligible for remote-partition write-back. */
  private openedPersonalRemote = false;
  private remotePartitionAttachSyncStartedConnectionId: string | null = null;
  private remotePartitionAttachSyncedConnectionId: string | null = null;
  /**
   * The attach sync that owns this stream's attach state, while it runs. Only
   * it buffers into its queue, and only it may change that state: a run that
   * a newer one replaced drains nothing but its own queue.
   */
  private remotePartitionAttach: RemotePartitionAttachRun | null = null;
  /** The latest attach sync, which a release's flush waits behind. */
  private remotePartitionAttachSyncRun: Promise<void> | null = null;

  /** A registry refresh retires the old owner before another frame is used. */
  retireIfOwnerChanged(): void {
    if (this.ownerIsCurrent() && this.localLifecycleReadySent) {
      this.releasePrimaryIfReady();
    }
  }

  private ownerIsCurrent(): boolean {
    if (this.disposed || this.openedOwnerKey === null) return false;
    const entry = this.deps.directory.peek(this.hostId);
    if (
      entry !== null &&
      !hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION) &&
      browserSessionsOwnerKey(entry) === this.openedOwnerKey
    ) {
      if (browserSessionsTransportKey(entry) !== this.openedTransportKey) {
        this.restart();
        return false;
      }
      return true;
    }
    // A remote's principal is part of its route. Re-resolve a newly
    // identified personal home rather than sending on the anonymous route.
    if (
      this.openedLocally === false &&
      entry !== null &&
      isRemoteHostDirectoryEntry(entry) &&
      entry.owner?.kind === "user" &&
      entry.owner.id === this.openedUserId &&
      browserSessionsOwnerKey({ ...entry, owner: null }) === this.openedOwnerKey
    ) {
      this.restart();
      return false;
    }
    this.failToOpen("This host cannot be dialed.");
    return false;
  }

  /**
   * Has this stream actually opened for an identity? `false` while the desktop
   * is signed out, when `start()` returns before dialling anything. See
   * {@link BrowserSessionsRegistry.countStreamsBeside}.
   */
  get holdsConnection(): boolean {
    return this.openedUserId !== null;
  }

  isOpenedFor(userId: string): boolean {
    return this.openedUserId === userId;
  }

  isForEpic(epicId: string): boolean {
    return this.key.scope.kind === "epic" && this.key.scope.epicId === epicId;
  }

  liveTabs(): readonly BrowserViewNativeTabCapability[] {
    return this.electronTabs?.liveTabs() ?? [];
  }
  /**
   * Ack slots per request id, in SEND order.
   *
   * The standing id is reused by every capture on the connection and the
   * host's ack quotes only that id, so an ack is attributed to the OLDEST
   * frame still outstanding under it - which is sound because the host acks
   * every `primaryProfileCaptured` it receives, once, in the order received.
   * A slot whose budget ran out is SETTLED, not removed: its frame left, so
   * its ack is still owed, and it must land on this slot rather than on the
   * next frame's - a late ack that satisfied the next capture would count a
   * host that never acked THAT jar. Cleared with the connection: the ids die
   * with it, so nothing is left to absorb.
   */
  private readonly captureAckSlots = new Map<string, CaptureAckSlot[]>();

  constructor(
    windowId: string,
    key: BrowserSessionsStreamKey,
    deps: BrowserSessionsRegistryDeps,
    demandOnly: boolean,
    readCachedDeviceLabel: () => string | null | Promise<string | null>,
    nextForgetLedgerAckOrder: () => number,
    onPrimaryReady: (stream: BrowserSessionsStream, userId: string) => void,
    onRemovalSent: (removal: SentRemotePartitionRemoval) => void,
    bufferedRemovalSitesOfHome: (
      userId: string,
      hostId: string,
    ) => readonly string[],
    onReleaseRequested: () => void,
  ) {
    this.windowId = windowId;
    this.hostId = key.hostId;
    this.key = key;
    this.deps = deps;
    this.demandOnly = demandOnly;
    this.readCachedDeviceLabel = readCachedDeviceLabel;
    this.nextForgetLedgerAckOrder = nextForgetLedgerAckOrder;
    this.onPrimaryReady = onPrimaryReady;
    this.onRemovalSent = onRemovalSent;
    this.bufferedRemovalSitesOfHome = bufferedRemovalSitesOfHome;
    this.onReleaseRequested = onReleaseRequested;
  }

  retainRenderer(): void {
    if (this.rendererHeld || this.disposed) return;
    this.rendererHeld = true;
    // A socket that is over stays registered only while a native tab holds
    // it. Replaying its `closed` would answer every open, the renderer's Retry
    // included, with a stream that never comes back, so the renderer's return
    // starts it again. `rendererHeld` is set first: the teardown inside must
    // not release the stream it is about to restart.
    if (this.connectionStatus === "closed") {
      log.info("[browser-sessions] restarting a closed stream for a renderer", {
        hostId: this.hostId,
      });
      this.restart();
      return;
    }
    this.emitStatus(
      browserSessionsLifecycle(this.connectionStatus, null),
      null,
      null,
    );
    if (this.remoteDesktopAcceptance !== null) {
      this.emit({ kind: "frame", frame: this.remoteDesktopAcceptance });
    }
    if (!this.snapshotReady) return;
    // A main-owned preparation can predate the renderer coordinator. Ask the
    // authoritative host for its inventory; do not keep another copy in main.
    this.sendClientFrame({ kind: "requestSnapshot", hasBinaryPayload: false });
    this.electronTabs?.replayBindings();
  }

  releaseRenderer(): void {
    this.rendererHeld = false;
    this.releaseIfUnused();
  }

  retainPreparation(onUnavailable: () => void): (() => void) | null {
    if (this.disposed || this.preparationUnavailable) return null;
    this.preparationHolds.add(onUnavailable);
    return () => {
      if (!this.preparationHolds.delete(onUnavailable)) return;
      this.releaseIfUnused();
    };
  }

  private releaseIfUnused(): void {
    if (this.tearingDown) return;
    if (this.disposed || this.rendererHeld || this.preparationHolds.size > 0)
      return;
    // Older hosts cannot replay a snapshot when the renderer later returns.
    // Keep their renderer-owned lifetime unchanged.
    if (this.nativeDemandSupported && this.electronTabs?.hasDemand()) return;
    this.onReleaseRequested();
  }

  start(): void {
    if (this.disposed) return;
    this.preparationUnavailable = false;
    this.preparationUnavailableByAttestation = false;
    const userId = this.deps.userId();
    this.openedUserId = userId;
    this.emitStatus("connecting", null, null);
    if (userId === null) {
      // Signed out: there is no identity to open a stream for. A sign-in
      // rotates the bearer, and that is what re-drives this. Deliberately not
      // a failure - nothing was reported to the renderer to retry.
      //
      // The entry stays in the registry so the sign-in can re-drive it, which
      // is why `countStreamsBeside` skips a stream in this state: a window
      // that opened keys while signed out would otherwise fill its cap with
      // stream records holding no socket, and the refusal would then land on
      // the streams that matter once the user signs in.
      return;
    }
    // The incarnation this resolve belongs to. A directory read is one await
    // wide, and a bearer rotation inside it tears this stream down and starts
    // a second one; without the check both resolutions would `attach()`, and
    // the first would orphan a live client and leave two subscribers on one
    // epic.
    const generation = this.generation;
    void this.deps.directory
      .resolve(this.hostId)
      .then((target) => {
        if (this.disposed || generation !== this.generation) return;
        if (target === null) {
          log.info("[browser-sessions] host not in the directory", {
            hostId: this.hostId,
          });
          this.failToOpen(BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE);
          return;
        }
        this.openedOwnerKey = browserSessionsOwnerKey(target);
        this.openedTransportKey = browserSessionsTransportKey(target);
        this.openedLocally = target.kind === "local";
        this.openedLocalJar =
          target.kind === "local" && allowsBrowserLoginSync(target);
        this.openedSandbox = isSandboxHostDirectoryEntry(target);
        // A missing owner permits the handshake, including on older
        // directories. It does not itself permit saved sign-in values.
        const owner = target.owner ?? null;
        this.openedOwnedByUser =
          target.kind === "local" ||
          owner === null ||
          (owner.kind === "user" && owner.id === userId);
        this.openedPersonalRemote =
          isRemoteHostDirectoryEntry(target) && allowsBrowserLoginSync(target);
        if (!this.ownerIsCurrent()) return;
        const transport = this.deps.openTransport(target, userId);
        if (transport === null) {
          this.failToOpen("This host cannot be dialed.");
          return;
        }
        this.attach(transport);
      })
      .catch((cause: unknown) => {
        if (this.disposed || generation !== this.generation) return;
        log.warn("[browser-sessions] could not open a stream", {
          hostId: this.hostId,
          error: describeLogError(cause),
        });
        this.failToOpen("Browser sessions stream could not open.");
      });
  }

  /**
   * A stream that never reached a socket. The renderer is told, and the
   * registry drops it so it holds no place under the per-window cap - the
   * renderer's own retry re-opens, which is the same recovery a terminal
   * socket already had.
   */
  private failToOpen(errorMessage: string): void {
    this.emitStatus("failed", errorMessage, null);
    this.onReleaseRequested();
  }

  private attach(transport: BrowserSessionsHostTransport): void {
    const generation = this.generation;
    const ownerKey = this.openedOwnerKey;
    this.transport = transport;
    this.electronTabs = createElectronTabs({
      hostId: this.hostId,
      windowId: this.windowId,
      remoteRoute: this.openedLocally === false,
      canAcceptCreate: () =>
        this.openedLocally === true ||
        (this.remoteDesktopAcceptance !== null &&
          this.remoteDesktopAcceptance.accepted),
      tabs: this.deps.tabs,
      connectionId: () => this.connectionId,
      supportsNativePictures: () =>
        this.client?.supportsNativePictures?.() ?? false,
      sendsFingerPairs: () => this.client?.sendsFingerPairs() ?? false,
      answersTypedAddresses: () =>
        this.client?.supportsTypedAddressLogins() ?? false,
      forgetLedgerAcked: () =>
        this.connectionId === null
          ? 0
          : this.deps.jar.readForgetLedgerAck(this.connectionId),
      primaryJarGate: () => this.primaryJarGate(),
      homePartitionGate: () => this.homePartitionGate(),
      sendFrame: (frame) => {
        this.sendClientFrame(frame);
      },
      onTabBound: (capability) => {
        this.emit({ kind: "tabBound", capability });
      },
      onTabReleased: (capability) => {
        this.emit({ kind: "tabReleased", capability });
      },
      flushPrimaryRelease: () => this.flushRemotePartitionForRelease(),
      onReleaseSettled: (frame) => {
        this.answerReleaseFlushed(frame);
      },
      // Restore can replace the last birth in one synchronous step. Observe
      // the completed transition, not its temporary empty bookkeeping.
      onDemandChanged: () => queueMicrotask(() => this.releaseIfUnused()),
      nativeCapture: this.nativeCaptureFor(transport),
    });
    // A forget landed in this machine's ledger, in whichever window performed
    // it. Every stream pushes its host's fresh digest.
    this.forgetLedgerChanges = this.deps.jar.onForgetLedgerChanged(() => {
      this.pushForgetLedger("forget");
      this.releasePrimaryIfReady();
    });
    try {
      this.client = new BrowserSessionsStreamClient({
        wsStreamClient: transport.wsStreamClient,
        scope: this.key.scope,
        callbacks: {
          onServerFrame: (frame) => {
            if (
              generation !== this.generation ||
              ownerKey !== this.openedOwnerKey
            )
              return;
            this.handleServerFrame(frame);
          },
          onConnectionStatus: (status, reason, _retryCause, continuity) => {
            if (
              generation !== this.generation ||
              ownerKey !== this.openedOwnerKey
            )
              return;
            this.handleConnectionStatus(status, reason, continuity);
          },
        },
      });
    } catch (cause) {
      log.warn("[browser-sessions] stream subscription failed", {
        hostId: this.hostId,
        error: describeLogError(cause),
      });
      // `teardown()`, not `teardownTransport()`: the electron-tab registration
      // and the ledger subscription above are already installed by the time
      // the client constructor can throw, and closing only the transport left
      // them registered until `dispose()` with nothing to drive them.
      this.teardown();
      this.failToOpen("Browser sessions stream could not open.");
    }
  }

  /**
   * Capture rides only this machine's own host link: the frames are a
   * signed-in page's pixels, and the capture stream is admitted on the
   * attested local route alone.
   */
  private nativeCaptureFor(
    transport: BrowserSessionsHostTransport,
  ): ElectronTabsNativeCapture | null {
    const port = this.deps.nativeCapture;
    if (port === null || this.openedLocally !== true) return null;
    return {
      port,
      available: () =>
        this.connectionStatus === "open" &&
        (this.client?.supportsNativeCapture() ?? false),
      openStream: (start, handlers) =>
        this.transport === transport
          ? openNativeCaptureStream(transport.wsStreamClient, start, handlers)
          : null,
    };
  }

  sendUxFrame(frame: BrowserSessionsUxClientFrame): void {
    // A preview is a screenshot of a signed-in page, and `openTab` is one IPC
    // away, so a renderer that could ask for both could photograph the user's
    // mail without anything appearing on screen. A preview of a guest THIS
    // desktop owns is therefore answered only while that guest is on screen.
    // A tab this stream owns no guest for is the picker's ordinary case (a tab
    // on the host's own side) and is passed through: the host answers for its
    // own tabs, and nothing here can see them.
    if (
      frame.kind === "captureTabPreview" &&
      this.electronTabs?.isTabViewed(frame.tabId) === false
    ) {
      log.warn("[browser-sessions] refused a preview of an off-screen tab", {
        hostId: this.hostId,
      });
      return;
    }
    this.sendClientFrame(frame);
  }

  // This frame names no sites and carries no jar data. Bind it to the
  // uninterrupted open period, even if the client survives a reconnect.
  prepareForgetLogins(userId: string): (() => boolean | null) | null {
    const client = this.client;
    if (
      !client ||
      !this.isOpenedFor(userId) ||
      this.connectionStatus !== "open"
    )
      return null;
    const period = this.openPeriod;
    return () => {
      if (
        this.openPeriod !== period ||
        this.connectionStatus !== "open" ||
        this.client !== client ||
        !this.isOpenedFor(userId) ||
        !this.ownerIsCurrent()
      )
        return null;
      client.sendClientFrame({ kind: "forgetLogins", hasBinaryPayload: false });
      // A failed socket write can synchronously put the stream into reconnect.
      return (
        this.client === client &&
        this.openPeriod === period &&
        this.connectionStatus === "open"
      );
    };
  }

  matchesRemotePartitionTarget(userId: string, hostId: string): boolean {
    return (
      !this.disposed &&
      this.openedUserId === userId &&
      this.hostId === hostId &&
      this.openedPersonalRemote &&
      this.connectionStatus === "open" &&
      this.client !== null &&
      this.client.supportsRemotePartitionCookieWriteBack() &&
      this.remoteDesktopAcceptance?.accepted === true &&
      this.ownerIsCurrent()
    );
  }

  holdsLivePrimaryTab(): boolean {
    return this.electronTabs?.hasLivePrimaryTab() ?? false;
  }

  isReleasingPrimaryTab(): boolean {
    return this.electronTabs?.isReleasingPrimaryTab() ?? false;
  }

  matchesRemotePartitionDeltaTarget(userId: string, hostId: string): boolean {
    return (
      this.matchesRemotePartitionTarget(userId, hostId) &&
      this.holdsLivePrimaryTab()
    );
  }

  notifyNativeTabClosed(capability: BrowserViewNativeTabCapability): void {
    if (this.hostId !== capability.hostId) return;
    this.electronTabs?.retireClosedPrimaryRegistration(capability);
  }

  reportGuestClosed(
    capability: BrowserViewNativeTabCapability,
    reason: ElectronTabGuestClosedReason,
  ): void {
    if (this.hostId !== capability.hostId) return;
    this.electronTabs?.reportGuestClosed(capability, reason);
  }

  isBufferingRemotePartitionAttach(): boolean {
    const run = this.remotePartitionAttach;
    return (
      run !== null &&
      run.buffering &&
      this.connectionId !== null &&
      run.connectionId === this.connectionId
    );
  }

  /**
   * The sites of the removals this connection's attach holds back from
   * `(userId, hostId)`'s partition: they reach the home once the attach's
   * snapshot has gone.
   */
  bufferedRemovalSites(userId: string, hostId: string): readonly string[] {
    const run = this.remotePartitionAttach;
    if (run === null || !this.isLiveConnectionTo(userId, hostId)) return [];
    return run.queue
      .filter(({ delta }) => delta.removedKeys.length > 0)
      .map(({ delta }) => removalSiteOf(delta.domain));
  }

  enqueueRemotePartitionAttachDelta(
    delta: BrowserRemotePartitionCookiesDelta,
    justUsed: boolean,
  ): boolean {
    const run = this.remotePartitionAttach;
    if (run === null || !this.isBufferingRemotePartitionAttach()) return false;
    run.queue.push({ delta, justUsed });
    return true;
  }

  /** See {@link BrowserSessionsHostTransport.isHostAttached}. */
  isHostAttached(): boolean {
    return this.transport?.isHostAttached() ?? false;
  }

  sendRemotePartitionCookiesDeltaIfSynced(
    delta: BrowserRemotePartitionCookiesDelta,
    justUsed: boolean,
  ): boolean {
    if (
      this.connectionId === null ||
      this.remotePartitionAttachSyncedConnectionId !== this.connectionId
    ) {
      return false;
    }
    return this.sendRemotePartitionDelta(delta, justUsed);
  }

  /** A connection to `sent`'s home now holds the removal unanswered. */
  noteUnansweredRemoval(sent: SentRemotePartitionRemoval): void {
    if (!this.isLiveConnectionTo(sent.userId, sent.hostId)) return;
    this.unansweredRemovals.set(sent.removal.removalId, sent.removal);
  }

  /**
   * A removal from this desktop's own jar reached `sent`'s home under its
   * id: a connection to that home holds its site until it hears it answered.
   */
  holdPrimaryRemoval(sent: BrowserPrimaryUnansweredRemoval): void {
    if (!this.isLiveConnectionTo(sent.userId, sent.hostId)) return;
    this.unansweredPrimaryRemovals.set(sent.removal.removalId, sent.removal);
  }

  /** See {@link BrowserSessionsRegistry.holdRemotePartitionForget}. */
  holdForget(userId: string, hostId: string, forgottenAt: number): void {
    if (!this.isLiveConnectionTo(userId, hostId)) return;
    this.heldForgetAt = Math.max(this.heldForgetAt ?? forgottenAt, forgottenAt);
  }

  private isLiveConnectionTo(userId: string, hostId: string): boolean {
    return (
      this.openedUserId === userId &&
      this.hostId === hostId &&
      this.connectionId !== null
    );
  }

  /**
   * Sends one delta from this home's partition. On `browser.sessions@2.7` a
   * delta that removes anything goes under its own id, minted here when it
   * has none yet, and is kept until the home answers it.
   */
  private sendRemotePartitionDelta(
    delta: BrowserRemotePartitionCookiesDelta,
    justUsed: boolean,
  ): boolean {
    const client = this.client;
    if (client === null) return false;
    const userId = this.openedUserId;
    if (
      userId === null ||
      delta.removedKeys.length === 0 ||
      !client.supportsRemovalAnswers()
    ) {
      return client.sendRemotePartitionCookiesDelta(delta, justUsed);
    }
    const removalId = delta.removalId ?? randomUUID();
    if (
      !client.sendRemotePartitionCookiesDelta({ ...delta, removalId }, justUsed)
    ) {
      return false;
    }
    if (delta.removalId === null) {
      void this.deps.remotePartitions
        .recordUnansweredRemoval({
          userId,
          hostId: this.hostId,
          removalId,
          delta,
        })
        .catch((error: unknown) => {
          log.warn(
            "[browser-sessions] keeping a remote partition removal failed",
            { hostId: this.hostId, error: describeLogError(error) },
          );
        });
    }
    this.onRemovalSent({
      userId,
      hostId: this.hostId,
      removal: { ...delta, cookies: [], removalId },
    });
    return true;
  }

  /**
   * What a home's write to this desktop's own jar, arriving now, is held to
   * (see `BrowserViewPrimaryJarGate`).
   */
  private primaryJarGate(): BrowserViewPrimaryJarGate {
    return {
      userId: this.openedUserId,
      unansweredRemovalSites:
        this.client?.supportsRemovalAnswers() === true
          ? [
              ...new Set(
                [...this.unansweredPrimaryRemovals.values()].map(
                  (removal) => removal.delta.domain,
                ),
              ),
            ]
          : null,
      unsentRemovalSites: this.deps.jar.readUnsentRemovalSites(),
      removalGeneration: this.deps.jar.readRemovalGeneration(),
    };
  }

  /**
   * What a create arriving now is held to in this home's partition (see
   * `BrowserViewHomePartitionGate`). `null` on any route but a personal
   * home's that takes its partition's write-back.
   */
  private homePartitionGate(): BrowserViewHomePartitionGate | null {
    const userId = this.openedUserId;
    const client = this.client;
    if (
      userId === null ||
      client === null ||
      !this.openedPersonalRemote ||
      !client.supportsRemotePartitionCookieWriteBack()
    ) {
      return null;
    }
    const partitions = this.deps.remotePartitions;
    const unsentRemovalSites = [
      ...new Set([
        ...partitions
          .unsentRemovalSites(userId, this.hostId)
          .map(removalSiteOf),
        ...this.bufferedRemovalSitesOfHome(userId, this.hostId),
      ]),
    ];
    if (!client.supportsRemovalAnswers()) {
      // A home below 2.7 answers a Remove all on the connection it came on
      // alone, so there the first answer holds for every connection.
      return {
        userId,
        forgetUnanswered:
          partitions.pendingForgetAt(userId, this.hostId) !== null,
        forgetEpoch: partitions.forgetEpoch(userId, this.hostId),
        unansweredRemovalSites: null,
        unsentRemovalSites,
        removalGeneration: partitions.removalGeneration(),
      };
    }
    return {
      userId,
      forgetUnanswered: this.heldForgetAt !== null,
      forgetEpoch: partitions.forgetEpoch(userId, this.hostId),
      unansweredRemovalSites: [
        ...new Set(
          [...this.unansweredRemovals.values()].map((removal) =>
            removalSiteOf(removal.domain),
          ),
        ),
      ],
      unsentRemovalSites,
      removalGeneration: partitions.removalGeneration(),
    };
  }

  sendForgetRemotePartitionCookiesNow(forgottenAt: number): boolean {
    if (
      this.connectionId === null ||
      this.remoteLifecycleReadyConnectionId !== this.connectionId ||
      this.client === null
    ) {
      return false;
    }
    return this.sendForget(this.client, forgottenAt);
  }

  /** Every Remove all this desktop sends a home goes out here. */
  private sendForget(
    client: BrowserSessionsStreamClient,
    forgottenAt: number,
  ): boolean {
    return client.sendForgetRemotePartitionCookies({
      forgottenAt,
      writerId: this.deps.remotePartitions.writerId(),
    });
  }

  // The local transport stays up when the directory fills in its owner.
  // A host can also prove this connection's grant while the directory is offline.
  get maySharePrimary(): boolean {
    return (
      this.deps.directory.peek(this.hostId)?.owner?.kind === "user" ||
      (this.jarGranted && this.sentForgetLedgerRevision !== null)
    );
  }

  get mayShareRemovals(): boolean {
    return (
      this.openedLocally === true || this.jarGranted || this.maySharePrimary
    );
  }

  private releasePrimaryIfReady(): void {
    if (!this.mayShareRemovals) return;
    if (this.sentForgetLedgerRevision === null) this.pushForgetLedger("attach");
    if (this.openedUserId !== null && this.sentForgetLedgerRevision !== null)
      this.onPrimaryReady(this, this.openedUserId);
    const pending = this.pendingKeyRequest;
    if (pending && this.maySharePrimary && this.jarRouteOpen) {
      this.pendingKeyRequest = null;
      if (pending.kind === "storeKeyWrapRequest")
        this.answerStoreKeyWrap(pending.requestId, pending.rawKey);
      else this.answerStoreKeyUnwrap(pending.requestId, pending.wrappedKey);
    }
  }

  get primaryProfileReady(): boolean {
    return this.jarRouteOpen && this.localLifecycleReadySent;
  }

  /**
   * Whether the route may carry primary-jar frames: this machine's own host,
   * or a personal remote. Somebody else keeps a sandbox's memory while it
   * sleeps, and only a host that accepts this desktop protects the logins
   * there, so a sandbox's waits for that answer on this connection.
   */
  private get openedJarAuthorized(): boolean {
    return (
      this.openedLocalJar ||
      (this.openedPersonalRemote &&
        (!this.openedSandbox ||
          this.remoteDesktopAcceptance?.accepted === true))
    );
  }

  /** Whether a sandbox still owes its answer to this desktop. */
  private get awaitsSandboxAnswer(): boolean {
    return (
      this.openedSandbox &&
      this.remoteDesktopAcceptance === null &&
      (this.client?.supportsRemoteDesktopPlacement() ?? false)
    );
  }

  /** An open or held route of this machine's jar plane, whatever its jar state. */
  private get jarRouteOpen(): boolean {
    return (
      this.openedJarAuthorized &&
      this.ownerIsCurrent() &&
      (this.connectionStatus === "open" || this.streamHeld)
    );
  }

  /**
   * Whether this route's home hears this person's forget ledger, and is
   * heard acking it: the jar plane's, and every other personal home, a
   * sandbox no team owns included. A forget can only remove, so a home the
   * jar is not authorized for still hears it.
   */
  private get hearsForgetLedger(): boolean {
    return this.openedJarAuthorized || this.openedPersonalRemote;
  }

  /** An open or held route whose home {@link hearsForgetLedger}. */
  private get forgetLedgerRouteOpen(): boolean {
    return (
      this.hearsForgetLedger &&
      this.ownerIsCurrent() &&
      (this.connectionStatus === "open" || this.streamHeld)
    );
  }

  /**
   * Whether this connection carries `userId`'s jar to a home that answers
   * its removals.
   */
  carriesAnsweredRemovalsOf(userId: string): boolean {
    return (
      this.primaryProfileReady &&
      this.openedUserId === userId &&
      this.client?.supportsRemovalAnswers() === true
    );
  }

  /**
   * Sends one delta of this desktop's own jar. Answers the removal it named
   * to this connection's home, or `null`: a delta with no `removalId`, and
   * one to a home below `browser.sessions@2.7`, which gets it unnamed and
   * answers none.
   *
   * A home below 2.7 evicts a whole site from its live pages on a named
   * removal, so it is not sent `sessionCookieRemovals`: it learns that a
   * session cookie has gone by its absence, as every home did before 2.7.
   */
  sendPrimaryProfileDelta({
    delta,
    sessionCookieRemovals,
    removalId,
    justUsed,
  }: PrimaryChange): BrowserPrimaryUnansweredRemoval | null {
    if (!this.primaryProfileReady) return null;
    const answered = this.client?.supportsRemovalAnswers() === true;
    const removedKeys = answered
      ? delta.removedKeys
      : delta.removedKeys.filter(
          (key) =>
            !sessionCookieRemovals.some((removal) =>
              sameRemovalClaim(removal, key),
            ),
        );
    const onlyRemovals = !this.maySharePrimary && delta.cookies.length > 0;
    // Older peers read an empty picture as absence of every cookie at
    // this site. They cannot represent the removal half on its own.
    if (
      this.mayShareRemovals &&
      (!onlyRemovals || (answered && removalId !== null))
    ) {
      this.sendClientFrame({
        kind: "primaryProfileDelta",
        hasBinaryPayload: false,
        ...delta,
        cookies: onlyRemovals ? [] : delta.cookies,
        removedKeys,
        // A delta names its removals' id exactly when it names a removal.
        removalId: removedKeys.length > 0 ? removalId : null,
        removalsOnly: onlyRemovals,
        justUsed,
      });
    }
    const userId = this.openedUserId;
    if (removalId === null || userId === null || !answered) return null;
    return {
      userId,
      hostId: this.hostId,
      removal: { removalId, delta: { ...delta, cookies: [] } },
    };
  }

  /**
   * Sends again, once per connection and as soon as it carries this jar's
   * deltas, each removal from this desktop's own jar it holds: oldest first,
   * under its own id and time, marked as carrying its removals alone. The
   * home answers each on this connection too.
   */
  resendUnansweredPrimaryRemovals(waiting: readonly PrimaryChange[]): void {
    const connectionId = this.connectionId;
    if (
      !this.primaryProfileReady ||
      this.client?.supportsRemovalAnswers() !== true ||
      connectionId === null ||
      this.primaryRemovalsResentConnectionId === connectionId
    ) {
      return;
    }
    this.primaryRemovalsResentConnectionId = connectionId;
    for (const {
      removalId,
      delta,
    } of this.unansweredPrimaryRemovals.values()) {
      if (
        this.maySharePrimary &&
        waiting.some((change) => change.removalId === removalId)
      )
        continue;
      this.sendClientFrame({
        kind: "primaryProfileDelta",
        hasBinaryPayload: false,
        ...delta,
        removalId,
        removalsOnly: true,
        justUsed: false,
      });
    }
  }

  /** Re-drives the attach burst once this machine has a host id to declare. */
  retryLifecycleReady(): void {
    this.sendLifecycleReadyIfReady();
  }

  notifySystemResumed(): void {
    this.transport?.wsStreamClient.reconnectAll("system-resume", {
      probeFirst: true,
      wakeProbe: null,
    });
  }

  /**
   * A fresh bearer reached this process.
   *
   * Two things happen, and the second is the one that matters: the live socket
   * is told to push a `credentialUpdate` so the host's request context stops
   * being stale, and a stream that already died on the OLD bearer is started
   * again. Without the restart nothing but a user-clicked Retry would ever
   * reopen the jar plane, because main holds no revalidator to recover the
   * `UNAUTHORIZED` with.
   */
  notifyBearerRotated(): void {
    if (this.disposed) return;
    const userId = this.deps.userId();
    if (userId !== this.openedUserId) {
      // A DIFFERENT account, sign-out included. The jar plane speaks for one
      // account throughout - the store-key wrap, the relay grant and the
      // forget ledger are all priced against `openedUserId` - so pushing the
      // new credential down the open socket would attest B's identity on a
      // connection the host still bills to A. Torn down and, when there is
      // someone to open it for, started again for the new one. A's guests
      // go first, accepted ones included: a teardown alone keeps those alive
      // on A's jar, to be restored under B.
      this.electronTabs?.closeEveryGuest();
      this.teardown();
      this.openedUserId = null;
      this.terminal = false;
      if (userId === null) return;
      log.info("[browser-sessions] restarting a stream for a new account", {
        hostId: this.hostId,
      });
      this.start();
      return;
    }
    // The registry cache was reset before this callback. Remote streams
    // must resolve their owner again instead of retaining an unverifiable
    // snapshot; local rows remain available and keep their warm socket.
    if (this.deps.directory.peek(this.hostId) === null) {
      this.restart();
      return;
    }
    this.transport?.wsStreamClient.notifyBearerRotated();
    // A stream that never attached is retried on the same edge: signed out at
    // open, no directory row yet, a transport that refused. An identity change
    // is the moment all three become worth another try.
    if (!this.terminal && this.transport !== null) return;
    log.info("[browser-sessions] restarting a stream on a rotated bearer", {
      hostId: this.hostId,
    });
    this.restart();
  }

  private restart(): void {
    this.teardown();
    this.terminal = false;
    this.start();
  }

  /**
   * The last capture before this stream's window closes or the app quits.
   *
   * Behind any whole-jar barrier, like a host's own ask, but only for as
   * long as the shutdown budget allows: a login import in another window
   * may hold the jar for minutes (a keystore prompt), and a final capture
   * taken under it would ship a jar with some sites imported and some not
   * - which the close then makes permanent by tearing the stream down before
   * the import's own push. A barrier still held past the budget skips the
   * capture instead: the import pushes what it committed to every stream
   * still live, and the jar and ledger are on disk for the next attach. The
   * budget is one deadline over the barrier wait, the read and the ack
   * ({@link FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS}), so a close during an
   * import costs at most that, not that plus a whole ack wait.
   *
   * Not through {@link capturePrimaryProfileNow}'s lane, deliberately: the
   * import's own push takes that lane from INSIDE its barrier, and a final
   * capture queued ahead of it there, waiting on the barrier, would have the
   * push wait on the capture that waits on the push.
   */
  async captureFinalPrimaryProfile(): Promise<void> {
    await this.capturePrimaryProfileOnce(
      { behindBarrierFor: FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS },
      [],
    );
  }

  /**
   * One capture on this stream, answering what became of it: `acked` by the
   * host, `unacked` (sent, but no ack within
   * {@link FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS}, or the connection went
   * before one), `sent-no-jar` (a frame left, but the jar read failed or the
   * jar was unavailable, so it carried none), or `not-sent` (the connection
   * is not open, or the host holds no standing capture request). The
   * registry's once-per-host rule needs the last told apart from the rest: a
   * frame that left is the host's one capture even if the ack never came or
   * the frame was empty-handed.
   *
   * Captures on one stream run ONE AT A TIME, and a caller that arrives while
   * one is in flight gets the NEXT one, never the current one: the one in
   * flight may have read the jar before this caller's write landed (two
   * Settings windows importing in succession), so answering it with that
   * capture would count a host as notified of a login it was never sent.
   * Every caller that arrives during the same in-flight capture shares the
   * one trailing capture, so a burst costs two frames, not one per caller.
   * The frames all quote the standing id, and their acks are told apart by
   * send order alone - see {@link captureAckSlots} for why a timed-out
   * frame's ack cannot be taken for the next frame's.
   */
  capturePrimaryProfileNow(
    importedSites: readonly string[],
  ): Promise<BrowserPrimaryProfileCaptureOutcome> {
    if (this.captureInFlight === null) return this.startCapture(importedSites);
    if (this.trailingCapture === null) {
      const sites = new Set<string>();
      this.trailingCapture = {
        importedSites: sites,
        outcome: this.captureInFlight.then(() => {
          this.trailingCapture = null;
          // Through the public path, not `startCapture`: a caller that arrived
          // in the microtask between the in-flight capture settling and this
          // continuation may already have started the next one, and this
          // trailing capture then queues behind it rather than beside it.
          return this.capturePrimaryProfileNow([...sites]);
        }),
      };
    }
    for (const site of importedSites) {
      this.trailingCapture.importedSites.add(site);
    }
    return this.trailingCapture.outcome;
  }

  private startCapture(
    importedSites: readonly string[],
  ): Promise<BrowserPrimaryProfileCaptureOutcome> {
    const capture = this.capturePrimaryProfileOnce(
      "now",
      importedSites,
    ).finally(() => {
      this.captureInFlight = null;
    });
    this.captureInFlight = capture;
    return capture;
  }

  private async capturePrimaryProfileOnce(
    ordering: CaptureOrdering,
    importedSites: readonly string[],
  ): Promise<BrowserPrimaryProfileCaptureOutcome> {
    // A bounded barrier wait is the shutdown budget, and it is ONE deadline
    // for the whole capture: the barrier wait, the jar read AND the ack.
    // Window close and quit await this method directly, so a barrier that
    // releases at the end of the wait must not buy the read a fresh run or
    // the ack a fresh budget on top. The read cannot be cancelled - it holds
    // the serializer's lease until it settles - so past the deadline it is
    // raced: this method answers `not-sent`, and `stillWanted` below, read
    // once the jar HAS been read, refuses to send a frame the deadline
    // already gave up on.
    const deadline =
      ordering === "now" || ordering.behindBarrierFor === null
        ? null
        : Date.now() + ordering.behindBarrierFor;
    const remainingMs = (): number =>
      deadline === null
        ? FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS
        : Math.max(0, deadline - Date.now());
    const expired = (): boolean => deadline !== null && Date.now() >= deadline;
    if (!this.primaryProfileReady) return "not-sent";
    const requestId = this.standingCaptureRequestId;
    // No standing id means this host either never authorized the jar plane for
    // this connection or never unsealed the store, so a capture would be
    // refused and dropped there. Sending nothing is the same outcome without
    // the jar read.
    if (requestId === null) return "not-sent";
    // The jar read is asynchronous, and the stream can close - or the host
    // can re-issue its standing id - while it runs. A frame that could not
    // be accepted, or that would quote an id the host no longer holds,
    // leaves the registry free to try a sibling. A frame accepted by the
    // held FIFO owns its ACK slot and must not fall back to another stream.
    const answer = this.answerCaptureRequest(
      requestId,
      () => this.standingCaptureRequestId === requestId && !expired(),
      ordering,
      importedSites,
    );
    const sent =
      deadline === null
        ? await answer
        : await settledWithin(answer, remainingMs(), "not-sent");
    if (sent === "not-sent") return "not-sent";
    // The ACK waiter and timeout start once the FIFO accepts the frame,
    // after the jar read. No ACK can be missed: acceptance was synchronous,
    // and this continuation runs before any socket delivery. Awaited for a
    // frame that carried no jar too - the host acks every captured frame it
    // receives, in order, and this frame's slot must absorb its own ack
    // rather than leave it for the next capture's - but that ack counts for
    // nothing: whatever the host took, it was not the jar.
    const acked = await this.awaitCaptureAck(requestId, remainingMs());
    if (sent === "sent-no-jar") return "sent-no-jar";
    return acked ? "acked" : "unacked";
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardown();
  }

  /** Everything `dispose` releases, minus the one-way `disposed` latch. */
  private notifyPreparationsUnavailable(): void {
    this.preparationUnavailable = true;
    this.preparationUnavailableByAttestation = false;
    const callbacks = [...this.preparationHolds];
    this.preparationHolds.clear();
    for (const callback of callbacks) callback();
    this.releaseIfUnused();
  }

  private teardown(): void {
    this.tearingDown = true;
    this.notifyPreparationsUnavailable();
    this.generation += 1;
    this.openedOwnerKey = null;
    this.openedTransportKey = null;
    this.openedLocally = null;
    this.openedLocalJar = false;
    this.openedSandbox = false;
    this.openedOwnedByUser = false;
    this.openedPersonalRemote = false;
    this.retireConnection();
    this.resolveCaptureAckWaiters();
    this.forgetLedgerChanges?.dispose();
    this.forgetLedgerChanges = null;
    this.electronTabs?.dispose();
    this.electronTabs = null;
    this.client?.close();
    this.client = null;
    this.connectionStatus = "connecting";
    this.snapshotReady = false;
    this.teardownTransport();
    this.tearingDown = false;
    this.releaseIfUnused();
  }

  private teardownTransport(): void {
    this.transport?.close();
    this.transport = null;
  }

  private sendClientFrame(frame: BrowserSessionsClientFrame): void {
    if (this.disposed || !this.ownerIsCurrent()) return;
    this.client?.sendClientFrame(frame);
  }

  /** Live open or held stream, current owner registry row, and a client to speak on. */
  private canDeliverIdentityAnswer(): boolean {
    return (
      !this.disposed &&
      this.ownerIsCurrent() &&
      this.client !== null &&
      this.connectionStatus !== "closed" &&
      (this.connectionStatus === "open" || this.streamHeld)
    );
  }

  /**
   * Whether the live or held authorized subscription accepted this capture.
   * A held frame queues in the same FIFO as its ledger digest and deltas.
   * Acceptance prevents sibling fallback; only its eventual ACK counts a host.
   */
  private sendPrimaryProfileFrame(frame: BrowserSessionsClientFrame): boolean {
    if (this.disposed || !this.primaryProfileReady) return false;
    if (this.client === null) return false;
    this.client.sendClientFrame(frame);
    return true;
  }

  private emit(event: BrowserSessionsStreamEventEnvelope["event"]): void {
    if (this.disposed) return;
    this.deps.emit(this.windowId, { key: this.key, event });
  }

  private isRemoteDesktopPlacementPending(
    lifecycle: BrowserSessionsLifecycle,
  ): boolean {
    if (this.openedLocally === true) return false;
    if (lifecycle === "failed" || lifecycle === "closed") return false;
    if (this.connectionStatus === "reconnecting" && !this.streamHeld) {
      return false;
    }
    if (this.connectionStatus === "connecting") {
      if (this.openedUserId === null) return false;
      if (
        this.openedLocally === null &&
        this.hostId === this.deps.localHostId()
      ) {
        return false;
      }
      return this.remoteDesktopAcceptance === null;
    }
    return (
      this.openedLocally === false &&
      (this.client?.supportsRemoteDesktopPlacement() ?? false) &&
      this.remoteDesktopAcceptance === null
    );
  }

  private emitStatus(
    lifecycle: BrowserSessionsLifecycle,
    errorMessage: string | null,
    continuity: StreamContinuity,
  ): void {
    this.emit({
      kind: "status",
      lifecycle,
      errorMessage,
      continuity,
      remoteDesktopPlacementPending:
        this.isRemoteDesktopPlacementPending(lifecycle),
      supportsReopenTabHere: this.client?.supportsReopenTabHere() ?? false,
      supportsNativeBrowserShape:
        this.client?.supportsNativeBrowserShape() ?? false,
      supportsSharedAgentInput:
        this.client?.supportsSharedAgentInput() ?? false,
    });
  }

  private handleConnectionStatus(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    continuity: StreamContinuity,
  ): void {
    if (this.disposed) return;
    if (status === "open") this.openPeriod++;
    this.connectionStatus = status;
    this.streamHeld = status === "reconnecting" && continuity === "held";
    if (status === "closed") this.notifyPreparationsUnavailable();
    if (this.disposed) return;
    if (reason?.kind === "fatalError") {
      this.terminal = true;
      // The row this socket was built from is now suspect - a rotated Noise
      // key and a deregistered host both look like this - and it is frozen
      // into the transport, so the restart has to re-read it.
      this.deps.directory.invalidate(this.hostId);
    }
    if (status === "open" && continuity !== "continued") {
      this.retireRemotePartitionAttach();
      this.preparationUnavailable = false;
      this.preparationUnavailableByAttestation = false;
      this.remoteDesktopAcceptance = null;
      this.connectionId = randomUUID();
      // A new incarnation has been told nothing yet, so it can ack nothing
      // yet either.
      this.sentForgetLedgerRevision = null;
      this.jarGranted = false;
      this.pendingKeyRequest = null;
      this.standingCaptureRequestId = null;
      this.lastAckOrder = 0;
      this.legacyForgetsSent = false;
      this.holdUnansweredOnOpen();
      this.electronTabs?.connect();
      this.sendLifecycleReadyIfReady();
      // The readiness path handles the jar routes, including a fresh
      // connection after a held drop. A refused sandbox still gets erases.
      if (this.openedLocally === false && !this.openedJarAuthorized) {
        this.pushForgetLedger("attach");
      }
    } else if (status === "open") {
      this.sendLifecycleReadyIfReady();
      // An attach sync that a held reconnect cut short starts again on the
      // same connection; one that completed or is still running does not.
      this.startRemotePartitionAttachSyncIfDue();
      const userId = this.openedUserId;
      const ledger =
        userId === null
          ? null
          : this.deps.jar.readForgetLedger(userId, this.hostId);
      if (
        ledger !== null &&
        ledger.revision > (this.sentForgetLedgerRevision ?? -1)
      ) {
        this.pushForgetLedger("forget");
      }
    } else if (continuity !== "held") {
      this.retireConnection();
      this.resolveCaptureAckWaiters();
      this.electronTabs?.disconnect();
      this.snapshotReady = false;
    }
    this.emitStatus(
      browserSessionsLifecycle(status, reason),
      browserSessionsError(status, reason),
      continuity,
    );
  }

  /**
   * Retires the live incarnation. The id is dropped BEFORE the release, so
   * main is never told a live connection is gone; the sent revision goes with
   * it, because holding it past the close would price the next connection's
   * ack off a digest it never received.
   */
  private retireConnection(): void {
    const closed = this.connectionId;
    this.streamHeld = false;
    this.connectionId = null;
    this.localLifecycleReadySent = false;
    this.remoteLifecycleReadyConnectionId = null;
    this.remoteLifecycleReadyInFlightConnectionId = null;
    this.nativeGuestReleaseSentConnectionId = null;
    this.remoteDesktopAcceptance = null;
    this.sentForgetLedgerRevision = null;
    this.jarGranted = false;
    this.pendingKeyRequest = null;
    this.standingCaptureRequestId = null;
    this.legacyForgetsSent = false;
    this.lastAckOrder = 0;
    this.unansweredRemovals.clear();
    this.heldForgetAt = null;
    this.retireRemotePartitionAttach();
    if (closed !== null) this.deps.jar.releaseForgetLedgerConnection(closed);
  }

  /**
   * A new connection has heard nothing answered: every kept removal, any
   * Remove all no connection has heard answered, and every removal from this
   * desktop's own jar its home has not answered is unanswered on it.
   */
  private holdUnansweredOnOpen(): void {
    this.unansweredRemovals.clear();
    this.heldForgetAt = null;
    this.unansweredPrimaryRemovals.clear();
    const userId = this.openedUserId;
    if (userId === null) return;
    for (const removal of this.deps.jar.unansweredPrimaryRemovals(
      userId,
      this.hostId,
    )) {
      this.unansweredPrimaryRemovals.set(removal.removalId, removal);
    }
    if (!this.openedPersonalRemote) return;
    const partitions = this.deps.remotePartitions;
    for (const removal of partitions.unansweredRemovals(userId, this.hostId)) {
      this.unansweredRemovals.set(removal.removalId, removal);
    }
    this.heldForgetAt = partitions.pendingForgetAt(userId, this.hostId);
  }

  private handleServerFrame(frame: BrowserSessionsServerFrame): void {
    if (this.disposed || !this.ownerIsCurrent()) return;
    // Membership in the protocol's exclusion set decides which half of the
    // stream a frame is on, so this dispatch and the UX projection below it
    // cannot drift from the type that separates them.
    if (!isBrowserSessionsJarServerFrame(frame)) {
      this.projectUxFrame(frame);
      return;
    }
    switch (frame.kind) {
      case "createElectronTab":
      case "electronTabSeedResult":
      case "electronTabAccepted":
      case "releaseElectronTab":
      case "checkNativePicture":
      case "cdpRequest":
      case "electronViewportRequest":
      case "startNativeCapture":
      case "stopNativeCapture":
      case "electronDialogOwner":
      case "answerElectronDialog":
      case "resetNativeInput":
      case "releaseStaleElectronGuest":
        this.electronTabs?.handleFrame(frame);
        return;
      case "capturePrimaryProfile":
        if (!this.openedJarAuthorized || this.connectionId === null) return;
        this.jarGranted = true;
        this.releasePrimaryIfReady();
        if (frame.standing) {
          this.standingCaptureRequestId = frame.requestId;
          return;
        }
        // A one-off request the host is waiting on: answered whatever the
        // standing id does meanwhile - and behind any whole-jar barrier, so
        // the host is never handed a jar mid-import.
        void this.answerCaptureRequest(
          frame.requestId,
          () => true,
          { behindBarrierFor: null },
          [],
        );
        return;
      case "primaryProfileCaptureAck":
        if (!this.openedJarAuthorized) return;
        this.resolveCaptureAckWaiter(frame.requestId);
        return;
      case "primaryProfileObserved":
        if (!this.openedJarAuthorized) return;
        this.applyObservedProfile(frame.domain, frame.cookies);
        return;
      case "storeKeyWrapRequest":
      case "storeKeyUnwrapRequest":
        if (!this.openedJarAuthorized || this.connectionId === null) return;
        // The host grants this subscriber before asking for its key. A
        // successful answer can start replay, so release the ledger first.
        this.jarGranted = true;
        this.pendingKeyRequest = frame;
        this.releasePrimaryIfReady();
        return;
      case "desktopIdentityChallenge":
        if (!this.openedJarAuthorized) return;
        if (this.client?.supportsHybridIdentity() === true) return;
        this.answerIdentityChallenge(frame.requestId, frame.nonce);
        return;
      case "desktopIdentityHybridChallenge":
        if (!this.openedJarAuthorized) return;
        if (this.client?.supportsHybridIdentity() !== true) return;
        this.answerHybridIdentityChallenge(frame.requestId, frame.nonce);
        return;
      case "primaryProfileForgetLedgerAck":
        if (!this.hearsForgetLedger) return;
        this.handleForgetLedgerAck(frame.revision);
        return;
      case "remotePartitionForgetApplied":
        this.handleRemotePartitionForgetApplied(frame.forgottenAt);
        return;
      case "remotePartitionRemovalApplied":
        this.handleRemotePartitionRemovalApplied(frame.removalId);
        return;
      case "primaryProfileRemovalApplied": {
        // The home's store holds it, and the home says so on every connection
        // it holds: this one no longer holds its site, and no connection that
        // opens from now on does. An id this connection does not hold is
        // ignored.
        const userId = this.openedUserId;
        if (
          userId !== null &&
          this.unansweredPrimaryRemovals.delete(frame.removalId)
        ) {
          void this.deps.jar
            .retireUnansweredPrimaryRemoval(
              userId,
              this.hostId,
              frame.removalId,
            )
            .catch((error: unknown) => {
              log.warn("[browser-sessions] retiring a primary removal failed", {
                hostId: this.hostId,
                error: describeLogError(error),
              });
            });
        }
        return;
      }
      default:
        // A jar kind with no case here would be dropped without a trace.
        frame satisfies never;
    }
  }

  /**
   * The one seam a frame crosses to a renderer, and the only place the
   * compile-time invariant has to hold: the parameter is the UX projection, so
   * a jar frame that is not consumed above fails to type here rather than
   * arriving in a renderer heap.
   */
  private projectUxFrame(frame: BrowserSessionsUxServerFrame): void {
    if (frame.kind === "snapshot") {
      this.snapshotReady = true;
      this.nativeDemandSupported =
        this.client?.supportsDemandPlacement() ?? false;
      queueMicrotask(() => this.releaseIfUnused());
      this.emit({ kind: "frame", frame });
      this.sendLifecycleReadyIfReady();
      return;
    }
    if (frame.kind === "remoteDesktopLifecycleAcceptance") {
      if (
        this.openedLocally !== false ||
        frame.desktopWindowId !== this.windowId
      ) {
        return;
      }
      const wasPending = this.isRemoteDesktopPlacementPending(
        browserSessionsLifecycle(this.connectionStatus, null),
      );
      const awaited = this.awaitsSandboxAnswer;
      this.remoteDesktopAcceptance = frame;
      if (!frame.accepted) {
        this.jarGranted = false;
        this.pendingKeyRequest = null;
        if (!this.maySharePrimary) {
          // The next grant must lead with everything removed while this
          // route could not hear the ledger, even at revision zero.
          this.sentForgetLedgerRevision = null;
          this.standingCaptureRequestId = null;
          this.lastAckOrder = 0;
          this.legacyForgetsSent = false;
        }
        this.retireRemotePartitionAttach();
      }
      // Without a readiness burst to come, the digest it held goes out now.
      if (awaited && (!frame.accepted || this.localLifecycleReadySent)) {
        this.pushForgetLedger("attach");
      }
      this.emit({ kind: "frame", frame });
      if (wasPending && this.connectionStatus === "open") {
        this.emitStatus(
          browserSessionsLifecycle(this.connectionStatus, null),
          null,
          "continued",
        );
      }
      this.startRemotePartitionAttachSyncIfDue();
      if (this.openedSandbox) this.sendLifecycleReadyIfReady();
      return;
    }
    this.emit({ kind: "frame", frame });
  }

  /**
   * Starts this connection's attach sync once the home has accepted this
   * window: at most one per connection, unless a held reconnect cut it short
   * (see {@link runRemotePartitionAttachSync}).
   */
  private startRemotePartitionAttachSyncIfDue(): void {
    const connectionId = this.connectionId;
    if (
      this.disposed ||
      this.remoteDesktopAcceptance?.accepted !== true ||
      connectionId === null ||
      this.connectionStatus !== "open" ||
      !this.openedPersonalRemote ||
      !(this.client?.supportsRemotePartitionCookieWriteBack() ?? false) ||
      !this.ownerIsCurrent() ||
      this.remotePartitionAttachSyncStartedConnectionId === connectionId
    ) {
      return;
    }
    this.remotePartitionAttachSyncStartedConnectionId = connectionId;
    this.remotePartitionAttachSyncRun =
      this.runRemotePartitionAttachSync(connectionId);
  }

  private sendLifecycleReadyIfReady(): void {
    if (this.connectionStatus !== "open" || this.openedLocally === null) {
      return;
    }
    const connectionId = this.connectionId;
    if (connectionId === null) return;
    if (
      this.openedLocally === false &&
      (this.client?.supportsRemoteDesktopPlacement() ?? false) &&
      this.remoteLifecycleReadyConnectionId !== connectionId
    ) {
      const cached = this.readCachedDeviceLabel();
      if (cached === null || typeof cached === "string") {
        this.emitRemoteDesktopLifecycleReady(connectionId, cached);
      } else if (
        this.remoteLifecycleReadyInFlightConnectionId !== connectionId
      ) {
        this.remoteLifecycleReadyInFlightConnectionId = connectionId;
        void this.sendRemoteDesktopLifecycleReady(connectionId, cached);
      }
    }
    if (!this.snapshotReady) return;
    const localHostId = this.deps.localHostId();
    if (
      this.openedJarAuthorized &&
      (localHostId !== null ||
        (this.openedLocally === false && this.openedOwnedByUser)) &&
      !this.localLifecycleReadySent
    ) {
      const supportsDemandPlacement =
        this.client?.supportsDemandPlacement() ?? false;
      if (this.demandOnly && !supportsDemandPlacement) {
        if (!this.rendererHeld) {
          this.failToOpen(
            "Update this host to prepare a native browser automatically.",
          );
          return;
        }
        // A renderer that adopted this stream can still use an older host's
        // ordinary browser route, even though automatic preparation cannot.
        this.notifyPreparationsUnavailable();
        if (this.disposed) return;
      }
      this.localLifecycleReadySent = true;
      // ONE synchronous burst, and the order in it is the attach ordering
      // guarantee. `electronTabLifecycleReady` is what makes the host CHALLENGE
      // this stream for a desktop identity; the ledger digest rides immediately
      // behind it on the same ordered stream, and the store-key
      // handshake begins a full attestation round trip after that - so the
      // digest is always RECEIVED before the handshake completes, and therefore
      // before the attach replay it must precede.
      this.sendClientFrame({
        kind:
          this.demandOnly && supportsDemandPlacement
            ? "electronTabLifecycleReadyOnDemand"
            : "electronTabLifecycleReady",
        hasBinaryPayload: false,
        coLocatedHostId: localHostId,
        desktopWindowId: this.windowId,
      });
      this.pushForgetLedger("attach");
      if (
        this.deps.nativeCapture !== null &&
        this.openedLocally === true &&
        (this.client?.supportsNativeCapture() ?? false)
      ) {
        this.sendClientFrame({
          kind: "nativeCaptureRouteCapability",
          hasBinaryPayload: false,
          nativeCapture: {
            formats: ["jpeg"],
            maxFrameBytes: NATIVE_CAPTURE_MAX_FRAME_BYTES,
          },
        });
      }
      this.sendNativeGuestReleaseCapabilityOnce(connectionId);
    }
    // Ahead of any delta or sign-in this connection carries: a connection
    // held through a drop that comes back as a new one sends no burst.
    if (this.localLifecycleReadySent) this.releasePrimaryIfReady();
  }

  private emitRemoteDesktopLifecycleReady(
    connectionId: string,
    deviceLabel: string | null,
  ): void {
    if (
      this.disposed ||
      this.connectionId !== connectionId ||
      this.connectionStatus !== "open" ||
      this.openedLocally !== false ||
      !(this.client?.supportsRemoteDesktopPlacement() ?? false) ||
      this.remoteLifecycleReadyConnectionId === connectionId ||
      !this.ownerIsCurrent()
    ) {
      return;
    }
    this.remoteLifecycleReadyConnectionId = connectionId;
    this.sendClientFrame({
      kind: "remoteDesktopLifecycleReady",
      hasBinaryPayload: false,
      desktopWindowId: this.windowId,
      deviceLabel,
    });
    this.sendNativeGuestReleaseCapabilityOnce(connectionId);
  }

  private retireRemotePartitionAttach(): void {
    const run = this.remotePartitionAttach;
    this.remotePartitionAttach = null;
    if (run !== null) {
      run.buffering = false;
      const userId = this.openedUserId;
      const queued = run.queue.splice(0).map(({ delta }) => delta);
      if (userId !== null && queued.length > 0) {
        this.persistDeltasAsPending(userId, queued);
      }
    }
    this.remotePartitionAttachSyncStartedConnectionId = null;
    this.remotePartitionAttachSyncedConnectionId = null;
  }

  private persistDeltasAsPending(
    userId: string,
    deltas: readonly BrowserRemotePartitionCookiesDelta[],
  ): void {
    for (const delta of deltas) {
      void this.deps.remotePartitions
        .recordPendingRemovals({ userId, hostId: this.hostId, delta })
        .catch((error: unknown) => {
          log.warn(
            "[browser-sessions] persisting pending remote partition delta failed",
            {
              hostId: this.hostId,
              error: describeLogError(error),
            },
          );
        });
    }
  }

  /**
   * The home released one of this route's `primary` tabs, usually to reopen
   * its page elsewhere ("Continue on phone"). What this home's partition still
   * owes is sent now, behind any attach sync in progress and while the tab
   * still counts as held, so it is admitted and routed here as the tab's own
   * write-back. Never rejects: the release's answer follows either way.
   */
  private async flushRemotePartitionForRelease(): Promise<void> {
    const userId = this.openedUserId;
    if (userId === null || !this.openedPersonalRemote) return;
    try {
      await this.settledRemotePartitionAttach();
      await this.deps.remotePartitions.flushPartition(userId, this.hostId);
      // A delta the flush queued behind an attach sync still reading its
      // snapshot goes out when that sync ends, so the answer waits for it.
      await this.settledRemotePartitionAttach();
    } catch (error) {
      log.warn(
        "[browser-sessions] flushing a remote partition after a release failed",
        {
          hostId: this.hostId,
          error: describeLogError(error),
        },
      );
    }
  }

  /** Resolves once no attach sync runs here, whichever one started last. */
  private async settledRemotePartitionAttach(): Promise<void> {
    for (;;) {
      const running = this.remotePartitionAttachSyncRun;
      await running;
      if (this.remotePartitionAttachSyncRun === running) return;
    }
  }

  /**
   * A remote route's answer to a settled `releaseElectronTab`: everything the
   * release owed has gone out on this connection ahead of it. Sent for every
   * release, flushed or not, so a home waiting on it never waits out its bound
   * for a tab this desktop had nothing to send for.
   */
  private answerReleaseFlushed(
    frame: Extract<
      BrowserSessionsServerFrame,
      { readonly kind: "releaseElectronTab" }
    >,
  ): void {
    if (this.disposed || this.openedLocally !== false) return;
    this.client?.sendRemotePartitionReleaseFlushed({
      sessionId: frame.sessionId,
      tabId: frame.tabId,
      registrationId: frame.registrationId,
    });
  }

  /**
   * The home's slice holds a forget at least as new as `forgottenAt`: this
   * connection releases a Remove all it holds that is no newer, and a pending
   * one it covers is retired. Only from a personal remote home opened for the account that
   * sent it: that is the only stream a forget goes out on.
   */
  private handleRemotePartitionForgetApplied(forgottenAt: number): void {
    if (this.heldForgetAt !== null && this.heldForgetAt <= forgottenAt) {
      this.heldForgetAt = null;
    }
    const userId = this.openedUserId;
    if (userId === null || !this.openedPersonalRemote) return;
    void this.deps.remotePartitions
      .acknowledgeForget(userId, this.hostId, forgottenAt)
      .catch((error: unknown) => {
        log.warn(
          "[browser-sessions] retiring a remote partition forget failed",
          {
            hostId: this.hostId,
            error: describeLogError(error),
          },
        );
      });
  }

  /**
   * The home's slice holds a removal this desktop named, and the home says
   * so on every connection it holds: this one no longer holds its site, and
   * it is no longer sent. An id this connection does not hold is ignored.
   */
  private handleRemotePartitionRemovalApplied(removalId: string): void {
    const userId = this.openedUserId;
    if (userId === null || !this.unansweredRemovals.delete(removalId)) {
      return;
    }
    this.retireRemoval(userId, removalId);
  }

  private retireRemoval(userId: string, removalId: string): void {
    void this.deps.remotePartitions
      .retireRemoval(userId, this.hostId, removalId)
      .catch((error: unknown) => {
        log.warn(
          "[browser-sessions] retiring a remote partition removal failed",
          { hostId: this.hostId, error: describeLogError(error) },
        );
      });
  }

  /**
   * Sends again what this connection has not heard answered: the Remove all
   * first, then each removal oldest first under its own id. Answers whether
   * all of it went, and the Remove all it sent.
   */
  private resendUnanswered(
    userId: string,
  ): { readonly sentForgetAt: number | null } | null {
    const client = this.client;
    if (client === null) return null;
    const forgottenAt = this.heldForgetAt;
    if (forgottenAt !== null && !this.sendForget(client, forgottenAt)) {
      return null;
    }
    const answered = client.supportsRemovalAnswers();
    for (const delta of this.unansweredRemovals.values()) {
      if (!client.sendRemotePartitionCookiesDelta(delta, false)) return null;
      // A home below `browser.sessions@2.7` answers none: once it has the
      // removal, it is retired, as a pending one is cleared.
      if (!answered && this.isHostAttached()) {
        this.retireRemoval(userId, delta.removalId);
      }
    }
    return { sentForgetAt: forgottenAt };
  }

  /**
   * One connection's attach sync: the Remove all and removals it has not
   * heard answered, then the pending ones, then the whole-partition snapshot,
   * then whatever changed while the snapshot was read. A Remove all goes
   * ahead of every removal, so the home holds each removal it applies after
   * it. It owns a run, with its own queue and buffering flag, and changes the
   * stream's attach state only while it is still the stream's current run, so
   * a sync that a newer connection's replaced drains only what it buffered
   * itself.
   *
   * A held reconnect cuts a sync short (the stream is not `open`) without
   * retiring the connection. The started marker is then cleared, so the
   * `continued` resume starts it again on the same connection. A sync that
   * ends any other way is not retried until a new connection attaches.
   */
  private async runRemotePartitionAttachSync(
    connectionId: string,
  ): Promise<void> {
    const userId = this.openedUserId;
    if (userId === null) return;
    const run: RemotePartitionAttachRun = {
      connectionId,
      queue: [],
      buffering: false,
    };
    this.remotePartitionAttach = run;
    const current = (): boolean => this.remotePartitionAttach === run;
    const stillValid = (): boolean =>
      current() &&
      !this.disposed &&
      this.openedUserId === userId &&
      this.openedPersonalRemote &&
      this.connectionId === connectionId &&
      this.connectionStatus === "open" &&
      this.client !== null &&
      this.client.supportsRemotePartitionCookieWriteBack() &&
      this.remoteDesktopAcceptance?.accepted === true &&
      this.ownerIsCurrent();
    const abandon = (): void => {
      run.buffering = false;
      const queued = run.queue.splice(0).map(({ delta }) => delta);
      if (queued.length > 0) this.persistDeltasAsPending(userId, queued);
      if (!current()) return;
      this.remotePartitionAttach = null;
      if (
        !this.disposed &&
        this.connectionId === connectionId &&
        this.connectionStatus !== "open"
      ) {
        this.remotePartitionAttachSyncStartedConnectionId = null;
      }
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!stillValid()) {
        abandon();
        return;
      }
      try {
        await this.deps.remotePartitions.flushPartition(userId, this.hostId);
      } catch (error) {
        log.warn(
          "[browser-sessions] flushing remote partition observer failed",
          {
            hostId: this.hostId,
            error: describeLogError(error),
          },
        );
      }
      if (!stillValid()) {
        abandon();
        return;
      }
      run.buffering = true;
      run.queue.length = 0;
      const epochBefore = this.deps.remotePartitions.forgetEpoch(
        userId,
        this.hostId,
      );
      const capturedAt = Date.now();
      let snapshotCookies: readonly BrowserStorageCookie[] | null = null;
      try {
        snapshotCookies = await this.deps.remotePartitions.captureCookies(
          userId,
          this.hostId,
        );
      } catch (error) {
        log.warn("[browser-sessions] remote partition attach snapshot failed", {
          hostId: this.hostId,
          error: describeLogError(error),
        });
        abandon();
        return;
      }
      if (!stillValid()) {
        abandon();
        return;
      }
      if (
        this.deps.remotePartitions.forgetEpoch(userId, this.hostId) !==
        epochBefore
      ) {
        run.buffering = false;
        run.queue.length = 0;
        continue;
      }
      if (snapshotCookies === null) {
        run.buffering = false;
        run.queue.length = 0;
        this.remotePartitionAttach = null;
        this.remotePartitionAttachSyncedConnectionId = connectionId;
        return;
      }
      const resent = this.resendUnanswered(userId);
      if (resent === null) {
        abandon();
        return;
      }
      let flushed = false;
      let flushedRemovals: readonly BrowserRemotePartitionCookiesDelta[] = [];
      try {
        flushed = await this.deps.remotePartitions.flushPendingWriteBack(
          userId,
          this.hostId,
          (pending) => {
            if (!stillValid()) return false;
            if (
              pending.pendingForgetAt !== null &&
              (resent.sentForgetAt === null ||
                pending.pendingForgetAt > resent.sentForgetAt)
            ) {
              if (
                this.client === null ||
                !this.sendForget(this.client, pending.pendingForgetAt)
              ) {
                return false;
              }
            }
            for (const pendingDelta of pending.pendingRemovalDeltas) {
              if (!this.sendRemotePartitionDelta(pendingDelta, false)) {
                return false;
              }
            }
            flushedRemovals = pending.pendingRemovalDeltas;
            return true;
          },
        );
      } catch (error) {
        log.warn(
          "[browser-sessions] remote partition pending write-back flush failed",
          {
            hostId: this.hostId,
            error: describeLogError(error),
          },
        );
        abandon();
        return;
      }
      if (!flushed || !stillValid()) {
        abandon();
        return;
      }
      // The flush cleared what it sent; with the host away that only queued.
      if (!this.isHostAttached()) {
        this.persistDeltasAsPending(userId, flushedRemovals);
      }
      if (
        this.deps.remotePartitions.forgetEpoch(userId, this.hostId) !==
        epochBefore
      ) {
        run.buffering = false;
        run.queue.length = 0;
        continue;
      }
      const sentSnapshot =
        this.client?.sendRemotePartitionCookiesSnapshot({
          cookies: [...snapshotCookies],
          capturedAt,
        }) ?? false;
      if (!sentSnapshot) {
        abandon();
        return;
      }
      run.buffering = false;
      this.remotePartitionAttach = null;
      this.remotePartitionAttachSyncedConnectionId = connectionId;
      const queued = run.queue.splice(0);
      for (const [index, { delta, justUsed }] of queued.entries()) {
        const sent =
          this.holdsLivePrimaryTab() &&
          this.sendRemotePartitionDelta(delta, justUsed);
        if (!sent) {
          this.persistDeltasAsPending(
            userId,
            queued.slice(index).map((entry) => entry.delta),
          );
          break;
        }
        if (!this.isHostAttached()) {
          this.persistDeltasAsPending(userId, [delta]);
        }
      }
      return;
    }
    abandon();
  }

  private async sendRemoteDesktopLifecycleReady(
    connectionId: string,
    labelPromise: Promise<string | null>,
  ): Promise<void> {
    const generation = this.generation;
    let deviceLabel: string | null = null;
    try {
      deviceLabel = await labelPromise;
    } catch {
      deviceLabel = null;
    } finally {
      if (this.remoteLifecycleReadyInFlightConnectionId === connectionId) {
        this.remoteLifecycleReadyInFlightConnectionId = null;
      }
    }
    if (generation !== this.generation) return;
    this.emitRemoteDesktopLifecycleReady(connectionId, deviceLabel);
  }

  private sendNativeGuestReleaseCapabilityOnce(connectionId: string): void {
    if (this.nativeGuestReleaseSentConnectionId === connectionId) return;
    this.nativeGuestReleaseSentConnectionId = connectionId;
    this.sendClientFrame({
      kind: "nativeGuestReleaseRouteCapability",
      hasBinaryPayload: false,
    });
  }

  /**
   * Once per local connection, behind this connection's identity attestation
   * on the same ordered stream: the host takes the report only from a
   * subscriber it has already attested, and ignores one that arrives first.
   * A new connection may reach a restarted host, so every connection reports
   * again. The port cannot change or close within a run, so there is no
   * later report.
   */
  private reportDevToolsPort(): void {
    const connectionId = this.connectionId;
    void this.deps.readDevToolsPort().then((port) => {
      if (
        port === null ||
        this.disposed ||
        connectionId === null ||
        connectionId !== this.connectionId
      ) {
        return;
      }
      this.sendClientFrame({
        kind: "desktopDevToolsPort",
        hasBinaryPayload: false,
        port,
      });
    });
  }

  /**
   * One digest onto the wire, plus the only trace this path writes.
   *
   * Traced at INFO because it is once per attach and once per forget, and
   * because this epic's bugs are found by forensics: "which revision did this
   * host last hear about" is the first question a resurrection asks. Counts
   * and the revision only - never a domain, which would put the user's sites
   * in a log that gets pasted into support threads.
   *
   * This names sites. A local removal must work offline, even while
   * ownership is unknown. A remote needs a personal owner or its own
   * grant. A personal sandbox that refused placement still needs erases.
   * Another person's home must first have its jar route ready.
   */
  private pushForgetLedger(pushed: "attach" | "forget"): void {
    if (!this.forgetLedgerRouteOpen || !this.mayShareRemovals) return;
    // The digest that goes out with the answer carries this one's forgets.
    if (this.awaitsSandboxAnswer) return;
    if (!this.primaryProfileReady && !this.openedOwnedByUser) return;
    const stage = this.sentForgetLedgerRevision === null ? "attach" : pushed;
    const ledger = this.forgetLedgerDigest(stage);
    if (ledger === null) return;
    this.sendClientFrame({
      kind: "primaryProfileForgetLedger",
      hasBinaryPayload: false,
      ...ledger,
    });
    // After acceptance by the live or held FIFO: an ACK can only price a
    // digest this subscription accepted, whether it had to queue or not.
    this.sentForgetLedgerRevision = Math.max(
      this.sentForgetLedgerRevision ?? 0,
      ledger.revision,
    );
    log.info("[browser-sessions] pushed the forget ledger", {
      hostId: this.hostId,
      stage,
      revision: ledger.revision,
      domains: ledger.domains.length,
      forgetAll: ledger.forgetAllAt !== null,
    });
  }

  /**
   * This home's digest, with what the ledger every account shared still owes
   * it folded in. One frame, never two: a host parks one digest per
   * connection until it grants the jar, so a second would replace the first.
   * Under the account's revision, so the ack prices the account's ledger as
   * it always has. `null` while `primary` is another account's jar.
   */
  private forgetLedgerDigest(
    stage: "attach" | "forget",
  ): BrowserForgetLedger | null {
    const userId = this.openedUserId;
    if (userId === null) return null;
    const own = this.deps.jar.readForgetLedger(userId, this.hostId);
    if (own === null) return null;
    if (stage === "forget" && !this.legacyForgetsSent) return own;
    const legacy = this.deps.jar.readLegacyForgets(userId, this.hostId);
    if (legacy === null) {
      this.legacyForgetsSent = false;
      return own;
    }
    const named = new Set(own.domains.map((entry) => entry.domain));
    const domains = [
      ...own.domains,
      ...legacy.domains.filter((entry) => !named.has(entry.domain)),
    ];
    if (domains.length > BROWSER_FORGET_LEDGER_MAX_DOMAINS) {
      // Over the frame's bound the host would refuse both. The account's
      // part shrinks once this home acks it, and the next attach carries the
      // rest; this digest carries none, so no ack here may count for it.
      log.warn("[browser-sessions] held the shared ledger's forgets back", {
        hostId: this.hostId,
        domains: domains.length,
      });
      this.legacyForgetsSent = false;
      return own;
    }
    this.legacyForgetsSent = true;
    return {
      forgetAllAt: own.forgetAllAt ?? legacy.forgetAllAt,
      domains,
      revision: own.revision,
    };
  }

  /**
   * One host confirming it finished pruning this machine's ledger through a
   * revision. Both identities it needs are this connection's - the frame names
   * neither, and a frame field could only be forged.
   */
  private handleForgetLedgerAck(revision: number): void {
    const connectionId = this.connectionId;
    const userId = this.openedUserId;
    if (connectionId === null || userId === null) return;
    const sentRevision = this.sentForgetLedgerRevision ?? 0;
    if (this.legacyForgetsSent) {
      this.legacyForgetsSent = false;
      log.info("[browser-sessions] host acked the shared ledger's forgets", {
        hostId: this.hostId,
        revision,
      });
      void this.deps.jar
        .recordLegacyForgetAck(userId, this.hostId)
        .catch((cause: unknown) => {
          log.warn("[browser-sessions] could not record a shared-ledger ack", {
            hostId: this.hostId,
            error: describeLogError(cause),
          });
        });
    }
    if (this.sentForgetLedgerRevision !== null) {
      this.lastAckOrder = this.nextForgetLedgerAckOrder();
    }
    log.info("[browser-sessions] host acked the forget ledger", {
      hostId: this.hostId,
      revision,
      sent: sentRevision,
    });
    void this.deps.jar
      .recordForgetLedgerAck({
        userId,
        hostId: this.hostId,
        connectionId,
        revision,
        // What this connection was told, which is all its ack can be worth.
        // The clamp itself happens in the ledger, where the connection gate
        // and the durable watermark are both set from one value.
        sentRevision,
      })
      .catch((cause: unknown) => {
        log.warn("[browser-sessions] could not record a forget-ledger ack", {
          hostId: this.hostId,
          error: describeLogError(cause),
        });
      });
  }

  /**
   * The one code path that answers "what is in the primary profile right now".
   * Both callers use it: a host-issued `capturePrimaryProfile`, and the final
   * capture before a desktop route disappears. It always sends exactly one
   * `primaryProfileCaptured` and never rejects. Answers whether the live or
   * held FIFO accepted it, and whether it carried a jar. A stream that closed
   * underneath the asynchronous read drops the frame silently, and
   * `stillWanted`, read once the jar has been read, says whether the request
   * is still the host's to answer (a standing id the host re-issued meanwhile
   * is not), in which case nothing is accepted. A frame accepted with no jar -
   * the read failed, or the jar was unavailable - is told apart from one that
   * carried one, so a caller counting the hosts that TOOK the jar cannot
   * count a host that acked an empty-handed frame.
   *
   * `behindBarrierFor` is the host's own ask and the final capture: the read
   * is taken behind any whole-jar barrier and the single-site writes asked for
   * before it (`readBehindBarrier`), and holds the serializer's lease
   * through it, so the jar it reads is whole - unbounded for the host, for
   * the shutdown budget at close or quit, where a barrier still held at the
   * end of it means nothing is read and `not-sent`. `now` is main's own
   * push, which may itself be the barrier holder.
   */
  private async answerCaptureRequest(
    requestId: string,
    stillWanted: () => boolean,
    ordering: CaptureOrdering,
    importedSites: readonly string[],
  ): Promise<"not-sent" | "sent" | "sent-no-jar"> {
    const generation = this.generation;
    const connectionId = this.connectionId;
    const userId = this.openedUserId;
    if (userId === null || connectionId === null) return "not-sent";
    let frame: BrowserSessionsClientFrame;
    let carriesJar = false;
    try {
      const result =
        ordering === "now"
          ? await this.deps.jar.capturePrimaryProfile(userId)
          : await this.deps.jar.capturePrimaryProfileBehindBarrier(
              userId,
              ordering.behindBarrierFor,
            );
      // The barrier held past the budget, or `primary` is not this account's
      // jar: no jar was read, so there is no frame to send - a frame saying
      // "unavailable" would have the host treat a jar it will be pushed in a
      // moment as gone.
      if (result === null) return "not-sent";
      carriesJar = result.status === "captured";
      frame =
        result.status === "captured"
          ? {
              kind: "primaryProfileCaptured",
              hasBinaryPayload: false,
              requestId,
              storageState: result.storageState,
              status: "captured",
              reason: null,
              importedSites: [...importedSites],
            }
          : {
              kind: "primaryProfileCaptured",
              hasBinaryPayload: false,
              requestId,
              storageState: null,
              status: "unavailable",
              reason: result.reason,
              importedSites: [],
            };
    } catch (error: unknown) {
      // The cause stays in this process's log: a jar read's error can carry
      // a filesystem path or an OS error string, and the frame travels to a
      // host that may log it. The host gets a closed reason.
      log.warn("[browser-sessions] primary profile capture failed", {
        error: describeLogError(error),
      });
      frame = {
        kind: "primaryProfileCaptured",
        hasBinaryPayload: false,
        requestId,
        storageState: null,
        status: "failed",
        reason: "capture-failed",
        importedSites: [],
      };
    }
    if (
      generation !== this.generation ||
      connectionId !== this.connectionId ||
      userId !== this.openedUserId ||
      userId !== this.deps.userId() ||
      !this.maySharePrimary ||
      !stillWanted()
    )
      return "not-sent";
    if (!this.sendPrimaryProfileFrame(frame)) return "not-sent";
    return carriesJar ? "sent" : "sent-no-jar";
  }

  /**
   * Resolves `true` only on a real ACK from the host. A timeout, an ended
   * subscription, or a teardown resolves `false`; accepting a capture into
   * the held FIFO never counts as the host taking it.
   *
   * `timeoutMs` is what remains of the caller's budget; the slot is queued
   * even for a budget already spent, since the frame left and its ack must
   * still be absorbed by its own slot rather than the next capture's.
   */
  private awaitCaptureAck(
    requestId: string,
    timeoutMs: number,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      if (!this.primaryProfileReady) {
        resolve(false);
        return;
      }
      const slot: CaptureAckSlot = { settle: null };
      const timer = setTimeout(() => {
        // Settled in place, still queued: see `captureAckSlots`.
        slot.settle = null;
        resolve(false);
      }, timeoutMs);
      slot.settle = (acked) => {
        clearTimeout(timer);
        slot.settle = null;
        resolve(acked);
      };
      const queue = this.captureAckSlots.get(requestId) ?? [];
      queue.push(slot);
      this.captureAckSlots.set(requestId, queue);
    });
  }

  /** One ack absorbs the oldest slot under its id, live or already timed out. */
  private resolveCaptureAckWaiter(requestId: string): void {
    const queue = this.captureAckSlots.get(requestId);
    if (queue === undefined) return;
    const slot = queue.shift();
    if (queue.length === 0) this.captureAckSlots.delete(requestId);
    if (slot !== undefined && slot.settle !== null) slot.settle(true);
  }

  private resolveCaptureAckWaiters(): void {
    const queues = [...this.captureAckSlots.values()];
    this.captureAckSlots.clear();
    for (const queue of queues) {
      for (const slot of queue) {
        if (slot.settle !== null) slot.settle(false);
      }
    }
  }

  /**
   * A sign-in one of the user's hosts witnessed inside a headless session,
   * offered to this machine's master jar.
   *
   * PROVENANCE is the connection's, never the frame's: the frame names no
   * contributor precisely because one could only be forged. A stream that has
   * closed under the frame has nowhere to put the observation.
   *
   * Nothing here re-checks that the sending host was allowed to write this
   * jar - that authorization is a server-side fact decided from stream facts
   * no client declares. What the applier owns is the CONTENT: domain
   * re-derivation, the expired-cookie rejection, the ownership rule, the
   * clear-in-progress gate and the rate limit.
   */
  private applyObservedProfile(
    domain: string,
    cookies: BrowserSessionsObservedCookies,
  ): void {
    const connectionId = this.connectionId;
    if (connectionId === null || this.openedUserId === null) return;
    if (cookies.length > BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES) {
      log.warn("[browser-sessions] dropped an over-bound observed sign-in", {
        hostId: this.hostId,
        cookies: cookies.length,
      });
      return;
    }
    void this.deps.jar
      .applyObservedProfile({
        connectionId,
        forgetLedgerAcked: this.deps.jar.readForgetLedgerAck(connectionId),
        primaryJar: this.primaryJarGate(),
        hostId: this.hostId,
        domain,
        cookies,
      })
      .catch((cause: unknown) => {
        log.warn("[browser-sessions] could not apply an observed sign-in", {
          hostId: this.hostId,
          error: describeLogError(cause),
        });
      });
  }

  /**
   * The desktop half of the store-key handshake. A failed wrap has no negative
   * frame by design: nothing durable was created, and the host re-asks on the
   * next connect. A failed unwrap IS answered, so the host knows to stay
   * sealed rather than re-minting.
   */
  private answerStoreKeyWrap(requestId: string, rawKey: string): void {
    const userId = this.openedUserId;
    if (userId === null) return;
    const wrappedKey = this.deps.jar.wrapStoreKey(rawKey, userId, this.hostId);
    if (wrappedKey === null) {
      log.warn("[browser-sessions] the store-key wrap failed", {
        hostId: this.hostId,
      });
      return;
    }
    this.sendClientFrame({
      kind: "storeKeyWrapped",
      hasBinaryPayload: false,
      requestId,
      wrappedKey,
    });
  }

  private answerStoreKeyUnwrap(requestId: string, wrappedKey: string): void {
    const userId = this.openedUserId;
    const rawKey =
      userId === null ? null : this.deps.jar.unwrapStoreKey(wrappedKey, userId);
    if (rawKey === null) {
      log.warn("[browser-sessions] the store-key unwrap failed", {
        hostId: this.hostId,
      });
    }
    this.sendClientFrame({
      kind: "storeKeyUnwrapped",
      hasBinaryPayload: false,
      requestId,
      rawKey,
    });
  }

  private answerHybridIdentityChallenge(
    requestId: string,
    nonce: string,
  ): void {
    this.runIdentityChallenge<DesktopHybridIdentityAttestation>({
      attest: () =>
        this.deps.jar.attestHybridDesktopIdentity({
          hostId: this.hostId,
          nonce,
        }),
      toFrame: (attestation) => ({
        kind: "desktopIdentityHybridAttest",
        hasBinaryPayload: false,
        requestId,
        publicKey: attestation.publicKey,
        keystoreId: attestation.keystoreId,
        signature: attestation.signature,
        jarEligible: attestation.jarEligible,
        mlDsaPublicKey: attestation.mlDsaPublicKey,
        mlDsaSignature: attestation.mlDsaSignature,
      }),
      missingMessage:
        "[browser-sessions] this machine holds no hybrid browser identity; the host stays sealed",
      failureMessage:
        "[browser-sessions] the hybrid desktop identity attestation failed",
    });
  }

  /**
   * One host challenge, signed HERE: the prover and the jar-plane speaker are
   * now the same process, so the signature never crosses an IPC boundary and
   * there is no attest channel for a renderer to reach. A `null` answer -
   * this machine could not mint or open its key at all - is simply not sent:
   * the host leaves the connection off the jar plane and every other part of
   * the session keeps working.
   *
   * A machine whose keystore does not encrypt DOES attest now, with
   * `jarEligible: false`, so it can be given native tabs while the host keeps
   * the encrypted slice to itself.
   */
  private answerIdentityChallenge(requestId: string, nonce: string): void {
    this.runIdentityChallenge<DesktopIdentityAttestation>({
      attest: () =>
        this.deps.jar.attestDesktopIdentity({ hostId: this.hostId, nonce }),
      toFrame: (attestation) => ({
        kind: "desktopIdentityAttest",
        hasBinaryPayload: false,
        requestId,
        publicKey: attestation.publicKey,
        keystoreId: attestation.keystoreId,
        signature: attestation.signature,
        jarEligible: attestation.jarEligible,
      }),
      missingMessage:
        "[browser-sessions] this machine holds no browser identity; the host stays sealed",
      failureMessage:
        "[browser-sessions] the desktop identity attestation failed",
    });
  }

  /** Answer one connection-bound identity challenge and restore attestation-blocked preparation on delivery. */
  private runIdentityChallenge<T extends DesktopIdentityAttestation>(options: {
    readonly attest: () => Promise<T | null>;
    readonly toFrame: (attestation: T) => BrowserSessionsClientFrame;
    readonly missingMessage: string;
    readonly failureMessage: string;
  }): void {
    const generation = this.generation;
    // The challenge belongs to the socket it arrived on. A reconnect while
    // signing gets a challenge of its own, and the host refuses the old answer
    // and drops the new challenge with it, so a stale one is not sent.
    const connectionId = this.connectionId;
    if (this.disposed || connectionId === null) return;
    const current = (): boolean =>
      !this.disposed &&
      generation === this.generation &&
      connectionId === this.connectionId;
    const markAttestationUnavailable = (): void => {
      const blockedByAttestation =
        !this.preparationUnavailable ||
        this.preparationUnavailableByAttestation;
      this.notifyPreparationsUnavailable();
      if (blockedByAttestation && !this.disposed) {
        this.preparationUnavailableByAttestation = true;
      }
    };
    void options
      .attest()
      .then((attestation) => {
        if (!current()) return;
        if (attestation === null) {
          markAttestationUnavailable();
          log.warn(options.missingMessage, { hostId: this.hostId });
          return;
        }
        if (!current() || !this.canDeliverIdentityAnswer()) return;
        this.sendClientFrame(options.toFrame(attestation));
        if (!current() || !this.canDeliverIdentityAnswer()) return;
        if (this.preparationUnavailableByAttestation) {
          this.preparationUnavailable = false;
          this.preparationUnavailableByAttestation = false;
        }
        if (this.openedLocally === true) this.reportDevToolsPort();
      })
      .catch((cause: unknown) => {
        if (!current()) return;
        markAttestationUnavailable();
        log.warn(options.failureMessage, {
          hostId: this.hostId,
          error: describeLogError(cause),
        });
      });
  }
}
