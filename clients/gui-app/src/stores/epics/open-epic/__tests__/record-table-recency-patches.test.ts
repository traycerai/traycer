/**
 * `applyTouches` - the third write path `record-table.ts`'s module doc names:
 * what an `unchanged` `epic.listChatRecords` answer delivers instead of rows,
 * and how it interacts with the shared fence, revision guard, and retraction
 * machinery.
 *
 * Driven against `createChatRecordTable` directly - no store, no React -
 * because the reconciliation this pins lives entirely in the table layer.
 */
import { describe, expect, it } from "vitest";
import type {
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV17,
} from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import { createChatRecordTable } from "../runtime/chat-record-table";

type ListedRow = ChatRecordSummaryV17 &
  Pick<ChatRecordSummaryStreamV112, "ownerEpoch">;

const EPIC_ID = "epic-recency";
const OWNER_A = "user-a";
const OWNER_B = "user-b";

/** Mirrors `chat-record-key-collision.test.ts`'s `record()` fixture. */
function chatRow(overrides: Partial<ListedRow>): ListedRow {
  return {
    chatId: "chat-1",
    ownerUserId: OWNER_A,
    originHostId: "host-1",
    title: "A chat",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    ownerEpoch: 0,
    ...overrides,
  };
}

function freshChatTable() {
  return createChatRecordTable({
    getCurrentUserId: () => null,
    servingHostId: () => "host-serving",
    onBeforePublish: () => undefined,
    now: () => 0,
  });
}

function chatTableForViewer(getCurrentUserId: () => string | null) {
  return createChatRecordTable({
    getCurrentUserId,
    servingHostId: () => "host-serving",
    onBeforePublish: () => undefined,
    now: () => 0,
  });
}

describe("applyTouches - a strictly-greater patch lands (T1)", () => {
  it("moves the held row's updatedAt and reports no retraction", () => {
    const table = freshChatTable();
    table.applyRecords(
      [chatRow({ chatId: "c1", revision: 5, updatedAt: 10 })],
      null,
    );

    const patch: RecordListRecencyPatch = {
      id: "c1",
      ownerUserId: OWNER_A,
      updatedAt: 99,
      revision: 6,
    };
    const publication = table.applyTouches([patch], null);

    expect(publication).not.toBeNull();
    expect(publication?.chatRetractions).toBeNull();
    expect(table.current().byId.c1.updatedAt).toBe(99);
  });
});

describe("applyTouches - equal or lower revision is dropped (T2)", () => {
  it("drops a patch at the SAME revision as the held row", () => {
    const table = freshChatTable();
    table.applyRecords(
      [chatRow({ chatId: "c1", revision: 5, updatedAt: 10 })],
      null,
    );

    const publication = table.applyTouches(
      [{ id: "c1", ownerUserId: OWNER_A, updatedAt: 500, revision: 5 }],
      null,
    );

    expect(publication).toBeNull();
    expect(table.current().byId.c1.updatedAt).toBe(10);
  });

  it("drops a patch at a LOWER revision than the held row", () => {
    const table = freshChatTable();
    table.applyRecords(
      [chatRow({ chatId: "c1", revision: 5, updatedAt: 10 })],
      null,
    );

    const publication = table.applyTouches(
      [{ id: "c1", ownerUserId: OWNER_A, updatedAt: 500, revision: 3 }],
      null,
    );

    expect(publication).toBeNull();
    expect(table.current().byId.c1.updatedAt).toBe(10);
  });
});

describe("applyTouches - a patch naming no held row is dropped (T3)", () => {
  it("drops a patch for a row the table has never held, and creates none", () => {
    const table = freshChatTable();

    const publication = table.applyTouches(
      [{ id: "ghost", ownerUserId: OWNER_A, updatedAt: 5, revision: 1 }],
      null,
    );

    expect(publication).toBeNull();
    expect(table.current().allIds).not.toContain("ghost");
  });

  it("drops a patch for a RETRACTED id and does not resurrect it", () => {
    const table = freshChatTable();
    table.applyRecords([chatRow({ chatId: "c2", revision: 1 })], null);
    table.applyDelta({
      kind: "remove",
      epicId: EPIC_ID,
      chatId: "c2",
      ownerUserId: OWNER_A,
      originHostId: "host-1",
      ownerEpoch: 0,
      reason: "deleted",
    });
    expect(table.current().allIds).not.toContain("c2");

    const publication = table.applyTouches(
      [{ id: "c2", ownerUserId: OWNER_A, updatedAt: 99, revision: 5 }],
      null,
    );

    expect(publication).toBeNull();
    expect(table.current().allIds).not.toContain("c2");
  });
});

