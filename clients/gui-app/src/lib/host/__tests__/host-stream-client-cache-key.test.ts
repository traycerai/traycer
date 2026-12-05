import { describe, expect, it } from "vitest";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  hostStreamClientCacheKey,
  type HostStreamClientIdentity,
} from "../host-stream-client-cache";

const base: HostStreamClientIdentity = {
  kind: "remote",
  hostId: "host-a",
  userId: "user-1",
  websocketUrl: "wss://relay.test/attach",
  publicKey: staticKeyHex("cache-key-s"),
  pqPublicKey: null,
  authnBaseUrl: "https://authn.test",
  authRecovery: "revalidate",
};

describe("hostStreamClientCacheKey", () => {
  it("keeps (S, null), (S, K) and (S, K') apart, and gives the same K the same key", () => {
    const classical = hostStreamClientCacheKey(base);
    const keyed = hostStreamClientCacheKey({
      ...base,
      pqPublicKey: pqKeyWire("cache-key-k"),
    });
    const rotated = hostStreamClientCacheKey({
      ...base,
      pqPublicKey: pqKeyWire("cache-key-k2"),
    });

    expect(new Set([classical, keyed, rotated]).size).toBe(3);
    expect(
      hostStreamClientCacheKey({
        ...base,
        pqPublicKey: pqKeyWire("cache-key-k"),
      }),
    ).toBe(keyed);
  });
});
