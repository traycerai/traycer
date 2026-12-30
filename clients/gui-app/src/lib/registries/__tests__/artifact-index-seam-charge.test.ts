/**
 * A task's artifact index store, charged to its task's book in the
 * epic-replicas plane. Driven through `openArtifactIndexSession` with the
 * account of a real `createProcessBackedAccountingPort`, against the fake
 * serving computer and the process's real memory runtime.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  entryOf,
  levelKey,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
} from "@/stores/epics/artifact-index/artifact-index-store";
import {
  estimatedHeapBytes,
  estimatedObjectShellBytes,
} from "@/stores/replica-memory/retained-value-size";
import { createIndexMemorySizer } from "@/stores/epics/artifact-index/artifact-index-memory";
import { openArtifactIndexSession } from "@/lib/registries/artifact-index-seam";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  createProcessBackedAccountingPort,
  type ProcessBackedAccountingPort,
} from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { EPIC_REPLICAS_SOFT_LIMIT_BYTES } from "@/stores/replica-memory/budget-limits";
import { collectReplicaMemoryTelemetry } from "@/stores/replica-memory/memory-telemetry";
import {
  ensureProcessMemoryRuntime,
  resetProcessMemoryRuntimeForTests,
} from "@/stores/replica-memory/process-memory-accountant";

const ROWS = 20;
const SHOWN = { start: 0, end: 5 };
const CACHED_LEVEL = levelKey(
  { kind: "root" },
  { field: "name", direction: "desc" },
);

function runtime() {
  return ensureProcessMemoryRuntime(createRendererRuntimeEnvironment());
}

function plane() {
  const usage = runtime()
    .accountant.snapshot()
    .planes.find(({ planeId }) => planeId === BUDGET_PLANE_IDS.epicReplicas);
  if (usage === undefined) throw new Error("The epic-replicas plane is gone.");
  return usage;
}

/** Resolves once the plane's settled bytes satisfy `done`: the accountant's own settlement is the signal. */
function untilPlane(done: () => boolean): Promise<void> {
  if (done()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = runtime().accountant.subscribeSettlements(() => {
      if (!done()) return;
      stop();
      resolve();
    });
  });
}

/** Resolves once the plane holds what every open task's store holds. */
function untilCharged(): Promise<void> {
  return untilPlane(() => {
    const held = openTasks.reduce(
      (bytes, { session }) => bytes + session.memory().heapBytes,
      0,
    );
    return held > 0 && plane().settledBytes === held;
  });
}

interface OpenTask {
  readonly port: ProcessBackedAccountingPort;
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
}

const openTasks: OpenTask[] = [];

function openTask(epicId: string, rows: number): OpenTask {
  return openTaskWith(epicId, rootEntries(rows));
}

function openTaskWith(
  epicId: string,
  entries: readonly FakeIndexEntry[],
): OpenTask {
  const port = createProcessBackedAccountingPort({
    hostId: "host-1",
    epicId,
    environment: createRendererRuntimeEnvironment(),
  });
  port.registerBooks({
    materializedRoomIds: () => [],
    demoteColdestUnpinned: () => ({
      reclaimedBytes: 0,
      deferredBytes: 0,
      protectedBytesByKind: [],
    }),
    measureRootBytes: () => 0,
    measureReplicaDataBytes: () => ({ rawBytes: 0, estimatedHeapBytes: 0 }),
    projectionCounts: () => ({
      artifacts: 0,
      chats: 0,
      deletedArtifacts: 0,
      treeNodes: 0,
    }),
  });
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  const session = openArtifactIndexSession(
    epicId,
    lane,
    port.artifactIndex,
    null,
  );
  const task = { port, lane, session };
  openTasks.push(task);
  return task;
}

/** Shows the root's first rows and reads, then lets go of, a second level: its rows are cache. */
async function showAndCache(task: OpenTask): Promise<void> {
  task.session.holdLevel(ROOT_LEVEL).setWindow(SHOWN);
  const cached = task.session.holdLevel(CACHED_LEVEL);
  cached.setWindow({ start: 0, end: ROWS });
  await untilCharged();
  cached.release();
}

