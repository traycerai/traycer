import { afterEach, describe, expect, it, vi } from "vitest";
import { CipherState } from "../cipher-state";
import { NoiseNonceError } from "../errors";
import { hkdf } from "../primitives";
import { SymmetricState } from "../symmetric-state";
import { NoiseSession } from "../session";
import { generateStaticKeyPair } from "../index";
import { NoiseChannel } from "../../../host-transport/remote/noise-channel";
import { filled, seededPair, VECTOR_SECRETS } from "./hybrid-fixtures";

/** The key schedule leaves no key it replaced or derived on the way. */

const ZEROS = new Uint8Array(32);
const IKM = filled(32, 7);

/**
 * Views on every HMAC output as WebCrypto returns it, without a copy. The call
 * numbered `failAt` (from 0) rejects instead; null never fails.
 */
function hmacOutputs(failAt: number | null): Uint8Array[] {
  const outputs: Uint8Array[] = [];
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  let calls = 0;
  vi.spyOn(crypto.subtle, "sign").mockImplementation(
    async (algorithm, key, data) => {
      if (calls++ === failAt) throw new Error("HMAC unavailable");
      const output = await sign(algorithm, key, data);
      outputs.push(new Uint8Array(output));
      return output;
    },
  );
  return outputs;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("hkdf", () => {
  it("zeroes its intermediate key and keeps the outputs", async () => {
    const made = hmacOutputs(null);

    const outputs = await hkdf(filled(32, 1), IKM, 3);

    expect(made[0]).toEqual(ZEROS);
    expect(made.slice(1)).toEqual(outputs);
    expect(outputs).not.toContainEqual(ZEROS);
  });

  it.each<{ readonly failAt: number }>([
    { failAt: 1 },
    { failAt: 2 },
    { failAt: 3 },
  ])(
    "zeroes everything made so far when HMAC $failAt fails",
    async ({ failAt }) => {
      const made = hmacOutputs(failAt);

      await expect(hkdf(filled(32, 1), IKM, 3)).rejects.toThrow(
        "HMAC unavailable",
      );

      expect(made).toHaveLength(failAt);
      for (const output of made) expect(output).toEqual(ZEROS);
    },
  );
});

describe("SymmetricState", () => {
  it("zeroes the chaining key mixKey replaces", async () => {
    const symmetric = await SymmetricState.initialize("Noise_test");
    const previous = symmetric["ck"];
    expect(previous).not.toEqual(ZEROS);

    await symmetric.mixKey(IKM);

    expect(previous).toEqual(ZEROS);
  });

  it("hands tempK to the cipher itself, which zeroes it", async () => {
    const symmetric = await SymmetricState.initialize("Noise_test");
    const made = hmacOutputs(null);
    await symmetric.mixKey(IKM);
    const [, , tempK] = made;
    expect(tempK).not.toEqual(ZEROS);

    symmetric.cipher.wipe();

    expect(tempK).toEqual(ZEROS);
  });

  it("splits into ciphers that hold the only copies of their keys", async () => {
    const symmetric = await SymmetricState.initialize("Noise_test");
    const made = hmacOutputs(null);
    const [first, second] = await symmetric.split();
    const [, firstKey, secondKey] = made;
    expect(firstKey).not.toEqual(ZEROS);
    expect(secondKey).not.toEqual(ZEROS);

    first.wipe();
    second.wipe();

    expect(made).toEqual([ZEROS, ZEROS, ZEROS]);
  });

  it("clears handshake keys on split while retaining the transcript hash", async () => {
    const symmetric = await SymmetricState.initialize("Noise_test");
    await symmetric.mixKey(IKM);
    const chainingKey = symmetric["ck"];
    const cipherKey = symmetric.cipher["key"];
    const transcript = symmetric.getHandshakeHash();
    expect(cipherKey).not.toBeNull();
    const [send, receive] = await symmetric.split();
    expect(chainingKey).toEqual(ZEROS);
    expect(cipherKey).toEqual(ZEROS);
    expect(symmetric.cipher.hasKey()).toBe(false);
    expect(symmetric.getHandshakeHash()).toEqual(transcript);
    send.wipe();
    receive.wipe();
  });
});

it("wipes both handed-off ciphers when session construction fails", async () => {
  const { initiator, responder } = await seededPair(VECTOR_SECRETS);
  const empty = new Uint8Array(0);
  await responder.readMessage(await initiator.writeMessage(empty));
  await initiator.readMessage(await responder.writeMessage(empty));
  const handoff = vi.spyOn(initiator, "getTransportCiphers");
  expect(() => NoiseSession.fromHandshake(initiator, 0)).toThrow();
  const result = handoff.mock.results[0];
  if (result.type !== "return") throw new Error("expected cipher handoff");
  expect(result.value.send.hasKey()).toBe(false);
  expect(result.value.receive.hasKey()).toBe(false);
  responder.wipe();
});

it("wipes the ephemeral key when a channel is abandoned before split", async () => {
  const channel = await NoiseChannel.begin(
    generateStaticKeyPair().publicKey,
    null,
  );
  const handshake = channel["noiseHandshake"];
  const ephemeral = handshake["e"].privateKey;
  await channel.writeInitiatorMessage();
  expect(ephemeral).not.toEqual(ZEROS);
  channel.wipe();
  expect(ephemeral).toEqual(ZEROS);
});

describe("CipherState", () => {
  it("zeroes the key initializeKey replaces", () => {
    const first = filled(32, 1);
    const cipher = new CipherState(first);

    cipher.initializeKey(filled(32, 2));

    expect(first).toEqual(ZEROS);
  });

  it("zeroes the old key and the sealed block on rekey", async () => {
    const key = filled(32, 1);
    const cipher = new CipherState(key);
    const encrypt = vi.spyOn(crypto.subtle, "encrypt");

    await cipher.rekey();

    expect(key).toEqual(ZEROS);
    expect(cipher["key"]).not.toEqual(ZEROS);
    const sealed: unknown = await encrypt.mock.results[0].value;
    if (!(sealed instanceof ArrayBuffer)) throw new Error("expected bytes");
    expect(new Uint8Array(sealed).every((byte) => byte === 0)).toBe(true);
  });

  it("installs no key when wiped during rekey's seal", async () => {
    const cipher = new CipherState(filled(32, 1));
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce(
      async (algorithm, key, data) => {
        const sealed = await encrypt(algorithm, key, data);
        entered.resolve();
        await release.promise;
        return sealed;
      },
    );
    const rekeying = cipher.rekey();
    await entered.promise;

    cipher.wipe();
    release.resolve();

    await expect(rekeying).rejects.toThrow(NoiseNonceError);
    expect(cipher.hasKey()).toBe(false);
  });
});
