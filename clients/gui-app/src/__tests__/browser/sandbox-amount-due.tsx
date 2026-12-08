import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  type SandboxAmountDue,
  type SandboxCatalogueReadinessRequest,
  type SandboxCost,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxAutomationFetchResult,
  SandboxCatalogueFetchResult,
  SandboxControlFailure,
  SandboxCostsFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import { createFakeEnvironmentCloudTransport } from "../../../__tests__/create-fake-runner-host";
import { ChatBotMessage } from "@/components/chat/chat-bot-message";
import {
  ChatBotPresentationContext,
  type ChatBotFailedRequest,
  type ChatBotPresentation,
} from "@/components/chat/chat-bot-presentation-context";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { ErrorSegment } from "@/components/chat/segments/error-segment";
import { ConsequencesBlock } from "@/components/composer/consequences-block";
import {
  SandboxSetupLine,
  type SandboxSetupLineActions,
  type SandboxSetupLineFacts,
} from "@/components/composer/sandbox-setup-line";
import { SandboxCostsPanel } from "@/components/hosts/sandbox-card";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import type { SandboxRowOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
  useHostBinding,
} from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { queryClient } from "@/lib/query-client";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * WHAT A PAYER OWES FOR SANDBOX USAGE, WHERE THE APP SAYS IT.
 *
 * The real surfaces, each in its own section:
 * - the refusal line the card, the Sandboxes row and Settings share, for the
 *   person's own sandbox and for a team sandbox seen by a member;
 * - New Task's line after a refused create, and its credit check before Send;
 * - the Costs tab of the person's sandbox and of the team's;
 * - the toast of a wake the server refused (`Wake api` runs the real wake),
 *   and the toast of a host's refusal for the team's usage, named from the
 *   app's own cache as the app names it;
 * - unchanged, the transcript's rows and the bot's failed request for a host
 *   that refused with the amount in its message.
 *
 * The person owes $12.34 and has no credits left; the team `acme`, where the
 * person is a member, owes $6.14. The page is as wide as the viewport, so a
 * spec reads the narrow tile by its viewport. `?theme=dark` draws it dark,
 * and `?team=<slug>` names the team otherwise.
 */
const params = new URLSearchParams(window.location.search);
useSettingsStore
  .getState()
  .setTheme(params.get("theme") === "dark" ? "dark" : "light");

const FIXTURE_TOKEN = "sandbox-amount-due-fixture-token";
const AUTHN_BASE_URL = "http://127.0.0.1:9";
const TEAM_ID = "team-1";
const TEAM_NAME = params.get("team") ?? "acme";
const TEAM = teamSubscription(500);
const USER = userWith(
  userSubscription({
    totalPlanCredits: 0,
    consumedFromPlan: 0,
    bonusCredits: 0,
    consumedFromBonus: 0,
    bundleRemaining: 0,
  }),
  [{ ...TEAM, team: { ...TEAM.team, slug: TEAM_NAME } }],
);
const PERSONAL_ENVIRONMENT_ID = "env-personal";
const TEAM_ENVIRONMENT_ID = "env-acme";

function environment(
  input: Pick<
    EnvironmentDescriptorV11,
    | "environmentId"
    | "ownerKind"
    | "ownerId"
    | "label"
    | "effectiveRole"
    | "kind"
  >,
): EnvironmentDescriptorV11 {
  return {
    ...input,
    roomId: `${input.environmentId}-room`,
    hostCount: 1,
    providerHandle: null,
  };
}

const ENVIRONMENTS: readonly EnvironmentDescriptorV11[] = [
  environment({
    environmentId: PERSONAL_ENVIRONMENT_ID,
    ownerKind: "user",
    ownerId: USER.user.id,
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
  }),
  // A member, not an Admin: the team's amount, without Add credits.
  environment({
    environmentId: TEAM_ENVIRONMENT_ID,
    ownerKind: "organization",
    ownerId: TEAM_ID,
    label: TEAM_NAME,
    effectiveRole: "editor",
    kind: "team",
  }),
];

