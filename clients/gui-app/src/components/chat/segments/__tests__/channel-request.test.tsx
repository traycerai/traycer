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
import type { TeamsAppState } from "@traycer/protocol/environment/connector-teams-app";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { jiraAppOf } from "@/__tests__/browser/jira-app-world";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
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
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  resetSlackPage,
  slackPage,
} from "@/components/task-bots/bot-channels/__tests__/slack-page-mock";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { UseCloudChatListArgs } from "@/hooks/chats/use-cloud-chat-queries";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import type { ToolSegment } from "@/stores/composer/chat-store";

const openLink = vi.hoisted(() => vi.fn());
const host = vi.hoisted<{ binding: { hostClient: unknown } | null }>(() => ({
  binding: null,
}));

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
  queryClient.clear();
  signOut();
  resetSlackPage();
  coolAllEpics();
  resetNegotiatedManifests();
  useBotSettingsDialogStore.setState({ target: null, pendingUsage: null });
  openLink.mockReset();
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
): void {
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
  render(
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
                            segments={[segment]}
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
    </QueryClientProvider>,
  );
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
    proposalFindText(segment, true, () => null),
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
    expect(sentence("Add @Reviewer to Slack")).not.toBeNull();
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

  it("cancels both an open browser trip and the server's waiting app before dismissing on ✕", async () => {
    const openAttempt: ReturnView = {
      github: false,
      key: "slack",
      name: "Slack",
      catalogueId: "slack",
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
      asksForEvents: true,
      teamsApproval: null,
    };
    const server = new SlackChatServer({
      state: "waiting",
      installKey: INSTALL_KEY,
    });
    server.service = {
      ...server.service,
      waiting: { for: "workspace", turnedDown: false },
    };
    slackPage.attempt = openAttempt;
    slackPage.onCancel = () => {
      slackPage.attempt = { ...openAttempt, state: { kind: "cancel-retry" } };
      return false;
    };
    mount(server, proposal("slack", ASKED, false), CONVERSATION);
    await screen.findByText("Waiting for approval");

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
    "closes as added by $from, with a link that does not open the card",
    async ({ channel, slackApp, name }) => {
      const segment = proposal("slack", channel, false);
      mount(new SlackChatServer(slackApp), segment, CONVERSATION);

      await screen.findByText("Added to Slack");
      expect(screen.getByText(name)).not.toBeNull();
      const toggles = () =>
        screen
          .queryAllByRole("button")
          .map((each) => each.getAttribute("aria-expanded"));
      const before = toggles();
      fireEvent.click(button("Open in Slack"));

      expect(openLink.mock.calls).toEqual([[PAGE, "auth", expect.anything()]]);
      expect(toggles()).toEqual(before);
      expectFoundOnce(segment);
    },
  );

  it("has no link where the stamp has no page", () => {
    mount(
      new SlackChatServer(NONE),
      proposal("slack", { state: "added", name: "@Triage", url: null }, false),
      CONVERSATION,
    );

    expect(screen.getByText("Added to Slack")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Open in Slack" })).toBeNull();
  });

  it("keeps a dismissed request's closed card in the bot's conversation", () => {
    const segment = proposal("slack", ASKED, true);
    mount(new SlackChatServer(NONE), segment, CONVERSATION);

    expect(screen.getByText("Dismissed")).not.toBeNull();
    expect(sentence("Add @Reviewer to Slack")).not.toBeNull();
    expectFoundOnce(segment);
  });

  it("draws nothing for a dismissed request in the Detailed view", () => {
    mount(new SlackChatServer(NONE), proposal("slack", ASKED, true), {
      ...CONVERSATION,
      courierSkin: false,
    });

    expect(screen.queryByText("Dismissed")).toBeNull();
    expect(sentence("Add @Reviewer to Slack")).toBeNull();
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

  it("opens the bot's Channels for a service with no row of its own", () => {
    const segment = proposal("telegram", ASKED, false);
    mount(new SlackChatServer(NONE), segment, CONVERSATION);
    expect(sentence("Add @Reviewer to Telegram")).not.toBeNull();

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

    expect(sentence("Add @Reviewer to Jira")).not.toBeNull();
    await waitFor(() => expect(button("Add to Jira").disabled).toBe(false));
    fireEvent.click(button("Add to Jira"));

    await screen.findByText("Press Get app and Install on Atlassian's page");
    expect(asked).toBe(1);
  });
});

describe("a request to add the bot to Teams", () => {
  it.each<{ readonly page: string; readonly openUrl: string | null }>([
    { page: "with its link", openUrl: "https://teams.microsoft.com/l/a" },
    { page: "with no link where the app has no page", openUrl: null },
  ])("closes as added by the server, $page", async ({ openUrl }) => {
    const app = TEAMS_PAGE_STATES.on.app;
    if (app.state !== "connected") throw new Error("expected a connected app");
    const server = new SlackChatServer(NONE);
    server.base.state.teamsApp = { ...app, openUrl };
    mount(server, proposal("teams", ASKED, false), CONVERSATION);

    await screen.findByText("Added to Teams");
    expect(screen.getByText("@Reviewer")).not.toBeNull();
    const open = screen.queryByRole("button", { name: "Open in Teams" });
    if (openUrl === null) {
      expect(open).toBeNull();
    } else {
      fireEvent.click(button("Open in Teams"));
      expect(openLink.mock.calls).toEqual([
        [openUrl, "auth", expect.anything()],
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
