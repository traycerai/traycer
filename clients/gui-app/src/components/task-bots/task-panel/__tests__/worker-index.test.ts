import { describe, expect, it } from "vitest";
import {
  bot as taskBot,
  worker as taskWorker,
} from "@/components/task-bots/task-panel/__tests__/task-chat-row-fixture";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import { orderWorkers, workerChildren, workerCounts } from "../worker-index";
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
      {
        failures: new Map([
          [failKey, true],
          [chatFailureKey(HOST, "both"), true],
        ]),
        needs,
        activity: { working: new Set(), turn: new Set() },
      },
      null,
    );

    expect(workerChildren(first, "bot", false)?.ids).toEqual([
      "both",
      "fail",
      "ask",
      "new",
      "old",
    ]);

    const later = orderWorkers(
      workerIndex,
      {
        failures: new Map([
          [chatFailureKey(HOST, "new"), true],
          [chatFailureKey(HOST, "both"), true],
        ]),
        needs,
        activity: { working: new Set(), turn: new Set() },
      },
      first,
    );
    expect(workerChildren(later, "bot", false)?.ids).toEqual([
      "both",
      "new",
      "ask",
      "fail",
      "old",
    ]);
  });

  it("ranks a live sibling from a failed descendant ahead of a newer ordinary sibling", () => {
    const index = workerIndexForTest(
      [
        bot("bot"),
        worker("newer-sibling", "bot", 20, null),
        worker("ancestor", "bot", 10, null),
        worker("failed-descendant", "ancestor", 30, null),
      ],
      [],
      null,
    );
    const order = orderWorkers(
      index,
      {
        failures: new Map([[chatFailureKey(HOST, "failed-descendant"), true]]),
        needs: new Map(),
        activity: { working: new Set(), turn: new Set() },
      },
      null,
    );

    expect(workerChildren(order, "bot", false)?.ids).toEqual([
      "ancestor",
      "newer-sibling",
    ]);
    expect(workerCounts(order, "bot")).toEqual({
      failed: 1,
      asking: 0,
      working: 0,
    });
  });

  it("ranks a live sibling from an asking descendant ahead of a newer ordinary sibling", () => {
    const index = workerIndexForTest(
      [
        bot("bot"),
        worker("newer-sibling", "bot", 20, null),
        worker("ancestor", "bot", 10, null),
        worker("asking-descendant", "ancestor", 30, null),
      ],
      [],
      null,
    );
    const order = orderWorkers(
      index,
      {
        failures: new Map(),
        needs: new Map([["asking-descendant", { kind: "approval" }]]),
        activity: { working: new Set(), turn: new Set() },
      },
      null,
    );

    expect(workerChildren(order, "bot", false)?.ids).toEqual([
      "ancestor",
      "newer-sibling",
    ]);
    expect(workerCounts(order, "bot")).toEqual({
      failed: 0,
      asking: 1,
      working: 0,
    });
  });

  it("keeps a working branch at position 51 until failure promotes it, then demotes it when failure clears", () => {
    const index = workerIndexForTest(
      [
        bot("bot"),
        ...Array.from({ length: 50 }, (_, at) =>
          worker(`live-${String(at).padStart(2, "0")}`, "bot", at + 2, null),
        ),
        worker("archived-B", "bot", 1, 9),
        worker("working-leaf", "archived-B", 100, null),
      ],
      [],
      null,
    );
    const working = orderWorkers(
      index,
      {
        failures: new Map(),
        needs: new Map(),
        activity: {
          working: new Set(["working-leaf"]),
          turn: new Set(["working-leaf"]),
        },
      },
      null,
    );
    const workingChildren = workerChildren(working, "bot", false);
    expect(workingChildren?.total).toBe(51);
    expect(workingChildren?.ids.indexOf("archived-B")).toBe(50);

    const failed = orderWorkers(
      index,
      {
        failures: new Map([[chatFailureKey(HOST, "working-leaf"), true]]),
        needs: new Map(),
        activity: {
          working: new Set(["working-leaf"]),
          turn: new Set(["working-leaf"]),
        },
      },
      working,
    );
    const failedChildren = workerChildren(failed, "bot", false);
    expect(failedChildren?.ids[0]).toBe("archived-B");
    expect(workerChildren(failed, "bot", true)?.ids[0]).toBe("archived-B");

    const cleared = orderWorkers(
      index,
      {
        failures: new Map(),
        needs: new Map(),
        activity: {
          working: new Set(["working-leaf"]),
          turn: new Set(["working-leaf"]),
        },
      },
      failed,
    );
    const clearedChildren = workerChildren(cleared, "bot", false);
    expect(clearedChildren?.ids.indexOf("archived-B")).toBe(50);
    expect(clearedChildren?.ids.slice(0, 50)).not.toContain("archived-B");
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
    const firstOrder = orderWorkers(
      firstIndex,
      {
        failures,
        needs: new Map(),
        activity: { working: new Set(), turn: new Set() },
      },
      null,
    );
    expect(workerChildren(firstOrder, "bot", false)?.ids).toEqual(["a", "b"]);
    const renamed = original.map((row) =>
      row.id === "c" ? { ...row, title: "A different title" } : row,
    );
    const nextIndex = workerIndexForTest(renamed, [], firstIndex);

    expect(nextIndex.children.get("bot")).toBe(firstIndex.children.get("bot"));
    expect(nextIndex.children.get("other-bot")).toBe(
      firstIndex.children.get("other-bot"),
    );
    const renamedOrder = orderWorkers(
      nextIndex,
      {
        failures,
        needs: new Map(),
        activity: { working: new Set(), turn: new Set() },
      },
      firstOrder,
    );

    expect(workerChildren(renamedOrder, "bot", false)?.ids).toBe(
      workerChildren(firstOrder, "bot", false)?.ids,
    );
    expect(workerChildren(renamedOrder, "other-bot", false)?.ids).toBe(
      workerChildren(firstOrder, "other-bot", false)?.ids,
    );
    expect(renamedOrder.states).toEqual(firstOrder.states);

    const nextOrder = orderWorkers(
      nextIndex,
      {
        failures: new Map([
          [chatFailureKey(HOST, "a"), true],
          [chatFailureKey(HOST, "c"), true],
        ]),
        needs: new Map(),
        activity: { working: new Set(), turn: new Set() },
      },
      renamedOrder,
    );
    expect(workerChildren(nextOrder, "bot", false)?.ids).toBe(
      workerChildren(renamedOrder, "bot", false)?.ids,
    );
    expect(workerChildren(nextOrder, "other-bot", false)?.ids).toEqual([
      "c",
      "d",
    ]);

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
    const order = orderWorkers(
      workerIndex,
      {
        failures: new Map([[chatFailureKey(HOST, "archived"), true]]),
        needs: new Map(),
        activity: { working: new Set(["active", "archived"]), turn: new Set() },
      },
      null,
    );

    expect(workerCounts(order, "parent")).toEqual({
      failed: 0,
      asking: 0,
      working: 1,
    });
    expect(workerCounts(order, "bot")).toEqual({
      failed: 0,
      asking: 0,
      working: 1,
    });
  });

  it("counts simultaneous parent asking and leaf failure once, then clears only the asking count", () => {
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
    const askingAndFailed = orderWorkers(
      workerIndex,
      {
        failures: new Map([[chatFailureKey(HOST, "leaf"), true]]),
        needs: new Map([["parent", { kind: "question" }]]),
        activity: { working: new Set(), turn: new Set() },
      },
      null,
    );
    expect(workerCounts(askingAndFailed, "middle")).toEqual({
      failed: 1,
      asking: 0,
      working: 0,
    });
    expect(workerCounts(askingAndFailed, "parent")).toEqual({
      failed: 1,
      asking: 0,
      working: 0,
    });
    expect(workerCounts(askingAndFailed, "bot")).toEqual({
      failed: 1,
      asking: 1,
      working: 0,
    });

    const cleared = orderWorkers(
      workerIndex,
      {
        failures: new Map([[chatFailureKey(HOST, "leaf"), true]]),
        needs: new Map(),
        activity: { working: new Set(), turn: new Set() },
      },
      askingAndFailed,
    );
    expect(workerCounts(cleared, "bot")).toEqual({
      failed: 1,
      asking: 0,
      working: 0,
    });
  });

  it("updates one deep urgency path without visiting unrelated deep ancestors", () => {
    const depth = 32;
    const rows = [bot("bot")];
    for (const branch of ["left", "right"]) {
      let parentId = "bot";
      for (let level = 0; level < depth; level++) {
        const id = `${branch}-${level}`;
        rows.push(worker(id, parentId, level, null));
        parentId = id;
      }
    }
    const index = workerIndexForTest(rows, [], null);
    const leftLeaf = `left-${depth - 1}`;
    const rightLeaf = `right-${depth - 1}`;
    let unrelatedAncestorVisits = 0;
    const slots = new Proxy(index.slots, {
      get(target, property): unknown {
        if (property === "get") {
          return (id: string) => {
            if (id.startsWith("right-") && id !== rightLeaf && id !== "right-0")
              unrelatedAncestorVisits += 1;
            return target.get(id);
          };
        }
        return Reflect.get(target, property, target);
      },
    });
    const trackedIndex = { ...index, slots };
    const initial = orderWorkers(
      trackedIndex,
      {
        failures: new Map(),
        needs: new Map(),
        activity: { working: new Set([leftLeaf, rightLeaf]), turn: new Set() },
      },
      null,
    );
    unrelatedAncestorVisits = 0;
    const next = orderWorkers(
      trackedIndex,
      {
        failures: new Map([[chatFailureKey(HOST, leftLeaf), true]]),
        needs: new Map(),
        activity: { working: new Set([rightLeaf]), turn: new Set() },
      },
      initial,
    );
    const visitedAfterUpdate = unrelatedAncestorVisits;

    expect(workerCounts(next, "bot")).toEqual({
      failed: 1,
      asking: 0,
      working: 1,
    });
    expect(workerCounts(next, "right-0")).toEqual(
      workerCounts(initial, "right-0"),
    );
    expect(visitedAfterUpdate).toBe(0);
  });
});
