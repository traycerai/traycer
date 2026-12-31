import type { ChatTriggerProposalRequest } from "@traycer/protocol/host/chat/trigger-proposal";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { withTriggerTask } from "./trigger-task-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  CONNECTOR_SET_UP_ACTION,
  type ConnectorBotKey,
  type ConnectorBindingDetails,
  type ConnectorProposalDecision,
  type ConnectorStandingRow,
} from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderIdSchema } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorTriggerDescriptor,
  ConnectorTriggerDescriptors,
} from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { TRAYCER_EVENTS } from "@/components/task-bots/bot-triggers/__tests__/traycer-trigger-test-support";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { mentionsAnswer } from "@/components/chat/segments/__tests__/connector-right-fixture";
import { TriggerProposalLive } from "@/components/chat/segments/trigger-proposal-live";
import { TriggerProposalProvider } from "@/components/chat/segments/trigger-proposal-provider";
import { useProposalFindText } from "@/components/chat/segments/use-proposal-find-text";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  useBotSettingsDialogStore,
  closeBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import type {
  BotConnectorSettingsClient,
  BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";
import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import {
  githubAccount,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";

const state = vi.hoisted(() => ({
  installKeys: [] as string[],
  returnedInstallKey: null as string | null,
  returnedGithub: null as GithubChoice | null,
  githubAccounts: [] as GithubConnectorAccount[],
  cloudReads: 0,
  failCloudRead: false,
  cloud: null as EnvironmentCloud | null,
  connectedCallback: null as
    | ((installKey: string | null, github: GithubChoice | null) => void)
    | null,
  descriptorReads: 0,
  invalidationGate: null as Promise<void> | null,
  invalidationCalls: 0,
  invalidationSettled: 0,
  descriptorProvider: "sentry" as "sentry" | "github" | "gitlab" | "traycer",
  descriptorFailure: false,
  failNextGithub: false,
  failedServices: [] as ConnectorTriggerDescriptor["provider"][],
  listFailure: false,
  decision: { state: "unseen" } as ConnectorProposalDecision | undefined,
  binding: null as ConnectorBindingDetails | null,
  alreadyAdded: false,
  allowAnswerLost: false,
  allowFailure: null as BotConnectorSettingsResult | null,
  allowHold: null as Promise<void> | null,
  standing: [] as ConnectorStandingRow[],
  standingReadFailure: null as BotConnectorSettingsResult | null,
  standingReadHold: null as Promise<void> | null,
  mentionsHold: null as Promise<void> | null,
  standingWriteFailure: false,
  dismissed: false,
  proposalVersion: { major: 1, minor: 2 } as {
    major: number;
    minor: number;
  } | null,
  /** Set for a person without the connector right. */
  noConnectorRight: false,
  placementFailed: false,
  mentionsFailure: false,
  requests: [] as BotConnectorSettingsRequest[],
  allowWrites: [] as unknown[],
  dismissRequests: [] as ChatTriggerProposalRequest[],
  viewer: null as {
    readonly client: BotConnectorSettingsClient;
    readonly userId: string;
    readonly signIn: BotConnectorSignIn;
    readonly ready: boolean;
  } | null,
  hostClient: { clientId: "host-client" },
}));

vi.mock(
  "@/hooks/bot-connectors/bot-connector-settings-read",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/bot-connectors/bot-connector-settings-read")
    >()),
    useBotConnectorViewer: () => state.viewer,
  }),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => state.hostClient,
}));
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({
    environmentId: "environment-1",
    resolved: true,
    failed: state.placementFailed,
    local: false,
    retry: vi.fn(),
  }),
}));
// The separate Allow rereads the connectors list through this cloud.
vi.mock(
  "@/hooks/environment/use-environment-cloud",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentCloud: () => () => state.cloud,
  }),
);
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
  useHostMethodSchemaVersion: () => state.proposalVersion,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: () => ({
    isPending: false,
    isError: false,
    data: state.dismissed
      ? { kind: "proposal", proposal: { dismissed: true } }
      : undefined,
    mutateAsync: (request: ChatTriggerProposalRequest) => {
      state.dismissRequests.push(request);
      state.dismissed = request.action !== "reopen";
      return Promise.resolve({
        kind: "proposal",
        proposal: { dismissed: state.dismissed },
      });
    },
  }),
}));
vi.mock(
  "@/hooks/environment/use-direct-connector-action",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/hooks/environment/use-direct-connector-action")
      >();
    return {
      ...original,
      invalidateBotConnectorSettings: async (
        ...args: Parameters<typeof original.invalidateBotConnectorSettings>
      ) => {
        state.invalidationCalls += 1;
        if (state.invalidationGate !== null) await state.invalidationGate;
        else await original.invalidateBotConnectorSettings(...args);
        state.invalidationSettled += 1;
      },
    };
  },
);
vi.mock("@/components/settings/environment/connector-settings-visit", () => ({
  default: (props: {
    readonly intent: ConnectorSettingsIntent;
    readonly onReturn: (connected: boolean) => void;
    readonly onConnected?: (
      eventsInstallKey: string | null,
      github: GithubChoice | null,
    ) => void;
  }) => (
    <div
      data-testid="connector-settings-visit"
      data-catalogue={props.intent.catalogueId}
      data-return-chat={
        props.intent.returnTo.kind === "chat"
          ? props.intent.returnTo.chatId
          : ""
      }
    >
      <button
        type="button"
        onClick={() => {
          state.connectedCallback = props.onConnected ?? null;
          props.onConnected?.(state.returnedInstallKey, state.returnedGithub);
        }}
      >
        Finish connection
      </button>
      <button type="button" onClick={() => props.onReturn(false)}>
        Back
      </button>
    </div>
  ),
}));

const BOT: ConnectorBotKey = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "bot-chat-1",
};
const THREAD: ConnectorBotKey = { ...BOT, botChatId: "thread-chat" };
const THREAD_BOT = { key: BOT, hostId: "bot-host" };
const HOST_ID = "host-1";
const BLOCK_ID = "proposal-block-1";
const SIGN_IN: BotConnectorSignIn = {
  identity: "user-1",
  session: 1,
  credential: 1,
};
const PROPOSAL: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: { state: "disconnected" },
  dismissed: false,
};

const SENTRY_STANDING_LABEL =
  "Allow this bot to set up alerts for this Sentry organization";
const GITLAB_STANDING_LABEL = "Allow this bot to set up future GitLab alerts";
const EVENT: ConnectorTriggerDescriptor["bindingSchema"]["triggers"][number] = {
  kind: "issue.created",
  label: "Issue created",
  sender: "system",
  requiresExistingConversation: false,
  addressesBot: false,
  parameters: [{ key: "levels", type: "string-list", required: false }],
};

const SENTRY_EDITED_EVENT: ConnectorTriggerDescriptor["bindingSchema"]["triggers"][number] =
  {
    ...EVENT,
    kind: "issue.regressed",
    label: "Issue regressed",
  };
const GITHUB_EVENT: ConnectorTriggerDescriptor["bindingSchema"]["triggers"][number] =
  {
    kind: "issue_opened",
    label: "Issue opened",
    sender: "system",
    requiresExistingConversation: false,
    addressesBot: false,
    parameters: [],
  };

const GITLAB_EVENT = {
  ...GITHUB_EVENT,
  kind: "merge_request.opened",
  label: "New merge requests",
};

const GITHUB_PROPOSAL: TriggerProposalStamp = {
  catalogueId: "github",
  scopeKey: "repo:traycerai/traycer",
  scopeLabel: "traycerai/traycer",
  eventKind: "issue_opened",
  filters: {},
  reason: "Watch issues in this repository.",
  installSnapshot: { state: "disconnected" },
  dismissed: false,
};

function descriptors(
  installKeys: readonly string[],
  provider: "sentry" | "github" | "gitlab" | "traycer",
): ConnectorTriggerDescriptors {
  const entry: Pick<ConnectorTriggerDescriptor, "provider" | "bindingSchema"> =
    {
      provider,
      bindingSchema: {
        sentry: {
          scopeKinds: ["project"],
          triggers: [EVENT, SENTRY_EDITED_EVENT],
        },
        github: { scopeKinds: ["repo"], triggers: [GITHUB_EVENT] },
        gitlab: { scopeKinds: ["project", "all"], triggers: [GITLAB_EVENT] },
        traycer: TRAYCER_EVENTS,
      }[provider],
    };
  return {
    providers: [
      {
        ...entry,
        installs: installKeys.map((installKey) => ({
          installKey,
          accountDisplayName: `Account ${installKey}`,
        })),
      },
    ],
  };
}

