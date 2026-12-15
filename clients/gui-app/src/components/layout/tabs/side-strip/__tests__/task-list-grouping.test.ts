import { describe, expect, it } from "vitest";
import {
  groupTaskList,
  type TaskListGroupBy,
  type TaskListGroupInput,
  type TaskListSection,
} from "../task-list-grouping";
import {
  ALL,
  HOST_A,
  OTHER,
  PERSONAL,
  TEAM,
  VIEWER,
} from "./task-list-sections-world";

/** What the list's grouping rules say about rows; the drawing is the list's own tests. */

/** A row, by default the viewer's own task, in Personal. */
function row(
  id: string,
  changes: Partial<TaskListGroupInput>,
): TaskListGroupInput {
  return {
    id,
    taskType: "epic",
    title: id,
    recentAt: 1,
    kind: "task",
    badgeColor: null,
    ownerEnvironmentId: undefined,
    accessType: "direct",
    permissionUserId: VIEWER,
    organizationId: undefined,
    creatorId: VIEWER,
    homeLocal: false,
    localHostId: null,
    draft: false,
    ...changes,
  };
}

const own = (id: string): TaskListGroupInput => row(id, {});
const ownFactory = (id: string): TaskListGroupInput =>
  row(id, { kind: "factory" });
const draft = (id: string): TaskListGroupInput => row(id, { draft: true });
/** A team's task, by whoever `creatorId` is. */
const inTeam = (id: string, creatorId: string): TaskListGroupInput =>
  row(id, { ownerEnvironmentId: TEAM.environmentId, creatorId });
/** A task someone else created and kept for themselves: under Shared. */
const shared = (id: string): TaskListGroupInput =>
  row(id, { permissionUserId: OTHER, creatorId: OTHER });
/** A task someone else created and invited the viewer to: a direct grant for the viewer. */
const invited = (id: string): TaskListGroupInput =>
  row(id, { creatorId: OTHER });
const onComputer = (id: string): TaskListGroupInput =>
  row(id, {
    accessType: undefined,
    permissionUserId: undefined,
    creatorId: null,
    homeLocal: true,
    localHostId: HOST_A,
  });
/** A new task still syncing to the team it was sent to, no read having named its creator. */
const syncingToTeam = (id: string): TaskListGroupInput =>
  row(id, {
    accessType: undefined,
    permissionUserId: undefined,
    creatorId: null,
    syncingEnvironmentId: TEAM.environmentId,
  });

function group(rows: readonly TaskListGroupInput[], groupBy: TaskListGroupBy) {
  return groupTaskList({
    rows,
    environments: ALL,
    viewerId: VIEWER,
    groupBy,
  });
}

/** Each section as its key, its heading's title and its rows' ids, factories first. */
function layout(
  sections: readonly TaskListSection[],
): ReadonlyArray<readonly [string, string | null, readonly string[]]> {
  return sections.map((section) => [
    section.key,
    section.heading?.title ?? null,
    [...section.factories, ...section.tasks].map((listed) => listed.id),
  ]);
}

describe("none", () => {
  it("draws every row in one run under no heading, factories first and each kind in the order it came", () => {
    const model = group(
      [own("t1"), ownFactory("f1"), inTeam("t2", VIEWER), ownFactory("f2")],
      "none",
    );

    expect(model.groupBy).toBe("none");
    expect(layout(model.sections)).toEqual([
      ["all", null, ["f1", "f2", "t1", "t2"]],
    ]);
  });
});

