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
import type {
  ChatRecordOrigin,
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV18,
  ChatRecordSummaryV17,
  ChatRecordSummaryV113,
} from "@traycer/protocol/host/epic/chat-records";
import {
  chatRecordSummaryStreamV112Schema,
  chatRecordSummaryStreamV19Schema,
  chatRecordSummaryV113Schema,
  chatRecordSummaryV114Schema,
  listChatRecordsResponseV113Schema,
} from "@traycer/protocol/host/epic/chat-records";
import { threadWritten } from "@/components/task-bots/chat-authority";
import { botGroup } from "@/components/task-bots/task-panel/task-bots-model";
import { taskChatRows } from "@/components/task-bots/task-panel/use-task-bots";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { isChatVisibleToUser } from "@/stores/epics/open-epic/projection-helpers";
import {
  openStoreForTest,
  openStoreForTestWithQueuedBridge,
  type OpenStoreForTestOptions,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const ENV = "env_team";
const HOST = "host-team";
const POOL_CHAT_ID = "same-id-echo";
/** An `issuedAtSeq` no delta in these tests has reached. */
const LATER_THAN_ANY_DELTA = 1_000_000;

function newSession(): OpenedStoreForTest {
  return openSession(openStoreForTest);
}

function newQueuedSession(): OpenedStoreForTest {
  return openSession(openStoreForTestWithQueuedBridge);
}

function openSession(
  create: (options: OpenStoreForTestOptions) => OpenedStoreForTest,
): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-test",
        title: "Epic test",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  const handle = create({
    epicId: "epic-test",
    userId: null,
    factories: lanes.factories,
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "Epic test" }));
  return handle;
}

type ListedRow = ChatRecordSummaryV17 &
  Pick<ChatRecordSummaryStreamV112, "publicId" | "ownerEpoch">;

