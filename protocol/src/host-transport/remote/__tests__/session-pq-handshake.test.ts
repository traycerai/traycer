import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  CLIENT_REAUTH_INTERVAL_MS,
  CLIENT_REAUTH_JITTER_MS,
  NOISE_HANDSHAKE_TIMEOUT_MS,
  RECONNECT_MAX_BACKOFF_MS,
  SESSION_OPEN_ACK_TIMEOUT_MS,
} from "../config";
import {
  createResponderHandshake,
  createResponderHandshakeV2,
  generateStaticKeyPair,
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  type NoiseKeyPair,
} from "../../../crypto/noise";
import {
  generateXWingKeyPair,
  PqKeyError,
  xwingDecapsulate,
  type XWingKeyPair,
} from "../../../crypto/pq";
import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  defineFloorAwareVersionedRpcRegistry,
} from "../../../framework/index";
import { defineVersionedStreamRpcRegistry } from "../../../framework/versioned-stream-rpc";
import { NOISE_PROLOGUE } from "../../mux";
import type {
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../../stream-websocket";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../../websocket";
import {
  HOST_HAS_PQ_KEY_FATAL_CODE,
  HostHasPqKeyError,
  NoiseChannel,
} from "../noise-channel";
import { RemoteSession } from "../session";
import {
  lowOrderX25519Cases,
  outOfRangeCoefficientKeys,
  xwingKeyWithMlKemHalf,
} from "../../../crypto/pq/__tests__/negative-vectors";
import { countWebCrypto, settleNoise } from "./web-crypto-completion-fixture";

/** The app side of the hybrid handshake and of a host that announces its key. */

const EMPTY = new Uint8Array(0);

/** The digest a host announces, computed apart from the code under test. */
function digestOf(pqPublicKey: Uint8Array): Uint8Array {
  return new Uint8Array(
    createHash("sha256")
      .update("traycer-pq-key-digest-v1")
      .update(pqPublicKey)
      .digest(),
  );
}

/** An NK responder's message 1 for `msg0`, carrying `payload`. */
async function nkReply(
  keys: NoiseKeyPair,
  msg0: Uint8Array,
  payload: Uint8Array,
): Promise<Uint8Array> {
  const responder = await createResponderHandshake(keys, NOISE_PROLOGUE);
  await responder.readMessage(msg0);
  return responder.writeMessage(payload);
}

describe("NoiseChannel given no K", () => {
  async function begun(): Promise<{
    readonly keys: NoiseKeyPair;
    readonly channel: NoiseChannel;
    readonly msg0: Uint8Array;
  }> {
    const keys = generateStaticKeyPair();
    const channel = await NoiseChannel.begin(keys.publicKey, null);
    return { keys, channel, msg0: await channel.writeInitiatorMessage() };
  }

  it("rejects an 80-byte message 1 with the host's key digest and no session", async () => {
    const { keys, channel, msg0 } = await begun();
    const digest = digestOf(generateXWingKeyPair().publicKey);
    const msg1 = await nkReply(keys, msg0, digest);

    const failure = await channel.readResponderMessage(msg1).then(
      () => null,
      (error: unknown) => error,
    );

    expect(msg1).toHaveLength(80);
    expect(failure).toBeInstanceOf(HostHasPqKeyError);
    expect(failure).toMatchObject({ keyDigest: digest });
    expect(channel.noiseSuite()).toBeNull();
  });

  it("establishes NK on a 48-byte message 1", async () => {
    const { keys, channel, msg0 } = await begun();

    await channel.readResponderMessage(await nkReply(keys, msg0, EMPTY));

    expect(channel.noiseSuite()).toBe(NOISE_SUITE_V1);
  });

  // A payload that would authenticate: only the length check refuses it.
  it.each([31, 33])(
    "refuses an authenticated message 1 with a %i-byte payload",
    async (length) => {
      const { keys, channel, msg0 } = await begun();
      const msg1 = await nkReply(keys, msg0, new Uint8Array(length));

      await expect(channel.readResponderMessage(msg1)).rejects.toThrow(
        `a handshake message 1 of ${msg1.length} bytes is refused`,
      );
      expect(channel.isEstablished()).toBe(false);
    },
  );

  it.each([47, 49])("refuses a message 1 of %i bytes", async (length) => {
    const { channel } = await begun();

    await expect(
      channel.readResponderMessage(new Uint8Array(length)),
    ).rejects.toThrow(`a handshake message 1 of ${length} bytes is refused`);
  });
});

// ---- Through RemoteSession ------------------------------------------------ //

class FakeSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sent: Uint8Array[] = [];
  /** Text frames the session sent, keepalive pings excluded. */
  readonly texts: string[] = [];
  private readonly waiters: (() => void)[] = [];
  readonly closed = Promise.withResolvers<void>();

  send(data: string | Uint8Array): void {
    if (typeof data === "string") {
      if (data === "relay-ping") {
        queueMicrotask(() => {
          this.onmessage?.({ type: "text", data: "relay-pong" });
        });
      } else {
        this.texts.push(data);
      }
      return;
    }
    this.sent.push(data);
    for (const wake of this.waiters.splice(0)) wake();
  }

  close(): void {
    this.closed.resolve();
  }

  async binary(index: number): Promise<Uint8Array> {
    while (this.sent.length <= index) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    return this.sent[index];
  }

  control(type: "host_detached" | "host_attached"): void {
    this.onmessage?.({ type: "text", data: JSON.stringify({ type }) });
  }

  deliver(data: Uint8Array): void {
    this.onmessage?.({ type: "binary", data });
  }
}

