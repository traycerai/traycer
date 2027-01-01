import {
  createTestAuthority,
  createFakeAuthorityClock,
  fleetHost,
} from "../../../host-selection/__tests__/selection-authority-harness";
import {
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  silentAuthorityLog,
} from "../../../host-selection/selection-authority-engine";
import { createInProcessSelectionAuthorityClient } from "../../../host-selection/in-process-selection-authority";
import { SelectionEvidenceKernel } from "../../../host-selection/selection-evidence-kernel";
import { TransportEvidenceRelay } from "../../../host-selection/transport-evidence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createResponderHandshake,
  createResponderHandshakeV2,
  DEFAULT_REPLAY_WINDOW_SIZE,
  generateStaticKeyPair,
  NOISE_V2_MESSAGE0_BYTES,
  NoiseSession,
  type NoiseKeyPair,
} from "@traycer/protocol/crypto/noise";
import {
  generateXWingKeyPair,
  xwingDecapsulate,
} from "@traycer/protocol/crypto/pq";
import {
  defineVersionedRpcRegistry,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  defineVersionedStreamRpcRegistry,
  type VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  ChunkReassembler,
  OutboundChunkSource,
  type OutboundMessage,
} from "@traycer/protocol/host-transport/chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  NOISE_PROLOGUE,
  OPEN_AUTHZ_SESSION_GRANT_VERSION,
  QosClass,
  SESSION_CAPABILITY_CLOUD_VERDICT_UPDATE,
  SESSION_CAPABILITY_RESUME,
  SESSION_CONTROL_STREAM_ID,
} from "@traycer/protocol/host-transport/mux";
import type {
  PoolSessionAuth,
  RemoteSessionAuth,
} from "@traycer/protocol/host-transport/remote/auth";
import { HostRequestAbortedError } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  encodeResumeFrame,
  parseResumeFrame,
  ResumeLedger,
} from "@traycer/protocol/host-transport/resume-ledger";
import { ATTACH_ACK_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import type { AttachGrantProvider } from "@traycer/protocol/host-transport/remote/grant";
import {
  RemoteSession,
  type RemoteSessionEvidence,
  type RemoteSessionTransportKind,
} from "@traycer/protocol/host-transport/remote/session";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  cloudVerdictOf,
  FakeNativeWebSocket,
  HOLDER_URL,
  holdEveryGateSlot,
  liveBearer,
  newProvider,
  QUEUED_FOR_MS,
  requireContext,
  signIn,
  USER_A,
  USER_B,
} from "../../../test-fixtures/dial-gate-harness";
import {
  countWebCrypto,
  settleNoise,
} from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import type { PoolHostDirectoryEntry } from "../../../host-client/host-directory";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import {
  createPoolHostTransport,
  createRemoteHostTransport,
} from "../create-remote-transport";
import type { IRemoteSession } from "../remote-session";
import { createWhatwgStreamWebSocketFactory } from "../../whatwg-stream-ws-factory";
import { hostDialGate } from "../../ws-dial-gate";

const ATTACH_URL = "wss://relay.test/attach";
const POOL_URL = "wss://pool.test/stream";
const EMPTY_AD = new Uint8Array(0);
/** The authn default and cap for an attach grant. */
const GRANT_LIFETIME_SECONDS = 300;
const GRANT_LIFETIME_MS = GRANT_LIFETIME_SECONDS * 1_000;

const relayAuth: RemoteSessionAuth = {
  missingOpenAuthCause: "missing-host-token",
  readOpenAuth: () => ({
    bearer: "",
    authz: {
      v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
      grant: "host-token",
    },
    fingerprint: "host-token",
  }),
  readCredentialUpdateBearer: () => "host-token",
  currentFingerprint: () => "host-token",
  revalidateForReconnect: null,
};

const poolAuth: PoolSessionAuth = {
  missingOpenAuthCause: "missing-bearer",
  readOpenAuth: () => ({ bearer: "gate-bearer", fingerprint: "gate-bearer" }),
  readCredentialUpdateBearer: () => "gate-bearer",
  currentFingerprint: () => "gate-bearer",
  revalidateForReconnect: null,
};

/** Moves the fake clock, then lets the real async work it started finish. */
async function step(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settleNoise();
}

/** Moves the fake clock in quarter-second steps until `condition` holds. */
async function advanceUntil(
  condition: () => boolean,
  maxMs: number,
): Promise<void> {
  for (let elapsed = 0; elapsed < maxMs; elapsed += 250) {
    if (condition()) {
      return;
    }
    await step(250);
  }
  if (!condition()) {
    throw new Error("condition was not reached in time");
  }
}

// ---- Fake relay, bridged to the global WebSocket the real factory builds ---- //

type LegEvent =
  | { readonly type: "text"; readonly data: string }
  | { readonly type: "binary"; readonly data: Uint8Array };

type OpenBehavior = "ack" | "plain";

/** One dial of the relay or pool, seen from the far end. */
class Leg {
  onopen: (() => void) | null = null;
  onmessage: ((event: LegEvent) => void) | null = null;
  onclose: ((code: number, reason: string) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly params: URLSearchParams;
  closed = false;
  binarySends = 0;
  session: HostSession | null = null;

  constructor(
    readonly url: string,
    private readonly relay: FakeRelay,
  ) {
    this.params = new URL(url).searchParams;
  }

  get claim(): string | null {
    return this.params.get("resume");
  }

  send(data: string | Uint8Array): void {
    if (typeof data !== "string") {
      this.binarySends += 1;
    }
    this.relay.onClientSend(this, data);
  }

  close(): void {
    this.closed = true;
    this.relay.onLegClosed(this);
  }
}

interface HostSession {
  readonly sid: number;
  readonly key: string;
  noise: NoiseSession | null;
  readonly ledger: ResumeLedger;
  readonly reassembler: ChunkReassembler;
  readonly seqByStream: Map<number, number>;
  leg: Leg | null;
  expired: boolean;
  queue: Promise<void>;
}

interface NativeSurface {
  fire(
    type: string,
    data: string | ArrayBuffer,
    code: number,
    reason: string,
  ): void;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

class FakeRelay {
  private readonly keys: NoiseKeyPair = generateStaticKeyPair();
  private readonly pqKeys = generateXWingKeyPair();
  readonly legs: Leg[] = [];
  readonly sessions: HostSession[] = [];
  readonly resumes: number[] = [];
  /** The bearer each session OPEN frame carried, in arrival order. */
  readonly openBearers: unknown[] = [];
  readonly openAuthz: unknown[] = [];
  /** The `cloudAuthorized` value of every verdict update frame, in arrival order. */
  readonly verdictUpdates: unknown[] = [];
  private nextSid = 1;
  /**
   * What a dial does once the gate has built its native: "hold" waits for the
   * test, "fail" errors and closes it without ever opening, as a refused
   * upgrade does.
   */
  offerResume = true;
  autoOpen: OpenBehavior | "hold" | "fail" = "ack";
  /** The `exp` of each grant, in whole seconds, as the issuer stamps it. */
  private readonly expiries = new Map<string, number>();

