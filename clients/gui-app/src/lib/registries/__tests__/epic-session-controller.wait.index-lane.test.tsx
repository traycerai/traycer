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
  openWaitRig,
  useWaitRigHooks,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  keyWords,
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
  {
    name,
    documentCount,
    newOnPoolCount,
  }: {
    readonly name: string;
    readonly documentCount: number;
    readonly newOnPoolCount: number;
  },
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
  const rig = await openWaitRig({
    name,
    documentCount,
    openDocumentCount: documentCount,
    newOnPoolCount,
    deletedOnComputerCount: 0,
    withUnchangedParagraph: false,
    statesPositions: { pool: true, computer: true },
    withoutPositionCount: 0,
    offerIndexForEpoch: (side, epoch) => {
      if (placement[side] !== true) return false;
      const lane = side === "pool" ? pool : computer;
      lane.changeAuthorityEpoch(epoch);
      return true;
    },
  });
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

/**
 * The computer is on the lane in both. A window returning from the cloud
 * usually has the pool on its projection; the pool's own index session is the
 * other placement. The pool's lane holds what the pool's projection holds.
 */
const placements = [
  ["the pool on its projection", false],
  ["the pool on the lane", true],
] as const;

/** What each side holds and how each lane answers, for {@link openWith}. */
interface WaitSetup {
  readonly documentCount: number;
  readonly poolHolds: (rig: WaitRig) => readonly string[];
  readonly computerHolds: (rig: WaitRig) => readonly string[];
  readonly modes: {
    readonly pool: "sync" | "queued";
    readonly computer: "sync" | "queued";
  };
}

async function openWith(
  poolOnLane: boolean,
  name: string,
  { documentCount, poolHolds, computerHolds, modes }: WaitSetup,
): Promise<Lanes> {
  const lanes = await openOnLanes({ pool: poolOnLane, computer: true }, modes, {
    name,
    documentCount,
    newOnPoolCount: 0,
  });
  lanes.pool.upsert(poolHolds(lanes.rig).map((id) => entryOf(id, {})));
  lanes.computer.upsert(computerHolds(lanes.rig).map((id) => entryOf(id, {})));
  return lanes;
}

const idsOf = (rig: WaitRig): readonly string[] =>
  rig.documents.map((d) => d.artifactId);
const firstId = (rig: WaitRig): readonly string[] => [
  rig.documents[0].artifactId,
];