/** Another task's root fills the plane until `overBytes` of it is over the limit. */
function pushOver(overBytes: number): void {
  const filler = createProcessBackedAccountingPort({
    hostId: "host-1",
    epicId: "epic-filler",
    environment: createRendererRuntimeEnvironment(),
  });
  filler.settleRootBytes(
    EPIC_REPLICAS_SOFT_LIMIT_BYTES - plane().settledBytes + overBytes,
  );
}

beforeEach(() => {
  resetProcessMemoryRuntimeForTests();
});

afterEach(() => {
  for (const { session } of openTasks.splice(0)) session.dispose();
  resetProcessMemoryRuntimeForTests();
});

describe("charging an artifact index store to its task's book", () => {
  it("holds what the store holds under one holder, and the figure grows with its rows", async () => {
    const task = openTask("epic-charge", ROWS);
    expect(plane().holderCount).toBe(1);

    task.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 5 });
    await untilCharged();
    const fewRows = plane().settledBytes;
    expect(runtime().epicReplicas.estimatedArtifactIndexHeapBytes()).toBe(
      fewRows,
    );
    expect(
      collectReplicaMemoryTelemetry(runtime()).estimatedArtifactIndexHeapBytes,
    ).toBe(fewRows);

    task.session.holdLevel(CACHED_LEVEL).setWindow({ start: 0, end: ROWS });
    await untilPlane(() => plane().settledBytes > fewRows);
    await untilCharged();

    expect(plane().holderCount).toBe(1);
    expect(plane().settledBytes).toBe(task.session.memory().heapBytes);
  });

  it("leaves no holder once the runtime's books are unregistered", async () => {
    const task = openTask("epic-unregistered", ROWS);
    task.session.holdLevel(ROOT_LEVEL).setWindow(SHOWN);
    await untilCharged();
    expect(plane().holderCount).toBe(1);

    task.port.unregisterBooks();

    expect(plane().holderCount).toBe(0);
    expect(plane().settledBytes).toBe(0);
    expect(runtime().epicReplicas.estimatedArtifactIndexHeapBytes()).toBe(0);
  });

  it("charges nothing for a store change after the runtime retired", async () => {
    const task = openTask("epic-retired", ROWS);
    task.session.holdLevel(ROOT_LEVEL).setWindow(SHOWN);
    await untilCharged();
    task.port.unregisterBooks();

    task.session.holdLevel(CACHED_LEVEL).setWindow({ start: 0, end: ROWS });
    // Queued after the seam's own batched settle, which runs first.
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(task.session.memory().heapBytes).toBeGreaterThan(0);
    expect(plane().holderCount).toBe(0);
    expect(plane().settledBytes).toBe(0);
  });

  it("releases the holder when the session is disposed, and charges nothing after", async () => {
    const task = openTask("epic-disposed", ROWS);
    task.session.holdLevel(ROOT_LEVEL).setWindow(SHOWN);
    await untilCharged();

    task.session.dispose();
    task.lane.upsert(rootEntries(ROWS + 5));
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(plane().holderCount).toBe(0);
    expect(plane().settledBytes).toBe(0);
    expect(runtime().epicReplicas.estimatedArtifactIndexHeapBytes()).toBe(0);
  });
});