/** What the relay does on a new leg ahead of its `attach_ack`. */
let beforeAttachAck: (socket: FakeSocket) => void = () => undefined;

const sessions: { close(): void }[] = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  beforeAttachAck = () => undefined;
  vi.restoreAllMocks();
});

const rpcRegistry = defineFloorAwareVersionedRpcRegistry([] as const, {});
const streamRegistry = defineVersionedStreamRpcRegistry({});

interface Started {
  readonly session: RemoteSession<typeof rpcRegistry, typeof streamRegistry>;
  readonly sockets: FakeSocket[];
  /** Each digest reported, with the session's fatal code at that moment. */
  readonly digests: {
    readonly digest: Uint8Array;
    readonly fatalAtReport: string | null;
  }[];
  /** The first socket, once the session dialed it. */
  readonly socket: Promise<FakeSocket>;
  /** The socket of dial `index` (from 0), once the session made it. */
  readonly socketAt: (index: number) => Promise<FakeSocket>;
}

/** A session not yet started. Throws as the constructor does. */
function newSession(
  hostStaticPublicKey: Uint8Array,
  hostStaticPqPublicKey: Uint8Array | null,
  beforeSocket: () => void,
  onDigest: () => void,
  onGrant: () => void,
): Started {
  const sockets: FakeSocket[] = [];
  const dials: PromiseWithResolvers<FakeSocket>[] = [];
  const dial = (index: number): PromiseWithResolvers<FakeSocket> =>
    (dials[index] ??= Promise.withResolvers<FakeSocket>());
  const digests: Started["digests"] = [];
  const session: Started["session"] = new RemoteSession({
    hostId: "host-pq",
    showsNobodySignedIn: false,
    attachBaseUrl: "wss://relay.test/attach",
    hostStaticPublicKey,
    hostStaticPqPublicKey,
    onHostPqKeyDigest: (digest) => {
      digests.push({
        digest,
        fatalAtReport: session.terminalFatal()?.code ?? null,
      });
      onDigest();
    },
    grantProvider: () => {
      onGrant();
      return Promise.resolve({
        kind: "ok",
        grant: { grant: "grant-jws", expiresInSeconds: 300 },
      });
    },
    auth: {
      missingOpenAuthCause: "missing-host-credential",
      readOpenAuth: () => ({
        bearer: "bearer",
        authz: null,
        fingerprint: "bearer",
      }),
      readCredentialUpdateBearer: () => "bearer",
      currentFingerprint: () => "bearer",
      revalidateForReconnect: null,
    },
    clock: null,
    rpcRegistry,
    streamRegistry,
    webSocketFactory: {
      create: () => {
        beforeSocket();
        const socket = new FakeSocket();
        sockets.push(socket);
        dial(sockets.length - 1).resolve(socket);
        queueMicrotask(() => {
          socket.onopen?.({ type: "open" });
          beforeAttachAck(socket);
          socket.onmessage?.({
            type: "text",
            data: JSON.stringify({
              type: "attach_ack",
              role: "client",
              sid: 1,
            }),
          });
        });
        return socket;
      },
    },
    requestId: () => "request-1",
    evidence: null,
    onNegotiatedMethods: null,
    onNegotiatedStreamMethodVersions: () => undefined,
    servedStreamMajors: {},
    unaryResponseMs: 30_000,
    clientIdentity: {
      kind: "desktop",
      compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
      appVersion: "0.0.0-test",
    },
    livenessProbe: null,
  });
  sessions.push(session);
  return {
    session,
    sockets,
    digests,
    socket: dial(0).promise,
    socketAt: (index) => dial(index).promise,
  };
}

