// The support file registers the mocks the other imports must load behind.
import { setupHeldTask, taskHandle } from "./bot-over-settings-test-support";
import {
  SENTRY_ACTION_SNAPSHOT,
  mountServiceRows,
  sentryServiceRow,
} from "./environment-connectors-plain-row-support";
import {
  BASE,
  githubConnectedResult,
  githubRow,
} from "./environment-connectors-support";
import { type ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { create } from "zustand";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  connectorServiceConnection,
  type EnvironmentConnectorSummary,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  ACME,
  addPress,
  descriptor as githubDescriptor,
  OFF,
  rowSaying,
} from "@/components/task-bots/bot-channels/github/__tests__/github-channel-test-support";
import { SENTRY_DESCRIPTOR } from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import {
  binding,
  createServer,
  DISABLED_SLACK,
  NOT_CONNECTED_SLACK,
  opsOf,
  type DiscordRequest,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotOverSettings,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  HOST_ID,
  PUSH_SCHEMA,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ALERTS,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { tabNavigationController } from "@/lib/tab-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { authnHostRowFixture } from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import type { HostPlacement } from "@/hooks/environment/use-host-own-environment";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { BotOverSettings } from "../bot-over-settings";
import { ConnectorBotList } from "../connector-bots";
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";
import { CONNECT_FAILED } from "../connector-refusal";
import { SlackPickItems } from "../slack-bot-pick";
import { chooseTrouble, connectorNamed } from "./connector-list-test-support";
import {
  WIRE_PHASE_ID,
  mountConnectorReturns,
  wireEnvelope,
  type ConnectorReturnWire,
  type ConnectorRuntimeFixture,
} from "./connector-return-runtime-test-support";
import { handlers } from "./environment-mcp-servers-test-support";
import { negotiateMethodsOn } from "./mcp-skills-test-support";
import { SettingsOpenContext } from "./settings-presence-stand-in";
import {
  TEAM_TEST_VIEWER,
  answerTeamHostList,
  authnAnswer,
  teamEnvironmentList,
  teamHostBoundary,
  type TeamPageHarness,
} from "./team-configuration-test-support";

vi.mock(
  "@/components/settings/environment/connector-settings-visit",
  () =>
    import("@/components/task-bots/__tests__/connector-settings-visit-mock"),
);

/** Whether the bot's computer is looked up, and not given. */
const placement = vi.hoisted(() => ({ read: false }));

/** The bot's computer is in the team's environment. */
vi.mock(
  "@/hooks/environment/use-host-own-environment",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-host-own-environment")
      >();
    const given: HostPlacement = {
      environmentId: "env-a",
      resolved: true,
      failed: false,
      local: false,
      retry: () => undefined,
    };
    const useHostOwnEnvironment: typeof actual.useHostOwnEnvironment = (
      _client,
      hostId,
      enabled,
    ) => {
      const { client } = teamHostBoundary;
      const read = actual.useHostOwnEnvironment(client, hostId, enabled);
      return placement.read ? read : given;
    };
    return { ...actual, useHostOwnEnvironment };
  },
);

const EPIC = "task-dialog-channels";
const BOT = "bot-dialog-channels";
const OTHER_BOT = "bot-release-notes";
const RELEASE_BOT = {
  taskId: EPIC,
  botOwnerKey: TEAM_TEST_VIEWER,
  botChatId: OTHER_BOT,
  title: "Release Bot",
};

setupHeldTask();

/** Whether this window shows Settings, as its modal or a tab left behind. */
const settings = create((): { open: boolean | "behind" } => ({ open: false }));

/** Where the next bot's window is opened from, and what Settings also lists. */
const page: {
  openedFrom: "task" | "settings";
  listsBot: boolean;
  /** Lists the other bot to be added to Slack. */
  offersSlack: boolean;
  /** Has Traycer in a Discord server, where every add gets no answer. */
  inDiscordServer: boolean;
  /** Holds a trigger's removal, which the server then fails. */
  failingRemoval: Promise<void> | null;
  /** The list of environments can't be read. */
  listFails: boolean;
} = {
  openedFrom: "task",
  listsBot: false,
  offersSlack: false,
  inDiscordServer: false,
  failingRemoval: null,
  listFails: false,
};

/** How the browser's return is answered. */
type Ending =
  | "connected"
  | "refused"
  | "awaiting_approval"
  | "sentry_admin_required"
  | "service_permission";

const notConnected: EnvironmentConnectorSummary = {
  ...sentryServiceRow({
    status: "disconnected",
    statusReason: null,
    approval: null,
    tools: null,
  }),
  events: { status: "disconnected", installs: [] },
  actionSnapshot: { tools: null, install: null },
};

const sentryRows: {
  now: EnvironmentConnectorSummary;
  answer: Ending;
} = { now: notConnected, answer: "connected" };

function result(ending: Ending): unknown {
  if (ending === "refused")
    return { kind: "refused", code: "connector_access_denied", reason: null };
  if (ending === "awaiting_approval") return { kind: ending };
  if (ending === "sentry_admin_required")
    return { kind: "refused", code: ending, reason: null };
  if (ending === "service_permission")
    return {
      kind: "refused",
      code: "connector_provider_refused",
      reason: ending,
    };
  sentryRows.now = sentryServiceRow({
    status: "connected",
    statusReason: null,
    approval: null,
    tools: null,
  });
  return {
    kind: "connected",
    actionSnapshot: SENTRY_ACTION_SNAPSHOT,
    githubLink: null,
  };
}

