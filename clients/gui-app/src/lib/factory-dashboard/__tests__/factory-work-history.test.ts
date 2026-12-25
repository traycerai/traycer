import { describe, expect, it } from "vitest";
import type {
  HostWorkItemsReadResponseV11,
  WorkItemHistoryEntryV11,
  WorkItemReport,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import {
  historyShownNote,
  workItemNow,
  workItemTimeline,
} from "@/lib/factory-dashboard/factory-work-history";
import { workItemFixture } from "./factory-work-fixtures";

const EPIC = "epic-1";
const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2026, 7, 1, 12);

function entry(
  version: number,
  overrides: Partial<WorkItemHistoryEntryV11>,
): WorkItemHistoryEntryV11 {
  return {
    version,
    transition: "deliver",
    actorKind: "bot",
    actorEpicId: EPIC,
    actorAgentId: "agent-canvas",
    statusAfter: "delivered",
    occurredAt: START + version * HOUR,
    iterationCounted: false,
    ref: null,
    ...overrides,
  };
}

function revision(
  version: number,
  overrides: Partial<WorkItemHistoryEntryV11>,
): WorkItemHistoryEntryV11 {
  return entry(version, {
    transition: "iterate",
    iterationCounted: true,
    ...overrides,
  });
}

/** Reported at hour 3, by an agent of the same task. */
function report(overrides: Partial<WorkItemReport>): WorkItemReport {
  return {
    reportId: "report-1",
    state: "confirmed_open",
    reason: "The picker forgets the computer.",
    reporter: { epicId: EPIC, agentId: "agent-reviews", kind: "bot" },
    reportedAt: START + 3 * HOUR,
    confirmedAt: START + 3 * HOUR,
    resolvedAt: null,
    ref: null,
    ...overrides,
  };
}

function answer(
  item: Partial<WorkItemSummary>,
  history: readonly WorkItemHistoryEntryV11[],
  reports: readonly WorkItemReport[] | null,
): HostWorkItemsReadResponseV11 {
  return {
    item: workItemFixture(item),
    history: [...history],
    historyTotal: history.length,
    reports: reports === null ? null : [...reports],
  };
}

function lines(data: HostWorkItemsReadResponseV11): readonly string[] {
  return workItemTimeline(data).map((step) => `${step.lead}${step.tail}`);
}