function startSession(
  hostStaticPublicKey: Uint8Array,
  hostStaticPqPublicKey: Uint8Array | null,
  beforeSocket: () => void,
  onDigest: () => void,
): Started {
  const started = newSession(
    hostStaticPublicKey,
    hostStaticPqPublicKey,
    beforeSocket,
    onDigest,
    () => undefined,
  );
  started.session.start();
  return started;
}

describe("RemoteSession and the hybrid handshake", () => {
  async function answerHybrid(
    keys: NoiseKeyPair,
    pq: XWingKeyPair,
    msg0: Uint8Array,
  ): Promise<Uint8Array> {
    const responder = await createResponderHandshakeV2(
      keys,
      {
        publicKey: pq.publicKey,
        decapsulate: (ciphertext) =>
          Promise.resolve(xwingDecapsulate(pq.seed, ciphertext)),
      },
      NOISE_PROLOGUE,
    );
    await responder.readMessage(msg0);
    return responder.writeMessage(EMPTY);
  }

  it("reports suite 2 once the hybrid handshake completes", async () => {
    const keys = generateStaticKeyPair();
    const pq = generateXWingKeyPair();
    const started = startSession(
      keys.publicKey,
      pq.publicKey,
      () => undefined,
      () => undefined,
    );
    const socket = await started.socket;
    const msg0 = await socket.binary(0);
    expect(started.session.noiseSuite()).toBeNull();

    socket.deliver(await answerHybrid(keys, pq, msg0));
    // OPEN: the handshake completed.
    await socket.binary(1);

    expect(msg0).toHaveLength(2384);
    expect(started.session.noiseSuite()).toBe(NOISE_SUITE_V2);
  });

  it("on the host's key digest, reports it first, sends no OPEN, ends and does not redial", async () => {
    const keys = generateStaticKeyPair();
    const digest = digestOf(generateXWingKeyPair().publicKey);
    const started = startSession(
      keys.publicKey,
      null,
      () => undefined,
      () => undefined,
    );
    const ended = Promise.withResolvers<void>();
    started.session.onClosed(() => ended.resolve());
    const socket = await started.socket;

    socket.deliver(await nkReply(keys, await socket.binary(0), digest));
    await ended.promise;

    expect(started.digests).toEqual([{ digest, fatalAtReport: null }]);
    expect(started.session.terminalFatal()?.code).toBe(
      HOST_HAS_PQ_KEY_FATAL_CODE,
    );
    expect(socket.sent).toHaveLength(1);
    expect(started.sockets).toHaveLength(1);
  });

  it("ignores a duplicate message 1", async () => {
    countWebCrypto();
    const keys = generateStaticKeyPair();
    const started = startSession(
      keys.publicKey,
      null,
      () => undefined,
      () => undefined,
    );
    const socket = await started.socket;
    const msg1 = await nkReply(keys, await socket.binary(0), EMPTY);
    let closed = false;
    void socket.closed.promise.then(() => {
      closed = true;
    });

    socket.deliver(msg1);
    socket.deliver(msg1);
    await socket.binary(1);
    await settleNoise();

    expect(closed).toBe(false);
    expect(socket.sent).toHaveLength(2);
    expect(started.session.noiseSuite()).toBe(NOISE_SUITE_V1);
  });

  it.each<{ readonly name: string; readonly publicKey: Uint8Array }>([
    ...lowOrderX25519Cases.map(({ name, publicKey }) => ({
      name: `a low-order X25519 half (${name})`,
      publicKey,
    })),
    ...outOfRangeCoefficientKeys.map(({ name, publicKey }) => ({
      name,
      publicKey: xwingKeyWithMlKemHalf(publicKey),
    })),
    { name: "1,215 bytes", publicKey: new Uint8Array(1215) },
  ])(
    "refuses a K with $name at construction, with no grant, socket or retry",
    async ({ publicKey }) => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const grant = vi.fn();
      const dial = vi.fn();

      expect(() =>
        newSession(
          generateStaticKeyPair().publicKey,
          publicKey,
          dial,
          () => undefined,
          grant,
        ),
      ).toThrow(PqKeyError);
      await vi.advanceTimersByTimeAsync(2 * RECONNECT_MAX_BACKOFF_MS);

      expect(grant).not.toHaveBeenCalled();
      expect(dial).not.toHaveBeenCalled();
    },
  );

  it("dials the K it checked, whatever the caller's buffer holds later", async () => {
    const keys = generateStaticKeyPair();
    const pq = generateXWingKeyPair();
    const callers = pq.publicKey.slice();
    const started = startSession(
      keys.publicKey,
      callers,
      () => undefined,
      () => undefined,
    );

    callers.fill(0);
    const socket = await started.socket;
    const msg0 = await socket.binary(0);
    socket.deliver(await answerHybrid(keys, pq, msg0));
    // OPEN: the responder holding the real K completed the handshake.
    await socket.binary(1);

    expect(msg0).toHaveLength(2384);
  });

  it("ends the attempt when message 0 cannot be written", async () => {
    vi.spyOn(
      NoiseChannel.prototype,
      "writeInitiatorMessage",
    ).mockRejectedValueOnce(new Error("the KEM refused"));
    const started = startSession(
      generateStaticKeyPair().publicKey,
      null,
      () => undefined,
      () => undefined,
    );
    const socket = await started.socket;

    await socket.closed.promise;

    expect(socket.sent).toHaveLength(0);
  });
});