const WEBHOOK_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "webhook",
  bindingSchema: {
    scopeKinds: ["all"],
    triggers: [
      {
        kind: "webhook.received",
        label: "Any request",
        sender: "system",
        addressesBot: false,
        requiresExistingConversation: false,
        parameters: [],
      },
    ],
  },
  installs: [],
};

const LINEAR_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: PUSH_SCHEMA,
  installs: [{ installKey: "L1", accountDisplayName: null }],
};

const LINEAR_ROW: ConnectorBindingWrite = {
  ...binding("lt1", "repo:1", [
    { kind: "push", parameters: { branch: "main" } },
  ]),
  provider: "linear",
  installKey: "L1",
  taskId: EPIC,
  botOwnerKey: TEAM_TEST_VIEWER,
  botChatId: BOT,
};

/** What the server holds and offers beside Sentry. */
const stored: {
  bindings: ConnectorBindingWrite[];
  descriptors: ConnectorTriggerDescriptor[];
  webhooks: ConnectorWebhook[];
} = { bindings: [], descriptors: [], webhooks: [] };

/** GitHub beside Sentry, for the tests that connect it too. */
const githubSide: {
  /** The environment's accounts; null while the bot is offered no GitHub. */
  accounts: readonly GithubConnectorAccount[] | null;
  /** How GitHub's attempt ends; null while it waits. */
  ending: unknown;
} = { accounts: null, ending: null };

beforeEach(() => {
  githubSide.accounts = null;
  githubSide.ending = null;
  sentryRows.now = notConnected;
  stored.bindings = [];
  stored.webhooks = [];
  stored.descriptors = [SENTRY_DESCRIPTOR, WEBHOOK_DESCRIPTOR];
  settings.setState({ open: false });
  page.openedFrom = "task";
  page.listsBot = false;
  page.offersSlack = false;
  page.inDiscordServer = false;
  page.failingRemoval = null;
  page.listFails = false;
  placement.read = false;
  setSystemTabModalApi({
    get active() {
      return settings.getState().open === true
        ? { kind: "settings" as const, section: "mcp-servers" as const }
        : null;
    },
    openSettings: (request) => {
      settings.setState({ open: true });
      request.onShown?.();
    },
    openHistory: () => undefined,
    close: () => settings.setState({ open: false }),
    setSection: () => undefined,
    isOverlayActive: (kind) =>
      kind === "settings" && settings.getState().open === true,
  });
});

afterEach(() => {
  closeBotSettings();
});

interface OpenedBot {
  readonly user: UserEvent;
  readonly runtime: ConnectorRuntimeFixture;
  readonly wire: ConnectorReturnWire;
  readonly harness: TeamPageHarness;
  readonly server: Server;
  /** The task's chat list arrives again, as for a task newly held. */
  readonly readChats: () => void;
}

function answerDiscord(
  request: DiscordRequest,
): Promise<BotConnectorSettingsResult> {
  if (request.op !== "discord.servers")
    return Promise.resolve({ kind: "unavailable" });
  return Promise.resolve({
    kind: "ok",
    answer: {
      op: request.op,
      discord: {
        environmentId: "env-a",
        readsAllMessages: true,
        waiting: [],
        servers: [
          {
            serverId: "1",
            name: "Alpha",
            state: "connected",
            install: {
              installKey: "00000000-0000-4000-8000-000000000001",
              ownershipGeneration: "55555555-5555-4555-8555-555555555555",
              credentialRevision: 1,
            },
            openUrl: "https://discord.com/channels/1",
            reconnectingSince: null,
            answersAsTraycer: false,
            bots: [],
            botCount: 0,
          },
        ],
      },
    },
  });
}

function pickInSettings(botChatId: string, title: string): void {
  openBotOverSettings({
    bot: { taskId: EPIC, botOwnerKey: TEAM_TEST_VIEWER, botChatId, title },
    initialTab: "triggers",
    triggersOn: null,
    opener: null,
    releaseAnchor: null,
  });
}

/** The bot's computer says it is a team's, and the team lists it. */
function placeInTeam(harness: TeamPageHarness): void {
  const { hostId } = mockLocalHostEntry;
  negotiateMethodsOn(hostId, { "environment.status": { major: 1, minor: 4 } });
  harness.messenger.setHandlers({
    ...handlers({ servers: () => [], hostServers: [] }),
    "environment.status": () =>
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
      }),
  });
  answerTeamHostList(
    harness,
    "env-a",
    authnAnswer(200, {
      hosts: [
        authnHostRowFixture({
          hostId,
          hostName: "Mac mini",
          hostPlatform: "darwin",
          enrolledByUserId: null,
          hostKind: "personal",
          boundAt: null,
          online: true,
          reportedAt: null,
          items: [],
          hasLocalRow: null,
        }),
      ],
    }),
  );
  const list = harness.auth.listEnvironments.bind(harness.auth);
  vi.spyOn(harness.auth, "listEnvironments").mockImplementation(() =>
    page.listFails ? Promise.resolve({ kind: "no_response" }) : list(),
  );
}

