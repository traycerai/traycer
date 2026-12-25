import type { HostAgentActivity } from "@/stores/agent-activity-store";
import { makeEpicAgentActivity } from "@/lib/home-focus/__tests__/fixtures";
import { focusAgentKey } from "@/lib/home-focus/focus-tasks";
import { expect, it } from "vitest";
import { fleetActivity } from "../fleet";

const connectable = {
  connectableHostCount: 2,
  connectableHostsResolved: true,
};

function computer(
  overrides: Partial<HostAgentActivity>,
  agents: readonly string[],
): HostAgentActivity {
  return {
    servedBy: "local",
    connectionStatus: "open",
    cloudSyncStatus: "connected",
    stateFrameSeenThisEpoch: true,
    settled: true,
    byEpic: new Map([["task", makeEpicAgentActivity([...agents], [])]]),
    ...overrides,
  };
}

it("merges one task's agents and places them only by what a computer says of itself", () => {
  const fleet = fleetActivity(
    new Map([
      ["a", computer({ servedBy: "cloud" }, ["one", "two"])],
      ["b", computer({}, ["two"])],
    ]),
    connectable,
  );
  expect([...(fleet.byEpic.get("task")?.working ?? [])].sort()).toEqual([
    "one",
    "two",
  ]);
  expect(fleet.hostIds).toEqual(new Map([[focusAgentKey("task", "two"), "b"]]));
});

it("takes its health from the worst computer and names each degraded one", () => {
  const fleet = fleetActivity(
    new Map([
      ["c", computer({ connectionStatus: "reconnecting" }, [])],
      ["a", computer({}, [])],
      ["b", computer({ connectionStatus: "closed" }, [])],
    ]),
    connectable,
  );
  expect(fleet.health).toMatchObject({
    connectionStatus: "closed",
    ...connectable,
  });
  expect(fleet.degraded).toEqual([
    { hostId: "b", reason: "host-lost" },
    { hostId: "c", reason: "host-reconnecting" },
  ]);
});

it("reads as connecting before any computer has answered", () => {
  const fleet = fleetActivity(new Map(), connectable);
  expect(fleet.health).toEqual({
    connectionStatus: "connecting",
    cloudSyncStatus: null,
    stateFrameSeenThisEpoch: false,
    ...connectable,
  });
  expect(fleet.degraded).toEqual([]);
});
