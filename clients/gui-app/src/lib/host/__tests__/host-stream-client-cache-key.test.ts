import { describe, expect, it } from "vitest";
import {
  hostStreamClientCacheKey,
  type HostStreamClientIdentity,
} from "../host-stream-client-cache";

const base: HostStreamClientIdentity = {
  kind: "remote",
  hostId: "host-a",
  userId: "user-1",
  websocketUrl: "wss://relay.test/attach",
  publicKey: "pubkey-s",
  pqPublicKey: null,
  authnBaseUrl: "https://authn.test",
  authRecovery: "revalidate",
};

describe("hostStreamClientCacheKey", () => {
  it("keeps (S, null), (S, K) and (S, K') apart, and gives the same K the same key", () => {
    const classical = hostStreamClientCacheKey(base);
    const keyed = hostStreamClientCacheKey({ ...base, pqPublicKey: "pq-k" });
    const rotated = hostStreamClientCacheKey({ ...base, pqPublicKey: "pq-k2" });

    expect(new Set([classical, keyed, rotated]).size).toBe(3);
    expect(hostStreamClientCacheKey({ ...base, pqPublicKey: "pq-k" })).toBe(
      keyed,
    );
  });
});
