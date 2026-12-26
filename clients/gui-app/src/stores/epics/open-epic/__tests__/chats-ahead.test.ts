/**
 * The task's chats as the stream of a drawn chat brought them, shown until the
 * task's own list of them is in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { taskChatRole } from "@/components/task-bots/chat-rows";
import type { OpenChatRows } from "@/providers/open-chat-rows-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpeningTaskChats } from "@/stores/chats/opening-transcript";
import {
  chatsAheadOf,
  type ChatRowsAhead,
  type ChatsAheadSource,
} from "../chats-ahead";
import type { ChatRecordSnapshotWrite, OpenEpicState } from "../store";
import {
  chatRowAhead,
  listedChatRecord,
  listChatRecords,
  silentLaneFactories,
} from "../test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "../test-support/open-store-for-test";
import { showsTask } from "../task-reload";

const EPIC = "epic-ahead";
const VIEWER = "viewer-a";
const HOST = "host-1";
type AheadRow = ChatRowsAhead[number];

function listed(chatId: string, title: string) {
  return listedChatRecord({
    chatId,
    title,
    parentChatId: null,
    ownerUserId: VIEWER,
    originHostId: HOST,
    docResident: false,
  });
}

function row(chatId: string, patch: Partial<AheadRow>): AheadRow {
  return chatRowAhead(listed(chatId, `Saved ${chatId}`), patch);
}

function ofTask(rows: ChatRowsAhead): OpenChatRows {
  const ahead = chatsAheadOf(rows, true, VIEWER, HOST);
  if (ahead === null) throw new Error("the rows are the viewer's own");
  return ahead;
}

/** The stream that brought some chats, and what the computer says on it later. */
interface BringingStream {
  readonly source: ChatsAheadSource;
  readonly freeze: () => void;
  readonly end: () => void;
  readonly lose: () => void;
}

function streamOf(): BringingStream {
  const word = createStore<OpeningTaskChats["word"]>(() => "open");
  return {
    source: { word: word.getState, subscribe: word.subscribe },
    freeze: () => word.setState("frozen", true),
    end: () => word.setState("ended", true),
    lose: () => word.setState("lost", true),
  };
}

const BOT = row("bot", {});
const OTHER = row("other", {});

