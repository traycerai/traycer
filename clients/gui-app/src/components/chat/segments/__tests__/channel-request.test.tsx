import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTOR_APPS, setConnectorApp } from "@/__tests__/connector-user";
import { connectorPlacesResponseReaderSchema } from "@traycer/protocol/environment/connector-places";
import type { TeamsAppState } from "@traycer/protocol/environment/connector-teams-app";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import type {
  ConnectorStandingRow,
  ConnectorStandingWrite,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { BotDiscordWorld } from "@/__tests__/browser/bot-discord-world";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { jiraAppOf } from "@/__tests__/browser/jira-app-world";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { OpenRequestsReader } from "@/components/chat/open-requests-reader";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import {
  ChatOwnerContext,
  ChatTranscriptProvider,
} from "@/components/chat/chat-transcript-context";
import { SlackChatServer } from "@/components/chat/__tests__/slack-chat-server";
import {
  proposalFindText,
  proposalFindUnitId,
} from "@/components/chat/segments/proposal-card-text";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TEAMS_PAGE_STATES } from "@/__tests__/browser/bot-teams-app-states";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import {
  opsOf,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  discordPage,
  resetDiscordPage,
} from "@/components/task-bots/bot-channels/__tests__/discord-page-mock";
import {
  resetSlackPage,
  slackPage,
} from "@/components/task-bots/bot-channels/__tests__/slack-page-mock";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { UseCloudChatListArgs } from "@/hooks/chats/use-cloud-chat-queries";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  openRequestSession,
  OWNER_ACCESS,
  permissionRequest,
  seatRequests,
} from "@/stores/chats/__tests__/request-test-support";
import type { ToolSegment } from "@/stores/composer/chat-store";

const WAITING_SLACK: ReturnView = {
  github: false,
  key: "slack",
  name: "Slack",
  catalogueId: "slack",
  bots: [],
  phase: 1,
  state: { kind: "waiting", copied: false },
  busy: false,
  doing: null,
  failure: null,
  browserFailed: false,
  second: false,
  cancelling: false,
  exhausted: false,
  copyLimit: false,
  line: null,
  workspace: null,
  approvedPlace: null,
  askers: [],
  discordInstall: null,
  discord: null,
  teamsApproval: null,
};

const openLink = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
const host = vi.hoisted<{ binding: { hostClient: unknown } | null }>(() => ({
  binding: null,
}));

vi.mock("sonner", async (importOriginal) => {
  const sonner = await importOriginal<typeof import("sonner")>();
  return { ...sonner, toast: { ...sonner.toast, error: toastError } };
});
const cloudChats = vi.hoisted<{ rows: ReadonlyArray<CloudChatSummaryV14> }>(
  () => ({ rows: [] }),
);

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: (args: UseCloudChatListArgs) => ({
    data: args.enabled ? { chats: cloudChats.rows } : undefined,
  }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => host.binding,
}));
vi.mock(
  "@/hooks/bot-connectors/use-slack-page",
  () => import("@/components/task-bots/bot-channels/__tests__/slack-page-mock"),
);
vi.mock(
  "@/hooks/bot-connectors/use-discord-page",
  () =>
    import("@/components/task-bots/bot-channels/__tests__/discord-page-mock"),
);

const EPIC_ID = "epic-request";
const BOT_ID = "bot-reviewer";
const HOST_ID = "host-a";
const VIEWER = "user-1";
const TEAMMATE = "user-2";
const BLOCK_ID = "block-1";
const INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
const PAGE = "https://slack.com/app_redirect?app=A1&team=T1";

const NONE: SlackAppState = { state: "none", refusal: null };

let queryClient: QueryClient;
let dismissals: unknown[];

beforeEach(() => {
  queryClient = createAppQueryClient();
  dismissals = [];
  const built = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "chat.connectorProposal": (params: unknown) => {
        dismissals.push(params);
        return {
          kind: "proposal",
          proposal: {
            catalogueId: "slack",
            reason: "Answer the team there.",
            dismissed: true,
          },
        };
      },
    },
  });
  host.binding = { hostClient: built.spine };
  recordNegotiatedHostMethods(HOST_ID, ["chat.connectorProposal"]);
  signIn(VIEWER);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  disposeAllChatSessions();
  queryClient.clear();
  signOut();
  resetSlackPage();
  resetDiscordPage();
  coolAllEpics();
  resetNegotiatedManifests();
  useBotSettingsDialogStore.setState({ target: null, pendingUsage: null });
  openLink.mockReset();
  toastError.mockReset();
  host.binding = null;
  cloudChats.rows = [];
});

function proposal(
  catalogueId: string,
  channel: NonNullable<ConnectorProposalStamp["channel"]>,
  dismissed: boolean,
): ToolSegment {
  return {
    ...personSend(BLOCK_ID, "", 1),
    agentMessageSend: null,
    connectorProposal: {
      catalogueId,
      reason: "Answer the team there.",
      dismissed,
      channel,
    },
  };
}

const ASKED = { state: "asked", name: null, url: null } as const;

interface View {
  readonly courierSkin: boolean;
  readonly canEdit: boolean;
  /** False for a teammate's bot, read from its published copy. */
  readonly own: boolean;
}

const CONVERSATION: View = { courierSkin: true, canEdit: true, own: true };
const READER: View = { courierSkin: true, canEdit: false, own: false };

/** `segment` in a turn of the bot Reviewer's chat. */
function mount(
  server: SlackChatServer,
  segment: ToolSegment,
  view: View,
): { updateSegment(next: ToolSegment): void } {
  let shownSegment = segment;
  const bot = { title: "Reviewer", chatKind: "bot" } as const;
  if (view.own) {
    warmEpic(EPIC_ID, [chatProjection(BOT_ID, { ...bot, userId: VIEWER })]);
  } else {
    warmEpic(EPIC_ID, []);
    cloudChats.rows = [
      {
        ...cloudRowOwnedBy({
          taskId: EPIC_ID,
          chatId: BOT_ID,
          ownerUserId: TEAMMATE,
          isOwnedByViewer: false,
          ownerHostId: "host-b",
        }),
        ...bot,
      },
    ];
  }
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
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={runnerHost}>
        <BotConnectorSettingsClientContext value={server}>
          <EpicSessionContext value={handle}>
            <ChatTileSessionContext
              value={
                view.own
                  ? { epicId: EPIC_ID, address: BOT_ID, hostId: HOST_ID }
                  : null
              }
            >
              <ChatOwnerContext value={view.own ? VIEWER : TEAMMATE}>
                <ProposalEditContext value={view.canEdit}>
                  <ChatTranscriptProvider
                    value={{
                      chatId: BOT_ID,
                      hostId: HOST_ID,
                      payerHostId: null,
                    }}
                  >
                    <CourierSkinContext value={view.courierSkin}>
                      <TooltipProvider delayDuration={0}>
                        <ChatExpansionTestProviders tileInstanceId="request-test">
                          <AssistantMessageBody
                            turnId={null}
                            segments={[shownSegment]}
                            backgroundToolBlockIds={new Set<string>()}
                            runState={null}
                            messageId="assistant:request"
                            elapsedStartedAt={0}
                            turnHasOnlyAutonomousResumeSegments={false}
                            autonomousResumeOwed={false}
                            foldedBackgroundEvents={undefined}
                            showCompletionFooter={false}
                            pausedDurationMs={0}
                            pausedSinceMs={null}
                            completedAt={null}
                            stopped={null}
                            meta={null}
                            manualRungAnchorId={null}
                            routingSettledNoticeId={null}
                            nextStepActions={null}
                            forkAction={null}
                            interviewDeliveryRetry={null}
                          />
                        </ChatExpansionTestProviders>
                      </TooltipProvider>
                    </CourierSkinContext>
                  </ChatTranscriptProvider>
                </ProposalEditContext>
              </ChatOwnerContext>
            </ChatTileSessionContext>
          </EpicSessionContext>
        </BotConnectorSettingsClientContext>
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
  const rendered = render(tree());
  return {
    updateSegment(next: ToolSegment): void {
      shownSegment = next;
      rendered.rerender(tree());
    },
  };
}

