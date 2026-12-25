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
const PERSONAL_HOSTS_PATH = "/api/v3/environments/env-personal/hosts";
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
  /** The bots this person may change, by their titles. */
  editable: readonly string[] = [];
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
    if (request.op === "bots.list")
      return {
        kind: "ok",
        answer: {
          op: request.op,
          bots: this.editable.map((title) => ({
            ...usageBot(title),
            taskTitle: "Launch plan",
          })),
        },
      };
    if (request.op !== "usage.list") return { kind: "not_found" };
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

/** What a picker's row says of a bot. */
function rowOf(title: string): string {
  return `${title}Launch plan`;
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

function menuItemTexts(): string[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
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

  it("offers every bot the person may change, over its task's name, then New bot, and keeps the search", async () => {
    const page = await mountPage("editor", "/");
    page.usage.editable = ["Docs bot", "Release bot"];
    page.show();
    await userEvent.type(await searchbox(), "webhook");

    await userEvent.click(await webhookTile());

    await screen.findByRole("menu", { name: "Add a webhook to" });
    await waitForOffer(() =>
      expect(menuItemTexts()).toEqual([
        rowOf("Docs bot"),
        rowOf("Release bot"),
        "New bot",
      ]),
    );
    const heading = within(screen.getByRole("menu")).getByText(
      "Add a webhook to",
    );
    expect(heading.classList.contains("normal-case")).toBe(true);
    // The page is hidden from role queries while the menu holds it.
    expect(screen.getByRole("searchbox", { hidden: true })).toHaveProperty(
      "value",
      "webhook",
    );
  });

  it("opens the chosen bot over Settings, adding a webhook", async () => {
    const page = await mountPage("editor", "/");
    page.usage.editable = ["Release bot"];
    page.show();
    await userEvent.click(await webhookTile());

    await userEvent.click(
      await screen.findByRole("menuitem", { name: /^Release bot/ }),
    );

    expect(opened.tabs).not.toHaveBeenCalled();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: TASK,
      botOwnerKey: TEAM_TEST_VIEWER,
      botChatId: "Release bot",
      initialTab: "triggers",
      webhook: { kind: "add" },
    });
    const opener = useBotSettingsDialogStore.getState().target?.opener;
    expect(opener?.textContent).toBe("Webhook");
  });

  it("waits for the environment's computers when there is no bot to pick, then goes on to a new one", async () => {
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

    const menu = await screen.findByRole("menu");
    expect(within(menu).getByTestId("bots-to-pick-loading")).toBeTruthy();
    expect(within(menu).queryAllByRole("menuitem")).toEqual([]);

    await act(async () => {
      answerHosts([{ hostId: "host-b", hostKind: "personal" }]);
      await hostsRead;
    });

    await waitForOffer(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
    );
    expect(screen.queryByRole("menu")).toBeNull();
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
    page.usage.editable = ["Release bot"];
    page.show();
    await userEvent.click(await webhookTile());
    await waitForOffer(() =>
      expect(page.harness.queryClient.isFetching()).toBe(0),
    );

    await userEvent.click(
      await screen.findByRole("menuitem", { name: "New bot" }),
    );

    expect(opened.newBot).toHaveBeenCalledExactlyOnceWith(
      TASK,
      "Add a webhook: ",
      [WINDOW_HOST_ID, "host-a", "host-b"],
    );
    expect(opened.tabs).toHaveBeenCalledExactlyOnceWith({ epicId: TASK });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("offers no New bot without a computer in the directory, and says so with no bot either", async () => {
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, (request) =>
      hostsAnswer([{ hostId: "host-teammate", hostKind: "personal" }], request),
    );
    page.usage.editable = ["Release bot"];
    page.show();
    await userEvent.click(await webhookTile());

    await screen.findByRole("menu");
    await waitForOffer(() => {
      expect(page.harness.queryClient.isFetching()).toBe(0);
      expect(menuItemTexts()).toEqual([rowOf("Release bot")]);
    });

    page.usage.editable = [];
    await page.reread();

    expect(await screen.findByText("No bots you can edit.")).toBeTruthy();
  });

  it("waits with no bot to pick while the open task is still loading, then begins one there", async () => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTab(TASK, "Launch plan");
    const page = await mountPage("editor", `/epics/${TASK}/${tabId}`);
    page.show();
    await userEvent.click(await webhookTile());

    const menu = await screen.findByRole("menu");
    await waitForOffer(() =>
      expect(page.harness.queryClient.isFetching()).toBe(0),
    );
    expect(within(menu).getByTestId("bots-to-pick-loading")).toBeTruthy();
    expect(opened.newBot).not.toHaveBeenCalled();

    const task = warmTask(TASK, []);
    act(() => {
      task.store.setState({
        snapshotLoaded: false,
        chatRecordListAuthoritative: true,
        permissionRole: "owner",
      });
    });
    expect(within(menu).getByTestId("bots-to-pick-loading")).toBeTruthy();
    expect(opened.newBot).not.toHaveBeenCalled();

    act(() => {
      task.store.setState({
        snapshotLoaded: true,
        chatRecordListAuthoritative: false,
        chatRecordListFailed: false,
        permissionRole: "owner",
      });
    });
    expect(within(menu).getByTestId("bots-to-pick-loading")).toBeTruthy();
    expect(opened.newBot).not.toHaveBeenCalled();

    act(() => {
      task.store.setState({ chatRecordListAuthoritative: true });
    });
    expect(opened.newBot).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("starts a new task when the open one is the assistant's, which holds one bot", async () => {
    openTaskOf(ASSISTANT_TASK, { Tracy: WINDOW_HOST_ID });
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, (request) =>
      hostsAnswer([{ hostId: WINDOW_HOST_ID, hostKind: "personal" }], request),
    );
    page.usage.editable = ["Tracy"];
    page.show();
    await userEvent.click(await webhookTile());

    await screen.findByRole("menu");
    await waitForOffer(() =>
      expect(menuItemTexts()).toEqual([rowOf("Tracy"), "New bot"]),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "New bot" }));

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

    await waitForOffer(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
    );
    expect(opened.newBot).not.toHaveBeenCalled();
  });

  it("goes straight to a new task begun with the service when there is no bot and no task is open", async () => {
    setSystemTabModalApi({
      ...systemTabModalApiFixture(() => undefined),
      active: { kind: "settings", section: "mcp-servers" },
      close: closeSettings,
    });
    const page = await mountPage("editor", "/");
    page.show();
    await userEvent.click(await webhookTile());

    await waitForOffer(() => expect(closeSettings).toHaveBeenCalledTimes(1));
    expect(opened.newBot).not.toHaveBeenCalled();
    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    const [draft] = drafts;
    expect(draft.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Add a webhook: " }],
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
    page.usage.editable = ["one"];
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
      screen.getByRole("button", { name: "More for Webhook" }),
    );
    await screen.findByRole("menu", { name: "Add a webhook to" });
    await waitForOffer(() =>
      expect(menuItemTexts()).toEqual([rowOf("one"), "New bot"]),
    );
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
      screen.queryByRole("button", { name: "More for Webhook" }),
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
    openSettingsAtWebhook();
    const page = await mountPage("editor", "/");
    page.usage.editable = ["Release bot"];
    const held = holdFirstCount(page.usage);
    const seenOnTile: boolean[] = [];
    const observer = new MutationObserver(() => {
      for (const _menu of document.body.querySelectorAll('[role="menu"]')) {
        seenOnTile.push(
          document.querySelector(
            'li[data-connector="webhook"] [data-connector-menu]',
          ) === null,
        );
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      const first = page.show();
      await webhookTile();
      await waitForOffer(() => expect(page.usage.reads).toBe(1));
      expect(screen.queryByRole("menu")).toBeNull();
      expect(await searchbox()).toHaveProperty("value", "webhook");
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();

      await held.answer();

      const menu = await screen.findByRole("menu");
      expect(within(menu).getByText("Add a webhook to")).toBeTruthy();
      expect(seenOnTile).not.toContain(true);
      expect(screen.getByRole("searchbox", { hidden: true })).toHaveProperty(
        "value",
        "webhook",
      );

      page.usage.webhooks = webhooksOf(["one", "two"]);
      await page.reread();
      expect(await screen.findByText("2 bots")).toBeTruthy();
      expect(
        within(screen.getByRole("menu")).getByText("Add a webhook to"),
      ).toBeTruthy();

      first.unmount();
      page.show();

      expect(await screen.findByText("2 bots")).toBeTruthy();
      expect(
        screen.getByRole("searchbox", { name: "Search connectors" }),
      ).toHaveProperty("value", "");
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      observer.disconnect();
    }
  });

  it("keeps the search the person changes before the first count, and opens no menu", async () => {
    openSettingsAtWebhook();
    const page = await mountPage("editor", "/");
    page.usage.editable = ["Release bot"];
    const held = holdFirstCount(page.usage);
    page.show();
    const search = await searchbox();
    expect(search).toHaveProperty("value", "webhook");

    await userEvent.type(search, "{Backspace>4}");
    await held.answer();

    expect(await screen.findByText("1 bot")).toBeTruthy();
    expect(search).toHaveProperty("value", "web");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("drops the request to open at Webhook when the person leaves before the first count", async () => {
    openSettingsAtWebhook();
    const page = await mountPage("editor", "/");
    page.usage.editable = ["Release bot"];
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
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("offers the bots alone when the host list fails", async () => {
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, () =>
      authnAnswer(500, {}),
    );
    page.usage.editable = ["Release bot"];
    page.show();
    await userEvent.click(await webhookTile());

    await screen.findByRole("menu");
    await waitForOffer(() => {
      expect(page.harness.queryClient.isFetching()).toBe(0);
      expect(menuItemTexts()).toEqual([rowOf("Release bot")]);
    });
  });

  it.each([
    { list: "names this computer", listed: [WINDOW_HOST_ID, "host-a"] },
    { list: "leaves this computer out", listed: ["host-a"] },
  ])(
    "still offers New bot when this computer's status fails and the Personal list $list",
    async ({ listed }) => {
      const page = await mountPersonalPage(() =>
        Promise.reject(new Error("status read failed")),
      );
      page.harness.cloudResponses.set(`GET ${PERSONAL_HOSTS_PATH}`, (request) =>
        hostsAnswer(
          listed.map((hostId) => ({ hostId, hostKind: "personal" })),
          request,
        ),
      );
      page.usage.editable = ["Release bot"];
      page.show();
      await userEvent.click(await webhookTile());

      await screen.findByRole("menu");
      await waitForOffer(() =>
        expect(menuItemTexts()).toEqual([rowOf("Release bot"), "New bot"]),
      );
    },
  );

  it("starts nothing with no bot to pick until this computer's status answers, which comes first", async () => {
    openTask({});
    const status = Promise.withResolvers<EnvironmentStatusResponseV14>();
    const page = await mountPersonalPage(() => status.promise);
    // A host that never offered its status counts as not moved to Personal.
    negotiateMethods({
      ...ALL_METHODS,
      "environment.status": { major: 1, minor: 4 },
    });
    page.harness.cloudResponses.set(`GET ${PERSONAL_HOSTS_PATH}`, (request) =>
      hostsAnswer([{ hostId: "host-a", hostKind: "personal" }], request),
    );
    page.show();
    await userEvent.click(await webhookTile());

    const menu = await screen.findByRole("menu");
    await waitForOffer(() =>
      expect(
        page.harness.cloudRequests.some(({ url }) =>
          url.includes(PERSONAL_HOSTS_PATH),
        ),
      ).toBe(true),
    );
    expect(within(menu).getByTestId("bots-to-pick-loading")).toBeTruthy();
    expect(opened.newBot).not.toHaveBeenCalled();

    await act(async () => {
      status.resolve(environmentStatusFixture({}));
      await status.promise;
    });

    await waitForOffer(() =>
      expect(opened.newBot).toHaveBeenCalledExactlyOnceWith(
        TASK,
        "Add a webhook: ",
        [WINDOW_HOST_ID, "host-a"],
      ),
    );
  });

  it("offers to read the computers again when they could not be read and there is no bot", async () => {
    const page = await mountPage("editor", "/");
    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, () =>
      authnAnswer(500, {}),
    );
    page.show();
    await userEvent.click(await webhookTile());
    const retry = await screen.findByRole(
      "menuitem",
      { name: "Retry" },
      { timeout: 10_000 },
    );
    expect(screen.getByText("Couldn't load bots.")).toBeTruthy();

    page.harness.cloudResponses.set(`GET ${HOSTS_PATH}`, (request) =>
      hostsAnswer([{ hostId: "host-b", hostKind: "personal" }], request),
    );
    await userEvent.click(retry);

    await waitForOffer(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
    );
  });

  it("opens on the tile when Settings opens at Webhook and the count read is refused", async () => {
    openSettingsAtWebhook();
    const page = await mountPage("editor", "/");
    page.usage.refused = true;
    page.usage.editable = ["Release bot"];
    page.show();

    const menu = await screen.findByRole("menu", undefined, {
      timeout: 10_000,
    });
    expect(within(menu).getByText("Add a webhook to")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Webhook", hidden: true }),
    ).toBeTruthy();
    expect(screen.getByRole("searchbox", { hidden: true })).toHaveProperty(
      "value",
      "webhook",
    );
  });
});
