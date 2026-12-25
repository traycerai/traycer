/**
 * What ends an `absentIds` entry, and what records an own confirmed delete,
 * on a real store over the in-process runtime worker.
 */
import { afterEach, describe, expect, it } from "vitest";
import type {
  ChatRecordWatermark,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import { useAuthStore } from "@/stores/auth/auth-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-absent-ids";

/** What a stream row always states and a list row may leave out. */
type StatedOnStream = {
  readonly ownerEpoch: ChatRecordWatermark;
  readonly publicId: null;
};

function record(chatId: string): CompatibleChatRecordSummary & StatedOnStream {
  return {
    chatId,
    ownerUserId: "user-a",
    originHostId: "host-1",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    ownerEpoch: 0,
    publicId: null,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
  };
}

const opened: OpenedStoreForTest[] = [];

function openSession(): OpenedStoreForTest {
  const options = {
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  };
  const handle = openStoreForTest(options);
  opened.push(handle);
  return handle;
}

function openAbsentSession(absent: ReadonlyArray<string>): OpenedStoreForTest {
  const handle = openSession();
  handle.store.setState({
    chatListCoverage: "unarchived",
    absentIds: new Set(absent),
  });
  return handle;
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

afterEach(() => {
  for (const handle of opened.splice(0)) handle.dispose();
  useAuthStore.getState().setSignedOut();
});

describe("a chat id the session holds as absent", () => {
  it("is dropped, and only it, by a row from a list read", () => {
    const { store } = openAbsentSession(["a", "b"]);

    store.getState().applyChatRecords([record("a")], null);

    expect(store.getState().chats.byId.a).toBeDefined();
    expect([...store.getState().absentIds]).toEqual(["b"]);
  });

  it("is dropped by an upsert from the record stream", () => {
    const { store } = openAbsentSession(["a", "b"]);

    store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: EPIC_ID,
        record: record("a"),
      },
    ]);

    expect(store.getState().chats.byId.a).toBeDefined();
    expect([...store.getState().absentIds]).toEqual(["b"]);
  });

  it("is dropped by this app's own confirmed upsert", () => {
    const { store } = openAbsentSession(["a", "b"]);

    store.getState().applyConfirmedChatMutation({
      kind: "upsert",
      record: record("a"),
    });

    expect(store.getState().chats.byId.a).toBeDefined();
    expect([...store.getState().absentIds]).toEqual(["b"]);
  });

  it("is kept by a row for another id", () => {
    const { store } = openAbsentSession(["a"]);

    store.getState().applyChatRecords([record("other")], null);

    expect(store.getState().chats.byId.other).toBeDefined();
    expect([...store.getState().absentIds]).toEqual(["a"]);
  });

  it("are all dropped when the signed-in viewer changes", () => {
    signIn("user-a");
    const { store } = openAbsentSession(["a", "b"]);

    signIn("user-b");

    expect(store.getState().absentIds.size).toBe(0);
  });

  it("are kept when the same viewer signs in again", () => {
    signIn("user-a");
    const { store } = openAbsentSession(["a", "b"]);

    signIn("user-a");

    expect([...store.getState().absentIds]).toEqual(["a", "b"]);
  });
});

describe("a delete this app made and its host confirmed", () => {
  it("is recorded by record identity, once", () => {
    const { store } = openAbsentSession([]);
    const mutation = {
      kind: "remove",
      ownerUserId: "user-a",
      originHostId: "host-1",
      chatId: "a",
    } as const;

    store.getState().applyConfirmedChatMutation(mutation);
    store.getState().applyConfirmedChatMutation(mutation);
    store.getState().applyConfirmedChatMutation({ ...mutation, chatId: "b" });

    expect(store.getState().confirmedChatDeletions).toEqual([
      { ownerUserId: "user-a", originHostId: "host-1", chatId: "a" },
      { ownerUserId: "user-a", originHostId: "host-1", chatId: "b" },
    ]);
  });

  it("is not recorded for an upsert", () => {
    const { store } = openAbsentSession([]);

    store.getState().applyConfirmedChatMutation({
      kind: "upsert",
      record: record("a"),
    });

    expect(store.getState().confirmedChatDeletions).toEqual([]);
  });
});

describe("ids a read by id answered as absent", () => {
  it("are recorded under the generation they were read under, except an id the session holds", () => {
    const { store } = openSession();
    store.setState({ chatListCoverage: "unarchived" });
    store.getState().applyChatRecords([record("held")], null);
    const generation = store.getState().absentIdsGeneration;

    store.getState().recordAbsentChatIds(["held", "gone"], generation);

    expect([...store.getState().absentIds]).toEqual(["gone"]);
  });

  it("are dropped when forgetting the absent ids moved the generation past the read", () => {
    const { store } = openSession();
    store.setState({ chatListCoverage: "unarchived" });
    const generation = store.getState().absentIdsGeneration;
    store.getState().forgetAbsentChatIds();

    store.getState().recordAbsentChatIds(["gone"], generation);

    expect(store.getState().absentIdsGeneration).toBe(generation + 1);
    expect(store.getState().absentIds.size).toBe(0);
  });
});

describe("the sequence of the last snapshot the chat list answered", () => {
  it("moves with a snapshot, not with an answer that restates nothing, and resets for a new viewer", () => {
    signIn("user-a");
    const { store } = openSession();
    store.setState({ chatListCoverage: "unarchived" });

    store.getState().recordChatPublicationRedirectRevision(null, false, 3, []);
    expect(store.getState().chatRecordSnapshotSequence).toBe(3);

    store
      .getState()
      .recordChatPublicationRedirectRevision(null, false, 4, null);
    expect(store.getState().chatRecordListAnswerSequence.getState()).toBe(4);
    expect(store.getState().chatRecordSnapshotSequence).toBe(3);

    signIn("user-b");
    expect(store.getState().chatRecordSnapshotSequence).toBe(0);
  });
});
