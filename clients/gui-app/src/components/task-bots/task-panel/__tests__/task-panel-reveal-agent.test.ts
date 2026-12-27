import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  chatRow,
  revealableTaskChat,
  taskPanelChatList,
  type PanelRowRef,
} from "../../chat-rows";
import {
  revealChatInTaskPanel,
  revealedPanelRowOf,
} from "../task-panel-reveal";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";

const viewport = vi.hoisted(() => ({ mobile: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return { ...actual, isMobileViewport: () => viewport.mobile };
});

/**
 * Which task panel list has a row for a chat, and where "Reveal in sidebar"
 * on a chat's tile lands: a bot is in Bots and a thread in Threads; no list
 * has a row for a worker or any other chat, so a reveal for one does nothing.
 */

const EPIC_ID = "epic-reveal-agent";
const ME = "user-me";
const OTHER = "user-other";
const TAB = "tab-reveal";

function warm(): void {
  warmEpic(EPIC_ID, [
    chatProjection("bot-1", { chatKind: "bot", createdAt: 1 }),
    chatProjection("bot-gone", {
      chatKind: "bot",
      createdAt: 2,
      archivedAt: 9,
    }),
    chatProjection("thread-1", {
      chatKind: "thread",
      threadOf: "bot-1",
      userId: ME,
      createdAt: 3,
    }),
    chatProjection("thread-not-started", {
      chatKind: "thread",
      threadOf: "bot-1",
      userId: OTHER,
      ownedByViewer: false,
      createdAt: 7,
    }),
    // Owned by the person, started by another: not one of theirs.
    chatProjection("thread-started-by-other", {
      chatKind: "thread",
      threadOf: "bot-1",
      userId: ME,
      createdAt: 8,
    }),
    // Threads lists a thread with an empty title as New thread.
    chatProjection("thread-blank", {
      chatKind: "thread",
      threadOf: "bot-1",
      userId: ME,
      title: "",
      createdAt: 10,
    }),
    chatProjection("thread-anchored", {
      chatKind: "thread",
      threadOf: "bot-1",
      userId: ME,
      title: "",
      anchorMessageId: "message-1",
      createdAt: 11,
    }),
    // Bots lists a thread only once someone has written in it.
    chatProjection("thread-never-written", {
      chatKind: "thread",
      threadOf: "bot-1",
      userId: ME,
      firstMessageAt: null,
      createdAt: 17,
    }),
    chatProjection("thread-written", {
      chatKind: "thread",
      threadOf: "bot-1",
      userId: ME,
      firstMessageAt: 4,
      createdAt: 18,
    }),
    // A bot the host is still moving lists nowhere, so its thread has no row.
    chatProjection("bot-moving", {
      chatKind: "bot",
      pendingMove: true,
      createdAt: 12,
    }),
    chatProjection("thread-of-moving", {
      chatKind: "thread",
      threadOf: "bot-moving",
      userId: ME,
      createdAt: 13,
    }),
    // Corrupt thread parents: self-pointing and mutually-pointing loops.
    chatProjection("thread-self", {
      chatKind: "thread",
      threadOf: "thread-self",
      userId: ME,
      createdAt: 14,
    }),
    chatProjection("thread-loop-a", {
      chatKind: "thread",
      threadOf: "thread-loop-b",
      userId: ME,
      createdAt: 15,
    }),
    chatProjection("thread-loop-b", {
      chatKind: "thread",
      threadOf: "thread-loop-a",
      userId: ME,
      createdAt: 16,
    }),
    chatProjection("agent-1", {
      chatKind: "agent",
      parentId: "bot-1",
      createdAt: 4,
    }),
    chatProjection("worker-with-thread", {
      chatKind: "agent",
      parentId: "bot-1",
      createdAt: 19,
    }),
    chatProjection("thread-under-worker", {
      chatKind: "thread",
      threadOf: "worker-with-thread",
      userId: ME,
      firstMessageAt: null,
      createdAt: 20,
    }),
    chatProjection("agent-of-gone", {
      chatKind: "agent",
      parentId: "bot-gone",
      createdAt: 5,
    }),
    chatProjection("agent-archived", {
      chatKind: "agent",
      parentId: "bot-1",
      createdAt: 6,
      archivedAt: 20,
    }),
  ]);
  handleOf().store.setState({
    chatRecordStarters: {
      [chatRecordKey(ME, "host-a", "thread-1")]: ME,
      [chatRecordKey(OTHER, "host-a", "thread-not-started")]: OTHER,
      [chatRecordKey(ME, "host-a", "thread-started-by-other")]: OTHER,
      [chatRecordKey(ME, "host-a", "thread-blank")]: ME,
      [chatRecordKey(ME, "host-a", "thread-anchored")]: ME,
      [chatRecordKey(ME, "host-a", "thread-never-written")]: ME,
      [chatRecordKey(ME, "host-a", "thread-written")]: ME,
      [chatRecordKey(ME, "host-a", "thread-under-worker")]: ME,
      [chatRecordKey(ME, "host-a", "thread-of-moving")]: ME,
      [chatRecordKey(ME, "host-a", "thread-self")]: ME,
      [chatRecordKey(ME, "host-a", "thread-loop-a")]: ME,
      [chatRecordKey(ME, "host-a", "thread-loop-b")]: ME,
    },
  });
}

/** The chat migration's verdict that a chat is set aside, read as its powers. */
function setAside(chatId: string): void {
  // The verdict is the status lane's, which is the task's own computer.
  handleHostIds.set(handleOf(), "host-a");
  handleOf().store.setState({
    chatMigration: {
      generation: "generation-1",
      seq: 1,
      result: {
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [],
        setAsideChatIds: [{ ownerUserId: ME, chatId }],
        counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
      },
      lastFinished: null,
    },
  });
}

function switchOff(region: "railBots"): void {
  useLayoutStore.getState().setRegionValues(region, { shown: "hidden" });
}

function activePanel(): string | undefined {
  return useLeftPanelStore.getState().activePanelIdByTabId[TAB];
}

function handleOf() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return handle;
}