function record(overrides: Partial<ListedRow>): ListedRow {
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
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

/** The row a team host serves to an admitted member. */
function envRecord(overrides: Partial<ListedRow>): ListedRow {
  return record({ ownerUserId: ENV, ...overrides });
}

function workerRecord(
  ownerUserId: string,
  originHostId: string,
  title: string,
): ChatRecordSummaryV113 {
  return currentListRecord({
    chatId: "worker",
    ownerUserId,
    originHostId,
    title,
    parentChatId: "parent",
    chatKind: "agent",
  });
}

function currentListRecord(
  overrides: Partial<ChatRecordSummaryV113>,
): ChatRecordSummaryV113 {
  return chatRecordSummaryV113Schema.parse({
    ...record({}),
    ...overrides,
  });
}

function currentStreamRecord(
  listed: ChatRecordSummaryV113,
  overrides: Partial<ChatRecordSummaryStreamV112>,
): ChatRecordSummaryStreamV112 {
  const { docResident: _docResident, evicted: _evicted, ...row } = listed;
  return chatRecordSummaryStreamV112Schema.parse({
    ...row,
    ownerEpoch: row.ownerEpoch ?? 0,
    head: null,
    ...overrides,
  });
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
): ChatRecordSummaryV113 {
  const response = listChatRecordsResponseV113Schema.parse({
    kind: "snapshot",
    listStamp: null,
    chats: [{ ...captured, ownerEpoch: 0 }],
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
    store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({ chatId: "env-chat", revision: 1 }),
      },
    ]);
    expect(Object.hasOwn(store.getState().chats.byId, "env-chat")).toBe(true);

    store
      .getState()
      .applyChatRecords([envRecord({ chatId: "env-chat", revision: 2 })], null);
    expect(Object.hasOwn(store.getState().chats.byId, "env-chat")).toBe(true);
    handle.dispose();
  });

  it("projects external thread metadata from a list and a newer stream revision", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const firstExternal = {
        provider: "slack",
        conversationId: "conversation-1",
        title: "Release discussion",
        url: "https://app.slack.com/archives/C123/p456",
      } as const;
      const nextExternal = {
        ...firstExternal,
        title: "Release discussion updated",
        url: "https://app.slack.com/archives/C123/p789",
      } as const;
      const response = listChatRecordsResponseV113Schema.parse({
        kind: "snapshot",
        listStamp: null,
        chats: [
          {
            ...record({
              chatId: "external-thread",
              revision: 1,
              title: firstExternal.title,
            }),
            publicId: null,
            threadOf: "bot-chat",
            chatKind: "thread",
            external: firstExternal,
          },
          {
            ...record({ chatId: "legacy-thread", revision: 1 }),
            publicId: null,
            threadOf: "bot-chat",
            chatKind: "thread",
          },
        ],
        publicationRedirectRevision: null,
      });
      if (response.kind !== "snapshot") {
        throw new Error("Expected a chat-record snapshot");
      }

      handle.store.getState().applyChatRecords(response.chats, null);
      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        threadOf: "bot-chat",
        external: firstExternal,
      });
      expect(handle.store.getState().chats.byId["legacy-thread"]).toMatchObject(
        { threadOf: "bot-chat" },
      );
      expect(handle.store.getState().chats.byId["legacy-thread"].external).toBe(
        undefined,
      );

      const listedThread = response.chats[0];
      const {
        docResident: _docResident,
        evicted: _evicted,
        ...streamRow
      } = listedThread;
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: {
            ...streamRow,
            ownerEpoch: streamRow.ownerEpoch ?? 0,
            revision: 2,
            head: null,
            external: nextExternal,
          },
        },
      ]);

      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        threadOf: "bot-chat",
        external: nextExternal,
      });
    } finally {
      handle.dispose();
    }
  });

  it("fills missing external metadata at the same revision without replacing the held summary", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const thread = currentListRecord({
        chatId: "external-thread",
        revision: 7,
        title: "Held title",
        parentChatId: "bot-chat",
        threadOf: "bot-chat",
        chatKind: "thread",
      });
      const external = {
        provider: "slack",
        conversationId: "conversation-1",
        title: "Release discussion",
        url: "https://app.slack.com/archives/C123/p456",
      } as const;
      handle.store.getState().applyChatRecords([thread], null);

      handle.store.getState().applyChatRecords(
        [
          currentListRecord({
            ...thread,
            title: "Same-revision stale title",
            external,
          }),
        ],
        null,
      );

      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        title: "Held title",
        threadOf: "bot-chat",
        external,
      });
    } finally {
      handle.dispose();
    }
  });

  it("fills missing thread identity and external metadata from an equal-revision newer list", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store.getState().applyChatRecords(
        [
          record({
            chatId: "external-thread",
            revision: 7,
            title: "Held title",
            parentChatId: "bot-chat",
          }),
        ],
        null,
      );

      const external = {
        provider: "slack",
        conversationId: "conversation-1",
        title: "Release discussion",
        url: "https://app.slack.com/archives/C123/p456",
      } as const;
      handle.store.getState().applyChatRecords(
        [
          currentListRecord({
            chatId: "external-thread",
            revision: 7,
            title: "Same-revision stale title",
            parentChatId: "bot-chat",
            threadOf: "bot-chat",
            chatKind: "thread",
            external,
          }),
        ],
        null,
      );

      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        title: "Held title",
        threadOf: "bot-chat",
        external,
      });
    } finally {
      handle.dispose();
    }
  });

  it("keeps known external metadata across an old-shape newer delta and ignores stale metadata", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const external = {
        provider: "slack",
        conversationId: "conversation-1",
        title: "Release discussion",
        url: "https://app.slack.com/archives/C123/p456",
      } as const;
      const listed = currentListRecord({
        chatId: "external-thread",
        revision: 4,
        parentChatId: "bot-chat",
        threadOf: "bot-chat",
        chatKind: "thread",
        external,
      });
      handle.store.getState().applyChatRecords([listed], null);

      const newerOldShape: ChatRecordSummaryStreamV112 = {
        ...chatRecordSummaryStreamV19Schema.parse(
          currentStreamRecord(listed, {
            revision: 5,
            title: "Newer title",
          }),
        ),
        ownerEpoch: 0,
      };
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: newerOldShape,
        },
      ]);
      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        title: "Newer title",
        threadOf: "bot-chat",
        external,
      });

      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: currentStreamRecord(listed, {
            revision: 4,
            external: {
              ...external,
              title: "Stale title",
              url: "https://app.slack.com/archives/C123/p111",
            },
          }),
        },
      ]);
      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        title: "Newer title",
        external,
      });
    } finally {
      handle.dispose();
    }
  });

  it("does not carry external metadata to a different origin host", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const listed = currentListRecord({
        chatId: "external-thread",
        revision: 1,
        originHostId: "host-origin-a",
        threadOf: "bot-chat",
        chatKind: "thread",
        external: {
          provider: "slack",
          conversationId: "conversation-a",
          title: "Origin A",
          url: "https://app.slack.com/archives/C123/p456",
        },
      });
      handle.store.getState().applyChatRecords([listed], null);

      const movedOldShape: ChatRecordSummaryStreamV112 = {
        ...chatRecordSummaryStreamV19Schema.parse(
          currentStreamRecord(listed, {
            revision: 2,
            originHostId: "host-origin-b",
          }),
        ),
        ownerEpoch: 1,
      };
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: movedOldShape,
        },
      ]);

      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        hostId: "host-origin-b",
        threadOf: "bot-chat",
      });
      expect(
        handle.store.getState().chats.byId["external-thread"].external,
      ).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  const external = {
    provider: "slack",
    conversationId: "conversation-1",
    title: "Release discussion",
    url: "https://app.slack.com/archives/C123/p456",
  } as const;
  const incompatibleExternalCarryCases: ReadonlyArray<{
    readonly name: string;
    readonly target: Partial<ChatRecordSummaryV113>;
  }> = [
    {
      name: "a changed parent with omitted thread identity",
      target: { parentChatId: "other-bot" },
    },
    {
      name: "a removed parent with omitted thread identity",
      target: { parentChatId: null },
    },
    {
      name: "a different parent",
      target: {
        parentChatId: "other-bot",
        threadOf: "other-bot",
        chatKind: "thread",
      },
    },
    {
      name: "an anchor message id",
      target: {
        threadOf: "bot-chat",
        parentChatId: "bot-chat",
        chatKind: "thread",
        anchorMessageId: "message-1",
      },
    },
    {
      name: "an anchor timestamp",
      target: {
        threadOf: "bot-chat",
        parentChatId: "bot-chat",
        chatKind: "thread",
        anchorAt: 123,
      },
    },
    {
      name: "an explicit non-thread kind",
      target: { parentChatId: null, chatKind: "bot" },
    },
  ];

  /** Both ways a row says "unknown": the field is omitted, or it is null. */
  const unknownExternalShapes: ReadonlyArray<{
    readonly label: string;
    readonly fields: Partial<ChatRecordSummaryV113>;
  }> = [
    { label: "an omitted external", fields: {} },
    { label: "a null external", fields: { external: null } },
  ];
  const incompatibleUnknownExternalCases =
    incompatibleExternalCarryCases.flatMap(({ name, target }) =>
      unknownExternalShapes.map(({ label, fields }) => ({
        name: `${name} and ${label}`,
        target,
        fields,
      })),
    );

  it.each(incompatibleUnknownExternalCases)(
    "does not carry external facts over a snapshot with $name",
    ({ target, fields }) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const source = currentListRecord({
          chatId: "external-thread",
          revision: 4,
          title: "Linked thread",
          parentChatId: "bot-chat",
          threadOf: "bot-chat",
          chatKind: "thread",
          external,
        });
        const next = currentListRecord({
          chatId: "external-thread",
          revision: 5,
          title: "Replacement thread",
          parentChatId: "bot-chat",
          ...target,
          ...fields,
        });
        handle.store.getState().applyChatRecords([source], null);
        handle.store.getState().applyChatRecords([next], null);

        const projected = handle.store.getState().chats.byId["external-thread"];
        expect(projected).toMatchObject({ title: "Replacement thread" });
        expect(projected.external).toBe(fields.external);
      } finally {
        handle.dispose();
      }
    },
  );

  it.each(incompatibleUnknownExternalCases)(
    "does not equal-fill external facts into a held row with $name",
    ({ target, fields }) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const held = currentListRecord({
          chatId: "external-thread",
          revision: 4,
          title: "Held thread",
          parentChatId: "bot-chat",
          ...target,
          ...fields,
        });
        const candidate = currentListRecord({
          chatId: "external-thread",
          revision: 4,
          title: "Equal-revision linked thread",
          parentChatId: "bot-chat",
          threadOf: "bot-chat",
          chatKind: "thread",
          external,
        });
        handle.store.getState().applyChatRecords([held], null);
        handle.store.getState().applyChatRecords([candidate], null);

        const projected = handle.store.getState().chats.byId["external-thread"];
        expect(projected).toMatchObject({ title: "Held thread" });
        expect(projected.external).toBe(fields.external);
      } finally {
        handle.dispose();
      }
    },
  );

  /** A held linked thread and the row each transport can carry for it. */
  function heldExternalThread(): ChatRecordSummaryV113 {
    return currentListRecord({
      chatId: "external-thread",
      revision: 4,
      title: "Held thread",
      parentChatId: "bot-chat",
      threadOf: "bot-chat",
      chatKind: "thread",
      external,
    });
  }

  it.each(["compatible", "incompatible"] as const)(
    "keeps a lower post-push rev6 %s row pending until the compatible rev7 list confirms it",
    (shape) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const pushedExternal = {
          ...external,
          title: "Pushed revision 7 link",
        };
        const pushed = currentListRecord({
          ...heldExternalThread(),
          ownerUserId: ENV,
          originHostId: HOST,
          revision: 7,
          title: "Pushed revision 7 thread",
          external: pushedExternal,
        });
        handle.store.getState().applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: "epic-test",
            record: currentStreamRecord(pushed, {}),
          },
        ]);
        const incompleteBefore =
          handle.store.getState().chatSnapshotIncompleteSeq;
        const issuedAtSeq = handle.store.getState().peekChatIngestSeq();
        const lowerShape: Partial<ChatRecordSummaryV113> =
          shape === "compatible"
            ? {
                parentChatId: "bot-chat",
                threadOf: "bot-chat",
                chatKind: "thread",
                external: null,
              }
            : {
                parentChatId: "other-bot",
                threadOf: "other-bot",
                chatKind: "thread",
                external: null,
              };
        const lower = currentListRecord({
          ...pushed,
          revision: 6,
          title: "Stale revision 6",
          ...lowerShape,
        });
        handle.store.getState().applyChatRecords([lower], issuedAtSeq);

        const whilePending =
          handle.store.getState().chats.byId["external-thread"];
        const pending =
          handle.store.getState().chatSnapshotIncompleteSeq > incompleteBefore;
        const { external: _stale, ...compatibleBase } = pushed;
        const current = currentListRecord({
          ...compatibleBase,
          revision: 7,
          title: "Pushed revision 7 thread",
        });
        handle.store
          .getState()
          .applyChatRecords(
            [current],
            handle.store.getState().peekChatIngestSeq(),
          );
        const confirmed = handle.store.getState().chats.byId["external-thread"];

        expect({
          lower: {
            title: whilePending.title,
            external: whilePending.external,
            pending,
          },
          current: {
            title: confirmed.title,
            external: confirmed.external,
          },
        }).toEqual({
          lower: {
            title: "Pushed revision 7 thread",
            external: undefined,
            pending: true,
          },
          current: {
            title: "Pushed revision 7 thread",
            external: pushedExternal,
          },
        });
      } finally {
        handle.dispose();
      }
    },
  );

  function applyThroughTransport(
    handle: OpenedStoreForTest,
    transport: "snapshot" | "delta",
    row: ChatRecordSummaryV113,
  ): void {
    if (transport === "snapshot") {
      handle.store.getState().applyChatRecords([row], null);
      return;
    }
    handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: currentStreamRecord(row, {}),
      },
    ]);
  }

  const transports = ["snapshot", "delta"] as const;

  it.each(transports)(
    "does not carry an external origin from a row whose parent disagrees with its thread through %s",
    (transport) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const held = currentListRecord({
          ...heldExternalThread(),
          parentChatId: "other-bot",
        });
        handle.store.getState().applyChatRecords([held], null);
        applyThroughTransport(
          handle,
          transport,
          currentListRecord({ ...held, revision: 5, external: null }),
        );
        expect(
          handle.store.getState().chats.byId["external-thread"].external,
        ).toBeNull();
      } finally {
        handle.dispose();
      }
    },
  );

  it.each(transports)(
    "never retracts a held external origin on a newer %s whose external is null or omitted",
    (transport) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const held = heldExternalThread();
        handle.store.getState().applyChatRecords([held], null);

        for (const [revision, fields] of [
          [5, { external: null }],
          [6, {}],
        ] as const) {
          const { external: _held, ...withoutExternal } = held;
          applyThroughTransport(
            handle,
            transport,
            currentListRecord({
              ...withoutExternal,
              ...fields,
              revision,
              title: `Newer title ${revision}`,
            }),
          );
          expect(
            handle.store.getState().chats.byId["external-thread"],
          ).toMatchObject({
            title: `Newer title ${revision}`,
            threadOf: "bot-chat",
            external,
          });
        }
      } finally {
        handle.dispose();
      }
    },
  );

  it.each(transports)(
    "keeps a held external origin when a same-revision %s says null",
    (transport) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const held = heldExternalThread();
        handle.store.getState().applyChatRecords([held], null);

        applyThroughTransport(
          handle,
          transport,
          currentListRecord({
            ...held,
            title: "Same-revision stale title",
            external: null,
          }),
        );

        expect(
          handle.store.getState().chats.byId["external-thread"],
        ).toMatchObject({ title: "Held thread", external });
      } finally {
        handle.dispose();
      }
    },
  );

  it.each(transports)(
    "fills a same-host, same-revision null external from a known %s without replacing the held summary",
    (transport) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const held = heldExternalThread();
        handle.store
          .getState()
          .applyChatRecords(
            [currentListRecord({ ...held, external: null })],
            null,
          );
        expect(
          handle.store.getState().chats.byId["external-thread"].external,
        ).toBeNull();

        applyThroughTransport(
          handle,
          transport,
          currentListRecord({
            ...held,
            title: "Same-revision stale title",
          }),
        );

        expect(
          handle.store.getState().chats.byId["external-thread"],
        ).toMatchObject({
          title: "Held thread",
          threadOf: "bot-chat",
          external,
        });
      } finally {
        handle.dispose();
      }
    },
  );

  it("does not fill a null external from a known row on another origin host", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const held = currentListRecord({
        ...heldExternalThread(),
        originHostId: "host-origin-a",
        external: null,
      });
      handle.store.getState().applyChatRecords([held], null);

      handle.store.getState().applyChatRecords(
        [
          held,
          currentListRecord({
            ...heldExternalThread(),
            originHostId: "host-origin-b",
            title: "Other host",
          }),
        ],
        null,
      );

      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        hostId: "host-origin-a",
        title: "Held thread",
        external: null,
      });
    } finally {
      handle.dispose();
    }
  });

  it("does not carry a held external origin to a null external on another origin host", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const held = currentListRecord({
        ...heldExternalThread(),
        originHostId: "host-origin-a",
      });
      handle.store.getState().applyChatRecords([held], null);

      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: currentStreamRecord(held, {
            revision: 5,
            originHostId: "host-origin-b",
            ownerEpoch: 1,
            external: null,
          }),
        },
      ]);

      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({ hostId: "host-origin-b", external: null });
    } finally {
      handle.dispose();
    }
  });

  it("drops a held external origin on a confirmed deletion instead of carrying it to a later null", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const held = heldExternalThread();
      handle.store.getState().applyChatRecords([held], null);
      handle.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: held.ownerUserId,
        originHostId: held.originHostId,
        chatId: held.chatId,
      });
      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toBeUndefined();

      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: currentStreamRecord(held, { revision: 5, external: null }),
        },
      ]);
      handle.store
        .getState()
        .applyChatRecords(
          [currentListRecord({ ...held, revision: 6, external: null })],
          null,
        );

      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  it("does not fill a missing kind from a same-revision row on another host", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const heldOnA = record({
        chatId: "same-host-kind",
        originHostId: "host-a",
        revision: 4,
        title: "Held kind-less row",
      });
      handle.store.getState().applyChatRecords([heldOnA], null);
      handle.store.getState().applyChatRecords(
        [
          heldOnA,
          currentListRecord({
            chatId: "same-host-kind",
            originHostId: "host-b",
            revision: 4,
            title: "Other host thread",
            parentChatId: "bot-chat",
            threadOf: "bot-chat",
            chatKind: "thread",
          }),
        ],
        null,
      );

      const projected = handle.store.getState().chats.byId["same-host-kind"];
      expect(projected.hostId).toBe("host-a");
      expect(projected.chatKind).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  it("uses the replacement host's explicit kind instead of carrying the old host's kind", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      handle.store.getState().applyChatRecords(
        [
          currentListRecord({
            chatId: "changed-host-kind",
            originHostId: "host-a",
            revision: 4,
            title: "Host A thread",
            parentChatId: "bot-chat",
            threadOf: "bot-chat",
            chatKind: "thread",
          }),
        ],
        null,
      );
      handle.store.getState().applyChatRecords(
        [
          currentListRecord({
            chatId: "changed-host-kind",
            originHostId: "host-b",
            revision: 5,
            title: "Host B bot",
            chatKind: "bot",
          }),
        ],
        null,
      );

      expect(
        handle.store.getState().chats.byId["changed-host-kind"],
      ).toMatchObject({
        hostId: "host-b",
        title: "Host B bot",
        chatKind: "bot",
      });
    } finally {
      handle.dispose();
    }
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
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: envRecord({
            chatId: "creator-chat",
            origin: "own",
            revision: 7,
            title: "stale stream title",
          }),
        },
      ]);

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

  it.each(["single", "batch"] as const)(
    "fills empty-thread facts while stamping a same-revision creator (%s)",
    (delivery) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const bot = currentListRecord({
          chatId: "bot-chat",
          ownerUserId: ENV,
          originHostId: HOST,
          origin: "own",
          revision: 7,
          title: "Parent bot",
          updatedAt: 18,
          visibility: "task",
          parentChatId: null,
          chatKind: "bot",
        });
        const foreign = currentListRecord({
          chatId: "creator-chat",
          ownerUserId: ENV,
          originHostId: HOST,
          origin: "foreign",
          revision: 7,
          title: "held title",
          updatedAt: 19,
          visibility: "task",
          parentChatId: "bot-chat",
          threadOf: "bot-chat",
          chatKind: "thread",
        });
        handle.store.getState().applyChatRecords([bot, foreign], null);

        const before = handle.store.getState().chats;
        expect(before.allIds).toEqual(["bot-chat"]);
        expect(before.byId["creator-chat"]).toBeUndefined();

        const creator = chatRecordSummaryV114Schema.parse({
          ...foreign,
          origin: "own",
          title: "stale answer title",
          updatedAt: 20,
          firstMessageAt: null,
          anchorMessageId: "m",
          anchorAt: 0,
        });
        handle.store
          .getState()
          .applyChatRecords(
            delivery === "single" ? [bot, creator] : [bot, creator, foreign],
            handle.store.getState().peekChatIngestSeq(),
          );

        const after = handle.store.getState().chats.byId["creator-chat"];
        expect(handle.store.getState().chats.allIds.slice().sort()).toEqual([
          "bot-chat",
          "creator-chat",
        ]);
        expect(after).toMatchObject({
          userId: ENV,
          hostId: HOST,
          title: "held title",
          updatedAt: 19,
          ownedByViewer: true,
          parentId: "bot-chat",
          threadOf: "bot-chat",
          firstMessageAt: null,
          anchorMessageId: "m",
          anchorAt: 0,
        });
        expect(threadWritten(after)).toBe(true);
      } finally {
        handle.dispose();
      }
    },
  );

  it.each([
    ["snapshot", "legacy foreign first"],
    ["snapshot", "modern own first"],
    ["delta", "legacy foreign first"],
    ["delta", "modern own first"],
  ] as const)(
    "keeps modern creator ownership when same-revision rows are premerged by %s with %s",
    (plane, order) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const legacyForeign = envRecord({
          chatId: "creator-chat",
          ownerUserId: ENV,
          originHostId: "host-origin",
          origin: "foreign",
          revision: 9,
          title: "Legacy foreign row",
        });
        const modernOwn = currentListRecord({
          chatId: "creator-chat",
          ownerUserId: ENV,
          originHostId: "host-origin",
          origin: "own",
          revision: 9,
          title: "Modern creator row",
        });
        const orderedRows =
          order === "legacy foreign first"
            ? [legacyForeign, modernOwn]
            : [modernOwn, legacyForeign];

        if (plane === "snapshot") {
          handle.store.getState().applyChatRecords(orderedRows, null);
        } else if (order === "legacy foreign first") {
          handle.store.getState().applyChatRecordDeltas([
            {
              kind: "upsert",
              epicId: "epic-test",
              record: legacyForeign,
            },
          ]);
          handle.store.getState().applyChatRecordDeltas([
            {
              kind: "upsert",
              epicId: "epic-test",
              record: currentStreamRecord(modernOwn, {}),
            },
          ]);
        } else {
          handle.store.getState().applyChatRecordDeltas([
            {
              kind: "upsert",
              epicId: "epic-test",
              record: currentStreamRecord(modernOwn, {}),
            },
          ]);
          handle.store.getState().applyChatRecordDeltas([
            {
              kind: "upsert",
              epicId: "epic-test",
              record: legacyForeign,
            },
          ]);
        }

        expect(handle.store.getState().chats.allIds).toEqual(["creator-chat"]);
        expect(
          handle.store.getState().chats.byId["creator-chat"],
        ).toMatchObject({
          userId: ENV,
          ownedByViewer: true,
        });
      } finally {
        handle.dispose();
      }
    },
  );

  it.each([
    {
      name: "an older foreign observation on host A",
      intermediateHostId: "host-a",
      intermediateRevision: 8,
    },
    {
      name: "a same-revision foreign observation on host B",
      intermediateHostId: "host-b",
      intermediateRevision: 9,
    },
  ])(
    "keeps the host A creator stamp across $name and selects the final host A row",
    ({ intermediateHostId, intermediateRevision }) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const modernOwn = currentListRecord({
          chatId: "creator-chat",
          ownerUserId: ENV,
          originHostId: "host-a",
          origin: "own",
          revision: 9,
          title: "Modern creator row",
        });
        const intermediateForeign = envRecord({
          chatId: "creator-chat",
          ownerUserId: ENV,
          originHostId: intermediateHostId,
          origin: "foreign",
          revision: intermediateRevision,
          title: "Intermediate foreign row",
        });
        const finalForeign = envRecord({
          chatId: "creator-chat",
          ownerUserId: ENV,
          originHostId: "host-a",
          origin: "foreign",
          revision: 9,
          title: "Final host A row",
        });

        handle.store
          .getState()
          .applyChatRecords(
            [modernOwn, intermediateForeign, finalForeign],
            null,
          );

        expect(handle.store.getState().chats.allIds).toEqual(["creator-chat"]);
        expect(
          handle.store.getState().chats.byId["creator-chat"],
        ).toMatchObject({
          userId: ENV,
          hostId: "host-a",
          ownedByViewer: true,
          title: "Final host A row",
        });
      } finally {
        handle.dispose();
      }
    },
  );

  it("keeps external thread facts while an older-shaped same-origin row wins the batch title", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const external = {
        provider: "slack",
        conversationId: "conversation-1",
        title: "Release discussion",
        url: "https://app.slack.com/archives/C123/p456",
      } as const;
      const modern = currentListRecord({
        chatId: "external-thread",
        ownerUserId: ENV,
        originHostId: "host-a",
        origin: "own",
        revision: 9,
        title: "Modern title",
        parentChatId: "bot-chat",
        threadOf: "bot-chat",
        chatKind: "thread",
        external,
      });
      const olderShape = envRecord({
        chatId: "external-thread",
        ownerUserId: ENV,
        originHostId: "host-a",
        origin: "own",
        revision: 9,
        title: "Final older-shaped title",
        parentChatId: "bot-chat",
      });

      handle.store.getState().applyChatRecords([modern, olderShape], null);

      expect(
        handle.store.getState().chats.byId["external-thread"],
      ).toMatchObject({
        hostId: "host-a",
        title: "Final older-shaped title",
        threadOf: "bot-chat",
        external,
      });
    } finally {
      handle.dispose();
    }
  });

  describe("a null external from a creator-ownership or duplicate row", () => {
    const creatorExternal = {
      provider: "slack",
      conversationId: "conversation-1",
      title: "Release discussion",
      url: "https://app.slack.com/archives/C123/p456",
    } as const;
    const creatorThread = {
      chatId: "external-thread",
      ownerUserId: ENV,
      originHostId: "host-a",
      revision: 9,
      parentChatId: "bot-chat",
      threadOf: "bot-chat",
      chatKind: "thread",
    } as const;

    it("keeps a held external origin when the same-revision creator row says null", () => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        handle.store.getState().applyChatRecords(
          [
            currentListRecord({
              ...creatorThread,
              origin: "foreign",
              title: "Held foreign title",
              external: creatorExternal,
            }),
          ],
          null,
        );
        handle.store.getState().applyChatRecords(
          [
            currentListRecord({
              ...creatorThread,
              origin: "own",
              title: "Creator row title",
              external: null,
            }),
          ],
          null,
        );

        expect(
          handle.store.getState().chats.byId["external-thread"],
        ).toMatchObject({
          ownedByViewer: true,
          threadOf: "bot-chat",
          external: creatorExternal,
        });
      } finally {
        handle.dispose();
      }
    });

    it("fills a held null external from the same-revision creator row", () => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        handle.store.getState().applyChatRecords(
          [
            currentListRecord({
              ...creatorThread,
              origin: "foreign",
              external: null,
            }),
          ],
          null,
        );
        handle.store.getState().applyChatRecords(
          [
            currentListRecord({
              ...creatorThread,
              origin: "own",
              external: creatorExternal,
            }),
          ],
          null,
        );

        expect(
          handle.store.getState().chats.byId["external-thread"],
        ).toMatchObject({ ownedByViewer: true, external: creatorExternal });
      } finally {
        handle.dispose();
      }
    });

    it("keeps an earlier duplicate's external origin when the final same-snapshot row says null", () => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        handle.store.getState().applyChatRecords(
          [
            currentListRecord({
              ...creatorThread,
              origin: "own",
              title: "Earlier duplicate",
              external: creatorExternal,
            }),
            currentListRecord({
              ...creatorThread,
              origin: "own",
              title: "Final duplicate",
              external: null,
            }),
          ],
          null,
        );

        expect(
          handle.store.getState().chats.byId["external-thread"],
        ).toMatchObject({
          title: "Final duplicate",
          threadOf: "bot-chat",
          external: creatorExternal,
        });
      } finally {
        handle.dispose();
      }
    });
  });

  it("keeps the real pool creator row across same-revision 1.8 and 1.9 answers", () => {
    signedInAs("synthetic-editor");
    const list18 = parseCapturedPoolListRow(CAPTURED_POOL_LIST_1_8);
    const list19 = parseCapturedPoolListRow(CAPTURED_POOL_LIST_1_9);
    // The real pool producer supplied the listAt(8) and listAt(9) rows.
    // The adapter adds ownerEpoch 0 and parses each in a 1.13 snapshot.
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
        streamStore.getState().applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: "epic-test",
            record: envRecord({
              chatId: POOL_CHAT_ID,
              originHostId: "synthetic-host",
              origin: "own",
              revision: 1,
            }),
          },
        ]);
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
      store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: envRecord({
            chatId: list18.chatId,
            originHostId: list18.originHostId,
            origin: "own",
            revision: list18.revision,
          }),
        },
      ]);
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
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: envRecord({
            chatId: "shared-id",
            origin: "own",
            revision: 9,
            title: "Environment chat",
          }),
        },
      ]);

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
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: envRecord({
            chatId: "shared-id",
            origin: "own",
            revision: 9,
            title: "Environment chat",
          }),
        },
      ]);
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

      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: envRecord({
            chatId: "creator-chat",
            origin: "foreign",
            revision: 9,
            title: "Current noncreator summary",
          }),
        },
      ]);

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

