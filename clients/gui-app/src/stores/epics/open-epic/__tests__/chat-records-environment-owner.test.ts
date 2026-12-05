/**
 * A team host keys its task chats by its ENVIRONMENT id and lists them to every
 * admitted member as `origin: "own"`, so the row's owner is never the member.
 * The GUI reads that word through one leaf helper (`isChatVisibleToUser`) and
 * stamps the answer on every projection as `ownedByViewer`.
 *
 * The first block pins the helper's table. The rest drive a REAL open-epic
 * session through its record table, so each claim is read off what the
 * renderer publishes: `chats.byId`, the optimistic overlay, the stand-in
 * retirement.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  ChatRecordOrigin,
  ChatRecordSummaryV18,
  ChatRecordSummaryV17,
} from "@traycer/protocol/host/epic/chat-records";
import { listChatRecordsResponseV18Schema } from "@traycer/protocol/host/epic/chat-records";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { useAuthStore } from "@/stores/auth/auth-store";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { isChatVisibleToUser } from "@/stores/epics/open-epic/projection-helpers";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const ENV = "env_team";
const HOST = "host-team";
const POOL_CHAT_ID = "same-id-echo";
/** An `issuedAtSeq` no delta in these tests has reached. */
const LATER_THAN_ANY_DELTA = 1_000_000;

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: "epic-test",
      title: "Epic test",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

function newSession(): OpenedStoreForTest {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId: "epic-test",
    userId: null,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand: null,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  captured.value.onSnapshot(makeMeta(), Y.encodeStateAsUpdate(new Y.Doc()));
  return handle;
}