const PERSONAL_SANDBOX = sandboxSummaryFixture({
  id: "sbx-api",
  hostId: "host-api",
  displayName: "api",
  state: "suspended",
  environmentId: PERSONAL_ENVIRONMENT_ID,
  priceMcPerHour: { awakeMc: 140, suspendedMc: 4, stoppedMc: 2 },
});
const TEAM_SANDBOX = sandboxSummaryFixture({
  id: "sbx-acme",
  hostId: "host-acme",
  displayName: "acme-api",
  state: "suspended",
  environmentId: TEAM_ENVIRONMENT_ID,
  priceMcPerHour: { awakeMc: 140, suspendedMc: 4, stoppedMc: 2 },
});

const PERSONAL_DUE: SandboxAmountDue = {
  payerScope: { kind: "personal" },
  payerDueMillicredits: 12_340,
};
const TEAM_DUE: SandboxAmountDue = {
  payerScope: { kind: "team", environmentId: TEAM_ENVIRONMENT_ID },
  payerDueMillicredits: 6_140,
};

function cost(sandboxId: string, dueMillicredits: number): SandboxCost {
  return {
    sandboxId,
    currentRateMillicreditsPerHour: 4,
    state: "suspended",
    frozen: false,
    charged: {
      computeMillicredits: 1_840,
      storageMillicredits: 260,
      sinceCreatedAt: 1_791_000_000_000,
    },
    pendingMillicredits: 30,
    segments: [],
    todayMillicredits: 1_240,
    todayAwakeMs: 1_800_000,
    history: [],
    dueMillicredits,
  };
}

const PERSONAL_HOST_ENTRY: RemoteHostDirectoryEntry = {
  hostId: PERSONAL_SANDBOX.hostId,
  label: PERSONAL_SANDBOX.displayName,
  kind: "remote",
  websocketUrl: "wss://relay.test/attach",
  version: "2.0.0",
  transportDialability: "dialable",
  publicKey: "pubkey-host-api",
  relayFuseGrace: false,
  sandbox: {
    state: null,
    frozen: false,
    profile: null,
    ownerTeamName: null,
    ownerTeamId: null,
  },
  owner: { kind: "user", id: USER.user.id },
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "unknown",
    clientCloud: "ok",
    updateState: "current",
    appVersion: "2.0.0",
    lastSeenAt: null,
  },
};

useSettingsStore.setState({ uiFontSize: 16 });

class AmountDueRunnerHost extends MockRunnerHost {
  override readonly environmentTransport = createFakeEnvironmentCloudTransport({
    environments: () => ENVIRONMENTS,
  });

  override validateAuthTokenIdentity(
    token: string,
  ): Promise<AuthIdentityValidationResult> {
    return Promise.resolve(
      token === FIXTURE_TOKEN
        ? { kind: "valid", user: USER }
        : { kind: "rejected" },
    );
  }

  override listEnvironments(
    bearerToken: string,
  ): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? { kind: "ok", list: { environments: [...ENVIRONMENTS] } }
        : { kind: "unauthorized" },
    );
  }

  override getTeamEnvironment(
    bearerToken: string,
    teamId: string,
  ): Promise<TeamEnvironmentFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN && teamId === TEAM_ID
        ? { kind: "ok", environmentId: TEAM_ENVIRONMENT_ID }
        : { kind: "not-a-member" },
    );
  }

  override listSandboxes(bearerToken: string): Promise<SandboxListFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? {
            kind: "ok",
            response: { sandboxes: [PERSONAL_SANDBOX, TEAM_SANDBOX] },
          }
        : { kind: "unauthorized" },
    );
  }

  override getSandboxCatalogue(
    bearerToken: string,
    _context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? { kind: "ok", catalogue: { providers: [] } }
        : { kind: "unauthorized" },
    );
  }

  override getSandboxAutomation(
    bearerToken: string,
    _environmentId: string | null,
  ): Promise<SandboxAutomationFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? {
            kind: "ok",
            automation: { available: false, sandbox: null, pods: [] },
          }
        : { kind: "unauthorized" },
    );
  }

  // Every wake is refused for what the person owes.
  override runSandboxVerb(
    bearerToken: string,
  ): Promise<SandboxLifecycleVerbFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? amountDueRefusal(PERSONAL_DUE)
        : { kind: "unauthorized" },
    );
  }

  override getSandboxCosts(
    bearerToken: string,
  ): Promise<SandboxCostsFetchResult> {
    return Promise.resolve(
      bearerToken === FIXTURE_TOKEN
        ? {
            kind: "ok",
            costs: {
              sandboxes: [
                cost(PERSONAL_SANDBOX.id, 10_475),
                cost(TEAM_SANDBOX.id, 2_050),
              ],
              awakeBurnMillicreditsPerHour: 0,
              todayYoursMillicredits: 1_240,
              todayByEnvironment: [],
              payerDue: {
                personalMillicredits: PERSONAL_DUE.payerDueMillicredits,
                teams: [
                  {
                    environmentId: TEAM_ENVIRONMENT_ID,
                    dueMillicredits: TEAM_DUE.payerDueMillicredits,
                  },
                ],
              },
            },
          }
        : { kind: "unauthorized" },
    );
  }
}

