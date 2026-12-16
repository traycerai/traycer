/**
 * A chat row's `parentKind` is a fact about its parent, restated by the serving
 * computer with no write to the chat (`chatParentKindSchema`), so a row at an
 * equal revision can carry a newer kind. These tests drive a real open-epic
 * session through `applyChatRecords` and `applyChatRecordDelta` and read the
 * projection the app renders from.
 */
import { afterEach, describe, expect, it } from "vitest";
import type {
  ChatParentKind,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const CHAT_ID = "chat-1";

const fakeStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const handles: OpenedStoreForTest[] = [];

function openSession(): OpenedStoreForTest {
  const handle = openStoreForTest({
    epicId: "epic-parent-kind",
    userId: null,
    factories: {
      streamClientFactory: fakeStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  handles.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of handles) handle.dispose();
  handles.length = 0;
});

function row(
  parentKind: ChatParentKind,
  overrides: Partial<CompatibleChatRecordSummary>,
): CompatibleChatRecordSummary {
  return {
    chatId: CHAT_ID,
    ownerUserId: "user-a",
    originHostId: "host-1",
    title: "A chat",
    isTitleEditedByUser: false,
    parentChatId: "parent",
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
    parentKind,
    ...overrides,
  };
}

function parentKindOf(session: OpenedStoreForTest): ChatParentKind | undefined {
  return session.store.getState().chats.byId[CHAT_ID].parentKind;
}

function applyDelta(
  session: OpenedStoreForTest,
  record: CompatibleChatRecordSummary,
): void {
  session.store.getState().applyChatRecordDelta({
    kind: "upsert",
    epicId: "epic-parent-kind",
    record,
  });
}

describe("a row restating its parent's kind at an equal revision", () => {
  it("replaces only the parent kind, from a list answer", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("artifact", {})], null);

    session.store
      .getState()
      .applyChatRecords(
        [row("deleted-artifact", { title: "Retitled with no new revision" })],
        null,
      );

    const held = session.store.getState().chats.byId[CHAT_ID];
    expect(held.parentKind).toBe("deleted-artifact");
    expect(held.title).toBe("A chat");
  });

  it("takes the new kind from a stream frame as well", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("artifact", {})], null);

    applyDelta(session, row("deleted-artifact", {}));

    expect(parentKindOf(session)).toBe("deleted-artifact");
  });

  it("never lets an unconfirmed row replace a stated kind", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("chat", {})], null);

    session.store.getState().applyChatRecords([row("unconfirmed", {})], null);
    applyDelta(session, row("unconfirmed", {}));

    expect(parentKindOf(session)).toBe("chat");
  });

  it("takes a stated kind over a held unconfirmed one", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("unconfirmed", {})], null);

    session.store.getState().applyChatRecords([row("none", {})], null);

    expect(parentKindOf(session)).toBe("none");
  });

  it("does not take the kind from a row another computer serves", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("chat", {})], null);

    session.store
      .getState()
      .applyChatRecords([row("none", { originHostId: "host-2" })], null);

    expect(parentKindOf(session)).toBe("chat");
  });
});

describe("a late answer carrying the kind a newer row has replaced", () => {
  it("is not taken when the request was sent before a stream frame changed the kind", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("artifact", {})], null);
    const issuedAtSeq = session.store.getState().peekChatIngestSeq();

    applyDelta(session, row("deleted-artifact", {}));
    session.store
      .getState()
      .applyChatRecords([row("artifact", {})], issuedAtSeq);

    expect(parentKindOf(session)).toBe("deleted-artifact");
  });

  it("is taken when the request was sent after the frame", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("artifact", {})], null);
    applyDelta(session, row("deleted-artifact", {}));
    const issuedAtSeq = session.store.getState().peekChatIngestSeq();

    session.store
      .getState()
      .applyChatRecords([row("artifact", {})], issuedAtSeq);

    expect(parentKindOf(session)).toBe("artifact");
  });

  it("is not taken when a later poll's answer, sent after it, landed first (no list stamp)", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("artifact", {})], null);
    const firstRequestSeq = session.store.getState().peekChatIngestSeq();
    const secondRequestSeq = session.store.getState().peekChatIngestSeq();

    session.store
      .getState()
      .applyChatRecords([row("deleted-artifact", {})], secondRequestSeq);
    session.store
      .getState()
      .applyChatRecords([row("artifact", {})], firstRequestSeq);

    expect(parentKindOf(session)).toBe("deleted-artifact");
  });
});

