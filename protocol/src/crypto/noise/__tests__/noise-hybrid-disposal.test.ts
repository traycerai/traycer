import { describe, expect, it, onTestFinished, vi } from "vitest";
import { type KemEncapsulation } from "@traycer/protocol/crypto/pq";
import {
  HostHasPqKeyError,
  NoiseChannel,
} from "../../../host-transport/remote/noise-channel";
import { lowOrderX25519Cases } from "../../pq/__tests__/negative-vectors";
import { DEFAULT_REPLAY_WINDOW_SIZE, NOISE_SUITE_V1 } from "../constants";
import {
  NoiseDecryptError,
  NoiseHandshakeError,
  NoiseStateError,
} from "../errors";
import { NoiseHandshakeState } from "../handshake-state";
import { createResponderHandshake, generateStaticKeyPair } from "../index";
import { NoiseSession } from "../session";
import { SymmetricState } from "../symmetric-state";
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

/** What a closed or failed handshake leaves behind. */

const EMPTY = new Uint8Array(0);
const S = x25519Pair(VECTOR_SECRETS.staticPrivate);
const K = pqPublicKeyOf(VECTOR_SECRETS.pqSeed);
const PROLOGUE = new TextEncoder().encode("traycer-remote-host/mux/v1");

describe("a handshake that cannot be created", () => {
  it.each([{ step: "initialize" }, { step: "mixHash" }])(
    "zeroes both one-time secrets when $step fails",
    async ({ step }) => {
      const failure = new Error("hash unavailable");
      const spy =
        step === "initialize"
          ? vi.spyOn(SymmetricState, "initialize").mockRejectedValue(failure)
          : vi
              .spyOn(SymmetricState.prototype, "mixHash")
              .mockRejectedValue(failure);
      onTestFinished(() => spy.mockRestore());
      const hybrid = initiatorHybrid(VECTOR_SECRETS, K);
      const ephemeral = x25519Pair(0x33);

      await expect(
        NoiseHandshakeState.create({
          role: "initiator",
          prologue: EMPTY,
          localStaticKeyPair: null,
          remoteStaticPublicKey: S.publicKey,
          localEphemeralKeyPair: ephemeral,
          hybrid,
        }),
      ).rejects.toBe(failure);

      expect(ephemeral.privateKey).toEqual(new Uint8Array(32));
      expect(
        hybrid.localEphemeralKemKeyPair.secretKey.every((byte) => byte === 0),
      ).toBe(true);
    },
  );
});

/** Holds the next call of an AEAD step until released. */
function gateNext(
  method: "encryptAndHash" | "decryptAndHash",
  skip: number,
): { readonly entered: Promise<void>; readonly release: () => void } {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const actual = SymmetricState.prototype[method];
  let calls = 0;
  const spy = vi
    .spyOn(SymmetricState.prototype, method)
    .mockImplementation(async function (this: SymmetricState, input) {
      const call = calls++;
      const output = await actual.call(this, input);
      if (call === skip) {
        entered.resolve();
        await release.promise;
      }
      return output;
    });
  onTestFinished(() => spy.mockRestore());
  return { entered: entered.promise, release: release.resolve };
}

function kept(secret: Uint8Array): () => KemEncapsulation {
  return () => ({
    ciphertext: filled(1088, 1),
    sharedSecret: secret,
  });
}

