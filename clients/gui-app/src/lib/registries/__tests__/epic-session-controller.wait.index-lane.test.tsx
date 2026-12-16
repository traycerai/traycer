/**
 * The wait before a pool returns to a computer, where a session reads its
 * artifacts through the index lane. The wait asks the pool's session and the
 * computer's whether each holds an artifact the computer refused to serve:
 * the pool's own index session answers for the pool; the computer's candidate
 * has no index session until it is published, so the wait opens a pin-only
 * lane of its own. Everything but the servers' frames is the app's own, on the
 * wait rig; the pool and the computer each get a fake index lane.
 */
import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { handleStreamClients } from "@/lib/registries/epic-session-registry";
import { setTestArtifactIndexLane } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  useWaitRigHooks,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  keyWords,
  openAllOnPool,
  openPositionedWait,
  sendFirstBatch,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

const COMPUTER = "host-a";

/** Whether the pool's and the computer's sessions are read through the lane; `null` while undecided. */
interface Placement {
  readonly pool: boolean | null;
  readonly computer: boolean | null;
}

interface Lanes {
  readonly rig: WaitRig;
  readonly pool: FakeEpicIndexLane;
  readonly computer: FakeEpicIndexLane;
}

/**
 * Opens the wait rig with the pool and the computer each on a lane of its
 * own, or off it. A session opened before the pool's own is read as the
 * pool's: the task first opens on the computer, and the pool takes it over.
 */
async function openOnLanes(
  placement: Placement,
  modes: {
    readonly pool: "sync" | "queued";
    readonly computer: "sync" | "queued";
  },
  open: () => Promise<WaitRig>,
): Promise<Lanes> {
  const pool = new FakeEpicIndexLane({ autoConnect: true, mode: modes.pool });
  const computer = new FakeEpicIndexLane({
    autoConnect: true,
    mode: modes.computer,
  });
  let poolClient: object | null = null;
  const isPool = (client: object): boolean =>
    poolClient === null || client === poolClient;
  setTestArtifactIndexLane({
    serves: (client) => (isPool(client) ? placement.pool : placement.computer),
    streamClientFor: (client) => (isPool(client) ? pool : computer),
  });
  const rig = await open();
  poolClient = handleStreamClients.get(rig.poolHandle) ?? null;
  return { rig, pool, computer };
}

const bothSync = { pool: "sync", computer: "sync" } as const;

function bodyLanesOf(computer: WaitRigComputer, artifactId: string): number {
  return computer.session.bodyLanes.filter((l) => l.artifactId === artifactId)
    .length;
}

/** Whether the computer's lane has a subscription open now. */
function openSubscriptions(lane: FakeEpicIndexLane): number {
  return lane.sessions.filter((session) => session.isOpen()).length;
}

/**
 * A return of two documents: A is served, B is refused by the computer. The
 * pool has answered both and the computer has taken A's save, so only what the
 * sessions say of B can keep the window on the pool.
 */
async function returnWithRefusedB(
  rig: WaitRig,
  refusal: "artifactNotFound" | "bodyUnavailable",
): Promise<WaitRigComputer> {
  const [a, b] = rig.documents;
  await sendFirstBatch(rig, keyWords());
  const computer = await rig.beginReturn({ sessionIndex: 2, explicit: false });
  await rig.computerSeeds(computer, a.artifactId);
  await rig.computerCannotServe(computer, b.artifactId, refusal);
  await rig.poolAnswers(a.artifactId);
  await rig.poolAnswers(b.artifactId);
  await rig.computerTakesPoolSave(computer, a.artifactId);
  return computer;
}

async function movesToComputer(rig: WaitRig): Promise<void> {
  await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER));
}

