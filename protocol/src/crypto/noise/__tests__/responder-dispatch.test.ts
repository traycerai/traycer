import { describe, expect, it } from "vitest";
import {
  generateXWingKeyPair,
  xwingDecapsulate,
} from "@traycer/protocol/crypto/pq";
import {
  createResponderHandshakeForMessage,
  generateStaticKeyPair,
  NoiseHandshakeError,
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  NOISE_V1_MESSAGE0_BYTES,
  NOISE_V2_MESSAGE0_BYTES,
} from "../index";

const empty = new Uint8Array(0);

describe("responder suite dispatch", () => {
  it.each([
    [NOISE_V1_MESSAGE0_BYTES, NOISE_SUITE_V1],
    [NOISE_V2_MESSAGE0_BYTES, NOISE_SUITE_V2],
  ])("selects the suite for a %i-byte first message", async (length, suite) => {
    const staticKey = generateStaticKeyPair();
    const key = generateXWingKeyPair();
    const pq = {
      publicKey: key.publicKey,
      decapsulate: (ciphertext: Uint8Array) =>
        Promise.resolve(xwingDecapsulate(key.seed, ciphertext)),
    };
    const responder = await createResponderHandshakeForMessage(
      staticKey,
      pq,
      empty,
      new Uint8Array(length),
    );
    expect(responder.suite).toBe(suite);
    responder.wipe();
    key.seed.fill(0);
  });

  it("refuses a malformed first-message length", async () => {
    await expect(
      createResponderHandshakeForMessage(
        generateStaticKeyPair(),
        null,
        empty,
        new Uint8Array(47),
      ),
    ).rejects.toBeInstanceOf(NoiseHandshakeError);
  });
});
