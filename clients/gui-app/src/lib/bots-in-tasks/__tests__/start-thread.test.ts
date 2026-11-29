import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { TEST_HOST_ID } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { createTaskBot } from "../start-thread";

const hostRequest = vi.hoisted(() => vi.fn());

// The one external boundary: the host the bot is created on.
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: () => ({ request: hostRequest }),
}));

// `createTaskBot` holds a task's in-flight create until the chat is projected
// into the task's rows, which a task with no host stream never sees; one task
// per test keeps that hold from reaching the next test.
const OPEN_TASK_ID = "task-left-open";
const CLOSED_TASK_ID = "task-closed-early";
const NEW_BOT_ID = "chat-new-bot";

const BOT_A: EpicNodeRef = {
  id: "chat-bot-a",
  instanceId: "inst-bot-a",
  type: "chat",
  name: "Bot A",
  hostId: TEST_HOST_ID,
};

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

/** The host answers the folder lookup at once and holds `epic.createChat` until released. */
function holdCreateChat() {
  const answer = Promise.withResolvers<{ chatId: string }>();
  const asked: string[] = [];
  hostRequest.mockImplementation(async (method: string) => {
    asked.push(method);
    if (method === "worktree.listBindingsForEpic") return { rows: [] };
    if (method === "epic.createChat") return answer.promise;
    throw new Error(`unexpected host request ${method}`);
  });
  return {
    asked,
    answerWithNewBot: () => answer.resolve({ chatId: NEW_BOT_ID }),
  };
}

/** The task's session, live and empty: no chats, terminal agents or artifacts. */
function liveEmptyTask(taskId: string): void {
  const handle = openStoreForTest({
    epicId: taskId,
    userId: null,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  handleHostIds.set(handle, TEST_HOST_ID);
  getOpenEpicRegistry().acquireMounted(taskId, () => handle);
}

/** The task's tab, open and active, with bot A in its bots pane. */
function openTaskWithBotA(taskId: string): string {
  liveEmptyTask(taskId);
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(taskId, "Task");
  store.openBotsPaneTileInTab(tabId, BOT_A);
  return tabId;
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`expected a canvas for ${tabId}`);
  return canvas;
}

function newBotTile(tabId: string): EpicNodeRef | undefined {
  return Object.values(canvasOf(tabId).tilesByInstanceId).find(
    (ref): ref is EpicNodeRef => ref?.type === "chat" && ref.id === NEW_BOT_ID,
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  getOpenEpicRegistry().disposeAll();
  hostRequest.mockReset();
});

describe("createTaskBot (Add a bot)", () => {
  it("keeps the new bot in the bots pane, as its active tab, with the task left open", async () => {
    const tabId = openTaskWithBotA(OPEN_TASK_ID);
    const host = holdCreateChat();

    createTaskBot(OPEN_TASK_ID);
    await vi.waitFor(() => expect(host.asked).toContain("epic.createChat"));
    host.answerWithNewBot();
    await vi.waitFor(() => expect(newBotTile(tabId)).toBeDefined());

    const state = useEpicCanvasStore.getState();
    const botsPane = findPaneByRole(canvasOf(tabId).root, "bots");
    expect(botsPane?.activeTabId).toBe(newBotTile(tabId)?.instanceId);
    expect(state.openTabOrder).toContain(tabId);
    expect(state.activeTabId).toBe(tabId);
  });

  it("keeps the task closed when the person closed it before the host answered, and keeps the new bot in it", async () => {
    const tabId = openTaskWithBotA(CLOSED_TASK_ID);
    const host = holdCreateChat();

    createTaskBot(CLOSED_TASK_ID);
    await vi.waitFor(() => expect(host.asked).toContain("epic.createChat"));
    useEpicCanvasStore.getState().closeTab(tabId);
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tabId);
    host.answerWithNewBot();
    await vi.waitFor(() => expect(newBotTile(tabId)).toBeDefined());

    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).not.toContain(tabId);
    expect(state.activeTabId).not.toBe(tabId);
    const botsPane = findPaneByRole(canvasOf(tabId).root, "bots");
    expect(botsPane?.activeTabId).toBe(newBotTile(tabId)?.instanceId);
  });
});
