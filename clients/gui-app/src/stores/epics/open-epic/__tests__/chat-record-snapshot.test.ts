import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatRecordSnapshotWrite } from "../store";
import {
  listedChatRecord,
  silentLaneFactories,
} from "../test-support/lane-session-fixture";
import {
  openStoreForTest,
  openStoreForTestWithQueuedBridge,
  type OpenedStoreForTest,
} from "../test-support/open-store-for-test";

const VIEWER = "viewer-a";

type Row = ChatRecordSnapshotWrite["rows"][number];

function row(
  chatId: string,
  overrides: {
    readonly docResident?: boolean;
    readonly ownerUserId?: string;
    readonly originHostId?: string;
    readonly title?: string;
    readonly evicted?: boolean;
    readonly publicId?: string | null;
    readonly head?: Row["head"];
    readonly initialPermissionMode?: Row["initialPermissionMode"];
  },
): Row {
  const listed = listedChatRecord({
    chatId,
    title: overrides.title ?? `Title ${chatId}`,
    parentChatId: null,
    ownerUserId: overrides.ownerUserId ?? VIEWER,
    originHostId: overrides.originHostId ?? "host-1",
    docResident: overrides.docResident ?? false,
  });
  return {
    ...listed,
    evicted: overrides.evicted ?? false,
    publicId: overrides.publicId ?? null,
    head: overrides.head ?? null,
    ...(overrides.initialPermissionMode === undefined
      ? {}
      : { initialPermissionMode: overrides.initialPermissionMode }),
  };
}

function snapshotOf(
  rows: readonly Row[],
  overrides: Partial<ChatRecordSnapshotWrite>,
): ChatRecordSnapshotWrite {
  return {
    revision: "revision-1",
    supported: true,
    answerSequence: 1,
    rows,
    issuedAtSeq: null,
    refsIssuedAtSeq: null,
    publicIdStated: true,
    askedForViewer: VIEWER,
    kept: [],
    ended: [],
    ...overrides,
  };
}

/** What a snapshot answer wrote, as the four store actions apply it one after another. */
function applySeparately(
  opened: OpenedStoreForTest,
  snapshot: ChatRecordSnapshotWrite,
): void {
  const state = opened.store.getState();
  state.recordChatPublicationRedirectRevision(
    snapshot.revision,
    snapshot.supported,
    snapshot.answerSequence,
    snapshot.rows.map((chat) => chat.chatId),
  );
  state.applyChatRecords(snapshot.rows, snapshot.issuedAtSeq);
  state.applyChatRecordEvictions(snapshot.rows);
  state.applyChatRecordRefs(
    snapshot.rows,
    snapshot.refsIssuedAtSeq,
    snapshot.publicIdStated,
    snapshot.askedForViewer,
  );
}

function held(opened: OpenedStoreForTest) {
  const state = opened.store.getState();
  return {
    revision: state.chatPublicationRedirectRevision,
    supported: state.chatPublicationRedirectRevisionSupported,
    answerSequence: state.chatRecordListAnswerSequence.getState(),
    coverage: state.chatPublicationTargetCoverage,
    heads: state.chatRecordHeads,
    starters: state.chatRecordStarters,
    modes: state.chatRecordInitialPermissionModes,
    evicted: [...state.evictedChatIds].sort(),
    refs: state.chatRecordRefs,
    chats: state.chats,
  };
}