  /**
   * Authn issues `iat` as the whole second of the mint and `exp = iat + TTL`,
   * so a grant expires at a whole second, earlier than `at + TTL` unless the
   * mint fell exactly on one.
   */
  recordMint(grant: string, at: number, expiresInSeconds: number): void {
    this.expiries.set(grant, Math.floor(at / 1_000) + expiresInSeconds);
  }

  private rejectUpgrade(leg: Leg): void {
    leg.closed = true;
    leg.onerror?.();
    leg.onclose?.(1006, "");
  }

  get pqPublicKeyWire(): string {
    return Buffer.from(this.pqKeys.publicKey).toString("base64");
  }

  get publicKey(): Uint8Array {
    return this.keys.publicKey;
  }

  /** Called by the fake native the real factory constructs. */
  attach(native: NativeSurface, url: string): Leg {
    const leg = new Leg(url, this);
    this.legs.push(leg);
    leg.onopen = () => native.fire("open", "", 0, "");
    leg.onmessage = (event) => {
      native.fire(
        "message",
        event.type === "text" ? event.data : toArrayBuffer(event.data),
        0,
        "",
      );
    };
    leg.onclose = (code, reason) => native.fire("close", "", code, reason);
    leg.onerror = () => native.fire("error", "", 0, "");
    const grant = leg.params.get("grant");
    const exp = grant === null ? undefined : this.expiries.get(grant);
    // The relay verifies with no clock tolerance: expired from `exp` on.
    const stale = exp !== undefined && Math.floor(Date.now() / 1_000) >= exp;
    if (stale || this.autoOpen === "fail") {
      queueMicrotask(() => this.rejectUpgrade(leg));
      return leg;
    }
    if (this.autoOpen !== "hold") {
      const behavior = this.autoOpen;
      queueMicrotask(() => this.openLeg(leg, behavior));
    }
    return leg;
  }

  host(): HostSession {
    const session = [...this.sessions]
      .reverse()
      .find((entry) => !entry.expired);
    if (session === undefined) {
      throw new Error("no live host session");
    }
    return session;
  }

  /** The relay drops the current leg from its side. */
  dropLeg(code: number, reason: string): void {
    const leg = this.host().leg;
    if (leg === null) {
      throw new Error("the session has no leg");
    }
    leg.closed = true;
    this.onLegClosed(leg);
    leg.onclose?.(code, reason);
  }

  onLegClosed(leg: Leg): void {
    const session = leg.session;
    if (session === null || session.leg !== leg) {
      return;
    }
    session.leg = null;
    if (leg.params.get("park") !== "1") {
      session.expired = true;
    }
  }

  onClientSend(leg: Leg, data: string | Uint8Array): void {
    if (typeof data === "string") {
      if (data === "relay-ping") {
        queueMicrotask(() => {
          leg.onmessage?.({ type: "text", data: "relay-pong" });
        });
      }
      return;
    }
    if (leg.url.startsWith(POOL_URL)) {
      this.handlePlainData(leg, data);
      return;
    }
    const session = leg.session;
    if (session === null || session.leg !== leg) {
      return;
    }
    session.queue = session.queue.then(() =>
      this.handleClientData(leg, session, data),
    );
  }

  /** The socket opens; "ack" also claims or creates the relay session and acks. */
  openLeg(leg: Leg, behavior: OpenBehavior): void {
    if (leg.closed) {
      return;
    }
    leg.onopen?.();
    if (behavior === "plain") {
      return;
    }
    const claim = leg.claim;
    let session: HostSession | undefined;
    if (claim !== null) {
      session = this.sessions.find(
        (entry) => !entry.expired && `${entry.sid}:${entry.key}` === claim,
      );
    }
    if (session === undefined) {
      const sid = this.nextSid;
      this.nextSid += 1;
      session = {
        sid,
        key: `secret-key-${sid}-xyzzy`,
        noise: null,
        ledger: new ResumeLedger(() => undefined),
        reassembler: new ChunkReassembler(undefined),
        seqByStream: new Map(),
        leg: null,
        expired: false,
        queue: Promise.resolve(),
      };
      this.sessions.push(session);
    }
    session.leg = leg;
    leg.session = session;
    leg.onmessage?.({
      type: "text",
      data: JSON.stringify({
        type: "attach_ack",
        role: "client",
        sid: session.sid,
        resumeKey: this.offerResume ? session.key : null,
      }),
    });
  }

  private async handleClientData(
    leg: Leg,
    session: HostSession,
    data: Uint8Array,
  ): Promise<void> {
    if (session.noise === null) {
      const handshake =
        data.byteLength === NOISE_V2_MESSAGE0_BYTES
          ? await createResponderHandshakeV2(
              this.keys,
              {
                publicKey: this.pqKeys.publicKey,
                decapsulate: (ciphertext) =>
                  Promise.resolve(
                    xwingDecapsulate(this.pqKeys.seed, ciphertext),
                  ),
              },
              NOISE_PROLOGUE,
            )
          : await createResponderHandshake(this.keys, NOISE_PROLOGUE);
      await handshake.readMessage(data);
      const msg1 = await handshake.writeMessage(new Uint8Array(0));
      session.noise = NoiseSession.fromHandshake(
        handshake,
        DEFAULT_REPLAY_WINDOW_SIZE,
      );
      if (session.leg === leg) {
        leg.onmessage?.({ type: "binary", data: msg1 });
      }
      return;
    }
    const plaintext = await session.noise.decrypt(data, EMPTY_AD);
    const frame = decodeMuxFrame(plaintext);
    session.ledger.receive(plaintext);
    if (frame.type === MuxFrameType.RESUME) {
      const resume = parseResumeFrame(frame);
      if (resume === null) {
        throw new Error("the client sent a malformed RESUME");
      }
      this.resumes.push(resume.attempt);
      await this.sealAndDeliver(
        session,
        encodeResumeFrame(session.ledger.received, resume.attempt),
      );
      const gap = session.ledger.gapFrom(resume.received);
      if (gap.kind !== "gap") {
        throw new Error("the fake host cannot recover the client count");
      }
      for (const plaintextFrame of gap.frames) {
        await this.sealAndDeliver(session, plaintextFrame);
      }
      return;
    }
    const message = session.reassembler.accept(frame);
    if (
      message !== null &&
      message.streamId === SESSION_CONTROL_STREAM_ID &&
      message.type === MuxFrameType.CLOUD_VERDICT_UPDATE
    ) {
      this.verdictUpdates.push((message.json ?? {}).cloudAuthorized);
    }
    if (
      message !== null &&
      message.streamId === SESSION_CONTROL_STREAM_ID &&
      message.type === MuxFrameType.OPEN
    ) {
      const openJson = message.json ?? {};
      this.openBearers.push(openJson.bearer);
      this.openAuthz.push(openJson.authz);
      await this.sendMux(session, this.openAckMessage());
    }
  }