describe("the wait before a pool returns to a computer, through the index lane", () => {
  useWaitRigHooks();

  describe.each(placements)("%s", (placementName, poolOnLane) => {
    const tag = poolOnLane ? "pool-lane" : "pool-projection";

    it("a document the computer knows and refuses does not keep the task from moving", async () => {
      const { rig } = await openWith(poolOnLane, `${tag}-refused-known`, {
        documentCount: 2,
        poolHolds: idsOf,
        computerHolds: idsOf,
        modes: bothSync,
      });

      await returnWithRefusedB(rig, "bodyUnavailable");

      await movesToComputer(rig);
    });

    it("a document made on the pool and unknown to the computer keeps the window on the pool, and is asked for again once the computer knows it", async () => {
      const { rig, computer: computerLane } = await openWith(
        poolOnLane,
        `${tag}-new-on-pool`,
        {
          documentCount: 2,
          poolHolds: idsOf,
          computerHolds: firstId,
          modes: bothSync,
        },
      );
      const [, b] = rig.documents;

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
      const { rig, computer: computerLane } = await openWith(
        poolOnLane,
        `${tag}-deleted-on-computer`,
        {
          documentCount: 2,
          poolHolds: idsOf,
          computerHolds: idsOf,
          modes: bothSync,
        },
      );
      computerLane.remove([markerOf(rig.documents[1].artifactId)]);

      await returnWithRefusedB(rig, "artifactNotFound");

      await movesToComputer(rig);
    });

    it("a computer whose lane has not answered is not a refusal: the window waits on the pool until it does", async () => {
      const { rig, computer: computerLane } = await openWith(
        poolOnLane,
        `${tag}-computer-pending`,
        {
          documentCount: 2,
          poolHolds: idsOf,
          computerHolds: idsOf,
          modes: { pool: "sync", computer: "queued" },
        },
      );
      computerLane.remove([markerOf(rig.documents[1].artifactId)]);

      await returnWithRefusedB(rig, "artifactNotFound");
      await rig.flush();
      expect(rig.servingHostId(), "the computer has not answered").toBe(
        POOL_HOST_ID,
      );

      computerLane.flush();
      await movesToComputer(rig);
    });

    it("a computer whose lane is not yet decided answers nothing: its refusal does not move the window", async () => {
      const lanes = await openOnLanes(
        { pool: poolOnLane, computer: null },
        bothSync,
        { name: `${tag}-undecided`, documentCount: 2, newOnPoolCount: 0 },
      );
      lanes.pool.upsert([entryOf(lanes.rig.documents[0].artifactId, {})]);

      await returnWithRefusedB(lanes.rig, "artifactNotFound");
      await lanes.rig.flush();

      expect(lanes.rig.servingHostId()).toBe(POOL_HOST_ID);
    });

    it("a return that refuses nothing opens no lane of the wait's own", async () => {
      const { rig, computer: computerLane } = await openWith(
        poolOnLane,
        `${tag}-nothing-refused`,
        {
          documentCount: 1,
          poolHolds: idsOf,
          computerHolds: idsOf,
          modes: bothSync,
        },
      );
      const [a] = rig.documents;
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

    describe("the lane the wait opens to ask the computer", () => {
      /** B is unknown to the computer, so its refusal keeps the wait open and asking. */
      async function waitingOnB(name: string) {
        const lanes = await openWith(poolOnLane, `${tag}-${name}`, {
          documentCount: 2,
          poolHolds: idsOf,
          computerHolds: firstId,
          modes: bothSync,
        });
        const candidate = await returnWithRefusedB(
          lanes.rig,
          "artifactNotFound",
        );
        await lanes.rig.flush();
        expect(openSubscriptions(lanes.computer), "asking").toBe(1);
        return { ...lanes, b: lanes.rig.documents[1], candidate };
      }

      it("is closed when the wait ends", async () => {
        const { rig, computer, candidate } = await waitingOnB("closed-end");

        rig.computerDies(candidate);
        await rig.flush();

        expect(computer.sessions.map((s) => s.isOpen())).toEqual([false]);
      });

      it("is closed when the window moves, and the computer's own index session is the one left open", async () => {
        const { rig, computer, b, candidate } = await waitingOnB("closed-move");

        computer.upsert([entryOf(b.artifactId, {})]);
        await waitFor(() =>
          expect(bodyLanesOf(candidate, b.artifactId)).toBe(2),
        );
        await rig.computerSeeds(candidate, b.artifactId);
        await rig.poolSettles(b.artifactId);
        await rig.computerTakesPoolSave(candidate, b.artifactId);
        await movesToComputer(rig);

        expect(computer.sessions.map((s) => s.isOpen())).toEqual([false, true]);
      });

      it("is closed when a later candidate replaces the one it asked for", async () => {
        const { rig, computer } = await waitingOnB("closed-replaced");

        rig.controller.retry(rig.epicId);
        await rig.openCandidate(3);

        expect(computer.sessions[0].isOpen()).toBe(false);
      });
    });

    void placementName;
  });

  it("a document the pool's projection does not hold and the computer's lane does not know is refused", async () => {
    const {
      rig,
      pool,
      computer: computerLane,
    } = await openOnLanes({ pool: false, computer: true }, bothSync, {
      name: "projection-deleted-on-pool",
      documentCount: 2,
      newOnPoolCount: 0,
    });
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

  describe("with the pool's own index session", () => {
    it("refuses a document neither indexed session holds", async () => {
      const { rig } = await openWith(true, "lane-unknown-on-both", {
        documentCount: 2,
        poolHolds: firstId,
        computerHolds: firstId,
        modes: bothSync,
      });

      await returnWithRefusedB(rig, "artifactNotFound");

      await movesToComputer(rig);
    });

    it("a pool that has not answered is not a refusal: the window waits on the pool until it does", async () => {
      const { rig, pool } = await openWith(true, "lane-pool-pending", {
        documentCount: 2,
        poolHolds: firstId,
        computerHolds: firstId,
        modes: { pool: "queued", computer: "sync" },
      });

      await returnWithRefusedB(rig, "artifactNotFound");
      await rig.flush();
      expect(rig.servingHostId(), "the pool has not answered").toBe(
        POOL_HOST_ID,
      );

      pool.flush();
      await movesToComputer(rig);
    });
  });

  describe("with the pool's own index session, not yet answered", () => {
    it("a computer that learns the artifact is asked for it again, and the refusal is not final", async () => {
      const { rig, computer: computerLane } = await openWith(
        true,
        "lane-pool-pending-learns",
        {
          documentCount: 2,
          poolHolds: firstId,
          computerHolds: firstId,
          modes: { pool: "queued", computer: "sync" },
        },
      );
      const [, b] = rig.documents;

      const computer = await returnWithRefusedB(rig, "artifactNotFound");
      await rig.flush();
      expect(rig.servingHostId(), "the pool has not answered").toBe(
        POOL_HOST_ID,
      );
      expect(bodyLanesOf(computer, b.artifactId)).toBe(1);

      computerLane.upsert([entryOf(b.artifactId, {})]);
      await waitFor(() => expect(bodyLanesOf(computer, b.artifactId)).toBe(2));
      expect(rig.servingHostId(), "B is not served yet").toBe(POOL_HOST_ID);
      await rig.computerSeeds(computer, b.artifactId);
      await rig.poolSettles(b.artifactId);
      await rig.computerTakesPoolSave(computer, b.artifactId);
      await movesToComputer(rig);
    });
  });

  it("a document the person closes while another still holds the wait releases its pin on both sessions", async () => {
    // B is refused for good (neither session holds it) after both were asked;
    // C, which the pool holds, keeps the wait.
    const {
      rig,
      pool,
      computer: computerLane,
    } = await openWith(true, "lane-close-releases", {
      documentCount: 3,
      poolHolds: (r) => [r.documents[0].artifactId, r.documents[2].artifactId],
      computerHolds: firstId,
      modes: bothSync,
    });
    const [a, b, c] = rig.documents;
    await sendFirstBatch(rig, keyWords());
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, a.artifactId);
    await rig.computerCannotServe(computer, b.artifactId, "artifactNotFound");
    await rig.computerCannotServe(computer, c.artifactId, "artifactNotFound");
    await rig.poolAnswers(b.artifactId);
    await rig.flush();
    const unpinned = (lane: FakeEpicIndexLane): string[] =>
      lane.sessions
        .flatMap((session) => session.sentFrames)
        .flatMap((frame) => (frame.kind === "unpin" ? frame.artifactIds : []));
    expect(unpinned(computerLane)).toEqual([]);
    expect(unpinned(pool)).toEqual([]);

    await rig.closeDocument(b.artifactId);

    await waitFor(() => expect(unpinned(computerLane)).toEqual([b.artifactId]));
    await waitFor(() => expect(unpinned(pool)).toEqual([b.artifactId]));
    expect(rig.servingHostId(), "C still holds the wait").toBe(POOL_HOST_ID);
  });

  it("uses the pool's index to check presence when the computer serves its whole list", async () => {
    const {
      rig,
      pool,
      computer: computerLane,
    } = await openOnLanes({ pool: true, computer: false }, bothSync, {
      name: "lane-pool-only",
      documentCount: 2,
      newOnPoolCount: 1,
    });
    pool.upsert([entryOf(rig.documents[0].artifactId, {})]);

    await returnWithRefusedB(rig, "artifactNotFound");

    await movesToComputer(rig);
    expect(computerLane.sessions, "the computer's projection answered").toEqual(
      [],
    );
  });
});
