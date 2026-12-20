import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentConnectorsResponse,
  EnvironmentConnectorSummary,
  GithubConnectorAccount,
  GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import { GITHUB_CONNECT_COPY } from "@traycer/protocol/environment/connector-installs";
import { environmentMutationKeys } from "@/lib/query-keys";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ConnectorProposalLive } from "@/components/chat/segments/connector-proposal-live";
import { TriggerProposalProvider } from "@/components/chat/segments/trigger-proposal-provider";
import {
  registerUnifiedConnectorConnect,
  type UnifiedConnectorConnect,
  type UnifiedConnectorConnectInput,
} from "@/components/chat/segments/connector-proposal-connect";
import type {
  ProposalEnvironmentAnswer,
  ProposalEnvironmentResolver,
} from "@/components/chat/segments/connector-proposal-policy";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { MessageSegment, ToolSegment } from "@/stores/composer/chat-store";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  EMPTY_ACTION_SNAPSHOT,
  GITHUB_AUTHORIZE_URL,
  GITHUB_AWAITING_RESULT,
  GITHUB_CAPABILITY_HEADER,
  GITHUB_RETURN_PATHS,
  GITHUB_SELECTION_VERSION,
  githubAccount,
  githubCandidate,
  githubChooseResult,
  githubConnectedResult,
  githubRow,
  githubSelection,
  releasedGithubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  LAUNCH_PATH,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { retireSignedOutConnections } from "@/components/settings/environment/connector-return-broker";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { toast } from "sonner";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  signInOwnEnvironmentAs,
  WINDOW_HOST,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
  type OwnEnvironmentTransportRequest,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import {
  useAuthStore,
  type AuthContextMetadata,
  type AuthProfile,
  type AuthStatus,
  type EpicShareableTeam,
} from "@/stores/auth/auth-store";

// The mounted runtime only opens a link to take a team's page; no tile is needed.
vi.mock("@/lib/links/open-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/links/open-link")>()),
  useOpenLink: () => () => Promise.resolve(),
}));

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const HOST_ID = "host-1";
const BLOCK_ID = "block-1";
// The environment the shared GitHub wire paths and fixtures are written for.
const ENVIRONMENT_ID = "env-a";
const VIEWER_ID = "user-1";
const CATALOGUE_ID = "slack";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";
const proposalDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: ENVIRONMENT_ID,
      ownerKind: "user",
      ownerId: VIEWER_ID,
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner",
      kind: "personal",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

const ENVIRONMENT_QUERY = {
  taskId: EPIC_ID,
  chatId: CHAT_ID,
  ownerUserId: null,
} as const;

interface AuthSnapshot {
  readonly status: AuthStatus;
  readonly contextMetadata: AuthContextMetadata | null;
  readonly profile: AuthProfile | null;
  readonly shareableTeams: ReadonlyArray<EpicShareableTeam>;
}

let previousAuth: AuthSnapshot | null = null;
let queryClient: QueryClient | null = null;
let runtime: OwnEnvironmentAuthRuntime | null = null;
let transport: OwnEnvironmentTransport | null = null;
let servicesCalls: string[] = [];
let servicesRoute: (
  environmentId: string,
  nth: number,
) => Response | Promise<Response> | undefined = () => undefined;

let focusedConnectRegistration: (() => void) | null = null;

function releaseRegistration(): void {
  const unregister = registerUnifiedConnectorConnect(() => undefined);
  unregister();
}

beforeEach(async () => {
  releaseRegistration();
  servicesCalls = [];
  servicesRoute = () => undefined;
  const state = useAuthStore.getState();
  previousAuth = {
    status: state.status,
    contextMetadata: state.contextMetadata,
    profile: state.profile,
    shareableTeams: state.shareableTeams,
  };
  transport = installOwnEnvironmentTransport(
    (request) => servicesAnswer(request),
    { environments: proposalDirectory.environments },
  );
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
});

afterEach(() => {
  cleanup();
  // Attempts outlive their mount, so the sign-in ends before they are retired.
  act(() => useAuthStore.setState({ status: "unverified" }));
  retireSignedOutConnections();
  queryClient?.clear();
  queryClient = null;
  focusedConnectRegistration?.();
  focusedConnectRegistration = null;
  releaseRegistration();
  transport?.restore();
  transport = null;
  runtime?.dispose();
  runtime = null;
  resetNegotiatedManifests();
  if (previousAuth !== null) {
    useAuthStore.setState({
      status: previousAuth.status,
      contextMetadata: previousAuth.contextMetadata,
      profile: previousAuth.profile,
      shareableTeams: previousAuth.shareableTeams,
    });
    previousAuth = null;
  }
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | null = null;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return {
    promise,
    resolve: (value) => {
      if (resolve === null) throw new Error("deferred resolve missing");
      resolve(value);
    },
  };
}

function servicesAnswer(
  request: OwnEnvironmentTransportRequest,
): Response | Promise<Response> | undefined {
  if (request.method !== "GET") return undefined;
  if (!request.url.pathname.endsWith("/connector-services")) return undefined;
  const environmentId = request.url.pathname.split("/")[4] ?? "";
  servicesCalls.push(environmentId);
  return servicesRoute(environmentId, servicesCalls.length);
}

function endOriginSignIn(): void {
  if (runtime === null) throw new Error("auth runtime was not started");
  const auth = runtime.auth;
  const current = auth.environmentCloud.bind(auth);
  auth.environmentCloud = () => {
    const cloud = current();
    return { ...cloud, onOriginSignIn: () => false };
  };
}

const UPDATED_AT = "2026-01-01T00:00:00.000Z";

function listed(
  catalogueId: string,
  toolsStatus: "connected" | "disconnected",
): EnvironmentConnectorsResponse {
  if (toolsStatus === "connected") {
    return {
      connectors: [
        {
          catalogueId,
          tools: { status: "connected", serverId: SERVER_ID },
          events: null,
          actionSnapshot: {
            tools: { serverId: SERVER_ID, updatedAt: UPDATED_AT },
            install: null,
          },
        },
      ],
    };
  }
  return {
    connectors: [
      {
        catalogueId,
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: { tools: null, install: null },
      },
    ],
  };
}

function jsonListed(
  catalogueId: string,
  toolsStatus: "connected" | "disconnected",
): Response {
  return jsonResponse(200, listed(catalogueId, toolsStatus));
}

function serveListed(
  catalogueId: string,
  toolsStatus: "connected" | "disconnected",
): void {
  servicesRoute = () => jsonListed(catalogueId, toolsStatus);
}

function heldBody(
  gate: Deferred<EnvironmentConnectorsResponse>,
): Promise<Response> {
  return gate.promise.then((body) => jsonResponse(200, body));
}

interface LiveRender {
  readonly queryClient: QueryClient;
  rebind(binding: HostRuntimeBinding<HostRpcRegistry>): void;
  moveHost(hostId: string): void;
  dismissPrimary(): void;
  makeViewer(): void;
  makeNonEditor(): void;
  replacePrimaryBlock(blockId: string): void;
  unmount(): void;
  unmountPrimary(): void;
}

function renderLive(props: {
  readonly blockId?: string;
  readonly peerBlockId?: string;
  readonly peerCatalogueId?: string;
  readonly environmentResolver: ProposalEnvironmentResolver | undefined;
  readonly connect: UnifiedConnectorConnect | null | undefined;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
  readonly transcriptHostId?: string;
  readonly binding?: HostRuntimeBinding<HostRpcRegistry>;
  readonly catalogueId?: string;
  readonly canEdit?: boolean;
  readonly viewer?: boolean;
  readonly hasSession?: boolean;
  readonly focusedSegment?: ToolSegment;
  /** Mounts the signed-in app's own Connect runtime over this runner. */
  readonly runner?: IRunnerHost;
}): LiveRender {
  if (runtime === null) throw new Error("auth runtime was not started");
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        retryDelay: 0,
        gcTime: Number.POSITIVE_INFINITY,
      },
      mutations: { retry: false },
    },
  });
  queryClient = client;
  const holder: { binding: HostRuntimeBinding<HostRpcRegistry> } = {
    binding: props.binding ?? runtime.binding,
  };
  const hostHolder: { hostId: string | undefined } = {
    hostId: props.transcriptHostId,
  };
  const shown = {
    primary: true,
    primaryBlockId: props.blockId ?? BLOCK_ID,
    primaryDismissed: false,
    viewer: props.viewer ?? false,
    canEdit: props.canEdit ?? true,
  };
  const chatSession =
    props.hasSession === false
      ? null
      : { epicId: EPIC_ID, address: CHAT_ID, hostId: HOST_ID };
  const proposal = (
    blockId: string,
    catalogueId: string | undefined,
    dismissed: boolean,
  ): ReactNode => (
    <ConnectorProposalLive
      blockId={blockId}
      catalogueId={catalogueId ?? CATALOGUE_ID}
      dismissed={dismissed}
      environmentResolver={props.environmentResolver}
      connect={props.connect}
      dismiss={props.dismiss}
    />
  );
  const primaryProposal = (): ReactNode =>
    props.focusedSegment === undefined ? (
      proposal(shown.primaryBlockId, props.catalogueId, shown.primaryDismissed)
    ) : (
      <CourierSkinContext value>
        <TooltipProvider delayDuration={0}>
          <ChatExpansionTestProviders tileInstanceId="connector-proposal-live-test">
            <AssistantMessageBody
              turnId={null}
              segments={focusedAssistantSegments(props.focusedSegment)}
              backgroundToolBlockIds={new Set<string>()}
              runState={null}
              messageId="assistant:focused-proposal"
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
    );
  const tree = (): ReactNode => (
    <QueryClientProvider client={client}>
      <RunnerHostScope runner={props.runner}>
        <OwnEnvironmentAuthProvider binding={holder.binding}>
          <TriggerProposalProvider
            bot={null}
            hostId={HOST_ID}
            canEdit={shown.canEdit}
          >
            <ChatViewerContext value={shown.viewer}>
              <ChatTileSessionContext value={chatSession}>
                <TranscriptHost hostId={hostHolder.hostId}>
                  {props.runner === undefined ? null : (
                    <UnifiedConnectorConnectMount />
                  )}
                  {shown.primary ? primaryProposal() : null}
                  {props.peerBlockId === undefined
                    ? null
                    : proposal(
                        props.peerBlockId,
                        props.peerCatalogueId ?? props.catalogueId,
                        false,
                      )}
                </TranscriptHost>
              </ChatTileSessionContext>
            </ChatViewerContext>
          </TriggerProposalProvider>
        </OwnEnvironmentAuthProvider>
      </RunnerHostScope>
    </QueryClientProvider>
  );
  const rendered = render(tree());
  return {
    queryClient: client,
    rebind(binding: HostRuntimeBinding<HostRpcRegistry>): void {
      holder.binding = binding;
      rendered.rerender(tree());
    },
    moveHost(hostId: string): void {
      hostHolder.hostId = hostId;
      rendered.rerender(tree());
    },
    dismissPrimary(): void {
      shown.primaryDismissed = true;
      rendered.rerender(tree());
    },
    makeViewer(): void {
      shown.viewer = true;
      rendered.rerender(tree());
    },
    makeNonEditor(): void {
      shown.canEdit = false;
      rendered.rerender(tree());
    },
    replacePrimaryBlock(blockId: string): void {
      shown.primaryBlockId = blockId;
      rendered.rerender(tree());
    },
    unmount(): void {
      rendered.unmount();
    },
    unmountPrimary(): void {
      shown.primary = false;
      rendered.rerender(tree());
    },
  };
}

