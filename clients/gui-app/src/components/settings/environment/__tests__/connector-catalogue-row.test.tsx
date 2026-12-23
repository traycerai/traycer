import { useState, type ReactNode } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  ConnectorCatalogueList,
  ConnectorCatalogueRow,
} from "../connector-catalogue-row";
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

const ENVIRONMENT_ID = "env_01J0000000000000000000000A";
const OWNERSHIP_GENERATION = "00000000-0000-4000-8000-000000000001";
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

function service(
  catalogueId: string,
  installKey: string,
): EnvironmentConnectorSummary {
  const provider = catalogueId;
  return {
    catalogueId,
    tools: null,
    events: {
      status: "connected",
      installs: [
        {
          id: installKey,
          environmentId: ENVIRONMENT_ID,
          provider,
          vendorAccountId: null,
          vendorAccountLabel: null,
          botAddress: null,
          status: "connected",
          statusReason: null,
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey,
        ownershipGeneration: OWNERSHIP_GENERATION,
        credentialRevision: 1,
      },
    },
  };
}

function usage(
  ...installs: ConnectorUsageResponse["installs"]
): ConnectorUsageResponse {
  return { environmentId: ENVIRONMENT_ID, installs };
}

type UsageBot = ConnectorUsageResponse["installs"][number]["bots"][number];

function install(
  provider: "slack" | "sentry" | "discord",
  installKey: string,
  bots: readonly UsageBot[],
): ConnectorUsageResponse["installs"][number] {
  return {
    provider,
    installKey,
    ownershipGeneration: OWNERSHIP_GENERATION,
    complete: true,
    total: bots.length,
    bots: [...bots],
  };
}

function routerTree(component: () => ReactNode) {
  const rootRoute = createRootRoute({ component });
  return createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function CatalogueFixture(): ReactNode {
  const [search, setSearch] = useState("");
  const slack = service("slack", "slack-install");
  const sentry = service("sentry", "sentry-install");
  const discord = service("discord", "slack-install");
  const discordUsage: ConnectorUsageResponse = {
    environmentId: ENVIRONMENT_ID,
    installs: [
      {
        provider: "discord",
        installKey: "slack-install",
        ownershipGeneration: "00000000-0000-4000-8000-000000000002",
        complete: true,
        total: 1,
        bots: [BOT],
      },
    ],
  };
  const rows = [
    {
      key: "linear",
      connected: false,
      content: (
        <ConnectorCatalogueRow
          environmentId={null}
          name="Linear"
          catalogueId="linear"
          serverId={null}
          canEdit
          service={undefined}
          usage={undefined}
          connected={false}
          actions={null}
        />
      ),
    },
    {
      key: "sentry",
      connected: true,
      content: (
        <ConnectorCatalogueRow
          environmentId={null}
          name="Sentry"
          catalogueId="sentry"
          serverId={null}
          canEdit
          service={sentry}
          usage={usage(install("sentry", "sentry-install", [BOT]))}
          connected
          actions={null}
        />
      ),
    },
    {
      key: "slack",
      connected: true,
      content: (
        <ConnectorCatalogueRow
          environmentId={null}
          name="Slack"
          catalogueId="slack"
          serverId={null}
          canEdit
          service={slack}
          usage={usage(install("slack", "slack-install", [BOT, OTHER_BOT]))}
          connected
          actions={null}
        />
      ),
    },
    {
      key: "discord",
      connected: true,
      content: (
        <ConnectorCatalogueRow
          environmentId={null}
          name="Discord"
          catalogueId="discord"
          serverId={null}
          canEdit
          service={discord}
          usage={discordUsage}
          connected
          actions={null}
        />
      ),
    },
  ];
  return (
    <ConnectorCatalogueList
      loading={false}
      rows={rows.filter(({ key }) => key.includes(search.toLowerCase()))}
      search={search}
      onSearch={setSearch}
    />
  );
}

function UsageLoadingFixture(): ReactNode {
  const [loading, setLoading] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setLoading((value) => !value)}>
        Toggle usage loading
      </button>
      <ConnectorCatalogueRow
        environmentId={null}
        name="Slack"
        catalogueId="slack"
        serverId={null}
        canEdit
        service={service("slack", "slack-install")}
        usage={
          loading ? "loading" : usage(install("slack", "slack-install", [BOT]))
        }
        connected
        actions={null}
      />
    </>
  );
}

