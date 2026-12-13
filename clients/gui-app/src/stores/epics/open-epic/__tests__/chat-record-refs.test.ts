import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  noopStreamClientFactory,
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
  chatRecordRefsForNewViewer,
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
    pendingMove: false,
  };
}

function pending(source: ChatRecordRefRow): ChatRecordRefRow {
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
      [chatRecordKey("owner-1", "chat-a")]: true,
      [chatRecordKey("owner-1", "chat-b")]: false,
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

    const key = chatRecordKey("owner-1", "chat-a");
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

  it("advances the counter on each write and leaves a removal's fence to the snapshot that consumes it", () => {
    const removed = applyChatRecordRefRemoval(EMPTY_CHAT_RECORD_REFS, "chat-a");
    const restored = applyChatRecordRefUpsert(
      removed,
      row("chat-a", "owner-1", "pub-a"),
      true,
    );

    expect(removed.seq).toBe(1);
    expect(restored.seq).toBe(2);
    expect(restored.removedAt).toEqual({ "chat-a": 1 });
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
    store.getState().applyChatRecordDelta(delta);
    store.getState().applyChatRecordRefDelta(delta, signedInViewerId());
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
      [chatRecordKey("owner-1", "chat-a")]: "pub-a",
    });
  });

  it("takes pendingMove from the frame through the store, and lets the next frame end it", () => {
    const { store } = openStore();
    const key = chatRecordKey("owner-1", "chat-a");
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

  it("states null for an upsert whose frame carried a null public id, and none for a frame with no key", () => {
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
      record: streamedChatRecord("chat-b", "owner-1", "title chat-b"),
    });

    expect(publicIdsOf(store.getState().chatRecordRefs)).toEqual({
      [chatRecordKey("owner-1", "chat-a")]: null,
      [chatRecordKey("owner-1", "chat-b")]: undefined,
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
      chatRecordKey("owner-2", "chat-a"),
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
      [chatRecordKey("owner-1", "chat-a")]: "pub-1",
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
        chatRecordKey("owner-1", "chat-b"),
      ]);
    });

    it("drops a stream frame answered for the previous viewer, and takes one answered for the current viewer", () => {
      const { store } = openStore();
      signInAs("viewer-b");

      store.getState().applyChatRecordRefDelta(upsertOf("chat-a"), "viewer-a");
      expect(store.getState().chatRecordRefs.byKey).toEqual({});

      store.getState().applyChatRecordRefDelta(upsertOf("chat-b"), "viewer-b");
      expect(Object.keys(store.getState().chatRecordRefs.byKey)).toEqual([
        chatRecordKey("owner-1", "chat-b"),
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

      store.getState().applyChatRecordRefDelta(upsertOf("chat-a"), null);
      expect(store.getState().chatRecordRefs).toBe(before);
    },
  );
});

