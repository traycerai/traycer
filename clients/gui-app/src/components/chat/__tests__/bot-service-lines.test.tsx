import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostNotificationBotServicePayload } from "@traycer/protocol/host/notifications/payloads";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { BotDiscordWorld } from "@/__tests__/browser/bot-discord-world";
import { jiraAppOf } from "@/__tests__/browser/jira-app-world";
import type { TeamsAppState } from "@traycer/protocol/environment/connector-teams-app";
import {
  INSTALL_KEY,
  TEAMS_PAGE_CHOICES,
  TEAMS_PAGE_STATES,
} from "@/__tests__/browser/bot-teams-app-states";
import { BotServiceLines } from "@/components/chat/bot-service-lines";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  mount,
  EDITABLE,
  GITLAB_DESCRIPTOR,
  signIn,
  signOut,
  statusLine,
  withoutPictureRoutes,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { resetDiscordPage } from "@/components/task-bots/bot-channels/__tests__/discord-page-mock";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import { beginTeamsAdding } from "@/stores/task-bots/teams-adding-store";
import { resetSlackPage } from "@/components/task-bots/bot-channels/__tests__/slack-page-mock";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  SharedTaskHostsContext,
  type SharedTaskHosts,
} from "@/hooks/epic/task-shared-reads-context";
import { createAppQueryClient } from "@/lib/query-client";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import {
  setBotServiceNeeds,
  useBotServiceNeedsStore,
} from "@/stores/task-bots/bot-service-needs-store";
import { seedRows } from "./child-request-support";
import {
  BOT,
  EPIC_ID,
  HOST,
  TRANSCRIPT,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  rowOf,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";
import {
  SceneProviders,
  type SceneProps,
} from "./chat-messages-old-history-support";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { SlackChatServer } from "./slack-chat-server";

const openLink = vi.hoisted(() => vi.fn());
const openSettings = vi.hoisted(() => vi.fn());
/** The browser trip that connects Teams, where a case has one running. */
const teamsTrip = vi.hoisted(
  (): {
    view: ReturnView | null;
    /** Where set, takes the place of starting a trip in a browser. */
    start: ((approval: string) => void) | null;
  } => ({ view: null, start: null }),
);

/** The tab computer's `providers.list`, or nothing while it is unread. */
const listed = vi.hoisted(
  (): {
    providers: ReadonlyArray<unknown> | null;
    removedProfiles: ReadonlyArray<unknown>;
  } => ({ providers: null, removedProfiles: [] }),
);
const openPicker = vi.hoisted(() => vi.fn(() => true));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/providers/use-providers-list-query", async (original) => ({
  ...(await original<object>()),
  useProvidersListForClient: () => ({
    data:
      listed.providers === null
        ? undefined
        : {
            providers: listed.providers,
            removedProfiles: listed.removedProfiles,
          },
  }),
}));
vi.mock("@/lib/commands/active-model-picker-registry", async (original) => ({
  ...(await original<object>()),
  openActiveModelPickerForHarness: openPicker,
}));

vi.mock(
  "@/components/settings/environment/use-teams-connect",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/environment/use-teams-connect")
      >();
    return {
      useTeamsConnect: (args: Parameters<typeof actual.useTeamsConnect>[0]) => {
        const connect = actual.useTeamsConnect(args);
        return {
          ...connect,
          view: teamsTrip.view ?? connect.view,
          start: teamsTrip.start ?? connect.start,
        };
      },
    };
  },
);
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));
vi.mock(
  "@/hooks/bot-connectors/use-slack-page",
  () => import("@/components/task-bots/bot-channels/__tests__/slack-page-mock"),
);
vi.mock(
  "@/hooks/bot-connectors/use-discord-page",
  () =>
    import("@/components/task-bots/bot-channels/__tests__/discord-page-mock"),
);
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings }),
}));

type Stop = Parameters<typeof botServiceEntry>[0]["stop"];

const CREDITS: Stop = { cause: "credits", account: null };
const SIGN_IN: Stop = { cause: "sign_in", account: "Priya’s Account" };

function file(
  chatId: string,
  stop: Pick<
    HostNotificationBotServicePayload,
    "cause" | "account" | "providerId" | "profileId"
  >,
  updatedAt: number,
): void {
  seedRows([botServiceEntry({ epicId: EPIC_ID, chatId, updatedAt, stop })]);
}

afterEach(() => {
  cleanup();
  useHostNotificationsStore.getState().reset();
  openLink.mockReset();
  openSettings.mockReset();
  openPicker.mockClear();
  listed.providers = null;
  listed.removedProfiles = [];
});