describe("workItemTimeline", () => {
  it("tells an open defect after what came before it, in the reporter's words", () => {
    const steps = workItemTimeline(
      answer(
        { iterationCount: 2 },
        [
          entry(0, { transition: "register" }),
          revision(1, {}),
          revision(2, {}),
          entry(3, { transition: "report" }),
        ],
        [report({})],
      ),
    );

    expect(steps.map((step) => step.lead)).toEqual([
      "Delivered",
      "Revised 2 times",
      "Defect reported",
    ]);
    expect(steps[2]).toMatchObject({
      defect: true,
      actor: { agentId: "agent-reviews" },
      reason: "The picker forgets the computer.",
    });
  });

  it("lets a fix speak for the revision that made it, by its number", () => {
    expect(
      lines(
        answer(
          { iterationCount: 3 },
          [
            entry(0, { transition: "register" }),
            revision(1, {}),
            entry(3, { transition: "report" }),
            revision(4, {}),
            entry(5, { transition: "resolve" }),
            revision(6, {}),
          ],
          [report({ state: "resolved", resolvedAt: START + 5 * HOUR })],
        ),
      ),
    ).toEqual([
      "Delivered",
      "Revised",
      "Defect reported",
      "Fixed in revision 2",
      "Revised",
    ]);
  });

  describe("with two revisions between the report and its fix", () => {
    const commit = (sha: string) =>
      ({ type: "commit", repo: "acme/app", sha }) as const;
    const fixed = (ref: WorkItemReport["ref"]) =>
      lines(
        answer(
          { iterationCount: 3 },
          [
            entry(0, { transition: "register" }),
            revision(1, {}),
            entry(3, { transition: "report" }),
            revision(4, { ref: commit("aaaaaaa") }),
            revision(5, { ref: commit("bbbbbbb") }),
            entry(6, { transition: "resolve" }),
          ],
          [report({ state: "resolved", resolvedAt: START + 6 * HOUR, ref })],
        ),
      ).at(-1);

    it("names the one the report says fixed it", () => {
      expect(fixed(commit("aaaaaaa"))).toBe("Fixed in revision 2");
    });

    it("names none when the report says none of them", () => {
      expect(fixed(null)).toBe("Fixed");
      expect(fixed(commit("ccccccc"))).toBe("Fixed");
    });
  });

  it("numbers a fix by the item's own count when old changes were left out", () => {
    expect(
      lines(
        answer(
          { iterationCount: 240 },
          [
            entry(3, { transition: "report" }),
            revision(4, {}),
            entry(5, { transition: "resolve" }),
          ],
          [report({ state: "resolved", resolvedAt: START + 5 * HOUR })],
        ),
      ),
    ).toEqual(["Defect reported", "Fixed in revision 240"]);
  });

  it.each([
    ["it may be told of", { epicId: "epic-2", agentId: "agent-far" }],
    ["it may not", { epicId: null, agentId: null }],
  ])(
    "calls a reporter from another task that until its name is read, where %s",
    (_case, reporter) => {
      const [step] = workItemTimeline(
        answer({}, [], [report({ reporter: { ...reporter, kind: "bot" } })]),
      );

      expect(step.actor).toEqual({ ...reporter, fallback: "another task" });
    },
  );

  it("tells the defects from the history alone when the computer sends no reports", () => {
    const steps = workItemTimeline(
      answer(
        { iterationCount: 1 },
        [
          entry(0, { transition: "register" }),
          entry(3, { transition: "report" }),
          revision(4, {}),
          entry(5, { transition: "resolve" }),
        ],
        null,
      ),
    );

    expect(steps.map((step) => step.lead)).toEqual([
      "Delivered",
      "Defect reported",
      "Revised",
      "Defect fixed",
    ]);
    expect(steps.map((step) => step.reason)).toEqual([null, null, null, null]);
  });

  it("leaves the revision being made to where the item stands", () => {
    const data = answer(
      { iterationCount: 1, status: "revising" },
      [
        entry(0, { transition: "register" }),
        revision(1, { statusAfter: "revising" }),
      ],
      [],
    );

    expect(lines(data)).toEqual(["Delivered"]);
    expect(workItemNow(data.item)).toBe("Being revised.");
  });

  it("tells the revision being made when where the item stands is an open defect", () => {
    const data = answer(
      {
        iterationCount: 1,
        status: "revising",
        reports: { pending: 0, confirmedOpen: 1, resolved: 0, dismissed: 0 },
      },
      [
        entry(0, { transition: "register" }),
        entry(3, { transition: "report" }),
        revision(4, { statusAfter: "revising" }),
      ],
      [report({})],
    );

    expect(lines(data)).toEqual(["Delivered", "Defect reported", "Revised"]);
    expect(workItemNow(data.item)).toBe("Not fixed yet.");
  });
});

describe("workItemNow", () => {
  const reports = { pending: 0, confirmedOpen: 0, resolved: 0, dismissed: 0 };

  it.each([
    [{ ...reports, confirmedOpen: 1 }, "Not fixed yet."],
    [{ ...reports, confirmedOpen: 1, resolved: 2 }, "1 defect not fixed yet."],
    [{ ...reports, pending: 1 }, "Not confirmed yet."],
    [{ ...reports, resolved: 2 }, null],
  ])("says where %o stands", (counts, words) => {
    expect(workItemNow(workItemFixture({ reports: counts }))).toBe(words);
  });
});

describe("historyShownNote", () => {
  it("says when older changes were left out", () => {
    expect(historyShownNote(200, 340)).toBe(
      "Showing the latest 200 of 340 changes.",
    );
    expect(historyShownNote(3, 3)).toBeNull();
  });
});
