import { describe, expect, it } from "vitest";
import { layoutOffice } from "@/lib/comm-graph/office/office-layout";
import { findOfficePath } from "@/lib/comm-graph/office/office-path";
import type {
  OfficeAgentInput,
  OfficeAppearance,
  OfficeErrandSpot,
  OfficeFloor,
  OfficeLayout,
  OfficeRoom,
  OfficeTilePos,
  OfficeTileRect,
} from "@/lib/comm-graph/office/office-types";

const APPEARANCE: OfficeAppearance = {
  skin: "#e0b08a",
  hair: "#3a2a1a",
  hairStyle: 0,
  shirt: "#3b6fd6",
  pants: "#22262b",
  accent: "#7fd6ff",
};

function agent(
  overrides: Partial<OfficeAgentInput> & { readonly id: string },
): OfficeAgentInput {
  return {
    name: overrides.id,
    kind: "chat",
    hostId: null,
    archivedAt: null,
    modelTier: "medium",
    harnessId: null,
    model: null,
    parentId: null,
    archived: false,
    createdAt: 0,
    appearance: APPEARANCE,
    ...overrides,
  };
}

function floorOfRow(layout: OfficeLayout, row: number): OfficeFloor {
  const found = layout.floors.find(
    (floor) =>
      row >= floor.bounds.row && row < floor.bounds.row + floor.bounds.rows,
  );
  if (found === undefined) throw new Error(`no floor at row ${row}`);
  return found;
}

function deskColumns(layout: OfficeLayout): ReadonlyArray<string> {
  return Array.from(layout.desks.keys());
}

function tileOf(layout: OfficeLayout, agentId: string): OfficeTilePos {
  const desk = layout.desks.get(agentId);
  if (desk === undefined) throw new Error(`no desk for ${agentId}`);
  return desk.deskTile;
}

/** Where a desk was PUT, with none of the identity a seat also carries. */
interface DeskPlacement {
  readonly deskTile: OfficeTilePos;
  readonly chairTile: OfficeTilePos;
  readonly manager: boolean;
}

function deskGeometry(
  layout: OfficeLayout,
): ReadonlyMap<string, DeskPlacement> {
  return new Map(
    Array.from(layout.desks, ([agentId, desk]) => [
      agentId,
      {
        deskTile: desk.deskTile,
        chairTile: desk.chairTile,
        manager: desk.manager,
      },
    ]),
  );
}

function roomOf(layout: OfficeLayout, rootAgentId: string): OfficeRoom {
  const room = layout.rooms.find(
    (candidate) => candidate.rootAgentId === rootAgentId,
  );
  if (room === undefined) throw new Error(`no cabin for ${rootAgentId}`);
  return room;
}

function within(bounds: OfficeTileRect, tile: OfficeTilePos): boolean {
  return (
    tile.col >= bounds.col &&
    tile.col < bounds.col + bounds.cols &&
    tile.row >= bounds.row &&
    tile.row < bounds.row + bounds.rows
  );
}

/** Every tile of a rectangle's own wall ring, in a stable order. */
function wallRingTiles(bounds: OfficeTileRect): ReadonlyArray<OfficeTilePos> {
  const right = bounds.col + bounds.cols - 1;
  const bottom = bounds.row + bounds.rows - 1;
  const tiles: OfficeTilePos[] = [];
  for (let col = bounds.col; col <= right; col += 1) {
    tiles.push({ col, row: bounds.row });
    tiles.push({ col, row: bottom });
  }
  for (let row = bounds.row + 1; row < bottom; row += 1) {
    tiles.push({ col: bounds.col, row });
    tiles.push({ col: right, row });
  }
  return tiles;
}

