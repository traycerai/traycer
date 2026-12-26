import { describe, expect, it } from "vitest";
import { officeAgent } from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import {
  partitionOfficePopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import {
  chooseSpareDesks,
  nearestTheMiddle,
} from "@/lib/comm-graph/office/office-spare-desks";
import type {
  OfficeDesk,
  OfficeLayout,
  OfficeSeat,
} from "@/lib/comm-graph/office/office-types";

function seat(
  seatId: string,
  at: { readonly col: number; readonly floorIndex: number },
  roomId: string | null,
  hostId: string | null,
): OfficeSeat {
  return {
    seatId,
    kind: "desk",
    deskTile: { col: at.col, row: 2 },
    chairTile: { col: at.col, row: 3 },
    facing: "up",
    hitTiles: { width: 2, height: 2 },
    hitBox: null,
    floorIndex: at.floorIndex,
    roomId,
    hostId,
    manager: false,
    civicRoomId: null,
  };
}

/** A layout with these people at these desks. */
function layoutWith(desks: ReadonlyArray<OfficeDesk>): OfficeLayout {
  return {
    view: "building",
    cols: 16,
    rows: 16,
    desks: new Map(desks.map((desk) => [desk.agentId, desk])),
    seats: new Map(desks.map((desk) => [desk.seatId, desk])),
    signs: [],
    rooms: [],
    floors: [],
    doorTile: { col: 0, row: 0 },
    lobbyTile: { col: 0, row: 1 },
    props: [],
    walkable: [],
    frozen: null,
    shiftFromPrevious: null,
    stable: true,
  };
}

/** Everybody listed has a place; only `shown` are there. */
function population(ids: ReadonlyArray<string>, shown: ReadonlyArray<string>) {
  return partitionOfficePopulation({
    agents: ids.map((id, index) => officeAgent({ id, createdAt: index })),
    shownAgentIds: new Set(shown),
    namedAgentIds: new Set(shown),
    aheadAgentIds: new Set(ids),
  });
}

describe("the desks that stand empty", () => {
  const first = seat("first", { col: 2, floorIndex: 0 }, "quiet-room", "one");
  const second = seat("second", { col: 4, floorIndex: 0 }, "busy-room", "one");
  const third = seat("third", { col: 6, floorIndex: 0 }, "busy-room", "one");
  const held = seat("held", { col: 8, floorIndex: 0 }, "busy-room", "one");
  const desks = [first, second, third, held];
  const layout = layoutWith([{ ...held, agentId: "h" }]);

  function chosen(
    planned: ReadonlyArray<readonly [string | null, number]>,
    partition: OfficePopulation,
  ) {
    return chooseSpareDesks(layout, partition, {
      desks,
      plannedByBuilding: new Map(planned),
      buildingOf: (desk) => desk.hostId,
      isBeside: (desk, peopled) => peopled.has(desk.roomId),
    }).map((desk) => desk.seatId);
  }

  // A holder nothing on screen shows yet keeps the desk, and counts too.
  it.each([
    { holder: "there", shown: ["h"] },
    { holder: "known and not there yet", shown: [] },
  ])(
    "takes those beside somebody first, less the one whose holder is $holder",
    ({ shown }) => {
      expect(chosen([["one", 3]], population(["h"], shown))).toEqual([
        "second",
        "third",
      ]);
      expect(chosen([["one", 4]], population(["h"], shown))).toEqual([
        "second",
        "third",
        "first",
      ]);
    },
  );

  it("counts nobody who has no place", () => {
    expect(chosen([["one", 1]], population([], []))).toEqual(["first"]);
  });

  it("draws none in a building the plan for these people would not have", () => {
    expect(chosen([["other", 4]], population(["h"], ["h"]))).toEqual([]);
  });

  it("letters the desk of each row nearest its middle, the first of two", () => {
    const lower = [second, first, third];
    const upper = seat("upper", { col: 12, floorIndex: 1 }, null, "one");

    expect(nearestTheMiddle([...lower, upper], () => 3)).toEqual(
      new Set(["first", "upper"]),
    );
  });
});
