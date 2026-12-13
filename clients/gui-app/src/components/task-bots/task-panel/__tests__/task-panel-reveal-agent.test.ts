import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useChatTreeViewStore } from "@/stores/epics/chat-tree-view-store";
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
 * on a chat's tile lands: an agent's row is in the Agents tab.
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
    // Not the default panel, so a reveal that lands on Agents is a move.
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

  it("is none for an archived agent, and for a chat the task does not hold", () => {
    const state = handleOf().store.getState();

    expect(taskPanelChatList(state, "agent-archived")).toBeNull();
    expect(taskPanelChatList(state, "no-such-chat")).toBeNull();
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

  it("opens the chat tree for an agent, and for an archived agent", () => {
    revealChatInTaskPanel(handleOf(), TAB, "agent-1");
    expect(activePanel()).toBe("chats");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("agent-1");

    useLeftPanelStore.getState().setActivePanelIdAndExpand(TAB, "bots");
    revealChatInTaskPanel(handleOf(), TAB, "agent-archived");
    expect(activePanel()).toBe("chats");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("agent-archived");
  });

  it("falls back to the chat tree for a bot while Bots is switched off", () => {
    switchOff("railBots");

    revealChatInTaskPanel(handleOf(), TAB, "bot-1");

    expect(activePanel()).toBe("chats");
  });

  it("falls back to the chat tree for a thread while Threads is switched off", () => {
    switchOff("railThreads");

    revealChatInTaskPanel(handleOf(), TAB, "thread-1");

    expect(activePanel()).toBe("chats");
  });
});

describe("a reveal in the Workers tree shows every worker", () => {
  function chosenView() {
    return (
      useChatTreeViewStore.getState().viewByTabId[TAB] ?? {
        pick: null,
        working: false,
      }
    );
  }

  beforeEach(() => {
    useChatTreeViewStore.setState({
      viewByTabId: { [TAB]: { pick: { bot: "bot-1" }, working: true } },
    });
  });

  afterEach(() => {
    useChatTreeViewStore.setState({ viewByTabId: {} });
  });

  it("picks All bots and switches Working off for an agent on the desktop column", () => {
    revealChatInTaskPanel(handleOf(), TAB, "agent-1");

    expect(chosenView()).toEqual({ pick: { bot: null }, working: false });
  });

  it("does the same for an agent in the phone's drawer", () => {
    viewport.mobile = true;

    revealChatInTaskPanel(handleOf(), TAB, "agent-1");

    expect(chosenView()).toEqual({ pick: { bot: null }, working: false });
  });

  it("does so for a bot revealed in the chat tree because Bots is switched off", () => {
    switchOff("railBots");

    revealChatInTaskPanel(handleOf(), TAB, "bot-1");

    expect(chosenView()).toEqual({ pick: { bot: null }, working: false });
  });

  it("leaves the filter alone for a bot, a thread and a skill, which other lists serve", () => {
    addSkill();

    revealChatInTaskPanel(handleOf(), TAB, "bot-1");
    revealChatInTaskPanel(handleOf(), TAB, "thread-1");
    revealSkillInTaskPanel(handleOf(), TAB, SKILL_ARTIFACT_ID);

    expect(chosenView()).toEqual({ pick: { bot: "bot-1" }, working: true });
  });

  it("leaves the filter alone for a chat with no row on the phone", () => {
    viewport.mobile = true;

    revealChatInTaskPanel(handleOf(), TAB, "agent-archived");

    expect(chosenView()).toEqual({ pick: { bot: "bot-1" }, working: true });
  });
});

describe("revealChatInTaskPanel on the phone's drawer", () => {
  beforeEach(() => {
    viewport.mobile = true;
  });

  it("shows the Chats panel, opens the panel, and asks it to reveal the agent's row", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "bots");
    useLeftPanelStore.getState().setMainCollapsed(TAB, true);

    revealChatInTaskPanel(handleOf(), TAB, "agent-1");

    expect(activePanel()).toBe("chats");
    expect(useLeftPanelStore.getState().mainCollapsedByTabId[TAB]).toBe(false);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("agent-1");
  });

  it("moves nothing for an archived agent, which has no row", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "bots");

    revealChatInTaskPanel(handleOf(), TAB, "agent-archived");

    expect(activePanel()).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("still shows Bots for a bot", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB, "chats");

    revealChatInTaskPanel(handleOf(), TAB, "bot-1");

    expect(activePanel()).toBe("bots");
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