describe("BotServiceLines", () => {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });

  function mountLines(): HTMLElement {
    return render(
      <RunnerHostContext.Provider value={runnerHost}>
        <ChatTileSessionContext
          value={{ epicId: EPIC_ID, address: BOT, hostId: HOST }}
        >
          <BotServiceLines />
        </ChatTileSessionContext>
      </RunnerHostContext.Provider>,
    ).container;
  }

  it("says the bot is out of credits and opens billing from it", () => {
    file(BOT, CREDITS, 10);
    mountLines();

    expect(screen.getByText("Out of credits")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

    expect(openLink.mock.calls).toEqual([
      [expect.stringMatching(/\/billing$/), "account", expect.anything()],
    ]);
  });

  it.each([
    {
      names: "a provider's profile",
      stop: { ...SIGN_IN, providerId: "claude-code", profileId: "profile-1" },
      focus: {
        harnessId: "claude",
        profileId: "profile-1",
        startSignIn: true,
        tab: "usage",
      },
    },
    {
      names: "a provider alone",
      stop: { ...SIGN_IN, providerId: "claude-code" },
      focus: {
        harnessId: "claude",
        profileId: null,
        startSignIn: false,
        tab: "usage",
      },
    },
    {
      names: "neither",
      stop: SIGN_IN,
      focus: undefined,
    },
  ])(
    "opens Providers to sign in again when the row names $names",
    ({ stop, focus }) => {
      file(BOT, stop, 10);
      mountLines();

      expect(
        screen.getByText("Sign-in to Priya’s Account ran out"),
      ).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));

      expect(openSettings).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          section: "providers",
          hostId: HOST,
          provider: focus,
        }),
      );
    },
  );

  const ON_PROFILE: Stop = {
    ...SIGN_IN,
    providerId: "claude-code",
    profileId: "profile-1",
  };

  it("offers to turn on an account that is switched off", () => {
    listed.providers = [
      { providerId: "claude-code", enabled: false, profiles: [] },
    ];
    file(BOT, ON_PROFILE, 10);
    mountLines();

    expect(screen.getByText("Priya’s Account is switched off")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));

    expect(openSettings.mock.calls).toMatchObject([
      [
        {
          section: "providers",
          hostId: HOST,
          provider: {
            profileId: "profile-1",
            startSignIn: false,
          },
        },
      ],
    ]);
  });

  it("opens the computer’s own account from the signed-out bot", () => {
    listed.providers = [
      {
        providerId: "claude-code",
        enabled: true,
        profiles: [],
        localSignIn: { status: "signed-out", needsSignIn: true },
      },
    ];
    file(BOT, { ...SIGN_IN, providerId: "claude-code" }, 10);
    mountLines();
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(openSettings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        section: "providers",
        resetToGeneral: false,
        tab: null,
        draft: null,
        hostId: HOST,
        provider: {
          harnessId: "claude",
          profileId: "ambient",
          startSignIn: true,
          tab: "usage",
        },
      }),
    );
  });

  it("opens usage for an unknown account without starting sign-in", () => {
    listed.providers = [
      {
        providerId: "claude-code",
        enabled: true,
        profiles: [],
        localSignIn: { status: "signed-out", needsSignIn: true },
      },
    ];
    file(
      BOT,
      { ...SIGN_IN, providerId: "claude-code", profileId: "unknown" },
      10,
    );
    mountLines();

    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));

    expect(openSettings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        section: "providers",
        hostId: HOST,
        provider: {
          harnessId: "claude",
          profileId: null,
          startSignIn: false,
          tab: "usage",
        },
      }),
    );
  });
  it("offers another account for one that was removed", () => {
    listed.providers = [
      { providerId: "claude-code", enabled: true, profiles: [] },
    ];
    listed.removedProfiles = [
      { providerId: "claude-code", profileId: "profile-1", aliases: [] },
    ];
    file(BOT, ON_PROFILE, 10);
    mountLines();

    expect(screen.getByText("Priya’s Account was removed")).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", { name: "Pick another account" }),
    );

    expect(openPicker.mock.calls).toEqual([["claude", null]]);
    expect(openSettings).not.toHaveBeenCalled();
  });

  it.each([
    {
      names: "the row that lists a folded id among its aliases",
      stop: ON_PROFILE,
      row: {
        kind: "managed",
        profileId: "profile-2",
        aliases: ["profile-1"],
        enabled: true,
      },
      line: "Sign-in to Priya’s Account ran out",
    },
    {
      names: "the local sign-in's own switch",
      stop: { ...SIGN_IN, providerId: "claude-code" },
      row: { kind: "ambient", profileId: "ambient", enabled: false },
      line: "Priya’s Account is switched off",
    },
  ])("reads $names", ({ stop, row, line }) => {
    listed.providers = [
      { providerId: "claude-code", enabled: true, profiles: [row] },
    ];
    file(BOT, stop, 10);
    mountLines();

    expect(screen.getByText(line)).toBeDefined();
  });

  it("draws nothing for another chat of the task", () => {
    file("chat-other", CREDITS, 10);

    expect(mountLines().innerHTML).toBe("");
  });

  it("draws nothing for a post that did not go out", () => {
    file(BOT, { cause: "post_failed", account: null }, 10);

    expect(mountLines().innerHTML).toBe("");
  });

  it("takes a dismissed line away until the same cause is filed again", () => {
    file(BOT, CREDITS, 10);
    mountLines();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Out of credits")).toBeNull();

    file(BOT, CREDITS, 20);
    expect(screen.getByText("Out of credits")).toBeDefined();
  });
});

