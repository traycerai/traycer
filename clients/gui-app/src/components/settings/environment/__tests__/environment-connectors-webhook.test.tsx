import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import "./environment-mcp-servers-test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  coolAllEpics,
  chatProjection,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  BotServiceRow,
  BotServiceTile,
} from "@/components/settings/environment/bot-service-entry";
import { WEBHOOK_SERVICE } from "@/components/settings/environment/bot-service";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { draftTabIntent } from "@/lib/tab-navigation/intents";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import {
  CONNECTOR_SERVICES_PATH,
  MCP_SERVERS_PATH,
} from "./environment-connectors-support";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { negotiateMethods, WINDOW_HOST_ID } from "./mcp-skills-test-support";
import {
  authnAnswer,
  mountSignedInTeamPage,
  personalPoolSource,
  poolSource,
  TEAM_TEST_VIEWER,
} from "./team-configuration-test-support";
import {
  connectorNamed,
  menuOf,
  waitForOffer,
} from "./connector-list-test-support";
import { epicPathname } from "@/lib/routes";

const opened = vi.hoisted(() => ({
  tabs: vi.fn(),
  newBot: vi.fn(),
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: (_navigate: unknown, intent: unknown) => {
    opened.tabs(intent);
    return true;
  },
  openEpicTabIntent: (input: { readonly epicId: string }) => ({
    epicId: input.epicId,
  }),
}));
vi.mock("@/lib/bots-in-tasks/start-thread", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/start-thread")
  >()),
  createTaskBotWithDraft: opened.newBot,
}));

const TASK = "webhook-task";
const ASSISTANT_TASK = assistantTaskIdFor(TEAM_TEST_VIEWER);
const HOSTS_PATH = "/api/v3/environments/env-a/hosts";
const HOSTS_UNREAD = "Couldn’t load the computers.";
const closeSettings = vi.fn();

interface HostRow {
  readonly hostId: string;
  readonly hostKind: "personal" | "sandbox";
}

function hostsAnswer(
  rows: readonly HostRow[],
  request: { readonly url: string },
): EnvironmentTransportAnswer {
  const inventory =
    new URL(request.url).searchParams.get("include") === "inventory";
  return authnAnswer(200, {
    hosts: rows.map(({ hostId, hostKind }) =>
      inventory
        ? {
            hostId,
            purgePending: false,
            sandboxState: hostKind === "sandbox" ? "awake" : null,
          }
        : {
            hostId,
            hostName: hostId,
            hostPlatform: "darwin",
            enrolledByUserId: "u-1",
            hostKind,
            boundAt: 1,
            reportedAt: 1,
            online: true,
            purgePending: false,
            hasLocalRow: false,
            items: [],
          },
    ),
  });
}

function usageBot(id: string) {
  return {
    taskId: TASK,
    botOwnerKey: TEAM_TEST_VIEWER,
    botChatId: id,
    title: id,
  };
}

function webhooksOf(
  ids: readonly string[],
): ConnectorUsageResponse["webhooks"] {
  return { complete: true, total: ids.length, bots: ids.map(usageBot) };
}

const UNREAD_WEBHOOKS: ConnectorUsageResponse["webhooks"] = {
  complete: false,
  total: null,
  bots: [],
};

