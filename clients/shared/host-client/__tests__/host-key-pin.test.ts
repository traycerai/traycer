import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MALFORMED_PQ_KEYS,
  pqKeyWire,
  staticKeyHex,
} from "../../test-fixtures/pq-public-keys";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  applyHostKeyPins,
  clearHostKeyPinStore,
  HostKeyPinMismatchError,
  installHostKeyPinStore,
  type HostKeyPinStore,
  acceptHostPqKeyForDial,
  acceptHostPqKeyForPendingDial,
  applyHostKeyPinsGuarded,
  firstHostPqRead,
  applyHostPqKeySignal,
  heldHostPqKey,
  observeHostPqKeySignals,
  snapshotHostPqKeySignals,
  type HostPqKeySignal,
} from "../host-key-pin";
import {
  fetchRegisteredHostsViaHttp,
  hostRegistryUrl,
  hostListItemToDirectoryEntry,
} from "../remote-fetcher";
import {
  registrationStatus,
  type RegistrationStore,
  memoryRegistrations,
  type RegistrationRead,
} from "../host-registration";

import type { DirectoryResult } from "../ordered-directory";

function visibleRows(result: DirectoryResult) {
  if (result.kind === "discarded") return [];
  if (result.kind === "failed") throw new Error("expected directory response");
  return Array.from(result.ids).flatMap((id) => {
    const slot = result.lookup(id);
    return slot.kind === "present" ? [slot.row] : [];
  });
}

async function readWithStore(
  store: RegistrationStore,
  registry: string,
  rows: readonly HostListItem[],
  read: RegistrationRead,
) {
  const { store: base } = memoryStore({}, {});
  installHostKeyPinStore({
    store: { ...base, registrations: store },
    onMismatch: vi.fn(),
    onPinWriteFailed: vi.fn(),
  });
  vi.stubGlobal("fetch", async () => Response.json({ hosts: rows }));
  return visibleRows(
    await fetchRegisteredHostsViaHttp(new URL(registry).origin, "bearer", read),
  );
}

const PIN_LOCATION = "/tmp/host-key-pins.json";

function item(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null | undefined,
): HostListItem {
  return {
    ...(pqPublicKey === undefined ? {} : { pqPublicKey }),
    hostId,
    displayName: null,
    platform: "Ubuntu",
    kind: "personal",
    publicKey,
    createdAt: "2026-07-01T12:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: "2026-07-03T11:59:50.000Z",
    },
    updatePolicy: "manual",
  };
}

function memoryStore(
  seed: Record<string, string>,
  pqSeed: Record<string, string>,
): {
  readonly store: HostKeyPinStore;
  readonly pins: Record<string, string>;
  readonly pqPins: Record<string, string>;
  readonly pqBoundTo: Record<string, string>;
} {
  const pins: Record<string, string> = { ...seed };
  const pqPins: Record<string, string> = { ...pqSeed };
  // The S each remembered K was learned under; a seeded K is bound to the
  // host's seeded S.
  const pqBoundTo: Record<string, string> = Object.fromEntries(
    Object.keys(pqSeed).map((hostId) => [hostId, seed[hostId] ?? ""]),
  );
  return {
    pins,
    pqPins,
    pqBoundTo,
    store: {
      hasPqPin: (hostId) => pqPins[hostId] !== undefined,
      readPq: (hostId, publicKey) =>
        Promise.resolve(
          pqBoundTo[hostId] === publicKey ? (pqPins[hostId] ?? null) : null,
        ),
      readAllPq: () => {
        const keys = { ...pqPins };
        const boundTo = { ...pqBoundTo };
        return Promise.resolve({
          isCurrent: () => true,
          pqKeyFor: (hostId, publicKey) =>
            boundTo[hostId] === publicKey ? (keys[hostId] ?? null) : null,
        });
      },
      pinPq: (hostId, publicKey, pqPublicKey) => {
        // A K under another S is ignored: the first sight under this S replaces it.
        const incumbent = pqPins[hostId];
        if (incumbent !== undefined && pqBoundTo[hostId] === publicKey) {
          return Promise.resolve(incumbent);
        }
        pqPins[hostId] = pqPublicKey;
        pqBoundTo[hostId] = publicKey;
        return Promise.resolve(pqPublicKey);
      },
      read: (hostId) => Promise.resolve(pins[hostId] ?? null),
      pin: (hostId, publicKey) => {
        // First sight only, and answers with whoever holds the pin now - the
        // contract `applyHostKeyPins` refuses a race loser on.
        const incumbent = pins[hostId];
        if (incumbent !== undefined) return Promise.resolve(incumbent);
        pins[hostId] = publicKey;
        return Promise.resolve(publicKey);
      },
      describeLocation: () => PIN_LOCATION,
    },
  };
}

afterEach(() => {
  clearHostKeyPinStore();
  vi.unstubAllGlobals();
});

describe("host Noise static key TOFU pin", () => {
  it("pins on first sight and admits the host", async () => {
    const mismatches: HostKeyPinMismatchError[] = [];
    const { store, pins } = memoryStore({}, {});
    installHostKeyPinStore({
      store,
      onMismatch: (error) => mismatches.push(error),
      onPinWriteFailed: () => undefined,
    });

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", undefined),
    ]);

    expect(admitted.map((host) => host.hostId)).toEqual(["host-1"]);
    expect(pins).toEqual({ "host-1": "pk-1" });
    expect(mismatches).toEqual([]);
  });

  it("admits the same key again without re-pinning", async () => {
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    const pin = vi.fn(store.pin);
    installHostKeyPinStore({
      store: { ...store, pin },
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", undefined),
    ]);

    expect(admitted).toHaveLength(1);
    expect(pin).not.toHaveBeenCalled();
  });

  it("refuses an unproved static key change and names the host", async () => {
    const mismatches: HostKeyPinMismatchError[] = [];
    const { store, pins } = memoryStore({ "host-1": "pk-1" }, {});
    installHostKeyPinStore({
      store,
      onMismatch: (error) => mismatches.push(error),
      onPinWriteFailed: () => undefined,
    });

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-IMPOSTER", undefined),
      item("host-2", "pk-2", undefined),
    ]);

    // The impostor is GONE from the list, so nothing downstream can dial it;
    // an unrelated host in the same answer is unaffected.
    expect(admitted.map((host) => host.hostId)).toEqual(["host-2"]);
    expect(pins["host-1"]).toBe("pk-1");
    expect(mismatches).toHaveLength(1);
    const refusal = mismatches[0];
    expect(refusal).toBeInstanceOf(HostKeyPinMismatchError);
    expect(refusal.hostId).toBe("host-1");
    expect(refusal.pinnedKey).toBe("pk-1");
    expect(refusal.offeredKey).toBe("pk-IMPOSTER");
    expect(refusal.message).toContain("host-1");
    expect(refusal.message).toContain(PIN_LOCATION);
  });

  it("is a pass-through for a shell with nowhere durable to pin", async () => {
    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", undefined),
    ]);
    expect(admitted).toHaveLength(1);
  });

  it("R3-5: still admits a first-sight host when the store's write rejects, and reports the failure instead of a mismatch", async () => {
    // RULE: applyHostKeyPins must not let a pin WRITE failure fail the whole
    // registry read - the caller's contract is a `{ kind }` union, and a
    // read-only userData or ENOSPC must not refuse every host in the answer.
    // Nothing is pinned, so nothing disagrees: this is a write failure, not a
    // mismatch.
    const writeFailures: Array<{
      readonly hostId: string;
      readonly cause: unknown;
    }> = [];
    const mismatches: HostKeyPinMismatchError[] = [];
    const rejection = new Error("read-only userData");
    const store: HostKeyPinStore = {
      read: () => Promise.resolve(null),
      readPq: () => Promise.resolve(null),
      readAllPq: () => Promise.reject(new Error("no shared reading")),
      pinPq: () => Promise.reject(rejection),
      pin: () => Promise.reject(rejection),
      describeLocation: () => PIN_LOCATION,
    };
    installHostKeyPinStore({
      store,
      onMismatch: (error) => mismatches.push(error),
      onPinWriteFailed: (hostId, cause) =>
        writeFailures.push({ hostId, cause }),
    });

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", undefined),
    ]);

    expect(admitted.map((host) => host.hostId)).toEqual(["host-1"]);
    expect(writeFailures).toEqual([{ hostId: "host-1", cause: rejection }]);
    expect(mismatches).toEqual([]);
  });

  it("R3-10: one of two concurrent first-sight pins for the same host wins and the other is refused, not reported as a write failure", async () => {
    // RULE: first sight is atomic per host. Both calls read an unpinned host,
    // so the decision cannot live between `read` and `pin` - it has to be the
    // store's own read-and-first-write, and the loser is a MISMATCH (a key
    // disagrees with what is pinned) rather than a write failure (nothing is
    // pinned, so nothing disagrees, and the host is admitted).
    const mismatches: HostKeyPinMismatchError[] = [];
    const writeFailures: string[] = [];
    const { store, pins } = memoryStore({}, {});
    installHostKeyPinStore({
      store,
      onMismatch: (error) => mismatches.push(error),
      onPinWriteFailed: (hostId) => writeFailures.push(hostId),
    });

    const [first, second] = await Promise.all([
      applyHostKeyPins([item("host-1", "pk-REAL", undefined)]),
      applyHostKeyPins([item("host-1", "pk-IMPOSTER", undefined)]),
    ]);

    const admitted = [...first, ...second];
    expect(admitted).toHaveLength(1);
    const winner = admitted[0];
    if (winner === undefined) throw new Error("expected one admitted host");
    expect(pins["host-1"]).toBe(winner.publicKey);
    expect(mismatches).toHaveLength(1);
    const refusal = mismatches[0];
    if (refusal === undefined) throw new Error("expected one refusal");
    expect(refusal.pinnedKey).toBe(winner.publicKey);
    expect(refusal.offeredKey).not.toBe(winner.publicKey);
    expect(writeFailures).toEqual([]);
  });

  it("drops a changed S on an unsequenced registry read", async () => {
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    installHostKeyPinStore({
      store,
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ hosts: [item("host-1", "pk-ROTATED", undefined)] }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      ),
    );

    const result = await fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "bearer",
    );

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("expected an ok result");
    expect(result.response.hosts).toEqual([]);
  });
});

