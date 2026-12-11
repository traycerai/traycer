import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostKeyPinMismatch } from "../../../ipc-contracts/platform-types";
import {
  applyHostKeyPins,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  installDesktopHostKeyPins,
  setHostKeyPinMismatchEmitter,
} from "../host-key-pins";

const electronState = vi.hoisted(() => ({ userDataPath: "" }));
const writeFault = vi.hoisted(() => ({
  failOnce: false,
  failSync: false,
  writes: 0,
  completedSyncs: 0,
  syncGate: null as Promise<void> | null,
  onSyncEntered: null as (() => void) | null,
}));
const strictReadControl = vi.hoisted(() => ({
  nextGate: null as { entered: () => void; wait: Promise<void> } | null,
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
  logger.info.mockClear();
  logger.warn.mockClear();
  logger.error.mockClear();
  writeFault.failOnce = false;
  writeFault.failSync = false;
  writeFault.writes = 0;
  writeFault.completedSyncs = 0;
  writeFault.syncGate = null;
  writeFault.onSyncEntered = null;
  strictReadControl.nextGate = null;
  installDesktopHostKeyPins();
});

afterEach(() => {
  clearHostKeyPinStore();
  setHostKeyPinMismatchEmitter(() => undefined);
  rmSync(directoryPath, { recursive: true, force: true });
});

describe("desktop host key pins with the real JSON file store", () => {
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

  it("does not report an empty K read while a pin write is in flight", async () => {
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
      await expect(store.readPq(row.hostId, row.publicKey)).rejects.toThrow(
        "host key persistence pending",
      );
    } finally {
      gate.resolve();
      await writing;
      writeFault.syncGate = null;
      writeFault.onSyncEntered = null;
    }
  });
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
  it("does not report a renamed K as durable until the directory sync recovers", async () => {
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
    await expect(store.readPq(hostId, staticKey)).rejects.toThrow(
      "injected directory sync failure",
    );
    expect(writeFault.writes).toBe(writesAfterRename);
    writeFault.failSync = false;
    await expect(store.readPq(hostId, staticKey)).resolves.toBe(pqKey);
    expect(writeFault.writes).toBe(writesAfterRename);
  });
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

    const first = await applyHostKeyPins([row]);
    expect(first.map((row) => row.pqPublicKey)).toEqual([key]);

    const filePath = join(directoryPath, "host-key-pins.json");
    // S and K are separate saves; the second completes only after the real
    // parent-directory sync, not merely after the renamed file is visible.
    await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(2));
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
});
