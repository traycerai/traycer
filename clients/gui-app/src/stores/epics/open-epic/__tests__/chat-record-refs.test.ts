import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatRecordWatermark } from "@traycer/protocol/host/epic/chat-records";
import {
  HOST_ID,
  signedInViewerId,
  streamedChatRecord,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { listedChatRows } from "@/components/chat/use-listed-chat-rows";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import { chatRecordKey } from "../chat-record-head";
import type { OpenEpicStoreHandle } from "../store";
import { openStoreForTest } from "../test-support/open-store-for-test";
import {
  EMPTY_CHAT_RECORD_REFS,
  applyChatRecordRefRemoval,
  applyChatRecordRefUpsert,
  chatRecordRefsFromSnapshot,
  type ChatRecordRefRemovalInput,
  type ChatRecordRefRow,
  type ChatRecordRefs,
} from "../chat-record-refs";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

function row(
  chatId: string,
  ownerUserId: string,
  publicId: string | null,
): ChatRecordRefRow & { readonly ownerEpoch: number } {
  return {
    chatId,
    ownerUserId,
    originHostId: "host-1",
    ownerEpoch: 0,
    title: `title ${chatId}`,
    publicId,
    pendingMove: false,
    runSettingsSummary: null,
  };
}

function removal(
  chatId: string,
  ownerUserId: string,
  originHostId: string,
  ownerEpoch: ChatRecordWatermark,
): ChatRecordRefRemovalInput {
  return { chatId, ownerUserId, originHostId, ownerEpoch };
}

function pending<TRow extends ChatRecordRefRow>(source: TRow): TRow {
  return { ...source, pendingMove: true };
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
      [chatRecordKey("owner-1", "host-1", "chat-a")]: "pub-a-new",
      [chatRecordKey("owner-1", "host-1", "chat-c")]: null,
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
      [chatRecordKey("owner-1", "host-1", "chat-a")]: "pub-1",
      [chatRecordKey("owner-2", "host-1", "chat-a")]: "pub-2",
    });
  });

  it("keeps the same (ownerUserId, chatId) from two distinct origin hosts as two entries, and removing one keeps the other", () => {
    const refs = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [
        row("chat-a", "owner-1", "pub-1"),
        { ...row("chat-a", "owner-1", "pub-2"), originHostId: "host-2" },
      ],
      0,
    );

    expect(publicIdsOf(refs)).toEqual({
      [chatRecordKey("owner-1", "host-1", "chat-a")]: "pub-1",
      [chatRecordKey("owner-1", "host-2", "chat-a")]: "pub-2",
    });

    const afterRemoval = applyChatRecordRefRemoval(
      refs,
      removal("chat-a", "owner-1", "host-1", 0),
    );
    expect(publicIdsOf(afterRemoval)).toEqual({
      [chatRecordKey("owner-1", "host-2", "chat-a")]: "pub-2",
    });
  });

  it("ignores snapshot rows whose ownerEpoch is null", () => {
    const nullRow: ChatRecordRefRow = {
      ...row("chat-a", "owner-1", "pub-null"),
      ownerEpoch: null,
    };

    expect(snapshot(EMPTY_CHAT_RECORD_REFS, [nullRow], 0).byKey).toEqual({});

    const filtered = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [nullRow, { ...row("chat-b", "owner-1", "pub-b"), ownerEpoch: 2 }],
      0,
    );
    expect(publicIdsOf(filtered)).toEqual({
      [chatRecordKey("owner-1", "host-1", "chat-b")]: "pub-b",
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
      [chatRecordKey("owner-1", "host-1", "chat-a")]: undefined,
      [chatRecordKey("owner-1", "host-1", "chat-b")]: undefined,
    });
  });

  it("returns the held value itself when nothing moved", () => {
    const rows = [row("chat-a", "owner-1", "pub-a")];
    const held = snapshot(EMPTY_CHAT_RECORD_REFS, rows, 0);

    expect(snapshot(held, [...rows], 0)).toBe(held);
  });

  it("replaces the raw harness even when both listings are unknown", () => {
    const source = row("chat-a", "owner-1", "pub-a");
    const first = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [{ ...source, runSettingsSummary: "future-harness-a" }],
      0,
    );
    const updated = snapshot(
      first,
      [{ ...source, runSettingsSummary: "future-harness-b" }],
      0,
    );

    expect(
      updated.byKey[chatRecordKey("owner-1", "host-1", "chat-a")]
        .runSettingsSummary,
    ).toBe("future-harness-b");
  });

  it("keeps pendingMove on the ref of every row it carries", () => {
    const refs = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [
        pending(row("chat-a", "owner-1", "pub-a")),
        row("chat-b", "owner-1", null),
      ],
      0,
    );

    expect(
      Object.fromEntries(
        Object.entries(refs.byKey).map(([key, ref]) => [key, ref.pendingMove]),
      ),
    ).toEqual({
      [chatRecordKey("owner-1", "host-1", "chat-a")]: true,
      [chatRecordKey("owner-1", "host-1", "chat-b")]: false,
    });
  });

  it("is a new value when only a row's pendingMove moved, and the held one when it did not", () => {
    const held = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [pending(row("chat-a", "owner-1", "pub-a"))],
      0,
    );

    const ready = snapshot(held, [row("chat-a", "owner-1", "pub-a")], 0);

    expect(ready).not.toBe(held);
    expect(Object.values(ready.byKey).map((ref) => ref.pendingMove)).toEqual([
      false,
    ]);
    expect(snapshot(ready, [row("chat-a", "owner-1", "pub-a")], 0)).toBe(ready);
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
        [chatRecordKey("owner-1", "host-1", "chat-a")]: "pub-delta",
      });
      expect(publicIdsOf(older)).toEqual({
        [chatRecordKey("owner-1", "host-1", "chat-a")]: "pub-delta",
      });
    });

    it("keeps a newer removal, though the older snapshot still lists that chat identity", () => {
      const listed = snapshot(
        EMPTY_CHAT_RECORD_REFS,
        [
          row("chat-a", "owner-1", "pub-1"),
          row("chat-a", "owner-2", "pub-2"),
          row("chat-b", "owner-1", "pub-b"),
        ],
        0,
      );
      const removed = applyChatRecordRefRemoval(
        listed,
        removal("chat-a", "owner-1", "host-1", 0),
      );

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
        chatRecordKey("owner-2", "host-1", "chat-a"),
        chatRecordKey("owner-1", "host-1", "chat-b"),
      ]);
    });

    it("replaces a delta written at or before the snapshot's dispatch", () => {
      const upserted = applyChatRecordRefUpsert(
        EMPTY_CHAT_RECORD_REFS,
        row("chat-a", "owner-1", "pub-delta"),
        true,
      );
      const removed = applyChatRecordRefRemoval(
        upserted,
        removal("chat-b", "owner-1", "host-1", 0),
      );

      const refs = snapshot(
        removed,
        [row("chat-a", "owner-1", "pub-list"), row("chat-b", "owner-1", null)],
        removed.seq,
      );

      expect(publicIdsOf(refs)).toEqual({
        [chatRecordKey("owner-1", "host-1", "chat-a")]: "pub-list",
        [chatRecordKey("owner-1", "host-1", "chat-b")]: null,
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
  it("keeps pendingMove on the ref of an upsert, and the next upsert flips it", () => {
    const converting = applyChatRecordRefUpsert(
      EMPTY_CHAT_RECORD_REFS,
      pending(row("chat-a", "owner-1", "pub-a")),
      true,
    );
    const converted = applyChatRecordRefUpsert(
      converting,
      row("chat-a", "owner-1", "pub-a"),
      true,
    );

    const key = chatRecordKey("owner-1", "host-1", "chat-a");
    expect(converting.byKey[key]?.pendingMove).toBe(true);
    expect(converted.byKey[key]?.pendingMove).toBe(false);
  });

  it("states no public id for an upsert whose frame carried no key", () => {
    const refs = applyChatRecordRefUpsert(
      EMPTY_CHAT_RECORD_REFS,
      row("chat-a", "owner-1", "pub-a"),
      false,
    );

    expect(publicIdsOf(refs)).toEqual({
      [chatRecordKey("owner-1", "host-1", "chat-a")]: undefined,
    });
  });

  it("drops only the removed identity and preserves other owners and origin hosts", () => {
    const listed = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [
        row("chat-a", "owner-1", "pub-1"),
        row("chat-a", "owner-2", "pub-2"),
        { ...row("chat-a", "owner-1", "pub-h2"), originHostId: "host-2" },
        row("chat-b", "owner-1", "pub-b"),
      ],
      0,
    );

    const refs = applyChatRecordRefRemoval(
      listed,
      removal("chat-a", "owner-1", "host-1", 0),
    );

    expect(Object.keys(refs.byKey)).toEqual([
      chatRecordKey("owner-2", "host-1", "chat-a"),
      chatRecordKey("owner-1", "host-2", "chat-a"),
      chatRecordKey("owner-1", "host-1", "chat-b"),
    ]);
  });

  it("advances the counter on each write and leaves a removal's fence to the snapshot that consumes it", () => {
    const removed = applyChatRecordRefRemoval(
      EMPTY_CHAT_RECORD_REFS,
      removal("chat-a", "owner-1", "host-1", 0),
    );
    const restored = applyChatRecordRefUpsert(
      removed,
      row("chat-a", "owner-1", "pub-a"),
      true,
    );

    expect(removed.seq).toBe(1);
    expect(restored.seq).toBe(2);
    expect(restored.removedAt).toEqual({
      [chatRecordKey("owner-1", "host-1", "chat-a")]: { seq: 1, watermark: 0 },
    });
  });

  it("ignores a late older-watermark or unstated removal after A -> B -> A moves back at a higher ownerEpoch", () => {
    const atEpoch0 = applyChatRecordRefUpsert(
      EMPTY_CHAT_RECORD_REFS,
      { ...row("chat-a", "owner-1", "pub-0"), ownerEpoch: 0 },
      true,
    );
    const movedToB = applyChatRecordRefUpsert(
      atEpoch0,
      {
        ...row("chat-a", "owner-1", "pub-1"),
        originHostId: "host-2",
        ownerEpoch: 1,
      },
      true,
    );
    const removedFromA = applyChatRecordRefRemoval(
      movedToB,
      removal("chat-a", "owner-1", "host-1", 1),
    );
    const movedBackToA = applyChatRecordRefUpsert(
      removedFromA,
      { ...row("chat-a", "owner-1", "pub-2"), ownerEpoch: 2 },
      true,
    );
    const removedFromB = applyChatRecordRefRemoval(
      movedBackToA,
      removal("chat-a", "owner-1", "host-2", 2),
    );

    const afterLateZero = applyChatRecordRefRemoval(
      removedFromB,
      removal("chat-a", "owner-1", "host-1", 0),
    );
    const afterLateUnstated = applyChatRecordRefRemoval(
      afterLateZero,
      removal("chat-a", "owner-1", "host-1", "unstated"),
    );

    const host1Key = chatRecordKey("owner-1", "host-1", "chat-a");
    expect(afterLateZero).toBe(removedFromB);
    expect(afterLateUnstated).toBe(removedFromB);
    expect(Object.keys(afterLateUnstated.byKey)).toEqual([host1Key]);
    expect(afterLateUnstated.byKey[host1Key]).toMatchObject({
      hostId: "host-1",
      ownerEpoch: 2,
      publicId: "pub-2",
    });

    const listedAtEpoch2 = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [{ ...row("chat-a", "owner-1", "pub-listed-2"), ownerEpoch: 2 }],
      0,
    );
    expect(
      applyChatRecordRefRemoval(
        listedAtEpoch2,
        removal("chat-a", "owner-1", "host-1", 0),
      ),
    ).toBe(listedAtEpoch2);
    expect(
      applyChatRecordRefRemoval(
        listedAtEpoch2,
        removal("chat-a", "owner-1", "host-1", "unstated"),
      ),
    ).toBe(listedAtEpoch2);
  });
});

