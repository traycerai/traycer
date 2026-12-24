import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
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
 * A press on an agent row opens the agent's chat beside its bot, in the
 * task's side pane, as a thread's or an artifact's row opens: the pane is made
 * when the task has none, a tab already open for the chat is focused rather
 * than doubled, and the tile carries the owner a team sandbox's chat is
 * served by. The canvas is the real store and the open the real one; only the
 * team sandbox lookup, which reads the host directory, is stood in.
 */

const TASK_ID = "task-agents-open";
const SESSION_HOST = "host-session";
const SANDBOX_HOST = "host-sandbox";

/** The computers that serve a team sandbox's chats. */
const sandboxes = vi.hoisted(() => ({ hosts: new Set<string>() }));

vi.mock("@/lib/chats/team-sandbox-owner-identity", () => ({
  isTeamSandboxOwner: (hostId: string | null): boolean =>
    hostId !== null && sandboxes.hosts.has(hostId),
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
    parentKind: "chat",
    threadOf: null,
    chatKind: "agent",
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: TEST_HOST_ID,
    userId: "user-1",
    starterUserId: null,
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

/** A task tab holding only a bots pane, as a task before any thread. */
function openBotsOnly(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, BOT_TILE);
  return tabId;
}

/** A task tab holding a bots pane and a threads pane with one thread. */
function openBotsAndThreads(): string {
  const tabId = openBotsOnly();
  useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, THREAD_TILE);
  return tabId;
}

/** Each pane's role and the chat ids of its tabs, in layout order. */
function layoutOf(tabId: string): ReadonlyArray<{
  readonly role: string | null;
  readonly chats: string[];
}> {
  const canvas = canvasOf(tabId);
  if (canvas.root === null) return [];
  return collectPanes(canvas.root).map((pane) => ({
    role: pane.role ?? null,
    chats: pane.tabInstanceIds.flatMap((instanceId) => {
      const ref = canvas.tilesByInstanceId[instanceId];
      return ref === undefined || ref.type !== "chat" ? [] : [ref.id];
    }),
  }));
}

/** The tiles of `chatId` open in the task's canvas. */
function tilesOf(tabId: string, chatId: string): EpicCanvasTileRef[] {
  return Object.values(canvasOf(tabId).tilesByInstanceId).flatMap((ref) =>
    ref !== undefined && ref.type === "chat" && ref.id === chatId ? [ref] : [],
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  registerNestedFocusNavigation((_epicId, _tabId, prepare) => prepare());
  sandboxes.hosts.clear();
});

describe("openAgentChat", () => {
  it("opens the agent's chat as a tab of a threads pane it makes beside the bot, when the task has none", () => {
    const tabId = openBotsOnly();

    openAgentChat(TASK_ID, SESSION_HOST, agentRow({}), null);

    expect(layoutOf(tabId)).toEqual([
      { role: "bots", chats: ["bot-1"] },
      { role: "threads", chats: ["agent-1"] },
    ]);
    expect(tilesOf(tabId, "agent-1")[0]).toMatchObject({
      type: "chat",
      name: "Reviewer",
      hostId: TEST_HOST_ID,
    });
  });

  it("joins the task's existing threads pane rather than making another, and leaves the bots pane alone", () => {
    const tabId = openBotsAndThreads();

    openAgentChat(TASK_ID, SESSION_HOST, agentRow({}), null);

    expect(layoutOf(tabId)).toEqual([
      { role: "bots", chats: ["bot-1"] },
      { role: "threads", chats: ["thread-1", "agent-1"] },
    ]);
  });

  it("opens the chat in a task whose canvas has no pane yet", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
    expect(canvasOf(tabId).root).toBeNull();

    openAgentChat(TASK_ID, SESSION_HOST, agentRow({}), null);

    expect(layoutOf(tabId)).toEqual([{ role: "threads", chats: ["agent-1"] }]);
  });

  it("focuses the tab already open for the agent rather than opening a second", () => {
    const tabId = openBotsAndThreads();

    openAgentChat(TASK_ID, SESSION_HOST, agentRow({}), null);
    // Another tab takes the pane's focus, then the same agent is pressed again.
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, {
      ...THREAD_TILE,
      id: "thread-2",
      instanceId: "inst-thread-2",
    });
    openAgentChat(TASK_ID, SESSION_HOST, agentRow({}), null);

    expect(tilesOf(tabId, "agent-1")).toHaveLength(1);
    const canvas = canvasOf(tabId);
    const panes = canvas.root === null ? [] : collectPanes(canvas.root);
    const side = panes.find((pane) => pane.role === "threads");
    expect(side?.activeTabId).toBe(tilesOf(tabId, "agent-1")[0].instanceId);
  });

  it("opens two different agents as two tabs of the one pane", () => {
    const tabId = openBotsOnly();

    openAgentChat(TASK_ID, SESSION_HOST, agentRow({}), null);
    openAgentChat(TASK_ID, SESSION_HOST, agentRow({ id: "agent-2" }), null);

    expect(layoutOf(tabId)).toEqual([
      { role: "bots", chats: ["bot-1"] },
      { role: "threads", chats: ["agent-1", "agent-2"] },
    ]);
  });

  it("names an untitled chat Untitled worker, and one with no host on the session's", () => {
    const tabId = openBotsOnly();

    openAgentChat(
      TASK_ID,
      SESSION_HOST,
      agentRow({ title: "", hostId: null }),
      null,
    );

    expect(tilesOf(tabId, "agent-1")[0]).toMatchObject({
      name: "Untitled worker",
      hostId: SESSION_HOST,
    });
  });

  it("carries the owner a team sandbox's chat is served by, and none for any other computer", () => {
    const tabId = openBotsOnly();
    sandboxes.hosts.add(SANDBOX_HOST);

    openAgentChat(
      TASK_ID,
      SESSION_HOST,
      agentRow({
        id: "sandbox-agent",
        hostId: SANDBOX_HOST,
        userId: "env_team",
      }),
      null,
    );
    openAgentChat(
      TASK_ID,
      SESSION_HOST,
      agentRow({ id: "other-agent", userId: "env_team" }),
      null,
    );

    expect(tilesOf(tabId, "sandbox-agent")[0]).toMatchObject({
      hostId: SANDBOX_HOST,
      ownerUserId: "env_team",
    });
    expect(tilesOf(tabId, "other-agent")[0]).not.toHaveProperty("ownerUserId");
  });

  it("commits the open through the registered nested-focus navigator, as the person's own", () => {
    const tabId = openBotsOnly();
    const navigate = vi.fn<NavigateNestedFocus>((_epicId, _tabId, prepare) =>
      prepare(),
    );
    registerNestedFocusNavigation(navigate);

    openAgentChat(TASK_ID, SESSION_HOST, agentRow({}), null);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0][0]).toBe(TASK_ID);
    expect(navigate.mock.calls[0][1]).toBe(tabId);
    expect(navigate.mock.calls[0][3]).toBe("user");
    expect(tilesOf(tabId, "agent-1")).toHaveLength(1);
  });

  it("opens nothing for a task with no open tab", () => {
    openAgentChat("no-such-task", SESSION_HOST, agentRow({}), null);

    expect(Object.keys(useEpicCanvasStore.getState().canvasByTabId)).toEqual(
      [],
    );
  });
});