const PERSONAL_ENVIRONMENTS = {
  environments: [
    {
      environmentId: "env-personal",
      ownerKind: "user" as const,
      ownerId: TEAM_TEST_VIEWER,
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner" as const,
      kind: "personal" as const,
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

/** Settings asked to open at Webhook. */
function openSettingsAtWebhook(): void {
  armSettingsOpenIntent({
    section: "mcp-servers",
    tab: "webhook",
    draft: null,
    hostId: null,
    resetToGeneral: false,
  });
}

/** Holds the usage read back until `answer` gives the first count. */
function holdFirstCount(usage: Usage) {
  let resolveCount: (
    webhooks: ConnectorUsageResponse["webhooks"],
  ) => void = () => undefined;
  const firstCount = new Promise<ConnectorUsageResponse["webhooks"]>(
    (resolve) => {
      resolveCount = resolve;
    },
  );
  usage.pending = firstCount;
  return {
    answer: async () => {
      usage.pending = null;
      usage.webhooks = webhooksOf(["one"]);
      await act(async () => {
        resolveCount(webhooksOf(["one"]));
        await firstCount;
      });
    },
  };
}

/** Answers the usage read with whatever `webhooks` or `pending` holds then. */
class Usage implements BotConnectorSettingsClient {
  webhooks: ConnectorUsageResponse["webhooks"] = webhooksOf([]);
  editable: readonly ConnectorEditableBot[] = [];
  refused = false;
  pending: Promise<ConnectorUsageResponse["webhooks"]> | null = null;
  reads = 0;
  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op === "bots.list" && this.editable.length > 0)
      return {
        kind: "ok",
        answer: { op: request.op, bots: [...this.editable] },
      };
    if (request.op !== "usage.list") return { kind: "not_found" };
    if (request.part === "github")
      return emptyConnectorUsage(request.environmentId);
    this.reads += 1;
    if (this.refused) return { kind: "not_found" };
    const webhooks = this.pending === null ? this.webhooks : await this.pending;
    return {
      kind: "ok",
      answer: {
        op: "usage.list",
        usage: {
          environmentId: "env-a",
          installs: [],
          webhooks,
        },
      },
    };
  }
}

/** The task open on screen, its chats answered, holding these bots by host. */
function openTask(bots: Readonly<Record<string, string>>): void {
  openTaskOf(TASK, bots);
}

function openTaskOf(
  taskId: string,
  bots: Readonly<Record<string, string>>,
): void {
  const task = warmTask(
    taskId,
    Object.entries(bots).map(([name, hostId]) =>
      chatProjection(name, {
        title: name,
        chatKind: "bot",
        userId: TEAM_TEST_VIEWER,
        hostId,
      }),
    ),
  );
  act(() => {
    task.store.setState({
      snapshotLoaded: true,
      chatRecordListAuthoritative: true,
      permissionRole: "owner",
    });
    useEpicCanvasStore.getState().openEpicTab(taskId, "Launch plan");
  });
}

async function mountPage(role: "editor" | "viewer", initialPath: string) {
  return mountPageOver(
    poolSource(role),
    {
      ...handlers({ servers: () => [], hostServers: [] }),
      "environment.configuration.revision": () => ({ revision: "1" }),
    },
    initialPath,
  );
}

/** Personal, where this computer's own status is `status`. */
async function mountPersonalPage(
  status: () => Promise<EnvironmentStatusResponseV14>,
) {
  return mountPageOver(
    personalPoolSource(),
    {
      ...handlers({ servers: () => [], hostServers: [] }),
      "environment.configuration.revision": () => ({ revision: "1" }),
      "environment.list": () => PERSONAL_ENVIRONMENTS,
      "environment.status": status,
    },
    "/",
  );
}

async function mountPageOver(
  source: Parameters<typeof mountSignedInTeamPage>[0],
  hostHandlers: Parameters<typeof mountSignedInTeamPage>[1],
  initialPath: string,
) {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(source, hostHandlers);
  harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () =>
    authnAnswer(200, { servers: [] }),
  );
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    authnAnswer(200, { connectors: [] }),
  );
  const usage = new Usage();
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <BotConnectorSettingsClientContext value={usage}>
          <EnvironmentMcpServersPage />
        </BotConnectorSettingsClientContext>
      ),
    }),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  await router.load();
  const show = () =>
    render(<RouterProvider router={router} />, { wrapper: harness.Wrapper });
  const reread = () => act(() => harness.queryClient.invalidateQueries());
  return { harness, usage, show, reread };
}

/** The tile, once the page has signed in and drawn its list. */
async function webhookTile(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Webhook" }, { timeout: 10_000 });
}

/** The search field of a page that has drawn its list. */
async function searchbox(): Promise<HTMLElement> {
  await webhookTile();
  return screen.getByRole("searchbox", { name: "Search connectors" });
}

/** What the open picker offers, in order. */
async function offered(): Promise<string[]> {
  const dialog = await screen.findByRole("dialog", {
    name: "Which bot should get the webhook?",
  });
  return Array.from(
    dialog.querySelectorAll<HTMLButtonElement>("ul > li > button"),
  ).map(
    (button) =>
      button.querySelector("span.flex.flex-col > span")?.textContent ??
      button.textContent,
  );
}