function RunnerHostScope(props: {
  readonly runner: IRunnerHost | undefined;
  readonly children: ReactNode;
}): ReactNode {
  if (props.runner === undefined) return props.children;
  return (
    <RunnerHostContext.Provider value={props.runner}>
      {props.children}
    </RunnerHostContext.Provider>
  );
}

function focusedAssistantSegments(
  segment: ToolSegment,
): ReadonlyArray<MessageSegment> {
  const projected = projectCourierTranscript({
    messages: [
      { ...makeMessage(0, "user"), content: "Connect Slack." },
      { ...makeMessage(1, "assistant"), segments: [segment] },
    ],
    judgingApprovalIds: new Set(),
    exchangePeers: NO_EXCHANGE_PEERS,
  }).find((row) => row.role === "assistant");
  if (projected === undefined || projected.role !== "assistant") {
    throw new Error("Expected the projected Focused assistant row.");
  }
  return projected.segments;
}

function focusedConnectorSegment(catalogueId: string): ToolSegment {
  return {
    ...personSend("focused-connector-proposal", "", 1),
    toolName: "proposal",
    agentMessageSend: null,
    connectorProposal: {
      catalogueId,
      reason: "Use Slack for team updates.",
      dismissed: false,
    },
  };
}

function TranscriptHost(props: {
  readonly hostId: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  if (props.hostId === undefined) return props.children;
  return (
    <ChatTranscriptProvider
      value={{ chatId: CHAT_ID, hostId: props.hostId, payerHostId: null }}
    >
      {props.children}
    </ChatTranscriptProvider>
  );
}

function environmentAnswer(environmentId: string): ProposalEnvironmentResolver {
  return {
    resolve: () => Promise.resolve({ kind: "environment", environmentId }),
  };
}

const PERSONAL_ID = "env-personal";
const TEAM_A_ID = "env-team-a";
const TEAM_B_ID = "env-team-b";

const windowHost = authnHostRowFixture({
  hostId: WINDOW_HOST,
  hostName: "window host",
  hostPlatform: "linux",
  enrolledByUserId: null,
  hostKind: "personal",
  boundAt: null,
  online: true,
  reportedAt: null,
  items: [],
  hasLocalRow: null,
});

const personalDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: PERSONAL_ID,
      ownerKind: "user",
      ownerId: VIEWER_ID,
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner",
      kind: "personal",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

const teamDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: TEAM_A_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-a",
      label: "Team A",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    },
    {
      environmentId: TEAM_B_ID,
      ownerKind: "organization",
      ownerId: "team-2",
      roomId: "room-b",
      label: "Team B",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

function serveDirectory(
  directory: EnvironmentListResponseV11,
  route: (url: URL, method: string) => Response | undefined,
): void {
  transport?.restore();
  transport = installOwnEnvironmentTransport(
    (request) => {
      const services = servicesAnswer(request);
      if (services !== undefined) return services;
      const routed = route(request.url, request.method);
      if (routed !== undefined) return routed;
      if (request.url.pathname === "/api/environments") {
        return jsonResponse(200, { environments: directory.environments });
      }
      return undefined;
    },
    { environments: directory.environments },
  );
}

function placementBinding(
  handlers: MockHandlerMap<HostRpcRegistry>,
  methods: readonly string[],
): HostRuntimeBinding<HostRpcRegistry> {
  if (runtime === null) throw new Error("auth runtime was not started");
  const built = buildEnvironmentClient({ hostId: WINDOW_HOST, handlers });
  recordNegotiatedHostMethods(WINDOW_HOST, methods);
  return { ...runtime.binding, hostClient: built.spine, hostId: WINDOW_HOST };
}

function renderFocusedConnectorLive(options: {
  readonly canEdit: boolean;
  readonly viewer: boolean;
  readonly toolsStatus: "connected" | "disconnected";
  readonly catalogueId: string;
}): LiveRender {
  // A page without a runner registers no Connect of its own, so the Focused
  // card holds a stub for the length of its test.
  focusedConnectRegistration = registerUnifiedConnectorConnect(() =>
    Promise.resolve(),
  );
  if (options.catalogueId === "github") {
    servicesRoute = () => githubServices([githubAccount(1, {})]);
  } else {
    serveListed(options.catalogueId, options.toolsStatus);
  }
  serveDirectory(personalDirectory, (url, method) => {
    if (url.pathname.endsWith("/hosts") && method === "GET") {
      return jsonResponse(200, { hosts: [windowHost] });
    }
    if (url.pathname.endsWith("/members") && method === "GET") {
      return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
    }
    return undefined;
  });
  useAuthStore.setState({ shareableTeams: [] });
  recordNegotiatedHostMethods(HOST_ID, ["chat.connectorProposal"]);
  return renderLive({
    environmentResolver: undefined,
    connect: undefined,
    dismiss: undefined,
    canEdit: options.canEdit,
    viewer: options.viewer,
    transcriptHostId: WINDOW_HOST,
    focusedSegment: focusedConnectorSegment(options.catalogueId),
    binding: placementBinding(
      {
        "environment.status": () =>
          environmentStatusFixture({ principal: { kind: "personal" } }),
      },
      ["environment.status", "chat.connectorProposal"],
    ),
  });
}

function expectConnectArguments(
  calls: ReadonlyArray<readonly [UnifiedConnectorConnectInput]>,
  environmentId: string,
): void {
  const input = calls[0][0];
  expect(input.environmentId).toBe(environmentId);
  expect(input.catalogueId).toBe(CATALOGUE_ID);
  expect(typeof input.current).toBe("function");
  const client = queryClient;
  if (client === null) throw new Error("query client was not started");
  const mounted = client.getQueryCache().findAll({
    queryKey: connectorServicesScopeKey(environmentId, VIEWER_ID),
  });
  if (mounted.length !== 1) throw new Error("expected one services query");
  expect(input.captured.client).toBe(client);
  expect(input.captured.query).toBe(mounted[0]);
  expect(input.captured.answer.environmentId).toBe(environmentId);
  expect(input.captured.answer.viewerId).toBe(VIEWER_ID);
  const answer = client.getQueryData<{
    readonly value: EnvironmentConnectorsResponse;
    readonly sequence: number;
  }>(mounted[0].queryKey);
  if (answer === undefined || mounted[0].state.data !== answer) {
    throw new Error("expected the rendered services answer");
  }
  const row = answer.value.connectors.find(
    (connector) => connector.catalogueId === CATALOGUE_ID,
  );
  if (row === undefined) throw new Error("expected the rendered connector row");
  expect(input.row.actionSnapshot).toBe(row.actionSnapshot);
}

interface HeldConnect {
  readonly connect: UnifiedConnectorConnect;
  entered(): Promise<void>;
  /** Lets the held Connect continue; true when its guard still admits a send. */
  release(): Promise<boolean>;
}

function holdConnect(environmentId: string): HeldConnect {
  const gate = deferred<void>();
  const entered = deferred<void>();
  let run: Promise<boolean> | null = null;
  const connect: UnifiedConnectorConnect = (input) => {
    expect(input.environmentId).toBe(environmentId);
    expect(input.current()).toBe(true);
    const held = gate.promise.then(() => input.current());
    run = held;
    entered.resolve();
    return held.then(() => undefined);
  };
  return {
    connect,
    async entered(): Promise<void> {
      await act(async () => {
        await entered.promise;
      });
    },
    async release(): Promise<boolean> {
      const held = run;
      if (held === null) throw new Error("Connect was not entered");
      let admitted = false;
      await act(async () => {
        gate.resolve();
        admitted = await held;
      });
      return admitted;
    },
  };
}

function expectNoUrlOrReason(): void {
  expect(document.body.textContent).not.toMatch(/https?:\/\//);
  expect(document.body.textContent).not.toMatch(/reason/i);
}

async function settleResolver(
  gate: Deferred<ProposalEnvironmentAnswer>,
  answer: ProposalEnvironmentAnswer,
): Promise<void> {
  await act(async () => {
    gate.resolve(answer);
    await gate.promise;
  });
  await act(async () => {
    await Promise.resolve();
  });
}

function scopeKey() {
  return connectorServicesScopeKey(ENVIRONMENT_ID, VIEWER_ID);
}

function mountedServicesQuery(client: QueryClient) {
  const found = client.getQueryCache().findAll({ queryKey: scopeKey() });
  if (found.length !== 1) throw new Error("expected one services query");
  return found[0];
}

function observedServicesQuery(client: QueryClient) {
  const observed = client
    .getQueryCache()
    .findAll({ queryKey: scopeKey() })
    .filter((query) => query.getObserversCount() > 0);
  if (observed.length !== 1) {
    throw new Error("expected one observed services query");
  }
  return observed[0];
}

function readRefusalKind(error: unknown): string {
  if (!(error instanceof EnvironmentCloudError)) {
    throw new Error("expected a connector read error");
  }
  return error.kind;
}

function bumpCachedServicesSequence(client: QueryClient): void {
  const found = client.getQueryCache().findAll({ queryKey: scopeKey() });
  if (found.length !== 1) throw new Error("expected one services query");
  const query = found[0];
  const answer = client.getQueryData<{
    readonly value: EnvironmentConnectorsResponse;
    readonly sequence: number;
  }>(query.queryKey);
  if (answer === undefined) throw new Error("missing services answer");
  query.state.data = { value: answer.value, sequence: answer.sequence + 1 };
}

describe("ConnectorProposalLive", () => {
  it("shows Slack with Dismiss when the resolver is unavailable", async () => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    const connect = vi.fn<UnifiedConnectorConnect>();
    renderLive({
      environmentResolver: { resolve },
      connect,
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, { kind: "unavailable" });

    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(servicesCalls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expectNoUrlOrReason();
  });

  it("offers no Dismiss on a host without the dismiss method, and offers it once the host has it", async () => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: undefined,
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, { kind: "unavailable" });

    expect(
      screen.getByRole("button", { name: "Dismiss" }).hasAttribute("disabled"),
    ).toBe(true);
    act(() => {
      recordNegotiatedHostMethods(HOST_ID, ["chat.connectorProposal"]);
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Dismiss" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
  });

  it("does not read services when origin sign-in is false", async () => {
    endOriginSignIn();
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    await waitFor(() => {
      const reads =
        queryClient?.getQueryCache().findAll({
          predicate: (query) =>
            query.queryKey[0] === "environment" &&
            query.queryKey[1] === "connector-services",
        }) ?? [];
      expect(reads.some((query) => query.state.status === "error")).toBe(true);
    });
    expect(servicesCalls).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not read services when the viewer is empty", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "", username: "viewer" },
    });
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    expect(servicesCalls).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not read services when the status is not signed-in", async () => {
    useAuthStore.setState({ status: "signed-out" });
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    expect(servicesCalls).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("hides the card when the list omits the catalogue id", async () => {
    serveListed("sentry", "connected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(servicesCalls.length).toBeGreaterThan(0);
      expect(screen.queryByTestId("connector-proposal")).toBeNull();
    });
    expect(screen.queryByText("Slack")).toBeNull();
    expectNoUrlOrReason();
  });

  it.each([
    ["telegram", "Telegram"],
    ["webhook", "Webhook"],
  ])(
    "hides the bot-scoped %s proposal while pending and even when listed",
    async (catalogueId, name) => {
      const response = deferred<EnvironmentConnectorsResponse>();
      servicesRoute = () => heldBody(response);
      renderLive({
        catalogueId,
        peerBlockId: "slack-peer",
        peerCatalogueId: "slack",
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: vi.fn(),
        dismiss: vi.fn(),
      });

      await waitFor(() => expect(servicesCalls).toEqual([ENVIRONMENT_ID]));
      expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
      expect.soft(screen.queryByText(name)).toBeNull();

      await act(async () => {
        response.resolve({
          connectors: [
            ...listed("slack", "connected").connectors,
            {
              catalogueId,
              tools: null,
              events: { status: "disconnected", installs: [] },
              actionSnapshot: { tools: null, install: null },
            },
          ],
        });
        await response.promise;
      });
      expect(await screen.findByText("Connected")).toBeTruthy();
      expect(screen.queryAllByTestId("connector-proposal")).toHaveLength(1);
      expect(screen.queryByText(name)).toBeNull();
    },
  );

  it("shows Connected and does not call connect when tools are connected", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "connected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(screen.getByText("Connected")).toBeTruthy();
    });
    expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(connect).not.toHaveBeenCalled();
    expectNoUrlOrReason();
  });

  it("leaves the connector undecided without a chat session", () => {
    const resolve = vi.fn<ProposalEnvironmentResolver["resolve"]>();
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      hasSession: false,
    });

    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(servicesCalls).toEqual([]);
  });

  it.each([
    { name: "a viewer", canEdit: true, viewer: true },
    { name: "a non-editor", canEdit: false, viewer: false },
  ])("keeps an unknown proposal informational for $name", async (access) => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      canEdit: access.canEdit,
      viewer: access.viewer,
    });

    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY),
    );
    await settleResolver(gate, { kind: "unavailable" });
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(servicesCalls).toEqual([]);
  });

  it("mounts the Focused connector request for an editor", async () => {
    renderFocusedConnectorLive({
      canEdit: true,
      viewer: false,
      toolsStatus: "disconnected",
      catalogueId: CATALOGUE_ID,
    });

    const connector = await screen.findByTestId("connector-proposal");
    const card = connector.closest<HTMLElement>("[data-request-card]");
    if (card === null) {
      throw new Error("Focused connector request was not mounted.");
    }
    const request = within(card);
    expect(await request.findByText("Needs you")).toBeTruthy();
    expect(await request.findByText("Connect Slack to Personal")).toBeTruthy();
    await waitFor(() =>
      expect(request.getByRole("button", { name: "Connect" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(request.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(servicesCalls).toContain(PERSONAL_ID);
  });

  it.each([
    { name: "a viewer", canEdit: true, viewer: true },
    { name: "a non-editor", canEdit: false, viewer: false },
  ])("keeps a Focused connector informational for $name", async (access) => {
    const live = renderFocusedConnectorLive({
      canEdit: access.canEdit,
      viewer: access.viewer,
      toolsStatus: "disconnected",
      catalogueId: CATALOGUE_ID,
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    // Zero fetches can precede the first read: wait for it, then for it to end.
    await waitFor(() => expect(servicesCalls).toContain(PERSONAL_ID));
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("collapses a connected Focused connector request without actions", async () => {
    renderFocusedConnectorLive({
      canEdit: true,
      viewer: false,
      toolsStatus: "connected",
      catalogueId: CATALOGUE_ID,
    });

    const connector = await screen.findByText("Connected");
    const card = connector.closest<HTMLElement>("[data-request-card]");
    if (card === null) {
      throw new Error("Focused connector request was not mounted.");
    }
    expect(card.hasAttribute("data-settled")).toBe(true);
    expect(
      within(card)
        .getByRole("button", { name: /Connected/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(within(card).queryByRole("button", { name: "Connect" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("calls connect with the rendered connector row after click", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
    const button = await screen.findByRole("button", { name: "Connect" });
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(button);

    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, ENVIRONMENT_ID);
    expectNoUrlOrReason();
  });

  it("does not connect when the rendered list no longer has the catalogue row", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    const button = await screen.findByRole("button", { name: /^Connect/ });
    const mounted = mountedServicesQuery(live.queryClient);
    const answer = live.queryClient.getQueryData<{
      readonly value: {
        connectors: Array<{ readonly catalogueId: string }>;
      };
      readonly sequence: number;
    }>(mounted.queryKey);
    if (answer === undefined) throw new Error("missing services answer");
    answer.value.connectors.splice(0, answer.value.connectors.length);
    fireEvent.click(button);

    await act(async () => {
      await Promise.resolve();
    });
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not connect when the sign-in era moves before the card rerenders", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    const button = await screen.findByRole("button", { name: /^Connect/ });
    const signedIn = runtime;
    if (signedIn === null) throw new Error("auth runtime was not started");
    const era = signedIn.auth.currentAuthEra();
    signedIn.auth.currentAuthEra = () => ({
      identity: era.identity,
      credentialGeneration: era.credentialGeneration + 1,
    });
    fireEvent.click(button);

    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("drops Connect when the action's connector read is refused", async () => {
    let reads = 0;
    servicesRoute = () => {
      reads += 1;
      if (reads === 1) return jsonListed(CATALOGUE_ID, "disconnected");
      return jsonResponse(404, { code: "environment_not_found" });
    };
    const connect: UnifiedConnectorConnect = () => {
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
    expect(servicesCalls).toEqual([ENVIRONMENT_ID]);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("drops Connect on the other mounted card when the action's read is refused", async () => {
    const gate = deferred<void>();
    let entered = false;
    const connect: UnifiedConnectorConnect = async () => {
      entered = true;
      await gate.promise;
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
      peerBlockId: "block-peer",
    });

    const buttons = await screen.findAllByRole("button", { name: /^Connect/ });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.unmountPrimary();
    expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    const readsAtRefusal = servicesCalls.length;

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
    expect(servicesCalls).toHaveLength(readsAtRefusal);
    expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("retires the same answer when a refetch error still holds it", async () => {
    const gate = deferred<void>();
    let failRead = false;
    let entered = false;
    servicesRoute = () => {
      if (failRead) return jsonResponse(503, { code: "server_error" });
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const connect: UnifiedConnectorConnect = async () => {
      entered = true;
      await gate.promise;
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    failRead = true;
    await act(async () => {
      await live.queryClient
        .refetchQueries({ queryKey: scopeKey() })
        .catch(() => undefined);
    });
    const held = mountedServicesQuery(live.queryClient);
    const retained = live.queryClient.getQueryData<{
      readonly sequence: number;
    }>(held.queryKey);
    if (retained === undefined) throw new Error("missing services answer");
    expect(held.state.status).toBe("error");
    expect(readRefusalKind(held.state.error)).toBe("unavailable");
    failRead = false;
    const readsAtRefusal = servicesCalls.length;

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(mountedServicesQuery(live.queryClient).state.data).toBeUndefined();
    });
    expect(servicesCalls).toHaveLength(readsAtRefusal);
    const refused = mountedServicesQuery(live.queryClient);
    expect(refused.state.status).toBe("error");
    expect(readRefusalKind(refused.state.error)).toBe("not_readable");
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    expect(
      await screen.findByRole("button", { name: /^Connect/ }),
    ).toBeTruthy();
    const restored = live.queryClient.getQueryData<{
      readonly sequence: number;
    }>(refused.queryKey);
    if (restored === undefined) throw new Error("missing restored answer");
    expect(restored.sequence).not.toBe(retained.sequence);
    expectNoUrlOrReason();
  });

  it("keeps an action refusal when a held read finishes late", async () => {
    const held = deferred<Response>();
    const rotated = deferred<Response>();
    let phase: "list" | "held" | "rotated" = "list";
    servicesRoute = () => {
      if (phase === "held") return held.promise;
      if (phase === "rotated") return rotated.promise;
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const connect: UnifiedConnectorConnect = () => {
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });
    if (runtime === null) throw new Error("auth runtime was not started");
    const signedIn = runtime;

    await screen.findByRole("button", { name: /^Connect/ });
    phase = "held";
    void live.queryClient
      .refetchQueries({ queryKey: scopeKey() })
      .catch(() => undefined);
    await waitFor(() => {
      expect(servicesCalls).toHaveLength(2);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
    const readsAtRefusal = servicesCalls.length;

    await act(async () => {
      held.resolve(jsonListed(CATALOGUE_ID, "connected"));
      await held.promise;
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(servicesCalls).toHaveLength(readsAtRefusal);
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    const refused = mountedServicesQuery(live.queryClient);
    expect(refused.state.data).toBeUndefined();
    expect(readRefusalKind(refused.state.error)).toBe("not_readable");

    phase = "rotated";
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-rotated-token");
    });
    await waitFor(() => {
      expect(servicesCalls.length).toBeGreaterThan(readsAtRefusal);
    });
    const rotatedQuery = observedServicesQuery(live.queryClient);
    act(() => {
      rotatedQuery.setState({
        ...rotatedQuery.state,
        data: { value: listed(CATALOGUE_ID, "disconnected"), sequence: 50 },
        error: null,
        status: "success",
        fetchStatus: "fetching",
      });
    });
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();

    await act(async () => {
      rotated.resolve(jsonListed(CATALOGUE_ID, "disconnected"));
      await rotated.promise;
    });
    expect(
      await screen.findByRole("button", { name: /^Connect/ }),
    ).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("connects after a refused read is replaced by a fresh list", async () => {
    let reads = 0;
    servicesRoute = () => {
      reads += 1;
      if (reads === 1) return jsonResponse(401, { code: "unauthorized" });
      if (reads === 2) {
        return jsonResponse(403, { code: "environment_action_forbidden" });
      }
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const connect = vi.fn<UnifiedConnectorConnect>();
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(servicesCalls).toEqual([ENVIRONMENT_ID]);
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
    expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, ENVIRONMENT_ID);
    expectNoUrlOrReason();
  });

  it("does not connect from a rendered answer older than the cached list", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    const button = await screen.findByRole("button", { name: /^Connect/ });
    bumpCachedServicesSequence(live.queryClient);
    fireEvent.click(button);

    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Connect/ })).toBe(button);
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("keeps a newer list when an older connect read is not readable", async () => {
    const gate = deferred<void>();
    let calls = 0;
    const connect: UnifiedConnectorConnect = async () => {
      calls += 1;
      if (calls > 1) return;
      await gate.promise;
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(calls).toBe(1);
    });
    const readsAtPress = servicesCalls.length;
    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    expect(servicesCalls.length).toBeGreaterThan(readsAtPress);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
        "disabled",
        false,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(calls).toBe(2);
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("keeps a newer sign-in list when an older connect read is not readable", async () => {
    const gate = deferred<void>();
    let calls = 0;
    const connect: UnifiedConnectorConnect = async () => {
      calls += 1;
      if (calls > 1) return;
      await gate.promise;
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });
    if (runtime === null) throw new Error("auth runtime was not started");
    const signedIn = runtime;

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(calls).toBe(1);
    });
    const readsAtPress = servicesCalls.length;
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-next-token");
    });
    await waitFor(() => {
      expect(servicesCalls.length).toBeGreaterThan(readsAtPress);
      expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    });

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
        "disabled",
        false,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(calls).toBe(2);
    });
    expectNoUrlOrReason();
  });

  it("leaves Connect disabled when connect is null", async () => {
    const dismiss = vi.fn();
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: null,
      dismiss,
    });

    const button = await screen.findByRole("button", { name: /^Connect/ });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Connect/ })).toBe(button);
    expectNoUrlOrReason();
  });

  it("dismisses with the block id only after click", async () => {
    const dismiss = vi.fn();
    const blockId = "block-dismiss";
    renderLive({
      blockId,
      environmentResolver: {
        resolve: () => Promise.resolve({ kind: "unavailable" }),
      },
      connect: vi.fn(),
      dismiss,
    });

    const button = await screen.findByRole("button", { name: "Dismiss" });
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.click(button);

    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId,
      action: "dismiss",
    });
    expectNoUrlOrReason();
  });

  it("enables Connect from the registration and keeps a newer one", async () => {
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: undefined,
      dismiss: vi.fn(),
    });

    const button = await screen.findByRole("button", { name: /^Connect/ });
    expect(button).toHaveProperty("disabled", true);

    const older = vi.fn<UnifiedConnectorConnect>();
    const newer = vi.fn<UnifiedConnectorConnect>();
    let unregisterOlder: () => void = () => undefined;
    let unregisterNewer: () => void = () => undefined;
    act(() => {
      unregisterOlder = registerUnifiedConnectorConnect(older);
    });
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
      "disabled",
      false,
    );

    act(() => {
      unregisterNewer = registerUnifiedConnectorConnect(newer);
    });
    act(() => {
      unregisterOlder();
    });
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
      "disabled",
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(newer).toHaveBeenCalledTimes(1);
    });
    expect(older).not.toHaveBeenCalled();
    expectConnectArguments(newer.mock.calls, ENVIRONMENT_ID);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
        "disabled",
        false,
      );
    });
    act(() => {
      unregisterNewer();
    });
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
      "disabled",
      true,
    );
    expectNoUrlOrReason();
  });

  it("drops Connected when the viewer signs out", async () => {
    serveListed(CATALOGUE_ID, "connected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    act(() => {
      useAuthStore.setState({ status: "signed-out" });
    });

    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(servicesCalls).toEqual([ENVIRONMENT_ID]);
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not keep Connected across a same-viewer sign-in", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      return heldBody(fresh);
    };
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    if (runtime === null) throw new Error("auth runtime was not started");
    const signedIn = runtime;

    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-next-token");
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
      expect(servicesCalls.length).toBeGreaterThanOrEqual(2);
    });

    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "connected"));
      await fresh.promise;
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("does not reuse Connected after a store-only unverified round trip", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      return heldBody(fresh);
    };
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    const generation = runtime?.auth.currentAuthEra().credentialGeneration;

    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(servicesCalls).toEqual([ENVIRONMENT_ID]);

    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    await waitFor(() => {
      expect(servicesCalls.length).toBeGreaterThanOrEqual(2);
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expect(runtime?.auth.currentAuthEra().credentialGeneration).toBe(
      generation,
    );

    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "disconnected"));
      await fresh.promise;
    });
    expect(
      await screen.findByRole("button", { name: /^Connect/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("hides Connected after an access refusal until a fresh list", async () => {
    let mode: "connected" | "refused" | "fresh" = "connected";
    servicesRoute = () => {
      if (mode === "refused") {
        return jsonResponse(401, { code: "unauthorized" });
      }
      if (mode === "fresh") return jsonListed(CATALOGUE_ID, "disconnected");
      return jsonListed(CATALOGUE_ID, "connected");
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    mode = "refused";
    await act(async () => {
      await live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();

    mode = "fresh";
    await act(async () => {
      await live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    expect(
      await screen.findByRole("button", { name: /^Connect/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("keeps a fresh list when an older refused read settles later", async () => {
    const held = deferred<Response>();
    servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      if (nth === 2) return held.promise;
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    let older = Promise.resolve();
    act(() => {
      older = live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    await waitFor(() => {
      expect(servicesCalls).toHaveLength(2);
    });
    await act(async () => {
      await live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    expect(
      await screen.findByRole("button", { name: /^Connect/ }),
    ).toBeTruthy();

    await act(async () => {
      held.resolve(jsonResponse(403, { code: "environment_action_forbidden" }));
      await older;
    });
    expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not let an old-generation refusal hide the new sign-in", async () => {
    const held = deferred<Response>();
    servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      if (nth === 2) return held.promise;
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    if (runtime === null) throw new Error("auth runtime was not started");
    const signedIn = runtime;

    act(() => {
      void live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    await waitFor(() => {
      expect(servicesCalls).toHaveLength(2);
    });
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-rotated-token");
    });
    expect(
      await screen.findByRole("button", { name: /^Connect/ }),
    ).toBeTruthy();

    await act(async () => {
      held.resolve(jsonResponse(401, { code: "unauthorized" }));
      await held.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not reuse Connected when the same viewer gets a new auth service", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      return heldBody(fresh);
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    const previous = runtime;
    const next = createOwnEnvironmentAuthRuntime();
    await signInOwnEnvironment(next);
    runtime = next;
    live.rebind(next.binding);
    previous?.dispose();

    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
      expect(servicesCalls.length).toBeGreaterThanOrEqual(2);
    });
    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "connected"));
      await fresh.promise;
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("connects a member computer to the environment that lists it", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    serveDirectory(personalDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [windowHost] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
      }
      return undefined;
    });
    useAuthStore.setState({ shareableTeams: [] });
    renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () =>
            environmentStatusFixture({ principal: { kind: "personal" } }),
        },
        ["environment.status"],
      ),
    });

    const button = await screen.findByRole("button", { name: /^Connect/ });
    expect(servicesCalls).toEqual([PERSONAL_ID]);
    fireEvent.click(button);
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, PERSONAL_ID);
    expectNoUrlOrReason();
  });

  it("does not open an environment after the transcript host moves during Connect", async () => {
    const gate = deferred<boolean>();
    let entered = false;
    let opened = false;
    const connect: UnifiedConnectorConnect = async (input) => {
      entered = true;
      expect(input.environmentId).toBe(PERSONAL_ID);
      expect(input.catalogueId).toBe(CATALOGUE_ID);
      expect(input.current()).toBe(true);
      const stillHere = await gate.promise;
      if (!stillHere || !input.current()) return;
      opened = true;
    };
    serveListed(CATALOGUE_ID, "disconnected");
    serveDirectory(personalDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [windowHost] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
      }
      return undefined;
    });
    useAuthStore.setState({ shareableTeams: [] });
    const live = renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () =>
            environmentStatusFixture({ principal: { kind: "personal" } }),
        },
        ["environment.status"],
      ),
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.moveHost("host-moved");
    await act(async () => {
      gate.resolve(true);
      await gate.promise;
    });
    expect(opened).toBe(false);
    expectNoUrlOrReason();
  });

  it("does not open an environment after the card unmounts during Connect", async () => {
    const gate = deferred<boolean>();
    let entered = false;
    let opened = false;
    const connect: UnifiedConnectorConnect = async (input) => {
      entered = true;
      expect(input.environmentId).toBe(ENVIRONMENT_ID);
      expect(input.catalogueId).toBe(CATALOGUE_ID);
      expect(input.current()).toBe(true);
      const stillHere = await gate.promise;
      if (!stillHere || !input.current()) return;
      opened = true;
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.unmount();
    await act(async () => {
      gate.resolve(true);
      await gate.promise;
    });
    expect(opened).toBe(false);
  });

  it("does not open an environment after the transcript host returns during Connect", async () => {
    const gate = deferred<boolean>();
    let entered = false;
    let opened = false;
    const connect: UnifiedConnectorConnect = async (input) => {
      entered = true;
      expect(input.environmentId).toBe(ENVIRONMENT_ID);
      expect(input.catalogueId).toBe(CATALOGUE_ID);
      expect(input.current()).toBe(true);
      const stillHere = await gate.promise;
      if (!stillHere || !input.current()) return;
      opened = true;
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.moveHost("host-moved");
    live.moveHost(WINDOW_HOST);
    await act(async () => {
      gate.resolve(true);
      await gate.promise;
    });
    expect(opened).toBe(false);
    expectNoUrlOrReason();
  });

  it("does not open an environment after the auth binding is replaced during Connect", async () => {
    const gate = deferred<boolean>();
    let entered = false;
    let opened = false;
    const connect: UnifiedConnectorConnect = async (input) => {
      entered = true;
      expect(input.environmentId).toBe(ENVIRONMENT_ID);
      expect(input.catalogueId).toBe(CATALOGUE_ID);
      expect(input.current()).toBe(true);
      const stillHere = await gate.promise;
      if (!stillHere || !input.current()) return;
      opened = true;
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });
    if (runtime === null) throw new Error("auth runtime was not started");
    const signedIn = runtime;

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.rebind({ ...signedIn.binding });
    await act(async () => {
      gate.resolve(true);
      await gate.promise;
    });
    expect(opened).toBe(false);
    expectNoUrlOrReason();
  });

  it("keeps a held Connect current while its own press is busy", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await held.entered();
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
      "disabled",
      true,
    );
    expect(await held.release()).toBe(true);
  });

  it("retires a held Connect when another window dismisses the proposal", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await held.entered();
    live.dismissPrimary();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(await held.release()).toBe(false);
  });

  it("retires a held Connect when the transcript becomes a viewer", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
    const connect = await screen.findByRole("button", { name: /^Connect/ });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    fireEvent.click(connect);
    await held.entered();
    live.makeViewer();
    expect(await held.release()).toBe(false);
  });

  it("retires a held Connect when edit permission is revoked", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    expect(await screen.findByText("Connect Slack to Personal")).toBeTruthy();
    const connect = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    fireEvent.click(connect);
    await held.entered();
    live.makeNonEditor();
    expect(await held.release()).toBe(false);
  });

  it("retires a held Connect when the card shows another proposal block", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
    await held.entered();
    live.replacePrimaryBlock("block-2");
    expect(await held.release()).toBe(false);
  });

  it("connects the named team computer, not the session host", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    serveDirectory(teamDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        const environmentId = url.pathname.split("/")[4];
        return jsonResponse(200, {
          hosts: environmentId === TEAM_B_ID ? [windowHost] : [],
        });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    });
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    const named = placementBinding(
      {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "team", teamName: "Team B" },
          }),
      },
      ["environment.status"],
    );
    renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: { ...named, hostId: HOST_ID },
    });

    const button = await screen.findByRole("button", { name: /^Connect/ });
    expect(servicesCalls).toEqual([TEAM_B_ID]);
    fireEvent.click(button);
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, TEAM_B_ID);
    expectNoUrlOrReason();
  });

  it("sends nothing for a computer that is not a member", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveDirectory(teamDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    });
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    const live = renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () =>
            environmentStatusFixture({
              principal: { kind: "team", teamName: "Team B" },
            }),
        },
        ["environment.status"],
      ),
    });

    await waitFor(() => {
      const lists = live.queryClient.getQueryCache().findAll({
        predicate: (query) => query.queryKey.includes("environment.host.list"),
      });
      expect(lists.length).toBeGreaterThan(0);
      expect(lists.every((query) => query.state.status === "success")).toBe(
        true,
      );
    });
    expect(servicesCalls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("sends nothing when the chat names no computer", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    expect(servicesCalls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("sends nothing while the computer's environment is still unresolved", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    const live = renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () => new Promise(() => undefined),
        },
        ["environment.status"],
      ),
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    await waitFor(() => {
      const pending = live.queryClient.getQueryCache().findAll({
        predicate: (query) =>
          query.state.fetchStatus === "fetching" &&
          query.queryKey.includes("environment.status"),
      });
      expect(pending.length).toBeGreaterThan(0);
    });
    expect(servicesCalls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expectNoUrlOrReason();
  });
});

