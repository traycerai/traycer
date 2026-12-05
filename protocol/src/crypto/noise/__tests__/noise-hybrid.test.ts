import {
  MLKEM768_CIPHERTEXT_BYTES,
  PqKeyError,
} from "@traycer/protocol/crypto/pq";
import { decodeHostPqPublicKey } from "@traycer/protocol/host-transport/remote";
import { createHash, createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { bytesToHex, concatBytes } from "../bytes";
import { DEFAULT_REPLAY_WINDOW_SIZE } from "../constants";
import {
  NoiseDecryptError,
  NoiseHandshakeError,
  NoiseStateError,
} from "../errors";
import {
  NoiseHandshakeState,
  type NoiseHybridInitiatorConfig,
  type NoiseHybridResponderConfig,
} from "../handshake-state";
import { dh } from "../primitives";
import { NoiseSession } from "../session";
import { SymmetricState } from "../symmetric-state";
import {
  SINGLE_LEGS as LEGS,
  singleLeg,
  type Leg,
} from "../../../host-transport/__tests__/noise-single-leg";
import {
  createInitiator,
  createResponder,
  filled,
  initiatorHybrid,
  pqPublicKeyOf,
  responderHybrid,
  seededPair,
  VECTOR_SECRETS,
  x25519Pair,
} from "./hybrid-fixtures";
import {
  lowOrderX25519Cases,
  outOfRangeCoefficientKeys,
  xwingKeyWithMlKemHalf,
} from "../../pq/__tests__/negative-vectors";

const EMPTY = new Uint8Array(0);
const S = x25519Pair(VECTOR_SECRETS.staticPrivate);
const K = pqPublicKeyOf(VECTOR_SECRETS.pqSeed);
const OTHER_K = pqPublicKeyOf(0x99);

function flipped(message: Uint8Array, index: number): Uint8Array {
  const copy = message.slice();
  copy[index] ^= 1;
  return copy;
}

function newInitiator(): Promise<NoiseHandshakeState> {
  return createInitiator(
    VECTOR_SECRETS,
    S.publicKey,
    initiatorHybrid(VECTOR_SECRETS, K),
  );
}

function newResponder(
  hybrid: NoiseHybridResponderConfig,
): Promise<NoiseHandshakeState> {
  return createResponder(VECTOR_SECRETS, S, hybrid);
}

async function messageZero(): Promise<Uint8Array> {
  return (await newInitiator()).writeMessage(EMPTY);
}

async function completed(): Promise<{
  readonly initiator: NoiseSession;
  readonly responder: NoiseSession;
}> {
  const { initiator, responder } = await seededPair(VECTOR_SECRETS);
  await responder.readMessage(await initiator.writeMessage(EMPTY));
  await initiator.readMessage(await responder.writeMessage(EMPTY));
  return {
    initiator: NoiseSession.fromHandshake(
      initiator,
      DEFAULT_REPLAY_WINDOW_SIZE,
    ),
    responder: NoiseSession.fromHandshake(
      responder,
      DEFAULT_REPLAY_WINDOW_SIZE,
    ),
  };
}

describe("a changed field or a wrong key", () => {
  it.each([
    { field: "e", index: 0 },
    { field: "skem", index: 32 },
    { field: "e1", index: 1168 },
    { field: "the payload tag", index: 2368 },
  ])("fails message 0 when $field changes", async ({ index }) => {
    const responder = await newResponder(responderHybrid(VECTOR_SECRETS));

    await expect(
      responder.readMessage(flipped(await messageZero(), index)),
    ).rejects.toThrow();
  });

  it.each([
    { field: "e", index: 0 },
    { field: "ekem1", index: 32 },
    { field: "the payload tag", index: 1136 },
  ])("fails message 1 when $field changes", async ({ index }) => {
    const { initiator, responder } = await seededPair(VECTOR_SECRETS);
    await responder.readMessage(await initiator.writeMessage(EMPTY));
    const message1 = await responder.writeMessage(EMPTY);

    await expect(
      initiator.readMessage(flipped(message1, index)),
    ).rejects.toThrow();
  });

  it.each([
    { wrong: "K", remoteS: S.publicKey, remoteK: OTHER_K },
    { wrong: "S", remoteS: x25519Pair(0x12).publicKey, remoteK: K },
  ])(
    "fails an initiator given a wrong $wrong before any decapsulation",
    async ({ remoteS, remoteK }) => {
      const hybrid = responderHybrid(VECTOR_SECRETS);
      const decapsulate = vi.fn(hybrid.decapsulateStatic);
      const responder = await newResponder({
        ...hybrid,
        decapsulateStatic: decapsulate,
      });
      const initiator = await createInitiator(
        VECTOR_SECRETS,
        remoteS,
        initiatorHybrid(VECTOR_SECRETS, remoteK),
      );

      await expect(
        responder.readMessage(await initiator.writeMessage(EMPTY)),
      ).rejects.toThrow();
      expect(decapsulate).not.toHaveBeenCalled();
    },
  );

  it("binds K into the transcript hash before any message", async () => {
    const hashWith = async (pqSeed: number): Promise<Uint8Array> => {
      const initiator = await createInitiator(
        VECTOR_SECRETS,
        S.publicKey,
        initiatorHybrid(VECTOR_SECRETS, pqPublicKeyOf(pqSeed)),
      );
      return initiator.getHandshakeHash();
    };

    expect(await hashWith(0x22)).not.toEqual(await hashWith(0x23));
  });
});

/**
 * Each leg alone. The adversary plays the responder. With every classical
 * result known to it, it still lacks `K`'s seed; with both KEM results known,
 * it still lacks `S`'s private key. The control shows a responder that has
 * everything does complete under the same injections.
 */
describe("each leg alone", () => {
  const KNOWN = 0x5a;

  function knownKemInitiator(): NoiseHybridInitiatorConfig {
    const hybrid = initiatorHybrid(VECTOR_SECRETS, K);
    return {
      ...hybrid,
      encapsulateStatic: (publicKey) => ({
        ciphertext: hybrid.encapsulateStatic(publicKey).ciphertext,
        sharedSecret: filled(32, KNOWN),
      }),
      decapsulateEphemeral: () => filled(32, KNOWN),
    };
  }

  function knownKemResponder(): NoiseHybridResponderConfig {
    return {
      ...responderHybrid(VECTOR_SECRETS),
      decapsulateStatic: () => Promise.resolve(filled(32, KNOWN)),
      encapsulateEphemeral: () => ({
        ciphertext: filled(MLKEM768_CIPHERTEXT_BYTES, 0x01),
        sharedSecret: filled(32, KNOWN),
      }),
    };
  }

  it("completes for a responder holding S under known KEM results (control)", async () => {
    const initiator = await createInitiator(
      VECTOR_SECRETS,
      S.publicKey,
      knownKemInitiator(),
    );
    const responder = await newResponder(knownKemResponder());
    await responder.readMessage(await initiator.writeMessage(EMPTY));

    await initiator.readMessage(await responder.writeMessage(EMPTY));

    expect(initiator.isHandshakeComplete()).toBe(true);
  });

  async function falseReply(
    leg: Leg,
    truth: boolean,
  ): Promise<{
    readonly honestHash: Uint8Array;
    readonly adversaryHash: Uint8Array;
    readonly initiator: NoiseHandshakeState;
    readonly reply: Uint8Array;
  }> {
    const run = singleLeg(leg, truth);
    const initiator = await NoiseHandshakeState.create(run.honest());
    const message0 = await initiator.writeMessage(EMPTY);
    const adversary = await run.adversary();
    await adversary.readMessage(message0);
    return {
      honestHash: initiator.getHandshakeHash(),
      adversaryHash: adversary.getHandshakeHash(),
      initiator,
      reply: await adversary.writeMessage(EMPTY),
    };
  }

  it.each(LEGS)(
    "rejects the reply of a responder knowing the $leg results but not $missing",
    async ({ leg }) => {
      const run = await falseReply(leg, false);
      expect(run.adversaryHash).toEqual(run.honestHash);

      await expect(run.initiator.readMessage(run.reply)).rejects.toThrow(
        NoiseDecryptError,
      );

      expect(run.initiator.isHandshakeComplete()).toBe(false);
    },
  );

  it.each(LEGS)(
    "accepts the same construction once it also has $missing (control)",
    async ({ leg }) => {
      const run = await falseReply(leg, true);
      await run.initiator.readMessage(run.reply);

      expect(run.initiator.isHandshakeComplete()).toBe(true);
    },
  );
});

describe("replay", () => {
  it("gets a replayed message 0 a message 1, and old frames fail on the new session", async () => {
    const old = await completed();
    const frame = await old.initiator.encrypt(filled(4, 9), EMPTY);
    const replayed = await createResponder(
      { ...VECTOR_SECRETS, responderEphemeral: 0x45 },
      S,
      responderHybrid(VECTOR_SECRETS),
    );

    await replayed.readMessage(await messageZero());
    const message1 = await replayed.writeMessage(EMPTY);

    expect(message1).toHaveLength(1152);
    const session = NoiseSession.fromHandshake(
      replayed,
      DEFAULT_REPLAY_WINDOW_SIZE,
    );
    await expect(session.decrypt(frame, EMPTY)).rejects.toThrow();
  });
});

describe("suite separation", () => {
  it("refuses a frame of the other suite by its version", async () => {
    const v2 = await completed();
    const frame = await v2.initiator.encrypt(filled(4, 9), EMPTY);
    expect(frame[0]).toBe(2);
    const asV1 = frame.slice();
    asV1[0] = 1;

    await expect(v2.responder.decrypt(asV1, EMPTY)).rejects.toThrow(
      "unsupported suite version: 1",
    );
  });

  // `h` and `ck` start from the zero-padded name up to 32 bytes, from its
  // digest beyond: checked against node:crypto, not the module's own HKDF.
  it.each([
    "Noise_NK_25519_AESGCM_SHA256",
    "Noise_NKhyb_25519+XWing+MLKEM768_AESGCM_SHA256",
  ])("initialises %s with the spec's h and ck", async (name) => {
    const bytes = Buffer.from(name);
    const start =
      bytes.length <= 32
        ? Buffer.concat([bytes, Buffer.alloc(32 - bytes.length)])
        : createHash("sha256").update(bytes).digest();
    const mac = (key: Uint8Array, data: Uint8Array): Buffer =>
      createHmac("sha256", key).update(data).digest();
    const ikm = filled(32, 0x07);
    const temp = mac(start, ikm);
    const ck = mac(temp, Uint8Array.of(1));
    const key = mac(temp, concatBytes([ck, Uint8Array.of(2)]));
    const expectedTag = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: new Uint8Array(12),
        additionalData: new Uint8Array(start),
      },
      await crypto.subtle.importKey(
        "raw",
        new Uint8Array(key),
        "AES-GCM",
        false,
        ["encrypt"],
      ),
      new Uint8Array(0),
    );

    const state = await SymmetricState.initialize(name);
    expect(state.getHandshakeHash()).toEqual(new Uint8Array(start));
    await state.mixKey(ikm);

    expect(await state.encryptAndHash(EMPTY)).toEqual(
      new Uint8Array(expectedTag),
    );
  });
});

