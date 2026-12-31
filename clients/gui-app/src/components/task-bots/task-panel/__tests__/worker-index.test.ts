import { describe, expect, it } from "vitest";
import {
  bot as taskBot,
  worker as taskWorker,
} from "@/components/task-bots/task-panel/__tests__/task-chat-row-fixture";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import { orderWorkers, workerSummary } from "../worker-index";
import { workerIndexForTest } from "./worker-index-test-helper";

const HOST = "host-workers";

function bot(id: string) {
  return taskBot(id, {
    hostId: HOST,
    createdAt: 1,
  });
}

function worker(
  id: string,
  parentId: string,
  createdAt: number,
  archivedAt: number | null,
) {
  return taskWorker(id, parentId, {
    hostId: HOST,
    createdAt,
    archivedAt,
  });
}

describe("indexWorkers", () => {
  it("keeps direct parentage through an archived worker and inherits its archive state", () => {
    const workerIndex = workerIndexForTest(
      [
        bot("bot"),
        worker("A", "bot", 1, null),
        worker("B", "A", 2, 20),
        worker("C", "B", 3, null),
      ],
      [],
      null,
    );

    expect(workerIndex.children.get("bot")).toEqual(["A"]);
    expect(
      workerIndex.children
        .get("A")
        ?.map((id) => [id, workerIndex.workers.get(id)?.archived]),
    ).toEqual([["B", true]]);
    expect(
      workerIndex.children
        .get("B")
        ?.map((id) => [id, workerIndex.workers.get(id)?.archived]),
    ).toEqual([["C", true]]);
    expect(workerIndex.liveCount.get("A")).toBeUndefined();
    expect(workerIndex.liveCount.get("B")).toBeUndefined();
  });

  it("orders failures, then asks, then newest starts, and only reorders changed siblings", () => {
    const workerIndex = workerIndexForTest(
      [
        bot("bot"),
        worker("old", "bot", 1, null),
        worker("ask", "bot", 2, null),
        worker("new", "bot", 3, null),
        worker("fail", "bot", 4, null),
        worker("both", "bot", 5, null),
      ],
      [],
      null,
    );
    const failKey = chatFailureKey(HOST, "fail");
    const needs = new Map([
      ["ask", { kind: "question" }],
      ["both", { kind: "question" }],
    ]);
    const first = orderWorkers(
      workerIndex,
      new Map([
        [failKey, true],
        [chatFailureKey(HOST, "both"), true],
      ]),
      needs,
      null,
    );

    expect(first.changed.get("bot") ?? workerIndex.children.get("bot")).toEqual(
      ["both", "fail", "ask", "new", "old"],
    );

    const later = orderWorkers(
      workerIndex,
      new Map([
        [chatFailureKey(HOST, "new"), true],
        [chatFailureKey(HOST, "both"), true],
      ]),
      needs,
      first,
    );
    expect(later.changed.get("bot")).toEqual([
      "both",
      "new",
      "ask",
      "fail",
      "old",
    ]);
  });

  it("ranks a live sibling from an urgent descendant behind its closed arrow", () => {
    const workerIndex = workerIndexForTest(
      [
        bot("bot"),
        worker("newer-sibling", "bot", 20, null),
        worker("ancestor", "bot", 10, null),
        worker("failed-descendant", "ancestor", 30, null),
      ],
      [],
      null,
    );
    const failure = chatFailureKey(HOST, "failed-descendant");
    const failed = orderWorkers(
      workerIndex,
      new Map([[failure, true]]),
      new Map(),
      null,
    );

    expect(failed.changed.get("bot")).toEqual(["ancestor", "newer-sibling"]);
    expect(failed.priority.get("ancestor")).toBe("failed");
    expect(failed.priority.get("failed-descendant")).toBe("failed");

    const asking = orderWorkers(
      workerIndex,
      new Map(),
      new Map([["failed-descendant", { kind: "approval" }]]),
      failed,
    );
    expect(asking.changed.get("bot")).toEqual(["ancestor", "newer-sibling"]);
    expect(asking.priority.get("ancestor")).toBe("asking");
  });

  it("reuses structural sibling order after an unrelated rename and dirties only the changed parent's urgency order", () => {
    const original = [
      bot("bot"),
      bot("other-bot"),
      worker("a", "bot", 1, null),
      worker("b", "bot", 2, null),
      worker("c", "other-bot", 3, null),
      worker("d", "other-bot", 4, null),
    ];
    const firstIndex = workerIndexForTest(original, [], null);
    const failures = new Map([[chatFailureKey(HOST, "a"), true]]);
    const firstOrder = orderWorkers(firstIndex, failures, new Map(), null);
    expect(firstOrder.changed.get("bot")).toEqual(["a", "b"]);
    const renamed = original.map((row) =>
      row.id === "c" ? { ...row, title: "A different title" } : row,
    );
    const nextIndex = workerIndexForTest(renamed, [], firstIndex);

    expect(nextIndex.children.get("bot")).toBe(firstIndex.children.get("bot"));
    expect(nextIndex.children.get("other-bot")).toBe(
      firstIndex.children.get("other-bot"),
    );
    const nextOrder = orderWorkers(
      nextIndex,
      new Map([
        [chatFailureKey(HOST, "a"), true],
        [chatFailureKey(HOST, "c"), true],
      ]),
      new Map(),
      firstOrder,
    );

    expect(nextOrder.changed.get("bot")).toBe(firstOrder.changed.get("bot"));
    expect(nextOrder.changed.get("other-bot")).toEqual(["c", "d"]);

    const resorted = workerIndexForTest(
      renamed.map((row) => (row.id === "a" ? { ...row, createdAt: 99 } : row)),
      [],
      nextIndex,
    );
    expect(resorted.children.get("bot")).toEqual(["a", "b"]);
    expect(resorted.children.get("other-bot")).toBe(
      nextIndex.children.get("other-bot"),
    );
  });

  it("summarizes live descendants at every ancestor and excludes archived workers", () => {
    const workerIndex = workerIndexForTest(
      [
        bot("bot"),
        worker("parent", "bot", 1, null),
        worker("active", "parent", 2, null),
        worker("archived", "parent", 3, 30),
      ],
      [],
      null,
    );
    const failed = orderWorkers(
      workerIndex,
      new Map([[chatFailureKey(HOST, "archived"), true]]),
      new Map(),
      null,
    );

    const summary = workerSummary(
      workerIndex,
      failed,
      new Set(["active", "archived"]),
      null,
    );
    expect(summary.counts.get("parent")).toEqual({
      failed: 0,
      asking: 0,
      working: 1,
    });
    expect(summary.counts.get("bot")).toEqual({
      failed: 0,
      asking: 0,
      working: 1,
    });
  });

  it("counts a descendant urgency once at each ancestor and clears its stale asking rank", () => {
    const workerIndex = workerIndexForTest(
      [
        bot("bot"),
        worker("parent", "bot", 1, null),
        worker("middle", "parent", 2, null),
        worker("leaf", "middle", 3, null),
      ],
      [],
      null,
    );
    const asking = orderWorkers(
      workerIndex,
      new Map(),
      new Map([["parent", { kind: "question" }]]),
      null,
    );
    const askingSummary = workerSummary(workerIndex, asking, new Set(), null);
    expect(askingSummary.counts.get("bot")).toEqual({
      failed: 0,
      asking: 1,
      working: 0,
    });

    const failed = orderWorkers(
      workerIndex,
      new Map([[chatFailureKey(HOST, "leaf"), true]]),
      new Map([["parent", { kind: "question" }]]),
      asking,
    );
    const failedSummary = workerSummary(
      workerIndex,
      failed,
      new Set(),
      askingSummary,
    );
    expect(failed.priority.get("parent")).toBe("failed");
    expect(failed.priority.get("leaf")).toBe("failed");
    expect(failedSummary.counts.get("middle")).toEqual({
      failed: 1,
      asking: 0,
      working: 0,
    });
    expect(failedSummary.counts.get("parent")).toEqual({
      failed: 1,
      asking: 0,
      working: 0,
    });
    expect(failedSummary.counts.get("bot")).toEqual({
      failed: 1,
      asking: 1,
      working: 0,
    });

    const cleared = orderWorkers(
      workerIndex,
      new Map([[chatFailureKey(HOST, "leaf"), true]]),
      new Map(),
      failed,
    );
    const clearedSummary = workerSummary(
      workerIndex,
      cleared,
      new Set(),
      failedSummary,
    );
    expect(clearedSummary.counts.get("bot")).toEqual({
      failed: 1,
      asking: 0,
      working: 0,
    });
  });
});