const FAMILY_ID = "test-session-family";
const PHASE_TWO = "33333333-3333-4333-8333-333333333333";
const PHASE_THREE = "44444444-4444-4444-8444-444444444444";
// 43 canonical unpadded base64url bytes: the last digit must be one of AEIMQUYcgkosw048.
const SECOND_NONCE = `${"B".repeat(42)}A`;
const RECEIPT = "E".repeat(43);
const OTHER_ATTEMPT_ID = "88888888-8888-4888-8888-888888888888";
const SLACK_INSTALL_KEY = "99999999-9999-4999-8999-999999999998";
const SLACK_GENERATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UNMATCHED_NOTICE =
  "We couldn't match this return. Open Traycer where you started the connection.";
const LAUNCH_URL = `https://authn.example.test${LAUNCH_PATH}#${WIRE_LAUNCH_NONCE}`;
const GITHUB_ACCOUNT = githubAccount(1, {});
const SLACK_CONNECTED = {
  kind: "connected",
  actionSnapshot: {
    tools: null,
    install: {
      installKey: SLACK_INSTALL_KEY,
      ownershipGeneration: SLACK_GENERATION,
      credentialRevision: 1,
    },
  },
  githubLink: null,
} as const;

const AUTHORIZE_URLS = new Map<string, string>([
  ["slack", "https://slack.com/oauth/v2/authorize?client_id=1"],
  ["discord", "https://discord.com/oauth2/authorize?client_id=1"],
  [
    "teams",
    "https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=1",
  ],
  ["github", GITHUB_AUTHORIZE_URL],
]);

