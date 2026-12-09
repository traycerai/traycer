import { describe, expect, it, onTestFinished } from "vitest";
import type { ListedChatRow } from "@/components/chat/agent-reference-resolution";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  answerListWith,
  chatProjection,
  listedRefRow,
  noopStreamClientFactory,
  referencedAgent,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { listedAgentMatch } from "@/components/chat/located-agent-open";
import {
  legacyWinnerAt,
  listedChatAtClick,
  listedChatRows,
} from "@/components/chat/use-listed-chat-rows";
import type { EpicTreeRecord } from "@/lib/epic-selectors";
import type { ChatRecordRefRow } from "@/stores/epics/open-epic/chat-record-refs";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const CHAT = "9f3a1c20-aaaa-4bbb-8ccc-ddddeeeeffff";

function store(input: {
  readonly rows: ReadonlyArray<ChatRecordRefRow>;
  readonly chats: ReadonlyArray<ChatProjection>;
}): OpenEpicStoreHandle {
  const handle = openStoreForTest({
    epicId: OPEN_TASK_ID,
    userId: null,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  onTestFinished(() => {
    handle.dispose();
  });
  answerListWith(handle, input.rows);
  handle.store.setState({
    chats: {
      allIds: input.chats.map((chat) => chat.id),
      byId: Object.fromEntries(input.chats.map((chat) => [chat.id, chat])),
    },
  });
  return handle;
}

function row(ownerUserId: string, publicId: string | null): ChatRecordRefRow {
  return listedRefRow({
    chatId: CHAT,
    ownerUserId,
    publicId,
    title: "Fix the build",
  });
}

function chatRecord(chat: ChatProjection): EpicTreeRecord {
  return {
    id: chat.id,
    parentId: null,
    name: chat.title,
    type: "chat",
    status: null,
    hostId: chat.hostId ?? HOST_ID,
  };
}

function drawn(
  ownerUserId: string | null,
  publicId: string | null | undefined,
): ListedChatRow {
  return {
    record: {
      id: CHAT,
      parentId: null,
      name: "Fix the build",
      type: "chat",
      status: null,
      hostId: HOST_ID,
    },
    ownerUserId,
    publicId,
    projectionOwnerUserId: undefined,
    pendingMove: false,
  };
}

describe("listedChatRows", () => {
  it("draws one row per owner and chat of the list, each with its host, title and public id", () => {
    const handle = store({
      rows: [row("owner-1", "pub-1"), row("owner-2", null)],
      chats: [],
    });
    const { chatRecordRefs } = handle.store.getState();

    const rows = listedChatRows(chatRecordRefs.byKey, {}, []);

    expect(rows.map((r) => [r.ownerUserId, r.publicId, r.record.id])).toEqual([
      ["owner-1", "pub-1", CHAT],
      ["owner-2", null, CHAT],
    ]);
    expect(rows[0].record).toMatchObject({
      name: "Fix the build",
      hostId: HOST_ID,
    });
  });

  it("states pendingMove from the list row, and from the projection chat for a row the list does not hold", () => {
    const converting = {
      ...chatProjection(CHAT, "Fix the build"),
      pendingMove: true,
    };
    const listed = store({
      rows: [{ ...row("owner-1", "pub-1"), pendingMove: true }],
      chats: [],
    }).store.getState();
    const projected = store({ rows: [], chats: [converting] }).store.getState();

    expect(
      listedChatRows(listed.chatRecordRefs.byKey, listed.chats.byId, []).map(
        (r) => r.pendingMove,
      ),
    ).toEqual([true]);
    expect(
      listedChatRows(projected.chatRecordRefs.byKey, projected.chats.byId, [
        chatRecord(converting),
      ]).map((r) => r.pendingMove),
    ).toEqual([true]);
  });

  it("draws a ready list row as converting while the projection's chat under its id is, and ready when both are", () => {
    const rowsFor = (projectionPending: boolean) => {
      const state = store({
        rows: [row("owner-1", "pub-1")],
        chats: [
          {
            ...chatProjection(CHAT, "Fix the build"),
            pendingMove: projectionPending,
          },
        ],
      }).store.getState();
      return listedChatRows(
        state.chatRecordRefs.byKey,
        state.chats.byId,
        [],
      ).map((r) => r.pendingMove);
    };

    expect(rowsFor(true)).toEqual([true]);
    expect(rowsFor(false)).toEqual([false]);
  });

  it("adds a projection chat the list does not hold under its owner, with no public id", () => {
    const owned = chatProjection(CHAT, "Fix the build");
    const handle = store({ rows: [row("owner-2", "pub-2")], chats: [owned] });
    const state = handle.store.getState();

    const rows = listedChatRows(state.chatRecordRefs.byKey, state.chats.byId, [
      chatRecord(owned),
    ]);

    expect(
      rows.map((r) => [r.ownerUserId, r.publicId, r.projectionOwnerUserId]),
    ).toEqual([
      ["owner-2", "pub-2", OWNER_KEY],
      [OWNER_KEY, undefined, OWNER_KEY],
    ]);
  });

  it("leaves out a projection chat the list holds under its owner", () => {
    const owned = chatProjection(CHAT, "Fix the build");
    const handle = store({
      rows: [row(OWNER_KEY, "pub-1")],
      chats: [owned],
    });
    const state = handle.store.getState();

    const rows = listedChatRows(state.chatRecordRefs.byKey, state.chats.byId, [
      chatRecord(owned),
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0].publicId).toBe("pub-1");
    expect(rows[0].projectionOwnerUserId).toBe(OWNER_KEY);
  });

  it("states on a list row the projection's owner under its id: null when it records none, undefined with no chat there", () => {
    const ownerless = {
      ...chatProjection(CHAT, "Fix the build"),
      userId: null,
    };
    const projectionOwners = (chats: ReadonlyArray<ChatProjection>) => {
      const state = store({
        rows: [row("owner-1", "pub-1")],
        chats,
      }).store.getState();
      return listedChatRows(
        state.chatRecordRefs.byKey,
        state.chats.byId,
        chats.map(chatRecord),
      ).map((r) => r.projectionOwnerUserId);
    };

    expect(projectionOwners([ownerless])).toEqual([null]);
    expect(projectionOwners([])).toEqual([undefined]);
  });

  it("adds a projection chat with no owner only while the list holds no row under its id", () => {
    const ownerless = {
      ...chatProjection(CHAT, "Fix the build"),
      userId: null,
    };
    const without = store({ rows: [], chats: [ownerless] }).store.getState();
    const withRow = store({
      rows: [row("owner-1", "pub-1")],
      chats: [ownerless],
    }).store.getState();

    expect(
      listedChatRows(without.chatRecordRefs.byKey, without.chats.byId, [
        chatRecord(ownerless),
      ]).map((r) => r.ownerUserId),
    ).toEqual([null]);
    expect(
      listedChatRows(withRow.chatRecordRefs.byKey, withRow.chats.byId, [
        chatRecord(ownerless),
      ]).map((r) => r.ownerUserId),
    ).toEqual(["owner-1"]);
  });
});

describe("legacyWinnerAt", () => {
  const winner = (chat: ChatProjection): boolean =>
    legacyWinnerAt({
      state: store({ rows: [], chats: [chat] }).store.getState(),
      text: CHAT,
      chatId: CHAT,
      roleClaimsEnabled: true,
    });

  it("names the chat the text stands for, until the host is converting it", () => {
    const chat = chatProjection(CHAT, "Fix the build");

    expect(winner(chat)).toBe(true);
    expect(winner({ ...chat, pendingMove: true })).toBe(false);
  });
});

describe("a ready list row over a projection chat the host is converting", () => {
  const OWNER = "owner-1";
  const state = (projectionPending: boolean) =>
    store({
      rows: [row(OWNER, "pub-1")],
      chats: [
        {
          ...chatProjection(CHAT, "Fix the build"),
          userId: OWNER,
          pendingMove: projectionPending,
        },
      ],
    }).store.getState();

  it("is no legacy winner, and is one while the projection is ready", () => {
    const winner = (projectionPending: boolean): boolean =>
      legacyWinnerAt({
        state: state(projectionPending),
        text: CHAT,
        chatId: CHAT,
        roleClaimsEnabled: true,
      });

    expect(winner(false)).toBe(true);
    expect(winner(true)).toBe(false);
  });

  it("collides for the agent at its address, and is the same while the projection is ready", () => {
    const agent = referencedAgent({
      taskId: OPEN_TASK_ID,
      chatId: CHAT,
      ownerUserId: OWNER,
      ownerHostId: HOST_ID,
      publicId: "pub-1",
    });

    expect(listedAgentMatch(state(false), agent, HOST_ID)).toBe("same");
    expect(listedAgentMatch(state(true), agent, HOST_ID)).toBe("collides");
  });
});

describe("listedChatAtClick", () => {
  const OWNER = "owner-1";
  const click = (
    handle: OpenEpicStoreHandle,
    chip: ListedChatRow,
    askedText: string,
  ) =>
    listedChatAtClick({
      state: handle.store.getState(),
      epicId: OPEN_TASK_ID,
      drawn: chip,
      askedText,
    });

  describe("a chip drawn from an owned row", () => {
    it("keeps the drawn address and public id, though the row now states another", () => {
      const handle = store({ rows: [row(OWNER, "pub-new")], chats: [] });

      expect(click(handle, drawn(OWNER, "pub-drawn"), "pub-drawn")).toEqual({
        kind: "owned",
        shown: {
          identity: { taskId: OPEN_TASK_ID, chatId: CHAT, ownerUserId: OWNER },
          ownerHostId: HOST_ID,
          publicId: "pub-drawn",
          title: "Fix the build",
        },
      });
    });

    it("is gone when the row is no longer listed under that owner", () => {
      const other = store({ rows: [row("owner-2", "pub-2")], chats: [] });
      const none = store({ rows: [], chats: [] });

      expect(click(other, drawn(OWNER, "pub"), CHAT)).toEqual({ kind: "gone" });
      expect(click(none, drawn(OWNER, "pub"), CHAT)).toEqual({ kind: "gone" });
    });

    it("is gone when the row is served from another host now", () => {
      const handle = store({
        rows: [{ ...row(OWNER, "pub"), originHostId: "host-other" }],
        chats: [],
      });

      expect(click(handle, drawn(OWNER, "pub"), CHAT)).toEqual({
        kind: "gone",
      });
    });

    it("is gone, and never ownerless, when the chat lost its owner since", () => {
      const handle = store({
        rows: [],
        chats: [{ ...chatProjection(CHAT, "Fix the build"), userId: null }],
      });

      expect(click(handle, drawn(OWNER, "pub"), CHAT)).toEqual({
        kind: "gone",
      });
    });
  });

  describe("once the row is being converted from a terminal agent", () => {
    const converting = (userId: string | null): ChatProjection => ({
      ...chatProjection(CHAT, "Fix the build"),
      userId,
      pendingMove: true,
    });

    it("is gone for a chip drawn from an owned row, whether the list or the projection holds it", () => {
      const listed = store({
        rows: [{ ...row(OWNER, "pub"), pendingMove: true }],
        chats: [],
      });
      const projected = store({ rows: [], chats: [converting(OWNER)] });

      expect(click(listed, drawn(OWNER, "pub"), CHAT)).toEqual({
        kind: "gone",
      });
      expect(click(projected, drawn(OWNER, "pub"), CHAT)).toEqual({
        kind: "gone",
      });
    });

    it("is gone for a chip drawn from a row with no owner, whose one owned row is converting", () => {
      const handle = store({
        rows: [{ ...row(OWNER, "pub"), pendingMove: true }],
        chats: [],
      });

      expect(click(handle, drawn(null, undefined), CHAT)).toEqual({
        kind: "gone",
      });
    });

    it("is gone for a chip drawn from a row with no owner, whose chat has none and is converting", () => {
      const handle = store({ rows: [], chats: [converting(null)] });

      expect(click(handle, drawn(null, undefined), CHAT)).toEqual({
        kind: "gone",
      });
    });
  });

  describe("a chip drawn from a row with no owner", () => {
    const ownerless = (): ChatProjection => ({
      ...chatProjection(CHAT, "Fix the build"),
      userId: null,
    });

    it("opens directly while the chat has no owner and its storage id starts with the text", () => {
      const handle = store({ rows: [], chats: [ownerless()] });

      expect(click(handle, drawn(null, undefined), CHAT)).toEqual({
        kind: "ownerless",
      });
      expect(click(handle, drawn(null, undefined), CHAT.slice(0, 8))).toEqual({
        kind: "ownerless",
      });
    });

    it("is gone when the text names its storage id in another letter case", () => {
      const handle = store({ rows: [], chats: [ownerless()] });

      expect(click(handle, drawn(null, undefined), CHAT.toUpperCase())).toEqual(
        {
          kind: "gone",
        },
      );
      expect(
        click(handle, drawn(null, undefined), CHAT.slice(0, 8).toUpperCase()),
      ).toEqual({ kind: "gone" });
    });

    it("is gone when its storage id does not start with the text", () => {
      const handle = store({ rows: [], chats: [ownerless()] });

      expect(click(handle, drawn(null, undefined), "other-text")).toEqual({
        kind: "gone",
      });
    });

    it("is checked by the one row its owner landed with, stating that row's public id", () => {
      const handle = store({ rows: [row(OWNER, "pub-1")], chats: [] });

      expect(click(handle, drawn(null, undefined), CHAT)).toMatchObject({
        kind: "owned",
        shown: {
          identity: { chatId: CHAT, ownerUserId: OWNER },
          publicId: "pub-1",
        },
      });
    });

    it("is gone when two owners hold the chat id, or no row is left", () => {
      const two = store({
        rows: [row(OWNER, "pub-1"), row("owner-2", "pub-2")],
        chats: [],
      });
      const none = store({ rows: [], chats: [] });

      expect(click(two, drawn(null, undefined), CHAT)).toEqual({
        kind: "gone",
      });
      expect(click(none, drawn(null, undefined), CHAT)).toEqual({
        kind: "gone",
      });
    });
  });
});