function bindingFor(
  installKey: string,
  paused: boolean,
  origin: "chat" | "manual",
  originRef: string | null,
): ConnectorBindingDetails {
  return {
    id: "binding-1",
    taskId: BOT.taskId,
    botOwnerKey: BOT.botOwnerKey,
    botChatId: BOT.botChatId,
    provider: state.descriptorProvider,
    installKey,
    scopeKey: PROPOSAL.scopeKey,
    triggers: [{ kind: PROPOSAL.eventKind, parameters: PROPOSAL.filters }],
    createdByUserId: "user-1",
    createdAt: "2026-12-17T10:00:00.000Z",
    updatedAt: "2026-12-17T10:00:00.000Z",
    paused,
    origin,
    originRef,
  };
}

function answerAllow(
  write: Extract<
    BotConnectorSettingsRequest,
    { op: "bindings.allow" }
  >["write"],
): BotConnectorSettingsResult {
  state.allowWrites.push(write);
  if (state.allowFailure !== null) return state.allowFailure;
  const binding = bindingFor(
    write.installKey,
    false,
    state.alreadyAdded ? "manual" : "chat",
    state.alreadyAdded ? null : BLOCK_ID,
  );
  const added: ConnectorBindingDetails = {
    ...binding,
    provider: connectorProviderIdSchema.parse(write.catalogueId),
    scopeKey: write.scopeKey,
    triggers: [{ kind: write.eventKind, parameters: write.filters }],
  };
  state.binding = added;
  state.decision = {
    state: "bound",
    bindingId: added.id,
    createdAt: added.createdAt,
  };
  if (state.allowAnswerLost) return { kind: "unavailable" };
  return {
    kind: "ok",
    answer: {
      op: "bindings.allow",
      binding: added,
      alreadyAdded: state.alreadyAdded,
    },
  };
}

function answer(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  state.requests.push(request);
  switch (request.op) {
    case "bindings.list":
      if (state.listFailure) return { kind: "unavailable" };
      return {
        kind: "ok",
        answer: {
          op: "bindings.list",
          bindings: state.binding === null ? [] : [state.binding],
          supportsPause: true,
          ...(state.decision === undefined
            ? {}
            : { proposalDecision: state.decision }),
        },
      };
    case "descriptors.list":
      if (state.failNextGithub) {
        state.failNextGithub = false;
        return {
          kind: "ok",
          answer: {
            op: "descriptors.list",
            descriptors: { providers: [], failed: ["github"] },
          },
        };
      }
      if (state.descriptorFailure) return { kind: "not_found" };
      return {
        kind: "ok",
        answer: {
          op: "descriptors.list",
          descriptors: {
            providers: state.failedServices.includes(state.descriptorProvider)
              ? []
              : descriptors(state.installKeys, state.descriptorProvider)
                  .providers,
            failed: state.failedServices,
          },
        },
      };
    case "mentions.list":
      if (state.mentionsFailure) return { kind: "not_found" };
      return mentionsAnswer(!state.noConnectorRight);
    case "bindings.allow":
      return answerAllow(request.write);
    case "standing.list":
      return (
        state.standingReadFailure ?? {
          kind: "ok",
          answer: { op: "standing.list", standing: state.standing },
        }
      );
    case "standing.allow": {
      if (state.standingWriteFailure) return { kind: "unavailable" };
      return {
        kind: "ok",
        answer: {
          op: "standing.allow",
          row: standingRow(request.write.provider),
        },
      };
    }
    default:
      return { kind: "unavailable" };
  }
}

function standingRow(
  provider: ConnectorStandingRow["provider"],
): ConnectorStandingRow {
  return {
    provider,
    action: CONNECTOR_SET_UP_ACTION,
    label: "Set up triggers",
    allowedBy: "user-1",
  };
}

function mount(
  proposal: TriggerProposalStamp,
  options: { readonly canEdit: boolean; readonly viewer?: boolean },
) {
  return mountForBlock(proposal, options, BLOCK_ID, BOT);
}

function mountForBlock(
  proposal: TriggerProposalStamp,
  options: { readonly canEdit: boolean; readonly viewer?: boolean },
  blockId: string,
  bot: ConnectorBotKey | null,
) {
  let shownProposal = proposal;
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryDelay: 0 },
      mutations: { retry: false },
    },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <ChatViewerContext value={options.viewer ?? false}>
        <TriggerProposalProvider
          bot={bot}
          threadBot={bot === THREAD ? THREAD_BOT : null}
          hostId={HOST_ID}
          canEdit={options.canEdit}
          canWrite={options.canEdit}
          canDismissConnect={options.canEdit}
        >
          <TriggerProposalLive blockId={blockId} proposal={shownProposal} />
        </TriggerProposalProvider>
      </ChatViewerContext>
    </QueryClientProvider>
  );
  const rendered = render(tree(), { wrapper: withTriggerTask(BOT) });
  return Object.assign(rendered, {
    queryClient: client,
    updateProposal(next: TriggerProposalStamp): void {
      shownProposal = next;
      rendered.rerender(tree());
    },
  });
}

/** An answer once it can be pressed: until then it waits in its place. */
function pressable(name: string): Promise<HTMLButtonElement> {
  return waitFor(() => {
    const found = screen.getByRole<HTMLButtonElement>("button", { name });
    expect(found.disabled).toBe(false);
    return found;
  });
}

beforeEach(() => {
  state.installKeys = [];
  state.returnedInstallKey = "sentry-install-1";
  state.returnedGithub = null;
  state.githubAccounts = [];
  state.cloudReads = 0;
  state.failCloudRead = false;
  state.cloud = {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "steady" },
    onOriginSignIn: () => true,
    transport: () => {
      state.cloudReads += 1;
      if (state.failCloudRead)
        return Promise.resolve({ status: 503, text: "{}" });
      return Promise.resolve({
        status: 200,
        text: JSON.stringify({
          connectors: [githubRow(state.githubAccounts, false)],
        }),
      });
    },
  };
  state.connectedCallback = null;
  state.descriptorReads = 0;
  state.invalidationGate = null;
  state.invalidationCalls = 0;
  state.invalidationSettled = 0;
  state.descriptorProvider = "sentry";
  state.descriptorFailure = false;
  state.failNextGithub = false;
  state.failedServices = [];
  state.listFailure = false;
  state.decision = { state: "unseen" };
  state.binding = null;
  state.alreadyAdded = false;
  state.allowAnswerLost = false;
  state.allowFailure = null;
  state.allowHold = null;
  state.standing = [];
  state.standingReadFailure = null;
  state.standingReadHold = null;
  state.mentionsHold = null;
  state.standingWriteFailure = false;
  state.dismissed = false;
  state.proposalVersion = { major: 1, minor: 2 };
  state.noConnectorRight = false;
  state.placementFailed = false;
  state.mentionsFailure = false;
  state.requests = [];
  state.allowWrites = [];
  state.dismissRequests = [];
  const client: BotConnectorSettingsClient = {
    signIn: () => SIGN_IN,
    subscribe: () => () => undefined,
    send: (request) => {
      if (request.op === "descriptors.list") {
        state.descriptorReads += 1;
        if (request.bot.botChatId !== BOT.botChatId)
          return Promise.resolve({ kind: "not_found" });
      }
      const result = answer(request);
      const holds: Partial<Record<typeof request.op, Promise<void> | null>> = {
        "bindings.allow": state.allowHold,
        "standing.list": state.standingReadHold,
        "mentions.list": state.mentionsHold,
      };
      return (holds[request.op] ?? Promise.resolve()).then(() => result);
    },
  };
  state.viewer = { client, userId: "user-1", signIn: SIGN_IN, ready: true };
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  closeBotSettings();
});

