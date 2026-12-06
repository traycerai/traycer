import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostPqKeyDigest } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  acceptHostPqKeyForDial,
  applyHostKeyPins,
  applyHostKeyPinsGuarded,
  observeHostPqKey,
  clearHostKeyPinStore,
  holdHostPqKeyDigest,
  HostKeyPinMismatchError,
  installHostKeyPinStore,
  type HostKeyPinStore,
} from "../host-key-pin";
import {
  MALFORMED_PQ_KEYS,
  pqKeyWire,
} from "../../test-fixtures/pq-public-keys";

const HOST = "host-1";
const S = "pk-1";

function row(
  pqPublicKey: string | null | undefined,
  publicKey: string,
): HostListItem {
  return {
    hostId: HOST,
    displayName: null,
    platform: "Ubuntu",
    kind: "personal",
    publicKey,
    ...(pqPublicKey === undefined ? {} : { pqPublicKey }),
    createdAt: "2026-07-01T12:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: "2026-07-03T11:59:50.000Z",
    },
    updatePolicy: "manual",
  };
}

function wireBytes(wire: string): Uint8Array {
  return Uint8Array.from(Buffer.from(wire, "base64"));
}

// Written out here, not imported, so the digest below is an independent
// witness of the one T6 and the gate compute (A2 rule 2).
const DIGEST_LABEL = "traycer-pq-key-digest-v1";

/** The digest of rule 2, computed from the label and the key bytes alone. */
function independentDigest(wire: string): Uint8Array {
  return sha256(concatBytes(utf8ToBytes(DIGEST_LABEL), wireBytes(wire)));
}

type PinPqMock = Mock<HostKeyPinStore["pinPq"]>;

function memoryStore(options: { readonly failPinPq: boolean }): {
  readonly store: HostKeyPinStore;
  readonly pinPq: PinPqMock;
} {
  const pins = new Map<string, string>([[HOST, S]]);
  const pqPins = new Map<string, string>();
  const pinPq: PinPqMock = vi.fn(
    async (hostId, _publicKey, pqPublicKey, isCurrent, claim, committed) => {
      if (!isCurrent()) return null;
      const incumbent = pqPins.get(hostId);
      if (incumbent !== undefined) return incumbent;
      if (!claim()) return null;
      pqPins.set(hostId, pqPublicKey);
      committed();
      if (options.failPinPq) {
        pqPins.delete(hostId);
        throw new Error("read-only userData");
      }
      return pqPublicKey;
    },
  );
  return {
    pinPq,
    store: {
      read: (hostId) => Promise.resolve(pins.get(hostId) ?? null),
      pin: (hostId, key) => Promise.resolve(pins.get(hostId) ?? key),
      readPq: (hostId) => Promise.resolve(pqPins.get(hostId) ?? null),
      pinPq,
      describeLocation: () => "/tmp/host-key-pins.json",
    },
  };
}

function install(store: HostKeyPinStore): HostKeyPinMismatchError[] {
  const mismatches: HostKeyPinMismatchError[] = [];
  installHostKeyPinStore({
    store,
    onMismatch: (error) => mismatches.push(error),
    onPinWriteFailed: () => undefined,
  });
  return mismatches;
}

afterEach(() => {
  clearHostKeyPinStore();
});

describe("the digest the dial gate holds", () => {
  it("is the digest T6's hostPqKeyDigest computes, so a key T6 hashes passes the gate and another does not", async () => {
    const key = pqKeyWire("pq-1");
    const t6 = await hostPqKeyDigest(wireBytes(key));
    expect(bytesToHex(t6)).toBe(bytesToHex(independentDigest(key)));

    holdHostPqKeyDigest(HOST, S, t6);

    expect(acceptHostPqKeyForDial(HOST, S, key)).toBe(true);
    expect(acceptHostPqKeyForDial(HOST, S, pqKeyWire("pq-2"))).toBe(false);
  });
});

describe("a host held as having a key by its digest", () => {
  it("with no K in the answer keeps its row but cannot be dialled", async () => {
    install(memoryStore({ failPinPq: false }).store);
    holdHostPqKeyDigest(HOST, S, independentDigest(pqKeyWire("pq-1")));

    const kept = await applyHostKeyPins([row(undefined, S)]);

    expect(kept.map((host) => host.hostId)).toEqual([HOST]);
    expect(acceptHostPqKeyForDial(HOST, S, null)).toBe(false);
  });

  it("with the matching K may be dialled, and the row carries that K", async () => {
    install(memoryStore({ failPinPq: false }).store);
    const key = pqKeyWire("pq-1");
    holdHostPqKeyDigest(HOST, S, independentDigest(key));

    const kept = await applyHostKeyPins([row(key, S)]);

    expect(kept[0]?.pqPublicKey).toBe(key);
    expect(acceptHostPqKeyForDial(HOST, S, key)).toBe(true);
  });

  it("with a different K keeps its row visible and refuses the dial, as an ordinary failure with no trust report", async () => {
    const mismatches = install(memoryStore({ failPinPq: false }).store);
    const held = pqKeyWire("pq-1");
    const offered = pqKeyWire("pq-2");
    holdHostPqKeyDigest(HOST, S, independentDigest(held));

    const kept = await applyHostKeyPins([row(offered, S)]);

    expect(kept.map((host) => host.hostId)).toEqual([HOST]);
    expect(acceptHostPqKeyForDial(HOST, S, offered)).toBe(false);
    expect(mismatches).toEqual([]);
  });

  it("is held per (host, S): another S for the same host is not bound by it", async () => {
    holdHostPqKeyDigest(HOST, S, independentDigest(pqKeyWire("pq-1")));

    expect(acceptHostPqKeyForDial(HOST, "pk-OTHER", null)).toBe(true);
  });
});

