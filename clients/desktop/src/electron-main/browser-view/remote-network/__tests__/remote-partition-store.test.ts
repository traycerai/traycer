// @vitest-environment node
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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
  BrowserRemotePartitionCookiesDelta,
  BrowserRemovedCookieKey,
  BrowserStorageCookie,
} from "@traycer/protocol/host/browser/contracts";
import { browserCookieValueDigest } from "@traycer/protocol/host/browser/cookie-value-digest";
import {
  acknowledgeRemotePartitionForget,
  browserRemotePartitionsFilePath,
  flushPendingRemotePartitionWriteBack,
  followListedMachines,
  initRemotePartitionStore,
  MAX_PENDING_REMOTE_REMOVALS,
  PENDING_REMOVAL_DELTA_BATCH,
  pendingRemotePartitionRemovalSites,
  recordPendingRemotePartitionForget,
  recordPendingRemotePartitionRemovals,
  recordRemotePartition,
  recordUnansweredRemotePartitionRemoval,
  remotePartitionEntryFor,
  remotePartitionFor,
  remotePartitionsOfUser,
  remotePartitionWriterId,
  removeRemotePartitions,
  renewRemotePartitionWriterId,
  retireRemotePartitionRemoval,
  setRemotePartitionRemovalHook,
  setRemotePartitionsWipedHook,
  unansweredRemotePartitionRemovals,
  type PendingRemotePartitionWriteBack,
} from "../remote-partition-store";

/**
 * An index row as a desktop older than `browser.sessions@2.7` reads it: each
 * row on its own, strictly, so a row with a field it does not know is lost.
 */