describe("a wipe while a KEM ciphertext is being sealed", () => {
  it("zeroes skem's shared secret before it is mixed", async () => {
    const secret = filled(32, 9);
    const initiator = await createInitiator(VECTOR_SECRETS, S.publicKey, {
      ...initiatorHybrid(VECTOR_SECRETS, K),
      encapsulateStatic: () => ({
        ciphertext: filled(1120, 1),
        sharedSecret: secret,
      }),
    });
    const gate = gateNext("encryptAndHash", 0);
    const writing = initiator.writeMessage(EMPTY);
    await gate.entered;
    const mixKey = vi.spyOn(SymmetricState.prototype, "mixKey");
    onTestFinished(() => mixKey.mockRestore());

    initiator.wipe();

    expect(secret).toEqual(new Uint8Array(32));
    gate.release();
    await expect(writing).rejects.toThrow(NoiseStateError);
    expect(mixKey).not.toHaveBeenCalled();
  });

  it("zeroes ekem1's shared secret before it is mixed", async () => {
    const secret = filled(32, 9);
    const { initiator } = await seededPair(VECTOR_SECRETS);
    const responder = await createResponder(VECTOR_SECRETS, S, {
      ...responderHybrid(VECTOR_SECRETS),
      encapsulateEphemeral: kept(secret),
    });
    await responder.readMessage(await initiator.writeMessage(EMPTY));
    const gate = gateNext("encryptAndHash", 0);
    const writing = responder.writeMessage(EMPTY);
    await gate.entered;
    const mixKey = vi.spyOn(SymmetricState.prototype, "mixKey");
    onTestFinished(() => mixKey.mockRestore());

    responder.wipe();

    expect(secret).toEqual(new Uint8Array(32));
    gate.release();
    await expect(writing).rejects.toThrow(NoiseStateError);
    expect(mixKey).not.toHaveBeenCalled();
  });
});

describe("a read that resumes after a wipe", () => {
  // The second AEAD open of message 0 is e1's, after skem's.
  it("mixes nothing after e1", async () => {
    const { initiator, responder } = await seededPair(VECTOR_SECRETS);
    const message0 = await initiator.writeMessage(EMPTY);
    const gate = gateNext("decryptAndHash", 1);
    const reading = responder.readMessage(message0);
    await gate.entered;
    const mixKey = vi.spyOn(SymmetricState.prototype, "mixKey");
    onTestFinished(() => mixKey.mockRestore());

    responder.wipe();
    gate.release();

    await expect(reading).rejects.toThrow(NoiseStateError);
    expect(mixKey).not.toHaveBeenCalled();
  });

  it("decapsulates and mixes nothing after ekem1", async () => {
    const hybrid = initiatorHybrid(VECTOR_SECRETS, K);
    const decapsulate = vi.fn(hybrid.decapsulateEphemeral);
    const initiator = await createInitiator(VECTOR_SECRETS, S.publicKey, {
      ...hybrid,
      decapsulateEphemeral: decapsulate,
    });
    const responder = await createResponder(
      VECTOR_SECRETS,
      S,
      responderHybrid(VECTOR_SECRETS),
    );
    await responder.readMessage(await initiator.writeMessage(EMPTY));
    const message1 = await responder.writeMessage(EMPTY);
    const gate = gateNext("decryptAndHash", 0);
    const reading = initiator.readMessage(message1);
    await gate.entered;
    const mixKey = vi.spyOn(SymmetricState.prototype, "mixKey");
    onTestFinished(() => mixKey.mockRestore());

    initiator.wipe();
    gate.release();

    await expect(reading).rejects.toThrow(NoiseStateError);
    expect(decapsulate).not.toHaveBeenCalled();
    expect(mixKey).not.toHaveBeenCalled();
  });

  it("hands over no ciphers once wiped, though complete", async () => {
    const { initiator, responder } = await seededPair(VECTOR_SECRETS);
    await responder.readMessage(await initiator.writeMessage(EMPTY));
    await initiator.readMessage(await responder.writeMessage(EMPTY));
    expect(initiator.isHandshakeComplete()).toBe(true);

    initiator.wipe();

    expect(initiator.isHandshakeComplete()).toBe(false);
    expect(() => initiator.getTransportCiphers()).toThrow(NoiseStateError);
  });
});

/** Holds this state's next turn after its last step, before it returns. */
function holdAfterLastStep(state: NoiseHandshakeState): {
  readonly entered: Promise<void>;
  readonly release: () => void;
} {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finish = state["finishMessage"].bind(state);
  state["finishMessage"] = async () => {
    await finish();
    entered.resolve();
    await release.promise;
  };
  return { entered: entered.promise, release: release.resolve };
}

