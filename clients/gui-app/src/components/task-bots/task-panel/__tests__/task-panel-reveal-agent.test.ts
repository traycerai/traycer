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
import { taskPanelChatList } from "../../chat-rows";
import {
  revealChatInTaskPanel,
  revealSkillInTaskPanel,
} from "../task-panel-reveal";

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
    // Threads lists no thread with neither a title nor an anchor message.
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
      [chatRecordKey(ME, "thread-1")]: ME,
      [chatRecordKey(OTHER, "thread-not-started")]: OTHER,
      [chatRecordKey(ME, "thread-started-by-other")]: OTHER,
      [chatRecordKey(ME, "thread-blank")]: ME,
      [chatRecordKey(ME, "thread-anchored")]: ME,
      [chatRecordKey(ME, "thread-of-moving")]: ME,
      [chatRecordKey(ME, "thread-self")]: ME,
      [chatRecordKey(ME, "thread-loop-a")]: ME,
      [chatRecordKey(ME, "thread-loop-b")]: ME,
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
        exemptChatIds: [],
        uncheckedChatIds: [],
        setAsideChatIds: [{ ownerUserId: ME, chatId }],
        counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
      },
      lastFinished: null,
    },
  });
}

const SKILL_ARTIFACT_ID = "skill-artifact";

function addSkill(): void {
  handleOf().store.setState({
    artifacts: {
      allIds: [SKILL_ARTIFACT_ID],
      byId: {
        [SKILL_ARTIFACT_ID]: {
          id: SKILL_ARTIFACT_ID,
          kind: "spec",
          title: "SKILL",
          folderName: "SKILL.md",
          relativePath: "skills/helper/SKILL.md",
          layout: "file",
          parentId: null,
          artifactRoomId: null,
          createdAt: 1,
          updatedAt: 1,
          status: null,
          createdManually: false,
        },
      },
    },
  });
}

