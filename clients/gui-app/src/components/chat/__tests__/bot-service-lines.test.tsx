import { lastFailedAttempt } from "../fallback/__tests__/fallback-fixtures";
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
import { setConnectorApp } from "@/__tests__/connector-user";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostNotificationBotServicePayload } from "@traycer/protocol/host/notifications/payloads";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { BotDiscordWorld } from "@/__tests__/browser/bot-discord-world";
import type { TeamsAppState } from "@traycer/protocol/environment/connector-teams-app";
import {
  INSTALL_KEY,
  TEAMS_PAGE_CHOICES,
  TEAMS_PAGE_STATES,
} from "@/__tests__/browser/bot-teams-app-states";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  atlas,
  birch,
  installPayers,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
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
import { SlackChatServer } from "./slack-chat-server";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { LastFailedAttempt } from "@traycer/protocol/host/agent/gui/subscribe";
import type { AccountContext } from "@/stores/auth/account-context-store";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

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
  leaveBuyingCase();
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

  function mountLines(host: IRunnerHost): HTMLElement {
    return renderWithQueryClient(
      <RunnerHostContext.Provider value={host}>
        <ChatTileSessionContext
          value={{ epicId: EPIC_ID, address: BOT, hostId: HOST }}
        >
          <BotServiceLines />
        </ChatTileSessionContext>
      </RunnerHostContext.Provider>,
    ).container;
  }

  const personal = { type: "PERSONAL" } as const;
  const user = { kind: "user", id: "user-1" } as const;
  const team = { kind: "team", id: atlas.teamId, name: "Atlas" } as const;
  const traycer = { ...PICKED_SETTINGS, harnessId: "traycer" } as const;

  interface CreditsStopRow {
    readonly profileId: string | null;
    readonly owner: HostDirectoryEntry["owner"];
    readonly selected: AccountContext;
    readonly minor?: number;
    readonly codex?: boolean;
    readonly attempt?: LastFailedAttempt;
  }

  /** The bot's chat, its payer and computer, and the filed stop. */
  function fileCreditsStop(row: CreditsStopRow): void {
    const { profileId, owner, selected } = row;
    const { minor } = row;
    const codex = row.codex === true;
    installPayers(HOST, selected);
    if (minor !== undefined)
      recordNegotiatedHostManifest(HOST, {
        "providers.list": { major: 10, minor },
      });
    const entry = { ...remoteEntry(HOST, null), owner };
    installHostConnectionRegistrySource({
      directory: {
        findById: (id) => (id === HOST ? entry : null),
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    onTestFinished(resetHostConnectionRegistryForTest);

    const identity = {
      epicId: EPIC_ID,
      chatId: BOT,
      hostId: HOST,
      snapshotHostId: HOST,
      userId: user.id,
    };
    const session = createLegacyChatSessionHarness(identity);
    getChatSessionRegistry().acquire(
      { ...identity, scopeKey: "credits" },
      () => session.handle,
    );
    onTestFinished(() => disposeAllChatSessions());
    emitLegacySnapshot(session.callbacks(), identity, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
    const { store } = session.handle;
    const chat = store.getState().chat;
    if (!chat) throw new Error("missing chat");
    const settings = { ...(codex ? PICKED_SETTINGS : traycer), profileId };
    store.setState({
      chat: { ...chat, settings },
      ...(row.attempt === undefined ? {} : { lastFailedAttempt: row.attempt }),
    });

    file(BOT, CREDITS, 10);
  }

  it.each([
    ...(
      [
        [
          "previous payer",
          "traycer:team:team-a",
          "billing",
          "/team/Atlas/billing",
        ],
        ["unnamed turn", null, "billing", "/team/Birch/billing"],
        [
          "other failure",
          "traycer:team:team-a",
          "rate_limit",
          "/team/Birch/billing",
        ],
        ["lost payer", "traycer:team:gone", "billing", null],
      ] as const
    ).map(([name, failedId, reason, path]) => ({
      name,
      profileId: "traycer:team:team-b",
      owner: user,
      selected: personal,
      path,
      attempt: lastFailedAttempt({
        userMessageId: "message",
        turnId: "turn",
        failure: { reason },
        eligibleRungs: ["switch"],
        waitDisposition: "eligible",
        switchDisposition: "eligible",
        failedTuple: { ...traycer, profileId: failedId },
      }),
    })),
    {
      name: "named team",
      profileId: "traycer:team:team-a",
      owner: user,
      selected: personal,
      path: "/team/Atlas/billing",
    },
    {
      name: "named Personal",
      profileId: "traycer:personal",
      owner: team,
      selected: atlas,
      path: "/billing",
    },
    {
      name: "unlisted team",
      profileId: "traycer:team:gone",
      owner: user,
      selected: atlas,
      path: null,
    },
    {
      name: "person's computer",
      profileId: null,
      owner: user,
      selected: atlas,
      path: "/billing",
    },
    {
      name: "team computer",
      profileId: null,
      owner: team,
      selected: birch,
      path: "/team/Atlas/billing",
    },
    {
      name: "unknown owner",
      profileId: null,
      owner: null,
      selected: atlas,
      path: null,
    },
    {
      name: "older computer",
      profileId: null,
      owner: user,
      selected: birch,
      path: "/team/Birch/billing",
      minor: 25,
    },
    {
      name: "Codex",
      profileId: "company",
      owner: user,
      selected: atlas,
      path: "/team/Atlas/billing",
      codex: true,
    },
  ])("offers billing only for the bot's known payer ($name)", (row) => {
    const { path } = row;
    fileCreditsStop(row);
    mountLines(runnerHost);
    expect(screen.getByText("Out of credits")).toBeDefined();
    const button = { name: "Add credits" };
    if (path === null) {
      expect(screen.queryByRole("button", button)).toBeNull();
      return;
    }
    fireEvent.click(screen.getByRole("button", button));
    expect(openLink.mock.calls).toEqual([
      [`https://auth.traycer.test${path}`, "account", expect.anything()],
    ]);
  });

  it.each(BUYING_CASES)(
    "says and offers on $name only what that place may about buying",
    (buyingCase) => {
      const host = createFakeRunnerHost({
        signInUrl: "https://auth.traycer.test/sign-in",
        appStorefront: enterBuyingCase(buyingCase),
      });
      openLink.mockResolvedValue(undefined);
      fileCreditsStop({ profileId: null, owner: user, selected: atlas });
      const container = mountLines(host);

      expect(screen.getByText("Out of credits")).toBeDefined();
      const add = screen.queryByRole("button", { name: "Add credits" });
      const words = screen.queryByText("You can add credit on our website.");
      expect(words === null).toBe(buyingCase.offer !== "words");
      if (buyingCase.offer !== "link") {
        expect(add).toBeNull();
        if (buyingCase.offer === "nothing") {
          expect(container.textContent).not.toMatch(SAYS_OF_BUYING);
        }
        return;
      }
      fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
      expect(openLink.mock.calls).toEqual([
        ["https://auth.traycer.test/billing", "account", expect.anything()],
      ]);
    },
  );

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
      mountLines(runnerHost);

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
    mountLines(runnerHost);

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
    mountLines(runnerHost);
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
    mountLines(runnerHost);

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
    mountLines(runnerHost);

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
    mountLines(runnerHost);

    expect(screen.getByText(line)).toBeDefined();
  });

  it("draws nothing for another chat of the task", () => {
    file("chat-other", CREDITS, 10);

    expect(mountLines(runnerHost).innerHTML).toBe("");
  });

  it("draws nothing for a post that did not go out", () => {
    file(BOT, { cause: "post_failed", account: null }, 10);

    expect(mountLines(runnerHost).innerHTML).toBe("");
  });

  it("takes a dismissed line away until the same cause is filed again", () => {
    file(BOT, CREDITS, 10);
    mountLines(runnerHost);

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

  function needsPermissions(
    chatId: string,
    provider: "slack" | "discord",
  ): void {
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId, provider, reason: "permissions" },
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
      needsPermissions(BOT, "discord");
      mountBotLines(server, { taskHosts: ended ? ENDED_SANDBOX : null });

      const button = await screen.findByRole<HTMLButtonElement>("button", {
        name: control,
      });

      await waitFor(() => expect(button.disabled).toBe(ended));
    },
  );

  it("drops the Slack line when its permissions need becomes a removal", async () => {
    const queryClient = createAppQueryClient();
    const server = new SlackChatServer(CONNECTED);
    server.service = { ...server.service, permissions: "refused" };
    needsPermissions(BOT, "slack");
    mountBotLines(server, { queryClient });
    await screen.findByText("Needs new permissions in Slack");

    server.base.state.slackApp = NONE;
    server.service = { ...server.service, permissions: null, removed: true };
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() =>
      expect(screen.queryByText("Needs new permissions in Slack")).toBeNull(),
    );
    act(() => setBotServiceNeeds(EPIC_ID, []));

    await waitFor(() => {
      expect(screen.queryByText(/Removed in Slack/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Add again" })).toBeNull();
      expect(screen.queryByText("Needs new permissions in Slack")).toBeNull();
    });
  });

  it("drops the Teams line when an approval need becomes a removal", async () => {
    const queryClient = createAppQueryClient();
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = TEAMS_PAGE_STATES.approved.app;
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason: "approved" },
      ]);
    });
    mountBotLines(server, { queryClient });
    await screen.findByText(statusLine("Approved for Teams"));

    server.base.state.teamsApp = TEAMS_PAGE_STATES.removed.app;
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() =>
      expect(screen.queryByText(statusLine("Approved for Teams"))).toBeNull(),
    );
    act(() => setBotServiceNeeds(EPIC_ID, []));

    await waitFor(() => {
      expect(screen.queryByText(/Removed in Teams/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Add again" })).toBeNull();
      expect(screen.queryByText(statusLine("Approved for Teams"))).toBeNull();
    });
  });

  it("shows Discord permissions when its lost server is listed first", async () => {
    const server = new SlackChatServer(CONNECTED);
    const discord = new BotDiscordWorld(
      "lost-then-permission",
      BOT_KEY,
      "Reviewer",
    );
    server.base.state.onDiscord = (request) =>
      Promise.resolve(discord.answer(request) ?? { kind: "not_found" });
    needsPermissions(BOT, "discord");
    mountBotLines(server, {});

    await screen.findByText("Acme HQ doesn’t let Traycer add bots");
    expect(screen.queryByText(/Removed from Acme/)).toBeNull();
  });

  it.each(["reconnecting", "name-taken-live"])(
    "clears Discord permissions on removal while the other server is %s",
    async (scene) => {
      const queryClient = createAppQueryClient();
      const server = new SlackChatServer(NONE);
      const discord = new BotDiscordWorld(scene, BOT_KEY, "Reviewer");
      discord.setCommunityBot("permission");
      server.base.state.onDiscord = (request) =>
        Promise.resolve(discord.answer(request) ?? { kind: "not_found" });
      needsPermissions(BOT, "discord");
      mountBotLines(server, { queryClient });
      const permission = "Acme Community doesn’t let Traycer add bots";
      await screen.findByText(permission);

      discord.setCommunityBot("lost");
      await act(() => queryClient.invalidateQueries());
      await waitFor(() => expect(screen.queryByText(permission)).toBeNull());
      act(() => setBotServiceNeeds(EPIC_ID, []));

      expect(screen.queryByText(/Reconnecting since/)).toBeNull();
      expect(screen.queryByText("Acme HQ already has @Reviewer")).toBeNull();
      expect(screen.queryByText(/Removed from Acme/)).toBeNull();
    },
  );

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
      needsPermissions(BOT, "slack");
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
    needsPermissions("chat-other", "slack");
    const container = mountBotLines(server, {});
    await act(() => Promise.resolve());

    expect(container.innerHTML).toBe("");
    expect(server.serviceRequests).toEqual([]);
    expect(server.base.requests).toEqual([]);
  });

  it("keeps permission actions working while the bot's computer is offline", async () => {
    const permissionsServer = new SlackChatServer(CONNECTED);
    permissionsServer.service = {
      ...permissionsServer.service,
      permissions: "refused",
    };
    needsPermissions(BOT, "slack");
    mountBotLines(permissionsServer, { proposalCanEdit: false });
    await screen.findByText("Needs new permissions in Slack");
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Allow new permissions",
      }).disabled,
    ).toBe(false);
  });

  it("shows Needs new permissions without action buttons to a read-only viewer", async () => {
    const server = new SlackChatServer(CONNECTED);
    server.service = { ...server.service, permissions: "refused" };
    needsPermissions(BOT, "slack");
    mountBotLines(server, { ownedByViewer: false, proposalCanEdit: false });

    await screen.findByText("Needs new permissions in Slack");
    expect(
      screen.queryByRole("button", { name: "Allow new permissions" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in Slack" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Needs new permissions in Slack")).toBeNull();
  });

  it("unmounts the Slack permission line once the bot is connected", async () => {
    const queryClient = createAppQueryClient();
    const server = new SlackChatServer(CONNECTED);
    server.service = { ...server.service, permissions: "refused" };
    needsPermissions(BOT, "slack");
    mountBotLines(server, { queryClient });
    await screen.findByText("Needs new permissions in Slack");

    const slack = queryClient.getQueryCache().find({
      queryKey: ["bot-connector-settings", "slack-app"],
      exact: false,
    });
    expect(slack?.getObserversCount()).toBeGreaterThan(0);
    server.service = { ...server.service, permissions: null };
    act(() => setBotServiceNeeds(EPIC_ID, []));
    await act(() => queryClient.invalidateQueries());

    await waitFor(() => expect(slack?.getObserversCount()).toBe(0));
    expect(screen.queryByText("Needs new permissions in Slack")).toBeNull();

    server.base.state.slackApp = {
      state: "waiting",
      installKey: CONNECTED.installKey,
    };
    await act(() => queryClient.invalidateQueries());
    expect(slack?.getObserversCount()).toBe(0);
    expect(screen.queryByText("Waiting for approval")).toBeNull();
  });

  it("clears a local dismissal when the Teams reason changes directly", async () => {
    const queryClient = createAppQueryClient();
    const { server } = mountTeamsLine(NO_TEAM, { queryClient });
    const approved = statusLine("Approved for Teams · not in a team yet");
    await screen.findByText(approved);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(approved)).toBeNull();

    async function changeReason(
      app: TeamsAppState,
      reason: "approved" | "turned_down",
    ): Promise<void> {
      server.base.state.teamsApp = app;
      await act(() => queryClient.invalidateQueries());
      act(() => {
        setBotServiceNeeds(EPIC_ID, [
          { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason },
        ]);
      });
    }

    await changeReason(TEAMS_PAGE_STATES.declined.app, "turned_down");
    await screen.findByText(statusLine("Request turned down"));
    await changeReason(NO_TEAM, "approved");
    await screen.findByText(approved);
  });

  const APP = TEAMS_PAGE_STATES.on.app;
  if (APP.state !== "connected") throw new Error("not connected");
  const NO_TEAM = { ...APP, teams: [], openUrl: null };
  const BOT_KEY = { taskId: EPIC_ID, botOwnerKey: "user-1", botChatId: BOT };

  /** The chat's lines over a bot whose Teams app reads as `teamsApp`. */
  function mountTeamsLine(
    teamsApp: TeamsAppState,
    options: Partial<MountOptions>,
  ): { readonly server: SlackChatServer; readonly lines: HTMLElement } {
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = teamsApp;
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason: "approved" },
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

  it("opens the bot's Channels on the list of teams from Choose teams", async () => {
    onTestFinished(() => {
      useBotSettingsDialogStore.setState({ target: null });
    });
    mountTeamsLine(NO_TEAM, {});

    fireEvent.click(
      await screen.findByRole("button", { name: "Choose teams" }),
    );

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT,
      initialTab: "channels",
      pickTeams: true,
    });
  });

  it("offers Add to a team where Traycer has less access", async () => {
    mountTeamsLine(TEAMS_PAGE_STATES["each-approved"].app, {});

    await screen.findByText(
      statusLine("Approved · Teams can take hours to show it"),
    );
    expect(buttons()).toEqual(["Add to a team", "Dismiss"]);
  });

  function mountWaitingTeamsLine(): void {
    onTestFinished(() => {
      teamsTrip.view = null;
    });
    teamsTrip.view = TEAMS_PAGE_STATES.waiting.trip;
    beginTeamsAdding("env-line-trip", BOT_KEY);
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = { state: "not_connected", askName: null };
    server.base.state.teamsEnvironmentId = "env-line-trip";
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason: "approved" },
      ]);
    });
    mountBotLines(server, {});
  }

  it("keeps the Teams line and its actions above the website code", async () => {
    setConnectorApp("website");
    mountWaitingTeamsLine();
    await screen.findByText("Waiting for Teams");
    const user = userEvent.setup();
    screen.getByRole("button", { name: "Cancel" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Return code" }),
    );
    expect(buttons()).toEqual([
      "Open the page again",
      "Having trouble?",
      "Cancel",
      "Connect",
    ]);
  });

  it("has ✕ cancel a running browser trip, also while the code is typed", async () => {
    const user = userEvent.setup();
    mountWaitingTeamsLine();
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
        { epicId: EPIC_ID, chatId: BOT, provider: "teams", reason: "approved" },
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
      reason: "approved" | "turned_down",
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
            reason: "approved",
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
              reason: "approved",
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
