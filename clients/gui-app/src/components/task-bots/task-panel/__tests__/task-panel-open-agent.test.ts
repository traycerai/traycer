import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { TEST_HOST_ID } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { TaskChatRow } from "../task-bots-model";
import { openAgentChat } from "../task-panel-open";

/**
 * A press on an agent row opens the agent's chat into the canvas's active
 * pane, as the command palette's Agents page does: a tab already open for it
 * is focused rather than doubled, and the tile carries the owner a team
 * sandbox's chat is served by. The canvas is the real store; the opener it
 * hands the open to is observed.
 */

const TASK_ID = "task-agents-open";
const SESSION_HOST = "host-session";
const SANDBOX_HOST = "host-sandbox";

/** What the opener was asked to open. */
const opener = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock("@/lib/commands/actions/open-into-target", () => ({
  openTileIntoTargetGroup: (input: unknown) => {
    opener.calls.push(input);
  },
}));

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

/** `value`'s field `key`, or `undefined` when `value` is no object. */
function fieldOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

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

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  opener.calls = [];
  sandboxes.hosts.clear();
});

describe("openAgentChat", () => {
  it("opens the agent's chat into the active pane, not the first, as one tab the opener dedupes", () => {
    const { tabId, firstPaneId, activePaneId } = openTwoPanes();
    expect(activePaneId).not.toBe(firstPaneId);

    openAgentChat(tabId, SESSION_HOST, agentRow({}));

    expect(opener.calls).toHaveLength(1);
    expect(opener.calls[0]).toMatchObject({
      tabId,
      groupId: activePaneId,
      dedupe: true,
      ref: {
        id: "agent-1",
        type: "chat",
        name: "Reviewer",
        hostId: TEST_HOST_ID,
      },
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

    expect(opener.calls[0]).toMatchObject({ tabId, groupId: firstPaneId });
  });

  it("names an untitled chat Untitled agent, and one with no host on the session's", () => {
    const { tabId } = openTwoPanes();

    openAgentChat(tabId, SESSION_HOST, agentRow({ title: "", hostId: null }));

    expect(opener.calls[0]).toMatchObject({
      ref: { name: "Untitled agent", hostId: SESSION_HOST },
    });
  });

  it("mints each press its own instance id, so two presses are not one tile by id", () => {
    const { tabId } = openTwoPanes();

    openAgentChat(tabId, SESSION_HOST, agentRow({}));
    openAgentChat(tabId, SESSION_HOST, agentRow({}));

    const ids = opener.calls.map((call) =>
      fieldOf(fieldOf(call, "ref"), "instanceId"),
    );
    expect(ids[0]).toEqual(expect.any(String));
    expect(ids[1]).toEqual(expect.any(String));
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("carries the owner a team sandbox's chat is served by, and none for any other computer", () => {
    const { tabId } = openTwoPanes();
    sandboxes.hosts.add(SANDBOX_HOST);

    openAgentChat(
      tabId,
      SESSION_HOST,
      agentRow({ hostId: SANDBOX_HOST, userId: "env_team" }),
    );
    openAgentChat(tabId, SESSION_HOST, agentRow({ userId: "env_team" }));

    expect(opener.calls[0]).toMatchObject({
      ref: { hostId: SANDBOX_HOST, ownerUserId: "env_team" },
    });
    const ref = fieldOf(opener.calls[1], "ref");
    expect(ref).not.toHaveProperty("ownerUserId");
  });

  it("hands the opener the registered nested-focus navigator", () => {
    const { tabId } = openTwoPanes();
    const navigate = vi.fn();
    registerNestedFocusNavigation(navigate);

    openAgentChat(tabId, SESSION_HOST, agentRow({}));

    const given = fieldOf(opener.calls[0], "navigateNestedFocus");
    expect(given).toBe(navigate);
  });

  it("opens nothing for a task tab with no canvas", () => {
    openAgentChat("no-such-tab", SESSION_HOST, agentRow({}));

    expect(opener.calls).toEqual([]);
  });
});
