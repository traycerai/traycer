import { describe, expect, it } from "vitest";
import type { HostNotificationsCloudFeedRowV110 } from "@traycer/protocol/host/notifications/contracts";
import type { HostNotificationFeedEntry } from "@/stores/notifications/host-notifications-store";
import {
  EVERY_SEVERITY_COUNTED,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";
import {
  copyRowUnderDelta,
  copyRowsUnderDelta,
  entriesContribution,
  hostPlaneReading,
  joinMarkerPatch,
  mergedCopyDeltaContribution,
  type CopyDeltaJoin,
} from "../host-copy-delta";

function prompt(
  id: string,
  readAt: number | null,
  resolvedAt: number | null,
): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "approval",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Chat",
      taskTitle: "Task",
      approvalId: id,
    },
  };
}

function copyRow(entryId: string): HostNotificationsCloudFeedRowV110 {
  return {
    entryId,
    originHostId: "host-1",
    coalesceKey: `approval:${entryId}`,
    entry: prompt(entryId, null, null),
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

const keepAll = (_entry: HostNotificationFeedEntry): boolean => true;
const FAILURE_OFF: CountedNotificationSeverities = {
  ...EVERY_SEVERITY_COUNTED,
  failure: false,
};

function failure(id: string, readAt: number | null): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "failure",
    outcome: "errored",
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      agentName: "Agent",
      taskTitle: "Task",
      outcome: "errored",
    },
  };
}

function failureCopyRow(entryId: string): HostNotificationsCloudFeedRowV110 {
  return {
    ...copyRow(entryId),
    coalesceKey: `agent.stopped:${entryId}`,
    entry: failure(entryId, null),
  };
}

