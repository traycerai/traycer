import { describe, expect, it } from "vitest";
import { officeAgent } from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { OFFICE_TILE } from "@/lib/comm-graph/office/office-types";
import type { OfficeDeskState } from "../office-view";
import { planFloor } from "../floor/floor-plan";
import { floorPainter } from "../floor/floor-painter";
import { OFFICE_UNCLAIMED_FURNITURE_ALPHA } from "../office-seat-alpha";

const AGENTS = [officeAgent({ id: "a" })];

const NOBODY: OfficeDeskState = {
  agentId: null,
  name: null,
  accentId: null,
  status: "idle",
  sheeted: false,
  openRequests: 0,
  screenFrame: 0,
  harnessId: null,
  modelTier: "medium",
};

describe("floorPainter.seatProps: a desk with nobody at it", () => {
  it.each([1, 2] as const)(
    "draws the dimmed desk and the chair and nothing else, at lod %i",
    (lod) => {
      const layout = planFloor({
        agents: AGENTS,
        partition: shownOfficePopulation({
          agents: AGENTS,
          namedAgentIds: new Set(),
        }),
        occupancy: new Map(),
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        activityById: new Map(),
        viewport: { width: 1280, height: 700 },
        previous: null,
        draft: null,
      });
      const desk = layout.desks.get("a");
      if (desk === undefined) throw new Error("expected a desk");

      const drawn = floorPainter.seatProps(layout, desk, NOBODY, lod);

      expect(drawn.map((item) => item.drawable)).toEqual([
        {
          kind: "sprite",
          sprite: { name: "desk" },
          x: desk.deskTile.col * OFFICE_TILE,
          y: desk.deskTile.row * OFFICE_TILE,
          alpha: OFFICE_UNCLAIMED_FURNITURE_ALPHA,
        },
        {
          kind: "sprite",
          sprite: { name: "chair" },
          x: desk.chairTile.col * OFFICE_TILE,
          y: desk.chairTile.row * OFFICE_TILE,
        },
      ]);
    },
  );
});