function menuItemTexts(): string[] {
  const dialog = screen.getByRole("dialog", {
    name: "Which bot should get the webhook?",
  });
  return Array.from(
    dialog.querySelectorAll<HTMLButtonElement>("ul > li > button"),
  ).map(
    (button) =>
      button.querySelector("span.flex.flex-col > span")?.textContent ??
      button.textContent,
  );
}

afterEach(() => {
  cleanup();
  closeBotSettings();
  useBotSettingsDialogStore.setState({ pendingUsage: null });
  coolAllEpics();
  useEpicCanvasStore.getState().closeTabsForEpics([TASK, ASSISTANT_TASK]);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useSurfaceHostSelectionStore.setState(
    useSurfaceHostSelectionStore.getInitialState(),
    true,
  );
  setSystemTabModalApi(null);
  resetSettingsOpenIntentForTests();
  vi.clearAllMocks();
});

describe("Webhook in Connectors", () => {
  it.each(["tile", "row"] as const)(
    "does not open the chooser from a held Webhook %s while another write is pending",
    async (surface) => {
      const onPicking = vi.fn();
      const common = {
        service: WEBHOOK_SERVICE,
        environmentId: "env-a",
        picking: false,
        onPicking,
        held: true,
        canEdit: true,
      } as const;
      render(
        surface === "tile" ? (
          <BotServiceTile {...common} />
        ) : (
          <BotServiceRow
            {...common}
            usedBy={{
              environmentId: "env-a",
              installKey: null,
              connectedBy: null,
              connected: true,
              bots: [],
              more: 0,
            }}
          />
        ),
      );
      const trigger = screen.getByRole("button", {
        name: surface === "tile" ? "Webhook" : "Add a bot",
      });
      expect(trigger.getAttribute("aria-disabled")).toBe("true");

      await userEvent.click(trigger);

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(onPicking).not.toHaveBeenCalled();
    },
  );

  it("is a tile found by name and under Development", async () => {
    const page = await mountPage("editor", "/");
    page.show();
    await webhookTile();
    const chip = (name: string) =>
      userEvent.click(
        within(screen.getByRole("group", { name: "Category" })).getByRole(
          "button",
          { name },
        ),
      );

    await chip("Productivity");
    expect(screen.queryByRole("button", { name: "Webhook" })).toBeNull();
    await chip("Development");
    expect(screen.getByRole("button", { name: "Webhook" })).toBeTruthy();

    await userEvent.type(await searchbox(), "webhook");
    expect(screen.getByRole("button", { name: "Webhook" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Connect Webhook" }),
    ).toBeNull();
  });

  it("offers Webhook bots in the editable list’s order, keeping current names and local-only bots", async () => {
    openTask({ "Release bot": "host-a", "New arrival": "host-a" });
    const page = await mountPage("editor", "/");
    page.usage.editable = [
      { ...usageBot("Docs bot"), taskTitle: "Manual", taskId: "other" },
      {
        ...usageBot("Release bot"),
        taskTitle: "Launch plan",
        title: "Old name",
      },
    ];
    page.show();
    await userEvent.click(await webhookTile());
    await screen.findByText("Docs bot");
    expect(await offered()).toEqual([
      "New bot",
      "Docs bot",
      "Release bot",
      "New arrival",
    ]);
  });

  it("offers the open task's bots after New bot, and keeps the search", async () => {
    openTask({ "Release bot": "host-a", "Docs bot": "host-a" });
    const page = await mountPage("editor", "/");
    page.show();
    await userEvent.type(await searchbox(), "webhook");

    await userEvent.click(await webhookTile());

    const items = await offered();
    expect(items).toEqual(["New bot", "Docs bot", "Release bot"]);
    expect(
      within(
        screen.getByRole("dialog", {
          name: "Which bot should get the webhook?",
        }),
      ).getByRole("button", { name: /Release bot.*Launch plan/u }),
    ).toBeTruthy();
    // The page is hidden from role queries while the menu holds it.
    expect(screen.getByRole("searchbox", { hidden: true })).toHaveProperty(
      "value",
      "webhook",
    );
  });

  it("leaves Settings for the chosen bot's task and asks to add a webhook there", async () => {
    openTask({ "Release bot": "host-a" });
    setSystemTabModalApi({
      ...systemTabModalApiFixture(() => undefined),
      active: { kind: "settings", section: "mcp-servers" },
      close: closeSettings,
    });
    const page = await mountPage("editor", "/");
    page.show();
    await userEvent.click(await webhookTile());

    await userEvent.click(
      await screen.findByRole("button", { name: /Release bot/u }),
    );

    expect(closeSettings).toHaveBeenCalledTimes(1);
    expect(opened.tabs).toHaveBeenCalledExactlyOnceWith({ epicId: TASK });
    expect(useBotSettingsDialogStore.getState().pendingUsage).toMatchObject({
      bot: {
        taskId: TASK,
        botOwnerKey: TEAM_TEST_VIEWER,
        botChatId: "Release bot",
      },
      initialTab: "triggers",
      webhook: { kind: "add" },
    });
  });

  it("waits for the environment's computers before offering any bot, then offers only bots on them", async () => {
    openTask({ "Listed bot": "host-b", "Elsewhere bot": "host-a" });
    let answerHosts: (rows: readonly HostRow[]) => void = () => undefined;
    const hostsRead = new Promise<readonly HostRow[]>((resolve) => {
      answerHosts = resolve;
    });
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, (request) =>
      hostsRead.then((rows) => hostsAnswer(rows, request)),
    );
    page.show();
    await userEvent.click(await webhookTile());

    const menu = await screen.findByRole("dialog");
    expect(within(menu).getByTestId("muted-agent-spinner")).toBeTruthy();
    expect(menuItemTexts()).toEqual([]);

    await act(async () => {
      answerHosts([{ hostId: "host-b", hostKind: "personal" }]);
      await hostsRead;
    });

    await waitForOffer(() =>
      expect(menuItemTexts()).toEqual(["New bot", "Listed bot"]),
    );
    expect(within(menu).queryByTestId("muted-agent-spinner")).toBeNull();
  });

  it("starts a new bot in the open task on the environment's computers, this computer first and sandboxes last", async () => {
    openTask({});
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, (request) =>
      hostsAnswer(
        [
          { hostId: "host-b", hostKind: "sandbox" },
          { hostId: "host-teammate", hostKind: "personal" },
          { hostId: "host-a", hostKind: "personal" },
          { hostId: WINDOW_HOST_ID, hostKind: "personal" },
        ],
        request,
      ),
    );
    page.show();
    await userEvent.click(await webhookTile());

    await screen.findByRole("dialog");
    await waitForOffer(() => {
      expect(
        within(screen.getByRole("dialog")).queryByTestId("muted-agent-spinner"),
      ).toBeNull();
      expect(menuItemTexts()).toEqual(["New bot"]);
    });
    await userEvent.click(screen.getByRole("button", { name: "New bot" }));

    expect(opened.newBot).toHaveBeenCalledExactlyOnceWith(
      TASK,
      "Add a webhook.",
      [WINDOW_HOST_ID, "host-a", "host-b"],
    );
    expect(opened.tabs).toHaveBeenCalledExactlyOnceWith({ epicId: TASK });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("offers New bot only once this computer's status answers, and starts it here first", async () => {
    openTask({ "Release bot": "host-a" });
    const status = Promise.withResolvers<EnvironmentStatusResponseV14>();
    const page = await mountPersonalPage(() => status.promise);
    // A host that never offered its status counts as not moved to Personal.
    negotiateMethods({
      ...ALL_METHODS,
      "environment.status": { major: 1, minor: 4 },
    });
    page.harness.cloudResponses.set(
      "GET /api/v3/environments/env-personal/hosts",
      (request) =>
        hostsAnswer([{ hostId: "host-a", hostKind: "personal" }], request),
    );
    page.show();
    await userEvent.click(await webhookTile());

    const menu = await screen.findByRole("dialog");
    // The other computer's bot is there; only this computer is still unread.
    await waitForOffer(() => expect(menuItemTexts()).toEqual(["Release bot"]));
    expect(within(menu).getByTestId("muted-agent-spinner")).toBeTruthy();

    await act(async () => {
      status.resolve(environmentStatusFixture({}));
      await status.promise;
    });
    await waitForOffer(() =>
      expect(menuItemTexts()).toEqual(["New bot", "Release bot"]),
    );
    await userEvent.click(screen.getByRole("button", { name: "New bot" }));

    expect(opened.newBot).toHaveBeenCalledExactlyOnceWith(
      TASK,
      "Add a webhook.",
      [WINDOW_HOST_ID, "host-a"],
    );
  });

  it("offers no New bot without a computer in the directory, and No bots available with no bot either", async () => {
    openTask({ "Teammate bot": "host-teammate" });
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, (request) =>
      hostsAnswer([{ hostId: "host-teammate", hostKind: "personal" }], request),
    );
    page.show();
    await userEvent.click(await webhookTile());

    await screen.findByRole("dialog");
    await waitForOffer(() => {
      expect(
        within(screen.getByRole("dialog")).queryByTestId("muted-agent-spinner"),
      ).toBeNull();
      expect(menuItemTexts()).toEqual(["Teammate bot"]);
    });

    act(() => {
      useEpicCanvasStore.getState().closeTabsForEpics([TASK]);
    });

    expect(menuItemTexts()).toEqual([]);
    expect(screen.getByText("No bots available")).toBeTruthy();
  });

  it("shows its loading row with no New bot while the open task is still loading, then offers New bot", async () => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTab(TASK, "Launch plan");
    const page = await mountPage(
      "editor",
      epicPathname({ epicId: TASK, tabId }),
    );
    page.show();
    await userEvent.click(await webhookTile());

    const menu = await screen.findByRole("dialog");
    await waitForOffer(() =>
      expect(page.harness.queryClient.isFetching()).toBe(0),
    );
    expect(within(menu).getByTestId("muted-agent-spinner")).toBeTruthy();
    expect(menuItemTexts()).toEqual([]);

    const task = warmTask(TASK, []);
    act(() => {
      task.store.setState({
        snapshotLoaded: false,
        chatRecordListAuthoritative: true,
        permissionRole: "owner",
      });
    });
    expect(within(menu).getByTestId("muted-agent-spinner")).toBeTruthy();
    expect(menuItemTexts()).toEqual([]);

    act(() => {
      task.store.setState({
        snapshotLoaded: true,
        chatRecordListAuthoritative: false,
        chatRecordListFailed: false,
        permissionRole: "owner",
      });
    });
    expect(within(menu).getByTestId("muted-agent-spinner")).toBeTruthy();
    expect(menuItemTexts()).toEqual([]);

    act(() => {
      task.store.setState({ chatRecordListAuthoritative: true });
    });
    expect(within(menu).queryByTestId("muted-agent-spinner")).toBeNull();
    expect(menuItemTexts()).toEqual(["New bot"]);
  });

  it("starts a new task when the open one is the assistant's, which holds one bot", async () => {
    openTaskOf(ASSISTANT_TASK, { Tracy: WINDOW_HOST_ID });
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, (request) =>
      hostsAnswer([{ hostId: WINDOW_HOST_ID, hostKind: "personal" }], request),
    );
    page.show();
    await userEvent.click(await webhookTile());

    await screen.findByRole("dialog");
    await waitForOffer(() =>
      expect(menuItemTexts()).toEqual(["New bot", "Tracy"]),
    );
    await userEvent.click(screen.getByRole("button", { name: "New bot" }));

    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(opened.newBot).not.toHaveBeenCalled();
  });

  it("starts a new task when the open task could not be loaded", async () => {
    const task = warmTask(TASK, []);
    act(() => {
      task.store.setState({
        snapshotLoaded: false,
        snapshotFetchError: {
          code: "LOCAL_STORE_UNAVAILABLE",
          message: "Task unavailable",
          upgradeGuidance: null,
        },
        chatRecordListAuthoritative: true,
      });
      useEpicCanvasStore.getState().openEpicTab(TASK, "Launch plan");
    });
    const page = await mountPage("editor", "/");
    page.show();
    await userEvent.click(await webhookTile());

    await screen.findByRole("dialog");
    await waitForOffer(() => expect(menuItemTexts()).toEqual(["New bot"]));
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "New bot",
      }),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "New bot" }));

    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(opened.newBot).not.toHaveBeenCalled();
  });

  it("offers only New bot, with no heading, and opens a new task begun with the service when none is open", async () => {
    setSystemTabModalApi({
      ...systemTabModalApiFixture(() => undefined),
      active: { kind: "settings", section: "mcp-servers" },
      close: closeSettings,
    });
    const page = await mountPage("editor", "/");
    page.show();
    await userEvent.click(await webhookTile());

    await screen.findByRole("dialog");
    await waitForOffer(() => expect(menuItemTexts()).toEqual(["New bot"]));
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "New bot",
      }),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "New bot" }));

    expect(closeSettings).toHaveBeenCalledTimes(1);
    expect(opened.newBot).not.toHaveBeenCalled();
    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    const [draft] = drafts;
    expect(draft.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Add a webhook." }],
        },
      ],
    });
    expect(draft.intro?.kind).toBe("task");
    expect(opened.tabs).toHaveBeenCalledExactlyOnceWith(
      draftTabIntent(draft.id),
    );
  });

  it("counts the bots that have a webhook and keeps the count over an unread one", async () => {
    const page = await mountPage("editor", "/");
    page.usage.webhooks = webhooksOf(["one"]);
    page.show();
    expect(await screen.findByText("1 bot")).toBeTruthy();

    page.usage.webhooks = webhooksOf(["one", "two"]);
    await page.reread();
    expect(await screen.findByText("2 bots")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Webhook" })).toBeNull();

    page.usage.webhooks = UNREAD_WEBHOOKS;
    await page.reread();
    expect(screen.getByText("2 bots")).toBeTruthy();

    await userEvent.click(
      within(connectorNamed("Webhook")).getByRole("button", {
        name: "Add a bot",
      }),
    );
    expect(await offered()).toEqual(["New bot"]);
    expect(
      screen.getByRole("dialog", {
        name: "Which bot should get the webhook?",
      }),
    ).toBeTruthy();
  });

  it("opens its bots from the same button as a connector's row, each with its Edit", async () => {
    const page = await mountPage("editor", "/");
    page.usage.webhooks = webhooksOf(["one", "two"]);
    page.show();

    await userEvent.click(
      await screen.findByRole("button", { name: "2 bots" }),
    );

    const row = connectorNamed("Webhook");
    expect(row.querySelector("[data-connector-status]")?.textContent).toBe(
      "Connected",
    );
    await userEvent.click(
      within(row).getByRole("button", { name: "Edit two" }),
    );
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: TASK,
      botChatId: "two",
      initialTab: "triggers",
    });
  });

  it("stays a tile when the webhook bots were never read", async () => {
    const page = await mountPage("editor", "/");
    page.usage.webhooks = UNREAD_WEBHOOKS;
    page.show();

    await webhookTile();
    await page.reread();

    expect(screen.getByRole("button", { name: "Webhook" })).toBeTruthy();
    expect(
      within(connectorNamed("Webhook")).queryByRole("button", {
        name: "Add a bot",
      }),
    ).toBeNull();
  });

  it("cannot be added to a bot by someone who can't edit the environment", async () => {
    const page = await mountPage("viewer", "/");
    page.show();
    expect(await webhookTile()).toHaveProperty("disabled", true);

    page.usage.webhooks = webhooksOf(["one"]);
    await page.reread();

    expect(await screen.findByText("1 bot")).toBeTruthy();
    expect(menuOf(connectorNamed("Webhook"))).toEqual([]);
  });

  it("waits for the first count when Settings opens at Webhook, opens on the row and stays open across rereads", async () => {
    openTask({ "Release bot": "host-a" });
    openSettingsAtWebhook();
    const page = await mountPage("editor", "/");
    const held = holdFirstCount(page.usage);
    const seenMenus: string[] = [];
    const observer = new MutationObserver(() => {
      for (const menu of document.body.querySelectorAll('[role="menu"]')) {
        seenMenus.push(menu.textContent);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      const first = page.show();
      await webhookTile();
      await waitForOffer(() => expect(page.usage.reads).toBe(1));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(await searchbox()).toHaveProperty("value", "webhook");
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();

      await held.answer();

      const menu = await screen.findByRole("dialog");
      expect(
        within(menu).getByRole("heading", {
          name: "Which bot should get the webhook?",
        }),
      ).toBeTruthy();
      expect(seenMenus.some((text) => text.includes("Launch plan"))).toBe(
        false,
      );
      expect(screen.getByRole("searchbox", { hidden: true })).toHaveProperty(
        "value",
        "webhook",
      );

      page.usage.webhooks = webhooksOf(["one", "two"]);
      await page.reread();
      expect(await screen.findByText("2 bots")).toBeTruthy();
      expect(
        within(screen.getByRole("dialog")).getByText(
          "Which bot should get the webhook?",
        ),
      ).toBeTruthy();

      first.unmount();
      page.show();

      expect(await screen.findByText("2 bots")).toBeTruthy();
      expect(
        screen.getByRole("searchbox", { name: "Search connectors" }),
      ).toHaveProperty("value", "");
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      observer.disconnect();
    }
  });

  it("keeps the search the person changes before the first count, and opens no menu", async () => {
    openTask({ "Release bot": "host-a" });
    openSettingsAtWebhook();
    const page = await mountPage("editor", "/");
    const held = holdFirstCount(page.usage);
    page.show();
    const search = await searchbox();
    expect(search).toHaveProperty("value", "webhook");

    await userEvent.type(search, "{Backspace>4}");
    await held.answer();

    expect(await screen.findByText("1 bot")).toBeTruthy();
    expect(search).toHaveProperty("value", "web");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("drops the request to open at Webhook when the person leaves before the first count", async () => {
    openTask({ "Release bot": "host-a" });
    openSettingsAtWebhook();
    const page = await mountPage("editor", "/");
    const held = holdFirstCount(page.usage);
    const first = page.show();
    expect(await searchbox()).toHaveProperty("value", "webhook");

    first.unmount();
    page.show();
    await webhookTile();
    await held.answer();

    expect(await screen.findByText("1 bot")).toBeTruthy();
    expect(
      screen.getByRole("searchbox", { name: "Search connectors" }),
    ).toHaveProperty("value", "");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says the hosts couldn't be loaded when the host list fails", async () => {
    openTask({ "Release bot": "host-a" });
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, () =>
      authnAnswer(500, {}),
    );
    page.show();
    await userEvent.click(await webhookTile());

    const menu = await screen.findByRole("dialog");
    await waitForOffer(() => expect(menuItemTexts()).toEqual([]));
    expect(within(menu).queryByTestId("muted-agent-spinner")).toBeNull();
    expect(within(menu).getByText(HOSTS_UNREAD)).toBeTruthy();
  });

  it.each([
    { list: "names this computer", listed: [WINDOW_HOST_ID, "host-a"] },
    { list: "leaves this computer out", listed: ["host-a"] },
  ])(
    "says the hosts couldn't be loaded, and keeps the other bots, when this computer's status fails and the Personal list $list",
    async ({ listed }) => {
      openTask({ "Release bot": "host-a" });
      const page = await mountPersonalPage(() =>
        Promise.reject(new Error("status read failed")),
      );
      page.harness.cloudResponses.set(
        "GET /api/v3/environments/env-personal/hosts",
        (request) =>
          hostsAnswer(
            listed.map((hostId) => ({ hostId, hostKind: "personal" })),
            request,
          ),
      );
      page.show();
      await userEvent.click(await webhookTile());

      const menu = await screen.findByRole("dialog");
      await waitForOffer(() =>
        expect(menuItemTexts()).toEqual(["New bot", "Release bot"]),
      );
      expect(within(menu).queryByTestId("muted-agent-spinner")).toBeNull();
      expect(screen.getByText(HOSTS_UNREAD)).toBeTruthy();
    },
  );

  it("opens on the tile when Settings opens at Webhook and the count read is refused", async () => {
    openTask({ "Release bot": "host-a" });
    openSettingsAtWebhook();
    const page = await mountPage("editor", "/");
    page.usage.refused = true;
    page.show();

    const menu = await screen.findByRole("dialog", undefined, {
      timeout: 10_000,
    });
    expect(within(menu).getByText("Launch plan")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Webhook", hidden: true }),
    ).toBeTruthy();
    expect(screen.getByRole("searchbox", { hidden: true })).toHaveProperty(
      "value",
      "webhook",
    );
  });
});
