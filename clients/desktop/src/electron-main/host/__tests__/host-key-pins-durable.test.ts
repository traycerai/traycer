import { observeHostRegistrations } from "@traycer-clients/shared/host-client/host-registration";
import { hostRegistrationOrderingCases } from "@traycer/protocol/framework/__tests__/host-registration-ordering-cases";
import {
  DirectoryIssue,
  type DirectoryResult,
  type HostLookup,
} from "@traycer-clients/shared/host-client/ordered-directory";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostKeyPinMismatch } from "../../../ipc-contracts/platform-types";
import {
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

const savedPins = z.looseObject({
  pins: z.record(z.string(), z.string()),
  pqPins: z.record(
    z.string(),
    z.looseObject({
      publicKey: z.string(),
      pqPublicKey: z.string(),
    }),
  ),
  registrations: z
    .record(
      z.string(),
      z.record(
        z.string(),
        z.looseObject({
          registrationRevision: z.string().optional(),
          pending: z.unknown().optional(),
        }),
      ),
    )
    .optional(),
});

function saved() {
  const path = join(electronState.userDataPath, "host-key-pins.json");
  return savedPins.parse(JSON.parse(readFileSync(path, "utf8")));
}

const electronState = vi.hoisted(() => ({ userDataPath: "", prompt: vi.fn() }));
type Pause = { entered: () => void; wait: Promise<void> };
const writeFault = vi.hoisted<{
  failOnce: boolean;
  noSpace: "write" | "sync" | null;
  staged: Pause | null;
  rename: Pause | null;
  rejectRename: boolean;
  failSync: boolean;
  writes: number;
  completedSyncs: number;
  syncGate: Promise<void> | null;
  onSyncEntered: (() => void) | null;
}>(() => ({
  failOnce: false,
  noSpace: null,
  staged: null,
  rename: null,
  rejectRename: false,
  failSync: false,
  writes: 0,
  completedSyncs: 0,
  syncGate: null,
  onSyncEntered: null,
}));
const strictReadControl = vi.hoisted<{
  reads: number;
  unreadable: string | null;
  rejectLoad: boolean;
  nextGate: Pause | null;
}>(() => ({
  reads: 0,
  unreadable: null,
  rejectLoad: false,
  nextGate: null,
}));
const installedStore = vi.hoisted<{ current: HostKeyPinStore | null }>(() => ({
  current: null,
}));
const logger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: async (...args: Parameters<typeof fs.rename>) => {
      const gate = writeFault.rename;
      if (gate) {
        writeFault.rename = null;
        gate.entered();
        await gate.wait;
        if (writeFault.rejectRename) throw new Error("rename failed");
      }
      return fs.rename(...args);
    },
    readFile: (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === strictReadControl.unreadable)
        return Promise.reject(
          Object.assign(new Error("read failed"), { code: "EIO" }),
        );
      return fs.readFile(...args);
    },
  };
});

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
        load: () =>
          strictReadControl.rejectLoad
            ? Promise.reject(new Error("static pin unavailable"))
            : file.load(),
        loadStrict: async () => {
          strictReadControl.reads += 1;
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
      if (writeFault.noSpace === "write")
        throw Object.assign(new Error("no space"), { code: "ENOSPC" });
      if (writeFault.failOnce) {
        writeFault.failOnce = false;
        throw new Error("injected first write failure");
      }
      await original.writeFileDurably(...args);
      const gate = writeFault.staged;
      if (gate) {
        writeFault.staged = null;
        gate.entered();
        await gate.wait;
      }
    },
    syncDirectory: async (path: string) => {
      if (writeFault.noSpace === "sync")
        throw Object.assign(new Error("no space"), { code: "ENOSPC" });
      if (writeFault.failSync)
        throw new Error("injected directory sync failure");
      if (writeFault.syncGate !== null) {
        writeFault.onSyncEntered?.();
        await writeFault.syncGate;
      }
      await original.syncDirectory(path);
      writeFault.completedSyncs += 1;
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
  writeFault.staged = null;
  writeFault.rename = null;
  writeFault.rejectRename = false;
  writeFault.noSpace = null;
  writeFault.writes = 0;
  writeFault.completedSyncs = 0;
  writeFault.syncGate = null;
  writeFault.onSyncEntered = null;
  strictReadControl.unreadable = null;
  strictReadControl.rejectLoad = false;
  strictReadControl.reads = 0;
  strictReadControl.nextGate = null;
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

  async function interruptedApproval() {
    await applyHostKeyPins([original]);
    writeFault.failSync = true;
    await expect(verifyDesktopHostKey(request)).rejects.toThrow(
      "injected directory sync failure",
    );
    writeFault.failSync = false;
  }

  it("retires the previous approval before confirming a later rotation", async () => {
    await interruptedApproval();
    const latest = {
      ...changed,
      publicKey: staticKeyHex("third"),
      pqPublicKey: pqKeyWire("third"),
    };
    const retry = {
      ...request,
      code: hostVerificationCode(
        latest.hostId,
        latest.publicKey,
        latest.pqPublicKey,
      ),
      readHost: async () => latest,
    };
    expect(await verifyDesktopHostKey(retry)).toBe(false);
    expect(await installedStore.current?.read(original.hostId)).toBe(
      changed.publicKey,
    );
    expect(await verifyDesktopHostKey(retry)).toBe(true);
    expect(electronState.prompt).toHaveBeenCalledTimes(2);
    expect(await installedStore.current?.read(original.hostId)).toBe(
      latest.publicKey,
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
    await interruptedApproval();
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
    await interruptedApproval();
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
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await verifyDesktopHostKey(request)).toBe(false);
      expect(await installedStore.current?.read(hostId)).toBe(
        original.publicKey,
      );
      if (attempt === 0)
        expect(await applyHostKeyPins([other])).toEqual([other]);
    }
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
    expect(saved().pins[row.hostId]).toBe(row.publicKey);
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

    const first = await applyHostKeyPins([row]);
    expect(first.map((row) => row.pqPublicKey)).toEqual([key]);

    const filePath = join(directoryPath, "host-key-pins.json");
    // S and K are separate saves; the second completes only after the real
    // parent-directory sync, not merely after the renamed file is visible.
    await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(2));
    expect(writeFault.completedSyncs).toBe(2);
    const disk = saved();
    expect(disk.pins[row.hostId]).toBe(initial.publicKey);
    expect(disk.pqPins[row.hostId]?.publicKey).toBe(initial.publicKey);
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
});