describe("the same 32-byte S spelled two ways (hex, base64, base64url)", () => {
  const S_BYTES = Uint8Array.from({ length: 32 }, (_, index) => 0xf0 - index);
  const S_HEX = bytesToHex(S_BYTES);
  const S_BASE64 = Buffer.from(S_BYTES).toString("base64");
  const S_BASE64_URL = S_BASE64.replace(/\+/gu, "-").replace(/\//gu, "_");

  it("a K held under one spelling is held under every spelling: a keyless dial is refused for none and a different K for none", () => {
    const held = pqKeyWire("pq-1");
    expect(acceptHostPqKeyForDial(HOST, S_HEX, held)).toBe(true);

    for (const spelling of [S_HEX, S_BASE64, S_BASE64_URL]) {
      expect(acceptHostPqKeyForDial(HOST, spelling, held)).toBe(true);
      expect(acceptHostPqKeyForDial(HOST, spelling, pqKeyWire("pq-2"))).toBe(
        false,
      );
    }
  });

  it("a digest held under one spelling refuses a keyless dial and a different K under every spelling", () => {
    holdHostPqKeyDigest(HOST, S_HEX, independentDigest(pqKeyWire("pq-1")));

    for (const spelling of [S_HEX, S_BASE64, S_BASE64_URL]) {
      expect(acceptHostPqKeyForDial(HOST, spelling, null)).toBe(false);
      expect(acceptHostPqKeyForDial(HOST, spelling, pqKeyWire("pq-2"))).toBe(
        false,
      );
    }
    expect(acceptHostPqKeyForDial(HOST, S_BASE64, pqKeyWire("pq-1"))).toBe(
      true,
    );
  });

  it("a keyless row under another spelling of a held S keeps the held K", async () => {
    const held = pqKeyWire("pq-1");
    expect(acceptHostPqKeyForDial(HOST, S_HEX, held)).toBe(true);

    const kept = await applyHostKeyPins([row(undefined, S_BASE64)]);

    expect(kept.map((host) => host.pqPublicKey)).toEqual([held]);
  });
});

describe("a different valid K against a K already held or pinned", () => {
  it("is the existing changed-key report: the host is refused and the report carries the two digests and neither key", async () => {
    const mismatches = install(memoryStore({ failPinPq: false }).store);
    const first = pqKeyWire("pq-1");
    const other = pqKeyWire("pq-2");
    await applyHostKeyPins([row(first, S)]);

    const kept = await applyHostKeyPins([row(other, S)]);

    expect(kept).toEqual([]);
    expect(mismatches).toHaveLength(1);
    const report = mismatches[0];
    expect(report?.pinnedKey).toBe(bytesToHex(independentDigest(first)));
    expect(report?.offeredKey).toBe(bytesToHex(independentDigest(other)));
    expect(report?.message).not.toContain(first);
    expect(report?.message).not.toContain(other);
    expect(acceptHostPqKeyForDial(HOST, S, other)).toBe(false);
  });
});

describe("a process with no pin store (phone, CLI)", () => {
  it("logs a changed K with both digests and neither key, and refuses the row", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const first = pqKeyWire("pq-1");
    const other = pqKeyWire("pq-2");
    await applyHostKeyPins([row(first, S)]);

    const kept = await applyHostKeyPins([row(other, S)]);

    expect(kept).toEqual([]);
    const logged = warn.mock.calls.flat().map(String).join("\n");
    expect(logged).toContain(HOST);
    expect(logged).toContain(bytesToHex(independentDigest(first)));
    expect(logged).toContain(bytesToHex(independentDigest(other)));
    expect(logged).not.toContain(first);
    expect(logged).not.toContain(other);
    warn.mockRestore();
  });
});