const runnerHost = new AmountDueRunnerHost({
  signInUrl: `${AUTHN_BASE_URL}/sign-in`,
  authnBaseUrl: AUTHN_BASE_URL,
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const storedSession = runnerHost.tokenStore.signIn(
  { token: FIXTURE_TOKEN, refreshToken: "sandbox-amount-due-fixture-refresh" },
  credentialsIdentityFromAuthenticatedUser(USER),
);

let requestId = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `sandbox-amount-due-${String(++requestId)}`,
    handlers: {},
  });

function noop(): void {}

/** The server's amount-due refusal, as the shared client hands it back. */
function amountDueRefusal(
  amountDue: SandboxAmountDue,
): Extract<SandboxControlFailure, { kind: "refused" }> {
  return {
    kind: "refused",
    status: 402,
    code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
    reason: "amount-due",
    shortfallMc: null,
    creditSource: amountDue.payerScope.kind,
    newRateMcPerHour: 140,
    currentAwakeBurnMcPerHour: 0,
    message: null,
    amountDue,
  };
}

function refusedResume(amountDue: SandboxAmountDue): SandboxRowOperation {
  return {
    kind: "failed",
    verb: "resume",
    error: new SandboxOperationError(amountDueRefusal(amountDue)),
    code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
    reference: "SBX-7F3K-2QX9",
    destroyRequest: undefined,
  };
}

const PERSONAL: StageConfiguration = { kind: "personal" };
const TEAM_CONFIGURATION: StageConfiguration = {
  kind: "team",
  teamId: TEAM_ID,
  teamName: TEAM_NAME,
};

const SETUP_ACTIONS: SandboxSetupLineActions = {
  onKeepWaiting: noop,
  onCancel: noop,
  onChooseAnotherHost: noop,
  chooseAnotherHostLabel: "Use localhost.localdomain",
  onRetryCreation: noop,
  onRetry: noop,
  onSendAgain: noop,
  onChangeShape: noop,
  onRetryApplying: null,
  onRepairSetup: null,
  onStop: null,
  onOpenTerminal: null,
};

// A smaller shape the balance covers exists, so the line would offer it on
// a shortfall: an amount due never does.
const SETUP_FACTS: SandboxSetupLineFacts = {
  costLine: "",
  regionLabel: "United States (Oregon)",
  shapeLabel: "2 vCPU · 4 GB",
  smallerShapeAffordable: true,
  sandboxAwake: null,
  sandboxStoppable: false,
  sandboxResting: false,
};

/** A create refused after Send, as `runStagedSandbox` stages it. */
const REFUSED_CREATE: StagedSandbox = {
  target: {
    kind: "new",
    configuration: PERSONAL,
    shape: {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "us-west",
      idleMinutes: 10,
      destroyAfterRestingMinutes: 10_080,
    },
    name: "api-refactor",
    wakeString: null,
  },
  phase: "creating",
  clientRequestId: "req-create-1",
  ownerId: null,
  createdSandboxId: null,
  createdHostId: null,
  startedAt: 1,
  step: "creating",
  stepAt: 1,
  failure: {
    kind: "credits",
    shortfallMc: null,
    creditSource: "personal",
    amountDue: PERSONAL_DUE,
    freshCreateKey: true,
  },
  openTerminal: false,
  sendTaken: true,
  handedOffSandboxId: null,
};

function hostScopeSandbox(
  summary: SandboxSummary,
  teamOwned: boolean,
): HostScopeSandbox {
  return {
    state: "suspended",
    frozen: false,
    summary,
    teamOwned,
    ownerKind: teamOwned ? "team" : "user",
  };
}

