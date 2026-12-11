import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { taskPanelChatList } from "../../chat-rows";
import { revealChatInTaskPanel } from "../task-panel-reveal";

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

function handleOf() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return handle;
}

beforeEach(() => {
  warm();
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

describe("revealChatInTaskPanel", () => {
  it("shows the Agents tab, opens the panel, and asks it to reveal the agent's row", () => {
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
