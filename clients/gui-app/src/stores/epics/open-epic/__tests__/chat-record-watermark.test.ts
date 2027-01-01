/**
 * The chat record table's identity and watermark rules: a chat is
 * `(owner, origin host, id)`, a later copy of it outranks an earlier one by
 * its transfer watermark, and a removal ends only the copies at or below its
 * own. A chat's `firstMessageAt` fact is filled, never overwritten, by an
 * answer of the same revision. Driven against `createChatRecordTable`, which
 * both the list answers and the stream's deltas write.
 */
import { describe, expect, it } from "vitest";
import type {
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV116,
  ChatRecordSummaryStreamV113,
  ChatRecordWatermark,
  CompatibleChatRecordSummary,
  ExternalThreadOrigin,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import { taskPanelBotsAndThreads } from "@/components/task-bots/chat-rows";
import { EMPTY_CHAT_MIGRATION_SLICE } from "../runtime/chat-migration-slice";
import {
  createChatRecordTable,
  type ChatRecordTable,
} from "../runtime/chat-record-table";
import { EMPTY_RECORD_STAND_INS, type ChatsSlice } from "../types";

const EPIC_ID = "epic-watermark";
const OWNER = "user-a";
const CHAT = "chat-1";

type ListedRow = Omit<CompatibleChatRecordSummary, "originHostId"> &
  Pick<ChatRecordSummaryStreamV112, "publicId"> & {
    readonly originHostId: string;
    readonly ownerEpoch: ChatRecordWatermark | null;
  } & Partial<
    Pick<
      ChatRecordSummaryV116,
      "chatKind" | "threadOf" | "anchorMessageId" | "anchorAt" | "parentKind"
    >
  >;

function row(overrides: Partial<ListedRow>): ListedRow {
  return {
    chatId: CHAT,
    ownerUserId: OWNER,
    originHostId: "host-A",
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
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

function upsert(
  overrides: Partial<ChatRecordSummaryStreamV113>,
): ChatRecordDelta {
  const { docResident: _docResident, evicted: _evicted, ...stream } = row({});
  return {
    kind: "upsert",
    epicId: EPIC_ID,
    record: {
      ...stream,
      ownerEpoch: stream.ownerEpoch ?? 0,
      ...overrides,
    },
  };
}

function remove(
  originHostId: string,
  ownerEpoch: ChatRecordWatermark,
  reason: "deleted" | "revoked" | "moved",
): ChatRecordDelta {
  return {
    kind: "remove",
    epicId: EPIC_ID,
    chatId: CHAT,
    ownerUserId: OWNER,
    originHostId,
    ownerEpoch,
    reason,
  };
}

function tableServedBy(servingHostId: string, viewer: string | null) {
  return createChatRecordTable({
    getCurrentUserId: () => viewer,
    servingHostId: () => servingHostId,
    onBeforePublish: () => undefined,
    now: () => 0,
  });
}

function freshTable(viewer: string | null) {
  return tableServedBy("host-serving", viewer);
}

function tableForMutableViewer(initialViewer: string | null) {
  let viewer = initialViewer;
  return {
    table: createChatRecordTable({
      getCurrentUserId: () => viewer,
      servingHostId: () => "host-serving",
      onBeforePublish: () => undefined,
      now: () => 0,
    }),
    setViewer: (nextViewer: string | null) => {
      viewer = nextViewer;
    },
  };
}

describe("one chat id from two origins", () => {
  it("is two chats: removing one leaves the other, and the retraction names the host it ended on", () => {
    const table = freshTable(null);
    table.applyRecords(
      [
        row({ originHostId: "host-A", title: "On A" }),
        row({ originHostId: "host-B", title: "On B" }),
      ],
      null,
    );

    const afterA = table.applyDelta(remove("host-A", 0, "deleted"));
    expect(afterA?.chatRecords.byId[CHAT].hostId).toBe("host-B");
    expect(afterA?.chatRecords.byId[CHAT].title).toBe("On B");
    expect(afterA?.chatRetractions).toEqual({
      [CHAT]: { "host-A": { [OWNER]: "deleted" } },
    });

    const afterB = table.applyDelta(remove("host-B", 0, "revoked"));
    expect(afterB?.chatRecords.allIds).toEqual([]);
    expect(afterB?.chatRetractions).toEqual({
      [CHAT]: {
        "host-A": { [OWNER]: "deleted" },
        "host-B": { [OWNER]: "revoked" },
      },
    });
  });

  it("keeps each origin's own revision order: a stale upsert of one does not touch the other", () => {
    const table = freshTable(null);
    table.applyRecords(
      [
        row({ originHostId: "host-A", title: "A r5", revision: 5 }),
        row({
          originHostId: "host-B",
          title: "B r1",
          revision: 1,
          ownerEpoch: 1,
        }),
      ],
      null,
    );

    const renamed = table.applyDelta(
      upsert({
        originHostId: "host-B",
        title: "B r2",
        revision: 2,
        ownerEpoch: 1,
      }),
    );
    expect(renamed?.chatRecords.byId[CHAT].title).toBe("B r2");
    table.applyDelta(
      upsert({ originHostId: "host-A", title: "A stale", revision: 4 }),
    );

    const afterB = table.applyDelta(remove("host-B", 1, "deleted"));
    expect(afterB?.chatRecords.byId[CHAT].title).toBe("A r5");
  });
});

describe("the newest copy wins within one answer", () => {
  it.each([
    ["lower epoch first", (rows: ListedRow[]) => rows],
    ["higher epoch first", (rows: ListedRow[]) => rows.reverse()],
  ] as const)(
    "uses the higher owner epoch with a lower revision, %s",
    (_order, order) => {
      const oldCopy = row({
        ownerEpoch: 0,
        revision: 9,
        title: "old",
        chatKind: "bot",
      });
      const newCopy = row({
        ownerEpoch: 1,
        revision: 1,
        title: "new",
        chatKind: "agent",
        parentChatId: "bot-new",
      });
      const table = freshTable(null);

      table.applyRecords(order([oldCopy, newCopy]), null);

      const current = table.current().byId[CHAT];
      expect(current).toMatchObject({
        title: "new",
        chatKind: "agent",
        parentId: "bot-new",
      });
      expect(current.threadOf).toBeUndefined();
      expect(current.anchorMessageId).toBeUndefined();
      expect(current.anchorAt).toBeUndefined();
    },
  );

  it.each([
    ["revision 6 before 5", (rows: ListedRow[]) => rows],
    ["revision 5 before 6", (rows: ListedRow[]) => rows.reverse()],
  ] as const)(
    "uses revision 6 over revision 5 in one epoch while held revision is 4, %s",
    (_order, order) => {
      const table = freshTable(null);
      table.applyRecords(
        [row({ ownerEpoch: 2, revision: 4, title: "held", chatKind: "bot" })],
        null,
      );

      table.applyRecords(
        order([
          row({
            ownerEpoch: 2,
            revision: 6,
            title: "new",
            chatKind: "agent",
            parentChatId: "bot-a",
          }),
          row({
            ownerEpoch: 2,
            revision: 5,
            title: "middle",
            chatKind: "thread",
            threadOf: "bot-a",
          }),
        ]),
        null,
      );

      const current = table.current().byId[CHAT];
      expect(current).toMatchObject({
        title: "new",
        chatKind: "agent",
        parentId: "bot-a",
      });
      expect(current.threadOf).toBeUndefined();
    },
  );

  it.each([
    ["lower epoch first", (rows: ListedRow[]) => rows],
    ["higher epoch first", (rows: ListedRow[]) => rows.reverse()],
  ] as const)(
    "does not combine an equal revision across epochs, %s",
    (_order, order) => {
      const table = freshTable(null);

      table.applyRecords(
        order([
          row({
            ownerEpoch: 0,
            revision: 3,
            title: "old",
            chatKind: "thread",
            threadOf: "bot-old",
            anchorMessageId: "old-anchor",
            anchorAt: 11,
          }),
          row({ ownerEpoch: 1, revision: 3, title: "new" }),
        ]),
        null,
      );

      const current = table.current().byId[CHAT];
      expect(current.title).toBe("new");
      expect(current.chatKind).toBeUndefined();
      expect(current.threadOf).toBeUndefined();
      expect(current.anchorMessageId).toBeUndefined();
      expect(current.anchorAt).toBeUndefined();
    },
  );
});

describe("rows tied in one answer keep a complete place together", () => {
  it("keeps bot without a parent when tied with a parent-only row", () => {
    const bot = row({
      ownerEpoch: 0,
      revision: 5,
      chatKind: "bot",
      parentChatId: null,
      parentKind: "none",
    });
    const parentOnly = row({
      ownerEpoch: 0,
      revision: 5,
      parentChatId: "bot-A",
      parentKind: "chat",
    });
    const answers: readonly (readonly ListedRow[])[] = [
      [bot, parentOnly],
      [parentOnly, bot],
    ];
    const observed = answers.map((answer) => {
      const table = freshTable(OWNER);
      table.applyRecords(
        [
          row({
            ownerEpoch: 0,
            revision: 4,
            chatKind: "agent",
            parentChatId: "bot-A",
          }),
        ],
        null,
      );
      table.applyRecords(answer, null);
      const chat = table.current().byId[CHAT];
      return {
        chatKind: chat.chatKind,
        parentId: chat.parentId,
        threadOf: chat.threadOf ?? null,
        anchorMessageId: chat.anchorMessageId ?? null,
        anchorAt: chat.anchorAt ?? null,
      };
    });

    expect(observed).toEqual([
      {
        chatKind: "bot",
        parentId: null,
        threadOf: null,
        anchorMessageId: null,
        anchorAt: null,
      },
      {
        chatKind: "bot",
        parentId: null,
        threadOf: null,
        anchorMessageId: null,
        anchorAt: null,
      },
    ]);
  });

  it("keeps the thread and its starting point together when tied with an incomplete row", () => {
    const thread = row({
      ownerEpoch: 0,
      revision: 5,
      chatKind: "thread",
      parentChatId: "bot-A",
      threadOf: "bot-A",
      anchorMessageId: "message-A",
      anchorAt: 25,
    });
    const incomplete = row({
      ownerEpoch: 0,
      revision: 5,
      parentChatId: "bot-A",
    });
    const answers: readonly (readonly ListedRow[])[] = [
      [thread, incomplete],
      [incomplete, thread],
    ];
    const observed = answers.map((answer) => {
      const table = freshTable(OWNER);
      table.applyRecords(
        [row({ ownerEpoch: 0, revision: 4, chatKind: "bot" })],
        null,
      );
      table.applyRecords(answer, null);
      const chat = table.current().byId[CHAT];
      return {
        chatKind: chat.chatKind,
        parentId: chat.parentId,
        threadOf: chat.threadOf ?? null,
        anchorMessageId: chat.anchorMessageId ?? null,
        anchorAt: chat.anchorAt ?? null,
      };
    });

    expect(observed).toEqual([
      {
        chatKind: "thread",
        parentId: "bot-A",
        threadOf: "bot-A",
        anchorMessageId: "message-A",
        anchorAt: 25,
      },
      {
        chatKind: "thread",
        parentId: "bot-A",
        threadOf: "bot-A",
        anchorMessageId: "message-A",
        anchorAt: 25,
      },
    ]);
  });
});

describe("a chat that moves away and back (A -> B -> A)", () => {
  it("ignores a removal of the first copy that arrives after the move back", () => {
    const table = freshTable(null);
    table.applyRecords([row({ originHostId: "host-A", ownerEpoch: 0 })], null);

    // A -> B: the new copy at epoch 1, then A's identity ends at epoch 1.
    table.applyDelta(upsert({ originHostId: "host-B", ownerEpoch: 1 }));
    const movedAway = table.applyDelta(remove("host-A", 1, "moved"));
    expect(movedAway?.chatRecords.byId[CHAT].hostId).toBe("host-B");
    // `moved` ends an identity, not the chat: no tab is told it is gone.
    expect(movedAway?.chatRetractions).toEqual({});

    // B -> A: the chat is back on A at epoch 2, which starts A's identity again.
    const movedBack = table.applyDelta(
      upsert({ originHostId: "host-A", ownerEpoch: 2 }),
    );
    expect(movedBack?.chatRecords.byId[CHAT].hostId).toBe("host-A");
    table.applyDelta(remove("host-B", 2, "moved"));

    // The removal of A's first copy, written at epoch 1, arrives late.
    expect(table.applyDelta(remove("host-A", 1, "moved"))).toBeNull();
    expect(table.current().byId[CHAT].hostId).toBe("host-A");
  });

  it("ignores a list answer that still carries the copy a removal ended", () => {
    const table = freshTable(null);
    table.applyRecords([row({ originHostId: "host-A", ownerEpoch: 0 })], null);
    table.applyDelta(upsert({ originHostId: "host-B", ownerEpoch: 1 }));
    table.applyDelta(remove("host-A", 1, "moved"));

    table.applyRecords(
      [
        row({ originHostId: "host-A", ownerEpoch: 0 }),
        row({ originHostId: "host-B", ownerEpoch: 1 }),
      ],
      null,
    );

    expect(table.current().byId[CHAT].hostId).toBe("host-B");
  });

  it("shows the higher watermark when a chat is held under both hosts", () => {
    const table = freshTable(null);
    table.applyRecords(
      [
        row({ originHostId: "host-A", ownerEpoch: 0, title: "old copy" }),
        row({ originHostId: "host-B", ownerEpoch: 3, title: "new copy" }),
      ],
      null,
    );

    expect(table.current().allIds).toEqual([CHAT]);
    expect(table.current().byId[CHAT].title).toBe("new copy");
  });

  it("replaces the held copy of one host by a higher watermark whatever the revision says", () => {
    const table = freshTable(null);
    table.applyRecords(
      [row({ originHostId: "host-A", ownerEpoch: 0, revision: 9 })],
      null,
    );

    const after = table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        title: "back",
      }),
    );
    expect(after?.chatRecords.byId[CHAT].title).toBe("back");

    expect(
      table.applyDelta(
        upsert({ originHostId: "host-A", ownerEpoch: 1, revision: 50 }),
      ),
    ).toBeNull();
  });
});