/** The host's message for the team's credit refusal, as a host with the amount writes it. */
const TEAM_HOST_SENTENCE = `${TEAM_NAME} owes $6.14 for sandbox usage.`;
const BOT_REQUEST_ID = "req-bot-1";

const MEMBER_POST: ChatMessageModel = {
  id: "row-post-1",
  role: "user",
  content: "Can you rerun the flaky host test on the acme sandbox?",
  segments: [
    {
      id: "row-post-1:text",
      kind: "text",
      markdown: "Can you rerun the flaky host test on the acme sandbox?",
      isStreaming: false,
    },
  ],
  structuredContent: null,
  attachments: [],
  settings: null,
  createdAt: 1_791_000_100_000,
  completedAt: null,
  stopped: null,
  persistentMessageId: "post-1",
  senderLabel: "Ada",
  senderUserId: USER.user.id,
  conversationRequest: {
    requestId: BOT_REQUEST_ID,
    resolvedAt: null,
    resolvedByMessageId: null,
  },
  assistantMeta: null,
  statusLabel: null,
  agentSenderInfo: null,
  agentMessage: null,
  runState: null,
  sessionAnchor: null,
  steerBadge: null,
  sentAt: 1_791_000_100_000,
};

/**
 * The bot's failed request. A host's `SANDBOX_CREDIT_SHORT` has no row of
 * its own copy, so the summary is the host's own words
 * (`useBotFailedRequest`).
 */
function failedRequest(requestIdOf: string): ChatBotFailedRequest | null {
  return requestIdOf === BOT_REQUEST_ID
    ? {
        state: "failed",
        summary: TEAM_HOST_SENTENCE,
        signIn: null,
        update: null,
        updating: false,
        updateFailure: null,
        retry: noop,
        retrying: false,
        edit: noop,
      }
    : null;
}

const BOT_PRESENTATION: ChatBotPresentation = {
  botTitle: "Tracy",
  threadLine: null,
  openThread: null,
  openAnnouncementThread: null,
  threadAnchorKinds: [],
  chooseOption: null,
  reply: null,
  questions: null,
  failedRequest,
  failedRecovery: null,
  replyReceipt: null,
  requestReceipt: null,
};

/** Wakes the person's sandbox through the app's own wake, which toasts its refusal. */
function WakeButton(): ReactNode {
  const binding = useHostBinding();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="fixture-wake"
      onClick={() => {
        void startSandboxWake(
          queryClient,
          binding,
          PERSONAL_SANDBOX.hostId,
          null,
        );
      }}
    >
      Wake api
    </Button>
  );
}

/** A host's refusal for the team's unpaid usage, through the app's host error toast. */
function HostToastButton(): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="fixture-host-toast"
      onClick={() => {
        toastFromHostError(
          HostRpcError.fromWireEnvelope(
            {
              code: "SANDBOX_CREDIT_SHORT",
              message: TEAM_HOST_SENTENCE,
              amountDue: TEAM_DUE,
            },
            "req-fixture-host-toast",
            "agent.create",
          ),
          "Couldn't create agent.",
        );
      }}
    >
      Start a task on acme-api
    </Button>
  );
}

function Shot(props: {
  readonly name: string;
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section
      className="flex w-full max-w-3xl min-w-0 flex-col gap-2"
      data-testid={`shot-${props.name}`}
    >
      <h2 className="m-0 text-ui-xs font-medium text-muted-foreground uppercase">
        {props.title}
      </h2>
      <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-card/40 px-4 py-3">
        {props.children}
      </div>
    </section>
  );
}

