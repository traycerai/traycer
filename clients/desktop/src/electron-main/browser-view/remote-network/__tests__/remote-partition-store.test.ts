// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electronState = vi.hoisted(() => ({
  userDataDir: "",
  storageClears: [] as string[],
  cacheClears: [] as string[],
  deferClearPartition: null as string | null,
  releaseClear: null as (() => void) | null,
}));

vi.mock("electron", () => ({
  app: {
    getPath: (): string => electronState.userDataDir,
  },
  session: {
    fromPartition: (partition: string) => ({
      clearStorageData: async (): Promise<void> => {
        electronState.storageClears.push(partition);
        if (electronState.deferClearPartition === partition) {
          await new Promise<void>((resolve) => {
            electronState.releaseClear = resolve;
          });
        }
      },
      clearCache: async (): Promise<void> => {
        electronState.cacheClears.push(partition);
      },
    }),
  },
  safeStorage: {
    encryptString: (text: string) => Buffer.from(text, "utf8"),
    decryptString: (buf: Buffer) => buf.toString("utf8"),
  },
}));

vi.mock("../../../app/logger", () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  describeLogError: (error: unknown) => String(error),
}));

import {
  initBrowserSavedLogins,
  setBrowserSavedLoginsEnabled,
} from "../../storage/browser-saved-logins";
import type {
  BrowserCookieKey,
  BrowserStorageCookie,
} from "@traycer/protocol/host/browser/contracts";
import {
  browserRemotePartitionsFilePath,
  clearPendingRemotePartitionWriteBack,
  flushPendingRemotePartitionWriteBack,
  initRemotePartitionStore,
  recordPendingRemotePartitionForget,
  recordPendingRemotePartitionRemovals,
  recordRemotePartition,
  remotePartitionEntryFor,
  remotePartitionFor,
  remotePartitionsOfUser,
  removeRemotePartitions,
  setRemotePartitionRemovalHook,
  type PendingRemotePartitionWriteBack,
} from "../remote-partition-store";