describe("equal-ranked same-id worker records in the projected chat slice", () => {
  const personalWorker = workerRecord(
    "user-b",
    "host-personal",
    "Personal worker",
  );
  const environmentWorker = workerRecord(ENV, HOST, "Environment worker");

  it.each([
    {
      order: "environment then personal",
      first: environmentWorker,
      last: personalWorker,
    },
    {
      order: "personal then environment",
      first: personalWorker,
      last: environmentWorker,
    },
  ])(
    "keeps one worker row through viewer change when $order",
    ({ first, last }) => {
      signedInAs("user-b");
      const handle = newSession();
      try {
        const store = handle.store;
        store.getState().applyChatRecords(
          [
            first,
            currentListRecord({
              chatId: "parent",
              chatKind: "bot",
              title: "Parent",
            }),
            last,
          ],
          null,
        );
        expect(store.getState().chats.byId.worker.hostId).toBe("host-personal");

        useAuthStore.getState().setSignedOut();
        const chats = store.getState().chats;
        const agents = botGroup({
          botId: "parent",
          chats: taskChatRows(chats, {}),
          uncheckedChatIds: [],
        }).agents;
        expect.soft(chats.allIds).toEqual(["worker", "parent"]);
        expect
          .soft(agents)
          .toEqual([
            { id: "worker", title: last.title, hostId: last.originHostId },
          ]);
        expect(chats.byId.worker.userId).toBe(last.ownerUserId);

        store.getState().applyChatRecordDeltas([
          {
            kind: "remove",
            epicId: "epic-test",
            chatId: "worker",
            ownerUserId: last.ownerUserId,
            originHostId: last.originHostId,
            ownerEpoch: 0,
            reason: "deleted",
          },
        ]);
        expect(store.getState().chats.allIds).toEqual(["worker", "parent"]);
        expect(store.getState().chats.byId.worker).toMatchObject({
          title: first.title,
          hostId: first.originHostId,
        });
      } finally {
        handle.dispose();
      }
    },
  );

  it("reveals the last retained environment worker after removing the personal one", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const store = handle.store;
      const envAWorker = workerRecord("env_team_a", "host-a", "Environment A");
      const envBWorker = workerRecord("env_team_b", "host-b", "Environment B");
      store.getState().applyChatRecords(
        [
          envAWorker,
          personalWorker,
          currentListRecord({
            chatId: "parent",
            chatKind: "bot",
            title: "Parent",
          }),
          envBWorker,
        ],
        null,
      );
      expect(store.getState().chats.allIds).toEqual(["worker", "parent"]);
      expect(store.getState().chats.byId.worker).toMatchObject({
        hostId: "host-personal",
        userId: "user-b",
      });

      store.getState().applyChatRecordDeltas([
        {
          kind: "remove",
          epicId: "epic-test",
          chatId: "worker",
          ownerUserId: personalWorker.ownerUserId,
          originHostId: personalWorker.originHostId,
          ownerEpoch: 0,
          reason: "deleted",
        },
      ]);

      const { chats } = store.getState();
      expect.soft(chats.allIds).toEqual(["worker", "parent"]);
      expect(chats.byId.worker.userId).toBe(envBWorker.ownerUserId);
      expect(
        botGroup({
          botId: "parent",
          chats: taskChatRows(chats, {}),
          uncheckedChatIds: [],
        }).agents,
      ).toEqual([{ id: "worker", title: "Environment B", hostId: "host-b" }]);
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
    store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: record({ chatId: "a-chat", ownerUserId: "user-a" }),
      },
    ]);
    store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({ chatId: "env-chat" }),
      },
    ]);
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
      store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: bForeign,
        },
      ]);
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