describe("a plane over its limit", () => {
  it("sheds the index cache first and keeps what a reader shows and pins", async () => {
    const task = openTask("epic-over", ROWS);
    await showAndCache(task);
    const pinned = task.session.acquirePin("a00003", "row");
    await untilCharged();
    const before = task.session.memory();
    expect(before.cacheBytes).toBeGreaterThan(0);

    pushOver(1);

    const after = task.session.memory();
    expect(after.cacheBytes).toBe(0);
    expect(after.pinBytes).toBe(before.pinBytes);
    expect(after.heapBytes).toBeLessThan(before.heapBytes);
    expect(task.session.store.getState().pins["a00003"]).toBeDefined();
    pinned();
  });

  it("gives back to the plane what it shed before it asks again", async () => {
    const task = openTask("epic-settled", ROWS);
    await showAndCache(task);
    await untilCharged();
    const before = task.session.memory();

    pushOver(1);

    // The shed was settled as it happened: the plane holds the store's figure
    // now, and the one shed was enough to bring it back under its limit.
    expect(plane().settledBytes).toBe(
      EPIC_REPLICAS_SOFT_LIMIT_BYTES +
        1 -
        (before.heapBytes - task.session.memory().heapBytes),
    );
    expect(
      runtime().accountant.pressure(BUDGET_PLANE_IDS.epicReplicas),
    ).not.toBe("over");
  });

  it("asks the task with the larger store to shed first", async () => {
    const small = openTask("epic-small", 5);
    const large = openTask("epic-large", ROWS);
    await showAndCache(small);
    await showAndCache(large);
    await untilCharged();
    const smallBefore = small.session.memory();
    expect(large.session.memory().heapBytes).toBeGreaterThan(
      smallBefore.heapBytes,
    );

    pushOver(1);

    expect(large.session.memory().cacheBytes).toBe(0);
    expect(small.session.memory()).toEqual(smallBefore);
  });
});

describe("the plane's eviction of an index store's cache", () => {
  it("settles a shed as it happens, and asks the store once", () => {
    const port = createProcessBackedAccountingPort({
      hostId: "host-1",
      epicId: "epic-recording",
      environment: createRendererRuntimeEnvironment(),
    });
    const asked: number[] = [];
    let heapBytes = 4_000;
    const charge = port.artifactIndex.charge({
      memory: () => ({ heapBytes, cacheBytes: heapBytes, pinBytes: 0 }),
      shedCache: (bytes) => {
        asked.push(bytes);
        heapBytes = 1_000;
        return 3_000;
      },
    });
    charge.settle();
    const filler = createProcessBackedAccountingPort({
      hostId: "host-1",
      epicId: "epic-filler",
      environment: createRendererRuntimeEnvironment(),
    });

    filler.settleRootBytes(EPIC_REPLICAS_SOFT_LIMIT_BYTES - 4_000 + 500);

    expect(asked).toEqual([500]);
    expect(plane().settledBytes).toBe(
      EPIC_REPLICAS_SOFT_LIMIT_BYTES - 3_000 + 500,
    );
    expect(runtime().epicReplicas.estimatedArtifactIndexHeapBytes()).toBe(
      1_000,
    );
    charge.release();
  });

  it("reports what it reclaimed, and what of a store it cannot take back", () => {
    const port = createProcessBackedAccountingPort({
      hostId: "host-1",
      epicId: "epic-outcome",
      environment: createRendererRuntimeEnvironment(),
    });
    let shed = false;
    const charge = port.artifactIndex.charge({
      memory: () =>
        shed
          ? { heapBytes: 1_000, cacheBytes: 0, pinBytes: 200 }
          : { heapBytes: 4_000, cacheBytes: 3_000, pinBytes: 200 },
      shedCache: () => {
        shed = true;
        return 3_000;
      },
    });
    charge.settle();

    const outcome = runtime().epicReplicas.evict(500);

    expect(outcome.reclaimedBytes).toBe(3_000);
    expect(outcome.protectedBytesByKind).toEqual([
      { kind: "visible", bytes: 800 },
      { kind: "leased", bytes: 200 },
    ]);
    charge.release();
  });
});

const PAGE = 100;
const TWO_PAGES = { start: 0, end: 2 * PAGE };
const LONG_TITLE = "x".repeat(400);

