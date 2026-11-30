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
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import type {
  TuiAgentRecordSummaryV11,
  TuiAgentRecordSummaryV13,
} from "@traycer/protocol/host/epic/tui-agent-records";
import type {
  AgentSessionLastExit,
  AgentSessionState,
} from "@traycer/protocol/host/agent-session-state";
import {
  createChatRecordTable,
  type ChatRecordTable,
} from "../runtime/chat-record-table";
import {
  createTuiAgentRecordTable,
  type TuiAgentRecordTable,
} from "../runtime/tui-agent-record-table";

const EPIC_ID = "epic-incomplete-delta";
const VIEWER_ID = "viewer-1";
const HOST_ID = "host-1";

function chatRow(
  overrides: Partial<ChatRecordSummaryV17>,
): ChatRecordSummaryV17 {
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
    ...overrides,
  };
}

/** The stream's chat row: everything the list row has EXCEPT the home. */
function chatStreamRow(overrides: Partial<ChatRecordSummaryV17>) {
  const { docResident: _home, ...rest } = chatRow(overrides);
  return rest;
}

type TuiRowOverrides = Partial<
  TuiAgentRecordSummaryV11 & {
    readonly sessionState: AgentSessionState | null;
    readonly lastExit: AgentSessionLastExit | null;
  }
>;

function tuiRow(overrides: TuiRowOverrides): TuiAgentRecordSummaryV13 {
  const base: TuiAgentRecordSummaryV11 = {
    tuiAgentId: "a1",
    ownerUserId: VIEWER_ID,
    hostId: HOST_ID,
    harnessId: "claude",
    harnessSessionId: null,
    parentId: null,
    title: "",
    isTitleEditedByUser: false,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    workspaceFolders: [],
    workspaceMode: null,
    model: null,
    reasoningEffort: null,
    agentMode: "regular",
    profileId: null,
    terminalAgentArgs: null,
    terminalShellCommand: null,
    terminalShellArgs: null,
    revision: 1,
    docResident: false,
    ...overrides,
  };
  const wire = {
    ...base,
    sessionState: overrides.sessionState ?? null,
    lastExit: overrides.lastExit ?? null,
  };
  return base.docResident
    ? { ...wire, origin: "doc" as const }
    : { ...wire, origin: "registry" as const };
}

let chatTable: ChatRecordTable;
let tuiTable: TuiAgentRecordTable;

beforeEach(() => {
  chatTable = createChatRecordTable({
    getCurrentUserId: () => VIEWER_ID,
    onBeforePublish: () => undefined,
    now: () => 0,
  });
  tuiTable = createTuiAgentRecordTable({
    getCurrentUserId: () => VIEWER_ID,
    onBeforePublish: () => undefined,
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

describe("D3 - the equal-revision facet repair a snapshot answer needs", () => {
  it("fills in lastExit alone, for an agent already known to be sleeping", () => {
    tuiTable.applyRecords(
      [tuiRow({ tuiAgentId: "a1", revision: 9, sessionState: "sleeping" })],
      null,
    );
    tuiTable.applyRecords(
      [
        tuiRow({
          tuiAgentId: "a1",
          revision: 9,
          sessionState: "sleeping",
          lastExit: "reaped",
        }),
      ],
      tuiTable.ingestSeq(),
    );
    expect(tuiTable.current().byId.a1.lastExit).toBe("reaped");
  });

  it("does not let a facet-stating answer blank a facet already held", () => {
    // The no-loss half. At equal revision the two are reads of one row and
    // should agree; refusing is cheaper than reasoning about what it means
    // when they do not.
    tuiTable.applyRecords(
      [
        tuiRow({
          tuiAgentId: "a1",
          revision: 9,
          sessionState: "sleeping",
          lastExit: "reaped",
        }),
      ],
      null,
    );
    tuiTable.applyRecords(
      [tuiRow({ tuiAgentId: "a1", revision: 9, sessionState: null })],
      tuiTable.ingestSeq(),
    );
    expect(tuiTable.current().byId.a1.sessionState).toBe("sleeping");
    expect(tuiTable.current().byId.a1.lastExit).toBe("reaped");
  });
});