function record(
  overrides: Partial<ChatRecordSummaryV17>,
): ChatRecordSummaryV17 {
  return {
    chatId: "chat-1",
    ownerUserId: "user-b",
    originHostId: HOST,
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

/** The row a team host serves to an admitted member. */
function envRecord(
  overrides: Partial<ChatRecordSummaryV17>,
): ChatRecordSummaryV17 {
  return record({ ownerUserId: ENV, ...overrides });
}

const CAPTURED_POOL_LIST_1_8 = {
  chatId: POOL_CHAT_ID,
  ownerUserId: "env_team",
  originHostId: "synthetic-host",
  title: "No public id claim",
  isTitleEditedByUser: true,
  parentChatId: null,
  createdAt: 10,
  updatedAt: 10,
  archived: false,
  archivedAt: null,
  runSettingsSummary: null,
  revision: 1,
  visibility: "task",
  origin: "foreign",
  docResident: false,
  head: null,
  evicted: false,
  pendingMove: false,
  publicId: null,
} satisfies ChatRecordSummaryV18;

const CAPTURED_POOL_LIST_1_9 = {
  chatId: POOL_CHAT_ID,
  ownerUserId: "env_team",
  originHostId: "synthetic-host",
  title: "No public id claim",
  isTitleEditedByUser: true,
  parentChatId: null,
  createdAt: 10,
  updatedAt: 10,
  archived: false,
  archivedAt: null,
  runSettingsSummary: null,
  revision: 1,
  visibility: "task",
  origin: "own",
  docResident: false,
  head: null,
  evicted: false,
  pendingMove: false,
  publicId: null,
} satisfies ChatRecordSummaryV18;

function parseCapturedPoolListRow(
  captured: ChatRecordSummaryV18,
): ChatRecordSummaryV18 {
  const response = listChatRecordsResponseV18Schema.parse({
    kind: "snapshot",
    listStamp: null,
    chats: [captured],
    publicationRedirectRevision: null,
  });
  if (response.kind !== "snapshot") {
    throw new Error("Expected a captured pool list snapshot");
  }
  const row = response.chats[0];
  return row;
}

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

afterEach(() => {
  useAuthStore.getState().setSignedOut();
});

describe("isChatVisibleToUser", () => {
  interface Case {
    readonly name: string;
    readonly origin: ChatRecordOrigin | null;
    readonly owner: string | null;
    readonly viewer: string | null;
    readonly answeredFor: string | null;
    readonly visible: boolean;
  }
  const cases: readonly Case[] = [
    {
      name: "no origin, owner is the viewer",
      origin: null,
      owner: "u",
      viewer: "u",
      answeredFor: null,
      visible: true,
    },
    {
      name: "no origin, foreign owner",
      origin: null,
      owner: "x",
      viewer: "u",
      answeredFor: null,
      visible: false,
    },
    {
      name: "no origin, null viewer fails open",
      origin: null,
      owner: "x",
      viewer: null,
      answeredFor: null,
      visible: true,
    },
    {
      name: "no origin, null owner fails open",
      origin: null,
      owner: null,
      viewer: "u",
      answeredFor: null,
      visible: true,
    },
    {
      name: "own, foreign owner, no stamp and no viewer fails open",
      origin: "own",
      owner: ENV,
      viewer: null,
      answeredFor: null,
      visible: true,
    },
    {
      name: "own, foreign owner, no stamp once the viewer is known",
      origin: "own",
      owner: ENV,
      viewer: "u",
      answeredFor: null,
      visible: false,
    },
    {
      name: "own, foreign owner, stamp is the viewer",
      origin: "own",
      owner: ENV,
      viewer: "u",
      answeredFor: "u",
      visible: true,
    },
    {
      name: "own, foreign owner, stamp is another user",
      origin: "own",
      owner: ENV,
      viewer: "u",
      answeredFor: "w",
      visible: false,
    },
    {
      name: "own, owner is the viewer, stamp is another user",
      origin: "own",
      owner: "u",
      viewer: "u",
      answeredFor: "w",
      visible: true,
    },
    {
      name: "foreign, foreign owner",
      origin: "foreign",
      owner: "x",
      viewer: "u",
      answeredFor: null,
      visible: false,
    },
    {
      name: "foreign, owner is the viewer",
      origin: "foreign",
      owner: "u",
      viewer: "u",
      answeredFor: "w",
      visible: true,
    },
    {
      name: "foreign, null viewer fails open",
      origin: "foreign",
      owner: "x",
      viewer: null,
      answeredFor: null,
      visible: true,
    },
    {
      name: "foreign, null owner fails open",
      origin: "foreign",
      owner: null,
      viewer: "u",
      answeredFor: null,
      visible: true,
    },
  ];
  it.each(cases)("$name", (row) => {
    expect(
      isChatVisibleToUser(row.origin, row.owner, row.viewer, row.answeredFor),
    ).toBe(row.visible);
  });
});

describe("an environment-owned `own` row, through the record table", () => {
  it("is the signed-in member's chat, and takes a rename and a reparent", async () => {
    signedInAs("user-b");
    const handle = newSession();
    const store = handle.store;
    store
      .getState()
      .applyChatRecords(
        [
          envRecord({ chatId: "parent", title: "Parent" }),
          envRecord({ chatId: "env-chat", title: "Env chat" }),
        ],
        null,
      );

    const state = store.getState();
    expect(state.chats.allIds.slice().sort()).toEqual(["env-chat", "parent"]);
    expect(state.chats.byId["env-chat"].userId).toBe(ENV);
    expect(state.chats.byId["env-chat"].ownedByViewer).toBe(true);
    expect(state.tree.rootIds.slice().sort()).toEqual(["env-chat", "parent"]);

    // The overlay's registry-backed gate asks the record table whether it
    // SERVES the node to the viewer; an owner-equality answer would have left
    // this a doc-only rename that the dead sweep deletes.
    const renameId = await store
      .getState()
      .beginRenameMutation("env-chat", "Renamed");
    expect(renameId).not.toBeNull();
    expect(store.getState().chats.byId["env-chat"].title).toBe("Renamed");

    const reparentId = await store
      .getState()
      .beginReparentMutation("env-chat", "parent");
    expect(reparentId).not.toBeNull();
    expect(store.getState().tree.childrenByParent.parent).toEqual(["env-chat"]);
    handle.dispose();
  });

  it("stays in the slice the tab-absence sweep reads, through a delta and a later snapshot", () => {
    signedInAs("user-b");
    const handle = newSession();
    const store = handle.store;
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: envRecord({ chatId: "env-chat", revision: 1 }),
    });
    expect(Object.hasOwn(store.getState().chats.byId, "env-chat")).toBe(true);

    store
      .getState()
      .applyChatRecords([envRecord({ chatId: "env-chat", revision: 2 })], null);
    expect(Object.hasOwn(store.getState().chats.byId, "env-chat")).toBe(true);
    handle.dispose();
  });

  it("projects the viewer-scoped foreign summary as own only for its creator", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store.getState().applyChatRecords(
        [
          envRecord({
            chatId: "private-started-here",
            origin: "own",
          }),
          envRecord({
            chatId: "private-started-by-someone-else",
            origin: "foreign",
          }),
        ],
        null,
      );

      const chats = handle.store.getState().chats;
      expect(chats.allIds).toEqual(["private-started-here"]);
      expect(chats.byId["private-started-here"].userId).toBe(ENV);
      expect(chats.byId["private-started-here"].ownedByViewer).toBe(true);
      expect(chats.byId["private-started-by-someone-else"]).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  it("applies a same-revision creator stamp without replacing the held summary", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store.getState().applyChatRecords(
        [
          envRecord({
            chatId: "creator-chat",
            origin: "foreign",
            revision: 7,
            title: "held title",
          }),
        ],
        null,
      );
      handle.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({
          chatId: "creator-chat",
          origin: "own",
          revision: 7,
          title: "stale stream title",
        }),
      });

      const creator = handle.store.getState().chats.byId["creator-chat"];
      expect(creator).toMatchObject({
        id: "creator-chat",
        userId: ENV,
        title: "held title",
      });
    } finally {
      handle.dispose();
    }
  });

  it("keeps the real pool creator row across same-revision 1.8 and 1.9 answers", () => {
    signedInAs("synthetic-editor");
    const list18 = parseCapturedPoolListRow(CAPTURED_POOL_LIST_1_8);
    const list19 = parseCapturedPoolListRow(CAPTURED_POOL_LIST_1_9);
    // These literals are the exact captured listAt(8) and listAt(9) answers
    // from the real pool producer, parsed through the shared 1.8/1.9 wire
    // response schema (both minors use the same row shape).
    const handle = newSession();
    try {
      const store = handle.store;
      store.getState().applyChatRecords([list18], null);
      expect(store.getState().chats.allIds).toEqual([]);

      store.getState().applyChatRecords([list19], null);
      expect(store.getState().chats.allIds).toEqual([POOL_CHAT_ID]);
      expect(store.getState().chats.byId[POOL_CHAT_ID]).toMatchObject({
        userId: "env_team",
        ownedByViewer: true,
        title: "No public id claim",
      });

      const reverse = newSession();
      try {
        reverse.store.getState().applyChatRecords([list19], null);
        expect(reverse.store.getState().chats.allIds).toEqual([POOL_CHAT_ID]);

        reverse.store.getState().applyChatRecords([list18], null);
        expect(reverse.store.getState().chats.allIds).toEqual([POOL_CHAT_ID]);
        expect(reverse.store.getState().chats.byId[POOL_CHAT_ID]).toMatchObject(
          {
            userId: "env_team",
            ownedByViewer: true,
            title: "No public id claim",
          },
        );
      } finally {
        reverse.dispose();
      }

      const newerForeign = newSession();
      try {
        newerForeign.store.getState().applyChatRecords([list19], null);
        newerForeign.store.getState().applyChatRecords(
          [
            {
              ...list18,
              revision: 2,
              title: "Newer foreign answer",
            },
          ],
          null,
        );

        expect(newerForeign.store.getState().chats.allIds).toEqual([]);
        expect(
          newerForeign.store.getState().chats.byId[POOL_CHAT_ID],
        ).toBeUndefined();
      } finally {
        newerForeign.dispose();
      }

      const streamed = newSession();
      try {
        const streamStore = streamed.store;
        streamStore.getState().applyChatRecordDelta({
          kind: "upsert",
          epicId: "epic-test",
          record: envRecord({
            chatId: POOL_CHAT_ID,
            originHostId: "synthetic-host",
            origin: "own",
            revision: 1,
          }),
        });
        expect(streamStore.getState().chats.byId[POOL_CHAT_ID]).toMatchObject({
          ownedByViewer: true,
          docResident: null,
        });

        streamStore
          .getState()
          .applyChatRecords(
            [list18],
            streamStore.getState().peekChatIngestSeq(),
          );

        expect(streamStore.getState().chats.byId[POOL_CHAT_ID]).toMatchObject({
          ownedByViewer: true,
          docResident: false,
        });
      } finally {
        streamed.dispose();
      }
    } finally {
      handle.dispose();
    }
  });

  it("does not let a later equal-revision pool snapshot undo a confirmed archive", () => {
    signedInAs("synthetic-editor");
    const list18 = parseCapturedPoolListRow(CAPTURED_POOL_LIST_1_8);
    const handle = newSession();
    try {
      const store = handle.store;
      store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({
          chatId: list18.chatId,
          originHostId: list18.originHostId,
          origin: "own",
          revision: list18.revision,
        }),
      });
      store.getState().applyConfirmedChatMutation({
        kind: "upsert",
        record: {
          ...list18,
          archived: true,
          archivedAt: null,
        },
      });
      expect(store.getState().chats.byId[list18.chatId]).toMatchObject({
        ownedByViewer: true,
        docResident: false,
        archivedAt: 2,
      });

      const dispatchedAt = store.getState().peekChatIngestSeq();
      store.getState().applyChatRecords([list18], dispatchedAt);

      expect(store.getState().chats.byId[list18.chatId]).toMatchObject({
        ownedByViewer: true,
        docResident: false,
        archivedAt: 2,
      });
    } finally {
      handle.dispose();
    }
  });

  it("keeps the personal-owner row when its chat id collides with a creator's environment row", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store.getState().applyChatRecords(
        [
          envRecord({
            chatId: "shared-id",
            origin: "foreign",
            revision: 1,
            title: "Environment chat",
          }),
          record({
            chatId: "shared-id",
            ownerUserId: "user-b",
            origin: "own",
            revision: 1,
            title: "Personal chat",
          }),
        ],
        null,
      );

      const collision = handle.store.getState().chats.byId["shared-id"];
      expect(collision).toMatchObject({
        userId: "user-b",
        title: "Personal chat",
      });
    } finally {
      handle.dispose();
    }
  });

  it("keeps the personal row when a delayed same-revision creator stamp follows the collision snapshot", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store.getState().applyChatRecords(
        [
          envRecord({
            chatId: "shared-id",
            origin: "foreign",
            revision: 9,
            title: "Environment chat",
          }),
          record({
            chatId: "shared-id",
            ownerUserId: "user-b",
            origin: "own",
            revision: 9,
            title: "Personal chat",
          }),
        ],
        null,
      );
      handle.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({
          chatId: "shared-id",
          origin: "own",
          revision: 9,
          title: "Environment chat",
        }),
      });

      const chats = handle.store.getState().chats;
      expect(chats.allIds).toEqual(["shared-id"]);
      expect(chats.byId["shared-id"]).toMatchObject({
        userId: "user-b",
        title: "Personal chat",
      });
    } finally {
      handle.dispose();
    }
  });

  it("keeps the personal row when the creator stamp arrives before the collision snapshot", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({
          chatId: "shared-id",
          origin: "own",
          revision: 9,
          title: "Environment chat",
        }),
      });
      handle.store.getState().applyChatRecords(
        [
          envRecord({
            chatId: "shared-id",
            origin: "foreign",
            revision: 9,
            title: "Environment chat",
          }),
          record({
            chatId: "shared-id",
            ownerUserId: "user-b",
            origin: "own",
            revision: 9,
            title: "Personal chat",
          }),
        ],
        null,
      );

      const chats = handle.store.getState().chats;
      expect(chats.allIds).toEqual(["shared-id"]);
      expect(chats.byId["shared-id"]).toMatchObject({
        userId: "user-b",
        title: "Personal chat",
      });
    } finally {
      handle.dispose();
    }
  });

  it("keeps a same-viewer creator stamp when an equal-revision stream upsert says foreign", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store
        .getState()
        .applyChatRecords(
          [envRecord({ chatId: "creator-chat", origin: "own", revision: 9 })],
          null,
        );
      expect(handle.store.getState().chats.allIds).toEqual(["creator-chat"]);

      handle.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({
          chatId: "creator-chat",
          origin: "foreign",
          revision: 9,
          title: "Current noncreator summary",
        }),
      });

      expect(handle.store.getState().chats.allIds).toEqual(["creator-chat"]);
      expect(handle.store.getState().chats.byId["creator-chat"]).toMatchObject({
        ownedByViewer: true,
      });
    } finally {
      handle.dispose();
    }
  });
});