  private openAckMessage(): OutboundMessage {
    return {
      type: MuxFrameType.OPEN_ACK,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: {
        manifest: {
          rpc: {},
          optionalRpc: {},
          stream: buildStreamManifest(
            emptyStreamRegistry,
            SERVES_EVERY_INSTALLED_MAJOR,
          ),
        },
        capabilities: [
          SESSION_CAPABILITY_RESUME,
          SESSION_CAPABILITY_CLOUD_VERDICT_UPDATE,
        ],
      },
      binary: null,
    };
  }

  private readonly plainWires = new Map<
    Leg,
    { readonly reassembler: ChunkReassembler; sent: number }
  >();

  /** The pool speaks the mux directly, with no Noise channel behind an attach_ack. */
  private handlePlainData(leg: Leg, data: Uint8Array): void {
    let wire = this.plainWires.get(leg);
    if (wire === undefined) {
      wire = { reassembler: new ChunkReassembler(undefined), sent: 0 };
      this.plainWires.set(leg, wire);
    }
    const message = wire.reassembler.accept(decodeMuxFrame(data));
    if (
      message !== null &&
      message.streamId === SESSION_CONTROL_STREAM_ID &&
      message.type === MuxFrameType.CLOUD_VERDICT_UPDATE
    ) {
      this.verdictUpdates.push((message.json ?? {}).cloudAuthorized);
    }
    if (
      message === null ||
      message.streamId !== SESSION_CONTROL_STREAM_ID ||
      message.type !== MuxFrameType.OPEN
    ) {
      return;
    }
    this.openBearers.push((message.json ?? {}).bearer);
    this.openAuthz.push((message.json ?? {}).authz);
    const source = new OutboundChunkSource(
      this.openAckMessage(),
      () => {
        const current = wire.sent;
        wire.sent += 1;
        return current;
      },
      false,
    );
    while (!source.done && !leg.closed) {
      leg.onmessage?.({
        type: "binary",
        data: encodeMuxFrame(source.nextFrame()),
      });
    }
  }

  private async sendMux(
    session: HostSession,
    message: OutboundMessage,
  ): Promise<void> {
    const source = new OutboundChunkSource(
      message,
      () => {
        const current = session.seqByStream.get(message.streamId) ?? 0;
        session.seqByStream.set(message.streamId, current + 1);
        return current;
      },
      false,
    );
    while (!source.done) {
      const plaintext = encodeMuxFrame(source.nextFrame());
      session.ledger.append(plaintext);
      await this.sealAndDeliver(session, plaintext);
    }
  }

  private async sealAndDeliver(
    session: HostSession,
    plaintext: Uint8Array,
  ): Promise<void> {
    if (session.noise === null) {
      throw new Error("no established noise session");
    }
    const bytes = await session.noise.encrypt(plaintext, EMPTY_AD);
    const leg = session.leg;
    if (leg === null || leg.closed) {
      return;
    }
    leg.onmessage?.({ type: "binary", data: bytes });
  }
}

let currentRelay: FakeRelay | null = null;

/** The global WebSocket the real stream factory builds once the gate grants. */
class RelayNativeWebSocket
  extends FakeNativeWebSocket
  implements NativeSurface
{
  readonly leg: Leg | null;

  constructor(url: string) {
    super(url);
    this.leg =
      url === HOLDER_URL || currentRelay === null
        ? null
        : currentRelay.attach(this, url);
  }

  override send(data: string | Uint8Array): void {
    this.leg?.send(data);
  }

  override close(): void {
    this.leg?.close();
  }

  fire(
    type: string,
    data: string | ArrayBuffer,
    code: number,
    reason: string,
  ): void {
    this.dispatch(type, { data, code, reason, wasClean: false });
  }
}

// ---- Session fixture --------------------------------------------------------- //

const emptyRpcRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({});
const emptyStreamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({});

class RecordingEvidence<
  Kind extends RemoteSessionTransportKind,
> implements RemoteSessionEvidence<Kind> {
  /** The fake time of each refusal, in report order. */
  readonly refusals: number[] = [];

  /** The number of indeterminate outcomes reported. */
  indeterminates = 0;

  sessionEstablished(
    _hostId: string,
    _sessionId: string,
    _transportKind: Kind,
    _hostInstanceId: string | undefined,
  ): void {}
  sessionLost(): void {}
  reportDialSuccess(
    _hostId: string,
    _attemptId: string,
    _transportKind: Kind,
    _hostInstanceId: string | undefined,
  ): void {}
  reportRestartIntent(): void {}
  reportFinalStop(_hostId: string, _hostInstanceId: string): void {}

  reportDialIndeterminate(): void {
    this.indeterminates += 1;
  }

  beforeOpen = 0;
  reportDialRefusal(
    _hostId: string,
    _attemptId: string,
    _kind: Kind,
    beforeRelayOpen: boolean,
  ): void {
    if (beforeRelayOpen) this.beforeOpen += 1;
    this.refusals.push(Date.now());
  }

  reportDialHostAbsent(): void {
    this.refusals.push(Date.now());
  }

  reportHostAbsenceEnded(): void {}
}

type Session = RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>;

interface GrantCalls {
  count: number;
  /** The fake time each grant was requested, which is when the server minted it. */
  readonly mintedAt: number[];
}

interface RelayFixture {
  readonly session: Session;
  readonly evidence: RecordingEvidence<"remote-relay">;
  readonly grants: GrantCalls;
}

/**
 * Grants the relay dates from the whole second of the request, as the issuer
 * stamps `iat` when it mints; the answer reaches the client `latencyMs` later.
 */
function countingGrants(
  relay: FakeRelay,
  latencyMs: number,
): {
  readonly provider: AttachGrantProvider;
  readonly calls: GrantCalls;
} {
  const calls: GrantCalls = { count: 0, mintedAt: [] };
  return {
    calls,
    provider: () => {
      calls.count += 1;
      const grant = `grant-${calls.count}`;
      calls.mintedAt.push(Date.now());
      relay.recordMint(grant, Date.now(), GRANT_LIFETIME_SECONDS);
      const answer = {
        kind: "ok" as const,
        grant: { grant, expiresInSeconds: GRANT_LIFETIME_SECONDS },
      };
      if (latencyMs === 0) {
        return Promise.resolve(answer);
      }
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(answer);
        }, latencyMs);
      });
    },
  };
}

type TransportView = IRemoteSession<
  VersionedRpcRegistry,
  VersionedStreamRpcRegistry
>;