describe("TriggerProposalLive", () => {
  /** Each button that adds, with a proposal and accounts that offer it. */
  const ADDING_STEPS: ReadonlyArray<{
    readonly step: string;
    readonly installKeys: string[];
    readonly proposal: TriggerProposalStamp;
  }> = [
    {
      step: "Allow",
      installKeys: ["sentry-install-1"],
      proposal: {
        ...PROPOSAL,
        installSnapshot: {
          state: "connected",
          installKeys: ["sentry-install-1"],
        },
      },
    },
    { step: "Connect", installKeys: [], proposal: PROPOSAL },
  ];

  it.each(ADDING_STEPS)(
    "offers no $step without the connector right, and says who can",
    async ({ step, installKeys, proposal }) => {
      state.noConnectorRight = true;
      state.installKeys = installKeys;
      mount(proposal, { canEdit: true });

      await screen.findByText("Ask a team admin to change the triggers.");

      expect(screen.queryByRole("button", { name: step })).toBeNull();
    },
  );

  it("offers no choice of account without the connector right", async () => {
    state.noConnectorRight = true;
    state.installKeys = ["sentry-install-1", "sentry-install-2"];
    mount(
      {
        ...PROPOSAL,
        installSnapshot: {
          state: "connected",
          installKeys: ["sentry-install-1", "sentry-install-2"],
        },
      },
      { canEdit: true },
    );

    await screen.findByText("Ask a team admin to change the triggers.");

    expect(screen.queryByRole("combobox", { name: "Account" })).toBeNull();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
  });

  it.each(ADDING_STEPS)(
    "still offers $step when the right could not be read",
    async ({ step, installKeys, proposal }) => {
      state.mentionsFailure = true;
      state.installKeys = installKeys;
      mount(proposal, { canEdit: true });

      expect(await screen.findByRole("button", { name: step })).toBeTruthy();
    },
  );

  function mountFocusedAssistant(input: {
    readonly proposal: TriggerProposalStamp;
    readonly canEdit: boolean;
    readonly viewer: boolean;
    readonly bot: ConnectorBotKey | null;
  }) {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const segment = {
      ...personSend(BLOCK_ID, "", 1),
      toolName: "proposal",
      agentMessageSend: null,
      triggerProposal: input.proposal,
    };
    const projected = projectCourierTranscript({
      messages: [
        { ...makeMessage(0, "user"), content: "Set up the Sentry trigger." },
        { ...makeMessage(1, "assistant"), segments: [segment] },
      ],
      judgingApprovalIds: new Set(),
      exchangePeers: NO_EXCHANGE_PEERS,
    });
    const assistant = projected.find((row) => row.role === "assistant");
    if (assistant === undefined || assistant.role !== "assistant") {
      throw new Error("Expected the projected bot proposal bubble.");
    }
    render(
      <QueryClientProvider client={client}>
        <ChatExpansionTestProviders tileInstanceId="trigger-proposal-focused-test">
          <ChatViewerContext value={input.viewer}>
            <CourierSkinContext value>
              <TriggerProposalProvider
                bot={input.bot}
                hostId={HOST_ID}
                canEdit={input.canEdit}
                canWrite={input.canEdit}
                canDismissConnect={input.canEdit}
              >
                <AssistantMessageBody
                  turnId={null}
                  segments={assistant.segments}
                  backgroundToolBlockIds={new Set<string>()}
                  runState={null}
                  messageId="assistant:trigger-proposal-focused"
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
              </TriggerProposalProvider>
            </CourierSkinContext>
          </ChatViewerContext>
        </ChatExpansionTestProviders>
      </QueryClientProvider>,
      { wrapper: withTriggerTask(BOT) },
    );
  }

  const RECOVERY_VIEWS = [
    {
      name: "Detailed",
      mountView: (proposal: TriggerProposalStamp) =>
        mount(proposal, { canEdit: true }),
    },
    {
      name: "Focused",
      mountView: (proposal: TriggerProposalStamp) =>
        mountFocusedAssistant({
          proposal,
          canEdit: true,
          viewer: false,
          bot: BOT,
        }),
    },
  ] as const;

  it.each(RECOVERY_VIEWS)(
    "stands Not now before Allow in $name",
    async ({ mountView }) => {
      state.installKeys = ["sentry-install-1"];
      mountView({
        ...PROPOSAL,
        installSnapshot: {
          state: "connected",
          installKeys: ["sentry-install-1"],
        },
      });
      const allow = await pressable("Allow");

      expect(
        screen
          .getByRole("button", { name: "Not now" })
          .compareDocumentPosition(allow),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    },
  );

  it("renders the Focused decline in the mounted assistant bubble and records the dismissed verdict", async () => {
    mountFocusedAssistant({
      proposal: PROPOSAL,
      canEdit: true,
      viewer: false,
      bot: BOT,
    });

    const dismiss = await screen.findByRole("button", { name: "Not now" });
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(state.dismissRequests).toHaveLength(0);
    fireEvent.click(dismiss);
    await waitFor(() => expect(state.dismissRequests).toHaveLength(1));
    cleanup();
    mountFocusedAssistant({
      proposal: { ...PROPOSAL, dismissed: true },
      canEdit: true,
      viewer: false,
      bot: BOT,
    });
    await screen.findByText("Dismissed");
    expect(state.dismissRequests).toEqual([
      {
        epicId: BOT.taskId,
        chatId: BOT.botChatId,
        blockId: BLOCK_ID,
        action: "dismiss",
      },
    ]);
  });

  it("reopens the same dismissed trigger on 1.2 and hides Ask again on 1.1", async () => {
    const mounted = mount(PROPOSAL, { canEdit: true });
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() => expect(state.dismissRequests).toHaveLength(1));
    mounted.updateProposal({ ...PROPOSAL, dismissed: true });
    await screen.findByText("Dismissed");

    fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(state.dismissRequests).toHaveLength(2));
    expect(screen.getByText("Dismissed")).toBeTruthy();
    expect(state.dismissRequests).toEqual([
      {
        epicId: BOT.taskId,
        chatId: BOT.botChatId,
        blockId: BLOCK_ID,
        action: "dismiss",
      },
      {
        epicId: BOT.taskId,
        chatId: BOT.botChatId,
        blockId: BLOCK_ID,
        action: "reopen",
      },
    ]);
    mounted.updateProposal(PROPOSAL);
    expect(await screen.findByRole("button", { name: "Not now" })).toBeTruthy();

    cleanup();
    state.proposalVersion = { major: 1, minor: 1 };
    mount({ ...PROPOSAL, dismissed: true }, { canEdit: true });
    expect(screen.getByText("Dismissed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  });

  it("enables Not now again when a newer open snapshot follows a settled dismissal", async () => {
    const mounted = mount(PROPOSAL, { canEdit: true });
    fireEvent.click(await pressable("Not now"));
    await waitFor(() => expect(state.dismissRequests).toHaveLength(1));
    await waitFor(() => expect(mounted.queryClient.isMutating()).toBe(0));
    mounted.updateProposal(PROPOSAL);

    const dismiss = await pressable("Not now");
    fireEvent.click(dismiss);
    await waitFor(() => expect(state.dismissRequests).toHaveLength(2));
    expect(state.dismissRequests.map(({ action }) => action)).toEqual([
      "dismiss",
      "dismiss",
    ]);
  });

  it("keeps the Focused trigger neutral without edit access and performs no connector reads", () => {
    mountFocusedAssistant({
      proposal: PROPOSAL,
      canEdit: false,
      viewer: false,
      bot: BOT,
    });

    const trigger = screen.getByTestId("trigger-proposal");
    const request = trigger.closest("[data-request-card]");
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(trigger.textContent).toContain("Sentry");
    expect(trigger.textContent).toContain("checkout-web");
    expect(trigger.textContent).toContain("Issue created");
    expect(trigger.textContent).toContain("Fatal");
    if (request === null) {
      throw new Error("Expected the trigger request bubble.");
    }
    expect(request.querySelector("button")).toBeNull();
    expect(state.requests).toEqual([]);
    expect(state.descriptorReads).toBe(0);
  });

  it.each([
    { name: "a viewer", canEdit: true, viewer: true, bot: BOT },
    { name: "no bot session", canEdit: true, viewer: false, bot: null },
  ])(
    "keeps the Focused trigger informational for $name",
    ({ canEdit, viewer, bot }) => {
      mountFocusedAssistant({ proposal: PROPOSAL, canEdit, viewer, bot });

      const trigger = screen.getByTestId("trigger-proposal");
      const request = trigger.closest("[data-request-card]");
      expect(screen.queryByText("Needs you")).toBeNull();
      expect(trigger.textContent).toContain("Sentry");
      expect(trigger.textContent).toContain("checkout-web");
      expect(trigger.textContent).toContain("Fatal");
      if (request === null) {
        throw new Error("Expected the trigger request bubble.");
      }
      expect(request.querySelector("button")).toBeNull();
      expect(state.requests).toEqual([]);
      expect(state.descriptorReads).toBe(0);
    },
  );

  it("returns to the thread and verifies the new install with its parent bot", async () => {
    mountForBlock(PROPOSAL, { canEdit: true }, BLOCK_ID, THREAD);
    fireEvent.click(await pressable("Connect"));
    const visit = await screen.findByTestId("connector-settings-visit");
    expect(visit.getAttribute("data-return-chat")).toBe(THREAD.botChatId);
    state.installKeys = ["sentry-install-1"];
    fireEvent.click(screen.getByRole("button", { name: "Finish connection" }));

    fireEvent.click(await pressable("Allow"));
    await screen.findByText("Trigger added");
    expect(state.allowWrites).toMatchObject([
      { botChatId: BOT.botChatId, installKey: "sentry-install-1" },
    ]);
  });

  it("connects to Sentry, re-reads accounts, allows once, then opens Manage triggers", async () => {
    const view = mount(PROPOSAL, { canEdit: true });
    await pressable("Connect");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    const visit = await screen.findByTestId("connector-settings-visit");
    expect(visit.getAttribute("data-catalogue")).toBe("sentry");
    expect(visit.getAttribute("data-return-chat")).toBe(BOT.botChatId);
    state.installKeys = ["sentry-install-1"];
    fireEvent.click(screen.getByRole("button", { name: "Finish connection" }));

    const allow = await pressable("Allow");
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    fireEvent.click(allow);
    await screen.findByText("Trigger added");
    expect(state.allowWrites).toHaveLength(1);
    expect(state.allowWrites[0]).toMatchObject({
      taskId: BOT.taskId,
      botOwnerKey: BOT.botOwnerKey,
      botChatId: BOT.botChatId,
      proposalRef: BLOCK_ID,
      installKey: "sentry-install-1",
      installSnapshot: { state: "disconnected" },
      catalogueId: "sentry",
      scopeKey: PROPOSAL.scopeKey,
      eventKind: PROPOSAL.eventKind,
      filters: PROPOSAL.filters,
    });
    expect(state.allowWrites[0]).not.toHaveProperty("reason");
    expect(state.allowWrites[0]).not.toHaveProperty("scopeLabel");

    const manage = screen.getByRole("button", { name: "Manage" });
    fireEvent.click(manage);
    const target = useBotSettingsDialogStore.getState().target;
    expect(target?.taskId).toBe(BOT.taskId);
    expect(target?.botChatId).toBe(BOT.botChatId);
    expect(target?.initialTab).toBe("triggers");
    expect(target?.opener).toBe(manage);
    view.unmount();
  });

  it.each([
    { place: "bot chat", chat: BOT },
    { place: "thread", chat: THREAD },
  ])(
    "keeps an edited Sentry trigger in its $place with its saved rule, Manage and Find",
    async ({ chat }) => {
      state.installKeys = ["sentry-install-1"];
      const edited = {
        ...bindingFor("sentry-install-1", false, "chat", BLOCK_ID),
        scopeKey: "project:456",
        scopeName: "Billing",
        triggers: [
          { kind: "issue.regressed", parameters: { levels: ["error"] } },
        ],
      };
      state.binding = edited;
      state.decision = {
        state: "removed",
        edited: { bindingId: edited.id, createdAt: edited.createdAt },
      };
      const view = mountForBlock(PROPOSAL, { canEdit: true }, BLOCK_ID, chat);

      const manage = await pressable("Manage");
      expect(
        state.requests.find((request) => request.op === "bindings.list"),
      ).toMatchObject({
        bot: { ...BOT, proposalRef: BLOCK_ID },
      });
      fireEvent.click(manage);
      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: BOT.taskId,
        botChatId: BOT.botChatId,
        botOwnerKey: BOT.botOwnerKey,
        initialTab: "triggers",
      });
      const viewer = state.viewer;
      if (viewer === null) throw new Error("Expected the connector viewer");
      const changed = vi.fn();
      const find = renderHook(() => useProposalFindText(changed), {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={view.queryClient}>
            <TriggerProposalProvider
              bot={chat}
              threadBot={chat === THREAD ? THREAD_BOT : null}
              hostId={HOST_ID}
              canEdit
              canWrite
              canDismissConnect
            >
              {children}
            </TriggerProposalProvider>
          </QueryClientProvider>
        ),
      });
      const readFind = find.result.current;
      const findSegment = { id: BLOCK_ID, triggerProposal: PROPOSAL };

      screen.getByText("Trigger added");
      expect(screen.getByText(/Billing/)).toBeTruthy();
      expect(screen.getByText(/Issue regressed/)).toBeTruthy();
      expect(screen.getByText(/Error/)).toBeTruthy();

      expect(readFind(findSegment)).toBe(
        "Sentry\nBilling\nIssue regressed\nError",
      );

      state.binding = {
        ...edited,
        scopeKey: "project:999",
        scopeName: null,
        triggers: [
          { kind: "issue.created", parameters: { levels: ["fatal"] } },
          { kind: "issue.regressed", parameters: { levels: ["error"] } },
        ],
        updatedAt: "2026-12-19T10:00:00.000Z",
      };
      await view.queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.bindings(viewer, BOT),
      });

      await screen.findByText("1 project");
      expect(screen.queryByText(/Billing/)).toBeNull();
      expect(changed).toHaveBeenCalled();
      expect(screen.getByText(/Issue created/)).toBeTruthy();
      expect(screen.getByText(/Issue regressed/)).toBeTruthy();
      expect(screen.getByText(/Fatal/)).toBeTruthy();
      expect(screen.getByText(/Error/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Manage" })).toBeTruthy();
      expect(readFind(findSegment)).toBe(
        "Sentry\n1 project\nIssue created\nFatal\nIssue regressed\nError",
      );

      state.decision = {
        state: "bound",
        bindingId: edited.id,
        createdAt: edited.createdAt,
      };
      state.binding = {
        ...state.binding,
        scopeKey: PROPOSAL.scopeKey,
        scopeName: null,
        triggers: [{ kind: PROPOSAL.eventKind, parameters: PROPOSAL.filters }],
        updatedAt: "2026-12-20T10:00:00.000Z",
      };
      await view.queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.bindings(viewer, BOT),
      });
      await screen.findByText("checkout-web");
      expect(screen.queryByText("Error")).toBeNull();
      expect(readFind(findSegment)).toBe("Sentry\ncheckout-web\nFatal");
      view.unmount();
      find.unmount();
    },
  );

  it("shows a Sentry trigger paused after its edit with Manage", async () => {
    state.installKeys = ["sentry-install-1"];
    const edited = {
      ...bindingFor("sentry-install-1", true, "chat", BLOCK_ID),
      scopeName: "Billing",
      triggers: [
        { kind: "issue.regressed", parameters: { levels: ["error"] } },
      ],
      instruction: "Page the owner.",
    };
    state.binding = edited;
    state.decision = {
      state: "removed",
      edited: { bindingId: edited.id, createdAt: edited.createdAt },
    };
    mount(
      { ...PROPOSAL, instruction: "Only summarise it." },
      { canEdit: true },
    );

    await screen.findByRole("button", { name: "Manage" });

    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.getByText("Page the owner.")).toBeTruthy();
    expect(screen.queryByText("Only summarise it.")).toBeNull();
    expect(screen.getByText(/Billing/)).toBeTruthy();
    expect(screen.getByText(/Issue regressed/)).toBeTruthy();
    expect(screen.getByText(/Error/)).toBeTruthy();
  });

  it("keeps a Sentry binding with its original event and an added event when the decision is bound", async () => {
    state.installKeys = ["sentry-install-1"];
    const binding = {
      ...bindingFor("sentry-install-1", false, "chat", BLOCK_ID),
      scopeName: "Billing",
      triggers: [
        { kind: PROPOSAL.eventKind, parameters: PROPOSAL.filters },
        { kind: "issue.regressed", parameters: { levels: ["error"] } },
      ],
    };
    state.binding = binding;
    state.decision = {
      state: "bound",
      bindingId: binding.id,
      createdAt: binding.createdAt,
    };
    mount(PROPOSAL, { canEdit: true });

    await screen.findByRole("button", { name: "Manage" });

    expect(screen.getByText(/Issue created/)).toBeTruthy();
    expect(screen.getByText(/Issue regressed/)).toBeTruthy();
    expect(screen.getByText(/Fatal/)).toBeTruthy();
    expect(screen.getByText(/Error/)).toBeTruthy();
  });

  it("keeps a disconnected Sentry proposal informational when no install remains", async () => {
    const binding = bindingFor("sentry-install-1", false, "chat", BLOCK_ID);
    state.binding = { ...binding, scopeKey: "project:456" };
    state.decision = {
      state: "removed",
      edited: { bindingId: binding.id, createdAt: binding.createdAt },
    };
    mount(PROPOSAL, { canEdit: true });

    expect(
      await screen.findByText(
        "Sentry is disconnected. Reconnect it in Connectors.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Manage" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  });

  it("leaves a failed Sentry verification unconfirmed even after Retry", async () => {
    mount(PROPOSAL, { canEdit: true });
    fireEvent.click(await pressable("Connect"));
    await screen.findByTestId("connector-settings-visit");
    state.installKeys = ["sentry-install-1"];
    state.failedServices = ["sentry"];
    fireEvent.click(screen.getByRole("button", { name: "Finish connection" }));
    await screen.findByText("Unavailable");
    const reads = state.requests.filter(
      ({ op }) => op === "bindings.list",
    ).length;
    state.failedServices = [];
    fireEvent.click(await pressable("Retry"));
    await pressable("Connect");
    expect(screen.queryByText("Connection changed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(
      state.requests.filter(({ op }) => op === "bindings.list"),
    ).toHaveLength(reads);
  });

  it("requires a new Connect visit when A is replaced by B during descriptor refresh", async () => {
    let releaseInvalidation = (): void => undefined;
    state.invalidationGate = new Promise<void>((resolve) => {
      releaseInvalidation = resolve;
    });
    mount(PROPOSAL, { canEdit: true });
    fireEvent.click(await pressable("Connect"));
    await screen.findByTestId("connector-settings-visit");

    state.installKeys = ["install-b"];
    state.returnedInstallKey = "install-a";
    const readsBeforeConnect = state.descriptorReads;
    fireEvent.click(screen.getByRole("button", { name: "Finish connection" }));
    await waitFor(() => expect(state.invalidationCalls).toBe(1));
    const repeatedReturn = state.connectedCallback;
    if (repeatedReturn === null)
      throw new Error("Settings did not retain its completion callback.");
    repeatedReturn("install-b", null);
    releaseInvalidation();
    await waitFor(() =>
      expect(state.descriptorReads).toBeGreaterThan(readsBeforeConnect),
    );

    await screen.findByText("Connection changed");
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(state.allowWrites).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByTestId("connector-settings-visit");
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    state.returnedInstallKey = "install-b";
    fireEvent.click(screen.getByRole("button", { name: "Finish connection" }));
    const allow = await pressable("Allow");
    expect(state.allowWrites).toHaveLength(0);
    fireEvent.click(allow);
    await screen.findByText("Trigger added");
    expect(state.allowWrites[0]).toMatchObject({ installKey: "install-b" });
  });

  it.each(RECOVERY_VIEWS)(
    "requires a new proposal when a connected original install was replaced in $name",
    async ({ name, mountView }) => {
      state.installKeys = ["replacement-install"];
      state.returnedInstallKey = "replacement-install";
      const proposal: TriggerProposalStamp = {
        ...PROPOSAL,
        installSnapshot: {
          state: "connected",
          installKeys: ["original-install"],
        },
      };
      mountView(proposal);
      await screen.findByText("Connection changed");
      fireEvent.click(await pressable("Connect"));
      await screen.findByTestId("connector-settings-visit");
      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );

      await screen.findByText("Ask the bot to propose this trigger again.");
      expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
      expect(screen.queryByText("Needs you") !== null).toBe(name === "Focused");
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(state.allowWrites).toHaveLength(0);
    },
  );

  it("ignores a late Settings return after Back and keeps a newer visit open", async () => {
    let releaseInvalidation = (): void => undefined;
    state.invalidationGate = new Promise<void>((resolve) => {
      releaseInvalidation = resolve;
    });
    mount(PROPOSAL, { canEdit: true });
    fireEvent.click(await pressable("Connect"));
    await screen.findByTestId("connector-settings-visit");
    const descriptorReadsBeforeVisit = state.descriptorReads;
    state.installKeys = ["sentry-install-1"];
    fireEvent.click(screen.getByRole("button", { name: "Finish connection" }));
    await waitFor(() => expect(state.invalidationCalls).toBe(1));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await pressable("Connect");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByTestId("connector-settings-visit");

    releaseInvalidation();
    await waitFor(() => expect(state.invalidationSettled).toBe(1));
    expect(screen.getByTestId("connector-settings-visit")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(state.descriptorReads).toBe(descriptorReadsBeforeVisit);
  });

  it("reports read failures as unavailable without offering Allow", async () => {
    state.listFailure = true;
    mount(PROPOSAL, { canEdit: true });
    await screen.findByText("Unavailable");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("keeps Connect's place while the computer's own could not be read", async () => {
    state.placementFailed = true;
    mount(PROPOSAL, { canEdit: true });
    await screen.findByRole("button", { name: "Retry" });

    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    const kept = screen.getByText<HTMLButtonElement>("Connect", {
      selector: "button",
    });
    expect(kept.disabled).toBe(true);
  });

  it.each(["whole read", "Sentry"])(
    "turns a fresh descriptor failure for %s into Unavailable",
    async (failure) => {
      state.installKeys = ["sentry-install-1"];
      const proposal: TriggerProposalStamp = {
        ...PROPOSAL,
        installSnapshot: {
          state: "connected",
          installKeys: ["sentry-install-1"],
        },
      };
      mount(proposal, { canEdit: true });
      const allow = await pressable("Allow");
      if (failure === "whole read") state.descriptorFailure = true;
      else state.failedServices = ["sentry"];
      fireEvent.click(allow);
      await screen.findByText("Unavailable");
      expect(state.allowWrites).toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    },
  );

  it.each(RECOVERY_VIEWS)(
    "asks for another proposal when Allow refuses the scope in $name",
    async ({ name, mountView }) => {
      state.installKeys = ["sentry-install-1"];
      state.allowFailure = { kind: "not_found" };
      const proposal: TriggerProposalStamp = {
        ...PROPOSAL,
        installSnapshot: {
          state: "connected",
          installKeys: ["sentry-install-1"],
        },
      };
      mountView(proposal);
      fireEvent.click(await pressable("Allow"));
      await screen.findByText(
        "No longer available. Ask the bot to propose this trigger again.",
      );
      expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
      expect(screen.queryByText("Needs you") !== null).toBe(name === "Focused");
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(state.allowWrites).toHaveLength(1);
      expect(state.binding).toBeNull();
    },
  );

  it("requires an explicit choice from the proposal's original accounts", async () => {
    const user = userEvent.setup();
    state.failedServices = ["jira"];
    state.installKeys = [
      "sentry-install-1",
      "sentry-install-2",
      "replacement-install",
    ];
    const proposal: TriggerProposalStamp = {
      ...PROPOSAL,
      installSnapshot: {
        state: "connected",
        installKeys: ["sentry-install-1", "sentry-install-2"],
      },
    };
    mount(proposal, { canEdit: true });
    const allow = await screen.findByRole("button", { name: "Allow" });
    const account = screen.getByRole("combobox", { name: "Account" });
    await waitFor(() => expect(account).toHaveProperty("disabled", false));
    expect(allow).toHaveProperty("disabled", true);
    expect(state.allowWrites).toHaveLength(0);

    await user.click(account);
    expect(
      screen.queryByRole("option", { name: "Account replacement-install" }),
    ).toBeNull();
    await user.click(
      await screen.findByRole("option", { name: "Account sentry-install-2" }),
    );
    await waitFor(() => expect(allow).toHaveProperty("disabled", false));
    expect(state.allowWrites).toHaveLength(0);
    await user.click(allow);
    await screen.findByText("Trigger added");
    expect(state.allowWrites[0]).toMatchObject({
      installKey: "sentry-install-2",
    });
  });

  it.each(["github", "sentry"] as const)(
    "keeps the zero-install message specific to GitHub (%s)",
    async (provider) => {
      state.descriptorProvider = provider;
      const proposal: TriggerProposalStamp = {
        ...(provider === "github" ? GITHUB_PROPOSAL : PROPOSAL),
        installSnapshot: {
          state: "connected",
          installKeys: [
            provider === "github"
              ? `github:${"1".repeat(64)}`
              : "sentry-install-1",
          ],
        },
      };
      mount(proposal, { canEdit: true });
      await pressable("Connect");
      expect(screen.queryByText("Connection changed") !== null).toBe(
        provider === "github",
      );
      expect(state.allowWrites).toHaveLength(0);
    },
  );
  describe("GitHub", () => {
    const FIRST = githubAccount(1, {});
    const SECOND = githubAccount(2, {});

    function chosen(account: GithubConnectorAccount): GithubChoice {
      if (account.installKey === null) throw new Error("A choice has a key.");
      return {
        kind: "connected",
        linkId: account.linkId,
        ownershipGeneration: account.ownershipGeneration,
        revision: account.revision,
        installKey: account.installKey,
      };
    }

    function offer(accounts: readonly GithubConnectorAccount[]): void {
      state.descriptorProvider = "github";
      state.githubAccounts = [...accounts];
      state.installKeys = accounts.flatMap((account) =>
        account.installKey === null ? [] : [account.installKey],
      );
    }

    async function openVisit(): Promise<void> {
      mount(GITHUB_PROPOSAL, { canEdit: true });
      fireEvent.click(await pressable("Connect"));
      await screen.findByTestId("connector-settings-visit");
    }

    it("keeps the confirmed GitHub account when only the read before Allow fails", async () => {
      offer([FIRST]);
      await openVisit();
      state.returnedInstallKey = FIRST.installKey;
      state.returnedGithub = chosen(FIRST);
      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );
      const allow = await pressable("Allow");
      state.failNextGithub = true;
      fireEvent.click(allow);
      await screen.findByText("Couldn’t add trigger");
      expect(state.allowWrites).toEqual([]);
      expect(screen.queryByText("Connection changed")).toBeNull();
      fireEvent.click(await pressable("Allow"));
      await screen.findByText("Trigger added");
      expect(state.allowWrites).toMatchObject([
        { installKey: FIRST.installKey },
      ]);
    });

    it("requires explicit account selection for disconnected GitHub even with one offer", async () => {
      offer([FIRST]);
      await openVisit();
      state.returnedInstallKey = FIRST.installKey;
      state.returnedGithub = chosen(FIRST);

      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );
      const allow = await pressable("Allow");

      expect(screen.queryByRole("combobox", { name: "Account" })).toBeNull();
      expect(allow).toHaveProperty("disabled", false);
      expect(state.allowWrites).toHaveLength(0);
      fireEvent.click(allow);
      await screen.findByText("Trigger added");
      expect(state.allowWrites).toHaveLength(1);
      expect(state.allowWrites[0]).toMatchObject({
        catalogueId: "github",
        installKey: FIRST.installKey,
      });
    });

    it("does not auto-allow a disconnected GitHub proposal from a returned key alone", async () => {
      offer([FIRST]);
      await openVisit();
      state.returnedInstallKey = FIRST.installKey;
      state.returnedGithub = null;

      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );

      await waitFor(() =>
        expect(screen.queryByTestId("connector-settings-visit")).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
      expect(state.allowWrites).toHaveLength(0);
    });

    it("allows exactly the account the visit returned, only on a separate Allow", async () => {
      offer([FIRST, SECOND]);
      await openVisit();
      state.returnedInstallKey = SECOND.installKey;
      state.returnedGithub = chosen(SECOND);

      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );
      const allow = await pressable("Allow");

      expect(screen.queryByRole("combobox", { name: "Account" })).toBeNull();
      expect(allow).toHaveProperty("disabled", false);
      expect(state.allowWrites).toHaveLength(0);
      expect(state.cloudReads).toBe(0);
      state.githubAccounts = [
        FIRST,
        { ...SECOND, revision: SECOND.revision + 1 },
      ];
      fireEvent.click(allow);
      await screen.findByText("Trigger added");
      expect(state.cloudReads).toBeGreaterThan(0);
      expect(state.allowWrites).toHaveLength(1);
      expect(state.allowWrites[0]).toMatchObject({
        catalogueId: "github",
        installKey: SECOND.installKey,
      });
    });

    it("writes nothing when the account changed between the visit and Allow", async () => {
      offer([FIRST, SECOND]);
      await openVisit();
      state.returnedInstallKey = SECOND.installKey;
      state.returnedGithub = chosen(SECOND);
      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );
      const allow = await pressable("Allow");

      state.githubAccounts = [
        FIRST,
        { ...SECOND, ownershipGeneration: FIRST.ownershipGeneration },
      ];
      fireEvent.click(allow);

      await waitFor(() => expect(state.cloudReads).toBeGreaterThan(0));
      expect(await screen.findByText("Connection changed")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(state.allowWrites).toHaveLength(0);
    });

    it("retains the chosen account after a transient connection read failure", async () => {
      offer([FIRST, SECOND]);
      await openVisit();
      state.returnedInstallKey = SECOND.installKey;
      state.returnedGithub = chosen(SECOND);
      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );
      const allow = await pressable("Allow");
      state.failCloudRead = true;
      fireEvent.click(allow);
      await screen.findByText("Couldn’t add trigger");
      expect(state.allowWrites).toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      state.failCloudRead = false;
      fireEvent.click(screen.getByRole("button", { name: "Allow" }));
      await screen.findByText("Trigger added");
      expect(state.allowWrites).toHaveLength(1);
      expect(state.allowWrites[0]).toMatchObject({
        installKey: SECOND.installKey,
      });
    });

    it("keeps Connect and writes nothing when the visit returns no verified account", async () => {
      offer([FIRST]);
      await openVisit();
      state.returnedInstallKey = null;
      state.returnedGithub = null;
      const readsBefore = state.descriptorReads;

      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );

      await waitFor(() =>
        expect(screen.queryByTestId("connector-settings-visit")).toBeNull(),
      );
      expect(state.descriptorReads).toBe(readsBefore);
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
      expect(state.allowWrites).toHaveLength(0);
    });

    it("ignores a returned choice that names a different account than the visit's key", async () => {
      offer([FIRST, SECOND]);
      await openVisit();
      state.returnedInstallKey = FIRST.installKey;
      state.returnedGithub = chosen(SECOND);

      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );

      await waitFor(() =>
        expect(screen.queryByTestId("connector-settings-visit")).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(state.allowWrites).toHaveLength(0);
    });

    it("asks for a new connection when the chosen account is no longer offered", async () => {
      offer([FIRST]);
      await openVisit();
      state.returnedInstallKey = SECOND.installKey;
      state.returnedGithub = chosen(SECOND);

      fireEvent.click(
        screen.getByRole("button", { name: "Finish connection" }),
      );

      expect(await screen.findByText("Connection changed")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(state.allowWrites).toHaveLength(0);
    });
  });

  it("dismisses only after Not now and sends the block-bound RPC", async () => {
    state.installKeys = ["sentry-install-1"];
    const proposal: TriggerProposalStamp = {
      ...PROPOSAL,
      installSnapshot: {
        state: "connected",
        installKeys: ["sentry-install-1"],
      },
    };
    const mounted = mount(proposal, { canEdit: true });
    const dismiss = await screen.findByRole("button", { name: "Not now" });
    expect(state.dismissRequests).toHaveLength(0);
    fireEvent.click(dismiss);
    await waitFor(() => expect(state.dismissRequests).toHaveLength(1));
    mounted.updateProposal({ ...proposal, dismissed: true });
    expect(await screen.findByText("Dismissed")).toBeTruthy();
    expect(state.dismissRequests).toEqual([
      {
        epicId: BOT.taskId,
        chatId: BOT.botChatId,
        blockId: BLOCK_ID,
        action: "dismiss",
      },
    ]);
  });

  it("shows Already added for a manual duplicate with no proposal origin", async () => {
    state.installKeys = ["sentry-install-1"];
    state.alreadyAdded = true;
    const proposal: TriggerProposalStamp = {
      ...PROPOSAL,
      installSnapshot: {
        state: "connected",
        installKeys: ["sentry-install-1"],
      },
    };
    mount(proposal, { canEdit: true });
    fireEvent.click(await pressable("Allow"));
    await screen.findByText("Already added");
    expect(state.binding?.origin).toBe("manual");
    expect(state.binding?.originRef).toBeNull();
  });

  it("turns a paused trigger back on with one Allow and says it resumed", async () => {
    state.installKeys = ["sentry-install-1"];
    state.alreadyAdded = true;
    state.binding = bindingFor("sentry-install-1", true, "manual", null);
    mount(
      {
        ...PROPOSAL,
        heldBecause: "paused",
        installSnapshot: {
          state: "connected",
          installKeys: ["sentry-install-1"],
        },
      },
      { canEdit: true },
    );

    fireEvent.click(await pressable("Allow"));

    await screen.findByText("Trigger resumed");
    expect(screen.queryByText("Already added")).toBeNull();
    expect(state.binding).toMatchObject({ paused: false, origin: "manual" });
    expect(state.allowWrites).toHaveLength(1);
    expect(state.requests).not.toContainEqual(
      expect.objectContaining({ op: "bindings.state" }),
    );
  });

  it("reopens a lost manual Allow as Already added", async () => {
    state.installKeys = ["sentry-install-1"];
    state.alreadyAdded = true;
    state.allowAnswerLost = true;
    const proposal: TriggerProposalStamp = {
      ...PROPOSAL,
      installSnapshot: {
        state: "connected",
        installKeys: ["sentry-install-1"],
      },
    };
    mount(proposal, { canEdit: true });
    fireEvent.click(await pressable("Allow"));
    await screen.findByText("Already added");
    expect(state.binding?.origin).toBe("manual");
    expect(state.binding?.originRef).toBeNull();
    expect(state.allowWrites).toHaveLength(1);

    cleanup();
    mount(proposal, { canEdit: true });
    await screen.findByText("Already added");
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(state.allowWrites).toHaveLength(1);
  });

  it("uses durable binding originRef without treating another proposal as its own, and keeps Paused first", async () => {
    state.installKeys = ["sentry-install-1"];
    const proposal: TriggerProposalStamp = {
      ...PROPOSAL,
      installSnapshot: {
        state: "connected",
        installKeys: ["sentry-install-1"],
      },
    };
    state.binding = bindingFor(
      "sentry-install-1",
      false,
      "chat",
      "older-proposal-block",
    );
    state.decision = {
      state: "bound",
      bindingId: state.binding.id,
      createdAt: state.binding.createdAt,
    };
    mountForBlock(proposal, { canEdit: true }, "new-proposal-block", BOT);
    await screen.findByText("Already added");

    cleanup();
    state.binding = bindingFor(
      "sentry-install-1",
      true,
      "chat",
      "older-proposal-block",
    );
    mountForBlock(proposal, { canEdit: true }, "another-proposal-block", BOT);
    await screen.findByText("Paused");
    expect(screen.getByRole("button", { name: "Manage" })).toBeTruthy();
  });

  it("keeps a missing decision, removed proposal or mismatched bound receipt actionless", async () => {
    const cases: ReadonlyArray<{
      readonly decision: ConnectorProposalDecision | undefined;
      readonly proposal: TriggerProposalStamp;
      readonly status: string;
    }> = [
      { decision: undefined, proposal: PROPOSAL, status: "Unavailable" },
      { decision: { state: "removed" }, proposal: PROPOSAL, status: "Removed" },
      {
        decision: { state: "removed", replaced: true },
        proposal: PROPOSAL,
        status: "Replaced",
      },
      {
        decision: { state: "disconnected" },
        proposal: PROPOSAL,
        status: "Sentry is disconnected. Reconnect it in Connectors.",
      },
      {
        decision: { state: "disconnected" },
        proposal: GITHUB_PROPOSAL,
        status: "GitHub is disconnected. Reconnect it in Connectors.",
      },
      {
        decision: {
          state: "bound",
          bindingId: "another-binding",
          createdAt: "2026-12-17T10:00:00.000Z",
        },
        proposal: PROPOSAL,
        status: "Unavailable",
      },
    ];
    for (const entry of cases) {
      cleanup();
      state.decision = entry.decision;
      state.binding = null;
      state.descriptorProvider =
        entry.proposal.catalogueId === "github" ? "github" : "sentry";
      mount(entry.proposal, { canEdit: true });
      await screen.findByText(entry.status);
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Manage" })).toBeNull();
    }
  });

  it("collapses a disconnected Focused proposal to its service sentence without actions", async () => {
    state.decision = { state: "disconnected" };
    state.binding = null;
    mountFocusedAssistant({
      proposal: PROPOSAL,
      canEdit: true,
      viewer: false,
      bot: BOT,
    });

    const toggle = await screen.findByRole("button", { name: /Disconnected/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen.getByText("Sentry is disconnected. Reconnect it in Connectors."),
    ).toBeTruthy();
    expect(screen.getAllByRole("button")).toEqual([toggle]);
  });

  it("renders a proposal without edit access or settings reads", async () => {
    mount(PROPOSAL, { canEdit: false });
    await screen.findByText("Issue created");
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(state.requests).toHaveLength(0);
  });
});