function authorizeUrl(provider: string): string {
  const url = AUTHORIZE_URLS.get(provider);
  if (url === undefined)
    throw new Error(`No authorization page for ${provider}`);
  return url;
}

function base64url(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A syntactic session token naming a family; its signature is never checked. */
function familyToken(): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ id: VIEWER_ID, familyId: FAMILY_ID }),
  );
  return `${header}.${payload}.signature`;
}

/** The mounted runtime needs a sign-in that carries a session family. */
async function signInWithFamily(): Promise<void> {
  runtime?.dispose();
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironmentAs(runtime, VIEWER_ID, familyToken());
}

class MemoryReturnStore implements ConnectorReturnStore {
  private readonly records = new Map<
    string,
    {
      readonly scope: ConnectorAttemptScope;
      readonly record: ConnectorAttemptRecord;
    }
  >();

  save(
    scope: ConnectorAttemptScope,
    record: ConnectorAttemptRecord,
  ): Promise<void> {
    this.records.set(record.attemptId, {
      scope: { ...scope },
      record: structuredClone(record),
    });
    return Promise.resolve();
  }

  remove(scope: ConnectorAttemptScope, attemptId: string): Promise<void> {
    const held = this.records.get(attemptId);
    if (held?.scope.userId === scope.userId) this.records.delete(attemptId);
    return Promise.resolve();
  }