describe("external record metadata across a viewer switch", () => {
  it("masks carried facts until a current list stamps them, rejects an A frame queued before A→null→A, then recovers after an upsert races the full list", async () => {
    signedInAs("user-a");
    const source = newSession();
    const handle = newQueuedSession();
    try {
      await handle.flush();
      const oldExternal = {
        provider: "slack",
        conversationId: "conversation-1",
        title: "Release discussion from A",
        url: "https://app.slack.com/archives/C123/p456",
      } as const;
      const sourceRow = currentListRecord({
        chatId: "environment-thread",
        ownerUserId: ENV,
        origin: "own",
        revision: 4,
        parentChatId: "bot-chat",
        threadOf: "bot-chat",
        chatKind: "thread",
        external: oldExternal,
      });
      source.store.getState().applyChatRecords([sourceRow], null);

      handle.store
        .getState()
        .carryProvisionalRecords(
          source.store.getState().chats,
          source.store.getState().recordStandIns,
        );
      await handle.flush();
      expect(
        Object.hasOwn(
          handle.store.getState().recordStandIns.provisionalChatSourceHosts,
          "environment-thread",
        ),
      ).toBe(true);
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toBeDefined();
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toBeUndefined();

      handle.store.getState().applyChatRecords([sourceRow], null);
      await handle.flush();
      expect(
        handle.store.getState().chats.byId["environment-thread"].external,
      ).toEqual(oldExternal);

      const queuedOldAnswer = currentListRecord({
        ...sourceRow,
        revision: 5,
        title: "Delayed answer from A",
        external: {
          ...oldExternal,
          title: "Stale A title",
          url: "https://app.slack.com/archives/C123/p789",
        },
      });
      handle.store.getState().applyChatRecords([queuedOldAnswer], null);
      useAuthStore.getState().setSignedOut();
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toBeUndefined();
      signedInAs("user-a");
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toBeUndefined();

      const racedUpsert = chatRecordSummaryStreamV19Schema.parse(
        currentStreamRecord(queuedOldAnswer, {
          title: "Current-generation upsert",
        }),
      );
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: { ...racedUpsert, ownerEpoch: 0 },
        },
      ]);
      const currentExternal = {
        ...oldExternal,
        title: "Release discussion restored for A",
        url: "https://app.slack.com/archives/C123/p999",
      } as const;
      handle.store.getState().applyChatRecords(
        [
          currentListRecord({
            ...queuedOldAnswer,
            title: "Current full list",
            external: currentExternal,
          }),
        ],
        null,
      );
      await handle.flush();

      expect(
        handle.store.getState().chats.byId["environment-thread"].external,
      ).toEqual(currentExternal);
      expect(
        Object.values(handle.store.getState().chatRecords.byId).some(
          (row) => row.external?.title === "Stale A title",
        ),
      ).toBe(false);
    } finally {
      source.dispose();
      handle.dispose();
    }
  });

  it("keeps B's early stream fact hidden until B's first compatible old-shape list", () => {
    signedInAs("user-a");
    const handle = newSession();
    try {
      const aExternal = {
        provider: "slack",
        conversationId: "conversation-a",
        title: "A external fact",
        url: "https://app.slack.com/archives/A/p1",
      } as const;
      const bExternal = {
        provider: "slack",
        conversationId: "conversation-b",
        title: "B external fact",
        url: "https://app.slack.com/archives/B/p2",
      } as const;
      const aRow = currentListRecord({
        chatId: "environment-thread",
        ownerUserId: ENV,
        originHostId: HOST,
        origin: "own",
        revision: 4,
        parentChatId: "bot-chat",
        threadOf: "bot-chat",
        chatKind: "thread",
        visibility: "task",
        external: aExternal,
      });
      handle.store.getState().applyChatRecords([aRow], null);
      expect(
        handle.store.getState().chats.byId["environment-thread"].external,
      ).toEqual(aExternal);

      signedInAs("user-b");
      const bUpsert = currentStreamRecord(
        currentListRecord({
          ...aRow,
          revision: 5,
          external: bExternal,
        }),
        { title: "B stream update" },
      );
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: bUpsert,
        },
      ]);
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toBeUndefined();

      const oldShapeB = currentListRecord({
        ...aRow,
        revision: 4,
        external: undefined,
      });
      const afterUpsertFence = handle.store.getState().peekChatIngestSeq();
      handle.store.getState().applyChatRecords([oldShapeB], afterUpsertFence);
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toBeUndefined();

      // r4 is older than the held B r5 row, so a sequence-fresh legacy list
      // still cannot confirm its metadata. An equal-r5 compatible list can.
      const compatibleB5 = currentListRecord({
        ...aRow,
        revision: 5,
        title: "B legacy confirmation",
        external: undefined,
      });
      const afterCompatibleDispatch = handle.store
        .getState()
        .peekChatIngestSeq();
      handle.store
        .getState()
        .applyChatRecords([compatibleB5], afterCompatibleDispatch);
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toEqual(bExternal);

      const incompatibleOldShape = currentListRecord({
        ...oldShapeB,
        revision: 6,
        parentChatId: "different-parent",
        threadOf: "different-parent",
        external: undefined,
      });
      handle.store
        .getState()
        .applyChatRecords([oldShapeB, incompatibleOldShape], null);
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  it("keeps a current B upsert when its first held list returns an older incompatible identity", () => {
    signedInAs("user-a");
    const handle = newSession();
    try {
      const aExternal = {
        provider: "slack",
        conversationId: "conversation-a",
        title: "A external fact",
        url: "https://app.slack.com/archives/A/p1",
      } as const;
      const bExternal = {
        provider: "slack",
        conversationId: "conversation-b",
        title: "B external fact",
        url: "https://app.slack.com/archives/B/p2",
      } as const;
      const h1 = currentListRecord({
        chatId: "environment-thread",
        ownerUserId: ENV,
        originHostId: HOST,
        origin: "own",
        revision: 5,
        parentChatId: "bot-chat",
        threadOf: "bot-chat",
        chatKind: "thread",
        visibility: "task",
        title: "Current H1",
        external: bExternal,
      });
      handle.store
        .getState()
        .applyChatRecords(
          [currentListRecord({ ...h1, revision: 4, external: aExternal })],
          null,
        );
      signedInAs("user-b");
      const listDispatchFence = handle.store.getState().peekChatIngestSeq();
      const h1Delta = currentStreamRecord(h1, { title: "Current H1 upsert" });
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: h1Delta,
        },
      ]);
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toBeUndefined();

      const staleH2 = currentListRecord({
        ...h1,
        revision: 4,
        parentChatId: "stale-parent",
        threadOf: "stale-parent",
        title: "Stale H2 list row",
        external: undefined,
      });
      handle.store.getState().applyChatRecords([staleH2], listDispatchFence);
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toMatchObject({
        title: "Current H1 upsert",
        parentId: "bot-chat",
        external: undefined,
      });

      const freshListFence = handle.store.getState().peekChatIngestSeq();
      handle.store.getState().applyChatRecords(
        [
          currentListRecord({
            ...h1,
            title: "Current H1 listed",
            external: undefined,
          }),
        ],
        freshListFence,
      );
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toMatchObject({
        title: "Current H1 upsert",
        parentId: "bot-chat",
        external: bExternal,
      });

      const h2External = {
        ...bExternal,
        conversationId: "conversation-b2",
        title: "Current B H2 fact",
        url: "https://app.slack.com/archives/B/p3",
      } as const;
      const h2 = currentStreamRecord(
        currentListRecord({
          ...h1,
          revision: 6,
          parentChatId: "next-parent",
          threadOf: "next-parent",
          title: "Current H2",
          external: h2External,
        }),
        { title: "Current H2 upsert" },
      );
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: h2,
        },
      ]);
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toMatchObject({
        title: "Current H2 upsert",
        parentId: "next-parent",
        external: h2External,
      });
    } finally {
      handle.dispose();
    }
  });

  it("keeps compatible H1 metadata when a sequence-fresh list repeats a confirmed different-host H2 tombstone", () => {
    signedInAs("user-a");
    const handle = newSession();
    try {
      const aExternal = {
        provider: "slack",
        conversationId: "conversation-a",
        title: "A external fact",
        url: "https://app.slack.com/archives/A/p1",
      } as const;
      const bH1External = {
        provider: "slack",
        conversationId: "conversation-b1",
        title: "B H1 external fact",
        url: "https://app.slack.com/archives/B/p1",
      } as const;
      const aH1 = currentListRecord({
        chatId: "environment-thread",
        ownerUserId: ENV,
        originHostId: HOST,
        origin: "own",
        revision: 4,
        parentChatId: "parent-h1",
        threadOf: "parent-h1",
        chatKind: "thread",
        visibility: "task",
        title: "A H1",
        external: aExternal,
      });
      handle.store.getState().applyChatRecords([aH1], null);
      signedInAs("user-b");
      const bH1 = currentStreamRecord(
        currentListRecord({
          ...aH1,
          revision: 5,
          title: "B H1",
          external: bH1External,
        }),
        { title: "B H1 current" },
      );
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: bH1,
        },
      ]);

      const h2Host = "host-other";
      const h2Tombstone = currentListRecord({
        ...aH1,
        originHostId: h2Host,
        revision: 6,
        parentChatId: "parent-h2",
        threadOf: "parent-h2",
        title: "H2 from deleted host",
        external: undefined,
      });
      handle.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: ENV,
        originHostId: h2Host,
        chatId: "environment-thread",
      });

      // This list was issued after B's H1 delta. H2's confirmed removal is
      // scoped to its different origin host and cannot mask compatible H1.
      const freshFence = handle.store.getState().peekChatIngestSeq();
      const h1Legacy = currentListRecord({
        ...aH1,
        revision: 5,
        title: "B H1 legacy row",
        external: undefined,
      });
      handle.store
        .getState()
        .applyChatRecords([h1Legacy, h2Tombstone], freshFence);
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toMatchObject({
        title: "B H1 current",
        hostId: HOST,
        parentId: "parent-h1",
        external: bH1External,
      });
    } finally {
      handle.dispose();
    }
  });

  it("keeps a synthetic B H1 external fact masked when the first B list contains only a confirmed H2 tombstone", () => {
    signedInAs("user-a");
    const handle = newSession();
    try {
      const aExternal = {
        provider: "slack",
        conversationId: "conversation-a",
        title: "A external fact",
        url: "https://app.slack.com/archives/A/p1",
      } as const;
      const bExternal = {
        provider: "slack",
        conversationId: "conversation-b",
        title: "B H1 external fact",
        url: "https://app.slack.com/archives/B/p1",
      } as const;
      const aH1 = currentListRecord({
        chatId: "environment-thread",
        ownerUserId: ENV,
        originHostId: HOST,
        origin: "own",
        revision: 4,
        parentChatId: "parent-h1",
        threadOf: "parent-h1",
        chatKind: "thread",
        visibility: "task",
        title: "A H1",
        external: aExternal,
      });
      handle.store.getState().applyChatRecords([aH1], null);
      expect(
        handle.store.getState().chats.byId["environment-thread"]?.external,
      ).toEqual(aExternal);

      signedInAs("user-b");
      const firstBListSeq = handle.store.getState().peekChatIngestSeq();
      const bH1 = currentStreamRecord(
        currentListRecord({
          ...aH1,
          revision: 5,
          title: "B H1 stream",
          external: bExternal,
        }),
        { title: "B H1 stream" },
      );
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-test",
          record: bH1,
        },
      ]);
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toBeUndefined();

      const h2Host = "host-other";
      const h2Tombstone = currentListRecord({
        ...aH1,
        originHostId: h2Host,
        revision: 6,
        parentChatId: "parent-h2",
        threadOf: "parent-h2",
        title: "H2 from deleted host",
        external: undefined,
      });
      handle.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: ENV,
        originHostId: h2Host,
        chatId: "environment-thread",
      });

      handle.store.getState().applyChatRecords([h2Tombstone], firstBListSeq);
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toMatchObject({
        title: "B H1 stream",
        hostId: HOST,
        parentId: "parent-h1",
        external: undefined,
      });

      const compatibleH1 = currentListRecord({
        ...aH1,
        revision: 5,
        title: "B H1 legacy confirmation",
        external: undefined,
      });
      const confirmationSeq = handle.store.getState().peekChatIngestSeq();
      handle.store.getState().applyChatRecords([compatibleH1], confirmationSeq);
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toMatchObject({
        title: "B H1 stream",
        hostId: HOST,
        parentId: "parent-h1",
        external: bExternal,
      });
    } finally {
      handle.dispose();
    }
  });

  it("does not project a list containing only a confirmed different-host H2 tombstone", () => {
    signedInAs("user-b");
    const handle = newSession();
    try {
      const h2Host = "host-other";
      const h2Tombstone = currentListRecord({
        chatId: "environment-thread",
        ownerUserId: ENV,
        originHostId: h2Host,
        origin: "own",
        revision: 6,
        parentChatId: "parent-h2",
        threadOf: "parent-h2",
        chatKind: "thread",
        visibility: "task",
        title: "H2 from deleted host",
        external: {
          provider: "slack",
          conversationId: "conversation-b2",
          title: "Tombstoned H2 external fact",
          url: "https://app.slack.com/archives/B/p2",
        },
      });
      handle.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: ENV,
        originHostId: h2Host,
        chatId: "environment-thread",
      });
      handle.store.getState().applyChatRecords([h2Tombstone], null);
      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  it("creates a B store inside the A→B auth notification with B's initial viewer generation", () => {
    signedInAs("user-a");
    const previous = newSession();
    const created: { value: OpenedStoreForTest | null } = { value: null };
    const unsubscribe = useAuthStore.subscribe((state, previousState) => {
      if (
        previousState.profile?.userId === "user-a" &&
        state.profile?.userId === "user-b"
      ) {
        created.value = newSession();
      }
    });
    try {
      const oldExternal = {
        provider: "slack",
        conversationId: "conversation-1",
        title: "A's title",
        url: "https://app.slack.com/archives/C123/p456",
      } as const;
      previous.store.getState().applyChatRecords(
        [
          currentListRecord({
            chatId: "environment-thread",
            ownerUserId: ENV,
            origin: "own",
            revision: 4,
            threadOf: "bot-chat",
            chatKind: "thread",
            external: oldExternal,
          }),
        ],
        null,
      );

      signedInAs("user-b");
      unsubscribe();
      const next = created.value;
      if (next === null)
        throw new Error("B store was not created in the transition");
      expect(
        next.store.getState().chats.byId["environment-thread"],
      ).toBeUndefined();

      const bExternal = { ...oldExternal, title: "B's title" } as const;
      next.store.getState().applyChatRecords(
        [
          currentListRecord({
            chatId: "environment-thread",
            ownerUserId: ENV,
            origin: "own",
            revision: 4,
            threadOf: "bot-chat",
            chatKind: "thread",
            external: bExternal,
          }),
        ],
        null,
      );
      expect(
        next.store.getState().chats.byId["environment-thread"].external,
      ).toEqual(bExternal);
    } finally {
      unsubscribe();
      previous.dispose();
      created.value?.dispose();
    }
  });

  it("does not expose the previous viewer's external fact through an older-shaped snapshot", () => {
    signedInAs("user-a");
    const handle = newSession();
    try {
      const external = {
        provider: "slack",
        conversationId: "conversation-1",
        title: "Release discussion",
        url: "https://app.slack.com/archives/C123/p456",
      } as const;
      handle.store.getState().applyChatRecords(
        [
          currentListRecord({
            chatId: "environment-thread",
            ownerUserId: ENV,
            origin: "own",
            revision: 4,
            threadOf: "bot-chat",
            chatKind: "thread",
            external,
          }),
        ],
        null,
      );
      expect(
        handle.store.getState().chats.byId["environment-thread"].external,
      ).toEqual(external);

      signedInAs("user-b");
      handle.store.getState().applyChatRecords(
        [
          envRecord({
            chatId: "environment-thread",
            origin: "own",
            revision: 4,
          }),
        ],
        null,
      );

      expect(
        handle.store.getState().chats.byId["environment-thread"],
      ).toMatchObject({
        userId: ENV,
        ownedByViewer: true,
      });
      expect(
        handle.store.getState().chats.byId["environment-thread"].external,
      ).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });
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
    handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: record({
          chatId: "elsewhere",
          ownerUserId: "user-a",
          originHostId: "host-2",
          origin: "foreign",
          visibility: "task",
        }),
      },
    ]);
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

  const receipt = {
    chatId: "just-created",
    hostId: HOST,
    parentChatId: null,
    title: "",
    ownerUserId: "user-b",
    confirmedHere: true,
  };
  function pushCreated(
    handle: OpenedStoreForTest,
    overrides: Partial<ListedRow>,
  ) {
    handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({ chatId: receipt.chatId, ...overrides }),
      },
    ]);
  }

  it("keeps the creation home after cloud publication retires the stand-in", () => {
    signedInAs("user-b");
    const handle = newSession();
    const { store } = handle;
    store.getState().beginPendingChatCreation(receipt);
    store.getState().expirePendingChatCreationForCloudRow({
      chatId: receipt.chatId,
      ownerHostId: HOST,
    });
    expect(store.getState().chats.allIds).toEqual([]);
    pushCreated(handle, {});
    expect(store.getState().chats.byId[receipt.chatId].docResident).toBe(false);
    expect(store.getState().recordStandIns.pendingChatIds).toEqual([]);
    handle.dispose();
  });

  it("uses the creation until a list states the document home, even on a lower revision", () => {
    signedInAs("user-b");
    const handle = newSession();
    const { store } = handle;
    store.getState().applyChatRecords([], null);
    store.getState().beginPendingChatCreation(receipt);
    pushCreated(handle, { revision: 2 });
    const home = () => store.getState().chats.byId[receipt.chatId].docResident;
    expect(home()).toBe(false);
    expect(store.getState().recordStandIns.pendingChatIds).toEqual([]);
    store
      .getState()
      .applyChatRecords(
        [envRecord({ chatId: receipt.chatId, docResident: true, revision: 0 })],
        LATER_THAN_ANY_DELTA,
      );
    expect(home()).toBe(true);
    pushCreated(handle, { revision: 3 });
    expect(home()).toBe(true);
    handle.dispose();
  });

  it.each([
    { originHostId: "another-host" },
    { ownerEpoch: 1 },
    { pendingMove: true },
    { origin: "foreign" as const, ownerUserId: "user-b" },
  ])("does not supply a home for %o", (overrides) => {
    signedInAs("user-b");
    const handle = newSession();
    handle.store.getState().beginPendingChatCreation(receipt);
    pushCreated(handle, overrides);
    expect(
      handle.store.getState().chats.byId[receipt.chatId].docResident,
    ).toBeNull();
    handle.dispose();
  });

  it("cannot bring back a deleted chat with a delayed receipt", () => {
    signedInAs("user-b");
    const handle = newSession();
    const { store } = handle;
    pushCreated(handle, {});
    store.getState().applyChatRecordDeltas([
      {
        kind: "remove",
        epicId: "epic-test",
        chatId: receipt.chatId,
        ownerUserId: ENV,
        originHostId: HOST,
        ownerEpoch: 0,
        reason: "deleted",
      },
    ]);
    store.getState().beginPendingChatCreation(receipt);
    pushCreated(handle, { revision: 2 });
    expect(store.getState().chats.allIds).toEqual([]);
    handle.dispose();
  });

  it("does not promote a stand-in without a live successful creation", () => {
    signedInAs("user-b");
    const handle = newSession();
    beginStandIn(handle);
    pushCreated(handle, {});
    expect(
      handle.store.getState().chats.byId[receipt.chatId].docResident,
    ).toBeNull();
    handle.dispose();
  });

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

    handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: envRecord({ chatId: "just-created", title: "Pushed" }),
      },
    ]);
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

    handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: record({
          chatId: "just-created",
          ownerUserId: ENV,
          origin: "foreign",
          visibility: "task",
          revision: 5,
        }),
      },
    ]);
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
