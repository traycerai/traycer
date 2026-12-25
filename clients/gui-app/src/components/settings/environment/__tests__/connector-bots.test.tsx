import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { ConnectorBotsCount } from "../connector-bots";
import {
  closeBotSettings,
  openBotSettings,
  openUsageBotSettings,
  settleUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  mascotMarkup,
  warmTask,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
vi.mock("@/hooks/epic/use-task-record-requester", () => ({
  useTaskRecordRequester: () => null,
}));
vi.mock("@/components/settings/panels/use-worktree-task-titles", () => ({
  useTaskTitles: () => new Map(),
}));

const BOT = {
  taskId: "task-a",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
  title: "Build bot",
};
const OTHER_BOT = {
  taskId: "task-b",
  botOwnerKey: "owner-b",
  botChatId: "chat-b",
  title: "Release bot",
};
const READ_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};
const ROW_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "ghost" },
  color: "#2563eb",
};

/** Renders a connector's count of bots and opens the menu that names them. */
async function openBots(bots: readonly ConnectorUsageBot[]): Promise<void> {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <ConnectorBotsCount bots={bots} more={0} opens />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);
  await userEvent.click(screen.getByRole("button", { name: "1 bot" }));
}

/** The bot's row in its own task, as an open task holds it. */
function botRow(userId: string, appearance: ChatAppearance | undefined) {
  return chatProjection(BOT.botChatId, {
    chatKind: "bot",
    userId,
    appearance,
  });
}

/** The menu draws the figure `appearance` gives the bot's chat id. */
function expectDrawn(appearance: ChatAppearance | null): void {
  const mascot = within(screen.getByRole("menu")).getByTestId(
    `bot-mascot-${BOT.botChatId}`,
  );
  expect(mascot.querySelector('svg[data-slot="bot-mascot"]')?.innerHTML).toBe(
    mascotMarkup(BOT.botChatId, appearance, "sm"),
  );
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  closeBotSettings();
  act(() => {
    useEpicCanvasStore
      .getState()
      .closeTabsForEpics([
        BOT.taskId,
        "usage-target-task",
        "unrelated-task",
        "usage-deleted-task",
        "newer-task",
      ]);
  });
});

describe("a connector's bots", () => {
  it("ignores a late missing-chat result for a newer usage opening", () => {
    const firstOpener = document.createElement("button");
    const secondOpener = document.createElement("button");
    const firstBot = { ...BOT, title: "First" };
    const secondBot = { ...OTHER_BOT, title: "Second" };
    openUsageBotSettings(firstBot, "channels", firstOpener);
    const firstRequest = useBotSettingsDialogStore.getState().pendingUsage;
    openUsageBotSettings(secondBot, "channels", secondOpener);
    if (firstRequest === null) throw new Error("Expected first usage opening");

    settleUsageBotSettings(firstRequest, null);

    expect(useBotSettingsDialogStore.getState().pendingUsage).toMatchObject({
      bot: secondBot,
      opener: secondOpener,
    });
  });

  it("releases only a closed usage tab and preserves the editor on a normal tab switch", () => {
    const taskId = "usage-target-task";
    const otherTaskId = "unrelated-task";
    let tabId = "";
    let otherTabId = "";
    act(() => {
      tabId = useEpicCanvasStore
        .getState()
        .openEpicTabInBackground(taskId, undefined);
      otherTabId = useEpicCanvasStore
        .getState()
        .openEpicTabInBackground(otherTaskId, undefined);
    });
    const opener = document.createElement("button");
    const usageBot = { ...BOT, taskId };
    openUsageBotSettings(usageBot, "channels", opener);
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (pending === null) throw new Error("Expected pending usage opening");
    act(() => settleUsageBotSettings(pending, tabId));

    act(() => useEpicCanvasStore.getState().setActiveTab(otherTabId));
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      usageTabId: tabId,
      taskId,
    });

    act(() => useEpicCanvasStore.getState().closeTab(tabId));

    expect(useEpicCanvasStore.getState().tabsById[tabId]?.epicId).toBe(taskId);
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tabId);
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    act(() =>
      useEpicCanvasStore.getState().closeTabsForEpics([taskId, otherTaskId]),
    );
  });

  it("does not clear a newer bot target when a usage tab is permanently removed", () => {
    const taskId = "usage-deleted-task";
    let tabId = "";
    act(() => {
      tabId = useEpicCanvasStore
        .getState()
        .openEpicTabInBackground(taskId, undefined);
    });
    const opener = document.createElement("button");
    const usageBot = { ...BOT, taskId };
    openUsageBotSettings(usageBot, "channels", opener);
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (pending === null) throw new Error("Expected pending usage opening");
    act(() => settleUsageBotSettings(pending, tabId));
    openBotSettings("newer-task", "newer-chat", null, null);

    act(() => useEpicCanvasStore.getState().closeTabsForEpics([taskId]));

    expect(useEpicCanvasStore.getState().tabsById[tabId]).toBeUndefined();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: "newer-task",
      botChatId: "newer-chat",
    });
    act(() => useEpicCanvasStore.getState().closeTabsForEpics(["newer-task"]));
  });

  it("draws the picture the usage read carried for a task that is not open", async () => {
    await openBots([{ ...BOT, appearance: READ_LOOK }]);

    expectDrawn(READ_LOOK);
  });

  it("draws the chat id's own figure when the usage read carries no picture", async () => {
    await openBots([BOT]);

    expectDrawn(null);
  });

  it("draws an open task's row over the usage read, and redraws as the row changes", async () => {
    const handle = warmTask(BOT.taskId, [botRow(BOT.botOwnerKey, ROW_LOOK)]);
    await openBots([{ ...BOT, appearance: READ_LOOK }]);

    expectDrawn(ROW_LOOK);

    const nextLook: ChatAppearance = { ...ROW_LOOK, color: "#f59e0b" };
    const changed = botRow(BOT.botOwnerKey, nextLook);
    act(() => {
      handle.store.setState({
        chats: { allIds: [changed.id], byId: { [changed.id]: changed } },
      });
    });

    expectDrawn(nextLook);
  });

  it("draws the chat id's own figure when the open task's row has no picture", async () => {
    warmTask(BOT.taskId, [botRow(BOT.botOwnerKey, undefined)]);
    await openBots([{ ...BOT, appearance: READ_LOOK }]);

    expectDrawn(null);
  });

  it("keeps the usage read's picture when the open task's row is another owner's", async () => {
    warmTask(BOT.taskId, [botRow("owner-other", ROW_LOOK)]);
    await openBots([{ ...BOT, appearance: READ_LOOK }]);

    expectDrawn(READ_LOOK);
  });
});