describe("doc-resident chat record snapshots", () => {
  it("keeps revision-zero document refreshes flowing through the record table", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store.getState().applyChatRecords(
        [
          record({
            chatId: "doc-chat",
            revision: 0,
            docResident: true,
            title: "Before document refresh",
          }),
        ],
        null,
      );
      handle.store.getState().applyChatRecords(
        [
          record({
            chatId: "doc-chat",
            revision: 0,
            docResident: true,
            title: "After document refresh",
          }),
        ],
        null,
      );

      expect(handle.store.getState().chats.byId["doc-chat"]).toMatchObject({
        docResident: true,
        title: "After document refresh",
      });
    } finally {
      handle.dispose();
    }
  });
});

describe("an account switch on a table that has only seen deltas", () => {
  it("does not show the previous account's `own` rows to the next one", () => {
    // No list snapshot ever lands, so only the deltas can say whom the host
    // answered for. A's rows must not survive the switch into B's slice.
    signedInAs("user-a");
    const handle = newSession();
    const store = handle.store;
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({ chatId: "a-chat", ownerUserId: "user-a" }),
    });
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: envRecord({ chatId: "env-chat" }),
    });
    expect(store.getState().chats.allIds.slice().sort()).toEqual([
      "a-chat",
      "env-chat",
    ]);

    signedInAs("user-b");
    expect(store.getState().chats.allIds).toEqual([]);
    handle.dispose();
  });

  it("keeps a prior creator stamp hidden after the next viewer's snapshot", () => {
    signedInAs("user-a");
    const handle = newSession();
    const store = handle.store;
    store.getState().applyChatRecords(
      [
        record({
          chatId: "shared-environment-chat",
          // A personal chat can also retain its old viewer-scoped origin.
          ownerUserId: "user-a",
          origin: "own",
          revision: 4,
        }),
      ],
      null,
    );
    expect(store.getState().chats.allIds).toEqual(["shared-environment-chat"]);

    signedInAs("user-b");
    expect(store.getState().chats.allIds).toEqual([]);
    store.getState().applyChatRecords(
      [
        record({
          chatId: "shared-environment-chat",
          ownerUserId: "user-a",
          origin: "foreign",
          revision: 4,
        }),
      ],
      null,
    );
    expect(store.getState().chats.allIds).toEqual([]);
    expect(
      store.getState().chats.byId["shared-environment-chat"],
    ).toBeUndefined();
    handle.dispose();
  });

  it.each(["foreign carry", "omission"] as const)(
    "keeps a post-dispatch B row hidden after the B snapshot %s",
    (snapshotKind) => {
      signedInAs("user-a");
      const handle = newSession();
      const store = handle.store;
      store.getState().applyChatRecords(
        [
          envRecord({
            chatId: "shared-environment-chat",
            origin: "own",
            revision: 4,
          }),
        ],
        null,
      );
      expect(store.getState().chats.allIds).toEqual([
        "shared-environment-chat",
      ]);

      signedInAs("user-b");
      const dispatchFence = store.getState().peekChatIngestSeq();
      const bForeign = envRecord({
        chatId: "shared-environment-chat",
        origin: "foreign",
        revision: 5,
      });
      store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: "epic-test",
        record: bForeign,
      });
      store
        .getState()
        .applyChatRecords(
          snapshotKind === "foreign carry" ? [bForeign] : [],
          dispatchFence,
        );

      expect(store.getState().chats.allIds).toEqual([]);
      handle.dispose();
    },
  );
});

