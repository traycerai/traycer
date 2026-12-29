/**
 * Regression pin for the doc-over-doc waiver in
 * `snapshotReplacesHeld` (`runtime/chat-record-table.ts`).
 *
 * A doc-resident chat has no registry head seq, so the host reports
 * `revision: 0` on EVERY answer (`chat-record-summary.ts`, which says so).
 * The table's snapshot rule was `candidate.revision > held.revision`, and
 * `0 > 0` is false - so the first answer of the session won permanently and
 * every later read of the same live doc map was discarded. For a caller with
 * no doc replica that answer is those chats' only source, so a rename or an
 * archive performed anywhere else stayed invisible until the chat was adopted
 * into the store.
 *
 * The waiver is keyed on `docResident` and scoped to the SNAPSHOT path, and
 * the two controls below are what make it a waiver rather than a hole: it must
 * not fire between two registry-backed rows (that comparison is what stops an
 * answer already in flight from clobbering a delta-advanced row), and it must
 * not fire when only ONE side is doc-resident.
 *
 * The `record()` fixture mirrors `chat-record-key-collision.test.ts`'s, whose
 * header explains the `getCurrentUserId: () => null` convention.
 */
import { describe, expect, it } from "vitest";
import type {
  ChatOldHistory,
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV110,
  ChatRecordSummaryV116,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import {
  createChatRecordTable,
  type ChatRecordTable,
} from "../runtime/chat-record-table";

const CHAT_ID = "chat-doc-1";

type ListedRow = ChatRecordSummaryV110 &
  Pick<ChatRecordSummaryStreamV112, "ownerEpoch"> &
  Partial<
    Pick<
      ChatRecordSummaryV116,
      "chatKind" | "threadOf" | "anchorMessageId" | "anchorAt" | "parentKind"
    >
  >;

function record(overrides: Partial<ListedRow>): ListedRow {
  return {
    chatId: CHAT_ID,
    ownerUserId: "user-a",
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
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

function freshTable() {
  return createChatRecordTable({
    getCurrentUserId: () => null,
    servingHostId: () => "host-serving",
    onBeforePublish: () => undefined,
    now: () => 0,
  });
}

describe("createChatRecordTable - refreshing a doc-resident row", () => {
  it("takes the later of two doc reads, which both report revision 0", () => {
    const table = freshTable();

    const first = table.applyRecords(
      [record({ docResident: true, revision: 0, title: "Original" })],
      null,
    );
    if (first === null) {
      throw new Error("expected a publication from the first snapshot");
    }
    expect(first.chatRecords.byId[CHAT_ID].title).toBe("Original");

    // A second list call. `readDocResidentSummaries` re-read the live map and
    // found a rename; the row still reports `revision: 0`, because a doc entry
    // has no seq to report.
    const second = table.applyRecords(
      [
        record({
          docResident: true,
          revision: 0,
          title: "Renamed elsewhere",
          archived: true,
          archivedAt: 99,
        }),
      ],
      null,
    );

    // THE REDDENING ASSERTION - and it reddens twice over. Under `0 > 0` the
    // row is rejected, so the slice is unchanged and `applyRecords` publishes
    // NOTHING at all.
    if (second === null) {
      throw new Error(
        "expected a publication: the refreshed doc row was discarded",
      );
    }
    expect(second.chatRecords.byId[CHAT_ID].title).toBe("Renamed elsewhere");
    // The archive travels too - the projection carries it as `archivedAt`.
    // Two fields, because a rename and an archive reach the sidebar through
    // different affordances and the freeze hid both.
    expect(second.chatRecords.byId[CHAT_ID].archivedAt).toBe(99);
  });

  it("still refuses a stale in-flight answer between two REGISTRY rows", () => {
    // The control that keeps the waiver narrow. The revision test on the
    // snapshot path is what stops an answer issued before a delta from
    // clobbering the row that delta advanced - waiving it for every pair, or
    // keying it on something both registry rows also satisfy, would reopen
    // exactly that.
    const table = freshTable();

    table.applyRecords(
      [record({ docResident: false, revision: 5, title: "Current" })],
      null,
    );

    const stale = table.applyRecords(
      [record({ docResident: false, revision: 3, title: "Stale answer" })],
      null,
    );

    // No change to publish: the older answer was rejected outright.
    expect(stale).toBeNull();
  });

  it("refuses a candidate when only ONE side is doc-resident", () => {
    // The other half of the key. A rule keyed on the held row alone - or on
    // the candidate alone - passes the first case above and lets a registry
    // row at an equal revision displace a doc row, and vice versa, neither of
    // which the "same authority, later read" argument covers.
    const table = freshTable();

    table.applyRecords(
      [record({ docResident: true, revision: 0, title: "Doc row" })],
      null,
    );

    const registryAtSameRevision = table.applyRecords(
      [record({ docResident: false, revision: 0, title: "Registry row" })],
      null,
    );
    expect(registryAtSameRevision).toBeNull();

    const heldRegistry = freshTable();
    heldRegistry.applyRecords(
      [record({ docResident: false, revision: 0, title: "Registry row" })],
      null,
    );
    const docAtSameRevision = heldRegistry.applyRecords(
      [record({ docResident: true, revision: 0, title: "Doc row" })],
      null,
    );
    expect(docAtSameRevision).toBeNull();
  });

  it("does not let an IN-FLIGHT answer roll back a row a push advanced, waiver or not", () => {
    // A waiver on the revision guard is a waiver on the only thing that stood
    // between a slow list answer and a newer push - the record table's own
    // note at the fence says so ("its omission, OR ITS STALE COPY via the
    // revision test above, must not defeat it"). So the request-time fence has
    // to cover the carried half too, and each waiver below is checked against a
    // delta that landed while the answer was in flight.
    const table = freshTable();

    table.applyRecords(
      [record({ docResident: true, revision: 0, title: "Original" })],
      null,
    );

    // The list caller captures the fence at DISPATCH. Everything after this
    // line is a write the answer being built cannot know about.
    const issuedAtSeq = table.ingestSeq();

    const upsert: ChatRecordDelta = {
      kind: "upsert",
      epicId: "epic-doc",
      record: record({ revision: 6, title: "Pushed" }),
    };
    // The delta plane states no home, so this seeds `docResident: null` on the
    // held row - the pre-existing waiver's exact trigger, and reachable without
    // any doc-resident chat at all.
    expect(table.applyDelta(upsert)).not.toBeNull();

    // The answer, issued BEFORE that push and carrying the row as it was.
    const stale = table.applyRecords(
      [record({ docResident: true, revision: 5, title: "Original" })],
      issuedAtSeq,
    );

    // THE REDDENING ASSERTION. `held.docResident === null` waived the revision
    // guard, so revision 5 replaced revision 6 and nothing was owed to put it
    // back until the next poll.
    expect(stale).toBeNull();
    expect(table.current().byId[CHAT_ID].title).toBe("Pushed");
  });

  it("still admits an answer issued AFTER the push it carries", () => {
    // The control. A fence that rejected every carried row would pass the case
    // above and freeze the table against its own poll - which is the backup
    // half of this design, not an optional one.
    const table = freshTable();

    table.applyRecords(
      [record({ docResident: true, revision: 0, title: "Original" })],
      null,
    );
    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({ revision: 6, title: "Pushed" }),
    });

    // Captured after the push, so this answer could have seen it.
    const issuedAtSeq = table.ingestSeq();
    const fresh = table.applyRecords(
      [record({ docResident: true, revision: 7, title: "Polled" })],
      issuedAtSeq,
    );

    expect(fresh).not.toBeNull();
    expect(table.current().byId[CHAT_ID].title).toBe("Polled");
  });
});

describe("createChatRecordTable - confirmed mutation caller revision guard", () => {
  it("rejects an older owner answer after a newer unknown-home delta, then admits an equal stated-home fill", () => {
    // The sole caller (`applyConfirmedMutation`) refuses revision < held
    // before `applyPointRead`. A generic fence on point-read would also
    // block the equal-revision home-stating answer the unknown-home waiver
    // exists for. This pairing is that caller, not the snapshot path above.
    const table = freshTable();
    expect(
      table.applyDelta({
        kind: "upsert",
        epicId: "epic-doc",
        record: record({ revision: 3, title: "Pushed" }),
      }),
    ).not.toBeNull();
    expect(table.current().byId[CHAT_ID].title).toBe("Pushed");
    expect(table.current().byId[CHAT_ID].docResident).toBeNull();

    table.applyConfirmedMutation({
      kind: "upsert",
      record: record({
        revision: 2,
        title: "Owner stale",
        docResident: false,
      }),
    });
    expect(table.current().byId[CHAT_ID].title).toBe("Pushed");
    expect(table.current().byId[CHAT_ID].docResident).toBeNull();

    table.applyConfirmedMutation({
      kind: "upsert",
      record: record({
        revision: 3,
        title: "Pushed",
        docResident: false,
      }),
    });
    expect(table.current().byId[CHAT_ID].title).toBe("Pushed");
    expect(table.current().byId[CHAT_ID].docResident).toBe(false);
  });
});

/** How a row reaches the table, by each path one arrives by. */
type Ingest = (table: ChatRecordTable, row: ListedRow) => void;

const INGEST_PATHS: readonly {
  readonly path: string;
  readonly ingest: Ingest;
}[] = [
  {
    path: "a list answer",
    ingest: (table, row) => table.applyRecords([row], table.ingestSeq()),
  },
  {
    path: "a pushed row",
    ingest: (table, row) =>
      table.applyDelta({ kind: "upsert", epicId: "epic-doc", record: row }),
  },
  {
    path: "a confirmed write",
    ingest: (table, row) =>
      table.applyConfirmedMutation({ kind: "upsert", record: row }),
  },
];

const HISTORY_STATES = [
  { version: 1, state: "new" },
  { version: 1, state: "unfolded" },
  { version: 1, state: "folded", messageId: "msg-1", at: 42 },
] as const satisfies readonly ChatOldHistory[];

const PLACE_NOTES = [
  { parentBefore: "parent-1" },
  { parentBefore: null },
  { parentBefore: "parent-1", madeNew: true },
] as const;

describe("createChatRecordTable - a chat's place before", () => {
  it.each(INGEST_PATHS)(
    "fills the place from $path at the held revision",
    ({ ingest }) => {
      for (const state of HISTORY_STATES) {
        for (const note of PLACE_NOTES) {
          const table = freshTable();
          table.applyRecords(
            [record({ revision: 4, oldHistory: state })],
            null,
          );

          ingest(
            table,
            record({ revision: 4, oldHistory: { ...state, ...note } }),
          );

          const actual = table.current().byId[CHAT_ID].oldHistory;
          expect(actual).toEqual({ ...state, ...note });
        }
      }
    },
  );

  it.each(INGEST_PATHS)(
    "keeps the held place when $path replaces the fact with a folded row from an older reader",
    ({ ingest }) => {
      for (const parentBefore of ["parent-1", null] as const) {
        const table = freshTable();
        table.applyRecords(
          [
            record({
              revision: 4,
              oldHistory: { version: 1, state: "unfolded", parentBefore },
            }),
          ],
          null,
        );

        ingest(
          table,
          record({
            revision: 5,
            oldHistory: {
              version: 1,
              state: "folded",
              messageId: "msg-2",
              at: 84,
            },
          }),
        );

        const actual = table.current().byId[CHAT_ID].oldHistory;
        expect(actual).toEqual({
          version: 1,
          state: "folded",
          messageId: "msg-2",
          at: 84,
          parentBefore,
        });
      }
    },
  );

  it("keeps the first place stated at one revision", () => {
    const table = freshTable();
    table.applyRecords(
      [
        record({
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

    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({
        revision: 4,
        oldHistory: { version: 1, state: "unfolded", parentBefore: "parent-2" },
      }),
    });

    expect(table.current().byId[CHAT_ID].oldHistory).toStrictEqual({
      version: 1,
      state: "unfolded",
      parentBefore: "parent-1",
    });
  });

  it("takes the newer row's place at a higher revision", () => {
    const table = freshTable();
    table.applyRecords(
      [
        record({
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

    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({
        revision: 5,
        oldHistory: { version: 1, state: "unfolded", parentBefore: "parent-2" },
      }),
    });

    expect(table.current().byId[CHAT_ID].oldHistory).toStrictEqual({
      version: 1,
      state: "unfolded",
      parentBefore: "parent-2",
    });
  });

  it("takes a whole noted fact at the same revision when no fact was held", () => {
    const table = freshTable();
    table.applyRecords([record({ revision: 4 })], null);

    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({
        revision: 4,
        oldHistory: {
          version: 1,
          state: "unfolded",
          parentBefore: null,
          madeNew: true,
        },
      }),
    });

    expect(table.current().byId[CHAT_ID].oldHistory).toStrictEqual({
      version: 1,
      state: "unfolded",
      parentBefore: null,
      madeNew: true,
    });
  });

  it("does not add an unstated place when neither row has one", () => {
    const table = freshTable();
    table.applyRecords([record({ revision: 4 })], null);

    expect(
      table.applyDelta({
        kind: "upsert",
        epicId: "epic-doc",
        record: record({
          revision: 4,
          oldHistory: { version: 1, state: "unfolded" },
        }),
      }),
    ).toBeNull();
    expect(table.current().byId[CHAT_ID].oldHistory).toBeUndefined();
  });

  it("merges the note between two same-revision rows of an environment list in either order", () => {
    for (const rows of [
      [
        record({
          ownerUserId: "env_team",
          origin: "foreign",
          revision: 4,
          oldHistory: { version: 1, state: "unfolded" },
        }),
        record({
          ownerUserId: "env_team",
          origin: "own",
          revision: 4,
          oldHistory: { version: 1, state: "unfolded", parentBefore: null },
        }),
      ],
      [
        record({
          ownerUserId: "env_team",
          origin: "foreign",
          revision: 4,
          oldHistory: { version: 1, state: "unfolded", parentBefore: null },
        }),
        record({
          ownerUserId: "env_team",
          origin: "own",
          revision: 4,
          oldHistory: { version: 1, state: "unfolded" },
        }),
      ],
    ]) {
      const table = freshTable();
      table.applyRecords(rows, null);
      expect(table.current().byId[CHAT_ID].oldHistory).toEqual({
        version: 1,
        state: "unfolded",
        parentBefore: null,
      });
    }
  });

  it("merges the place when an environment row changes creator ownership in either order", () => {
    const table = freshTable();
    table.applyRecords(
      [
        record({
          ownerUserId: "env_team",
          origin: "foreign",
          revision: 4,
          oldHistory: { version: 1, state: "unfolded" },
        }),
      ],
      null,
    );
    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({
        ownerUserId: "env_team",
        origin: "own",
        revision: 4,
        oldHistory: { version: 1, state: "unfolded", parentBefore: null },
      }),
    });
    expect(table.current().byId[CHAT_ID].oldHistory).toEqual({
      version: 1,
      state: "unfolded",
      parentBefore: null,
    });

    const secondTable = freshTable();
    secondTable.applyRecords(
      [
        record({
          ownerUserId: "env_team",
          origin: "own",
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
    secondTable.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({
        ownerUserId: "env_team",
        origin: "foreign",
        revision: 4,
        oldHistory: { version: 1, state: "unfolded" },
      }),
    });
    expect(secondTable.current().byId[CHAT_ID].oldHistory).toEqual({
      version: 1,
      state: "unfolded",
      parentBefore: "parent-1",
    });
  });

  it("merges a note across two same-revision rows in one answer in either order", () => {
    const withNote = record({
      revision: 4,
      oldHistory: { version: 1, state: "unfolded", parentBefore: "parent-1" },
    });
    const withoutNote = record({
      revision: 4,
      oldHistory: { version: 1, state: "unfolded" },
    });
    for (const rows of [
      [withoutNote, withNote],
      [withNote, withoutNote],
    ]) {
      const table = freshTable();
      table.applyRecords(rows, null);
      expect(table.current().byId[CHAT_ID].oldHistory).toEqual({
        version: 1,
        state: "unfolded",
        parentBefore: "parent-1",
      });
    }
  });

  it("publishes nothing when the same row comes twice", () => {
    const table = freshTable();
    const noted = record({
      revision: 4,
      oldHistory: { version: 1, state: "unfolded", parentBefore: "parent-1" },
    });
    table.applyRecords([noted], null);

    expect(
      table.applyRecords([record({ ...noted })], table.ingestSeq()),
    ).toBeNull();
  });
});

/** A chat's role and place change together only on a newer stated role. */
describe("createChatRecordTable - a chat's kind", () => {
  it.each(INGEST_PATHS)(
    "fills a missing kind from $path at the held revision, keeping every other held field",
    ({ ingest }) => {
      const table = freshTable();
      table.applyRecords([record({ revision: 4, title: "Held" })], null);

      ingest(table, record({ revision: 4, title: "Other", chatKind: "bot" }));

      expect(table.current().byId[CHAT_ID]).toMatchObject({
        chatKind: "bot",
        title: "Held",
      });
    },
  );

  const expectPlace = (
    table: ChatRecordTable,
    place: {
      readonly chatKind: "bot" | "agent" | "thread";
      readonly parentId: string | null;
      readonly threadOf: string | null;
      readonly anchorMessageId: string | null;
      readonly anchorAt: number | null;
    },
  ): void => {
    const chat = table.current().byId[CHAT_ID];
    expect(chat.chatKind).toBe(place.chatKind);
    expect(chat.parentId).toBe(place.parentId);
    expect(chat.threadOf ?? null).toBe(place.threadOf);
    expect(chat.anchorMessageId ?? null).toBe(place.anchorMessageId);
    expect(chat.anchorAt ?? null).toBe(place.anchorAt);
  };

  type ChatPlace = {
    readonly chatKind: "bot" | "agent" | "thread";
  } & Partial<
    Pick<
      ListedRow,
      "parentChatId" | "threadOf" | "anchorMessageId" | "anchorAt"
    >
  >;
  const moves: readonly {
    readonly label: string;
    readonly from: ChatPlace;
    readonly to: ChatPlace;
  }[] = [
    {
      label: "bot to worker",
      from: { chatKind: "bot" },
      to: { chatKind: "agent", parentChatId: "bot-a" },
    },
    {
      label: "worker to bot",
      from: { chatKind: "agent", parentChatId: "bot-a" },
      to: { chatKind: "bot" },
    },
    {
      label: "thread to worker",
      from: {
        chatKind: "thread",
        threadOf: "bot-a",
        anchorMessageId: "message-a",
        anchorAt: 10,
      },
      to: { chatKind: "agent", parentChatId: "bot-a" },
    },
    {
      label: "bot to thread",
      from: { chatKind: "bot" },
      to: {
        chatKind: "thread",
        threadOf: "bot-a",
        anchorMessageId: "message-b",
        anchorAt: 20,
      },
    },
    {
      label: "worker to another bot with its role unchanged",
      from: { chatKind: "agent", parentChatId: "bot-a" },
      to: { chatKind: "agent", parentChatId: "bot-b" },
    },
  ] as const;

  it.each(
    INGEST_PATHS.flatMap((path) => moves.map((move) => ({ ...path, move }))),
  )("$path: $move.label", ({ ingest, move }) => {
    const table = freshTable();
    table.applyRecords([record({ revision: 4, ...move.from })], null);

    ingest(table, record({ revision: 5, ...move.to }));

    expectPlace(table, {
      chatKind: move.to.chatKind,
      parentId: move.to.threadOf ?? move.to.parentChatId ?? null,
      threadOf: move.to.threadOf ?? null,
      anchorMessageId: move.to.anchorMessageId ?? null,
      anchorAt: move.to.anchorAt ?? null,
    });
  });

  it.each(INGEST_PATHS)(
    "$path restores a thread's starting point after becoming a worker",
    ({ ingest }) => {
      const table = freshTable();
      const thread = {
        chatKind: "thread" as const,
        threadOf: "bot-a",
        anchorMessageId: "message-a",
        anchorAt: 10,
      };
      table.applyRecords([record({ revision: 4, ...thread })], null);
      ingest(
        table,
        record({ revision: 5, chatKind: "agent", parentChatId: "bot-a" }),
      );
      expectPlace(table, {
        chatKind: "agent",
        parentId: "bot-a",
        threadOf: null,
        anchorMessageId: null,
        anchorAt: null,
      });

      ingest(table, record({ revision: 6, ...thread }));
      expectPlace(table, { ...thread, parentId: "bot-a" });
    },
  );

  it.each(INGEST_PATHS)(
    "$path keeps the whole place and parent kind on a newer row without a kind",
    ({ ingest }) => {
      const table = freshTable();
      table.applyRecords(
        [
          record({
            revision: 4,
            chatKind: "thread",
            threadOf: "bot-a",
            anchorMessageId: "message-a",
            anchorAt: 10,
            parentKind: "chat",
          }),
        ],
        null,
      );

      ingest(
        table,
        record({
          revision: 5,
          title: "Renamed",
          parentChatId: "other-parent",
          parentKind: "artifact",
        }),
      );

      expect(table.current().byId[CHAT_ID]).toMatchObject({
        title: "Renamed",
        chatKind: "thread",
        parentId: "bot-a",
        threadOf: "bot-a",
        anchorMessageId: "message-a",
        anchorAt: 10,
        parentKind: "chat",
      });
    },
  );

  it.each(INGEST_PATHS)(
    "$path does not replace a place at the same revision",
    ({ ingest }) => {
      const table = freshTable();
      table.applyRecords([record({ revision: 4, chatKind: "bot" })], null);

      ingest(
        table,
        record({ revision: 4, chatKind: "agent", parentChatId: "bot-a" }),
      );

      expectPlace(table, {
        chatKind: "bot",
        parentId: null,
        threadOf: null,
        anchorMessageId: null,
        anchorAt: null,
      });
    },
  );

  it("fills a missing anchor from a confirmed write at the held revision", () => {
    const table = freshTable();
    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({
        revision: 4,
        chatKind: "thread",
        parentChatId: "bot-a",
        threadOf: "bot-a",
      }),
    });

    table.applyConfirmedMutation({
      kind: "upsert",
      record: record({
        revision: 4,
        chatKind: "thread",
        parentChatId: "bot-a",
        threadOf: "bot-a",
        anchorMessageId: "message-a",
        anchorAt: 10,
      }),
    });

    expect(table.current().byId[CHAT_ID]).toMatchObject({
      chatKind: "thread",
      parentId: "bot-a",
      threadOf: "bot-a",
      anchorMessageId: "message-a",
      anchorAt: 10,
    });
  });

  it("keeps the place across a second document read at revision 0", () => {
    const table = freshTable();
    table.applyRecords(
      [
        record({
          revision: 0,
          docResident: true,
          chatKind: "thread",
          threadOf: "bot-a",
          anchorMessageId: "message-a",
          anchorAt: 10,
        }),
      ],
      null,
    );

    table.applyRecords(
      [
        record({
          revision: 0,
          docResident: true,
          title: "Renamed",
          chatKind: "agent",
          parentChatId: "bot-b",
        }),
      ],
      null,
    );

    expect(table.current().byId[CHAT_ID]).toMatchObject({
      title: "Renamed",
      chatKind: "thread",
      parentId: "bot-a",
      threadOf: "bot-a",
      anchorMessageId: "message-a",
      anchorAt: 10,
    });
  });

  it("rejects a list answer issued before a newer push and an older pushed row", () => {
    const table = freshTable();
    table.applyRecords([record({ revision: 4, chatKind: "bot" })], null);
    const issuedAtSeq = table.ingestSeq();

    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({
        revision: 6,
        chatKind: "agent",
        parentChatId: "bot-a",
        title: "Current",
      }),
    });
    expect(
      table.applyRecords(
        [
          record({
            revision: 5,
            chatKind: "thread",
            threadOf: "bot-a",
            title: "Old answer",
          }),
        ],
        issuedAtSeq,
      ),
    ).toBeNull();
    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({
        revision: 5,
        chatKind: "thread",
        threadOf: "bot-a",
        title: "Old push",
      }),
    });

    expect(table.current().byId[CHAT_ID]).toMatchObject({
      title: "Current",
      chatKind: "agent",
      parentId: "bot-a",
    });
  });

  it("keeps a pushed row's kind when the list answer stating its home leaves it out", () => {
    const table = freshTable();
    table.applyDelta({
      kind: "upsert",
      epicId: "epic-doc",
      record: record({ revision: 3, chatKind: "agent" }),
    });
    expect(table.current().byId[CHAT_ID].docResident).toBeNull();

    table.applyRecords([record({ revision: 3 })], table.ingestSeq());

    expect(table.current().byId[CHAT_ID]).toMatchObject({
      docResident: false,
      chatKind: "agent",
    });
  });
});
