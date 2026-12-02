import { describe, expect, it } from "vitest";
import { noopStreamClientFactory } from "@/components/chat/__tests__/agent-reference-chip-support";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import { chatRecordKey } from "../chat-record-head";
import { openStoreForTest } from "../test-support/open-store-for-test";
import {
  EMPTY_CHAT_RECORD_REFS,
  applyChatRecordRefRemoval,
  applyChatRecordRefUpsert,
  chatRecordRefsFromSnapshot,
  type ChatRecordRefRow,
  type ChatRecordRefs,
} from "../chat-record-refs";

function row(
  chatId: string,
  ownerUserId: string,
  publicId: string | null,
): ChatRecordRefRow {
  return {
    chatId,
    ownerUserId,
    originHostId: "host-1",
    title: `title ${chatId}`,
    publicId,
  };
}

function snapshot(
  held: ChatRecordRefs,
  rows: ReadonlyArray<ChatRecordRefRow>,
  issuedAtSeq: number | null,
): ChatRecordRefs {
  return chatRecordRefsFromSnapshot(held, rows, issuedAtSeq, true);
}

function publicIdsOf(refs: ChatRecordRefs): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(refs.byKey).map(([key, ref]) => [key, ref.publicId]),
  );
}

describe("chatRecordRefsFromSnapshot", () => {
  it("replaces every held entry and public id with the rows it carries", () => {
    const first = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [row("chat-a", "owner-1", "pub-a"), row("chat-b", "owner-1", "pub-b")],
      0,
    );

    const second = snapshot(
      first,
      [row("chat-a", "owner-1", "pub-a-new"), row("chat-c", "owner-1", null)],
      0,
    );

    expect(publicIdsOf(second)).toEqual({
      [chatRecordKey("owner-1", "chat-a")]: "pub-a-new",
      [chatRecordKey("owner-1", "chat-c")]: null,
    });
  });

  it("keeps two owners' rows under one storage id as two entries", () => {
    const refs = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [row("chat-a", "owner-1", "pub-1"), row("chat-a", "owner-2", "pub-2")],
      0,
    );

    expect(Object.values(refs.byKey).map((ref) => ref.ownerUserId)).toEqual([
      "owner-1",
      "owner-2",
    ]);
    expect(publicIdsOf(refs)).toEqual({
      [chatRecordKey("owner-1", "chat-a")]: "pub-1",
      [chatRecordKey("owner-2", "chat-a")]: "pub-2",
    });
  });

  it("is not stated when the list was answered below the public-id minor, whatever the rows say", () => {
    const stated = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [row("chat-a", "owner-1", "pub-a")],
      0,
    );

    const downgraded = chatRecordRefsFromSnapshot(
      stated,
      [row("chat-a", "owner-1", "pub-a"), row("chat-b", "owner-1", null)],
      0,
      false,
    );

    expect(publicIdsOf(downgraded)).toEqual({
      [chatRecordKey("owner-1", "chat-a")]: undefined,
      [chatRecordKey("owner-1", "chat-b")]: undefined,
    });
  });

  it("returns the held value itself when nothing moved", () => {
    const rows = [row("chat-a", "owner-1", "pub-a")];
    const held = snapshot(EMPTY_CHAT_RECORD_REFS, rows, 0);

    expect(snapshot(held, [...rows], 0)).toBe(held);
  });

  describe("against a stream delta written while the list was in flight", () => {
    it("keeps a newer upsert, though the older snapshot does not carry it or carries an older value", () => {
      const held = applyChatRecordRefUpsert(
        EMPTY_CHAT_RECORD_REFS,
        row("chat-a", "owner-1", "pub-delta"),
        true,
      );

      const absent = snapshot(held, [], 0);
      const older = snapshot(held, [row("chat-a", "owner-1", "pub-old")], 0);

      expect(publicIdsOf(absent)).toEqual({
        [chatRecordKey("owner-1", "chat-a")]: "pub-delta",
      });
      expect(publicIdsOf(older)).toEqual({
        [chatRecordKey("owner-1", "chat-a")]: "pub-delta",
      });
    });

    it("keeps a newer removal, though the older snapshot still lists the chat under every owner", () => {
      const listed = snapshot(
        EMPTY_CHAT_RECORD_REFS,
        [
          row("chat-a", "owner-1", "pub-1"),
          row("chat-a", "owner-2", "pub-2"),
          row("chat-b", "owner-1", "pub-b"),
        ],
        0,
      );
      const removed = applyChatRecordRefRemoval(listed, "chat-a");

      const refs = snapshot(
        removed,
        [
          row("chat-a", "owner-1", "pub-1"),
          row("chat-a", "owner-2", "pub-2"),
          row("chat-b", "owner-1", "pub-b"),
        ],
        listed.seq,
      );

      expect(Object.keys(refs.byKey)).toEqual([
        chatRecordKey("owner-1", "chat-b"),
      ]);
    });

    it("replaces a delta written at or before the snapshot's dispatch", () => {
      const upserted = applyChatRecordRefUpsert(
        EMPTY_CHAT_RECORD_REFS,
        row("chat-a", "owner-1", "pub-delta"),
        true,
      );
      const removed = applyChatRecordRefRemoval(upserted, "chat-b");

      const refs = snapshot(
        removed,
        [row("chat-a", "owner-1", "pub-list"), row("chat-b", "owner-1", null)],
        removed.seq,
      );

      expect(publicIdsOf(refs)).toEqual({
        [chatRecordKey("owner-1", "chat-a")]: "pub-list",
        [chatRecordKey("owner-1", "chat-b")]: null,
      });
      expect(refs.removedAt).toEqual({});
    });

    it("keeps nothing written by a delta when the request left with no store", () => {
      const held = applyChatRecordRefUpsert(
        EMPTY_CHAT_RECORD_REFS,
        row("chat-a", "owner-1", "pub-delta"),
        true,
      );

      expect(snapshot(held, [], null).byKey).toEqual({});
    });
  });
});