const POOL_ENTRY: PoolHostDirectoryEntry = {
  hostId: "pool",
  label: "pool",
  kind: "pool",
  websocketUrl: POOL_URL,
  version: null,
  transportDialability: "dialable",
};

/** How long the grant request takes to be answered. */
const SLOW_GRANT_MS = 5_000;
/** After the relay expiry (the request second + 300 s) but before receipt + 300 s. */
const SLOW_RELEASE_MS = 302_000;
/** Before the relay expiry. */
const SLOW_LIVE_RELEASE_MS = 298_000;

/** Milliseconds into a second at which the requests of the whole-second cases are made. */
const LATE_IN_SECOND_MS = 900;

/** The session redial backoff after a dropped leg. */
const REDIAL_MS = 1_000;

describe("RemoteSession attach-ack budget and the dial gate", () => {
  const opened: Session[] = [];
  const views: TransportView[] = [];
  const mintAuthorizations: Array<string | null> = [];
  let relay: FakeRelay;

  /**
   * Milliseconds after `origin` at which each refusal was reported, leaving
   * out the first `alreadyReported` ones: a dropped leg is itself reported as
   * a refusal, and that is not the subject of the claim test.
   */
  function refusalOffsets(
    evidence: RecordingEvidence<RemoteSessionTransportKind>,
    origin: number,
    alreadyReported: number,
  ): number[] {
    return evidence.refusals.slice(alreadyReported).map((at) => at - origin);
  }

  function buildRelayFixture(
    hostId: string,
    grantLatencyMs: number,
  ): RelayFixture {
    const evidence = new RecordingEvidence<"remote-relay">();
    return { ...buildSession(hostId, grantLatencyMs, evidence), evidence };
  }

  function buildSession(
    hostId: string,
    grantLatencyMs: number,
    evidence: RemoteSessionEvidence<"remote-relay">,
  ) {
    const grants = countingGrants(relay, grantLatencyMs);
    let nextRequestId = 0;
    const session: Session = new RemoteSession({
      hostId,
      showsNobodySignedIn: false,
      attachBaseUrl: ATTACH_URL,
      hostStaticPublicKey: relay.publicKey,
      hostStaticPqPublicKey: null,
      grantProvider: grants.provider,
      auth: relayAuth,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: createWhatwgStreamWebSocketFactory(),
      requestId: () => `gate-req-${(nextRequestId += 1)}`,
      evidence,
      onNegotiatedMethods: null,
      servedStreamMajors: {},
      unaryResponseMs: 30_000,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
    });
    opened.push(session);
    return { session, grants: grants.calls };
  }

  /**
   * The authn attach-grant endpoint, answered with a grant the fake relay
   * knows, and the Authorization header of every request it receives.
   */
  function stubGrantEndpoint(): void {
    mintAuthorizations.length = 0;
    let minted = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        mintAuthorizations.push(
          new Headers(init?.headers).get("Authorization"),
        );
        minted += 1;
        const grant = `http-grant-${minted}`;
        relay.recordMint(grant, Date.now(), GRANT_LIFETIME_SECONDS);
        return new Response(
          JSON.stringify({
            grant,
            role: "client",
            expires_in: GRANT_LIFETIME_SECONDS,
            session_grant: `host-token-${minted}`,
            session_grant_expires_in: GRANT_LIFETIME_SECONDS,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
  }

  /** A host session built the way a composition root builds it, for user-a. */
  function buildHostTransport(
    hostId: string,
    bearer: BearerSourceProvider,
    cloudAuthorized: () => boolean,
  ): TransportView {
    return buildHostTransportWith(
      hostId,
      bearer,
      cloudAuthorized,
      createHostTokenSource({
        persistence: createMemoryHostTokenPersistence(),
        mint: () => Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      }),
    );
  }

  function buildHostTransportWith(
    hostId: string,
    bearer: BearerSourceProvider,
    cloudAuthorized: () => boolean,
    hostTokens: HostTokenSource,
  ): TransportView {
    let nextRequestId = 0;
    const transport = createRemoteHostTransport({
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      clientIdentity: TEST_CLIENT_IDENTITY,
      hostId,
      userId: USER_A,
      relayAttachUrl: ATTACH_URL,
      authnBaseUrl: "https://authn.test",
      hostPublicKey: Buffer.from(relay.publicKey).toString("hex"),
      hostPqPublicKey: relay.pqPublicKeyWire,
      bearer,
      hostTokens,
      door: null,
      showsNobodySignedIn: false,
      onState: () => undefined,
      cloudAuthorized,
      auth: null,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: createWhatwgStreamWebSocketFactory(),
      requestId: () => `gate-client-req-${(nextRequestId += 1)}`,
      proactiveWakeEligible: true,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    if (transport === null) {
      throw new Error("the host transport did not build");
    }
    views.push(transport.session);
    return transport.session;
  }

  /** The server pool session, for user-a. */
  function buildPoolTransport(
    bearer: BearerSourceProvider,
    cloudAuthorized: () => boolean,
  ): TransportView {
    let nextRequestId = 0;
    const transport = createPoolHostTransport({
      entry: POOL_ENTRY,
      userId: USER_A,
      bearer,
      cloudAuthorized,
      auth: null,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: createWhatwgStreamWebSocketFactory(),
      requestId: () => `gate-pool-req-${(nextRequestId += 1)}`,
      clientIdentity: TEST_CLIENT_IDENTITY,
      proactiveWakeEligible: true,
      readsTaskUnavailable: true,
    });
    if (transport === null) {
      throw new Error("the pool transport did not build");
    }
    views.push(transport.session);
    return transport.session;
  }

  /**
   * Waits for an attach to reach a state that settles what it sent: either an
   * OPEN frame arrived at the relay or the session dropped its leg, which is
   * what a session with no bearer to present does before it backs off.
   */
  async function untilOpenFrameOrDroppedLeg(): Promise<void> {
    await advanceUntil(
      () =>
        relay.openBearers.length > 0 || relay.legs.some((leg) => leg.closed),
      10_000,
    );
  }

  /** When the relay starts refusing a grant requested at `requestedAt`: its whole-second `exp`. */
  function relayExpiryMs(requestedAt: number): number {
    return (Math.floor(requestedAt / 1_000) + GRANT_LIFETIME_SECONDS) * 1_000;
  }

  /** Steps the fake clock to the next instant that is `LATE_IN_SECOND_MS` into a second. */
  async function stepToLateInSecond(): Promise<void> {
    const intoSecond = Date.now() % 1_000;
    await step((LATE_IN_SECOND_MS - intoSecond + 1_000) % 1_000);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    countWebCrypto();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("WebSocket", RelayNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;
    relay = new FakeRelay();
    currentRelay = relay;
  });

  afterEach(async () => {
    for (const session of opened.splice(0)) {
      session.close();
    }
    for (const view of views.splice(0)) {
      view.close();
    }
    retireAllRemoteSessions();
    // A real socket reports its close after close() is called; the fake does
    // not, so every slot still held is handed back here.
    for (const native of FakeNativeWebSocket.instances) {
      native.fireClose(1006, "test-cleanup");
    }
    await step(0);
    expect(hostDialGate.stats()).toMatchObject({ connecting: 0, queued: 0 });
    currentRelay = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lets a killed, unheld cache entry stay idle until the next authenticated acquire", async () => {
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    stubGrantEndpoint();
    const bearer = liveBearer(provider);
    const acquire = () => buildHostTransport("cache-rest", bearer, () => true);
    const first = acquire();
    first.start();
    await advanceUntil(() => first.isReady(), 10_000);
    const oldLeg = relay.host().leg;
    if (oldLeg === null) throw new Error("expected an admitted client leg");
    // A lingering messenger may still have a passive listener at zero references.
    const unsubscribe = first.subscribeAvailabilityRecovered(() => undefined);
    const mints = mintAuthorizations.length;
    const legs = relay.legs.length;
    first.close();
    for (let push = 0; push < 3; push++) {
      oldLeg.onmessage?.({
        type: "text",
        data: JSON.stringify({ type: "killed", reason: "suspended" }),
      });
    }
    await step(30_001);
    expect(mintAuthorizations).toHaveLength(mints);
    expect(relay.legs).toHaveLength(legs);

    const abort = new AbortController();
    abort.abort();
    const cancelledRead = (view: typeof first) =>
      view.sendUnary(
        "already-aborted",
        {},
        null,
        abort.signal,
        null,
        undefined,
        false,
        null,
      );
    await expect(cancelledRead(first)).rejects.toBeInstanceOf(
      HostRequestAbortedError,
    );
    const next = acquire();
    await expect(cancelledRead(next)).rejects.toBeInstanceOf(
      HostRequestAbortedError,
    );
    expect(mintAuthorizations).toHaveLength(mints);
    expect(relay.legs).toHaveLength(legs);
    next.start();
    await advanceUntil(() => next.isReady(), 10_000);
    expect(mintAuthorizations).toHaveLength(mints + 1);
    expect(relay.legs).toHaveLength(legs + 1);
    unsubscribe();
  });

  it("does not count time queued for a dial slot against an initial relay attach", async () => {
    const holders = await holdEveryGateSlot();
    const { session, evidence, grants } = buildRelayFixture(
      "host-queued-attach",
      0,
    );
    session.start();
    // The relay socket exists, and waits for a slot, once Noise has begun.
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);
    const queuedAt = Date.now();
    await step(QUEUED_FOR_MS);

    expect(refusalOffsets(evidence, queuedAt, 0)).toEqual([]);
    expect(grants.count).toBe(1);
    expect(relay.legs).toHaveLength(0);

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => session.isReady(), 5_000);

    expect(refusalOffsets(evidence, queuedAt, 0)).toEqual([]);
    expect(relay.legs).toHaveLength(1);
  });

  it("distinguishes blocked redials after session loss from an answering relay with a silent computer", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct",
      clock,
    });
    const client = createInProcessSelectionAuthorityClient(
      authority.engine,
      silentAuthorityLog,
    );
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => clock.now(),
      log: silentAuthorityLog,
    });
    const evidence = new TransportEvidenceRelay();
    const release = evidence.bind(kernel);
    try {
      await kernel.start();
      const lease = () => authority.engine.snapshot().leases[0];
      const { session } = buildSession("H", 0, evidence);
      relay.offerResume = false;
      session.start();
      await advanceUntil(() => lease()?.status === "ready", 5000);
      relay.autoOpen = "fail";
      relay.dropLeg(1006, "network");
      await advanceUntil(() => relay.legs.length >= 4, 30000);
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
      expect(lease()?.status).toBe("connecting");
      clock.advance(1);
      const blocked = { reason: "offline", relayReached: false };
      expect(lease()?.dead).toEqual(blocked);
      relay.autoOpen = "plain";
      const attempts = relay.legs.length;
      await advanceUntil(() => relay.legs.length > attempts, 30000);
      expect(lease()?.dead).toEqual(blocked);
      await step(ATTACH_ACK_TIMEOUT_MS);
      expect(lease()?.dead).toEqual({ reason: "offline" });

      // With working upgrades, the loss plus two refusals still kill the lease early.
      relay.autoOpen = "ack";
      await advanceUntil(() => lease()?.status === "ready", 60000);
      relay.autoOpen = "plain";
      const before = relay.legs.length;
      relay.dropLeg(1006, "computer off");
      await advanceUntil(() => relay.legs.length === before + 2, 60000);
      expect(lease()?.status).toBe("connecting");
      await step(ATTACH_ACK_TIMEOUT_MS);
      expect(lease()?.dead).toEqual({ reason: "offline" });
    } finally {
      release();
      kernel.dispose();
      client.dispose();
      authority.dispose();
    }
  });

  it("times the attach ack from the socket open, not from the dial request", async () => {
    relay.autoOpen = "hold";
    const { session, evidence } = buildRelayFixture("host-late-open", 0);
    session.start();
    await advanceUntil(() => relay.legs.length === 1, 5_000);

    await step(5_000);
    relay.openLeg(relay.legs[0], "plain");
    const openedAt = Date.now();

    await step(ATTACH_ACK_TIMEOUT_MS - 1);
    expect(refusalOffsets(evidence, openedAt, 0)).toEqual([]);
    await step(1);

    expect(refusalOffsets(evidence, openedAt, 0)).toEqual([
      ATTACH_ACK_TIMEOUT_MS,
    ]);
  });

  it("does not count time queued for a dial slot against a direct pool attach", async () => {
    const holders = await holdEveryGateSlot();
    const evidence = new RecordingEvidence<"pool-direct">();
    let nextRequestId = 0;
    const session: Session = new RemoteSession({
      hostId: "host-queued-pool",
      showsNobodySignedIn: false,
      poolUrl: POOL_URL,
      auth: poolAuth,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: createWhatwgStreamWebSocketFactory(),
      requestId: () => `gate-pool-req-${(nextRequestId += 1)}`,
      evidence,
      onNegotiatedMethods: null,
      servedStreamMajors: {},
      unaryResponseMs: 30_000,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
    });
    opened.push(session);
    relay.autoOpen = "plain";
    session.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);
    const queuedAt = Date.now();
    await step(QUEUED_FOR_MS);

    expect(refusalOffsets(evidence, queuedAt, 0)).toEqual([]);
    expect(relay.legs).toHaveLength(0);

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 1, 5_000);
    await step(0);

    expect(refusalOffsets(evidence, queuedAt, 0)).toEqual([]);
    expect(relay.legs[0].binarySends).toBeGreaterThan(0);
  });

  it("does not count time queued for a dial slot against a relink claim dial", async () => {
    const { session, evidence, grants } = buildRelayFixture(
      "host-queued-claim",
      0,
    );
    session.start();
    await advanceUntil(() => session.isReady(), 5_000);
    const hostSession = relay.host();
    expect(grants.count).toBe(1);

    expect(evidence.refusals).toEqual([]);
    const holders = await holdEveryGateSlot();
    relay.dropLeg(1006, "net");
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);
    const queuedAt = Date.now();
    const reportedAtDrop = evidence.refusals.length;
    await step(QUEUED_FOR_MS);

    expect(refusalOffsets(evidence, queuedAt, reportedAtDrop)).toEqual([]);
    expect(grants.count).toBe(2);
    expect(relay.legs).toHaveLength(1);

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.resumes.length === 1, 5_000);
    await advanceUntil(() => session.isReady(), 5_000);

    expect(refusalOffsets(evidence, queuedAt, reportedAtDrop)).toEqual([]);
    expect(relay.legs).toHaveLength(2);
    expect(relay.legs[1].claim).toBe(`${hostSession.sid}:${hostSession.key}`);
    expect(relay.sessions).toHaveLength(1);
  });

  it("retires a dial whose grant expired in the queue as indeterminate, then attaches on a fresh grant", async () => {
    const holders = await holdEveryGateSlot();
    const { session, evidence, grants } = buildRelayFixture(
      "host-expired-attach",
      0,
    );
    session.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);
    const queuedAt = Date.now();
    await step(GRANT_LIFETIME_MS + 1_000);
    expect(refusalOffsets(evidence, queuedAt, 0)).toEqual([]);
    expect(grants.count).toBe(1);

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 1, 5_000);
    await step(0);

    expect(refusalOffsets(evidence, queuedAt, 0)).toEqual([]);
    expect(evidence.indeterminates).toBe(1);

    await advanceUntil(() => grants.count === 2, 30_000);
    await advanceUntil(() => session.isReady(), 30_000);

    expect(refusalOffsets(evidence, queuedAt, 0)).toEqual([]);
    expect(grants.count).toBe(2);
  });

  it("retires a claim dial whose grant expired in the queue as indeterminate, then claims again on a fresh grant", async () => {
    const { session, evidence, grants } = buildRelayFixture(
      "host-expired-claim",
      0,
    );
    session.start();
    await advanceUntil(() => session.isReady(), 5_000);
    const hostSession = relay.host();
    expect(grants.count).toBe(1);

    const holders = await holdEveryGateSlot();
    relay.dropLeg(1006, "net");
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);
    const queuedAt = Date.now();
    const reportedAtDrop = evidence.refusals.length;
    const indeterminateAtDrop = evidence.indeterminates;
    await step(GRANT_LIFETIME_MS + 1_000);
    expect(refusalOffsets(evidence, queuedAt, reportedAtDrop)).toEqual([]);
    expect(grants.count).toBe(2);

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 2, 5_000);
    await step(0);

    expect(refusalOffsets(evidence, queuedAt, reportedAtDrop)).toEqual([]);
    expect(evidence.indeterminates).toBe(indeterminateAtDrop + 1);

    await advanceUntil(() => relay.resumes.length === 1, 60_000);
    await advanceUntil(() => session.isReady(), 5_000);

    expect(refusalOffsets(evidence, queuedAt, reportedAtDrop)).toEqual([]);
    expect(grants.count).toBe(3);
    expect(relay.sessions).toHaveLength(1);
    expect(relay.legs[relay.legs.length - 1].claim).toBe(
      `${hostSession.sid}:${hostSession.key}`,
    );
  });

  it("marks a relay constructor failure before open", async () => {
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor() {
          throw new DOMException("Offline", "NetworkError");
        }
      },
    );
    const { session, evidence } = buildRelayFixture("host-offline-client", 0);
    session.start();
    await advanceUntil(() => evidence.refusals.length > 0, 5000);
    expect(evidence.beforeOpen).toBe(1);
  });

  it("keeps retrying after three failures before open and recovers without a press", async () => {
    relay.autoOpen = "fail";
    const { session, evidence } = buildRelayFixture("host-first-contact", 0);
    session.start();
    await advanceUntil(() => evidence.refusals.length >= 3, 30000);
    expect(evidence.beforeOpen).toBe(3);
    relay.autoOpen = "ack";
    await advanceUntil(() => session.isReady(), 30000);
    expect(session.isReady()).toBe(true);
  });

  it("still reports a refusal when an admitted dial on a live grant fails before it opens", async () => {
    relay.autoOpen = "fail";
    const { session, evidence } = buildRelayFixture("host-failed-upgrade", 0);
    session.start();
    await advanceUntil(() => relay.legs.length === 1, 5_000);
    await step(0);

    expect(evidence.refusals).toHaveLength(1);
    expect(evidence.indeterminates).toBe(0);
  });

  it("still reports a refusal when a live leg drops after its grant expired", async () => {
    const { session, evidence } = buildRelayFixture("host-live-leg-drop", 0);
    session.start();
    await advanceUntil(() => session.isReady(), 5_000);

    await step(GRANT_LIFETIME_MS + 1_000);
    expect(session.isReady()).toBe(true);
    const reportedBeforeDrop = evidence.refusals.length;

    relay.dropLeg(1006, "net");
    await step(0);

    expect(
      evidence.refusals.length - reportedBeforeDrop,
    ).toBeGreaterThanOrEqual(1);
  });

  it("still reports a refusal when a claim dial on a fresh grant fails before open, after the first grant expired", async () => {
    const { session, evidence, grants } = buildRelayFixture(
      "host-fresh-claim-fails",
      0,
    );
    session.start();
    await advanceUntil(() => session.isReady(), 5_000);
    await step(GRANT_LIFETIME_MS + 1_000);
    expect(session.isReady()).toBe(true);
    const grantsBeforeDrop = grants.count;

    relay.autoOpen = "fail";
    relay.dropLeg(1006, "net");
    const reportedAtDrop = evidence.refusals.length;
    await advanceUntil(() => relay.legs.length === 2, 5_000);
    await step(0);

    expect(grants.count).toBe(grantsBeforeDrop + 1);
    expect(evidence.beforeOpen).toBe(1);
    expect(evidence.refusals.length).toBeGreaterThan(reportedAtDrop);
  });
  it("retires a dial the relay rejected for an expired grant as indeterminate when the grant took a while to arrive", async () => {
    const holders = await holdEveryGateSlot();
    const { session, evidence, grants } = buildRelayFixture(
      "host-slow-grant-attach",
      SLOW_GRANT_MS,
    );
    session.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 20_000);
    await step(grants.mintedAt[0] + SLOW_RELEASE_MS - Date.now());

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 1, 5_000);
    await step(0);

    expect(evidence.refusals).toEqual([]);
    expect(evidence.indeterminates).toBe(1);

    await advanceUntil(() => grants.count === 2, 60_000);
    await advanceUntil(() => session.isReady(), 60_000);

    expect(evidence.refusals).toEqual([]);
  });

  it("retires a claim dial the relay rejected for an expired grant as indeterminate when the grant took a while to arrive", async () => {
    const { session, evidence, grants } = buildRelayFixture(
      "host-slow-grant-claim",
      SLOW_GRANT_MS,
    );
    session.start();
    await advanceUntil(() => session.isReady(), 20_000);

    const holders = await holdEveryGateSlot();
    relay.dropLeg(1006, "net");
    await advanceUntil(() => hostDialGate.stats().queued === 1, 20_000);
    const reportedAtDrop = evidence.refusals.length;
    const indeterminateAtDrop = evidence.indeterminates;
    await step(grants.mintedAt[1] + SLOW_RELEASE_MS - Date.now());

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 2, 5_000);
    await step(0);

    expect(evidence.refusals).toHaveLength(reportedAtDrop);
    expect(evidence.indeterminates).toBe(indeterminateAtDrop + 1);

    await advanceUntil(() => relay.resumes.length === 1, 120_000);
    await advanceUntil(() => session.isReady(), 60_000);

    expect(evidence.refusals).toHaveLength(reportedAtDrop);
  });

  it("still reports one refusal when a dial on a live grant that took a while to arrive fails before it opens", async () => {
    relay.autoOpen = "fail";
    const holders = await holdEveryGateSlot();
    const { session, evidence, grants } = buildRelayFixture(
      "host-slow-grant-live",
      SLOW_GRANT_MS,
    );
    session.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 20_000);
    await step(grants.mintedAt[0] + SLOW_LIVE_RELEASE_MS - Date.now());

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 1, 5_000);
    await step(0);

    expect(evidence.refusals).toHaveLength(1);
    expect(evidence.indeterminates).toBe(0);
  });

  it("retires a dial the relay rejected for an expired grant as indeterminate when its grant was requested late in a second", async () => {
    const holders = await holdEveryGateSlot();
    const { session, evidence, grants } = buildRelayFixture(
      "host-late-second-attach",
      0,
    );
    await stepToLateInSecond();
    session.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);
    const requestedAt = grants.mintedAt[0];
    expect(requestedAt % 1_000).toBe(LATE_IN_SECOND_MS);
    const expMs = relayExpiryMs(requestedAt);
    expect(expMs + 100).toBeLessThan(requestedAt + GRANT_LIFETIME_MS);
    await step(expMs + 100 - Date.now());

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 1, 5_000);
    await step(0);

    expect(evidence.refusals).toEqual([]);
    expect(evidence.indeterminates).toBe(1);

    await advanceUntil(() => grants.count === 2, 60_000);
    await advanceUntil(() => session.isReady(), 60_000);

    expect(evidence.refusals).toEqual([]);
  });

  it("retires a claim dial the relay rejected for an expired grant as indeterminate when its grant was requested late in a second", async () => {
    const { session, evidence, grants } = buildRelayFixture(
      "host-late-second-claim",
      0,
    );
    session.start();
    await advanceUntil(() => session.isReady(), 20_000);

    const holders = await holdEveryGateSlot();
    await stepToLateInSecond();
    relay.dropLeg(1006, "net");
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);
    const requestedAt = grants.mintedAt[1];
    expect(requestedAt % 1_000).toBe(LATE_IN_SECOND_MS);
    const expMs = relayExpiryMs(requestedAt);
    const reportedAtDrop = evidence.refusals.length;
    const indeterminateAtDrop = evidence.indeterminates;
    await step(expMs + 100 - Date.now());

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 2, 5_000);
    await step(0);

    expect(evidence.refusals).toHaveLength(reportedAtDrop);
    expect(evidence.indeterminates).toBe(indeterminateAtDrop + 1);

    await advanceUntil(() => relay.resumes.length === 1, 120_000);
    await advanceUntil(() => session.isReady(), 60_000);

    expect(evidence.refusals).toHaveLength(reportedAtDrop);
  });

  it("still reports one refusal when a dial on a live grant requested late in a second fails before it opens", async () => {
    relay.autoOpen = "fail";
    const holders = await holdEveryGateSlot();
    const { session, evidence, grants } = buildRelayFixture(
      "host-late-second-live",
      0,
    );
    await stepToLateInSecond();
    session.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);
    const requestedAt = grants.mintedAt[0];
    expect(requestedAt % 1_000).toBe(LATE_IN_SECOND_MS);
    const expMs = relayExpiryMs(requestedAt);
    await step(expMs - 100 - Date.now());

    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.legs.length === 1, 5_000);
    await step(0);

    expect(evidence.refusals).toHaveLength(1);
    expect(evidence.indeterminates).toBe(0);
  });

  it("sends no OPEN when the account switches during a queued attach", async () => {
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    stubGrantEndpoint();
    const holders = await holdEveryGateSlot();
    const view = buildHostTransport(
      "host-switched-attach",
      liveBearer(provider),
      () => true,
    );
    view.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);

    signIn(provider, USER_B, "token-b");
    await step(QUEUED_FOR_MS);
    holders[0].fireClose(1006, "released");
    await untilOpenFrameOrDroppedLeg();

    expect(relay.openBearers).toEqual([]);
    expect(relay.openAuthz).toEqual([]);
    expect(mintAuthorizations).toEqual(["Bearer token-a"]);
    expect(view.isReady()).toBe(false);
    expect(view.isClosed()).toBe(false);
  });

  it("opens with the new token after a same-user re-sign-in during the queued attach", async () => {
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    stubGrantEndpoint();
    const holders = await holdEveryGateSlot();
    const view = buildHostTransport(
      "host-resigned-attach",
      liveBearer(provider),
      () => true,
    );
    view.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);

    signIn(provider, USER_A, "token-a2");
    await step(QUEUED_FOR_MS);
    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.openBearers.length === 1, 5_000);

    expect(mintAuthorizations).toEqual(["Bearer token-a", "Bearer token-a2"]);
    expect(relay.openBearers).toEqual([""]);
    expect(relay.openAuthz).toEqual([
      { v: OPEN_AUTHZ_SESSION_GRANT_VERSION, grant: "host-token-2" },
    ]);
  });

  it("mints no grant and sends no OPEN for another identity when the account switched before the next dial", async () => {
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    stubGrantEndpoint();
    const view = buildHostTransport(
      "host-switched-redial",
      liveBearer(provider),
      () => true,
    );
    view.start();
    await advanceUntil(() => relay.openBearers.length === 1, 5_000);
    expect(relay.openBearers).toEqual([""]);
    expect(relay.openAuthz).toEqual([
      { v: OPEN_AUTHZ_SESSION_GRANT_VERSION, grant: "host-token-1" },
    ]);
    const mintsBeforeSwitch = mintAuthorizations.length;

    signIn(provider, USER_B, "token-b");
    relay.dropLeg(1006, "cut");
    await step(REDIAL_MS + 500);
    await step(REDIAL_MS + 500);

    expect(mintAuthorizations.slice(mintsBeforeSwitch)).not.toContain(
      "Bearer token-b",
    );
    expect(relay.openBearers).toEqual([""]);
    expect(relay.openAuthz).toEqual([
      { v: OPEN_AUTHZ_SESSION_GRANT_VERSION, grant: "host-token-1" },
    ]);
  });

  it("sends no other-identity bearer to the pool when the account switched during the queued attach", async () => {
    relay.autoOpen = "plain";
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const holders = await holdEveryGateSlot();
    const view = buildPoolTransport(liveBearer(provider), () => true);
    view.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);

    signIn(provider, USER_B, "token-b");
    await step(QUEUED_FOR_MS);
    holders[0].fireClose(1006, "released");
    await untilOpenFrameOrDroppedLeg();

    expect(relay.openBearers).not.toContain("token-b");
    expect(view.isReady()).toBe(false);
    expect(view.isClosed()).toBe(false);
  });

  it("opens the pool with the new token after a same-user re-sign-in during the queued attach", async () => {
    relay.autoOpen = "plain";
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const holders = await holdEveryGateSlot();
    const view = buildPoolTransport(liveBearer(provider), () => true);
    view.start();
    await advanceUntil(() => hostDialGate.stats().queued === 1, 5_000);

    signIn(provider, USER_A, "token-a2");
    await step(QUEUED_FOR_MS);
    holders[0].fireClose(1006, "released");
    await advanceUntil(() => relay.openBearers.length === 1, 5_000);

    expect(relay.openBearers).toEqual(["token-a2"]);
  });

  it("sends no verdict of the other user over the relay after the account switched", async () => {
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    stubGrantEndpoint();
    const view = buildHostTransport(
      "host-verdict-switch",
      liveBearer(provider),
      cloudVerdictOf(provider),
    );
    view.start();
    await advanceUntil(() => view.isReady(), 10_000);
    requireContext(provider).setCloudAuthorized(false);
    view.notifyCloudVerdictChanged();
    await advanceUntil(() => relay.verdictUpdates.length === 1, 5_000);
    expect(relay.verdictUpdates).toEqual([false]);

    signIn(provider, USER_B, "token-b");
    view.notifyCloudVerdictChanged();
    await step(REDIAL_MS);

    expect(relay.verdictUpdates.slice(1)).not.toContain(true);
  });

  it("sends no verdict of the other user to the pool after the account switched", async () => {
    relay.autoOpen = "plain";
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const view = buildPoolTransport(
      liveBearer(provider),
      cloudVerdictOf(provider),
    );
    view.start();
    await advanceUntil(() => view.isReady(), 10_000);
    requireContext(provider).setCloudAuthorized(false);
    view.notifyCloudVerdictChanged();
    await advanceUntil(() => relay.verdictUpdates.length === 1, 5_000);
    expect(relay.verdictUpdates).toEqual([false]);

    signIn(provider, USER_B, "token-b");
    view.notifyCloudVerdictChanged();
    await step(REDIAL_MS);

    expect(relay.verdictUpdates.slice(1)).not.toContain(true);
  });

  it("still pushes a same-user demotion and promotion over the relay", async () => {
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    stubGrantEndpoint();
    const view = buildHostTransport(
      "host-verdict-same-user",
      liveBearer(provider),
      cloudVerdictOf(provider),
    );
    view.start();
    await advanceUntil(() => view.isReady(), 10_000);

    requireContext(provider).setCloudAuthorized(false);
    view.notifyCloudVerdictChanged();
    await advanceUntil(() => relay.verdictUpdates.length === 1, 5_000);
    requireContext(provider).setCloudAuthorized(true);
    view.notifyCloudVerdictChanged();
    await advanceUntil(() => relay.verdictUpdates.length === 2, 5_000);

    expect(relay.verdictUpdates).toEqual([false, true]);
  });

  it("still pushes a same-user demotion and promotion to the pool", async () => {
    relay.autoOpen = "plain";
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const view = buildPoolTransport(
      liveBearer(provider),
      cloudVerdictOf(provider),
    );
    view.start();
    await advanceUntil(() => view.isReady(), 10_000);

    requireContext(provider).setCloudAuthorized(false);
    view.notifyCloudVerdictChanged();
    await advanceUntil(() => relay.verdictUpdates.length === 1, 5_000);
    requireContext(provider).setCloudAuthorized(true);
    view.notifyCloudVerdictChanged();
    await advanceUntil(() => relay.verdictUpdates.length === 2, 5_000);

    expect(relay.verdictUpdates).toEqual([false, true]);
  });

  /**
   * The authn attach-grant endpoint with its `heldCall`th request held until
   * `answer`. Call `n` is answered with grant `http-grant-n` and host-only
   * token `host-token-n`.
   */
  function stubGrantEndpointHoldingCall(heldCall: number): {
    readonly calls: () => number;
    readonly answer: () => void;
  } {
    let calls = 0;
    let answer = (): void => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        calls += 1;
        const own = calls;
        if (own === heldCall) await answered;
        const grant = `http-grant-${own}`;
        relay.recordMint(grant, Date.now(), GRANT_LIFETIME_SECONDS);
        return new Response(
          JSON.stringify({
            grant,
            role: "client",
            expires_in: GRANT_LIFETIME_SECONDS,
            session_grant: `host-token-${own}`,
            session_grant_expires_in: GRANT_LIFETIME_SECONDS,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    return { calls: () => calls, answer: () => answer() };
  }

  it("keeps the held host-only token when a relink claim's grant mint answers ok after its session closed", async () => {
    const hostId = "host-claim-late-ok";
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const claimMint = stubGrantEndpointHoldingCall(2);
    const tokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    const view = buildHostTransportWith(
      hostId,
      liveBearer(provider),
      () => true,
      tokens,
    );
    view.start();
    await advanceUntil(() => view.isReady(), 10_000);
    expect(tokens.current(USER_A, hostId)?.token).toBe("host-token-1");

    relay.dropLeg(1006, "net");
    await advanceUntil(() => claimMint.calls() === 2, 10_000);
    const adopt = vi.spyOn(tokens, "adopt");
    const eraReads = vi.spyOn(tokens, "era");
    view.close();
    retireAllRemoteSessions();
    const readsBeforeAnswer = eraReads.mock.calls.length;
    claimMint.answer();
    // The mint re-reads the era once authn answers: the answer has been taken.
    await advanceUntil(
      () => eraReads.mock.calls.length > readsBeforeAnswer,
      5_000,
    );
    await step(0);

    expect(adopt).not.toHaveBeenCalled();
    expect(tokens.current(USER_A, hostId)?.token).toBe("host-token-1");
  });
});