describe("a chat deleted without having moved", () => {
  it("is removed when the row and the removal state the same epoch, whichever source served the row", () => {
    const table = freshTable(null);
    // Seen through the list, then updated through the stream.
    table.applyRecords([row({ ownerEpoch: 3, revision: 1 })], null);
    table.applyDelta(upsert({ ownerEpoch: 3, revision: 2, title: "renamed" }));

    const after = table.applyDelta(remove("host-A", 3, "deleted"));

    expect(after?.chatRecords.allIds).toEqual([]);
    expect(after?.chatRetractions).toEqual({
      [CHAT]: { "host-A": { [OWNER]: "deleted" } },
    });
    // The poll issued before the removal, landing after it.
    table.applyRecords([row({ ownerEpoch: 3, revision: 2 })], null);
    expect(table.current().allIds).toEqual([]);
  });
});

describe("a replica stored before watermarks (unstated)", () => {
  it("is removed by a stated removal", () => {
    const table = freshTable(null);
    table.applyRecords([row({ ownerEpoch: "unstated" })], null);

    const after = table.applyDelta(remove("host-A", 0, "deleted"));

    expect(after?.chatRecords.allIds).toEqual([]);
  });

  it("is not resurrected by an unstated row after a stated removal", () => {
    const table = freshTable(null);
    table.applyRecords([row({ ownerEpoch: 0 })], null);
    table.applyDelta(remove("host-A", 0, "deleted"));

    expect(table.applyDelta(upsert({ ownerEpoch: "unstated" }))).toBeNull();
    table.applyRecords([row({ ownerEpoch: "unstated" })], null);
    expect(table.current().allIds).toEqual([]);
  });

  it("is replaced by the stated row of the same revision, and survives an unstated removal", () => {
    const table = freshTable(null);
    table.applyRecords(
      [row({ ownerEpoch: "unstated", title: "unstated" })],
      null,
    );

    table.applyRecords([row({ ownerEpoch: 0, title: "stated" })], null);
    expect(table.current().byId[CHAT].title).toBe("stated");

    expect(
      table.applyDelta(remove("host-A", "unstated", "deleted")),
    ).toBeNull();
    expect(table.current().byId[CHAT].title).toBe("stated");
  });

  it("is removed by an unstated removal, which blocks unstated rows and lets a stated row appear", () => {
    const table = freshTable(null);
    table.applyRecords([row({ ownerEpoch: "unstated" })], null);

    const removed = table.applyDelta(remove("host-A", "unstated", "revoked"));
    expect(removed?.chatRecords.allIds).toEqual([]);
    expect(removed?.chatRetractions).toEqual({
      [CHAT]: { "host-A": { [OWNER]: "revoked" } },
    });

    expect(table.applyDelta(upsert({ ownerEpoch: "unstated" }))).toBeNull();
    expect(
      table.applyRecords([row({ ownerEpoch: "unstated" })], null),
    ).toBeNull();

    const stated = table.applyRecords(
      [row({ ownerEpoch: 0, title: "stated" })],
      null,
    );
    expect(stated?.chatRecords.byId[CHAT].title).toBe("stated");
    expect(stated?.chatRetractions).toEqual({});
  });
});

