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
import { BotServiceLines } from "@/components/chat/bot-service-lines";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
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

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));
// Slack's own page is a trip to the browser, which no press here takes.
vi.mock("@/hooks/bot-connectors/use-slack-page", () => ({
  useSlackPage: () => ({ attempt: null, open: () => undefined }),
}));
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
    useBotServiceNeedsStore.setState({ byTask: new Map() });
  });

  function keptOut(chatId: string, reason: "removed" | "permissions"): void {
    act(() => {
      setBotServiceNeeds(EPIC_ID, [
        { epicId: EPIC_ID, chatId, provider: "slack", reason },
      ]);
    });
  }

  function mountBotLines(server: SlackChatServer): HTMLElement {
    warmEpic(EPIC_ID, [
      chatProjection(BOT, {
        title: "Reviewer",
        chatKind: "bot",
        userId: "user-1",
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not warm");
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
      <QueryClientProvider client={createAppQueryClient()}>
        <RunnerHostContext.Provider value={runnerHost}>
          <BotConnectorSettingsClientContext value={server}>
            <EpicSessionContext value={handle}>
              <ChatTileSessionContext
                value={{ epicId: EPIC_ID, address: BOT, hostId: HOST }}
              >
                <ProposalEditContext value>
                  <BotServiceLines />
                </ProposalEditContext>
              </ChatTileSessionContext>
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
    mountBotLines(server);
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
    mountBotLines(server);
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
    mountBotLines(server);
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
      mountBotLines(server);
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
    const container = mountBotLines(server);
    await act(() => Promise.resolve());

    expect(container.innerHTML).toBe("");
    expect(server.serviceRequests).toEqual([]);
    expect(server.base.requests).toEqual([]);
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