function StatefulCatalogueChild(props: {
  readonly connected: boolean;
}): ReactNode {
  const [draft, setDraft] = useState("");
  const [expanded, setExpanded] = useState(false);
  return (
    <div>
      <input
        aria-label="Unsaved connector draft"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        {props.connected ? "Connected" : "Available"}
      </button>
      {expanded ? <p>Expanded details</p> : null}
    </div>
  );
}

function MovingRowFixture(): ReactNode {
  const [connected, setConnected] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setConnected(true)}>
        Resolve services
      </button>
      <ConnectorCatalogueList
        loading={!connected}
        search=""
        onSearch={() => undefined}
        rows={[
          {
            key: "stable-service",
            connected,
            content: <StatefulCatalogueChild connected={connected} />,
          },
        ]}
      />
    </>
  );
}

function row(label: string): HTMLElement {
  const element = screen.getByText(label, { exact: true }).closest("li");
  if (!(element instanceof HTMLElement))
    throw new Error(`Missing row for ${label}`);
  return element;
}

/** The bot's row in its own task, as an open task holds it. */
function botRow(userId: string, appearance: ChatAppearance | undefined) {
  return chatProjection(BOT.botChatId, {
    chatKind: "bot",
    userId,
    appearance,
  });
}

interface MascotPlaces {
  readonly button: HTMLElement;
  readonly listRow: HTMLElement;
}

/** Renders a connector used by `bot` alone and opens its bot list. */
async function openUsageOf(bot: UsageBot): Promise<MascotPlaces> {
  const user = userEvent.setup();
  const router = routerTree(() => (
    <ConnectorCatalogueRow
      environmentId={null}
      name="Slack"
      catalogueId="slack"
      serverId={null}
      canEdit
      service={service("slack", "slack-install")}
      usage={usage(install("slack", "slack-install", [bot]))}
      connected
      actions={null}
    />
  ));
  await router.load();
  render(<RouterProvider router={router} />);
  const button = screen.getByRole("button", { name: "1 bot" });
  await user.click(button);
  return { button, listRow: row(bot.title) };
}

