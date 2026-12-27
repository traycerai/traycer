import { describe, expect, it } from "vitest";
import { officeAgent } from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { partitionOfficePopulation } from "@/lib/comm-graph/office/office-population";
import {
  officePlateSpans,
  officeRoomPlates,
  withOfficeLettering,
} from "@/lib/comm-graph/office/office-room-plates";
import type {
  OfficeLayout,
  OfficeSign,
} from "@/lib/comm-graph/office/office-types";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";

/** An HQ, two teams under it and two solos; `a2` and `t` are still to come. */
const AGENTS = [
  officeAgent({ id: "hq", createdAt: 0 }),
  officeAgent({ id: "a", parentId: "hq", createdAt: 1 }),
  officeAgent({ id: "a1", parentId: "a", createdAt: 2 }),
  officeAgent({ id: "a2", parentId: "a", createdAt: 3 }),
  officeAgent({ id: "b", parentId: "hq", createdAt: 4 }),
  officeAgent({ id: "b1", parentId: "b", createdAt: 5 }),
  officeAgent({ id: "s", parentId: "hq", createdAt: 6 }),
  officeAgent({ id: "t", parentId: "hq", createdAt: 7 }),
];

const PARTITION = partitionOfficePopulation({
  agents: AGENTS,
  shownAgentIds: new Set(["hq", "a", "a1", "b", "b1", "s"]),
  namedAgentIds: new Set(),
  aheadAgentIds: new Set(),
});

describe("a room and somebody who is not shown yet", () => {
  it("names only those who are there, and has no plate for a room of the others", () => {
    const plates = officeRoomPlates(
      [
        { roomId: "team", plannedFor: "a", agentIds: ["a", "a1", "a2"] },
        { roomId: "open", plannedFor: null, agentIds: ["s", "t"] },
        { roomId: "coming", plannedFor: "a", agentIds: ["a2"] },
      ],
      PARTITION,
    );

    expect(Array.from(plates)).toEqual([
      [
        "team",
        [{ group: "a", agentIds: ["a", "a1"], seatedAgentIds: ["a", "a1"] }],
      ],
      ["open", [{ group: null, agentIds: ["s"], seatedAgentIds: ["s"] }]],
    ]);
  });

  it("gives each room of a team in two rooms its own people, out of the whole team", () => {
    const plates = officeRoomPlates(
      [
        { roomId: "first", plannedFor: "a", agentIds: ["a"] },
        { roomId: "second", plannedFor: "a", agentIds: ["a1", "s"] },
      ],
      PARTITION,
    );

    expect(Array.from(plates)).toEqual([
      ["first", [{ group: "a", agentIds: ["a", "a1"], seatedAgentIds: ["a"] }]],
      [
        "second",
        [
          { group: "a", agentIds: ["a", "a1"], seatedAgentIds: ["a1"] },
          { group: null, agentIds: ["s"], seatedAgentIds: ["s"] },
        ],
      ],
    ]);
  });

  it("leaves that desk with the plate before it", () => {
    const first = {
      group: "a",
      agentIds: ["a", "a1"],
      seatedAgentIds: ["a", "a1"],
    };
    const second = {
      group: "b",
      agentIds: ["b", "b1"],
      seatedAgentIds: ["b", "b1"],
    };
    const partition = partitionOfficePopulation({
      agents: [
        ...AGENTS,
        officeAgent({ id: "b2", parentId: "b", createdAt: 8 }),
      ],
      shownAgentIds: new Set(["hq", "a", "a1", "b", "b1"]),
      namedAgentIds: new Set(),
      aheadAgentIds: new Set(),
    });

    const spans = officePlateSpans(
      [first, second],
      ["a", "a1", "b2", "b", "b1"],
      partition,
    );

    expect(spans).toEqual([
      { plate: first, from: 0, until: 3 },
      { plate: second, from: 3, until: 5 },
    ]);
  });
});

describe("relettering a layout", () => {
  const SIGN: OfficeSign = {
    kind: "plate",
    tile: { col: 2, row: 3 },
    widthTiles: 4,
    text: "a",
    ownerAgentId: "a",
    hostId: null,
    agentIds: ["a", "a1"],
    civicRoomId: null,
  };

  function lettered(): OfficeLayout {
    const planned = OFFICE_VIEWS.floor.plan({
      agents: AGENTS,
      partition: shownOfficePopulation({
        agents: AGENTS,
        namedAgentIds: new Set(),
      }),
      activityById: new Map(),
      occupancy: new Map(),
      needsCapacity: [],
      placesHad: new Map(),
      atWork: new Set(),
      viewport: { width: 1040, height: 700 },
      previous: null,
      draft: null,
    });
    return { ...planned, signs: [SIGN] };
  }

  it("keeps the very layout for signs that read the same", () => {
    const layout = lettered();

    const next = withOfficeLettering(layout, {
      rooms: layout.rooms,
      signs: [{ ...SIGN, tile: { col: 2, row: 3 }, agentIds: ["a", "a1"] }],
    });

    expect(next).toBe(layout);
  });

  it.each([
    { field: "width", sign: { ...SIGN, widthTiles: 5 } },
    { field: "column", sign: { ...SIGN, tile: { col: 3, row: 3 } } },
    { field: "row", sign: { ...SIGN, tile: { col: 2, row: 4 } } },
    { field: "board beside it", sign: { ...SIGN, boardTiles: 1 } },
    { field: "people counted", sign: { ...SIGN, seatedAgentIds: ["a"] } },
  ])("takes a sign whose $field alone changed", ({ sign }) => {
    const layout = lettered();

    const next = withOfficeLettering(layout, {
      rooms: layout.rooms,
      signs: [sign],
    });

    expect(next).not.toBe(layout);
    expect(next.signs).toEqual([sign]);
  });
});
