/**
 * The references' half of a chat that moved to another computer: a partial list
 * and a read by id both drop the older copy of the same owner's chat when they
 * name a later one, and nothing else. The record table applies the same rule in
 * `lib/chats/__tests__/scoped-chat-moved-copy.test.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  LOOKUP_VIEWER,
  lookupRow,
  type ChatLookupRow,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { chatRecordKey } from "../chat-record-head";
import {
  applyChatRecordRefPointReads,
  chatRecordRefsFromScopedSnapshot,
  EMPTY_CHAT_RECORD_REFS,
  type ChatRecordRefs,
} from "../chat-record-refs";

const ON_A = lookupRow("a", {
  title: "on A",
  ownerEpoch: 1,
  revision: 5,
  updatedAt: 9,
});
const ON_B = lookupRow("a", {
  title: "on B",
  originHostId: "host-2",
  ownerEpoch: 2,
  revision: 5,
  updatedAt: 9,
});
const OLDER_ON_A = lookupRow("a", { title: "older on A", ownerEpoch: 0 });
const KEY_A = chatRecordKey(LOOKUP_VIEWER, "host-1", "a");
const KEY_B = chatRecordKey(LOOKUP_VIEWER, "host-2", "a");

/** A partial list asked after everything held was written. */
function listed(
  held: ChatRecordRefs,
  rows: readonly ChatLookupRow[],
): ChatRecordRefs {
  return chatRecordRefsFromScopedSnapshot(held, rows, held.seq, {
    publicIdStated: true,
    replaceAuthority: false,
    deleted: new Set(),
  });
}

function readById(
  held: ChatRecordRefs,
  rows: readonly ChatLookupRow[],
): ChatRecordRefs {
  return applyChatRecordRefPointReads(
    held,
    rows.map((row) => ({ row, readById: "projected" })),
  );
}

function titlesOf(refs: ChatRecordRefs): Record<string, string> {
  return Object.fromEntries(
    Object.entries(refs.byKey).map(([key, ref]) => [key, ref.title]),
  );
}

const heldOnA = listed(EMPTY_CHAT_RECORD_REFS, [ON_A]);

describe("a partial list and a chat that moved", () => {
  it.each([
    {
      names: "the later copy on B",
      rows: [ON_B],
      expected: { [KEY_B]: "on B" },
    },
    {
      names: "only A's copy again",
      rows: [ON_A],
      expected: { [KEY_A]: "on A" },
    },
    { names: "neither copy", rows: [], expected: { [KEY_A]: "on A" } },
    {
      names: "B's later copy with a lower revision and an older update",
      rows: [{ ...ON_B, revision: 1, updatedAt: 3 }],
      expected: { [KEY_B]: "on B" },
    },
    {
      names: "another owner's chat under the same ID",
      rows: [{ ...ON_B, ownerUserId: "user-b" }],
      expected: {
        [KEY_A]: "on A",
        [chatRecordKey("user-b", "host-2", "a")]: "on B",
      },
    },
  ])("naming $names", ({ rows, expected }) => {
    expect(titlesOf(listed(heldOnA, rows))).toEqual(expected);
  });

  it("naming an older copy while the later one is held keeps the later one alone", () => {
    const heldOnB = listed(EMPTY_CHAT_RECORD_REFS, [ON_B]);

    expect(titlesOf(listed(heldOnB, [OLDER_ON_A]))).toEqual({
      [KEY_B]: "on B",
    });
  });
});

describe("a read by id and a chat that moved", () => {
  it("drops A's entry when the answer is B's later copy", () => {
    expect(titlesOf(readById(heldOnA, [ON_B]))).toEqual({ [KEY_B]: "on B" });
  });

  it("changes nothing when the answer is A's older copy while B's is held", () => {
    const heldOnB = listed(EMPTY_CHAT_RECORD_REFS, [ON_B]);
    const read = readById(heldOnB, [OLDER_ON_A]);

    expect(titlesOf(read)).toEqual({ [KEY_B]: "on B" });
  });

  it("keeps the entry one answer updates beside the older copy it drops", () => {
    const other = lookupRow("b", { title: "other on A", ownerEpoch: 1 });
    const held = listed(EMPTY_CHAT_RECORD_REFS, [ON_A, other]);

    const read = readById(held, [
      { ...ON_A, title: "renamed on A" },
      { ...other, title: "other on B", originHostId: "host-2", ownerEpoch: 2 },
    ]);

    expect(titlesOf(read)).toEqual({
      [KEY_A]: "renamed on A",
      [chatRecordKey(LOOKUP_VIEWER, "host-2", "b")]: "other on B",
    });
  });
});

describe("two copies of a chat with equal watermarks", () => {
  const equalOnA = { ...ON_A, ownerEpoch: ON_B.ownerEpoch };

  it.each([
    { way: "a partial list", arrive: listed },
    { way: "a read by id", arrive: readById },
  ])("both stay when A's arrives by $way", ({ arrive }) => {
    const heldOnB = listed(EMPTY_CHAT_RECORD_REFS, [ON_B]);

    expect(titlesOf(arrive(heldOnB, [equalOnA]))).toEqual({
      [KEY_A]: "on A",
      [KEY_B]: "on B",
    });
  });
});
