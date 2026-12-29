import { useState, type ReactNode } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { ConnectorBotList, ConnectorBotsButton } from "../connector-bots";
import { UsageBotMascot } from "../usage-bot-mascot";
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
  readonly more: number;
}): ReactNode {
  const { catalogueId, bots, more } = props;
  const [open, setOpen] = useState(false);
  const usedBy = {
    environmentId: "env-a",
    installKey: "install-a",
    connectedBy: null,
    connected: true,
    bots,
    more,
  };
  return (
    <>
      <ConnectorBotsButton
        usedBy={usedBy}
        expanded={open}
        onToggle={() => setOpen(!open)}
      />
      {open ? (
        <ConnectorBotList
          usedBy={usedBy}
          catalogueId={catalogueId}
          canEdit={false}
          adding={null}
        />
      ) : null}
    </>
  );
}

async function renderBots(
  catalogueId: string,
  bots: readonly ConnectorUsageBot[],
  more: number,
): Promise<void> {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ConnectorBots catalogueId={catalogueId} bots={bots} more={more} />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** Renders the bots of a connector, opens the list and returns its Edit buttons. */
async function openBots(
  catalogueId: string,
  bots: readonly ConnectorUsageBot[],
): Promise<readonly HTMLElement[]> {
  await renderBots(catalogueId, bots, 0);
  await userEvent.click(
    screen.getByRole("button", {
      name: bots.length === 1 ? "1 bot" : `${bots.length} bots`,
    }),
  );
  return bots.map((bot) =>
    screen.getByRole("button", { name: `Edit ${bot.title}` }),
  );
}

function draw(bot: ConnectorUsageBot): void {
  render(<UsageBotMascot bot={bot} />);
}

/** The bot's row in its own task, as an open task holds it. */
function botRow(userId: string, appearance: ChatAppearance | undefined) {
  return chatProjection(BOT.botChatId, {
    chatKind: "bot",
    userId,
    appearance,
  });
}

/** The mark draws the figure `appearance` gives the bot's chat id. */
function expectDrawn(appearance: ChatAppearance | null): void {
  const mascot = screen.getByTestId(`bot-mascot-${BOT.botChatId}`);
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
  const named = (i: number) => ({
    ...BOT,
    botChatId: String(i),
    title: `Helper ${i}`,
    github: {
      mentions: [{ name: `Alias ${i}`, repositories: [] }],
      triggers: [],
    },
  });

  it("keeps a legacy GitHub trigger without inventing a name", async () => {
    await openBots("github", [
      { ...BOT, triggers: [{ bindingId: "old", line: "Old trigger" }] },
    ]);
    expect(screen.getByText("Old trigger")).toBeDefined();
    expect(screen.queryByText(/@traycerai/u)).toBeNull();
  });
  it("shows five names directly after configured bots, with only the paused trigger marked", async () => {
    const rule = {
      repository: "acme/web",
      events: ["New issues"],
      bindingId: "a",
      paused: false,
    };
    await openBots("github", [
      ...Array.from({ length: 5 }, (_, i) => named(i)),
      {
        ...BOT,
        github: {
          mentions: [{ name: "QA GitHub Web", repositories: ["acme/web"] }],
          triggers: [
            rule,
            { ...rule, bindingId: "b", events: ["Reviews"], paused: true },
          ],
        },
      },
    ]);
    expect(screen.getAllByRole("listitem")[0]?.textContent).toContain(
      "Build bot",
    );
    expect(
      screen.getByText(/@traycerai QA GitHub Web · only in web/),
    ).toBeDefined();
    expect(screen.getByText("web · New issues")).toBeDefined();
    expect(screen.getByText("web · Reviews · Paused")).toBeDefined();
    expect(
      screen.getByRole("searchbox", { name: "Search bots" }),
    ).toBeDefined();
  });
  it("counts only the bots set up for GitHub while the others are folded", async () => {
    await renderBots(
      "github",
      [
        {
          ...BOT,
          github: {
            mentions: [{ name: "QA GitHub Web", repositories: ["acme/web"] }],
            triggers: [],
          },
        },
        ...Array.from({ length: 6 }, (_, i) => named(i)),
      ],
      0,
    );
    await userEvent.click(screen.getByRole("button", { name: "1 bot" }));
    expect(
      screen.getByRole("button", { name: "Edit Build bot" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "6 more bots answer when named" }),
    ).toBeDefined();
  });

  it("folds six names, searches aliases and copies the exact address", async () => {
    const user = userEvent.setup();
    await renderBots(
      "github",
      Array.from({ length: 6 }, (_, i) => named(i)),
      0,
    );
    await user.click(screen.getByRole("button", { name: "Bots" }));
    expect(
      screen.getByRole("searchbox", { name: "Search bots" }),
    ).toBeDefined();
    expect(screen.queryByText("Helper 2")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "6 more bots answer when named" }),
    );
    await user.type(screen.getByRole("searchbox"), "alias 2");
    expect(screen.queryByText("Helper 1")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit Helper 2" })).toBeDefined();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "no matching bot");
    expect(screen.getByRole("status").textContent).toBe("No matches");
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "alias 2");
    await user.click(
      screen.getByRole("button", { name: "Copy @traycerai Alias 2" }),
    );
    expect(await navigator.clipboard.readText()).toBe("@traycerai Alias 2");
  });

  it("pages 51 expanded names while search reaches the last without paging", async () => {
    const user = userEvent.setup();
    await renderBots(
      "github",
      Array.from({ length: 51 }, (_, i) => named(i)),
      0,
    );
    await user.click(screen.getByRole("button", { name: "Bots" }));
    await user.click(
      screen.getByRole("button", { name: "51 more bots answer when named" }),
    );

    expect(
      screen.getByRole("button", { name: "Edit Helper 49" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Edit Helper 50" })).toBeNull();
    await user.type(screen.getByRole("searchbox"), "alias 50");
    expect(
      screen.getByRole("button", { name: "Edit Helper 50" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    await user.clear(screen.getByRole("searchbox"));
    expect(screen.queryByRole("button", { name: "Edit Helper 50" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(
      screen.getByRole("button", { name: "Edit Helper 50" }),
    ).toBeDefined();
  });
  it("opens the pressed bot over the page on its Channels tab, and holds the other buttons", async () => {
    const [edit, other] = await openBots("discord", [BOT, OTHER_BOT]);
    await userEvent.click(edit);

    const { target, pendingUsage } = useBotSettingsDialogStore.getState();
    expect(target).toMatchObject({
      taskId: BOT.taskId,
      botOwnerKey: BOT.botOwnerKey,
      botChatId: BOT.botChatId,
      initialTab: "channels",
    });
    expect(typeof target?.holderId).toBe("string");
    expect(target?.opener).toBe(edit);
    expect(pendingUsage).toBeNull();
    expect(screen.getByRole("list")).toBeDefined();
    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(edit).toHaveProperty("disabled", false);
    expect(other.getAttribute("aria-disabled")).toBe("true");
    expect(other).toHaveProperty("disabled", false);
    expect(edit.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(other.querySelector('[aria-hidden="true"]')).toBeNull();

    await userEvent.click(other);
    expect(useBotSettingsDialogStore.getState().target).toBe(target);
    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
  });

  it("counts the bots it can't name on the button, and says how many under the list", async () => {
    await renderBots("teams", [BOT], 2);

    await userEvent.click(screen.getByRole("button", { name: "3 bots" }));

    expect(screen.getByText("2 more bots")).toBeDefined();
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(1);
  });

  it("opens a non-channel connector's bot on the Triggers tab", async () => {
    const [edit] = await openBots("sentry", [BOT]);
    await userEvent.click(edit);

    const { target } = useBotSettingsDialogStore.getState();
    expect(target).toMatchObject({
      initialTab: "triggers",
      botChatId: BOT.botChatId,
    });
    expect(typeof target?.holderId).toBe("string");
  });

  it("leaves an existing bot draft in place while another usage edit is unavailable", async () => {
    openBotSettings("protected-task", "protected-chat", null, null);
    const [edit] = await openBots("discord", [BOT]);

    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(edit).toHaveProperty("disabled", false);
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

  it("draws the picture the usage read carried for a task that is not open", () => {
    draw({ ...BOT, appearance: READ_LOOK });

    expectDrawn(READ_LOOK);
  });

  it("draws the chat id's own figure when the usage read carries no picture", () => {
    draw(BOT);

    expectDrawn(null);
  });

  it("draws an open task's row over the usage read, and redraws as the row changes", () => {
    const handle = warmTask(BOT.taskId, [botRow(BOT.botOwnerKey, ROW_LOOK)]);
    draw({ ...BOT, appearance: READ_LOOK });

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

  it("draws the chat id's own figure when the open task's row has no picture", () => {
    warmTask(BOT.taskId, [botRow(BOT.botOwnerKey, undefined)]);
    draw({ ...BOT, appearance: READ_LOOK });

    expectDrawn(null);
  });

  it("keeps the usage read's picture when the open task's row is another owner's", () => {
    warmTask(BOT.taskId, [botRow("owner-other", ROW_LOOK)]);
    draw({ ...BOT, appearance: READ_LOOK });

    expectDrawn(READ_LOOK);
  });
});