describe("remote-partition-store", () => {
  beforeEach(async () => {
    electronState.userDataDir = await mkdtemp(
      join(tmpdir(), "remote-partition-store-"),
    );
    electronState.storageClears.length = 0;
    electronState.cacheClears.length = 0;
    electronState.deferClearPartition = null;
    electronState.releaseClear = null;
    setRemotePartitionRemovalHook(async () => undefined);
    await initBrowserSavedLogins(
      join(electronState.userDataDir, "logins.json"),
    );
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    setRemotePartitionRemovalHook(async () => undefined);
    electronState.deferClearPartition = null;
    await removeRemotePartitions(() => true);
    await rm(electronState.userDataDir, { recursive: true, force: true });
  });

  it("uses an in-memory partition with no persist: prefix and writes no disk index when saved logins is off, and removes existing persisted partitions when turned off", async () => {
    const pPersisted = remotePartitionFor("user-a", "host-1");
    expect(pPersisted.startsWith("persist:traycer-remote-")).toBe(true);
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: pPersisted,
    });
    const indexBefore = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly partition: string }> };
    expect(indexBefore.entries.map((e) => e.partition)).toEqual([pPersisted]);

    await setBrowserSavedLoginsEnabled(false);
    const pMem = remotePartitionFor("user-a", "host-2");
    expect(pMem.startsWith("persist:")).toBe(false);
    expect(pMem.startsWith("traycer-remote-mem-")).toBe(true);

    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-2",
      partition: pMem,
    });
    const indexWhileOff = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly partition: string }> };
    expect(indexWhileOff.entries.map((e) => e.partition)).toEqual([pPersisted]);

    await removeRemotePartitions((entry) =>
      entry.partition.startsWith("persist:"),
    );
    expect(electronState.storageClears).toEqual([pPersisted]);
    expect(electronState.cacheClears).toEqual([pPersisted]);
    const indexAfter = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly partition: string }> };
    expect(indexAfter.entries).toEqual([]);
    expect(remotePartitionsOfUser("user-a")).toEqual([pMem]);
  });

  it("removes only the departing account's partitions and index rows while leaving another account's partition untouched", async () => {
    const pA = remotePartitionFor("user-a", "host-1");
    const pB = remotePartitionFor("user-b", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: pA,
    });
    await recordRemotePartition({
      userId: "user-b",
      hostId: "host-1",
      partition: pB,
    });

    const hooked: string[] = [];
    setRemotePartitionRemovalHook(async (partition) => {
      hooked.push(partition);
    });

    await removeRemotePartitions((entry) => entry.userId !== "user-b");

    expect(hooked).toEqual([pA]);
    expect(electronState.storageClears).toEqual([pA]);
    expect(electronState.cacheClears).toEqual([pA]);
    expect(remotePartitionsOfUser("user-a")).toEqual([]);
    expect(remotePartitionsOfUser("user-b")).toEqual([pB]);

    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly userId: string }> };
    expect(onDisk.entries.map((e) => e.userId)).toEqual(["user-b"]);
  });

  it("removes all remote partitions and flushes the index before resolving without touching the primary jar", async () => {
    const pA = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: pA,
    });

    const indexPath = browserRemotePartitionsFilePath();
    await writeFile(
      indexPath,
      JSON.stringify({
        entries: [{ userId: "user-a", hostId: "host-1", partition: pA }],
      }),
      "utf8",
    );
    await initRemotePartitionStore(indexPath);

    electronState.deferClearPartition = pA;
    let settled = false;
    const clearing = removeRemotePartitions(() => true).then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    const release = electronState.releaseClear;
    if (release === null) throw new Error("expected deferred clear");
    release();
    await clearing;

    expect(settled).toBe(true);
    expect(electronState.storageClears).toEqual([pA]);
    expect(electronState.storageClears).not.toContain(
      "persist:traycer-browser",
    );
    const onDisk = JSON.parse(await readFile(indexPath, "utf8")) as {
      readonly entries: readonly unknown[];
    };
    expect(onDisk.entries).toEqual([]);
  });

  it("serializes concurrent recordRemotePartition and removeRemotePartitions writes on the index", async () => {
    const pA = remotePartitionFor("user-a", "host-1");
    const pB = remotePartitionFor("user-a", "host-2");
    await Promise.all([
      recordRemotePartition({
        userId: "user-a",
        hostId: "host-1",
        partition: pA,
      }),
      recordRemotePartition({
        userId: "user-a",
        hostId: "host-2",
        partition: pB,
      }),
    ]);

    expect(remotePartitionsOfUser("user-a")).toEqual([pA, pB]);
    const indexPath = browserRemotePartitionsFilePath();
    const afterConcurrentAdds = JSON.parse(
      await readFile(indexPath, "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly partition: string }> };
    expect(afterConcurrentAdds.entries.map((e) => e.partition)).toEqual([
      pA,
      pB,
    ]);

    const pC = remotePartitionFor("user-a", "host-3");
    electronState.deferClearPartition = pA;
    const clearing = removeRemotePartitions((entry) => entry.partition === pA);
    const recordingC = recordRemotePartition({
      userId: "user-a",
      hostId: "host-3",
      partition: pC,
    });
    await Promise.resolve();
    await Promise.resolve();
    const release = electronState.releaseClear;
    if (release === null) throw new Error("expected deferred clear");
    release();
    await Promise.all([clearing, recordingC]);

    const afterRemoveAndAdd = JSON.parse(await readFile(indexPath, "utf8")) as {
      readonly entries: ReadonlyArray<{ readonly partition: string }>;
    };
    expect(afterRemoveAndAdd.entries.map((e) => e.partition)).toEqual([pB, pC]);

    const pD = remotePartitionFor("user-a", "host-4");
    await Promise.all([
      recordRemotePartition({
        userId: "user-a",
        hostId: "host-4",
        partition: pD,
      }),
      removeRemotePartitions((entry) => entry.partition === pD),
    ]);
    expect(remotePartitionsOfUser("user-a")).toEqual([pB, pC]);
    const finalDisk = JSON.parse(await readFile(indexPath, "utf8")) as {
      readonly entries: ReadonlyArray<{ readonly partition: string }>;
    };
    expect(finalDisk.entries.map((e) => e.partition)).toEqual([pB, pC]);
  });

  it("persists pending removals across store reload, prunes reappeared keys, and clears only after send succeeds", async () => {
    const partition = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition,
    });

    const sidKey: BrowserCookieKey = {
      domain: "example.com",
      name: "sid",
      path: "/",
    };
    const refreshKey: BrowserCookieKey = {
      domain: "example.com",
      name: "csrf",
      path: "/",
    };
    const appKey: BrowserCookieKey = {
      domain: "app.test",
      name: "session",
      path: "/app",
    };

    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-1",
      domain: "example.com",
      removedKeys: [sidKey, refreshKey],
      presentCookies: [],
      capturedAt: 2_000,
    });
    const presentRefresh: BrowserStorageCookie = {
      domain: "example.com",
      name: "csrf",
      path: "/",
      value: "new-token",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      partitionKey: null,
    };
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-1",
      domain: "example.com",
      removedKeys: [refreshKey],
      presentCookies: [presentRefresh],
      capturedAt: 2_500,
    });
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-1",
      domain: "app.test",
      removedKeys: [appKey],
      presentCookies: [],
      capturedAt: 1_500,
    });

    // Simulate app restart by reloading the store from disk.
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const reloaded = remotePartitionEntryFor("user-a", "host-1");
    if (reloaded === null) throw new Error("expected persisted entry");
    expect(reloaded.pendingForgetAt).toBeNull();
    expect(reloaded.pendingRemovals).toEqual([
      { domain: "app.test", key: appKey, capturedAt: 1_500 },
      { domain: "example.com", key: sidKey, capturedAt: 2_000 },
    ]);

    const deliveries: PendingRemotePartitionWriteBack[] = [];
    const declined = await flushPendingRemotePartitionWriteBack(
      "user-a",
      "host-1",
      (pending) => {
        deliveries.push(pending);
        return false;
      },
    );
    expect(declined).toBe(false);
    expect(deliveries).toHaveLength(1);

    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(
      remotePartitionEntryFor("user-a", "host-1")?.pendingRemovals,
    ).toHaveLength(2);

    const accepted = await flushPendingRemotePartitionWriteBack(
      "user-a",
      "host-1",
      (pending) => {
        deliveries.push(pending);
        return true;
      },
    );
    expect(accepted).toBe(true);
    expect(deliveries[1]).toEqual({
      partition,
      pendingForgetAt: null,
      pendingRemovalDeltas: [
        {
          domain: "app.test",
          cookies: [],
          removedKeys: [appKey],
          capturedAt: 1_500,
        },
        {
          domain: "example.com",
          cookies: [],
          removedKeys: [sidKey],
          capturedAt: 2_000,
        },
      ],
    });

    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const afterFlush = remotePartitionEntryFor("user-a", "host-1");
    if (afterFlush === null) throw new Error("expected persisted entry");
    expect(afterFlush.pendingRemovals).toEqual([]);
    expect(afterFlush.pendingForgetAt).toBeNull();
  });

  it("persists pendingForgetAt across restart, supersedes earlier removals, and clears via flush or clearPendingRemotePartitionWriteBack", async () => {
    const partition = remotePartitionFor("user-a", "host-2");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-2",
      partition,
    });
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-2",
      domain: "example.com",
      removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
      presentCookies: [],
      capturedAt: 1_000,
    });
    await recordPendingRemotePartitionForget("user-a", "host-2", 5_000);

    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const reloaded = remotePartitionEntryFor("user-a", "host-2");
    if (reloaded === null) throw new Error("expected persisted entry");
    expect(reloaded.pendingForgetAt).toBe(5_000);
    expect(reloaded.pendingRemovals).toEqual([]);

    const delivered: PendingRemotePartitionWriteBack[] = [];
    expect(
      await flushPendingRemotePartitionWriteBack("user-a", "host-2", (p) => {
        delivered.push(p);
        return false;
      }),
    ).toBe(false);
    expect(delivered[0]).toEqual({
      partition,
      pendingForgetAt: 5_000,
      pendingRemovalDeltas: [],
    });

    // Still persisted after failed send.
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(remotePartitionEntryFor("user-a", "host-2")?.pendingForgetAt).toBe(
      5_000,
    );

    // Live forget clears queued write-back state cleanly.
    await clearPendingRemotePartitionWriteBack("user-a", "host-2");
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const cleared = remotePartitionEntryFor("user-a", "host-2");
    if (cleared === null) throw new Error("expected persisted entry");
    expect(cleared.pendingForgetAt).toBeNull();
    expect(cleared.pendingRemovals).toEqual([]);
  });
});