describe("environment", () => {
  const rows = [
    shared("s1"),
    inTeam("t1", VIEWER),
    own("p1"),
    onComputer("c1"),
    ownFactory("pf"),
  ];

  it("draws a heading for each environment that holds a row, in the directory's order, then Shared", () => {
    const model = group(rows, "environment");

    expect(model.groupBy).toBe("environment");
    expect(layout(model.sections)).toEqual([
      ["personal", "Personal", ["pf", "p1"]],
      [TEAM.environmentId, "acme", ["t1"]],
      [`local:${HOST_A}`, "Ada's Mac", ["c1"]],
      ["shared", "Shared", ["s1"]],
    ]);
    expect(model.sections.map((section) => section.heading?.kind)).toEqual([
      "personal",
      "team",
      "local",
      "shared",
    ]);
  });

  it("draws no heading for an environment holding no row", () => {
    const model = group([own("p1"), shared("s1")], "environment");

    expect(layout(model.sections).map(([key]) => key)).toEqual([
      "personal",
      "shared",
    ]);
  });
});

describe("ownership", () => {
  it("draws Mine, the viewer's own rows wherever they sit, then By others", () => {
    const model = group(
      [
        inTeam("t-other", OTHER),
        own("p1"),
        inTeam("t-mine", VIEWER),
        shared("s1"),
      ],
      "ownership",
    );

    expect(model.groupBy).toBe("ownership");
    expect(layout(model.sections)).toEqual([
      ["mine", "Mine", ["p1", "t-mine"]],
      ["others", "By others", ["t-other", "s1"]],
    ]);
  });

  it("counts a new task still syncing as Mine, whoever a read later says created it", () => {
    const model = group([syncingToTeam("new"), shared("s1")], "ownership");

    expect(layout(model.sections)).toEqual([
      ["mine", "Mine", ["new"]],
      ["others", "By others", ["s1"]],
    ]);
  });
});

describe("a direct grant for the viewer", () => {
  it("files a task someone invited the viewer to under Shared, whose grant is the viewer's too", () => {
    const model = group([own("a"), invited("i")], "environment");

    expect(layout(model.sections)).toEqual([
      ["personal", "Personal", ["a"]],
      ["shared", "Shared", ["i"]],
    ]);
  });

  it("puts that task under By others in Ownership", () => {
    const model = group([own("a"), invited("i")], "ownership");

    expect(layout(model.sections)).toEqual([
      ["mine", "Mine", ["a"]],
      ["others", "By others", ["i"]],
    ]);
  });

  it.each([
    { name: "created by the viewer", task: own("a") },
    {
      name: "whose creator no read names",
      task: row("a", { creatorId: null }),
    },
  ])("keeps a task $name in Personal", ({ task }) => {
    const model = group([task], "none");

    expect(layout(model.environmentSections)).toEqual([
      ["personal", "Personal", ["a"]],
    ]);
  });
});

describe("the groupings offered", () => {
  it.each([
    {
      name: "one environment and only the viewer's own tasks",
      rows: [own("a"), own("b")],
      offered: ["none"],
    },
    {
      name: "two environments, all the viewer's own",
      rows: [own("a"), inTeam("b", VIEWER)],
      offered: ["none", "environment"],
    },
    {
      name: "one environment, some by others",
      rows: [
        own("a"),
        row("b", {
          ownerEnvironmentId: PERSONAL.environmentId,
          creatorId: OTHER,
        }),
      ],
      offered: ["none", "ownership"],
    },
    {
      name: "two environments and two owners",
      rows: [own("a"), shared("b")],
      offered: ["none", "environment", "ownership"],
    },
  ] as const)("offers $offered for $name", ({ rows, offered }) => {
    expect(group(rows, "none").groupings).toEqual(offered);
  });

  it("judges the environments by sent rows: a draft alone does not make a second", () => {
    const model = group([inTeam("t1", VIEWER), draft("d1")], "none");

    expect(model.groupings).toEqual(["none"]);
  });

  it("judges ownership with the draft among Mine", () => {
    const model = group([shared("s1"), draft("d1")], "none");

    expect(model.groupings).toEqual(["none", "ownership"]);
  });

  it.each(["environment", "ownership"] as const)(
    "draws one run, under no heading, while the stored %s grouping would split nothing",
    (groupBy) => {
      const model = group([own("a"), own("b")], groupBy);

      expect(model.groupBy).toBe("none");
      expect(model.sections.map((section) => section.heading)).toEqual([null]);
      expect(model.sections.flatMap((section) => section.tasks)).toHaveLength(
        2,
      );
    },
  );

  it("offers no Ownership while no viewer is known, however many people made the tasks", () => {
    const model = groupTaskList({
      rows: [inTeam("t1", OTHER), inTeam("t2", VIEWER), shared("s1")],
      environments: ALL,
      viewerId: null,
      groupBy: "ownership",
    });

    expect(model.groupings).toEqual(["none", "environment"]);
    expect(model.groupBy).toBe("none");
  });
});

