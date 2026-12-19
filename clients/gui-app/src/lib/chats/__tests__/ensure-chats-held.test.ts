import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  attachChatLookupTransport,
  ensureChatParentsHeld,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
} from "./chat-lookup-fixture";

let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  host = createLookupHost(13, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
});

afterEach(() => {
  vi.useRealTimers();
  detach();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("reading chats by id", () => {
  it("sends nothing under whole coverage, and reads an id once the list holds only unarchived chats", async () => {
    session.store.setState({ chatListCoverage: "whole" });
    ensureChatsHeld(session.store, ["skipped"]);
    session.store.setState({ chatListCoverage: "unarchived" });

    ensureChatsHeld(session.store, ["read"]);

    await expect.poll(() => host.requests).toEqual([["read"]]);
  });

  it("holds an archived chat the host answers with a row", async () => {
    host.answer = () => ({
      kind: "rows",
      chats: [lookupRow("archived-chat", { archived: true, archivedAt: 5 })],
      absent: [],
      notChat: [],
    });

    ensureChatsHeld(session.store, ["archived-chat"]);

    await expect
      .poll(() => session.store.getState().chats.byId["archived-chat"])
      .toBeDefined();
  });

  it("records an id the host answers absent, and does not read it again", async () => {
    host.answer = allAbsent;
    ensureChatsHeld(session.store, ["gone"]);
    await expect
      .poll(() => session.store.getState().absentIds.has("gone"))
      .toBe(true);

    ensureChatsHeld(session.store, ["gone", "next"]);

    await expect.poll(() => host.requests).toEqual([["gone"], ["next"]]);
  });

  it("leaves ids unknown after the retries fail, and asks again only once the list answers again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = (ids) => {
      if (ids.includes("flaky")) throw lookupFailure("RPC_ERROR");
      return allAbsent(ids);
    };
    ensureChatsHeld(session.store, ["flaky"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([["flaky"], ["flaky"], ["flaky"]]);
    const state = session.store.getState();
    expect(state.chats.allIds).toEqual([]);
    expect(state.absentIds.size).toBe(0);
    expect(state.chatRecordListFailed).toBe(false);

    ensureChatsHeld(session.store, ["flaky", "control"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests.slice(3)).toEqual([["control"]]);

    session.store.setState({
      chatRecordListAnswerSequence: state.chatRecordListAnswerSequence + 1,
    });
    ensureChatsHeld(session.store, ["flaky"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests[4]).toEqual(["flaky"]);
  });

  it("follows the parents of the rows it read, and stops at a held row", async () => {
    session.store
      .getState()
      .applyChatRecords([lookupRow("held-root", {})], null);
    const rows = new Map([
      ["leaf", lookupRow("leaf", { parentChatId: "middle" })],
      ["middle", lookupRow("middle", { parentChatId: "upper" })],
      ["upper", lookupRow("upper", { parentChatId: "held-root" })],
    ]);
    host.answer = (ids) => ({
      kind: "rows",
      chats: ids.flatMap((id) => rows.get(id) ?? []),
      absent: [],
      notChat: [],
    });

    ensureChatsHeld(session.store, ["leaf"]);
    await expect
      .poll(() => host.requests)
      .toEqual([["leaf"], ["middle"], ["upper"]]);
    await expect
      .poll(() => session.store.getState().chats.byId.upper)
      .toBeDefined();
    ensureChatsHeld(session.store, ["control"]);

    await expect
      .poll(() => host.requests)
      .toEqual([["leaf"], ["middle"], ["upper"], ["control"]]);
  });

  it("asks again for a parent whose read failed once the list answers, only for an ask that names what started its walk", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = (ids) => {
      if (ids.includes("thread-root")) throw lookupFailure("RPC_ERROR");
      return {
        kind: "rows",
        chats: ids.map((id) =>
          lookupRow(
            id,
            id === "thread"
              ? { archived: true, archivedAt: 5, threadOf: "thread-root" }
              : {},
          ),
        ),
        absent: [],
        notChat: [],
      };
    };
    ensureChatsHeld(session.store, ["thread"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([
      ["thread"],
      ["thread-root"],
      ["thread-root"],
      ["thread-root"],
    ]);

    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });
    ensureChatsHeld(session.store, ["control"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests.slice(4)).toEqual([["control"]]);

    ensureChatsHeld(session.store, ["thread"]);
    await vi.advanceTimersByTimeAsync(0);

    expect(host.requests.slice(4)).toEqual([["control"], ["thread-root"]]);
  });

  it("does not carry a walk edge found in one epoch of the list into the next", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = (ids) => {
      if (ids.includes("shared-parent")) throw lookupFailure("RPC_ERROR");
      return {
        kind: "rows",
        chats: ids.map((id) =>
          lookupRow(id, {
            archived: true,
            archivedAt: 5,
            threadOf: "shared-parent",
          }),
        ),
        absent: [],
        notChat: [],
      };
    };
    ensureChatsHeld(session.store, ["first"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    session.store.getState().forgetAbsentChatIds();
    ensureChatsHeld(session.store, ["second"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([
      ["first"],
      ["shared-parent"],
      ["shared-parent"],
      ["shared-parent"],
      ["second"],
      ["shared-parent"],
      ["shared-parent"],
      ["shared-parent"],
    ]);
    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });

    ensureChatsHeld(session.store, ["first"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests).toHaveLength(8);
    ensureChatsHeld(session.store, ["second"]);
    await vi.advanceTimersByTimeAsync(0);

    expect(host.requests[8]).toEqual(["shared-parent"]);
  });

  it("reads a chain's id for the tile that is asked now, and not what lies above it for a tile no longer asked", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const chain = ["t2", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "x"];
    const rows = new Map(
      chain.map((id, index) => [
        id,
        lookupRow(id, {
          archived: true,
          archivedAt: 5,
          parentChatId: chain[index + 1] ?? "xp",
        }),
      ]),
    );
    rows.set(
      "t1",
      lookupRow("t1", { archived: true, archivedAt: 5, parentChatId: "x" }),
    );
    let xFails = true;
    host.answer = (ids) => {
      if (xFails && ids.includes("x")) throw lookupFailure("RPC_ERROR");
      return {
        kind: "rows",
        chats: ids.flatMap((id) => rows.get(id) ?? []),
        absent: [],
        notChat: [],
      };
    };
    ensureChatsHeld(session.store, ["t1"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([["t1"], ["x"], ["x"], ["x"]]);
    xFails = false;
    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });

    ensureChatsHeld(session.store, ["t2"]);
    await vi.waitFor(() => {
      expect(host.requests.at(-1)).toEqual(["x"]);
      expect(host.requests).toHaveLength(13);
    });
    await vi.advanceTimersByTimeAsync(31_000);

    expect(host.requests.slice(4)).toEqual([
      ["t2"],
      ["c1"],
      ["c2"],
      ["c3"],
      ["c4"],
      ["c5"],
      ["c6"],
      ["c7"],
      ["x"],
    ]);
  });

  it("does not let an ask the list's last answer ended stretch the levels of a later walk", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const chain = ["T", "c1", "c2", "c3", "c4", "c5", "H"];
    const rows = new Map([
      [
        "P",
        lookupRow("P", { archived: true, archivedAt: 5, parentChatId: "Q" }),
      ],
      [
        "Q",
        lookupRow("Q", { archived: true, archivedAt: 5, parentChatId: "R" }),
      ],
      ...chain.map(
        (id, index) =>
          [
            id,
            lookupRow(id, {
              archived: true,
              archivedAt: 5,
              parentChatId: chain[index + 1] ?? null,
            }),
          ] as const,
      ),
    ]);
    let qFails = true;
    host.answer = (ids) => {
      if (qFails && ids.includes("Q")) throw lookupFailure("RPC_ERROR");
      return {
        kind: "rows",
        chats: ids.flatMap((id) => rows.get(id) ?? []),
        absent: [],
        notChat: [],
      };
    };
    ensureChatsHeld(session.store, ["P"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    ensureChatsHeld(session.store, ["T"]);
    await vi.waitFor(() => {
      expect(host.requests.slice(4).flat()).toEqual(chain);
      expect(session.store.getState().chats.byId.H).toBeDefined();
    });
    qFails = false;
    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });

    ensureChatsHeld(session.store, ["T"]);
    ensureChatParentsHeld(session.store, [{ chatId: "H", parentId: "P" }]);
    await vi.waitFor(() => {
      expect(host.requests).toHaveLength(12);
    });
    await vi.advanceTimersByTimeAsync(31_000);

    expect(host.requests.slice(11)).toEqual([["Q"]]);
  });

  it("asks nothing for the parent of an archived chat a walk brought in once no caller wants that walk, though a stream write names it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = (ids) => {
      if (ids.includes("p")) throw lookupFailure("RPC_ERROR");
      const rows = new Map([
        [
          "t",
          lookupRow("t", { archived: true, archivedAt: 5, parentChatId: "x" }),
        ],
        [
          "x",
          lookupRow("x", { archived: true, archivedAt: 5, parentChatId: "p" }),
        ],
      ]);
      return {
        kind: "rows",
        chats: ids.flatMap((id) => rows.get(id) ?? []),
        absent: [],
        notChat: [],
      };
    };
    ensureChatsHeld(session.store, ["t"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([["t"], ["x"], ["p"], ["p"], ["p"]]);
    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });

    session.store.getState().applyChatRecordRefDelta(
      {
        kind: "upsert",
        epicId: session.store.getState().epicId,
        record: lookupRow("x", {
          archived: true,
          archivedAt: 5,
          parentChatId: "p",
        }),
      },
      LOOKUP_VIEWER,
    );

    ensureChatParentsHeld(session.store, [{ chatId: "x", parentId: "p" }]);
    await vi.advanceTimersByTimeAsync(31_000);

    expect(host.requests).toHaveLength(5);
  });

  it("asks for the parent of an unarchived chat a walk brought in once no caller wants that walk", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = (ids) => {
      if (ids.includes("p")) throw lookupFailure("RPC_ERROR");
      const rows = new Map([
        [
          "t",
          lookupRow("t", { archived: true, archivedAt: 5, parentChatId: "x" }),
        ],
        ["x", lookupRow("x", { parentChatId: "p" })],
      ]);
      return {
        kind: "rows",
        chats: ids.flatMap((id) => rows.get(id) ?? []),
        absent: [],
        notChat: [],
      };
    };
    ensureChatsHeld(session.store, ["t"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([["t"], ["x"], ["p"], ["p"], ["p"]]);
    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });

    ensureChatParentsHeld(session.store, [{ chatId: "x", parentId: "p" }]);
    await vi.advanceTimersByTimeAsync(0);

    expect(host.requests.slice(5)).toEqual([["p"]]);
  });

  it("asks for the unresolved parent of a listed held chat at once", async () => {
    session.store
      .getState()
      .applyChatRecords([lookupRow("listed", { parentChatId: "q" })], null);
    host.answer = allAbsent;

    ensureChatParentsHeld(session.store, [{ chatId: "listed", parentId: "q" }]);

    await expect.poll(() => host.requests).toEqual([["q"]]);
  });

  it("reads an id again that was settled as not a chat, once it has been held and then dropped", async () => {
    host.answer = () => ({
      kind: "rows",
      chats: [],
      absent: [],
      notChat: ["x"],
    });
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => host.requests).toEqual([["x"]]);
    await expect.poll(() => host.queryClient.isFetching()).toBe(0);
    const { applyChatRecords, peekChatIngestSeq } = session.store.getState();
    applyChatRecords([lookupRow("x", {})], null);
    ensureChatsHeld(session.store, ["x"]);
    applyChatRecords([lookupRow("other", {})], peekChatIngestSeq());
    expect(Object.hasOwn(session.store.getState().chats.byId, "x")).toBe(false);
    host.answer = allAbsent;

    ensureChatsHeld(session.store, ["x"]);

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("holds a row whose chat id is __proto__ as an entry of its own, once a list has answered", async () => {
    session.store
      .getState()
      .applyChatRecords([lookupRow("listed", { title: "Listed" })], null);
    host.answer = (ids) => ({
      kind: "rows",
      chats: ids.map((id) => lookupRow(id, { title: "Proto" })),
      absent: [],
      notChat: [],
    });

    ensureChatsHeld(session.store, ["__proto__"]);

    await expect
      .poll(() =>
        Object.hasOwn(session.store.getState().chats.byId, "__proto__"),
      )
      .toBe(true);
    expect(
      Object.entries(session.store.getState().chats.byId).map(([id, chat]) => [
        id,
        chat.title,
      ]),
    ).toEqual([
      ["listed", "Listed"],
      ["__proto__", "Proto"],
    ]);
  });

  it("stops a walk that comes back to an id it already answered", async () => {
    const rows = new Map([
      ["first", lookupRow("first", { parentChatId: "second" })],
      ["second", lookupRow("second", { parentChatId: "first" })],
    ]);
    host.answer = (ids) => ({
      kind: "rows",
      chats: ids.flatMap((id) => rows.get(id) ?? []),
      absent: [],
      notChat: [],
    });

    ensureChatsHeld(session.store, ["first"]);
    await expect.poll(() => host.requests).toEqual([["first"], ["second"]]);
    await expect
      .poll(() => session.store.getState().chats.byId.second)
      .toBeDefined();
    ensureChatsHeld(session.store, ["control"]);

    await expect
      .poll(() => host.requests)
      .toEqual([["first"], ["second"], ["control"]]);
  });

  it("holds the chat rows of a batch with a terminal id, records nothing for the terminal, and does not read it again", async () => {
    const chatIds = Array.from(
      { length: 49 },
      (_, index) => `chat-${String(index).padStart(2, "0")}`,
    );
    host.answer = () => ({
      kind: "rows",
      chats: chatIds.map((id) => lookupRow(id, {})),
      absent: [],
      notChat: ["terminal-1"],
    });
    ensureChatsHeld(session.store, [...chatIds, "terminal-1"]);
    await expect
      .poll(() => session.store.getState().chats.allIds.length)
      .toBe(49);

    ensureChatsHeld(session.store, ["terminal-1", "control"]);

    await expect.poll(() => host.requests.at(-1)).toEqual(["control"]);
    expect(host.requests).toHaveLength(2);
    expect(session.store.getState().absentIds.has("terminal-1")).toBe(false);
  });

  describe("an id whose visible winner is not a chat", () => {
    async function settleAsNotChat(): Promise<void> {
      host.answer = () => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: ["terminal-1"],
      });
      ensureChatsHeld(session.store, ["terminal-1"]);
      await expect.poll(() => host.requests).toEqual([["terminal-1"]]);
    }

    it("is read again, and its row held, once a stream change moves what the task lists for it", async () => {
      await settleAsNotChat();
      host.answer = () => ({
        kind: "rows",
        chats: [lookupRow("terminal-1", { title: "Now a chat" })],
        absent: [],
        notChat: [],
      });

      session.store.getState().applyChatRecordRefDelta(
        {
          kind: "upsert",
          epicId: session.store.getState().epicId,
          record: lookupRow("terminal-1", { pendingMove: false }),
        },
        LOOKUP_VIEWER,
      );
      ensureChatsHeld(session.store, ["terminal-1"]);

      await expect
        .poll(() => session.store.getState().chats.byId["terminal-1"]?.title)
        .toBe("Now a chat");
      expect(host.requests).toEqual([["terminal-1"], ["terminal-1"]]);
    });

    it("is not read again by snapshots that say nothing about it", async () => {
      await settleAsNotChat();
      const before = session.store.getState().chatRecordSnapshotSequence;

      for (const sequence of [1, 2, 3]) {
        session.store.getState().applyChatRecordRefs(
          [
            {
              chatId: `other-${String(sequence)}`,
              ownerUserId: LOOKUP_VIEWER,
              originHostId: "host-1",
              title: "Other",
              publicId: null,
              pendingMove: false,
            },
          ],
          null,
          true,
          LOOKUP_VIEWER,
        );
        session.store
          .getState()
          .recordChatPublicationRedirectRevision(null, false, sequence, [
            `other-${String(sequence)}`,
          ]);
      }
      expect(
        session.store.getState().chatRecordSnapshotSequence,
      ).toBeGreaterThan(before);
      ensureChatsHeld(session.store, ["terminal-1", "control"]);

      await expect.poll(() => host.requests.at(-1)).toEqual(["control"]);
      expect(host.requests).toHaveLength(2);
    });
  });

  it.each([
    [
      "an omitted id",
      () => ({
        kind: "rows" as const,
        chats: [lookupRow("first", {})],
        absent: [],
        notChat: [],
      }),
    ],
    [
      "an id nobody asked for",
      () => ({
        kind: "rows" as const,
        chats: [lookupRow("first", {})],
        absent: ["second", "stranger"],
        notChat: [],
      }),
    ],
    [
      "a duplicated row",
      () => ({
        kind: "rows" as const,
        chats: [lookupRow("first", {}), lookupRow("first", {})],
        absent: ["second"],
        notChat: [],
      }),
    ],
  ])(
    "applies nothing from a reply with %s, and does not ask for them again",
    async (_title, reply) => {
      host.answer = reply;
      ensureChatsHeld(session.store, ["first", "second"]);
      await expect.poll(() => host.requests).toHaveLength(1);

      ensureChatsHeld(session.store, ["first", "second", "control"]);

      await expect.poll(() => host.requests.at(-1)).toEqual(["control"]);
      const state = session.store.getState();
      expect(state.chats.allIds).toEqual([]);
      expect(state.absentIds.size).toBe(0);
    },
  );

  it("sends nothing to a host below the minor that serves reads by id", async () => {
    recordNegotiatedHostManifest(host.hostId, {
      "epic.listChatRecords": { major: 1, minor: 12 },
    });
    ensureChatsHeld(session.store, ["dropped"]);
    // The pump was queued before this continuation, so it has run.
    await Promise.resolve();
    recordNegotiatedHostManifest(host.hostId, {
      "epic.listChatRecords": { major: 1, minor: 13 },
    });

    ensureChatsHeld(session.store, ["read"]);

    await expect.poll(() => host.requests).toEqual([["read"]]);
  });

  it("sends at most 50 ids a request, one request at a time", async () => {
    const ids = Array.from(
      { length: 120 },
      (_, index) => `many-${String(index).padStart(3, "0")}`,
    );
    let active = 0;
    let mostActive = 0;
    const release: Array<() => void> = [];
    host.answer = (asked) => {
      active += 1;
      mostActive = Math.max(mostActive, active);
      return new Promise((resolve) => {
        release.push(() => {
          active -= 1;
          resolve(allAbsent(asked));
        });
      });
    };

    ensureChatsHeld(session.store, ids);
    for (let sent = 1; sent <= 3; sent += 1) {
      await expect.poll(() => release.length).toBe(sent);
      release[sent - 1]();
    }

    await expect.poll(() => session.store.getState().absentIds.size).toBe(120);
    expect(host.requests.map((request) => request.length)).toEqual([
      50, 50, 20,
    ]);
    expect(mostActive).toBe(1);
  });
});
