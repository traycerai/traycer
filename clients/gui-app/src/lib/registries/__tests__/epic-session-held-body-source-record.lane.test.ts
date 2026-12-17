/**
 * A body held from a handle that reads its artifacts through the index lane
 * carries what that handle knew of the artifact: the record its writer was
 * granted on. The handle's lane closes with the move, so nothing else says
 * what the held bytes are.
 */
import { act, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { setTestArtifactIndexLane } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  closeReleaseWorld,
  openReleaseWorld,
} from "./epic-session-held-body-release-test-support";

beforeEach(openReleaseWorld);
afterEach(closeReleaseWorld);

const COMPUTER_MINOR = 6;

/**
 * The window typed a word on a computer that reads the lane, which holds the
 * artifact as a spec. The computer goes away, its lane with it, and the
 * window moves to the pool.
 */
interface Move {
  /** The kind the pool lists the artifact as. */
  readonly poolKind: "spec" | "ticket";
  /** The kind the computer's lane lists it as. */
  readonly laneKind: "spec" | "ticket";
  /** Whether the lane ever answers before the move; the tile shows a spec. */
  readonly answers: boolean;
  /**
   * Whether a tile observes the body on the computer. Not: its editor is
   * registered for the task and user, with no tile showing it on the handle.
   */
  readonly viewed: boolean;
  /**
   * Further views of the body mounted on the computer, in order, after the
   * rig's own spec tile; that tile closes once they are mounted.
   */
  readonly laterViews: readonly string[];
}

async function movesToPool(name: string, move: Move) {
  const { poolKind, laneKind, answers, viewed, laterViews } = move;
  const epicId = `epic-${name}`;
  const lane = new FakeEpicIndexLane({ autoConnect: answers, mode: "sync" });
  lane.upsert([entryOf(`spec-${name}`, { kind: laneKind })]);
  setTestArtifactIndexLane({
    serves: (client) =>
      client.getMethodSchemaVersion("artifact.subscribe")?.minor ===
      COMPUTER_MINOR,
    streamClientFor: () => lane,
  });
  const rig = await openReleaseRig({
    name,
    paragraphs: ["base"],
    minors: { pool: 5, computer: COMPUTER_MINOR },
    sourcePosition: 91,
    staysOnComputer: true,
    recordMountedEditor: viewed,
  });
  const registry = __getOpenEpicRegistryForTests();
  const source = registry.peek(epicId);
  if (source === null) throw new Error("the task is not open");
  if (answers)
    await waitFor(() =>
      expect(
        source.store.getState().displayedWriterByArtifactId[rig.artifactId],
      ).toBe("writable"),
    );
  // A session that reads through the lane has no artifact rows in its projection.
  source.projection.apply({ artifacts: { byId: {}, allIds: [] } }, 1_000_000);
  const seed = rig.saveSourceSeed(91);
  rig.sameComputerAway();
  if (answers) act(() => lane.session.drop());
  if (viewed && laterViews.length === 0) {
    rig.typeWithoutSending(edits.append(0, "held"));
  } else {
    for (const kind of laterViews) {
      const stop = source.observeMountedBody?.(rig.artifactId, kind);
      if (stop !== undefined) onTestFinished(stop);
    }
    const editor = registerRecordingBodyEditorHandoff(
      source,
      rig.artifactId,
      () => true,
    );
    onTestFinished(() => editor.unregister());
    rig.closeTile();
    const fragment = source.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    if (fragment === null) throw new Error("the body is not resident");
    edits.append(0, "held")(fragment);
  }
  await rig.send();
  const pool = await rig.openPoolFromComputer(seed);
  const winner = registry.peek(epicId);
  if (winner === null) throw new Error("the pool did not take the task");
  const record = winner.store.getState().artifacts.byId[rig.artifactId];
  if (poolKind === "ticket") {
    winner.projection.apply(
      {
        artifacts: {
          byId: {
            ...winner.store.getState().artifacts.byId,
            [rig.artifactId]: { ...record, kind: "ticket" },
          },
          allIds: winner.store.getState().artifacts.allIds,
        },
      },
      2_000_000,
    );
  }
  return { rig, registry, epicId, pool, winner };
}