describe("exact lengths and no payloads", () => {
  it.each([2383, 2385, 48])(
    "refuses a message 0 of %i bytes before any key operation",
    async (length) => {
      const hybrid = responderHybrid(VECTOR_SECRETS);
      const spiedDh = vi.fn(dh);
      const decapsulate = vi.fn(hybrid.decapsulateStatic);
      const responder = await newResponder({
        ...hybrid,
        dh: spiedDh,
        decapsulateStatic: decapsulate,
      });

      await expect(responder.readMessage(filled(length, 1))).rejects.toThrow(
        NoiseHandshakeError,
      );

      expect(spiedDh).not.toHaveBeenCalled();
      expect(decapsulate).not.toHaveBeenCalled();
    },
  );

  it.each([1151, 1153, 80])(
    "refuses a message 1 of %i bytes before any key operation",
    async (length) => {
      const spiedDh = vi.fn(dh);
      const initiator = await createInitiator(VECTOR_SECRETS, S.publicKey, {
        ...initiatorHybrid(VECTOR_SECRETS, K),
        dh: spiedDh,
      });
      await initiator.writeMessage(EMPTY);
      spiedDh.mockClear();

      await expect(initiator.readMessage(filled(length, 1))).rejects.toThrow(
        NoiseHandshakeError,
      );

      expect(spiedDh).not.toHaveBeenCalled();
    },
  );

  // A refused write leaves the transcript as it was: what follows is byte for
  // byte what a handshake that never saw it sends.
  it.each([{ message: 0 }, { message: 1 }])(
    "refuses a payload on message $message without changing any state",
    async ({ message }) => {
      const tried = await seededPair(VECTOR_SECRETS);
      const fresh = await seededPair(VECTOR_SECRETS);
      const writer = message === 0 ? tried.initiator : tried.responder;
      if (message === 1) {
        await tried.responder.readMessage(
          await tried.initiator.writeMessage(EMPTY),
        );
      }

      await expect(writer.writeMessage(filled(1, 1))).rejects.toThrow(
        NoiseHandshakeError,
      );

      const expected0 = await fresh.initiator.writeMessage(EMPTY);
      await fresh.responder.readMessage(expected0);
      if (message === 0) {
        const message0 = await tried.initiator.writeMessage(EMPTY);
        expect(message0).toEqual(expected0);
        await tried.responder.readMessage(message0);
      }
      const message1 = await tried.responder.writeMessage(EMPTY);
      expect(message1).toEqual(await fresh.responder.writeMessage(EMPTY));
      await tried.initiator.readMessage(message1);
      expect(tried.initiator.getHandshakeHash()).toEqual(
        fresh.responder.getHandshakeHash(),
      );
    },
  );
});

