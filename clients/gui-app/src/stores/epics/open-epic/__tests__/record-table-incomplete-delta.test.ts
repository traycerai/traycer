/**
 * The DELTA half of "the representation is incomplete".
 *
 * `record-table-incomplete-apply.test.ts` covers the snapshot half: an answer
 * whose rows the request-time fence held back must not license its stamp. That
 * clause alone leaves the other producer of a partial row wide open, and it is
 * the more reachable of the two because it needs no race at all.
 *
 * A push delta can INTRODUCE a row this table cannot fully state - a chat
 * whose home the stream row never carries. Before this counter existed, that
 * apply moved nothing: the delta advanced the held list stamp on its own, every
 * later poll answered `unchanged`, and the row's missing field was never asked
 * for again. That is `routeChatWrite` reading `docResident: null` as
 * "unavailable" - rename, archive, reparent and delete dead for the life of the
 * session, behind copy that says the chat is not adopted.
 *
 * What must NOT count is a delta that merely carries a known value forward.
 * That is the steady state - every rename, every title edit - and counting it
 * would cost a snapshot per delta, which is the entire saving this epic buys.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type {
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV17,
} from "@traycer/protocol/host/epic/chat-records";
import {
  createChatRecordTable,
  type ChatRecordTable,
} from "../runtime/chat-record-table";

const EPIC_ID = "epic-incomplete-delta";
const VIEWER_ID = "viewer-1";
const HOST_ID = "host-1";

type ListedRow = ChatRecordSummaryV17 &
  Pick<ChatRecordSummaryStreamV112, "publicId" | "ownerEpoch">;

function chatRow(overrides: Partial<ListedRow>): ListedRow {
  return {
    chatId: "c1",
    ownerUserId: VIEWER_ID,
    originHostId: HOST_ID,
    title: "",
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
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

/** The stream's chat row: everything the list row has EXCEPT the home. */
function chatStreamRow(
  overrides: Partial<ListedRow>,
): ChatRecordSummaryStreamV112 {
  const { docResident: _home, evicted: _evicted, ...rest } = chatRow(overrides);
  return rest;
}

let chatTable: ChatRecordTable;

beforeEach(() => {
  chatTable = createChatRecordTable({
    getCurrentUserId: () => VIEWER_ID,
    servingHostId: () => "host-serving",
    onBeforePublish: () => undefined,
    now: () => 0,
  });
});

describe("D1 - a chat delta that introduces a row with no home", () => {
  it("counts the apply incomplete, so the stamp it advanced is dropped", () => {
    // A REMOTE CREATE between polls: no race, no lost frame, no in-flight
    // request. Another window or an A2A agent creates the chat, its `@1.4`
    // upsert arrives stamped with the very next list revision, and this
    // client holds a complete snapshot from before it.
    expect(chatTable.deltaIncompleteSeq()).toBe(0);

    chatTable.applyDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatStreamRow({ chatId: "c-new", revision: 9 }),
    });

    // THE CLAIM. Nothing here was held back by a fence - the row landed in
    // full - but the table still cannot say where the chat lives, and the
    // delta advanced the held stamp as though it could.
    expect(chatTable.current().byId["c-new"]?.docResident).toBeNull();
    expect(chatTable.deltaIncompleteSeq()).toBe(1);
  });

  it("does NOT count a delta for a chat whose home is already known", () => {
    // The steady state: a rename on a chat a list answer already established.
    // Counting this would drop the stamp and re-read on every keystroke.
    chatTable.applyRecords(
      [chatRow({ chatId: "c1", docResident: true })],
      null,
    );
    expect(chatTable.deltaIncompleteSeq()).toBe(0);

    chatTable.applyDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatStreamRow({ chatId: "c1", revision: 5, title: "renamed" }),
    });

    // The home rode forward, so nothing became less complete.
    expect(chatTable.current().byId.c1.docResident).toBe(true);
    expect(chatTable.deltaIncompleteSeq()).toBe(0);
  });

  it("does NOT count a delta the supersession rules rejected", () => {
    // A replayed or reordered frame introduced nothing at all.
    chatTable.applyRecords([chatRow({ chatId: "c1", revision: 7 })], null);
    chatTable.applyDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatStreamRow({ chatId: "c1", revision: 3 }),
    });
    expect(chatTable.deltaIncompleteSeq()).toBe(0);
  });

  it("counts the introduction ONCE, not once per later delta for the row", () => {
    // Otherwise a chat awaiting its first answer re-reads the whole list on
    // every delta it receives - a refetch per keystroke rather than one
    // repair.
    chatTable.applyDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatStreamRow({ chatId: "c-new", revision: 9 }),
    });
    chatTable.applyDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatStreamRow({ chatId: "c-new", revision: 10, title: "x" }),
    });
    expect(chatTable.deltaIncompleteSeq()).toBe(1);
  });
});
