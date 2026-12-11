import { describe, expect, it, vi } from "vitest";
import type { MlKem768KeyPair } from "@traycer/protocol/crypto/pq";
import { createInitiatorHandshakeV2 } from "../index";

const made = vi.hoisted(() => ({ kemKeyPairs: [] as MlKem768KeyPair[] }));

vi.mock("../primitives", async (importActual) => ({
  ...(await importActual<typeof import("../primitives")>()),
  generateKeyPair: (): never => {
    throw new Error("no randomness");
  },
}));

vi.mock("@traycer/protocol/crypto/pq", async (importActual) => {
  const actual =
    await importActual<typeof import("@traycer/protocol/crypto/pq")>();
  return {
    ...actual,
    generateMlKem768KeyPair: () => {
      const pair = actual.generateMlKem768KeyPair();
      made.kemKeyPairs.push(pair);
      return pair;
    },
  };
});

describe("a hybrid initiator whose X25519 key generation fails", () => {
  it("zeroes the ML-KEM secret it had made", () => {
    expect(() =>
      createInitiatorHandshakeV2(
        new Uint8Array(32),
        new Uint8Array(1216),
        new Uint8Array(0),
      ),
    ).toThrow("no randomness");

    expect(made.kemKeyPairs).toHaveLength(1);
    expect(made.kemKeyPairs[0].secretKey.every((byte) => byte === 0)).toBe(
      true,
    );
  });
});