describe("layoutOffice", () => {
  it("renders a minimal room with a door and no desks when empty", () => {
    const layout = layoutOffice([], null);

    expect(layout.cols).toBe(8);
    expect(layout.rows).toBe(6);
    expect(layout.desks.size).toBe(0);
    expect(layout.rooms).toEqual([]);
    expect(layout.doorTile).toEqual({ col: 3, row: 5 });
    expect(layout.lobbyTile).toEqual({ col: 3, row: 4 });
    expect(layout.walkable[layout.doorTile.row][layout.doorTile.col]).toBe(
      true,
    );
    expect(layout.walkable[layout.lobbyTile.row][layout.lobbyTile.col]).toBe(
      true,
    );
  });

  it("seats a family contiguously and gives only the root a plant", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root-a", createdAt: 1 }),
        agent({ id: "child-1", parentId: "root-a", createdAt: 2 }),
        agent({ id: "child-2", parentId: "root-a", createdAt: 3 }),
        agent({ id: "root-b", createdAt: 4 }),
      ],
      null,
    );

    // Root, then its subtree, then the next root - never interleaved.
    expect(deskColumns(layout)).toEqual([
      "root-a",
      "child-1",
      "child-2",
      "root-b",
    ]);
    expect(layout.desks.get("root-a")?.manager).toBe(true);
    expect(layout.desks.get("root-b")?.manager).toBe(true);
    expect(layout.desks.get("child-1")?.manager).toBe(false);
    expect(layout.desks.get("child-2")?.manager).toBe(false);

    const plants = layout.props
      .filter((prop) => prop.sprite.name === "plant")
      .map((prop) => prop.tile);
    const rootA = tileOf(layout, "root-a");
    const rootB = tileOf(layout, "root-b");
    expect(plants).toEqual([
      { col: rootA.col + 2, row: rootA.row },
      { col: rootB.col + 2, row: rootB.row },
    ]);
  });

  it("keeps every slot the same width whether or not it holds a plant", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root", createdAt: 1 }),
        agent({ id: "child-a", parentId: "root", createdAt: 2 }),
        agent({ id: "child-b", parentId: "root", createdAt: 3 }),
      ],
      null,
    );

    // Two siblings side by side sit exactly one slot plus one gap apart. A
    // manager-only widening would make a desk's column depend on how many
    // managers precede it, so promoting one agent would shuffle the floor.
    const first = tileOf(layout, "child-a");
    const second = tileOf(layout, "child-b");
    expect(second.row).toBe(first.row);
    expect(second.col - first.col).toBe(6);
    // ...and the lead's own plant does not push its children sideways: they
    // start at its own column, one band below it.
    expect(first.col).toBe(tileOf(layout, "root").col);
    expect(first.row).toBeGreaterThan(tileOf(layout, "root").row);
  });

  it("is a pure function of the set, not of the input array's order", () => {
    const agents = [
      agent({ id: "root", createdAt: 1 }),
      agent({ id: "child-b", parentId: "root", createdAt: 3 }),
      agent({ id: "child-a", parentId: "root", createdAt: 2 }),
    ];

    const forward = layoutOffice(agents, null);
    const reversed = layoutOffice([...agents].reverse(), null);

    expect(deskColumns(reversed)).toEqual(deskColumns(forward));
    expect(reversed.desks).toEqual(forward.desks);
    expect(reversed.props).toEqual(forward.props);
    expect(reversed.walkable).toEqual(forward.walkable);
  });

  it("appends a newer agent without moving the desks already placed", () => {
    const existing = [1, 2, 3, 4, 5].map((index) =>
      agent({ id: `agent-${index}`, createdAt: index }),
    );
    const before = layoutOffice(existing, null);
    const after = layoutOffice(
      [...existing, agent({ id: "agent-6", createdAt: 6 })],
      null,
    );

    expect(after.cols).toBe(before.cols);
    expect(after.rows).toBe(before.rows);
    for (const existingAgent of existing) {
      expect(after.desks.get(existingAgent.id)).toEqual(
        before.desks.get(existingAgent.id),
      );
    }
  });

  it("blocks desks, chairs and props but leaves the door and rug open", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root", createdAt: 1 }),
        agent({ id: "child", parentId: "root", createdAt: 2 }),
      ],
      null,
    );

    for (const desk of layout.desks.values()) {
      expect(layout.walkable[desk.deskTile.row][desk.deskTile.col]).toBe(false);
      expect(layout.walkable[desk.deskTile.row][desk.deskTile.col + 1]).toBe(
        false,
      );
      // Blocked for everyone in the general grid; the path finder grants the
      // owning agent its exception by always allowing its own goal.
      expect(layout.walkable[desk.chairTile.row][desk.chairTile.col]).toBe(
        false,
      );
    }
    // Furniture blocks; the lobby rug and the things a character gets ON do
    // not. A sleeping bag, an armchair and a treadmill each ARE their errand
    // spot, so a grid that called them solid would put the spot behind a wall,
    // and a bed and a lounge chair are the civic seats an agent is IN - their
    // own tile is where the seat book puts its occupant.
    // The archive's door is the one prop that is a WAY THROUGH rather than a
    // thing: an archived agent walks into it, so the tile it stands on is open
    // exactly as the building's own entrance is. The civic SEATS are not in
    // this list at all - a bed and a lounge chair are drawn from
    // `layout.seats` by the painter, so the plan stands up no prop for them.
    const occupiable = new Set([
      "rug",
      "sleep-bag",
      "armchair",
      "treadmill",
      "records-door",
    ]);
    for (const prop of layout.props) {
      const walkable = layout.walkable[prop.tile.row][prop.tile.col];
      expect(walkable, prop.sprite.name).toBe(occupiable.has(prop.sprite.name));
    }
    expect(layout.walkable[layout.doorTile.row][layout.doorTile.col]).toBe(
      true,
    );
    expect(layout.walkable[0][0]).toBe(false);
    expect(layout.walkable[1][1]).toBe(false);
  });

  it("mounts the whiteboard and windows on the wall face", () => {
    const layout = layoutOffice([agent({ id: "solo", createdAt: 1 })], null);

    const mounted = layout.props.filter(
      (prop) =>
        prop.sprite.name === "whiteboard" || prop.sprite.name === "window",
    );
    expect(mounted.length).toBeGreaterThan(1);
    for (const prop of mounted) expect(prop.tile.row).toBe(1);
    expect(
      layout.props.some((prop) => prop.sprite.name === "coffee-machine"),
    ).toBe(true);
  });

  it("gives every root a cabin and keeps its whole subtree inside it", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root-a", createdAt: 1 }),
        agent({ id: "child-a", parentId: "root-a", createdAt: 2 }),
        agent({ id: "grandchild-a", parentId: "child-a", createdAt: 3 }),
        agent({ id: "root-b", createdAt: 4 }),
        agent({ id: "child-b", parentId: "root-b", createdAt: 5 }),
      ],
      null,
    );

    expect(layout.rooms.map((room) => room.rootAgentId)).toEqual([
      "root-a",
      "root-b",
    ]);

    const familyA = ["root-a", "child-a", "grandchild-a"];
    const familyB = ["root-b", "child-b"];
    const boundsA = roomOf(layout, "root-a").bounds;
    const boundsB = roomOf(layout, "root-b").bounds;
    for (const id of familyA) {
      expect(within(boundsA, tileOf(layout, id)), id).toBe(true);
      expect(within(boundsB, tileOf(layout, id)), id).toBe(false);
    }
    for (const id of familyB) {
      expect(within(boundsB, tileOf(layout, id)), id).toBe(true);
      expect(within(boundsA, tileOf(layout, id)), id).toBe(false);
    }
    // Only the cabin's own root manages it, however deep the lineage runs.
    expect(layout.desks.get("child-a")?.manager).toBe(false);
    expect(layout.desks.get("grandchild-a")?.manager).toBe(false);
    expect(layout.desks.get("root-b")?.manager).toBe(true);
  });

  it("signs each cabin's wall face and opens a door in its bottom wall", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root-a", createdAt: 1 }),
        agent({ id: "child-a", parentId: "root-a", createdAt: 2 }),
        agent({ id: "root-b", createdAt: 3 }),
      ],
      null,
    );

    for (const room of layout.rooms) {
      const { col, row, cols, rows } = room.bounds;
      // The sign hangs on the wall FACE - the row under the cap, the same row
      // the building mounts its own fittings on.
      expect(room.signTile.row).toBe(row + 1);
      expect(room.signTile.col).toBe(col + 1);
      // ...and its two tiles stay on that wall.
      expect(room.signTile.col + 1).toBeLessThan(col + cols);

      expect(room.doorTile.row).toBe(row + rows - 1);
      expect(room.doorTile.col).toBeGreaterThan(col);
      expect(room.doorTile.col).toBeLessThan(col + cols - 1);
      expect(layout.walkable[room.doorTile.row][room.doorTile.col]).toBe(true);

      // Everything else on that bottom wall is wall.
      for (let scan = col; scan < col + cols; scan += 1) {
        if (scan === room.doorTile.col) continue;
        expect(layout.walkable[row + rows - 1][scan]).toBe(false);
      }
      expect(layout.walkable[row][col]).toBe(false);
      expect(layout.walkable[row + 1][col]).toBe(false);
    }
  });

  it("routes the lobby to every cabin door and every chair", () => {
    const agents = [
      agent({ id: "root-a", createdAt: 1 }),
      agent({ id: "child-a1", parentId: "root-a", createdAt: 2 }),
      agent({ id: "child-a2", parentId: "root-a", createdAt: 3 }),
      agent({ id: "child-a3", parentId: "root-a", createdAt: 4 }),
      agent({ id: "root-b", createdAt: 5 }),
      agent({ id: "child-b1", parentId: "root-b", createdAt: 6 }),
      agent({ id: "root-c", createdAt: 7 }),
    ];
    const layout = layoutOffice(agents, null);

    // A cabin nobody can reach is a cabin nobody can be seated in, so this is
    // the invariant the corridor row under the lowest band exists for.
    for (const room of layout.rooms) {
      const floor = floorOfRow(layout, room.bounds.row);
      expect(
        findOfficePath(layout, floor.lobbyTile, room.doorTile),
        `${room.rootAgentId} door unreachable`,
      ).not.toBeNull();
    }
    for (const person of agents) {
      const desk = layout.desks.get(person.id);
      if (desk === undefined) throw new Error(`no desk for ${person.id}`);
      const floor = floorOfRow(layout, desk.deskTile.row);
      expect(
        findOfficePath(layout, floor.doorTile, desk.chairTile),
        `${person.id} chair unreachable`,
      ).not.toBeNull();
    }
  });

  it("nests a pod inside a pod inside the cabin", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root", createdAt: 1 }),
        agent({ id: "lead", parentId: "root", createdAt: 2 }),
        agent({ id: "sub", parentId: "lead", createdAt: 3 }),
        agent({ id: "sub-kid", parentId: "sub", createdAt: 4 }),
      ],
      null,
    );

    const room = layout.rooms[0];
    const pods = new Map(room.pods.map((pod) => [pod.leadAgentId, pod]));
    // A pod per agent that has children, and none for the leaves or the root -
    // the cabin is already the root's own region.
    expect([...pods.keys()].sort()).toEqual(["lead", "sub"]);
    const lead = pods.get("lead");
    const sub = pods.get("sub");
    if (lead === undefined || sub === undefined) throw new Error("no pods");

    expect(lead.depth).toBe(1);
    expect(sub.depth).toBe(2);
    // Strictly inside, outline included: the child's ring has to have a tile of
    // the parent's interior to stand on.
    expect(sub.bounds.col - 1).toBeGreaterThanOrEqual(lead.bounds.col);
    expect(sub.bounds.row - 1).toBeGreaterThanOrEqual(lead.bounds.row);
    expect(sub.bounds.col + sub.bounds.cols).toBeLessThan(
      lead.bounds.col + lead.bounds.cols,
    );
    expect(sub.bounds.row + sub.bounds.rows).toBeLessThan(
      lead.bounds.row + lead.bounds.rows,
    );
    // ...and the outer pod is itself inside the cabin's walls.
    expect(lead.bounds.col - 1).toBeGreaterThan(room.bounds.col);
    expect(lead.bounds.row - 1).toBeGreaterThan(room.bounds.row);

    // Each lead's desk is the top-left of its own pod, and every descendant is
    // inside it.
    expect(tileOf(layout, "lead")).toEqual({
      col: lead.bounds.col,
      row: lead.bounds.row,
    });
    expect(tileOf(layout, "sub")).toEqual({
      col: sub.bounds.col,
      row: sub.bounds.row,
    });
    expect(within(sub.bounds, tileOf(layout, "sub-kid"))).toBe(true);
  });

  it("seals a pod's outline but leaves it one way in", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root", createdAt: 1 }),
        agent({ id: "lead", parentId: "root", createdAt: 2 }),
        agent({ id: "kid-1", parentId: "lead", createdAt: 3 }),
        agent({ id: "kid-2", parentId: "lead", createdAt: 4 }),
      ],
      null,
    );

    const pod = layout.rooms[0].pods[0];
    expect(pod).toBeDefined();
    const { col, row, cols, rows } = pod.bounds;
    const openings: string[] = [];
    for (let scanCol = col - 1; scanCol <= col + cols; scanCol += 1) {
      for (let scanRow = row - 1; scanRow <= row + rows; scanRow += 1) {
        const onRing =
          scanCol === col - 1 ||
          scanCol === col + cols ||
          scanRow === row - 1 ||
          scanRow === row + rows;
        if (!onRing) continue;
        if (layout.walkable[scanRow][scanCol]) {
          openings.push(`${scanCol},${scanRow}`);
        }
      }
    }
    // Exactly one gap. A ring with two is a region with no boundary; a ring
    // with none is a sub-team walled in.
    expect(openings).toHaveLength(1);
    // The plate hangs on the ring itself, so its tile is part of the boundary
    // rather than the way through it.
    expect(openings[0]).not.toBe(`${pod.plateTile.col},${pod.plateTile.row}`);
    expect(pod.plateTile.row).toBe(row - 1);
    expect(pod.plateTile.col).toBe(col - 1);
    expect(layout.walkable[pod.plateTile.row][pod.plateTile.col]).toBe(false);
  });

  it("keeps every chair reachable from its cabin door, however deep the tree", () => {
    // A wide-and-deep shape: pods beside pods, pods inside pods, and leaves at
    // every level. The failure this catches is a desk drawn behind a ring
    // nobody can walk through, which is invisible until someone tries to
    // deliver a message to it.
    const agents: OfficeAgentInput[] = [agent({ id: "root", createdAt: 1 })];
    let createdAt = 1;
    for (let branch = 0; branch < 3; branch += 1) {
      createdAt += 1;
      const lead = `lead-${branch}`;
      agents.push(agent({ id: lead, parentId: "root", createdAt }));
      for (let child = 0; child < 3; child += 1) {
        createdAt += 1;
        const kid = `${lead}-kid-${child}`;
        agents.push(agent({ id: kid, parentId: lead, createdAt }));
        if (child !== 0) continue;
        for (let grand = 0; grand < 2; grand += 1) {
          createdAt += 1;
          agents.push(
            agent({ id: `${kid}-g${grand}`, parentId: kid, createdAt }),
          );
        }
      }
    }
    const layout = layoutOffice(agents, null);
    const room = layout.rooms[0];
    expect(Math.max(...room.pods.map((pod) => pod.depth))).toBeGreaterThan(1);
    // EVERY sub-team keeps its boundary. A pod the door cannot reach inside of
    // is dropped to plain slots, so a missing one here would mean the packing
    // had walled somebody in and the fallback had quietly papered over it -
    // which would still pass the reachability sweep below.
    const parents = new Set(
      agents
        .map((person) => person.parentId)
        .filter((id): id is string => id !== null),
    );
    parents.delete("root");
    expect(room.pods.map((pod) => pod.leadAgentId).sort()).toEqual(
      [...parents].sort(),
    );

    for (const person of agents) {
      const desk = layout.desks.get(person.id);
      if (desk === undefined) throw new Error(`no desk for ${person.id}`);
      expect(
        findOfficePath(layout, room.doorTile, desk.chairTile),
        `${person.id} is walled in`,
      ).not.toBeNull();
    }
  });

  it("never repeats a style across the first three pods under one lead", () => {
    const agents: OfficeAgentInput[] = [agent({ id: "root", createdAt: 1 })];
    let createdAt = 1;
    // Four sub-teams under one lead, each with a child of its own so each earns
    // a pod. Four is past what three styles can keep distinct, which is exactly
    // why the promise is about the first three.
    for (let branch = 0; branch < 4; branch += 1) {
      createdAt += 1;
      const lead = `lead-${branch}`;
      agents.push(agent({ id: lead, parentId: "root", createdAt }));
      createdAt += 1;
      agents.push(agent({ id: `${lead}-kid`, parentId: lead, createdAt }));
    }
    const layout = layoutOffice(agents, null);
    const siblings = layout.rooms[0].pods
      .filter((pod) => pod.depth === 1)
      .map((pod) => pod.style);
    expect(siblings).toHaveLength(4);
    expect(new Set(siblings.slice(0, 3)).size).toBe(3);
  });

  it("alternates a pod's tint from its parent's at every level", () => {
    const agents = [
      agent({ id: "root", createdAt: 1 }),
      agent({ id: "a", parentId: "root", createdAt: 2 }),
      agent({ id: "b", parentId: "a", createdAt: 3 }),
      agent({ id: "c", parentId: "b", createdAt: 4 }),
      agent({ id: "d", parentId: "c", createdAt: 5 }),
    ];
    const layout = layoutOffice(agents, null);
    const byDepth = new Map(
      layout.rooms[0].pods.map((pod) => [pod.depth, pod.tint]),
    );
    expect(byDepth.size).toBeGreaterThan(2);
    for (const [depth, tint] of byDepth) {
      const parent = byDepth.get(depth - 1);
      if (parent === undefined) continue;
      // Nesting is what the tint says. Two tints one inside the other reading
      // the same is a boundary the eye cannot find.
      expect(tint, `depth ${depth}`).not.toBe(parent);
    }
  });

  it("keeps cabin order and membership stable as a family grows", () => {
    const existing = [
      agent({ id: "root-a", createdAt: 1 }),
      agent({ id: "child-a", parentId: "root-a", createdAt: 2 }),
      agent({ id: "root-b", createdAt: 3 }),
      agent({ id: "root-c", createdAt: 4 }),
    ];
    const before = layoutOffice(existing, null);
    const after = layoutOffice(
      [
        ...existing,
        agent({ id: "child-a2", parentId: "root-a", createdAt: 5 }),
      ],
      null,
    );

    // Cabins never reorder: the newcomer joins its family's room, and the rooms
    // are still the same rooms in the same sequence.
    expect(after.rooms.map((room) => room.rootAgentId)).toEqual(
      before.rooms.map((room) => room.rootAgentId),
    );
    // Every OTHER cabin keeps its own shape. It may well slide - a family that
    // grows makes its own room bigger, and the rooms after it tile along - but
    // nothing about those rooms is re-planned.
    for (const id of ["root-b", "root-c"]) {
      const was = roomOf(before, id).bounds;
      const now = roomOf(after, id).bounds;
      expect(now.cols, id).toBe(was.cols);
      expect(now.rows, id).toBe(was.rows);
    }
    // The lead keeps its place at the top-left of its own room, so a family
    // grows DOWNWARD from the person who started it rather than reshuffling
    // around the newcomer.
    const leadBefore = tileOf(before, "root-a");
    const roomBefore = roomOf(before, "root-a").bounds;
    const leadAfter = tileOf(after, "root-a");
    const roomAfter = roomOf(after, "root-a").bounds;
    expect(leadAfter.col - roomAfter.col).toBe(leadBefore.col - roomBefore.col);
    expect(leadAfter.row - roomAfter.row).toBe(leadBefore.row - roomBefore.row);
    for (const id of ["root-a", "child-a", "child-a2"]) {
      expect(
        within(roomOf(after, "root-a").bounds, tileOf(after, id)),
        id,
      ).toBe(true);
    }
  });

  it("never overlaps two cabins, whatever the families look like", () => {
    // Sizes chosen to span every cabin shape: a lone root, a wide one that
    // fills a band, and enough of them to wrap into several bands.
    const agents: OfficeAgentInput[] = [];
    let createdAt = 0;
    for (let family = 0; family < 7; family += 1) {
      createdAt += 1;
      const rootId = `root-${family}`;
      agents.push(agent({ id: rootId, createdAt }));
      for (let child = 0; child < family * 2; child += 1) {
        createdAt += 1;
        agents.push(
          agent({ id: `${rootId}-c${child}`, parentId: rootId, createdAt }),
        );
      }
    }
    const layout = layoutOffice(agents, null);

    // An overlap is invisible in the plan and catastrophic on screen: one
    // cabin's wall ring would be painted straight through the other's floor.
    for (const room of layout.rooms) {
      for (const other of layout.rooms) {
        if (other === room) continue;
        const separated =
          room.bounds.col + room.bounds.cols <= other.bounds.col ||
          other.bounds.col + other.bounds.cols <= room.bounds.col ||
          room.bounds.row + room.bounds.rows <= other.bounds.row ||
          other.bounds.row + other.bounds.rows <= room.bounds.row;
        expect(
          separated,
          `${room.rootAgentId} overlaps ${other.rootAgentId}`,
        ).toBe(true);
      }
      // ...and no cabin may run off the building it stands in.
      expect(room.bounds.col).toBeGreaterThan(0);
      expect(room.bounds.row).toBeGreaterThan(1);
      expect(room.bounds.col + room.bounds.cols).toBeLessThan(layout.cols);
      expect(room.bounds.row + room.bounds.rows).toBeLessThan(layout.rows);
    }
    // Every agent still has a desk, and every desk is inside some cabin.
    expect(layout.desks.size).toBe(agents.length);
    for (const desk of layout.desks.values()) {
      expect(
        layout.rooms.some((room) => within(room.bounds, desk.deskTile)),
        desk.agentId,
      ).toBe(true);
    }
  });

  it("names each cabin after the agent whose room it is", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root-a", name: "Planner", createdAt: 1 }),
        agent({
          id: "child-a",
          name: "Worker",
          parentId: "root-a",
          createdAt: 2,
        }),
      ],
      null,
    );

    expect(layout.rooms).toHaveLength(1);
    expect(layout.rooms[0].name).toBe("Planner");
  });
});