/** Pages of the root by name: the first with short titles, the rest, read after it, with long ones. */
function pagesOfUnequalRows(pages: number): FakeIndexEntry[] {
  return Array.from({ length: pages * PAGE }, (_, index) => {
    const number = String(index).padStart(3, "0");
    return entryOf(
      `p${number}`,
      index < PAGE
        ? { title: `a${number}` }
        : { title: `b${number}${LONG_TITLE}` },
    );
  });
}

/** Resolves after the batched settles the seam queued before it. */
function afterQueuedSettles(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(resolve));
}

function rowsHeld(task: OpenTask): number {
  return Object.values(task.session.store.getState().levels).reduce(
    (rows, level) =>
      rows + level.ranges.reduce((held, range) => held + range.rows.length, 0),
    0,
  );
}

describe("shedding to a byte target", () => {
  /** The task's two pages held and let go: both are cache, the first read the lighter. */
  async function twoCachedPages(
    epicId: string,
    pin: string | null,
  ): Promise<{
    readonly task: OpenTask;
    readonly lighter: number;
    readonly heavier: number;
  }> {
    const task = openTaskWith(epicId, pagesOfUnequalRows(2));
    const releasePin =
      pin === null ? () => undefined : task.session.acquirePin(pin, "row");
    const hold = task.session.holdLevel(ROOT_LEVEL);
    hold.setWindow(TWO_PAGES);
    await untilCharged();
    releasePin();
    hold.release();
    await afterQueuedSettles();
    const sizer = createIndexMemorySizer();
    const ranges =
      indexLevelOf(
        task.session.store.getState(),
        canonicalIndexLevelKey(ROOT_LEVEL),
      )?.ranges ?? [];
    expect(ranges.map((range) => range.rows.length)).toEqual([PAGE, PAGE]);
    return {
      task,
      lighter: sizer.rangeBytes(ranges[0]),
      heavier: sizer.rangeBytes(ranges[1]),
    };
  }

  function remainingPages(task: OpenTask): number[] {
    return (
      indexLevelOf(
        task.session.store.getState(),
        canonicalIndexLevelKey(ROOT_LEVEL),
      )
        ?.ranges.filter((range) => range.rows.length > 0)
        .map((range) => range.start) ?? []
    );
  }

  it("counts each range at the bytes it frees: a target past the lighter page takes the heavier too, and the plane ends under its limit", async () => {
    const { task, lighter, heavier } = await twoCachedPages("epic-bytes", null);
    // Past the lighter page, short of the pages' average.
    const over = lighter + 1;
    expect(over).toBeLessThan((lighter + heavier) / 2);

    pushOver(over);

    expect(plane().settledBytes).toBeLessThanOrEqual(
      EPIC_REPLICAS_SOFT_LIMIT_BYTES,
    );
    expect(
      runtime().accountant.pressure(BUDGET_PLANE_IDS.epicReplicas),
    ).not.toBe("over-protected");
    expect(remainingPages(task)).toEqual([]);
  });

  it("counts a range with its slot in its level's list: a target just inside the lighter page leaves the heavier", async () => {
    const { task } = await twoCachedPages("epic-slot", null);
    const [lighter] =
      indexLevelOf(
        task.session.store.getState(),
        canonicalIndexLevelKey(ROOT_LEVEL),
      )?.ranges ?? [];
    // The range's own bytes without its slot, counted here from the pieces.
    // Its one string field is the revision.
    const withoutSlot =
      estimatedObjectShellBytes(Object.keys(lighter).length) +
      estimatedHeapBytes(lighter.revision) +
      estimatedHeapBytes(lighter.rows);

    pushOver(withoutSlot + 1);

    expect(remainingPages(task)).toEqual([PAGE]);
  });

  it("stops at the first range that covers the target, and leaves the released answers while a cached range remains", async () => {
    const { task, lighter } = await twoCachedPages("epic-stop", "p001");

    pushOver(Math.floor(lighter / 2));

    expect(remainingPages(task)).toEqual([PAGE]);
    const repin = task.session.acquirePin("p001", "row");
    const pin = task.session.store.getState().pins["p001"];
    expect(pin.answer ?? pin.previous).not.toBeNull();
    repin();
  });

  it(
    "settles again when a window shrinks and leaves cache the plane can take",
    { timeout: 5_000 },
    async () => {
      const task = openTaskWith("epic-late", pagesOfUnequalRows(3));
      const hold = task.session.holdLevel(ROOT_LEVEL);
      hold.setWindow({ start: 0, end: 3 * PAGE });
      await untilCharged();
      pushOver(10_000);
      expect(runtime().accountant.pressure(BUDGET_PLANE_IDS.epicReplicas)).toBe(
        "over-protected",
      );

      hold.setWindow({ start: 0, end: PAGE });
      await untilPlane(
        () => plane().settledBytes <= EPIC_REPLICAS_SOFT_LIMIT_BYTES,
      );

      // The window draws one page and the lane keeps the next covered.
      expect(rowsHeld(task)).toBe(2 * PAGE);
      expect(
        runtime().accountant.pressure(BUDGET_PLANE_IDS.epicReplicas),
      ).not.toBe("over-protected");
    },
  );
});

