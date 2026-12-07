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
import {
  browserRemotePartitionsFilePath,
  initRemotePartitionStore,
  recordRemotePartition,
  remotePartitionFor,
  remotePartitionsOfUser,
  removeRemotePartitions,
  setRemotePartitionRemovalHook,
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
});