describe("BotServiceLines for a chat service that keeps the bot out", () => {
  const CONNECTED = {
    state: "connected",
    installKey: "22222222-2222-4222-8222-222222222222",
    name: "Reviewer",
    openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
  } as const;
  const NONE = { state: "none", refusal: null } as const;

  beforeEach(() => {
    signIn("user-1");
  });

  afterEach(() => {
    signOut();
    resetSlackPage();
    resetDiscordPage();
    coolAllEpics();
    useBotServiceNeedsStore.setState({ byTask: new Map() });
  });

  function keptOut(chatId: string, reason: "removed" | "permissions"): void {
    keptOutOf("slack", chatId, reason);
  }

  function keptOutOf(
    provider: "slack" | "discord",
    chatId: string,
    reason: "removed" | "permissions",
  ): void {
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId, provider, reason },
      ]);
    });
  }

  interface MountOptions {
    readonly permissionRole: PermissionRole | null;
    readonly proposalCanEdit: boolean;
    readonly viewer: boolean;
    readonly ownedByViewer: boolean;
    readonly taskHosts: SharedTaskHosts | null;
    readonly queryClient: QueryClient;
    /** A server whose bot has Edit bot's Channels drawn beside the lines. */
    readonly channelsBeside: SlackChatServer["base"] | null;
  }

  function mountBotLines(
    server: BotConnectorSettingsClient,
    overrides: Partial<MountOptions>,
  ): HTMLElement {
    const options: MountOptions = {
      permissionRole: "owner",
      proposalCanEdit: true,
      viewer: false,
      ownedByViewer: true,
      taskHosts: null,
      channelsBeside: null,
      queryClient: overrides.queryClient ?? createAppQueryClient(),
      ...overrides,
    };
    warmEpic(EPIC_ID, [
      chatProjection(BOT, {
        title: "Reviewer",
        chatKind: "bot",
        hostId: HOST,
        userId: "user-1",
        ownedByViewer: options.ownedByViewer,
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not warm");
    handle.store.setState({ permissionRole: options.permissionRole });
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.test/sign-in",
      authnBaseUrl: "https://auth.traycer.test",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: false,
      traycerCli: null,
    });
    const lines = (
      <QueryClientProvider client={options.queryClient}>
        <RunnerHostContext.Provider value={runnerHost}>
          <BotConnectorSettingsClientContext value={server}>
            <EpicSessionContext value={handle}>
              <SharedTaskHostsContext value={options.taskHosts}>
                <ChatTileSessionContext
                  value={{ epicId: EPIC_ID, address: BOT, hostId: HOST }}
                >
                  <ChatViewerContext value={options.viewer}>
                    <ProposalEditContext value={options.proposalCanEdit}>
                      <BotServiceLines />
                    </ProposalEditContext>
                  </ChatViewerContext>
                </ChatTileSessionContext>
              </SharedTaskHostsContext>
            </EpicSessionContext>
          </BotConnectorSettingsClientContext>
        </RunnerHostContext.Provider>
      </QueryClientProvider>
    );
    const beside = options.channelsBeside;
    if (beside === null) return render(lines).container;
    withoutPictureRoutes(beside);
    // One root, as in the app: one read's answer runs both rows' effects in
    // the same commit.
    return render(
      <>
        {lines}
        <HarnessTree
          queryClient={options.queryClient}
          server={beside}
          options={{ ...EDITABLE, bot: BOT_KEY, botName: "Reviewer" }}
          runnerHost={runnerHost}
        />
      </>,
    ).container;
  }

  function writes(server: SlackChatServer): ReadonlyArray<unknown> {
    return server.serviceRequests.filter(
      (request) => request.op === "chat-services.update",
    );
  }

  const REMOVED = "Removed in Slack · comes back with no channels";

  it("says a bot removed in Jira is out, with the way back in", async () => {
    const server = new SlackChatServer(NONE);
    server.base.state.jiraApp = (request) =>
      request.op === "jira-app.get"
        ? Promise.resolve({
            kind: "ok",
            answer: {
              op: request.op,
              jiraApp: jiraAppOf("removed_in_jira", "Reviewer"),
            },
          })
        : null;
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        {
          epicId: EPIC_ID,
          chatId: BOT,
          provider: "atlassian",
          reason: "removed",
        },
      ]);
    });
    mountBotLines(server, {});

    await screen.findByText("Removed in Jira");
    expect(screen.getByRole("button", { name: "Add again" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeDefined();
  });

  /** The bot's computer as a sandbox that is gone. */
  const ENDED_SANDBOX: SharedTaskHosts = {
    epicId: EPIC_ID,
    view: {
      kind: "hosts",
      hosts: [
        {
          hostId: HOST,
          label: "Build sandbox",
          principal: { kind: "user", id: "user-1" },
          reach: "same_principal",
          sandboxEnd: {
            state: "destroyed",
            destroyedAt: 1,
            cause: "user",
            actor: "Vera",
            idleMinutes: null,
          },
        },
      ],
    },
  };

  it.each([
    { control: "Cancel", ended: false },
    { control: "Cancel", ended: true },
    { control: "Name in Discord", ended: false },
    { control: "Name in Discord", ended: true },
  ])(
    "holds $control on a Discord line once the sandbox has ended: $ended",
    async ({ control, ended }) => {
      const server = new SlackChatServer(NONE);
      const discord = new BotDiscordWorld(
        "name-taken",
        { taskId: EPIC_ID, botOwnerKey: "user-1", botChatId: BOT },
        "Reviewer",
      );
      server.base.state.onDiscord = (request) =>
        Promise.resolve(discord.answer(request) ?? { kind: "not_found" });
      keptOutOf("discord", BOT, "removed");
      mountBotLines(server, { taskHosts: ended ? ENDED_SANDBOX : null });

      const button = await screen.findByRole<HTMLButtonElement>("button", {
        name: control,
      });

      await waitFor(() => expect(button.disabled).toBe(ended));
    },
  );

  it("hides a taken live Discord name while keeping another server's lost row", async () => {
    const server = new SlackChatServer(NONE);
    const discord = new BotDiscordWorld(
      "name-taken-live-and-lost",
      { taskId: EPIC_ID, botOwnerKey: "user-1", botChatId: BOT },
      "Reviewer",
    );
    server.base.state.onDiscord = (request) =>
      Promise.resolve(discord.answer(request) ?? { kind: "not_found" });
    keptOutOf("discord", BOT, "removed");
    mountBotLines(server, {});

    await waitFor(() => {
      expect(screen.queryByText("Acme HQ already has @Reviewer")).toBeNull();
      expect(screen.getByText("Removed from Acme Community")).toBeDefined();
    });
  });

  it("keeps a removed bot's line through Add again until it is in Slack", async () => {
    const gate = Promise.withResolvers<void>();
    const server = new SlackChatServer(NONE);
    server.service = { ...server.service, removed: true };
    server.base.state.slackAppConnectGate = gate.promise;
    server.base.state.onSlackAppConnect = () => CONNECTED;
    keptOut(BOT, "removed");
    mountBotLines(server, {});
    await screen.findByText(REMOVED);

    fireEvent.click(screen.getByRole("button", { name: "Add again" }));
    act(() => {
      setBotServiceNeeds(EPIC_ID, []);
    });

    await screen.findByText("Adding @Reviewer");
    await waitFor(() => {
      expect(
        server.base.requests.filter(({ op }) => op === "slack-app.connect"),
      ).toHaveLength(1);
    });
    act(() => gate.resolve());
    await waitFor(() => {
      expect(screen.queryByRole("button")).toBeNull();
    });
  });

  it("keeps a bot's Discord line through Add again until it is in the server", async () => {
    const gate = Promise.withResolvers<void>();
    const server = new SlackChatServer(NONE);
    const discord = new BotDiscordWorld(
      "removed",
      { taskId: EPIC_ID, botOwnerKey: "user-1", botChatId: BOT },
      "Reviewer",
    );
    server.base.state.onDiscord = async (request) => {
      if (request.op === "discord.add") await gate.promise;
      return discord.answer(request) ?? { kind: "not_found" };
    };
    keptOutOf("discord", BOT, "removed");
    const lines = mountBotLines(server, {});
    await screen.findByText("Removed from Acme HQ");
    expect(lines.querySelectorAll(".lucide-circle-alert")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Add again" }));
    act(() => {
      setBotServiceNeeds(EPIC_ID, []);
    });

    await screen.findByText("Adding @Reviewer");
    act(() => gate.resolve());
    await waitFor(() => {
      expect(screen.queryByRole("button")).toBeNull();
    });
  });

  it("keeps ✕ off while Slack is taking the bot's answer to an earlier press", async () => {
    const gate = Promise.withResolvers<void>();
    const server = new SlackChatServer(NONE);
    server.service = { ...server.service, removed: true };
    server.base.state.slackAppConnectGate = gate.promise;
    server.base.state.onSlackAppConnect = () => ({
      state: "waiting",
      installKey: CONNECTED.installKey,
    });
    keptOut(BOT, "removed");
    mountBotLines(server, {});
    await screen.findByText(REMOVED);
    const sent = (): ReadonlyArray<string> =>
      server.base.requests
        .map(({ op }) => op)
        .filter((op) => /^slack-app\.(connect|disconnect)$/.test(op));

    fireEvent.click(screen.getByRole("button", { name: "Add again" }));
    await waitFor(() => expect(sent()).toEqual(["slack-app.connect"]));
    const cancel = screen.getByRole<HTMLButtonElement>("button", {
      name: "Cancel",
    });
    expect(cancel.disabled).toBe(true);
    fireEvent.click(cancel);
    expect(screen.getByText("Adding @Reviewer")).toBeDefined();
    expect(writes(server)).toEqual([]);

    act(() => gate.resolve());
    await screen.findByText("Waiting for approval");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(sent()).toEqual(["slack-app.connect", "slack-app.disconnect"]);
    });
  });

  it("says nothing of a service that ended its access, beside the other stops", () => {
    seedRows(
      [
        CREDITS,
        {
          cause: "access_ended" as const,
          account: null,
          service: "pagerduty",
        },
      ].map((stop, index) =>
        botServiceEntry({
          epicId: EPIC_ID,
          chatId: BOT,
          updatedAt: Date.now() + index,
          stop,
        }),
      ),
    );
    mountBotLines(new SlackChatServer(NONE), {});

    expect(screen.getByText("Out of credits")).toBeDefined();
    expect(screen.getAllByRole("button", { name: "Dismiss" })).toHaveLength(1);
    expect(screen.queryByText(/PagerDuty/)).toBeNull();
    expect(screen.queryByTestId("connector-ended")).toBeNull();
  });

  it("clears a removed bot's line in Slack on ✕", async () => {
    const server = new SlackChatServer(NONE);
    server.service = { ...server.service, removed: true };
    keptOut(BOT, "removed");
    mountBotLines(server, {});
    await screen.findByText(REMOVED);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() => {
      expect(writes(server)).toMatchObject([
        { write: { provider: "slack", action: "dismiss" } },
      ]);
    });
  });

  it.each([
    {
      permissions: "refused" as const,
      offers: "Allow new permissions",
    },
    {
      permissions: "needs_request" as const,
      offers: "Request new permissions",
    },
  ])(
    "offers $offers, and ✕ hides the line without telling the server",
    async ({ permissions, offers }) => {
      const server = new SlackChatServer(CONNECTED);
      server.service = { ...server.service, permissions };
      keptOut(BOT, "permissions");
      mountBotLines(server, {});
      await screen.findByText("Needs new permissions in Slack");
      expect(screen.getByRole("button", { name: offers })).toBeDefined();

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

      expect(screen.queryByText("Needs new permissions in Slack")).toBeNull();
      expect(writes(server)).toEqual([]);
    },
  );

  it("draws and reads nothing for another chat's need", async () => {
    const server = new SlackChatServer(CONNECTED);
    keptOut("chat-other", "permissions");
    const container = mountBotLines(server, {});
    await act(() => Promise.resolve());

    expect(container.innerHTML).toBe("");
    expect(server.serviceRequests).toEqual([]);
    expect(server.base.requests).toEqual([]);
  });

  it("keeps permissions and removal actions working while the bot's computer is offline", async () => {
    const permissionsServer = new SlackChatServer(CONNECTED);
    permissionsServer.service = {
      ...permissionsServer.service,
      permissions: "refused",
    };
    keptOut(BOT, "permissions");
    mountBotLines(permissionsServer, { proposalCanEdit: false });
    await screen.findByText("Needs new permissions in Slack");
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Allow new permissions",
      }).disabled,
    ).toBe(false);
    cleanup();
    coolAllEpics();

    const removedServer = new SlackChatServer(NONE);
    removedServer.service = { ...removedServer.service, removed: true };
    keptOut(BOT, "removed");
    mountBotLines(removedServer, { proposalCanEdit: false });
    await screen.findByText(REMOVED);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Add again" })
        .disabled,
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => {
      expect(writes(removedServer)).toMatchObject([
        { write: { provider: "slack", action: "dismiss" } },
      ]);
    });
  });

  it("shows Needs new permissions without action buttons to a read-only viewer", async () => {
    const server = new SlackChatServer(CONNECTED);
    server.service = { ...server.service, permissions: "refused" };
    keptOut(BOT, "permissions");
    mountBotLines(server, { ownedByViewer: false, proposalCanEdit: false });

    await screen.findByText("Needs new permissions in Slack");
    expect(
      screen.queryByRole("button", { name: "Allow new permissions" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in Slack" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Needs new permissions in Slack")).toBeNull();
  });

  it("locks Add again after the bot's sandbox ended while keeping server Dismiss active", async () => {
    const server = new SlackChatServer(NONE);
    server.service = { ...server.service, removed: true };
    keptOut(BOT, "removed");
    mountBotLines(server, {
      proposalCanEdit: false,
      taskHosts: ENDED_SANDBOX,
    });
    await screen.findByText(REMOVED);

    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Add again" })
        .disabled,
    ).toBe(true);
    const dismiss = screen.getByRole<HTMLButtonElement>("button", {
      name: "Dismiss",
    });
    expect(dismiss.disabled).toBe(false);
    fireEvent.click(dismiss);
    await waitFor(() => {
      expect(writes(server)).toMatchObject([
        { write: { provider: "slack", action: "dismiss" } },
      ]);
    });
  });

  it("unmounts the service row once the bot is back in Slack, so later waits elsewhere do not duplicate here", async () => {
    const queryClient = createAppQueryClient();
    const server = new SlackChatServer(NONE);
    server.service = { ...server.service, removed: true };
    server.base.state.onSlackAppConnect = () => CONNECTED;
    keptOut(BOT, "removed");
    mountBotLines(server, { queryClient });
    await screen.findByText(REMOVED);

    fireEvent.click(screen.getByRole("button", { name: "Add again" }));
    act(() => {
      setBotServiceNeeds(EPIC_ID, []);
    });
    await waitFor(() => {
      expect(screen.queryByRole("button")).toBeNull();
    });

    server.base.state.slackApp = {
      state: "waiting",
      installKey: CONNECTED.installKey,
    };
    await act(async () => {
      await queryClient.invalidateQueries();
    });

    expect(screen.queryByText("Waiting for approval")).toBeNull();
  });

  it("keys a local dismissal by reason and clears it once that need disappears", async () => {
    const queryClient = createAppQueryClient();
    const server = new SlackChatServer(CONNECTED);
    server.service = { ...server.service, permissions: "refused" };
    keptOut(BOT, "permissions");
    mountBotLines(server, { queryClient });
    await screen.findByText("Needs new permissions in Slack");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Needs new permissions in Slack")).toBeNull();

    // A later removal is a different reason, so it is drawn.
    server.base.state.slackApp = NONE;
    server.service = {
      ...server.service,
      permissions: null,
      removed: true,
    };
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    keptOut(BOT, "removed");
    await screen.findByText(REMOVED);

    // Once permissions are needed again later, the cleared dismissal does not hide it.
    server.base.state.slackApp = CONNECTED;
    server.service = {
      ...server.service,
      permissions: "refused",
      removed: false,
    };
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    keptOut(BOT, "permissions");
    await screen.findByText("Needs new permissions in Slack");
  });

  it("draws Copy request outlined on a line", async () => {
    const server = new SlackChatServer(NONE);
    server.service = {
      ...server.service,
      removed: true,
      whoCanConnect: "Dana Reed",
      requestText: "Please connect Slack.",
    };
    keptOut(BOT, "removed");
    mountBotLines(server, {});
    await screen.findByText(REMOVED);

    fireEvent.click(screen.getByRole("button", { name: "Add again" }));
    await screen.findByText("Dana Reed can connect Slack");

    expect(
      screen
        .getByRole("button", { name: "Copy request" })
        .getAttribute("data-variant"),
    ).toBe("outline");
  });
  const APP = TEAMS_PAGE_STATES.on.app;
  if (APP.state !== "connected") throw new Error("not connected");
  const NO_TEAM = { ...APP, teams: [], openUrl: null };
  const BOT_KEY = { taskId: EPIC_ID, botOwnerKey: "user-1", botChatId: BOT };
  const REMOVED_IN_TEAMS = "Removed in Teams · comes back with no teams";

  /** The chat's lines over a bot whose Teams app reads as `teamsApp`. */
  function mountTeamsLine(
    teamsApp: TeamsAppState,
    options: Partial<MountOptions>,
  ): { readonly server: SlackChatServer; readonly lines: HTMLElement } {
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = teamsApp;
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason: "removed" },
      ]);
    });
    return { server, lines: mountBotLines(server, options) };
  }

  function teamsSends(server: SlackChatServer): ReadonlyArray<unknown> {
    return server.base.requests.filter(({ op }) =>
      /^teams-app\.(teams|submit|disconnect)$/.test(op),
    );
  }

  function buttons(): ReadonlyArray<string> {
    return screen
      .queryAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
  }

  it("keeps a cancelling Teams line until the write answers", async () => {
    const gate = Promise.withResolvers<void>();
    const { server } = mountTeamsLine(TEAMS_PAGE_STATES.submitted.app, {});
    server.base.state.teamsWriteGate = gate.promise;
    server.base.state.onTeamsWrite = () => ({ kind: "unavailable" });
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    try {
      await screen.findByText("Cancelling…");
      expect(buttons()).toEqual([]);
    } finally {
      act(() => gate.resolve());
    }
    await screen.findByText(statusLine("Waiting for a Teams admin"));
    expect(buttons()).toContain("Cancel");
  });

  it("offers Add again for a bot removed in Teams, and ✕ takes it out", async () => {
    const gate = Promise.withResolvers<void>();
    const { server } = mountTeamsLine(TEAMS_PAGE_STATES.removed.app, {});
    server.base.state.teamsWriteGate = gate.promise;
    server.base.state.onTeamsWrite = () => ({
      state: "none",
      access: "full",
      refusal: null,
      refusalName: null,
      request: null,
    });
    await screen.findByText(statusLine(REMOVED_IN_TEAMS));
    expect(
      screen
        .getByRole("button", { name: "Add again" })
        .getAttribute("data-variant"),
    ).toBe("outline");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() =>
      expect(teamsSends(server)).toEqual([
        {
          op: "teams-app.disconnect",
          write: { ...BOT_KEY, installKey: INSTALL_KEY },
        },
      ]),
    );
    expect(screen.getByText(statusLine(REMOVED_IN_TEAMS))).toBeDefined();
    act(() => gate.resolve());
    await waitFor(() => expect(buttons()).toEqual([]));
    expect(screen.queryByText(statusLine(REMOVED_IN_TEAMS))).toBeNull();
  });

  it("says a bot in no team is approved, and ✕ hides that and sends nothing", async () => {
    const { server } = mountTeamsLine(NO_TEAM, {});
    await screen.findByText(
      statusLine("Approved for Teams · not in a team yet"),
    );
    expect(buttons()).toEqual(["Choose teams", "Dismiss"]);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(buttons()).toEqual([]);
    await act(() => Promise.resolve());
    expect(teamsSends(server)).toEqual([]);
  });

  it.each([
    { press: "Choose teams", teamsApp: NO_TEAM },
    { press: "Add again", teamsApp: TEAMS_PAGE_STATES.removed.app },
  ])(
    "opens the bot's Channels on the list of teams from $press",
    async ({ press, teamsApp }) => {
      onTestFinished(() => {
        useBotSettingsDialogStore.setState({ target: null });
      });
      mountTeamsLine(teamsApp, {});

      fireEvent.click(await screen.findByRole("button", { name: press }));

      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: EPIC_ID,
        botChatId: BOT,
        initialTab: "channels",
        pickTeams: true,
      });
    },
  );

  it("offers Add to a team where Traycer has less access", async () => {
    mountTeamsLine(TEAMS_PAGE_STATES["each-approved"].app, {});

    await screen.findByText(
      statusLine("Approved · Teams can take hours to show it"),
    );
    expect(buttons()).toEqual(["Add to a team", "Dismiss"]);
  });

  it("has ✕ cancel a running browser trip, also while the code is typed", async () => {
    onTestFinished(() => {
      teamsTrip.view = null;
    });
    teamsTrip.view = TEAMS_PAGE_STATES.waiting.trip;
    beginTeamsAdding("env-line-trip", BOT_KEY);
    const user = userEvent.setup();
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = { state: "not_connected", askName: null };
    server.base.state.teamsEnvironmentId = "env-line-trip";
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason: "removed" },
      ]);
    });
    mountBotLines(server, {});
    await screen.findByText("Finish connecting in your browser");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Having trouble?" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Enter return code" }),
    );

    await screen.findByPlaceholderText("XXXX-XXXX");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("draws no button of the row's for somebody who may not edit", async () => {
    mountTeamsLine(TEAMS_PAGE_STATES.removed.app, {
      ownedByViewer: false,
      proposalCanEdit: false,
    });

    await screen.findByText(statusLine(REMOVED_IN_TEAMS));
    // The one button left is the line's own, which only hides it.
    expect(buttons()).toEqual(["Dismiss"]);
  });

  it("draws nothing for a bot in a team with nothing open", async () => {
    const queryClient = createAppQueryClient();
    const { server, lines } = mountTeamsLine(APP, { queryClient });

    await waitFor(() => {
      expect(server.base.requests.map(({ op }) => op)).toContain(
        "teams-app.get",
      );
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(lines.textContent).toBe("");
    expect(buttons()).toEqual([]);
  });

  /**
   * Edit bot's Channels and the chat's line, both drawn over a bot that goes in
   * by itself, up to the end of the write that `answer` is the answer to.
   */
  async function sentInWithBothDrawn(
    environmentId: string,
    answer: TeamsAppState | BotConnectorSettingsFailure,
  ): Promise<SlackChatServer> {
    const read = Promise.withResolvers<void>();
    const write = Promise.withResolvers<void>();
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = {
      state: "none",
      access: "each",
      refusal: null,
      refusalName: null,
      request: null,
    };
    server.base.state.teamsEnvironmentId = environmentId;
    server.base.state.teamsAppGetGate = read.promise;
    server.base.state.teamsWriteGate = write.promise;
    server.base.state.onTeamsWrite = () => answer;
    beginTeamsAdding(environmentId, BOT_KEY);
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason: "removed" },
      ]);
    });
    const queryClient = createAppQueryClient();
    mountBotLines(server.base.client, {
      queryClient,
      channelsBeside: server.base,
    });
    await waitFor(() => expect(queryClient.isFetching()).toBeGreaterThan(0));

    act(() => read.resolve());

    await waitFor(() => expect(teamsSends(server)).not.toEqual([]));
    act(() => write.resolve());
    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
      expect(queryClient.isFetching()).toBe(0);
    });
    return server;
  }

  it("sends a bot in once, with its Channels and its line both drawn", async () => {
    const server = await sentInWithBothDrawn("env-line-both", {
      state: "submitted",
      installKey: INSTALL_KEY,
      answer: "waiting",
      request: { ask: "publish", link: "https://teams.example/r" },
    });

    expect(teamsSends(server)).toEqual([
      { op: "teams-app.submit", bot: BOT_KEY },
    ]);
  });

  it("does not send a bot in again from the other row when the send fails", async () => {
    const server = await sentInWithBothDrawn("env-line-both-failed", {
      kind: "unavailable",
    });

    // Both rows know of the failure, so each leaves the next send to a press.
    expect(
      await screen.findAllByRole("button", { name: "Try again" }),
    ).toHaveLength(2);
    expect(teamsSends(server)).toEqual([
      { op: "teams-app.submit", bot: BOT_KEY },
    ]);
  });

  describe("once an administrator has answered", () => {
    const NONE_APP: TeamsAppState = {
      state: "none",
      access: "full",
      refusal: null,
      refusalName: null,
      request: null,
    };
    const SIGN_IN: TeamsAppState = TEAMS_PAGE_STATES.approved.app;
    const ASKED: TeamsAppState = TEAMS_PAGE_STATES.declined.app;
    const SUBMITTED: TeamsAppState = TEAMS_PAGE_STATES["submitted-refused"].app;

    /**
     * A line over a need of `reason` for a bot nobody is adding. Each case has
     * its own environment, since a press keeps its mark there.
     */
    function mountAnswered(
      teamsApp: TeamsAppState,
      reason: "approved" | "turned_down" | "removed",
      environmentId: string,
    ): { readonly server: SlackChatServer; readonly lines: HTMLElement } {
      const server = new SlackChatServer(NONE);
      server.base.state.teamsApp = teamsApp;
      server.base.state.teamsEnvironmentId = environmentId;
      server.base.state.teamsChoices = TEAMS_PAGE_CHOICES;
      act(() => {
        setBotServiceNeeds(EPIC_ID, [
          { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason },
        ]);
      });
      return {
        server,
        lines: mountBotLines(server.base.client, {}),
      };
    }

    async function teamsRead(server: SlackChatServer): Promise<void> {
      await waitFor(() =>
        expect(server.base.requests.map(({ op }) => op)).toContain(
          "teams-app.get",
        ),
      );
      // The answer is drawn, and whatever it sets off has been sent.
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    }

    it("offers the teams to a bot nobody had pressed Teams for", async () => {
      const { server } = mountAnswered(NONE_APP, "approved", "env-answered-1");
      await screen.findByText(
        statusLine("Approved for Teams · not in a team yet"),
      );
      expect(screen.getByRole("button", { name: "Dismiss" })).toBeDefined();

      fireEvent.click(screen.getByRole("button", { name: "Choose teams" }));

      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: EPIC_ID,
        botChatId: BOT,
        initialTab: "channels",
        pickTeams: true,
      });
      mount(server.base, { ...EDITABLE, bot: BOT_KEY, botName: "Reviewer" });
      expect(
        await screen.findByRole("dialog", { name: "Add @Reviewer to" }),
      ).toBeDefined();
    });

    it("starts the sign-in to choose teams, and shows the trip", async () => {
      onTestFinished(() => {
        teamsTrip.view = null;
        teamsTrip.start = null;
      });
      const started: string[] = [];
      teamsTrip.start = (approval) => {
        started.push(approval);
        teamsTrip.view = TEAMS_PAGE_STATES.waiting.trip;
      };
      mountAnswered(SIGN_IN, "approved", "env-answered-2");
      await screen.findByText(statusLine("Approved for Teams"));

      fireEvent.click(
        screen.getByRole("button", { name: "Sign in to choose teams" }),
      );

      expect(started).toEqual(["sign_in"]);
      await screen.findByText("Finish connecting in your browser");
    });

    it("offers less access after a request was turned down", async () => {
      mountAnswered(ASKED, "turned_down", "env-answered-3");

      await screen.findByText(statusLine("Request turned down"));
      expect(
        screen
          .getByRole("button", { name: "Ask for less access" })
          .getAttribute("data-variant"),
      ).toBe("outline");
      expect(buttons()).toEqual(["Ask for less access", "Dismiss"]);
    });

    it("sends the app again after an admin turned it down", async () => {
      const { server } = mountAnswered(
        SUBMITTED,
        "turned_down",
        "env-answered-4",
      );
      await screen.findByText(statusLine("A Teams admin turned this down."));

      fireEvent.click(screen.getByRole("button", { name: "Send again" }));

      await waitFor(() =>
        expect(teamsSends(server)).toEqual([
          { op: "teams-app.submit", bot: BOT_KEY },
        ]),
      );
    });

    it.each<{ readonly app: string; readonly teamsApp: TeamsAppState }>([
      { app: "none", teamsApp: NONE_APP },
      { app: "sign_in", teamsApp: SIGN_IN },
      { app: "asked", teamsApp: ASKED },
    ])(
      "draws nothing for $app where no administrator answered",
      async ({ app, teamsApp }) => {
        const { server, lines } = mountAnswered(
          teamsApp,
          "removed",
          `env-unanswered-${app}`,
        );

        await teamsRead(server);

        expect(lines.textContent).toBe("");
        expect(buttons()).toEqual([]);
      },
    );

    /** Edit bot's Channels, beside the line over the same bot. */
    function channelsSection(server: SlackChatServer): Promise<HTMLElement> {
      mount(server.base, { ...EDITABLE, bot: BOT_KEY, botName: "Reviewer" });
      return screen.findByRole("region", { name: "Channels" });
    }

    it("draws the row in Edit bot too, with no ✕ while nobody is adding the bot", async () => {
      const { server } = mountAnswered(
        { ...NONE_APP, access: "each" },
        "approved",
        "env-answered-7",
      );

      const channels = await channelsSection(server);
      await within(channels).findByRole("button", { name: "Add to Teams" });

      expect(
        within(channels).queryByRole("button", { name: "Cancel" }),
      ).toBeNull();
      expect(teamsSends(server)).toEqual([]);
    });

    it("keeps the row in Edit bot when a later channels read fails", async () => {
      const { server } = mountAnswered(
        { ...NONE_APP, access: "each" },
        "approved",
        "env-answered-9",
      );
      const view = mount(server.base, {
        ...EDITABLE,
        bot: BOT_KEY,
        botName: "Reviewer",
      });
      const channels = await screen.findByRole("region", { name: "Channels" });
      await within(channels).findByRole("button", { name: "Add to Teams" });

      server.base.state.channelsFailure = { kind: "unavailable" };
      await act(() => view.queryClient.invalidateQueries());

      await screen.findByText("Couldn't load Channels.", undefined, {
        timeout: 10_000,
      });
      expect(
        within(screen.getByRole("region", { name: "Channels" })).getByRole(
          "button",
          { name: "Add to Teams" },
        ),
      ).toBeDefined();
    });

    it("keeps the row in Edit bot after the list of teams is closed", async () => {
      const { server } = mountAnswered(NONE_APP, "approved", "env-answered-8");
      const user = userEvent.setup();
      const channels = await channelsSection(server);
      await user.click(
        await within(channels).findByRole("button", { name: "Choose teams" }),
      );
      await screen.findByRole("dialog", { name: "Add @Reviewer to" });

      await user.keyboard("{Escape}");

      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Add @Reviewer to" }),
        ).toBeNull(),
      );
      expect(
        within(channels).getByRole("button", { name: "Choose teams" }),
      ).toBeDefined();
    });

    it("waits for a press to add a bot that needs no team chosen", async () => {
      const { server } = mountAnswered(
        { ...NONE_APP, access: "each" },
        "approved",
        "env-answered-6",
      );
      server.base.state.onTeamsWrite = () => SUBMITTED;
      await screen.findByText(statusLine("Approved for Teams"));
      const add = screen.getByRole("button", { name: "Add to Teams" });
      expect(add.getAttribute("data-variant")).toBe("outline");
      await teamsRead(server);
      expect(teamsSends(server)).toEqual([]);

      fireEvent.click(add);

      await screen.findByText(statusLine("A Teams admin turned this down."));
      expect(teamsSends(server)).toEqual([
        { op: "teams-app.submit", bot: BOT_KEY },
      ]);
    });
  });

  describe("for somebody the server lets change nothing", () => {
    /** The line once the server has said it takes no change from this person. */
    async function mountUnchangeable(
      teamsApp: TeamsAppState,
    ): Promise<SlackChatServer> {
      const server = new SlackChatServer(NONE);
      server.base.state.mayChange = false;
      server.base.state.teamsApp = teamsApp;
      act(() => {
        setBotServiceNeeds(EPIC_ID, [
          {
            epicId: EPIC_ID,
            chatId: BOT,
            provider: "teams",
            reason: "removed",
          },
        ]);
      });
      const queryClient = createAppQueryClient();
      mountBotLines(server, { queryClient });
      await waitFor(() => {
        expect(server.base.requests.map(({ op }) => op)).toEqual(
          expect.arrayContaining(["channels.list", "teams-app.get"]),
        );
        expect(queryClient.isFetching()).toBe(0);
      });
      return server;
    }

    it("leaves the request to copy while a Teams admin decides, and ✕ only hides the line", async () => {
      const server = await mountUnchangeable(TEAMS_PAGE_STATES.submitted.app);
      await screen.findByText(statusLine("Waiting for a Teams admin"));
      expect(buttons()).toEqual(["Copy request", "Dismiss"]);

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

      await waitFor(() => expect(buttons()).toEqual([]));
      expect(
        screen.queryByText(statusLine("Waiting for a Teams admin")),
      ).toBeNull();
      expect(teamsSends(server)).toEqual([]);
    });

    it("says the bot was removed in Teams, with no way to add it again", async () => {
      await mountUnchangeable(TEAMS_PAGE_STATES.removed.app);

      await screen.findByText(statusLine(REMOVED_IN_TEAMS));
      expect(buttons()).toEqual(["Dismiss"]);
    });

    const UNREAD_APPS: ReadonlyArray<{
      readonly app: string;
      readonly teamsApp: TeamsAppState;
    }> = [
      // Somebody who may add this bot would send it in by itself.
      {
        app: "approved",
        teamsApp: {
          state: "none",
          access: "each",
          refusal: null,
          refusalName: null,
          request: null,
        },
      },
      // Somebody who may not would read whom to ask.
      { app: "teammate", teamsApp: TEAMS_PAGE_STATES.teammate.app },
    ];

    it.each(
      UNREAD_APPS.flatMap((entry) =>
        (["failed", "pending"] as const).map((read) => ({ ...entry, read })),
      ),
    )(
      "offers and sends nothing for $app while the channels read has $read",
      async ({ app, teamsApp, read }) => {
        const environmentId = `env-unread-${app}-${read}`;
        const server = new SlackChatServer(NONE);
        if (read === "failed")
          server.base.state.channelsFailure = { kind: "unavailable" };
        else server.base.state.channelsGate = new Promise(() => undefined);
        // Edit bot then draws its list without the channels read.
        server.base.state.descriptors = [GITLAB_DESCRIPTOR];
        server.base.state.mentionsFailure = { kind: "unavailable" };
        server.base.state.teamsEnvironmentId = environmentId;
        server.base.state.teamsApp = teamsApp;
        beginTeamsAdding(environmentId, BOT_KEY);
        act(() => {
          setBotServiceNeeds(EPIC_ID, [
            {
              epicId: EPIC_ID,
              chatId: BOT,
              provider: "teams",
              reason: "removed",
            },
          ]);
        });
        const queryClient = createAppQueryClient();
        queryClient.setQueryDefaults(["bot-connector-settings"], {
          retryDelay: 0,
        });
        const lines = mountBotLines(server, { queryClient });
        const editBot = mount(server.base, {
          ...EDITABLE,
          bot: BOT_KEY,
          botName: "Reviewer",
        });
        await waitFor(
          () => {
            expect(server.base.requests.map(({ op }) => op)).toEqual(
              expect.arrayContaining([
                "channels.list",
                "mentions.list",
                "teams-app.get",
              ]),
            );
            // A pending channels read is the one thing still out.
            const out = read === "pending" ? 1 : 0;
            expect(queryClient.isFetching()).toBe(out);
            expect(editBot.queryClient.isFetching()).toBe(out);
          },
          { timeout: 10_000 },
        );
        // The answers are drawn, and whatever they set off has been sent.
        await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

        expect(lines.textContent).toBe("");
        expect(document.querySelector('[data-service="teams"]')).toBeNull();
        expect(screen.queryAllByRole("button", { name: /Teams/ })).toEqual([]);
        expect(teamsSends(server)).toEqual([]);
      },
    );

    /** As `mountUnchangeable`, over a bot that was removed in Slack. */
    async function mountUnchangeableSlack(
      service: Pick<ChatService, "whoCanConnect" | "requestText">,
    ): Promise<SlackChatServer> {
      const server = new SlackChatServer(NONE);
      server.base.state.mayChange = false;
      server.service = { ...server.service, ...service, removed: true };
      keptOut(BOT, "removed");
      const queryClient = createAppQueryClient();
      mountBotLines(server, { queryClient });
      await waitFor(() => {
        expect(server.base.requests.map(({ op }) => op)).toEqual(
          expect.arrayContaining(["channels.list", "slack-app.get"]),
        );
        expect(server.serviceRequests).not.toEqual([]);
        expect(queryClient.isFetching()).toBe(0);
      });
      return server;
    }

    function slackWrites(server: SlackChatServer): ReadonlyArray<string> {
      return [...server.serviceRequests, ...server.base.requests]
        .map(({ op }) => op)
        .filter((op) =>
          /^(chat-services\.update|slack-app\.(connect|disconnect))$/.test(op),
        );
    }

    it("says the bot was removed in Slack, and ✕ only hides the line where there is nobody to ask", async () => {
      const server = await mountUnchangeableSlack({
        whoCanConnect: null,
        requestText: null,
      });
      await screen.findByText(statusLine(REMOVED));
      expect(buttons()).toEqual(["Dismiss"]);

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

      await waitFor(() => expect(buttons()).toEqual([]));
      expect(screen.queryByText(statusLine(REMOVED))).toBeNull();
      expect(slackWrites(server)).toEqual([]);
    });

    it("says who can connect Slack on Add again, and writes nothing", async () => {
      const server = await mountUnchangeableSlack({
        whoCanConnect: "Dana Reed",
        requestText: "Can you connect Slack?",
      });
      await screen.findByText(statusLine(REMOVED));

      fireEvent.click(screen.getByRole("button", { name: "Add again" }));

      await screen.findByText(statusLine("Dana Reed can connect Slack"));
      expect(buttons()).toEqual(["Copy request", "Dismiss"]);

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

      await screen.findByText(statusLine(REMOVED));
      expect(slackWrites(server)).toEqual([]);
    });
  });
});

