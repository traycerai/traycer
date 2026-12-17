/**
 * What ends an `absentIds` entry, and what records an own confirmed delete,
 * on a real store over the in-process runtime worker.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  openStoreForTest,
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-absent-ids";

function record(chatId: string): ChatRecordSummaryV17 {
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
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
  };
}

const opened: OpenedStoreForTest[] = [];

function openSession(hostId: string | null): OpenedStoreForTest {
  const options = {
    epicId: EPIC_ID,
    userId: null,
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: null,
    },
    writeCommand: null,
  };
  const handle =
    hostId === null
      ? openStoreForTest(options)
      : openStoreForTestAtHost(options, hostId);
  opened.push(handle);
  return handle;
}

function openAbsentSession(
  absent: ReadonlyArray<string>,
  hostId: string | null,
): OpenedStoreForTest {
  const handle = openSession(hostId);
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
    const { store } = openAbsentSession(["a", "b"], null);

    store.getState().applyChatRecords([record("a")], null);

    expect(store.getState().chats.byId.a).toBeDefined();
    expect([...store.getState().absentIds]).toEqual(["b"]);
  });

  it("is dropped by an upsert from the record stream", () => {
    const { store } = openAbsentSession(["a", "b"], null);

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: record("a"),
    });

    expect(store.getState().chats.byId.a).toBeDefined();
    expect([...store.getState().absentIds]).toEqual(["b"]);
  });

  it("is dropped by this app's own confirmed upsert", () => {
    const { store } = openAbsentSession(["a", "b"], null);

    store.getState().applyConfirmedChatMutation({
      kind: "upsert",
      record: record("a"),
    });

    expect(store.getState().chats.byId.a).toBeDefined();
    expect([...store.getState().absentIds]).toEqual(["b"]);
  });

  it("is kept by a row for another id", () => {
    const { store } = openAbsentSession(["a"], null);

    store.getState().applyChatRecords([record("other")], null);

    expect(store.getState().chats.byId.other).toBeDefined();
    expect([...store.getState().absentIds]).toEqual(["a"]);
  });

  it("are all dropped when the signed-in viewer changes", () => {
    signIn("user-a");
    const { store } = openAbsentSession(["a", "b"], null);

    signIn("user-b");

    expect(store.getState().absentIds.size).toBe(0);
  });

  it("are kept when the same viewer signs in again", () => {
    signIn("user-a");
    const { store } = openAbsentSession(["a", "b"], null);

    signIn("user-a");

    expect([...store.getState().absentIds]).toEqual(["a", "b"]);
  });

  it("starts empty on a new session for another host", () => {
    const first = openAbsentSession(["a"], "host-first");

    const second = openSession("host-second");

    expect(second.store.getState().absentIds.size).toBe(0);
    expect([...first.store.getState().absentIds]).toEqual(["a"]);
  });
});

describe("a delete this app made and its host confirmed", () => {
  it("is recorded by record identity, once", () => {
    const { store } = openAbsentSession([], null);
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
    const { store } = openAbsentSession([], null);

    store.getState().applyConfirmedChatMutation({
      kind: "upsert",
      record: record("a"),
    });

    expect(store.getState().confirmedChatDeletions).toEqual([]);
  });
});
