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
import {
  chatNode,
  treeOf,
} from "@/components/epic-canvas/sidebar/__tests__/chat-tree-row-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  chatTreeViewOf,
  useChatTreeViewStore,
} from "@/stores/epics/chat-tree-view-store";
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
      createdAt: 3,
    }),
    chatProjection("thread-unfollowed", {
      chatKind: "thread",
      threadOf: "bot-1",
      ownedByViewer: false,
      createdAt: 7,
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

  it("opens Threads for a thread, switching its filter to all when the person does not follow it", () => {
    useTaskPanelStore.getState().setThreadFilter(TAB, "mine");

    revealChatInTaskPanel(handleOf(), TAB, "thread-unfollowed");

    expect(activePanel()).toBe("threads");
    expect(useTaskPanelStore.getState().threadFilterByTabId[TAB]).toBe("all");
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

describe("a reveal into the Workers tree widens its filter", () => {
  const TWO_BOTS_EPIC = "epic-reveal-two-bots";
  let tabId = "";

  function twoBotsHandle() {
    const handle = __getOpenEpicRegistryForTests().peek(TWO_BOTS_EPIC);
    if (handle === null) throw new Error(`${TWO_BOTS_EPIC} is not warm`);
    return handle;
  }

  function bringToFront(chatId: string): void {
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: chatId,
      instanceId: `tile-${chatId}`,
      type: "chat",
      name: chatId,
      hostId: "host-a",
    });
  }

  beforeEach(() => {
    warmEpic(TWO_BOTS_EPIC, [
      chatProjection("bot-a", { chatKind: "bot", createdAt: 1 }),
      chatProjection("worker-a", {
        chatKind: "agent",
        parentId: "bot-a",
        createdAt: 2,
      }),
      chatProjection("bot-b", { chatKind: "bot", createdAt: 3 }),
      chatProjection("worker-b", {
        chatKind: "agent",
        parentId: "bot-b",
        createdAt: 4,
      }),
    ]);
    // The panel reads the task's tree index, which the fixture leaves empty.
    twoBotsHandle().store.setState({
      tree: treeOf([
        chatNode("bot-a", null, 4),
        chatNode("worker-a", "bot-a", 3),
        chatNode("bot-b", null, 2),
        chatNode("worker-b", "bot-b", 1),
      ]),
    });
    tabId = useEpicCanvasStore.getState().openEpicTab(TWO_BOTS_EPIC, "Task");
    useChatTreeViewStore.setState({ viewByTabId: {} });
  });

  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useChatTreeViewStore.setState({ viewByTabId: {} });
  });

  it("writes All bots, anchored on the bot in front, for a chat outside the shown bot", () => {
    bringToFront("worker-a");

    revealChatInTaskPanel(twoBotsHandle(), tabId, "worker-b");

    expect(chatTreeViewOf(tabId).pick).toEqual({ bot: null, anchor: "bot-a" });
  });

  it("leaves the pick alone for a chat of the shown bot", () => {
    bringToFront("worker-a");

    revealChatInTaskPanel(twoBotsHandle(), tabId, "worker-a");

    expect(chatTreeViewOf(tabId).pick).toBeNull();
  });

  it("writes All bots for the shown bot itself, which draws no row, when its own panel is off", () => {
    switchOff("railBots");
    bringToFront("worker-a");

    revealChatInTaskPanel(twoBotsHandle(), tabId, "bot-a");

    expect(chatTreeViewOf(tabId).pick).toEqual({ bot: null, anchor: "bot-a" });
  });

  it("switches Working off for a chat that is not working", () => {
    useChatTreeViewStore.getState().setWorking(tabId, true);
    bringToFront("worker-a");

    revealChatInTaskPanel(twoBotsHandle(), tabId, "worker-a");

    expect(chatTreeViewOf(tabId).working).toBe(false);
  });
});

describe("revealChatInTaskPanel on the phone's drawer", () => {
  beforeEach(() => {
    viewport.mobile = true;
  });

  it("shows the Agents view, opens the panel, and asks it to reveal the agent's row", () => {
    useTaskPanelStore.getState().showView(TAB, "bots");
    useLeftPanelStore.getState().setMainCollapsed(TAB, true);

    revealChatInTaskPanel(handleOf(), TAB, "agent-1");

    expect(useTaskPanelStore.getState().viewByTabId[TAB]).toBe("agents");
    expect(useLeftPanelStore.getState().mainCollapsedByTabId[TAB]).toBe(false);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("agent-1");
  });

  it("moves nothing for an archived agent, which has no row", () => {
    useTaskPanelStore.getState().showView(TAB, "bots");

    revealChatInTaskPanel(handleOf(), TAB, "agent-archived");

    expect(useTaskPanelStore.getState().viewByTabId[TAB]).toBe("bots");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  });

  it("still shows Bots for a bot", () => {
    useTaskPanelStore.getState().showView(TAB, "agents");

    revealChatInTaskPanel(handleOf(), TAB, "bot-1");

    expect(useTaskPanelStore.getState().viewByTabId[TAB]).toBe("bots");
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

  it("shows the Skills view in the phone's drawer", () => {
    viewport.mobile = true;

    expect(revealSkillInTaskPanel(handleOf(), TAB, SKILL_ARTIFACT_ID)).toBe(
      true,
    );

    expect(useTaskPanelStore.getState().viewByTabId[TAB]).toBe("skills");
  });
});