describe("turns and wipe", () => {
  /** A responder whose static decapsulation waits for the test. */
  async function pendingDecapsulation(): Promise<{
    readonly responder: NoiseHandshakeState;
    readonly reading: Promise<Uint8Array>;
    readonly finish: () => void;
    readonly message0: Uint8Array;
  }> {
    const hybrid = responderHybrid(VECTOR_SECRETS);
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const responder = await newResponder({
      ...hybrid,
      decapsulateStatic: async (ciphertext) => {
        entered.resolve();
        await gate.promise;
        return hybrid.decapsulateStatic(ciphertext);
      },
    });
    const message0 = await messageZero();
    const reading = responder.readMessage(message0);
    await entered.promise;
    return { responder, reading, finish: gate.resolve, message0 };
  }

  it("refuses a second read while the first is decapsulating", async () => {
    const { responder, reading, finish, message0 } =
      await pendingDecapsulation();

    await expect(responder.readMessage(message0)).rejects.toThrow(
      NoiseStateError,
    );

    finish();
    await expect(reading).resolves.toEqual(EMPTY);
  });

  it("yields no message 1 and no ciphers when wiped mid-decapsulation", async () => {
    const { responder, reading, finish } = await pendingDecapsulation();

    responder.wipe();
    finish();

    await expect(reading).rejects.toThrow(NoiseStateError);
    await expect(responder.writeMessage(EMPTY)).rejects.toThrow(
      NoiseStateError,
    );
    expect(() => responder.getTransportCiphers()).toThrow(NoiseStateError);
  });

  it("zeroes both one-time secrets, twice without complaint", async () => {
    const hybrid = initiatorHybrid(VECTOR_SECRETS, K);
    const ephemeral = x25519Pair(0x33);
    const initiator = await NoiseHandshakeState.create({
      role: "initiator",
      prologue: EMPTY,
      localStaticKeyPair: null,
      remoteStaticPublicKey: S.publicKey,
      localEphemeralKeyPair: ephemeral,
      hybrid,
    });

    initiator.wipe();
    initiator.wipe();

    expect(ephemeral.privateKey).toEqual(new Uint8Array(32));
    expect(hybrid.localEphemeralKemKeyPair.secretKey).toEqual(
      new Uint8Array(hybrid.localEphemeralKemKeyPair.secretKey.length),
    );
  });

  it("leaves a session made from it working", async () => {
    const { initiator, responder } = await seededPair(VECTOR_SECRETS);
    await responder.readMessage(await initiator.writeMessage(EMPTY));
    await initiator.readMessage(await responder.writeMessage(EMPTY));
    const sending = NoiseSession.fromHandshake(
      initiator,
      DEFAULT_REPLAY_WINDOW_SIZE,
    );
    const receiving = NoiseSession.fromHandshake(
      responder,
      DEFAULT_REPLAY_WINDOW_SIZE,
    );

    initiator.wipe();
    responder.wipe();

    const frame = await sending.encrypt(filled(4, 9), EMPTY);
    expect(await receiving.decrypt(frame, EMPTY)).toEqual(filled(4, 9));
  });

  it("stays closed after a failed turn", async () => {
    const responder = await newResponder(responderHybrid(VECTOR_SECRETS));
    const message0 = await messageZero();
    await expect(
      responder.readMessage(flipped(message0, 32)),
    ).rejects.toThrow();

    await expect(responder.readMessage(message0)).rejects.toThrow(
      NoiseStateError,
    );
  });
});