describe("a list row that states no watermark (a host older than this app)", () => {
  it("records nothing, whether it arrives in an answer or a confirmed write", () => {
    const table = freshTable(null);

    expect(table.applyRecords([row({ ownerEpoch: null })], null)).toBeNull();
    expect(table.current().allIds).toEqual([]);
    expect(
      table.applyConfirmedMutation({
        kind: "upsert",
        record: row({ ownerEpoch: null }),
      }),
    ).toBeNull();
    expect(table.current().allIds).toEqual([]);
  });
});

const OTHER_CHATS = ["chat-2", "chat-3", "chat-4", "chat-5"];

/** What a session shows of the viewer's chats, all living on host-A. */
function shownOnHostA(chatIds: readonly string[]): ChatsSlice {
  const earlier = tableServedBy("host-A", OWNER);
  earlier.applyRecords(
    chatIds.map((chatId) => row({ chatId })),
    null,
  );
  return earlier.current();
}

/** A table of a successor served by `servingHostId`, holding those chats. */
function holding(servingHostId: string, chatIds: readonly string[]) {
  const table = tableServedBy(servingHostId, OWNER);
  table.carryProvisionalRows(shownOnHostA(chatIds), EMPTY_RECORD_STAND_INS);
  return table;
}

describe("carried rows over the successor's own lists", () => {
  it("stay when a list from another host names none of them, however often it says so", () => {
    const table = holding("host-B", [CHAT, "chat-2"]);

    table.applyRecords([], null);
    expect(table.current().allIds).toEqual([CHAT, "chat-2"]);

    table.applyRecords([], null);
    expect(table.current().allIds).toEqual([CHAT, "chat-2"]);
  });

  it("stay beside the one chat a list names", () => {
    const table = holding("host-B", [CHAT, ...OTHER_CHATS]);

    table.applyRecords([row({ title: "Served", revision: 2 })], null);

    expect(table.current().allIds).toEqual([CHAT, ...OTHER_CHATS]);
    expect(table.current().byId[CHAT].title).toBe("Served");
    expect(Object.keys(table.standIns().provisionalChatSourceHosts)).toEqual(
      OTHER_CHATS,
    );
  });

  it("go with a list from the host they live on", () => {
    const table = holding("host-A", [CHAT, "chat-2"]);

    table.applyRecords([row({ chatId: "chat-2" })], null);

    expect(table.current().allIds).toEqual(["chat-2"]);
  });

  it.each([
    { chat: "with no known host", facts: { hostId: null } },
    { chat: "of another person", facts: { ownedByViewer: false } },
  ])("go with any list for a chat $chat", ({ facts }) => {
    const shown = shownOnHostA([CHAT, "chat-2"]);
    const table = tableServedBy("host-B", OWNER);
    table.carryProvisionalRows(
      {
        ...shown,
        byId: { ...shown.byId, [CHAT]: { ...shown.byId[CHAT], ...facts } },
      },
      EMPTY_RECORD_STAND_INS,
    );
    expect(table.current().allIds).toEqual([CHAT, "chat-2"]);

    table.applyRecords([], null);

    expect(table.current().allIds).toEqual(["chat-2"]);
  });

  it.each([
    { from: "the host it was shown on", record: {} },
    { from: "another host", record: { originHostId: "host-B" } },
    {
      from: "another host, under the team that now owns it",
      record: { originHostId: "host-B", ownerUserId: "env_team" },
    },
  ])(
    "do not come back for a chat a list or a single row from $from has shown",
    ({ record }) => {
      const listed = holding("host-C", [CHAT, "chat-2"]);
      listed.applyRecords([row(record)], null);
      listed.applyRecords([], null);
      expect(listed.current().allIds).toEqual(["chat-2"]);

      const announced = holding("host-C", [CHAT, "chat-2"]);
      announced.applyRecords([], null);
      announced.applyDelta(upsert(record));
      expect(announced.current().allIds).toEqual([CHAT, "chat-2"]);
      announced.applyRecords([], announced.ingestSeq());
      expect(announced.current().allIds).toEqual(["chat-2"]);
    },
  );

  it("stay when a read fails after a list", () => {
    const table = holding("host-B", [CHAT]);
    table.applyRecords([], null);

    expect(table.retireProvisionalRows()).toBeNull();

    expect(table.current().allIds).toEqual([CHAT]);
  });

  it.each([
    {
      report: "a deletion on the host it was shown on",
      apply: (table: ChatRecordTable) =>
        table.applyDelta(remove("host-A", 0, "deleted")),
    },
    {
      report: "a deletion on the host it moved to",
      apply: (table: ChatRecordTable) =>
        table.applyDelta(remove("host-C", 1, "deleted")),
    },
    {
      report: "a confirmed deletion on the host it moved to",
      apply: (table: ChatRecordTable) =>
        table.applyConfirmedMutation({
          kind: "remove",
          ownerUserId: OWNER,
          originHostId: "host-C",
          chatId: CHAT,
        }),
    },
  ])("lose that chat alone to $report, for good", ({ apply }) => {
    const table = holding("host-B", [CHAT, "chat-2"]);
    apply(table);
    expect(table.current().allIds).toEqual(["chat-2"]);

    table.carryProvisionalRows(
      shownOnHostA([CHAT, "chat-2"]),
      EMPTY_RECORD_STAND_INS,
    );
    expect(table.current().allIds).toEqual(["chat-2"]);

    const answered = holding("host-B", [CHAT, "chat-2"]);
    answered.applyRecords([], null);
    apply(answered);
    expect(answered.current().allIds).toEqual(["chat-2"]);
  });

  it("stay when their chat is reported as moved off another host", () => {
    const table = holding("host-B", [CHAT]);
    table.applyRecords([], null);

    table.applyDelta(remove("host-C", 1, "moved"));

    expect(table.current().allIds).toEqual([CHAT]);
  });
});