/** The whole of a sentence that marks a part of itself. */
function sentence(words: string): HTMLElement | null {
  return (
    screen.queryAllByText(
      (_, element) => element?.textContent.trim() === words,
    )[0] ?? null
  );
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function writes(server: SlackChatServer): ReadonlyArray<string> {
  return server.base.requests
    .map((request) => request.op)
    .filter((op) => /^slack-app\.(connect|disconnect)$/.test(op));
}

/** Find counts what `proposalFindText` says once, where the card marks it. */
function expectFoundOnce(segment: ToolSegment): void {
  const marked = document.querySelectorAll(
    `[data-chat-find-unit="${proposalFindUnitId(BLOCK_ID)}"]`,
  );
  expect([...marked].map((unit) => unit.textContent)).toEqual([
    proposalFindText(segment, () => null),
  ]);
}

const DISMISSAL = {
  epicId: EPIC_ID,
  chatId: BOT_ID,
  blockId: BLOCK_ID,
  action: "dismiss",
};

describe("a request to add the bot to Slack", () => {
  it("asks, with Add to Slack off until Slack's state is read", async () => {
    const gate = Promise.withResolvers<void>();
    const server = new SlackChatServer(NONE);
    server.base.state.slackAppGetGate = gate.promise;
    const segment = proposal("slack", ASKED, false);
    mount(server, segment, CONVERSATION);

    expect(screen.getByText("Needs you")).not.toBeNull();
    expect(screen.getByText("@Reviewer")).not.toBeNull();
    expect(button("Add to Slack").disabled).toBe(true);
    act(() => gate.resolve());

    await waitFor(() => expect(button("Add to Slack").disabled).toBe(false));
    expect(button("Dismiss").disabled).toBe(false);
    expectFoundOnce(segment);
  });

  it("sends one Connect on a press, with Cancel off until Slack has named the app", async () => {
    const gate = Promise.withResolvers<void>();
    const server = new SlackChatServer(NONE);
    server.base.state.slackAppConnectGate = gate.promise;
    server.base.state.onSlackAppConnect = () => ({
      state: "waiting",
      installKey: INSTALL_KEY,
    });
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await waitFor(() => expect(button("Add to Slack").disabled).toBe(false));

    fireEvent.click(button("Add to Slack"));

    await screen.findByText("Adding @Reviewer");
    await waitFor(() => expect(writes(server)).toEqual(["slack-app.connect"]));
    expect(button("Cancel").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.click(button("Cancel"));
    expect(dismissals).toEqual([]);

    act(() => gate.resolve());
    await screen.findByText("Waiting for approval");
    fireEvent.click(button("Cancel"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    await waitFor(() =>
      expect(writes(server)).toEqual([
        "slack-app.connect",
        "slack-app.disconnect",
      ]),
    );
  });

  it.each<{
    readonly after: string;
    readonly answer: () => BotConnectorSettingsResult;
    readonly line: string;
    readonly offers: string;
  }>([
    {
      after: "Slack has to sign the person in",
      answer: () => ({
        kind: "ok",
        answer: {
          op: "slack-app.connect",
          slackApp: { state: "sign_in" },
        },
      }),
      line: "Waiting for Slack",
      offers: "Cancel",
    },
    {
      after: "no answer to Connect",
      answer: () => ({ kind: "unavailable" }),
      line: "Couldn't connect.",
      offers: "Try again",
    },
  ])("says $line after $after", async ({ answer, line, offers }) => {
    const server = new SlackChatServer(NONE);
    server.base.state.onSlackAppConnect = answer;
    const segment = proposal("slack", ASKED, false);
    mount(server, segment, CONVERSATION);
    await waitFor(() => expect(button("Add to Slack").disabled).toBe(false));

    fireEvent.click(button("Add to Slack"));

    await screen.findByText(line);
    expect(button(offers).disabled).toBe(false);
    expectFoundOnce(segment);
  });

  it("ends an Add that failed on the server, then dismisses the request on ✕", async () => {
    const server = new SlackChatServer(NONE);
    server.base.state.onSlackAppConnect = () => ({ kind: "unavailable" });
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await waitFor(() => expect(button("Add to Slack").disabled).toBe(false));
    fireEvent.click(button("Add to Slack"));
    await screen.findByText("Couldn't connect.");

    fireEvent.click(button("Cancel"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    expect(
      server.serviceRequests.filter(({ op }) => op === "chat-services.update"),
    ).toEqual([
      {
        op: "chat-services.update",
        write: {
          taskId: EPIC_ID,
          botOwnerKey: VIEWER,
          botChatId: BOT_ID,
          provider: "slack",
          action: "dismiss",
        },
      },
    ]);
  });

  it.each(["whole", "service"] as const)(
    "withholds Add and the request while Slack's %s read fails",
    async (failure) => {
      const server = new SlackChatServer(NONE);
      server.service = {
        ...server.service,
        waiting: { for: "workspace", turnedDown: false },
        requestText: "Please approve Reviewer.",
      };
      const defaults = queryClient.getDefaultOptions();
      queryClient.setDefaultOptions({
        ...defaults,
        queries: { ...defaults.queries, retryDelay: 0 },
      });
      server.statusFailure = failure;
      mount(server, proposal("slack", ASKED, false), CONVERSATION);
      await screen.findByText("Couldn't load Slack.");
      expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();
      expect(writes(server)).toEqual([]);

      server.statusFailure = null;
      fireEvent.click(button("Retry"));
      await screen.findByText("Waiting for approval");
    },
  );

  it("says Waiting for approval, with the request to copy and Slack's page", async () => {
    const server = new SlackChatServer({
      state: "waiting",
      installKey: INSTALL_KEY,
    });
    server.service = {
      ...server.service,
      waiting: { for: "workspace", turnedDown: false },
      requestText: "Please approve Reviewer.",
    };
    const segment = proposal("slack", ASKED, false);
    mount(server, segment, CONVERSATION);

    await screen.findByText("Waiting for approval");

    expect(button("Copy request").disabled).toBe(false);
    expect(button("Finish in Slack").disabled).toBe(false);
    expectFoundOnce(segment);
  });

  it("stays open on ✕ after a Finish in Slack that could not start", async () => {
    const server = new SlackChatServer(NONE);
    server.service = {
      ...server.service,
      waiting: { for: "workspace", turnedDown: false },
    };
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await screen.findByText("Waiting for approval");
    fireEvent.click(button("Finish in Slack"));
    await waitFor(() => expect(slackPage.trips).toHaveLength(1));
    act(() => slackPage.trips[0].onEnd("failed", false));
    await screen.findByText("Couldn't connect. Try again.");

    fireEvent.click(button("Cancel"));

    await screen.findByText("Waiting for approval");
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(dismissals).toEqual([]);
    expect(
      server.serviceRequests.filter(({ op }) => op === "chat-services.update"),
    ).toEqual([]);
  });

  it("says at once who can connect Slack, and ✕ only dismisses the request", async () => {
    const server = new SlackChatServer(NONE);
    server.service = {
      ...server.service,
      whoCanConnect: "Dana Reed",
      requestText: "Please connect Slack.",
    };
    mount(server, proposal("slack", ASKED, false), CONVERSATION);

    await screen.findByText("Dana Reed can connect Slack");
    expect(button("Copy request").disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
    fireEvent.click(button("Cancel"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    expect(writes(server)).toEqual([]);
    expect(
      server.serviceRequests.filter(({ op }) => op === "chat-services.update"),
    ).toEqual([]);
  });

  it.each<{
    readonly asked: string;
    readonly whoCanConnect: string | null;
    readonly removed: boolean;
    readonly line: string;
  }>([
    {
      asked: "who can let them add it",
      whoCanConnect: "Dana Reed",
      removed: false,
      line: "Dana Reed can let you add it to Slack.",
    },
    {
      asked: "to ask a team admin about a bot removed in Slack",
      whoCanConnect: null,
      removed: true,
      line: "Ask a team admin to let you add it to Slack.",
    },
  ])(
    "tells a bot's owner without the right $asked at once, and ✕ only dismisses the request",
    async ({ whoCanConnect, removed, line }) => {
      const server = new SlackChatServer(NONE);
      server.service = {
        ...server.service,
        canEdit: false,
        whoCanConnect,
        removed,
        requestText: "Please connect Slack.",
      };
      mount(server, proposal("slack", ASKED, false), CONVERSATION);

      await screen.findByText(line);
      expect(button("Copy request").disabled).toBe(false);
      expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
      fireEvent.click(button("Cancel"));

      await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
      expect(writes(server)).toEqual([]);
      expect(
        server.serviceRequests.filter(
          ({ op }) => op === "chat-services.update",
        ),
      ).toEqual([]);
    },
  );

  it("closes a waiting bot's card on ✕ for an owner without the right, ending nothing", async () => {
    const server = new SlackChatServer({
      state: "waiting",
      installKey: INSTALL_KEY,
    });
    server.service = {
      ...server.service,
      canEdit: false,
      requestText: "Please approve.",
      waiting: { for: "workspace", turnedDown: false },
    };
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await screen.findByText("Waiting for approval");
    expect(button("Copy request").disabled).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Finish in Slack" }),
    ).toBeNull();

    fireEvent.click(button("Dismiss"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    expect(writes(server)).toEqual([]);
    expect(
      server.serviceRequests.filter(({ op }) => op === "chat-services.update"),
    ).toEqual([]);
  });

  it("ends the wait in Slack and dismisses the request on ✕", async () => {
    const server = new SlackChatServer({
      state: "waiting",
      installKey: INSTALL_KEY,
    });
    server.service = {
      ...server.service,
      waiting: { for: "bot", turnedDown: false },
    };
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await screen.findByText("Waiting for approval");

    fireEvent.click(button("Cancel"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    await waitFor(() =>
      expect(writes(server)).toEqual(["slack-app.disconnect"]),
    );
  });

  it("keeps the card open and locks its buttons while ✕ cancels, showing the failure if disconnect fails", async () => {
    const gate = Promise.withResolvers<void>();
    const server = new SlackChatServer({
      state: "waiting",
      installKey: INSTALL_KEY,
    });
    server.base.state.slackAppDisconnectGate = gate.promise;
    server.base.state.onSlackAppDisconnect = () => ({ kind: "unavailable" });
    server.service = {
      ...server.service,
      waiting: { for: "workspace", turnedDown: false },
    };
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await screen.findByText("Waiting for approval");

    fireEvent.click(button("Cancel"));

    await waitFor(() => {
      expect(writes(server)).toEqual(["slack-app.disconnect"]);
      expect(button("Finish in Slack").disabled).toBe(true);
      expect(button("Cancel").disabled).toBe(true);
    });
    expect(dismissals).toEqual([]);

    act(() => gate.resolve());

    await screen.findByText("Couldn't cancel. Try again.");
    expect(dismissals).toEqual([]);
    expect(button("Cancel").disabled).toBe(false);

    server.base.state.slackAppDisconnectGate = null;
    server.base.state.onSlackAppDisconnect = null;
    fireEvent.click(button("Cancel"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    expect(writes(server)).toEqual([
      "slack-app.disconnect",
      "slack-app.disconnect",
    ]);
  });

  it("keeps the card open when chat-services dismiss fails on ✕, then closes once it succeeds", async () => {
    const server = new SlackChatServer(NONE);
    server.service = {
      ...server.service,
      waiting: { for: "workspace", turnedDown: true },
    };
    server.onUpdate = () => ({ kind: "unavailable" });
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await screen.findByText("A Slack admin turned this down.");

    fireEvent.click(button("Cancel"));

    await screen.findByText("Couldn't update Slack. Try again.");
    expect(dismissals).toEqual([]);

    server.onUpdate = null;
    fireEvent.click(button("Cancel"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    expect(
      server.serviceRequests.filter(({ op }) => op === "chat-services.update"),
    ).toHaveLength(2);
  });

  it.each(CONNECTOR_APPS)(
    "cancels both Slack waits before dismissing the request on ✕ in %s",
    async (app) => {
      setConnectorApp(app);
      const server = new SlackChatServer({
        state: "waiting",
        installKey: INSTALL_KEY,
      });
      server.service = {
        ...server.service,
        waiting: { for: "workspace", turnedDown: false },
      };
      slackPage.attempt = WAITING_SLACK;
      slackPage.onCancel = () => {
        slackPage.attempt = {
          ...WAITING_SLACK,
          state: { kind: "cancel-retry" },
        };
        return false;
      };
      mount(server, proposal("slack", ASKED, false), CONVERSATION);
      await screen.findByText("Waiting for approval");
      expect(
        screen.queryAllByRole("textbox", { name: "Return code" }),
      ).toHaveLength(app === "website" ? 1 : 0);
      expect(button("Having trouble?").disabled).toBe(false);
      if (app === "website") {
        const user = userEvent.setup();
        button("Cancel").focus();
        await user.tab();
        expect(document.activeElement).toBe(
          screen.getByRole("textbox", { name: "Return code" }),
        );
      }

      fireEvent.click(button("Cancel"));
      await act(() => Promise.resolve());

      expect(dismissals).toEqual([]);
      expect(writes(server)).toEqual([]);

      slackPage.onCancel = () => {
        slackPage.attempt = null;
        return true;
      };
      fireEvent.click(button("Cancel"));

      await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
      expect(writes(server)).toEqual(["slack-app.disconnect"]);
    },
  );

  it("keeps a Slack request open when Cancel cannot read the wait", async () => {
    const server = new SlackChatServer({ state: "sign_in" });
    server.base.state.onSlackAppConnect = () => ({ state: "sign_in" });
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await waitFor(() => expect(button("Add to Slack").disabled).toBe(false));
    fireEvent.click(button("Add to Slack"));
    await waitFor(() => expect(slackPage.trips).toHaveLength(1));
    server.statusFailure = "service";
    fireEvent.click(button("Cancel"));
    await screen.findByText("Couldn't load Slack.");
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(
      server.serviceRequests.filter(({ op }) => op === "chat-services.update"),
    ).toEqual([]);
    expect(dismissals).toEqual([]);
  });

  it("ends a wait that it has not read yet on ✕ during a trip", async () => {
    const server = new SlackChatServer({ state: "sign_in" });
    server.base.state.onSlackAppConnect = () => ({ state: "sign_in" });
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await waitFor(() => expect(button("Add to Slack").disabled).toBe(false));
    fireEvent.click(button("Add to Slack"));
    await waitFor(() => expect(slackPage.trips).toHaveLength(1));
    server.service = {
      ...server.service,
      waiting: { for: "workspace", turnedDown: false },
    };

    fireEvent.click(button("Cancel"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    expect(server.service.waiting).toBeNull();
  });

  it("only dismisses where nothing was begun, once for two quick presses", async () => {
    const server = new SlackChatServer(NONE);
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await waitFor(() => expect(button("Add to Slack").disabled).toBe(false));

    const dismiss = button("Dismiss");
    act(() => {
      fireEvent.click(dismiss);
      fireEvent.click(dismiss);
    });

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    await act(() => Promise.resolve());
    expect(dismissals).toEqual([DISMISSAL]);
    expect(writes(server)).toEqual([]);
  });

  it.each<{
    readonly from: string;
    readonly channel: NonNullable<ConnectorProposalStamp["channel"]>;
    readonly slackApp: SlackAppState;
    readonly name: string;
  }>([
    {
      from: "the stamp",
      channel: { state: "added", name: "@Triage", url: PAGE },
      slackApp: NONE,
      name: "@Triage",
    },
    {
      from: "the server, while the stamp still says asked",
      channel: ASKED,
      slackApp: {
        state: "connected",
        installKey: INSTALL_KEY,
        name: "Triage Bot",
        openUrl: PAGE,
      },
      name: "@Triage Bot",
    },
  ])(
    "shows the connection by $from, with only the link to Slack",
    async ({ channel, slackApp, name }) => {
      const segment = proposal("slack", channel, false);
      mount(new SlackChatServer(slackApp), segment, CONVERSATION);

      await screen.findByText("Connected");
      expect(screen.getByText(name)).not.toBeNull();
      expect(screen.getAllByRole("button")).toEqual([button("Open in Slack")]);
      fireEvent.click(button("Open in Slack"));

      expect(openLink.mock.calls).toEqual([
        [PAGE, "service", expect.anything()],
      ]);
      expectFoundOnce(segment);
    },
  );

  it("has no link where the stamp has no page", () => {
    mount(
      new SlackChatServer(NONE),
      proposal("slack", { state: "added", name: "@Triage", url: null }, false),
      CONVERSATION,
    );

    expect(screen.getByText("Connected")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Open in Slack" })).toBeNull();
  });

  it("keeps a dismissed request's closed card in the bot's conversation", () => {
    const segment = proposal("slack", ASKED, true);
    mount(new SlackChatServer(NONE), segment, CONVERSATION);

    expect(screen.getByText("Dismissed")).not.toBeNull();
    expect(sentence("Add @Reviewer to Slack")).not.toBeNull();
    expectFoundOnce(segment);
  });

  it("keeps a dismissed request's closed card in the Detailed view", () => {
    mount(new SlackChatServer(NONE), proposal("slack", ASKED, true), {
      ...CONVERSATION,
      courierSkin: false,
    });

    expect(screen.getByText("Dismissed")).not.toBeNull();
    expect(sentence("Add @Reviewer to Slack")).not.toBeNull();
  });

  it("enables Dismiss again when a newer open snapshot follows a settled dismissal", async () => {
    const server = new SlackChatServer(NONE);
    const mounted = mount(
      server,
      proposal("slack", ASKED, false),
      CONVERSATION,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(dismissals).toHaveLength(1));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    mounted.updateSegment(proposal("slack", ASKED, false));

    const dismiss = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Dismiss",
    });
    expect(dismiss.disabled).toBe(false);
    fireEvent.click(dismiss);
    await waitFor(() => expect(dismissals).toHaveLength(2));
    expect(dismissals).toEqual([DISMISSAL, DISMISSAL]);
  });

  it("shows somebody who may not edit the sentence alone where the server names nobody", async () => {
    const server = new SlackChatServer(NONE);
    const segment = proposal("slack", ASKED, false);
    mount(server, segment, { ...CONVERSATION, canEdit: false });
    await waitFor(() => expect(server.serviceRequests).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(sentence("Add @Reviewer to Slack")).not.toBeNull();
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(server.base.requests).toEqual([]);
    expectFoundOnce(segment);
  });

  it.each<{ readonly provider: "slack" | "teams"; readonly name: string }>([
    { provider: "slack", name: "Slack" },
    { provider: "teams", name: "Teams" },
  ])(
    "tells somebody who reads a teammate's bot who can connect $name, with the request to copy",
    async ({ provider, name }) => {
      const user = userEvent.setup();
      const server = new SlackChatServer(NONE);
      server.service = {
        ...server.service,
        provider,
        canEdit: false,
        account: null,
        whoCanConnect: "Dana Reed",
        requestText: `Please connect ${name} to our team.`,
      };
      const segment = proposal(provider, ASKED, false);
      mount(server, segment, READER);

      await screen.findByText(`Dana Reed can connect ${name}`);
      expect(server.serviceRequests).toEqual([
        {
          op: "chat-services.list",
          bot: { taskId: EPIC_ID, botOwnerKey: TEAMMATE, botChatId: BOT_ID },
        },
      ]);
      expect(sentence(`Add @Reviewer to ${name}`)).not.toBeNull();
      await user.click(button("Copy request"));

      await screen.findByRole("button", { name: "Copied" });
      expect(await navigator.clipboard.readText()).toBe(
        `Please connect ${name} to our team.`,
      );
      expect(screen.getAllByRole("button")).toHaveLength(1);
      expect(server.base.requests).toEqual([]);
      expectFoundOnce(segment);
    },
  );

  it("does not show a teammate's old Teams request when status is unread", async () => {
    const server = new SlackChatServer(NONE);
    server.service = {
      ...server.service,
      provider: "teams",
      canEdit: false,
      whoCanConnect: "Dana Reed",
      requestText: "Please connect Teams.",
    };
    mount(server, proposal("teams", ASKED, false), READER);
    await screen.findByText("Dana Reed can let you add it to Teams.");
    server.statusFailure = "service";
    await act(() => queryClient.invalidateQueries());
    await screen.findByText("Couldn't load Teams.");
    expect(
      screen.queryByText("Dana Reed can let you add it to Teams."),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();
    server.statusFailure = null;
    server.service = {
      ...server.service,
      whoCanConnect: null,
      requestText: null,
    };
    fireEvent.click(button("Retry"));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't load Teams.")).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();
  });

  it("opens the bot's Channels for a service with no row of its own", () => {
    const segment = proposal("telegram", ASKED, false);
    mount(new SlackChatServer(NONE), segment, CONVERSATION);
    expect(screen.getByText("@Reviewer")).not.toBeNull();

    fireEvent.click(button("Add to Telegram"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
      initialTab: "channels",
    });
    expectFoundOnce(segment);
  });
});

describe("a request to add the bot to Jira", () => {
  it("names Jira, not the connector it is under, and adds from the card", async () => {
    const server = new SlackChatServer(NONE);
    let asked = 0;
    server.base.state.jiraApp = (request) => {
      if (request.op === "jira-app.connect") asked += 1;
      else if (request.op !== "jira-app.get") return null;
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: request.op,
          jiraApp: jiraAppOf(asked === 0 ? "none" : "install", "Reviewer"),
        },
      });
    };
    mount(server, proposal("atlassian", ASKED, false), CONVERSATION);

    expect(screen.getByText("@Reviewer")).not.toBeNull();
    await waitFor(() => expect(button("Add to Jira").disabled).toBe(false));
    fireEvent.click(button("Add to Jira"));

    await screen.findByText("Press Get app and Install on Atlassian's page");
    expect(asked).toBe(1);
  });
});

/** The server, keeping what the bot may do without asking. */
class StandingServer extends SlackChatServer {
  allowed: readonly ConnectorStandingRow[] = [];
  readonly saves: ConnectorStandingWrite[] = [];
  /** The next save doesn't go through. */
  refuses = false;
  /** Whether the list of what may already be done is ever answered. */
  unread = false;
  /** How often that list was answered. */
  answered = 0;

  override send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op === "standing.list" && this.unread)
      return new Promise(() => undefined);
    if (request.op === "standing.list") {
      this.answered += 1;
      return Promise.resolve({
        kind: "ok",
        answer: { op: request.op, standing: [...this.allowed] },
      });
    }
    if (request.op !== "standing.allow") return super.send(request, origin);
    this.saves.push(request.write);
    if (this.refuses) return Promise.resolve({ kind: "unavailable" });
    this.allowed = [MAY_JOIN];
    return Promise.resolve({
      kind: "ok",
      answer: { op: request.op, row: MAY_JOIN },
    });
  }
}

const MAY_JOIN: ConnectorStandingRow = {
  provider: "discord",
  action: "set_up",
  label: "Set up in Discord",
  allowedBy: "user-1",
};

describe("a request to add the bot to a Discord server", () => {
  const ACME = { id: "1001", name: "Acme HQ" };
  const COMMUNITY = { id: "1002", name: "Acme Community" };

  /** The bot in Discord as `scene` has it. See `BotDiscordWorld`. */
  function discordServer(scene: string): StandingServer {
    const server = new StandingServer(NONE);
    const world = new BotDiscordWorld(
      scene,
      { taskId: EPIC_ID, botOwnerKey: "user-1", botChatId: BOT_ID },
      "Reviewer",
    );
    server.base.state.onDiscord = (request) =>
      Promise.resolve(world.answer(request) ?? { kind: "not_found" });
    return server;
  }

  function adds(server: SlackChatServer): readonly unknown[] {
    return server.base.requests.flatMap((request) =>
      request.op === "discord.add" ? [request.write] : [],
    );
  }

  const asksFor = (server: typeof ACME): ToolSegment =>
    proposal("discord", { ...ASKED, server }, false);

  const general = placeRow({ place: "1", name: "general" });
  const saved = { state: "added", name: "@QA Pebble", url: null } as const;
  const fallback = "In a channel it's in, write @QA Pebble and your question.";

  it("shows how to ask on the connected card as soon as the bot joins", async () => {
    const server = discordServer("known");
    const gate = Promise.withResolvers<void>();
    server.base.state.placesGate = gate.promise;
    server.base.state.places = placesPage({ places: [general] });
    const segment = asksFor(ACME);
    mount(server, segment, CONVERSATION);
    await waitFor(() => expect(button("Allow").disabled).toBe(false));
    fireEvent.click(button("Allow"));

    await screen.findByText("Connected");
    expect(
      screen.getByText(
        "In a channel it's in, write @Reviewer and your question.",
      ),
    ).not.toBeNull();
    act(() => gate.resolve());
    const notice = await screen.findByText(
      "In #general, write @Reviewer and your question.",
    );
    expect(notice.closest("[inert]")).toBeNull();
    expect(notice.closest("[data-settled]")).not.toBeNull();
    expectFoundOnce(segment);
  });

  it("uses the first named channel on the saved card's server, even after scrolling back", async () => {
    const server = discordServer("on-two");
    server.base.state.places = placesPage({
      places: [
        placeRow({ place: "2", name: "#support", level: "everything" }),
        general,
      ],
    });
    const segment = proposal("discord", { ...saved, server: COMMUNITY }, false);
    mount(server, segment, CONVERSATION);
    const words = "In #support, write @QA Pebble and your question.";
    await screen.findByText(words);
    cleanup();
    coolAllEpics();
    mount(server, segment, CONVERSATION);

    expect(screen.getByText("@QA Pebble · Acme Community")).not.toBeNull();
    expect(screen.getByText(words)).not.toBeNull();
    expect(opsOf(server.base, "places.list")).toMatchObject([
      {
        query: {
          provider: "discord",
          view: "set",
          installKey: "55555555-0000-4000-8000-00000000000b",
        },
      },
    ]);
    expectFoundOnce(segment);
  });

  it.each([
    { only: "no places", places: [] },
    { only: "an Off channel", places: [{ ...general, level: "off" }] },
    { only: "a thread", places: [{ ...general, thread: "2" }] },
    { only: "a direct message", places: [{ ...general, kind: "direct" }] },
  ])("keeps the generic instruction with $only", async ({ places }) => {
    const server = discordServer("on");
    server.base.state.places = connectorPlacesResponseReaderSchema.parse({
      ...placesPage({}),
      places,
    });
    server.base.state.allPlaces = { root: server.base.state.places };
    mount(server, proposal("discord", saved, false), CONVERSATION);

    await waitFor(() =>
      expect(
        opsOf(server.base, "places.list").map(({ query }) => query.view),
      ).toEqual(["set", "all"]),
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText(fallback)).not.toBeNull();
  });

  it("never suggests a channel from another server", async () => {
    const server = discordServer("on");
    server.base.state.places = placesPage({ places: [general] });
    mount(
      server,
      proposal("discord", { ...saved, server: COMMUNITY }, false),
      CONVERSATION,
    );

    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText(fallback)).not.toBeNull();
    expect(opsOf(server.base, "places.list")).toEqual([]);
  });

  it("uses the saved Discord link when the person picked the server on Discord", async () => {
    const server = discordServer("on-two");
    server.base.state.places = placesPage({ places: [general] });
    const url = "https://discord.com/channels/1002";
    mount(server, proposal("discord", { ...saved, url }, false), CONVERSATION);
    await screen.findByText("In #general, write @QA Pebble and your question.");
    expect(opsOf(server.base, "places.list")).toMatchObject([
      { query: { installKey: "55555555-0000-4000-8000-00000000000b" } },
    ]);
  });

  it.each([null, "https://discord.com/channels/9999"])(
    "does not guess between servers for an unresolved link %s",
    async (url) => {
      const server = discordServer("on-two");
      server.base.state.places = placesPage({ places: [general] });
      mount(
        server,
        proposal("discord", { ...saved, url }, false),
        CONVERSATION,
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.getByText(fallback)).not.toBeNull();
      expect(opsOf(server.base, "places.list")).toEqual([]);
    },
  );

  it("does not name a channel while Discord is paused", async () => {
    const server = discordServer("on");
    server.base.state.places = placesPage({
      places: [general],
      paused: { at: "2026-12-27T00:00:00Z", byName: null },
    });
    mount(server, proposal("discord", saved, false), CONVERSATION);
    await waitFor(() =>
      expect(opsOf(server.base, "places.list")).toHaveLength(1),
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText(fallback)).not.toBeNull();
  });

  it("uses only the first page of default channels after no configured channel qualifies", async () => {
    const server = discordServer("on-two");
    server.base.state.places = placesPage({
      places: [{ ...general, kind: "direct" }],
    });
    server.base.state.allPlaces = {
      root: connectorPlacesResponseReaderSchema.parse({
        ...placesPage({ nextCursor: "more" }),
        places: [
          { ...general, place: "2", name: "quiet", level: "off" },
          { ...general, updatedAt: null },
          { ...general, place: "3", name: "news" },
        ],
      }),
    };
    const segment = proposal("discord", { ...saved, server: COMMUNITY }, false);
    mount(server, segment, CONVERSATION);
    const words = "In #general, write @QA Pebble and your question.";
    await screen.findByText(words);
    cleanup();
    coolAllEpics();
    mount(server, segment, CONVERSATION);

    expect(screen.getByText(words)).not.toBeNull();
    const reads = opsOf(server.base, "places.list").map(({ query }) => query);
    expect(reads).toMatchObject([
      { view: "set", installKey: "55555555-0000-4000-8000-00000000000b" },
      { view: "all", installKey: "55555555-0000-4000-8000-00000000000b" },
    ]);
    expect(reads[1].cursor).toBeUndefined();
  });

  it.each([
    { other: "none", extra: [], expected: fallback },
    {
      other: "news",
      extra: [placeRow({ place: "2", name: "news" })],
      expected: "In #news, write @QA Pebble and your question.",
    },
  ])(
    "skips a cached default after a newer Off setting (other channel: $other)",
    async ({ extra, expected }) => {
      const server = discordServer("on");
      server.base.state.places = placesPage({});
      server.base.state.allPlaces = {
        root: placesPage({
          places: [{ ...general, updatedAt: null }, ...extra],
        }),
      };
      mount(server, proposal("discord", saved, false), CONVERSATION);
      await screen.findByText(
        "In #general, write @QA Pebble and your question.",
      );

      // Opening Channels refreshes only "set". The cached "all" still has #general.
      const key = botConnectorQueryKeys.places(
        { client: server, signIn: server.signIn() },
        { taskId: EPIC_ID, botOwnerKey: VIEWER, botChatId: BOT_ID },
        {
          provider: "discord",
          installKey: "55555555-0000-4000-8000-00000000000a",
        },
        "set",
      );
      act(() => {
        queryClient.setQueryData(key, {
          ...placesPage({}),
          places: [{ ...general, name: "renamed", level: "off" }],
        });
      });
      await screen.findByText(expected);
      expect(
        opsOf(server.base, "places.list").map(({ query }) => query.view),
      ).toEqual(["set", "all"]);
    },
  );

  it("drops the channel after a refused refresh", async () => {
    const server = discordServer("on");
    server.base.state.places = placesPage({ places: [general] });
    mount(
      server,
      proposal("discord", { ...saved, name: "QA Pebble" }, false),
      CONVERSATION,
    );
    await screen.findByText("In #general, write @QA Pebble and your question.");

    server.base.state.placesFailure = { kind: "forbidden" };
    await act(() => queryClient.invalidateQueries());
    await screen.findByText(fallback);
  });

  it("shows how to ask only for Discord and reads nothing for a teammate's saved cards", () => {
    const server = discordServer("on");
    mount(server, proposal("discord", saved, false), READER);
    expect(screen.getByText(fallback)).not.toBeNull();
    cleanup();
    coolAllEpics();
    mount(server, proposal("slack", saved, false), READER);

    expect(screen.getByText("Connected")).not.toBeNull();
    expect(screen.queryByText(/and your question/)).toBeNull();
    expect(server.base.requests).toEqual([]);
  });

  it("asks with the server's name, and Allow adds the bot there", async () => {
    const server = discordServer("known");
    const segment = asksFor(ACME);
    mount(server, segment, CONVERSATION);

    expect(sentence("Add Reviewer to Discord?")).not.toBeNull();
    expect(screen.getByText("Acme HQ")).not.toBeNull();
    expectFoundOnce(segment);
    await waitFor(() => expect(button("Allow").disabled).toBe(false));
    fireEvent.click(button("Allow"));

    await screen.findByText("Connected");
    expect(screen.getByText("@Reviewer · Acme HQ")).not.toBeNull();
    expect(adds(server)).toEqual([
      expect.objectContaining({ botChatId: BOT_ID, serverId: ACME.id }),
    ]);
    expect(discordPage.starts).toEqual([]);
  });

  it("adds to the card's server where the bot's list has no such server", async () => {
    const server = discordServer("known");
    mount(server, asksFor({ id: "9999", name: "Elsewhere" }), CONVERSATION);
    await waitFor(() => expect(button("Allow").disabled).toBe(false));

    fireEvent.click(button("Allow"));

    await waitFor(() => expect(adds(server)).toHaveLength(1));
    expect(adds(server)).toEqual([
      expect.objectContaining({ serverId: "9999" }),
    ]);
  });

  it("stores the bot's picture before Allow adds it", async () => {
    const server = discordServer("known");
    const gate = Promise.withResolvers<void>();
    server.base.state.pictureUpdateGate = gate.promise;
    mount(server, asksFor(ACME), CONVERSATION);
    await waitFor(() => expect(button("Allow").disabled).toBe(false));

    fireEvent.click(button("Allow"));

    await waitFor(() =>
      expect(opsOf(server.base, "picture.update")).toHaveLength(1),
    );
    expect(opsOf(server.base, "picture.stage")).toMatchObject([
      {
        upload: { botChatId: BOT_ID, source: await botPictureSourceOf(null) },
      },
    ]);
    expect(adds(server)).toEqual([]);
    act(() => gate.resolve());

    await screen.findByText("Connected");
    expect(adds(server)).toHaveLength(1);
  });

  it("still asks for one server where the bot is in another", async () => {
    mount(discordServer("on"), asksFor(COMMUNITY), CONVERSATION);

    await waitFor(() => expect(button("Allow").disabled).toBe(false));
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it("closes as added once the bot is in the server it asks for", async () => {
    mount(discordServer("on"), asksFor(ACME), CONVERSATION);

    await screen.findByText("Connected");
    fireEvent.click(button("Open in Discord"));
    expect(openLink.mock.calls).toEqual([
      ["https://discord.com/channels/1001", "service", expect.anything()],
    ]);
  });

  it("keeps the Discord request controls with the website code", async () => {
    setConnectorApp("website");
    discordPage.attempt = {
      ...WAITING_SLACK,
      key: "discord",
      name: "Discord",
      catalogueId: "discord",
      discord: {
        bot: { taskId: EPIC_ID, botOwnerKey: VIEWER, botChatId: BOT_ID },
        waitingId: "33333333-3333-4333-8333-333333333333",
        botName: "Reviewer",
        serverId: ACME.id,
      },
    };
    mount(discordServer("off"), asksFor(ACME), CONVERSATION);
    await screen.findByRole("button", { name: "Having trouble?" });
    const user = userEvent.setup();
    button("Cancel").focus();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Return code" }),
    );
  });

  it("opens Discord's page for a server that Traycer isn't in", async () => {
    mount(discordServer("off"), asksFor(ACME), CONVERSATION);
    await waitFor(() => expect(button("Allow").disabled).toBe(false));

    fireEvent.click(button("Allow"));

    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    expect(discordPage.starts[0].trip).toMatchObject({
      bot: { botChatId: BOT_ID },
      botName: "Reviewer",
    });
  });

  it("says why Discord refused, and sends the person to Channels for a name", async () => {
    mount(discordServer("name-taken"), asksFor(ACME), CONVERSATION);

    await screen.findByText("Acme HQ already has @Reviewer");
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    fireEvent.click(button("Name in Discord"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      botChatId: BOT_ID,
      initialTab: "channels",
    });
  });

  it("adds the bot and lets it join without asking on its Discord standing permission", async () => {
    const server = discordServer("known");
    mount(server, asksFor(ACME), CONVERSATION);
    await waitFor(() =>
      expect(button(DISCORD_STANDING_LABEL).disabled).toBe(false),
    );
    expect(
      screen
        .getAllByRole("button")
        .map(({ textContent }) => textContent)
        .slice(-3),
    ).toEqual(["Not now", "Allow", DISCORD_STANDING_LABEL]);

    fireEvent.click(button(DISCORD_STANDING_LABEL));

    await screen.findByText("Connected");
    expect(server.saves).toEqual([
      {
        taskId: EPIC_ID,
        botOwnerKey: "user-1",
        botChatId: BOT_ID,
        provider: "discord",
        action: "set_up",
      },
    ]);
    expect(adds(server)).toEqual([
      expect.objectContaining({ botChatId: BOT_ID, serverId: ACME.id }),
    ]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("adds the bot all the same when its Discord standing permission can't be saved", async () => {
    const server = discordServer("known");
    server.refuses = true;
    mount(server, asksFor(ACME), CONVERSATION);
    await waitFor(() =>
      expect(button(DISCORD_STANDING_LABEL).disabled).toBe(false),
    );

    fireEvent.click(button(DISCORD_STANDING_LABEL));

    await screen.findByText("Connected");
    await waitFor(() =>
      expect(toastError.mock.calls).toEqual([
        [`Couldn’t save “${DISCORD_STANDING_LABEL}”`],
      ]),
    );
    expect(adds(server)).toHaveLength(1);
  });

  it("saves nothing on Allow", async () => {
    const server = discordServer("known");
    mount(server, asksFor(ACME), CONVERSATION);
    await waitFor(() => expect(button("Allow").disabled).toBe(false));

    fireEvent.click(button("Allow"));

    await screen.findByText("Connected");
    expect(server.saves).toEqual([]);
  });

  it("has no Discord standing permission for a bot that may join already", async () => {
    const server = discordServer("known");
    server.allowed = [MAY_JOIN];
    mount(server, asksFor(ACME), CONVERSATION);

    await waitFor(() => expect(server.answered).toBe(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(
      screen.queryByRole("button", { name: DISCORD_STANDING_LABEL }),
    ).toBeNull();
    expect(button("Allow")).toBeDefined();
    const reserved = screen.getByText(DISCORD_STANDING_LABEL).closest("button");
    expect(reserved?.disabled).toBe(true);
    expect(reserved?.getAttribute("aria-hidden")).toBe("true");
    expect(reserved?.classList.contains("invisible")).toBe(true);
  });

  it("draws no Discord standing permission before it knows whether the bot may join", async () => {
    const server = discordServer("known");
    server.unread = true;
    mount(server, asksFor(ACME), CONVERSATION);

    await waitFor(() => expect(button("Allow").disabled).toBe(false));
    expect(
      screen.queryByRole("button", { name: DISCORD_STANDING_LABEL }),
    ).toBeNull();
    const reserved = screen.getByText(DISCORD_STANDING_LABEL).closest("button");
    expect(reserved?.disabled).toBe(true);
    expect(reserved?.getAttribute("aria-hidden")).toBe("true");
    expect(reserved?.classList.contains("invisible")).toBe(true);
  });

  it("tells two servers of one name apart", async () => {
    mount(
      discordServer("name-taken"),
      asksFor({ id: "1003", name: ACME.name }),
      CONVERSATION,
    );

    await waitFor(() => expect(button("Allow").disabled).toBe(false));
    expect(screen.queryByText("Acme HQ already has @Reviewer")).toBeNull();
  });

  it("closes a cancelled request only once the bot is taken back", async () => {
    const server = discordServer("full");
    const answer = server.base.state.onDiscord;
    if (answer === null) throw new Error("the bot has no Discord");
    const removal = Promise.withResolvers<void>();
    server.base.state.onDiscord = async (request) => {
      if (request.op === "discord.remove") await removal.promise;
      return answer(request);
    };
    mount(server, asksFor(ACME), CONVERSATION);

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(opsOf(server.base, "discord.remove")).toHaveLength(1),
    );
    expect(dismissals).toEqual([]);
    act(() => removal.resolve());
    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
  });

  it("is dismissed by Not now, which adds nothing", async () => {
    const server = discordServer("known");
    mount(server, asksFor(ACME), CONVERSATION);
    await waitFor(() => expect(button("Allow").disabled).toBe(false));

    fireEvent.click(button("Not now"));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
    expect(adds(server)).toEqual([]);
  });
});

describe("a request to add the bot to Teams", () => {
  async function waitingCard() {
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = TEAMS_PAGE_STATES["first-add"].app;
    mount(server, proposal("teams", ASKED, false), CONVERSATION);
    await screen.findByText("Adding @Reviewer");
    return server.base;
  }

  it("shows setup as progress until Teams needs a person again", async () => {
    const server = await waitingCard();
    expect(
      screen.getByText(
        "Teams is still setting up this bot. This can take a few hours.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("Needs you")).toBeNull();

    server.state.teamsApp = TEAMS_PAGE_STATES.submitted.app;
    await act(() => queryClient.invalidateQueries());
    await screen.findByText("Waiting for a Teams admin");
    expect(screen.getByText("Needs you")).not.toBeNull();
    expect(button("Cancel").disabled).toBe(false);
  });

  it("shows only progress while cancelling a Teams request", async () => {
    const server = await waitingCard();
    const gate = Promise.withResolvers<void>();
    server.state.teamsApp = TEAMS_PAGE_STATES.submitted.app;
    server.state.teamsWriteGate = gate.promise;
    server.state.onTeamsWrite = () => ({ kind: "unavailable" });
    await act(() => queryClient.invalidateQueries());
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    try {
      await screen.findByText("Cancelling…");
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByText("Needs you")).toBeNull();
    } finally {
      act(() => gate.resolve());
    }
    await waitFor(() => expect(button("Cancel").disabled).toBe(false));
    expect(screen.getByText("Needs you")).not.toBeNull();
    expect(dismissals).toEqual([]);
  });

  it("offers neither a disconnect nor a dismissal on the setup card", async () => {
    await waitingCard();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("only announces the unrelated open permission as needing attention", async () => {
    const session = openRequestSession(true);
    const chat = { epicId: EPIC_ID, chatId: BOT_ID, hostId: HOST_ID };
    getChatSessionRegistry().acquire(
      { ...chat, scopeKey: "requests" },
      () => session.handle,
    );
    seatRequests(session, OWNER_ACCESS, [permissionRequest("other", {})]);
    render(
      <ChatAttachmentScopeContext
        value={{
          ...chat,
          servingHostId: HOST_ID,
          computerOutOfReach: false,
          imageWaitsFor: null,
          hostVersion: null,
          client: null,
        }}
      >
        <OpenRequestsReader />
      </ChatAttachmentScopeContext>,
    );
    await waitingCard();
    expect(screen.getByText("1 needs you")).not.toBeNull();
    act(() => session.handle.store.setState({ pendingRequests: [] }));
    expect(screen.queryByText(/needs you/i)).toBeNull();
  });

  it("asks again if every team fails and closes as added after retry", async () => {
    const server = await waitingCard();
    const app = server.state.teamsApp;
    if (app.state !== "connected") throw new Error("expected a connected app");
    expect(screen.queryByText("Needs you")).toBeNull();
    server.state.teamsApp = {
      ...app,
      teams: app.teams.map((team) => ({ ...team, state: "failed" })),
    };
    await act(() => queryClient.invalidateQueries());
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText("Needs you")).not.toBeNull();
    server.state.onTeamsWrite = () => TEAMS_PAGE_STATES.on.app;
    fireEvent.click(retry);
    await screen.findByText("Connected");
    expect(screen.queryByText("Needs you")).toBeNull();
  });

  it("offers a retry when the next poll says the second team failed", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const server = new SlackChatServer(NONE);
    const app = TEAMS_PAGE_STATES["partial-add"].app;
    if (app.state !== "connected") throw new Error("expected a connected app");
    server.base.state.teamsApp = app;
    mount(server, proposal("teams", ASKED, false), CONVERSATION);
    await screen.findByText("Still adding @Reviewer to Marketing.");
    expect(screen.queryByText("Needs you")).toBeNull();

    const [engineering, marketing] = app.teams;
    server.base.state.teamsApp = {
      ...app,
      teams: [engineering, { ...marketing, state: "failed" }],
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await screen.findByText("@Reviewer can't answer in Marketing yet");
    expect(screen.getByText("Needs you")).not.toBeNull();
    expect(button("Dismiss").disabled).toBe(false);
    expect(screen.queryByText("Connected")).toBeNull();
    fireEvent.click(button("Try again"));
    await waitFor(() =>
      expect(opsOf(server.base, "teams-app.teams")).toMatchObject([
        { write: { add: [marketing.teamId], remove: [] } },
      ]),
    );
  });

  it("opens the ready team while another team is still adding the bot", async () => {
    const server = new SlackChatServer(NONE);
    const app = TEAMS_PAGE_STATES["partial-add"].app;
    if (app.state !== "connected") throw new Error("expected a connected app");
    server.base.state.teamsApp = app;
    mount(server, proposal("teams", ASKED, false), CONVERSATION);

    await screen.findByText("Still adding @Reviewer to Marketing.");
    expect(
      screen.getByText(
        "Teams is still setting up this bot. This can take a few hours.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    fireEvent.click(button("Open in Teams"));
    expect(openLink.mock.calls).toEqual([[app.openUrl, "service", null]]);
  });

  it.each<{ readonly page: string; readonly openUrl: string | null }>([
    { page: "with its link", openUrl: "https://teams.microsoft.com/l/a" },
    { page: "with no link where the app has no page", openUrl: null },
  ])("closes as added by the server, $page", async ({ openUrl }) => {
    const app = TEAMS_PAGE_STATES.on.app;
    if (app.state !== "connected") throw new Error("expected a connected app");
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = { ...app, openUrl };
    mount(server, proposal("teams", ASKED, false), CONVERSATION);

    await screen.findByText("Connected");
    expect(screen.getByText("@Reviewer")).not.toBeNull();
    const open = screen.queryByRole("button", { name: "Open in Teams" });
    if (openUrl === null) {
      expect(open).toBeNull();
    } else {
      fireEvent.click(button("Open in Teams"));
      expect(openLink.mock.calls).toEqual([
        [openUrl, "service", expect.anything()],
      ]);
    }
  });

  it("opens the bot's Channels where the server has no app for single bots", async () => {
    const server = new SlackChatServer(NONE);
    mount(server, proposal("teams", ASKED, false), CONVERSATION);
    await waitFor(() => expect(button("Add to Teams").disabled).toBe(false));

    fireEvent.click(button("Add to Teams"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
      initialTab: "channels",
    });
    expect(useBotSettingsDialogStore.getState().target?.pickTeams).toBe(
      undefined,
    );
  });
});

describe("a request for somebody the server lets change nothing", () => {
  /** The card once the server has said it takes no change from this person. */
  async function mountUnchangeable(
    catalogueId: "slack" | "teams",
    server: SlackChatServer,
  ): Promise<void> {
    server.base.state.mayChange = false;
    mount(server, proposal(catalogueId, ASKED, false), CONVERSATION);
    await waitFor(() => {
      expect(server.base.requests.map(({ op }) => op)).toEqual(
        expect.arrayContaining(["channels.list", `${catalogueId}-app.get`]),
      );
      expect(queryClient.isFetching()).toBe(0);
    });
  }

  it.each<{
    readonly service: "Slack" | "Teams";
    readonly catalogueId: "slack" | "teams";
    readonly teamsApp: TeamsAppState;
  }>([
    {
      service: "Slack",
      catalogueId: "slack",
      teamsApp: { state: "unavailable" },
    },
    {
      service: "Teams",
      catalogueId: "teams",
      teamsApp: {
        state: "none",
        access: "full",
        refusal: null,
        refusalName: null,
        request: null,
      },
    },
  ])(
    "has Add to $service off where there is nobody to ask",
    async ({ service, catalogueId, teamsApp }) => {
      const server = new SlackChatServer(NONE);
      server.service = { ...server.service, whoCanConnect: null };
      server.base.state.teamsApp = teamsApp;

      await mountUnchangeable(catalogueId, server);

      expect(button(`Add to ${service}`).disabled).toBe(true);
      expect(button("Dismiss").disabled).toBe(false);
    },
  );

  it("says who can connect Teams on a press, and writes nothing", async () => {
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = TEAMS_PAGE_STATES.teammate.app;
    await mountUnchangeable("teams", server);

    fireEvent.click(button("Add to Teams"));

    await screen.findByText("Priya Shah can connect Teams");
    expect(button("Copy request")).not.toBeNull();
    expect(
      server.base.requests
        .map(({ op }) => op)
        .filter((op) => /^teams-app\.(teams|submit|disconnect)$/.test(op)),
    ).toEqual([]);
  });
});
const DISCORD_STANDING_LABEL =
  "Allow this bot to join other Discord servers without asking";