describe("RemoteSession and a handshake it no longer owns", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("publishes nothing for a key digest read after the session closed", async () => {
    countWebCrypto();
    const keys = generateStaticKeyPair();
    const started = startSession(
      keys.publicKey,
      null,
      () => undefined,
      () => undefined,
    );
    const socket = await started.socket;
    const msg1 = await nkReply(
      keys,
      await socket.binary(0),
      digestOf(generateXWingKeyPair().publicKey),
    );

    socket.deliver(msg1);
    started.session.close();
    await settleNoise();

    expect(started.digests).toEqual([]);
    expect(started.session.terminalFatal()).toBeNull();
  });

  it("does not redial after the key digest, however long it waits", async () => {
    countWebCrypto();
    vi.useFakeTimers();
    const keys = generateStaticKeyPair();
    const started = startSession(
      keys.publicKey,
      null,
      () => undefined,
      () => undefined,
    );
    const socket = await started.socket;
    socket.deliver(
      await nkReply(
        keys,
        await socket.binary(0),
        digestOf(generateXWingKeyPair().publicKey),
      ),
    );
    await settleNoise();

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await settleNoise();

    expect(started.sockets).toHaveLength(1);
  });

  it("wipes its channel when the handshake times out", async () => {
    countWebCrypto();
    vi.useFakeTimers();
    const wipe = vi.spyOn(NoiseChannel.prototype, "wipe");
    const started = startSession(
      generateStaticKeyPair().publicKey,
      null,
      () => undefined,
      () => undefined,
    );
    const socket = await started.socket;
    await socket.binary(0);
    expect(wipe).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    await settleNoise();

    expect(wipe).toHaveBeenCalled();
  });

  it("wipes the channel it began when the socket cannot be constructed", async () => {
    const wipe = vi.spyOn(NoiseChannel.prototype, "wipe");
    const wiped = Promise.withResolvers<void>();
    wipe.mockImplementation(() => wiped.resolve());
    startSession(
      generateStaticKeyPair().publicKey,
      null,
      () => {
        throw new Error("no socket");
      },
      () => undefined,
    );

    await wiped.promise;
  });
});