describe("a read whose account or era is superseded before it is accepted", () => {
  function rowFor(
    hostId: string,
    publicKey: string,
    pqPublicKey: string | null,
  ): HostListItem {
    return { ...row(pqPublicKey, publicKey), hostId };
  }

  it("is dropped whole: no K is held and nothing is notified", async () => {
    const hosts = [rowFor("host-a", S, pqKeyWire("pq-a"))];

    const result = await applyHostKeyPinsGuarded(hosts, () => false);

    expect(result.hosts).toEqual([]);
    expect(acceptHostPqKeyForDial("host-a", S, null)).toBe(true);
  });

  it("holds no K for a later host once an earlier host's store read has seen the supersession; that earlier write is not cancelled", async () => {
    let current = true;
    const { store } = memoryStore({ failPinPq: false });
    install({
      ...store,
      read: async (hostId) => {
        current = false;
        return store.read(hostId);
      },
    });
    const hosts = [
      rowFor("host-a", S, pqKeyWire("pq-a")),
      rowFor("host-b", S, pqKeyWire("pq-b")),
    ];

    await applyHostKeyPinsGuarded(hosts, () => current);

    expect(acceptHostPqKeyForDial("host-b", S, null)).toBe(true);
  });

  it("accepts no further host once a key observer's callback has superseded it", async () => {
    let current = true;
    const unobserve = observeHostPqKey((hostId) => {
      if (hostId === "host-a") current = false;
    });
    const hosts = [
      rowFor("host-a", S, pqKeyWire("pq-a")),
      rowFor("host-b", S, pqKeyWire("pq-b")),
    ];

    await applyHostKeyPinsGuarded(hosts, () => current);
    unobserve();

    expect(acceptHostPqKeyForDial("host-b", S, null)).toBe(true);
  });
});

describe("the order of the checks", () => {
  it("a held digest, then the matching K pinned, then a different valid K: one digest-only changed-key report and the row refused", async () => {
    const { store, pinPq } = memoryStore({ failPinPq: false });
    const mismatches = install(store);
    const first = pqKeyWire("pq-1");
    const other = pqKeyWire("pq-2");
    holdHostPqKeyDigest(HOST, S, independentDigest(first));

    const accepted = await applyHostKeyPins([row(first, S)]);
    expect(accepted.map((host) => host.pqPublicKey)).toEqual([first]);
    expect(pinPq).toHaveBeenCalledTimes(1);
    expect(mismatches).toEqual([]);

    const refused = await applyHostKeyPins([row(other, S)]);

    expect(refused).toEqual([]);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]?.pinnedKey).toBe(bytesToHex(independentDigest(first)));
    expect(mismatches[0]?.offeredKey).toBe(
      bytesToHex(independentDigest(other)),
    );
    expect(mismatches[0]?.message).not.toContain(first);
    expect(mismatches[0]?.message).not.toContain(other);
  });

  it("a pinned S followed by a changed S with a malformed K reports the S mismatch once, and refuses the row", async () => {
    const { store, pinPq } = memoryStore({ failPinPq: false });
    const mismatches = install(store);

    const refused = await applyHostKeyPins([row("not-base64!!", "pk-CHANGED")]);

    expect(refused).toEqual([]);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]?.pinnedKey).toBe(S);
    expect(mismatches[0]?.offeredKey).toBe("pk-CHANGED");
    expect(pinPq).not.toHaveBeenCalled();
  });
});

describe.each(MALFORMED_PQ_KEYS.map((key) => [key.length, key] as const))(
  "a malformed K (length %i)",
  (_length, malformed) => {
    it("stays visible on the row but is never pinned and never dialled", async () => {
      const { store, pinPq } = memoryStore({ failPinPq: false });
      const mismatches = install(store);

      const kept = await applyHostKeyPins([row(malformed, S)]);

      expect(kept.map((host) => host.hostId)).toEqual([HOST]);
      expect(kept[0]?.pqPublicKey).toBe(malformed);
      expect(pinPq).not.toHaveBeenCalled();
      expect(mismatches).toEqual([]);
      expect(acceptHostPqKeyForDial(HOST, S, malformed)).toBe(false);
    });
  },
);

describe("two first sights while the durable write fails", () => {
  it("leave the first K held in memory: the other is refused, and a keyless row carries the winner", async () => {
    const mismatches = install(memoryStore({ failPinPq: true }).store);
    const first = pqKeyWire("pq-1");
    const second = pqKeyWire("pq-2");

    const [a, b] = await Promise.all([
      applyHostKeyPins([row(first, S)]),
      applyHostKeyPins([row(second, S)]),
    ]);

    const admitted = [...a, ...b];
    expect(admitted).toHaveLength(1);
    const winner = admitted[0]?.pqPublicKey;
    expect([first, second]).toContain(winner);
    expect(mismatches).toHaveLength(1);

    const keyless = await applyHostKeyPins([row(undefined, S)]);
    expect(keyless[0]?.pqPublicKey).toBe(winner);
    expect(acceptHostPqKeyForDial(HOST, S, winner ?? null)).toBe(true);
  });
});
