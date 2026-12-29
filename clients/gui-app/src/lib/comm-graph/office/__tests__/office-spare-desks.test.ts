import { describe, expect, it } from "vitest";
import { officeAgent } from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import {
  officeHostsNow,
  partitionOfficePopulation,
  type OfficeHostPopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import {
  chooseSpareDesks,
  desksToHave,
  type OfficeDeskNeeds,
  type OfficeDeskLoans,
} from "@/lib/comm-graph/office/office-spare-desks";
import type {
  OfficeAgentInput,
  OfficeDesk,
  OfficeLayout,
  OfficeSeat,
} from "@/lib/comm-graph/office/office-types";

function seat(
  seatId: string,
  at: {
    readonly col: number;
    readonly row: number;
    readonly floorIndex: number;
  },
  roomId: string | null,
  hostId: string | null,
): OfficeSeat {
  return {
    seatId,
    kind: "desk",
    deskTile: { col: at.col, row: at.row },
    chairTile: { col: at.col, row: at.row + 1 },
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

/** What each building has to have: so many desks, so many of them lettered. */
function needsOf(
  ...buildings: ReadonlyArray<readonly [string, number, number]>
): OfficeDeskNeeds {
  return new Map(
    buildings.map(([building, desks, spareRows]) => [
      building,
      { desks, spareRows },
    ]),
  );
}

interface Office {
  readonly desks: ReadonlyArray<OfficeSeat>;
  readonly holders: ReadonlyArray<OfficeDesk>;
  readonly partition: OfficePopulation;
  readonly loans: OfficeDeskLoans;
}

function chosen(office: Office, needs: OfficeDeskNeeds) {
  const spare = chooseSpareDesks(layoutWith(office.holders), office.partition, {
    desks: office.desks,
    loans: office.loans,
    needs,
    buildingOf: (desk) => desk.hostId,
    isBeside: (desk, peopled) => peopled.has(desk.roomId),
    middleOf: () => 5,
  });
  return {
    seats: [...spare.seatIds],
    lettered: [...spare.letteredSeatIds].sort(),
    isShort: spare.isShort,
  };
}

describe("the desks that stand empty", () => {
  const at = (col: number) => ({ col, row: 2, floorIndex: 0 });
  const quietLate = seat("quiet-late", at(2), "quiet-room", "one");
  const quietEarly = seat("quiet-early", at(4), "quiet-room", "one");
  const beside = seat("beside", at(6), "busy-room", "one");
  const held = seat("held", at(8), "busy-room", "one");
  const office: Office = {
    desks: [quietLate, quietEarly, beside, held],
    holders: [{ ...held, agentId: "h" }],
    partition: population(["h"], ["h"]),
    loans: { lent: new Map(), owed: new Map() },
  };

  it("takes those beside somebody first, then the others in the order given, less the people at a desk", () => {
    expect(chosen(office, needsOf(["one", 2, 0])).seats).toEqual(["beside"]);
    expect(chosen(office, needsOf(["one", 3, 0])).seats).toEqual([
      "beside",
      "quiet-late",
    ]);
  });

  it("counts a desk that is lent like one with its holder at it", () => {
    const lent: Office = {
      ...office,
      loans: { lent: new Map([["quiet-early", "held"]]), owed: new Map() },
    };

    expect(chosen(lent, needsOf(["one", 2, 0])).seats).toEqual([]);
    expect(chosen(lent, needsOf(["one", 3, 0])).seats).toEqual(["beside"]);
  });

  it("takes one that was just left where the desks still borrowed are not enough", () => {
    const left = seat("left", at(10), "quiet-room", "one");
    const stillOne = seat("still-one", at(12), "quiet-room", "one");
    const stillTwo = seat("still-two", at(14), "quiet-room", "one");
    const lent: Office = {
      ...office,
      desks: [beside, left, stillOne, stillTwo, held],
      loans: {
        lent: new Map([
          ["left", "releasing"],
          ["still-one", "held"],
          ["still-two", "held"],
        ]),
        owed: new Map(),
      },
    };

    expect(chosen(lent, needsOf(["one", 3, 3])).seats).toEqual([]);
    const all = chosen(lent, needsOf(["one", 4, 3]));
    expect(all.seats).toEqual(["left"]);
    expect(all.lettered).toEqual(["left"]);
  });

  it("counts the desk of somebody known and not shown as free as any", () => {
    const hidden = { ...office, partition: population(["h"], []) };

    expect(chosen(hidden, needsOf(["one", 4, 0])).seats).toEqual([
      "quiet-late",
      "quiet-early",
      "beside",
      "held",
    ]);
  });

  it("draws none in a building that the needs do not name, and counts each building for itself", () => {
    const other = seat("other", at(10), null, "two");
    const two = { ...office, desks: [...office.desks, other] };

    expect(chosen(two, needsOf(["two", 1, 0])).seats).toEqual(["other"]);
    expect(chosen(two, needsOf(["one", 2, 0])).seats).toEqual(["beside"]);
  });

  it("is short only where a building has fewer desks than it needs, the held ones counted", () => {
    const other = seat("other", at(10), null, "two");
    const two = { ...office, desks: [...office.desks, other] };

    expect(chosen(two, needsOf(["one", 4, 0], ["two", 1, 0])).isShort).toBe(
      false,
    );
    expect(chosen(two, needsOf(["one", 5, 0], ["two", 1, 0])).isShort).toBe(
      true,
    );
    expect(chosen(two, needsOf(["one", 4, 0], ["two", 2, 0])).isShort).toBe(
      true,
    );
  });
});

describe("the empty desks that say reserve", () => {
  /** A desk of a row; `a` is a row of six, `b` of two, `c` of one. */
  function inRow(row: "a" | "b" | "c", col: number): OfficeSeat {
    const where = {
      a: { row: 2, floorIndex: 0 },
      b: { row: 6, floorIndex: 0 },
      c: { row: 2, floorIndex: 1 },
    }[row];
    return seat(`${row}${col}`, { ...where, col }, null, "one");
  }
  const rows: Office = {
    desks: [
      inRow("c", 12),
      inRow("b", 4),
      inRow("b", 2),
      ...[12, 10, 8, 6, 4, 2].map((col) => inRow("a", col)),
    ],
    holders: [],
    partition: population([], []),
    loans: { lent: new Map(), owed: new Map() },
  };

  it.each([
    { words: 1, lettered: ["a4"] },
    { words: 2, lettered: ["a4", "b4"] },
    { words: 3, lettered: ["a4", "b4", "c12"] },
    { words: 4, lettered: ["a12", "a4", "b4", "c12"] },
    { words: 5, lettered: ["a12", "a4", "b2", "b4", "c12"] },
    { words: 6, lettered: ["a12", "a4", "a8", "b2", "b4", "c12"] },
  ])(
    "gives $words of them: one a row before a second, from the row with the most free desks, first nearest its middle and then farthest from those that have them",
    ({ words, lettered }) => {
      expect(chosen(rows, needsOf(["one", 9, words])).lettered).toEqual(
        lettered,
      );
    },
  );

  it("never gives more than there are desks", () => {
    expect(chosen(rows, needsOf(["one", 9, 20])).lettered).toHaveLength(9);
  });

  it.each([
    { state: "held" as const, lettered: ["a6", "b2", "c12"] },
    { state: "releasing" as const, lettered: ["a12", "a4", "b2", "b4", "c12"] },
  ])(
    "letters a lent desk only once its borrower has left it: $state",
    (row) => {
      const lent: Office = {
        ...rows,
        loans: {
          lent: new Map([
            ["a4", row.state],
            ["b4", row.state],
          ]),
          owed: new Map(),
        },
      };
      const { lettered } = chosen(
        lent,
        needsOf(["one", 9, row.lettered.length]),
      );

      expect(lettered).toEqual(row.lettered);
    },
  );

  /** The rows with `a4` just left, and `owed` of each computer's people. */
  function justLeftA4(owed: ReadonlyArray<readonly [string, number]>): Office {
    return {
      ...rows,
      loans: {
        lent: new Map([["a4", "releasing"]]),
        owed: new Map(owed),
      },
    };
  }

  it("says nothing at the desk just left when it is owed, and words the others as if it were not there", () => {
    const without = {
      ...rows,
      desks: rows.desks.filter((desk) => desk.seatId !== "a4"),
    };

    const owed = chosen(justLeftA4([["one", 1]]), needsOf(["one", 9, 3]));

    expect(owed.lettered).toEqual(
      chosen(without, needsOf(["one", 8, 3])).lettered,
    );
  });

  it("says nothing anywhere when more are owed than there are free desks", () => {
    const owed = chosen(justLeftA4([["one", 12]]), needsOf(["one", 9, 3]));

    expect(owed.lettered).toEqual([]);
  });

  it("draws the same desks where there is one to spare anyway, owed or not", () => {
    const needs = needsOf(["one", 5, 3]);

    const owed = chosen(justLeftA4([["one", 1]]), needs);

    expect(owed.seats).toEqual(chosen(justLeftA4([]), needs).seats);
  });

  it("draws an owed desk, without words, where the desks needed are all taken", () => {
    const full = (owed: number): Office => ({
      ...rows,
      loans: {
        lent: new Map([
          ["a4", "releasing"],
          ["b4", "held"],
          ["c12", "held"],
        ]),
        owed: new Map([["one", owed]]),
      },
    });
    const needs = needsOf(["one", 2, 3]);

    const none = chosen(full(0), needs);
    const one = chosen(full(1), needs);

    expect(none.seats).toEqual([]);
    expect(one.seats).toEqual(["a4"]);
    expect(one.lettered).toEqual([]);
    expect([none.isShort, one.isShort]).toEqual([false, false]);
  });

  it("takes no word from a computer that owes nobody", () => {
    const other = seat("other", { col: 4, row: 2, floorIndex: 2 }, null, "two");
    const office = justLeftA4([["one", 9]]);
    const two = { ...office, desks: [...office.desks, other] };

    expect(chosen(two, needsOf(["one", 9, 1], ["two", 1, 1])).lettered).toEqual(
      ["other"],
    );
  });

  it("gives each building its own number", () => {
    const other = seat("other", { col: 4, row: 2, floorIndex: 2 }, null, "two");
    const two = { ...rows, desks: [...rows.desks, other] };

    expect(chosen(two, needsOf(["one", 9, 1], ["two", 1, 1])).lettered).toEqual(
      ["a4", "other"],
    );
  });
});

describe("the desks each building has to have", () => {
  const agents: ReadonlyArray<OfficeAgentInput> = [
    officeAgent({ id: "lead", hostId: "one", createdAt: 1 }),
    officeAgent({
      id: "member",
      hostId: "one",
      parentId: "lead",
      createdAt: 2,
    }),
    officeAgent({
      id: "report",
      hostId: "one",
      parentId: "lead",
      createdAt: 3,
    }),
    officeAgent({ id: "solo", hostId: "one", createdAt: 4 }),
    officeAgent({ id: "away", hostId: "two", createdAt: 5 }),
  ];
  function partitionShowing(shown: ReadonlyArray<string>): OfficePopulation {
    const everybody = new Set(agents.map((one) => one.id));
    return partitionOfficePopulation({
      agents,
      shownAgentIds: new Set(shown),
      namedAgentIds: everybody,
      aheadAgentIds: everybody,
    });
  }
  /** Who is on the books of each building, by its computer. */
  function idsByHost(hosts: ReadonlyArray<OfficeHostPopulation>) {
    return hosts.map((host) => [
      host.hostId,
      [
        ...host.teams.flatMap((team) => team.memberAgentIds),
        ...host.solos.map((member) => member.agentId),
        ...(host.hqAgentId === null ? [] : [host.hqAgentId]),
      ].sort(),
    ]);
  }

  it("is the larger of the office for whoever is here and the one with everybody still to come, building by building", () => {
    const partition = partitionShowing(["lead", "member", "away"]);
    const desks = desksToHave(partition, (hosts) =>
      hosts === partition.hosts
        ? needsOf(["one", 3, 0], ["two", 1, 0])
        : needsOf(["one", 2, 0], ["two", 5, 0]),
    );

    expect(desks).toEqual(
      new Map([
        ["one", 3],
        ["two", 5],
      ]),
    );
  });

  it("takes the buildings as they are when everybody is shown", () => {
    const partition = partitionShowing(agents.map((one) => one.id));

    expect(officeHostsNow(partition)).toBe(partition.hosts);
  });

  it("leaves out whoever is still to come, and a building only they are in", () => {
    const now = officeHostsNow(partitionShowing(["lead", "member", "solo"]));

    expect(idsByHost(now)).toEqual([["one", ["lead", "member", "solo"]]]);
  });
});