describe("the open-epic store's chat references", () => {
  const EPIC = "epic-refs";

  function openStore() {
    return openStoreForTest({
      epicId: EPIC,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
  }

  function signInAs(userId: string): void {
    useAuthStore.setState({
      contextMetadata: { userId, username: userId },
      profile: { userId, userName: userId, email: `${userId}@example.com` },
    });
  }

  beforeEach(() => {
    signInAs("viewer-a");
  });

  afterEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  /** One stream frame answered for the signed-in viewer, folded the way the stream mount folds it: the record plane, then the reference plane. */
  function streamDelta(
    store: OpenEpicStoreHandle["store"],
    delta: ChatRecordDelta,
  ): void {
    store.getState().applyChatRecordDeltas([delta]);
    store.getState().applyChatRecordRefDeltas([delta], signedInViewerId());
  }

  it("keeps an upsert delta written after a list request left, and a removal, against that request's older snapshot", () => {
    const { store } = openStore();
    store
      .getState()
      .applyChatRecordRefs(
        [row("chat-b", "owner-1", "pub-b")],
        null,
        true,
        signedInViewerId(),
      );
    const issuedAt = store.getState().chatRecordRefs.seq;

    streamDelta(store, {
      kind: "upsert",
      epicId: EPIC,
      record: {
        ...streamedChatRecord("chat-a", "owner-1", "title chat-a"),
        publicId: "pub-a",
      },
    });
    streamDelta(store, {
      kind: "remove",
      epicId: EPIC,
      chatId: "chat-b",
      ownerUserId: "owner-1",
      originHostId: "host-1",
      ownerEpoch: 0,
      reason: "deleted",
    });
    store
      .getState()
      .applyChatRecordRefs(
        [row("chat-b", "owner-1", "pub-b")],
        issuedAt,
        true,
        signedInViewerId(),
      );

    expect(publicIdsOf(store.getState().chatRecordRefs)).toEqual({
      [chatRecordKey("owner-1", HOST_ID, "chat-a")]: "pub-a",
    });
  });

  it("takes pendingMove from the frame through the store, and lets the next frame end it", () => {
    const { store } = openStore();
    const key = chatRecordKey("owner-1", HOST_ID, "chat-a");
    const frame = (pendingMove: boolean): ChatRecordDelta => ({
      kind: "upsert",
      epicId: EPIC,
      record: {
        ...streamedChatRecord("chat-a", "owner-1", "title chat-a"),
        pendingMove,
      },
    });

    streamDelta(store, frame(true));
    expect(store.getState().chatRecordRefs.byKey[key]?.pendingMove).toBe(true);

    streamDelta(store, frame(false));
    expect(store.getState().chatRecordRefs.byKey[key]?.pendingMove).toBe(false);
  });

  it("states null or a string public id for an upsert frame through the store", () => {
    const { store } = openStore();

    streamDelta(store, {
      kind: "upsert",
      epicId: EPIC,
      record: {
        ...streamedChatRecord("chat-a", "owner-1", "title chat-a"),
        publicId: null,
      },
    });
    streamDelta(store, {
      kind: "upsert",
      epicId: EPIC,
      record: {
        ...streamedChatRecord("chat-b", "owner-1", "title chat-b"),
        publicId: "pub-b",
      },
    });

    expect(publicIdsOf(store.getState().chatRecordRefs)).toEqual({
      [chatRecordKey("owner-1", HOST_ID, "chat-a")]: null,
      [chatRecordKey("owner-1", HOST_ID, "chat-b")]: "pub-b",
    });
  });

  it("holds a recreated chat's row against the older snapshot that still lists its previous owner", () => {
    const { store } = openStore();
    const issuedAt = store.getState().chatRecordRefs.seq;

    // The list request has left; its snapshot will hold (owner-1, chat-a).
    streamDelta(store, {
      kind: "remove",
      epicId: EPIC,
      chatId: "chat-a",
      ownerUserId: "owner-1",
      originHostId: "host-1",
      ownerEpoch: 0,
      reason: "deleted",
    });
    streamDelta(store, {
      kind: "upsert",
      epicId: EPIC,
      record: streamedChatRecord("chat-a", "owner-2", "title chat-a"),
    });
    store
      .getState()
      .applyChatRecordRefs(
        [row("chat-a", "owner-1", null)],
        issuedAt,
        true,
        signedInViewerId(),
      );

    const { chatRecordRefs, chats } = store.getState();
    expect(Object.keys(chatRecordRefs.byKey)).toEqual([
      chatRecordKey("owner-2", HOST_ID, "chat-a"),
    ]);
    expect(
      listedChatRows(chatRecordRefs.byKey, chats.byId, []).map(
        (listed) => listed.ownerUserId,
      ),
    ).toEqual(["owner-2"]);
  });

  it("lets a snapshot asked after the removal replace the plane, and ends the removal's fence", () => {
    const { store } = openStore();
    streamDelta(store, {
      kind: "remove",
      epicId: EPIC,
      chatId: "chat-a",
      ownerUserId: "owner-1",
      originHostId: "host-1",
      ownerEpoch: 0,
      reason: "deleted",
    });
    streamDelta(store, {
      kind: "upsert",
      epicId: EPIC,
      record: streamedChatRecord("chat-a", "owner-2", "title chat-a"),
    });
    const askedAfter = store.getState().chatRecordRefs.seq;

    store
      .getState()
      .applyChatRecordRefs(
        [row("chat-a", "owner-1", "pub-1")],
        askedAfter,
        true,
        signedInViewerId(),
      );

    const { chatRecordRefs } = store.getState();
    expect(publicIdsOf(chatRecordRefs)).toEqual({
      [chatRecordKey("owner-1", "host-1", "chat-a")]: "pub-1",
    });
    expect(chatRecordRefs.removedAt).toEqual({});
  });

  function upsertOf(chatId: string): ChatRecordDelta {
    return {
      kind: "upsert",
      epicId: EPIC,
      record: streamedChatRecord(chatId, "owner-1", `title ${chatId}`),
    };
  }

  describe("when the signed-in viewer changes", () => {
    it("empties the plane at once and keeps the counter rising, so a snapshot asked before the switch keeps nothing", () => {
      const { store } = openStore();
      store
        .getState()
        .applyChatRecordRefs(
          [row("chat-a", "owner-1", "pub-a")],
          null,
          true,
          "viewer-a",
        );
      const before = store.getState().chatRecordRefs.seq;

      signInAs("viewer-b");

      expect(store.getState().chatRecordRefs.byKey).toEqual({});
      expect(store.getState().chatRecordRefs.seq).toBeGreaterThan(before);
    });

    it("drops a snapshot asked for the previous viewer that lands after the switch, and takes one asked for the current viewer", () => {
      const { store } = openStore();
      const issuedAt = store.getState().chatRecordRefs.seq;
      signInAs("viewer-b");

      store
        .getState()
        .applyChatRecordRefs(
          [row("chat-a", "owner-1", "pub-a")],
          issuedAt,
          true,
          "viewer-a",
        );
      expect(store.getState().chatRecordRefs.byKey).toEqual({});

      store
        .getState()
        .applyChatRecordRefs(
          [row("chat-b", "owner-1", "pub-b")],
          issuedAt,
          true,
          "viewer-b",
        );
      expect(Object.keys(store.getState().chatRecordRefs.byKey)).toEqual([
        chatRecordKey("owner-1", "host-1", "chat-b"),
      ]);
    });

    it("drops a stream frame answered for the previous viewer, and takes one answered for the current viewer", () => {
      const { store } = openStore();
      signInAs("viewer-b");

      store
        .getState()
        .applyChatRecordRefDeltas([upsertOf("chat-a")], "viewer-a");
      expect(store.getState().chatRecordRefs.byKey).toEqual({});

      store
        .getState()
        .applyChatRecordRefDeltas([upsertOf("chat-b")], "viewer-b");
      expect(Object.keys(store.getState().chatRecordRefs.byKey)).toEqual([
        chatRecordKey("owner-1", HOST_ID, "chat-b"),
      ]);
    });
  });

  it.each([
    { current: "a signed-in viewer", arrange: (): void => undefined },
    {
      current: "no signed-in viewer",
      arrange: (): void => {
        useAuthStore.getState().setSignedOut();
      },
    },
  ])(
    "refuses a stream frame answered for no recorded viewer, with $current, and changes nothing",
    ({ arrange }) => {
      arrange();
      const { store } = openStore();
      const before = store.getState().chatRecordRefs;

      store.getState().applyChatRecordRefDeltas([upsertOf("chat-a")], null);
      expect(store.getState().chatRecordRefs).toBe(before);
    },
  );

  it("keeps a snapshot-origin higher-epoch reference when a later snapshot lists an older epoch, while reconciling equal and higher epochs", () => {
    const key = chatRecordKey("owner-1", "host-1", "chat-a");
    const epoch2 = snapshot(
      EMPTY_CHAT_RECORD_REFS,
      [{ ...row("chat-a", "owner-1", "pub-epoch-2"), ownerEpoch: 2 }],
      null,
    );
    expect(epoch2.byKey[key]?.ownerEpoch).toBe(2);
    expect(epoch2.byKey[key]?.publicId).toBe("pub-epoch-2");

    const afterOlder = snapshot(
      epoch2,
      [{ ...row("chat-a", "owner-1", "pub-epoch-1"), ownerEpoch: 1 }],
      null,
    );
    expect(afterOlder.byKey[key]?.ownerEpoch).toBe(2);
    expect(afterOlder.byKey[key]?.publicId).toBe("pub-epoch-2");

    const afterEqual = snapshot(
      afterOlder,
      [{ ...row("chat-a", "owner-1", "pub-epoch-2b"), ownerEpoch: 2 }],
      null,
    );
    expect(afterEqual.byKey[key]?.ownerEpoch).toBe(2);
    expect(afterEqual.byKey[key]?.publicId).toBe("pub-epoch-2b");

    const afterHigher = snapshot(
      afterEqual,
      [{ ...row("chat-a", "owner-1", "pub-epoch-3"), ownerEpoch: 3 }],
      null,
    );
    expect(afterHigher.byKey[key]?.ownerEpoch).toBe(3);
    expect(afterHigher.byKey[key]?.publicId).toBe("pub-epoch-3");
  });
});