describe("chats shown ahead of the task's list", () => {
  let opened: OpenedStoreForTest;
  const state = (): OpenEpicState => opened.store.getState();

  function signIn(userId: string): void {
    useAuthStore.setState({
      profile: { userId, userName: userId, email: `${userId}@example.com` },
    });
  }

  beforeEach(() => {
    signIn(VIEWER);
    opened = openStoreForTest({
      epicId: EPIC,
      userId: VIEWER,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
  });

  afterEach(() => {
    opened.dispose();
  });

  /** The chats as they are drawn, by id and name. */
  function drawn(): ReadonlyArray<string> | null {
    const ahead = state().chatsAhead?.at(0);
    if (ahead === undefined) return null;
    const { chats } = ahead.read(state());
    return chats.allIds.map((id) => chats.byId[id].title).toSorted();
  }

  it("are drawn, and nothing that acts on a chat finds them", () => {
    const { source } = streamOf();
    state().showChatsAhead(ofTask([BOT, OTHER]), source);

    expect(drawn()).toEqual(["Saved bot", "Saved other"]);
    expect(state().chats.allIds).toEqual([]);
    expect(state().chatRecordListAuthoritative).toBe(false);
  });

  it("say what each of them is, by themselves", () => {
    const thread = row("thread", {
      chatKind: "thread",
      threadOf: "bot",
      parentChatId: "bot",
      parentKind: "chat",
    });
    const seen = ofTask([BOT, thread]).read(state());

    expect(taskChatRole(seen, "bot")).toBe("bot");
    expect(taskChatRole(seen, "thread")).toBe("thread");
  });

  it("say who started one of them", () => {
    const ahead = ofTask([row("bot", { starterUserId: "someone" })]);
    expect(Object.values(ahead.read(state()).chatRecordStarters)).toEqual([
      "someone",
    ]);
  });

  it.each([
    ["somebody else's chat", { ownerUserId: "viewer-b" }],
    ["a chat of another computer", { originHostId: "host-2" }],
  ])("are none where one of them is %s", (_, patch) => {
    expect(
      chatsAheadOf([BOT, row("other", patch)], true, VIEWER, HOST),
    ).toBeNull();
  });

  it("say that they are all of them only where they are", () => {
    const one = chatsAheadOf(
      [row("thread", { threadOf: "bot" })],
      false,
      VIEWER,
      HOST,
    );
    const seen = one?.read(state());

    expect(seen?.chats.allIds).toEqual(["thread"]);
    expect(seen?.chatRecordListAuthoritative).toBe(false);
    expect(ofTask([BOT]).read(state()).chatRecordListAuthoritative).toBe(true);
  });

  it("are none before the app knows who is signed in", () => {
    expect(chatsAheadOf([BOT], true, null, HOST)).toBeNull();
  });

  describe("beside what the task already holds", () => {
    beforeEach(() => {
      state().showChatsAhead(ofTask([BOT, OTHER]), streamOf().source);
    });

    it("leave a chat as the task has it", () => {
      state().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC,
          record: {
            ...listed("bot", "New name"),
            publicId: null,
            ownerEpoch: 0,
          },
        },
      ]);
      expect(state().chats.allIds).toEqual(["bot"]);
      expect(drawn()).toEqual(["New name", "Saved other"]);
    });

    it("leave out a chat the task took back", () => {
      state().applyChatRecordDeltas([
        {
          kind: "remove",
          epicId: EPIC,
          chatId: "other",
          ownerUserId: VIEWER,
          originHostId: HOST,
          ownerEpoch: 0,
          reason: "deleted",
        },
      ]);
      expect(drawn()).toEqual(["Saved bot"]);
    });
  });

  describe("with two streams", () => {
    const first = [BOT];
    const second = [BOT, OTHER];

    it("are the first one's until that ends, then the second one's", () => {
      const [a, b] = [streamOf(), streamOf()];
      state().showChatsAhead(ofTask(first), a.source);
      state().showChatsAhead(ofTask(second), b.source);
      expect(drawn()).toEqual(["Saved bot"]);

      a.end();
      expect(drawn()).toEqual(["Saved bot", "Saved other"]);
      b.end();
      expect(drawn()).toBeNull();
    });

    it("stay the first one's when the second ends", () => {
      const [a, b] = [streamOf(), streamOf()];
      state().showChatsAhead(ofTask(first), a.source);
      state().showChatsAhead(ofTask(second), b.source);

      b.end();
      expect(drawn()).toEqual(["Saved bot"]);
    });

    it("are not shown twice, nor once the stream has ended", () => {
      const a = streamOf();
      state().showChatsAhead(ofTask(first), a.source);
      state().showChatsAhead(ofTask(first), a.source);
      expect(state().chatsAhead).toHaveLength(1);

      a.end();
      state().showChatsAhead(ofTask(first), a.source);
      expect(state().chatsAhead).toEqual([]);
    });

    it("are not added from a frozen stream", () => {
      const [a, b] = [streamOf(), streamOf()];
      b.freeze();
      state().showChatsAhead(ofTask(second), b.source);
      expect(drawn()).toBeNull();

      state().showChatsAhead(ofTask(first), a.source);
      a.freeze();
      state().showChatsAhead(ofTask(first), a.source);
      expect(drawn()).toEqual(["Saved bot"]);
    });
  });

  describe("say whether the viewer is alone in the task", () => {
    const alone = () => state().aloneInTask;

    it("no, before any came", () => {
      expect(alone()).toBe(false);
    });

    it("yes, also once the list is in, until their stream ends", () => {
      const a = streamOf();
      state().showChatsAhead(ofTask([BOT]), a.source);
      expect(alone()).toBe(true);

      listChatRecords(opened, [listed("bot", "Listed")]);
      expect(state().chatsAhead).toBeNull();
      expect(alone()).toBe(true);

      a.end();
      expect(alone()).toBe(false);
    });

    it("not from a frozen stream, whose chats are still drawn", () => {
      const a = streamOf();
      state().showChatsAhead(ofTask([BOT]), a.source);
      a.freeze();

      expect(alone()).toBe(false);
      expect(drawn()).toEqual(["Saved bot"]);
    });

    it("yes while one of two streams says so", () => {
      const [a, b] = [streamOf(), streamOf()];
      state().showChatsAhead(ofTask([BOT]), a.source);
      state().showChatsAhead(ofTask([BOT, OTHER]), b.source);

      a.freeze();
      expect(alone()).toBe(true);
      b.end();
      expect(alone()).toBe(false);
    });

    it("once the list is in, not before it was drawn", () => {
      listChatRecords(opened, [listed("bot", "Listed")]);
      state().showChatsAhead(ofTask([BOT]), streamOf().source);
      expect(alone()).toBe(false);
    });
  });

  describe("take the whole task off the screen with them", () => {
    let a: BringingStream;
    let b: BringingStream;
    const shown = () => showsTask(state());

    beforeEach(() => {
      opened.store.setState({ snapshotLoaded: true });
      [a, b] = [streamOf(), streamOf()];
      state().showChatsAhead(ofTask([BOT]), a.source);
      state().showChatsAhead(ofTask([BOT, OTHER]), b.source);
      expect(shown()).toBe(true);
    });

    it("once the computer takes one of them back, until the list is in", () => {
      const seen: Array<readonly [boolean, number | undefined]> = [];
      opened.store.subscribe((next) => {
        seen.push([showsTask(next), next.chatsAhead?.length]);
      });

      a.end();
      expect(seen).toEqual([[false, 1]]);
      b.end();
      expect(shown()).toBe(false);

      seen.length = 0;
      listChatRecords(opened, [listed("bot", "Listed")]);
      expect(seen.at(-1)).toEqual([true, undefined]);
      state().applyChatRecordDeltas([]);
      expect(shown()).toBe(true);
    });

    it("until the list has failed", () => {
      a.end();
      state().setChatRecordListFailed(true);
      expect(shown()).toBe(true);
    });

    it("for good where the viewer lost access", () => {
      a.end();
      opened.store.setState({ accessLost: true });
      expect(shown()).toBe(false);
    });

    it("not when their stream is only lost, or nothing is added any more", () => {
      a.freeze();
      expect(shown()).toBe(true);
      a.lose();
      b.lose();
      expect(drawn()).toBeNull();
      expect(shown()).toBe(true);
    });

    it("not once the list is in", () => {
      listChatRecords(opened, [listed("bot", "Listed")]);
      a.end();
      expect(shown()).toBe(true);
    });
  });

  describe("go for good", () => {
    let a: BringingStream;

    beforeEach(() => {
      a = streamOf();
      state().showChatsAhead(ofTask([BOT, OTHER]), a.source);
    });

    /** Nothing is drawn, nothing more is taken, and a late end changes nothing. */
    function expectNoneAnyMore(): void {
      expect(state().chatsAhead).toBeNull();
      state().showChatsAhead(ofTask([row("late", {})]), streamOf().source);
      a.end();
      expect(state().chatsAhead).toBeNull();
    }

    it("when the list is in, in the write that brings it", () => {
      const ahead = state().chatsAhead?.at(0);
      const seen = new Set<string>();
      opened.store.subscribe((next) => {
        seen.add((ahead?.read(next) ?? next).chats.allIds.join(" "));
      });

      const rows: ChatRecordSnapshotWrite["rows"] = [listed("bot", "Listed")];
      listChatRecords(opened, rows);

      expect(state().chats.allIds).toEqual(["bot"]);
      expect([...seen]).toEqual(["other bot", "bot"]);
      expectNoneAnyMore();
    });

    /** Nor does anything say any more that the viewer is alone in the task. */
    function expectNothingSaid(): void {
      expect(state().aloneInTask).toBe(false);
      expectNoneAnyMore();
    }

    it("when the list has failed", () => {
      state().setChatRecordListFailed(true);
      expectNothingSaid();
    });

    it("when the viewer lost access, also after the list was in", () => {
      listChatRecords(opened, [listed("bot", "Listed")]);
      opened.store.setState({ accessLost: true });
      expectNothingSaid();
    });

    it("when somebody else is signed in, also after the first one is back", () => {
      signIn("viewer-b");
      expect(state().chatsAhead).toBeNull();
      signIn(VIEWER);
      expectNothingSaid();
    });

    it("when nobody is signed in", () => {
      useAuthStore.setState({ profile: null });
      expectNothingSaid();
    });

    it.each(["dispose", "detachTransport"] as const)("at %s", (end) => {
      opened[end]();
      expectNothingSaid();
    });
  });

  it("are drawn as they were for each of those that read the task differently", () => {
    const ahead = ofTask([BOT]);
    const views = [
      state(),
      { ...state(), chats: ofTask([OTHER]).read(state()).chats },
    ];
    const drawnBefore = views.map(ahead.read);

    expect(drawnBefore.map(({ chats }) => chats.allIds)).toEqual([
      ["bot"],
      ["bot", "other"],
    ]);
    views.forEach((view, at) => {
      expect(ahead.read(view)).toBe(drawnBefore[at]);
    });
  });

  it("keep what is drawn as it is while nothing in it changes", () => {
    const ahead = ofTask([BOT, OTHER]);
    const before = ahead.read(state());
    const changed = vi.fn<() => void>();
    opened.store.subscribe(changed);
    state().setLastFocusedThreadId("thread-1");

    expect(changed).toHaveBeenCalledOnce();
    expect(ahead.read(state()).chats).toBe(before.chats);
    expect(ahead.read(state()).chatRecordStarters).toBe(
      before.chatRecordStarters,
    );
  });
});
