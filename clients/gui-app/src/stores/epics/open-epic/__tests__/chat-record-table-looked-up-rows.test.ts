import { describe, expect, it } from "vitest";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import { createChatRecordTable } from "../runtime/chat-record-table";

const VIEWER = "user-a";

function record(
  overrides: Partial<ChatRecordSummaryV17>,
): ChatRecordSummaryV17 {
  return {
    chatId: "chat-1",
    ownerUserId: VIEWER,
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
    ...overrides,
  };
}

function tableFor(viewer: { current: string | null }) {
  return createChatRecordTable({
    getCurrentUserId: () => viewer.current,
    onBeforePublish: () => undefined,
    now: () => 0,
  });
}

describe("a table applying an archived page", () => {
  it("publishes admitted identities without replacing an owner or changing an active row on equal revision", () => {
    const table = tableFor({ current: VIEWER });
    table.applyRecords(
      [
        record({ chatId: "collision", title: "Held identity" }),
        record({ chatId: "live", title: "Restored" }),
      ],
      null,
    );
    const page = table.applyArchivePage({
      records: [
        record({
          chatId: "collision",
          ownerUserId: "env_other",
          revision: 3,
          archived: true,
          archivedAt: 4,
        }),
        record({ chatId: "live", archived: true, archivedAt: 4 }),
        record({ chatId: "eligible", archived: true, archivedAt: 4 }),
      ],
      answeredForViewer: VIEWER,
      issuedAtSeq: table.ingestSeq(),
    });
    expect(page?.observed).toEqual([2]);
    expect(table.current().byId.collision.title).toBe("Held identity");
    expect(table.current().byId.live.archivedAt).toBeNull();
    expect(table.current().byId.eligible.archivedAt).toBe(4);
  });
});

describe("a table applying the rows a read by id answered", () => {
  it("holds an archived row for the viewer the read was answered for", () => {
    const table = tableFor({ current: VIEWER });

    const published = table.applyLookedUpRows(
      [
        record({
          chatId: "archived-chat",
          title: "Archived",
          archived: true,
          archivedAt: 5,
        }),
      ],
      VIEWER,
      table.ingestSeq(),
    );

    expect(published?.chatRecords.byId["archived-chat"].title).toBe("Archived");
  });

  it("applies nothing once the viewer is no longer the one the read was answered for", () => {
    const viewer: { current: string | null } = { current: VIEWER };
    const table = tableFor(viewer);
    viewer.current = "user-b";

    const published = table.applyLookedUpRows(
      [record({ ownerUserId: "user-b" })],
      VIEWER,
      table.ingestSeq(),
    );

    expect(published).toBeNull();
  });

  it("skips a row of an identity this table saw deleted", () => {
    const table = tableFor({ current: VIEWER });
    table.applyConfirmedMutation({
      kind: "remove",
      ownerUserId: VIEWER,
      originHostId: "host-1",
      chatId: "chat-1",
    });

    const published = table.applyLookedUpRows(
      [record({})],
      VIEWER,
      table.ingestSeq(),
    );

    expect(published).toBeNull();
  });

  it("skips another host's row of an identity held from one host", () => {
    const table = tableFor({ current: VIEWER });
    table.applyRecords([record({ title: "held", revision: 1 })], null);

    const published = table.applyLookedUpRows(
      [record({ originHostId: "host-2", title: "other host", revision: 5 })],
      VIEWER,
      table.ingestSeq(),
    );

    expect(published).toBeNull();
  });

  it("skips a row older than the held revision even where a list snapshot would replace it, and takes a newer one", () => {
    const table = tableFor({ current: VIEWER });
    table.applyRecords(
      [record({ title: "held", revision: 5, docResident: true })],
      null,
    );

    const older = table.applyLookedUpRows(
      [record({ title: "older", revision: 3, docResident: true })],
      VIEWER,
      table.ingestSeq(),
    );
    const newer = table.applyLookedUpRows(
      [record({ title: "newer", revision: 6, docResident: true })],
      VIEWER,
      table.ingestSeq(),
    );

    expect(older).toBeNull();
    expect(newer?.chatRecords.byId["chat-1"].title).toBe("newer");
  });

  it("refuses a chat the stream retracted", () => {
    const table = tableFor({ current: VIEWER });
    table.applyDelta({
      kind: "remove",
      epicId: "epic-1",
      chatId: "chat-1",
      reason: "deleted",
    });

    const published = table.applyLookedUpRows(
      [record({})],
      VIEWER,
      table.ingestSeq(),
    );

    expect(published).toBeNull();
  });

  it("shows a team host's environment-owned row before the first list answer", () => {
    const table = tableFor({ current: VIEWER });

    const published = table.applyLookedUpRows(
      [
        record({
          chatId: "team-chat",
          ownerUserId: "env_team",
          title: "Team",
          archived: true,
          archivedAt: 5,
        }),
      ],
      VIEWER,
      table.ingestSeq(),
    );

    expect(published?.chatRecords.allIds).toEqual(["team-chat"]);
    expect(published?.chatRecords.byId["team-chat"].title).toBe("Team");
  });

  it("does not admit the previous viewer's team-host rows to the next viewer before their first list answer", () => {
    const viewer: { current: string | null } = { current: VIEWER };
    const table = tableFor(viewer);
    const teamRow = (chatId: string) =>
      record({ chatId, ownerUserId: "env_team", title: chatId });
    table.applyRecords([teamRow("chat-a")], null);
    expect(table.current().allIds).toEqual(["chat-a"]);

    viewer.current = "user-b";
    table.applyDelta({
      kind: "upsert",
      epicId: "epic-1",
      record: teamRow("chat-x"),
    });
    expect(table.current().allIds).toEqual([]);
    table.applyLookedUpRows([teamRow("chat-b")], "user-b", table.ingestSeq());
    expect(table.current().allIds).toEqual([]);

    table.applyRecords([teamRow("chat-b")], table.ingestSeq());

    expect(table.current().allIds).toEqual(["chat-b"]);
  });

  it("holds a row whose chat id is __proto__ as an entry of its own, once the list has answered", () => {
    const table = tableFor({ current: VIEWER });
    table.applyRecords([record({ chatId: "listed", title: "Listed" })], null);

    const published = table.applyLookedUpRows(
      [record({ chatId: "__proto__", title: "Proto" })],
      VIEWER,
      table.ingestSeq(),
    );

    const byId = published?.chatRecords.byId ?? {};
    expect(Object.hasOwn(byId, "__proto__")).toBe(true);
    expect(Object.entries(byId).map(([id, chat]) => [id, chat.title])).toEqual([
      ["listed", "Listed"],
      ["__proto__", "Proto"],
    ]);
  });

  it("keeps a row a list answer wrote after the read left, even at an equal revision", () => {
    const table = tableFor({ current: VIEWER });
    const issued = table.ingestSeq();
    table.applyRecords(
      [record({ title: "new", revision: 0, docResident: true })],
      table.ingestSeq(),
    );

    table.applyLookedUpRows(
      [record({ title: "old", revision: 0, docResident: true })],
      VIEWER,
      issued,
    );

    expect(table.current().byId["chat-1"].title).toBe("new");
  });
});
