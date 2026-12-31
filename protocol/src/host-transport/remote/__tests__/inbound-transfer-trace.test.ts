import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { z } from "zod";
import { SERVES_EVERY_INSTALLED_MAJOR } from "../../../framework/capability-manifest";
import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  defineVersionedRpcRegistry,
  type VersionedRpcRegistry,
} from "../../../framework/index";
import { buildStreamManifest } from "../../../framework/stream-compat";
import type { ConnectionManifest } from "../../../framework/ws-protocol";
import { hostStreamRpcRegistry } from "../../../host/registry";
import type { SchemaVersion } from "../../../framework/versioned-stream-rpc";
import { STATE_STREAM_VERSION_UNAVAILABLE } from "../stream-codec";
import {
  SOCKET_KEEPALIVE_PING,
  SOCKET_KEEPALIVE_PONG,
} from "../../../framework/ws-protocol";
import {
  defineStreamRpcContract,
  defineVersionedStreamRpcRegistry,
  type VersionedStreamRpcRegistry,
} from "../../../framework/versioned-stream-rpc";
import {
  BULK_CHUNK_SIZE_BYTES,
  OutboundChunkSource,
  type OutboundMessage,
} from "../../chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  FINE_INBOUND_CREDIT_GRANT_BATCH,
  MuxFrameType,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
} from "../../mux";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
} from "../../stream-websocket";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../../websocket";
import type { PoolSessionAuth } from "../auth";
import {
  REASSEMBLY_PROGRESS_TIMEOUT_MS,
  RECONNECT_INITIAL_BACKOFF_MS,
  SESSION_SILENCE_TIMEOUT_MS,
} from "../config";
import {
  INBOUND_TRANSFER_TRACE_MIN_BYTES,
  InboundTransferTraces,
} from "../inbound-transfer-trace";
import type { IStreamSession } from "../../stream-session";
import { RemoteSession } from "../session";

/**
 * Inbound transfer summaries, driven through a real plain-mux `RemoteSession`:
 * the fake socket's `onmessage` is the only way frames enter, and the session
 * itself calls `ChunkReassembler.accept`.
 *
 * Fake timers invoke a watchdog callback at its own deadline (arm time plus
 * {@link REASSEMBLY_PROGRESS_TIMEOUT_MS}) and only then move `Date.now` to the
 * end of a longer advance. The last chunk of a stalled transfer is therefore
 * accepted 1s after its socket callback, so a following advance of the
 * watchdog delay observes `lastChunkAgeMs` of 21000. Advancing 21000ms after
 * that chunk is already accepted observes 20000, which is the timer's callAt
 * and still inside the inclusive 20s bulk window.
 */

const HOST_ID = "host-9f3c1ab0";
const USER_ID = "user-4b81ee20";
const EMAIL = "ada@example.com";
const ACCOUNT_ID = "acct-77d0c3e1";
const POOL_URL = "wss://pool.test/session";
const STREAM_METHOD = "cursor.subscribe";
const SIBLING_STREAM_ID = 9001;
const SIX_MIB = 6 * 1024 * 1024;

const SECRETS = [HOST_ID, USER_ID, EMAIL, ACCOUNT_ID] as const;

const SUMMARY_FIELDS = [
  "stream",
  "outcome",
  "chunks",
  "wireBytes",
  "plaintextBytes",
  "totalMs",
  "gapP50",
  "gapP95",
  "gapMax",
  "gapOver5s",
  "gapOver20s",
  "waitP50",
  "waitP95",
  "waitMax",
  "decryptP50",
  "decryptP95",
  "decryptMax",
  "inflateP50",
  "inflateP95",
  "inflateMax",
  "dispatchP50",
  "dispatchP95",
  "dispatchMax",
  "creditGrants",
  "creditMaxMs",
  "creditTotalMs",
  "verdict",
  "lastChunkAgeMs",
  "bulkInFinal20s",
  "replacementNoFrame",
  "subscribeQueuedMs",
  "subscribeSentMs",
] as const;

const rpcRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({});

const streamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({
    "cursor.subscribe": {
      1: {
        latestMinor: 0,
        versions: {
          0: {
            contract: defineStreamRpcContract({
              method: STREAM_METHOD,
              schemaVersion: { major: 1, minor: 0 },
              openRequestSchema: z.object({ cursor: z.string().nullable() }),
              serverFrameSchema: z.object({
                kind: z.literal("tick"),
                hasBinaryPayload: z.boolean(),
              }),
              clientFrameSchema: z.object({
                kind: z.literal("noop"),
                hasBinaryPayload: z.literal(false),
              }),
            }),
          },
        },
      },
    },
  });

