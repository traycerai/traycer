import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import { describe, expect, it } from "vitest";
import { matchesElsewhere, prListRows, type PrListRow } from "../prs/list-rows";

const pull = (
  repo: string,
  prNumber: number,
  over: Partial<PrLightItem>,
): PrLightItem => ({
  githubHost: "github.example.com",
  base: { owner: "acme", repo, prNumber },
  prUrl: null,
  state: "open",
  liveness: "live",
  observedAt: null,
  isDraft: false,
  title: `Change ${prNumber}`,
  baseRefName: "main",
  headRefName: `branch-${prNumber}`,
  additions: null,
  deletions: null,
  checksRollup: null,
  reviewDecision: null,
  commentCount: null,
  updatedAt: prNumber,
  repoIdentifier: { owner: "acme", repo },
  repoRole: "superproject",
  linkGroupKey: null,
  owners: [],
  stack: null,
  ...over,
});
const layer = (position: number) => ({
  number: 7,
  baseRefName: "main",
  size: 3,
  position,
});
// A stack of three whose middle layer is not in the list.
const items = [
  pull("web", 1, { stack: layer(1), state: "merged" }),
  pull("web", 3, { stack: layer(3) }),
  pull("api", 9, { title: "Retry uploads", state: "closed" }),
];

const label = (row: PrListRow) => {
  switch (row.kind) {
    case "repo":
      return `repo ${row.label} ${row.count} ${row.open ? "open" : "folded"}`;
    case "pull":
      return `pull ${row.item.base?.prNumber} ${row.rail}`;
    case "stack":
      return "stack";
    case "absent":
      return `absent ${row.count} ${row.rail}`;
    case "base":
      return `base ${row.name} ${row.rail}`;
  }
};
const list = (
  state: "all" | "open",
  query: string,
  folded: readonly string[],
) =>
  prListRows({
    items,
    state,
    query,
    folded: new Set(folded),
    hostId: "host-1",
  }).map(label);

describe("pull request rows", () => {
  it("draws a stack top down, marking the layer the list does not carry", () => {
    expect(list("all", "", ["acme/api"])).toEqual([
      "repo acme/web 2 open",
      "stack",
      "pull 3 first",
      "absent 1 next",
      "pull 1 next",
      "base main next",
      "repo acme/api 1 folded",
    ]);
  });

  it("leaves a filtered layer off the rail without calling it absent", () => {
    expect(list("open", "", [])).toEqual([
      "repo acme/web 1 open",
      "stack",
      "pull 3 first",
      "absent 1 next",
      "base main next",
    ]);
  });

  it("opens a folded repository to show what a search finds", () => {
    expect(list("all", "retry", ["acme/api"])).toEqual([
      "repo acme/api 1 open",
      "pull 9 null",
    ]);
  });

  it("counts only the matches the state filter hides", () => {
    expect(matchesElsewhere(items, "open", "change")).toBe(1);
    expect(matchesElsewhere(items, "open", "retry")).toBe(1);
    expect(matchesElsewhere(items, "all", "change")).toBe(0);
  });
});