describe("a store with growth its batched settle has not charged", () => {
  it("is shed for that growth too, so the plane ends under its limit while cache remains", async () => {
    const task = openTaskWith(
      "epic-unsettled",
      Array.from({ length: 2 * PAGE }, (_, index) =>
        entryOf(`u${String(index).padStart(3, "0")}`, { title: LONG_TITLE }),
      ),
    );
    const hold = task.session.holdLevel(ROOT_LEVEL);
    hold.setWindow(TWO_PAGES);
    await untilCharged();
    hold.release();
    await afterQueuedSettles();
    const cached = task.session.memory().cacheBytes;
    const charged = plane().settledBytes;

    // Rows a reader now draws arrive and are protected, with the seam's queued
    // settle not yet run; then another task's settle pushes the plane over.
    task.session.holdLevel(CACHED_LEVEL).setWindow({ start: 0, end: 40 });
    task.session.flush();
    const unsettled = task.session.memory().heapBytes - charged;
    expect(unsettled).toBeGreaterThan(0);
    expect(plane().settledBytes).toBe(charged);
    // One page frees more than the target, but not more than the growth costs.
    const over = Math.round(cached / 2) - 1_000;
    expect(unsettled).toBeLessThan(cached - over);
    expect(unsettled).toBeGreaterThan(1_000);

    pushOver(over);

    expect(plane().settledBytes).toBeLessThanOrEqual(
      EPIC_REPLICAS_SOFT_LIMIT_BYTES,
    );
    expect(
      runtime().accountant.pressure(BUDGET_PLANE_IDS.epicReplicas),
    ).not.toBe("over-protected");
  });

  it("asks the next task for what the first, net of its own growth, could not give back", async () => {
    const long = (prefix: string, count: number): FakeIndexEntry[] =>
      Array.from({ length: count }, (_, index) =>
        entryOf(`${prefix}${String(index).padStart(3, "0")}`, {
          title: LONG_TITLE,
        }),
      );
    const first = openTaskWith("epic-first", long("f", PAGE));
    const second = openTaskWith("epic-second", long("s", 2 * PAGE));
    for (const [task, rows] of [
      [first, PAGE],
      [second, 2 * PAGE],
    ] as const) {
      const hold = task.session.holdLevel(ROOT_LEVEL);
      hold.setWindow({ start: 0, end: rows });
      await untilCharged();
      hold.release();
    }
    await afterQueuedSettles();
    // The first task's charge makes it the larger, so it is asked first.
    first.port.settleColdRoomBytes("room-1", 5_000_000);
    const firstCached = first.session.memory().cacheBytes;
    const charged = plane().settledBytes;

    first.session.holdLevel(CACHED_LEVEL).setWindow({ start: 0, end: 40 });
    first.session.flush();
    const unsettled =
      first.session.memory().heapBytes +
      second.session.memory().heapBytes +
      5_000_000 -
      charged;
    expect(unsettled).toBeGreaterThan(1_000);
    // All the first task's cache frees more than the target, and less once its
    // own growth is charged.
    const over = firstCached - 1_000;

    pushOver(over);

    expect(plane().settledBytes).toBeLessThanOrEqual(
      EPIC_REPLICAS_SOFT_LIMIT_BYTES,
    );
    expect(second.session.memory().cacheBytes).toBeLessThan(
      second.session.memory().heapBytes,
    );
  });
});