const HOST_MANIFEST = {
  rpc: {},
  optionalRpc: {},
  stream: buildStreamManifest(streamRegistry, SERVES_EVERY_INSTALLED_MAJOR),
};

type Session = RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>;

const sessions: Session[] = [];

let infoSpy: MockInstance<typeof console.info>;
let warnSpy: MockInstance<typeof console.warn>;
let setTimeoutSpy: MockInstance<typeof globalThis.setTimeout>;

class PlainSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: StreamWebSocketLike["onmessage"] = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  constructor(private readonly peer: PoolPeer) {}

  send(data: string | Uint8Array): void {
    this.peer.onSend(data);
  }

  close(_code: number, _reason: string): void {
    this.onclose?.({ code: 1000, reason: "closed", wasClean: true });
  }
}

/** A pool peer. Mux frames are the production framing, with no reassembler of its own. */
class PoolPeer {
  socket: PlainSocket | null = null;
  readonly subscribeIds: number[] = [];
  /** The stream half of the OPEN_ACK; `null` offers the fixture's own stream method. */
  streamManifest: ConnectionManifest | null = null;
  private readonly seq = new Map<number, number>();

  readonly factory: IStreamWebSocketFactory = {
    create: () => {
      const socket = new PlainSocket(this);
      this.socket = socket;
      // `wireSocket` assigns `onopen` after `create` returns.
      queueMicrotask(() => {
        socket.onopen?.({ type: "open" });
      });
      return socket;
    },
  };

  onSend(data: string | Uint8Array): void {
    if (typeof data === "string") {
      if (data === SOCKET_KEEPALIVE_PING) {
        queueMicrotask(() => {
          this.socket?.onmessage?.({
            type: "text",
            data: SOCKET_KEEPALIVE_PONG,
          });
        });
      }
      return;
    }
    const frame = decodeMuxFrame(data);
    if (frame.type === MuxFrameType.OPEN) {
      queueMicrotask(() => {
        this.deliver(
          this.encodeOne(openAck(this.streamManifest ?? HOST_MANIFEST.stream)),
        );
      });
      return;
    }
    if (frame.type === MuxFrameType.SUBSCRIBE) {
      this.subscribeIds.push(frame.streamId);
    }
  }

  deliver(frame: Uint8Array): void {
    const socket = this.socket;
    if (socket === null) {
      throw new Error("pool socket is not open");
    }
    socket.onmessage?.({ type: "binary", data: frame });
  }

  encode(message: OutboundMessage): EncodedBody {
    const source = new OutboundChunkSource(
      message,
      () => {
        const current = this.seq.get(message.streamId) ?? 0;
        this.seq.set(message.streamId, current + 1);
        return current;
      },
      false,
    );
    const frames: Uint8Array[] = [];
    while (!source.done) {
      frames.push(encodeMuxFrame(source.nextFrame()));
    }
    return { frames, plaintextBytes: source.totalBodyBytes };
  }

  encodeOne(message: OutboundMessage): Uint8Array {
    const encoded = this.encode(message);
    const frame = encoded.frames[0];
    if (frame === undefined || encoded.frames.length !== 1) {
      throw new Error(`expected one frame, got ${encoded.frames.length}`);
    }
    return frame;
  }
}

interface EncodedBody {
  readonly frames: Uint8Array[];
  readonly plaintextBytes: number;
}

function openAck(stream: ConnectionManifest): OutboundMessage {
  return {
    type: MuxFrameType.OPEN_ACK,
    streamId: SESSION_CONTROL_STREAM_ID,
    qos: QosClass.INTERACTIVE,
    json: { manifest: { ...HOST_MANIFEST, stream }, capabilities: [] },
    binary: null,
  };
}

function poolAuth(): PoolSessionAuth {
  const bearer = `Bearer ${EMAIL} ${USER_ID}`;
  const fingerprint = `${USER_ID}:${ACCOUNT_ID}:${EMAIL}`;
  return {
    missingOpenAuthCause: "missing-pool-credential",
    readOpenAuth: () => ({ bearer, fingerprint }),
    readCredentialUpdateBearer: () => bearer,
    currentFingerprint: () => fingerprint,
    revalidateForReconnect: null,
  };
}