describe("a thread's removed start on the references", () => {
  const FIRST = 100;
  const SECOND = 200;
  const key = chatRecordKey("owner-1", "chat-a");

  function stating(anchorRemovedAt: number | undefined): ChatRecordRefRow {
    return { ...row("chat-a", "owner-1", null), anchorRemovedAt };
  }

  function removedAtOf(refs: ChatRecordRefs): number | undefined {
    return refs.byKey[key]?.anchorRemovedAt;
  }

  it.each([
    {
      path: "a snapshot",
      land: (held: ChatRecordRefs, entry: ChatRecordRefRow) =>
        chatRecordRefsFromSnapshot(held, [entry], null, true),
    },
    {
      path: "an upsert",
      land: (held: ChatRecordRefs, entry: ChatRecordRefRow) =>
        applyChatRecordRefUpsert(held, entry, true),
    },
  ])("is fill-only from $path", ({ land }) => {
    const filled = land(EMPTY_CHAT_RECORD_REFS, stating(FIRST));
    expect(removedAtOf(filled)).toBe(FIRST);

    // A row that omits it says nothing; a second value never replaces it.
    expect(removedAtOf(land(filled, stating(undefined)))).toBe(FIRST);
    expect(removedAtOf(land(filled, stating(SECOND)))).toBe(FIRST);

    const empty = land(EMPTY_CHAT_RECORD_REFS, stating(undefined));
    expect(removedAtOf(empty)).toBeUndefined();
    expect(removedAtOf(land(empty, stating(FIRST)))).toBe(FIRST);
  });

  it("drops the entry, and its value, from a snapshot that omits the chat", () => {
    const filled = chatRecordRefsFromSnapshot(
      EMPTY_CHAT_RECORD_REFS,
      [stating(FIRST)],
      null,
      true,
    );

    const omitted = chatRecordRefsFromSnapshot(filled, [], null, true);

    expect(omitted.byKey[key]).toBeUndefined();
    const returned = chatRecordRefsFromSnapshot(
      omitted,
      [stating(undefined)],
      null,
      true,
    );
    expect(removedAtOf(returned)).toBeUndefined();
  });

  it("drops the entry when the chat is removed", () => {
    const filled = chatRecordRefsFromSnapshot(
      EMPTY_CHAT_RECORD_REFS,
      [stating(FIRST)],
      null,
      true,
    );

    expect(
      applyChatRecordRefRemoval(filled, "chat-a").byKey[key],
    ).toBeUndefined();
  });

  describe("the entries it lost", () => {
    const lostKeys = (refs: ChatRecordRefs): string[] => Object.keys(refs.lost);

    it("holds a chat a snapshot no longer lists, and clears it when a row brings it back", () => {
      const held = chatRecordRefsFromSnapshot(
        EMPTY_CHAT_RECORD_REFS,
        [stating(FIRST)],
        null,
        true,
      );
      expect(lostKeys(held)).toEqual([]);

      const omitted = chatRecordRefsFromSnapshot(held, [], null, true);
      expect(lostKeys(omitted)).toEqual([key]);

      const returned = applyChatRecordRefUpsert(
        omitted,
        stating(undefined),
        true,
      );
      expect(lostKeys(returned)).toEqual([]);
    });

    it("holds a chat a removal drops", () => {
      const held = chatRecordRefsFromSnapshot(
        EMPTY_CHAT_RECORD_REFS,
        [stating(FIRST)],
        null,
        true,
      );

      expect(lostKeys(applyChatRecordRefRemoval(held, "chat-a"))).toEqual([
        key,
      ]);
    });

    it("holds nothing for a chat it never listed", () => {
      const refs = chatRecordRefsFromSnapshot(
        EMPTY_CHAT_RECORD_REFS,
        [row("chat-b", "owner-1", null)],
        null,
        true,
      );

      expect(lostKeys(applyChatRecordRefRemoval(refs, "chat-a"))).toEqual([]);
    });

    it("is emptied for a new viewer", () => {
      const held = chatRecordRefsFromSnapshot(
        chatRecordRefsFromSnapshot(
          EMPTY_CHAT_RECORD_REFS,
          [stating(FIRST)],
          null,
          true,
        ),
        [],
        null,
        true,
      );
      expect(lostKeys(held)).toEqual([key]);

      expect(lostKeys(chatRecordRefsForNewViewer(held))).toEqual([]);
    });
  });

  describe("through the store", () => {
    const EPIC = "epic-removed-start";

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

    function frame(anchorRemovedAt: number | undefined): ChatRecordDelta {
      return {
        kind: "upsert",
        epicId: EPIC,
        record: {
          ...streamedChatRecord("chat-a", "owner-1", "title chat-a"),
          anchorRemovedAt,
        },
      };
    }

    it("fills from a stream frame, keeps it against a later frame without it, and drops it with the chat", () => {
      const { store } = openStore();
      const apply = (delta: ChatRecordDelta): void => {
        store.getState().applyChatRecordRefDelta(delta, signedInViewerId());
      };

      apply(frame(FIRST));
      expect(removedAtOf(store.getState().chatRecordRefs)).toBe(FIRST);

      apply(frame(undefined));
      expect(removedAtOf(store.getState().chatRecordRefs)).toBe(FIRST);

      apply({
        kind: "remove",
        epicId: EPIC,
        chatId: "chat-a",
        reason: "deleted",
      });
      expect(store.getState().chatRecordRefs.byKey[key]).toBeUndefined();
    });

    it("empties for a new viewer", () => {
      const { store } = openStore();
      store
        .getState()
        .applyChatRecordRefs([stating(FIRST)], null, true, signedInViewerId());
      expect(removedAtOf(store.getState().chatRecordRefs)).toBe(FIRST);

      signInAs("viewer-b");

      expect(store.getState().chatRecordRefs.byKey).toEqual({});
    });
  });
});
