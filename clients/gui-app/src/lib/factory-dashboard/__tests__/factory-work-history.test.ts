import { describe, expect, it } from "vitest";
import type { WorkItemHistoryEntry } from "@traycer/protocol/host/factory-dashboard";
import {
  historyActorLabel,
  historyShownNote,
  historyTransitionLabel,
} from "@/lib/factory-dashboard/factory-work-history";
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