function transferLines(): string[] {
  return infoSpy.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.includes("inbound transfer"));
}

function reassemblyArmCount(): number {
  return setTimeoutSpy.mock.calls.filter(
    (call) => call[1] === REASSEMBLY_PROGRESS_TIMEOUT_MS,
  ).length;
}

function sentTotals(frames: readonly Uint8Array[]): {
  wireBytes: number;
  plaintextBytes: number;
} {
  let wireBytes = 0;
  let plaintextBytes = 0;
  for (const frame of frames) {
    wireBytes += frame.byteLength;
    plaintextBytes += decodeMuxFrame(frame).binary?.byteLength ?? 0;
  }
  return { wireBytes, plaintextBytes };
}

async function microtasks(turns: number): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await Promise.resolve();
  }
}

/**
 * The credit pump is queued while these inbound continuations run, so one
 * turn accepts every frame delivered so far and does not send the CREDIT yet.
 */
async function acceptQueuedFrames(): Promise<void> {
  await Promise.resolve();
}

function deliverAll(peer: PoolPeer, frames: readonly Uint8Array[]): void {
  for (const frame of frames) {
    peer.deliver(frame);
  }
}

/** Grants a session-wide bulk counter would record for each message, in order. */
function grantsFor(frameCounts: readonly number[]): number[] {
  let consumed = 0;
  const grants: number[] = [];
  for (const count of frameCounts) {
    let got = 0;
    for (let index = 0; index < count; index += 1) {
      consumed += 1;
      if (consumed >= FINE_INBOUND_CREDIT_GRANT_BATCH) {
        got += 1;
        consumed = 0;
      }
    }
    grants.push(got);
  }
  return grants;
}

async function until(done: () => boolean, label: string): Promise<void> {
  for (let turn = 0; turn < 80; turn += 1) {
    if (done()) {
      return;
    }
    await Promise.resolve();
  }
  const warns = warnSpy.mock.calls.map((call) => String(call[0])).join("\n");
  throw new Error(`${label}\n${warns}`);
}