describe("the bot's lines in the transcript", () => {
  beforeEach(installOldHistoryEnvironment);

  afterEach(() => {
    cleanup();
    cleanUpOldHistoryEnvironment();
  });

  function mountTile(props: SceneProps): void {
    warmEpic(EPIC_ID, [
      chatProjection(BOT, { title: "Reviewer", chatKind: "bot" }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not warm");
    handleHostIds.set(handle, HOST);
    render(
      <ChatTileSessionContext
        value={{ epicId: EPIC_ID, address: BOT, hostId: HOST }}
      >
        <SceneProviders
          client={new QueryClient()}
          handle={handle}
          scene={props}
        />
      </ChatTileSessionContext>,
    );
  }

  it.each([
    { view: "the bot's conversation", courierSkin: true },
    { view: "the Detailed view", courierSkin: false },
  ])("stand under the last message in $view", async ({ courierSkin }) => {
    mountTile({ ...scene(null, TRANSCRIPT), courierSkin });
    await settle();

    act(() => {
      file(BOT, SIGN_IN, 10);
    });
    await settle();

    const last = rowOf("message-3");
    if (last === null) throw new Error("the last message is not drawn");
    expect(
      last.compareDocumentPosition(
        screen.getByText("Sign-in to Priya’s Account ran out"),
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
