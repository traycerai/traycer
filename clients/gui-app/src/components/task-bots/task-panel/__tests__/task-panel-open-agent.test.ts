import { beforeEach, describe, expect, it, vi } from "vitest";
import { commitWithoutNavigation } from "@/lib/canvas/tile-open/open-tile";
import { registerNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasTileRef,
  EpicNodeRef,
} from "@/stores/epics/canvas/types";
import { TEST_HOST_ID } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { TaskChatRow } from "../task-bots-model";
import { openAgentChat } from "../task-panel-open";

/**
 * A press on an agent row opens the agent's chat into the canvas's active
 * pane, as the command palette's Agents page does: a tab already open for it
 * is focused rather than doubled, a canvas with no pane yet places the tile
 * itself, and the tile carries the owner a team sandbox's chat is served by.
 * The canvas is the real store and the open the real one; only the team
 * sandbox lookup, which reads the host directory, is stood in.
 */

const TASK_ID = "task-agents-open";
const SESSION_HOST = "host-session";
const SANDBOX_HOST = "host-sandbox";

/** The computers that serve a team sandbox's chats. */
const sandboxes = vi.hoisted(() => ({ hosts: new Set<string>() }));

vi.mock("@/lib/chats/team-sandbox-owner-identity", () => ({
  teamSandboxOwnerIdentity: (
    hostId: string | null,
    ownerUserId: string | null,
  ): string | undefined =>
    hostId !== null &&
    ownerUserId !== null &&
    ownerUserId.startsWith("env_") &&
    sandboxes.hosts.has(hostId)
      ? ownerUserId
      : undefined,
}));

function agentRow(overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id: "agent-1",
    title: "Reviewer",
    parentId: "bot-1",
    threadOf: null,
    chatKind: "agent",
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: TEST_HOST_ID,
    userId: "user-1",
    pendingMove: false,
    ...overrides,
  };
}

const BOT_TILE: EpicNodeRef = {
  id: "bot-1",
  instanceId: "inst-bot-1",
  type: "chat",
  name: "Bot",
  hostId: TEST_HOST_ID,
};

const THREAD_TILE: EpicNodeRef = {
  id: "thread-1",
  instanceId: "inst-thread-1",
  type: "chat",
  name: "Thread",
  hostId: TEST_HOST_ID,
};

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`expected a canvas for ${tabId}`);
  return canvas;
}

/** A task tab holding a bots pane and a threads pane, the second one active. */
function openTwoPanes(): {
  tabId: string;
  firstPaneId: string;
  activePaneId: string;
} {
  const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  const store = useEpicCanvasStore.getState();
  store.openBotsPaneTileInTab(tabId, BOT_TILE);
  store.openSidePaneTileInTab(tabId, THREAD_TILE);
  const root = canvasOf(tabId).root;
  if (root === null) throw new Error("expected a layout");
  const panes = collectPanes(root);
  if (panes.length < 2) throw new Error("expected two panes");
  const [first, second] = panes;
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [tabId]: { ...canvasOf(tabId), activePaneId: second.id },
    },
  }));
  return { tabId, firstPaneId: first.id, activePaneId: second.id };
}

/** The tile of `chatId` open in the task's canvas, with the pane holding it. */
function tilesOf(
  tabId: string,
  chatId: string,
): ReadonlyArray<{ readonly ref: EpicCanvasTileRef; readonly paneId: string }> {
  const canvas = canvasOf(tabId);
  if (canvas.root === null) return [];
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.flatMap((instanceId) => {
      const ref = canvas.tilesByInstanceId[instanceId];
      return ref !== undefined && ref.type === "chat" && ref.id === chatId
        ? [{ ref, paneId: pane.id }]
        : [];
    }),
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  registerNestedFocusNavigation(commitWithoutNavigation);
  sandboxes.hosts.clear();
});