function parseSummary(line: string): Record<string, string> {
  const marker = "inbound transfer ";
  const at = line.indexOf(marker);
  expect(at, line).toBeGreaterThanOrEqual(0);
  const fields: Record<string, string> = {};
  for (const part of line.slice(at + marker.length).split(" ")) {
    const eq = part.indexOf("=");
    expect(eq, line).toBeGreaterThan(0);
    fields[part.slice(0, eq)] = part.slice(eq + 1);
  }
  for (const name of SUMMARY_FIELDS) {
    expect(fields, line).toHaveProperty(name);
  }
  expect(fields.stream, line).toMatch(/^cursor\.subscribe#\d+$/);
  for (const secret of SECRETS) {
    expect(line.includes(secret), line).toBe(false);
  }
  return fields;
}

function numeric(fields: Record<string, string>, name: string): number {
  const value = Number(fields[name]);
  expect(Number.isFinite(value), `${name}=${fields[name]}`).toBe(true);
  return value;
}

function summaryForChunks(lines: readonly string[], chunks: number): string {
  const found = lines.find(
    (line) => numeric(parseSummary(line), "chunks") === chunks,
  );
  expect(found, lines.join("\n")).toBeTypeOf("string");
  if (found === undefined) {
    throw new Error(`missing summary with chunks=${chunks}`);
  }
  return found;
}

async function openReady(): Promise<{ session: Session; peer: PoolPeer }> {
  const peer = new PoolPeer();
  let nextRequestId = 0;
  const session: Session = new RemoteSession({
    hostId: HOST_ID,
    showsNobodySignedIn: false,
    poolUrl: POOL_URL,
    auth: poolAuth(),
    clock: null,
    rpcRegistry,
    streamRegistry,
    webSocketFactory: peer.factory,
    requestId: () => `req-${(nextRequestId += 1)}`,
    evidence: null,
    onNegotiatedMethods: null,
    servedStreamMajors: SERVES_EVERY_INSTALLED_MAJOR,
    unaryResponseMs: 30_000,
    clientIdentity: {
      kind: "desktop",
      compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
      appVersion: "1.0.0-test",
    },
    livenessProbe: null,
  });
  sessions.push(session);
  session.subscribe(STREAM_METHOD, { cursor: null });
  await until(
    () => session.isReady() && peer.subscribeIds.length === 1,
    "pool session did not become ready",
  );
  return { session, peer };
}

function streamFrame(streamId: number, binary: Uint8Array): OutboundMessage {
  return {
    type: MuxFrameType.STREAM_FRAME,
    streamId,
    qos: QosClass.BULK,
    json: { kind: "tick", hasBinaryPayload: binary.byteLength > 0 },
    binary,
  };
}

/**
 * Accepts `frame` 1s after its socket callback, then advances the reassembly
 * watchdog's own delay. The callback therefore sees an age of 21000ms, and
 * the stalled stream's own chunk is already outside the 20s bulk window.
 */
async function stallPastLastChunk(
  peer: PoolPeer,
  frame: Uint8Array,
  siblingBulk: boolean,
): Promise<void> {
  const arms = reassemblyArmCount();
  peer.deliver(frame);
  vi.advanceTimersByTime(1_000);
  await microtasks(20);
  expect(reassemblyArmCount()).toBeGreaterThan(arms);
  if (siblingBulk) {
    peer.deliver(
      peer.encodeOne(streamFrame(SIBLING_STREAM_ID, new Uint8Array(0))),
    );
    await microtasks(20);
  }
  await vi.advanceTimersByTimeAsync(REASSEMBLY_PROGRESS_TIMEOUT_MS);
}

async function incompleteStall(siblingBulk: boolean): Promise<{
  session: Session;
  peer: PoolPeer;
  line: string;
  delivered: Uint8Array[];
}> {
  const opened = await openReady();
  const streamId = opened.peer.subscribeIds[0];
  if (streamId === undefined) {
    throw new Error("missing subscribe id");
  }
  const encoded = opened.peer.encode(
    streamFrame(streamId, new Uint8Array(2 * BULK_CHUNK_SIZE_BYTES + 1)),
  );
  expect(encoded.frames.length).toBeGreaterThan(2);
  const delivered = encoded.frames.slice(0, -1);
  for (const frame of delivered.slice(0, -1)) {
    opened.peer.deliver(frame);
  }
  await microtasks(20);
  const last = delivered[delivered.length - 1];
  if (last === undefined) {
    throw new Error("missing last delivered chunk");
  }
  await stallPastLastChunk(opened.peer, last, siblingBulk);
  await until(
    () => transferLines().length === 1,
    "stalled transfer did not log one summary",
  );
  const line = transferLines()[0];
  if (line === undefined) {
    throw new Error("missing stalled summary");
  }
  return { ...opened, line, delivered };
}

describe("inbound transfer summaries", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
  });

  afterEach(() => {
    for (const session of sessions.splice(0)) {
      session.close();
    }
    // The setTimeout spy wraps the fake clock's timer: restoring it after the
    // clock is uninstalled would put that dead timer back on the global.
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("logs one complete summary for a chunked body of at least 6 MiB", async () => {
    const { session, peer } = await openReady();
    const streamId = peer.subscribeIds[0];
    if (streamId === undefined) {
      throw new Error("missing subscribe id");
    }
    const encoded = peer.encode(streamFrame(streamId, new Uint8Array(SIX_MIB)));
    expect(encoded.plaintextBytes).toBeGreaterThanOrEqual(SIX_MIB);
    expect(encoded.frames.length).toBeGreaterThan(
      INBOUND_TRANSFER_TRACE_MIN_BYTES / BULK_CHUNK_SIZE_BYTES,
    );
    const crossing = INBOUND_TRANSFER_TRACE_MIN_BYTES / BULK_CHUNK_SIZE_BYTES;
    for (const frame of encoded.frames.slice(0, crossing)) {
      peer.deliver(frame);
    }
    await until(
      () => session.inboundPerChunkRecordCountForTests() === 1,
      "the chunk that crossed 4 MiB did not retain a per-chunk record",
    );
    expect(transferLines()).toEqual([]);

    for (const frame of encoded.frames.slice(crossing)) {
      peer.deliver(frame);
    }
    await until(
      () => transferLines().length === 1,
      "completed transfer did not log one summary",
    );
    const line = transferLines()[0];
    if (line === undefined) {
      throw new Error("missing complete summary");
    }
    const fields = parseSummary(line);
    expect(fields.outcome, line).toBe("complete");
    expect(fields.verdict, line).toBe("complete");
    expect(fields.stream, line).toBe(`${STREAM_METHOD}#${streamId}`);
    const totals = sentTotals(encoded.frames);
    expect(totals.plaintextBytes).toBe(encoded.plaintextBytes);
    expect(numeric(fields, "chunks"), line).toBe(encoded.frames.length);
    expect(numeric(fields, "wireBytes"), line).toBe(totals.wireBytes);
    expect(numeric(fields, "plaintextBytes"), line).toBe(
      encoded.plaintextBytes,
    );
    expect(session.inboundPerChunkRecordCountForTests()).toBe(0);
  });

  it("logs a reassembly stall 21000ms after the last chunk, and bulkInFinal20s only for another stream", async () => {
    expect(REASSEMBLY_PROGRESS_TIMEOUT_MS).toBe(SESSION_SILENCE_TIMEOUT_MS);

    const quiet = await incompleteStall(false);
    const quietFields = parseSummary(quiet.line);
    const quietTotals = sentTotals(quiet.delivered);
    expect(quietFields.outcome, quiet.line).toBe("abandoned");
    expect(quietFields.verdict, quiet.line).toBe("reassembly-stalled");
    expect(numeric(quietFields, "lastChunkAgeMs"), quiet.line).toBe(21_000);
    expect(numeric(quietFields, "gapOver20s"), quiet.line).toBe(0);
    expect(numeric(quietFields, "bulkInFinal20s"), quiet.line).toBe(0);
    expect(numeric(quietFields, "chunks"), quiet.line).toBe(
      quiet.delivered.length,
    );
    expect(numeric(quietFields, "wireBytes"), quiet.line).toBe(
      quietTotals.wireBytes,
    );
    expect(numeric(quietFields, "plaintextBytes"), quiet.line).toBe(
      quietTotals.plaintextBytes,
    );
    expect(
      warnSpy.mock.calls
        .map((call) => String(call[0]))
        .some(
          (line) =>
            line.includes(HOST_ID) &&
            line.includes("made no reassembly progress"),
        ),
    ).toBe(true);
    quiet.session.close();
    infoSpy.mockClear();
    warnSpy.mockClear();

    const busy = await incompleteStall(true);
    const busyFields = parseSummary(busy.line);
    expect(busyFields.verdict, busy.line).toBe("reassembly-stalled");
    expect(numeric(busyFields, "lastChunkAgeMs"), busy.line).toBe(21_000);
    expect(numeric(busyFields, "gapOver20s"), busy.line).toBe(0);
    expect(numeric(busyFields, "bulkInFinal20s"), busy.line).toBe(1);
    expect(numeric(busyFields, "chunks"), busy.line).toBe(
      busy.delivered.length,
    );
  });

  it("logs the replacement stream's own zero-chunk stall after the reopen backoff", async () => {
    const stalled = await incompleteStall(false);
    const originalId = stalled.peer.subscribeIds[0];
    expect(originalId).toBeTypeOf("number");
    const armsAtStall = reassemblyArmCount();
    await vi.advanceTimersByTimeAsync(RECONNECT_INITIAL_BACKOFF_MS);
    await until(
      () => stalled.peer.subscribeIds.length >= 2,
      "replacement SUBSCRIBE was not sent",
    );
    expect(reassemblyArmCount()).toBeGreaterThan(armsAtStall);
    const replacementId = stalled.peer.subscribeIds[1];
    expect(replacementId).toBeTypeOf("number");
    expect(replacementId).not.toBe(originalId);

    await vi.advanceTimersByTimeAsync(21_000);
    await until(
      () => transferLines().length === 2,
      "replacement stall did not log its own summary",
    );
    const lines = transferLines();
    const original = parseSummary(
      lines.find((line) =>
        line.includes(`stream=${STREAM_METHOD}#${originalId}`),
      ) ?? "",
    );
    const replacement = parseSummary(
      lines.find((line) =>
        line.includes(`stream=${STREAM_METHOD}#${replacementId}`),
      ) ?? "",
    );
    expect(numeric(original, "chunks"), lines.join("\n")).toBeGreaterThan(0);
    expect(original.verdict).toBe("reassembly-stalled");
    expect(numeric(replacement, "chunks"), lines.join("\n")).toBe(0);
    expect(replacement.verdict).toBe("reassembly-stalled");
    expect(numeric(replacement, "replacementNoFrame")).toBe(1);
    const queued = numeric(replacement, "subscribeQueuedMs");
    const sent = numeric(replacement, "subscribeSentMs");
    expect(queued).toBeGreaterThanOrEqual(0);
    expect(queued).toBeLessThanOrEqual(RECONNECT_INITIAL_BACKOFF_MS);
    expect(sent).toBeGreaterThanOrEqual(queued);
  });

  it("records nothing and logs nothing for a chunked body that stays under 4 MiB", async () => {
    const { session, peer } = await openReady();
    const streamId = peer.subscribeIds[0];
    if (streamId === undefined) {
      throw new Error("missing subscribe id");
    }
    const encoded = peer.encode(
      streamFrame(streamId, new Uint8Array(BULK_CHUNK_SIZE_BYTES + 1)),
    );
    expect(encoded.frames.length).toBeGreaterThan(1);
    expect(encoded.plaintextBytes).toBeLessThan(
      INBOUND_TRANSFER_TRACE_MIN_BYTES,
    );

    const first = encoded.frames[0];
    if (first === undefined) {
      throw new Error("missing first chunk");
    }
    peer.deliver(first);
    await microtasks(20);
    expect(session.inboundPerChunkRecordCountForTests()).toBe(0);
    expect(transferLines()).toEqual([]);

    for (const frame of encoded.frames.slice(1)) {
      peer.deliver(frame);
    }
    await microtasks(20);
    expect(session.inboundPerChunkRecordCountForTests()).toBe(0);
    expect(transferLines()).toEqual([]);
  });

  it("logs a second message on the same stream with its own counters while the first credit is unsent", async () => {
    const { peer } = await openReady();
    const streamId = peer.subscribeIds[0];
    if (streamId === undefined) {
      throw new Error("missing subscribe id");
    }
    const first = peer.encode(streamFrame(streamId, new Uint8Array(SIX_MIB)));
    const second = peer.encode(
      streamFrame(streamId, new Uint8Array(INBOUND_TRANSFER_TRACE_MIN_BYTES)),
    );
    expect(first.frames.length).toBeGreaterThan(
      FINE_INBOUND_CREDIT_GRANT_BATCH,
    );
    expect(second.frames.length).toBeGreaterThan(
      FINE_INBOUND_CREDIT_GRANT_BATCH,
    );
    expect(second.plaintextBytes).not.toBe(first.plaintextBytes);
    const grantCounts = grantsFor([first.frames.length, second.frames.length]);
    const firstGrants = grantCounts[0];
    const secondGrants = grantCounts[1];
    if (firstGrants === undefined || secondGrants === undefined) {
      throw new Error("missing grant counts");
    }
    expect(firstGrants).toBeGreaterThan(0);
    expect(secondGrants).toBeGreaterThan(0);

    deliverAll(peer, first.frames);
    deliverAll(peer, second.frames);
    await acceptQueuedFrames();
    await until(
      () => transferLines().length === 2,
      "two messages on one stream did not log two summaries",
    );
    expect(transferLines()).toHaveLength(2);

    const firstLine = summaryForChunks(transferLines(), first.frames.length);
    const secondLine = summaryForChunks(transferLines(), second.frames.length);
    expect(parseSummary(firstLine).verdict).toBe("complete");
    expect(parseSummary(secondLine).verdict).toBe("complete");
    expect(parseSummary(firstLine).outcome).toBe("complete");
    expect(parseSummary(secondLine).outcome).toBe("complete");
    expect(parseSummary(firstLine).stream).toBe(`${STREAM_METHOD}#${streamId}`);
    expect(parseSummary(secondLine).stream).toBe(
      `${STREAM_METHOD}#${streamId}`,
    );
    expect(numeric(parseSummary(firstLine), "wireBytes")).toBe(
      sentTotals(first.frames).wireBytes,
    );
    expect(numeric(parseSummary(secondLine), "wireBytes")).toBe(
      sentTotals(second.frames).wireBytes,
    );
    expect(numeric(parseSummary(firstLine), "plaintextBytes")).toBe(
      first.plaintextBytes,
    );
    expect(numeric(parseSummary(secondLine), "plaintextBytes")).toBe(
      second.plaintextBytes,
    );
    expect(numeric(parseSummary(firstLine), "creditGrants")).toBe(firstGrants);
    expect(numeric(parseSummary(secondLine), "creditGrants")).toBe(
      secondGrants,
    );
  });

  it("logs the stalled second message while the first credit is still unsent", async () => {
    const { peer } = await openReady();
    const streamId = peer.subscribeIds[0];
    if (streamId === undefined) {
      throw new Error("missing subscribe id");
    }
    const first = peer.encode(streamFrame(streamId, new Uint8Array(SIX_MIB)));
    const second = peer.encode(
      streamFrame(streamId, new Uint8Array(2 * BULK_CHUNK_SIZE_BYTES + 1)),
    );
    expect(second.frames.length).toBeGreaterThan(2);
    const partial = second.frames.slice(0, 2);
    expect(first.frames.length).toBeGreaterThan(
      FINE_INBOUND_CREDIT_GRANT_BATCH,
    );

    deliverAll(peer, first.frames);
    deliverAll(peer, partial);
    await acceptQueuedFrames();
    // Frames are accepted and the first message is still waiting on its
    // credit send. Pongs have to be answered before the stall advance, or
    // the pool keepalive tears the session down ahead of the watchdog.
    expect(transferLines()).toEqual([]);

    await until(
      () => transferLines().length === 1,
      "the completed message did not log while its credit was sent",
    );
    await vi.advanceTimersByTimeAsync(REASSEMBLY_PROGRESS_TIMEOUT_MS);
    await until(
      () => transferLines().length === 2,
      "the stalled second message did not log its own summary",
    );

    const stalled = summaryForChunks(transferLines(), partial.length);
    const completed = summaryForChunks(transferLines(), first.frames.length);
    const stalledFields = parseSummary(stalled);
    const completedFields = parseSummary(completed);
    expect(stalledFields.verdict).toBe("reassembly-stalled");
    expect(stalledFields.outcome).toBe("abandoned");
    expect(numeric(stalledFields, "wireBytes")).toBe(
      sentTotals(partial).wireBytes,
    );
    expect(numeric(stalledFields, "plaintextBytes")).toBe(
      sentTotals(partial).plaintextBytes,
    );
    expect(completedFields.verdict).toBe("complete");
    expect(numeric(completedFields, "plaintextBytes")).toBe(
      first.plaintextBytes,
    );
    expect(numeric(completedFields, "wireBytes")).toBe(
      sentTotals(first.frames).wireBytes,
    );
    const firstGrants = grantsFor([first.frames.length])[0];
    if (firstGrants === undefined) {
      throw new Error("missing grant count");
    }
    expect(numeric(completedFields, "creditGrants")).toBe(firstGrants);
  });

  it("a caller close of the next message is not hidden by the completed message", async () => {
    const { session, peer } = await openReady();
    const streamId = peer.subscribeIds[0];
    if (streamId === undefined) {
      throw new Error("missing subscribe id");
    }
    const first = peer.encode(streamFrame(streamId, new Uint8Array(SIX_MIB)));
    const second = peer.encode(
      streamFrame(streamId, new Uint8Array(INBOUND_TRANSFER_TRACE_MIN_BYTES)),
    );
    const partial = second.frames.slice(0, -1);
    expect(partial.length).toBeGreaterThan(FINE_INBOUND_CREDIT_GRANT_BATCH);
    const partialTotals = sentTotals(partial);

    deliverAll(peer, first.frames);
    deliverAll(peer, partial);
    await acceptQueuedFrames();
    expect(transferLines()).toEqual([]);

    session.closeStream(streamId, "caller");
    await until(
      () =>
        transferLines().some((line) => parseSummary(line).verdict === "close"),
      "caller close of the second message logged no summary",
    );

    const closed = transferLines().find(
      (line) => parseSummary(line).verdict === "close",
    );
    if (closed === undefined) {
      throw new Error("missing close summary");
    }
    const closedFields = parseSummary(closed);
    expect(closedFields.outcome).toBe("abandoned");
    expect(numeric(closedFields, "chunks")).toBe(partial.length);
    expect(numeric(closedFields, "wireBytes")).toBe(partialTotals.wireBytes);
    expect(numeric(closedFields, "plaintextBytes")).toBe(
      partialTotals.plaintextBytes,
    );
    expect(closedFields.stream).toBe(`${STREAM_METHOD}#${streamId}`);

    await until(
      () => transferLines().length >= 2,
      "the completed message logged no summary after the close",
    );
    const completed = summaryForChunks(transferLines(), first.frames.length);
    const completedFields = parseSummary(completed);
    expect(completedFields.verdict).toBe("complete");
    expect(numeric(completedFields, "plaintextBytes")).toBe(
      first.plaintextBytes,
    );
    expect(numeric(completedFields, "wireBytes")).toBe(
      sentTotals(first.frames).wireBytes,
    );
  });

  it("names the stream as method and id, with no host, user, email, or account id", async () => {
    const stalled = await incompleteStall(false);
    const streamId = stalled.peer.subscribeIds[0];
    const fields = parseSummary(stalled.line);
    expect(fields.stream, stalled.line).toBe(`${STREAM_METHOD}#${streamId}`);
    expect(stalled.line.startsWith("[remote-session] inbound transfer ")).toBe(
      true,
    );
  });

  describe("the pool's stream floor on epic.state.subscribe", () => {
    const STATE = "epic.state.subscribe";
    const stateRegistry: VersionedStreamRpcRegistry =
      defineVersionedStreamRpcRegistry({
        [STATE]: hostStreamRpcRegistry[STATE],
      });

    /** A dual-major pool whose lower line reaches only 1.3. */
    async function openState(floor: SchemaVersion): Promise<{
      session: Session;
      peer: PoolPeer;
      stream: IStreamSession;
      code: { value: string | null };
    }> {
      const peer = new PoolPeer();
      peer.streamManifest = {
        [STATE]: {
          ...buildStreamManifest(stateRegistry, SERVES_EVERY_INSTALLED_MAJOR)[
            STATE
          ],
          nonCanonicalVersions: [{ major: 1, minor: 3 }],
        },
      };
      let nextRequestId = 0;
      const session: Session = new RemoteSession({
        hostId: HOST_ID,
        showsNobodySignedIn: false,
        poolUrl: POOL_URL,
        auth: poolAuth(),
        minimumStreamVersions: new Map([[STATE, floor]]),
        clock: null,
        rpcRegistry,
        streamRegistry: stateRegistry,
        webSocketFactory: peer.factory,
        requestId: () => `req-${(nextRequestId += 1)}`,
        evidence: null,
        onNegotiatedMethods: null,
        servedStreamMajors: SERVES_EVERY_INSTALLED_MAJOR,
        unaryResponseMs: 30_000,
        clientIdentity: {
          kind: "desktop",
          compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
          appVersion: "1.0.0-test",
        },
        livenessProbe: null,
      });
      sessions.push(session);
      const code: { value: string | null } = { value: null };
      const stream = session.subscribeWithParamsProviderAtVersion(
        STATE,
        { major: 1, minor: 0 },
        () => ({ epicId: "task-a", resume: null }),
      );
      stream.onStatusChange((status, reason) => {
        if (status === "closed" && reason?.kind === "fatalError") {
          code.value = reason.details.code;
        }
      });
      await until(
        () => peer.subscribeIds.length === 1 || code.value !== null,
        "pool state stream neither subscribed nor was refused",
      );
      return { session, peer, stream, code };
    }

    it("refuses with no SUBSCRIBE when the host's line meets the minimum but not the pool floor", async () => {
      const { peer, code } = await openState({ major: 1, minor: 5 });

      expect(code.value).toBe(STATE_STREAM_VERSION_UNAVAILABLE);
      expect(peer.subscribeIds).toEqual([]);
    });

    it("subscribes when the same offer meets the pool floor", async () => {
      const { peer, stream, code } = await openState({ major: 1, minor: 3 });

      expect(code.value).toBeNull();
      expect(peer.subscribeIds).toHaveLength(1);
      expect(stream.getNegotiatedSchemaVersion()).toEqual({
        major: 1,
        minor: 3,
      });
    });
  });
});

describe("inbound transfer summary held for its credit send", () => {
  it("does not count bulk traffic that arrives after the transfer ended", () => {
    const traces = new InboundTransferTraces();
    traces.noteBulk(1_000);
    traces.noteChunk({
      streamId: 7,
      method: "cursor.subscribe",
      socketAtMs: 1_000,
      wireBytes: 64,
      plaintextBytes: 64,
      waitMs: 0,
      decryptMs: 0,
      inflateMs: 0,
    });
    traces.noteCreditQueued(7, 1_000);
    expect(traces.finish(7, "reassembly-stalled", 22_000)).toBeNull();

    traces.noteBulk(23_000);
    expect(traces.noteCreditSent(23_500)).toBe(7);
    const line = traces.takeReadyLine(7);

    expect(line).not.toBeNull();
    const fields = parseSummary(line ?? "");
    expect(numeric(fields, "lastChunkAgeMs")).toBe(21_000);
    expect(numeric(fields, "bulkInFinal20s")).toBe(0);
  });
});