describe("a chat's place before across copies and viewers", () => {
  const note = {
    version: 1,
    state: "unfolded",
    parentBefore: null,
    madeNew: true,
  } as const;

  const sameRevisionReads = [
    {
      name: "a confirmed upsert",
      apply: (table: ChatRecordTable) =>
        table.applyConfirmedMutation({
          kind: "upsert",
          record: row({ revision: 4 }),
        }),
    },
    {
      name: "an unlisted read",
      apply: (table: ChatRecordTable) =>
        table.applyUnlistedRows({
          read: [row({ revision: 4 })],
          kept: [],
          streamed: [],
          ended: [],
        }),
    },
  ] as const;

  it.each(sameRevisionReads)(
    "keeps the pushed place through $name at the same revision",
    ({ apply }) => {
      const table = freshTable(OWNER);
      table.applyDelta(upsert({ revision: 4, oldHistory: note }));

      apply(table);

      expect(table.current().byId[CHAT].oldHistory).toEqual(note);
    },
  );

  it("keeps the noted fact through a same-revision doc-resident refresh", () => {
    const table = freshTable(OWNER);
    table.applyRecords(
      [row({ revision: 4, docResident: true, oldHistory: note })],
      null,
    );

    table.applyRecords(
      [row({ revision: 4, docResident: true })],
      table.ingestSeq(),
    );

    expect(table.current().byId[CHAT].oldHistory).toEqual(note);
  });

  it("drops the note when a confirmed upsert advances the revision without history", () => {
    const table = freshTable(OWNER);
    table.applyDelta(upsert({ revision: 4, oldHistory: note }));

    table.applyConfirmedMutation({
      kind: "upsert",
      record: row({ revision: 5 }),
    });

    expect(table.current().byId[CHAT].oldHistory).toBeUndefined();
  });

  it("carries the place from an earlier duplicate row to the folded row", () => {
    const table = freshTable(OWNER);
    table.applyRecords(
      [
        row({
          revision: 4,
          oldHistory: {
            version: 1,
            state: "unfolded",
            parentBefore: "parent-1",
            madeNew: true,
          },
        }),
        row({
          revision: 5,
          oldHistory: {
            version: 1,
            state: "folded",
            messageId: "msg-5",
            at: 50,
          },
        }),
      ],
      null,
    );

    expect(table.current().byId[CHAT].oldHistory).toEqual({
      version: 1,
      state: "folded",
      messageId: "msg-5",
      at: 50,
      parentBefore: "parent-1",
      madeNew: true,
    });
  });

  it("carries the place from a later duplicate row to the folded row", () => {
    const table = freshTable(OWNER);
    table.applyRecords(
      [
        row({
          revision: 5,
          oldHistory: {
            version: 1,
            state: "folded",
            messageId: "msg-5",
            at: 50,
          },
        }),
        row({
          revision: 4,
          oldHistory: {
            version: 1,
            state: "unfolded",
            parentBefore: "parent-1",
            madeNew: true,
          },
        }),
      ],
      null,
    );

    expect(table.current().byId[CHAT].oldHistory).toEqual({
      version: 1,
      state: "folded",
      messageId: "msg-5",
      at: 50,
      parentBefore: "parent-1",
      madeNew: true,
    });
  });

  it("omits madeNew when its row has no parentBefore", () => {
    const table = freshTable(OWNER);
    table.applyRecords(
      [
        row({
          revision: 4,
          oldHistory: { version: 1, state: "unfolded", madeNew: true },
        }),
      ],
      null,
    );

    expect(table.current().byId[CHAT].oldHistory).toStrictEqual({
      version: 1,
      state: "unfolded",
    });
  });

  it("starts without a place on a higher owner epoch", () => {
    const table = freshTable(OWNER);
    table.applyRecords(
      [
        row({
          revision: 4,
          ownerEpoch: 1,
          oldHistory: {
            version: 1,
            state: "unfolded",
            parentBefore: "parent-1",
          },
        }),
      ],
      null,
    );

    table.applyRecords(
      [
        row({
          revision: 1,
          ownerEpoch: 2,
          oldHistory: { version: 1, state: "unfolded" },
        }),
      ],
      table.ingestSeq(),
    );

    expect(table.current().byId[CHAT].oldHistory).toStrictEqual({
      version: 1,
      state: "unfolded",
    });
  });

  it("does not merge a place between different owner epochs in one answer", () => {
    const table = freshTable(OWNER);
    table.applyRecords(
      [
        row({
          revision: 4,
          ownerEpoch: 1,
          oldHistory: {
            version: 1,
            state: "unfolded",
            parentBefore: "parent-1",
          },
        }),
        row({
          revision: 4,
          ownerEpoch: 2,
          oldHistory: { version: 1, state: "unfolded" },
        }),
      ],
      null,
    );

    expect(table.current().byId[CHAT].oldHistory).toEqual({
      version: 1,
      state: "unfolded",
    });
  });

  it("clears the held place on account change and accepts the new viewer's same-revision answer", () => {
    const { table, setViewer } = tableForMutableViewer(OWNER);
    table.applyRecords(
      [
        row({
          ownerUserId: "env_team",
          revision: 4,
          oldHistory: {
            version: 1,
            state: "unfolded",
            parentBefore: "parent-1",
          },
        }),
      ],
      null,
    );

    setViewer("user-b");
    table.republishForCurrentUser();

    expect(table.current().byId[CHAT]).toBeUndefined();

    table.applyRecords(
      [
        row({
          ownerUserId: "env_team",
          origin: "own",
          revision: 4,
          oldHistory: {
            version: 1,
            state: "unfolded",
            parentBefore: null,
            madeNew: true,
          },
        }),
      ],
      table.ingestSeq(),
    );

    expect(table.current().byId[CHAT].oldHistory).toEqual({
      version: 1,
      state: "unfolded",
      parentBefore: null,
      madeNew: true,
    });
  });

  it("does not carry madeNew to the next viewer's same-revision answer", () => {
    const { table, setViewer } = tableForMutableViewer(OWNER);
    table.applyRecords(
      [
        row({
          ownerUserId: "env_team",
          revision: 4,
          oldHistory: { version: 1, state: "unfolded", madeNew: true },
        }),
      ],
      null,
    );

    setViewer("user-b");
    table.republishForCurrentUser();
    table.applyRecords(
      [
        row({
          ownerUserId: "env_team",
          origin: "own",
          revision: 4,
          oldHistory: { version: 1, state: "unfolded" },
        }),
      ],
      table.ingestSeq(),
    );

    expect(table.current().byId[CHAT].oldHistory).toStrictEqual({
      version: 1,
      state: "unfolded",
    });
  });
});