/** Both places draw the figure `appearance` gives the bot's chat id. */
function expectDrawn(
  places: MascotPlaces,
  appearance: ChatAppearance | null,
): void {
  const drawn = (root: HTMLElement) =>
    within(root)
      .getByTestId(`bot-mascot-${BOT.botChatId}`)
      .querySelector('svg[data-slot="bot-mascot"]')?.innerHTML;
  expect(drawn(places.button)).toBe(
    mascotMarkup(BOT.botChatId, appearance, "xs"),
  );
  expect(drawn(places.listRow)).toBe(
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

describe("connector catalogue row", () => {
  it("shows the loading label while connector usage is fetching", async () => {
    const router = routerTree(() => (
      <ConnectorCatalogueRow
        environmentId={null}
        name="Linear"
        catalogueId="linear"
        serverId={null}
        canEdit
        service={service("linear", "linear-install")}
        usage="loading"
        connected
        actions={null}
      />
    ));
    await router.load();
    render(<RouterProvider router={router} />);

    expect(screen.getByText("Loading bots…", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Unknown", { exact: true })).toBeNull();
  });

  it("clears expanded usage details during a refetch and stays collapsed after it", async () => {
    const user = userEvent.setup();
    const router = routerTree(UsageLoadingFixture);
    await router.load();
    render(<RouterProvider router={router} />);

    await user.click(screen.getByRole("button", { name: "1 bot" }));
    expect(screen.getByText("Build bot", { exact: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit bot" })).toBeTruthy();
    expect(screen.getAllByTestId("bot-mascot-chat-a")).toHaveLength(2);
    expect(
      screen
        .getByRole("button", { name: "1 bot" })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    await user.click(
      screen.getByRole("button", { name: "Toggle usage loading" }),
    );
    expect(screen.getByText("Loading bots…", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Build bot", { exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit bot" })).toBeNull();
    expect(screen.queryByTestId("bot-mascot-chat-a")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Toggle usage loading" }),
    );
    expect(
      screen
        .getByRole("button", { name: "1 bot" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByText("Build bot", { exact: true })).toBeNull();
  });

  it("sorts connected rows first, shows unknown for a missing read, and filters by search", async () => {
    const user = userEvent.setup();
    const router = routerTree(CatalogueFixture);
    await router.load();
    render(<RouterProvider router={router} />);

    const list = screen.getByRole("list");
    const labels = within(list).getAllByText(
      /^(Slack|Sentry|Discord|Linear)$/u,
    );
    expect(labels[0]?.textContent).toBe("Sentry");
    expect(labels[1]?.textContent).toBe("Slack");
    expect(labels[2]?.textContent).toBe("Discord");
    expect(labels[3]?.textContent).toBe("Linear");
    expect(within(row("Discord")).getByText("Unknown")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 bot" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "2 bots" })).toBeTruthy();

    await user.type(
      screen.getByRole("searchbox", { name: "Search connectors" }),
      "sen",
    );
    expect(screen.queryByText("Slack", { exact: true })).toBeNull();
    expect(screen.getByText("Sentry", { exact: true })).toBeTruthy();
  });

  it("expands to Edit bot and opens a pending channels edit for the selected bot", async () => {
    const user = userEvent.setup();
    const router = routerTree(CatalogueFixture);
    await router.load();
    render(<RouterProvider router={router} />);

    await user.click(screen.getByRole("button", { name: "2 bots" }));
    const edit = screen.getAllByRole("button", { name: "Edit bot" })[0];
    await user.click(edit);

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
    const user = userEvent.setup();
    const router = routerTree(CatalogueFixture);
    await router.load();
    render(<RouterProvider router={router} />);

    await user.click(
      within(row("Sentry")).getByRole("button", { name: "1 bot" }),
    );
    const edit = within(row("Sentry")).getByRole("button", {
      name: "Edit bot",
    });
    await user.click(edit);

    expect(useBotSettingsDialogStore.getState().pendingUsage).toMatchObject({
      initialTab: "triggers",
      bot: BOT,
    });
  });

  it("clears a failed navigation without replacing an existing bot draft", async () => {
    const user = userEvent.setup();
    navigation.reject = true;
    const router = routerTree(CatalogueFixture);
    await router.load();
    render(<RouterProvider router={router} />);

    await user.click(screen.getByRole("button", { name: "2 bots" }));
    const edit = screen.getAllByRole("button", { name: "Edit bot" })[0];
    await user.click(edit);

    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
  });

  it("leaves an existing bot draft in place while another usage edit is unavailable", async () => {
    const user = userEvent.setup();
    openBotSettings("protected-task", "protected-chat", null, null);
    const router = routerTree(CatalogueFixture);
    await router.load();
    render(<RouterProvider router={router} />);

    await user.click(screen.getByRole("button", { name: "2 bots" }));
    const edit = screen.getAllByRole("button", { name: "Edit bot" })[0];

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

  it("keeps an unsaved draft and expanded state when a keyed row becomes connected", async () => {
    const user = userEvent.setup();
    const router = routerTree(MovingRowFixture);
    await router.load();
    render(<RouterProvider router={router} />);

    const draft = screen.getByRole("textbox", {
      name: "Unsaved connector draft",
    });
    await user.type(draft, "my local setup");
    await user.click(screen.getByRole("button", { name: "Available" }));
    expect(
      screen.queryByRole("heading", { name: /^(Connected|Available)/u }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Resolve services" }));

    expect(screen.getByDisplayValue("my local setup")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Connected" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.getByText("Expanded details")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Connected 1" })).toBeTruthy();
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
    const places = await openUsageOf({ ...BOT, appearance: READ_LOOK });

    expectDrawn(places, READ_LOOK);
  });

  it("draws the chat id's own figure when the usage read carries no picture", async () => {
    const places = await openUsageOf(BOT);

    expectDrawn(places, null);
  });

  it("draws an open task's row over the usage read, and redraws as the row changes", async () => {
    const handle = warmTask(BOT.taskId, [botRow(BOT.botOwnerKey, ROW_LOOK)]);
    const places = await openUsageOf({ ...BOT, appearance: READ_LOOK });

    expectDrawn(places, ROW_LOOK);

    const nextLook: ChatAppearance = { ...ROW_LOOK, color: "#f59e0b" };
    const changed = botRow(BOT.botOwnerKey, nextLook);
    act(() => {
      handle.store.setState({
        chats: { allIds: [changed.id], byId: { [changed.id]: changed } },
      });
    });

    expectDrawn(places, nextLook);
  });

  it("draws the chat id's own figure when the open task's row has no picture", async () => {
    warmTask(BOT.taskId, [botRow(BOT.botOwnerKey, undefined)]);
    const places = await openUsageOf({ ...BOT, appearance: READ_LOOK });

    expectDrawn(places, null);
  });

  it("keeps the usage read's picture when the open task's row is another owner's", async () => {
    warmTask(BOT.taskId, [botRow("owner-other", ROW_LOOK)]);
    const places = await openUsageOf({ ...BOT, appearance: READ_LOOK });

    expectDrawn(places, READ_LOOK);
  });
});