describe("the key of the flat run", () => {
  // The run takes the key of the one heading the stored grouping would draw,
  // so the rows under the first heading keep their place as a second comes.
  it.each([
    { stored: "none", rows: [own("a")], key: "all" },
    { stored: "environment", rows: [own("a")], key: "personal" },
    {
      stored: "environment",
      rows: [inTeam("t", VIEWER)],
      key: TEAM.environmentId,
    },
    { stored: "ownership", rows: [own("a")], key: "mine" },
    { stored: "ownership", rows: [shared("s")], key: "others" },
  ] as const)(
    "is $key for the stored $stored grouping over $rows.length row",
    ({ stored, rows, key }) => {
      expect(
        group(rows, stored).sections.map((section) => section.key),
      ).toEqual([key]);
    },
  );

  it.each([
    {
      stored: "environment",
      one: [own("a")],
      two: [own("a"), inTeam("t", VIEWER)],
    },
    {
      stored: "ownership",
      one: [own("a")],
      two: [own("a"), shared("s")],
    },
  ] as const)(
    "is the first heading's key once a second heading arrives, for the stored $stored grouping",
    ({ stored, one, two }) => {
      const flat = group(one, stored).sections.map((section) => section.key);
      const grouped = group(two, stored).sections.map((section) => section.key);

      expect(grouped.at(0)).toBe(flat.at(0));
      expect(grouped).toHaveLength(2);
    },
  );

  it("is all while nothing the stored grouping would put under a heading is sent", () => {
    expect(
      group([draft("d")], "environment").sections.map(({ key }) => key),
    ).toEqual(["all"]);
  });
});

describe("the draft", () => {
  const rows = [own("t1"), draft("d1"), inTeam("t2", VIEWER)];

  it("keeps its place in the strip's order in the flat list", () => {
    expect(layout(group(rows, "none").sections)).toEqual([
      ["all", null, ["t1", "d1", "t2"]],
    ]);
  });

  it("is drawn below every heading in a run of its own under environment grouping", () => {
    expect(layout(group(rows, "environment").sections)).toEqual([
      ["personal", "Personal", ["t1"]],
      [TEAM.environmentId, "acme", ["t2"]],
      ["draft", null, ["d1"]],
    ]);
  });

  it("joins its environment's heading once it is sent", () => {
    const sent = [own("t1"), own("d1"), inTeam("t2", VIEWER)];

    expect(layout(group(sent, "environment").sections)).toEqual([
      ["personal", "Personal", ["t1", "d1"]],
      [TEAM.environmentId, "acme", ["t2"]],
    ]);
  });

  it("sits among Mine, in the strip's order, under ownership", () => {
    expect(
      layout(
        group([own("t1"), shared("s1"), draft("d1")], "ownership").sections,
      ),
    ).toEqual([
      ["mine", "Mine", ["t1", "d1"]],
      ["others", "By others", ["s1"]],
    ]);
  });
});

describe("environmentSections", () => {
  it("files every row under its environment, the draft included, whatever grouping is drawn", () => {
    const model = group(
      [own("t1"), draft("d1"), inTeam("t2", OTHER), shared("s1")],
      "ownership",
    );

    expect(model.groupBy).toBe("ownership");
    expect(layout(model.environmentSections)).toEqual([
      ["personal", "Personal", ["t1", "d1"]],
      [TEAM.environmentId, "acme", ["t2"]],
      ["shared", "Shared", ["s1"]],
    ]);
  });
});
