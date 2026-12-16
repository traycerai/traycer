/**
 * A body held from a handle that reads its artifacts through the index lane
 * carries what that handle knew of the artifact: the record its writer was
 * granted on. The handle's lane closes with the move, so nothing else says
 * what the held bytes are.
 */
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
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
async function movesToPool(name: string, poolKind: "spec" | "ticket") {
  const epicId = `epic-${name}`;
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf(`spec-${name}`, { kind: "spec" })]);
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
  });
  const registry = __getOpenEpicRegistryForTests();
  const source = registry.peek(epicId);
  if (source === null) throw new Error("the task is not open");
  await waitFor(() =>
    expect(
      source.store.getState().displayedWriterByArtifactId[rig.artifactId],
    ).toBe("writable"),
  );
  // A session that reads through the lane has no artifact rows in its projection.
  source.projection.apply({ artifacts: { byId: {}, allIds: [] } }, 1_000_000);
  const seed = rig.saveSourceSeed(91);
  rig.sameComputerAway();
  act(() => lane.session.drop());
  rig.typeWithoutSending(edits.append(0, "held"));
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
    const moved = await movesToPool("source-record-carried", "spec");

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
      const moved = await movesToPool(
        `source-record-adopt-${poolKind}`,
        poolKind,
      );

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
