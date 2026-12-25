import {
  buildHistoryItemsFromTasks,
  type HistoryItem,
} from "@/components/home/data/home-page.data";
import type { HistoryListedPage } from "@/lib/history-composition/history-row-peer";
import { withHistoryRowPeer } from "@/lib/history-composition/history-row-peer";
import type { HistorySearchState } from "@/lib/history-search";
import { describe, expect, it, vi } from "vitest";
import {
  NO_FACETS,
  completenessOf,
  filterItems,
  previewItems,
  repoOptions,
  settledItems,
  tasksOf,
  workspaceOptions,
  type Placement,
} from "../history/items";
import { listTask, search, taskPage } from "./support";

vi.mock("react-native", async () => (await import("./support")).reactNative);

function item(id: string, at: number, over: Partial<HistoryItem>): HistoryItem {
  const [made] = buildHistoryItemsFromTasks(
    [withHistoryRowPeer(listTask(id, at, {}), "host")],
    100,
    "me",
    new Set(),
  );
  return { ...made, ...over };
}

const searching = (over: Partial<HistorySearchState>): HistorySearchState => ({
  ...search,
  ...over,
});
const PLACED: Placement = {
  environments: [],
  viewerId: "me",
  answered: true,
};
const ids = (items: readonly HistoryItem[]) => items.map(({ id }) => id);

function labelled(id: string, names: readonly string[]): HistoryItem {
  return item(id, 1, {
    organization: {
      labels: names.map((name) => ({
        ownerId: "me",
        labelId: name,
        kind: "custom",
        systemKey: null,
        name,
        color: "blue",
        version: "1",
        assignmentId: name,
      })),
    },
  });
}

describe("filterItems", () => {
  it("keeps every row for a search that filters nothing", () => {
    const rows = [item("a", 2, {}), item("b", 1, { isLocalHome: true })];
    expect(ids(filterItems(rows, search, PLACED))).toEqual(["a", "b"]);
  });

  it("matches a kind among the cloud's rows only", () => {
    const rows = [
      item("factory", 3, { kind: "factory" }),
      item("task", 2, { kind: "task" }),
      item("local", 1, { kind: "factory", isLocalHome: true }),
      item("orphan", 1, { kind: "factory", isPreservedOrphan: true }),
    ];
    const found = filterItems(
      rows,
      searching({ taskKinds: ["factory"] }),
      PLACED,
    );
    expect(ids(found)).toEqual(["factory"]);
  });

  it.each([
    ["any", ["both", "one"]],
    ["all", ["both"]],
  ] as const)("matches %s of the wanted labels", (labelMode, expected) => {
    const rows = [
      labelled("both", ["Bug", "Docs"]),
      labelled("one", ["Bug"]),
      labelled("none", []),
    ];
    const found = filterItems(
      rows,
      searching({ labelNames: ["bug", "docs"], labelMode }),
      PLACED,
    );
    expect(ids(found)).toEqual(expected);
  });

  it("matches an environment once the list of them has answered", () => {
    const rows = [
      item("there", 2, { ownerEnvironmentId: "env-1" }),
      item("elsewhere", 1, { ownerEnvironmentId: "env-2" }),
    ];
    const wanted = searching({ environmentIds: ["env-1"] });
    const placement: Placement = {
      environments: [
        {
          id: "group-1",
          directoryId: "env-1",
          ownerId: null,
          bucket: "team",
          label: "One",
          hostId: null,
        },
      ],
      viewerId: "me",
      answered: true,
    };
    expect(ids(filterItems(rows, wanted, placement))).toEqual(["there"]);
    expect(
      filterItems(rows, wanted, { ...placement, answered: false }),
    ).toEqual([]);
  });
});