export function Sections(): ReactNode {
  return (
    <main className="flex w-full flex-col gap-6 bg-background p-4 text-foreground">
      <Shot name="refusal-personal" title="Card refusal line · personal">
        <SandboxOperationFailure
          sandboxId={PERSONAL_SANDBOX.id}
          name={PERSONAL_SANDBOX.displayName}
          configuration={PERSONAL}
          operation={refusedResume(PERSONAL_DUE)}
          busy={false}
          onRetry={noop}
        />
      </Shot>
      <Shot name="refusal-team-member" title="Card refusal line · team member">
        <SandboxOperationFailure
          sandboxId={TEAM_SANDBOX.id}
          name={TEAM_SANDBOX.displayName}
          configuration={TEAM_CONFIGURATION}
          operation={refusedResume(TEAM_DUE)}
          busy={false}
          onRetry={noop}
        />
      </Shot>
      <Shot
        name="new-task-refused"
        title="New Task · create refused after Send"
      >
        <SandboxSetupLine
          stage={REFUSED_CREATE}
          name="api-refactor"
          facts={SETUP_FACTS}
          actions={SETUP_ACTIONS}
        />
      </Shot>
      <Shot name="new-task-check" title="New Task · credit check before Send">
        <ConsequencesBlock
          input={{
            configuration: PERSONAL,
            price: {
              awakeMcPerHour: 140,
              suspendedMcPerHour: 4,
              stoppedMcPerHour: 2,
              exact: false,
              offer: null,
            },
            needsCredits: true,
            billingStarted: false,
            amountDue: PERSONAL_DUE,
            audience: "private",
            reachHost: null,
            unmovedComputer: null,
          }}
          onMoveFirst={null}
          onOpenTerminalInstead={noop}
          onChooseAnotherHost={noop}
          chooseAnotherHostLabel="Use localhost.localdomain"
        />
      </Shot>
      <Shot name="wake-toast" title="Wake refused · toast">
        <WakeButton />
      </Shot>
      <Shot name="host-toast" title="Host refused · toast, team">
        <HostToastButton />
      </Shot>
      <Shot name="costs-personal" title="Costs · personal sandbox">
        <SandboxCostsPanel
          sandbox={hostScopeSandbox(PERSONAL_SANDBOX, false)}
        />
      </Shot>
      <Shot name="costs-team-member" title="Costs · team sandbox, member">
        <SandboxCostsPanel sandbox={hostScopeSandbox(TEAM_SANDBOX, true)} />
      </Shot>
      <Shot name="transcript-team" title="Transcript · team (host's sentence)">
        <ErrorSegment
          code="SANDBOX_CREDIT_SHORT"
          message={`SANDBOX_CREDIT_SHORT: sandbox host '${TEAM_SANDBOX.hostId}': ${TEAM_HOST_SENTENCE}`}
          recoverable={false}
          findUnitId={null}
          harnessId={null}
          failure={null}
          turnId={null}
          hostTimestamp={null}
          reportTurnId={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />
      </Shot>
      <Shot
        name="transcript-personal"
        title="Transcript · personal (unchanged)"
      >
        <ChatTranscriptProvider
          value={{
            chatId: "chat-1",
            hostId: PERSONAL_SANDBOX.hostId,
            payerHostId: PERSONAL_SANDBOX.hostId,
          }}
        >
          <ErrorSegment
            code="SANDBOX_FROZEN"
            message={`SANDBOX_FROZEN: sandbox host '${PERSONAL_SANDBOX.hostId}': You owe $12.34 for sandbox usage.`}
            recoverable={false}
            findUnitId={null}
            harnessId={null}
            failure={null}
            turnId={null}
            hostTimestamp={null}
            reportTurnId={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </ChatTranscriptProvider>
      </Shot>
      <Shot
        name="bot-failed-request"
        title="Bot · failed request (host's sentence)"
      >
        <ChatBotPresentationContext.Provider value={BOT_PRESENTATION}>
          <ChatBotMessage
            message={MEMBER_POST}
            presentation={BOT_PRESENTATION}
            hoverActions={false}
            timeLink={null}
          />
        </ChatBotPresentationContext.Provider>
      </Shot>
    </main>
  );
}

/** Mounted once the cost list has answered, so every row is drawn at rest. */
function Prepared(): ReactNode {
  const costs = useSandboxCosts();
  return costs.data === undefined ? null : <Sections />;
}

const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() =>
            Promise.resolve({ kind: "hosts", entries: [PERSONAL_HOST_ENTRY] })
          }
          fallback={null}
        >
          <ThemeProvider>
            <TooltipProvider>
              <Prepared />
              <Toaster />
            </TooltipProvider>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
const container = document.getElementById("root");
if (container === null)
  throw new Error("Missing sandbox amount due fixture root");

function SandboxAmountDueFixture(): ReactNode {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let disposed = false;
    void storedSession.then(() => {
      if (!disposed) setReady(true);
    });
    return () => {
      disposed = true;
    };
  }, []);
  return ready ? <RouterProvider router={router} /> : null;
}

createRoot(container).render(<SandboxAmountDueFixture />);