describe("a body held from a handle that reads the index lane", () => {
  it("carries the record its writer was granted on, though the handle's own pin has no answer by then", async () => {
    const moved = await movesToPool("source-record-carried", {
      poolKind: "spec",
      laneKind: "spec",
      answers: true,
      viewed: true,
      laterViews: [],
    });

    const held = moved.registry.heldArtifactBody(
      moved.epicId,
      moved.rig.artifactId,
    );

    expect(held?.sourceRecord).toEqual({ state: "live", kind: "spec" });
  });

  it.each([
    ["the pool lists the same kind", "spec", 1],
    ["the pool lists another kind", "ticket", 0],
  ] as const)(
    "is adopted onto the successor by the kind it was held as: %s",
    async (_name, poolKind, writes) => {
      const moved = await movesToPool(`source-record-adopt-${poolKind}`, {
        poolKind,
        laneKind: "spec",
        answers: true,
        viewed: true,
        laterViews: [],
      });

      await moved.pool.deliverSeed();
      await moved.rig.send();
      await moved.rig.drive();

      expect(moved.pool.writes()).toBe(writes);
      expect(
        moved.winner.store.getState().displayedWriterByArtifactId[
          moved.rig.artifactId
        ] === "writable",
      ).toBe(writes === 1);
    },
  );

  it("carries the kind its writer was granted on where the tile shows another", async () => {
    const moved = await movesToPool("source-record-grant-wins", {
      poolKind: "ticket",
      laneKind: "ticket",
      answers: true,
      viewed: true,
      laterViews: [],
    });

    const held = moved.registry.heldArtifactBody(
      moved.epicId,
      moved.rig.artifactId,
    );

    expect(held?.sourceRecord).toEqual({ state: "live", kind: "ticket" });
  });

  describe("held before the lane answered, with no writer granted", () => {
    it("carries the kind the tile shows it as", async () => {
      const moved = await movesToPool("source-record-shown-kind", {
        poolKind: "spec",
        laneKind: "spec",
        answers: false,
        viewed: true,
        laterViews: [],
      });

      const held = moved.registry.heldArtifactBody(
        moved.epicId,
        moved.rig.artifactId,
      );

      expect(held?.sourceRecord).toEqual({ state: "live", kind: "spec" });
    });

    it.each([
      ["a live record of the shown kind", "spec", 1],
      ["a live record of another kind", "ticket", 0],
    ] as const)(
      "is adopted onto %s only if the kinds match",
      async (_name, poolKind, writes) => {
        const moved = await movesToPool(`source-record-shown-${poolKind}`, {
          poolKind,
          laneKind: "spec",
          answers: false,
          viewed: true,
          laterViews: [],
        });

        await moved.pool.deliverSeed();
        await moved.rig.send();
        await moved.rig.drive();

        expect(moved.pool.writes()).toBe(writes);
        expect(
          moved.winner.store.getState().displayedWriterByArtifactId[
            moved.rig.artifactId
          ] === "writable",
        ).toBe(writes === 1);
      },
    );
  });

  describe("held through its editor's registration alone, with no tile observing it", () => {
    it("control: is adopted when the pin answered live of the destination's kind", async () => {
      const moved = await movesToPool("source-record-registered-live", {
        poolKind: "spec",
        laneKind: "spec",
        answers: true,
        viewed: false,
        laterViews: [],
      });
      const held = moved.registry.heldArtifactBody(
        moved.epicId,
        moved.rig.artifactId,
      );
      await moved.pool.deliverSeed();
      await moved.rig.send();
      await moved.rig.drive();
      expect(held?.sourceRecord).toEqual({ state: "live", kind: "spec" });
      expect(moved.pool.writes()).toBe(1);
    });

    it("carries the pin's answer, and is not adopted onto a live record of any kind", async () => {
      const moved = await movesToPool("source-record-registered-only", {
        poolKind: "spec",
        laneKind: "spec",
        answers: false,
        viewed: false,
        laterViews: [],
      });

      const held = moved.registry.heldArtifactBody(
        moved.epicId,
        moved.rig.artifactId,
      );
      await moved.pool.deliverSeed();
      await moved.rig.send();
      await moved.rig.drive();

      expect(held?.sourceRecord).toEqual({ state: "pending" });
      expect(moved.pool.writes()).toBe(0);
      expect(
        moved.winner.store.getState().displayedWriterByArtifactId[
          moved.rig.artifactId
        ],
      ).not.toBe("writable");
    });
  });

  describe("with no writer granted and several views of the body mounted", () => {
    it("carries the kind of the latest view still mounted, and is adopted onto a successor serving that kind", async () => {
      const moved = await movesToPool("source-record-latest-view", {
        poolKind: "spec",
        laneKind: "spec",
        answers: false,
        viewed: true,
        laterViews: ["ticket", "spec"],
      });

      const held = moved.registry.heldArtifactBody(
        moved.epicId,
        moved.rig.artifactId,
      );
      await moved.pool.deliverSeed();
      await moved.rig.send();
      await moved.rig.drive();

      expect(held?.sourceRecord).toEqual({ state: "live", kind: "spec" });
      expect(moved.pool.writes()).toBe(1);
    });

    it("leaves the other views' kinds alone when one view's stop is called twice", async () => {
      const moved = await movesToPool("source-record-double-stop", {
        poolKind: "spec",
        laneKind: "spec",
        answers: false,
        viewed: true,
        laterViews: [],
      });
      const source = moved.registry.heldArtifactBody(
        moved.epicId,
        moved.rig.artifactId,
      )?.source;
      if (source === undefined) throw new Error("no body is held");
      const stopTicket = source.observeMountedBody?.(
        moved.rig.artifactId,
        "ticket",
      );
      const stopSpec = source.observeMountedBody?.(
        moved.rig.artifactId,
        "spec",
      );
      const kindShown = () =>
        source.confirmedArtifactRecord?.(moved.rig.artifactId);

      stopSpec?.();
      stopSpec?.();
      expect(kindShown()).toEqual({ state: "live", kind: "ticket" });
      stopTicket?.();
    });
  });
});
