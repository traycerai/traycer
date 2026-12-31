import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostKeyPinMismatch } from "../../../ipc-contracts/platform-types";
import {
  applyDirectoryRegistrations,
  applyHostKeyPins,
  applyHostKeyPinsGuarded,
  hostVerificationCode,
  clearHostKeyPinStore,
  type HostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  installDesktopHostKeyPins,
  verifyDesktopHostKey,
  setHostKeyPinMismatchEmitter,
} from "../host-key-pins";

const electronState = vi.hoisted(() => ({ userDataPath: "", prompt: vi.fn() }));
const writeFault = vi.hoisted(() => ({
  failOnce: false,
  failSync: false,
  writes: 0,
  completedSyncs: 0,
  syncGate: null as Promise<void> | null,
  onSyncEntered: null as (() => void) | null,
  onSyncCompleted: null as ((count: number) => void) | null,
}));
const strictReadControl = vi.hoisted(() => ({
  reads: 0,
  nextGate: null as { entered: () => void; wait: Promise<void> } | null,
  failNext: null as Error | null,
}));
const installedStore = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-key-pin").HostKeyPinStore
    | null,
}));
const logger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("electron", () => ({
  dialog: { showMessageBox: electronState.prompt },
  app: { getPath: () => electronState.userDataPath },
}));

vi.mock("../../app/logger", () => ({
  log: logger,
  describeLogError: (error: unknown) => String(error),
}));

vi.mock("../../app/json-file-store", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../app/json-file-store")>();
  return {
    ...original,
    createJsonFileStore: <T>(
      path: string,
      fallback: T,
      parse: (value: unknown) => T,
    ) => {
      const file = original.createJsonFileStore(path, fallback, parse);
      return {
        ...file,
        loadStrict: async () => {
          strictReadControl.reads += 1;
          const failure = strictReadControl.failNext;
          strictReadControl.failNext = null;
          if (failure !== null) throw failure;
          const value = await file.loadStrict();
          const gate = strictReadControl.nextGate;
          if (gate !== null) {
            strictReadControl.nextGate = null;
            gate.entered();
            await gate.wait;
          }
          return value;
        },
      };
    },
  };
});

vi.mock(
  "@traycer-clients/shared/host-client/host-key-pin",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-key-pin")
      >();
    return {
      ...original,
      installHostKeyPinStore: (
        pinning: Parameters<typeof original.installHostKeyPinStore>[0],
      ) => {
        installedStore.current = pinning.store;
        original.installHostKeyPinStore(pinning);
      },
    };
  },
);

vi.mock("../../app/durable-file-write", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../app/durable-file-write")>();
  return {
    ...original,
    writeFileDurably: async (
      ...args: Parameters<typeof original.writeFileDurably>
    ) => {
      writeFault.writes += 1;
      if (writeFault.failOnce) {
        writeFault.failOnce = false;
        throw new Error("injected first write failure");
      }
      return original.writeFileDurably(...args);
    },
    syncDirectory: async (path: string) => {
      if (writeFault.failSync)
        throw new Error("injected directory sync failure");
      if (writeFault.syncGate !== null) {
        writeFault.onSyncEntered?.();
        await writeFault.syncGate;
      }
      await original.syncDirectory(path);
      writeFault.completedSyncs += 1;
      writeFault.onSyncCompleted?.(writeFault.completedSyncs);
    },
  };
});

let directoryPath: string;

function hostRow(pqPublicKey: string | null): HostListItem {
  return {
    hostId: "durable-host",
    displayName: "Durable computer",
    platform: "Ubuntu",
    kind: "personal",
    publicKey: staticKeyHex("durable-host-s"),
    pqPublicKey,
    createdAt: "2026-12-11T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
  };
}

beforeEach(() => {
  directoryPath = mkdtempSync(join(tmpdir(), "traycer-host-key-pins-"));
  electronState.userDataPath = directoryPath;
  electronState.prompt.mockReset().mockResolvedValue({ response: 1 });
  logger.info.mockClear();
  logger.warn.mockClear();
  logger.error.mockClear();
  writeFault.failOnce = false;
  writeFault.failSync = false;
  writeFault.writes = 0;
  writeFault.completedSyncs = 0;
  writeFault.syncGate = null;
  writeFault.onSyncEntered = null;
  writeFault.onSyncCompleted = null;
  strictReadControl.reads = 0;
  strictReadControl.nextGate = null;
  strictReadControl.failNext = null;
  installDesktopHostKeyPins();
});

afterEach(() => {
  clearHostKeyPinStore();
  setHostKeyPinMismatchEmitter(() => undefined);
  rmSync(directoryPath, { recursive: true, force: true });
});

type StoredKeyReading = (
  store: HostKeyPinStore,
  hostId: string,
  publicKey: string,
) => Promise<string | null>;

const readings: readonly (readonly [string, StoredKeyReading])[] = [
  ["one host", (store, hostId, publicKey) => store.readPq(hostId, publicKey)],
  [
    "every host",
    async (store, hostId, publicKey) =>
      (await store.readAllPq()).pqKeyFor(hostId, publicKey),
  ],
];