describe("the wait before a pool returns to a computer, through the index lane", () => {
  useWaitRigHooks();

  it("a document the computer knows and refuses does not keep the task from moving", async () => {
    const {
      rig,
      pool,
      computer: computerLane,
    } = await openOnLanes({ pool: true, computer: true }, bothSync, () =>
      openAllOnPool("lane-refused-known", 2),
    );
    const [a, b] = rig.documents;
    pool.upsert([entryOf(a.artifactId, {}), entryOf(b.artifactId, {})]);
    computerLane.upsert([entryOf(a.artifactId, {}), entryOf(b.artifactId, {})]);

    await returnWithRefusedB(rig, "bodyUnavailable");

    await movesToComputer(rig);
  });

  it("a document made on the pool and unknown to the computer keeps the window on the pool, and is asked for again once the computer knows it", async () => {
    const {
      rig,
      pool,
      computer: computerLane,
    } = await openOnLanes({ pool: true, computer: true }, bothSync, () =>
      openAllOnPool("lane-new-on-pool", 2),
    );
    const [a, b] = rig.documents;
    pool.upsert([entryOf(a.artifactId, {}), entryOf(b.artifactId, {})]);
    computerLane.upsert([entryOf(a.artifactId, {})]);

    const computer = await returnWithRefusedB(rig, "artifactNotFound");
    await rig.flush();
    expect(rig.servingHostId(), "the computer cannot show B").toBe(
      POOL_HOST_ID,
    );
    expect(bodyLanesOf(computer, b.artifactId)).toBe(1);

    computerLane.upsert([entryOf(b.artifactId, {})]);
    await waitFor(() => expect(bodyLanesOf(computer, b.artifactId)).toBe(2));
    await rig.computerSeeds(computer, b.artifactId);
    await rig.poolSettles(b.artifactId);
    await rig.computerTakesPoolSave(computer, b.artifactId);
    await movesToComputer(rig);
  });

  it("a document the computer holds only as deleted does not keep the task from moving, though the pool still holds it", async () => {
    const {
      rig,
      pool,
      computer: computerLane,
    } = await openOnLanes({ pool: true, computer: true }, bothSync, () =>
      openAllOnPool("lane-deleted-on-computer", 2),
    );
    const [a, b] = rig.documents;
    pool.upsert([entryOf(a.artifactId, {}), entryOf(b.artifactId, {})]);
    computerLane.upsert([entryOf(a.artifactId, {}), entryOf(b.artifactId, {})]);
    computerLane.remove([markerOf(b.artifactId)]);

    await returnWithRefusedB(rig, "artifactNotFound");

    await movesToComputer(rig);
  });

  it("a document neither session holds is refused, though the pool's projection still lists it", async () => {
    const {
      rig,
      pool,
      computer: computerLane,
    } = await openOnLanes({ pool: true, computer: true }, bothSync, () =>
      openAllOnPool("lane-unknown-on-both", 2),
    );
    const [a] = rig.documents;
    pool.upsert([entryOf(a.artifactId, {})]);
    computerLane.upsert([entryOf(a.artifactId, {})]);

    await returnWithRefusedB(rig, "artifactNotFound");

    await movesToComputer(rig);
  });

  describe("an answer that has not come", () => {
    it("is not a refusal from the computer: the window waits on the pool until the computer answers", async () => {
      const {
        rig,
        pool,
        computer: computerLane,
      } = await openOnLanes(
        { pool: true, computer: true },
        { pool: "sync", computer: "queued" },
        () => openAllOnPool("lane-computer-pending", 2),
      );
      const [a] = rig.documents;
      pool.upsert([entryOf(a.artifactId, {})]);
      computerLane.upsert([entryOf(a.artifactId, {})]);

      await returnWithRefusedB(rig, "artifactNotFound");
      await rig.flush();
      expect(rig.servingHostId(), "the computer has not answered").toBe(
        POOL_HOST_ID,
      );

      computerLane.flush();
      await movesToComputer(rig);
    });

    it("is not a refusal from the pool: the window waits on the pool until the pool answers", async () => {
      const {
        rig,
        pool,
        computer: computerLane,
      } = await openOnLanes(
        { pool: true, computer: true },
        { pool: "queued", computer: "sync" },
        () => openAllOnPool("lane-pool-pending", 2),
      );
      const [a] = rig.documents;
      pool.upsert([entryOf(a.artifactId, {})]);
      computerLane.upsert([entryOf(a.artifactId, {})]);

      await returnWithRefusedB(rig, "artifactNotFound");
      await rig.flush();
      expect(rig.servingHostId(), "the pool has not answered").toBe(
        POOL_HOST_ID,
      );

      pool.flush();
      await movesToComputer(rig);
    });
  });

  it("a computer whose lane is not yet decided answers nothing: its refusal does not move the window", async () => {
    const { rig, pool } = await openOnLanes(
      { pool: true, computer: null },
      bothSync,
      () => openAllOnPool("lane-undecided", 2),
    );
    const [a] = rig.documents;
    pool.upsert([entryOf(a.artifactId, {})]);

    await returnWithRefusedB(rig, "artifactNotFound");
    await rig.flush();

    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("a return that refuses nothing opens no lane of the wait's own", async () => {
    const {
      rig,
      pool,
      computer: computerLane,
    } = await openOnLanes({ pool: true, computer: true }, bothSync, () =>
      openAllOnPool("lane-nothing-refused", 1),
    );
    const [a] = rig.documents;
    pool.upsert([entryOf(a.artifactId, {})]);
    computerLane.upsert([entryOf(a.artifactId, {})]);
    await sendFirstBatch(rig, keyWords());
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, a.artifactId);
    await rig.poolAnswers(a.artifactId);

    expect(computerLane.sessions).toHaveLength(0);

    await rig.computerTakesPoolSave(computer, a.artifactId);
    await movesToComputer(rig);
  });

  describe("one session on the lane and the other off it", () => {
    it("a pool on the lane and a computer off it: the pool's lane, not its projection, says the document is unknown", async () => {
      const {
        rig,
        pool,
        computer: computerLane,
      } = await openOnLanes({ pool: true, computer: false }, bothSync, () =>
        openPositionedWait("lane-pool-only", 2, 1),
      );
      const [a] = rig.documents;
      pool.upsert([entryOf(a.artifactId, {})]);

      await returnWithRefusedB(rig, "artifactNotFound");

      await movesToComputer(rig);
      expect(
        computerLane.sessions,
        "the computer's projection answered",
      ).toEqual([]);
    });

    it("a computer on the lane and a pool off it: the pool's projection says the document was deleted, and the pool's lane is never asked", async () => {
      const {
        rig,
        pool,
        computer: computerLane,
      } = await openOnLanes({ pool: false, computer: true }, bothSync, () =>
        openAllOnPool("lane-computer-only", 2),
      );
      const [a, b] = rig.documents;
      computerLane.upsert([entryOf(a.artifactId, {})]);
      await sendFirstBatch(rig, keyWords());
      const computer = await rig.beginReturn({
        sessionIndex: 2,
        explicit: false,
      });
      await rig.computerSeeds(computer, a.artifactId);
      await rig.poolDeletesAndAnswers(b.artifactId, "deletion first");
      await rig.computerCannotServe(computer, b.artifactId, "artifactNotFound");
      await rig.poolAnswers(a.artifactId);
      await rig.computerTakesPoolSave(computer, a.artifactId);

      await movesToComputer(rig);
      expect(pool.sessions, "the pool's projection answered").toEqual([]);
    });
  });

  describe("the lane the wait opens to ask the computer", () => {
    /** B is unknown to the computer, so its refusal keeps the wait open and asking. */
    async function waitingOnB(name: string) {
      const lanes = await openOnLanes(
        { pool: true, computer: true },
        bothSync,
        () => openAllOnPool(name, 2),
      );
      const [a, b] = lanes.rig.documents;
      lanes.pool.upsert([entryOf(a.artifactId, {}), entryOf(b.artifactId, {})]);
      lanes.computer.upsert([entryOf(a.artifactId, {})]);
      const candidate = await returnWithRefusedB(lanes.rig, "artifactNotFound");
      await lanes.rig.flush();
      expect(openSubscriptions(lanes.computer), "asking").toBe(1);
      return { ...lanes, b, candidate };
    }

    it("is closed when the wait ends", async () => {
      const { rig, computer, candidate } = await waitingOnB("lane-closed-end");

      rig.computerDies(candidate);
      await rig.flush();

      expect(computer.sessions.map((s) => s.isOpen())).toEqual([false]);
    });

    it("is closed when the window moves, and the computer's own index session is the one left open", async () => {
      const { rig, computer, b, candidate } =
        await waitingOnB("lane-closed-move");

      computer.upsert([entryOf(b.artifactId, {})]);
      await waitFor(() => expect(bodyLanesOf(candidate, b.artifactId)).toBe(2));
      await rig.computerSeeds(candidate, b.artifactId);
      await rig.poolSettles(b.artifactId);
      await rig.computerTakesPoolSave(candidate, b.artifactId);
      await movesToComputer(rig);

      expect(computer.sessions.map((s) => s.isOpen())).toEqual([false, true]);
    });

    it("is closed when a later candidate replaces the one it asked for", async () => {
      const { rig, computer } = await waitingOnB("lane-closed-replaced");

      rig.controller.retry(rig.epicId);
      await rig.openCandidate(3);

      expect(computer.sessions[0].isOpen()).toBe(false);
    });
  });
});
