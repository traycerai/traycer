import { describe, expect, it } from "vitest";
import {
  historyRowLabel,
  historySearchMatch,
} from "@/components/epics/history-row-facts";
import {
  LABEL_VIEWER_ID,
  ownTaskLabel,
} from "@/__tests__/organization-label-fixtures";
import { historyItem } from "./history-item-fixture";

const LABELS = [
  ownTaskLabel("Security", null),
  ownTaskLabel("Infra", null),
  ownTaskLabel("Release", null),
];

describe("historyRowLabel", () => {
  it.each<readonly [ReadonlyArray<string>, string]>([
    [["release"], "Release"],
    [[], "Infra"],
  ])(
    "under the label filter %j names %s and counts the rest",
    (filter, name) => {
      const shown = historyRowLabel(LABELS, filter, LABEL_VIEWER_ID);

      expect([shown?.label.name, shown?.others]).toEqual([name, 2]);
    },
  );
});

describe("historySearchMatch", () => {
  const item = historyItem({
    title: "Retry the upload",
    worktreeBranches: ["fix/timeout"],
    pullRequestNumbers: ["7431"],
    linkedRepos: ["acme/gui-app"],
  });

  it.each([
    ["upload", null],
    ["timeout", { field: "Branch", text: "fix/timeout" }],
    ["PR #7431", { field: "Pull request", text: "#7431" }],
    ["gui", { field: "Repository", text: "gui-app" }],
    ["acme", { field: "Repository", text: "acme/gui-app" }],
    // A fuzzy hit the row has no text to show for.
    ["uplod", null],
  ])("says what %j found", (query, match) => {
    expect(historySearchMatch(item, query)).toEqual(match);
  });
});