describe("applyTouches - owner-qualified identity (T4)", () => {
  it("moves only the named owner's row when two owners hold the same bare id", () => {
    const SHARED_ID = "chat-shared";
    let viewer: string | null = OWNER_A;
    const table = chatTableForViewer(() => viewer);

    table.applyRecords(
      [
        chatRow({
          ownerUserId: OWNER_A,
          chatId: SHARED_ID,
          origin: "foreign",
          revision: 5,
          updatedAt: 10,
        }),
        chatRow({
          ownerUserId: OWNER_B,
          chatId: SHARED_ID,
          origin: "foreign",
          revision: 5,
          updatedAt: 10,
        }),
      ],
      null,
    );

    // The patch names OWNER_B alone.
    table.applyTouches(
      [{ id: SHARED_ID, ownerUserId: OWNER_B, updatedAt: 77, revision: 6 }],
      null,
    );

    viewer = OWNER_B;
    expect(
      table.republishForCurrentUser()?.chatRecords.byId[SHARED_ID]?.updatedAt,
    ).toBe(77);

    // OWNER_A's retained row must be untouched by a patch that never named it.
    viewer = OWNER_A;
    expect(
      table.republishForCurrentUser()?.chatRecords.byId[SHARED_ID]?.updatedAt,
    ).toBe(10);
  });
});

describe("applyTouches - a touch survives a snapshot issued before it (T5)", () => {
  it("keeps the patched updatedAt through a stale-issued snapshot of the same row", () => {
    const table = freshChatTable();
    table.applyRecords(
      [chatRow({ chatId: "c1", revision: 5, updatedAt: 10 })],
      null,
    );

    const issuedBeforeThePatch = table.ingestSeq();

    table.applyTouches(
      [{ id: "c1", ownerUserId: OWNER_A, updatedAt: 50, revision: 6 }],
      null,
    );

    // A snapshot re-serving the SAME row still at revision 5, but stamped
    // with the fence captured BEFORE the patch landed - the answer could not
    // have known about it.
    table.applyRecords(
      [chatRow({ chatId: "c1", revision: 5, updatedAt: 10 })],
      issuedBeforeThePatch,
    );

    expect(table.current().byId.c1.updatedAt).toBe(50);
  });
});

describe("applyTouches does not advance the snapshot fence (T6)", () => {
  it("lets a touched row survive a later EMPTY snapshot with no fence of its own", () => {
    const table = freshChatTable();
    table.applyRecords(
      [chatRow({ chatId: "c1", revision: 5, updatedAt: 10 })],
      null,
    );

    table.applyTouches(
      [{ id: "c1", ownerUserId: OWNER_A, updatedAt: 50, revision: 6 }],
      null,
    );

    // `issuedAtSeq: null` - the dispatch-with-no-session case - falls back to
    // `snapshotFence`, which is where the FIRST (rows) answer left it. If
    // `applyTouches` had advanced that fence to its own `ingestSeq`, this
    // empty snapshot's omission would clear it: the fence would then sit
    // past the touched row's own sequence number and the omission-retraction
    // rule would delete it.
    table.applyRecords([], null);

    expect(table.current().byId.c1.updatedAt).toBe(50);
    expect(table.current().allIds).toContain("c1");
  });
});

describe("applyTouches - ambiguous multi-host patch withholds the list stamp (T7)", () => {
  it("bumps snapshotIncompleteSeq without mutating either copy when two hosts hold the same (ownerUserId, chatId)", () => {
    const table = freshChatTable();
    table.applyRecords(
      [
        chatRow({
          chatId: "c1",
          originHostId: "host-1",
          ownerEpoch: 0,
          revision: 5,
          updatedAt: 10,
        }),
        chatRow({
          chatId: "c1",
          originHostId: "host-2",
          ownerEpoch: 1,
          revision: 5,
          updatedAt: 20,
        }),
      ],
      null,
    );
    const incompleteBefore = table.snapshotIncompleteSeq();

    const publication = table.applyTouches(
      [{ id: "c1", ownerUserId: OWNER_A, updatedAt: 99, revision: 6 }],
      null,
    );

    expect(publication).toBeNull();
    expect(table.current().byId.c1.updatedAt).toBe(20);
    expect(table.snapshotIncompleteSeq()).toBe(incompleteBefore + 1);
  });
});