describe("a full replacement at an equal revision", () => {
  it("keeps a stated kind a stream frame seeded for a row of unknown home when the list answer says unconfirmed", () => {
    const session = openSession();
    applyDelta(session, row("artifact", { docResident: undefined }));
    const issuedAtSeq = session.store.getState().peekChatIngestSeq();

    session.store
      .getState()
      .applyChatRecords(
        [row("unconfirmed", { docResident: false })],
        issuedAtSeq,
      );

    const held = session.store.getState().chats.byId[CHAT_ID];
    expect(held.docResident).toBe(false);
    expect(held.parentKind).toBe("artifact");
  });

  it("keeps a stated kind when a row both sides hold in the document is replaced by an unconfirmed one", () => {
    const session = openSession();
    session.store
      .getState()
      .applyChatRecords([row("artifact", { docResident: true })], null);

    session.store
      .getState()
      .applyChatRecords([row("unconfirmed", { docResident: true })], null);

    expect(parentKindOf(session)).toBe("artifact");
  });
});

describe("a confirmed mutation's point read at an equal revision", () => {
  function confirm(
    session: OpenedStoreForTest,
    record: CompatibleChatRecordSummary,
  ): void {
    session.store
      .getState()
      .applyConfirmedChatMutation({ kind: "upsert", record });
  }

  it("never restates a stated kind", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("artifact", {})], null);
    applyDelta(session, row("deleted-artifact", {}));

    confirm(session, row("artifact", {}));

    expect(parentKindOf(session)).toBe("deleted-artifact");
  });

  it("never restates a stated kind at a higher revision for the same parent, while the row's other facts land", () => {
    const session = openSession();
    session.store.getState().applyChatRecords([row("artifact", {})], null);
    applyDelta(session, row("deleted-artifact", {}));

    confirm(
      session,
      row("artifact", { revision: 2, archived: true, archivedAt: 5 }),
    );

    const held = session.store.getState().chats.byId[CHAT_ID];
    expect(held.parentKind).toBe("deleted-artifact");
    expect(held.archivedAt).toBe(5);
  });

  it("leaves a held unconfirmed kind unconfirmed, while the row's other facts land", () => {
    const session = openSession();
    session.store
      .getState()
      .applyChatRecords([row("unconfirmed", { revision: 1 })], null);

    confirm(
      session,
      row("artifact", { revision: 2, archived: true, archivedAt: 5 }),
    );

    const held = session.store.getState().chats.byId[CHAT_ID];
    expect(held.parentKind).toBe("unconfirmed");
    expect(held.archivedAt).toBe(5);
  });

  it("lands a row it seeds in an empty session as unconfirmed, until the list or the stream states a kind", () => {
    const session = openSession();

    confirm(
      session,
      row("artifact", { revision: 2, archived: true, archivedAt: 5 }),
    );

    const seeded = session.store.getState().chats.byId[CHAT_ID];
    expect(seeded.archivedAt).toBe(5);
    expect(seeded.parentKind).toBe("unconfirmed");

    session.store
      .getState()
      .applyChatRecords(
        [row("unconfirmed", { revision: 2, archived: true, archivedAt: 5 })],
        session.store.getState().peekChatIngestSeq(),
      );
    expect(parentKindOf(session)).toBe("unconfirmed");

    applyDelta(session, row("deleted-artifact", { revision: 2 }));
    expect(parentKindOf(session)).toBe("deleted-artifact");
  });

  it("lands unconfirmed for a read that names another parent, even when it states a kind", () => {
    const session = openSession();
    session.store
      .getState()
      .applyChatRecords([row("artifact", { revision: 1 })], null);

    confirm(
      session,
      row("artifact", { revision: 2, parentChatId: "other-parent" }),
    );

    const held = session.store.getState().chats.byId[CHAT_ID];
    expect(held.parentId).toBe("other-parent");
    expect(held.parentKind).toBe("unconfirmed");
  });
});