describe("stream deltas", () => {
  it("states no public id for an upsert whose frame carried no key", () => {
    const refs = applyChatRecordRefUpsert(
      EMPTY_CHAT_RECORD_REFS,
      row("chat-a", "owner-1", "pub-a"),
      false,
    );

    expect(publicIdsOf(refs)).toEqual({
      [chatRecordKey("owner-1", "chat-a")]: undefined,
    });
  });

  it("drops every owner's entry under a removed chat id and no other", () => {
    const listed = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [
        row("chat-a", "owner-1", "pub-1"),
        row("chat-a", "owner-2", "pub-2"),
        row("chat-b", "owner-1", "pub-b"),
      ],
      0,
    );

    const refs = applyChatRecordRefRemoval(listed, "chat-a");

    expect(Object.keys(refs.byKey)).toEqual([
      chatRecordKey("owner-1", "chat-b"),
    ]);
  });

  it("advances the counter on each write and lets a later upsert end a removal's hold", () => {
    const removed = applyChatRecordRefRemoval(EMPTY_CHAT_RECORD_REFS, "chat-a");
    const restored = applyChatRecordRefUpsert(
      removed,
      row("chat-a", "owner-1", "pub-a"),
      true,
    );

    expect(removed.seq).toBe(1);
    expect(restored.seq).toBe(2);
    expect(restored.removedAt).toEqual({});
  });
});

describe("the open-epic store's chat references", () => {
  const EPIC = "epic-refs";

  function openStore() {
    return openStoreForTest({
      epicId: EPIC,
      userId: null,
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
  }

  function streamRecord(
    chatId: string,
    ownerUserId: string,
  ): Extract<ChatRecordDelta, { readonly kind: "upsert" }>["record"] {
    return {
      chatId,
      ownerUserId,
      originHostId: "host-1",
      title: `title ${chatId}`,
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
    };
  }

  it("keeps an upsert delta written after a list request left, and a removal, against that request's older snapshot", () => {
    const { store } = openStore();
    store
      .getState()
      .applyChatRecordRefs([row("chat-b", "owner-1", "pub-b")], null, true);
    const issuedAt = store.getState().chatRecordRefs.seq;

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC,
      record: { ...streamRecord("chat-a", "owner-1"), publicId: "pub-a" },
    });
    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: EPIC,
      chatId: "chat-b",
      reason: "deleted",
    });
    store
      .getState()
      .applyChatRecordRefs([row("chat-b", "owner-1", "pub-b")], issuedAt, true);

    expect(publicIdsOf(store.getState().chatRecordRefs)).toEqual({
      [chatRecordKey("owner-1", "chat-a")]: "pub-a",
    });
  });

  it("states null for an upsert whose frame carried a null public id, and none for a frame with no key", () => {
    const { store } = openStore();

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC,
      record: { ...streamRecord("chat-a", "owner-1"), publicId: null },
    });
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC,
      record: streamRecord("chat-b", "owner-1"),
    });

    expect(publicIdsOf(store.getState().chatRecordRefs)).toEqual({
      [chatRecordKey("owner-1", "chat-a")]: null,
      [chatRecordKey("owner-1", "chat-b")]: undefined,
    });
  });
});