describe("desktop host key pins with the real JSON file store", () => {
  const original = hostRow(null);
  const other = {
    ...original,
    hostId: "other",
    publicKey: staticKeyHex("other"),
  };
  const changed = {
    ...original,
    publicKey: staticKeyHex("replacement"),
    pqPublicKey: pqKeyWire("new-k"),
  };
  const request = {
    hostId: original.hostId,
    code: hostVerificationCode(
      original.hostId,
      Buffer.from(changed.publicKey, "hex").toString("base64"),
      changed.pqPublicKey,
    ),
    isCurrent: () => true,
    readHost: () => Promise.resolve(changed),
  };

  it("remembers an incomplete rebind across restart and saves only its authorized completion", async () => {
    const registry = "https://registry.test";
    const owner = { kind: "user", id: "alice" } as const;
    const read = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: logger.info,
    };
    const list = async (row: HostListItem) =>
      (await applyDirectoryRegistrations(registry, [{ ...row, owner }], read))
        .hosts;
    const first = { ...hostRow(pqKeyWire("old-k")), registrationRevision: "7" };
    const replacement = { ...changed, registrationRevision: "15" };
    const path = join(directoryPath, "host-key-pins.json");
    const saved = (): unknown => JSON.parse(readFileSync(path, "utf8"));
    const legacy = {
      pins: { [original.hostId]: first.publicKey },
      pqPins: {
        [original.hostId]: {
          publicKey: first.publicKey,
          pqPublicKey: first.pqPublicKey,
        },
      },
    };
    writeFileSync(path, JSON.stringify(legacy));

    await list(first);
    expect(await list({ ...replacement, pqPublicKey: null })).toEqual([]);
    const pending = saved();
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    expect(await list({ ...changed, registrationRevision: "11" })).toEqual([]);
    expect(await list(replacement)).toEqual([{ ...replacement, owner }]);
    expect(pending).toEqual({
      ...legacy,
      registrations: {
        [original.hostId]: {
          [registry]: {
            registrationRevision: "7",
            pending: {
              registrationRevision: "15",
              publicKey: changed.publicKey,
            },
          },
        },
      },
    });
    expect(saved()).toEqual({
      registrations: {
        [original.hostId]: { [registry]: { registrationRevision: "15" } },
      },
      pins: { [original.hostId]: changed.publicKey },
      pqPins: {
        [original.hostId]: {
          publicKey: changed.publicKey,
          pqPublicKey: changed.pqPublicKey,
        },
      },
    });
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    expect(await list(first)).toEqual([]);
    expect(await list(replacement)).toHaveLength(1);
    expect(electronState.prompt).not.toHaveBeenCalled();
    expect(logger.info.mock.calls).toEqual([
      ["[host-key-pin] accepted changed key host=durable-host"],
    ]);
  });

  it("keeps a changed key out of routing until verified, then replaces only that computer across restarts", async () => {
    await applyHostKeyPins([original, other]);
    const denied = await applyHostKeyPinsGuarded(
      [changed, other],
      request.isCurrent,
    );
    expect(denied.hosts).toEqual([other]);
    expect(denied.changedStaticKeys).toEqual(new Set([original.hostId]));
    expect(await verifyDesktopHostKey(request)).toBe(true);
    expect(electronState.prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultId: 0,
        cancelId: 0,
        detail: expect.stringContaining(request.code),
      }),
    );
    expect(await applyHostKeyPins([changed])).toEqual([changed]);
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    expect(await applyHostKeyPins([original, changed, other])).toEqual([
      changed,
      other,
    ]);
    expect(await applyHostKeyPins([{ ...changed, pqPublicKey: null }])).toEqual(
      [],
    );
  });

  it("finishes a verified replacement after directory sync recovers without another prompt or write", async () => {
    await applyHostKeyPins([original]);
    writeFault.failSync = true;
    await expect(verifyDesktopHostKey(request)).rejects.toThrow(
      "injected directory sync failure",
    );
    const writesAfterRename = writeFault.writes;
    await expect(verifyDesktopHostKey(request)).rejects.toThrow(
      "injected directory sync failure",
    );
    expect(await installedStore.current?.read(original.hostId)).toBe(
      original.publicKey,
    );
    writeFault.failSync = false;
    expect(await verifyDesktopHostKey(request)).toBe(true);
    expect(await applyHostKeyPins([original, changed])).toEqual([changed]);
    expect(await applyHostKeyPins([{ ...changed, pqPublicKey: null }])).toEqual(
      [],
    );
    expect(electronState.prompt).toHaveBeenCalledTimes(1);
    expect(writeFault.writes).toBe(writesAfterRename);
  });

  it("recognizes the approved pair once when another computer's first pin completes the sync", async () => {
    await applyHostKeyPins([original]);
    writeFault.failSync = true;
    await expect(verifyDesktopHostKey(request)).rejects.toThrow(
      "injected directory sync failure",
    );
    writeFault.failSync = false;
    expect(await applyHostKeyPins([other])).toEqual([other]);
    expect(await installedStore.current?.read(changed.hostId)).toBe(
      changed.publicKey,
    );
    const writes = writeFault.writes;
    expect(await verifyDesktopHostKey(request)).toBe(true);
    expect(await verifyDesktopHostKey(request)).toBe(false);
    expect(await applyHostKeyPins([original, changed, other])).toEqual([
      changed,
      other,
    ]);
    expect(writeFault.writes).toBe(writes);
    expect(electronState.prompt).toHaveBeenCalledTimes(1);
  });

  it("refuses to recover a different key pair from disk after a failed sync", async () => {
    await applyHostKeyPins([original]);
    writeFault.failSync = true;
    await expect(verifyDesktopHostKey(request)).rejects.toThrow(
      "injected directory sync failure",
    );
    writeFault.failSync = false;
    const { hostId, publicKey } = changed;
    writeFileSync(
      join(directoryPath, "host-key-pins.json"),
      JSON.stringify({
        pins: { [hostId]: publicKey },
        pqPins: {
          [hostId]: { publicKey, pqPublicKey: pqKeyWire("different") },
        },
      }),
    );
    expect(await verifyDesktopHostKey(request)).toBe(false);
    expect(await installedStore.current?.read(hostId)).toBe(original.publicKey);
  });

  it("rejects another computer's code or another PQ key before the native prompt", async () => {
    await applyHostKeyPins([original]);
    expect(
      await verifyDesktopHostKey({
        ...request,
        code: hostVerificationCode(
          other.hostId,
          changed.publicKey,
          changed.pqPublicKey,
        ),
      }),
    ).toBe(false);
    expect(
      await verifyDesktopHostKey({
        ...request,
        readHost: () =>
          Promise.resolve({ ...changed, pqPublicKey: pqKeyWire("other") }),
      }),
    ).toBe(false);
    expect(electronState.prompt).not.toHaveBeenCalled();
    expect(await applyHostKeyPins([changed])).toEqual([]);
  });

  it("keeps the incumbent on cancellation, session change, a second rotation, or a failed save", async () => {
    await applyHostKeyPins([original]);
    electronState.prompt.mockResolvedValueOnce({ response: 0 });
    expect(await verifyDesktopHostKey(request)).toBe(false);
    let current = true;
    electronState.prompt.mockImplementationOnce(() => {
      current = false;
      return Promise.resolve({ response: 1 });
    });
    expect(
      await verifyDesktopHostKey({ ...request, isCurrent: () => current }),
    ).toBe(false);
    const readHost = vi
      .fn()
      .mockResolvedValueOnce(changed)
      .mockResolvedValueOnce({ ...changed, publicKey: staticKeyHex("next") });
    expect(await verifyDesktopHostKey({ ...request, readHost })).toBe(false);
    writeFault.failOnce = true;
    await expect(verifyDesktopHostKey(request)).rejects.toThrow(
      "injected first write failure",
    );
    expect(await applyHostKeyPins([original, changed])).toEqual([original]);
  });

  it("never removes a remembered PQ key to accept a classical-only replacement", async () => {
    const store = installedStore.current;
    if (store === null) throw new Error("pin store was not installed");
    await store.pin(original.hostId, original.publicKey);
    const key = pqKeyWire("old");
    await store.pinPq(original.hostId, original.publicKey, key);
    expect(
      await verifyDesktopHostKey({
        ...request,
        readHost: () => Promise.resolve({ ...changed, pqPublicKey: null }),
        code: hostVerificationCode(changed.hostId, changed.publicKey, null),
      }),
    ).toBe(false);
    expect(await store.readPq(original.hostId, original.publicKey)).toBe(key);
  });

  it("reads the file once to compare a list it has compared before", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({
      ...hostRow(pqKeyWire(`listed-${index}`)),
      hostId: `listed-${index}`,
      publicKey: staticKeyHex(`listed-${index}`),
    }));
    writeFileSync(
      join(directoryPath, "host-key-pins.json"),
      JSON.stringify({
        pins: Object.fromEntries(
          rows.map((row) => [row.hostId, row.publicKey]),
        ),
        pqPins: Object.fromEntries(
          rows.map(({ hostId, publicKey, pqPublicKey }) => [
            hostId,
            { publicKey, pqPublicKey },
          ]),
        ),
      }),
    );
    expect(await applyHostKeyPins(rows)).toEqual(rows);
    strictReadControl.reads = 0;

    expect(await applyHostKeyPins(rows)).toEqual(rows);

    expect(strictReadControl.reads).toBe(1);
  });

  it("refuses a host whose stored K was replaced in the file since the last pass", async () => {
    const row = hostRow(pqKeyWire("held"));
    const save = (pqPublicKey: string | null): void =>
      writeFileSync(
        join(directoryPath, "host-key-pins.json"),
        JSON.stringify({
          pins: { [row.hostId]: row.publicKey },
          pqPins: { [row.hostId]: { publicKey: row.publicKey, pqPublicKey } },
        }),
      );
    save(row.pqPublicKey ?? null);
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));
    expect(await applyHostKeyPins([row])).toEqual([row]);
    save(pqKeyWire("replaced"));

    expect(await applyHostKeyPins([row])).toEqual([]);

    expect(surfaced.map((entry) => entry.hostId)).toEqual([row.hostId]);
  });

  it("stops standing by a reading as soon as a pin write is asked for", async () => {
    const store = installedStore.current;
    if (store === null) throw new Error("pin store was not installed");
    const row = hostRow(null);
    await store.pin(row.hostId, row.publicKey);
    const reading = await store.readAllPq();
    expect(reading.isCurrent()).toBe(true);
    expect(reading.pqKeyFor(row.hostId, row.publicKey)).toBeNull();

    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    writeFault.syncGate = gate.promise;
    writeFault.onSyncEntered = entered.resolve;
    const writing = store.pinPq(row.hostId, row.publicKey, pqKeyWire("later"));
    await entered.promise;
    expect(reading.isCurrent()).toBe(false);
    gate.resolve();
    await writing;
    expect(reading.isCurrent()).toBe(false);
  });

  it("does not report an empty K read overtaken by a committed pin", async () => {
    const store = installedStore.current;
    if (store === null) throw new Error("pin store was not installed");
    const row = hostRow(null);
    await store.pin(row.hostId, row.publicKey);
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    strictReadControl.nextGate = {
      entered: entered.resolve,
      wait: gate.promise,
    };
    const reading = store.readPq(row.hostId, row.publicKey);
    await entered.promise;
    await store.pinPq(row.hostId, row.publicKey, pqKeyWire("overtaking-k"));
    gate.resolve();
    await expect(reading).rejects.toThrow(
      "host key persistence changed during read",
    );
  });

  it.each(readings)(
    "does not read K for %s while a pin write is in flight",
    async (_, read) => {
      const store = installedStore.current;
      if (store === null) throw new Error("pin store was not installed");
      const row = hostRow(null);
      await store.pin(row.hostId, row.publicKey);
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      writeFault.syncGate = gate.promise;
      writeFault.onSyncEntered = entered.resolve;
      const writing = store.pin("other-host", staticKeyHex("other-host"));
      await entered.promise;
      try {
        await expect(read(store, row.hostId, row.publicKey)).rejects.toThrow(
          "host key persistence pending",
        );
      } finally {
        gate.resolve();
        await writing;
        writeFault.syncGate = null;
        writeFault.onSyncEntered = null;
      }
    },
  );
  it("does not block a hybrid admission on another host's in-flight pin write", async () => {
    const store = installedStore.current;
    if (store === null) throw new Error("pin store was not installed");
    const key = pqKeyWire("in-flight-admission");
    const row = hostRow(key);
    await store.pin(row.hostId, row.publicKey);
    await store.pinPq(row.hostId, row.publicKey, key);
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    writeFault.syncGate = gate.promise;
    writeFault.onSyncEntered = entered.resolve;
    const writing = store.pin("other-host", staticKeyHex("other-host"));
    await entered.promise;
    try {
      let admitted: HostListItem[] | null = null;
      const admission = applyHostKeyPins([row]).then((rows) => {
        admitted = rows;
      });
      await vi.waitFor(() => expect(admitted).not.toBeNull());
      await admission;
      expect(admitted).toEqual([row]);
    } finally {
      gate.resolve();
      await writing;
      writeFault.syncGate = null;
      writeFault.onSyncEntered = null;
    }
  });
  it.each(readings)(
    "does not report a renamed K as durable to a reading for %s until the directory sync recovers",
    async (_, read) => {
      const store = installedStore.current;
      if (store === null) throw new Error("pin store was not installed");
      const hostId = "read-sync-host";
      const staticKey = staticKeyHex("read-sync-host-s");
      const pqKey = pqKeyWire("read-sync-host-k");
      await store.pin(hostId, staticKey);
      writeFault.failSync = true;
      await expect(store.pinPq(hostId, staticKey, pqKey)).rejects.toThrow(
        "injected directory sync failure",
      );
      const writesAfterRename = writeFault.writes;
      await expect(read(store, hostId, staticKey)).rejects.toThrow(
        "injected directory sync failure",
      );
      expect(writeFault.writes).toBe(writesAfterRename);
      writeFault.failSync = false;
      await expect(read(store, hostId, staticKey)).resolves.toBe(pqKey);
      expect(writeFault.writes).toBe(writesAfterRename);
    },
  );
  it.each(readings)(
    "finds no K stored under another static key when reading for %s",
    async (_, read) => {
      const store = installedStore.current;
      if (store === null) throw new Error("pin store was not installed");
      const pqKey = pqKeyWire("held-under-its-key");
      const row = hostRow(pqKey);
      await store.pin(row.hostId, row.publicKey);
      await store.pinPq(row.hostId, row.publicKey, pqKey);

      expect(await read(store, row.hostId, row.publicKey)).toBe(pqKey);
      expect(
        await read(store, row.hostId, staticKeyHex("another-key")),
      ).toBeNull();
    },
  );
  it.each(["static", "pq"] as const)(
    "retries a failed directory sync for an incumbent %s pin without rewriting",
    async (kind) => {
      const store = installedStore.current;
      if (store === null) throw new Error("pin store was not installed");
      const hostId = "sync-host";
      const staticKey = staticKeyHex("sync-host-s");
      const pqKey = pqKeyWire("sync-host-k");
      if (kind === "pq") await store.pin(hostId, staticKey);
      const pin = () =>
        kind === "static"
          ? store.pin(hostId, staticKey)
          : store.pinPq(hostId, staticKey, pqKey);
      writeFault.failSync = true;
      await expect(pin()).rejects.toThrow("injected directory sync failure");
      const writesAfterRename = writeFault.writes;
      await expect(pin()).rejects.toThrow("injected directory sync failure");
      expect(writeFault.writes).toBe(writesAfterRename);
      writeFault.failSync = false;
      await expect(pin()).resolves.toBe(kind === "static" ? staticKey : pqKey);
      await expect(pin()).resolves.toBe(kind === "static" ? staticKey : pqKey);
      expect(writeFault.writes).toBe(writesAfterRename);
    },
  );
  it("retries a failed first save when the pin file did not exist", async () => {
    const row = hostRow(null);
    writeFault.failOnce = true;
    expect(await applyHostKeyPins([row])).toHaveLength(1);
    expect(await applyHostKeyPins([row])).toHaveLength(1);
    const saved = JSON.parse(
      readFileSync(join(directoryPath, "host-key-pins.json"), "utf8"),
    ) as { pins: Record<string, string> };
    expect(saved.pins[row.hostId]).toBe(row.publicKey);
  });
  it("persists K, reloads it after store restart, and alerts/refuses missing or changed K", async () => {
    const key = pqKeyWire("durable-host-k");
    const initial = hostRow(key);
    const row = {
      ...initial,
      publicKey: Buffer.from(initial.publicKey, "hex").toString("base64"),
    };
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));

    const twoSyncsCompleted = new Promise<void>((resolve) => {
      writeFault.onSyncCompleted = (count) => {
        if (count === 2) resolve();
      };
    });
    const first = await applyHostKeyPins([row]);
    expect(first.map((row) => row.pqPublicKey)).toEqual([key]);

    const filePath = join(directoryPath, "host-key-pins.json");
    // S and K are separate saves; the second completes only after the real
    // parent-directory sync, not merely after the renamed file is visible.
    await twoSyncsCompleted;
    expect(writeFault.completedSyncs).toBe(2);
    const saved = JSON.parse(readFileSync(filePath, "utf8")) as {
      pins: Record<string, string>;
      pqPins: Record<string, { publicKey: string }>;
    };
    expect(saved.pins[row.hostId]).toBe(initial.publicKey);
    expect(saved.pqPins[row.hostId]?.publicKey).toBe(initial.publicKey);
    clearHostKeyPinStore();
    installDesktopHostKeyPins();

    const equivalentS = initial.publicKey;
    const sameIdentity = { ...row, publicKey: equivalentS };
    expect(
      await applyHostKeyPins([{ ...sameIdentity, pqPublicKey: key }]),
    ).toHaveLength(1);

    expect(
      await applyHostKeyPins([
        { ...sameIdentity, pqPublicKey: pqKeyWire("durable-host-k2") },
      ]),
    ).toEqual([]);
    expect(
      await applyHostKeyPins([{ ...sameIdentity, pqPublicKey: null }]),
    ).toEqual([]);
    expect(surfaced).toHaveLength(2);
    expect(readFileSync(filePath, "utf8")).toContain(key);
  });

  it("reads a legacy pins-only file and admits a never-keyed 2.0.0 host keylessly", async () => {
    const row = hostRow(null);
    writeFileSync(
      join(directoryPath, "host-key-pins.json"),
      JSON.stringify({ pins: { [row.hostId]: row.publicKey } }),
    );
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));

    const admitted = await applyHostKeyPins([row]);

    expect(admitted).toEqual([row]);
    expect(admitted[0]?.pqPublicKey).toBeNull();
    expect(surfaced).toEqual([]);
  });

  it("dials with the offered K but leaves malformed pqPins and the S pin untouched", async () => {
    const key = pqKeyWire("durable-host-malformed");
    const row = hostRow(key);
    const filePath = join(directoryPath, "host-key-pins.json");
    const malformedFile = JSON.stringify({
      pins: { [row.hostId]: row.publicKey },
      pqPins: { [row.hostId]: { publicKey: row.publicKey, pqPublicKey: 23 } },
    });
    writeFileSync(filePath, malformedFile);
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));

    expect(
      (await applyHostKeyPins([{ ...row, pqPublicKey: key }])).map(
        (admitted) => admitted.pqPublicKey,
      ),
    ).toEqual([key]);
    expect(surfaced).toEqual([]);
    expect(readFileSync(filePath, "utf8")).toBe(malformedFile);
    expect(readFileSync(filePath, "utf8")).toContain(row.publicKey);
  });

  it("persists equal-revision first K, same-S K rotation, explicit surviving K, and a never-keyed rebind", async () => {
    const registry = "https://ordered-registry.test";
    const owner = { kind: "user", id: "alice" } as const;
    const access = { allowed: true };
    const read = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => access.allowed,
      },
      current: () => true,
      info: logger.info,
    };
    const list = async (row: HostListItem) =>
      (await applyDirectoryRegistrations(registry, [{ ...row, owner }], read))
        .hosts;
    const first = {
      ...hostRow(null),
      registrationRevision: "7",
    };
    const firstK = pqKeyWire("equal-revision-first-k");
    const rotatedK = pqKeyWire("same-static-rotated-k");
    const nextS = staticKeyHex("ordered-next-s");
    const path = join(directoryPath, "host-key-pins.json");
    const saved = (): unknown => JSON.parse(readFileSync(path, "utf8"));

    expect(await list(first)).toEqual([{ ...first, owner }]);
    expect(await list({ ...first, pqPublicKey: firstK })).toEqual([
      { ...first, pqPublicKey: firstK, owner },
    ]);
    expect(
      await list({
        ...first,
        pqPublicKey: rotatedK,
        registrationRevision: "9",
      }),
    ).toEqual([
      { ...first, pqPublicKey: rotatedK, registrationRevision: "9", owner },
    ]);
    const changedS = {
      ...first,
      publicKey: nextS,
      pqPublicKey: rotatedK,
      registrationRevision: "10",
    };
    expect(await list(changedS)).toEqual([{ ...changedS, owner }]);

    const neverKeyed = {
      ...hostRow(null),
      hostId: "never-keyed",
      registrationRevision: "2",
    };
    expect(await list(neverKeyed)).toEqual([{ ...neverKeyed, owner }]);
    const rebound = {
      ...neverKeyed,
      publicKey: staticKeyHex("never-keyed-rebound"),
      registrationRevision: "3",
    };
    expect(await list(rebound)).toEqual([{ ...rebound, owner }]);
    expect(saved()).toEqual({
      registrations: {
        [first.hostId]: { [registry]: { registrationRevision: "10" } },
        [neverKeyed.hostId]: { [registry]: { registrationRevision: "3" } },
      },
      pins: {
        [first.hostId]: nextS,
        [neverKeyed.hostId]: rebound.publicKey,
      },
      pqPins: {
        [first.hostId]: { publicKey: nextS, pqPublicKey: rotatedK },
      },
    });
  });

  it("keeps unnumbered and zero baselines distinct, advances metadata for identical bytes, and rejects an old unnumbered answer after numbering", async () => {
    const registry = "https://baseline-registry.test";
    const owner = { kind: "user", id: "alice" } as const;
    const read = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: logger.info,
    };
    const list = async (row: HostListItem) =>
      (await applyDirectoryRegistrations(registry, [{ ...row, owner }], read))
        .hosts;
    const unnumbered = hostRow(null);
    const numberedZero = { ...unnumbered, registrationRevision: "0" };
    const higher = { ...unnumbered, registrationRevision: "5" };
    const path = join(directoryPath, "host-key-pins.json");

    expect(await list(unnumbered)).toEqual([{ ...unnumbered, owner }]);
    expect(await list(numberedZero)).toEqual([{ ...numberedZero, owner }]);
    logger.info.mockClear();
    const writesBeforeHigher = writeFault.writes;
    expect(await list(higher)).toEqual([{ ...higher, owner }]);
    expect(writeFault.writes).toBe(writesBeforeHigher + 1);
    expect(logger.info).not.toHaveBeenCalled();
    expect(await list(unnumbered)).toEqual([]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      registrations: {
        [unnumbered.hostId]: { [registry]: { registrationRevision: "5" } },
      },
      pins: { [unnumbered.hostId]: unnumbered.publicKey },
      pqPins: {},
    });
  });

  it.each([
    ["missing file", "missing"],
    ["EIO strict read", "eio"],
    ["invalid JSON", "json"],
    ["malformed PQ section", "pq"],
    ["thrown S read", "static-read"],
  ] as const)(
    "control: preserves usable first sight or unreadable bytes after %s",
    async (_, fault) => {
      const row = hostRow(pqKeyWire(`fault-${fault}`));
      const path = join(directoryPath, "host-key-pins.json");
      const original = JSON.stringify({
        pins: { [row.hostId]: row.publicKey },
        pqPins: {
          [row.hostId]: {
            publicKey: row.publicKey,
            pqPublicKey: row.pqPublicKey,
          },
        },
      });
      if (fault !== "missing") writeFileSync(path, original);
      clearHostKeyPinStore();
      installDesktopHostKeyPins();
      const firstFill =
        fault === "missing"
          ? new Promise<void>((resolve) => {
              writeFault.onSyncCompleted = (count) => {
                if (count === 2) resolve();
              };
            })
          : null;
      if (fault === "eio" || fault === "static-read")
        strictReadControl.failNext = Object.assign(
          new Error("injected read fault"),
          {
            code: "EIO",
          },
        );
      if (fault === "json") writeFileSync(path, "{broken");
      if (fault === "pq") {
        writeFileSync(
          path,
          JSON.stringify({
            pins: { [row.hostId]: row.publicKey },
            pqPins: {
              [row.hostId]: { publicKey: row.publicKey, pqPublicKey: 17 },
            },
          }),
        );
      }
      const before = fault === "missing" ? null : readFileSync(path, "utf8");

      expect(await applyHostKeyPins([row])).toEqual([row]);
      if (fault === "missing") {
        if (firstFill === null) throw new Error("first fill was not observed");
        await firstFill;
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
          pins: { [row.hostId]: row.publicKey },
          pqPins: {
            [row.hostId]: {
              publicKey: row.publicKey,
              pqPublicKey: row.pqPublicKey,
            },
          },
        });
      } else {
        expect(readFileSync(path, "utf8")).toBe(before);
      }
    },
  );

  it.each([
    ["before rename", "write"],
    ["before parent sync", "sync"],
  ] as const)(
    "does not expose a replacement when persistence fails %s and retries the exact candidate",
    async (_, failurePoint) => {
      const registry = "https://retry-registry.test";
      const owner = { kind: "user", id: "alice" } as const;
      const read = {
        authority: {
          userId: owner.id,
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current: () => true,
        info: logger.info,
      };
      const list = async (row: HostListItem) =>
        (await applyDirectoryRegistrations(registry, [{ ...row, owner }], read))
          .hosts;
      const incumbent = {
        ...hostRow(pqKeyWire("retry-old-k")),
        registrationRevision: "7",
      };
      const candidate = {
        ...incumbent,
        publicKey: staticKeyHex("retry-new-s"),
        pqPublicKey: pqKeyWire("retry-new-k"),
        registrationRevision: "15",
      };
      const path = join(directoryPath, "host-key-pins.json");
      await list(incumbent);
      const before = readFileSync(path, "utf8");
      logger.info.mockClear();
      if (failurePoint === "write") writeFault.failOnce = true;
      else writeFault.failSync = true;

      expect(await list(candidate)).toEqual([]);
      if (failurePoint === "write")
        expect(readFileSync(path, "utf8")).toBe(before);
      expect(logger.info).not.toHaveBeenCalled();
      const logs = JSON.stringify([
        ...logger.info.mock.calls,
        ...logger.warn.mock.calls,
        ...logger.error.mock.calls,
      ]);
      expect(logs).not.toContain(candidate.publicKey);
      expect(logs).not.toContain(candidate.pqPublicKey);
      writeFault.failSync = false;
      expect(await list(candidate)).toEqual([{ ...candidate, owner }]);
      const writesAfterCommit = writeFault.writes;
      expect(await list(candidate)).toEqual([{ ...candidate, owner }]);
      expect(writeFault.writes).toBe(writesAfterCommit);
      expect(
        logger.info.mock.calls.filter(
          ([message]) =>
            message === "[host-key-pin] accepted changed key host=durable-host",
        ),
      ).toHaveLength(1);
      const saved = JSON.parse(readFileSync(path, "utf8")) as {
        pins: Record<string, string>;
        pqPins: Record<string, { publicKey: string; pqPublicKey: string }>;
      };
      expect(saved.pins[incumbent.hostId]).toBe(candidate.publicKey);
      expect(saved.pqPins[incumbent.hostId]).toEqual({
        publicKey: candidate.publicKey,
        pqPublicKey: candidate.pqPublicKey,
      });
    },
  );

  it("does not restore an older candidate after supersession or an access change, and leaves another registry isolated", async () => {
    const owner = { kind: "user", id: "alice" } as const;
    const authority = { allowed: true };
    const read = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => authority.allowed,
      },
      current: () => true,
      info: logger.info,
    };
    const list = async (registry: string, row: HostListItem) =>
      (await applyDirectoryRegistrations(registry, [{ ...row, owner }], read))
        .hosts;
    const initial = {
      ...hostRow(pqKeyWire("race-k1")),
      registrationRevision: "7",
    };
    const stale = {
      ...initial,
      publicKey: staticKeyHex("race-s2"),
      pqPublicKey: null,
      registrationRevision: "11",
    };
    const current = {
      ...initial,
      publicKey: staticKeyHex("race-s3"),
      pqPublicKey: pqKeyWire("race-k3"),
      registrationRevision: "15",
    };
    const registryA = "https://registry-a.test";
    const registryB = "https://registry-b.test";
    expect(await list(registryA, initial)).toHaveLength(1);
    expect(await list(registryA, stale)).toEqual([]);
    expect(await list(registryA, current)).toHaveLength(1);
    expect(await list(registryA, stale)).toEqual([]);
    expect(
      await list(registryA, {
        ...current,
        pqPublicKey: pqKeyWire("equal-revision-conflict"),
      }),
    ).toEqual([]);
    expect(await list(registryB, initial)).toHaveLength(1);
    authority.allowed = false;
    expect(await list(registryA, current)).toEqual([]);
    const saved = JSON.parse(
      readFileSync(join(directoryPath, "host-key-pins.json"), "utf8"),
    ) as { pins: Record<string, string> };
    expect(saved.pins[initial.hostId]).toBe(current.publicKey);
  });

  it("keeps the incumbent when the higher missing-K refusal cannot be saved, then durably refuses old retries", async () => {
    const registry = "https://refusal-registry.test";
    const owner = { kind: "user", id: "alice" } as const;
    const read = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: logger.info,
    };
    const list = async (row: HostListItem) =>
      (await applyDirectoryRegistrations(registry, [{ ...row, owner }], read))
        .hosts;
    const initial = {
      ...hostRow(pqKeyWire("refusal-old-k")),
      registrationRevision: "7",
    };
    const refused = {
      ...initial,
      publicKey: staticKeyHex("refusal-new-s"),
      pqPublicKey: null,
      registrationRevision: "15",
    };
    const path = join(directoryPath, "host-key-pins.json");
    await list(initial);
    const before = readFileSync(path, "utf8");
    writeFault.failOnce = true;

    expect(await list(refused)).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(await list(refused)).toEqual([]);
    const pending = JSON.parse(readFileSync(path, "utf8")) as {
      registrations: Record<
        string,
        Record<string, { registrationRevision: string; pending: unknown }>
      >;
    };
    expect(pending.registrations[initial.hostId]?.[registry]).toMatchObject({
      registrationRevision: "7",
      pending: { registrationRevision: "15", publicKey: refused.publicKey },
    });
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    expect(await list({ ...initial, registrationRevision: "11" })).toEqual([]);
  });

  it("control: keeps two profile stores isolated across restart", async () => {
    const profileA = hostRow(pqKeyWire("profile-a-k"));
    const profileB = {
      ...hostRow(pqKeyWire("profile-b-k")),
      publicKey: staticKeyHex("profile-b-s"),
    };
    await applyHostKeyPins([profileA]);
    const firstPath = join(directoryPath, "host-key-pins.json");
    const secondProfilePath = join(directoryPath, "second-profile");
    mkdirSync(secondProfilePath);
    electronState.userDataPath = secondProfilePath;
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    expect(await applyHostKeyPins([profileB])).toEqual([profileB]);
    expect(await applyHostKeyPins([profileA])).toEqual([]);
    const secondPath = join(secondProfilePath, "host-key-pins.json");
    expect(JSON.parse(readFileSync(firstPath, "utf8"))).toMatchObject({
      pins: { [profileA.hostId]: profileA.publicKey },
    });
    expect(JSON.parse(readFileSync(secondPath, "utf8"))).toMatchObject({
      pins: { [profileB.hostId]: profileB.publicKey },
    });
  });

  it("preserves released pin pairs, survives a 2.0.0 rewrite without metadata, and records a fresh baseline", async () => {
    const registry = "https://released-reader.test";
    const owner = { kind: "user", id: "alice" } as const;
    const read = {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: logger.info,
    };
    const list = async (row: HostListItem) =>
      (await applyDirectoryRegistrations(registry, [{ ...row, owner }], read))
        .hosts;
    const row = hostRow(pqKeyWire("released-reader-k"));
    const neighbor = {
      ...hostRow(pqKeyWire("released-neighbor-k")),
      hostId: "released-neighbor",
      publicKey: staticKeyHex("released-neighbor-s"),
    };
    const path = join(directoryPath, "host-key-pins.json");
    writeFileSync(
      path,
      JSON.stringify({
        pins: {
          [row.hostId]: row.publicKey,
          [neighbor.hostId]: neighbor.publicKey,
        },
        pqPins: {
          [row.hostId]: {
            publicKey: row.publicKey,
            pqPublicKey: row.pqPublicKey,
          },
          [neighbor.hostId]: {
            publicKey: neighbor.publicKey,
            pqPublicKey: neighbor.pqPublicKey,
          },
        },
      }),
    );
    const numbered = { ...row, registrationRevision: "7" };
    expect(await list(numbered)).toEqual([{ ...numbered, owner }]);
    const upgraded = JSON.parse(readFileSync(path, "utf8")) as {
      pins: Record<string, string>;
      pqPins: Record<string, { publicKey: string; pqPublicKey: string }>;
      registrations: Record<string, unknown>;
    };
    expect(upgraded.registrations[row.hostId]).toBeDefined();
    expect(upgraded.pins).toEqual({
      [row.hostId]: row.publicKey,
      [neighbor.hostId]: neighbor.publicKey,
    });
    expect(upgraded.pqPins).toEqual({
      [row.hostId]: { publicKey: row.publicKey, pqPublicKey: row.pqPublicKey },
      [neighbor.hostId]: {
        publicKey: neighbor.publicKey,
        pqPublicKey: neighbor.pqPublicKey,
      },
    });

    const releasedReader = {
      pins: upgraded.pins,
      pqPins: upgraded.pqPins,
    };
    writeFileSync(path, JSON.stringify(releasedReader));
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    expect(await list(numbered)).toEqual([{ ...numbered, owner }]);
    const fresh = {
      ...numbered,
      publicKey: staticKeyHex("fresh-after-released-reader"),
      pqPublicKey: pqKeyWire("fresh-after-released-reader-k"),
      registrationRevision: "8",
    };
    expect(await list(fresh)).toEqual([{ ...fresh, owner }]);
    const final = JSON.parse(readFileSync(path, "utf8")) as {
      pins: Record<string, string>;
      pqPins: Record<string, { publicKey: string; pqPublicKey: string }>;
    };
    expect(final.pins[neighbor.hostId]).toBe(neighbor.publicKey);
    expect(final.pqPins[neighbor.hostId]).toEqual({
      publicKey: neighbor.publicKey,
      pqPublicKey: neighbor.pqPublicKey,
    });
    expect(final.pqPins[row.hostId]).toEqual({
      publicKey: fresh.publicKey,
      pqPublicKey: fresh.pqPublicKey,
    });
  });

  it("control: records the 1.5.4 rewrite limit when an older pins-only writer drops PQ history", async () => {
    const row = hostRow(pqKeyWire("legacy-pq-loss"));
    await applyHostKeyPins([row]);
    const path = join(directoryPath, "host-key-pins.json");
    const before = JSON.parse(readFileSync(path, "utf8")) as {
      pins: Record<string, string>;
    };

    writeFileSync(path, JSON.stringify({ pins: before.pins }));
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    expect(await applyHostKeyPins([{ ...row, pqPublicKey: null }])).toEqual([
      { ...row, pqPublicKey: null },
    ]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
      pins: { [row.hostId]: row.publicKey },
    });
    expect(
      Reflect.has(
        JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>,
        "pqPins",
      ),
    ).toBe(false);
  });
});