  restore(
    scope: ConnectorAttemptScope,
  ): Promise<readonly ConnectorAttemptRecord[]> {
    return Promise.resolve(
      [...this.records.values()]
        .filter(
          (held) =>
            held.scope.userId === scope.userId &&
            held.scope.familyId === scope.familyId,
        )
        .map((held) => structuredClone(held.record)),
    );
  }

  saved(): ConnectorAttemptRecord[] {
    return [...this.records.values()].map((held) =>
      structuredClone(held.record),
    );
  }
}

interface RecordingRunner {
  readonly runner: IRunnerHost;
  /** The URLs the mounted runtime handed to the system browser, in order. */
  readonly launchUrls: string[];
  /** Settles when the mount first publishes the attempts it owns. */
  readonly ready: Promise<void>;
  readonly deliver: (delivery: ConnectorReturnDelivery) => void;
  readonly saved: () => ConnectorAttemptRecord[];
}

function recordingRunner(): RecordingRunner {
  const store = new MemoryReturnStore();
  const launchUrls: string[] = [];
  const handlers = new Set<(delivery: ConnectorReturnDelivery) => void>();
  const first = Promise.withResolvers<void>();
  const base = new MockRunnerHost({
    signInUrl: "https://authn.example.test/sign-in",
    authnBaseUrl: "https://authn.example.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const runner = new Proxy(base, {
    get(target, property, receiver) {
      if (property === "connectorReturnStore") return store;
      if (property === "connectorReturnScheme") return "traycer-dev";
      if (property === "setConnectorReturnOwners") return () => first.resolve();
      if (property === "onConnectorReturn") {
        return (
          handler: (delivery: ConnectorReturnDelivery) => void,
        ): Disposable => {
          handlers.add(handler);
          return { dispose: () => void handlers.delete(handler) };
        };
      }
      if (property === "openExternalLink") {
        return (url: string): Promise<void> => {
          launchUrls.push(url);
          return Promise.resolve();
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
  return {
    runner,
    launchUrls,
    ready: first.promise,
    deliver: (delivery) => {
      for (const handler of handlers) handler(delivery);
    },
    saved: () => store.saved(),
  };
}

interface ReturnCall {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly headers: Headers;
}

/** The connect-return wire as the test serves it; an answer may be a result or a whole response. */
interface ReturnsWire {
  readonly calls: ReturnCall[];
  readonly providers: readonly string[];
  phaseId: string;
  /** Holds the prepare answer until it settles. */
  prepareGate: Promise<void> | null;
  start: ((provider: string) => unknown) | null;
  status: () => unknown;
  redeem: () => unknown;
  choose: () => unknown;
  cancel: () => unknown;
}

function newReturnsWire(providers: readonly string[]): ReturnsWire {
  return {
    calls: [],
    providers,
    phaseId: WIRE_PHASE_ID,
    prepareGate: null,
    start: null,
    status: () => ({ kind: "waiting" }),
    redeem: () => ({ kind: "pending" }),
    choose: () => ({ kind: "pending" }),
    cancel: () => ({ kind: "cancelled" }),
  };
}

function bodyRecord(body: BodyInit | null): Record<string, unknown> {
  if (typeof body !== "string") return {};
  const parsed: unknown = JSON.parse(body);
  return typeof parsed === "object" && parsed !== null
    ? Object.fromEntries(Object.entries(parsed))
    : {};
}

function attemptIdOf(body: Record<string, unknown>): string {
  return typeof body.attemptId === "string" ? body.attemptId : "";
}

function refusalResponse(status: number, code: string): Response {
  return jsonResponse(status, { statusCode: status, error: "refused", code });
}

function attemptEnvelope(
  wire: ReturnsWire,
  attemptId: string,
  result: unknown,
): Response {
  if (result instanceof Response) return result;
  return jsonResponse(200, {
    attemptId,
    phaseId: wire.phaseId,
    expiresAtMs: Date.now() + 600_000,
    result,
  });
}

async function preparedAnswer(
  wire: ReturnsWire,
  attemptId: string,
): Promise<Response> {
  await wire.prepareGate;
  return jsonResponse(200, { attemptId, expiresAtMs: Date.now() + 60_000 });
}

function returnsRoute(
  wire: ReturnsWire,
  request: OwnEnvironmentTransportRequest,
): Response | Promise<Response> | undefined {
  const prefix = `/api/v3/environments/${ENVIRONMENT_ID}/connector-returns/`;
  const path = request.url.pathname;
  if (!path.startsWith(prefix)) return undefined;
  const body = bodyRecord(request.body);
  wire.calls.push({
    method: request.method,
    path,
    body,
    headers: request.headers,
  });
  const segments = path.slice(prefix.length).split("/");
  const subject = segments[0] ?? "";
  const operation = segments[1] ?? "";
  if (subject === "capabilities") {
    return jsonResponse(200, {
      version: 1,
      providers: wire.providers,
      fixedMcpCatalogueIds: [],
    });
  }
  if (operation === "prepare") return preparedAnswer(wire, attemptIdOf(body));
  if (operation === "start") {
    const answer =
      wire.start === null
        ? {
            kind: "authorize",
            url: authorizeUrl(subject),
            launchNonce: WIRE_LAUNCH_NONCE,
          }
        : wire.start(subject);
    return attemptEnvelope(wire, attemptIdOf(body), answer);
  }
  if (operation === "status") {
    return attemptEnvelope(wire, subject, wire.status());
  }
  if (operation === "redeem") {
    return attemptEnvelope(wire, subject, wire.redeem());
  }
  if (operation === "choose") {
    return attemptEnvelope(wire, subject, wire.choose());
  }
  if (operation === "cancel") {
    return attemptEnvelope(wire, subject, wire.cancel());
  }
  return undefined;
}

function wireCalls(wire: ReturnsWire, operation: string): ReturnCall[] {
  return wire.calls.filter((call) => call.path.endsWith(`/${operation}`));
}

/** The requests that reached the wire, as "METHOD operation" in order. */
function returnSteps(wire: ReturnsWire): string[] {
  const marker = "connector-returns/";
  return wire.calls.map(
    (call) =>
      `${call.method} ${call.path.slice(call.path.indexOf(marker) + marker.length)}`,
  );
}

/** The first request of `operation` that reached the wire; the step must have run. */
function firstCall(wire: ReturnsWire, operation: string): ReturnCall {
  const call = wireCalls(wire, operation).at(0);
  if (call === undefined) throw new Error(`the app sent no ${operation}`);
  return call;
}

function startedAttemptId(wire: ReturnsWire): string {
  return attemptIdOf(firstCall(wire, "prepare").body);
}

function slackServices(connected: boolean): EnvironmentConnectorsResponse {
  if (!connected) {
    return {
      connectors: [
        {
          catalogueId: CATALOGUE_ID,
          tools: null,
          events: { status: "disconnected", installs: [] },
          actionSnapshot: EMPTY_ACTION_SNAPSHOT,
        },
      ],
    };
  }
  return {
    connectors: [
      {
        catalogueId: CATALOGUE_ID,
        tools: null,
        events: {
          status: "connected",
          installs: [
            {
              id: SLACK_INSTALL_KEY,
              environmentId: ENVIRONMENT_ID,
              provider: "slack",
              vendorAccountId: null,
              vendorAccountLabel: null,
              botAddress: null,
              status: "connected",
              statusReason: null,
            },
          ],
        },
        actionSnapshot: SLACK_CONNECTED.actionSnapshot,
      },
    ],
  };
}

function githubServices(accounts: readonly GithubConnectorAccount[]): Response {
  return jsonResponse(200, { connectors: [githubRow(accounts, false)] });
}

function renderedRow(catalogueId: string): EnvironmentConnectorSummary {
  const client = queryClient;
  if (client === null) throw new Error("query client was not started");
  const query = mountedServicesQuery(client);
  const answer = client.getQueryData<{
    readonly value: EnvironmentConnectorsResponse;
    readonly sequence: number;
  }>(query.queryKey);
  const row = answer?.value.connectors.find(
    (connector) => connector.catalogueId === catalogueId,
  );
  if (row === undefined) throw new Error("expected the rendered connector row");
  return row;
}

function renderedGithubRow(): GithubConnectorSummary {
  const row = renderedRow("github");
  if (!("github" in row)) throw new Error("expected a GitHub account row");
  return row;
}

/** Replaces the rendered list with `accounts`, as a read that finished earlier would have. */
function seedGithubServices(
  client: QueryClient,
  accounts: readonly GithubConnectorAccount[],
): void {
  const query = mountedServicesQuery(client);
  const answer = client.getQueryData<{
    readonly value: EnvironmentConnectorsResponse;
    readonly sequence: number;
  }>(query.queryKey);
  if (answer === undefined) throw new Error("missing services answer");
  act(() => {
    client.setQueryData(query.queryKey, {
      value: { connectors: [githubRow(accounts, false)] },
      sequence: answer.sequence + 1,
    });
  });
}

/** Everything the app keeps in memory for a connect: no vendor page, nonce or login may sit in it. */
function heldState(client: QueryClient): string {
  return JSON.stringify([
    client
      .getQueryCache()
      .getAll()
      .map((query) => [query.queryKey, query.state.data]),
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.variables),
  ]);
}

function expectNoVendorPage(card: MountedCard): void {
  const held = heldState(card.live.queryClient);
  expect(held).not.toContain(GITHUB_AUTHORIZE_URL);
  expect(held).not.toContain(WIRE_LAUNCH_NONCE);
  expect(JSON.stringify(card.runner.saved())).not.toContain(
    GITHUB_AUTHORIZE_URL,
  );
  expect(document.body.textContent).not.toContain(WIRE_LAUNCH_NONCE);
  expectNoUrlOrReason();
}

interface MountedCard {
  readonly live: LiveRender;
  readonly runner: RecordingRunner;
  readonly botRefreshes: () => number;
}

/** Renders the card over the signed-in app's own Connect runtime and the served wire. */
async function mountCard(input: {
  readonly wire: ReturnsWire;
  readonly catalogueId: string;
  readonly directory: EnvironmentListResponseV11;
}): Promise<MountedCard> {
  await signInWithFamily();
  const recording = recordingRunner();
  transport?.restore();
  transport = installOwnEnvironmentTransport(
    (request) => servicesAnswer(request) ?? returnsRoute(input.wire, request),
    { environments: input.directory.environments },
  );
  const live = renderLive({
    environmentResolver: environmentAnswer(ENVIRONMENT_ID),
    connect: undefined,
    dismiss: vi.fn(),
    catalogueId: input.catalogueId,
    runner: recording.runner,
  });
  const invalidate = vi.spyOn(live.queryClient, "invalidateQueries");
  await act(async () => {
    await recording.ready;
  });
  return {
    live,
    runner: recording,
    botRefreshes: () =>
      invalidate.mock.calls.filter((call) => {
        const key = call[0]?.queryKey;
        return Array.isArray(key) && key[0] === "bot-connector-settings";
      }).length,
  };
}

async function pressConnect(name: string): Promise<void> {
  expect(await screen.findByText(`Connect ${name} to Personal`)).toBeTruthy();
  const button = await screen.findByRole("button", { name: "Connect" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
}

/**
 * Presses Connect and waits for the launcher to open: "Waiting for" also shows
 * while the attempt is still starting, so only the dispatched launch proves the
 * prepare and start were answered.
 */
async function pressUntilWaiting(
  card: MountedCard,
  name: string,
): Promise<void> {
  await pressConnect(name);
  await waitFor(() => expect(card.runner.launchUrls).toHaveLength(1));
  expect(await screen.findByText(`Waiting for ${name}`)).toBeTruthy();
}

function deliverReturn(card: MountedCard, wire: ReturnsWire): void {
  act(() => {
    card.runner.deliver({
      attemptId: startedAttemptId(wire),
      receipt: RECEIPT,
    });
  });
}

/** A GitHub press on the mounted runtime, driven to a delivered return that answers `result`. */
async function githubReturn(input: {
  /** The accounts the list holds once the return was delivered. */
  readonly after: readonly GithubConnectorAccount[];
  readonly result: unknown;
  /** A list the cache holds before the return, as an earlier read left it. */
  readonly cached: readonly GithubConnectorAccount[] | null;
}): Promise<{
  readonly card: MountedCard;
  readonly wire: ReturnsWire;
  readonly trace: string[];
}> {
  let delivered = false;
  const trace: string[] = [];
  servicesRoute = () => {
    trace.push("services");
    return githubServices(delivered ? input.after : []);
  };
  const wire = newReturnsWire(["github"]);
  wire.redeem = () => {
    trace.push("redeem");
    delivered = true;
    return input.result;
  };
  const card = await mountCard({
    wire,
    catalogueId: "github",
    directory: proposalDirectory,
  });
  await pressUntilWaiting(card, "GitHub");
  if (input.cached !== null)
    seedGithubServices(card.live.queryClient, input.cached);
  deliverReturn(card, wire);
  return { card, wire, trace };
}

/** A GitHub press whose return is the picker over two approved accounts. */
async function githubPicker(allowAnother: boolean): Promise<{
  readonly card: MountedCard;
  readonly wire: ReturnsWire;
  readonly serve: (accounts: readonly GithubConnectorAccount[]) => void;
}> {
  let served: readonly GithubConnectorAccount[] = [];
  servicesRoute = () => githubServices(served);
  const wire = newReturnsWire(["github"]);
  wire.redeem = () =>
    githubChooseResult([githubCandidate(1), githubCandidate(2)], allowAnother);
  const card = await mountCard({
    wire,
    catalogueId: "github",
    directory: proposalDirectory,
  });
  await pressUntilWaiting(card, "GitHub");
  wire.phaseId = PHASE_TWO;
  deliverReturn(card, wire);
  expect(await screen.findByText("Choose a GitHub account")).toBeTruthy();
  return {
    card,
    wire,
    serve: (accounts) => {
      served = accounts;
    },
  };
}

const teamViewerDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: ENVIRONMENT_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-team",
      label: "Acme",
      effectiveRole: "viewer",
      kind: "team",
      hostCount: 1,
      providerHandle: "acme",
    },
  ],
};

describe("ConnectorProposalLive through the mounted connector runtime", () => {
  it("presses Slack through prepare and start, opens only the launcher, and refreshes bot reads once on the delivered return", async () => {
    let connected = false;
    servicesRoute = () => jsonResponse(200, slackServices(connected));
    const wire = newReturnsWire(["slack"]);
    wire.redeem = () => SLACK_CONNECTED;
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });

    await pressUntilWaiting(card, "Slack");

    expect(returnSteps(wire)).toEqual([
      "GET capabilities",
      "POST slack/prepare",
      "POST slack/start",
    ]);
    expect(firstCall(wire, "prepare").body).toMatchObject({
      purpose: "install",
      selection: { catalogueId: "slack", part: "events", serverId: null },
    });
    expect(card.runner.launchUrls).toEqual([LAUNCH_URL]);
    expect(
      transport?.requests.filter((request) =>
        request.url.pathname.includes("/connector-installs/"),
      ),
    ).toEqual([]);
    expect(card.botRefreshes()).toBe(0);
    expectNoUrlOrReason();

    connected = true;
    deliverReturn(card, wire);

    await waitFor(() => expect(card.botRefreshes()).toBe(1));
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.queryByText("Waiting for Slack")).toBeNull();
    expect(wireCalls(wire, "redeem")).toHaveLength(1);
    expect(firstCall(wire, "redeem").body).toMatchObject({
      proof: { kind: "receipt", receipt: RECEIPT },
    });
    expect(card.botRefreshes()).toBe(1);
    expectNoUrlOrReason();
  });

  it("redeems nothing for a return of another attempt and once for the matching one", async () => {
    let connected = false;
    servicesRoute = () => jsonResponse(200, slackServices(connected));
    const wire = newReturnsWire(["slack"]);
    wire.redeem = () => SLACK_CONNECTED;
    const notice = vi.spyOn(toast, "info").mockReturnValue("notice");
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "Slack");

    act(() => {
      card.runner.deliver({ attemptId: OTHER_ATTEMPT_ID, receipt: RECEIPT });
    });
    await waitFor(() => expect(notice).toHaveBeenCalledWith(UNMATCHED_NOTICE));
    expect(wireCalls(wire, "redeem")).toEqual([]);
    expect(card.botRefreshes()).toBe(0);
    expect(screen.getByText("Waiting for Slack")).toBeTruthy();

    connected = true;
    deliverReturn(card, wire);
    await waitFor(() => expect(card.botRefreshes()).toBe(1));

    // The attempt is settled: the same return finds no owner and redeems nothing more.
    deliverReturn(card, wire);
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(2));
    expect(wireCalls(wire, "redeem")).toHaveLength(1);
    expect(card.botRefreshes()).toBe(1);
    notice.mockRestore();
  });

  it.each([
    { catalogueId: "slack", name: "Slack", retire: "dismissed" },
    { catalogueId: "slack", name: "Slack", retire: "replaced" },
    { catalogueId: "github", name: "GitHub", retire: "dismissed" },
    { catalogueId: "github", name: "GitHub", retire: "replaced" },
  ])(
    "starts nothing and cancels the $name attempt once its card is $retire during prepare",
    async ({ catalogueId, name, retire }) => {
      servicesRoute = () =>
        catalogueId === "slack"
          ? jsonResponse(200, slackServices(false))
          : githubServices([]);
      const wire = newReturnsWire([catalogueId]);
      const gate = deferred<void>();
      wire.prepareGate = gate.promise;
      const card = await mountCard({
        wire,
        catalogueId,
        directory: proposalDirectory,
      });

      await pressConnect(name);
      await waitFor(() => expect(wireCalls(wire, "prepare")).toHaveLength(1));
      // The capability read and the list read ran before the card retired.
      expect(returnSteps(wire)).toEqual([
        "GET capabilities",
        `POST ${catalogueId}/prepare`,
      ]);
      if (retire === "dismissed") card.live.dismissPrimary();
      else card.live.replacePrimaryBlock("block-2");
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
      expect(firstCall(wire, "cancel").path).toBe(
        GITHUB_RETURN_PATHS.cancel(startedAttemptId(wire)),
      );
      expect(wireCalls(wire, "start")).toEqual([]);
      expect(card.runner.launchUrls).toEqual([]);
      expect(card.botRefreshes()).toBe(0);
    },
  );

  it("finishes an attempt already waiting when its card is dismissed, without showing the card", async () => {
    let connected = false;
    servicesRoute = () => jsonResponse(200, slackServices(connected));
    const wire = newReturnsWire(["slack"]);
    wire.redeem = () => SLACK_CONNECTED;
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "Slack");

    card.live.dismissPrimary();
    connected = true;
    deliverReturn(card, wire);

    // The started attempt is the operation's, not the card's: it commits and
    // refreshes the app's reads while the retired card stays gone.
    await waitFor(() => expect(wireCalls(wire, "redeem")).toHaveLength(1));
    await waitFor(() => expect(card.botRefreshes()).toBe(1));
    expect(screen.queryByTestId("connector-proposal")).toBeNull();
  });

  it.each([
    ["discord", "Discord"],
    ["teams", "Teams"],
  ])(
    "starts the service-only %s proposal through the broker",
    async (catalogueId, name) => {
      servicesRoute = () =>
        jsonResponse(200, {
          connectors: [
            {
              catalogueId,
              tools: null,
              events: { status: "disconnected", installs: [] },
              actionSnapshot: EMPTY_ACTION_SNAPSHOT,
            },
          ],
        });
      const wire = newReturnsWire([catalogueId]);
      const card = await mountCard({
        wire,
        catalogueId,
        directory: proposalDirectory,
      });

      await pressUntilWaiting(card, name);

      expect(returnSteps(wire)).toEqual([
        "GET capabilities",
        `POST ${catalogueId}/prepare`,
        `POST ${catalogueId}/start`,
      ]);
      expect(card.runner.launchUrls).toEqual([LAUNCH_URL]);
      expect(
        transport?.requests.filter((request) =>
          request.url.pathname.includes("/connector-installs/"),
        ),
      ).toEqual([]);
    },
  );
});