describe("applyChatRecordSnapshot", () => {
  const opened: OpenedStoreForTest[] = [];

  function openStore(): OpenedStoreForTest {
    const store = openStoreForTest({
      epicId: "epic-snapshot",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    opened.push(store);
    return store;
  }

  /** Applies each snapshot to one store as a whole and to another through the four actions, and returns both. */
  async function applyBoth(snapshots: readonly ChatRecordSnapshotWrite[]) {
    const together = openStore();
    const apart = openStore();
    for (const snapshot of snapshots) {
      together.store.getState().applyChatRecordSnapshot(snapshot);
      applySeparately(apart, snapshot);
    }
    await together.flush();
    await apart.flush();
    return { together, apart };
  }

  beforeEach(() => {
    useAuthStore.setState({
      contextMetadata: { userId: VIEWER, username: VIEWER },
    });
  });

  afterEach(() => {
    for (const store of opened.splice(0)) store.dispose();
    useAuthStore.getState().setSignedOut();
  });

  it("ends in the state the four actions leave for rows that move starters, evictions and refs", async () => {
    const snapshot = snapshotOf(
      [
        row("chat-a", {
          docResident: true,
          ownerUserId: "owner-1",
          initialPermissionMode: "full_access",
        }),
        row("chat-b", { evicted: true, publicId: "pub-b" }),
        row("chat-c", {
          publicId: "pub-c",
          originHostId: "host-2",
          head: {
            headSha256: "a".repeat(64),
            throughRecordSeq: 3,
            publishedAt: 100,
          },
        }),
      ],
      { revision: "revision-7", answerSequence: 4 },
    );

    const { together, apart } = await applyBoth([snapshot]);

    expect(held(together)).toEqual(held(apart));
    const state = held(together);
    expect(state.revision).toBe("revision-7");
    expect(state.answerSequence).toBe(4);
    expect(Object.values(state.starters)).toContain("owner-1");
    expect(Object.values(state.modes)).toEqual(["full_access"]);
    expect(Object.keys(state.heads)).toHaveLength(1);
    expect(state.evicted).toEqual(["chat-b"]);
    expect(Object.keys(state.refs.byKey)).toHaveLength(3);
    expect(state.coverage).toEqual(
      expect.arrayContaining(["chat-a", "chat-b", "chat-c"]),
    );
  });

  it("restates evictions, starters and refs when a later snapshot drops and changes rows", async () => {
    const first = snapshotOf(
      [
        row("chat-a", { docResident: true, ownerUserId: "owner-1" }),
        row("chat-b", { evicted: true, publicId: "pub-b" }),
        row("chat-c", { publicId: "pub-c" }),
      ],
      { revision: "revision-1", answerSequence: 1 },
    );
    const second = snapshotOf(
      [
        row("chat-a", { docResident: true, ownerUserId: "owner-2" }),
        row("chat-b", { evicted: false, publicId: "pub-b2" }),
        row("chat-d", { evicted: true }),
      ],
      { revision: "revision-2", supported: false, answerSequence: 2 },
    );

    const { together, apart } = await applyBoth([first, second]);

    expect(held(together)).toEqual(held(apart));
    expect(held(together).evicted).toEqual(["chat-d"]);
  });

  it("leaves the references alone when the list was asked for another viewer, as the refs action does", async () => {
    const snapshot = snapshotOf(
      [
        row("chat-a", { docResident: true, ownerUserId: "owner-1" }),
        row("chat-b", { evicted: true, publicId: "pub-b" }),
      ],
      { askedForViewer: "someone-else" },
    );

    const { together, apart } = await applyBoth([snapshot]);

    expect(held(together)).toEqual(held(apart));
    expect(Object.keys(held(together).refs.byKey)).toEqual([]);
    expect(held(together).evicted).toEqual(["chat-b"]);
  });

  it("notifies a store subscriber twice for a full snapshot and once when evictions and refs are unchanged", async () => {
    // A real worker answers on a later turn; the sync test pipe delivers the
    // worker's projection inside `runtime.command`.
    const store = openStoreForTestWithQueuedBridge({
      epicId: "epic-snapshot",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    opened.push(store);
    await store.flush();
    let notifications = 0;
    const unsubscribe = store.store.subscribe(() => {
      notifications += 1;
    });

    const rows = [
      row("chat-a", {
        docResident: true,
        ownerUserId: "owner-1",
        initialPermissionMode: "full_access",
      }),
      row("chat-b", {
        evicted: true,
        publicId: "pub-b",
        head: {
          headSha256: "b".repeat(64),
          throughRecordSeq: 2,
          publishedAt: 200,
        },
      }),
    ];

    store.store
      .getState()
      .applyChatRecordSnapshot(
        snapshotOf(rows, { revision: "revision-3", answerSequence: 5 }),
      );
    expect(notifications).toBe(2);

    notifications = 0;
    store.store
      .getState()
      .applyChatRecordSnapshot(
        snapshotOf(rows, { revision: "revision-4", answerSequence: 6 }),
      );
    unsubscribe();
    await store.flush();

    expect(notifications).toBe(1);
  });
});
