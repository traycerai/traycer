/**
 * How a thread's `anchorRemovedAt` lands in the chat record table: fill-only,
 * from a list answer, a stream upsert and the confirmed point read alike. A
 * present value fills a missing one; nothing a row omits ever erases it, and a
 * second present value never replaces the first. The `getCurrentUserId: () =>
 * null` convention is the one `chat-record-key-collision.test.ts` explains.
 */
import { describe, expect, it } from "vitest";
import type { ChatRecordSummaryV112 } from "@traycer/protocol/host/epic/chat-records";
import {
  createChatRecordTable,
  type ChatRecordTable,
} from "../runtime/chat-record-table";

const CHAT_ID = "thread-1";
const FIRST = 100;
const SECOND = 200;

function record(
  overrides: Partial<ChatRecordSummaryV112>,
): ChatRecordSummaryV112 {
  return {
    chatId: CHAT_ID,
    ownerUserId: "user-a",
    originHostId: "host-1",
    title: "A thread",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 5,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ...overrides,
  };
}

function freshTable(): ChatRecordTable {
  return createChatRecordTable({
    getCurrentUserId: () => null,
    onBeforePublish: () => undefined,
    now: () => 0,
  });
}

type Table = ChatRecordTable;

interface Arrival {
  readonly name: string;
  /** Lands `row` the way this path does. */
  readonly land: (table: Table, row: ChatRecordSummaryV112) => void;
}

const LIST: Arrival = {
  name: "a list answer",
  land: (table, row) => {
    table.applyRecords([row], null);
  },
};

const STREAM: Arrival = {
  name: "a stream upsert",
  land: (table, row) => {
    table.applyDelta({ kind: "upsert", epicId: "epic-1", record: row });
  },
};

const ARRIVALS = [LIST, STREAM];

function heldRemovedAt(table: Table): number | undefined {
  return table.current().byId[CHAT_ID].anchorRemovedAt;
}

describe.each(ARRIVALS)("anchorRemovedAt from $name", ({ land }) => {
  it("fills at an equal revision and moves no other held field", () => {
    const table = freshTable();
    land(table, record({}));
    const before = table.current().byId[CHAT_ID];

    land(
      table,
      record({
        anchorRemovedAt: FIRST,
        title: "Renamed",
        updatedAt: 99,
        archived: true,
        archivedAt: 99,
      }),
    );

    const after = table.current().byId[CHAT_ID];
    expect(after.anchorRemovedAt).toBe(FIRST);
    expect({ ...after, anchorRemovedAt: undefined }).toEqual({
      ...before,
      anchorRemovedAt: undefined,
    });
  });

  it("fills from a newer revision", () => {
    const table = freshTable();
    land(table, record({}));

    land(table, record({ revision: 6, anchorRemovedAt: FIRST }));

    expect(heldRemovedAt(table)).toBe(FIRST);
  });

  it.each([
    { origin: "own", revision: 5 },
    { origin: "own", revision: 6 },
    { origin: "foreign", revision: 5 },
    { origin: "foreign", revision: 6 },
  ] as const)(
    "keeps a held value against a $origin row without it at revision $revision",
    ({ origin, revision }) => {
      const table = freshTable();
      land(table, record({ anchorRemovedAt: FIRST }));

      land(table, record({ origin, revision }));

      expect(heldRemovedAt(table)).toBe(FIRST);
    },
  );

  it.each([5, 6])(
    "keeps the first of two present values, the second arriving at revision %i",
    (revision) => {
      const table = freshTable();
      land(table, record({ anchorRemovedAt: FIRST }));

      land(table, record({ revision, anchorRemovedAt: SECOND }));

      expect(heldRemovedAt(table)).toBe(FIRST);
    },
  );

  it("takes nothing from an older revision when no value is held", () => {
    const table = freshTable();
    land(table, record({}));

    land(table, record({ revision: 4, anchorRemovedAt: FIRST }));

    expect(heldRemovedAt(table)).toBeUndefined();
  });
});

describe("anchorRemovedAt across the two paths", () => {
  it("keeps the value when a list dispatched after stream 6 answers at 5", () => {
    const table = freshTable();
    STREAM.land(table, record({ revision: 6, anchorRemovedAt: FIRST }));
    const issuedAtSeq = table.ingestSeq();

    table.applyRecords([record({ revision: 5 })], issuedAtSeq);

    expect(heldRemovedAt(table)).toBe(FIRST);
  });

  it("keeps the value when stream 5 follows list 6", () => {
    const table = freshTable();
    LIST.land(table, record({ revision: 6, anchorRemovedAt: FIRST }));

    STREAM.land(table, record({ revision: 5 }));

    expect(heldRemovedAt(table)).toBe(FIRST);
  });

  it.each([
    { name: "a list answer", land: LIST.land },
    { name: "a stream upsert", land: STREAM.land },
  ])("keeps the value of list 6 against $name at 6 without it", ({ land }) => {
    const table = freshTable();
    LIST.land(table, record({ revision: 6, anchorRemovedAt: FIRST }));

    land(table, record({ revision: 6 }));

    expect(heldRemovedAt(table)).toBe(FIRST);
  });

  it("keeps the value on a row whose home a delta left unknown, against a later older snapshot", () => {
    const table = freshTable();
    // A delta states no home, so the held row's home is unknown and a later
    // snapshot is admitted even at an older revision to supply it.
    STREAM.land(table, record({ revision: 6, anchorRemovedAt: FIRST }));

    table.applyRecords([record({ revision: 5, docResident: true })], null);

    expect(heldRemovedAt(table)).toBe(FIRST);
  });
});

describe("anchorRemovedAt from the confirmed point read", () => {
  it("never erases a held value, at a newer revision", () => {
    const table = freshTable();
    LIST.land(table, record({ anchorRemovedAt: FIRST }));

    table.applyConfirmedMutation({
      kind: "upsert",
      record: record({ revision: 6, title: "Renamed" }),
    });

    expect(table.current().byId[CHAT_ID].title).toBe("Renamed");
    expect(heldRemovedAt(table)).toBe(FIRST);
  });

  it("fills a missing value from the row it carries", () => {
    const table = freshTable();
    LIST.land(table, record({}));
    const stating = record({
      revision: 6,
      title: "Renamed",
      anchorRemovedAt: FIRST,
    });

    table.applyConfirmedMutation({ kind: "upsert", record: stating });

    expect(table.current().byId[CHAT_ID].title).toBe("Renamed");
    expect(heldRemovedAt(table)).toBe(FIRST);
  });
});