describe("rows carried across a session replacement", () => {
  it("keep the host they were shown on, with an unknown home", () => {
    const earlier = freshTable(OWNER);
    earlier.applyRecords(
      [row({ originHostId: "host-B", ownerEpoch: 1 })],
      null,
    );
    const later = freshTable(OWNER);

    const carried = later.carryProvisionalRows(
      earlier.current(),
      EMPTY_RECORD_STAND_INS,
    );

    expect(carried?.chatRecords.byId[CHAT].hostId).toBe("host-B");
    expect(carried?.chatRecords.byId[CHAT].docResident).toBeNull();
  });
  it("retires a carried provisional row only when its own source host arrives", () => {
    const earlier = freshTable(OWNER);
    earlier.applyRecords(
      [row({ originHostId: "host-A", ownerEpoch: 0, title: "On A" })],
      null,
    );
    const later = freshTable(OWNER);
    later.carryProvisionalRows(earlier.current(), EMPTY_RECORD_STAND_INS);

    // A collaborator's non-visible same-id upsert on host-B must not retire A's stand-in.
    later.applyDelta(
      upsert({
        ownerUserId: "user-other",
        originHostId: "host-B",
        origin: "foreign",
        visibility: "private",
        ownerEpoch: 0,
      }),
    );
    expect(later.current().byId[CHAT]?.hostId).toBe("host-A");
    expect(later.standIns().provisionalChatSourceHosts[CHAT]).toBe("host-A");

    // Once host-A's own row arrives, the stand-in retires.
    later.applyDelta(
      upsert({ originHostId: "host-A", ownerEpoch: 0, title: "Live A" }),
    );
    expect(later.current().byId[CHAT]?.title).toBe("Live A");
    expect(later.standIns().provisionalChatSourceHosts[CHAT]).toBeUndefined();
  });

  it("retires an owner-point seed when the first list fails", () => {
    const table = freshTable(OWNER);
    table.applyConfirmedMutation({
      kind: "remote-archive",
      record: row({
        ownerUserId: OWNER,
        originHostId: "host-A",
        ownerEpoch: 0,
        revision: 4,
        archived: true,
        archivedAt: 19,
      }),
    });
    expect(table.current().allIds).toEqual([CHAT]);

    table.retireProvisionalRows();

    expect(table.current().allIds).toEqual([]);
  });

  it("hides an owner-point seed after the viewer changes", () => {
    let viewer: string | null = OWNER;
    const table = createChatRecordTable({
      getCurrentUserId: () => viewer,
      servingHostId: () => "host-serving",
      onBeforePublish: () => undefined,
      now: () => 0,
    });
    table.applyConfirmedMutation({
      kind: "remote-archive",
      record: row({
        ownerUserId: OWNER,
        originHostId: "host-A",
        ownerEpoch: 0,
        revision: 4,
        archived: true,
        archivedAt: 19,
      }),
    });
    expect(table.current().allIds).toEqual([CHAT]);

    viewer = null;
    table.republishForCurrentUser();

    expect(table.current().allIds).toEqual([]);
  });

  it("replaces an epoch-0 owner-point seed with the returned owner's epoch-2 point", () => {
    const table = freshTable(OWNER);
    table.applyConfirmedMutation({
      kind: "remote-archive",
      record: row({
        ownerUserId: OWNER,
        originHostId: "host-A",
        ownerEpoch: 0,
        revision: 4,
        archived: true,
        archivedAt: 19,
        title: "Old A archive",
      }),
    });
    expect(table.current().byId[CHAT]).toMatchObject({
      title: "Old A archive",
      archivedAt: 2,
      docResident: null,
    });

    const returned = table.applyConfirmedMutation({
      kind: "remote-archive",
      record: row({
        ownerUserId: OWNER,
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        archived: false,
        archivedAt: null,
        title: "Returned A copy",
      }),
    });

    expect(returned?.chatRecords.byId[CHAT]).toMatchObject({
      title: "Returned A copy",
      archivedAt: null,
      docResident: null,
    });
    expect(
      table.applyConfirmedMutation({
        kind: "remote-archive",
        record: row({
          ownerUserId: OWNER,
          originHostId: "host-A",
          ownerEpoch: 1,
          revision: 50,
          archived: true,
          archivedAt: 50,
          title: "Stale A copy",
        }),
      }),
    ).toBeNull();
    expect(table.current().byId[CHAT].title).toBe("Returned A copy");
  });
});