describe("stores whose changes no batched settle has charged yet", () => {
  it("are all charged before the plane sheds, so shrinks in two tasks together keep their released answers", async () => {
    const first = openTask("epic-shrink-a", 5);
    const second = openTask("epic-shrink-b", 5);
    const releases = [first, second].map((task) =>
      task.session.acquirePin("a00001", "row"),
    );
    await untilCharged();
    const filler = createProcessBackedAccountingPort({
      hostId: "host-1",
      epicId: "epic-filler",
      environment: createRendererRuntimeEnvironment(),
    });
    const stores = [first, second];
    const charged = stores.map((task) => task.session.memory().heapBytes);
    // A little over its limit with nothing to take back: the plane latches.
    const latch = EPIC_REPLICAS_SOFT_LIMIT_BYTES - plane().settledBytes + 1;
    filler.settleRootBytes(latch);
    expect(runtime().accountant.pressure(BUDGET_PLANE_IDS.epicReplicas)).toBe(
      "over-protected",
    );

    // Both pins let go in one synchronous step: neither batched charge has
    // run.
    for (const release of releases) release();
    for (const task of stores) task.session.flush();
    const after = stores.map((task) => task.session.memory());
    const shrinks = after.map(
      (memory, index) => charged[index] - memory.heapBytes,
    );
    expect(Math.min(...shrinks)).toBeGreaterThan(0);
    expect(after[0].cacheBytes).toBeGreaterThan(0);
    expect(after[1].cacheBytes).toBeGreaterThan(0);

    // Over by more than either shrink alone gives back, and by no more than
    // both do: only the two together bring the plane under its limit.
    const over = Math.max(...shrinks) + 1;
    expect(over).toBeLessThanOrEqual(shrinks[0] + shrinks[1]);
    const fill =
      EPIC_REPLICAS_SOFT_LIMIT_BYTES + over - charged[0] - charged[1];
    filler.settleRootBytes(fill);

    expect(plane().settledBytes).toBe(
      fill + after[0].heapBytes + after[1].heapBytes,
    );
    expect(plane().settledBytes).toBeLessThanOrEqual(
      EPIC_REPLICAS_SOFT_LIMIT_BYTES,
    );
    expect(first.session.memory()).toEqual(after[0]);
    expect(second.session.memory()).toEqual(after[1]);
  });
});

describe("the order a plane asks the stores in", () => {
  it.each([
    [
      "a cold room",
      (task: OpenTask): void =>
        task.port.settleColdRoomBytes("room-1", 5_000_000),
    ],
    [
      "a command overlay",
      (task: OpenTask): void => task.port.settleCommandOverlayBytes(5_000_000),
    ],
  ])(
    "counts %s in a task's charge: the task with the smaller index but the larger charge gives first",
    async (_name, charge) => {
      const small = openTask("epic-order-small", 5);
      const large = openTask("epic-order-large", ROWS);
      await showAndCache(small);
      await showAndCache(large);
      await untilCharged();
      await afterQueuedSettles();
      charge(small);
      const smallBefore = small.session.memory();
      const largeBefore = large.session.memory();
      expect(smallBefore.cacheBytes).toBeGreaterThan(0);
      expect(smallBefore.heapBytes).toBeLessThan(largeBefore.heapBytes);

      pushOver(1);

      expect(small.session.memory().cacheBytes).toBe(0);
      expect(large.session.memory()).toEqual(largeBefore);
    },
  );
});
