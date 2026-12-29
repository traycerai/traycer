// The support file registers the mocks the other imports must load behind.
import { setupHeldTask, taskHandle } from "./bot-over-settings-test-support";
import {
  SENTRY_ACTION_SNAPSHOT,
  mountServiceRows,
  sentryServiceRow,
} from "./environment-connectors-plain-row-support";
import { BASE, githubRow } from "./environment-connectors-support";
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
import { afterEach, beforeEach, expect, vi } from "vitest";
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
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotOverSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import { PUSH_SCHEMA } from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { webhookServer } from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { authnHostRowFixture } from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import type { HostPlacement } from "@/hooks/environment/use-host-own-environment";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { BotOverSettings } from "../bot-over-settings";
import { AddConnectorBotButton, ConnectorBotList } from "../connector-bots";
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";
import { SlackPickItems } from "../slack-bot-pick";
import { connectorNamed } from "./connector-list-test-support";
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
export { placement };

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
      moving: false,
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

export const EPIC = "task-dialog-channels";
export const BOT = "bot-dialog-channels";
export const OTHER_BOT = "bot-release-notes";
export const RELEASE_BOT = {
  taskId: EPIC,
  botOwnerKey: TEAM_TEST_VIEWER,
  botChatId: OTHER_BOT,
  title: "Release Bot",
};

setupHeldTask();

/** Whether this window shows Settings, as its modal or a tab left behind. */
export const settings = create((): { open: boolean | "behind" } => ({
  open: false,
}));

/** Where the next bot's window is opened from, and what Settings also lists. */
export const page: {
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

export const sentryRows: {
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

export const WEBHOOK_DESCRIPTOR: ConnectorTriggerDescriptor = {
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

export const LINEAR_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: PUSH_SCHEMA,
  installs: [{ installKey: "L1", accountDisplayName: null }],
};

export const LINEAR_ROW: ConnectorBindingWrite = {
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
export const stored: {
  bindings: ConnectorBindingWrite[];
  descriptors: ConnectorTriggerDescriptor[];
  webhooks: ConnectorWebhook[];
} = { bindings: [], descriptors: [], webhooks: [] };

/** GitHub beside Sentry, for the tests that connect it too. */
export const githubSide: {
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

export interface OpenedBot {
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

export function pickInSettings(botChatId: string, title: string): void {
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
export async function openBot(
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

  const sentryBots = {
    usedBy: {
      environmentId: "env-a",
      installKey: "S1",
      connected: true,
      connectedBy: null,
      bots: [RELEASE_BOT],
      more: 0,
    },
    catalogueId: "sentry",
    canEdit: true,
    adding: null,
  } as const;

  function App(): ReactNode {
    const open = settings((state) => state.open);
    return (
      <SettingsOpenContext value={open}>
        <BotConnectorSettingsClientContext value={server.client}>
          <TooltipProvider>
            {open ? <EnvironmentMcpServersPage /> : null}
            {open && page.listsBot ? (
              <>
                <AddConnectorBotButton {...sentryBots} held={false} />
                <ConnectorBotList {...sentryBots} />
              </>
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
  const user = userEvent.setup({ skipHover: true });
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

export async function toTab(user: UserEvent, name: RegExp): Promise<void> {
  await user.click(screen.getByRole("tab", { name }));
}

export async function toSentry(user: UserEvent): Promise<void> {
  await toTab(user, /^Triggers/);
  await user.click(await screen.findByRole("button", { name: "Add by hand" }));
  await user.click(await screen.findByRole("button", { name: "Sentry" }));
}

export function connectButton(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Connect Sentry" });
}

export function sentryRow(): HTMLElement {
  return connectorNamed("Sentry");
}

export async function waitForSentryPage(): Promise<void> {
  await waitFor(() =>
    expect(sentryRow().textContent).toContain(
      "Finish connecting in your browser",
    ),
  );
}

/** Leaves the window aside with nothing unsaved. */
export async function connectWithNothingTyped(): Promise<OpenedBot> {
  const bot = await openBot(DISABLED_SLACK);
  await toSentry(bot.user);
  await bot.user.click(await connectButton());
  await waitForSentryPage();
  return bot;
}

/** The person types a name, presses Connect, and Sentry's page is open. */
export async function connectFromBot() {
  const bot = await openBot(DISABLED_SLACK);
  await toTab(bot.user, /^Profile/);
  const name = await screen.findByRole<HTMLInputElement>("textbox", {
    name: "Name",
  });
  fireEvent.change(name, { target: { value: name.value + " two" } });
  await toSentry(bot.user);
  await bot.user.click(await connectButton());
  await waitForSentryPage();
  return bot;
}

export function windowShown(): boolean {
  return screen.queryByRole("dialog", { name: /Triage Bot/ }) !== null;
}

/** The browser comes back to the app, which ends the attempt. */
export function browserReturns(bot: OpenedBot, ending: Ending): void {
  sentryRows.answer = ending;
  act(() => {
    bot.runtime.receive({
      attemptId: bot.wire.prepares().at(-1)?.attemptId ?? "",
      receipt: "A".repeat(43),
    });
  });
}

/** The window is back over its task, with the typed name still there. */
export async function expectBackAsLeft(user: UserEvent): Promise<void> {
  await waitFor(() => expect(windowShown()).toBe(true));
  expect(settings.getState().open).toBe(false);
  await toTab(user, /^Profile/);
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value,
  ).toBe("Triage Bot two");
}

/** The bots that an add to Slack was sent for. */
export function slackAdds({ server }: OpenedBot): readonly string[] {
  return opsOf(server, "slack-app.connect").map(
    (request) => request.bot.botChatId,
  );
}

export function askForOtherBot(): void {
  act(() => openBotSettings(EPIC, OTHER_BOT, null, null));
}

export function otherWindow(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: /Release Bot/ });
}

export function unsavedQuestion(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: "Save changes to Triage Bot?" });
}

export async function answerUnsaved(
  user: UserEvent,
  name: string,
): Promise<void> {
  const question = await screen.findByRole("dialog", {
    name: "Save changes to Triage Bot?",
  });
  await user.click(within(question).getByRole("button", { name }));
}

const RENEW_ROUTE = `POST ${BASE}/connector-installs/sentry/request/renew`;
const NEW_LINK = `https://platform.example.test/sentry/approve/${"b".repeat(43)}`;
export const WAITING_LINE = "Waiting for a Sentry admin";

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
export async function connectOnEndedLink(): Promise<OpenedBot> {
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
export function answerRenewal(bot: OpenedBot): void {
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