describe("settledItems", () => {
  const served = [
    item("b", 1, { title: "B" }),
    item("a", 2, { title: "A" }),
    item("pinned", 0, { title: "C", isPinned: true }),
  ];

  it("keeps the server's order, pinned rows first", () => {
    const got = settledItems(served, 0, searching({ sort: "title-asc" }));
    expect(ids(got)).toEqual(["pinned", "b", "a"]);
  });

  it("sorts again once rows were found here", () => {
    const got = settledItems(served, 1, searching({ sort: "title-asc" }));
    expect(ids(got)).toEqual(["pinned", "a", "b"]);
  });

  it("sorts the recent list, which activity reorders", () => {
    expect(ids(settledItems(served, 0, search))).toEqual(["pinned", "a", "b"]);
  });

  it("leaves an older computer's order, which gives no activity", () => {
    const rows = served.map((row) => ({ ...row, recentAtMs: undefined }));
    expect(ids(settledItems(rows, 0, search))).toEqual(["pinned", "b", "a"]);
  });
});

describe("previewItems", () => {
  it("narrows another search's rows by the typed words", () => {
    const rows = [
      item("a", 1, { title: "Parser rewrite" }),
      item("b", 2, { title: "Billing" }),
    ];
    const got = previewItems(
      rows,
      searching({ query: " parser ", sort: "relevance" }),
      PLACED,
    );
    expect(ids(got)).toEqual(["a"]);
  });

  it("keeps an older computer's order among the matches", () => {
    const rows = [
      item("late", 1, { title: "One parser", recentAtMs: undefined }),
      item("early", 2, { title: "Parser", recentAtMs: undefined }),
    ];
    const got = previewItems(rows, searching({ query: "parser" }), PLACED);
    expect(ids(got)).toEqual(["late", "early"]);
  });
});

function page(
  tasks: readonly string[],
  completeness: HistoryListedPage["completeness"],
): HistoryListedPage {
  return {
    ...taskPage([], {}),
    tasks: tasks.map((id) => withHistoryRowPeer(listTask(id, 1, {}), "host")),
    completeness,
  };
}

describe("tasksOf", () => {
  it("takes each task from the first page that has it", () => {
    const first = page(["a", "b"], undefined);
    const second = page(["b", "c"], undefined);
    expect(tasksOf([first, second])).toEqual([
      first.tasks[0],
      first.tasks[1],
      second.tasks[1],
    ]);
  });
});

describe("completenessOf", () => {
  const whole = {
    cloudPage: "settled",
    facets: "server",
    localRows: "none",
    sort: "server",
  } as const;

  it("is null when no page said", () => {
    expect(completenessOf([page([], undefined)])).toBeNull();
  });

  it("reports the worst that any page said", () => {
    const got = completenessOf([
      page([], {
        ...whole,
        cloudPage: "unavailable",
        localRows: "present",
      }),
      page([], undefined),
      page([], {
        ...whole,
        cloudPage: "pending",
        facets: "partial",
        sort: "loaded-union",
      }),
    ]);
    expect(got).toEqual({
      cloudPage: "unavailable",
      facets: "partial",
      localRows: "present",
      sort: "loaded-union",
    });
  });
});

describe("filter options", () => {
  const rows = [
    item("a", 1, {
      linkedRepos: ["o/here"],
      linkedWorkspaces: [{ hostId: "h", workspacePath: "/here" }],
    }),
    item("b", 1, {
      linkedRepos: ["o/served"],
      linkedWorkspaces: [{ hostId: "h", workspacePath: "/served" }],
    }),
  ];
  const facets = {
    ...NO_FACETS,
    repos: [{ label: "o/served", count: 3 }],
    workspaces: [
      { workspace: { hostId: "h", workspacePath: "/served" }, count: 3 },
    ],
  };
  const paths = (partial: boolean, served: typeof facets) =>
    workspaceOptions(served, rows, partial).map(
      ({ workspacePath }) => workspacePath,
    );

  it("offers the server's alone while they are whole", () => {
    expect(repoOptions(facets, rows, false)).toEqual(["o/served"]);
    expect(paths(false, facets)).toEqual(["/served"]);
  });

  it("adds those only the rows carry when the server's are partial", () => {
    expect(repoOptions(facets, rows, true)).toEqual(["o/served", "o/here"]);
    expect(paths(true, facets)).toEqual(["/served", "/here"]);
  });

  it("takes the rows' when the server gave none", () => {
    expect(repoOptions(NO_FACETS, rows, false)).toEqual(["o/here", "o/served"]);
    expect(paths(false, { ...facets, workspaces: [] })).toEqual([
      "/here",
      "/served",
    ]);
  });
});