const releasedIndexRowSchema = z.strictObject({
  userId: z.string().min(1),
  hostId: z.string().min(1),
  partition: z.string().startsWith("persist:"),
  pendingForgetAt: z.number().nullable().default(null),
  pendingRemovals: z
    .array(
      z.strictObject({
        domain: z.string().min(1),
        key: z.strictObject({
          domain: z.string(),
          name: z.string(),
          path: z.string(),
        }),
        capturedAt: z.number(),
      }),
    )
    .default([]),
});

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
    setRemotePartitionsWipedHook(() => undefined);
    await initBrowserSavedLogins(
      join(electronState.userDataDir, "logins.json"),
    );
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    setRemotePartitionRemovalHook(async () => undefined);
    setRemotePartitionsWipedHook(() => undefined);
    electronState.deferClearPartition = null;
    await removeRemotePartitions(() => true);
    await rm(electronState.userDataDir, { recursive: true, force: true });
  });

  it("uses an in-memory partition with no persist: prefix and writes no disk index when saved logins is off, and keeps the persisted partitions on disk until a removal names them", async () => {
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

  it("keeps every index row that still reads, sets a damaged index aside before anything overwrites it, and starts fresh on a missing one", async () => {
    const indexPath = browserRemotePartitionsFilePath();
    const pA = remotePartitionFor("user-a", "host-1");
    const damagedText = JSON.stringify({
      entries: [
        { userId: "user-a", hostId: "host-1", partition: pA },
        { userId: "user-a", hostId: "host-2", partition: "not-a-partition" },
      ],
    });
    await writeFile(indexPath, damagedText);
    await initRemotePartitionStore(indexPath);
    expect(remotePartitionsOfUser("user-a")).toEqual([pA]);
    const aside = (await readdir(electronState.userDataDir)).filter((name) =>
      name.startsWith("browser-remote-partitions.json.damaged-"),
    );
    expect(aside).toHaveLength(1);
    expect(
      await readFile(join(electronState.userDataDir, aside[0] ?? ""), "utf8"),
    ).toBe(damagedText);
    // The recovered row is on disk at once, so a restart before any other
    // write still finds it.
    const recovered = JSON.parse(await readFile(indexPath, "utf8")) as {
      readonly entries: ReadonlyArray<{ readonly partition: string }>;
    };
    expect(recovered.entries.map((entry) => entry.partition)).toEqual([pA]);

    // The next write keeps the recovered row beside the new one.
    const pB = remotePartitionFor("user-a", "host-3");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-3",
      partition: pB,
    });
    const rewritten = JSON.parse(await readFile(indexPath, "utf8")) as {
      readonly entries: ReadonlyArray<{ readonly partition: string }>;
    };
    expect(rewritten.entries.map((entry) => entry.partition)).toEqual([pA, pB]);

    // Unparseable: nothing recovered, and set aside too.
    await writeFile(indexPath, "{not json");
    await initRemotePartitionStore(indexPath);
    expect(remotePartitionsOfUser("user-a")).toEqual([]);
    expect(
      (await readdir(electronState.userDataDir)).filter((name) =>
        name.startsWith("browser-remote-partitions.json.damaged-"),
      ),
    ).toHaveLength(2);

    // Missing is simply empty: nothing to set aside.
    await rm(indexPath, { force: true });
    await initRemotePartitionStore(indexPath);
    expect(remotePartitionsOfUser("user-a")).toEqual([]);
    expect(
      (await readdir(electronState.userDataDir)).filter((name) =>
        name.startsWith("browser-remote-partitions.json.damaged-"),
      ),
    ).toHaveLength(2);
  });

  it("clears the partition directories a damaged index lost the rows of at the first removal that takes them all, across a restart, and never again", async () => {
    const indexPath = browserRemotePartitionsFilePath();
    const partitionsDir = join(electronState.userDataDir, "Partitions");
    const tracked = remotePartitionFor("user-a", "host-1");
    const lost = remotePartitionFor("user-lost", "host-lost");
    for (const name of [
      tracked.slice("persist:".length),
      lost.slice("persist:".length),
      "traycer-remote-mem-0123456789abcdef0123456789abcdef",
      "some-other-partition",
    ]) {
      await mkdir(join(partitionsDir, name), { recursive: true });
    }
    // The second row no longer parses, so `lost` is on disk with no row.
    await writeFile(
      indexPath,
      JSON.stringify({
        entries: [
          { userId: "user-a", hostId: "host-1", partition: tracked },
          { userId: "user-lost", hostId: "host-lost", partition: 7 },
        ],
      }),
    );
    await initRemotePartitionStore(indexPath);
    expect(remotePartitionsOfUser("user-a")).toEqual([tracked]);

    // A removal of one named partition leaves the lost one alone, and the
    // sweep stays owed, across a restart too.
    await removeRemotePartitions(
      (entry) => entry.partition === remotePartitionFor("user-a", "host-9"),
    );
    expect(electronState.storageClears).toEqual([]);
    await initRemotePartitionStore(indexPath);
    expect(remotePartitionsOfUser("user-a")).toEqual([tracked]);

    // An account change keeps the current account's rows; a directory no
    // row names has no known account, so it goes, and nothing unrelated.
    await removeRemotePartitions((entry) => entry.userId !== "user-a");
    expect(electronState.storageClears).toEqual([lost]);
    expect(remotePartitionsOfUser("user-a")).toEqual([tracked]);

    // Settled: the emptied directory is not cleared again, in this run or
    // the next, and the damaged index is still kept.
    electronState.storageClears.length = 0;
    await removeRemotePartitions((entry) => entry.userId !== "user-a");
    expect(electronState.storageClears).toEqual([]);
    await initRemotePartitionStore(indexPath);
    await removeRemotePartitions(() => true);
    expect(electronState.storageClears).toEqual([tracked]);
    expect(
      (await readdir(electronState.userDataDir)).filter((name) =>
        name.startsWith("browser-remote-partitions.json.damaged-"),
      ),
    ).toHaveLength(1);
  });

  it("never clears again the directory a removed partition leaves behind when no damaged index owes a sweep", async () => {
    const partitionsDir = join(electronState.userDataDir, "Partitions");
    const removedEarlier = remotePartitionFor("user-a", "host-1");
    await mkdir(join(partitionsDir, removedEarlier.slice("persist:".length)), {
      recursive: true,
    });
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: removedEarlier,
    });
    await removeRemotePartitions(() => true);
    expect(electronState.storageClears).toEqual([removedEarlier]);

    // Every later account check and reset finds its directory still there.
    electronState.storageClears.length = 0;
    await removeRemotePartitions((entry) => entry.userId !== "user-a");
    await removeRemotePartitions(() => true);
    expect(electronState.storageClears).toEqual([]);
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

  it("runs the wiped hook once every chosen partition was attempted, after the clears and whatever one of them did", async () => {
    const pA = remotePartitionFor("user-a", "host-1");
    const pB = remotePartitionFor("user-a", "host-2");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: pA,
    });
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-2",
      partition: pB,
    });
    setRemotePartitionRemovalHook(async (partition) => {
      if (partition === pB) throw new Error("guests did not close");
    });
    const clearsWhenWiped: string[][] = [];
    setRemotePartitionsWipedHook(() => {
      clearsWhenWiped.push([...electronState.storageClears]);
    });

    await expect(removeRemotePartitions(() => true)).rejects.toThrow(
      "guests did not close",
    );

    // Once, with A's data already cleared: a tab its home places again is
    // born after the wipe, never into the jar being wiped. B's failure does
    // not keep the hook from running.
    expect(clearsWhenWiped).toEqual([[pA]]);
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
    await vi.waitFor(() => expect(electronState.releaseClear).not.toBeNull());
    expect(settled).toBe(false);

    const release = electronState.releaseClear;
    if (release === null) throw new Error("expected deferred clear");
    release();
    await clearing;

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
    await vi.waitFor(() => expect(electronState.releaseClear).not.toBeNull());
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

  it("names a home's sites with a removal waiting to go home from the moment it is handed to the queue until a connection sends it", async () => {
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: remotePartitionFor("user-a", "host-1"),
    });
    const waiting = (): readonly string[] =>
      pendingRemotePartitionRemovalSites("user-a", "host-1");

    const queued = recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-1",
      domain: "example.com",
      removedKeys: [
        { domain: "example.com", name: "sid", path: "/", valueDigest: null },
      ],
      presentCookies: [],
      capturedAt: 2_000,
    });
    // Its write waits behind the queue's others, and the site is held already.
    expect(waiting()).toEqual(["example.com"]);
    expect(pendingRemotePartitionRemovalSites("user-a", "host-2")).toEqual([]);
    await queued;
    expect(waiting()).toEqual(["example.com"]);

    await flushPendingRemotePartitionWriteBack("user-a", "host-1", () => true);
    expect(waiting()).toEqual([]);
  });

  it("persists pending removals across store reload, prunes reappeared keys, and clears only after send succeeds", async () => {
    const partition = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition,
    });

    // A row holds the key alone; the digest a removal carries survives the
    // reload beside it, and a key with none (as an older desktop queued it)
    // stays with none.
    const sidRow = { domain: "example.com", name: "sid", path: "/" };
    const sidKey: BrowserRemovedCookieKey = {
      ...sidRow,
      valueDigest: browserCookieValueDigest("sid-ended"),
    };
    const refreshKey: BrowserRemovedCookieKey = {
      domain: "example.com",
      name: "csrf",
      path: "/",
      valueDigest: browserCookieValueDigest("csrf-ended"),
    };
    const appRow = { domain: "app.test", name: "session", path: "/app" };
    const appKey: BrowserRemovedCookieKey = { ...appRow, valueDigest: null };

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
      { domain: "app.test", key: appRow, capturedAt: 1_500 },
      { domain: "example.com", key: sidRow, capturedAt: 2_000 },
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
          removalId: null,
        },
        {
          domain: "example.com",
          cookies: [],
          removedKeys: [sidKey],
          capturedAt: 2_000,
          removalId: null,
        },
      ],
    });

    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const afterFlush = remotePartitionEntryFor("user-a", "host-1");
    if (afterFlush === null) throw new Error("expected persisted entry");
    expect(afterFlush.pendingRemovals).toEqual([]);
    expect(afterFlush.pendingForgetAt).toBeNull();
  });

  it("keeps a pending removal of each copy of a key, two at one time included, so a home holding either still gets its removal, and lets one naming no value replace them", async () => {
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: remotePartitionFor("user-a", "host-1"),
    });
    const sid = { domain: "example.com", name: "sid", path: "/" };
    const endsCopy = (value: string | null): BrowserRemovedCookieKey => ({
      ...sid,
      valueDigest: value === null ? null : browserCookieValueDigest(value),
    });
    const record = (
      removedKey: BrowserRemovedCookieKey,
      capturedAt: number,
    ): Promise<void> =>
      recordPendingRemotePartitionRemovals({
        userId: "user-a",
        hostId: "host-1",
        domain: "example.com",
        removedKeys: [removedKey],
        presentCookies: [],
        capturedAt,
      });
    const pendingRemovedKeys = async (): Promise<unknown> => {
      const delivered: PendingRemotePartitionWriteBack[] = [];
      await flushPendingRemotePartitionWriteBack("user-a", "host-1", (p) => {
        delivered.push(p);
        return false;
      });
      return delivered[0]?.pendingRemovalDeltas.map((delta) => [
        delta.capturedAt,
        delta.removedKeys,
      ]);
    };

    await record(endsCopy("session-a"), 1_000);
    await record(endsCopy("session-b"), 2_000);
    await record(endsCopy("session-b"), 2_500);
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(await pendingRemovedKeys()).toEqual([
      [1_000, [endsCopy("session-a")]],
      [2_500, [endsCopy("session-b")]],
    ]);

    // Two copies ended at one time stay two values on the one row, across a
    // restart, and a later removal of one takes only that one.
    await record(endsCopy("session-c"), 2_500);
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(await pendingRemovedKeys()).toEqual([
      [1_000, [endsCopy("session-a")]],
      [2_500, [endsCopy("session-c"), endsCopy("session-b")]],
    ]);
    await record(endsCopy("session-b"), 2_800);
    expect(await pendingRemovedKeys()).toEqual([
      [1_000, [endsCopy("session-a")]],
      [2_500, [endsCopy("session-c")]],
      [2_800, [endsCopy("session-b")]],
    ]);

    await record(endsCopy(null), 3_000);
    expect(await pendingRemovedKeys()).toEqual([[3_000, [endsCopy(null)]]]);
  });

  it("writes every row so a desktop older than 2.7 still reads it, and keeps the value each removal names beside the rows, unnamed once that file is gone", async () => {
    const indexPath = browserRemotePartitionsFilePath();
    const pA = remotePartitionFor("user-a", "host-1");
    const pB = remotePartitionFor("user-a", "host-2");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: pA,
    });
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-2",
      partition: pB,
    });
    const named: BrowserRemovedCookieKey = {
      domain: "example.com",
      name: "sid",
      path: "/",
      valueDigest: browserCookieValueDigest("sid-ended"),
    };
    const unnamed: BrowserRemovedCookieKey = {
      domain: "example.com",
      name: "prefs",
      path: "/",
      valueDigest: null,
    };
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-1",
      domain: "example.com",
      removedKeys: [named, unnamed],
      presentCookies: [],
      capturedAt: 2_000,
    });

    const disk = JSON.parse(await readFile(indexPath, "utf8")) as {
      readonly entries: readonly unknown[];
    };
    const readByOlderDesktop = disk.entries.flatMap((row) => {
      const parsed = releasedIndexRowSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    });
    expect(
      readByOlderDesktop.map((row) => [row.partition, row.pendingRemovals]),
    ).toEqual([
      [
        pA,
        [
          {
            domain: "example.com",
            key: { domain: "example.com", name: "sid", path: "/" },
            capturedAt: 2_000,
          },
          {
            domain: "example.com",
            key: { domain: "example.com", name: "prefs", path: "/" },
            capturedAt: 2_000,
          },
        ],
      ],
      [pB, []],
    ]);

    const removedKeysSent = async (): Promise<unknown> => {
      const delivered: PendingRemotePartitionWriteBack[] = [];
      await flushPendingRemotePartitionWriteBack("user-a", "host-1", (p) => {
        delivered.push(p);
        return false;
      });
      return delivered[0]?.pendingRemovalDeltas.map(
        (delta) => delta.removedKeys,
      );
    };
    await initRemotePartitionStore(indexPath);
    expect(await removedKeysSent()).toEqual([[named, unnamed]]);

    await rm(
      join(
        electronState.userDataDir,
        "browser-remote-partition-removal-digests.json",
      ),
    );
    await initRemotePartitionStore(indexPath);
    expect(await removedKeysSent()).toEqual([
      [{ ...named, valueDigest: null }, unnamed],
    ]);
  });

  it("names this desktop with one id across restarts, and with a new one, kept from then on, once local app state is cleared", async () => {
    const first = remotePartitionWriterId();

    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(remotePartitionWriterId()).toBe(first);

    await renewRemotePartitionWriterId();
    const renewed = remotePartitionWriterId();
    expect(renewed).not.toBe(first);
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(remotePartitionWriterId()).toBe(renewed);
  });

  it("persists pendingForgetAt across restart, supersedes earlier removals, keeps it through a sent flush, and retires it only on the home's answer", async () => {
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
      removedKeys: [
        { domain: "example.com", name: "sid", path: "/", valueDigest: null },
      ],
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

    // A removal recorded after the forget rides the same replay: sent after
    // it, and cleared once written.
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-2",
      domain: "later.test",
      removedKeys: [
        { domain: "later.test", name: "sid", path: "/", valueDigest: null },
      ],
      presentCookies: [],
      capturedAt: 6_000,
    });
    expect(
      await flushPendingRemotePartitionWriteBack("user-a", "host-2", (p) => {
        delivered.push(p);
        return true;
      }),
    ).toBe(true);
    expect(delivered[1]).toMatchObject({
      pendingForgetAt: 5_000,
      pendingRemovalDeltas: [{ domain: "later.test", capturedAt: 6_000 }],
    });
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const afterSend = remotePartitionEntryFor("user-a", "host-2");
    if (afterSend === null) throw new Error("expected persisted entry");
    expect(afterSend.pendingRemovals).toEqual([]);
    // Written is not delivered: the forget is sent again at the next attach.
    expect(afterSend.pendingForgetAt).toBe(5_000);
    await flushPendingRemotePartitionWriteBack("user-a", "host-2", (p) => {
      delivered.push(p);
      return true;
    });
    expect(delivered[2]).toEqual({
      partition,
      pendingForgetAt: 5_000,
      pendingRemovalDeltas: [],
    });

    // An answer for an older forget does not retire a newer one.
    await acknowledgeRemotePartitionForget("user-a", "host-2", 4_999);
    expect(remotePartitionEntryFor("user-a", "host-2")?.pendingForgetAt).toBe(
      5_000,
    );
    await acknowledgeRemotePartitionForget("user-a", "host-2", 5_000);
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(
      remotePartitionEntryFor("user-a", "host-2")?.pendingForgetAt,
    ).toBeNull();
    expect(
      await flushPendingRemotePartitionWriteBack("user-a", "host-2", (p) => {
        delivered.push(p);
        return true;
      }),
    ).toBe(true);
    expect(delivered).toHaveLength(3);
  });

  it("keeps up to MAX_PENDING_REMOTE_REMOVALS distinct removals and replays them in frames of at most PENDING_REMOVAL_DELTA_BATCH keys", async () => {
    expect(MAX_PENDING_REMOTE_REMOVALS).toBe(16_384);
    expect(PENDING_REMOVAL_DELTA_BATCH).toBe(500);
    const partition = remotePartitionFor("user-a", "host-cap");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-cap",
      partition,
    });
    const keyAt = (index: number): BrowserRemovedCookieKey => ({
      domain: "many.test",
      name: `c${index}`,
      path: "/",
      valueDigest: null,
    });
    // One more than the old 2,048 bound, all in one window, plus an older one
    // of another site that must survive too.
    const total = 2_049;
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-cap",
      domain: "first.test",
      removedKeys: [
        { domain: "first.test", name: "oldest", path: "/", valueDigest: null },
      ],
      presentCookies: [],
      capturedAt: 1_000,
    });
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-cap",
      domain: "many.test",
      removedKeys: Array.from({ length: total }, (_, index) => keyAt(index)),
      presentCookies: [],
      capturedAt: 2_000,
    });
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(
      remotePartitionEntryFor("user-a", "host-cap")?.pendingRemovals,
    ).toHaveLength(total + 1);

    const delivered: PendingRemotePartitionWriteBack[] = [];
    await flushPendingRemotePartitionWriteBack("user-a", "host-cap", (p) => {
      delivered.push(p);
      return true;
    });
    const deltas = delivered[0]?.pendingRemovalDeltas ?? [];
    expect(deltas.map((delta) => delta.removedKeys.length)).toEqual([
      1, 500, 500, 500, 500, 49,
    ]);
    expect(deltas[0]?.domain).toBe("first.test");
    expect(
      deltas
        .slice(1)
        .flatMap((delta) => delta.removedKeys.map((key) => key.name)),
    ).toEqual(Array.from({ length: total }, (_, index) => `c${index}`));
    for (const delta of deltas.slice(1)) {
      expect(delta).toMatchObject({
        domain: "many.test",
        cookies: [],
        capturedAt: 2_000,
      });
    }

    // Past the bound the oldest go first.
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-cap",
      domain: "many.test",
      removedKeys: Array.from(
        { length: MAX_PENDING_REMOTE_REMOVALS + 1 },
        (_, index) => keyAt(index),
      ),
      presentCookies: [],
      capturedAt: 3_000,
    });
    await recordPendingRemotePartitionRemovals({
      userId: "user-a",
      hostId: "host-cap",
      domain: "first.test",
      removedKeys: [
        { domain: "first.test", name: "oldest", path: "/", valueDigest: null },
      ],
      presentCookies: [],
      capturedAt: 500,
    });
    const capped = remotePartitionEntryFor("user-a", "host-cap");
    expect(capped?.pendingRemovals).toHaveLength(MAX_PENDING_REMOTE_REMOVALS);
    expect(
      capped?.pendingRemovals.some((item) => item.domain === "first.test"),
    ).toBe(false);
  });

  describe("removals sent to a home and not yet answered", () => {
    const GONE_KEY: BrowserRemovedCookieKey = {
      domain: "gone.test",
      name: "sid",
      path: "/",
      valueDigest: "digest-of-the-removed-value",
    };
    const SIGNED_IN: BrowserStorageCookie = {
      name: "other_sid",
      value: "other-sid-secret-value",
      domain: "gone.test",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      partitionKey: null,
    };

    function removalOf(
      domain: string,
      capturedAt: number,
    ): BrowserRemotePartitionCookiesDelta {
      return {
        domain,
        cookies: [SIGNED_IN],
        removedKeys: [{ ...GONE_KEY, domain }],
        capturedAt,
        removalId: null,
      };
    }

    function namedRemoval(
      removalId: string,
      domain: string,
      removedKeys: readonly BrowserRemovedCookieKey[],
      capturedAt: number,
    ): BrowserRemotePartitionCookiesDelta {
      return {
        domain,
        cookies: [],
        removedKeys: [...removedKeys],
        capturedAt,
        removalId,
      };
    }

    it("keeps each one across a restart, however old and with no cookie value, until it is retired", async () => {
      const now = Date.now();
      const aYearAgo = now - 365 * 24 * 60 * 60 * 1_000;
      const OLD_KEY = { ...GONE_KEY, domain: "old.test" };
      await recordUnansweredRemotePartitionRemoval({
        userId: "user-a",
        hostId: "host-1",
        removalId: "removal-old",
        delta: removalOf("old.test", aYearAgo),
      });
      await recordUnansweredRemotePartitionRemoval({
        userId: "user-a",
        hostId: "host-1",
        removalId: "removal-1",
        delta: removalOf("gone.test", now),
      });
      await recordUnansweredRemotePartitionRemoval({
        userId: "user-a",
        hostId: "host-2",
        removalId: "removal-2",
        delta: removalOf("gone.test", now),
      });
      await initRemotePartitionStore(browserRemotePartitionsFilePath());

      expect(unansweredRemotePartitionRemovals("user-a", "host-1")).toEqual([
        namedRemoval("removal-old", "old.test", [OLD_KEY], aYearAgo),
        namedRemoval("removal-1", "gone.test", [GONE_KEY], now),
      ]);
      expect(
        await readFile(
          join(
            electronState.userDataDir,
            "browser-remote-partition-unanswered-removals.json",
          ),
          "utf8",
        ),
      ).not.toContain(SIGNED_IN.value);

      await retireRemotePartitionRemoval("user-a", "host-1", "removal-1");
      await initRemotePartitionStore(browserRemotePartitionsFilePath());
      expect(unansweredRemotePartitionRemovals("user-a", "host-1")).toEqual([
        namedRemoval("removal-old", "old.test", [OLD_KEY], aYearAgo),
      ]);
      expect(
        unansweredRemotePartitionRemovals("user-a", "host-2").map(
          (delta) => delta.removalId,
        ),
      ).toEqual(["removal-2"]);
    });

    it("gives each key to the newest removal of it, and retires an older one left naming none", async () => {
      const LSID_KEY = { ...GONE_KEY, name: "lsid" };
      const record = (
        hostId: string,
        removalId: string,
        removedKeys: readonly BrowserRemovedCookieKey[],
        capturedAt: number,
      ): Promise<void> =>
        recordUnansweredRemotePartitionRemoval({
          userId: "user-a",
          hostId,
          removalId,
          delta: namedRemoval(removalId, "gone.test", removedKeys, capturedAt),
        });

      await record("host-1", "removal-1", [GONE_KEY], 1_000);
      await record("host-2", "removal-elsewhere", [GONE_KEY], 1_500);
      await record("host-1", "removal-2", [GONE_KEY, LSID_KEY], 2_000);
      await record("host-1", "removal-3", [LSID_KEY], 3_000);
      await initRemotePartitionStore(browserRemotePartitionsFilePath());

      expect(unansweredRemotePartitionRemovals("user-a", "host-1")).toEqual([
        namedRemoval("removal-2", "gone.test", [GONE_KEY], 2_000),
        namedRemoval("removal-3", "gone.test", [LSID_KEY], 3_000),
      ]);
      expect(unansweredRemotePartitionRemovals("user-a", "host-2")).toEqual([
        namedRemoval("removal-elsewhere", "gone.test", [GONE_KEY], 1_500),
      ]);
    });

    it("keeps an older removal of another copy of a key, and retires it for a newer one of the same copy or of any", async () => {
      const ofCopy = (value: string | null): BrowserRemovedCookieKey => ({
        ...GONE_KEY,
        valueDigest: value === null ? null : browserCookieValueDigest(value),
      });
      const record = (
        removalId: string,
        removedKey: BrowserRemovedCookieKey,
        capturedAt: number,
      ): Promise<void> =>
        recordUnansweredRemotePartitionRemoval({
          userId: "user-a",
          hostId: "host-1",
          removalId,
          delta: namedRemoval(removalId, "gone.test", [removedKey], capturedAt),
        });

      await record("removal-a", ofCopy("session-a"), 1_000);
      await record("removal-b", ofCopy("session-b"), 2_000);
      await record("removal-b-again", ofCopy("session-b"), 2_500);
      await initRemotePartitionStore(browserRemotePartitionsFilePath());
      expect(unansweredRemotePartitionRemovals("user-a", "host-1")).toEqual([
        namedRemoval("removal-a", "gone.test", [ofCopy("session-a")], 1_000),
        namedRemoval(
          "removal-b-again",
          "gone.test",
          [ofCopy("session-b")],
          2_500,
        ),
      ]);

      await record("removal-any", ofCopy(null), 3_000);
      expect(unansweredRemotePartitionRemovals("user-a", "host-1")).toEqual([
        namedRemoval("removal-any", "gone.test", [ofCopy(null)], 3_000),
      ]);
    });

    it("drops a home's with its partition, and keeps another home's", async () => {
      for (const hostId of ["host-1", "host-2"]) {
        await recordRemotePartition({
          userId: "user-a",
          hostId,
          partition: remotePartitionFor("user-a", hostId),
        });
        await recordUnansweredRemotePartitionRemoval({
          userId: "user-a",
          hostId,
          removalId: `removal-${hostId}`,
          delta: removalOf("gone.test", Date.now()),
        });
      }

      await removeRemotePartitions((entry) => entry.hostId === "host-1");
      await initRemotePartitionStore(browserRemotePartitionsFilePath());

      expect(unansweredRemotePartitionRemovals("user-a", "host-1")).toEqual([]);
      expect(
        unansweredRemotePartitionRemovals("user-a", "host-2").map(
          (delta) => delta.removalId,
        ),
      ).toEqual(["removal-host-2"]);
    });
  });

  describe("followListedMachines", () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    const START = 1_700_000_000_000;
    const NONE_LISTED: ReadonlySet<string> = new Set();

    async function recordMachine(
      userId: string,
      hostId: string,
    ): Promise<string> {
      const partition = remotePartitionFor(userId, hostId);
      await recordRemotePartition({ userId, hostId, partition });
      return partition;
    }

    it("never starts or advances removal from partial omissions and resets on a raw positive", async () => {
      const partition = await recordMachine("user-a", "host-1");
      const read = (day: number, complete: boolean, ids: ReadonlySet<string>) =>
        followListedMachines(
          "user-a",
          ids,
          START + day * THIRTY_DAYS_MS,
          () => complete,
        );
      await read(0, false, NONE_LISTED);
      await read(1, false, NONE_LISTED);
      await read(2, true, NONE_LISTED);
      await read(3, false, NONE_LISTED);
      await read(4, false, new Set(["host-1"]));
      await read(5, true, NONE_LISTED);
      expect(electronState.storageClears).toEqual([]);
      expect(remotePartitionsOfUser("user-a")).toEqual([partition]);
      await read(6, true, NONE_LISTED);
      expect(electronState.storageClears).toEqual([partition]);
    });

    const completeRead = (
      userId: string,
      ids: ReadonlySet<string>,
      now: number,
    ) => followListedMachines(userId, ids, now, () => true);

    it("removes a profile 30 days after its machine was first missing, and not a moment earlier", async () => {
      const partition = await recordMachine("user-a", "host-1");

      await completeRead("user-a", NONE_LISTED, START);
      await completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS - 1);
      expect(electronState.storageClears).toEqual([]);
      expect(remotePartitionsOfUser("user-a")).toEqual([partition]);

      await completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS);
      expect(electronState.storageClears).toEqual([partition]);
      expect(remotePartitionsOfUser("user-a")).toEqual([]);
    });

    it("starts over for a machine that is listed again", async () => {
      const partition = await recordMachine("user-a", "host-1");
      const listed: ReadonlySet<string> = new Set(["host-1"]);
      const DAY_MS = 24 * 60 * 60 * 1_000;

      await completeRead("user-a", NONE_LISTED, START);
      await completeRead("user-a", listed, START + 10 * DAY_MS);
      await completeRead("user-a", NONE_LISTED, START + 11 * DAY_MS);
      await completeRead(
        "user-a",
        NONE_LISTED,
        START + 11 * DAY_MS + THIRTY_DAYS_MS - 1,
      );
      expect(remotePartitionsOfUser("user-a")).toEqual([partition]);

      await completeRead(
        "user-a",
        NONE_LISTED,
        START + 11 * DAY_MS + THIRTY_DAYS_MS,
      );
      expect(remotePartitionsOfUser("user-a")).toEqual([]);
    });

    it("leaves another account's profiles untouched, however long they are missing from this account's list", async () => {
      const own = await recordMachine("user-a", "host-1");
      const other = await recordMachine("user-b", "host-1");

      await completeRead("user-a", NONE_LISTED, START);
      await completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS);

      expect(electronState.storageClears).toEqual([own]);
      expect(remotePartitionsOfUser("user-b")).toEqual([other]);
    });

    it("keeps the date across a restart", async () => {
      const partition = await recordMachine("user-a", "host-1");
      await completeRead("user-a", NONE_LISTED, START);

      await initRemotePartitionStore(browserRemotePartitionsFilePath());
      await completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS - 1);
      expect(remotePartitionsOfUser("user-a")).toEqual([partition]);
      await completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS);

      expect(remotePartitionsOfUser("user-a")).toEqual([]);
    });

    it("keeps the original deadline when coverage ends before the clear", async () => {
      const partition = await recordMachine("user-a", "host-1");
      await completeRead("user-a", NONE_LISTED, START);
      let current = true;
      setRemotePartitionRemovalHook(async () => {
        current = false;
      });
      await followListedMachines(
        "user-a",
        NONE_LISTED,
        START + THIRTY_DAYS_MS,
        () => current,
      );
      expect(electronState.storageClears).toEqual([]);
      setRemotePartitionRemovalHook(async () => undefined);
      await completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS + 1);
      expect(electronState.storageClears).toEqual([partition]);
    });

    it("tries a removal that failed again on the next read", async () => {
      const partition = await recordMachine("user-a", "host-1");
      await completeRead("user-a", NONE_LISTED, START);
      setRemotePartitionRemovalHook(async () => {
        throw new Error("clear failed");
      });

      await expect(
        completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS),
      ).rejects.toThrow("clear failed");
      expect(remotePartitionsOfUser("user-a")).toEqual([partition]);

      setRemotePartitionRemovalHook(async () => undefined);
      await completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS + 1);

      expect(remotePartitionsOfUser("user-a")).toEqual([]);
    });

    it.each<[string, () => Promise<void>, () => boolean]>([
      [
        "a forget",
        () => recordPendingRemotePartitionForget("user-a", "host-1", 5_000),
        () =>
          remotePartitionEntryFor("user-a", "host-1")?.pendingForgetAt ===
          5_000,
      ],
      [
        "a removal waiting to be sent",
        () =>
          recordPendingRemotePartitionRemovals({
            userId: "user-a",
            hostId: "host-1",
            domain: "example.com",
            removedKeys: [
              {
                domain: "example.com",
                name: "sid",
                path: "/",
                valueDigest: null,
              },
            ],
            presentCookies: [],
            capturedAt: 1_000,
          }),
        () =>
          remotePartitionEntryFor("user-a", "host-1")?.pendingRemovals
            .length === 1,
      ],
      [
        "an unanswered removal",
        () =>
          recordUnansweredRemotePartitionRemoval({
            userId: "user-a",
            hostId: "host-1",
            removalId: "removal-1",
            delta: {
              domain: "example.com",
              cookies: [],
              removedKeys: [
                {
                  domain: "example.com",
                  name: "sid",
                  path: "/",
                  valueDigest: null,
                },
              ],
              capturedAt: 1_000,
              removalId: "removal-1",
            },
          }),
        () =>
          unansweredRemotePartitionRemovals("user-a", "host-1").length === 1,
      ],
    ])(
      "wipes the data of a profile whose home is still owed %s, and keeps its row and that list",
      async (_label, owe, stillOwed) => {
        const partition = await recordMachine("user-a", "host-1");
        await owe();

        await completeRead("user-a", NONE_LISTED, START);
        await completeRead("user-a", NONE_LISTED, START + THIRTY_DAYS_MS);

        expect(electronState.storageClears).toEqual([partition]);
        expect(remotePartitionEntryFor("user-a", "host-1")).not.toBeNull();
        expect(stillOwed()).toBe(true);
      },
    );

    it("writes the wait beside the index, which a desktop that reads rows strictly still reads whole", async () => {
      const partition = await recordMachine("user-a", "host-1");
      await recordMachine("user-a", "host-2");

      await completeRead("user-a", new Set(["host-2"]), START);

      const index = JSON.parse(
        await readFile(browserRemotePartitionsFilePath(), "utf8"),
      ) as { readonly entries: readonly unknown[] };
      expect(
        index.entries.map(
          (row) => releasedIndexRowSchema.safeParse(row).success,
        ),
      ).toEqual([true, true]);
      const waiting = JSON.parse(
        await readFile(
          join(
            electronState.userDataDir,
            "browser-remote-partition-missing-machines.json",
          ),
          "utf8",
        ),
      ) as { readonly missingSince: Record<string, number> };
      expect(waiting.missingSince).toEqual({ [partition]: START });
    });
  });
});