describe("Always allow on a trigger the bot may not set up by itself", () => {
  const HELD: TriggerProposalStamp = {
    ...PROPOSAL,
    heldBecause: "allow",
    installSnapshot: {
      state: "connected",
      installKeys: ["sentry-install-1"],
    },
  };

  beforeEach(() => {
    state.installKeys = ["sentry-install-1"];
  });

  function ops(): string[] {
    return state.requests.map(({ op }) => op);
  }

  function writes(): string[] {
    return ops().filter((op) => !op.endsWith(".list"));
  }

  function button(name: string): HTMLButtonElement {
    return screen.getByRole<HTMLButtonElement>("button", { name });
  }

  function standingQueryStatus(queryClient: QueryClient) {
    return queryClient.getQueryState(
      botConnectorQueryKeys.standing(state.viewer ?? never(), BOT),
    )?.status;
  }

  function never(): never {
    throw new Error("expected a viewer");
  }

  it("adds the trigger first, and only then allows the later ones", async () => {
    let release = (): void => undefined;
    state.allowHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    mount(HELD, { canEdit: true });

    fireEvent.click(await pressable(SENTRY_STANDING_LABEL));
    await waitFor(() => expect(state.allowWrites).toHaveLength(1));
    expect(screen.queryByText(/Allow also lets Tracy/)).toBeNull();
    expect(writes()).toEqual(["bindings.allow"]);
    release();

    await screen.findByText("Trigger added");
    await waitFor(() =>
      expect(writes()).toEqual(["bindings.allow", "standing.allow"]),
    );
    expect(state.requests).toContainEqual({
      op: "standing.allow",
      write: { ...BOT, provider: "sentry", action: CONNECTOR_SET_UP_ACTION },
    });
  });

  describe("Traycer", () => {
    const TRAYCER: TriggerProposalStamp = {
      ...HELD,
      catalogueId: "traycer",
      scopeKey: "all",
      scopeLabel: "all",
      eventKind: "notification",
      filters: { startedByMe: true },
      installSnapshot: { state: "connected", installKeys: ["traycer"] },
    };

    beforeEach(() => {
      state.descriptorProvider = "traycer";
      state.installKeys = ["traycer"];
    });

    it.each([
      { heldBecause: "allow" as const, instruction: "Sort it.\nThen tell me." },
      { heldBecause: "turned_down" as const, instruction: undefined },
    ])(
      "takes one Allow for the trigger and the later ones, held for $heldBecause",
      async ({ heldBecause, instruction }) => {
        mount({ ...TRAYCER, heldBecause, instruction }, { canEdit: true });
        const allow = await pressable("Allow");
        screen.getByText(
          "Allow also lets Tracy add and change these triggers without asking again.",
        );
        expect(
          screen.queryByRole("button", { name: /^Allow (this bot|Tracy)/ }),
        ).toBeNull();

        fireEvent.click(allow);

        await waitFor(() =>
          expect(writes()).toEqual(["bindings.allow", "standing.allow"]),
        );
        expect(state.allowWrites).toMatchObject([{ instruction }]);
        expect(state.requests).toContainEqual({
          op: "standing.allow",
          write: {
            ...BOT,
            provider: "traycer",
            action: CONNECTOR_SET_UP_ACTION,
          },
        });
      },
    );

    it("keeps the trigger where only the lasting yes fails", async () => {
      const failed = vi.spyOn(toast, "error");
      state.standingWriteFailure = true;
      mount(TRAYCER, { canEdit: true });

      fireEvent.click(await pressable("Allow"));

      await waitFor(() =>
        expect(failed).toHaveBeenCalledExactlyOnceWith(
          "Couldn’t save “Allow Tracy to add and change these triggers without asking”",
        ),
      );
      screen.getByText("Trigger added");
      failed.mockRestore();
    });

    it("gives no lasting yes where the trigger is refused", async () => {
      state.allowFailure = { kind: "not_found" };
      mount(TRAYCER, { canEdit: true });

      fireEvent.click(await pressable("Allow"));
      await screen.findByText(
        "No longer available. Ask the bot to propose this trigger again.",
      );
      await waitFor(() => expect(button("Not now").disabled).toBe(false));

      expect(writes()).toEqual(["bindings.allow"]);
    });
  });

  describe("GitLab", () => {
    const GITLAB: TriggerProposalStamp = {
      ...HELD,
      catalogueId: "gitlab",
      scopeKey: "all",
      scopeLabel: "all",
      eventKind: GITLAB_EVENT.kind,
      filters: {},
      installSnapshot: { state: "connected", installKeys: ["gitlab-install"] },
    };

    beforeEach(() => {
      state.descriptorProvider = "gitlab";
      state.installKeys = ["gitlab-install"];
    });

    it("lets the bot set up GitLab's later triggers by itself", async () => {
      mount(GITLAB, { canEdit: true });
      fireEvent.click(await pressable(GITLAB_STANDING_LABEL));
      await screen.findByText("Trigger added");

      await waitFor(() =>
        expect(state.requests).toContainEqual({
          op: "standing.allow",
          write: {
            ...BOT,
            provider: "gitlab",
            action: CONNECTOR_SET_UP_ACTION,
          },
        }),
      );
      expect(state.allowWrites).toEqual([
        expect.objectContaining({ catalogueId: "gitlab", scopeKey: "all" }),
      ]);
    });

    it("asks to connect GitLab first where it isn't connected", async () => {
      state.installKeys = [];
      mount(
        { ...GITLAB, installSnapshot: { state: "disconnected" } },
        { canEdit: true },
      );

      fireEvent.click(await pressable("Connect"));

      expect(
        (await screen.findByTestId("connector-settings-visit")).dataset
          .catalogue,
      ).toBe("gitlab");
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    });
  });

  it.each([
    { name: "nothing holds it", heldBecause: undefined },
    { name: "a person paused it", heldBecause: "paused" as const },
  ])(
    "is not offered, and nothing is read, where $name",
    async ({ heldBecause }) => {
      mount({ ...HELD, heldBecause }, { canEdit: true });

      await pressable("Allow");

      expect(
        screen.queryByRole("button", { name: SENTRY_STANDING_LABEL }),
      ).toBeNull();
      expect(ops()).not.toContain("standing.list");
    },
  );

  it.each([
    {
      name: "the server keeps no such list",
      failure: { kind: "not_found" } as const,
      status: "success",
    },
    {
      name: "the list can't be read",
      failure: { kind: "unavailable" } as const,
      status: "error",
    },
  ])("is not offered where $name", async ({ failure, status }) => {
    state.standingReadFailure = failure;
    const view = mount(HELD, { canEdit: true });

    await pressable("Allow");
    await waitFor(() =>
      expect(standingQueryStatus(view.queryClient)).toBe(status),
    );

    expect(
      screen.queryByRole("button", { name: SENTRY_STANDING_LABEL }),
    ).toBeNull();
  });

  it("is drawn disabled, beside Not now, until the connector right is read", async () => {
    let release = (): void => undefined;
    state.mentionsHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    mount(HELD, { canEdit: true });

    await pressable("Not now");
    await waitFor(() => expect(ops()).toContain("mentions.list"));
    expect(button(SENTRY_STANDING_LABEL).disabled).toBe(true);
    expect(button("Allow").disabled).toBe(true);

    release();
    await pressable("Allow");
    await pressable(SENTRY_STANDING_LABEL);
  });

  it("waits in its place, disabled, while the list is still being read", async () => {
    let release = (): void => undefined;
    state.standingReadHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    mount(HELD, { canEdit: true });

    await pressable("Allow");
    expect(button(SENTRY_STANDING_LABEL).disabled).toBe(true);

    release();
    await pressable(SENTRY_STANDING_LABEL);
  });

  it("is not offered where the bot already may in this service", async () => {
    state.standing = [standingRow("sentry")];
    const view = mount(HELD, { canEdit: true });

    await pressable("Allow");
    await waitFor(() =>
      expect(standingQueryStatus(view.queryClient)).toBe("success"),
    );

    expect(
      screen.queryByRole("button", { name: SENTRY_STANDING_LABEL }),
    ).toBeNull();
  });

  it("is offered where the bot may only in another service", async () => {
    state.standing = [standingRow("github")];
    mount(HELD, { canEdit: true });

    await pressable(SENTRY_STANDING_LABEL);
  });

  it("allows nothing for good where the trigger can't be added", async () => {
    state.allowFailure = { kind: "not_found" };
    mount(HELD, { canEdit: true });

    fireEvent.click(await pressable(SENTRY_STANDING_LABEL));
    await screen.findByText(
      "No longer available. Ask the bot to propose this trigger again.",
    );
    await waitFor(() => expect(button("Not now").disabled).toBe(false));

    expect(writes()).toEqual(["bindings.allow"]);
  });

  it("allows nothing for good where the press added nothing", async () => {
    mount(HELD, { canEdit: true });
    const always = await pressable(SENTRY_STANDING_LABEL);
    state.installKeys = [];

    fireEvent.click(always);
    await pressable("Connect");
    await waitFor(() => expect(button("Connect").disabled).toBe(false));

    expect(writes()).toEqual([]);
  });

  it("keeps the trigger, and says so, where only the lasting answer fails", async () => {
    const failed = vi.spyOn(toast, "error");
    state.standingWriteFailure = true;
    mount(HELD, { canEdit: true });

    fireEvent.click(await pressable(SENTRY_STANDING_LABEL));

    await waitFor(() =>
      expect(failed).toHaveBeenCalledExactlyOnceWith(
        `Couldn’t save “${SENTRY_STANDING_LABEL}”`,
      ),
    );
    screen.getByText("Trigger added");
    failed.mockRestore();
  });

  it("allows only this trigger from a plain Allow", async () => {
    mount(HELD, { canEdit: true });
    await pressable(SENTRY_STANDING_LABEL);

    fireEvent.click(button("Allow"));
    await screen.findByText("Trigger added");
    await waitFor(() => expect(button("Manage").disabled).toBe(false));

    expect(writes()).toEqual(["bindings.allow"]);
  });

  describe("a trigger added without this press hearing of it", () => {
    let toasted: MockInstance<typeof toast.error>;
    beforeEach(() => {
      toasted = vi.spyOn(toast, "error");
    });
    afterEach(() => {
      toasted.mockRestore();
    });

    const COULD_NOT_SAVE = [`Couldn’t save “${SENTRY_STANDING_LABEL}”`];

    /** Somebody else's Allow, landing after the card was drawn. */
    function addElsewhere(): void {
      const binding = bindingFor("sentry-install-1", false, "manual", null);
      state.binding = binding;
      state.decision = {
        state: "bound",
        bindingId: binding.id,
        createdAt: binding.createdAt,
      };
    }

    it.each([
      {
        how: "its answer is lost",
        card: "Trigger added",
        land: () => {
          state.allowAnswerLost = true;
        },
        standingFails: false,
        sent: ["bindings.allow", "standing.allow"],
        toasts: [],
      },
      {
        how: "its answer is lost",
        card: "Trigger added",
        land: () => {
          state.allowAnswerLost = true;
        },
        standingFails: true,
        sent: ["bindings.allow", "standing.allow"],
        toasts: [COULD_NOT_SAVE],
      },
      {
        how: "somebody else was first",
        card: "Already added",
        land: addElsewhere,
        standingFails: false,
        sent: ["standing.allow"],
        toasts: [],
      },
      {
        how: "somebody else was first",
        card: "Already added",
        land: addElsewhere,
        standingFails: true,
        sent: ["standing.allow"],
        toasts: [COULD_NOT_SAVE],
      },
    ])(
      "still allows the later ones where $how (saving that fails: $standingFails)",
      async ({ card, land, standingFails, sent, toasts }) => {
        state.standingWriteFailure = standingFails;
        mount(HELD, { canEdit: true });
        const always = await pressable(SENTRY_STANDING_LABEL);
        land();

        fireEvent.click(always);
        await screen.findByText(card);
        // The card takes presses again once the whole press is over.
        await waitFor(() => expect(button("Manage").disabled).toBe(false));
        await waitFor(() => expect(writes()).toEqual(sent));
        await waitFor(() => expect(toasted.mock.calls).toEqual(toasts));
      },
    );

    it("says it couldn't save Always allow where it can't tell whether the trigger is there", async () => {
      let release = (): void => undefined;
      state.allowHold = new Promise<void>((resolve) => {
        release = resolve;
      });
      state.allowAnswerLost = true;
      mount(HELD, { canEdit: true });

      fireEvent.click(await pressable(SENTRY_STANDING_LABEL));
      await waitFor(() => expect(state.allowWrites).toHaveLength(1));
      state.listFailure = true;
      release();

      await waitFor(() => expect(toasted.mock.calls).toEqual([COULD_NOT_SAVE]));
      expect(writes()).toEqual(["bindings.allow"]);
    });

    it("allows only this trigger from a plain Allow whose answer is lost", async () => {
      state.allowAnswerLost = true;
      mount(HELD, { canEdit: true });
      await pressable(SENTRY_STANDING_LABEL);

      fireEvent.click(button("Allow"));
      await screen.findByText("Trigger added");
      await waitFor(() => expect(button("Manage").disabled).toBe(false));

      expect(writes()).toEqual(["bindings.allow"]);
      expect(toasted).not.toHaveBeenCalled();
    });
  });

  it.each([
    {
      kind: "a trigger to resume",
      heldBecause: "paused" as const,
      pausedBinding: true,
      words: "Couldn’t resume trigger",
    },
    {
      kind: "a new trigger",
      heldBecause: undefined,
      pausedBinding: false,
      words: "Couldn’t add trigger",
    },
  ])(
    "says what failed where the write of $kind fails",
    async ({ heldBecause, pausedBinding, words }) => {
      if (pausedBinding) {
        state.binding = bindingFor("sentry-install-1", true, "manual", null);
      }
      state.allowFailure = { kind: "unavailable" };
      mount({ ...HELD, heldBecause }, { canEdit: true });

      fireEvent.click(await pressable("Allow"));

      await screen.findByText(words);
      expect(state.allowWrites).toHaveLength(1);
    },
  );

  it.each([
    {
      name: "an agent",
      to: { chatId: "agent-9", name: "Sentry triage" },
      sent: { chatId: "agent-9" },
    },
    { name: "the bot", to: "bot" as const, sent: { chatId: BOT.botChatId } },
    { name: "nobody named", to: undefined, sent: undefined },
  ])("sends the proposed receiver for $name", async ({ to, sent }) => {
    mount({ ...HELD, heldBecause: undefined, to }, { canEdit: true });

    fireEvent.click(await pressable("Allow"));
    await screen.findByText("Trigger added");

    expect(state.allowWrites).toEqual([expect.objectContaining({ to: sent })]);
  });
});