describe("a higher-epoch upsert does not inherit the prior copy's home or external link", () => {
  it("clears docResident to null and bumps deltaIncompleteSeq when replacing a retained prior epoch", () => {
    const table = freshTable(OWNER);
    table.applyRecords(
      [row({ originHostId: "host-A", ownerEpoch: 0, docResident: false })],
      null,
    );
    const incompleteBefore = table.deltaIncompleteSeq();

    // Same-epoch delta carries docResident forward without marking incomplete.
    table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 0,
        revision: 2,
        title: "r2",
      }),
    );
    expect(table.current().byId[CHAT].docResident).toBe(false);
    expect(table.deltaIncompleteSeq()).toBe(incompleteBefore);

    // Higher-epoch delta does not inherit A/0's home and marks the delta incomplete.
    table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        title: "epoch-2",
      }),
    );
    expect(table.current().byId[CHAT].docResident).toBeNull();
    expect(table.deltaIncompleteSeq()).toBe(incompleteBefore + 1);
  });

  it("does not fill a fenced older-epoch snapshot's external link onto a newer-epoch row, while still filling a same-epoch answer", () => {
    const table = freshTable(OWNER);
    const issuedBefore = table.ingestSeq();
    const externalLink: ExternalThreadOrigin = {
      provider: "slack",
      conversationId: "conv-1",
      title: "Slack thread",
      url: "https://slack.example/thread/1",
    };

    table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        parentChatId: "bot-1",
        threadOf: "bot-1",
        chatKind: "thread",
      }),
    );

    // Fenced snapshot from before A/2 landed carries A/1 with external metadata at revision 1.
    table.applyRecords(
      [
        row({
          originHostId: "host-A",
          ownerEpoch: 1,
          revision: 1,
          parentChatId: "bot-1",
          threadOf: "bot-1",
          chatKind: "thread",
          external: externalLink,
        }),
      ],
      issuedBefore,
    );

    expect(table.current().byId[CHAT].external).toBeUndefined();

    // Control: on a fresh table at the same epoch, the identical fenced snapshot fills external.
    const sameEpochTable = freshTable(OWNER);
    const sameEpochIssuedBefore = sameEpochTable.ingestSeq();
    sameEpochTable.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        parentChatId: "bot-1",
        threadOf: "bot-1",
        chatKind: "thread",
      }),
    );
    sameEpochTable.applyRecords(
      [
        row({
          originHostId: "host-A",
          ownerEpoch: 2,
          revision: 1,
          parentChatId: "bot-1",
          threadOf: "bot-1",
          chatKind: "thread",
          external: externalLink,
        }),
      ],
      sameEpochIssuedBefore,
    );
    expect(sameEpochTable.current().byId[CHAT].external).toEqual(externalLink);
  });
});

describe("an external link no list has confirmed yet", () => {
  it("is not shown by an older read by id, and is by one at the held revision", () => {
    const externalLink: ExternalThreadOrigin = {
      provider: "slack",
      conversationId: "conv-1",
      title: "Slack thread",
      url: "https://slack.example/thread/1",
    };
    const thread = {
      originHostId: "host-A",
      ownerEpoch: 0,
      parentChatId: "bot-1",
      threadOf: "bot-1",
      chatKind: "thread",
      external: externalLink,
    } as const;
    const readById = (table: ChatRecordTable, revision: number): void => {
      table.applyUnlistedRows({
        read: [row({ ...thread, revision })],
        kept: [],
        streamed: [],
        ended: [],
      });
    };
    const table = freshTable(OWNER);
    const issuedBefore = table.ingestSeq();
    table.applyDelta(upsert({ ...thread, revision: 10 }));
    // A list asked before the frame: the row stays, its link unconfirmed.
    table.applyRecords([], issuedBefore);

    readById(table, 9);
    expect(table.current().byId[CHAT].external).toBeUndefined();

    readById(table, 10);
    expect(table.current().byId[CHAT].external).toEqual(externalLink);
  });

  it.each([
    { order: "revision 10 then 9", reverse: false },
    { order: "revision 9 then 10", reverse: true },
  ])(
    "confirms the external link from revision 10 when $order",
    ({ reverse }) => {
      const externalLink: ExternalThreadOrigin = {
        provider: "slack",
        conversationId: "conv-1",
        title: "Slack thread",
        url: "https://slack.example/thread/1",
      };
      const thread = {
        originHostId: "host-A",
        ownerEpoch: 0,
        parentChatId: "bot-1",
        threadOf: "bot-1",
        chatKind: "thread" as const,
        external: externalLink,
      };
      const table = freshTable(OWNER);
      table.applyDelta(upsert({ ...thread, revision: 10 }));
      const issuedAtSeq = table.ingestSeq();
      const newer = row({ ...thread, revision: 10 });
      const older = row({ ...thread, revision: 9 });

      table.applyRecords(
        reverse ? [older, newer] : [newer, older],
        issuedAtSeq,
      );

      expect(table.current().byId[CHAT].external).toEqual(externalLink);
    },
  );

  it("keeps an outside thread's role when the first list omits its link", () => {
    const externalLink: ExternalThreadOrigin = {
      provider: "slack",
      conversationId: "conv-1",
      title: "Slack thread",
      url: "https://slack.example/thread/1",
    };
    const table = freshTable(OWNER);
    table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 0,
        revision: 4,
        chatKind: "thread",
        parentChatId: "bot-A",
        threadOf: "bot-A",
        external: externalLink,
      }),
    );
    const issuedAtSeq = table.ingestSeq();

    table.applyRecords(
      [
        row({
          originHostId: "host-A",
          ownerEpoch: 0,
          revision: 5,
          chatKind: "agent",
          parentChatId: "bot-A",
        }),
      ],
      issuedAtSeq,
    );

    expect(table.current().byId[CHAT].chatKind).toBe("thread");
    expect(table.current().byId[CHAT].external).toBeUndefined();

    table.applyRecords(
      [
        row({
          originHostId: "host-A",
          ownerEpoch: 0,
          revision: 6,
          chatKind: "agent",
          parentChatId: "bot-A",
        }),
      ],
      table.ingestSeq(),
    );

    expect(table.current().byId[CHAT].chatKind).toBe("thread");
    expect(table.current().byId[CHAT].external).toBeUndefined();
  });

  it("keeps an outside thread's role after the viewer changes", () => {
    let viewer: string | null = OWNER;
    const table = createChatRecordTable({
      getCurrentUserId: () => viewer,
      servingHostId: () => "host-serving",
      onBeforePublish: () => undefined,
      now: () => 0,
    });
    const externalLink: ExternalThreadOrigin = {
      provider: "slack",
      conversationId: "conv-1",
      title: "Slack thread",
      url: "https://slack.example/thread/1",
    };
    table.applyRecords(
      [
        row({
          ownerUserId: OWNER,
          originHostId: "host-A",
          origin: "foreign",
          visibility: "task",
          revision: 4,
          chatKind: "thread",
          parentChatId: "bot-A",
          threadOf: "bot-A",
          external: externalLink,
        }),
      ],
      null,
    );
    expect(table.current().byId[CHAT].external).toEqual(externalLink);

    viewer = null;
    table.republishForCurrentUser();
    expect(table.current().byId[CHAT].chatKind).toBe("thread");
    expect(table.current().byId[CHAT].external).toBeUndefined();

    table.applyDelta(
      upsert({
        ownerUserId: OWNER,
        originHostId: "host-A",
        origin: "foreign",
        visibility: "task",
        ownerEpoch: 0,
        revision: 5,
        chatKind: "agent",
        parentChatId: "bot-A",
      }),
    );

    expect(table.current().byId[CHAT].chatKind).toBe("thread");
    expect(table.current().byId[CHAT].external).toBeUndefined();
  });
});