describe("a pre-P11 row with no environment owner", () => {
  it("shows an `own` row owned by the viewer and hides a `foreign` row owned by another user", () => {
    signedInAs("user-a");
    const handle = newSession();
    handle.store.getState().applyChatRecords(
      [
        record({ chatId: "mine", ownerUserId: "user-a" }),
        record({
          chatId: "theirs",
          ownerUserId: "user-b",
          origin: "foreign",
          visibility: "task",
        }),
      ],
      null,
    );
    const state = handle.store.getState();
    expect(state.chats.allIds).toEqual(["mine"]);
    expect(state.chats.byId.mine.ownedByViewer).toBe(true);
    handle.dispose();
  });

  it("shows a `foreign` replica owned by the viewer", () => {
    signedInAs("user-a");
    const handle = newSession();
    handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "elsewhere",
        ownerUserId: "user-a",
        originHostId: "host-2",
        origin: "foreign",
        visibility: "task",
      }),
    });
    const state = handle.store.getState();
    expect(state.chats.allIds).toEqual(["elsewhere"]);
    expect(state.chats.byId.elsewhere.ownedByViewer).toBe(true);
    handle.dispose();
  });
});

describe("a stand-in for a chat created on a team host", () => {
  function beginStandIn(handle: OpenedStoreForTest): void {
    handle.store.getState().beginPendingChatCreation({
      chatId: "just-created",
      hostId: HOST,
      parentChatId: null,
      title: "",
      ownerUserId: "user-b",
    });
    expect(handle.store.getState().chats.byId["just-created"].userId).toBe(
      "user-b",
    );
  }

  it("retires when the host's environment-owned `own` row arrives in a snapshot", () => {
    signedInAs("user-b");
    const handle = newSession();
    beginStandIn(handle);

    handle.store
      .getState()
      .applyChatRecords(
        [envRecord({ chatId: "just-created", title: "Served" })],
        null,
      );
    const chats = handle.store.getState().chats;
    expect(chats.allIds).toEqual(["just-created"]);
    expect(chats.byId["just-created"].userId).toBe(ENV);

    // The stand-in is gone for good: a later snapshot that omits the row would
    // otherwise resurrect it under the viewer, beside the environment's copy.
    handle.store.getState().applyChatRecords([], null);
    expect(handle.store.getState().chats.allIds).toEqual([]);
    handle.dispose();
  });

  it("retires when the host's environment-owned `own` row arrives as a delta", () => {
    signedInAs("user-b");
    const handle = newSession();
    beginStandIn(handle);

    handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: envRecord({ chatId: "just-created", title: "Pushed" }),
    });
    const chats = handle.store.getState().chats;
    expect(chats.allIds).toEqual(["just-created"]);
    expect(chats.byId["just-created"].userId).toBe(ENV);

    // A list issued after the delta that no longer carries the row takes it
    // out; a stand-in that outlived the delta would show through in its place.
    handle.store.getState().applyChatRecords([], LATER_THAN_ANY_DELTA);
    expect(handle.store.getState().chats.allIds).toEqual([]);
    handle.dispose();
  });

  it("is not retired by a `foreign` row with another owner", () => {
    signedInAs("user-b");
    const handle = newSession();
    beginStandIn(handle);

    handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "just-created",
        ownerUserId: ENV,
        origin: "foreign",
        visibility: "task",
        revision: 5,
      }),
    });
    handle.store.getState().applyChatRecords(
      [
        record({
          chatId: "just-created",
          ownerUserId: ENV,
          origin: "foreign",
          visibility: "task",
          revision: 6,
        }),
      ],
      null,
    );

    const chats = handle.store.getState().chats;
    expect(chats.allIds).toEqual(["just-created"]);
    expect(chats.byId["just-created"].userId).toBe("user-b");
    expect(chats.byId["just-created"].hostId).toBe(HOST);
    handle.dispose();
  });

  it("is not retired by an environment-owned `own` row from ANOTHER host", () => {
    signedInAs("user-b");
    const handle = newSession();
    beginStandIn(handle);

    handle.store
      .getState()
      .applyChatRecords(
        [envRecord({ chatId: "just-created", originHostId: "host-other" })],
        null,
      );
    expect(handle.store.getState().chats.byId["just-created"].hostId).toBe(
      "host-other",
    );

    handle.store.getState().applyChatRecords([], LATER_THAN_ANY_DELTA);
    const chats = handle.store.getState().chats;
    expect(chats.allIds).toEqual(["just-created"]);
    expect(chats.byId["just-created"].userId).toBe("user-b");
    expect(chats.byId["just-created"].hostId).toBe(HOST);
    handle.dispose();
  });
});
