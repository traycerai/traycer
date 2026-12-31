import { describe, expect, it } from "vitest";
import {
  bot as taskBot,
  worker as taskWorker,
} from "@/components/task-bots/task-panel/__tests__/task-chat-row-fixture";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import { indexWorkers, orderWorkers, workerSummary } from "../worker-index";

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
    const index = indexWorkers(
      [
        bot("bot"),
        worker("A", "bot", 1, null),
        worker("B", "A", 2, 20),
        worker("C", "B", 3, null),
      ],
      [],
    );

    expect(index.children.get("bot")?.map((row) => row.chat.id)).toEqual(["A"]);
    expect(
      index.children.get("A")?.map((row) => [row.chat.id, row.archived]),
    ).toEqual([["B", true]]);
    expect(
      index.children.get("B")?.map((row) => [row.chat.id, row.archived]),
    ).toEqual([["C", true]]);
    expect(index.liveCount.get("A")).toBeUndefined();
    expect(index.liveCount.get("B")).toBeUndefined();
  });

  it("orders failures, then asks, then newest starts, and only reorders changed siblings", () => {
    const index = indexWorkers(
      [
        bot("bot"),
        worker("old", "bot", 1, null),
        worker("ask", "bot", 2, null),
        worker("new", "bot", 3, null),
        worker("fail", "bot", 4, null),
        worker("both", "bot", 5, null),
      ],
      [],
    );
    const failKey = chatFailureKey(HOST, "fail");
    const needs = new Map([
      ["ask", { kind: "question" }],
      ["both", { kind: "question" }],
    ]);
    const first = orderWorkers(
      index,
      new Map([
        [failKey, true],
        [chatFailureKey(HOST, "both"), true],
      ]),
      needs,
      null,
    );

    expect(
      (first.changed.get("bot") ?? index.children.get("bot"))?.map(
        (row) => row.chat.id,
      ),
    ).toEqual(["both", "fail", "ask", "new", "old"]);

    const later = orderWorkers(
      index,
      new Map([
        [chatFailureKey(HOST, "new"), true],
        [chatFailureKey(HOST, "both"), true],
      ]),
      needs,
      first,
    );
    expect(later.changed.get("bot")?.map((row) => row.chat.id)).toEqual([
      "both",
      "new",
      "ask",
      "fail",
      "old",
    ]);
  });

  it("summarizes live descendants at every ancestor and excludes archived workers", () => {
    const index = indexWorkers(
      [
        bot("bot"),
        worker("parent", "bot", 1, null),
        worker("active", "parent", 2, null),
        worker("archived", "parent", 3, 30),
      ],
      [],
    );
    const failed = orderWorkers(
      index,
      new Map([[chatFailureKey(HOST, "archived"), true]]),
      new Map(),
      null,
    );

    const summary = workerSummary(
      index,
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
});