const SINGLE_HOST: ReadonlyArray<OfficeAgentInput> = [
  agent({ id: "root-a", hostId: "host-a", createdAt: 1 }),
  agent({ id: "child-a", hostId: "host-a", parentId: "root-a", createdAt: 2 }),
];
const TWO_HOSTS: ReadonlyArray<OfficeAgentInput> = [
  ...SINGLE_HOST,
  agent({ id: "root-b", hostId: "host-b", createdAt: 3 }),
  agent({ id: "child-b", hostId: "host-b", parentId: "root-b", createdAt: 4 }),
];

describe("layoutOffice floors", () => {
  it("gives a single-host epic exactly one floor and the building's own door", () => {
    const layout = layoutOffice(SINGLE_HOST, null);

    expect(layout.floors).toHaveLength(1);
    expect(layout.floors[0].hostId).toBe("host-a");
    expect(layout.floors[0].doorTile).toEqual(layout.doorTile);
    expect(layout.floors[0].lobbyTile).toEqual(layout.lobbyTile);
    // Nothing to climb to, so nothing to climb.
    expect(layout.floors[0].stairsTile).toBeNull();
  });

  it("keeps a single host's geometry exactly where it always was", () => {
    const hostless = layoutOffice(
      [
        agent({ id: "root-a", createdAt: 1 }),
        agent({ id: "child-a", parentId: "root-a", createdAt: 2 }),
      ],
      null,
    );
    const hosted = layoutOffice(SINGLE_HOST, null);

    // One group is one storey, whether or not that group happens to name a
    // host: grouping must not move a desk.
    expect(hosted.cols).toBe(hostless.cols);
    expect(hosted.rows).toBe(hostless.rows);
    // A desk now carries its host and a seat id derived from it, so the two
    // sets are compared on the placement this case is actually about.
    expect(deskGeometry(hosted)).toEqual(deskGeometry(hostless));
    expect(hosted.doorTile).toEqual(hostless.doorTile);
  });

  it("stacks one floor per host, in host-id order with the hostless last", () => {
    const layout = layoutOffice(
      [...TWO_HOSTS, agent({ id: "legacy", createdAt: 5 })],
      null,
    );

    expect(layout.floors.map((floor) => floor.hostId)).toEqual([
      "host-a",
      "host-b",
      null,
    ]);
    // Each storey sits below the last, sharing exactly one wall row with it.
    for (let index = 1; index < layout.floors.length; index += 1) {
      const above = layout.floors[index - 1];
      expect(layout.floors[index].bounds.row).toBe(
        above.bounds.row + above.bounds.rows - 1,
      );
    }
    // ...and the building is exactly as tall as the stack.
    const last = layout.floors[layout.floors.length - 1];
    expect(layout.rows).toBe(last.bounds.row + last.bounds.rows);
    expect(layout.doorTile).toEqual(layout.floors[0].doorTile);
  });

  it("never lets a walk cross between two floors", () => {
    const layout = layoutOffice(TWO_HOSTS, null);
    expect(layout.floors).toHaveLength(2);

    const deskA = layout.desks.get("root-a");
    const deskB = layout.desks.get("root-b");
    if (deskA === undefined || deskB === undefined) {
      throw new Error("expected a desk on each floor");
    }
    // Messaging is host-local, so there is nothing to walk between - and a
    // route that existed would let a character stroll out of its own epic
    // half.
    expect(findOfficePath(layout, deskA.chairTile, deskB.chairTile)).toBeNull();
    expect(
      findOfficePath(layout, layout.floors[0].lobbyTile, deskB.chairTile),
    ).toBeNull();
    expect(
      findOfficePath(layout, layout.floors[1].lobbyTile, deskA.chairTile),
    ).toBeNull();
  });

  it("routes each floor's own lobby to every cabin on that floor", () => {
    const layout = layoutOffice(TWO_HOSTS, null);

    for (const room of layout.rooms) {
      const floor = floorOfRow(layout, room.bounds.row);
      expect(
        findOfficePath(layout, floor.lobbyTile, room.doorTile),
        `${room.rootAgentId} door unreachable`,
      ).not.toBeNull();
    }
    for (const desk of layout.desks.values()) {
      const floor = floorOfRow(layout, desk.deskTile.row);
      expect(
        findOfficePath(layout, floor.doorTile, desk.chairTile),
        `${desk.agentId} chair unreachable`,
      ).not.toBeNull();
    }
  });

  it("fits every floor with a reception, a queue, a clock and stairs", () => {
    const layout = layoutOffice(TWO_HOSTS, null);

    for (const floor of layout.floors) {
      // The counter stands on the lobby row, left of the door and clear of it.
      expect(floor.receptionTile.row).toBe(floor.lobbyTile.row);
      expect(floor.receptionTile.col + 1).toBeLessThan(floor.doorTile.col);
      expect(
        layout.walkable[floor.receptionTile.row][floor.receptionTile.col],
      ).toBe(false);
      expect(
        layout.walkable[floor.receptionTile.row][floor.receptionTile.col + 1],
      ).toBe(false);

      // The queue is somewhere a person can actually stand, and never in the
      // doorway or on the lobby tile itself.
      expect(floor.receptionQueueTiles.length).toBeGreaterThan(0);
      expect(floor.receptionQueueTiles.length).toBeLessThanOrEqual(6);
      for (const tile of floor.receptionQueueTiles) {
        expect(
          layout.walkable[tile.row][tile.col],
          `${tile.col},${tile.row}`,
        ).toBe(true);
        expect(tile).not.toEqual(floor.doorTile);
        expect(tile).not.toEqual(floor.lobbyTile);
      }

      // The clock hangs on this storey's own wall face, right of the
      // whiteboard, and takes a tile nobody can stand on.
      expect(floor.clockTile.row).toBe(floor.bounds.row + 1);
      expect(floor.clockTile.col).toBeGreaterThan(2);
      expect(layout.walkable[floor.clockTile.row][floor.clockTile.col]).toBe(
        false,
      );

      const stairs = floor.stairsTile;
      if (stairs === null)
        throw new Error("expected stairs on a stacked floor");
      // Two tiles square, decorative, and off-limits in every one of them.
      for (let dCol = 0; dCol < 2; dCol += 1) {
        for (let dRow = 0; dRow < 2; dRow += 1) {
          expect(layout.walkable[stairs.row + dRow][stairs.col + dCol]).toBe(
            false,
          );
        }
      }
    }
    // One clock and one counter per storey, never a shared pair.
    const clocks = layout.props.filter((prop) => prop.sprite.name === "clock");
    const desks = layout.props.filter(
      (prop) => prop.sprite.name === "reception",
    );
    expect(clocks).toHaveLength(layout.floors.length);
    expect(desks).toHaveLength(layout.floors.length);
    // The stairwell is FLOOR, not furniture: the scene paints it, so the plan
    // carries no prop for it.
    expect(layout.props.some((prop) => prop.sprite.name === "stairs")).toBe(
      false,
    );
  });

  it("queues on the bell's side of the counter first", () => {
    const layout = layoutOffice(SINGLE_HOST, null);
    const floor = layout.floors[0];

    // The bell is at the counter's right end, so the nearest slot is the one
    // beside it rather than the one at the far end.
    const nearest = floor.receptionQueueTiles[0];
    expect(nearest.col).toBeGreaterThanOrEqual(floor.receptionTile.col + 1);
  });

  it("splits a family across floors when its members live on two hosts", () => {
    const layout = layoutOffice(
      [
        agent({ id: "root", hostId: "host-a", createdAt: 1 }),
        agent({
          id: "remote-child",
          hostId: "host-b",
          parentId: "root",
          createdAt: 2,
        }),
      ],
      null,
    );

    // A child on another machine cannot sit inside its creator's cabin, so it
    // opens its own room on its own storey.
    expect(layout.floors).toHaveLength(2);
    expect(layout.rooms.map((room) => room.rootAgentId)).toEqual([
      "root",
      "remote-child",
    ]);
    const deskA = layout.desks.get("root");
    const deskB = layout.desks.get("remote-child");
    if (deskA === undefined || deskB === undefined) {
      throw new Error("expected both desks");
    }
    expect(floorOfRow(layout, deskA.deskTile.row).hostId).toBe("host-a");
    expect(floorOfRow(layout, deskB.deskTile.row).hostId).toBe("host-b");
  });

  it("is a pure function of the set on a stacked building too", () => {
    const forward = layoutOffice(TWO_HOSTS, null);
    const reversed = layoutOffice([...TWO_HOSTS].reverse(), null);

    expect(reversed.desks).toEqual(forward.desks);
    expect(reversed.floors).toEqual(forward.floors);
    expect(reversed.walkable).toEqual(forward.walkable);
  });

  it("still gives a single-host layout no stairwell", () => {
    // The stairwell only exists to join storeys, so a building with exactly
    // one has nothing to climb to. A regression that always reserved a
    // stairwell corner would show up here first.
    const layout = layoutOffice(SINGLE_HOST, null);
    expect(layout.floors).toHaveLength(1);
    expect(layout.floors[0].stairsTile).toBeNull();
  });

  it.each(
    // Host A sweeps every count from 1 to 20; host B sweeps 1, 4, 7, ...19 -
    // a coarser stride paired against the finer one so the two storeys rarely
    // land on the same size. The previous amenity packer stacked every room
    // straight down the first (right-hand) column, and on a two-storey
    // building that column's last room could run its own bottom wall right
    // through the stairwell reserved in the lobby's corner - but only at
    // SOME combinations of sizes, never all of them, which is why a sweep
    // catches it and a handful of fixed cases did not.
    Array.from({ length: 20 }, (_, index) => index + 1).map((aCount, index) => {
      const bCounts = [1, 4, 7, 10, 13, 16, 19];
      return { aCount, bCount: bCounts[index % bCounts.length] };
    }),
  )(
    "keeps the stairwell's footprint clear of every amenity ($aCount+$bCount agents)",
    ({ aCount, bCount }) => {
      const hostA = Array.from({ length: aCount }, (_, index) =>
        agent({
          id: `stair-a${index}`,
          hostId: "host-a",
          createdAt: index,
          parentId: index === 0 ? null : "stair-a0",
        }),
      );
      const hostB = Array.from({ length: bCount }, (_, index) =>
        agent({
          id: `stair-b${index}`,
          hostId: "host-b",
          createdAt: 1000 + index,
          parentId: index === 0 ? null : "stair-b0",
        }),
      );
      const layout = layoutOffice([...hostA, ...hostB], null);

      // Two storeys, so both get a stairwell - a `null` here is itself the
      // bug this sweep exists to catch on a multi-floor building.
      expect(layout.floors.length).toBeGreaterThanOrEqual(2);
      for (const floor of layout.floors) {
        const stairs = floor.stairsTile;
        expect(stairs, `no stairs on host ${String(floor.hostId)}`).not.toBe(
          null,
        );
        if (stairs === null) continue;
        const stairsBounds: OfficeTileRect = {
          col: stairs.col,
          row: stairs.row,
          cols: 2,
          rows: 2,
        };
        for (const amenityRoom of floor.amenities) {
          expect(
            overlaps(stairsBounds, amenityRoom.bounds),
            `${amenityRoom.kind} on host ${String(floor.hostId)} overlaps the stairwell`,
          ).toBe(false);
        }
      }
    },
  );

  it("walls a cafeteria into every storey's top-right corner", () => {
    const layout = layoutOffice(TWO_HOSTS, null);

    expect(layout.floors.length).toBeGreaterThan(1);
    for (const floor of layout.floors) {
      const bounds = floor.cafeteria;
      if (bounds === null) throw new Error("expected a cafeteria");
      // Hard against the outer wall on the right, and starting on the first
      // interior row - the corner, not merely somewhere on the right.
      expect(bounds.col + bounds.cols).toBe(layout.cols - 1);
      expect(bounds.row).toBe(floor.bounds.row + 2);
      expect(bounds.row + bounds.rows).toBeLessThan(
        floor.bounds.row + floor.bounds.rows - 1,
      );

      // Exactly one way in: a break room with two holes in its wall is a
      // corridor, and one with none is a picture of a break room.
      const openings = wallRingTiles(bounds).filter(
        (tile) => layout.walkable[tile.row][tile.col],
      );
      expect(openings).toHaveLength(1);
      // ...and it opens onto a tile the rest of the floor can stand on.
      const outside = { col: openings[0].col, row: openings[0].row + 1 };
      expect(layout.walkable[outside.row][outside.col]).toBe(true);
    }
  });

  it("moves the coffee machine and the cooler inside the cafeteria", () => {
    const layout = layoutOffice(SINGLE_HOST, null);
    const bounds = layout.floors[0].cafeteria;
    if (bounds === null) throw new Error("expected a cafeteria");

    // The machine used to stand in the open corner. Nothing outside the break
    // room should still be a break-room fixture, or the errand system would be
    // sending people to two different coffees.
    const fixtures = layout.props.filter((prop) =>
      ["coffee-machine", "water-cooler", "vending", "cafe-table"].includes(
        prop.sprite.name,
      ),
    );
    expect(fixtures.length).toBe(5);
    for (const prop of fixtures) {
      expect(within(bounds, prop.tile), prop.sprite.name).toBe(true);
    }
    // The board hangs on the room's own wall FACE, the row under its cap, the
    // way a cabin's sign does.
    const board = layout.props.filter(
      (prop) => prop.sprite.name === "menu-board",
    );
    expect(board).toHaveLength(1);
    expect(board[0].tile.row).toBe(bounds.row + 1);
  });

  it("keeps every errand spot walkable and reachable from every desk", () => {
    const agents = [
      agent({ id: "root-a", createdAt: 1 }),
      agent({ id: "a1", parentId: "root-a", createdAt: 2 }),
      agent({ id: "a2", parentId: "root-a", createdAt: 3 }),
      agent({ id: "root-b", createdAt: 4 }),
      agent({ id: "b1", parentId: "root-b", createdAt: 5 }),
    ];
    const layout = layoutOffice(agents, null);
    const floor = layout.floors[0];
    expect(floor.errandSpots.length).toBeGreaterThan(4);

    const reserved = new Set<string>([
      `${floor.doorTile.col},${floor.doorTile.row}`,
      `${floor.lobbyTile.col},${floor.lobbyTile.row}`,
      ...floor.receptionQueueTiles.map((tile) => `${tile.col},${tile.row}`),
    ]);
    const seen = new Set<string>();
    for (const spot of floor.errandSpots) {
      const key = `${spot.tile.col},${spot.tile.row}`;
      // A spot standing in a wall, on a desk, or in the queue somebody else is
      // waiting in is a character the viewer sees stuck in furniture.
      expect(layout.walkable[spot.tile.row][spot.tile.col], key).toBe(true);
      expect(reserved.has(key), key).toBe(false);
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
      for (const desk of layout.desks.values()) {
        expect(
          findOfficePath(layout, desk.chairTile, spot.tile),
          `${desk.agentId} cannot reach ${key}`,
        ).not.toBeNull();
      }
    }
  });

  it("offers a spread of things to walk to, tables included", () => {
    const layout = layoutOffice(SINGLE_HOST, null);
    const floor = layout.floors[0];
    const kinds = new Set(floor.errandSpots.map((spot) => spot.kind));

    // Typed rather than asserted through `as never`: the point of the list is
    // that it names REAL spot kinds, and a cast is what would let a renamed one
    // sit here forever passing.
    const expected: ReadonlyArray<OfficeErrandSpot["kind"]> = [
      "coffee",
      "cooler",
      "cafe",
      "vending",
      "whiteboard",
      "window",
      "plant",
      "water-plant",
      "sofa",
      "bin",
      "peek",
      "corridor",
    ];
    for (const kind of expected) {
      expect(kinds.has(kind), kind).toBe(true);
    }

    // Two tables, two seats each, and the seats of one table are neighbours so
    // the pair sitting at them can be seen to be together.
    const seats = floor.errandSpots.filter((spot) => spot.kind === "cafe");
    expect(seats).toHaveLength(4);
    expect(seats[0].tile.row).toBe(seats[1].tile.row);
    expect(seats[1].tile.col - seats[0].tile.col).toBe(1);

    // The two cooler spots face each other rather than both facing the cooler:
    // that is what a conversation looks like from above.
    const cooler = floor.errandSpots.filter((spot) => spot.kind === "cooler");
    expect(cooler).toHaveLength(2);
    expect(cooler.map((spot) => spot.facing)).toEqual(["right", "left"]);
    expect(cooler[1].tile.col - cooler[0].tile.col).toBe(1);
  });

  it.each([1, 2])(
    "gives a %i-agent epic a cafeteria rather than a bare corner",
    (count) => {
      // The break room is not a reward for having enough agents. A small epic
      // is exactly where a floor with one lonely fixture reads as broken, so
      // the storey is widened to fit one however few cabins there are.
      const layout = layoutOffice(
        Array.from({ length: count }, (_, index) => agent({ id: `a${index}` })),
        null,
      );

      expect(layout.floors[0].cafeteria).not.toBeNull();
      const coffee = layout.props.filter(
        (prop) => prop.sprite.name === "coffee-machine",
      );
      const board = layout.props.filter(
        (prop) => prop.sprite.name === "menu-board",
      );
      expect(coffee).toHaveLength(1);
      expect(board).toHaveLength(1);
      // The board is what says which of the three fixtures is the coffee, so
      // it has to hang over that one and not merely exist somewhere.
      expect(board[0].tile.col).toBe(coffee[0].tile.col);
      expect(board[0].tile.row).toBe(coffee[0].tile.row - 1);
    },
  );

  it("stands a sofa in the break room with a seat in front of each half", () => {
    const layout = layoutOffice(SINGLE_HOST, null);
    const floor = layout.floors[0];
    const room = floor.cafeteria;
    if (room === null) throw new Error("no cafeteria");

    // Bounded to the room, not merely counted: a floor big enough for a
    // television has a second sofa under it in the game room.
    const sofas = layout.props.filter(
      (prop) =>
        prop.sprite.name === "sofa" &&
        prop.tile.col > room.col &&
        prop.tile.col < room.col + room.cols - 1 &&
        prop.tile.row > room.row &&
        prop.tile.row < room.row + room.rows - 1,
    );
    expect(sofas).toHaveLength(1);
    const sofa = sofas[0].tile;
    // Inside the room's walls, not standing in one of them.
    expect(sofa.col).toBeGreaterThan(room.col);
    expect(sofa.col + 1).toBeLessThan(room.col + room.cols - 1);
    // Two tiles of furniture, and neither is walkable.
    expect(layout.walkable[sofa.row][sofa.col]).toBe(false);
    expect(layout.walkable[sofa.row][sofa.col + 1]).toBe(false);

    // The seats are the aisle tiles directly in front of the sofa's own two
    // tiles, so the row and the columns together are what pick them out.
    const seats = floor.errandSpots.filter(
      (spot) =>
        spot.kind === "sofa" &&
        spot.tile.row === sofa.row + 1 &&
        spot.tile.col >= sofa.col &&
        spot.tile.col <= sofa.col + 1,
    );
    expect(seats).toHaveLength(2);
    for (const seat of seats) {
      // Directly in front of a sofa tile: a seat anywhere else is a character
      // sitting in mid-air beside the furniture.
      expect(seat.tile.col).toBeGreaterThanOrEqual(sofa.col);
      expect(seat.tile.col).toBeLessThanOrEqual(sofa.col + 1);
      expect(seat.facing).toBe("up");
    }
    // Every sofa on the floor is seated the same way, break room or game room.
    const allSeats = floor.errandSpots.filter((spot) => spot.kind === "sofa");
    const allSofas = layout.props.filter((prop) => prop.sprite.name === "sofa");
    expect(allSeats).toHaveLength(allSofas.length * 2);
  });

  it("walls a game room into every storey, with a table and a cabinet", () => {
    const layout = layoutOffice(SINGLE_HOST, null);
    const floor = layout.floors[0];
    const room = floor.gameRoom;
    const cafeteria = floor.cafeteria;
    if (room === null || cafeteria === null) throw new Error("no rooms");

    // Never overlapping the break room. Their WIDTHS are their own: each room
    // is as wide as the fixtures a floor this size gives it.
    expect(room.rows).toBe(cafeteria.rows);
    const apart =
      room.col + room.cols <= cafeteria.col ||
      cafeteria.col + cafeteria.cols <= room.col ||
      room.row + room.rows <= cafeteria.row ||
      cafeteria.row + cafeteria.rows <= room.row;
    expect(apart, "the two rooms overlap").toBe(true);
    // Inside the building, not hanging off its wall.
    expect(room.col).toBeGreaterThan(0);
    expect(room.col + room.cols).toBeLessThanOrEqual(layout.cols);
    expect(room.row + room.rows).toBeLessThan(
      floor.bounds.row + floor.bounds.rows,
    );

    // A two-agent floor gets the two fixtures every game room has. The rest -
    // foosball, darts, chess, the television - are earned; see the scaling
    // table below.
    for (const name of ["pingpong-table", "arcade"]) {
      const inside = layout.props.filter(
        (prop) =>
          prop.sprite.name === name &&
          prop.tile.col > room.col &&
          prop.tile.col < room.col + room.cols - 1 &&
          prop.tile.row > room.row &&
          prop.tile.row < room.row + room.rows - 1,
      );
      expect(inside, name).toHaveLength(1);
      // Furniture: nothing routes through any of it.
      expect(layout.walkable[inside[0].tile.row][inside[0].tile.col]).toBe(
        false,
      );
    }
  });

  it("puts an end spot either side of the table, facing each other", () => {
    const layout = layoutOffice(SINGLE_HOST, null);
    const floor = layout.floors[0];
    const table = layout.props.find(
      (prop) => prop.sprite.name === "pingpong-table",
    );
    if (table === undefined) throw new Error("no table");

    const ends = floor.errandSpots.filter((spot) => spot.kind === "pingpong");
    expect(ends).toHaveLength(2);
    // A rally is two people hitting to each other, so the ends look ACROSS the
    // table rather than at it - the same arrangement the cooler pair uses.
    expect(ends.map((spot) => spot.facing)).toEqual(["right", "left"]);
    expect(ends[0].tile.row).toBe(table.tile.row);
    expect(ends[1].tile.row).toBe(table.tile.row);
    expect(ends[0].tile.col).toBe(table.tile.col - 1);
    expect(ends[1].tile.col).toBe(table.tile.col + 2);
    for (const end of ends) {
      expect(layout.walkable[end.tile.row][end.tile.col]).toBe(true);
    }

    const arcade = floor.errandSpots.filter((spot) => spot.kind === "arcade");
    expect(arcade).toHaveLength(1);
    expect(arcade[0].facing).toBe("up");
  });

  it("names every amenity on its own wall face", () => {
    const layout = layoutOffice(SINGLE_HOST, null);
    const floor = layout.floors[0];
    // The three unconditional rooms, in the order they stack down the columns.
    expect(floor.areaSigns.map((sign) => sign.name)).toEqual([
      "Cafeteria",
      "Game room",
      "Library",
    ]);
    // The list and the signs are two views of the same rooms, never two sets.
    expect(floor.amenities.map((room) => room.name)).toEqual(
      floor.areaSigns.map((sign) => sign.name),
    );

    const board = layout.props.find(
      (prop) => prop.sprite.name === "menu-board",
    );
    if (board === undefined) throw new Error("no menu board");
    for (const room of floor.amenities) {
      // On the room's own wall face, the row a cabin hangs its sign on...
      expect(room.signTile.row).toBe(room.bounds.row + 1);
      expect(room.signTile.col).toBeGreaterThan(room.bounds.col);
      // ...two tiles of it, so the far tile is still inside the room.
      expect(room.signTile.col + 1).toBeLessThan(
        room.bounds.col + room.bounds.cols - 1,
      );
      // ...and never over the menu board, which is already hanging there.
      expect(
        room.signTile.col === board.tile.col ||
          room.signTile.col + 1 === board.tile.col,
      ).toBe(false);
    }
  });

  /**
   * Every walled room the storey's reserved columns hold, in PACKING order.
   *
   * The amenities and the two civic rooms that take a column are packed
   * together into the same columns, so neither list alone describes the
   * stacking any more. A column's rooms all share one right edge - the packer
   * measures each placement from it - so grouping by that edge is what
   * recovers the columns, right-hand one first, each read top to bottom.
   *
   * The help desk and the archive are deliberately left out: one is the
   * reception counter and the other is a door in the outer wall, and neither
   * is packed.
   */
  function columnRooms(floor: OfficeFloor): ReadonlyArray<OfficeTileRect> {
    const packed = [
      ...floor.amenities.map((room) => room.bounds),
      ...floor.civic
        .filter(
          (room) => room.kind === "infirmary" || room.kind === "waiting-room",
        )
        .map((room) => room.bounds),
    ];
    return [...packed].sort((left, right) => {
      const edges = right.col + right.cols - (left.col + left.cols);
      return edges === 0 ? left.row - right.row : edges;
    });
  }

  it("keeps the infirmary on the road beside the stairwell, on the storey the well stands on", () => {
    // THE FIXTURE THE FIRST-COLUMN FALLBACK NEEDS, and the reason no case had
    // reached it: every kerb fixture before this one was single-host, and a
    // single-host Floor has no stairwell, so the first column's foot was never
    // taken and `anchorInfirmaryToRoad`'s multi-storey branch never ran. The
    // same fourteen roots as the packing case below, plus one root on a second
    // host - which buys a stairwell and nothing else.
    const deep = Array.from({ length: 14 }, (_, index) =>
      agent({ id: `deep-${index}`, hostId: "host-a", createdAt: index }),
    );
    const layout = layoutOffice(
      [...deep, agent({ id: "root-b", hostId: "host-b", createdAt: 99 })],
      null,
    );
    const floor = layout.floors[0];
    const stairs = floor.stairsTile;
    if (stairs === null) throw new Error("expected a stairwell on floor 0");
    const infirmary = floor.civic.find((room) => room.kind === "infirmary");
    if (infirmary === undefined) throw new Error("no infirmary");
    const kerb = infirmary.kerbTile;
    if (kerb === null) throw new Error("no infirmary kerb");
    const road = floor.road;
    if (road === null) throw new Error("no road");

    // GEOMETRY, RE-MEASURED. This storey's infirmary used to anchor two rows
    // short of the road - the band the packer reserves so the well cannot cut
    // a room's bottom wall - and `kerbOnRoad` still took its door's column, so
    // the kerb measured 3 while the contract promises 1. It now clears the
    // well SIDEWAYS instead: its right edge steps left by the well's width and
    // it anchors to the last room row like every other column.
    expect(infirmary.bounds.col + infirmary.bounds.cols - 1).toBe(
      stairs.col - 1,
    );
    expect(
      Math.abs(kerb.col - infirmary.doorTile.col) +
        Math.abs(kerb.row - infirmary.doorTile.row),
    ).toBe(1);
    expect(kerb.row).toBe(road.tiles[0].row);

    // The shifted storey still offers a stairs spot, which is what makes the
    // multi-floor errand possible at all. It may be the tile beside the well
    // or - where the infirmary's right wall now covers that candidate - the
    // documented fall-through to the lobby row, which puts the waiting walker
    // on a road tile. That is allowed: road tiles coincide with corridors and
    // the lobby by design, and the road is drawn rather than searched.
    expect(
      floor.errandSpots.filter((spot) => spot.kind === "stairs").length,
    ).toBe(1);

    // THE LANE RUNS END TO END, UNDER THE WELL, and these two assertions exist
    // so nobody later "fixes" that by shortening it. The well's footprint
    // covers the lobby row at its last two columns, so the road's final tiles
    // before the exit are the well's own - deliberate, and argued in
    // `roadAlongLobby`.
    expect(road.tiles.length).toBe(layout.cols);
    expect(road.exitTile.col).toBe(layout.cols - 1);
  });

  it("stacks the column rooms down one column while the storey is deep enough", () => {
    // A tall family: enough cabin bands that every room this floor earns fits
    // one above the other, which is the arrangement that costs no extra width.
    const deep = Array.from({ length: 14 }, (_, index) =>
      agent({ id: `deep-${index}`, createdAt: index }),
    );
    const floor = layoutOffice(deep, null).floors[0];
    expect(floor.amenities.map((room) => room.kind)).toEqual([
      "cafeteria",
      "game",
      "nap",
      "library",
      "garden",
      "gym",
    ]);
    // The civic rooms the columns hold, and the two that cost no column at
    // all: the help desk is the reception counter and the archive is a door.
    expect(floor.civic.map((room) => room.kind)).toEqual([
      "waiting-room",
      "infirmary",
      "help-desk",
      "archive",
    ]);

    const rooms = columnRooms(floor);
    const infirmary = floor.civic.find((room) => room.kind === "infirmary");
    if (infirmary === undefined) throw new Error("no infirmary");

    for (let index = 1; index < rooms.length; index += 1) {
      const above = rooms[index - 1];
      const here = rooms[index];
      // One column: every room's RIGHT edge lines up on the storey's own.
      expect(here.col + here.cols).toBe(above.col + above.cols);
      // GEOMETRY, RE-MEASURED: this asserted a corridor row under EVERY room,
      // `here.row === above.row + above.rows + 1`, and the infirmary now
      // breaks it on purpose - it is dropped to the foot of its column so its
      // door opens onto the road, which leaves corridor above it rather than
      // one row. Measured at 60 where the packed row was 56. Every other pair
      // still follows immediately, which is the thing this case is for.
      if (here.row === infirmary.bounds.row) continue;
      // A corridor row between them, so the upper room's door has somewhere to
      // open onto rather than straight into the lower room's cap.
      expect(here.row).toBe(above.row + above.rows + 1);
    }

    // ...and the infirmary's own rule, which is what it left the stack for: its
    // bottom wall is the last row a room may occupy, so the tile its door opens
    // onto IS the lobby row - the road - and its kerb is one tile from the door
    // rather than one column of road that happens to share its column.
    const road = floor.road;
    if (road === null) throw new Error("no road");
    const doorRow = infirmary.bounds.row + infirmary.bounds.rows - 1;
    expect(infirmary.doorTile.row).toBe(doorRow);
    expect(road.tiles[0].row).toBe(doorRow + 1);
    expect(infirmary.kerbTile).toEqual({
      col: infirmary.doorTile.col,
      row: doorRow + 1,
    });

    // THE HELP DESK'S DOOR AND KERB, the same pairing on the room that owns no
    // column. GEOMETRY, RE-MEASURED: its door was the tile above the counter's
    // LEFT end while its kerb sits past the RIGHT end - the bell end, where
    // the queue forms - which measured Manhattan 3 apart. A civic room's door
    // and kerb are a pair at distance 1 (K2's shared adjacency case asserts
    // exactly that), so the DOOR moved to the bell end and the kerb stayed
    // put. Measured 3 -> 1, unchanged at 1, 2, 6, 12, 40, 309 and 1,000
    // agents. The counter, `receptionTile`, the queue tiles and `queueFacing`
    // are untouched.
    const helpDesk = floor.civic.find((room) => room.kind === "help-desk");
    if (helpDesk === undefined) throw new Error("no help desk");
    const helpKerb = helpDesk.kerbTile;
    if (helpKerb === null) throw new Error("no help-desk kerb");
    expect(helpDesk.doorTile.row).toBe(floor.receptionTile.row - 1);
    // Directly beneath the door, which is what makes the distance 1.
    expect(helpKerb.col).toBe(helpDesk.doorTile.col);
    expect(
      Math.abs(helpKerb.col - helpDesk.doorTile.col) +
        Math.abs(helpKerb.row - helpDesk.doorTile.row),
    ).toBe(1);
    // The bell end is one tile PAST the counter's right edge, so the door is
    // not standing on the counter it serves.
    expect(helpDesk.doorTile.col).toBe(
      helpDesk.bounds.col + helpDesk.bounds.cols,
    );
  });

  it("opens a second room column when the storey runs out of rows", () => {
    // Two agents make a shallow storey, so the rooms cannot all stack: what
    // does not fit under the first column starts a second one beside it.
    const floor = layoutOffice(SINGLE_HOST, null).floors[0];
    const rooms = columnRooms(floor);
    const first = rooms[0];
    // The rightmost column's rooms share one right edge and follow each other
    // down, a corridor row apart.
    const rightEdge = first.col + first.cols;
    const column = rooms.filter((room) => room.col + room.cols === rightEdge);
    expect(column.length).toBeGreaterThan(1);
    for (let index = 1; index < column.length; index += 1) {
      const above = column[index - 1];
      expect(column[index].row).toBe(above.row + above.rows + 1);
    }
    // ...and the rest are in a column of their own, left of the first and
    // clear of it, starting back at the top of the storey.
    const spilled = rooms.filter((room) => room.col + room.cols !== rightEdge);
    expect(spilled.length).toBeGreaterThan(0);
    for (const room of spilled) {
      expect(room.col + room.cols).toBeLessThan(first.col);
    }
    expect(spilled[0].row).toBe(first.row);
  });

  it("gives every cabin a bin with a throwing line under it", () => {
    const agents = [
      agent({ id: "root-a", createdAt: 1 }),
      agent({ id: "a1", parentId: "root-a", createdAt: 2 }),
      agent({ id: "root-b", createdAt: 3 }),
    ];
    const layout = layoutOffice(agents, null);
    const bins = layout.props.filter((prop) => prop.sprite.name === "bin");
    expect(bins).toHaveLength(layout.rooms.length);

    const lines = layout.floors[0].errandSpots.filter(
      (spot) => spot.kind === "bin",
    );
    expect(lines).toHaveLength(bins.length);
    for (const bin of bins) {
      // A bin is furniture, so nothing routes through it...
      expect(layout.walkable[bin.tile.row][bin.tile.col]).toBe(false);
      // ...and it stands in the cabin it belongs to, never in the corridor.
      expect(
        layout.rooms.some(
          (room) =>
            bin.tile.col > room.bounds.col &&
            bin.tile.col < room.bounds.col + room.bounds.cols - 1 &&
            bin.tile.row > room.bounds.row &&
            bin.tile.row < room.bounds.row + room.bounds.rows - 1,
        ),
        `${bin.tile.col},${bin.tile.row}`,
      ).toBe(true);
      const line = lines.find((spot) => spot.tile.col === bin.tile.col);
      expect(line, `no line under ${bin.tile.col}`).toBeDefined();
      if (line === undefined) continue;
      // Standing back from it, looking at it: a throw needs the distance.
      expect(line.tile.row).toBeGreaterThan(bin.tile.row);
      expect(line.facing).toBe("up");
      expect(layout.walkable[line.tile.row][line.tile.col]).toBe(true);
    }
  });

  it("puts a watering spot beside each plant and the looking spot behind it", () => {
    const layout = layoutOffice(SINGLE_HOST, null);
    const spots = layout.floors[0].errandSpots;
    const plants = layout.props.filter((prop) => prop.sprite.name === "plant");
    expect(plants.length).toBeGreaterThan(0);

    for (const plant of plants) {
      const water = spots.find(
        (spot) =>
          spot.kind === "water-plant" && spot.tile.col === plant.tile.col,
      );
      const look = spots.find(
        (spot) => spot.kind === "plant" && spot.tile.col === plant.tile.col,
      );
      // ASSERTED before skipping: a plant with no spots beside it is the bug
      // this test exists to catch, and `continue` alone made the whole loop
      // pass by finding nothing to check.
      expect(
        water,
        `no watering spot beside the plant at ${plant.tile.col}`,
      ).toBeDefined();
      expect(
        look,
        `no looking spot beside the plant at ${plant.tile.col}`,
      ).toBeDefined();
      if (water === undefined || look === undefined) continue;
      // The can has to reach the leaves, so watering happens from the tile
      // touching the plant; standing and looking at it happens from further
      // back, and the two can never be the same tile.
      expect(water.tile.row).toBe(plant.tile.row + 1);
      expect(look.tile.row).toBeGreaterThan(water.tile.row);
    }
    expect(spots.some((spot) => spot.kind === "water-plant")).toBe(true);
  });

  it("opens a peek spot on the corridor outside every cabin door", () => {
    const agents = [
      agent({ id: "root-a", createdAt: 1 }),
      agent({ id: "root-b", createdAt: 2 }),
      agent({ id: "root-c", createdAt: 3 }),
    ];
    const layout = layoutOffice(agents, null);
    const peeks = layout.floors[0].errandSpots.filter(
      (spot) => spot.kind === "peek",
    );
    expect(layout.rooms).toHaveLength(3);
    expect(peeks).toHaveLength(3);

    for (const room of layout.rooms) {
      const outside = peeks.find(
        (spot) =>
          spot.tile.col === room.doorTile.col &&
          spot.tile.row === room.doorTile.row + 1,
      );
      expect(outside, room.rootAgentId).toBeDefined();
      if (outside === undefined) continue;
      // Looking IN through the door it stands under.
      expect(outside.facing).toBe("up");
      expect(layout.walkable[outside.tile.row][outside.tile.col]).toBe(true);
    }
  });

  it("hangs the menu board over the coffee machine on every floor", () => {
    const layout = layoutOffice(
      [
        agent({ id: "a", hostId: "host-a" }),
        agent({ id: "b", hostId: "host-b" }),
      ],
      null,
    );

    expect(layout.floors.length).toBe(2);
    const coffee = layout.props
      .filter((prop) => prop.sprite.name === "coffee-machine")
      .map((prop) => prop.tile);
    const boards = layout.props
      .filter((prop) => prop.sprite.name === "menu-board")
      .map((prop) => prop.tile);
    expect(coffee).toHaveLength(2);
    expect(boards).toHaveLength(2);
    for (const machine of coffee) {
      expect(
        boards.some(
          (board) => board.col === machine.col && board.row === machine.row - 1,
        ),
      ).toBe(true);
    }
  });

  it("falls back to corner fittings on a floor with no room for a cafeteria", () => {
    const layout = layoutOffice([], null);
    const floor = layout.floors[0];

    // The empty building is six by eight; a ten-tile break room would seal it.
    expect(floor.cafeteria).toBeNull();
    expect(floor.amenities).toEqual([]);
    expect(
      layout.props.some((prop) => prop.sprite.name === "coffee-machine"),
    ).toBe(true);
    expect(
      layout.props.some((prop) => prop.sprite.name === "water-cooler"),
    ).toBe(true);
    // ...and there is still somewhere to walk to, so the floor is not dead.
    expect(floor.errandSpots.length).toBeGreaterThan(0);
    for (const spot of floor.errandSpots) {
      expect(layout.walkable[spot.tile.row][spot.tile.col]).toBe(true);
    }
  });
});