describe("openAgentChat", () => {
  it("opens the agent's chat as a tab of the active pane, not the first", () => {
    const { tabId, firstPaneId, activePaneId } = openTwoPanes();
    expect(activePaneId).not.toBe(firstPaneId);

    openAgentChat(tabId, SESSION_HOST, agentRow({}));

    const opened = tilesOf(tabId, "agent-1");
    expect(opened).toHaveLength(1);
    expect(opened[0].paneId).toBe(activePaneId);
    expect(opened[0].ref).toMatchObject({
      type: "chat",
      name: "Reviewer",
      hostId: TEST_HOST_ID,
    });
  });

  it("opens into the first pane when the canvas names no active one", () => {
    const { tabId, firstPaneId } = openTwoPanes();
    useEpicCanvasStore.setState((state) => ({
      canvasByTabId: {
        ...state.canvasByTabId,
        [tabId]: { ...canvasOf(tabId), activePaneId: null },
      },
    }));

    openAgentChat(tabId, SESSION_HOST, agentRow({}));

    expect(tilesOf(tabId, "agent-1").map((tile) => tile.paneId)).toEqual([
      firstPaneId,
    ]);
  });

  it("opens the chat in a canvas that has no pane yet, which places the tile itself", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
    expect(canvasOf(tabId).root).toBeNull();

    openAgentChat(tabId, SESSION_HOST, agentRow({}));

    const opened = tilesOf(tabId, "agent-1");
    expect(opened).toHaveLength(1);
    expect(opened[0].ref.name).toBe("Reviewer");
  });

  it("focuses the tab already open for the agent rather than opening a second", () => {
    const { tabId } = openTwoPanes();

    openAgentChat(tabId, SESSION_HOST, agentRow({}));
    openAgentChat(tabId, SESSION_HOST, agentRow({}));

    expect(tilesOf(tabId, "agent-1")).toHaveLength(1);
  });

  it("opens two different agents as two tabs", () => {
    const { tabId } = openTwoPanes();

    openAgentChat(tabId, SESSION_HOST, agentRow({}));
    openAgentChat(tabId, SESSION_HOST, agentRow({ id: "agent-2" }));

    expect(tilesOf(tabId, "agent-1")).toHaveLength(1);
    expect(tilesOf(tabId, "agent-2")).toHaveLength(1);
  });

  it("names an untitled chat Untitled agent, and one with no host on the session's", () => {
    const { tabId } = openTwoPanes();

    openAgentChat(tabId, SESSION_HOST, agentRow({ title: "", hostId: null }));

    expect(tilesOf(tabId, "agent-1")[0].ref).toMatchObject({
      name: "Untitled agent",
      hostId: SESSION_HOST,
    });
  });

  it("carries the owner a team sandbox's chat is served by, and none for any other computer", () => {
    const { tabId } = openTwoPanes();
    sandboxes.hosts.add(SANDBOX_HOST);

    openAgentChat(
      tabId,
      SESSION_HOST,
      agentRow({
        id: "sandbox-agent",
        hostId: SANDBOX_HOST,
        userId: "env_team",
      }),
    );
    openAgentChat(
      tabId,
      SESSION_HOST,
      agentRow({ id: "other-agent", userId: "env_team" }),
    );

    expect(tilesOf(tabId, "sandbox-agent")[0].ref).toMatchObject({
      hostId: SANDBOX_HOST,
      ownerUserId: "env_team",
    });
    expect(tilesOf(tabId, "other-agent")[0].ref).not.toHaveProperty(
      "ownerUserId",
    );
  });

  it("commits the open through the registered nested-focus navigator", () => {
    const { tabId } = openTwoPanes();
    const navigate = vi.fn(commitWithoutNavigation);
    registerNestedFocusNavigation(navigate);

    openAgentChat(tabId, SESSION_HOST, agentRow({}));

    expect(navigate).toHaveBeenCalled();
    expect(tilesOf(tabId, "agent-1")).toHaveLength(1);
  });

  it("opens nothing for a task tab with no canvas", () => {
    openAgentChat("no-such-tab", SESSION_HOST, agentRow({}));

    expect(Object.keys(useEpicCanvasStore.getState().canvasByTabId)).toEqual(
      [],
    );
  });
});