describe("host post-quantum identity key pin", () => {
  function install(store: HostKeyPinStore): HostKeyPinMismatchError[] {
    const mismatches: HostKeyPinMismatchError[] = [];
    installHostKeyPinStore({
      store,
      onMismatch: (error) => mismatches.push(error),
      onPinWriteFailed: () => undefined,
    });
    return mismatches;
  }

  it("pins K on first sight and admits the host", async () => {
    const { store, pqPins } = memoryStore({}, {});
    const mismatches = install(store);

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", pqKeyWire("pq-1")),
    ]);

    expect(admitted.map((host) => host.hostId)).toEqual(["host-1"]);
    expect(pqPins).toEqual({ "host-1": pqKeyWire("pq-1") });
    expect(mismatches).toEqual([]);
  });

  it("admits a host whose K matches the pin", async () => {
    const { store } = memoryStore(
      { "host-1": "pk-1" },
      { "host-1": pqKeyWire("pq-1") },
    );
    const mismatches = install(store);

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", pqKeyWire("pq-1")),
    ]);

    expect(admitted).toHaveLength(1);
    expect(mismatches).toEqual([]);
  });

  it("keeps the pin and reports an unproved K change", async () => {
    const { store, pqPins } = memoryStore(
      { "host-1": "pk-1" },
      { "host-1": pqKeyWire("pq-1") },
    );
    const mismatches = install(store);

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", pqKeyWire("pq-IMPOSTER")),
      item("host-2", "pk-2", pqKeyWire("pq-2")),
    ]);

    expect(admitted.map((host) => host.hostId)).toEqual(["host-2"]);
    expect(pqPins["host-1"]).toBe(pqKeyWire("pq-1"));
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toBeInstanceOf(HostKeyPinMismatchError);
    expect(mismatches[0]?.hostId).toBe("host-1");
  });

  it.each([
    ["omits the field", undefined],
    ["answers null", null],
  ])(
    "refuses and reports a previously keyed row that %s",
    async (_name, pq) => {
      const { store, pqPins } = memoryStore(
        { "host-1": "pk-1" },
        { "host-1": pqKeyWire("pq-1") },
      );
      const mismatches = install(store);

      const admitted = await applyHostKeyPins([item("host-1", "pk-1", pq)]);

      expect(admitted).toEqual([]);
      expect(pqPins["host-1"]).toBe(pqKeyWire("pq-1"));
      expect(mismatches.map((error) => error.hostId)).toEqual(["host-1"]);
    },
  );

  it.each([
    ["omits the field", undefined],
    ["answers null", null],
  ])(
    "admits a never-keyed host whose row %s, pinning nothing",
    async (_name, pq) => {
      const { store, pqPins } = memoryStore({ "host-1": "pk-1" }, {});
      const mismatches = install(store);

      const admitted = await applyHostKeyPins([item("host-1", "pk-1", pq)]);

      expect(admitted).toHaveLength(1);
      expect(pqPins).toEqual({});
      expect(mismatches).toEqual([]);
    },
  );

  it("pins K the first time a host that was pinned without one gains it", async () => {
    const { store, pqPins } = memoryStore({ "host-1": "pk-1" }, {});
    const mismatches = install(store);

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", pqKeyWire("pq-1")),
    ]);

    expect(admitted).toHaveLength(1);
    expect(pqPins).toEqual({ "host-1": pqKeyWire("pq-1") });
    expect(mismatches).toEqual([]);
  });

  it("keeps numbered rows out of the unsequenced pin list", async () => {
    const { store, pins } = memoryStore({}, {});
    install(store);
    const legacy = item("direct", staticKeyHex("direct"), null);
    const numbered = {
      ...item("ordered", staticKeyHex("ordered"), null),
      registrationRevision: "0",
    };
    expect(await applyHostKeyPins([numbered, legacy])).toEqual([legacy]);
    expect(pins).toEqual({ direct: legacy.publicKey });
  });

  it("retires a queued observation when the profile changes during the initial K read", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { store } = memoryStore({}, {});
    const legacy = item("profile", staticKeyHex("profile"), null);
    install({
      ...store,
      registrations: memoryRegistrations,
      async readPq() {
        entered.resolve();
        await release.promise;
        return null;
      },
    });
    const first = applyHostKeyPins([legacy]);
    await entered.promise;
    const owner = { kind: "user", id: "caller" } as const;
    const base = "https://authn.example.test";
    const row = { ...legacy, owner, registrationRevision: "7" };
    vi.stubGlobal("fetch", async () => Response.json({ hosts: [row] }));
    const observation = fetchRegisteredHostsViaHttp(base, "jwt", {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: vi.fn(),
    });
    // The ordered reader waits on the very same first-read promise.
    const wait = firstHostPqRead(row.hostId, row.publicKey);
    if (!wait) throw new Error("expected an initial key comparison");
    const then = vi.spyOn(wait, "then");
    try {
      await vi.waitFor(() => expect(then).toHaveBeenCalled());
      install({ ...store, registrations: { ...memoryRegistrations } });
    } finally {
      then.mockRestore();
      release.resolve();
    }
    await first;
    const result = await observation;
    if (!("lookup" in result)) throw new Error("expected a withheld row");
    expect(result.lookup(row.hostId)).toMatchObject({
      kind: "withheld",
      reason: "retired",
    });
    expect(
      memoryRegistrations.get(hostRegistryUrl(base), row.hostId),
    ).toBeNull();
  });

  it("withholds a registration when the installed pin store has no ordered writer", async () => {
    const { store, pins } = memoryStore({}, {});
    const mismatches = install(store);
    const info = vi.fn();
    const row = {
      ...item("missing-adapter", staticKeyHex("missing-adapter"), null),
      owner: { kind: "user", id: "user-a" },
      registrationRevision: "0",
    };
    vi.stubGlobal("fetch", async () => Response.json({ hosts: [row] }));
    const result = await fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "bearer",
      {
        authority: {
          signal: new AbortController().signal,
          userId: "user-a",
          canAccess: () => true,
        },
        current: () => true,
        info,
      },
    );
    if (!("lookup" in result)) throw new Error("expected a withheld row");
    expect(result.lookup("missing-adapter")).toMatchObject({
      kind: "withheld",
      reason: "unavailable",
    });
    expect(
      memoryRegistrations.get(
        hostRegistryUrl("https://authn.example.test"),
        "missing-adapter",
      ),
    ).toBeNull();
    expect(pins).toEqual({});
    expect(mismatches).toEqual([]);
    expect(info).not.toHaveBeenCalled();
  });
  it("accepts the directory’s newer K and requires K even across a change of S", async () => {
    const owner = { kind: "user", id: "user-a" } as const;
    const authority = {
      userId: owner.id,
      signal: new AbortController().signal,
      canAccess: () => true,
    };
    const info = vi.fn();
    const read = { authority, current: () => true, info };
    const registry = "https://authn.example.test";
    const first = staticKeyHex("first");
    const second = staticKeyHex("second");
    const replacement = pqKeyWire("replacement");
    const list = async (
      registrationRevision: string,
      publicKey: string,
      pqPublicKey: string | null,
    ) => {
      const row = {
        ...item("host-1", publicKey, pqPublicKey),
        owner,
        registrationRevision,
      };
      vi.stubGlobal("fetch", async () => Response.json({ hosts: [row] }));
      const result = await fetchRegisteredHostsViaHttp(
        registry,
        "bearer",
        read,
      );

      return visibleRows(result).map((host) =>
        hostListItemToDirectoryEntry(host, "wss://relay.example.test"),
      );
    };

    expect(await list("7", first, pqKeyWire("original"))).toHaveLength(1);
    const rotated = await list("10", first, replacement);
    expect.soft(rotated).toHaveLength(1);
    expect.soft(await list("15", second, null)).toHaveLength(0);
    const repaired = await list("15", second, replacement);
    expect(repaired).toMatchObject([
      {
        publicKey: second,
        pqPublicKey: replacement,
        registrationRevision: "15",
      },
    ]);
    expect(info.mock.calls).toEqual([
      ["[host-key-pin] accepted changed key host=host-1"],
      ["[host-key-pin] accepted changed key host=host-1"],
    ]);
  });

  it("admits only unique, currently authorized personal, team, and sandbox rows", async () => {
    const authority = {
      userId: "viewer",
      signal: new AbortController().signal,
      canAccess: (_hostId: string, owner: { kind: string; id: string }) =>
        owner.kind === "team"
          ? owner.id === "team-visible"
          : owner.id === "viewer",
    };
    const read: RegistrationRead = {
      authority,
      current: () => true,
      info: vi.fn(),
    };
    const rows = [
      {
        ...item("personal", staticKeyHex("personal"), null),
        owner: { kind: "user", id: "viewer" },
        registrationRevision: "0",
      },
      {
        ...item("team", staticKeyHex("team"), null),
        owner: { kind: "team", id: "team-visible", name: "Visible" },
        registrationRevision: "0",
      },
      {
        ...item("personal-sandbox", staticKeyHex("personal-sandbox"), null),
        kind: "sandbox" as const,
        owner: { kind: "user", id: "viewer" },
        registrationRevision: "0",
      },
      {
        ...item("team-sandbox", staticKeyHex("team-sandbox"), null),
        kind: "sandbox" as const,
        owner: { kind: "team", id: "team-visible", name: "Visible" },
        registrationRevision: "0",
      },
      {
        ...item("foreign", staticKeyHex("foreign"), null),
        owner: { kind: "user", id: "elsewhere" },
        registrationRevision: "0",
      },
      {
        ...item("missing-owner", staticKeyHex("missing-owner"), null),
        registrationRevision: "0",
      },
      {
        ...item("claim-only", staticKeyHex("claim-only"), null),
        registrationRevision: "0",
      },
      {
        ...item("duplicate", staticKeyHex("duplicate-a"), null),
        owner: { kind: "user", id: "viewer" },
        registrationRevision: "0",
      },
      {
        ...item("duplicate", staticKeyHex("duplicate-b"), null),
        owner: { kind: "team", id: "team-visible", name: "Visible" },
        registrationRevision: "0",
      },
      {
        ...item("neighbour", staticKeyHex("neighbour"), null),
        owner: { kind: "user", id: "viewer" },
        registrationRevision: "0",
      },
    ] satisfies HostListItem[];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => Response.json({ hosts: rows })),
    );

    const result = await fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "bearer",
      read,
    );

    expect(visibleRows(result).map(({ hostId }) => hostId)).toEqual([
      "personal",
      "team",
      "personal-sandbox",
      "team-sandbox",
      "neighbour",
    ]);
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "duplicate",
      ),
    ).toBeNull();
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "foreign",
      ),
    ).toBeNull();
  });

  it.each([
    ["same", "7", "7", "pk-7", "pk-7", "pq-7", "pq-7", 1],
    ["skipped", "9", "15", "pk-9", "pk-9", "pq-9", "pq-15", 1],
    [
      "maximum",
      "15",
      "9223372036854775807",
      "pk-15",
      "pk-max",
      "pq-15",
      "pq-max",
      1,
    ],
  ] as const)(
    "orders valid decimal revisions (%s) through the directory reader",
    async (
      _name,
      firstRevision,
      nextRevision,
      firstS,
      nextS,
      firstK,
      nextK,
      acceptedCount,
    ) => {
      const owner = { kind: "user", id: "user-a" } as const;
      const authority = {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      };
      const read: RegistrationRead = {
        authority,
        current: () => true,
        info: vi.fn(),
      };
      const get = async (revision: string, s: string, k: string) => {
        const row = {
          ...item("revision-host", staticKeyHex(s), pqKeyWire(k)),
          owner,
          registrationRevision: revision,
        };
        vi.stubGlobal(
          "fetch",
          vi.fn<typeof fetch>(async () => Response.json({ hosts: [row] })),
        );
        const result = await fetchRegisteredHostsViaHttp(
          "https://authn.example.test",
          "bearer",
          read,
        );

        return visibleRows(result);
      };
      expect(await get(firstRevision, firstS, firstK)).toHaveLength(1);
      expect(await get(nextRevision, nextS, nextK)).toHaveLength(acceptedCount);
      expect(
        memoryRegistrations.get(
          "https://authn.example.test/api/v3/hosts",
          "revision-host",
        )?.accepted.registrationRevision,
      ).toBe(nextRevision);
    },
  );

  it.each(["", "00", "01", "+1", "-1", " 1", "1 ", "9223372036854775808"])(
    "control: rejects malformed registration revision %j before storing or publishing it",
    async (revision) => {
      const owner = { kind: "user", id: "user-a" } as const;
      const read: RegistrationRead = {
        authority: {
          userId: owner.id,
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current: () => true,
        info: vi.fn(),
      };
      const row = {
        ...item("bad-revision", staticKeyHex("bad"), null),
        owner,
        registrationRevision: revision,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => Response.json({ hosts: [row] })),
      );

      const result = await fetchRegisteredHostsViaHttp(
        "https://authn.example.test",
        "bearer",
        read,
      );

      expect(result.kind).toBe("failed");
      expect(
        memoryRegistrations.get(
          "https://authn.example.test/api/v3/hosts",
          "bad-revision",
        ),
      ).toBeNull();
    },
  );

  it("holds K through a keyless successor in either response order and admits its completion", async () => {
    const owner = { kind: "user", id: "user-a" } as const;
    let read: RegistrationRead = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: vi.fn(),
    };
    const fetchRow = async (revision: string, s: string, k: string | null) => {
      const row = {
        ...item("pending", staticKeyHex(s), k === null ? null : pqKeyWire(k)),
        owner,
        registrationRevision: revision,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => Response.json({ hosts: [row] })),
      );
      const result = await fetchRegisteredHostsViaHttp(
        "https://authn.example.test",
        "bearer",
        read,
      );

      return visibleRows(result);
    };
    await fetchRow("7", "old-s", "old-k");
    expect(await fetchRow("15", "new-s", null)).toHaveLength(0);
    expect(
      registrationStatus(
        memoryRegistrations,
        hostRegistryUrl("https://authn.example.test"),
        read.authority,
        {
          ...item("pending", staticKeyHex("new-s"), null),
          owner,
          registrationRevision: "15",
        },
      ),
    ).toBe("stale");
    expect(await fetchRow("11", "late-s", "late-k")).toHaveLength(0);
    read = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: vi.fn(),
    };
    expect(await fetchRow("15", "new-s", "new-k")).toHaveLength(1);
    expect(
      registrationStatus(
        memoryRegistrations,
        hostRegistryUrl("https://authn.example.test"),
        read.authority,
        {
          ...item("pending", staticKeyHex("new-s"), pqKeyWire("new-k")),
          owner,
          registrationRevision: "15",
        },
      ),
    ).toBe("current");
    expect(await fetchRow("19", "higher-s", "higher-k")).toHaveLength(1);
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "pending",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "19",
        pqPublicKey: pqKeyWire("higher-k"),
      },
      pending: null,
    });
  });

  it("permits an S-only rebind only for a host that has never held K", async () => {
    const owner = { kind: "user", id: "user-a" } as const;
    const read: RegistrationRead = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: vi.fn(),
    };
    const offer = async (revision: string, s: string) => {
      const row = {
        ...item("never-keyed", staticKeyHex(s), null),
        owner,
        registrationRevision: revision,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => Response.json({ hosts: [row] })),
      );
      const result = await fetchRegisteredHostsViaHttp(
        "https://authn.example.test",
        "bearer",
        read,
      );

      return visibleRows(result);
    };

    expect(await offer("7", "unkeyed-old")).toHaveLength(1);
    expect(await offer("15", "unkeyed-new")).toHaveLength(1);
    expect(
      memoryRegistrations.get(
        hostRegistryUrl("https://authn.example.test"),
        "never-keyed",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "15",
        publicKey: staticKeyHex("unkeyed-new"),
        pqPublicKey: null,
      },
      pending: null,
    });
  });

  it("keeps a completed successor when the same revision is later keyless", async () => {
    const owner = { kind: "user", id: "user-a" } as const;
    const authority = {
      userId: owner.id,
      signal: new AbortController().signal,
      canAccess: () => true,
    };
    const read: RegistrationRead = {
      authority,
      current: () => true,
      info: vi.fn(),
    };
    const offer = async (revision: string, s: string, k: string | null) => {
      const row = {
        ...item("reverse", staticKeyHex(s), k === null ? null : pqKeyWire(k)),
        owner,
        registrationRevision: revision,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => Response.json({ hosts: [row] })),
      );
      const result = await fetchRegisteredHostsViaHttp(
        "https://authn.example.test",
        "bearer",
        read,
      );

      return visibleRows(result);
    };

    await offer("7", "old", "old-k");
    expect(await offer("15", "new", "new-k")).toHaveLength(1);
    expect(await offer("15", "new", null)).toHaveLength(0);
    expect(
      memoryRegistrations.get(
        hostRegistryUrl("https://authn.example.test"),
        "reverse",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "15",
        publicKey: staticKeyHex("new"),
        pqPublicKey: pqKeyWire("new-k"),
      },
      pending: null,
    });
  });

  it("replaces A→B→A only at a higher revision and emits one sanitized INFO per changed pair", async () => {
    const owner = { kind: "user", id: "private-user@example.test" } as const;
    const info = vi.fn();
    const read: RegistrationRead = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info,
    };
    const offer = async (revision: string, s: string, k: string) => {
      const row = {
        ...item("host/log", staticKeyHex(s), pqKeyWire(k)),
        owner,
        registrationRevision: revision,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => Response.json({ hosts: [row] })),
      );
      const result = await fetchRegisteredHostsViaHttp(
        "https://authn.example.test",
        "bearer",
        read,
      );

      return visibleRows(result);
    };

    expect(await offer("7", "A", "K1")).toHaveLength(1);
    expect(await offer("10", "B", "K1")).toHaveLength(1);
    expect(await offer("15", "A", "K2")).toHaveLength(1);
    expect(await offer("15", "A", "K2")).toHaveLength(1);
    expect(await offer("19", "A", "K2")).toHaveLength(1);

    expect(info.mock.calls).toEqual([
      ["[host-key-pin] accepted changed key host=host_log"],
      ["[host-key-pin] accepted changed key host=host_log"],
    ]);
    expect(info.mock.calls.flat().join(" ")).not.toContain(owner.id);
  });

  it("does not let a withdrawn or newly authorized caller reuse the previous caller's response", async () => {
    const firstAbort = new AbortController();
    const owner = { kind: "team", id: "team-a", name: "Team A" } as const;
    const firstRead: RegistrationRead = {
      authority: {
        userId: "user-a",
        signal: firstAbort.signal,
        canAccess: () => true,
      },
      current: () => !firstAbort.signal.aborted,
      info: vi.fn(),
    };
    const row = {
      ...item("caller", staticKeyHex("caller-s"), null),
      owner,
      registrationRevision: "7",
    };
    let finish: ((response: Response) => void) | undefined;
    let sent: (() => void) | undefined;
    const dispatched = new Promise<void>((resolve) => {
      sent = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
            sent?.();
          }),
      ),
    );
    const pending = fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "old-bearer",
      firstRead,
    );
    await dispatched;
    firstAbort.abort();
    finish?.(Response.json({ hosts: [row] }));
    await expect(pending).resolves.toMatchObject({
      kind: "discarded",
    });

    const secondRead: RegistrationRead = {
      authority: {
        userId: "viewer-b",
        signal: new AbortController().signal,
        canAccess: (_id, candidate) =>
          candidate.kind === "team" && candidate.id === owner.id,
      },
      current: () => true,
      info: vi.fn(),
    };
    const freshFetch = vi.fn<typeof fetch>(async () =>
      Response.json({ hosts: [row] }),
    );
    vi.stubGlobal("fetch", freshFetch);
    const fresh = await fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "new-bearer",
      secondRead,
    );

    expect(visibleRows(fresh)).toHaveLength(1);
    expect(freshFetch).toHaveBeenCalledTimes(1);
    expect(
      memoryRegistrations.get(
        hostRegistryUrl("https://authn.example.test"),
        "caller",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "7",
        publicKey: staticKeyHex("caller-s"),
      },
      pending: null,
    });
  });

  it("keeps equivalent S and first K fills, rejects equal conflicts, and permits only an explicit surviving K", async () => {
    const owner = { kind: "user", id: "user-a" } as const;
    const authority = {
      userId: owner.id,
      signal: new AbortController().signal,
      canAccess: () => true,
    };
    const read: RegistrationRead = {
      authority,
      current: () => true,
      info: vi.fn(),
    };
    const offer = async (revision: string, s: string, k: string | null) => {
      const row = {
        ...item("transition", s, k === null ? null : pqKeyWire(k)),
        owner,
        registrationRevision: revision,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => Response.json({ hosts: [row] })),
      );
      const result = await fetchRegisteredHostsViaHttp(
        "https://authn.example.test",
        "bearer",
        read,
      );

      return visibleRows(result);
    };
    const s1 = staticKeyHex("transition-s1");
    const s2 = staticKeyHex("transition-s2");

    expect(await offer("7", s1, null)).toHaveLength(1);
    expect(await offer("7", s1.toUpperCase(), null)).toHaveLength(1);
    expect(await offer("7", s1, "first-fill")).toHaveLength(1);
    expect(await offer("7", s1, "first-fill")).toHaveLength(1);
    expect(await offer("7", s1, "conflicting-fill")).toHaveLength(0);
    expect(await offer("15", s2, "first-fill")).toHaveLength(1);
    expect(await offer("15", s1, "other-k")).toHaveLength(0);
    expect(
      memoryRegistrations.get(
        hostRegistryUrl("https://authn.example.test"),
        "transition",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "15",
        publicKey: s2,
        pqPublicKey: pqKeyWire("first-fill"),
      },
      pending: null,
    });
    expect(
      registrationStatus(
        memoryRegistrations,
        hostRegistryUrl("https://authn.example.test"),
        authority,
        {
          ...item("transition", s2, pqKeyWire("first-fill")),
          owner,
          registrationRevision: "15",
        },
      ),
    ).toBe("current");
  });

  it("does not let an unnumbered legacy row advance ordered history", async () => {
    const owner = { kind: "user", id: "user-a" } as const;
    const read: RegistrationRead = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: vi.fn(),
    };
    const revisioned = {
      ...item("legacy", staticKeyHex("legacy"), null),
      owner,
      registrationRevision: "7",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => Response.json({ hosts: [revisioned] })),
    );
    const first = await fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "bearer",
      read,
    );
    expect(visibleRows(first)).toHaveLength(1);

    const unnumbered = {
      ...item("legacy", staticKeyHex("legacy-new"), null),
      owner,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => Response.json({ hosts: [unnumbered] })),
    );
    const oldReader = await fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "bearer",
      read,
    );

    expect(visibleRows(oldReader)).toEqual([]);
    if ("lookup" in oldReader)
      expect(oldReader.lookup("legacy")).toMatchObject({
        kind: "withheld",
        reason: "unnumbered",
      });
    expect(
      memoryRegistrations.get(
        hostRegistryUrl("https://authn.example.test"),
        "legacy",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "7",
        publicKey: staticKeyHex("legacy"),
        pqPublicKey: null,
      },
      pending: null,
    });
  });

  it("rechecks access before a delayed writer commits and keeps registries independent", async () => {
    let allowed = true;
    const authority = {
      userId: "user-a",
      signal: new AbortController().signal,
      canAccess: () => allowed,
    };
    const read: RegistrationRead = {
      authority,
      current: () => true,
      info: vi.fn(),
    };
    const row = {
      ...item("scope", staticKeyHex("scope"), null),
      owner: { kind: "user", id: "user-a" } as const,
      registrationRevision: "7",
    };
    const delayedStore = {
      ...memoryRegistrations,
      async settle(...args: Parameters<RegistrationStore["settle"]>) {
        allowed = false;
        await Promise.resolve();
        return memoryRegistrations.settle(...args);
      },
    };
    const refused = await readWithStore(
      delayedStore,
      "https://authn.example.test/api/v3/hosts",
      [row],
      read,
    );

    expect(refused).toEqual([]);
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "scope",
      ),
    ).toBeNull();
    allowed = true;
    const firstRegistry = await readWithStore(
      memoryRegistrations,
      "https://authn.example.test/api/v3/hosts",
      [row],
      read,
    );
    const secondRegistry = await readWithStore(
      memoryRegistrations,
      "https://other.example.test/api/v3/hosts",
      [row],
      read,
    );
    expect(firstRegistry).toHaveLength(1);
    expect(secondRegistry).toHaveLength(1);
    await readWithStore(
      memoryRegistrations,
      "https://authn.example.test/api/v3/hosts",
      [
        {
          ...row,
          registrationRevision: "15",
          publicKey: staticKeyHex("scope-next"),
        },
      ],
      read,
    );
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "scope",
      )?.accepted.registrationRevision,
    ).toBe("15");
    expect(
      memoryRegistrations.get(
        "https://other.example.test/api/v3/hosts",
        "scope",
      )?.accepted.registrationRevision,
    ).toBe("7");
    expect(
      memoryRegistrations.get(
        "https://other.example.test/api/v3/hosts",
        "scope",
      ),
    ).not.toBe(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "scope",
      ),
    );
  });

  it("decides delayed writers against the latest committed registration", async () => {
    const owner = { kind: "user", id: "user-a" } as const;
    const read: RegistrationRead = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: vi.fn(),
    };
    let releaseFirst: (() => void) | undefined;
    let firstStarted: (() => void) | undefined;
    const firstIsWaiting = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let writes = 0;
    const delayedStore = {
      ...memoryRegistrations,
      async settle(...args: Parameters<RegistrationStore["settle"]>) {
        writes += 1;
        if (writes === 1) {
          firstStarted?.();
          await release;
        }
        return memoryRegistrations.settle(...args);
      },
    };
    const row = (revision: string, s: string) => ({
      ...item("delayed", staticKeyHex(s), null),
      owner,
      registrationRevision: revision,
    });
    const olderWrite = readWithStore(
      delayedStore,
      "https://authn.example.test/api/v3/hosts",
      [row("11", "old")],
      read,
    );
    await firstIsWaiting;
    const currentWrite = await readWithStore(
      delayedStore,
      "https://authn.example.test/api/v3/hosts",
      [row("15", "current")],
      read,
    );
    releaseFirst?.();
    const staleWrite = await olderWrite;

    expect(currentWrite.map(({ publicKey }) => publicKey)).toEqual([
      staticKeyHex("current"),
    ]);
    expect(staleWrite).toEqual([]);
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "delayed",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "15",
        publicKey: staticKeyHex("current"),
      },
      pending: null,
    });
  });

  it("does not commit a registration after its caller listener goes stale in the writer", async () => {
    let current = true;
    const owner = { kind: "user", id: "user-a" } as const;
    const read: RegistrationRead = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => current,
      info: vi.fn(),
    };
    const staleStore = {
      ...memoryRegistrations,
      async settle(...args: Parameters<RegistrationStore["settle"]>) {
        current = false;
        return memoryRegistrations.settle(...args);
      },
    };
    const row = {
      ...item("listener", staticKeyHex("listener"), null),
      owner,
      registrationRevision: "7",
    };

    const result = await readWithStore(
      staleStore,
      hostRegistryUrl("https://authn.example.test"),
      [row],
      read,
    );

    expect(result).toEqual([]);
    expect(
      memoryRegistrations.get(
        hostRegistryUrl("https://authn.example.test"),
        "listener",
      ),
    ).toBeNull();
    expect(read.info).not.toHaveBeenCalled();
  });

  it("keeps registration history through a Give while requiring fresh access to the new owner", async () => {
    const firstOwner = { kind: "user", id: "user-a" } as const;
    const teamOwner = { kind: "team", id: "team-a", name: "Team A" } as const;
    const authority = {
      userId: firstOwner.id,
      signal: new AbortController().signal,
      canAccess: () => true,
    };
    const firstRead: RegistrationRead = {
      authority,
      current: () => true,
      info: vi.fn(),
    };
    const row = (owner: typeof firstOwner | typeof teamOwner) => ({
      ...item("give", staticKeyHex("give-s"), pqKeyWire("give-k")),
      owner,
      registrationRevision: "7",
    });
    const personal = await readWithStore(
      memoryRegistrations,
      hostRegistryUrl("https://authn.example.test"),
      [row(firstOwner)],
      firstRead,
    );
    expect(personal).toHaveLength(1);

    const viewerAbort = new AbortController();
    const teamRead: RegistrationRead = {
      authority: {
        userId: "viewer",
        signal: viewerAbort.signal,
        canAccess: (_id, owner) =>
          owner.kind === "team" && owner.id === "team-a",
      },
      current: () => true,
      info: vi.fn(),
    };
    const team = await readWithStore(
      memoryRegistrations,
      hostRegistryUrl("https://authn.example.test"),
      [row(teamOwner)],
      teamRead,
    );
    expect(team).toHaveLength(1);
    expect(
      registrationStatus(
        memoryRegistrations,
        hostRegistryUrl("https://authn.example.test"),
        teamRead.authority,
        row(teamOwner),
      ),
    ).toBe("current");
    viewerAbort.abort();
    expect(
      registrationStatus(
        memoryRegistrations,
        hostRegistryUrl("https://authn.example.test"),
        teamRead.authority,
        row(teamOwner),
      ),
    ).toBe("stale");
    expect(
      memoryRegistrations.get(
        hostRegistryUrl("https://authn.example.test"),
        "give",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "7",
        publicKey: staticKeyHex("give-s"),
        pqPublicKey: pqKeyWire("give-k"),
      },
      pending: null,
    });
  });

  it("ignores a K learned under another S: once the new S is remembered the new K pins on first sight with no refusal", async () => {
    const { store, pqPins, pqBoundTo } = memoryStore(
      { "host-1": "pk-S2" },
      { "host-1": pqKeyWire("pq-UNDER-S1") },
    );
    pqBoundTo["host-1"] = "pk-S1";
    const mismatches = install(store);

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-S2", pqKeyWire("pq-UNDER-S2")),
    ]);

    expect(admitted.map((host) => host.hostId)).toEqual(["host-1"]);
    expect(mismatches).toEqual([]);
    expect(pqPins["host-1"]).toBe(pqKeyWire("pq-UNDER-S2"));
    expect(pqBoundTo["host-1"]).toBe("pk-S2");
  });

  it("a K held under another S blocks a missing-K row without supplying that K", async () => {
    const { store, pqBoundTo } = memoryStore(
      { "host-1": "pk-S2" },
      { "host-1": pqKeyWire("pq-UNDER-S1") },
    );
    pqBoundTo["host-1"] = "pk-S1";
    const mismatches = install(store);

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-S2", undefined),
    ]);

    expect(admitted).toEqual([]);
    expect(heldHostPqKey("host-1", "pk-S2")).toBeNull();
    expect(acceptHostPqKeyForDial("host-1", "pk-S2", null)).toBe(false);
    expect(mismatches).toEqual([]);
  });

  it("refuses the loser of two concurrent first-sight K pins", async () => {
    const { store, pqPins } = memoryStore({}, {});
    const mismatches = install(store);

    const [first, second] = await Promise.all([
      applyHostKeyPins([item("host-1", "pk-1", pqKeyWire("pq-REAL"))]),
      applyHostKeyPins([item("host-1", "pk-1", pqKeyWire("pq-IMPOSTER"))]),
    ]);

    const admitted = [...first, ...second];
    expect(admitted).toHaveLength(1);
    expect(pqPins["host-1"]).toBe(admitted[0]?.pqPublicKey);
    expect(mismatches).toHaveLength(1);
  });

  it("through the direct fetch a previously keyed row without K is refused beside an unrelated host", async () => {
    const { store } = memoryStore(
      { "host-1": "pk-1" },
      { "host-1": pqKeyWire("pq-1") },
    );
    const mismatches = install(store);
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            hosts: [
              item("host-1", "pk-1", undefined),
              item("host-2", "pk-2", undefined),
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const result = await fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "bearer",
    );

    if (result.kind !== "ok") throw new Error("expected an ok result");
    const byId = new Map(
      result.response.hosts.map((host) => [host.hostId, host.pqPublicKey]),
    );
    expect(byId.has("host-1")).toBe(false);
    expect(byId.has("host-2")).toBe(true);
    expect(byId.get("host-2") ?? null).toBeNull();
    expect(mismatches.map((error) => error.hostId)).toEqual(["host-1"]);
  });

  it("refuses a sequential K replacement without registration evidence", async () => {
    const { store, pqPins } = memoryStore({ "host-1": "pk-1" }, {});
    const mismatches = install(store);
    await applyHostKeyPins([item("host-1", "pk-1", pqKeyWire("pq-WINNER"))]);

    const admitted = await applyHostKeyPins([
      item("host-1", "pk-1", pqKeyWire("pq-LOSER")),
    ]);

    expect(admitted).toEqual([]);
    expect(mismatches).toHaveLength(1);
    expect(pqPins["host-1"]).toBe(pqKeyWire("pq-WINNER"));
  });

  it.each(MALFORMED_PQ_KEYS.map((key) => [key.length, key] as const))(
    "never pins, remembers or passes on a malformed K (length %i), and raises no changed-key report",
    async (_length, malformed) => {
      const { store, pqPins } = memoryStore({ "host-1": "pk-1" }, {});
      const pinPq = vi.fn(store.pinPq);
      const mismatches: HostKeyPinMismatchError[] = [];
      installHostKeyPinStore({
        store: { ...store, pinPq },
        onMismatch: (error) => mismatches.push(error),
        onPinWriteFailed: () => undefined,
      });

      const admitted = await applyHostKeyPins([
        item("host-1", "pk-1", malformed),
      ]);

      expect(pinPq).not.toHaveBeenCalled();
      expect(pqPins).toEqual({});
      expect(mismatches).toEqual([]);
      // Visible but unusable: the row stays, and no dial may use its K.
      expect(admitted.map((host) => host.pqPublicKey)).toEqual([malformed]);
      expect(acceptHostPqKeyForDial("host-1", "pk-1", malformed)).toBe(false);
    },
  );

  it("a malformed K does not replace a remembered K, and the valid K stays in force afterwards", async () => {
    const { store, pqPins } = memoryStore(
      { "host-1": "pk-1" },
      { "host-1": pqKeyWire("pq-1") },
    );
    const mismatches = install(store);

    await applyHostKeyPins([item("host-1", "pk-1", "not-base64!!")]);
    const later = await applyHostKeyPins([item("host-1", "pk-1", undefined)]);

    expect(pqPins["host-1"]).toBe(pqKeyWire("pq-1"));
    expect(later).toEqual([]);
    expect(mismatches.map((error) => error.hostId)).toEqual([
      "host-1",
      "host-1",
    ]);
  });

  it("keeps hybrid available after a failed write and retries the pin", async () => {
    vi.useFakeTimers();
    const { store, pqPins } = memoryStore({ "host-1": "pk-1" }, {});
    const failed = Promise.withResolvers<void>();
    const persisted = Promise.withResolvers<void>();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let writes = 0;
    const mismatches = install({
      ...store,
      pinPq: async (hostId, publicKey, pqPublicKey) => {
        writes += 1;
        if (writes === 1) {
          failed.resolve();
          throw new Error("read-only userData");
        }
        const result = await store.pinPq(hostId, publicKey, pqPublicKey);
        persisted.resolve();
        return result;
      },
    });
    try {
      const key = pqKeyWire("pq-1");
      expect(
        await applyHostKeyPins([item("host-1", "pk-1", key)]),
      ).toHaveLength(1);
      await failed.promise;
      await vi.advanceTimersByTimeAsync(0);
      expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(true);
      expect(
        await applyHostKeyPins([item("host-1", "pk-1", undefined)]),
      ).toEqual([]);
      expect(
        await applyHostKeyPins([item("host-1", "pk-1", pqKeyWire("pq-2"))]),
      ).toEqual([]);
      expect(mismatches.map((error) => error.hostId)).toEqual([
        "host-1",
        "host-1",
      ]);
      expect(warn).toHaveBeenCalledWith(
        "[host-key-pin] unable to persist a post-quantum pin; retrying",
      );
      await vi.advanceTimersByTimeAsync(1000);
      await persisted.promise;
      expect(pqPins["host-1"]).toBe(key);
    } finally {
      clearHostKeyPinStore();
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it("dials a newly learned key while its durable pin is pending", async () => {
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const persisted = Promise.withResolvers<void>();
    install({
      ...store,
      pinPq: async (hostId, publicKey, pqPublicKey) => {
        entered.resolve();
        await release.promise;
        const result = await store.pinPq(hostId, publicKey, pqPublicKey);
        persisted.resolve();
        return result;
      },
    });
    const key = pqKeyWire("pending-pin");
    const admitted = await applyHostKeyPins([item("host-1", "pk-1", key)]);
    await entered.promise;
    expect(admitted).toHaveLength(1);
    expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(true);
    release.resolve();
    await persisted.promise;
  });

  it("reports and fences later dials when a concurrent stored pin wins", async () => {
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    const result = Promise.withResolvers<string>();
    const reported = Promise.withResolvers<HostKeyPinMismatchError>();
    installHostKeyPinStore({
      store: { ...store, pinPq: () => result.promise },
      onMismatch: (error) => reported.resolve(error),
      onPinWriteFailed: () => undefined,
    });
    const key = pqKeyWire("racing-offer");
    expect(await applyHostKeyPins([item("host-1", "pk-1", key)])).toHaveLength(
      1,
    );
    expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(true);
    result.resolve(pqKeyWire("stored-winner"));
    expect((await reported.promise).hostId).toBe("host-1");
    expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(false);
  });

  it.each(["different", "empty"])(
    "retries an unreadable K store and handles %s on recovery",
    async (outcome) => {
      vi.useFakeTimers();
      const key = pqKeyWire("unreadable-store");
      const stored = pqKeyWire("stored-different");
      const { store, pqPins } = memoryStore(
        { "host-1": "pk-1" },
        outcome === "different" ? { "host-1": stored } : {},
      );
      let readable = false;
      const pinPq = vi.fn(store.pinPq);
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const mismatches = install({
        ...store,
        pinPq,
        readPq: (hostId, publicKey) =>
          readable
            ? store.readPq(hostId, publicKey)
            : Promise.reject(new Error("unreadable")),
        readAllPq: () =>
          readable
            ? store.readAllPq()
            : Promise.reject(new Error("unreadable")),
      });
      try {
        expect(
          await applyHostKeyPins([item("host-1", "pk-1", key)]),
        ).toHaveLength(1);
        expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(pinPq).not.toHaveBeenCalled();
        expect(
          await applyHostKeyPins([item("host-1", "pk-1", undefined)]),
        ).toEqual([]);
        readable = true;
        await vi.advanceTimersByTimeAsync(2000);
        if (outcome === "different") {
          expect(mismatches).toHaveLength(2);
          expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(false);
          expect(pinPq).not.toHaveBeenCalled();
        } else {
          expect(pqPins["host-1"]).toBe(key);
          expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(true);
        }
      } finally {
        clearHostKeyPinStore();
        vi.useRealTimers();
        warn.mockRestore();
      }
    },
  );

  it("admits a never-keyed host when its K store cannot be read", async () => {
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pinPq = vi.fn(store.pinPq);
    install({
      ...store,
      pinPq,
      readPq: () => Promise.reject(new Error("unreadable")),
    });
    expect(
      await applyHostKeyPins([item("host-1", "pk-1", undefined)]),
    ).toHaveLength(1);
    expect(acceptHostPqKeyForDial("host-1", "pk-1", null)).toBe(true);
    expect(pinPq).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not dial an offered K until the first stored-key comparison finishes", async () => {
    const stored = pqKeyWire("stored");
    const offered = pqKeyWire("offered");
    const { store } = memoryStore({ "host-1": "pk-1" }, { "host-1": stored });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const mismatches = install({
      ...store,
      readPq: async (hostId, publicKey) => {
        entered.resolve();
        await release.promise;
        return store.readPq(hostId, publicKey);
      },
    });
    const pending = applyHostKeyPins([item("host-1", "pk-1", offered)]);
    await entered.promise;
    expect(acceptHostPqKeyForDial("host-1", "pk-1", offered)).toBe(false);
    release.resolve();
    expect(await pending).toEqual([]);
    expect(mismatches).toHaveLength(1);
    expect(acceptHostPqKeyForDial("host-1", "pk-1", offered)).toBe(false);
    expect(
      await applyHostKeyPins([item("host-1", "pk-1", stored)]),
    ).toHaveLength(1);
    expect(acceptHostPqKeyForDial("host-1", "pk-1", stored)).toBe(true);
  });

  it("accepts equivalent encodings of a static key with the same stored K", async () => {
    const hex = "ab".repeat(32);
    const base64 = btoa(String.fromCharCode(...new Uint8Array(32).fill(0xab)));
    const key = pqKeyWire("same-static-key");
    const { store } = memoryStore({ "host-1": hex }, {});
    install({ ...store, readPq: async () => key });
    expect(await applyHostKeyPins([item("host-1", base64, key)])).toHaveLength(
      1,
    );
    expect(acceptHostPqKeyForDial("host-1", base64, key)).toBe(true);
  });

  it("fences a pending dial when the classical pin read finds a mismatch", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<string | null>();
    const { store } = memoryStore({}, {});
    install({
      ...store,
      read: () => {
        entered.resolve();
        return release.promise;
      },
    });
    const key = pqKeyWire("pending-static-mismatch");
    const admission = applyHostKeyPins([item("host-1", "offered-static", key)]);
    await entered.promise;
    expect(acceptHostPqKeyForPendingDial("host-1", "offered-static", key)).toBe(
      true,
    );
    release.resolve("different-static");
    expect(await admission).toEqual([]);
    expect(acceptHostPqKeyForDial("host-1", "offered-static", key)).toBe(false);
  });

  it("drops a changed K on an unsequenced registry read", async () => {
    const { store } = memoryStore(
      { "host-1": "pk-1" },
      { "host-1": pqKeyWire("pq-1") },
    );
    install(store);
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            hosts: [item("host-1", "pk-1", pqKeyWire("pq-ROTATED"))],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const result = await fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "bearer",
    );

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("expected an ok result");
    expect(result.response.hosts).toEqual([]);
  });
});

