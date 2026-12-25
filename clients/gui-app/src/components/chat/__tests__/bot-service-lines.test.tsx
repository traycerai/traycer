import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostNotificationBotServicePayload } from "@traycer/protocol/host/notifications/payloads";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { BotDiscordWorld } from "@/__tests__/browser/bot-discord-world";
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
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { resetDiscordPage } from "@/components/task-bots/bot-channels/__tests__/discord-page-mock";
import { resetSlackPage } from "@/components/task-bots/bot-channels/__tests__/slack-page-mock";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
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
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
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

const openLink = vi.hoisted(() => vi.fn());
const openSettings = vi.hoisted(() => vi.fn());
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

beforeEach(() => {
  useProvidersFocusStore.getState().clearFocusHarnessId();
});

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
        focusHarnessId: "claude",
        focusHostId: HOST,
        focusProfileId: "profile-1",
        startSignIn: true,
      },
    },
    {
      names: "a provider alone",
      stop: { ...SIGN_IN, providerId: "claude-code" },
      focus: {
        focusHarnessId: "claude",
        focusHostId: HOST,
        focusProfileId: null,
        startSignIn: false,
      },
    },
    {
      names: "neither",
      stop: SIGN_IN,
      focus: {
        focusHarnessId: null,
        focusHostId: null,
        focusProfileId: null,
        startSignIn: false,
      },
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

      expect(useProvidersFocusStore.getState()).toMatchObject(focus);
      expect(openSettings.mock.calls).toEqual([
        [expect.objectContaining({ section: "providers" })],
      ]);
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

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusProfileId: "profile-1",
      startSignIn: false,
    });
    expect(openSettings.mock.calls).toEqual([
      [expect.objectContaining({ section: "providers" })],
    ]);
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
  }

  function mountBotLines(
    server: SlackChatServer,
    overrides: Partial<MountOptions>,
  ): HTMLElement {
    const options: MountOptions = {
      permissionRole: "owner",
      proposalCanEdit: true,
      viewer: false,
      ownedByViewer: true,
      taskHosts: null,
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
    return render(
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
      </QueryClientProvider>,
    ).container;
  }

  function writes(server: SlackChatServer): ReadonlyArray<unknown> {
    return server.serviceRequests.filter(
      (request) => request.op === "chat-services.update",
    );
  }

  const REMOVED = "Removed in Slack · comes back with no channels";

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
      taskHosts: {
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
      },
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
