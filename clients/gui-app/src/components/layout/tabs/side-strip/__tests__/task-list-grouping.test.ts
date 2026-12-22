import { describe, expect, it } from "vitest";
import {
  groupTaskList,
  mergeVisibleSectionOrder,
  orderSections,
  reorderGlobalCloudPinsForSection,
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
    permissionRole: "owner",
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
  row(id, { creatorId: OTHER, permissionRole: "editor" });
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

function groupWhileDirectoryLoads(
  rows: readonly TaskListGroupInput[],
  groupBy: TaskListGroupBy,
) {
  return groupTaskList({
    rows,
    environments: ALL,
    viewerId: VIEWER,
    groupBy,
    directoryLoaded: false,
  });
}

/** Each section as its key, its heading's title and its rows' ids. */
function layout(
  sections: readonly TaskListSection[],
): ReadonlyArray<readonly [string, string | null, readonly string[]]> {
  return sections.map((section) => [
    section.key,
    section.heading?.title ?? null,
    section.rows.map((listed) => listed.id),
  ]);
}

describe("kind", () => {
  it("draws factories before tasks", () => {
    const model = group(
      [own("t1"), ownFactory("f1"), inTeam("t2", VIEWER), ownFactory("f2")],
      "kind",
    );

    expect(layout(model.sections)).toEqual([
      ["factories", "Factories", ["f1", "f2"]],
      ["tasks", "Tasks", ["t1", "t2"]],
    ]);
  });

  it("returns no sections when every row is omitted", () => {
    const model = groupTaskList({
      rows: [{ ...own("t1"), itemId: "item-t1" }],
      environments: ALL,
      viewerId: VIEWER,
      groupBy: "kind",
      pinnedOpenItemIds: new Set(["item-t1"]),
    });

    expect(model.sections).toEqual([]);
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

    expect(layout(model.sections)).toEqual([
      ["personal", "Personal", ["p1", "pf"]],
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
    const model = group([task], "kind");

    expect(layout(model.environmentSections)).toEqual([
      ["personal", "Personal", ["a"]],
    ]);
  });
});

describe("a chosen grouping", () => {
  it.each([
    {
      name: "one environment and only the viewer's own tasks",
      rows: [own("a"), own("b")],
      environment: [["personal", "Personal", ["a", "b"]]],
      ownership: [["mine", "Mine", ["a", "b"]]],
    },
    {
      name: "two environments, all the viewer's own",
      rows: [own("a"), inTeam("b", VIEWER)],
      environment: [
        ["personal", "Personal", ["a"]],
        [TEAM.environmentId, "acme", ["b"]],
      ],
      ownership: [["mine", "Mine", ["a", "b"]]],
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
      environment: [["personal", "Personal", ["a", "b"]]],
      ownership: [
        ["mine", "Mine", ["a"]],
        ["others", "By others", ["b"]],
      ],
    },
    {
      name: "two environments and two owners",
      rows: [own("a"), shared("b")],
      environment: [
        ["personal", "Personal", ["a"]],
        ["shared", "Shared", ["b"]],
      ],
      ownership: [
        ["mine", "Mine", ["a"]],
        ["others", "By others", ["b"]],
      ],
    },
  ] as const)(
    "draws its headings for $name, one heading where the rows fall in one",
    ({ rows, environment, ownership }) => {
      expect(layout(group(rows, "environment").sections)).toEqual(environment);
      expect(layout(group(rows, "ownership").sections)).toEqual(ownership);
    },
  );

  it("gives a draft no environment heading of its own, so it adds none to the ones drawn", () => {
    const model = group([inTeam("t1", VIEWER), draft("d1")], "environment");

    expect(layout(model.sections)).toEqual([
      [TEAM.environmentId, "acme", ["t1"]],
      ["draft", null, ["d1"]],
    ]);
  });

  it("draws Mine for a draft alone among rows by others", () => {
    const model = group([shared("s1"), draft("d1")], "ownership");

    expect(layout(model.sections)).toEqual([
      ["mine", "Mine", ["d1"]],
      ["others", "By others", ["s1"]],
    ]);
  });

  it("draws a draft alone apart, under no heading, with no heading for its environment", () => {
    expect(layout(group([draft("d1")], "environment").sections)).toEqual([
      ["draft", null, ["d1"]],
    ]);
  });

  it("draws every row under one Mine heading while no viewer is known, whoever made it", () => {
    const model = groupTaskList({
      rows: [inTeam("t1", OTHER), inTeam("t2", VIEWER), shared("s1")],
      environments: ALL,
      viewerId: null,
      groupBy: "ownership",
    });

    expect(layout(model.sections)).toEqual([
      ["mine", "Mine", ["t1", "t2", "s1"]],
    ]);
  });
});

describe("the key of a lone heading", () => {
  // A heading is keyed by its environment or owner, alone or beside a second,
  // so the rows under it keep their place in the tree, and with it their
  // focus or an open rename, as a second heading comes or goes.
  it.each([
    {
      chosen: "environment",
      one: [own("a")],
      two: [own("a"), inTeam("t", VIEWER)],
    },
    {
      chosen: "ownership",
      one: [own("a")],
      two: [own("a"), shared("s")],
    },
  ] as const)(
    "is the first heading's key once a second arrives, under $chosen",
    ({ chosen, one, two }) => {
      const alone = group(one, chosen).sections.map((section) => section.key);
      const beside = group(two, chosen).sections.map((section) => section.key);

      expect(alone).toHaveLength(1);
      expect(beside).toHaveLength(2);
      expect(beside.at(0)).toBe(alone.at(0));
    },
  );
});

describe("the draft", () => {
  const rows = [own("t1"), draft("d1"), inTeam("t2", VIEWER)];

  it("keeps its place in the strip's order in the flat list", () => {
    expect(layout(group(rows, "kind").sections)).toEqual([
      ["tasks", "Tasks", ["t1", "d1", "t2"]],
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

    expect(layout(model.sections)).toEqual([
      ["mine", "Mine", ["t1", "d1"]],
      ["others", "By others", ["t2", "s1"]],
    ]);
    expect(layout(model.environmentSections)).toEqual([
      ["personal", "Personal", ["t1", "d1"]],
      [TEAM.environmentId, "acme", ["t2"]],
      ["shared", "Shared", ["s1"]],
    ]);
  });

  it("omits pinned lone rows by itemId while keeping split pairs and duplicate open tabs below and placing closed pinned rows in environmentSections", () => {
    const openPinned = { ...inTeam("p-open", VIEWER), itemId: "item-p-open-1" };
    const duplicateOpenPinned = {
      ...inTeam("p-open", VIEWER),
      itemId: "item-p-open-2",
    };
    const splitPinned = row("p-split", { split: true, itemId: "item-p-split" });
    const unpinned = { ...own("u1"), itemId: "item-u1" };
    const closedTeamPin = inTeam("p-closed-team", OTHER);
    const closedSharedPin = shared("p-closed-shared");

    const model = groupTaskList({
      rows: [openPinned, duplicateOpenPinned, splitPinned, unpinned],
      environments: ALL,
      viewerId: VIEWER,
      groupBy: "environment",
      pinnedOpenItemIds: new Set(["item-p-open-1", "item-p-split"]),
      pinnedRows: [closedTeamPin, closedSharedPin],
    });

    expect(layout(model.sections)).toEqual([
      ["personal", "Personal", ["p-split", "u1"]],
      [TEAM.environmentId, "acme", ["p-open"]],
    ]);
    expect(
      model.sections
        .find((section) => section.key === TEAM.environmentId)
        ?.rows.map((entry) => entry.itemId),
    ).toEqual(["item-p-open-2"]);
    expect(layout(model.environmentSections)).toEqual([
      ["personal", "Personal", ["p-split", "u1"]],
      [TEAM.environmentId, "acme", ["p-open", "p-open", "p-closed-team"]],
      ["shared", "Shared", ["p-closed-shared"]],
    ]);
  });

  it("keeps open lone pins and closed pins in each section's pinnedEntries", () => {
    const open = { ...own("open-pin"), itemId: "item-open-pin" };
    const duplicate = { ...own("open-pin"), itemId: "item-open-duplicate" };
    const closed = inTeam("closed-pin", OTHER);
    const openEntry = { kind: "open" as const, id: open.id, row: open };
    const closedEntry = { kind: "closed" as const, id: closed.id, row: closed };
    const model = groupTaskList({
      rows: [open, duplicate],
      environments: ALL,
      viewerId: VIEWER,
      groupBy: "environment",
      pinnedOpenItemIds: new Set([open.itemId]),
      pinnedEntries: [openEntry, closedEntry],
    });

    const personal = model.sections.find(
      (section) => section.key === "personal",
    );
    expect(personal?.pinnedEntries.map((entry) => entry.row.id)).toEqual([
      "open-pin",
    ]);
    expect(personal?.rows.map((entry) => entry.itemId)).toEqual([
      "item-open-duplicate",
    ]);
    expect(
      model.sections
        .find((section) => section.key === TEAM.environmentId)
        ?.pinnedEntries.map((entry) => entry.row.id),
    ).toEqual(["closed-pin"]);
    expect(layout(model.environmentSections)).toContainEqual([
      TEAM.environmentId,
      "acme",
      ["closed-pin"],
    ]);
  });
});

describe("canonical environment placement", () => {
  it("keeps a foreign owner Shared after directory load, even with a team share", () => {
    const foreign = row("foreign", {
      ownerEnvironmentId: "foreign-env",
      accessType: "organization",
      permissionRole: "editor",
      permissionUserId: OTHER,
      organizationId: TEAM.ownerId,
    });
    expect(layout(group([foreign], "environment").sections)).toEqual([
      ["shared", "Shared", ["foreign"]],
    ]);
    expect(
      layout(groupWhileDirectoryLoads([foreign], "environment").sections),
    ).toEqual([[TEAM.environmentId, "acme", ["foreign"]]]);
  });

  it("keeps legacy direct owners Personal, and direct editors Shared even when created by the viewer", () => {
    const legacyOwner = row("owner", {
      accessType: "direct",
      permissionRole: "owner",
      permissionUserId: VIEWER,
      organizationId: TEAM.ownerId,
    });
    const creatorNowEditor = row("editor", {
      accessType: "direct",
      permissionRole: "editor",
      permissionUserId: VIEWER,
      creatorId: VIEWER,
    });
    expect(
      layout(group([legacyOwner, creatorNowEditor], "environment").sections),
    ).toEqual([
      ["personal", "Personal", ["owner"]],
      ["shared", "Shared", ["editor"]],
    ]);
  });

  it("places a team share and phase by its winning organization grant", () => {
    const share = row("team-share", {
      ownerEnvironmentId: undefined,
      accessType: "organization",
      permissionRole: "editor",
      permissionUserId: OTHER,
      organizationId: TEAM.ownerId,
    });
    const phase = row("phase", {
      taskType: "phase",
      ownerEnvironmentId: undefined,
      accessType: "organization",
      permissionRole: "owner",
      permissionUserId: VIEWER,
      organizationId: TEAM.ownerId,
    });
    expect(layout(group([share, phase], "environment").sections)).toEqual([
      [TEAM.environmentId, "acme", ["team-share", "phase"]],
    ]);
  });

  it("keeps synthetic Personal rows there without adding a direct owner grant", () => {
    const synthetic = row("system", {
      accessType: undefined,
      permissionRole: undefined,
      permissionUserId: undefined,
      syntheticPersonal: true,
      creatorId: null,
    });
    expect(layout(group([synthetic], "environment").sections)).toEqual([
      ["personal", "Personal", ["system"]],
    ]);
  });

  it("creates the local computer fallback when its environment is not listed", () => {
    const model = group([onComputer("local")], "environment");
    expect(layout(model.sections)).toEqual([
      [`local:${HOST_A}`, "Ada's Mac", ["local"]],
    ]);
  });

  it("holds pre-@1.6 ownerUnverified context-only rows in Shared unless an explicit owner or local home is known", () => {
    const ambiguousTeam = row("unverified-team", {
      ownerEnvironmentId: undefined,
      ownerUnverified: true,
      accessType: "organization",
      permissionRole: "editor",
      permissionUserId: OTHER,
      organizationId: TEAM.ownerId,
    });
    const verifiedLegacyTeam = row("verified-legacy-team", {
      ownerEnvironmentId: undefined,
      ownerUnverified: false,
      accessType: "organization",
      permissionRole: "editor",
      permissionUserId: OTHER,
      organizationId: TEAM.ownerId,
    });
    const unverifiedLocal = {
      ...onComputer("local-old"),
      ownerUnverified: true,
    };

    const model = group(
      [ambiguousTeam, verifiedLegacyTeam, unverifiedLocal],
      "environment",
    );
    expect(layout(model.sections)).toEqual([
      [TEAM.environmentId, "acme", ["verified-legacy-team"]],
      [`local:${HOST_A}`, "Ada's Mac", ["local-old"]],
      ["shared", "Shared", ["unverified-team"]],
    ]);
  });
});

describe("section order helpers", () => {
  it("keeps a newly visible section ahead of saved visible slots while retaining hidden keys", () => {
    expect(
      mergeVisibleSectionOrder(["a", "hidden", "b"], ["c", "a", "b"]),
    ).toEqual(["c", "hidden", "a", "b"]);
    const sections = group([own("a"), ownFactory("c")], "kind").sections;
    expect(
      orderSections(sections, ["tasks", "factories"]).map(
        (section) => section.key,
      ),
    ).toEqual(["tasks", "factories"]);
  });

  it("reorders a section's pins inside their global cloud slots", () => {
    expect(
      reorderGlobalCloudPinsForSection(
        ["team-1", "shared-1", "team-2", "local-1", "shared-2"],
        ["team-1", "team-2"],
        "team-2",
        "team-1",
      ),
    ).toEqual(["team-2", "shared-1", "team-1", "local-1", "shared-2"]);
    expect(
      reorderGlobalCloudPinsForSection(
        ["team-1"],
        ["team-1"],
        "team-1",
        "elsewhere",
      ),
    ).toBeNull();
  });
});