function rowOf(chatId: string): PanelRowRef {
  const handle = handleOf();
  const chat = chatRow(handle.store.getState().chats.byId, chatId);
  return {
    kind: "chat",
    id: chatId,
    hostId: chat?.hostId ?? handle.hostId,
    userId: chat?.userId ?? null,
    published: false,
  };
}

beforeEach(() => {
  useAuthStore.setState({
    profile: { userId: ME, userName: "Person", email: "person@example.com" },
  });
  warm();
  viewport.mobile = false;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useLeftPanelStore.setState({
    // Not the default panel, so a reveal that lands on Bots is a move.
    activePanelIdByTabId: { [TAB]: "artifacts" },
    mainCollapsedByTabId: {},
  });
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useSidebarNodeRevealStore.setState({
    requestsByViewTabId: {},
    visibleByViewTabId: {},
  });
});

afterEach(() => {
  coolAllEpics();
  useAuthStore.setState({ profile: null });
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
});

describe("taskPanelChatList", () => {
  it("is Agents for an agent, wherever it sits, and Bots and Threads for a bot and a thread", () => {
    const state = handleOf().store.getState();

    expect(taskPanelChatList(state, "agent-1")).toBe("agents");
    expect(taskPanelChatList(state, "agent-of-gone")).toBe("agents");
    expect(taskPanelChatList(state, "bot-1")).toBe("bots");
    expect(taskPanelChatList(state, "thread-1")).toBe("threads");
  });

  it("is none for a bot the host is still moving and for a thread under it", () => {
    const state = handleOf().store.getState();

    expect(taskPanelChatList(state, "bot-moving")).toBeNull();
    expect(taskPanelChatList(state, "thread-of-moving")).toBeNull();
  });

  it("lists and reveals a thread under its worker even before its first message", () => {
    const handle = handleOf();
    const state = handle.store.getState();
    const row = rowOf("thread-under-worker");

    expect(taskPanelChatList(state, "thread-under-worker")).toBe(
      "threads-of-workers",
    );
    expect(revealableTaskChat(state, row, handle.hostId, () => false)).toBe(
      true,
    );

    revealChatInTaskPanel(handle, TAB, row);

    expect(activePanel()).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("thread-under-worker");
  });

  it("is none for an archived agent, and for a chat the task does not hold", () => {
    const state = handleOf().store.getState();

    expect(taskPanelChatList(state, "agent-archived")).toBeNull();
    expect(taskPanelChatList(state, "no-such-chat")).toBeNull();
  });

  it("is none without recursing when a thread's parent is itself", () => {
    const state = handleOf().store.getState();

    expect(taskPanelChatList(state, "thread-self")).toBeNull();
  });

  it("is none without recursing when two threads point at each other", () => {
    const state = handleOf().store.getState();

    expect(taskPanelChatList(state, "thread-loop-a")).toBeNull();
    expect(taskPanelChatList(state, "thread-loop-b")).toBeNull();
  });
});