describe("post-quantum key signals between processes", () => {
  it("signals a stored K that a recovered read finds behind a keyless row, and a process that applies it stops dialing that row keyless", async () => {
    vi.useFakeTimers();
    const stored = pqKeyWire("recovered-behind-keyless");
    const { store } = memoryStore({ "host-1": "pk-1" }, { "host-1": stored });
    let readable = false;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installHostKeyPinStore({
      store: {
        ...store,
        hasPqPin: (hostId) => readable && store.hasPqPin?.(hostId) === true,
        readPq: (hostId, publicKey) =>
          readable
            ? store.readPq(hostId, publicKey)
            : Promise.reject(new Error("unreadable")),
      },
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });
    const signals: HostPqKeySignal[] = [];
    const stopObserving = observeHostPqKeySignals((signal) =>
      signals.push(signal),
    );
    try {
      expect(
        await applyHostKeyPins([item("host-1", "pk-1", undefined)]),
      ).toHaveLength(1);
      readable = true;
      await vi.advanceTimersByTimeAsync(1000);

      expect(signals).toEqual([
        {
          kind: "held",
          hostId: "host-1",
          publicKey: "pk-1",
          pqPublicKey: stored,
        },
      ]);
      expect(acceptHostPqKeyForDial("host-1", "pk-1", null)).toBe(false);

      // Another process of the app, with no store, that admitted the same
      // keyless row before the signal reached it.
      vi.resetModules();
      const other = await import("../host-key-pin");
      expect(
        await other.applyHostKeyPins([item("host-1", "pk-1", undefined)]),
      ).toHaveLength(1);
      expect(other.acceptHostPqKeyForDial("host-1", "pk-1", null)).toBe(true);
      other.applyHostPqKeySignal(signals[0]);
      expect(other.acceptHostPqKeyForDial("host-1", "pk-1", null)).toBe(false);
      expect(other.acceptHostPqKeyForDial("host-1", "pk-1", stored)).toBe(true);
      expect(
        await other.applyHostKeyPins([item("host-1", "pk-1", undefined)]),
      ).toEqual([]);
    } finally {
      stopObserving();
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it("fences the host when a signal holds a K other than the one this process holds", () => {
    const signals: HostPqKeySignal[] = [];
    const stopObserving = observeHostPqKeySignals((signal) =>
      signals.push(signal),
    );
    const own = pqKeyWire("held-here");
    const elsewhere = pqKeyWire("held-elsewhere");
    try {
      expect(acceptHostPqKeyForDial("host-1", "pk-1", own)).toBe(true);
      applyHostPqKeySignal({
        kind: "held",
        hostId: "host-1",
        publicKey: "pk-1",
        pqPublicKey: elsewhere,
      });

      expect(signals.map((signal) => signal.kind)).toEqual([
        "held",
        "conflict",
      ]);
      expect(acceptHostPqKeyForDial("host-1", "pk-1", own)).toBe(false);
      expect(acceptHostPqKeyForDial("host-1", "pk-1", elsewhere)).toBe(false);
    } finally {
      stopObserving();
    }
  });

  it("a snapshot applied in a fresh process admits and refuses exactly as this one does", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const held = pqKeyWire("snapshot-held");
    const fenced = pqKeyWire("snapshot-fenced");
    const rows = [
      item("host-1", "pk-1", undefined),
      item("host-1", "pk-1", held),
      item("host-3", "pk-3", undefined),
    ];
    const admissionsOf = async (
      apply: (hosts: readonly HostListItem[]) => Promise<HostListItem[]>,
      accept: (
        hostId: string,
        publicKey: string,
        pqPublicKey: string | null,
      ) => boolean,
    ) => ({
      rows: (await apply(rows)).map((row) => [
        row.hostId,
        row.pqPublicKey ?? null,
      ]),
      dials: [
        accept("host-1", "pk-1", null),
        accept("host-1", "pk-1", held),
        accept("host-2", "pk-2", fenced),
        accept("host-2", "pk-2", null),
      ],
    });
    try {
      expect(acceptHostPqKeyForDial("host-1", "pk-1", held)).toBe(true);
      expect(acceptHostPqKeyForDial("host-2", "pk-2", fenced)).toBe(true);
      applyHostPqKeySignal({
        kind: "held",
        hostId: "host-2",
        publicKey: "pk-2",
        pqPublicKey: pqKeyWire("held-elsewhere"),
      });

      const snapshot = snapshotHostPqKeySignals();
      expect(snapshot).toEqual([
        {
          kind: "held",
          hostId: "host-1",
          publicKey: "pk-1",
          pqPublicKey: held,
        },
        {
          kind: "held",
          hostId: "host-2",
          publicKey: "pk-2",
          pqPublicKey: fenced,
        },
        { kind: "conflict", hostId: "host-2", publicKey: "pk-2" },
      ]);
      const here = await admissionsOf(applyHostKeyPins, acceptHostPqKeyForDial);
      expect(here).toEqual({
        rows: [
          ["host-1", held],
          ["host-3", null],
        ],
        dials: [false, true, false, false],
      });

      vi.resetModules();
      const fresh = await import("../host-key-pin");
      for (const signal of snapshot) fresh.applyHostPqKeySignal(signal);
      expect(
        await admissionsOf(
          fresh.applyHostKeyPins,
          fresh.acceptHostPqKeyForDial,
        ),
      ).toEqual(here);
    } finally {
      warn.mockRestore();
    }
  });

  it("reads the K held under an S in either encoding, and null where none is held", () => {
    const hex = "ab".repeat(32);
    const base64 = btoa(String.fromCharCode(...new Uint8Array(32).fill(0xab)));
    const key = pqKeyWire("held-key-read");

    expect(heldHostPqKey("host-1", base64)).toBeNull();
    expect(acceptHostPqKeyForDial("host-1", hex, key)).toBe(true);
    expect(heldHostPqKey("host-1", base64)).toBe(key);
  });
});

describe("a host fenced by a conflict signal", () => {
  it("is refused its matching row, announces no held K and writes no pin", async () => {
    const key = pqKeyWire("fenced-before-first-sight");
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    const pinPq = vi.fn(store.pinPq);
    installHostKeyPinStore({
      store: { ...store, pinPq },
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });
    applyHostPqKeySignal({
      kind: "conflict",
      hostId: "host-1",
      publicKey: "pk-1",
    });
    const signals: HostPqKeySignal[] = [];
    const stopObserving = observeHostPqKeySignals((signal) =>
      signals.push(signal),
    );
    try {
      await expect(
        applyHostKeyPins([item("host-1", "pk-1", key)]),
      ).resolves.toEqual([]);

      expect(signals).toEqual([]);
      expect(pinPq).not.toHaveBeenCalled();
    } finally {
      stopObserving();
    }
  });

  it("stops the pin write it was still retrying", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    const failed = Promise.withResolvers<void>();
    const readPq = vi.fn(store.readPq);
    const pinPq = vi.fn(() => {
      failed.resolve();
      return Promise.reject(new Error("read-only userData"));
    });
    installHostKeyPinStore({
      store: { ...store, readPq, pinPq },
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });
    try {
      await applyHostKeyPins([
        item("host-1", "pk-1", pqKeyWire("retry-then-fence")),
      ]);
      await failed.promise;
      await vi.advanceTimersByTimeAsync(0);
      const attempts = [readPq.mock.calls.length, pinPq.mock.calls.length];

      applyHostPqKeySignal({
        kind: "conflict",
        hostId: "host-1",
        publicKey: "pk-1",
      });
      // Longer than the retry delay's ceiling.
      await vi.advanceTimersByTimeAsync(120_000);

      expect([readPq.mock.calls.length, pinPq.mock.calls.length]).toEqual(
        attempts,
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("one reading of the stored K for the hosts of a repeated pass", () => {
  const stored = pqKeyWire("shared-reading");
  const rows = [
    item("host-a", "pk-a", stored),
    item("host-b", "pk-b", undefined),
  ];

  /** Two admitted hosts, so the next pass compares both for a second time. */
  async function admittedOnce() {
    const memory = memoryStore(
      { "host-a": "pk-a", "host-b": "pk-b" },
      { "host-a": stored },
    );
    const readPq = vi.fn(memory.store.readPq);
    const mismatches: HostKeyPinMismatchError[] = [];
    const pinning = {
      store: { ...memory.store, readPq },
      onMismatch: (error: HostKeyPinMismatchError) => {
        mismatches.push(error);
      },
      onPinWriteFailed: () => undefined,
    };
    installHostKeyPinStore(pinning);
    expect(await applyHostKeyPins(rows)).toHaveLength(2);
    readPq.mockClear();
    return { memory, pinning, readPq, mismatches };
  }

  it("answers every host of the pass", async () => {
    const { pinning, readPq } = await admittedOnce();
    const readAllPq = vi.spyOn(pinning.store, "readAllPq");

    expect(await applyHostKeyPins(rows)).toHaveLength(2);

    expect(readAllPq).toHaveBeenCalledTimes(1);
    expect(readPq).not.toHaveBeenCalled();
  });

  it("refuses and reports a host whose stored K is no longer the one held", async () => {
    const { memory, mismatches } = await admittedOnce();
    memory.pqPins["host-a"] = pqKeyWire("replaced-in-the-store");

    expect((await applyHostKeyPins(rows)).map((host) => host.hostId)).toEqual([
      "host-b",
    ]);

    expect(mismatches.map((error) => error.hostId)).toEqual(["host-a"]);
  });

  it("asks again for a host whose turn comes after a write", async () => {
    const { memory, pinning, readPq, mismatches } = await admittedOnce();
    let written = false;
    const readAllPq = pinning.store.readAllPq;
    pinning.store.readAllPq = async () => ({
      ...(await readAllPq()),
      isCurrent: () => !written,
    });
    pinning.store.read = (hostId) => {
      if (hostId === "host-b") {
        // Between the shared reading and this host's use of it.
        memory.pqPins["host-b"] = pqKeyWire("written-during-the-pass");
        memory.pqBoundTo["host-b"] = "pk-b";
        written = true;
      }
      return memory.store.read(hostId);
    };

    // The keyless row may not pass on the reading's older "nothing stored".
    expect((await applyHostKeyPins(rows)).map((host) => host.hostId)).toEqual([
      "host-a",
    ]);

    expect(readPq.mock.calls).toEqual([["host-b", "pk-b"]]);
    expect(mismatches.map((error) => error.hostId)).toEqual(["host-b"]);
    expect(acceptHostPqKeyForDial("host-b", "pk-b", null)).toBe(false);
  });

  it("leaves each host to its own read when the reading fails", async () => {
    vi.useFakeTimers();
    try {
      const { pinning, readPq } = await admittedOnce();
      const readAllPq = vi.fn(() =>
        Promise.reject(new Error("replaced during the read")),
      );
      pinning.store.readAllPq = readAllPq;

      expect(await applyHostKeyPins(rows)).toHaveLength(2);

      expect(readAllPq).toHaveBeenCalledTimes(1);
      expect(readPq.mock.calls).toEqual([
        ["host-a", "pk-a"],
        ["host-b", "pk-b"],
      ]);
      // No host was left unread, so none has a retry waiting.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a dial from the moment a first comparison is asked for", async () => {
    const memory = memoryStore({ "host-a": "pk-a" }, { "host-a": stored });
    installHostKeyPinStore({
      store: memory.store,
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });

    const pass = applyHostKeyPins([item("host-a", "pk-a", undefined)]);

    expect(acceptHostPqKeyForDial("host-a", "pk-a", null)).toBe(false);
    expect(await pass).toEqual([]);
    expect(acceptHostPqKeyForDial("host-a", "pk-a", null)).toBe(false);
  });
});

describe("a conflict signal that lands during a registry read's store awaits", () => {
  it("drops a row admitted earlier in the same read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { store } = memoryStore({ "host-a": "pk-a", "host-b": "pk-b" }, {});
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<string | null>();
    installHostKeyPinStore({
      store: {
        ...store,
        readPq: (hostId, publicKey) => {
          if (hostId !== "host-b") return store.readPq(hostId, publicKey);
          reading.resolve();
          return release.promise;
        },
      },
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });
    try {
      const read = applyHostKeyPins([
        item("host-a", "pk-a", pqKeyWire("fenced-mid-read-a")),
        item("host-b", "pk-b", pqKeyWire("fenced-mid-read-b")),
      ]);
      await reading.promise;
      applyHostPqKeySignal({
        kind: "conflict",
        hostId: "host-a",
        publicKey: "pk-a",
      });
      release.resolve(null);

      expect((await read).map((host) => host.hostId)).toEqual(["host-b"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("writes no static pin when it lands during the static read", async () => {
    const { store, pins } = memoryStore({}, {});
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<string | null>();
    installHostKeyPinStore({
      store: {
        ...store,
        read: () => {
          reading.resolve();
          return release.promise;
        },
      },
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });
    const read = applyHostKeyPins([
      item("host-1", "pk-1", pqKeyWire("fenced-mid-static-read")),
    ]);
    await reading.promise;
    applyHostPqKeySignal({
      kind: "conflict",
      hostId: "host-1",
      publicKey: "pk-1",
    });
    release.resolve(null);

    await expect(read).resolves.toEqual([]);
    expect(pins).toEqual({});
  });
});

describe("a first hold fenced by its own listener", () => {
  it("refuses the dial that held the K", () => {
    const stopObserving = observeHostPqKeySignals((signal) => {
      if (signal.kind !== "held") return;
      applyHostPqKeySignal({
        kind: "conflict",
        hostId: signal.hostId,
        publicKey: signal.publicKey,
      });
    });
    try {
      expect(
        acceptHostPqKeyForDial(
          "host-1",
          "pk-1",
          pqKeyWire("fenced-on-first-hold"),
        ),
      ).toBe(false);
    } finally {
      stopObserving();
    }
  });
});

describe("a refresh that goes stale during the static read", () => {
  function heldRead(): {
    readonly reading: PromiseWithResolvers<void>;
    readonly release: PromiseWithResolvers<string | null>;
  } {
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<string | null>();
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    installHostKeyPinStore({
      store: {
        ...store,
        read: () => {
          reading.resolve();
          return release.promise;
        },
      },
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });
    return { reading, release };
  }

  it("records no rejection when the read then fails, and releases its waiters", async () => {
    const { reading, release } = heldRead();
    const key = pqKeyWire("stale-failed-read");
    const row = item("host-1", "pk-1", key);
    let current = true;
    const refresh = applyHostKeyPinsGuarded([row], () => current);
    await reading.promise;
    // What a dial that arrived during the read waits on.
    const waiting = firstHostPqRead("host-1", "pk-1");
    if (waiting === null) throw new Error("expected a pending first read");
    let released = false;
    void waiting.then(() => {
      released = true;
    });
    current = false;
    release.reject(new Error("unreadable"));

    expect((await refresh).hosts).toEqual([row]);
    await vi.waitFor(() => {
      expect(released).toBe(true);
    });
    expect(firstHostPqRead("host-1", "pk-1")).toBeNull();
    expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(true);
  });

  it("clears no existing rejection when the read then agrees", async () => {
    const key = pqKeyWire("stale-agreeing-read");
    const row = item("host-1", "pk-1", key);
    const first = heldRead();
    const refused = applyHostKeyPins([row]);
    await first.reading.promise;
    first.release.resolve("pk-other");
    await expect(refused).resolves.toEqual([]);

    const second = heldRead();
    let current = true;
    const refresh = applyHostKeyPinsGuarded([row], () => current);
    await second.reading.promise;
    current = false;
    second.release.resolve("pk-1");
    await refresh;

    expect(acceptHostPqKeyForDial("host-1", "pk-1", key)).toBe(false);
  });
});

describe("a K fenced by a listener while its row is admitted", () => {
  it("is never persisted, and the row is not returned", async () => {
    vi.useFakeTimers();
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    const pinPq = vi.fn(store.pinPq);
    installHostKeyPinStore({
      store: { ...store, pinPq },
      onMismatch: () => undefined,
      onPinWriteFailed: () => undefined,
    });
    const stopObserving = observeHostPqKeySignals((signal) => {
      if (signal.kind !== "held") return;
      applyHostPqKeySignal({
        kind: "conflict",
        hostId: signal.hostId,
        publicKey: signal.publicKey,
      });
    });
    try {
      const rows = await applyHostKeyPins([
        item("host-1", "pk-1", pqKeyWire("fenced-while-admitted")),
      ]);
      await vi.advanceTimersByTimeAsync(120_000);

      expect(rows).toEqual([]);
      expect(pinPq).not.toHaveBeenCalled();
    } finally {
      stopObserving();
      vi.useRealTimers();
    }
  });
});

describe("a stored K read by a refresh that goes stale", () => {
  function staleRead(row: HostListItem, mismatches: HostKeyPinMismatchError[]) {
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<string | null>();
    const { store } = memoryStore({ "host-1": "pk-1" }, {});
    installHostKeyPinStore({
      store: {
        ...store,
        readPq: () => {
          reading.resolve();
          return release.promise;
        },
      },
      onMismatch: (error) => mismatches.push(error),
      onPinWriteFailed: () => undefined,
    });
    let current = true;
    const refresh = applyHostKeyPinsGuarded([row], () => current);
    return {
      refresh,
      reading,
      release,
      stale: () => {
        current = false;
      },
    };
  }

  it("is still held, so a keyless cached row is refused", async () => {
    const stored = pqKeyWire("stale-read-stored");
    const signals: HostPqKeySignal[] = [];
    const stopObserving = observeHostPqKeySignals((signal) =>
      signals.push(signal),
    );
    try {
      const read = staleRead(item("host-1", "pk-1", undefined), []);
      await read.reading.promise;
      read.stale();
      read.release.resolve(stored);
      await read.refresh;

      expect(acceptHostPqKeyForDial("host-1", "pk-1", null)).toBe(false);
      expect(acceptHostPqKeyForDial("host-1", "pk-1", stored)).toBe(true);
      expect(signals).toEqual([
        {
          kind: "held",
          hostId: "host-1",
          publicKey: "pk-1",
          pqPublicKey: stored,
        },
      ]);
    } finally {
      stopObserving();
    }
  });

  it("is not held, and announced as held, once a conflict fenced the host while the read awaited", async () => {
    const stored = pqKeyWire("stale-read-fenced-meanwhile");
    const signals: HostPqKeySignal[] = [];
    const stopObserving = observeHostPqKeySignals((signal) =>
      signals.push(signal),
    );
    try {
      const read = staleRead(item("host-1", "pk-1", undefined), []);
      await read.reading.promise;
      read.stale();
      applyHostPqKeySignal({
        kind: "conflict",
        hostId: "host-1",
        publicKey: "pk-1",
      });
      read.release.resolve(stored);
      await read.refresh;

      expect(signals).toEqual([
        { kind: "conflict", hostId: "host-1", publicKey: "pk-1" },
      ]);
      expect(acceptHostPqKeyForDial("host-1", "pk-1", stored)).toBe(false);
      expect(acceptHostPqKeyForDial("host-1", "pk-1", null)).toBe(false);
    } finally {
      stopObserving();
    }
  });

  it("does not overwrite a different K already held, which the next current refresh fences", async () => {
    const held = pqKeyWire("stale-read-already-held");
    const stored = pqKeyWire("stale-read-other-stored");
    expect(acceptHostPqKeyForDial("host-1", "pk-1", held)).toBe(true);
    const mismatches: HostKeyPinMismatchError[] = [];
    const read = staleRead(item("host-1", "pk-1", held), mismatches);
    await read.reading.promise;
    read.stale();
    read.release.resolve(stored);
    await read.refresh;

    // The stale path raises no alert and fences nothing.
    expect(mismatches).toEqual([]);
    expect(acceptHostPqKeyForDial("host-1", "pk-1", held)).toBe(true);
    expect(acceptHostPqKeyForDial("host-1", "pk-1", stored)).toBe(false);

    const { store } = memoryStore({ "host-1": "pk-1" }, { "host-1": stored });
    installHostKeyPinStore({
      store,
      onMismatch: (error) => mismatches.push(error),
      onPinWriteFailed: () => undefined,
    });
    await expect(
      applyHostKeyPins([item("host-1", "pk-1", held)]),
    ).resolves.toEqual([]);
    expect(mismatches.map((error) => error.hostId)).toEqual(["host-1"]);
    expect(acceptHostPqKeyForDial("host-1", "pk-1", held)).toBe(false);
  });
});
it("a pending initial legacy read for X does not delay Y's admission", async () => {
  const base = memoryStore({}, {}).store;
  const hold = Promise.withResolvers<string | null>();
  const x = item("X", staticKeyHex("X"), pqKeyWire("X"));
  const owner = { kind: "user" as const, id: "user-1" };
  const y = {
    ...item("Y", staticKeyHex("Y"), pqKeyWire("Y")),
    owner,
    registrationRevision: "11",
  };
  installHostKeyPinStore({
    store: {
      ...base,
      read: () => hold.promise,
      registrations: memoryRegistrations,
    },
    onMismatch: vi.fn(),
    onPinWriteFailed: vi.fn(),
  });
  const legacy = applyHostKeyPins([x]);
  expect(firstHostPqRead(x.hostId, x.publicKey)).not.toBeNull();
  const current = () => true;
  const views: DirectoryResult[] = [];
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async () =>
    Response.json({ hosts: [{ ...x, owner, registrationRevision: "7" }, y] }),
  );
  try {
    const pending = fetchRegisteredHostsViaHttp(
      "https://authn.example.test",
      "jwt",
      {
        authority: {
          userId: "user-1",
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current,
        budgetMs: 50,
        info: vi.fn(),
        live: {
          current,
          bearer: () => "jwt",
          changed: (v) => {
            views.push(v);
          },
        },
      },
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(await pending).toEqual({ kind: "failed", cause: "timeout" });
    expect(views.flatMap(visibleRows)).toEqual([y]);
  } finally {
    hold.resolve(null);
    await legacy;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