describe("a channel begun for an attach the session closed under", () => {
  it("is wiped, and nothing is dialed", async () => {
    const begin = NoiseChannel.begin.bind(NoiseChannel);
    const begun: NoiseChannel[] = [];
    const wiped = Promise.withResolvers<NoiseChannel>();
    const holder: { session: Started["session"] | null } = { session: null };
    vi.spyOn(NoiseChannel, "begin").mockImplementationOnce(async (s, k) => {
      const channel = await begin(s, k);
      begun.push(channel);
      holder.session?.close();
      return channel;
    });
    vi.spyOn(NoiseChannel.prototype, "wipe").mockImplementation(
      function (this: NoiseChannel) {
        wiped.resolve(this);
      },
    );

    const started = startSession(
      generateStaticKeyPair().publicKey,
      null,
      () => undefined,
      () => undefined,
    );
    holder.session = started.session;

    expect(await wiped.promise).toBe(begun[0]);
    expect(started.sockets).toHaveLength(0);
  });
});

describe("a key digest read that settles after its connection was replaced", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("publishes nothing, and the new connection carries on", async () => {
    countWebCrypto();
    vi.useFakeTimers();
    const keys = generateStaticKeyPair();
    const read = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const actual = NoiseChannel.prototype.readResponderMessage;
    // The first read finishes, then its outcome is held back.
    vi.spyOn(
      NoiseChannel.prototype,
      "readResponderMessage",
    ).mockImplementationOnce(async function (this: NoiseChannel, msg1) {
      try {
        await actual.call(this, msg1);
      } finally {
        read.resolve();
        await release.promise;
      }
    });
    const started = startSession(
      keys.publicKey,
      null,
      () => undefined,
      () => undefined,
    );
    const first = await started.socket;
    first.deliver(
      await nkReply(
        keys,
        await first.binary(0),
        digestOf(generateXWingKeyPair().publicKey),
      ),
    );
    await read.promise;

    first.onclose?.({
      code: 1006,
      reason: "gone",
      wasClean: false,
    });
    while (started.sockets.length < 2) {
      await vi.advanceTimersByTimeAsync(1_000);
      await settleNoise();
    }
    const second = started.sockets[1];
    const msg0 = await second.binary(0);
    release.resolve();
    await settleNoise();
    second.deliver(await nkReply(keys, msg0, EMPTY));
    // OPEN on the new connection.
    await second.binary(1);

    expect(started.digests).toEqual([]);
    expect(started.session.terminalFatal()).toBeNull();
    expect(started.session.noiseSuite()).toBe(NOISE_SUITE_V1);
  });
});