describe("desktop registration settlement", () => {
  const registry = "https://registry.test";
  const owner = { kind: "user", id: "alice" } as const;
  const seven = {
    ...hostRow(pqKeyWire("old")),
    owner,
    registrationRevision: "7",
  };
  const fifteen = {
    ...seven,
    registrationRevision: "15",
    publicKey: staticKeyHex("new"),
    pqPublicKey: pqKeyWire("new"),
  };
  function issue() {
    return new DirectoryIssue(
      registry,
      {
        authority: {
          userId: owner.id,
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current: () => true,
        info: logger.info,
      },
      false,
    );
  }
  async function list(row: HostListItem) {
    const read = issue();
    try {
      const result = await read.accept([row]);
      return "lookup" in result ? result.lookup(row.hostId) : result;
    } finally {
      read.finish();
    }
  }
  function reopen() {
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
  }

  it("persists the missing key fence before allowing a replacement after restart", async () => {
    await applyHostKeyPins([hostRow(pqKeyWire("old"))]);
    const missing = { ...fifteen, pqPublicKey: null };
    expect(await list(missing)).toMatchObject({
      kind: "withheld",
      reason: "missing-key",
    });
    reopen();
    expect(await list({ ...seven, registrationRevision: "11" })).toMatchObject({
      kind: "withheld",
      reason: "stale",
    });
    expect(await list(fifteen)).toMatchObject({ kind: "present" });
    reopen();
    expect(await list(seven)).toMatchObject({
      kind: "withheld",
      reason: "stale",
    });
    expect(
      logger.info.mock.calls.filter(([line]) =>
        line.includes("accepted changed key"),
      ),
    ).toEqual([["[host-key-pin] accepted changed key host=durable-host"]]);
  });
  function pause(at: string) {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    if (at === "strict-check")
      strictReadControl.nextGate = {
        entered: entered.resolve,
        wait: gate.promise,
      };
    else if (at === "rename")
      writeFault.rename = { entered: entered.resolve, wait: gate.promise };
    else if (at === "sync") {
      writeFault.syncGate = gate.promise;
      writeFault.onSyncEntered = entered.resolve;
    } else writeFault.staged = { entered: entered.resolve, wait: gate.promise };
    return {
      entered: entered.promise,
      release: gate.resolve,
      failSync: () => {
        writeFault.syncGate = null;
        gate.reject(new Error("injected directory sync failure"));
      },
    };
  }

  it("rebuilds the staged batch after one withdrawal and publishes the unrelated row immediately", async () => {
    await list(seven);
    const y = { ...seven, hostId: "Y" };
    let active = true;
    const events: string[][] = [];
    const reader = new DirectoryIssue(
      registry,
      {
        authority: {
          userId: owner.id,
          signal: new AbortController().signal,
          canAccess: (id) => id === y.hostId || active,
        },
        current: () => true,
        info: logger.info,
        live: {
          current: () => true,
          bearer: () => "test",
          changed(view) {
            const x = view.lookup(seven.hostId);
            events.push([
              x.kind === "withheld" ? x.reason : x.kind,
              view.lookup("Y").kind,
            ]);
          },
        },
      },
      false,
    );
    const staged = pause("before-rename");
    const waiting = reader.accept([fifteen, y]);
    await staged.entered;
    const before = events.slice();
    active = false;
    staged.release();
    const result = await waiting;
    reader.finish();
    expect(before).toEqual([["pending", "present"]]);
    expect("lookup" in result && result.lookup(seven.hostId).kind).toBe(
      "withdrawn",
    );
    expect(
      saved().registrations?.[seven.hostId][registry].registrationRevision,
    ).toBe("7");
    expect(saved().registrations?.Y[registry].registrationRevision).toBe("7");
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("leaves only the current number on disk when 19 overtakes a staged 15", async () => {
    await list(seven);
    const staged = pause("before-rename");
    const first = list(fifteen);
    await staged.entered;
    const newer = {
      ...fifteen,
      registrationRevision: "19",
      publicKey: staticKeyHex("nineteen"),
    };
    const second = list(newer);
    staged.release();
    expect(await first).toMatchObject({ kind: "withheld" });
    expect(await second).toMatchObject({ kind: "present" });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(saved().pins[seven.hostId]).toBe(newer.publicKey);
    reopen();
    expect(await list(fifteen)).toMatchObject({
      kind: "withheld",
      reason: "stale",
    });
  });

  it("accounts for the installed 15 before settling 19 during directory sync", async () => {
    await list(seven);
    const paused = pause("sync");
    const first = list(fifteen);
    await paused.entered;
    const second = list({ ...fifteen, registrationRevision: "19" });
    expect(logger.info).not.toHaveBeenCalled();
    paused.release();
    expect(await first).toMatchObject({ kind: "withheld" });
    expect(await second).toMatchObject({ kind: "present" });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(
      saved().registrations?.[seven.hostId][registry].registrationRevision,
    ).toBe("19");
  });

  it("lets another 15 save when the first request expires at the rename boundary", async () => {
    await list(seven);
    const staged = pause("before-rename");
    const expiredInfo = vi.fn();
    const reader = new DirectoryIssue(
      registry,
      {
        authority: {
          userId: owner.id,
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current: () => true,
        info: expiredInfo,
      },
      false,
    );
    const timeout = new AbortController();
    reader.useTransport(timeout.signal);
    const first = reader.accept([fifteen]);
    await staged.entered;
    const second = list(fifteen);
    timeout.abort();
    staged.release();
    expect(await first).toMatchObject({ kind: "discarded" });
    reader.finish();
    expect(expiredInfo).not.toHaveBeenCalled();
    expect(await second).toMatchObject({ kind: "present" });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(saved().pqPins[seven.hostId].pqPublicKey).toBe(fifteen.pqPublicKey);
  });

  it("reports the change before observer reentry even when the saving login retires", async () => {
    const id = "host\nname";
    await list({ ...seven, hostId: id });
    const firstLogin = new AbortController();
    const notices: string[] = [];
    const reader = new DirectoryIssue(
      registry,
      {
        authority: {
          userId: owner.id,
          signal: firstLogin.signal,
          canAccess: () => true,
        },
        current: () => true,
        info: (line) => notices.push(line),
      },
      false,
    );
    const stop = observeHostRegistrations((store, source, ids) => {
      if (ids.includes(id)) {
        const state = store.get(source, id);
        notices.push(state?.pending ? "pending" : "accepted");
      }
    });
    try {
      const paused = pause("sync");
      const first = reader.accept([{ ...fifteen, hostId: id }]);
      await paused.entered;
      firstLogin.abort();
      const second = list({ ...fifteen, hostId: id });
      paused.release();
      expect(await first).toMatchObject({ kind: "discarded" });
      expect(await second).toMatchObject({ kind: "present" });
      expect(notices).toEqual([
        "pending",
        "[host-key-pin] accepted changed key host=host_name",
        "accepted",
      ]);
      expect(logger.info).not.toHaveBeenCalled();
    } finally {
      stop();
      reader.finish();
    }
  });
  function changes() {
    return logger.info.mock.calls.filter(([line]) =>
      line.includes("accepted changed key"),
    );
  }

  it.each(["write", "sync"] as const)(
    "retains the exact changed pair across ENOSPC at %s",
    async (stage) => {
      await list(seven);
      writeFault.noSpace = stage;
      const failure = await list(fifteen);
      expect(failure).toMatchObject({
        kind: "withheld",
        reason: "save-failed",
        cause: { code: "ENOSPC" },
      });
      expect(saved().pins[seven.hostId]).toBe(
        stage === "sync" ? fifteen.publicKey : seven.publicKey,
      );
      expect(changes()).toEqual([]);
      expect(
        await list({ ...fifteen, pqPublicKey: pqKeyWire("competitor") }),
      ).toMatchObject({ kind: "withheld", reason: "conflict" });
      expect(await list(seven)).toMatchObject({
        kind: "withheld",
        reason: "stale",
      });
      writeFault.noSpace = null;
      const writes = writeFault.writes;
      expect(await list(fifteen)).toMatchObject({ kind: "present" });
      expect(writeFault.writes - writes).toBe(stage === "sync" ? 0 : 1);
      expect(await list(fifteen)).toMatchObject({ kind: "present" });
      expect(changes()).toHaveLength(1);
      reopen();
      expect(await list({ ...fifteen, pqPublicKey: null })).toMatchObject({
        reason: "missing-key",
      });
    },
  );

  it("keeps the saved pair and retries a failed refusal before a later completion", async () => {
    await list(seven);
    writeFault.failOnce = true;
    const missing = { ...fifteen, pqPublicKey: null };
    expect(await list(missing)).toMatchObject({ reason: "missing-key" });
    expect(saved().registrations?.[seven.hostId][registry]).toEqual({
      registrationRevision: "7",
    });
    expect(await list(seven)).toMatchObject({ reason: "stale" });
    expect(await list(missing)).toMatchObject({ reason: "missing-key" });
    const disk = saved();
    expect(disk.pqPins[seven.hostId].pqPublicKey).toBe(seven.pqPublicKey);
    expect(disk.registrations?.[seven.hostId][registry].pending).toEqual({
      registrationRevision: "15",
      publicKey: fifteen.publicKey,
    });
    reopen();
    writeFault.failOnce = true;
    expect(await list(fifteen)).toMatchObject({ reason: "save-failed" });
    expect(
      await list({ ...fifteen, publicKey: seven.publicKey }),
    ).toMatchObject({ reason: "conflict" });
    expect(await list(fifteen)).toMatchObject({ kind: "present" });
  });

  it("recovers sync on another host and verifies the saved replacement before logging it", async () => {
    await list(seven);
    writeFault.failSync = true;
    expect(await list(fifteen)).toMatchObject({ reason: "save-failed" });
    writeFault.failSync = false;
    expect(await list({ ...seven, hostId: "other" })).toMatchObject({
      kind: "present",
    });
    expect(changes()).toEqual([
      ["[host-key-pin] accepted changed key host=durable-host"],
    ]);
    expect(await list(fifteen)).toMatchObject({ kind: "present" });
    expect(changes()).toHaveLength(1);
  });

  it("withholds an externally edited pair on the strict reread, including an unchanged list", async () => {
    await list(seven);
    const path = join(directoryPath, "host-key-pins.json");
    const old = saved();
    old.pqPins[seven.hostId].pqPublicKey = pqKeyWire("external");
    writeFileSync(path, JSON.stringify(old));
    expect(await list(seven)).toMatchObject({ kind: "withheld" });
    expect(await list(fifteen)).toMatchObject({
      kind: "withheld",
      reason: "disk-disagreement",
    });
    expect(saved()).toEqual(old);
    expect(changes()).toEqual([]);
  });

  it("never verifies unexpected bytes after an interrupted sync", async () => {
    await list(seven);
    writeFault.failSync = true;
    expect(await list(fifteen)).toMatchObject({ reason: "save-failed" });
    const external = saved();
    external.pqPins[seven.hostId].pqPublicKey = pqKeyWire("edited");
    writeFileSync(
      join(directoryPath, "host-key-pins.json"),
      JSON.stringify(external),
    );
    writeFault.failSync = false;
    expect(await list(fifteen)).toMatchObject({
      kind: "withheld",
      reason: "disk-disagreement",
    });
    expect(changes()).toEqual([]);
    expect(saved()).toEqual(external);
  });

  it("uses first contact and metadata-only advances while their strict saves are dirty", async () => {
    writeFault.failOnce = true;
    expect(await list(seven)).toMatchObject({ kind: "present" });
    const later = { ...seven, registrationRevision: "13" };
    writeFault.noSpace = "sync";
    expect(await list(later)).toMatchObject({ kind: "present" });
    expect(await list(seven)).toMatchObject({ reason: "stale" });
    writeFault.noSpace = null;
    expect(await list(later)).toMatchObject({ kind: "present" });
    reopen();
    expect(await list(seven)).toMatchObject({ reason: "stale" });
    expect(changes()).toEqual([]);
  });

  it("preserves the first registry and an unrelated legacy pin through an independent profile and registry", async () => {
    const path = join(directoryPath, "host-key-pins.json");
    const other = {
      publicKey: staticKeyHex("other"),
      pqPublicKey: pqKeyWire("other"),
    };
    writeFileSync(
      path,
      JSON.stringify({ pins: { other: other.publicKey }, pqPins: { other } }),
    );
    await list(seven);
    const second = new DirectoryIssue(
      "https://second.test",
      {
        authority: {
          userId: owner.id,
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current: () => true,
        info: logger.info,
      },
      false,
    );
    const result = await second.accept([
      { ...fifteen, registrationRevision: "0" },
    ]);
    second.finish();
    expect("lookup" in result && result.lookup(seven.hostId).kind).toBe(
      "present",
    );
    expect(saved().pqPins.other).toEqual(other);
    expect(saved().pins[seven.hostId]).toBe(seven.publicKey);
    electronState.userDataPath = join(directoryPath, "second");
    reopen();
    expect(await list({ ...fifteen, registrationRevision: "0" })).toMatchObject(
      { kind: "present" },
    );
    expect(saved().pins[seven.hostId]).toBe(fifteen.publicKey);
    electronState.userDataPath = directoryPath;
    reopen();
    expect(await list({ ...fifteen, registrationRevision: "7" })).toMatchObject(
      { reason: "conflict" },
    );
    expect(await list(seven)).toMatchObject({ kind: "present" });
  });

  it("keeps the first registration usable when the same pair arrives during sync", async () => {
    const views: Extract<DirectoryResult, { kind: "partial" | "complete" }>[] =
      [];
    const reader = new DirectoryIssue(
      registry,
      {
        authority: {
          userId: owner.id,
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current: () => true,
        info: logger.info,
        live: {
          current: () => true,
          bearer: () => "test",
          changed: (view) => views.push(view),
        },
      },
      false,
    );
    const gate = pause("sync");
    const saving = reader.accept([seven]);
    await gate.entered;
    const status = () => views[0].lookup(seven.hostId).kind;
    const initial = status();
    const duplicate = list(seven);
    const during = status();
    gate.release();
    await saving;
    reader.finish();
    expect(await duplicate).toMatchObject({ kind: "present" });
    expect([initial, during, status()]).toEqual([
      "present",
      "present",
      "present",
    ]);
  });

  it.each([
    { [registry]: { registrationRevision: "invalid", extra: "preserved" } },
    {},
    { [registry]: {} },
    { [registry]: { revision: "7" } },
    {
      [registry]: {
        registrationRevision: "7",
        pending: { registrationRevision: "2", publicKey: fifteen.publicKey },
      },
    },
    {
      "https://second.test": {
        keys: { publicKey: seven.publicKey, pqPublicKey: seven.pqPublicKey },
      },
    },
    {
      [registry]: { registrationRevision: "3" },
      "https://second.test": { registrationRevision: "8" },
    },
  ])(
    "isolates a damaged registration without losing or overwriting its neighbor (%#)",
    async (damaged) => {
      const path = join(directoryPath, "host-key-pins.json");
      const bad = { ...seven, hostId: "damaged" };
      await list(seven);
      await list(bad);
      const disk = saved();
      writeFileSync(
        path,
        JSON.stringify({
          ...disk,
          registrations: { ...disk.registrations, damaged },
        }),
      );
      reopen();
      expect(
        await list({ ...fifteen, registrationRevision: "7" }),
      ).toMatchObject({ reason: "conflict" });
      expect(await list(seven)).toMatchObject({ kind: "present" });
      expect(
        await list({
          ...fifteen,
          hostId: bad.hostId,
          registrationRevision: damaged[registry]?.pending ? "3" : "7",
        }),
      ).toMatchObject({ kind: "withheld", reason: "unavailable" });
      expect(await list(fifteen)).toMatchObject({ kind: "present" });
      expect(saved().registrations).toEqual({
        damaged,
        [seven.hostId]: { [registry]: { registrationRevision: "15" } },
      });
      expect(changes()).toHaveLength(1);
      reopen();
      expect(await list(seven)).toMatchObject({ reason: "stale" });
    },
  );

  it("keeps extra registration fields on the next verified save", async () => {
    await list(seven);
    const disk = saved();
    const extension = { label: "future" };
    const accepted = {
      registrationRevision: "7",
      extension,
      pending: {
        registrationRevision: "12",
        publicKey: fifteen.publicKey,
        extension,
      },
    };
    const path = join(directoryPath, "host-key-pins.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...disk,
        registrations: { [seven.hostId]: { [registry]: accepted } },
      }),
    );
    reopen();
    expect(await list({ ...fifteen, pqPublicKey: null })).toMatchObject({
      reason: "missing-key",
    });
    expect(saved().registrations?.[seven.hostId][registry]).toEqual({
      ...accepted,
      pending: { ...accepted.pending, registrationRevision: "15" },
    });
    expect(await list(fifteen)).toMatchObject({ kind: "present" });
    expect(saved().registrations?.[seven.hostId][registry]).toEqual({
      registrationRevision: "15",
      extension,
    });
    expect(changes()).toHaveLength(1);
  });

  it("keeps stored pins and refuses first contact with an unreadable registration section", async () => {
    await list(seven);
    const path = join(directoryPath, "host-key-pins.json");
    const before = JSON.stringify({ ...saved(), registrations: [] });
    writeFileSync(path, before);
    reopen();
    expect(await list(fifteen)).toMatchObject({ kind: "withheld" });
    expect(await list({ ...seven, hostId: "unknown" })).toMatchObject({
      kind: "withheld",
    });
    expect(await installedStore.current?.read(seven.hostId)).toBe(
      seven.publicKey,
    );
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  const replacement = {
    ...hostRow(fifteen.pqPublicKey),
    owner,
    publicKey: fifteen.publicKey,
  };
  const review = {
    hostId: replacement.hostId,
    code: hostVerificationCode(
      replacement.hostId,
      replacement.publicKey,
      fifteen.pqPublicKey,
    ),
    isCurrent: () => true,
    readHost: async () => replacement,
  };

  it.each(["static", "pq", "numbered"] as const)(
    "recovers a legacy save after one failed directory sync (%s)",
    async (mode) => {
      if (mode !== "static") await applyHostKeyPins([hostRow(null)]);
      const row = hostRow(
        mode === "static" ? null : (seven.pqPublicKey ?? null),
      );
      const gate = pause("sync");
      const saving = applyHostKeyPins([row]).catch(() => false);
      await gate.entered;
      const target = mode === "numbered" ? seven : { ...row, owner };
      const pending = list(target);
      gate.failSync();
      await saving;
      expect(await pending).toMatchObject({ kind: "present" });
      expect(await list(target)).toMatchObject({ kind: "present" });
    },
  );

  it("refuses a different PQ pin after an interrupted first save", async () => {
    await applyHostKeyPins([hostRow(null)]);
    const gate = pause("sync");
    await applyHostKeyPins([hostRow(seven.pqPublicKey ?? null)]);
    await gate.entered;
    const path = join(directoryPath, "host-key-pins.json");
    const installed = saved();
    writeFileSync(
      path,
      JSON.stringify({
        ...installed,
        pqPins: {
          [seven.hostId]: {
            publicKey: seven.publicKey,
            pqPublicKey: pqKeyWire("different"),
          },
        },
      }),
    );
    gate.failSync();
    expect(await list(seven)).toMatchObject({ kind: "withheld" });
    expect(installedStore.current?.hasPqPin?.(seven.hostId)).toBe(false);
    writeFileSync(path, JSON.stringify(installed));
    expect(await list(seven)).toMatchObject({ kind: "present" });
  });

  it("settles the first numbered read behind a legacy PQ save", async () => {
    await applyHostKeyPins([hostRow(null)]);
    const gate = pause("sync");
    await applyHostKeyPins([hostRow(seven.pqPublicKey ?? null)]);
    await gate.entered;
    const pending = list(seven);
    gate.release();
    expect(await pending).toMatchObject({ kind: "present" });
    expect(await list(seven)).toMatchObject({ kind: "present" });
    expect(await list(fifteen)).toMatchObject({ kind: "present" });
    expect(saved().pins[seven.hostId]).toBe(fifteen.publicKey);
  });

  it("recovers a renamed approval on the first numbered read without another prompt", async () => {
    const original = { ...hostRow(null), owner };
    await list(original);
    writeFault.failSync = true;
    await expect(verifyDesktopHostKey(review)).rejects.toThrow(
      "injected directory sync failure",
    );
    writeFault.failSync = false;
    const path = join(directoryPath, "host-key-pins.json");
    const approved = saved();
    writeFileSync(
      path,
      JSON.stringify({
        ...approved,
        pqPins: {
          [original.hostId]: {
            publicKey: replacement.publicKey,
            pqPublicKey: pqKeyWire("different"),
          },
        },
      }),
    );
    expect(await list(fifteen)).toMatchObject({ kind: "withheld" });
    await list({ ...original, hostId: "neighbor" });
    expect(await list(fifteen)).toMatchObject({ kind: "withheld" });
    expect(await installedStore.current?.read(original.hostId)).toBe(
      original.publicKey,
    );
    writeFileSync(
      path,
      JSON.stringify({ ...saved(), pqPins: approved.pqPins }),
    );
    expect(await list(fifteen)).toMatchObject({ kind: "present" });
    expect(
      saved().registrations?.[fifteen.hostId]?.[registry]?.registrationRevision,
    ).toBe("15");
    expect(electronState.prompt).toHaveBeenCalledTimes(1);
  });

  it("drops an orphaned PQ slot when saving a new classical pin", async () => {
    const row = hostRow(null);
    writeFileSync(
      join(directoryPath, "host-key-pins.json"),
      JSON.stringify({
        pins: {},
        pqPins: {
          [row.hostId]: {
            publicKey: fifteen.publicKey,
            pqPublicKey: fifteen.pqPublicKey,
          },
        },
      }),
    );
    reopen();
    await installedStore.current?.pin(row.hostId, row.publicKey);
    expect(saved().pqPins[row.hostId]).toBeUndefined();
    expect(installedStore.current?.hasPqPin?.(row.hostId)).toBe(false);
    expect(await applyHostKeyPins([row])).toEqual([row]);
  });

  it.each(["success", "failed sync"] as const)(
    "keeps manual review for an unnumbered conflict after an ordered read (%s)",
    async (saving) => {
      const original = { ...hostRow(null), owner };
      const read = issue();
      const retained = await read.accept([original]);
      read.finish();
      if (!("lookup" in retained)) throw new Error("expected a directory");
      expect(retained.lookup(original.hostId).kind).toBe("present");
      expect(await list(replacement)).toMatchObject({ reason: "conflict" });
      if (saving === "failed sync") {
        writeFault.failSync = true;
        await expect(verifyDesktopHostKey(review)).rejects.toThrow(
          "injected directory sync failure",
        );
        expect(
          installedStore.current?.registrations?.legacy(
            registry,
            original.hostId,
          )?.publicKey,
        ).toBe(original.publicKey);
        writeFault.failSync = false;
        expect(await list({ ...original, hostId: "other" })).toMatchObject({
          kind: "present",
        });
        expect(await installedStore.current?.read(original.hostId)).toBe(
          original.publicKey,
        );
      }
      expect(await verifyDesktopHostKey(review)).toBe(true);
      expect(electronState.prompt).toHaveBeenCalledTimes(1);
      expect(retained.lookup(original.hostId).kind).not.toBe("present");
      const notices: string[] = [];
      const stop = observeHostRegistrations((store, source, ids) => {
        for (const id of ids) {
          const visible = store.legacy(source, id);
          if (visible) notices.push(visible.publicKey);
        }
      });
      try {
        expect(await list(replacement)).toMatchObject({ kind: "present" });
        await list(replacement);
        expect(notices).toEqual([replacement.publicKey]);
      } finally {
        stop();
      }
      expect(await list(original)).toMatchObject({ reason: "conflict" });
      reopen();
      expect(await list(replacement)).toMatchObject({ kind: "present" });
    },
  );

  it("keeps the saved missing-key requirement when the earlier pair was classical", async () => {
    const missing = {
      ...fifteen,
      registrationRevision: "19",
      pqPublicKey: null,
    };
    await list({ ...seven, pqPublicKey: null });
    writeFault.failOnce = true;
    expect(await list(fifteen)).toMatchObject({ reason: "save-failed" });
    expect(await list(missing)).toMatchObject({ reason: "missing-key" });
    expect(
      saved().registrations?.[seven.hostId][registry].pending,
    ).toMatchObject({
      registrationRevision: "19",
    });
    reopen();
    expect(await list(missing)).toMatchObject({ reason: "missing-key" });
    expect(
      await list({ ...missing, registrationRevision: "20" }),
    ).toMatchObject({
      reason: "missing-key",
    });
    expect(
      await list({ ...fifteen, registrationRevision: "20" }),
    ).toMatchObject({
      kind: "present",
    });
    expect(await list(missing)).toMatchObject({ reason: "stale" });
  });

  it.each(["success", "failed write", "failed rename"] as const)(
    "compares returning keys with the pair installed during sync (%s)",
    async (outcome) => {
      await list(seven);
      const gate = pause(outcome === "success" ? "sync" : "rename");
      writeFault.rejectRename = outcome === "failed rename";
      const first = list(fifteen);
      await gate.entered;
      const second = list({ ...seven, registrationRevision: "19" });
      const waiting = installedStore.current?.registrations?.get(
        registry,
        seven.hostId,
      );
      writeFault.failOnce = outcome === "failed write";
      gate.release();
      expect(await first).toMatchObject({ kind: "withheld" });
      const result = await second;
      expect(waiting?.pending?.registrationRevision).toBe("19");
      if (outcome === "failed write") {
        expect(result).toMatchObject({
          kind: "withheld",
          reason: "save-failed",
        });
        expect(saved().pins[seven.hostId]).toBe(fifteen.publicKey);
        expect(changes()).toHaveLength(1);
      } else {
        expect(result).toMatchObject({ kind: "present" });
        expect(saved().pins[seven.hostId]).toBe(seven.publicKey);
        expect(changes()).toHaveLength(outcome === "success" ? 2 : 0);
      }
    },
  );

  it("requires the newly confirmed PQ key on a waiting unnumbered read", async () => {
    await list({ ...hostRow(null), owner });
    const gate = pause("sync");
    const approval = verifyDesktopHostKey(review);
    await gate.entered;
    const missing = { ...replacement, pqPublicKey: null };
    const waiting = list(missing);
    gate.release();
    expect(await approval).toBe(true);
    expect(await waiting).toMatchObject({ reason: "missing-key" });
    expect(await list(replacement)).toMatchObject({ kind: "present" });
    expect(electronState.prompt).toHaveBeenCalledTimes(1);
    expect(changes()).toEqual([]);
  });

  it.each(["comparison", "verification"] as const)(
    "isolates missing pins during %s from the rest of a batch",
    async (phase) => {
      await list(seven);
      await list({ ...seven, hostId: "Y" });
      const gate = phase === "verification" ? pause("sync") : null;
      const reader = issue();
      const batch = () => reader.accept([fifteen, { ...fifteen, hostId: "Y" }]);
      const writing = gate ? batch() : null;
      if (gate) await gate.entered;
      const damaged = saved();
      delete damaged.pins[seven.hostId];
      delete damaged.pqPins[seven.hostId];
      writeFileSync(
        join(directoryPath, "host-key-pins.json"),
        JSON.stringify(damaged),
      );
      gate?.release();
      try {
        const result = await (writing ?? batch());
        expect("lookup" in result && result.lookup(seven.hostId)).toMatchObject(
          {
            kind: "withheld",
            reason: "disk-disagreement",
          },
        );
        expect("lookup" in result && result.lookup("Y")).toMatchObject({
          kind: "present",
        });
      } finally {
        reader.finish();
      }
      expect(changes()).toEqual([
        ["[host-key-pin] accepted changed key host=Y"],
      ]);
      const disk = saved();
      expect(disk.pins).toEqual({ Y: fifteen.publicKey });
      expect(disk.registrations?.[seven.hostId]).toEqual(
        damaged.registrations?.[seven.hostId],
      );
    },
  );

  it.each(["retry", "first key"] as const)(
    "allows a never-keyed pair after a failed replacement (%s)",
    async (offer) => {
      await list({ ...seven, pqPublicKey: null });
      const next = { ...fifteen, pqPublicKey: null };
      writeFault.failOnce = true;
      expect(await list(next)).toMatchObject({ reason: "save-failed" });
      expect(await list(offer === "retry" ? next : fifteen)).toMatchObject({
        kind: "present",
      });
      expect(changes()).toHaveLength(1);
    },
  );

  it("cannot manually install a numbered answer over a legacy pin", async () => {
    await list({ ...hostRow(null), owner });
    expect(
      await verifyDesktopHostKey({ ...review, readHost: async () => fifteen }),
    ).toBe(false);
    expect(electronState.prompt).not.toHaveBeenCalled();
    expect(saved().pins[seven.hostId]).toBe(seven.publicKey);
  });

  it("refuses manual approval after a number even if the offered key is unnumbered", async () => {
    await list(seven);
    reopen();
    expect(await verifyDesktopHostKey(review)).toBe(false);
    expect(electronState.prompt).not.toHaveBeenCalled();
    expect(await list(seven)).toMatchObject({ kind: "present" });
  });

  it.each(["legacy", "numbered"] as const)(
    "publishes restored %s history once on equality without accepting a change",
    async (kind) => {
      const row = kind === "legacy" ? { ...hostRow(null), owner } : seven;
      await list(row);
      reopen();
      const writes = writeFault.writes;
      const notices: string[] = [];
      const stop = observeHostRegistrations((store, source, ids) => {
        for (const id of ids) {
          const visible =
            store.get(source, id)?.accepted ?? store.legacy(source, id);
          if (visible) notices.push(visible.registrationRevision ?? "legacy");
        }
      });
      try {
        expect(await list(row)).toMatchObject({ kind: "present" });
        expect(notices).toEqual([kind === "legacy" ? "legacy" : "7"]);
        await list(row);
        expect(notices).toHaveLength(1);
        expect(writeFault.writes).toBe(writes);
        expect(changes()).toEqual([]);
      } finally {
        stop();
      }
    },
  );

  it("recognizes a legacy match before zero, then rejects a return to unnumbered after restart", async () => {
    const legacy = { ...hostRow(null), owner };
    expect(await list(legacy)).toMatchObject({ kind: "present" });
    expect(saved().registrations).toBeUndefined();
    reopen();
    expect(await list({ ...legacy, registrationRevision: "0" })).toMatchObject({
      kind: "present",
    });
    reopen();
    expect(await list(legacy)).toMatchObject({ reason: "unnumbered" });
    expect(changes()).toEqual([]);
  });

  it("keeps a held K required across a static-key change even while the PQ section is unreadable", async () => {
    await list(seven);
    const path = join(directoryPath, "host-key-pins.json");
    const original = saved();
    const damaged = JSON.stringify({ ...original, pqPins: 17 });
    writeFileSync(path, damaged);
    expect(await list({ ...fifteen, pqPublicKey: null })).toMatchObject({
      reason: "missing-key",
    });
    expect(await list(fifteen)).toMatchObject({ reason: "save-failed" });
    expect(readFileSync(path, "utf8")).toBe(damaged);
    writeFileSync(path, JSON.stringify(original));
    expect(await list(fifteen)).toMatchObject({ kind: "present" });
  });

  it("loads a stale PQ binding as a minimum without using it for the new S", async () => {
    const path = join(directoryPath, "host-key-pins.json");
    writeFileSync(
      path,
      JSON.stringify({
        pins: { [seven.hostId]: seven.publicKey },
        pqPins: {
          [seven.hostId]: {
            publicKey: fifteen.publicKey,
            pqPublicKey: fifteen.pqPublicKey,
          },
        },
      }),
    );
    expect(await list({ ...seven, pqPublicKey: null })).toMatchObject({
      reason: "missing-key",
    });
    expect(await list(seven)).toMatchObject({ kind: "present" });
    expect(saved().pqPins[seven.hostId].pqPublicKey).toBe(seven.pqPublicKey);
    expect(changes()).toEqual([]);
  });

  it.each(["EIO", "invalid JSON"])(
    "preserves cold availability and reapplies the recovered minimum after %s",
    async (fault) => {
      const path = join(directoryPath, "host-key-pins.json");
      await list(seven);
      const good = readFileSync(path, "utf8");
      reopen();
      if (fault === "EIO") strictReadControl.unreadable = path;
      else writeFileSync(path, "{");
      const unkeyed = { ...seven, pqPublicKey: null };
      expect(await list(unkeyed)).toMatchObject({ kind: "present" });
      expect(readFileSync(path, "utf8")).toBe(fault === "EIO" ? good : "{");
      strictReadControl.unreadable = null;
      writeFileSync(path, good);
      expect(await list(unkeyed)).toMatchObject({ kind: "withheld" });
      expect(await list(seven)).toMatchObject({ kind: "present" });
      expect(readFileSync(path, "utf8")).toBe(good);
    },
  );

  it("withholds a rejected static-pin load and recovers on the next authorized read", async () => {
    strictReadControl.rejectLoad = true;
    expect(await list(seven)).toMatchObject({
      kind: "withheld",
      reason: "unavailable",
    });
    strictReadControl.rejectLoad = false;
    expect(await list(fifteen)).toMatchObject({ kind: "present" });
    expect(changes()).toEqual([]);
  });

  it("requires strict acceptance for a held K rotation on the same static key", async () => {
    await list(seven);
    const rotated = { ...fifteen, publicKey: seven.publicKey };
    writeFault.failOnce = true;
    expect(await list(rotated)).toMatchObject({ reason: "save-failed" });
    expect(await list(rotated)).toMatchObject({ kind: "present" });
    expect(changes()).toHaveLength(1);
    const rebound = { ...fifteen, registrationRevision: "16" };
    expect(await list(rebound)).toMatchObject({ kind: "present" });
    expect(changes()).toHaveLength(2);
    reopen();
    expect(await list(rotated)).toMatchObject({ reason: "stale" });
    expect(saved().pqPins[seven.hostId]).toEqual({
      publicKey: fifteen.publicKey,
      pqPublicKey: fifteen.pqPublicKey,
    });
  });
  type Step = (typeof hostRegistrationOrderingCases)[number]["steps"][number];
  type Row = Extract<Step, { op: "read" }>["rows"][number];
  function fromCase(row: Row): HostListItem {
    return {
      ...hostRow(row.k ? pqKeyWire(row.k) : null),
      owner:
        row.owner === "team"
          ? { kind: "team", id: "team-1", name: "one" }
          : owner,
      hostId: row.id,
      publicKey: staticKeyHex(row.s),
      registrationRevision: row.revision,
    };
  }

  const storage = hostRegistrationOrderingCases.filter(({ steps }) =>
    steps.some(
      (step) => step.op === "settle" || (step.op === "read" && step.save),
    ),
  );

  it.each(storage)("$name", async ({ steps }) => {
    const sources = {
      A: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      B: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
    };
    const reads = new Map<string, DirectoryIssue>();
    const pending = new Map<string, Promise<DirectoryResult>>();
    let held: Extract<HostLookup, { kind: "present" }> | undefined;
    let barrier: { request: string; release: () => void } | undefined;
    const begin = (caller: "A" | "B") =>
      new DirectoryIssue(
        registry,
        {
          authority: sources[caller],
          current: () => true,
          info: logger.info,
        },
        false,
      );
    for (const step of steps) {
      const check = step.expect;
      let reply: DirectoryResult | undefined;
      switch (step.op) {
        case "read": {
          const reader = begin(step.caller);
          writeFault.failOnce = !!step.save;
          reply = await reader.accept(step.rows.map(fromCase));
          reader.finish();
          break;
        }
        case "issue":
          reads.set(step.request, begin(step.caller));
          break;
        case "answer": {
          const read = reads.get(step.request);
          if (!read || !step.pause) throw new Error("expected a paused offer");
          // A queued offer reserves its value now. Only the first can be
          // inside the writer until the comparison or rename is released.
          const prior = installedStore.current?.registrations?.get(
            registry,
            "X",
          )?.accepted;
          const revision = step.rows[0].revision;
          const block = barrier
            ? null
            : pause(
                prior?.registrationRevision === revision
                  ? "strict-check"
                  : step.pause,
              );
          pending.set(step.request, read.accept(step.rows.map(fromCase)));
          if (block) {
            await block.entered;
            barrier = { request: step.request, release: block.release };
          }
          const reserved = installedStore.current?.registrations?.get(
            registry,
            "X",
          );
          expect(reserved?.accepted).toEqual(prior);
          expect(
            (reserved?.pending ?? reserved?.accepted)?.registrationRevision,
          ).toBe(revision);
          break;
        }
        case "settle":
          if (barrier?.request === step.request) {
            barrier.release();
            barrier = undefined;
          }
          reply = await pending.get(step.request);
          reads.get(step.request)?.finish();
          break;
        case "restart":
          reopen();
          break;
        case "attach":
          expect(held?.status()).toBe("current");
          break;
        default:
          throw new Error("unexpected storage step");
      }
      const x = reply && "lookup" in reply ? reply.lookup("X") : undefined;
      if (check?.attachedSurvives) {
        expect(held?.status()).toBe("first-k");
        expect(saved().pqPins.X).toBeUndefined();
      }
      if (x?.kind === "present") held = x;
      if (!check) continue;
      if (check.outcome) expect(reply?.kind).toBe(check.outcome);
      if (check.x) {
        if (check.x === "save-failed")
          expect(x).toMatchObject({
            kind: "withheld",
            reason: check.x,
            cause: expect.any(Error),
          });
        else expect(x?.kind).toBe(check.x);
      }
      const history = installedStore.current?.registrations?.get(registry, "X");
      if (check.n) expect(history?.accepted.registrationRevision).toBe(check.n);
      if (check.m)
        expect(
          (history?.pending ?? history?.accepted)?.registrationRevision,
        ).toBe(check.m);
      if (check.accepted) {
        const { publicKey, pqPublicKey, registrationRevision } = fromCase(
          check.accepted,
        );
        expect(history?.accepted).toEqual({
          publicKey,
          pqPublicKey,
          registrationRevision,
        });
      }
      if (check.nextDial === "hybrid")
        expect(held?.row.pqPublicKey).toBe(pqKeyWire("K1"));
      const diskK =
        check.diskK ??
        (step.op === "read" && !step.save && check.x === "present"
          ? step.rows[0].k
          : null);
      if (check.diskN || diskK) {
        const disk = saved();
        if (check.diskN)
          expect(disk.registrations?.X[registry].registrationRevision).toBe(
            check.diskN,
          );
        if (diskK) expect(disk.pqPins.X?.pqPublicKey).toBe(pqKeyWire(diskK));
        // The following null offer must meet the on-disk key after restart.
        if (check.diskK) reopen();
      }
      if (check.info !== undefined) expect(changes()).toHaveLength(check.info);
    }
  });

  it.each(
    hostRegistrationOrderingCases.filter(({ name }) =>
      name.startsWith("designated owner 15"),
    ),
  )("control: no write for $name", async ({ steps }) => {
    const authority = {
      userId: owner.id,
      signal: new AbortController().signal,
      coverage: "coherent" as const,
      canAccess: () => true,
    };
    const callers = { A: {}, B: {} };
    const active = new Map<string, DirectoryIssue>();
    for (const step of steps) {
      if (step.op === "read") {
        const initial = new DirectoryIssue(
          registry,
          {
            authority,
            caller: callers[step.caller],
            current: () => true,
            info: logger.info,
          },
          false,
        );
        await initial.accept(step.rows.map(fromCase));
        initial.finish();
      } else if (step.op === "issue") {
        active.set(
          step.request,
          new DirectoryIssue(
            registry,
            {
              authority,
              caller: step.reserve ? {} : callers[step.caller],
              current: () => true,
              info: logger.info,
            },
            false,
          ),
        );
      } else if (step.op === "answer") {
        const read = active.get(step.request);
        if (!read) throw new Error("missing request");
        const before = saved();
        const result = await read.accept(step.rows.map(fromCase));
        read.finish();
        const x = "lookup" in result ? result.lookup("X") : undefined;
        if (step.expect?.x === "excluded") {
          expect(x).toMatchObject({ kind: "withheld", reason: "excluded" });
          expect(saved()).toEqual(before);
        } else if (step.expect?.x === "present")
          expect(x?.kind).toBe("present");
      }
    }
    expect(saved().registrations?.X[registry].registrationRevision).toBe("15");
    expect(changes()).toHaveLength(1);
  });
});