describe("key validation", () => {
  const encoded = Buffer.from(K).toString("base64");

  it("decodes a published key", () => {
    expect(decodeHostPqPublicKey(encoded)).toEqual(K);
  });

  // 1,216 bytes end in "==": the last data character has four unused bits.
  const nonCanonical = (): string => {
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const index = alphabet.indexOf(encoded[encoded.length - 3]);
    return `${encoded.slice(0, -3)}${alphabet[index ^ 1]}==`;
  };

  it.each([
    { name: "non-canonical base64", value: nonCanonical() },
    {
      name: "a short key",
      value: Buffer.from(K.slice(1)).toString("base64"),
    },
    { name: "whitespace", value: `${encoded}\n` },
    ...outOfRangeCoefficientKeys.map(({ name, publicKey }) => ({
      name,
      value: Buffer.from(xwingKeyWithMlKemHalf(publicKey)).toString("base64"),
    })),
    ...lowOrderX25519Cases.map(({ name, publicKey }) => ({
      name: `a low-order X25519 half (${name})`,
      value: Buffer.from(publicKey).toString("base64"),
    })),
  ])("refuses $name", ({ value }) => {
    expect(() => decodeHostPqPublicKey(value)).toThrow(PqKeyError);
  });

  it("fails the handshake on an e1 that fails the key check", async () => {
    const hybrid = initiatorHybrid(VECTOR_SECRETS, K);
    const initiator = await createInitiator(VECTOR_SECRETS, S.publicKey, {
      ...hybrid,
      localEphemeralKemKeyPair: {
        ...hybrid.localEphemeralKemKeyPair,
        publicKey: outOfRangeCoefficientKeys[0].publicKey,
      },
    });
    const responder = await newResponder(responderHybrid(VECTOR_SECRETS));

    const failure = await responder
      .readMessage(await initiator.writeMessage(EMPTY))
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(NoiseHandshakeError);
    expect(failure).not.toBeInstanceOf(PqKeyError);
  });
});
