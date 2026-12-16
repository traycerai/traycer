import { describe, expect, it } from "vitest";
import type {
  HostWorkItemsAttentionResponse,
  WorkItemHistoryEntry,
} from "@traycer/protocol/host/factory-dashboard";
import {
  attentionCountLabel,
  attentionScopeNote,
  attentionShownLabel,
  attentionWaitingLabel,
  historyActorLabel,
  historyShownNote,
  historyTransitionLabel,
  mergeAttentionPages,
  staleAfterDays,
  type AttentionRow,
} from "@/lib/factory-dashboard/factory-work-attention";
import { workItemFixture } from "./factory-work-fixtures";

const WEEK_MS = 604_800_000;

function row(
  itemId: string,
  reasons: AttentionRow["reasons"],
  waitingSince: number,
): AttentionRow {
  return { item: workItemFixture({ itemId }), reasons, waitingSince };
}

function page(rows: readonly AttentionRow[]): HostWorkItemsAttentionResponse {
  return {
    asOfAt: 0,
    staleAfterMs: WEEK_MS,
    counts: {
      confirmedOpen: 0,
      pendingReport: 0,
      stale: 0,
      total: rows.length,
    },
    items: [...rows],
    nextCursor: null,
  };
}

function entry(overrides: Partial<WorkItemHistoryEntry>): WorkItemHistoryEntry {
  return {
    version: 1,
    transition: "deliver",
    actorKind: "bot",
    actorEpicId: "epic-1",
    statusAfter: "delivered",
    occurredAt: 0,
    iterationCounted: false,
    ref: null,
    ...overrides,
  };
}

describe("staleAfterDays", () => {
  it("rounds the host's threshold to days, never under one", () => {
    expect(staleAfterDays(WEEK_MS)).toBe(7);
    expect(staleAfterDays(3 * 86_400_000)).toBe(3);
    expect(staleAfterDays(3_600_000)).toBe(1);
  });
});

describe("attentionCountLabel", () => {
  it("counts distinct items, singular and plural", () => {
    expect(attentionCountLabel("confirmed_open", 1, 7)).toBe(
      "1 item with open defects",
    );
    expect(attentionCountLabel("confirmed_open", 2, 7)).toBe(
      "2 items with open defects",
    );
    expect(attentionCountLabel("pending_report", 1, 7)).toBe(
      "1 item with pending reports",
    );
    expect(attentionCountLabel("stale", 3, 7)).toBe(
      "3 items unchanged 7+ days",
    );
  });
});

describe("attentionScopeNote", () => {
  it("covers all dates and names each label the queue is narrowed to", () => {
    expect(attentionScopeNote([])).toBe("Across all dates.");
    expect(attentionScopeNote([{ key: "area", value: "alerts" }])).toBe(
      "Across all dates. Only items labelled area=alerts.",
    );
    expect(
      attentionScopeNote([
        { key: "area", value: "alerts" },
        { key: "team", value: "core" },
      ]),
    ).toBe("Across all dates. Only items labelled area=alerts and team=core.");
  });
});

describe("attentionShownLabel", () => {
  it("says how much of the queue is on screen", () => {
    expect(attentionShownLabel(10, 23)).toBe("Showing 10 of 23");
    expect(attentionShownLabel(3, 3)).toBe("3 items");
    expect(attentionShownLabel(1, 1)).toBe("1 item");
  });
});

describe("mergeAttentionPages", () => {
  it("keeps each item once, in first-seen order, and skips a page not yet read", () => {
    const merged = mergeAttentionPages([
      page([row("a", ["stale"], 1), row("b", ["stale"], 2)]),
      undefined,
      page([row("b", ["stale"], 2), row("c", ["stale"], 3)]),
    ]);
    expect(merged.map((entryRow) => entryRow.item.itemId)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

describe("history labels", () => {
  it("words a transition by what it did", () => {
    expect(
      historyTransitionLabel(
        entry({ transition: "register", statusAfter: "draft" }),
      ),
    ).toBe("Started as a draft");
    expect(
      historyTransitionLabel(
        entry({ transition: "register", statusAfter: "delivered" }),
      ),
    ).toBe("Registered");
    expect(
      historyTransitionLabel(
        entry({ transition: "iterate", statusAfter: "revising" }),
      ),
    ).toBe("Revision started");
    expect(
      historyTransitionLabel(
        entry({ transition: "iterate", statusAfter: "delivered" }),
      ),
    ).toBe("Revised");
    expect(historyTransitionLabel(entry({ transition: "deliver" }))).toBe(
      "Delivered",
    );
  });

  it("names an actor by kind, and one from another task only as that", () => {
    expect(historyActorLabel(entry({ actorKind: "worker" }), "epic-1")).toBe(
      "a worker",
    );
    expect(historyActorLabel(entry({ actorEpicId: "epic-2" }), "epic-1")).toBe(
      "another task",
    );
  });

  it("says when older changes were left out", () => {
    expect(historyShownNote(200, 340)).toBe(
      "Showing the latest 200 of 340 changes.",
    );
    expect(historyShownNote(3, 3)).toBeNull();
  });
});

describe("attentionWaitingLabel", () => {
  const waitingSince = Date.UTC(2026, 7, 3, 12);
  const both = row("a", ["confirmed_open", "stale"], waitingSince);

  it("names the most urgent reason among those asked for", () => {
    expect(attentionWaitingLabel(both, null)).toBe("Defect confirmed Aug 3");
    expect(attentionWaitingLabel(both, "stale")).toBe("Last changed Aug 3");
    expect(
      attentionWaitingLabel(row("b", ["pending_report"], waitingSince), null),
    ).toBe("Reported Aug 3");
  });
});