describe("a wipe between a turn's last step and its return", () => {
  it.each<{ readonly turn: "write 0" | "write 1" | "read 1" }>([
    { turn: "write 0" },
    { turn: "write 1" },
    { turn: "read 1" },
  ])("returns nothing from $turn", async ({ turn }) => {
    const { initiator, responder } = await seededPair(VECTOR_SECRETS);
    if (turn !== "write 0") {
      await responder.readMessage(await initiator.writeMessage(EMPTY));
    }
    const message1 =
      turn === "read 1" ? await responder.writeMessage(EMPTY) : EMPTY;
    const wiped = turn === "write 1" ? responder : initiator;
    const held = holdAfterLastStep(wiped);
    const running =
      turn === "read 1"
        ? wiped.readMessage(message1)
        : wiped.writeMessage(EMPTY);
    await held.entered;

    wiped.wipe();
    held.release();

    await expect(running).rejects.toThrow(NoiseStateError);
  });
});

describe("NoiseChannel closed under its own turn", () => {
  it.each([
    { name: "no session", digest: false },
    { name: "no key-digest verdict", digest: true },
  ])("publishes $name when wiped as the read resolves", async ({ digest }) => {
    const keys = generateStaticKeyPair();
    const channel = await NoiseChannel.begin(keys.publicKey, null);
    const responder = await createResponderHandshake(keys, PROLOGUE);
    await responder.readMessage(await channel.writeInitiatorMessage());
    const reply = await responder.writeMessage(digest ? filled(32, 3) : EMPTY);
    const read = NoiseHandshakeState.prototype.readMessage;
    const spy = vi
      .spyOn(NoiseHandshakeState.prototype, "readMessage")
      .mockImplementation(async function (this: NoiseHandshakeState, message) {
        const payload = await read.call(this, message);
        channel.wipe();
        return payload;
      });
    onTestFinished(() => spy.mockRestore());

    const failure = await channel.readResponderMessage(reply).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(NoiseStateError);
    expect(failure).not.toBeInstanceOf(HostHasPqKeyError);
    expect(channel.noiseSuite()).toBeNull();
  });
});

describe("a channel begun against a low-order K", () => {
  it.each(lowOrderX25519Cases)(
    "is refused, with the one-time secrets zeroed ($name)",
    async ({ publicKey }) => {
      const create = vi.spyOn(NoiseHandshakeState, "create");
      onTestFinished(() => create.mockRestore());

      await expect(
        NoiseChannel.begin(generateStaticKeyPair().publicKey, publicKey),
      ).rejects.toBeInstanceOf(NoiseHandshakeError);

      const [config] = create.mock.calls[0];
      expect(config.localEphemeralKeyPair.privateKey).toEqual(
        new Uint8Array(32),
      );
      if (config.hybrid?.role !== "initiator") {
        throw new Error("expected a hybrid initiator");
      }
      expect(
        config.hybrid.localEphemeralKemKeyPair.secretKey.every(
          (byte) => byte === 0,
        ),
      ).toBe(true);
    },
  );
});

describe("the suite in the frame header", () => {
  it("is authenticated: a rewritten version fails the tag under the same keys", async () => {
    const { initiator, responder } = await seededPair(VECTOR_SECRETS);
    await responder.readMessage(await initiator.writeMessage(EMPTY));
    await initiator.readMessage(await responder.writeMessage(EMPTY));
    const sender = NoiseSession.fromHandshake(
      initiator,
      DEFAULT_REPLAY_WINDOW_SIZE,
    );
    const { send, receive } = responder.getTransportCiphers();
    const asV1 = new NoiseSession(
      NOISE_SUITE_V1,
      send,
      receive,
      responder.getHandshakeHash(),
      DEFAULT_REPLAY_WINDOW_SIZE,
    );
    const frame = await sender.encrypt(filled(4, 9), EMPTY);
    const rewritten = frame.slice();
    rewritten[0] = NOISE_SUITE_V1;

    await expect(asV1.decrypt(rewritten, EMPTY)).rejects.toThrow(
      NoiseDecryptError,
    );
  });
});