describe("revealableTaskChat", () => {
  it("accepts bots and threads, empty-titled ones too, without a threadsShown flag, rejecting workers and set-aside threads", () => {
    const handle = handleOf();
    const state = handle.store.getState();

    expect(
      revealableTaskChat(state, rowOf("bot-1"), handle.hostId, () => false),
    ).toBe(true);
    expect(
      revealableTaskChat(state, rowOf("thread-1"), handle.hostId, () => false),
    ).toBe(true);
    expect(
      revealableTaskChat(
        state,
        rowOf("thread-anchored"),
        handle.hostId,
        () => false,
      ),
    ).toBe(true);
    expect(
      revealableTaskChat(state, rowOf("thread-1"), handle.hostId, () => true),
    ).toBe(false);
    expect(
      revealableTaskChat(
        state,
        rowOf("thread-blank"),
        handle.hostId,
        () => false,
      ),
    ).toBe(true);
    expect(
      revealableTaskChat(state, rowOf("agent-1"), handle.hostId, () => false),
    ).toBe(false);
  });
});

describe("revealChatInTaskPanel on the desktop column", () => {
  it("opens the Bots panel for a bot and asks it to reveal the row", () => {
    useLeftPanelStore.getState().setMainCollapsed(TAB, true);

    revealChatInTaskPanel(handleOf(), TAB, rowOf("bot-1"));

    expect(activePanel()).toBe("bots");
    expect(useLeftPanelStore.getState().mainCollapsedByTabId[TAB]).toBe(false);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("bot-1");
  });

  it.each(["thread-not-started", "thread-started-by-other"])(
    "opens Bots for %s, switching its threads filter to all",
    (chatId) => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "mine");

      revealChatInTaskPanel(handleOf(), TAB, rowOf(chatId));

      expect(activePanel()).toBe("bots");
      expect(useTaskPanelStore.getState().threadFilterByTabId[TAB]).toBe("all");
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
      ).toMatchObject({
        nodeId: chatId,
        localChat: true,
      });
    },
  );

  it("opens Bots for a thread the person started, keeping the filter on mine", () => {
    useTaskPanelStore.getState().setThreadFilter(TAB, "mine");

    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-1"));

    expect(activePanel()).toBe("bots");
    expect(useTaskPanelStore.getState().threadFilterByTabId[TAB]).toBe("mine");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toMatchObject({
      nodeId: "thread-1",
      localChat: true,
    });
  });

  it("changes nothing for another owner's live chat tile that shares a local thread's id", () => {
    handleHostIds.set(handleOf(), "host-a");
    useTaskPanelStore.getState().setThreadFilter(TAB, "mine");
    const otherRow = revealedPanelRowOf({
      ...makeOpenableNodeRef({
        id: "thread-1",
        instanceId: "other-tile",
        type: "chat",
        name: "Other owner thread",
        hostId: "host-other",
      }),
      ownerUserId: OTHER,
    });
    if (otherRow === null) throw new Error("expected a PanelRowRef");

    expect(
      revealableTaskChat(
        handleOf().store.getState(),
        otherRow,
        handleOf().hostId,
        () => false,
      ),
    ).toBe(false);
    revealChatInTaskPanel(handleOf(), TAB, otherRow);

    expect(activePanel()).toBe("artifacts");
    expect(useTaskPanelStore.getState().threadFilterByTabId[TAB]).toBe("mine");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("refuses reveal for a thread whose parent bot has a different known owner, while allowing one on another host and a legacy null-authority thread", () => {
    coolAllEpics();
    warmEpic(EPIC_ID, [
      chatProjection("bot-owned", {
        chatKind: "bot",
        hostId: "host-a",
        userId: ME,
        createdAt: 1,
      }),
      chatProjection("thread-moved", {
        chatKind: "thread",
        threadOf: "bot-owned",
        hostId: "host-b",
        userId: ME,
        createdAt: 2,
      }),
      chatProjection("thread-wrong-owner", {
        chatKind: "thread",
        threadOf: "bot-owned",
        hostId: "host-a",
        userId: OTHER,
        createdAt: 3,
      }),
      chatProjection("thread-legacy", {
        chatKind: "thread",
        threadOf: "bot-owned",
        hostId: null,
        userId: null,
        createdAt: 4,
      }),
    ]);
    handleHostIds.set(handleOf(), "host-a");

    const revealable = (id: string) =>
      revealableTaskChat(
        handleOf().store.getState(),
        rowOf(id),
        handleOf().hostId,
        () => false,
      );
    const requested = () =>
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB];

    expect(revealable("thread-wrong-owner")).toBe(false);
    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-wrong-owner"));
    expect(activePanel()).toBe("artifacts");
    expect(requested()).toBeUndefined();

    for (const id of ["thread-moved", "thread-legacy"]) {
      expect(revealable(id)).toBe(true);
      revealChatInTaskPanel(handleOf(), TAB, rowOf(id));
      expect(activePanel()).toBe("bots");
      expect(requested()).toMatchObject({ nodeId: id, localChat: true });
    }
  });

  it("reveals a thread with an empty title and no anchor in Bots", () => {
    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-blank"));

    expect(activePanel()).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("thread-blank");
  });

  it("makes no request for a thread nobody has written in, and reveals one that has been written in", () => {
    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-never-written"));

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();

    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-written"));

    expect(activePanel()).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("thread-written");
  });

  it("makes no request for a thread whose bot the host is still moving", () => {
    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-of-moving"));

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it.each(["thread-self", "thread-loop-a", "thread-loop-b"])(
    "makes no request for %s when thread parents loop",
    (chatId) => {
      revealChatInTaskPanel(handleOf(), TAB, rowOf(chatId));

      expect(activePanel()).toBe("artifacts");
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
      ).toBeUndefined();
    },
  );

  it("makes no request for a set-aside thread, though it is titled", () => {
    setAside("thread-1");

    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-1"));

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("still reveals a set-aside bot in Bots", () => {
    setAside("bot-1");
    revealChatInTaskPanel(handleOf(), TAB, rowOf("bot-1"));
    expect(activePanel()).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toMatchObject({
      nodeId: "bot-1",
      localChat: true,
    });
  });

  it("reveals a thread with no title that branched from a message in Bots", () => {
    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-anchored"));

    expect(activePanel()).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("thread-anchored");
  });

  it.each(["agent-1", "agent-archived", "no-such-chat"])(
    "leaves the active panel and any reveal request as they were for %s, which no list holds",
    (chatId) => {
      revealChatInTaskPanel(handleOf(), TAB, rowOf(chatId));

      expect(activePanel()).toBe("artifacts");
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
      ).toBeUndefined();
    },
  );

  it("opens Bots for a bot even when a stored layout hides Bots, which is always on the rail", () => {
    switchOff("railBots");

    revealChatInTaskPanel(handleOf(), TAB, rowOf("bot-1"));

    expect(activePanel()).toBe("bots");
  });
});

describe("a reveal leaves the Bots filter as it was", () => {
  function chosenView() {
    return useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID];
  }

  beforeEach(() => {
    useLeftPanelStore.setState({
      chatArchiveVisibilityByEpicId: {
        [EPIC_ID]: CHAT_ARCHIVE_VISIBILITY.All,
      },
    });
  });

  afterEach(() => {
    useLeftPanelStore.setState({ chatArchiveVisibilityByEpicId: {} });
  });

  it.each([false, true])(
    "for a worker, an archived chat, a bot, and a thread (phone: %s)",
    (mobile) => {
      viewport.mobile = mobile;

      revealChatInTaskPanel(handleOf(), TAB, rowOf("agent-1"));
      revealChatInTaskPanel(handleOf(), TAB, rowOf("agent-archived"));
      revealChatInTaskPanel(handleOf(), TAB, rowOf("bot-1"));
      revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-1"));

      expect(chosenView()).toBe(CHAT_ARCHIVE_VISIBILITY.All);
    },
  );
});