/** A floor of `count` unrelated agents - one cabin each, and one storey. */
function crew(count: number): ReadonlyArray<OfficeAgentInput> {
  return Array.from({ length: count }, (_, index) =>
    agent({ id: `a${index}`, createdAt: index }),
  );
}

function propCount(layout: OfficeLayout, name: string): number {
  return layout.props.filter((prop) => prop.sprite.name === name).length;
}

function spotCount(floor: OfficeFloor, kind: string): number {
  return floor.errandSpots.filter((spot) => spot.kind === kind).length;
}

/** Whether two tile rectangles share any tile at all. */
function overlaps(left: OfficeTileRect, right: OfficeTileRect): boolean {
  return !(
    left.col + left.cols <= right.col ||
    right.col + right.cols <= left.col ||
    left.row + left.rows <= right.row ||
    right.row + right.rows <= left.row
  );
}

describe("layoutOffice amenities", () => {
  // The whole point of the round: the floor's facilities are a function of how
  // many people are on it. A room that is always there reads as scenery on a
  // floor of one and as a queue on a floor of twenty.
  it.each([
    { agents: 1, rooms: ["cafeteria", "game", "library"] },
    { agents: 3, rooms: ["cafeteria", "game", "nap", "library"] },
    { agents: 6, rooms: ["cafeteria", "game", "nap", "library", "garden"] },
    {
      agents: 10,
      rooms: ["cafeteria", "game", "nap", "library", "garden", "gym"],
    },
    {
      agents: 20,
      rooms: ["cafeteria", "game", "nap", "library", "garden", "gym"],
    },
  ])("gives a $agents-agent floor $rooms", ({ agents, rooms }) => {
    const floor = layoutOffice(crew(agents), null).floors[0];
    expect(floor.amenities.map((room) => room.kind)).toEqual(rooms);
    // Every one of them is named, on the list and on its sign alike.
    expect(floor.areaSigns.map((sign) => sign.name)).toEqual(
      floor.amenities.map((room) => room.name),
    );
    for (const room of floor.amenities)
      expect(room.name.length).toBeGreaterThan(0);
  });

  it.each([
    {
      agents: 1,
      tables: 2,
      sofas: 1,
      bags: 0,
      chairs: 1,
      benches: 0,
      mills: 0,
    },
    {
      agents: 3,
      tables: 2,
      sofas: 1,
      bags: 2,
      chairs: 1,
      benches: 0,
      mills: 0,
    },
    {
      agents: 6,
      tables: 2,
      sofas: 1,
      bags: 2,
      chairs: 2,
      benches: 2,
      mills: 0,
    },
    {
      agents: 10,
      tables: 4,
      sofas: 2,
      bags: 4,
      chairs: 3,
      benches: 2,
      mills: 2,
    },
    {
      agents: 20,
      tables: 6,
      sofas: 3,
      bags: 6,
      chairs: 4,
      benches: 3,
      mills: 3,
    },
  ])(
    "scales the fixtures of a $agents-agent floor",
    ({ agents, tables, sofas, bags, chairs, benches, mills }) => {
      const layout = layoutOffice(crew(agents), null);

      expect(propCount(layout, "cafe-table")).toBe(tables);
      // The break room's sofas, plus the one under the television once the
      // floor is big enough to have earned it.
      const televisions = propCount(layout, "tv");
      expect(propCount(layout, "sofa")).toBe(sofas + televisions);
      expect(propCount(layout, "sleep-bag")).toBe(bags);
      expect(propCount(layout, "armchair")).toBe(chairs);
      expect(propCount(layout, "bench")).toBe(benches);
      expect(propCount(layout, "treadmill")).toBe(mills);
      // Bookcases and trees only ever come in their own small ranges.
      const cases = propCount(layout, "bookcase");
      expect(cases).toBeGreaterThanOrEqual(3);
      expect(cases).toBeLessThanOrEqual(5);
      if (benches > 0) {
        const trees = propCount(layout, "tree");
        expect(trees).toBeGreaterThanOrEqual(2);
        expect(trees).toBeLessThanOrEqual(4);
      }
    },
  );

  it.each([
    { agents: 2, foosball: 0, chess: 0, television: 0 },
    { agents: 4, foosball: 1, chess: 0, television: 0 },
    { agents: 8, foosball: 1, chess: 1, television: 1 },
  ])(
    "earns the game room's extra tables at $agents agents",
    ({ agents, foosball, chess, television }) => {
      const layout = layoutOffice(crew(agents), null);
      const floor = layout.floors[0];

      // Always: a table and a cabinet. The rest arrive with the population.
      expect(propCount(layout, "pingpong-table")).toBe(1);
      expect(propCount(layout, "arcade")).toBe(1);
      expect(propCount(layout, "foosball")).toBe(foosball);
      expect(propCount(layout, "dartboard")).toBe(foosball);
      expect(propCount(layout, "chess-table")).toBe(chess);
      expect(propCount(layout, "tv")).toBe(television);

      // A two-player table gets a spot on each side; the board gets one line.
      expect(spotCount(floor, "foosball")).toBe(foosball * 2);
      expect(spotCount(floor, "chess")).toBe(chess * 2);
      expect(spotCount(floor, "console")).toBe(television * 2);
      expect(spotCount(floor, "darts")).toBe(foosball);
    },
  );

  it("faces the two sides of every shared table at each other", () => {
    const layout = layoutOffice(crew(8), null);
    const floor = layout.floors[0];

    for (const kind of ["pingpong", "foosball", "chess"]) {
      const sides = floor.errandSpots.filter((spot) => spot.kind === kind);
      expect(sides, kind).toHaveLength(2);
      // The same row, looking ACROSS the table at each other rather than at
      // it: two people playing, not two people watching.
      expect(sides[0].tile.row, kind).toBe(sides[1].tile.row);
      expect(sides[0].tile.col, kind).toBeLessThan(sides[1].tile.col);
      expect(
        sides.map((spot) => spot.facing),
        kind,
      ).toEqual(["right", "left"]);
      for (const side of sides) {
        expect(layout.walkable[side.tile.row][side.tile.col], kind).toBe(true);
      }
    }
  });

  it("stands the darts line back from the board, looking up at it", () => {
    const layout = layoutOffice(crew(4), null);
    const board = layout.props.find((prop) => prop.sprite.name === "dartboard");
    const line = layout.floors[0].errandSpots.find(
      (spot) => spot.kind === "darts",
    );
    if (board === undefined || line === undefined) {
      throw new Error("no board or no line");
    }

    // On the wall face, with the throwing line two rows under it - the same
    // shape as a cabin's bin, so one toss reads like the other.
    expect(line.tile.col).toBe(board.tile.col);
    expect(line.tile.row).toBe(board.tile.row + 2);
    expect(line.facing).toBe("up");
    expect(layout.walkable[line.tile.row][line.tile.col]).toBe(true);
    expect(layout.walkable[board.tile.row][board.tile.col]).toBe(false);
  });

  it("puts the console seats in front of the sofa under the television", () => {
    const layout = layoutOffice(crew(8), null);
    const floor = layout.floors[0];
    const television = layout.props.find((prop) => prop.sprite.name === "tv");
    if (television === undefined) throw new Error("no television");
    const sofa = layout.props.find(
      (prop) =>
        prop.sprite.name === "sofa" &&
        prop.tile.col === television.tile.col &&
        prop.tile.row === television.tile.row + 1,
    );
    expect(sofa, "no sofa under the television").toBeDefined();

    const seats = floor.errandSpots.filter((spot) => spot.kind === "console");
    expect(seats).toHaveLength(2);
    for (const seat of seats) {
      // On the aisle in front of the sofa, looking up at the screen over it.
      expect(seat.tile.row).toBe(television.tile.row + 2);
      expect(seat.tile.col).toBeGreaterThanOrEqual(television.tile.col);
      expect(seat.tile.col).toBeLessThan(television.tile.col + 2);
      expect(seat.facing).toBe("up");
    }
  });

  it("lays the errand spot ON the bag, the armchair and the treadmill", () => {
    const layout = layoutOffice(crew(12), null);
    const floor = layout.floors[0];
    const pairs: ReadonlyArray<{
      readonly kind: string;
      readonly sprite: string;
      readonly facing: string;
    }> = [
      { kind: "nap", sprite: "sleep-bag", facing: "down" },
      { kind: "read", sprite: "armchair", facing: "down" },
      { kind: "treadmill", sprite: "treadmill", facing: "up" },
    ];

    for (const pair of pairs) {
      const tiles = layout.props
        .filter((prop) => prop.sprite.name === pair.sprite)
        .map((prop) => `${prop.tile.col},${prop.tile.row}`);
      const spots = floor.errandSpots.filter((spot) => spot.kind === pair.kind);
      expect(spots.length, pair.kind).toBeGreaterThan(0);
      expect(spots.length, pair.kind).toBe(tiles.length);
      for (const spot of spots) {
        const key = `${spot.tile.col},${spot.tile.row}`;
        // The furniture IS the spot, so its tile has to stay walkable: a grid
        // that called it solid would put the spot behind a wall.
        expect(tiles, `${pair.kind} at ${key}`).toContain(key);
        expect(layout.walkable[spot.tile.row][spot.tile.col], key).toBe(true);
        expect(spot.facing, pair.kind).toBe(pair.facing);
      }
    }
  });

  it("seats a garden bench and leaves room to stand on the grass", () => {
    const layout = layoutOffice(crew(12), null);
    const floor = layout.floors[0];
    const garden = floor.amenities.find((room) => room.kind === "garden");
    if (garden === undefined) throw new Error("no garden");
    const benches = layout.props.filter((prop) => prop.sprite.name === "bench");
    const spots = floor.errandSpots.filter((spot) => spot.kind === "garden");

    // Two seats per bench, plus the places to simply stand among the trees.
    const seatKeys = new Set<string>();
    for (const bench of benches) {
      for (let offset = 0; offset < 2; offset += 1) {
        seatKeys.add(`${bench.tile.col + offset},${bench.tile.row + 1}`);
      }
    }
    const seats = spots.filter((spot) =>
      seatKeys.has(`${spot.tile.col},${spot.tile.row}`),
    );
    expect(seats).toHaveLength(benches.length * 2);
    const strolls = spots.length - seats.length;
    expect(strolls).toBeGreaterThanOrEqual(2);
    expect(strolls).toBeLessThanOrEqual(3);
    for (const spot of spots) {
      // Inside the hedge, never on it, and somewhere a person can stand.
      expect(spot.tile.col).toBeGreaterThan(garden.bounds.col);
      expect(spot.tile.col).toBeLessThan(
        garden.bounds.col + garden.bounds.cols - 1,
      );
      expect(layout.walkable[spot.tile.row][spot.tile.col]).toBe(true);
    }
  });

  it.each([1, 3, 6, 10, 20])(
    "never overlaps a room with a room or a cabin at %i agents",
    (count) => {
      const layout = layoutOffice(crew(count), null);
      const boxes: ReadonlyArray<{
        readonly name: string;
        readonly bounds: OfficeTileRect;
      }> = [
        ...layout.floors.flatMap((floor) =>
          floor.amenities.map((room) => ({
            name: room.kind,
            bounds: room.bounds,
          })),
        ),
        ...layout.rooms.map((room) => ({
          name: room.rootAgentId,
          bounds: room.bounds,
        })),
      ];

      for (let left = 0; left < boxes.length; left += 1) {
        for (let right = left + 1; right < boxes.length; right += 1) {
          expect(
            overlaps(boxes[left].bounds, boxes[right].bounds),
            `${boxes[left].name} overlaps ${boxes[right].name}`,
          ).toBe(false);
        }
      }
      // ...and every one of them is inside the building it belongs to.
      for (const box of boxes) {
        expect(box.bounds.col).toBeGreaterThan(0);
        expect(box.bounds.col + box.bounds.cols).toBeLessThan(layout.cols);
      }
    },
  );

  it.each([1, 3, 6, 10, 20])(
    "keeps every spot walkable and reachable from every desk at %i agents",
    (count) => {
      const layout = layoutOffice(crew(count), null);
      const floor = layout.floors[0];
      const seen = new Set<string>();

      for (const spot of floor.errandSpots) {
        const key = `${spot.tile.col},${spot.tile.row}`;
        expect(layout.walkable[spot.tile.row][spot.tile.col], key).toBe(true);
        // One spot per tile: two agents sent to the same place stand inside
        // each other.
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
        for (const desk of layout.desks.values()) {
          expect(
            findOfficePath(layout, desk.chairTile, spot.tile),
            `${desk.agentId} cannot reach ${spot.kind} at ${key}`,
          ).not.toBeNull();
        }
      }
      // ...and every room can be walked into from the lobby.
      for (const room of floor.amenities) {
        expect(
          findOfficePath(layout, floor.lobbyTile, room.doorTile),
          `${room.kind} door unreachable`,
        ).not.toBeNull();
      }
    },
  );

  it("plans the same amenities however the agent set is ordered", () => {
    const agents = crew(12);
    const forward = layoutOffice(agents, null);
    const reversed = layoutOffice([...agents].reverse(), null);

    expect(reversed.cols).toBe(forward.cols);
    expect(reversed.rows).toBe(forward.rows);
    expect(reversed.floors).toEqual(forward.floors);
    expect(reversed.props).toEqual(forward.props);
    expect(reversed.walkable).toEqual(forward.walkable);
  });

  /**
   * THE TWO STOREYS, AND THE ONE NUMBER BOTH ARE MEASURED AGAINST: the gym's
   * own `GYM_MIN_AGENTS`, which `office-layout.ts` sets at 10.
   *
   * The upper storey's ten IS that threshold, exactly - measured, nine loses
   * the gym and the first assertion below reds. That zero headroom is the
   * point rather than an oversight: the claim is that a storey is sized from
   * ITS OWN agents, and the sharpest way to say it is a floor that only just
   * earns the room over one that plainly does not. What was missing was any
   * statement that it sits on the line, so `GYM_MIN_AGENTS` moving up would
   * red a case about per-storey sizing and read as a sizing bug.
   *
   * The lower storey's four is six under the same threshold, and under
   * `GARDEN_MIN_AGENTS` (6) as well - so it is a floor with neither, and the
   * gym is simply the one this case asks about.
   */
  const GYM_STOREY_AGENTS = 10;
  const NO_GYM_STOREY_AGENTS = 4;

  it("gives every storey of a stacked building its own amenities", () => {
    const layout = layoutOffice(
      [
        ...Array.from({ length: GYM_STOREY_AGENTS }, (_, index) =>
          agent({ id: `a${index}`, hostId: "host-a", createdAt: index }),
        ),
        ...Array.from({ length: NO_GYM_STOREY_AGENTS }, (_, index) =>
          agent({ id: `b${index}`, hostId: "host-b", createdAt: 100 + index }),
        ),
      ],
      null,
    );

    expect(layout.floors).toHaveLength(2);
    // Sized from the agents on THAT storey, not from the building's total: a
    // ten-agent floor over a four-agent one gets a gym and the other does not.
    expect(layout.floors[0].amenities.map((room) => room.kind)).toContain(
      "gym",
    );
    expect(layout.floors[1].amenities.map((room) => room.kind)).not.toContain(
      "gym",
    );
    for (const floor of layout.floors) {
      for (const room of floor.amenities) {
        // Each room stands inside the storey that owns it, walls included.
        expect(room.bounds.row).toBeGreaterThan(floor.bounds.row);
        expect(room.bounds.row + room.bounds.rows).toBeLessThan(
          floor.bounds.row + floor.bounds.rows,
        );
      }
    }
  });
});