/** A bot's window, opened from its task, with Sentry offered and not connected. */
async function openBot(
  slack: typeof DISABLED_SLACK | typeof NOT_CONNECTED_SLACK,
): Promise<OpenedBot> {
  const harness = mountServiceRows("editor", () =>
    githubSide.accounts === null
      ? [sentryRows.now]
      : [sentryRows.now, githubRow(githubSide.accounts, true)],
  );
  if (placement.read) placeInTeam(harness);
  // As the app does, a read outlives the view that asked for it.
  harness.queryClient.setDefaultOptions({
    queries: {
      ...harness.queryClient.getDefaultOptions().queries,
      gcTime: Infinity,
    },
  });
  const { runtime, wire } = await mountConnectorReturns(harness, {
    attempt: (call, operation) => {
      if (call.provider === "github")
        return githubSide.ending === null || operation === "cancel"
          ? null
          : wireEnvelope(call, githubSide.ending, WIRE_PHASE_ID);
      if (operation === "redeem")
        return wireEnvelope(call, result(sentryRows.answer), WIRE_PHASE_ID);
      return operation === "preview"
        ? wireEnvelope(
            call,
            { kind: "preview", workspaceLabel: "Acme" },
            WIRE_PHASE_ID,
          )
        : null;
    },
  });
  const server = createServer({
    channels: [slack],
    bindings: stored.bindings,
    descriptors: stored.descriptors,
    githubRemoved: githubSide.accounts !== null,
    optionsClosed: [],
    options: [],
    webhooks: webhookServer(stored.webhooks),
    ...(page.offersSlack ? { slackApp: { state: "none", refusal: null } } : {}),
    ...(page.inDiscordServer ? { onDiscord: answerDiscord } : {}),
  });
  // Sentry's places can be read once it is connected. Any other answer closes
  // the new trigger's form again. A removal is one the server can undo.
  const send = server.client.send.bind(server.client);
  vi.spyOn(server.client, "send").mockImplementation(
    async (request, origin) => {
      server.state.optionsClosed =
        connectorServiceConnection(sentryRows.now) === "connected"
          ? []
          : ["S1"];
      // Settings lists who can be added once it has a Discord server to list.
      if (request.op === "bots.list" && page.inDiscordServer)
        return { kind: "ok", answer: { op: "bots.list", bots: [] } };
      if (request.op === "bindings.remove" && page.failingRemoval !== null) {
        await page.failingRemoval;
        return { kind: "unavailable" };
      }
      const answered = await send(request, origin);
      return request.op === "bindings.remove" && answered.kind === "ok"
        ? { kind: "ok", answer: { op: "bindings.remove", restorable: true } }
        : answered;
    },
  );
  const viewTab = useEpicCanvasStore
    .getState()
    .openEpicTab(EPIC, "Launch plan");
  const handle = taskHandle();
  // A task held for Settings is held on the computer the fixture makes ready.
  if (page.openedFrom === "task")
    handleHostIds.set(handle, mockLocalHostEntry.hostId);
  const readChats = (): void => {
    handle.store.setState({
      chats: {
        allIds: [BOT, OTHER_BOT],
        byId: {
          [OTHER_BOT]: chatProjection(OTHER_BOT, {
            title: "Release Bot",
            userId: TEAM_TEST_VIEWER,
            hostId: mockLocalHostEntry.hostId,
            chatKind: "bot",
          }),
          [BOT]: chatProjection(BOT, {
            title: "Triage Bot",
            userId: TEAM_TEST_VIEWER,
            hostId: mockLocalHostEntry.hostId,
            chatKind: "bot",
          }),
        },
      },
      snapshotLoaded: true,
      chatRecordListAuthoritative: true,
      permissionRole: "owner",
    });
  };
  readChats();

  function App(): ReactNode {
    const open = settings((state) => state.open);
    return (
      <SettingsOpenContext value={open}>
        <BotConnectorSettingsClientContext value={server.client}>
          <TooltipProvider>
            {open ? <EnvironmentMcpServersPage /> : null}
            {open && page.listsBot ? (
              <ConnectorBotList
                usedBy={{
                  environmentId: "env-a",
                  installKey: "S1",
                  connected: true,
                  connectedBy: null,
                  bots: [RELEASE_BOT],
                  more: 0,
                }}
                catalogueId="sentry"
                canEdit
                adding={null}
              />
            ) : null}
            {open && page.offersSlack ? (
              <DropdownMenu>
                <DropdownMenuTrigger>Add bot to Slack</DropdownMenuTrigger>
                <DropdownMenuContent>
                  <SlackPickItems
                    pick={{
                      task: "Launch plan",
                      bots: [
                        RELEASE_BOT,
                        { ...RELEASE_BOT, botChatId: BOT, title: "Triage Bot" },
                      ],
                    }}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            <BotOverSettings />
            <EpicSessionContext.Provider value={handle}>
              <EpicViewTabContext.Provider value={viewTab}>
                <BotSettingsDialogMount
                  epicId={EPIC}
                  usageActive={open !== true}
                />
              </EpicViewTabContext.Provider>
            </EpicSessionContext.Provider>
          </TooltipProvider>
        </BotConnectorSettingsClientContext>
      </SettingsOpenContext>
    );
  }
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/epics/$epicId/$tabId",
        component: App,
      }),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/epics/${EPIC}/${viewTab}`],
    }),
  });
  await router.load();
  render(<RouterProvider router={router} />, { wrapper: harness.Wrapper });
  const user = userEvent.setup();
  act(() => {
    if (page.openedFrom === "task") {
      openBotSettings(EPIC, BOT, null, null);
      return;
    }
    settings.setState({ open: true });
    pickInSettings(BOT, "Triage Bot");
  });
  // A task held for Settings reads its chats once it is held.
  if (page.openedFrom === "settings") act(readChats);
  await screen.findByRole("dialog", { name: /Triage Bot/ });
  return { user, runtime, wire, harness, server, readChats };
}

async function toTab(user: UserEvent, name: RegExp): Promise<void> {
  await user.click(screen.getByRole("tab", { name }));
}

async function toSentry(user: UserEvent): Promise<void> {
  await toTab(user, /^Triggers/);
  await user.click(await screen.findByRole("button", { name: "Add by hand" }));
  await user.click(await screen.findByRole("button", { name: "Sentry" }));
}

function connectButton(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Connect Sentry" });
}

function sentryRow(): HTMLElement {
  return connectorNamed("Sentry");
}

async function waitForSentryPage(): Promise<void> {
  await waitFor(() =>
    expect(sentryRow().textContent).toContain("Waiting for Sentry"),
  );
}

/** The person types a name, presses Connect, and Sentry's page is open. */
async function connectFromBot() {
  const bot = await openBot(DISABLED_SLACK);
  await toTab(bot.user, /^Profile/);
  await bot.user.type(screen.getByRole("textbox", { name: "Name" }), " two");
  await toSentry(bot.user);
  await bot.user.click(await connectButton());
  await waitForSentryPage();
  return bot;
}

function windowShown(): boolean {
  return screen.queryByRole("dialog", { name: /Triage Bot/ }) !== null;
}

/** The browser comes back to the app, which ends the attempt. */
function browserReturns(bot: OpenedBot, ending: Ending): void {
  sentryRows.answer = ending;
  act(() => {
    bot.runtime.receive({
      attemptId: bot.wire.prepares().at(-1)?.attemptId ?? "",
      receipt: "A".repeat(43),
    });
  });
}

/** The window is back over its task, with the typed name still there. */
async function expectBackAsLeft(user: UserEvent): Promise<void> {
  await waitFor(() => expect(windowShown()).toBe(true));
  expect(settings.getState().open).toBe(false);
  await toTab(user, /^Profile/);
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value,
  ).toBe("Triage Bot two");
}

/** The bots that an add to Slack was sent for. */
function slackAdds({ server }: OpenedBot): readonly string[] {
  return opsOf(server, "slack-app.connect").map(
    (request) => request.bot.botChatId,
  );
}

function askForOtherBot(): void {
  act(() => openBotSettings(EPIC, OTHER_BOT, null, null));
}

function otherWindow(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: /Release Bot/ });
}

function unsavedQuestion(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: "Save changes to Triage Bot?" });
}

async function answerUnsaved(user: UserEvent, name: string): Promise<void> {
  const question = await screen.findByRole("dialog", {
    name: "Save changes to Triage Bot?",
  });
  await user.click(within(question).getByRole("button", { name }));
}

const RENEW_ROUTE = `POST ${BASE}/connector-installs/sentry/request/renew`;
const NEW_LINK = `https://platform.example.test/sentry/approve/${"b".repeat(43)}`;
const WAITING_LINE = "Waiting for a Sentry admin";

function adminRequest(
  statusReason: "sentry_admin_requested" | "sentry_admin_link_ended",
  endsInMs: number,
): EnvironmentConnectorSummary {
  return sentryServiceRow({
    status: "awaiting_approval",
    statusReason,
    approval: {
      url: null,
      endsAt: new Date(Date.now() + endsInMs).toISOString(),
      yours: true,
    },
    tools: null,
  });
}

/** Connect pressed on an ended admin link: the window is aside for the row. */
async function connectOnEndedLink(): Promise<OpenedBot> {
  sentryRows.now = adminRequest("sentry_admin_link_ended", -60_000);
  const bot = await openBot(DISABLED_SLACK);
  await toSentry(bot.user);
  await bot.user.click(await connectButton());
  await waitFor(() =>
    expect(sentryRow().textContent).toContain("The link has ended"),
  );
  expect(windowShown()).toBe(false);
  return bot;
}

/** The server makes a new link, and the row waits for the admin again. */
function answerRenewal(bot: OpenedBot): void {
  bot.harness.cloudResponses.set(RENEW_ROUTE, () => {
    sentryRows.now = adminRequest("sentry_admin_requested", 60_000);
    return {
      status: 200,
      text: JSON.stringify({
        approval: {
          url: NEW_LINK,
          endsAt: new Date(Date.now() + 60_000).toISOString(),
          yours: true,
        },
      }),
    };
  });
}

describe("Connect for Sentry in a bot's window", () => {
  it("opens Sentry's page at once and steps aside, and is back as left once connected", async () => {
    const bot = await connectFromBot();
    expect(bot.runtime.opened).toHaveLength(1);
    expect(windowShown()).toBe(false);

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
    await expectBackAsLeft(bot.user);
  });

  it("comes back on the trigger's form after a first Connect, however late the bot's services are read", async () => {
    stored.descriptors = [
      { ...SENTRY_DESCRIPTOR, installs: [] },
      WEBHOOK_DESCRIPTOR,
    ];
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Triggers/);
    await bot.user.click(
      await screen.findByRole("button", { name: "Add by hand" }),
    );
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    const send = vi.spyOn(bot.server.client, "send");
    const answer = send.getMockImplementation();
    if (answer === undefined) throw new Error("The server doesn't answer.");
    send.mockImplementation(async (request, origin) => {
      const result = await answer(request, origin);
      if (result.kind !== "ok" || result.answer.op !== "descriptors.list")
        return result;
      await new Promise((resolve) => setTimeout(resolve, 200));
      const { descriptors } = result.answer;
      return {
        kind: "ok",
        answer: {
          op: "descriptors.list",
          descriptors: {
            ...descriptors,
            providers: [SENTRY_DESCRIPTOR, WEBHOOK_DESCRIPTOR],
          },
        },
      };
    });

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(screen.queryByRole("button", { name: "Connect Sentry" })).toBeNull();
    expect(
      screen.getByRole("group", { name: "New Sentry trigger" }),
    ).toBeTruthy();
  });

  it("comes back without a word on the row's Cancel", async () => {
    const bot = await connectFromBot();
    expect(windowShown()).toBe(false);

    await bot.user.click(
      within(sentryRow()).getByRole("button", { name: "Cancel" }),
    );

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    await expectBackAsLeft(bot.user);
  });

  it("comes back with the reason on Triggers when Sentry refuses", async () => {
    const bot = await connectFromBot();

    browserReturns(bot, "refused");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "You cancelled in Sentry",
    );
    await expectBackAsLeft(bot.user);
  });

  it("comes back connected after the browser's code is typed in the row", async () => {
    const bot = await connectFromBot();
    await chooseTrouble("Sentry", "Enter return code");
    const row = within(sentryRow());
    await bot.user.type(row.getByLabelText("Return code"), "7K4MQ2XD");
    const connect = row.getByRole<HTMLButtonElement>("button", {
      name: "Connect",
    });
    await waitFor(() => expect(connect.disabled).toBe(false));

    await bot.user.click(connect);

    await expectBackAsLeft(bot.user);
  });

  it.each(["sentry_admin_required", "service_permission"] as const)(
    "stays on the row with its message to copy when the role is refused: %s",
    async (ending) => {
      const bot = await connectFromBot();

      browserReturns(bot, ending);

      expect(
        await within(sentryRow()).findByRole("button", {
          name: "Copy message",
        }),
      ).toBeTruthy();
      await act(() => Promise.resolve());
      expect(settings.getState().open).toBe(true);
      expect(windowShown()).toBe(false);

      act(() => settings.setState({ open: false }));
      await waitFor(() => expect(windowShown()).toBe(true));
      expect(screen.getByText("Your Sentry role can't add apps")).toBeTruthy();
    },
  );

  it("comes back connected, without the refusal, when Try again connects after a refused role", async () => {
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    browserReturns(bot, "sentry_admin_required");
    await bot.user.click(
      await within(sentryRow()).findByRole("button", { name: "Try again" }),
    );
    await waitForSentryPage();

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    expect(screen.queryByText("Your Sentry role can't add apps")).toBeNull();
    expect(
      await screen.findByRole("group", { name: "New Sentry trigger" }),
    ).toBeTruthy();
  });

  it.each([
    { button: "Dismiss", says: true },
    { button: "Cancel", says: false },
  ])(
    "comes back from a refused role on the row's $button",
    async ({ button, says }) => {
      const bot = await connectFromBot();
      browserReturns(bot, "sentry_admin_required");
      const again = await within(sentryRow()).findByRole("button", {
        name: "Try again",
      });
      if (button === "Cancel") {
        await bot.user.click(again);
        await waitForSentryPage();
      }

      await bot.user.click(
        within(sentryRow()).getByRole("button", { name: button }),
      );

      await waitFor(() => expect(windowShown()).toBe(true));
      expect(settings.getState().open).toBe(false);
      expect(
        screen.queryByText("Your Sentry role can't add apps") !== null,
      ).toBe(says);
    },
  );

  it("says that the role is too low when another person's approved request stays", async () => {
    sentryRows.now = sentryServiceRow({
      status: "awaiting_approval",
      statusReason: "sentry_admin_approved",
      approval: null,
      tools: null,
    });
    const bot = await connectFromBot();

    browserReturns(bot, "awaiting_approval");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    expect(screen.getByText("Your Sentry role can't add apps")).toBeTruthy();
  });

  it("opens Sentry's page once for two quick presses", async () => {
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    const connect = await connectButton();

    act(() => {
      connect.click();
      connect.click();
    });

    await waitForSentryPage();
    expect(bot.wire.prepares()).toHaveLength(1);
    expect(bot.runtime.opened).toHaveLength(1);
  });

  it("opens Sentry's page on a new press soon after the environments could not be read", async () => {
    placement.read = true;
    page.listFails = true;
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    expect((await screen.findByRole("alert")).textContent).toContain(
      CONNECT_FAILED,
    );
    expect(windowShown()).toBe(true);

    page.listFails = false;
    await bot.user.click(await connectButton());

    await waitForSentryPage();
    expect(bot.runtime.opened).toHaveLength(1);
    expect(windowShown()).toBe(false);
  });

  it("opens Sentry's page soon after a list that had answered was refused", async () => {
    placement.read = true;
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await connectButton();
    const { shareableTeams } = useAuthStore.getState();
    const list = {
      queryKey: settingsEnvironmentListKey(TEAM_TEST_VIEWER, shareableTeams),
      retry: false,
    };
    const { queryClient } = bot.harness;
    queryClient.setQueryData(list.queryKey, teamEnvironmentList("editor"));
    await queryClient
      .fetchQuery({
        ...list,
        queryFn: () =>
          Promise.reject(
            new HostRpcError({
              code: "UNAUTHORIZED",
              message: "Sign in again to manage settings.",
              requestId: "environment-list",
              method: "environment.list",
              fatalDetails: null,
            }),
          ),
      })
      .catch(() => undefined);
    expect(queryClient.getQueryState(list.queryKey)?.status).toBe("error");

    await bot.user.click(await connectButton());

    await waitForSentryPage();
    expect(bot.runtime.opened).toHaveLength(1);
    expect(windowShown()).toBe(false);
  });

  it("still opens Slack's own view over the window", async () => {
    const bot = await openBot(NOT_CONNECTED_SLACK);
    await toTab(bot.user, /^Channels/);

    await bot.user.click(
      await screen.findByRole("button", { name: "Add to Slack" }),
    );

    expect(await screen.findByTestId("connector-settings-visit")).toBeTruthy();
    expect(settings.getState().open).toBe(false);
  });

  it.each([
    {
      did: "moved to another Settings section",
      act: () => useSettingsSectionStore.setState({ section: "providers" }),
    },
    {
      did: "typed in Settings",
      act: () => {
        fireEvent.input(screen.getByRole("searchbox"), {
          target: { value: "s" },
        });
        fireEvent.input(screen.getByRole("searchbox"), {
          target: { value: "" },
        });
      },
    },
  ])(
    "leaves Settings open when the trip ends after the person $did",
    async (moved) => {
      const before = useSettingsSectionStore.getState().section;
      const bot = await connectFromBot();
      act(() => {
        moved.act();
      });

      browserReturns(bot, "connected");

      await waitFor(() =>
        expect(sentryRow().textContent).toContain("Connected"),
      );
      await act(() => Promise.resolve());
      expect(settings.getState().open).toBe(true);
      expect(windowShown()).toBe(false);

      act(() => {
        settings.setState({ open: false });
        useSettingsSectionStore.setState({ section: before });
      });
      await expectBackAsLeft(bot.user);
    },
  );

  it.each(["Cancel", "Discard"])(
    "comes back to ask about unsaved text when another bot is asked for: %s",
    async (answer) => {
      const bot = await connectFromBot();

      askForOtherBot();
      await answerUnsaved(bot.user, answer);

      await waitFor(() => expect(unsavedQuestion()).toBeNull());
      if (answer === "Cancel") {
        expect(otherWindow()).toBeNull();
        await expectBackAsLeft(bot.user);
      } else {
        await waitFor(() => expect(otherWindow()).not.toBeNull());
        expect(windowShown()).toBe(false);
      }
    },
  );

  it("opens another bot asked for while aside when nothing is unsaved", async () => {
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);

    askForOtherBot();

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(unsavedQuestion()).toBeNull();
  });

  it("still has a removed trigger's Undo after the window was aside", async () => {
    stored.bindings = [LINEAR_ROW];
    stored.descriptors = [...stored.descriptors, LINEAR_DESCRIPTOR];
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Triggers/);
    const remove = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Remove Linear, /,
    });
    await waitFor(() => expect(remove.disabled).toBe(false));
    await bot.user.click(remove);
    await screen.findByRole("button", { name: /^Undo: / });
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    // The new trigger's form stands in for the list until it is closed.
    const form = await screen.findByRole("group", {
      name: "New Sentry trigger",
    });
    await bot.user.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: /^Undo: / })).toBeTruthy();
  });

  it("still says a Discord add failed after the window was aside", async () => {
    page.inDiscordServer = true;
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Channels/);
    await bot.user.click(
      await screen.findByRole("button", { name: "Add to Discord" }),
    );
    await screen.findByText("Couldn't add it. Try again.");
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);

    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    await toTab(bot.user, /^Channels/);
    expect(await screen.findByText("Couldn't add it. Try again.")).toBeTruthy();
  });

  it("shows Sentry's row, and opens no page, when the admin link has ended", async () => {
    sentryRows.now = sentryServiceRow({
      status: "awaiting_approval",
      statusReason: "sentry_admin_link_ended",
      approval: {
        url: null,
        endsAt: new Date(Date.now() - 60_000).toISOString(),
        yours: true,
      },
      tools: null,
    });
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Profile/);
    await bot.user.type(screen.getByRole("textbox", { name: "Name" }), " two");
    await toSentry(bot.user);

    await bot.user.click(await connectButton());

    await waitFor(() => expect(settings.getState().open).toBe(true));
    expect(sentryRow().textContent).toContain("The link has ended");
    expect(windowShown()).toBe(false);
    expect(bot.wire.prepares()).toHaveLength(0);
    expect(bot.runtime.opened).toHaveLength(0);

    act(() => settings.setState({ open: false }));
    await expectBackAsLeft(bot.user);
  });

  it("only says so when the admin has yet to answer the request", async () => {
    sentryRows.now = sentryServiceRow({
      status: "awaiting_approval",
      statusReason: "sentry_admin_requested",
      approval: {
        url: null,
        endsAt: new Date(Date.now() + 60_000).toISOString(),
        yours: true,
      },
      tools: null,
    });
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);

    await bot.user.click(await connectButton());

    expect(
      await screen.findByText("Waiting for a Sentry admin", { exact: false }),
    ).toBeTruthy();
    expect(settings.getState().open).toBe(false);
    expect(windowShown()).toBe(true);
    expect(bot.runtime.opened).toHaveLength(0);
  });

  it("closes Settings after connecting while a parked dialog is on the page", async () => {
    // A phone: Settings is its own page, and its side menu waits, inert.
    setSystemTabModalApi({
      active: null,
      openSettings: (request) => {
        settings.setState({ open: true });
        request.onShown?.();
      },
      openHistory: () => undefined,
      close: () => undefined,
      setSection: () => undefined,
      isOverlayActive: () => false,
    });
    const goTask = vi
      .spyOn(tabNavigationController, "activate")
      .mockImplementation(() => {
        settings.setState({ open: false });
        return true;
      });
    const parked = document.createElement("div");
    parked.setAttribute("role", "dialog");
    parked.setAttribute("inert", "");
    document.body.append(parked);
    onTestFinished(() => {
      parked.remove();
      goTask.mockRestore();
    });
    const bot = await connectFromBot();

    browserReturns(bot, "connected");

    await expectBackAsLeft(bot.user);
  });

  it("brings a Settings left behind forward to ask about unsaved text", async () => {
    page.openedFrom = "settings";
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Profile/);
    await bot.user.type(screen.getByRole("textbox", { name: "Name" }), " two");
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);
    act(() => settings.setState({ open: "behind" }));

    askForOtherBot();

    await waitFor(() => expect(unsavedQuestion()).not.toBeNull());
    expect(settings.getState().open).toBe(true);
  });

  it("keeps Edit and Add to a bot enabled in Settings while a window is aside", async () => {
    page.listsBot = true;
    await connectFromBot();

    for (const name of ["Edit Release Bot", "Add to a bot"])
      expect(
        screen.getByRole("button", { name }).getAttribute("aria-disabled"),
      ).toBeNull();
  });

  it("comes back waiting for the admin once the new link's message is copied", async () => {
    const bot = await connectOnEndedLink();
    answerRenewal(bot);

    await bot.user.click(
      within(sentryRow()).getByRole("button", { name: "Copy new message" }),
    );

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    expect(
      await screen.findByText(WAITING_LINE, { exact: false }),
    ).toBeTruthy();
  });

  it("stays away when the copy is refused, and is back after the next one", async () => {
    const bot = await connectOnEndedLink();
    answerRenewal(bot);
    const refused = new DOMException("refused", "NotAllowedError");
    const write = vi
      .spyOn(navigator.clipboard, "write")
      .mockRejectedValueOnce(refused);
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(refused);

    await bot.user.click(
      within(sentryRow()).getByRole("button", { name: "Copy new message" }),
    );
    const again = await within(sentryRow()).findByRole<HTMLButtonElement>(
      "button",
      { name: "Copy message" },
    );
    await waitFor(() => expect(again.disabled).toBe(false));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(windowShown()).toBe(false);
    expect(settings.getState().open).toBe(true);
    write.mockRestore();

    await bot.user.click(again);

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(
      await screen.findByText(WAITING_LINE, { exact: false }),
    ).toBeTruthy();
  });

  it("comes back connected when the service connects after its link ended", async () => {
    const bot = await connectOnEndedLink();

    sentryRows.now = sentryServiceRow({
      status: "connected",
      statusReason: null,
      approval: null,
      tools: null,
    });
    await act(() => bot.harness.queryClient.invalidateQueries());

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    // Connected, so the new trigger's form opens.
    expect(
      await screen.findByRole("group", { name: "New Sentry trigger" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("still says a removal couldn't be saved when it failed while aside", async () => {
    stored.bindings = [LINEAR_ROW];
    stored.descriptors = [...stored.descriptors, LINEAR_DESCRIPTOR];
    let fail = (): void => undefined;
    page.failingRemoval = new Promise<void>((resolve) => {
      fail = resolve;
    });
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Triggers/);
    const remove = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Remove Linear, /,
    });
    await waitFor(() => expect(remove.disabled).toBe(false));
    await bot.user.click(remove);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);

    await act(async () => {
      fail();
      await page.failingRemoval;
    });
    browserReturns(bot, "connected");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(await screen.findByText("Couldn't save")).toBeTruthy();
  });

  it("opens a bot picked in Settings over Settings after Discard", async () => {
    const bot = await connectFromBot();
    // A task held for Settings is held on the computer the fixture makes ready.
    handleHostIds.set(taskHandle(), HOST_ID);

    act(() => pickInSettings(OTHER_BOT, "Release Bot"));
    await answerUnsaved(bot.user, "Discard");
    act(bot.readChats);

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(true);
    expect(useBotSettingsDialogStore.getState().target?.holderId).toBeDefined();
  });

  /** Leaves the window aside with nothing unsaved. */
  async function connectWithNothingTyped(): Promise<OpenedBot> {
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    return bot;
  }

  async function pickForSlack(user: UserEvent, name: string): Promise<void> {
    await user.click(screen.getByRole("button", { name: "Add bot to Slack" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  }

  it("opens a bot picked for Slack in its task, adding it, when nothing is unsaved", async () => {
    page.offersSlack = true;
    const bot = await connectWithNothingTyped();

    await pickForSlack(bot.user, "Release Bot");

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    expect(unsavedQuestion()).toBeNull();
    await waitFor(() => expect(slackAdds(bot)).toEqual([OTHER_BOT]));
  });

  it("asks about unsaved text before a bot picked for Slack opens", async () => {
    page.offersSlack = true;
    const bot = await connectFromBot();

    await pickForSlack(bot.user, "Release Bot");
    await answerUnsaved(bot.user, "Discard");

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    await waitFor(() => expect(slackAdds(bot)).toEqual([OTHER_BOT]));
  });

  it("starts the Slack add for the bot whose own window is aside", async () => {
    page.offersSlack = true;
    const bot = await connectWithNothingTyped();

    await pickForSlack(bot.user, "Triage Bot");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    await waitFor(() => expect(slackAdds(bot)).toEqual([BOT]));
  });

  it("opens a bot picked for a webhook in its task, adding one, when nothing is unsaved", async () => {
    const bot = await connectWithNothingTyped();
    act(() => {
      warmTask(EPIC, [
        chatProjection(OTHER_BOT, {
          title: RELEASE_BOT.title,
          userId: TEAM_TEST_VIEWER,
          hostId: "host-a",
          chatKind: "bot",
        }),
      ]).store.setState({
        snapshotLoaded: true,
        chatRecordListAuthoritative: true,
        permissionRole: "owner",
      });
    });

    const webhook = await waitFor(() => connectorNamed("Webhook"));
    await bot.user.click(within(webhook).getByRole("button"));
    await bot.user.click(
      await screen.findByRole("menuitem", { name: "Release Bot" }),
    );

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    expect(
      await screen.findByRole("textbox", { name: "What to do" }),
    ).toBeTruthy();
  });

  it("lets go of the other bot's row on Keep editing over a webhook's text", async () => {
    stored.webhooks = [ALERTS];
    const release = vi.fn();
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    const connect = await connectButton();
    const row = await screen.findByRole("region", { name: "Alerts" });
    await bot.user.click(within(row).getByRole("button", { name: "Alerts" }));
    fireEvent.change(within(row).getByRole("textbox", { name: "What to do" }), {
      target: { value: "Half typed" },
    });
    await bot.user.click(connect);
    await waitForSentryPage();

    act(() => openBotSettings(EPIC, OTHER_BOT, null, release));
    const question = await screen.findByRole("dialog", {
      name: "Discard changes?",
    });
    expect(release).not.toHaveBeenCalled();
    await bot.user.click(
      within(question).getByRole("button", { name: "Keep editing" }),
    );

    await waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(windowShown()).toBe(true);
    expect(otherWindow()).toBeNull();
  });
});

/** GitHub's page is open from Channels, and then Sentry's, from Triggers. */
async function connectSentryWhileGithubWaits() {
  githubSide.accounts = [];
  stored.descriptors = [...stored.descriptors, githubDescriptor([])];
  const bot = await openBot(DISABLED_SLACK);
  await toTab(bot.user, /^Channels/);
  await bot.user.click(await addPress());
  await rowSaying("Waiting for GitHub");
  await toSentry(bot.user);
  await bot.user.click(await connectButton());
  await waitForSentryPage();
  expect(windowShown()).toBe(false);
  return bot;
}

/** The browser comes back from GitHub's page. */
function githubReturns(bot: OpenedBot, ending: unknown): void {
  githubSide.ending = ending;
  const attemptId = bot.wire
    .prepares()
    .find(({ provider }) => provider === "github")?.attemptId;
  if (typeof attemptId !== "string") throw new Error("no GitHub attempt");
  act(() => {
    bot.runtime.receive({ attemptId, receipt: "B".repeat(43) });
  });
}

/** How often an attempt was asked how it ended. */
function statusReads(bot: OpenedBot): number {
  return bot.wire
    .attemptCalls()
    .filter(({ operation }) => operation === "status").length;
}

async function sentryEnds(bot: OpenedBot): Promise<void> {
  browserReturns(bot, "connected");
  await waitFor(() => expect(windowShown()).toBe(true));
  await toTab(bot.user, /^Channels/);
}

describe("a GitHub trip while the window is aside for Sentry", () => {
  it("still waits for GitHub, with its Cancel, once the window is back", async () => {
    const bot = await connectSentryWhileGithubWaits();

    await sentryEnds(bot);

    const row = await rowSaying("Waiting for GitHub");
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeTruthy();
    // GitHub's page and Sentry's, each opened once.
    expect(bot.runtime.opened).toHaveLength(2);
  });

  it("has the bot on GitHub once the window is back, when GitHub connected meanwhile", async () => {
    const bot = await connectSentryWhileGithubWaits();
    githubSide.accounts = [ACME];
    bot.server.state.descriptors = [
      ...stored.descriptors.filter(({ provider }) => provider !== "github"),
      githubDescriptor([ACME]),
    ];
    bot.server.state.mentions = OFF;
    githubReturns(bot, githubConnectedResult(ACME));
    await waitFor(() =>
      expect(opsOf(bot.server, "mentions.update")).toHaveLength(1),
    );
    expect(windowShown()).toBe(false);

    await sentryEnds(bot);

    await screen.findByRole("button", { name: "GitHub settings" });
    expect(screen.queryByText("Waiting for GitHub")).toBeNull();
    expect(opsOf(bot.server, "mentions.update")).toHaveLength(1);
  });

  it("says why GitHub refused meanwhile once the window is back", async () => {
    const bot = await connectSentryWhileGithubWaits();
    githubReturns(bot, {
      kind: "refused",
      code: "connector_access_denied",
      reason: null,
    });
    await waitFor(() => expect(statusReads(bot)).toBe(1));
    expect(windowShown()).toBe(false);

    await sentryEnds(bot);

    await rowSaying("Cancelled on GitHub");
    expect(screen.queryByText("Waiting for GitHub")).toBeNull();
    expect(bot.runtime.opened).toHaveLength(2);
  });
});