describe("a document row keeps the revision protecting its place", () => {
  it("rejects a lower push after a document row, then accepts a higher push", () => {
    const table = freshTable(OWNER);
    table.applyDelta(
      upsert({
        revision: 6,
        chatKind: "agent",
        parentChatId: "bot-B",
      }),
    );

    table.applyRecords(
      [row({ docResident: true, revision: 0 })],
      table.ingestSeq(),
    );
    expect(table.current().byId[CHAT].docResident).toBe(true);
    table.applyDelta(
      upsert({ revision: 5, chatKind: "bot", parentChatId: null }),
    );

    expect(table.current().byId[CHAT].chatKind).toBe("agent");
    expect(table.current().byId[CHAT].parentId).toBe("bot-B");

    table.applyDelta(
      upsert({ revision: 7, chatKind: "bot", parentChatId: null }),
    );

    expect(table.current().byId[CHAT].chatKind).toBe("bot");
    expect(table.current().byId[CHAT].parentId).toBeNull();
  });
});

describe("a recency patch while a chat is held under two hosts", () => {
  it("lands on neither copy, and bumps snapshotIncompleteSeq so the next read is a snapshot", () => {
    const table = freshTable(null);
    table.applyRecords(
      [
        row({ originHostId: "host-A", ownerEpoch: 0, updatedAt: 2 }),
        row({ originHostId: "host-B", ownerEpoch: 1, updatedAt: 2 }),
      ],
      null,
    );
    const incompleteBefore = table.snapshotIncompleteSeq();

    const touched = table.applyTouches(
      [{ id: CHAT, ownerUserId: OWNER, updatedAt: 99, revision: 5 }],
      false,
    );

    expect(touched).toBeNull();
    expect(table.current().byId[CHAT].updatedAt).toBe(2);
    expect(table.snapshotIncompleteSeq()).toBe(incompleteBefore + 1);
  });
});

describe("an unknown-home environment chat with a remote archive point", () => {
  it("admits its same-revision creator home and then clears the archive on a newer active row", () => {
    const table = freshTable(OWNER);
    const held = {
      chatId: CHAT,
      ownerUserId: "env_team",
      originHostId: "host-team",
      ownerEpoch: 3,
      revision: 7,
      title: "Held title",
      updatedAt: 2,
      origin: "foreign" as const,
      visibility: "task" as const,
    };
    table.applyDelta(upsert(held));

    expect(table.current().allIds).toEqual([]);
    const beforePoint = table.ingestSeq();

    table.applyConfirmedMutation({
      kind: "remote-archive",
      record: row({
        ...held,
        origin: "own",
        docResident: false,
        archived: true,
        archivedAt: 19,
      }),
    });
    expect(table.ingestSeq()).toBeGreaterThan(beforePoint);
    expect(table.current().allIds).toEqual([]);

    table.applyRecords(
      [
        row({
          ...held,
          origin: "own",
          title: "Registry title",
          updatedAt: 99,
          docResident: false,
          archived: true,
          archivedAt: 19,
        }),
      ],
      table.ingestSeq(),
    );
    expect(table.current().byId[CHAT]).toMatchObject({
      archivedAt: 19,
      title: "Held title",
      updatedAt: 2,
      hostId: "host-team",
      userId: "env_team",
      ownedByViewer: true,
      docResident: false,
    });

    table.applyRecords(
      [
        row({
          ...held,
          origin: "own",
          revision: 8,
          title: "Active title",
          updatedAt: 20,
          docResident: false,
          archived: false,
          archivedAt: null,
        }),
      ],
      table.ingestSeq(),
    );
    expect(table.current().byId[CHAT]).toMatchObject({
      archivedAt: null,
      title: "Active title",
      updatedAt: 20,
      docResident: false,
    });
  });
});

/** What a row says of `firstMessageAt`: a time, `null` for never, or no key. */
type Stated = number | null | "omitted";

type RowFacts = Partial<
  Pick<
    ListedRow,
    | "chatId"
    | "ownerUserId"
    | "originHostId"
    | "origin"
    | "revision"
    | "title"
    | "createdAt"
    | "updatedAt"
    | "chatKind"
    | "threadOf"
    | "parentChatId"
    | "firstMessageAt"
  >
> & { readonly ownerEpoch?: ChatRecordWatermark };

function stating(stated: Stated): Pick<RowFacts, "firstMessageAt"> {
  return stated === "omitted" ? {} : { firstMessageAt: stated };
}

function projectedFact(table: ChatRecordTable): Stated {
  const fact = table.current().byId[CHAT].firstMessageAt;
  return fact === undefined ? "omitted" : fact;
}

interface ListPath {
  readonly name: string;
  readonly apply: (table: ChatRecordTable, rows: readonly RowFacts[]) => void;
}

/** The two ways the table learns a row, each fed one answer or one frame per row. */
const LIST_PATHS: readonly ListPath[] = [
  {
    name: "a list snapshot",
    apply: (table, rows) => {
      table.applyRecords(
        rows.map((facts) => row(facts)),
        table.ingestSeq(),
      );
    },
  },
  {
    name: "a stream upsert",
    apply: (table, rows) => {
      for (const facts of rows) table.applyDelta(upsert(facts));
    },
  },
];

const HELD_ROW = {
  revision: 5,
  ownerEpoch: 2,
  title: "Held",
  createdAt: 7,
  updatedAt: 10,
} satisfies RowFacts;

const OTHER_FIELDS = { title: "Other", updatedAt: 99 } satisfies RowFacts;

