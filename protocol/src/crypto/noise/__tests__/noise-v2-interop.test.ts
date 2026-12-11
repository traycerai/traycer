import { describe, expect, it, vi } from "vitest";
import {
  xwingDecapsulate,
  xwingKeyPairFromSeed,
} from "@traycer/protocol/crypto/pq";
import {
  createInitiatorHandshake,
  createInitiatorHandshakeV2,
  createResponderHandshakeForMessage,
  DEFAULT_REPLAY_WINDOW_SIZE,
  generateStaticKeyPair,
  NoiseDecryptError,
  NoiseHandshakeError,
  NoiseSession,
  type NoiseHandshakeState,
  type NoiseKeyPair,
} from "../index";

/**
 * The old and new first messages against the responder a host runs, through the
 * public factories only: a keyless computer, and one that holds an X-Wing key.
 */

const EMPTY = new Uint8Array(0);
const PROLOGUE = new TextEncoder().encode("noise-v2-interop");

type ResponderPq = Parameters<typeof createResponderHandshakeForMessage>[1];

function pqKey(seedByte: number): NonNullable<ResponderPq> {
  const seed = new Uint8Array(32).fill(seedByte);
  return {
    publicKey: xwingKeyPairFromSeed(seed).publicKey,
    decapsulate: (ciphertext) =>
      Promise.resolve(xwingDecapsulate(seed, ciphertext)),
  };
}

const K = pqKey(0x21);

/** An initiator that holds `K` (hybrid), or does not (NK). */
function initiatorFor(
  staticKey: NoiseKeyPair,
  heldK: Uint8Array | null,
): Promise<NoiseHandshakeState> {
  return heldK === null
    ? createInitiatorHandshake(staticKey.publicKey, PROLOGUE)
    : createInitiatorHandshakeV2(staticKey.publicKey, heldK, PROLOGUE);
}

async function expectSharedSessionKeys(
  initiator: NoiseHandshakeState,
  responder: NoiseHandshakeState,
): Promise<void> {
  expect(initiator.getHandshakeHash()).toEqual(responder.getHandshakeHash());
  const client = NoiseSession.fromHandshake(
    initiator,
    DEFAULT_REPLAY_WINDOW_SIZE,
  );
  const host = NoiseSession.fromHandshake(
    responder,
    DEFAULT_REPLAY_WINDOW_SIZE,
  );
  const up = new TextEncoder().encode("initiator to responder");
  const down = new TextEncoder().encode("responder to initiator");

  await expect(
    host.decrypt(await client.encrypt(up, EMPTY), EMPTY),
  ).resolves.toEqual(up);
  await expect(
    client.decrypt(await host.encrypt(down, EMPTY), EMPTY),
  ).resolves.toEqual(down);
}

describe("each first message against a keyless and a keyed responder", () => {
  it.each([
    {
      pairing: "an NK initiator and a keyless computer",
      responderPq: null,
      heldK: null,
      message0Bytes: 48,
    },
    {
      pairing: "an NK initiator and a computer that has K",
      responderPq: K,
      heldK: null,
      message0Bytes: 48,
    },
    {
      pairing: "a hybrid initiator and a computer that has K",
      responderPq: K,
      heldK: K.publicKey,
      message0Bytes: 2384,
    },
  ])(
    "derives the same keys on both sides for $pairing",
    async ({ responderPq, heldK, message0Bytes }) => {
      const staticKey = generateStaticKeyPair();
      const initiator = await initiatorFor(staticKey, heldK);
      const message0 = await initiator.writeMessage(EMPTY);
      expect(message0).toHaveLength(message0Bytes);

      const responder = await createResponderHandshakeForMessage(
        staticKey,
        responderPq,
        PROLOGUE,
        message0,
      );
      await responder.readMessage(message0);
      await initiator.readMessage(await responder.writeMessage(EMPTY));

      await expectSharedSessionKeys(initiator, responder);
    },
  );
});

describe("a hybrid initiator given K as a Buffer", () => {
  it("ignores later writes to that Buffer", async () => {
    const staticKey = generateStaticKeyPair();
    const buffer = Buffer.from(K.publicKey);
    const initiator = await initiatorFor(staticKey, buffer);
    buffer.fill(0);
    const message0 = await initiator.writeMessage(EMPTY);
    const responder = await createResponderHandshakeForMessage(
      staticKey,
      K,
      PROLOGUE,
      message0,
    );

    await responder.readMessage(message0);
    await initiator.readMessage(await responder.writeMessage(EMPTY));

    await expectSharedSessionKeys(initiator, responder);
  });
});

describe("what the responder refuses", () => {
  it.each([
    { length: 0 },
    { length: 47 },
    { length: 49 },
    { length: 2383 },
    { length: 2385 },
  ])(
    "refuses a first message of $length bytes while it holds K",
    async ({ length }) => {
      await expect(
        createResponderHandshakeForMessage(
          generateStaticKeyPair(),
          K,
          PROLOGUE,
          new Uint8Array(length),
        ),
      ).rejects.toBeInstanceOf(NoiseHandshakeError);
    },
  );

  it("refuses a real hybrid first message when it has no K", async () => {
    const staticKey = generateStaticKeyPair();
    const initiator = await initiatorFor(staticKey, K.publicKey);

    await expect(
      createResponderHandshakeForMessage(
        staticKey,
        null,
        PROLOGUE,
        await initiator.writeMessage(EMPTY),
      ),
    ).rejects.toBeInstanceOf(NoiseHandshakeError);
  });

  it.each([
    {
      keyMismatch: "the initiator holds another computer's K",
      heldK: pqKey(0x22).publicKey,
      responderPq: K,
      decapsulations: 0,
    },
    {
      keyMismatch: "the responder cannot decapsulate for the K it advertises",
      heldK: K.publicKey,
      responderPq: {
        publicKey: K.publicKey,
        decapsulate: pqKey(0x22).decapsulate,
      },
      decapsulations: 1,
    },
  ])(
    "fails the first message when $keyMismatch",
    async ({ heldK, responderPq, decapsulations }) => {
      const staticKey = generateStaticKeyPair();
      const initiator = await initiatorFor(staticKey, heldK);
      const message0 = await initiator.writeMessage(EMPTY);
      const decapsulate = vi.fn(responderPq.decapsulate);
      const responder = await createResponderHandshakeForMessage(
        staticKey,
        { publicKey: responderPq.publicKey, decapsulate },
        PROLOGUE,
        message0,
      );

      await expect(responder.readMessage(message0)).rejects.toBeInstanceOf(
        NoiseDecryptError,
      );
      expect(decapsulate).toHaveBeenCalledTimes(decapsulations);
    },
  );
});