function switchOff(region: "railBots" | "railThreads" | "railSkills"): void {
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

describe("revealChatInTaskPanel on the desktop column", () => {
  it("opens the Bots panel for a bot and asks it to reveal the row", () => {
    useLeftPanelStore.getState().setMainCollapsed(TAB, true);

    revealChatInTaskPanel(handleOf(), TAB, "bot-1");

    expect(activePanel()).toBe("bots");
    expect(useLeftPanelStore.getState().mainCollapsedByTabId[TAB]).toBe(false);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("bot-1");
  });

  it.each(["thread-not-started", "thread-started-by-other"])(
    "opens Threads for %s, switching its filter to all",
    (chatId) => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "mine");

      revealChatInTaskPanel(handleOf(), TAB, chatId);

      expect(activePanel()).toBe("threads");
      expect(useTaskPanelStore.getState().threadFilterByTabId[TAB]).toBe("all");
    },
  );

  it("opens Threads for a thread the person started, keeping the filter on mine", () => {
    useTaskPanelStore.getState().setThreadFilter(TAB, "mine");

    revealChatInTaskPanel(handleOf(), TAB, "thread-1");

    expect(activePanel()).toBe("threads");
    expect(useTaskPanelStore.getState().threadFilterByTabId[TAB]).toBe("mine");
  });

  it.each(["thread-1", "thread-not-started", "thread-started-by-other"])(
    "makes no request for %s while Threads is switched off, which leaves no row to land on",
    (chatId) => {
      switchOff("railThreads");

      revealChatInTaskPanel(handleOf(), TAB, chatId);

      expect(activePanel()).toBe("artifacts");
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
      ).toBeUndefined();
    },
  );

  it("makes no request for a thread nobody has written in or branched from a message", () => {
    revealChatInTaskPanel(handleOf(), TAB, "thread-blank");

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("makes no request for a thread whose bot the host is still moving", () => {
    revealChatInTaskPanel(handleOf(), TAB, "thread-of-moving");

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it.each(["thread-self", "thread-loop-a", "thread-loop-b"])(
    "makes no request for %s when thread parents loop",
    (chatId) => {
      revealChatInTaskPanel(handleOf(), TAB, chatId);

      expect(activePanel()).toBe("artifacts");
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
      ).toBeUndefined();
    },
  );

  it("makes no request for a set-aside thread, though it is titled", () => {
    setAside("thread-1");

    revealChatInTaskPanel(handleOf(), TAB, "thread-1");

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("still reveals a set-aside bot in Bots", () => {
    setAside("bot-1");
    revealChatInTaskPanel(handleOf(), TAB, "bot-1");
    expect(activePanel()).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toMatchObject({
      nodeId: "bot-1",
      localChat: true,
      destination: "bots",
    });
  });

  it("reveals a thread with no title that branched from a message", () => {
    revealChatInTaskPanel(handleOf(), TAB, "thread-anchored");

    expect(activePanel()).toBe("threads");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("thread-anchored");
  });

  it.each(["agent-1", "agent-archived", "no-such-chat"])(
    "leaves the active panel and any reveal request as they were for %s, which no list holds",
    (chatId) => {
      revealChatInTaskPanel(handleOf(), TAB, chatId);

      expect(activePanel()).toBe("artifacts");
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
      ).toBeUndefined();
    },
  );

  it("opens Bots for a bot even when a stored layout hides Bots, which is always on the rail", () => {
    switchOff("railBots");

    revealChatInTaskPanel(handleOf(), TAB, "bot-1");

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
    "for a worker, an archived chat, a bot, a thread, a thread with Threads off and a skill (phone: %s)",
    (mobile) => {
      viewport.mobile = mobile;
      addSkill();

      revealChatInTaskPanel(handleOf(), TAB, "agent-1");
      revealChatInTaskPanel(handleOf(), TAB, "agent-archived");
      revealChatInTaskPanel(handleOf(), TAB, "bot-1");
      revealChatInTaskPanel(handleOf(), TAB, "thread-1");
      switchOff("railThreads");
      revealChatInTaskPanel(handleOf(), TAB, "thread-1");
      revealSkillInTaskPanel(handleOf(), TAB, SKILL_ARTIFACT_ID);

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

    revealChatInTaskPanel(handleOf(), TAB, "bot-1");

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

      revealChatInTaskPanel(handleOf(), TAB, chatId);

      expect(activePanel()).toBe("artifacts");
      expect(useLeftPanelStore.getState().mainCollapsedByTabId[TAB]).toBe(true);
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
      ).toBeUndefined();
    },
  );

  it("reveals a thread while Threads is switched off, since the drawer lists every panel", () => {
    switchOff("railThreads");

    revealChatInTaskPanel(handleOf(), TAB, "thread-1");

    expect(activePanel()).toBe("threads");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("thread-1");
  });

  it("makes no request for a thread nobody has written in", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");

    revealChatInTaskPanel(handleOf(), TAB, "thread-blank");

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("makes no request for a thread whose bot the host is still moving", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");

    revealChatInTaskPanel(handleOf(), TAB, "thread-of-moving");

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("makes no request for a set-aside thread", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
    setAside("thread-1");

    revealChatInTaskPanel(handleOf(), TAB, "thread-1");

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("shows Bots for a bot and Threads for a thread", () => {
    revealChatInTaskPanel(handleOf(), TAB, "bot-1");
    expect(activePanel()).toBe("bots");

    revealChatInTaskPanel(handleOf(), TAB, "thread-1");
    expect(activePanel()).toBe("threads");
  });
});

describe("revealSkillInTaskPanel", () => {
  beforeEach(() => {
    addSkill();
  });

  it("opens the Skills panel on the desktop column", () => {
    expect(revealSkillInTaskPanel(handleOf(), TAB, SKILL_ARTIFACT_ID)).toBe(
      true,
    );

    expect(activePanel()).toBe("skills");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe(SKILL_ARTIFACT_ID);
  });

  it("returns false and moves nothing on the desktop column while Skills is switched off", () => {
    switchOff("railSkills");

    expect(revealSkillInTaskPanel(handleOf(), TAB, SKILL_ARTIFACT_ID)).toBe(
      false,
    );

    expect(activePanel()).toBe("artifacts");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("shows the Skills panel in the phone's drawer", () => {
    viewport.mobile = true;

    expect(revealSkillInTaskPanel(handleOf(), TAB, SKILL_ARTIFACT_ID)).toBe(
      true,
    );

    expect(activePanel()).toBe("skills");
  });
});
