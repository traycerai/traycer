import { describe, expect, it } from "vitest";
import type {
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV17,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import {
  createRecordTable,
  type RecordTablePlane,
} from "../runtime/record-table";
import { createChatRecordTable } from "../runtime/chat-record-table";

type StatedWatermark = Pick<ChatRecordSummaryStreamV112, "ownerEpoch">;

const EPIC_ID = "epic-record-table-memory-accounting";

function chatRecord(
  overrides: Partial<ChatRecordSummaryV17 & StatedWatermark>,
): ChatRecordSummaryV17 & StatedWatermark & { readonly publicId: null } {
  return {
    chatId: "chat-accounting",
    ownerUserId: "owner-accounting",
    originHostId: "host-accounting",
    title: "Initial",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

describe("record table retained-row accounting", () => {
  it("charges an accepted upsert and replacement, ignores a stale replay, and releases on removal", () => {
    const table = createChatRecordTable({
      getCurrentUserId: () => null,
      onBeforePublish: () => undefined,
      now: () => 0,
    });

    expect(table.retainedRowSize()).toEqual({
      rawBytes: 0,
      estimatedHeapBytes: 0,
    });

    const first: ChatRecordDelta = {
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatRecord({ title: "First row", revision: 1 }),
    };
    expect(table.applyDelta(first)).not.toBeNull();
    const firstSize = table.retainedRowSize();
    expect(firstSize.rawBytes).toBeGreaterThan(0);
    expect(firstSize.estimatedHeapBytes).toBeGreaterThan(0);

    const staleReplay: ChatRecordDelta = {
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatRecord({
        title: `stale replay ${"old/".repeat(100)}`,
        revision: 1,
      }),
    };
    expect(table.applyDelta(staleReplay)).toBeNull();
    expect(table.retainedRowSize()).toEqual(firstSize);

    const replacement: ChatRecordDelta = {
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatRecord({
        title: `accepted replacement ${"new/".repeat(100)}`,
        revision: 2,
      }),
    };
    expect(table.applyDelta(replacement)).not.toBeNull();
    const replacedSize = table.retainedRowSize();
    expect(replacedSize.rawBytes).toBeGreaterThan(firstSize.rawBytes);
    expect(replacedSize.estimatedHeapBytes).toBeGreaterThan(
      firstSize.estimatedHeapBytes,
    );

    const removal: ChatRecordDelta = {
      kind: "remove",
      epicId: EPIC_ID,
      chatId: "chat-accounting",
      ownerUserId: "owner-accounting",
      originHostId: "host-accounting",
      ownerEpoch: 0,
      reason: "deleted",
    };
    expect(table.applyDelta(removal)).not.toBeNull();
    const removedSize = table.retainedRowSize();
    expect(removedSize.rawBytes).toBeGreaterThan(0);
    expect(removedSize.estimatedHeapBytes).toBeGreaterThan(0);
    expect(table.applyDelta(removal)).toBeNull();
    expect(table.retainedRowSize()).toEqual(removedSize);
  });

  it("charges a retained removal for a never-held row and releases it when retractions are forgotten", () => {
    interface Row {
      readonly id: string;
      readonly revision: number;
      readonly payload: string;
    }
    const emptySlice: readonly Row[] = [];
    const plane: RecordTablePlane<Row, readonly Row[]> = {
      rowKey: (row) => row.id,
      retractionIdOf: (row) => row.id,
      watermarkOf: () => 0,
      nodeIdOf: (row) => row.id,
      isVisibleToUser: () => true,
      supersedesOnSnapshot: (candidate, held) =>
        candidate.revision > held.revision,
      supersedesOnUpsert: (candidate, held) =>
        candidate.revision > held.revision,
      landedRow: (candidate) => candidate,
      recency: null,
      buildSlice: (rows) => rows,
      slicesEq: (left, right) => left.length === right.length,
      emptySlice,
    };
    const table = createRecordTable(plane, {
      getCurrentUserId: () => null,
      onBeforePublish: () => undefined,
      onRowServed: () => undefined,
      onUpsertAdmitted: () => undefined,
    });
    const baseline = table.retainedRowSize();

    const publication = table.applyRemoval(
      "never-held",
      { reason: "deleted", watermark: 0 },
      () => false,
    );
    expect(publication).not.toBeNull();
    expect(publication?.retractions).toEqual(
      new Map([["never-held", "deleted"]]),
    );
    const retained = table.retainedRowSize();
    expect(retained.rawBytes).toBeGreaterThan(baseline.rawBytes);
    expect(retained.estimatedHeapBytes).toBeGreaterThan(
      baseline.estimatedHeapBytes,
    );

    expect(
      table.applyRemoval(
        "never-held",
        { reason: "deleted", watermark: 0 },
        () => false,
      ),
    ).toBeNull();
    expect(table.retainedRowSize()).toEqual(retained);

    table.forgetRetractions();
    expect(table.retainedRowSize()).toEqual(baseline);
  });
});

describe("a scoped refresh settled in one call", () => {
  it("derives the published slice once for a row outcome and an absent outcome together", () => {
    const viewer = "owner-accounting";
    let derivations = 0;
    const table = createChatRecordTable({
      getCurrentUserId: () => viewer,
      onBeforePublish: () => {
        derivations += 1;
      },
      now: () => 0,
    });
    const first = chatRecord({ chatId: "chat-1" });
    const second = chatRecord({ chatId: "chat-2" });
    const request = (
      records: readonly CompatibleChatRecordSummary[],
      answerSequence: number,
    ) => ({
      records,
      answerSequence,
      issuedAtSeq: table.ingestSeq(),
      answeredForViewer: viewer,
      replaceAuthority: false,
    });
    table.applyScopedRecords(request([first, second], 1));
    const omitted = table.applyScopedRecords(request([], 2));
    const targets = omitted?.receipt.omitted ?? [];
    const targetOf = (chatId: string) =>
      targets.filter((target) => target.chatId === chatId);
    expect(targets).toHaveLength(2);
    const before = derivations;

    const settled = table.settleScopedRefresh(
      [
        {
          kind: "row",
          target: targetOf("chat-1")[0],
          row: { ...first, revision: 2, title: "Refreshed" },
        },
        { kind: "absent", target: targetOf("chat-2")[0] },
      ],
      viewer,
      table.ingestSeq(),
    );

    expect([...settled.accepted].sort()).toEqual(["chat-1", "chat-2"]);
    expect(derivations - before).toBe(1);
    expect(table.current().byId["chat-1"].title).toBe("Refreshed");
    expect(table.current().byId["chat-2"]).toBeUndefined();
  });

  it("releases a withdrawn row's retained key on a later omitting cut, and an older cut cannot restore the row", () => {
    const viewer = "owner-accounting";
    const table = createChatRecordTable({
      getCurrentUserId: () => viewer,
      onBeforePublish: () => undefined,
      now: () => 0,
    });
    const first = chatRecord({ chatId: "chat-1" });
    const second = chatRecord({ chatId: "chat-2" });
    const request = (
      records: readonly CompatibleChatRecordSummary[],
      answerSequence: number,
      issuedAtSeq: number,
    ) => ({
      records,
      answerSequence,
      issuedAtSeq,
      answeredForViewer: viewer,
      replaceAuthority: false,
    });
    table.applyScopedRecords(request([first, second], 1, table.ingestSeq()));
    const omitted = table.applyScopedRecords(
      request([first], 2, table.ingestSeq()),
    );
    const target = omitted?.receipt.omitted.find(
      (candidate) => candidate.chatId === "chat-2",
    );
    expect(target).toBeDefined();
    if (target === undefined) return;
    const older = table.ingestSeq();
    table.settleScopedRefresh(
      [{ kind: "absent", target }],
      viewer,
      table.ingestSeq(),
    );
    expect(table.current().byId["chat-2"]).toBeUndefined();
    const withdrawn = table.retainedRowSize();

    table.applyScopedRecords(request([first], 3, table.ingestSeq()));
    const retired = table.retainedRowSize();
    expect(retired.rawBytes).toBeLessThan(withdrawn.rawBytes);
    expect(retired.estimatedHeapBytes).toBeLessThan(
      withdrawn.estimatedHeapBytes,
    );

    table.applyScopedRecords(request([first, second], 4, older));
    expect(table.current().byId["chat-2"]).toBeUndefined();

    table.applyScopedRecords(
      request(
        [first, { ...second, revision: 3, title: "Back" }],
        5,
        table.ingestSeq(),
      ),
    );
    expect(table.current().byId["chat-2"].title).toBe("Back");
  });
});
