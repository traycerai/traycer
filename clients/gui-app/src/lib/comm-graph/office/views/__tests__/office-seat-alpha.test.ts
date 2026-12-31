// Compare monitor brightness through both painters to catch wiring errors.
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { describe, expect, it } from "vitest";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { makeTestEpic } from "@/lib/comm-graph/office/office-test-epic";
import type {
  OfficeAgentStatus,
  OfficeLayout,
  OfficeSeat,
} from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_ARCHIVED_ALPHA,
  OFFICE_IDLE_MONITOR_ALPHA,
} from "@/lib/comm-graph/office/views/office-seat-alpha";
import { planFloor } from "@/lib/comm-graph/office/views/floor/floor-plan";
import { floorPainter } from "@/lib/comm-graph/office/views/floor/floor-painter";
import { MISSION_CONTROL_PAINTER } from "@/lib/comm-graph/office/views/mission-control/mission-control-painter";
import type {
  OfficeDeskState,
  OfficePainter,
  OfficePlanInput,
} from "@/lib/comm-graph/office/views/office-view";

const VIEWPORT = { width: 1280, height: 700 };

// Both painters ignore layout for an occupied, uncovered desk without
// a console, so the same Floor seat exercises both branches.
const EPIC = makeTestEpic("triage", 3, 1);
const LAYOUT = planFloor({
  agents: EPIC.agents,
  partition: shownOfficePopulation({
    agents: EPIC.agents,
    namedAgentIds: busyAgentIds(EPIC.statusById),
  }),
  occupancy: new Map(),
  needsCapacity: [],
  placesHad: new Map(),
  atWork: new Set(),
  activityById: new Map(EPIC.agents.map((agent) => [agent.id, 0])),
  viewport: VIEWPORT,
  previous: null,
  draft: null,
} satisfies OfficePlanInput);
// Return a narrowed seat type that the test callbacks can safely capture.
function firstDeskSeat(layout: OfficeLayout): OfficeSeat {
  const seat = [...layout.seats.values()].find((one) => one.kind === "desk");
  if (seat === undefined)
    throw new Error("expected a desk seat in the fixture");
  return seat;
}

const SEAT = firstDeskSeat(LAYOUT);

function stateAt(status: OfficeAgentStatus): OfficeDeskState {
  return {
    agentId: "agent-desk",
    name: "agent-desk",
    accentId: null,
    status,
    // `sheeted: true` skips the monitor sprite entirely on both painters, so
    // it stays false - the alpha this file pins is drawn on a desk whose
    // owner is still there, only idle or archived in status.
    sheeted: false,
    openRequests: 0,
    screenFrame: 0,
    harnessId: null,
    modelTier: "medium",
  };
}

/** The seat's own monitor sprite's alpha, off the real painter's output. */
function monitorAlpha(
  painter: OfficePainter,
  status: OfficeAgentStatus,
): number | undefined {
  const drawables = painter.seatProps(LAYOUT, SEAT, stateAt(status), 2);
  const monitor = drawables.find(
    (entry) =>
      entry.drawable.kind === "sprite" &&
      entry.drawable.sprite.name.startsWith("monitor"),
  );
  if (monitor?.drawable.kind !== "sprite") {
    throw new Error(`expected a monitor sprite for status "${status}"`);
  }
  return monitor.drawable.alpha;
}

describe("officeMonitorAlphaFor agrees between floorPainter and MISSION_CONTROL_PAINTER", () => {
  it("dims an idle monitor to OFFICE_IDLE_MONITOR_ALPHA, dims an archived one to OFFICE_ARCHIVED_ALPHA, and leaves a working one undimmed - identically on both views", () => {
    expect(monitorAlpha(floorPainter, "idle")).toBe(OFFICE_IDLE_MONITOR_ALPHA);
    expect(monitorAlpha(MISSION_CONTROL_PAINTER, "idle")).toBe(
      OFFICE_IDLE_MONITOR_ALPHA,
    );

    expect(monitorAlpha(floorPainter, "archived")).toBe(OFFICE_ARCHIVED_ALPHA);
    expect(monitorAlpha(MISSION_CONTROL_PAINTER, "archived")).toBe(
      OFFICE_ARCHIVED_ALPHA,
    );

    // A working screen rules out painters that dim every status.
    expect(monitorAlpha(floorPainter, "working")).toBeUndefined();
    expect(monitorAlpha(MISSION_CONTROL_PAINTER, "working")).toBeUndefined();
  });
});