describe.each(LIST_PATHS)("firstMessageAt over $name", ({ apply }) => {
  function holding(held: Stated): ChatRecordTable {
    const table = freshTable(OWNER);
    apply(table, [{ ...HELD_ROW, ...stating(held) }]);
    return table;
  }

  it.each<{ held: Stated; said: Stated; kept: Stated }>([
    { held: "omitted", said: null, kept: null },
    { held: "omitted", said: 1_700, kept: 1_700 },
    { held: null, said: "omitted", kept: null },
    { held: null, said: 1_700, kept: 1_700 },
    { held: null, said: 0, kept: 0 },
    { held: 1_700, said: null, kept: 1_700 },
    { held: 1_700, said: "omitted", kept: 1_700 },
    { held: 1_700, said: 1_600, kept: 1_700 },
    { held: 0, said: null, kept: 0 },
    // Stated at the row's own createdAt: held like any other number.
    { held: 7, said: 9, kept: 7 },
  ])(
    "at one revision, holding $held and told $said keeps $kept and nothing else of the row",
    ({ held, said, kept }) => {
      const table = holding(held);

      apply(table, [{ ...HELD_ROW, ...OTHER_FIELDS, ...stating(said) }]);

      const chat = table.current().byId[CHAT];
      expect(projectedFact(table)).toBe(kept);
      expect(chat.title).toBe("Held");
      expect(chat.updatedAt).toBe(10);
    },
  );

  it.each<{ said: Stated; kept: Stated }>([
    { said: 1_800, kept: 1_800 },
    { said: null, kept: 1_700 },
    { said: "omitted", kept: 1_700 },
  ])(
    "at a higher revision, holding a number and told $said keeps $kept while the row advances",
    ({ said, kept }) => {
      const table = holding(1_700);

      apply(table, [
        {
          ...HELD_ROW,
          revision: HELD_ROW.revision + 1,
          title: "Newer",
          ...stating(said),
        },
      ]);

      expect(projectedFact(table)).toBe(kept);
      expect(table.current().byId[CHAT].title).toBe("Newer");
    },
  );

  it.each<{ held: Stated; said: Stated }>([
    { held: 1_700, said: null },
    { held: 1_700, said: 1_600 },
    { held: null, said: 1_600 },
    { held: "omitted", said: 1_600 },
  ])(
    "at a lower revision, holding $held and told $said changes nothing of the row",
    ({ held, said }) => {
      const table = holding(held);
      const before = table.current().byId[CHAT];

      apply(table, [
        {
          ...HELD_ROW,
          ...OTHER_FIELDS,
          revision: HELD_ROW.revision - 1,
          ...stating(said),
        },
      ]);

      expect(table.current().byId[CHAT]).toEqual(before);
    },
  );

  it.each<{ copy: string; facts: RowFacts }>([
    {
      copy: "another owner's",
      facts: { ownerUserId: "user-b", origin: "foreign" },
    },
    {
      copy: "another host's at the same epoch",
      facts: { originHostId: "host-B" },
    },
    {
      copy: "another host's at a lower epoch",
      facts: { originHostId: "host-B", ownerEpoch: 1 },
    },
    { copy: "an older epoch's of the same host", facts: { ownerEpoch: 1 } },
  ])(
    "is not moved by $copy row, newer as it is, over a held null or number",
    ({ facts }) => {
      for (const held of [null, 1_700] as const) {
        const table = holding(held);
        const before = table.current().byId[CHAT];
        const heldFacts = { ...HELD_ROW, ...stating(held) };

        apply(table, [
          heldFacts,
          {
            ...HELD_ROW,
            ...OTHER_FIELDS,
            revision: HELD_ROW.revision + 4,
            ...facts,
            ...stating(held === null ? 99 : null),
          },
        ]);

        expect(table.current().byId[CHAT]).toEqual(before);
        expect(table.current().allIds).toEqual([CHAT]);
      }
    },
  );

  it("keeps the recency a patch set, and still drops an older patch, after a fact-only answer at the held revision", () => {
    const table = holding(null);
    table.applyTouches(
      [{ id: CHAT, ownerUserId: OWNER, updatedAt: 50, revision: 7 }],
      false,
    );
    expect(table.current().byId[CHAT].updatedAt).toBe(50);

    apply(table, [{ ...HELD_ROW, ...OTHER_FIELDS, ...stating(1_700) }]);

    expect(projectedFact(table)).toBe(1_700);
    expect(table.current().byId[CHAT].updatedAt).toBe(50);
    expect(
      table.applyTouches(
        [{ id: CHAT, ownerUserId: OWNER, updatedAt: 70, revision: 6 }],
        false,
      ),
    ).toBeNull();
    expect(table.current().byId[CHAT].updatedAt).toBe(50);
    table.applyTouches(
      [{ id: CHAT, ownerUserId: OWNER, updatedAt: 80, revision: 8 }],
      false,
    );
    expect(table.current().byId[CHAT].updatedAt).toBe(80);
  });

  const BOT = "bot-1";
  const bot: RowFacts = {
    ...HELD_ROW,
    chatId: BOT,
    title: "A bot",
    chatKind: "bot",
  };
  const thread = (said: Stated): RowFacts => ({
    ...HELD_ROW,
    chatKind: "thread",
    threadOf: BOT,
    parentChatId: BOT,
    ...stating(said),
  });
  const listedThreads = (table: ChatRecordTable): readonly string[] =>
    taskPanelBotsAndThreads({
      chats: table.current(),
      chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    })
      .filter((entry) => entry.kind === "thread")
      .map((entry) => entry.chat.id);

  it("lists an unanchored thread in its bot's Bots list by what the fact says, never losing it once a time is held", () => {
    const table = freshTable(OWNER);

    apply(table, [bot, thread("omitted")]);
    expect(listedThreads(table)).toEqual([CHAT]);

    apply(table, [bot, thread(null)]);
    expect(listedThreads(table)).toEqual([]);

    apply(table, [bot, thread(1_700)]);
    expect(listedThreads(table)).toEqual([CHAT]);

    apply(table, [bot, thread(null)]);
    expect(listedThreads(table)).toEqual([CHAT]);
    apply(table, [bot, thread("omitted")]);
    expect(listedThreads(table)).toEqual([CHAT]);
  });

  it.each([
    { held: null, initiallyListed: [], afterOmission: "omitted" },
    { held: 0, initiallyListed: [CHAT], afterOmission: 0 },
  ] as const)(
    "matches a fresh Bots list after a newer omission with $held held",
    ({ held, initiallyListed, afterOmission }) => {
      const warm = freshTable(OWNER);
      apply(warm, [bot, thread(held)]);
      expect(listedThreads(warm)).toEqual(initiallyListed);

      apply(warm, [bot, thread("omitted")]);
      expect(projectedFact(warm)).toBe(held);
      expect(listedThreads(warm)).toEqual(initiallyListed);

      const newer = { ...thread("omitted"), revision: HELD_ROW.revision + 1 };
      const fresh = freshTable(OWNER);
      apply(fresh, [bot, newer]);
      expect(listedThreads(fresh)).toEqual([CHAT]);

      apply(warm, [bot, newer]);
      expect(listedThreads(warm)).toEqual(listedThreads(fresh));
      expect(projectedFact(warm)).toBe(afterOmission);
    },
  );
});
