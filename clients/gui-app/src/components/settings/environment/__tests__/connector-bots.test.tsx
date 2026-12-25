import { useState, type ReactNode } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { ConnectorBotList, ConnectorBotsButton } from "../connector-bots";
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

const navigation = vi.hoisted(() => ({
  reject: false,
}));

vi.mock("@/lib/tab-navigation", () => ({
  activateTabIntent: (
    _navigate: unknown,
    _intent: unknown,
    options: { readonly onRejected?: (error: Error) => void } | undefined,
  ) => {
    if (navigation.reject) options?.onRejected?.(new Error("Route failed"));
    return true;
  },
  openEpicTabIntent: (input: { readonly epicId: string }) => ({
    kind: "open-epic",
    epicId: input.epicId,
  }),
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

/** A connector's bots button and the list it opens, as a row holds them. */
function ConnectorBots(props: {
  readonly catalogueId: string;
  readonly bots: readonly ConnectorUsageBot[];
}): ReactNode {
  const { catalogueId, bots } = props;
  const [open, setOpen] = useState(false);
  const usedBy = {
    environmentId: "env-a",
    installKey: "install-a",
    connectedBy: null,
    bots,
  };
  return (
    <>
      <ConnectorBotsButton
        usedBy={usedBy}
        catalogueId={catalogueId}
        canEdit={false}
        expanded={open}
        onToggle={() => setOpen(!open)}
      />
      {open ? (
        <ConnectorBotList
          usedBy={usedBy}
          catalogueId={catalogueId}
          canEdit={false}
        />
      ) : null}
    </>
  );
}

/** Renders the bots of a connector, opens the list and returns its Edit buttons. */
async function openBots(
  catalogueId: string,
  bots: readonly ConnectorUsageBot[],
): Promise<readonly HTMLElement[]> {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <ConnectorBots catalogueId={catalogueId} bots={bots} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await userEvent.click(
    screen.getByRole("button", {
      name: bots.length === 1 ? "1 bot" : `${bots.length} bots`,
    }),
  );
  return bots.map((bot) =>
    screen.getByRole("button", { name: `Edit ${bot.title}` }),
  );
}

/** The bot's row in its own task, as an open task holds it. */
function botRow(userId: string, appearance: ChatAppearance | undefined) {
  return chatProjection(BOT.botChatId, {
    chatKind: "bot",
    userId,
    appearance,
  });
}

/** The list draws the figure `appearance` gives the bot's chat id. */
function expectDrawn(appearance: ChatAppearance | null): void {
  const mascot = within(screen.getByRole("list")).getByTestId(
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
  navigation.reject = false;
});

describe("a connector's bots", () => {
  it("expands to Edit and opens a pending channels edit for the selected bot", async () => {
    const [edit] = await openBots("slack", [BOT, OTHER_BOT]);
    await userEvent.click(edit);

    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    expect(pending).toMatchObject({ bot: BOT, initialTab: "channels" });
    expect(pending?.opener).toBe(edit);
    expect(useBotSettingsDialogStore.getState().target).toBeNull();

    if (pending === null) throw new Error("Usage edit was not queued");
    let tabId = "";
    act(() => {
      tabId = useEpicCanvasStore
        .getState()
        .openEpicTabInBackground(BOT.taskId, undefined);
    });
    settleUsageBotSettings(pending, tabId);
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: BOT.taskId,
      botOwnerKey: BOT.botOwnerKey,
      botChatId: BOT.botChatId,
      initialTab: "channels",
      usageTabId: tabId,
    });
  });

  it("opens a non-channel connector on the Triggers tab", async () => {
    const [edit] = await openBots("sentry", [BOT]);
    await userEvent.click(edit);

    expect(useBotSettingsDialogStore.getState().pendingUsage).toMatchObject({
      initialTab: "triggers",
      bot: BOT,
    });
  });

  it("clears a failed navigation without replacing an existing bot draft", async () => {
    navigation.reject = true;
    const [edit] = await openBots("slack", [BOT]);
    await userEvent.click(edit);

    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
  });

  it("leaves an existing bot draft in place while another usage edit is unavailable", async () => {
    openBotSettings("protected-task", "protected-chat", null, null);
    const [edit] = await openBots("slack", [BOT]);

    expect(edit.hasAttribute("disabled")).toBe(true);
    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: "protected-task",
      botChatId: "protected-chat",
    });
  });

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
    await openBots("slack", [{ ...BOT, appearance: READ_LOOK }]);

    expectDrawn(READ_LOOK);
  });

  it("draws the chat id's own figure when the usage read carries no picture", async () => {
    await openBots("slack", [BOT]);

    expectDrawn(null);
  });

  it("draws an open task's row over the usage read, and redraws as the row changes", async () => {
    const handle = warmTask(BOT.taskId, [botRow(BOT.botOwnerKey, ROW_LOOK)]);
    await openBots("slack", [{ ...BOT, appearance: READ_LOOK }]);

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
    await openBots("slack", [{ ...BOT, appearance: READ_LOOK }]);

    expectDrawn(null);
  });

  it("keeps the usage read's picture when the open task's row is another owner's", async () => {
    warmTask(BOT.taskId, [botRow("owner-other", ROW_LOOK)]);
    await openBots("slack", [{ ...BOT, appearance: READ_LOOK }]);

    expectDrawn(READ_LOOK);
  });
});