describe("host copy delta", () => {
  it("MIN-joins read and resolved markers and preserves identity when markers do not move", () => {
    const original = prompt("prompt-1", 20, 25);
    expect(
      joinMarkerPatch(original, { readAt: 12, resolvedAt: 15 }),
    ).toMatchObject({ readAt: 12, resolvedAt: 15 });
    expect(joinMarkerPatch(original, { readAt: 30, resolvedAt: 30 })).toBe(
      original,
    );
  });

  it("hides and patches copy rows without adding a row for an unknown patch id", () => {
    const row = copyRow("entry-1");
    const delta: CopyDeltaJoin = {
      hiddenIds: new Set(["hidden"]),
      patches: new Map([
        ["entry-1", { readAt: 7, resolvedAt: 8 }],
        ["missing", { readAt: 1, resolvedAt: 1 }],
      ]),
    };
    expect(copyRowUnderDelta(row, delta)?.entry).toMatchObject({
      readAt: 7,
      resolvedAt: 8,
    });
    expect(copyRowUnderDelta(copyRow("hidden"), delta)).toBeNull();
    expect(
      Object.keys(copyRowsUnderDelta({ "cloud:entry-1": row }, delta)),
    ).toEqual(["cloud:entry-1"]);
    const unchanged = copyRowsUnderDelta(
      { "cloud:entry-1": row },
      { hiddenIds: new Set(), patches: new Map() },
    );
    expect(unchanged["cloud:entry-1"]).toBe(row);
  });

  it("returns the original copy rows object when there is no delta", () => {
    const rows = { "cloud:entry-1": copyRow("entry-1") };
    expect(copyRowsUnderDelta(rows, null)).toBe(rows);
  });

  it("adds delta rows to contributions while hidden and patched copy rows change the base", () => {
    const held = copyRow("held");
    const added = prompt("host-row", null, null);
    const delta: CopyDeltaJoin = {
      hiddenIds: new Set(["held"]),
      patches: new Map([["patched", { readAt: 1, resolvedAt: 1 }]]),
    };
    const result = mergedCopyDeltaContribution({
      copyRows: { "cloud:held": held, "cloud:patched": copyRow("patched") },
      copyBase: null,
      delta,
      deltaEntries: [added],
      keep: keepAll,
      counted: EVERY_SEVERITY_COUNTED,
    });
    expect(result).toEqual({ unread: 1, attention: 1 });
    const basedOnSummary = mergedCopyDeltaContribution({
      copyRows: { "cloud:held": held, "cloud:patched": copyRow("patched") },
      copyBase: { unread: 2, attention: 2 },
      delta,
      deltaEntries: [added],
      keep: keepAll,
      counted: EVERY_SEVERITY_COUNTED,
    });
    expect(basedOnSummary).toEqual({ unread: 1, attention: 1 });
  });

  it("applies keep to contributions and returns the reading state for matching and stale reports", () => {
    const entries = [
      prompt("included", null, null),
      { ...prompt("done", null, null), severity: "done" as const },
    ];
    const keepPrompt = (entry: HostNotificationFeedEntry) =>
      entry.severity === "needs_action";
    expect(
      entriesContribution(entries, keepPrompt, EVERY_SEVERITY_COUNTED),
    ).toEqual({
      unread: 1,
      attention: 1,
    });
    expect(
      mergedCopyDeltaContribution({
        copyRows: {},
        copyBase: null,
        delta: null,
        deltaEntries: entries,
        keep: keepPrompt,
        counted: EVERY_SEVERITY_COUNTED,
      }),
    ).toEqual({ unread: 1, attention: 1 });
    const matchingDelta = {
      copyVersion: 4,
      hiddenIds: new Set<string>(),
      patches: new Map(),
    };
    expect(
      hostPlaneReading({
        copyReport: 4,
        copyDelta: null,
        currentCopyVersion: 4,
        hostRowsEmpty: false,
      }),
    ).toBe("awaiting");
    expect(
      hostPlaneReading({
        copyReport: 4,
        copyDelta: { ...matchingDelta, copyVersion: 3 },
        currentCopyVersion: 4,
        hostRowsEmpty: false,
      }),
    ).toBe("awaiting");
    expect(
      hostPlaneReading({
        copyReport: 4,
        copyDelta: matchingDelta,
        currentCopyVersion: 4,
        hostRowsEmpty: false,
      }),
    ).toBe("delta");
    expect(
      hostPlaneReading({
        copyReport: 4,
        copyDelta: matchingDelta,
        currentCopyVersion: 5,
        hostRowsEmpty: false,
      }),
    ).toBe("awaiting");
    expect(
      hostPlaneReading({
        copyReport: null,
        copyDelta: matchingDelta,
        currentCopyVersion: 4,
        hostRowsEmpty: false,
      }),
    ).toBe("awaiting");
    expect(
      hostPlaneReading({
        copyReport: null,
        copyDelta: null,
        currentCopyVersion: null,
        hostRowsEmpty: false,
      }),
    ).toBe("released");
    expect(
      hostPlaneReading({
        copyReport: 4,
        copyDelta: null,
        currentCopyVersion: 4,
        hostRowsEmpty: true,
      }),
    ).toBe("released");
  });

  it("subtracts switched-off copy rows hidden or patched by the delta and still held in the copy", () => {
    const result = mergedCopyDeltaContribution({
      copyRows: {
        "cloud:hidden-failure": failureCopyRow("hidden-failure"),
        "cloud:patched-failure": failureCopyRow("patched-failure"),
        "cloud:untouched-failure": failureCopyRow("untouched-failure"),
        "cloud:enabled-prompt": copyRow("enabled-prompt"),
      },
      copyBase: { unread: 4, attention: 4 },
      delta: {
        hiddenIds: new Set(["hidden-failure"]),
        patches: new Map([
          ["patched-failure", { readAt: 11, resolvedAt: null }],
        ]),
      },
      deltaEntries: [],
      keep: keepAll,
      counted: FAILURE_OFF,
    });

    expect(result).toEqual({ unread: 1, attention: 1 });
  });
});