describe("ConnectorProposalLive GitHub", () => {
  it("hands connect the rendered GitHub row and starts nothing itself", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    servicesRoute = () => githubServices([]);
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
      catalogueId: "github",
    });

    expect(await screen.findByText("Connect GitHub to Personal")).toBeTruthy();
    const button = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(button);

    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    const input = connect.mock.calls[0][0];
    expect(input.environmentId).toBe(ENVIRONMENT_ID);
    expect(input.catalogueId).toBe("github");
    expect(input.row).toBe(renderedRow("github"));
    expect("github" in input.row && input.row.github.selectionVersion).toBe(
      GITHUB_SELECTION_VERSION,
    );
    expect(typeof input.githubConnected).toBe("function");
    expect(
      transport?.requests.filter((request) =>
        request.url.pathname.includes("/connector-returns"),
      ),
    ).toEqual([]);
    expectNoUrlOrReason();
  });

  it("prepares the selection frozen from the rendered row and starts once under the github-connect capability", async () => {
    servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "GitHub");

    expect(returnSteps(wire)).toEqual([
      "GET capabilities",
      "POST github/prepare",
      "POST github/start",
    ]);
    const prepare = firstCall(wire, "prepare");
    const start = firstCall(wire, "start");
    expect(prepare.path).toBe(GITHUB_RETURN_PATHS.prepare);
    expect(start.path).toBe(GITHUB_RETURN_PATHS.start);
    for (const call of [prepare, start]) {
      expect(call.headers.get(GITHUB_CAPABILITY_HEADER.name)).toBe(
        GITHUB_CAPABILITY_HEADER.value,
      );
    }
    expect(prepare.body).toMatchObject({
      purpose: "install",
      selection: githubSelection(renderedGithubRow(), "events"),
    });
    expect(start.body.attemptId).toBe(prepare.body.attemptId);
    // Only the launcher opens: the GitHub page itself never reaches the app.
    expect(card.runner.launchUrls).toEqual([LAUNCH_URL]);
    expect(screen.queryByText(/link my account/i)).toBeNull();
    expectNoVendorPage(card);
  });

  it("starts one attempt for two presses in one tick", async () => {
    servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    expect(await screen.findByText("Connect GitHub to Personal")).toBeTruthy();
    const button = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));

    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    await waitFor(() => expect(card.runner.launchUrls).toHaveLength(1));
    expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
    expect(wireCalls(wire, "prepare")).toHaveLength(1);
    expect(wireCalls(wire, "start")).toHaveLength(1);
    expect(card.runner.launchUrls).toEqual([LAUNCH_URL]);
  });

  it("refuses before the capability read when the list moved since the card rendered", async () => {
    let moved = false;
    servicesRoute = () => {
      const row = githubRow([], false);
      return jsonResponse(200, {
        connectors: [
          {
            ...row,
            github: {
              ...row.github,
              selectionVersion: moved
                ? "6".repeat(64)
                : GITHUB_SELECTION_VERSION,
            },
          },
        ],
      });
    };
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    expect(await screen.findByText("Connect GitHub to Personal")).toBeTruthy();
    const readsBefore = servicesCalls.length;
    moved = true;

    await pressConnect("GitHub");

    expect(
      await screen.findByText("The GitHub connection changed. Try again."),
    ).toBeTruthy();
    // The press read the list again, and that read refused it.
    expect(servicesCalls.length).toBeGreaterThan(readsBefore);
    expect(wire.calls).toEqual([]);
    expect(card.runner.launchUrls).toEqual([]);
    expect(card.botRefreshes()).toBe(0);
  });

  it("offers no Connect and reads no capability for the released row shape", async () => {
    servicesRoute = () =>
      jsonResponse(200, { connectors: [releasedGithubRow()] });
    const connect = vi.fn<UnifiedConnectorConnect>();
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
      catalogueId: "github",
    });

    await waitFor(() => expect(servicesCalls).toContain(ENVIRONMENT_ID));
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(connect).not.toHaveBeenCalled();
    expect(
      transport?.requests.filter((request) =>
        request.url.pathname.includes("/connector-returns"),
      ),
    ).toEqual([]);
  });

  it("refuses before any write when the deployment lacks the GitHub capability", async () => {
    servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["slack"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });

    await pressConnect("GitHub");

    expect(
      await screen.findByText(
        "Connecting is temporarily unavailable. Try again in a few minutes.",
      ),
    ).toBeTruthy();
    expect(returnSteps(wire)).toEqual(["GET capabilities"]);
    expect(card.runner.launchUrls).toEqual([]);
  });

  it("shows the update line for a start refused with 409 connector_app_update_required", async () => {
    servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["github"]);
    wire.start = () => refusalResponse(409, "connector_app_update_required");
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });

    await pressConnect("GitHub");

    expect(
      await screen.findByText("Update Traycer to connect GitHub."),
    ).toBeTruthy();
    expect(returnSteps(wire)).toEqual([
      "GET capabilities",
      "POST github/prepare",
      "POST github/start",
    ]);
    expect(card.runner.launchUrls).toEqual([]);
    expect(card.botRefreshes()).toBe(0);
  });

  it.each([
    {
      name: "a team viewer",
      directory: teamViewerDirectory,
      canEdit: true,
      viewer: false,
    },
    {
      name: "a non-editor",
      directory: proposalDirectory,
      canEdit: false,
      viewer: false,
    },
    {
      name: "a chat viewer",
      directory: proposalDirectory,
      canEdit: true,
      viewer: true,
    },
  ])(
    "offers $name no GitHub Connect, destination or picker",
    async (access) => {
      transport?.restore();
      const installed = installOwnEnvironmentTransport(
        (request) => servicesAnswer(request),
        { environments: access.directory.environments },
      );
      transport = installed;
      servicesRoute = () => githubServices([]);
      const live = renderLive({
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: vi.fn<UnifiedConnectorConnect>(),
        dismiss: vi.fn(),
        catalogueId: "github",
        canEdit: access.canEdit,
        viewer: access.viewer,
      });

      expect(await screen.findByText("GitHub")).toBeTruthy();
      await waitFor(() => expect(servicesCalls).toContain(ENVIRONMENT_ID));
      await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
      // The environment directory was read, so the card was judged on its role.
      expect(
        installed.requests.some(
          (request) => request.url.pathname === "/api/environments",
        ),
      ).toBe(true);
      expect(screen.queryByText(/Connect GitHub to/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      expect(screen.queryByText("Choose a GitHub account")).toBeNull();
    },
  );

  it("keeps the connected account out of a viewer's card", async () => {
    servicesRoute = () => githubServices([GITHUB_ACCOUNT]);
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      viewer: true,
    });

    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.getByText("GitHub")).toBeTruthy();
    expect(screen.queryByText(/octo-1/)).toBeNull();
    expect(screen.queryByText(/Connect GitHub to/)).toBeNull();
  });

  it("keeps the Focused GitHub subject catalogue-only for a viewer", async () => {
    const live = renderFocusedConnectorLive({
      canEdit: true,
      viewer: true,
      toolsStatus: "disconnected",
      catalogueId: "github",
    });

    expect(await screen.findByText("GitHub")).toBeTruthy();
    await waitFor(() => expect(servicesCalls).toContain(PERSONAL_ID));
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.queryByText(/Connect GitHub to/)).toBeNull();
    expect(screen.queryByText(/octo-1/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Choose a GitHub account")).toBeNull();
  });

  describe("picker", () => {
    it("shows the approved accounts and posts the chosen installation with the current phase", async () => {
      const { card, wire, serve } = await githubPicker(true);

      for (const name of ["candidate-1", "candidate-2", "Another account"]) {
        expect(screen.getByRole("button", { name })).toBeTruthy();
      }
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
      expect(wireCalls(wire, "redeem")).toHaveLength(1);
      expect(wireCalls(wire, "choose")).toEqual([]);

      serve([GITHUB_ACCOUNT]);
      wire.choose = () => githubConnectedResult(GITHUB_ACCOUNT);
      fireEvent.click(screen.getByRole("button", { name: "candidate-1" }));

      await waitFor(() => expect(wireCalls(wire, "choose")).toHaveLength(1));
      const choose = firstCall(wire, "choose");
      expect(choose.path).toBe(
        GITHUB_RETURN_PATHS.choose(startedAttemptId(wire)),
      );
      const { verifier, ...chosen } = choose.body;
      expect(typeof verifier).toBe("string");
      expect(chosen).toEqual({
        phaseId: PHASE_TWO,
        choice: {
          kind: "github",
          installationId: githubCandidate(1).installationId,
        },
      });
      await waitFor(() => expect(card.botRefreshes()).toBe(1));
      expect(await screen.findByText(/Connected.*octo-1/)).toBeTruthy();
      expect(screen.queryByText("Choose a GitHub account")).toBeNull();
      expectNoVendorPage(card);
    });

    it.each([true, false])(
      "offers Another account only when it is allowed (allowAnother %s)",
      async (allowAnother) => {
        const { card, wire } = await githubPicker(allowAnother);

        const another = screen.queryByRole("button", {
          name: "Another account",
        });
        expect(another !== null).toBe(allowAnother);
        if (another === null) return;

        wire.phaseId = PHASE_THREE;
        wire.choose = () => ({
          kind: "authorize",
          url: GITHUB_AUTHORIZE_URL,
          launchNonce: SECOND_NONCE,
        });
        fireEvent.click(another);

        await waitFor(() => expect(wireCalls(wire, "choose")).toHaveLength(1));
        // A failed dispatch would show the browser line instead of a second launch.
        await waitFor(() => {
          expect(
            screen.queryByText(GITHUB_CONNECT_COPY.browserFailed),
          ).toBeNull();
          expect(card.runner.launchUrls).toHaveLength(2);
        });
        expect(card.runner.launchUrls[1]).toBe(
          `https://authn.example.test${LAUNCH_PATH}#${SECOND_NONCE}`,
        );
        expect(firstCall(wire, "choose").body).toMatchObject({
          phaseId: PHASE_TWO,
          choice: { kind: "github-another" },
        });
        expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
        expect(screen.queryByText("Choose a GitHub account")).toBeNull();
        expectNoVendorPage(card);
      },
    );

    it.each(["a chat viewer", "a non-editor"])(
      "retires the picker when the card turns to %s",
      async (viewer) => {
        const { card, wire } = await githubPicker(true);

        if (viewer === "a chat viewer") card.live.makeViewer();
        else card.live.makeNonEditor();

        expect(screen.queryByText("Choose a GitHub account")).toBeNull();
        expect(
          screen.queryByRole("button", { name: "candidate-1" }),
        ).toBeNull();
        expect(wireCalls(wire, "choose")).toEqual([]);
      },
    );

    it("sends nothing from a button of an earlier phase", async () => {
      const { wire, serve } = await githubPicker(true);
      const earlier = screen.getByRole("button", { name: "candidate-1" });

      // A status read moves the attempt to a new phase with one account.
      wire.phaseId = PHASE_THREE;
      wire.status = () => githubChooseResult([githubCandidate(1)], false);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(wireCalls(wire, "status")).toHaveLength(1));
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Another account" }),
        ).toBeNull(),
      );

      fireEvent.click(earlier);
      expect(wireCalls(wire, "choose")).toEqual([]);

      serve([GITHUB_ACCOUNT]);
      wire.choose = () => githubConnectedResult(GITHUB_ACCOUNT);
      fireEvent.click(
        await screen.findByRole("button", { name: "candidate-1" }),
      );
      await waitFor(() => expect(wireCalls(wire, "choose")).toHaveLength(1));
      expect(firstCall(wire, "choose").body).toMatchObject({
        phaseId: PHASE_THREE,
      });
    });
  });

  describe("return", () => {
    it("shows Connected with the account only after a fresh read holds the committed link", async () => {
      const { card, trace } = await githubReturn({
        after: [GITHUB_ACCOUNT],
        result: githubConnectedResult(GITHUB_ACCOUNT),
        cached: null,
      });

      await waitFor(() => expect(card.botRefreshes()).toBe(1));
      expect(await screen.findByText(/Connected.*octo-1/)).toBeTruthy();
      // A list read began after the redeem answered, and settled the card.
      expect(trace.slice(trace.indexOf("redeem") + 1)).toContain("services");
      expect(screen.queryByText("Waiting for GitHub")).toBeNull();
      expect(screen.queryByText(/link my account/i)).toBeNull();
      expectNoVendorPage(card);
    });

    it("accepts a fresh account whose revision moved past the committed one", async () => {
      const { card } = await githubReturn({
        after: [githubAccount(1, { revision: 5 })],
        result: githubConnectedResult(GITHUB_ACCOUNT),
        cached: null,
      });

      await waitFor(() => expect(card.botRefreshes()).toBe(1));
      expect(await screen.findByText(/Connected.*octo-1/)).toBeTruthy();
    });

    it.each([
      {
        name: "another link",
        committed: GITHUB_ACCOUNT,
        fresh: githubAccount(1, {
          linkId: "aaaaaaaa-0000-4000-8000-000000000001",
        }),
      },
      {
        name: "another ownership generation",
        committed: GITHUB_ACCOUNT,
        fresh: githubAccount(1, {
          ownershipGeneration: "bbbbbbbb-0000-4000-8000-000000000001",
        }),
      },
      {
        name: "another install key",
        committed: GITHUB_ACCOUNT,
        fresh: githubAccount(1, { installKey: `github:${"7".repeat(64)}` }),
      },
      {
        name: "an older revision",
        committed: githubAccount(1, { revision: 3 }),
        fresh: githubAccount(1, { revision: 2 }),
      },
      {
        name: "an account still awaiting approval",
        committed: GITHUB_ACCOUNT,
        fresh: githubAccount(1, { status: "awaiting_approval" }),
      },
    ])(
      "does not connect when the fresh read holds $name",
      async ({ committed, fresh }) => {
        const { card, trace } = await githubReturn({
          after: [fresh],
          result: githubConnectedResult(committed),
          cached: null,
        });

        expect(
          await screen.findByText("The GitHub connection changed. Try again."),
        ).toBeTruthy();
        expect(trace.slice(trace.indexOf("redeem") + 1)).toContain("services");
        expect(card.botRefreshes()).toBe(0);
        expect(screen.queryByText(/Connected/)).toBeNull();
      },
    );

    it("reads the list again after the return instead of trusting a cached matching row", async () => {
      const { card, trace } = await githubReturn({
        after: [
          githubAccount(1, { linkId: "aaaaaaaa-0000-4000-8000-000000000001" }),
        ],
        result: githubConnectedResult(GITHUB_ACCOUNT),
        cached: [GITHUB_ACCOUNT],
      });

      expect(
        await screen.findByText("The GitHub connection changed. Try again."),
      ).toBeTruthy();
      expect(trace.slice(trace.indexOf("redeem") + 1)).toContain("services");
      expect(card.botRefreshes()).toBe(0);
      expect(screen.queryByText(/Connected/)).toBeNull();
    });

    it("does not connect on awaiting_approval and refreshes no bot read", async () => {
      const { card, wire } = await githubReturn({
        after: [],
        result: GITHUB_AWAITING_RESULT,
        cached: null,
      });

      await waitFor(() => expect(wireCalls(wire, "redeem")).toHaveLength(1));
      await waitFor(() =>
        expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
      );
      expect(screen.queryByText(/Connected/)).toBeNull();
      expect(card.botRefreshes()).toBe(0);
      expect(
        await screen.findByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });

    it.each([
      {
        code: "connector_access_denied",
        extra: {},
        line: "GitHub denied access.",
      },
      {
        code: "connector_state_expired",
        extra: {},
        line: "This request expired. Connect again.",
      },
      {
        code: "revision_conflict",
        extra: {},
        line: "The GitHub connection changed. Try again.",
      },
      {
        code: "github_identity_mismatch",
        extra: {},
        line: "Couldn't connect",
      },
      {
        code: "github_owner_required",
        extra: {},
        line: "Only an owner of this account on GitHub can connect it here.",
      },
    ])(
      "shows the approved line for $code without a label: $line",
      async ({ code, extra, line }) => {
        const { card } = await githubReturn({
          after: [],
          result: { kind: "refused", code, reason: null, ...extra },
          cached: null,
        });

        expect(await screen.findByText(line)).toBeTruthy();
        expect(screen.queryByText(/Connected/)).toBeNull();
        expect(card.botRefreshes()).toBe(0);
        expectNoUrlOrReason();
      },
    );

    it.each([
      {
        code: "github_identity_mismatch",
        extra: { linkedLogin: "octo-1" },
        login: "octo-1",
        line: "You're signed in to GitHub as a different user. Sign in as octo-1 and press Connect again.",
      },
      {
        code: "github_owner_required",
        extra: { accountLogin: "octo-2" },
        login: "octo-2",
        line: "Only an owner of octo-2 on GitHub can connect it here.",
      },
    ])(
      "shows the approved line for $code with its label: $line",
      async ({ code, extra, login, line }) => {
        const { card } = await githubReturn({
          after: [],
          result: { kind: "refused", code, reason: null, ...extra },
          cached: null,
        });

        expect(await screen.findByText(line)).toBeTruthy();
        expect(screen.queryByText(/Connected/)).toBeNull();
        expect(card.botRefreshes()).toBe(0);
        // The login rides only in the line, never in the cache, store or reason.
        expect(heldState(card.live.queryClient)).not.toContain(login);
        expect(JSON.stringify(card.runner.saved())).not.toContain(login);
        expectNoUrlOrReason();
      },
    );
  });
});

