import { describe, expect, it } from "vitest";
import {
  xwingDecapsulate,
  xwingKeyPairFromSeed,
} from "@traycer/protocol/crypto/pq";
import {
  createInitiatorHandshake,
  createInitiatorHandshakeV2,
  createResponderHandshakeForMessage,
  generateStaticKeyPair,
  NoiseHandshakeError,
} from "../index";

const empty = new Uint8Array(0);

describe("responder suite dispatch", () => {
  it.each([false, true])(
    "completes a handshake with hybrid=%s",
    async (hybrid) => {
      const staticKey = generateStaticKeyPair();
      const seed = new Uint8Array(32).fill(7);
      const pq = {
        publicKey: xwingKeyPairFromSeed(seed).publicKey,
        decapsulate: (ciphertext: Uint8Array) =>
          Promise.resolve(xwingDecapsulate(seed, ciphertext)),
      };
      const initiator = hybrid
        ? await createInitiatorHandshakeV2(
            staticKey.publicKey,
            pq.publicKey,
            empty,
          )
        : await createInitiatorHandshake(staticKey.publicKey, empty);
      const first = await initiator.writeMessage(empty);
      const responder = await createResponderHandshakeForMessage(
        staticKey,
        pq,
        empty,
        first,
      );
      await responder.readMessage(first);
      await initiator.readMessage(await responder.writeMessage(empty));
      expect(initiator.isHandshakeComplete()).toBe(true);
      expect(responder.isHandshakeComplete()).toBe(true);
    },
  );

  it("refuses malformed messages and hybrid messages without a PQ key", async () => {
    const staticKey = generateStaticKeyPair();
    await expect(
      createResponderHandshakeForMessage(
        staticKey,
        null,
        empty,
        new Uint8Array(47),
      ),
    ).rejects.toBeInstanceOf(NoiseHandshakeError);
    await expect(
      createResponderHandshakeForMessage(
        staticKey,
        null,
        empty,
        new Uint8Array(2384),
      ),
    ).rejects.toBeInstanceOf(NoiseHandshakeError);
  });
});
