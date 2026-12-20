import { describe, expect, it } from "vitest";
import {
  agentSubtreeDeleteIds,
  describeTreeDeleteDisclosure,
} from "@/lib/epic-tree-cascade";
import {
  botDeleteBlock,
  botDeletePlan,
} from "@/lib/task-bots/bot-delete-guard";
import { silentLaneFactories } from "../test-support/lane-session-fixture";
import { openStoreForTest } from "../test-support/open-store-for-test";
import {
  chatProjectionFromRecord,
  chatRecordsSlice,
  chatSlicesEq,
} from "../projection-helpers";
import type { ChatsSlice, HeldChatRecordRow } from "../types";
import {
  makeThreadFamilyRecord,
  THREAD_FAMILY_RECORDS,
  THREAD_FAMILY_WIRE_RECORDS,
} from "../test-support/thread-family-records";

function slice(rows: readonly HeldChatRecordRow[]): ChatsSlice {
  return chatRecordsSlice(rows, null, null);
}

describe("thread operational parents", () => {
  it("projects B → X → Y from record rows while keeping workers at their stored parents", () => {
    const chats = slice(THREAD_FAMILY_RECORDS);

    expect(chats.byId.X).toMatchObject({ parentId: "B", originThreadId: null });
    expect(chats.byId.Y).toMatchObject({ parentId: "B", originThreadId: "X" });
    expect(chats.byId["worker-B"]).toMatchObject({
      parentId: "B",
      originThreadId: null,
    });
    expect(chats.byId["worker-X"]).toMatchObject({
      parentId: "X",
      originThreadId: null,
    });
    expect(chats.byId["worker-Y"]).toMatchObject({
      parentId: "Y",
      originThreadId: null,
    });
  });

  it("only treats a non-empty threadOf as a thread", () => {
    expect(
      chatProjectionFromRecord(
        makeThreadFamilyRecord("stated-thread", "X", undefined, "thread"),
        null,
        null,
      ),
    ).toMatchObject({ parentId: "X", originThreadId: null });
    expect(
      chatProjectionFromRecord(
        makeThreadFamilyRecord("worker-no-thread-of", "X", undefined, "agent"),
        null,
        null,
      ),
    ).toMatchObject({ parentId: "X", originThreadId: null });
    expect(
      chatProjectionFromRecord(
        {
          ...makeThreadFamilyRecord("empty-thread-of", "X", undefined, "agent"),
          threadOf: "",
        },
        null,
        null,
      ),
    ).toMatchObject({ parentId: "X", originThreadId: null });
  });

  it("detects a stored-origin change through chatSlicesEq", () => {
    const fromX = slice(THREAD_FAMILY_RECORDS.slice(0, 3));
    const fromB = slice([
      ...THREAD_FAMILY_RECORDS.slice(0, 2),
      { ...THREAD_FAMILY_RECORDS[2], parentChatId: "B" },
    ]);

    expect(fromX.byId.Y).toMatchObject({ parentId: "B", originThreadId: "X" });
    expect(fromB.byId.Y).toMatchObject({ parentId: "B", originThreadId: null });
    expect(chatSlicesEq(fromX, fromB)).toBe(false);
  });

  it("places Y under B, falls back to a root when B is missing, and keeps workers with their chat", () => {
    const handle = openStoreForTest({
      epicId: "thread-family-tree",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    try {
      handle.store
        .getState()
        .applyChatRecords(THREAD_FAMILY_WIRE_RECORDS, null);
      const { tree } = handle.store.getState();
      expect(tree.childrenByParent.B).toEqual(["X", "Y", "worker-B"]);
      expect(tree.childrenByParent.X).toEqual(["worker-X"]);
      expect(tree.childrenByParent.Y).toEqual(["worker-Y"]);

      handle.store.getState().applyChatRecords(
        THREAD_FAMILY_WIRE_RECORDS.filter((row) => row.chatId !== "B"),
        null,
      );
      const withoutBot = handle.store.getState().tree;
      expect(withoutBot.rootIds).toEqual(["X", "Y", "worker-B"]);
      expect(withoutBot.childrenByParent.X).toEqual(["worker-X"]);
      expect(withoutBot.childrenByParent.B).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  it("keeps X's agent delete local and includes the full thread family in B's bot delete", () => {
    const handle = openStoreForTest({
      epicId: "thread-family-delete",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    try {
      handle.store
        .getState()
        .applyChatRecords(THREAD_FAMILY_WIRE_RECORDS, null);
      const { tree } = handle.store.getState();
      const xDisclosure = describeTreeDeleteDisclosure({
        tree,
        kind: "agent",
        nodeIds: ["X"],
        includeNestedAgents: true,
        nestedAgentsKnown: true,
      });
      expect(xDisclosure.description).toBe(
        "This will delete 1 agent and 1 nested agent. This action cannot be undone.",
      );
      expect([...agentSubtreeDeleteIds(tree, "X")].sort()).toEqual([
        "X",
        "worker-X",
      ]);

      expect(botDeletePlan(handle.store.getState(), "B")).toEqual({
        ids: ["worker-X", "X", "worker-Y", "Y", "worker-B", "B"],
        threads: 2,
        workers: 3,
        blocked: null,
      });
      expect(botDeleteBlock(handle.store.getState(), ["B"])).toBeNull();

      handle.store.getState().applyChatRecords(
        THREAD_FAMILY_WIRE_RECORDS.filter((row) => row.chatId !== "X"),
        null,
      );
      expect(handle.store.getState().tree.nodeById.Y.parentId).toBe("B");
      const survivingBotPlan = botDeletePlan(handle.store.getState(), "B");
      expect(survivingBotPlan.blocked).toBeNull();
      expect(survivingBotPlan.ids).toContain("Y");
      expect(survivingBotPlan.ids).toContain("worker-Y");
    } finally {
      handle.dispose();
    }
  });
});