describe("a key digest observer that throws", () => {
  it("still ends the session with that verdict, sends no OPEN and does not redial", async () => {
    countWebCrypto();
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const keys = generateStaticKeyPair();
    const started = startSession(
      keys.publicKey,
      null,
      () => undefined,
      () => {
        throw new Error("observer failed");
      },
    );
    const ended = Promise.withResolvers<void>();
    started.session.onClosed(() => ended.resolve());
    const socket = await started.socket;

    socket.deliver(
      await nkReply(
        keys,
        await socket.binary(0),
        digestOf(generateXWingKeyPair().publicKey),
      ),
    );
    await ended.promise;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await settleNoise();

    expect(started.session.terminalFatal()?.code).toBe(
      HOST_HAS_PQ_KEY_FATAL_CODE,
    );
    expect(socket.sent).toHaveLength(1);
    expect(started.sockets).toHaveLength(1);
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

describe("a host leg that parks before the session is ready", () => {
  type Step =
    | "writeInitiatorMessage"
    | "readResponderMessage"
    | "encrypt"
    | "decrypt";

  /**
   * Holds the next call of one channel step, before it runs or after it, until
   * released.
   */
  function hold(
    step: Step,
    when: "before" | "after",
  ): {
    readonly entered: Promise<NoiseChannel>;
    readonly release: () => void;
  } {
    const entered = Promise.withResolvers<NoiseChannel>();
    const release = Promise.withResolvers<void>();
    const around = async <T>(
      channel: NoiseChannel,
      run: () => Promise<T>,
    ): Promise<T> => {
      if (when === "before") {
        entered.resolve(channel);
        await release.promise;
        return run();
      }
      const result = await run();
      entered.resolve(channel);
      await release.promise;
      return result;
    };
    const proto = NoiseChannel.prototype;
    if (step === "writeInitiatorMessage") {
      const actual = proto.writeInitiatorMessage;
      vi.spyOn(proto, step).mockImplementationOnce(
        function (this: NoiseChannel) {
          return around(this, () => actual.call(this));
        },
      );
    } else if (step === "readResponderMessage") {
      const actual = proto.readResponderMessage;
      vi.spyOn(proto, step).mockImplementationOnce(
        function (this: NoiseChannel, message) {
          return around(this, () => actual.call(this, message));
        },
      );
    } else {
      const actual = proto[step];
      vi.spyOn(proto, step).mockImplementationOnce(
        function (this: NoiseChannel, frame) {
          return around(this, () => actual.call(this, frame));
        },
      );
    }
    return { entered: entered.promise, release: release.resolve };
  }

  async function reply(
    keys: NoiseKeyPair,
    pq: XWingKeyPair | null,
    msg0: Uint8Array,
  ): Promise<Uint8Array> {
    if (pq === null) return nkReply(keys, msg0, EMPTY);
    const responder = await createResponderHandshakeV2(
      keys,
      {
        publicKey: pq.publicKey,
        decapsulate: (ciphertext) =>
          Promise.resolve(xwingDecapsulate(pq.seed, ciphertext)),
      },
      NOISE_PROLOGUE,
    );
    await responder.readMessage(msg0);
    return responder.writeMessage(EMPTY);
  }

  const CASES: readonly {
    readonly name: string;
    readonly step: Step;
    readonly when: "before" | "after";
    /** Binary frames already on the wire at the park. */
    readonly sent: number;
  }[] = [
    {
      name: "message 0 is being written",
      step: "writeInitiatorMessage",
      when: "before",
      sent: 0,
    },
    {
      name: "message 0 is written and not yet sent",
      step: "writeInitiatorMessage",
      when: "after",
      sent: 0,
    },
    {
      name: "the responder read is in flight",
      step: "readResponderMessage",
      when: "before",
      sent: 1,
    },
    {
      name: "the responder read has resolved",
      step: "readResponderMessage",
      when: "after",
      sent: 1,
    },
    { name: "OPEN is being sealed", step: "encrypt", when: "before", sent: 1 },
    { name: "OPEN is sealed", step: "encrypt", when: "after", sent: 1 },
    {
      name: "an inbound frame is being opened",
      step: "decrypt",
      when: "before",
      sent: 2,
    },
  ];

  afterEach(() => {
    vi.useRealTimers();
  });

  // The read's two guards, each alone. No public control sets one without the
  // other: every `host_detached` that clears `hostAttached` before ready also
  // retires the channel in the same call, or, ahead of `attach_ack`, has the
  // ack retire it before anything is read.
  it.each<{
    readonly state: string;
    readonly hostAttached: boolean;
    readonly channelRetired: boolean;
  }>([
    {
      state: "the host is not attached",
      hostAttached: false,
      channelRetired: false,
    },
    {
      state: "the channel is retired",
      hostAttached: true,
      channelRetired: true,
    },
  ])(
    "starts no OPEN after the responder read when only $state",
    async ({ hostAttached, channelRetired }) => {
      countWebCrypto();
      const keys = generateStaticKeyPair();
      const held = hold("readResponderMessage", "after");
      const encrypt = vi.spyOn(NoiseChannel.prototype, "encrypt");
      const started = startSession(
        keys.publicKey,
        null,
        () => undefined,
        () => undefined,
      );
      const socket = await started.socket;
      socket.deliver(await reply(keys, null, await socket.binary(0)));
      await held.entered;
      const connection = started.session["connection"];
      if (connection === null) throw new Error("no connection");

      connection.hostAttached = hostAttached;
      connection.channelRetired = channelRetired;
      held.release();
      await settleNoise();

      expect(encrypt).not.toHaveBeenCalled();
      expect(socket.sent).toHaveLength(1);
    },
  );

  describe.each<{ readonly suite: "NK" | "hybrid" }>([
    { suite: "NK" },
    { suite: "hybrid" },
  ])("over $suite, detached before attach_ack", ({ suite }) => {
    type Control = "host_detached" | "host_attached";

    /** Starts a session whose first leg gets `controls` ahead of its ack. */
    function startAfter(
      controls: readonly Control[],
      keys: NoiseKeyPair,
      pq: XWingKeyPair | null,
      onGrant: () => void,
    ): Started {
      beforeAttachAck = (socket) => {
        beforeAttachAck = () => undefined;
        for (const control of controls) socket.control(control);
      };
      const started = newSession(
        keys.publicKey,
        pq === null ? null : pq.publicKey,
        () => undefined,
        () => undefined,
        onGrant,
      );
      started.session.start();
      return started;
    }

    it.each<{ readonly controls: readonly Control[] }>([
      { controls: ["host_detached", "host_attached"] },
      { controls: ["host_attached"] },
    ])(
      "handshakes on the same leg when $controls precede the ack",
      async ({ controls }) => {
        const keys = generateStaticKeyPair();
        const pq = suite === "NK" ? null : generateXWingKeyPair();
        const wipe = vi.spyOn(NoiseChannel.prototype, "wipe");
        const grant = vi.fn();
        const started = startAfter(controls, keys, pq, grant);
        const socket = await started.socket;

        socket.deliver(await reply(keys, pq, await socket.binary(0)));
        // OPEN, which the scheduler writes.
        await socket.binary(1);

        expect(wipe).not.toHaveBeenCalled();
        expect(started.sockets).toHaveLength(1);
        expect(grant).toHaveBeenCalledTimes(1);
      },
    );

    it("parks when a second host_detached follows the host_attached", async () => {
      countWebCrypto();
      vi.useFakeTimers();
      const keys = generateStaticKeyPair();
      const pq = suite === "NK" ? null : generateXWingKeyPair();
      const wipe = vi.spyOn(NoiseChannel.prototype, "wipe");
      const grant = vi.fn();
      const started = startAfter(
        ["host_detached", "host_attached", "host_detached"],
        keys,
        pq,
        grant,
      );
      const socket = await started.socket;
      await settleNoise();

      await vi.advanceTimersByTimeAsync(
        2 * (NOISE_HANDSHAKE_TIMEOUT_MS + SESSION_OPEN_ACK_TIMEOUT_MS),
      );

      expect(wipe).toHaveBeenCalledTimes(1);
      expect(socket.sent).toHaveLength(0);
      expect(started.sockets).toHaveLength(1);
      expect(grant).toHaveBeenCalledTimes(1);
    });

    it("writes no message 0, ignores a message 1, and rebuilds on host_attached", async () => {
      countWebCrypto();
      vi.useFakeTimers();
      const keys = generateStaticKeyPair();
      const pq = suite === "NK" ? null : generateXWingKeyPair();
      const pqPublicKey = pq === null ? null : pq.publicKey;
      // A message 1 that is valid for some message 0 under these keys.
      const other = await NoiseChannel.begin(keys.publicKey, pqPublicKey);
      const message1 = await reply(
        keys,
        pq,
        await other.writeInitiatorMessage(),
      );
      const wipe = vi.spyOn(NoiseChannel.prototype, "wipe");
      const grant = vi.fn();
      beforeAttachAck = (socket) => {
        beforeAttachAck = () => undefined;
        socket.control("host_detached");
      };
      const started = newSession(
        keys.publicKey,
        pqPublicKey,
        () => undefined,
        () => undefined,
        grant,
      );
      started.session.start();
      const socket = await started.socket;
      await settleNoise();
      expect(wipe).toHaveBeenCalledTimes(1);

      socket.deliver(message1);
      await settleNoise();
      await vi.advanceTimersByTimeAsync(
        2 * (NOISE_HANDSHAKE_TIMEOUT_MS + SESSION_OPEN_ACK_TIMEOUT_MS),
      );

      expect(socket.sent).toHaveLength(0);
      expect(started.sockets).toHaveLength(1);
      expect(grant).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(
        CLIENT_REAUTH_INTERVAL_MS + CLIENT_REAUTH_JITTER_MS,
      );
      expect(socket.texts.some((text) => text.includes("reauth"))).toBe(true);
      expect(started.sockets).toHaveLength(1);

      socket.control("host_attached");
      const next = await started.socketAt(1);
      next.deliver(await reply(keys, pq, await next.binary(0)));
      // OPEN over the new channel.
      await next.binary(1);
    });
  });

  describe.each<{ readonly suite: "NK" | "hybrid" }>([
    { suite: "NK" },
    { suite: "hybrid" },
  ])("over $suite", ({ suite }) => {
    it.each(CASES)(
      "retires the channel when $name, and host_attached starts a new one",
      async ({ step, when, sent }) => {
        countWebCrypto();
        vi.useFakeTimers();
        const keys = generateStaticKeyPair();
        const pq = suite === "NK" ? null : generateXWingKeyPair();
        const wipe = vi.spyOn(NoiseChannel.prototype, "wipe");
        const held = hold(step, when);
        const started = startSession(
          keys.publicKey,
          pq === null ? null : pq.publicKey,
          () => undefined,
          () => undefined,
        );
        const socket = await started.socket;
        if (step === "readResponderMessage" || step === "encrypt") {
          socket.deliver(await reply(keys, pq, await socket.binary(0)));
        }
        if (step === "decrypt") {
          socket.deliver(await reply(keys, pq, await socket.binary(0)));
          await socket.binary(1);
          // Any frame: the open is held before it is judged.
          socket.deliver(new Uint8Array(64).fill(1));
        }
        const channel = await held.entered;

        socket.control("host_detached");

        expect(wipe.mock.contexts).toContain(channel);
        held.release();
        await settleNoise();
        // Past every phase deadline and the reauth point.
        await vi.advanceTimersByTimeAsync(
          CLIENT_REAUTH_INTERVAL_MS + CLIENT_REAUTH_JITTER_MS,
        );
        await settleNoise();
        expect(socket.sent).toHaveLength(sent);
        expect(started.sockets).toHaveLength(1);
        expect(started.session.terminalFatal()).toBeNull();
        expect(socket.texts.some((text) => text.includes("reauth"))).toBe(true);

        socket.control("host_attached");
        // The rebuild dials at once: no clock advance, no backoff rung.
        const next = await started.socketAt(1);
        next.deliver(await reply(keys, pq, await next.binary(0)));
        // OPEN over the new channel.
        await next.binary(1);
      },
    );
  });
});
