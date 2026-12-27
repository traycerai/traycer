import { describe, expect, it } from "vitest";
import {
  officePopulationNow,
  partitionOfficePopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { officeAgent } from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import { isOfficeHotStatus } from "@/lib/comm-graph/office/office-status";
import {
  makeTestEpic,
  type OfficeTestEpicShape,
} from "@/lib/comm-graph/office/office-test-epic";
import type { OfficeAgentInput } from "@/lib/comm-graph/office/office-types";

/**
 * `HQ + Σ team members + solos` per host equals that host's agent count, and
 * every agent id appears exactly once across the whole partition. This is the
 * invariant the plans, boards and directory all lean on: two symptoms of one
 * agent counted twice (or not at all) is a bug, never two separate ones.
 */
function hostKeyOf(hostId: string | null): string {
  // Mirrors the partition's own grouping: a named host is prefixed, so the
  // bare word can never be produced by a host id.
  return hostId === null ? "unattributed" : `h:${hostId}`;
}

function assertEveryAgentPlacedExactlyOnce(
  agents: ReadonlyArray<OfficeAgentInput>,
  partition: OfficePopulation,
): void {
  const agentsByHostKey = new Map<string, number>();
  for (const candidate of agents) {
    const key = hostKeyOf(candidate.hostId);
    agentsByHostKey.set(key, (agentsByHostKey.get(key) ?? 0) + 1);
  }

  const seen = new Set<string>();
  for (const host of partition.hosts) {
    const key = hostKeyOf(host.hostId);
    let total = 0;
    if (host.hqAgentId !== null) {
      expect(seen.has(host.hqAgentId)).toBe(false);
      seen.add(host.hqAgentId);
      total += 1;
    }
    for (const team of host.teams) {
      for (const memberId of team.memberAgentIds) {
        expect(seen.has(memberId)).toBe(false);
        seen.add(memberId);
        total += 1;
      }
    }
    for (const solo of host.solos) {
      expect(seen.has(solo.agentId)).toBe(false);
      seen.add(solo.agentId);
      total += 1;
    }
    expect(total).toBe(agentsByHostKey.get(key) ?? 0);
  }
  expect(seen.size).toBe(agents.length);
  assertPlacementsMatchAgentHosts(partition);
  assertPresentLeadsAreInTheirOwnRoster(agents, partition);
}

/**
 * A host's roster only ever lists agents that actually live there.
 *
 * The count check above cannot see this on its own: swapping a member between
 * two hosts of equal size leaves every total intact. That swap is exactly what
 * a team resolved to the wrong building produces.
 */
function assertPlacementsMatchAgentHosts(partition: OfficePopulation): void {
  for (const host of partition.hosts) {
    if (host.hqAgentId !== null) {
      expect(partition.members.get(host.hqAgentId)?.hostId).toBe(host.hostId);
    }
    for (const team of host.teams) {
      for (const memberId of team.memberAgentIds) {
        expect(partition.members.get(memberId)?.hostId).toBe(host.hostId);
      }
    }
    for (const solo of host.solos) {
      expect(solo.hostId).toBe(host.hostId);
    }
  }
}

/**
 * A LEAD THAT IS STILL IN THE EPIC, AND IN THE TEAM'S OWN BUILDING, SITS IN
 * THE TEAM IT LEADS.
 *
 * This has now been broken four separate ways - a team fabricated around a
 * frozen solo, one built from a removed lead's id, one built because an agent
 * merely shared the lead's id, and a returning lead left outside the roster
 * that waited for it - so it is asserted by every case in this file rather
 * than by whichever case happens to remember it.
 *
 * Two absences stay allowed, and neither is this defect. A lead that has left
 * the epic leaves a headless team that keeps its name and its people. A lead
 * that is present in ANOTHER BUILDING cannot be in the roster either, because
 * a roster only ever holds members on the team's own host - it is a stranded
 * solo over there carrying its own team's colour, which the stranding rules
 * and the placement-host check above already cover. What is banned is a team
 * whose lead is standing in the same room and is not in it.
 */
function assertPresentLeadsAreInTheirOwnRoster(
  agents: ReadonlyArray<OfficeAgentInput>,
  partition: OfficePopulation,
): void {
  const present = new Set(agents.map((candidate) => candidate.id));
  for (const host of partition.hosts) {
    for (const team of host.teams) {
      expect(team.memberAgentIds.length).toBeGreaterThan(0);
      if (!present.has(team.leadAgentId)) continue;
      const lead = partition.members.get(team.leadAgentId);
      if (lead === undefined || lead.hostId !== team.hostId) continue;
      expect(team.memberAgentIds).toContain(team.leadAgentId);
    }
  }
}

/**
 * Every case partitions through here, so the placement, placement-host and
 * lead-in-roster invariants run on every partition this file builds.
 */
function partitionVerified(input: {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly namedAgentIds: ReadonlySet<string>;
}): OfficePopulation {
  const result = shownOfficePopulation(input);
  assertEveryAgentPlacedExactlyOnce(input.agents, result);
  return result;
}

/** A partition in which no message names anybody. */
function partitionUnnamed(
  agents: ReadonlyArray<OfficeAgentInput>,
): OfficePopulation {
  return partitionVerified({ agents, namedAgentIds: new Set() });
}

/** A host's teams as `[teamId, roster]`, in the order the host lists them. */
function rostersOf(
  partition: OfficePopulation,
  hostIndex: number,
): ReadonlyArray<readonly [string, ReadonlyArray<string>]> {
  return partition.hosts[hostIndex].teams.map((team) => [
    team.teamId,
    team.memberAgentIds,
  ]);
}

function soloIdsOf(
  partition: OfficePopulation,
  hostIndex: number,
): ReadonlyArray<string> {
  return partition.hosts[hostIndex].solos.map((solo) => solo.agentId);
}

const SHAPES: ReadonlyArray<OfficeTestEpicShape> = [
  "triage",
  "one-team",
  "many-roots",
  "two-hosts",
];

describe("partitionOfficePopulation", () => {
  it.each(SHAPES)(
    "places every agent of the %s shape in exactly one of HQ, one team, or solos",
    (shape) => {
      partitionUnnamed(makeTestEpic(shape, 200, 1).agents);
    },
  );

  // The team count is `min(30, floor((n-1)/7))`, and both sizes are past the
  // cap. Hot and archived are the fixture's own stated rates.
  it.each([
    { n: 309, teams: 30, solos: 224, hot: 27, archived: 12 },
    { n: 1000, teams: 30, solos: 915, hot: 90, archived: 40 },
  ])(
    "gives triage at $n agents an HQ, $teams teams and $solos solos",
    ({ n, teams, solos, hot, archived }) => {
      const epic = makeTestEpic("triage", n, 1);
      const partition = partitionUnnamed(epic.agents);

      expect(partition.hosts).toHaveLength(1);
      expect(partition.hosts[0].hqAgentId).toBe("agent-root");
      expect(partition.hosts[0].teams).toHaveLength(teams);
      expect(partition.hosts[0].solos).toHaveLength(solos);
      expect(
        epic.agents.filter((candidate) =>
          isOfficeHotStatus(epic.statusById.get(candidate.id)),
        ),
      ).toHaveLength(hot);
      expect(
        epic.agents.filter(
          (candidate) => candidate.archived && candidate.archivedAt !== null,
        ),
      ).toHaveLength(archived);
    },
  );

  it("builds the same fixture for the same seed and another for another", () => {
    const first = makeTestEpic("triage", 309, 1);
    const second = makeTestEpic("triage", 309, 1);
    expect(second.agents).toEqual(first.agents);
    expect(second.statusById).toEqual(first.statusById);
    expect(
      partitionUnnamed(makeTestEpic("triage", 309, 2).agents).hosts[0].solos,
    ).toHaveLength(220);
  });

  it("makes the host's first-created true root HQ, its children with children team leads, and its direct leaves solos", () => {
    const partition = partitionUnnamed([
      officeAgent({ id: "later-root", createdAt: 9 }),
      officeAgent({ id: "root", createdAt: 0 }),
      officeAgent({ id: "lead", parentId: "root", createdAt: 1 }),
      officeAgent({ id: "member", parentId: "lead", createdAt: 2 }),
      officeAgent({ id: "grandchild", parentId: "member", createdAt: 3 }),
      officeAgent({ id: "leaf", parentId: "root", createdAt: 4 }),
    ]);

    expect(partition.hosts[0].hqAgentId).toBe("root");
    expect(rostersOf(partition, 0)).toEqual([
      ["lead", ["lead", "member", "grandchild"]],
    ]);
    expect(soloIdsOf(partition, 0)).toEqual(["leaf", "later-root"]);
    expect(partition.classOf("root")).toBe("hq");
    expect(partition.teamOf("root")).toBeNull();
    expect(partition.classOf("grandchild")).toBe("team");
    expect(partition.teamOf("grandchild")?.teamId).toBe("lead");
    expect(partition.classOf("nobody")).toBeNull();
    expect(partition.teamOf("nobody")).toBeNull();
  });

  it("makes a later true root with children the lead of its own team", () => {
    const partition = partitionUnnamed([
      officeAgent({ id: "root", createdAt: 0 }),
      officeAgent({ id: "second", createdAt: 1 }),
      officeAgent({ id: "second-child", parentId: "second", createdAt: 2 }),
    ]);

    expect(partition.hosts[0].hqAgentId).toBe("root");
    expect(rostersOf(partition, 0)).toEqual([
      ["second", ["second", "second-child"]],
    ]);
  });

  it("lists teams in their leads' creation order, each led by its lead, whatever their members' ages", () => {
    const partition = partitionUnnamed([
      officeAgent({ id: "root", createdAt: 0 }),
      officeAgent({ id: "young-lead", parentId: "root", createdAt: 20 }),
      officeAgent({ id: "old-lead", parentId: "root", createdAt: 10 }),
      // Both older than either lead.
      officeAgent({ id: "young-member", parentId: "young-lead", createdAt: 1 }),
      officeAgent({ id: "old-member", parentId: "old-lead", createdAt: 2 }),
    ]);

    expect(rostersOf(partition, 0)).toEqual([
      ["old-lead", ["old-lead", "old-member"]],
      ["young-lead", ["young-lead", "young-member"]],
    ]);
  });

  it("strands a member whose lead is on another host as a solo there, with the team's id", () => {
    const partition = partitionUnnamed([
      officeAgent({ id: "root", hostId: "host-a", createdAt: 0 }),
      officeAgent({
        id: "lead",
        parentId: "root",
        hostId: "host-a",
        createdAt: 1,
      }),
      officeAgent({
        id: "local",
        parentId: "lead",
        hostId: "host-a",
        createdAt: 2,
      }),
      officeAgent({
        id: "away",
        parentId: "lead",
        hostId: "host-b",
        createdAt: 3,
      }),
    ]);

    expect(partition.hosts.map((host) => host.hostId)).toEqual([
      "host-a",
      "host-b",
    ]);
    expect(partition.hosts[1].hqAgentId).toBeNull();
    expect(rostersOf(partition, 0)).toEqual([["lead", ["lead", "local"]]]);
    expect(rostersOf(partition, 1)).toEqual([]);
    expect(soloIdsOf(partition, 1)).toEqual(["away"]);
    expect(partition.members.get("away")?.teamId).toBe("lead");
    expect(partition.teamOf("away")?.memberAgentIds).toEqual(["lead", "local"]);
  });

  it("stacks hosts in id order with the hostless group last", () => {
    const partition = partitionUnnamed([
      officeAgent({ id: "nowhere", hostId: null, createdAt: 0 }),
      officeAgent({ id: "on-b", hostId: "host-b", createdAt: 1 }),
      officeAgent({ id: "on-a", hostId: "host-a", createdAt: 2 }),
    ]);

    expect(
      partition.hosts.map((host) => [host.hostId, host.hqAgentId]),
    ).toEqual([
      ["host-a", "on-a"],
      ["host-b", "on-b"],
      [null, "nowhere"],
    ]);
  });

  it("keeps an orphan and everyone under it out of HQ and out of teams", () => {
    const partition = partitionUnnamed([
      officeAgent({ id: "orphan", parentId: "gone", createdAt: 0 }),
      officeAgent({ id: "orphan-child", parentId: "orphan", createdAt: 1 }),
      officeAgent({
        id: "orphan-grandchild",
        parentId: "orphan-child",
        createdAt: 2,
      }),
      officeAgent({ id: "own-parent", parentId: "own-parent", createdAt: 3 }),
      officeAgent({ id: "own-child", parentId: "own-parent", createdAt: 4 }),
      officeAgent({ id: "root", createdAt: 5 }),
    ]);

    expect(partition.hosts[0].hqAgentId).toBe("root");
    expect(partition.hosts[0].teams).toEqual([]);
    expect(soloIdsOf(partition, 0)).toEqual([
      "orphan",
      "orphan-child",
      "orphan-grandchild",
      "own-parent",
      "own-child",
    ]);
  });

  it("makes solos of a cycle that no root reaches", () => {
    const partition = partitionUnnamed([
      officeAgent({ id: "first", parentId: "second", createdAt: 0 }),
      officeAgent({ id: "second", parentId: "first", createdAt: 1 }),
    ]);

    expect(partition.hosts[0].hqAgentId).toBeNull();
    expect(partition.hosts[0].teams).toEqual([]);
    expect(soloIdsOf(partition, 0)).toEqual(["first", "second"]);
  });

  it("says who a message names, and makes a team live when one of its members is", () => {
    const partition = partitionVerified({
      agents: [
        officeAgent({ id: "root", createdAt: 0 }),
        officeAgent({ id: "talking", parentId: "root", createdAt: 1 }),
        officeAgent({ id: "talker", parentId: "talking", createdAt: 2 }),
        officeAgent({ id: "quiet", parentId: "root", createdAt: 3 }),
        officeAgent({ id: "silent", parentId: "quiet", createdAt: 4 }),
        officeAgent({ id: "leaf", parentId: "root", createdAt: 5 }),
      ],
      namedAgentIds: new Set(["root", "talker", "leaf", "stranger"]),
    });

    expect(
      Array.from(partition.members.values(), (member) => [
        member.agentId,
        member.named,
      ]),
    ).toEqual([
      ["root", true],
      ["talking", false],
      ["talker", true],
      ["quiet", false],
      ["silent", false],
      ["leaf", true],
    ]);
    expect(
      partition.hosts[0].teams.map((team) => [team.teamId, team.live]),
    ).toEqual([
      ["talking", true],
      ["quiet", false],
    ]);
  });

  describe("somebody who is not shown yet", () => {
    function partitionShowing(
      agents: ReadonlyArray<OfficeAgentInput>,
      shownAgentIds: ReadonlyArray<string>,
    ): OfficePopulation {
      return partitionOfficePopulation({
        agents,
        shownAgentIds: new Set(shownAgentIds),
        namedAgentIds: new Set(),
        aheadAgentIds: new Set(),
      });
    }

    function placeOf(partition: OfficePopulation, agentId: string) {
      const member = partition.members.get(agentId);
      return [member?.agentClass, member?.teamId];
    }

    it("makes no shown solo a lead", () => {
      const partition = partitionShowing(
        [
          officeAgent({ id: "root", createdAt: 0 }),
          officeAgent({ id: "alone", parentId: "root", createdAt: 1 }),
          officeAgent({ id: "coming", parentId: "alone", createdAt: 2 }),
        ],
        ["root", "alone"],
      );

      expect(partition.hosts[0].teams).toEqual([]);
      expect(placeOf(partition, "alone")).toEqual(["solo", null]);
      expect(placeOf(partition, "coming")).toEqual(["solo", null]);
    });

    it.each([
      { age: "older", createdAt: 0 },
      { age: "younger", createdAt: 9 },
    ])(
      "does not take the HQ from a shown root when it is $age",
      ({ createdAt }) => {
        const partition = partitionShowing(
          [
            officeAgent({ id: "coming", createdAt }),
            officeAgent({ id: "root", createdAt: 5 }),
          ],
          ["root"],
        );

        expect(partition.hosts[0].hqAgentId).toBe("root");
        expect(placeOf(partition, "coming")).toEqual(["solo", null]);
      },
    );

    it("does not claim an orphan", () => {
      const partition = partitionShowing(
        [
          officeAgent({ id: "root", createdAt: 0 }),
          officeAgent({ id: "coming", parentId: "root", createdAt: 1 }),
          officeAgent({ id: "orphan", parentId: "coming", createdAt: 2 }),
          officeAgent({ id: "under", parentId: "orphan", createdAt: 3 }),
        ],
        ["root", "orphan", "under"],
      );

      expect(partition.hosts[0].teams).toEqual([]);
      expect(placeOf(partition, "orphan")).toEqual(["solo", null]);
      expect(placeOf(partition, "under")).toEqual(["solo", null]);
    });

    it("does not wake a quiet team that it belongs to", () => {
      const partition = partitionOfficePopulation({
        agents: [
          officeAgent({ id: "root", createdAt: 0 }),
          officeAgent({ id: "lead", parentId: "root", createdAt: 1 }),
          officeAgent({ id: "member", parentId: "lead", createdAt: 2 }),
          officeAgent({ id: "coming", parentId: "lead", createdAt: 3 }),
        ],
        shownAgentIds: new Set(["root", "lead", "member"]),
        namedAgentIds: new Set(),
        aheadAgentIds: new Set(["coming"]),
      });

      expect(
        partition.hosts[0].teams.map((team) => [
          team.memberAgentIds,
          team.live,
        ]),
      ).toEqual([[["lead", "member", "coming"], false]]);
    });

    it("is in the team of the nearest shown agent above it, two levels up as well", () => {
      const partition = partitionShowing(
        [
          officeAgent({ id: "root", createdAt: 0 }),
          officeAgent({ id: "lead", parentId: "root", createdAt: 1 }),
          officeAgent({ id: "member", parentId: "lead", createdAt: 2 }),
          officeAgent({ id: "between", parentId: "member", createdAt: 3 }),
          officeAgent({ id: "below", parentId: "between", createdAt: 4 }),
        ],
        ["root", "lead", "member"],
      );

      expect(placeOf(partition, "between")).toEqual(["team", "lead"]);
      expect(placeOf(partition, "below")).toEqual(["team", "lead"]);
      expect(partition.hosts[0].teams[0].memberAgentIds).toEqual([
        "lead",
        "member",
        "between",
        "below",
      ]);
    });

    it("is a solo with the team's id when it lives on another computer", () => {
      const partition = partitionShowing(
        [
          officeAgent({ id: "root", createdAt: 0, hostId: "host-a" }),
          officeAgent({
            id: "lead",
            parentId: "root",
            createdAt: 1,
            hostId: "host-a",
          }),
          officeAgent({
            id: "member",
            parentId: "lead",
            createdAt: 2,
            hostId: "host-a",
          }),
          officeAgent({
            id: "away",
            parentId: "lead",
            createdAt: 3,
            hostId: "host-b",
          }),
        ],
        ["root", "lead", "member"],
      );

      expect(placeOf(partition, "away")).toEqual(["solo", "lead"]);
      expect(partition.hosts[0].teams[0].memberAgentIds).toEqual([
        "lead",
        "member",
      ]);
      expect(soloIdsOf(partition, 1)).toEqual(["away"]);
    });

    it("is a solo when nobody above it is shown", () => {
      const partition = partitionShowing(
        [
          officeAgent({ id: "root", createdAt: 0 }),
          officeAgent({ id: "lead", createdAt: 1 }),
          officeAgent({ id: "member", parentId: "lead", createdAt: 2 }),
        ],
        ["root"],
      );

      expect(partition.hosts[0].teams).toEqual([]);
      expect(placeOf(partition, "lead")).toEqual(["solo", null]);
      expect(placeOf(partition, "member")).toEqual(["solo", null]);
    });

    it("is a solo when the line above it is a cycle", () => {
      const partition = partitionShowing(
        [
          officeAgent({ id: "root", createdAt: 0 }),
          officeAgent({ id: "first", parentId: "second", createdAt: 1 }),
          officeAgent({ id: "second", parentId: "first", createdAt: 2 }),
          officeAgent({ id: "under", parentId: "first", createdAt: 3 }),
        ],
        ["root"],
      );

      expect(placeOf(partition, "under")).toEqual(["solo", null]);
    });

    it("is named by the messages ahead, and a shown agent by the picture's own", () => {
      const partition = partitionOfficePopulation({
        agents: [
          officeAgent({ id: "shownNamed", createdAt: 0 }),
          officeAgent({ id: "shownAhead", createdAt: 1 }),
          officeAgent({ id: "comingNamed", createdAt: 2 }),
          officeAgent({ id: "comingAhead", createdAt: 3 }),
        ],
        shownAgentIds: new Set(["shownNamed", "shownAhead"]),
        namedAgentIds: new Set(["shownNamed", "comingNamed"]),
        aheadAgentIds: new Set(["shownAhead", "comingAhead"]),
      });

      expect(
        Array.from(partition.members.values(), (member) => [
          member.agentId,
          member.named,
        ]),
      ).toEqual([
        ["shownNamed", true],
        ["shownAhead", false],
        ["comingNamed", false],
        ["comingAhead", true],
      ]);
    });
  });

  /**
   * Every set of agents that removals, returns and an arrival can leave of two
   * small trees (a lead under HQ, and a lead that is a later root), on a named
   * host and on the hostless group, with a member in another building and a
   * spare root.
   */
  describe("every removal, return and arrival in the bounded family", () => {
    /** R, L, M, S, Q - so a subset is five bits. */
    const SCAN_SUBSETS = 1 << 5;

    interface ScanTree {
      /** Whether L leads a team of its own rather than one under HQ. */
      readonly laterRoot: boolean;
      readonly home: string | null;
    }

    const SCAN_TREES: ReadonlyArray<ScanTree> = [
      { laterRoot: false, home: "host-a" },
      { laterRoot: false, home: null },
      { laterRoot: true, home: "host-a" },
      { laterRoot: true, home: null },
    ];

    function scanPool(tree: ScanTree): ReadonlyArray<OfficeAgentInput> {
      return [
        officeAgent({ id: "R", createdAt: 0, hostId: tree.home }),
        officeAgent({
          id: "L",
          parentId: tree.laterRoot ? null : "R",
          createdAt: 1,
          hostId: tree.home,
        }),
        officeAgent({
          id: "M",
          parentId: "L",
          createdAt: 2,
          hostId: tree.home,
        }),
        officeAgent({ id: "S", parentId: "L", createdAt: 3, hostId: "host-b" }),
        officeAgent({ id: "Q", createdAt: 5, hostId: tree.home }),
      ];
    }

    function scanSets(): ReadonlyArray<ReadonlyArray<OfficeAgentInput>> {
      return SCAN_TREES.flatMap((tree) => {
        const pool = scanPool(tree);
        const arrivals = [null, "R", "L", "M", "S"].flatMap((parentId) =>
          [tree.home, "host-b"].map((hostId) =>
            officeAgent({ id: "N", parentId, createdAt: 6, hostId }),
          ),
        );
        return Array.from({ length: SCAN_SUBSETS }, (_unused, bits) =>
          pool.filter((_candidate, index) => (bits & (1 << index)) !== 0),
        ).flatMap((left) => arrivals.map((arrival) => [...left, arrival]));
      });
    }

    it("gives the same answer in any input order, and no HQ a team of its own", () => {
      const sets = scanSets();
      for (const agents of sets) {
        const partition = partitionUnnamed(agents);
        const reversed = partitionUnnamed([...agents].reverse());

        expect(reversed.hosts).toEqual(partition.hosts);
        expect(Array.from(reversed.members)).toEqual(
          Array.from(partition.members),
        );
        const leads = partition.hosts.flatMap((host) =>
          host.teams.map((team) => team.teamId),
        );
        for (const host of partition.hosts) {
          expect(leads).not.toContain(host.hqAgentId);
        }
      }
      expect(sets).toHaveLength(1_280);
    });
  });
});

describe("officePopulationNow", () => {
  const agents = [
    officeAgent({ id: "hq", parentId: null, createdAt: 10 }),
    officeAgent({ id: "a", parentId: "hq", createdAt: 11 }),
    officeAgent({ id: "a1", parentId: "a", createdAt: 12 }),
    officeAgent({ id: "a2", parentId: "a", createdAt: 13 }),
    officeAgent({ id: "b", parentId: "hq", createdAt: 14 }),
    officeAgent({ id: "b1", parentId: "b", createdAt: 15 }),
    officeAgent({ id: "s", parentId: "hq", createdAt: 16 }),
  ];
  const everyone = new Set(agents.map((one) => one.id));

  function populationShowing(shown: ReadonlyArray<string>): OfficePopulation {
    return partitionOfficePopulation({
      agents,
      shownAgentIds: new Set(shown),
      namedAgentIds: everyone,
      aheadAgentIds: everyone,
    });
  }

  it("leaves out everybody who is still to come", () => {
    const now = officePopulationNow(populationShowing(["hq", "a", "a1"]));

    expect([...now.members.keys()].sort()).toEqual(["a", "a1", "hq"]);
    expect(
      now.hosts.flatMap((host) => [
        ...host.teams.flatMap((team) => team.memberAgentIds),
        ...host.solos.map((solo) => solo.agentId),
      ]),
    ).toEqual(["a", "a1"]);
    expect(now.classOf("a1")).toBe("team");
    expect(now.classOf("a2")).toBeNull();
    expect(now.teamOf("a1")?.memberAgentIds).toEqual(["a", "a1"]);
    expect(now.teamOf("b1")).toBeNull();
  });

  it("is the very same office where nobody is still to come", () => {
    const population = populationShowing([...everyone]);

    expect(officePopulationNow(population)).toBe(population);
  });
});