describe("ConnectorProposalLive while the services read fails", () => {
  const refreshServices = async (card: MountedCard): Promise<void> => {
    await act(async () => {
      await card.live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
  };

  it.each([
    {
      name: "a 5xx answer",
      fail: (): Response | Promise<Response> =>
        jsonResponse(503, { code: "server_error" }),
    },
    {
      name: "a lost response",
      fail: (): Response | Promise<Response> =>
        Promise.reject(new TypeError("network")),
    },
  ])(
    "keeps only Cancel after $name and restores the waiting controls on a good read",
    async ({ fail }) => {
      let failing = false;
      servicesRoute = () => (failing ? fail() : githubServices([]));
      const wire = newReturnsWire(["github"]);
      const card = await mountCard({
        wire,
        catalogueId: "github",
        directory: proposalDirectory,
      });
      await pressUntilWaiting(card, "GitHub");
      expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();

      failing = true;
      await refreshServices(card);

      await waitFor(() =>
        expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
      );
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(screen.getByText("Connect GitHub to Personal")).toBeTruthy();
      for (const name of ["Copy link", "Enter return code", "Refresh"]) {
        expect(screen.queryByRole("button", { name })).toBeNull();
      }
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText(/octo-/)).toBeNull();
      expect(wireCalls(wire, "cancel")).toEqual([]);
      expectNoVendorPage(card);

      failing = false;
      await refreshServices(card);

      expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    },
  );

  it("cancels once from the Cancel that stays while the read is unavailable", async () => {
    let failing = false;
    servicesRoute = () =>
      failing
        ? jsonResponse(503, { code: "server_error" })
        : githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "GitHub");
    failing = true;
    await refreshServices(card);
    await waitFor(() =>
      expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
    );
    // The waiting controls' own Cancel is gone: press the one that stays.
    const cancel = await screen.findByRole("button", { name: "Cancel" });

    act(() => {
      fireEvent.click(cancel);
      fireEvent.click(cancel);
    });

    await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
    expect(firstCall(wire, "cancel").path).toBe(
      GITHUB_RETURN_PATHS.cancel(startedAttemptId(wire)),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );
    expect(wireCalls(wire, "cancel")).toHaveLength(1);
    expect(card.botRefreshes()).toBe(0);
  });

  it("leaves no dead Cancel after a cancel the outage refused, and restores the waiting controls on a good read", async () => {
    let outage = false;
    servicesRoute = () =>
      outage ? jsonResponse(503, { code: "server_error" }) : githubServices([]);
    const wire = newReturnsWire(["github"]);
    wire.cancel = () =>
      outage
        ? jsonResponse(503, { code: "server_error" })
        : { kind: "cancelled" };
    wire.status = () =>
      outage
        ? jsonResponse(503, { code: "server_error" })
        : { kind: "waiting" };
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "GitHub");
    outage = true;
    await refreshServices(card);
    await waitFor(() =>
      expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
    );
    // The waiting controls' own Cancel is gone: press the one that stays.
    const cancel = await screen.findByRole("button", { name: "Cancel" });

    fireEvent.click(cancel);

    await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
    // The cancel and the status read that follows it are one operation: settle
    // on its idle edge, then no Cancel may be left to press.
    await waitFor(() =>
      expect(
        card.live.queryClient.isMutating({
          mutationKey: environmentMutationKeys.connectorReturn(),
        }),
      ).toBe(0),
    );
    expect(wireCalls(wire, "status")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(wireCalls(wire, "cancel")).toHaveLength(1);

    outage = false;
    await refreshServices(card);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(wireCalls(wire, "cancel")).toHaveLength(1);
    expect(card.botRefreshes()).toBe(0);
  });

  it("shows no picker, login or vendor page while the read is unavailable, and restores the picker on a good read", async () => {
    const { card, wire } = await githubPicker(true);
    servicesRoute = () => jsonResponse(503, { code: "server_error" });

    await refreshServices(card);

    await waitFor(() =>
      expect(screen.queryByText("Choose a GitHub account")).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.queryByText(/candidate-/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Another account" }),
    ).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(wireCalls(wire, "choose")).toEqual([]);
    expectNoVendorPage(card);

    servicesRoute = () => githubServices([]);
    await refreshServices(card);

    expect(await screen.findByText("Choose a GitHub account")).toBeTruthy();
    expect(screen.getByRole("button", { name: "candidate-1" })).toBeTruthy();
  });

  it.each([
    { status: 401, code: "unauthorized" },
    { status: 403, code: "environment_action_forbidden" },
    { status: 404, code: "environment_not_found" },
  ])(
    "hides every private control, including Cancel, after a $status refusal",
    async ({ status, code }) => {
      const { card, wire } = await githubPicker(true);
      servicesRoute = () => jsonResponse(status, { code });

      await refreshServices(card);

      await waitFor(() =>
        expect(screen.queryByText("Choose a GitHub account")).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByText(/candidate-/)).toBeNull();
      expect(screen.queryByText(/Waiting for/)).toBeNull();
      expect(screen.queryByText(/octo-/)).toBeNull();
      expect(wireCalls(wire, "cancel")).toEqual([]);
      expect(wireCalls(wire, "choose")).toEqual([]);
      expectNoVendorPage(card);
    },
  );
});
