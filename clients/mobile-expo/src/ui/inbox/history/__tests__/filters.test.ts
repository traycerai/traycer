import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import {
  DEFAULT_HISTORY_SEARCH,
  type HistorySearchState,
} from "@/lib/history-search";
import { expect, it } from "vitest";
import { filterSections, type FilterFacts } from "../filters";

const facts: FilterFacts = {
  whole: null,
  listed: null,
  repos: [],
  workspaces: [],
  labels: [],
  labelNames: [],
  labelNote: null,
  userId: "user",
  environments: [],
  combines: true,
  computerOf: (hostId) => ({
    name: `Name of ${hostId}`,
    kind: "computer",
    removed: false,
  }),
};

function section(group: string, search: HistorySearchState, from: FilterFacts) {
  const found = filterSections(search, from).find(
    (item) => item.group === group,
  );
  if (!found) throw new Error(`No ${group} section.`);
  return found;
}

const values = (group: string, search: HistorySearchState, from: FilterFacts) =>
  section(group, search, from).options.map((option) => option.value);

const folder = { hostId: "h1", workspacePath: "/work/app" };
const chosen: HistorySearchState = {
  ...DEFAULT_HISTORY_SEARCH,
  labelNames: ["Bug"],
  ownershipScopes: ["mine"],
  environmentIds: ["env"],
  chatHosts: ["h1"],
  repos: ["acme/app"],
  workspaces: [folder],
};
const folderKey = `h1\u0000/work/app`;

it("leaves out sections with nothing to offer", () => {
  expect(
    filterSections(DEFAULT_HISTORY_SEARCH, facts).map((item) => item.group),
  ).toEqual(["owner"]);
});

it("still offers every selected value the facts no longer name", () => {
  expect(values("label", chosen, facts)).toEqual(["Bug"]);
  expect(values("environment", chosen, facts)).toEqual(["env"]);
  expect(values("host", chosen, facts)).toEqual(["h1"]);
  expect(values("repo", chosen, facts)).toEqual(["acme/app"]);
  expect(values("folder", chosen, facts)).toEqual([folderKey]);
  for (const item of filterSections(chosen, facts))
    expect(item.selected.size).toBe(1);
});

it.each([
  ["label", "bug", "Docs", { labelNames: [] }, { labelNames: ["Bug", "Docs"] }],
  [
    "owner",
    "mine",
    "shared",
    { ownershipScopes: [] },
    { ownershipScopes: ["mine", "shared"] },
  ],
  [
    "environment",
    "env",
    "two",
    { environmentIds: [] },
    { environmentIds: ["env", "two"] },
  ],
  ["host", "h1", "h2", { chatHosts: [] }, { chatHosts: ["h1", "h2"] }],
  [
    "repo",
    "acme/app",
    "acme/site",
    { repos: [] },
    { repos: ["acme/app", "acme/site"] },
  ],
] as const)("toggles a %s off and on", (group, on, off, removed, added) => {
  const { toggle } = section(group, chosen, facts);
  expect(toggle(on)).toEqual(removed);
  expect(toggle(off)).toEqual(added);
});

it("toggles a folder by its key and ignores one it does not know", () => {
  const other = { hostId: "h2", workspacePath: "/work/app" };
  const { toggle } = section("folder", chosen, {
    ...facts,
    workspaces: [other],
  });
  expect(toggle(folderKey)).toEqual({ workspaces: [] });
  expect(toggle(`h2\u0000/work/app`)).toEqual({
    workspaces: [folder, other],
  });
  expect(toggle("gone")).toEqual({});
});

it.each([
  ["label", "labelMode"],
  ["host", "chatHostMode"],
  ["repo", "repoMode"],
  ["folder", "workspaceMode"],
] as const)("reads and sets Any / All for %s", (group, key) => {
  const item = section(group, { ...chosen, [key]: "all" }, facts);
  expect(item.mode).toBe("all");
  expect(item.setMode("any")).toEqual({ [key]: "any" });
});

it("prefers the whole history's counts and lists the busiest first", () => {
  const repos = (counts: readonly [string, number][]) => ({
    repos: counts.map(([label, count]) => ({ label, count })),
    workspaces: [],
    chatHosts: null,
    ownershipScopes: [],
  });
  const item = section("repo", DEFAULT_HISTORY_SEARCH, {
    ...facts,
    whole: repos([["acme/app", 9]]),
    listed: repos([
      ["acme/app", 1],
      ["other/app", 2],
    ]),
    repos: ["acme/site"],
  });
  expect(item.options.map((option) => [option.label, option.count])).toEqual([
    ["acme/app", 9],
    ["other/app", 2],
    ["site", null],
  ]);
});

it("names the computer when two folders share a path", () => {
  const item = section("folder", DEFAULT_HISTORY_SEARCH, {
    ...facts,
    workspaces: [
      folder,
      { hostId: "h2", workspacePath: "/work/app" },
      { hostId: "h1", workspacePath: "/work/site" },
    ],
  });
  expect(item.options.map((option) => option.label).sort()).toEqual([
    "/work/app (Name of h1)",
    "/work/app (Name of h2)",
    "/work/site",
  ]);
});

it("orders a person's own labels first and hides Automation unless it is on", () => {
  const label = (
    name: string,
    ownerId: string,
    kind: LabelDefinition["kind"],
  ): LabelDefinition => ({
    ownerId,
    labelId: name,
    kind,
    systemKey: null,
    name,
    color: null,
    version: "1",
  });
  const from: FilterFacts = {
    ...facts,
    labels: [
      label("Theirs", "other", "custom"),
      label("Mine", "user", "custom"),
    ],
    labelNames: ["Automation", "Loose", "Theirs", "Mine"],
  };
  expect(values("label", DEFAULT_HISTORY_SEARCH, from)).toEqual([
    "Mine",
    "Theirs",
    "Loose",
  ]);
  expect(
    values(
      "label",
      { ...DEFAULT_HISTORY_SEARCH, labelNames: ["Automation"] },
      from,
    ),
  ).toContain("Automation");
});

it("only lets filters that are on be changed on a computer that cannot combine them", () => {
  const old: FilterFacts = {
    ...facts,
    combines: false,
    labelNames: ["Bug"],
    environments: [
      { value: "env", label: "Env", personal: false },
      { value: "two", label: "Two", personal: false },
    ],
  };
  const environment = section("environment", chosen, old);
  expect(environment.options.map((option) => option.value)).toEqual(["env"]);
  expect(environment.canAdd).toBe(false);
  expect(
    section("label", { ...chosen, taskKinds: ["factory"] }, old).canAdd,
  ).toBe(false);
  expect(section("label", chosen, old).canAdd).toBe(true);
});
