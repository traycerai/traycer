/**
 * A table never takes in a copy older than one it holds of the same owner's
 * chat, nor keeps one a later copy replaced: either would show again once the
 * later copy is removed. The store's half is
 * `lib/chats/__tests__/scoped-chat-moved-copy.test.ts`.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  LOOKUP_VIEWER,
  lookupRow,
  type ChatLookupRow,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  createChatRecordTable,
  type ChatRecordTable,
} from "../runtime/chat-record-table";

const WATERMARK_ON_B = 2;
const OLDER_ON_A = lookupRow("a", { title: "on A", ownerEpoch: 1 });
const ON_B = lookupRow("a", {
  title: "on B",
  originHostId: "host-2",
  ownerEpoch: WATERMARK_ON_B,
});
const EQUAL_ON_A = { ...OLDER_ON_A, ownerEpoch: WATERMARK_ON_B };

let table: ChatRecordTable;

beforeEach(() => {
  table = createChatRecordTable({
    getCurrentUserId: () => LOOKUP_VIEWER,
    onBeforePublish: () => undefined,
    now: () => 0,
  });
});

function shownTitle(): string | undefined {
  const { byId } = table.current();
  return Object.hasOwn(byId, "a") ? byId.a.title : undefined;
}

/** A partial list naming `row`, and the indexes of the rows it took. */
function listPartially(row: ChatLookupRow): readonly number[] | undefined {
  return table.applyScopedRecords({
    records: [row],
    answerSequence: 1,
    issuedAtSeq: table.ingestSeq(),
    answeredForViewer: LOOKUP_VIEWER,
    replaceAuthority: false,
  })?.receipt.observed;
}

function readById(row: ChatLookupRow): void {
  table.applyLookedUpRows([row], LOOKUP_VIEWER, table.ingestSeq());
}

function moveCopyOnBAway(): void {
  table.applyDelta({
    kind: "remove",
    epicId: "epic-older-copy",
    chatId: "a",
    ownerUserId: LOOKUP_VIEWER,
    originHostId: "host-2",
    ownerEpoch: WATERMARK_ON_B,
    reason: "moved",
  });
}

describe("an older copy of a chat", () => {
  it("is not taken from a partial list that leaves the later one out", () => {
    table.applyRecords([ON_B], null);

    expect(listPartially(OLDER_ON_A)).toEqual([]);
    expect(shownTitle()).toBe("on B");
    moveCopyOnBAway();

    expect(shownTitle()).toBeUndefined();
  });

  it("is not taken from a read by id", () => {
    table.applyRecords([ON_B], null);

    readById(OLDER_ON_A);
    expect(shownTitle()).toBe("on B");
    moveCopyOnBAway();

    expect(shownTitle()).toBeUndefined();
  });

  it("is dropped when a read by id answers the later one", () => {
    table.applyRecords([OLDER_ON_A], null);

    readById(ON_B);
    expect(shownTitle()).toBe("on B");
    moveCopyOnBAway();

    expect(shownTitle()).toBeUndefined();
  });
});

describe("a copy of an equal watermark", () => {
  it("is taken from a partial list, and shows once the other is removed", () => {
    table.applyRecords([ON_B], null);

    expect(listPartially(EQUAL_ON_A)).toEqual([0]);
    moveCopyOnBAway();

    expect(shownTitle()).toBe("on A");
  });

  it("is taken from a read by id, and shows once the other is removed", () => {
    table.applyRecords([ON_B], null);

    readById(EQUAL_ON_A);
    moveCopyOnBAway();

    expect(shownTitle()).toBe("on A");
  });
});