describe("revealChatInTaskPanel on the phone's drawer", () => {
  beforeEach(() => {
    viewport.mobile = true;
  });

  it("shows the Bots panel, opens the panel, and asks it to reveal a bot's row", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
    useLeftPanelStore.getState().setMainCollapsed(TAB, true);

    revealChatInTaskPanel(handleOf(), TAB, rowOf("bot-1"));

    expect(activePanel()).toBe("bots");
    expect(useLeftPanelStore.getState().mainCollapsedByTabId[TAB]).toBe(false);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("bot-1");
  });

  it.each(["agent-1", "agent-archived"])(
    "moves nothing for %s, which no list holds",
    (chatId) => {
      useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
      useLeftPanelStore.getState().setMainCollapsed(TAB, true);

      revealChatInTaskPanel(handleOf(), TAB, rowOf(chatId));

      expect(activePanel()).toBe("artifacts");
      expect(useLeftPanelStore.getState().mainCollapsedByTabId[TAB]).toBe(true);
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
      ).toBeUndefined();
    },
  );

  it("reveals a thread in Bots, switching to All threads when someone else started it", () => {
    useTaskPanelStore.getState().setThreadFilter(TAB, "mine");

    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-started-by-other"));

    expect(activePanel()).toBe("bots");
    expect(useTaskPanelStore.getState().threadFilterByTabId[TAB]).toBe("all");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("thread-started-by-other");
  });

  it("reveals a thread with an empty title in Bots", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");

    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-blank"));

    expect(activePanel()).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("thread-blank");
  });

  it("makes no request for a thread whose bot the host is still moving", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");

    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-of-moving"));

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("makes no request for a set-aside thread", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
    setAside("thread-1");

    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-1"));

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("shows Bots for both a bot and a thread", () => {
    revealChatInTaskPanel(handleOf(), TAB, rowOf("bot-1"));
    expect(activePanel()).toBe("bots");

    useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
    revealChatInTaskPanel(handleOf(), TAB, rowOf("thread-1"));
    expect(activePanel()).toBe("bots");
  });
});
