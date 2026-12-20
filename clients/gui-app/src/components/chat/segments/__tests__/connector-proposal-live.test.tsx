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
  GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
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
import {
  bindUnifiedConnectorConnectRuntime,
  connectUnifiedConnectorService,
  type UnifiedConnectorConnectRuntime,
} from "@/components/settings/environment/unified-connector-connect";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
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
  GITHUB_SELECTION_VERSION,
  GITHUB_AUTHORIZE_URL,
  githubStartPath,
  githubStartAnswer,
  committedInstall,
  withHeldConnectorNotifications,
  githubAccount,
  githubRow,
  releasedGithubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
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

/** The mounted runtime opens its hand-off through `useOpenLink`. */
const openedLinks = vi.hoisted(() => ({
  open: vi.fn(() => Promise.resolve()),
}));

// The spinner has no accessible name; a marker lets the cases see which control shows it.
vi.mock("@/components/ui/agent-spinning-dots", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ui/agent-spinning-dots")
  >()),
  MutedAgentSpinner: () => <span data-testid="pending-spinner" />,
}));

vi.mock("@/lib/links/open-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/links/open-link")>()),
  useOpenLink: () => openedLinks.open,
}));

vi.mock("@/providers/use-runner-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/use-runner-host")>()),
  useRunnerHostOrNull: () => ({ signInUrl: "https://authn.example.test" }),
}));

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const HOST_ID = "host-1";
const BLOCK_ID = "block-1";
const ENVIRONMENT_ID = "env-1";
const VIEWER_ID = "user-1";
const CATALOGUE_ID = "slack";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";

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
    {
      environments: [],
    },
  );
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
  queryClient = null;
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
  /** Mounts the signed-in app's own Connect runtime, watcher included. */
  readonly mountRuntime?: boolean;
  readonly catalogueId?: string;
  readonly canEdit?: boolean;
  readonly viewer?: boolean;
  readonly hasSession?: boolean;
  readonly focusedSegment?: ToolSegment;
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
      <OwnEnvironmentAuthProvider binding={holder.binding}>
        <TriggerProposalProvider
          bot={null}
          hostId={HOST_ID}
          canEdit={shown.canEdit}
        >
          <ChatViewerContext value={shown.viewer}>
            <ChatTileSessionContext value={chatSession}>
              <TranscriptHost hostId={hostHolder.hostId}>
                {props.mountRuntime === true ? (
                  <UnifiedConnectorConnectMount />
                ) : null}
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

function focusedConnectorSegment(): ToolSegment {
  return {
    ...personSend("focused-connector-proposal", "", 1),
    toolName: "proposal",
    agentMessageSend: null,
    connectorProposal: {
      catalogueId: CATALOGUE_ID,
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

const githubTeam: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: ENVIRONMENT_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-github",
      label: "Acme",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: "acme",
    },
  ],
};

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
}): LiveRender {
  serveListed(CATALOGUE_ID, options.toolsStatus);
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
    mountRuntime: true,
    transcriptHostId: WINDOW_HOST,
    focusedSegment: focusedConnectorSegment(),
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
  expect(input.actionSnapshot).toBe(row.actionSnapshot);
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    ["discord", "Discord", "https://discord.com/oauth2/authorize"],
    ["teams", "Teams", "https://login.microsoftonline.com/common/adminconsent"],
  ])(
    "connects the offered service-only %s proposal",
    async (catalogueId, name, url) => {
      const writes: OwnEnvironmentTransportRequest[] = [];
      const actionSnapshot = { tools: null, install: null };
      servicesRoute = () =>
        jsonResponse(200, {
          connectors: [
            {
              catalogueId,
              tools: null,
              events: { status: "disconnected", installs: [] },
              actionSnapshot,
            },
          ],
        });
      transport?.restore();
      transport = installOwnEnvironmentTransport(
        (request) => {
          const services = servicesAnswer(request);
          if (services !== undefined) return services;
          if (request.method !== "POST") return undefined;
          writes.push(request);
          return jsonResponse(200, { url });
        },
        { environments: [] },
      );
      renderLive({
        catalogueId,
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: undefined,
        dismiss: vi.fn(),
        mountRuntime: true,
      });

      const button = await screen.findByRole("button", { name: "Connect" });
      expect(screen.getByText(name)).toBeTruthy();
      openedLinks.open.mockClear();
      fireEvent.click(button);
      await waitFor(() =>
        expect(openedLinks.open).toHaveBeenCalledWith(url, "auth", null),
      );
      expect(
        writes.map((request) => [request.url.pathname, request.body]),
      ).toEqual([
        [
          "/api/v3/environments/" +
            ENVIRONMENT_ID +
            "/connector-installs/" +
            catalogueId +
            "/start",
          JSON.stringify({ actionSnapshot }),
        ],
      ]);
    },
  );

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
      expect(screen.getByText("Slack")).toBeTruthy();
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
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    });

    const connector = await screen.findByTestId("connector-proposal");
    const card = connector.closest<HTMLElement>("[data-request-card]");
    if (card === null) {
      throw new Error("Focused connector request was not mounted.");
    }
    const request = within(card);
    expect(await request.findByText("Needs you")).toBeTruthy();
    expect(
      await request.findByRole("button", { name: "Connect" }),
    ).toBeTruthy();
    expect(request.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(servicesCalls).toContain(PERSONAL_ID);
  });

  it.each([
    { name: "a viewer", canEdit: true, viewer: true },
    { name: "a non-editor", canEdit: false, viewer: false },
  ])("keeps a Focused connector informational for $name", async (access) => {
    renderFocusedConnectorLive({
      canEdit: access.canEdit,
      viewer: access.viewer,
      toolsStatus: "disconnected",
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("collapses a connected Focused connector request without actions", async () => {
    renderFocusedConnectorLive({
      canEdit: true,
      viewer: false,
      toolsStatus: "connected",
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

    const button = await screen.findByRole("button", { name: "Connect" });
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(button);

    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, ENVIRONMENT_ID);
    expectNoUrlOrReason();
  });

  const SLACK_INSTALL_KEY = "99999999-9999-4999-8999-999999999999";

  /** Slack's own events, flipped to connected by `connected()`. */
  function serveSlackEvents(connected: () => boolean): void {
    servicesRoute = () =>
      jsonResponse(200, {
        connectors: [
          connected()
            ? {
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
                actionSnapshot: {
                  tools: null,
                  install: {
                    installKey: SLACK_INSTALL_KEY,
                    ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                    credentialRevision: 1,
                  },
                },
              }
            : {
                catalogueId: CATALOGUE_ID,
                tools: null,
                events: { status: "disconnected", installs: [] },
                actionSnapshot: { tools: null, install: null },
              },
        ],
      });
  }

  /** The press and its hand-off, driven through the mounted runtime's own watcher. */
  async function pressMountedConnect(input: {
    readonly connected: () => boolean;
  }): Promise<{
    readonly live: LiveRender;
    readonly botRefreshes: () => number;
    readonly focusWindow: () => void;
  }> {
    const startPath = `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/slack/start`;
    transport?.restore();
    transport = installOwnEnvironmentTransport(
      (request) => {
        const services = servicesAnswer(request);
        if (services !== undefined) return services;
        if (request.method === "POST" && request.url.pathname === startPath) {
          return jsonResponse(200, {
            url: "https://slack.com/oauth/v2/authorize?client_id=1",
          });
        }
        return undefined;
      },
      { environments: [] },
    );
    serveSlackEvents(input.connected);
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      // The mount registers the real Connect, so the card presses it.
      connect: undefined,
      dismiss: vi.fn(),
      mountRuntime: true,
    });
    const invalidate = vi.spyOn(live.queryClient, "invalidateQueries");
    const button = await screen.findByRole("button", { name: "Connect" });
    openedLinks.open.mockClear();
    fireEvent.click(button);
    await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));
    expect(openedLinks.open).toHaveBeenCalledWith(
      "https://slack.com/oauth/v2/authorize?client_id=1",
      "auth",
      null,
    );
    return {
      live,
      botRefreshes: () =>
        invalidate.mock.calls.filter((call) => {
          const key = call[0]?.queryKey;
          return Array.isArray(key) && key[0] === "bot-connector-settings";
        }).length,
      focusWindow: () => {
        act(() => {
          window.dispatchEvent(new Event("focus"));
        });
      },
    };
  }

  interface GithubWorld {
    /** The accounts the combined read answers now. */
    accounts: GithubConnectorAccount[];
    /** What the start answers; its body carries the press the card made. */
    start: (pressId: string) => Response | Promise<Response>;
    /** What a status or cancel read of that press answers. */
    press: (pressId: string, operation: string) => Response;
  }

  function jsonBody(request: OwnEnvironmentTransportRequest): unknown {
    if (typeof request.body !== "string") throw new Error("Expected JSON");
    return JSON.parse(request.body);
  }
  function pressIdOf(request: OwnEnvironmentTransportRequest): string {
    const body = jsonBody(request);
    if (typeof body !== "object" || body === null || !("pressId" in body)) {
      throw new Error("The start carried no press.");
    }
    return String(body.pressId);
  }

  function githubPosts(suffix: string): OwnEnvironmentTransportRequest[] {
    return (transport?.requests ?? []).filter(
      (request) =>
        request.method === "POST" && request.url.pathname.endsWith(suffix),
    );
  }

  function startedAnswer(pressId: string): Response {
    return jsonResponse(200, githubStartAnswer(pressId));
  }

  function install(
    pressId: string,
    kind: "pending" | "denied" | "cancelled" | "expired",
  ): Response {
    return jsonResponse(200, { pressId, purpose: "install", result: { kind } });
  }

  function committed(
    pressId: string,
    account: GithubConnectorAccount,
  ): Response {
    return jsonResponse(200, committedInstall(pressId, account));
  }

  /** The signed-in card over a native GitHub row whose accounts the test moves. */
  function mountGithubProposal(
    world: GithubWorld,
    role: "editor" | "viewer",
  ): { readonly focusWindow: () => void } {
    const directory: EnvironmentListResponseV11 = {
      environments: githubTeam.environments.map((environment) => ({
        ...environment,
        effectiveRole: role,
      })),
    };
    transport?.restore();
    transport = installOwnEnvironmentTransport(
      (request) => {
        const services = servicesAnswer(request);
        if (services !== undefined) return services;
        if (request.method === "POST") {
          const path = request.url.pathname;
          if (path === githubStartPath(ENVIRONMENT_ID)) {
            return world.start(pressIdOf(request));
          }
          const press = /\/presses\/([^/]+)\/(status|cancel)$/u.exec(path);
          if (press !== null) return world.press(press[1], press[2]);
        }
        if (request.url.pathname === "/api/environments") {
          return jsonResponse(200, { environments: directory.environments });
        }
        if (
          request.method === "GET" &&
          request.url.pathname.endsWith("/hosts")
        ) {
          return jsonResponse(200, { hosts: [] });
        }
        if (
          request.method === "GET" &&
          request.url.pathname.endsWith("/members")
        ) {
          return jsonResponse(200, { viewer: { effectiveRole: role } });
        }
        return undefined;
      },
      { environments: directory.environments },
    );
    servicesRoute = () =>
      jsonResponse(200, { connectors: [githubRow(world.accounts, false)] });
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: undefined,
      dismiss: vi.fn(),
      mountRuntime: true,
      catalogueId: "github",
    });
    openedLinks.open.mockClear();
    return {
      focusWindow: () => {
        act(() => {
          window.dispatchEvent(new Event("focus"));
        });
      },
    };
  }

  const NOT_CONNECTED = githubAccount(1, {
    status: "disconnected",
    statusReason: null,
  });

  it("offers no GitHub action on the released row shape", async () => {
    transport?.restore();
    transport = installOwnEnvironmentTransport(
      (request) => servicesAnswer(request),
      {
        environments: githubTeam.environments,
      },
    );
    servicesRoute = () =>
      jsonResponse(200, { connectors: [releasedGithubRow()] });
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: undefined,
      dismiss: vi.fn(),
      mountRuntime: true,
      catalogueId: "github",
    });

    expect(await screen.findByText("GitHub")).toBeTruthy();
    await waitFor(() => expect(servicesCalls.length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(githubPosts("/start")).toEqual([]);
  });

  it("starts one press for two quick presses and waits for GitHub", async () => {
    const release = deferred<void>();
    mountGithubProposal(
      {
        accounts: [NOT_CONNECTED],
        start: async (pressId) => {
          await release.promise;
          return startedAnswer(pressId);
        },
        press: (pressId) => install(pressId, "pending"),
      },
      "editor",
    );

    const connect = await screen.findByRole("button", { name: "Connect" });
    await withHeldConnectorNotifications(async () => {
      fireEvent.click(connect);
      await waitFor(() => expect(githubPosts("/start")).toHaveLength(1));
      fireEvent.click(connect);
      release.resolve(undefined);
      await waitFor(() => expect(queryClient?.isMutating()).toBe(0));
    });
    expect(openedLinks.open).toHaveBeenCalledTimes(1);

    expect(openedLinks.open).toHaveBeenCalledWith(
      GITHUB_AUTHORIZE_URL,
      "github-connect",
      null,
    );
    const starts = githubPosts("/start");
    expect(starts).toHaveLength(1);
    expect(starts[0].headers.get("x-traycer-host-capabilities")).toContain(
      "github-connect",
    );
    expect(pressIdOf(starts[0])).toMatch(/^[0-9a-f-]{36}$/u);
    expect(jsonBody(starts[0])).toEqual({
      origin: "app",
      selectionVersion: GITHUB_SELECTION_VERSION,
      pressId: pressIdOf(starts[0]),
      actionSnapshot: { tools: null, install: null },
    });
    expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
    // Connect stays on the card, held by native `disabled`; focus moves to the
    // waiting Refresh, and Refresh and Cancel stay usable.
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      true,
    );
    // Only the pressed Connect shows the spinner.
    expect(
      screen
        .getAllByRole("button")
        .filter(
          (button) =>
            button.querySelector('[data-testid="pending-spinner"]') !== null,
        ),
    ).toEqual([screen.getByRole("button", { name: "Connect" })]);
    const refresh = screen.getByRole("button", { name: "Refresh" });
    expect(refresh).toHaveProperty("disabled", false);
    await waitFor(() => expect(document.activeElement).toBe(refresh));
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it("keeps waiting when another editor's account connects but this press has no result", async () => {
    const world: GithubWorld = {
      accounts: [NOT_CONNECTED],
      start: (pressId) => startedAnswer(pressId),
      press: (pressId) => install(pressId, "pending"),
    };
    const page = mountGithubProposal(world, "editor");
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));

    // Someone else connects an account: the aggregate reads connected.
    world.accounts = [githubAccount(2, { status: "connected" })];
    page.focusWindow();
    await waitFor(() => expect(githubPosts("/status")).toHaveLength(1));
    await waitFor(() => expect(queryClient?.isMutating()).toBe(0));

    expect(screen.getByText("Waiting for GitHub")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(githubPosts("/start")).toHaveLength(1);
  });

  it("reports a change when the committed account is missing from the fresh read", async () => {
    const account = githubAccount(1, { status: "connected", revision: 4 });
    const world: GithubWorld = {
      accounts: [NOT_CONNECTED],
      start: (pressId) => startedAnswer(pressId),
      press: (pressId) => committed(pressId, account),
    };
    const page = mountGithubProposal(world, "editor");
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));

    // The result names revision 4, and the fresh read still shows the old row.
    page.focusWindow();
    expect(
      await screen.findByText("The GitHub connection changed. Try again."),
    ).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it("shows Connected when the fresh read holds the committed tuple", async () => {
    const account = githubAccount(1, { status: "connected", revision: 4 });
    const world: GithubWorld = {
      accounts: [NOT_CONNECTED],
      start: (pressId) => startedAnswer(pressId),
      press: (pressId) => {
        world.accounts = [account];
        return committed(pressId, account);
      },
    };
    const page = mountGithubProposal(world, "editor");
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));

    page.focusWindow();

    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.queryByText("Waiting for GitHub")).toBeNull();
  });

  it("accepts a fresh account whose revision moved past the committed one", async () => {
    const committedAccount = githubAccount(1, {
      status: "connected",
      revision: 4,
    });
    const world: GithubWorld = {
      accounts: [NOT_CONNECTED],
      start: (pressId) => startedAnswer(pressId),
      press: (pressId) => {
        world.accounts = [{ ...committedAccount, revision: 5 }];
        return committed(pressId, committedAccount);
      },
    };
    const page = mountGithubProposal(world, "editor");
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));

    page.focusWindow();

    expect(await screen.findByText("Connected")).toBeTruthy();
  });

  it.each([
    {
      field: "ownershipGeneration",
      change: { ownershipGeneration: "22222222-0000-4000-8000-0000000000aa" },
    },
    { field: "installKey", change: { installKey: `github:${"9".repeat(64)}` } },
    {
      field: "linkId",
      change: { linkId: "11111111-0000-4000-8000-0000000000aa" },
    },
  ])(
    "does not accept a fresh account with another $field",
    async ({ change }) => {
      const committedAccount = githubAccount(1, {
        status: "connected",
        revision: 4,
      });
      const world: GithubWorld = {
        accounts: [NOT_CONNECTED],
        start: (pressId) => startedAnswer(pressId),
        press: (pressId) => {
          world.accounts = [{ ...committedAccount, ...change }];
          return committed(pressId, committedAccount);
        },
      };
      const page = mountGithubProposal(world, "editor");
      fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
      await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));

      page.focusWindow();

      expect(
        await screen.findByText("The GitHub connection changed. Try again."),
      ).toBeTruthy();
    },
  );

  it("shows no line when the person cancels in the app", async () => {
    const world: GithubWorld = {
      accounts: [NOT_CONNECTED],
      start: (pressId) => startedAnswer(pressId),
      press: (pressId) => install(pressId, "cancelled"),
    };
    mountGithubProposal(world, "editor");
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
    );
    expect(githubPosts("/cancel")).toHaveLength(1);
    expect(
      screen.queryByText("Cancelled on GitHub. Nothing changed."),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it.each([
    ["denied", "GitHub denied access."],
    ["expired", "This request expired. Connect again."],
    ["cancelled", "Cancelled on GitHub. Nothing changed."],
  ] as const)(
    "says %s once and leaves the account list alone",
    async (kind, line) => {
      const world: GithubWorld = {
        accounts: [NOT_CONNECTED],
        start: (pressId) => startedAnswer(pressId),
        press: (pressId) => install(pressId, kind),
      };
      const page = mountGithubProposal(world, "editor");
      fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
      await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));

      page.focusWindow();

      expect(await screen.findByText(line)).toBeTruthy();
      expect(screen.queryByText("Waiting for GitHub")).toBeNull();
      expect(githubPosts("/start")).toHaveLength(1);
    },
  );

  it("cancels the press with its purpose and reads a late commit as the result", async () => {
    const account = githubAccount(1, { status: "connected", revision: 2 });
    const world: GithubWorld = {
      accounts: [NOT_CONNECTED],
      start: (pressId) => startedAnswer(pressId),
      press: (pressId, operation) => {
        if (operation !== "cancel") return install(pressId, "pending");
        world.accounts = [account];
        return committed(pressId, account);
      },
    };
    mountGithubProposal(world, "editor");
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => expect(openedLinks.open).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Connected")).toBeTruthy();
    const cancels = githubPosts("/cancel");
    expect(cancels).toHaveLength(1);
    expect(jsonBody(cancels[0])).toEqual({
      purpose: "install",
    });
  });

  it("shows the update line for a start refused with 409 connector_app_update_required", async () => {
    mountGithubProposal(
      {
        accounts: [NOT_CONNECTED],
        start: () =>
          jsonResponse(409, { code: "connector_app_update_required" }),
        press: (pressId) => install(pressId, "pending"),
      },
      "editor",
    );

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));

    expect(
      await screen.findByText("Update Traycer to connect GitHub."),
    ).toBeTruthy();
    expect(openedLinks.open).not.toHaveBeenCalled();
  });

  it("offers a viewer no Connect", async () => {
    mountGithubProposal(
      {
        accounts: [NOT_CONNECTED],
        start: (pressId) => startedAnswer(pressId),
        press: (pressId) => install(pressId, "pending"),
      },
      "viewer",
    );

    expect(await screen.findByText("GitHub")).toBeTruthy();
    await waitFor(() => expect(servicesCalls.length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(githubPosts("/start")).toEqual([]);
  });

  it("refreshes bot reads on the mounted watcher's return that reads Slack connected", async () => {
    let connected = false;
    const press = await pressMountedConnect({ connected: () => connected });

    // An early focus reads it disconnected: the watch holds and nothing else
    // runs.
    const readsBefore = servicesCalls.length;
    press.focusWindow();
    await waitFor(() =>
      expect(servicesCalls.length).toBeGreaterThan(readsBefore),
    );
    expect(press.botRefreshes()).toBe(0);

    connected = true;
    press.focusWindow();
    await waitFor(() => expect(press.botRefreshes()).toBe(1));

    // The watch retired on that return: a further focus reads nothing.
    const readsAfter = servicesCalls.length;
    press.focusWindow();
    await act(async () => {
      await Promise.resolve();
    });
    expect(servicesCalls.length).toBe(readsAfter);
    expect(press.botRefreshes()).toBe(1);
  });

  it("confirms nothing on a return once the card that pressed Connect is dismissed", async () => {
    let connected = false;
    const press = await pressMountedConnect({ connected: () => connected });

    press.live.dismissPrimary();
    connected = true;
    const readsBefore = servicesCalls.length;
    press.focusWindow();
    await act(async () => {
      await Promise.resolve();
    });

    // The press's own lifetime ended with its proposal: the watcher reads no
    // combined list and refreshes nothing.
    expect(servicesCalls.length).toBe(readsBefore);
    expect(press.botRefreshes()).toBe(0);
  });

  it("confirms nothing on a return once the card shows another proposal block", async () => {
    let connected = false;
    const press = await pressMountedConnect({ connected: () => connected });

    press.live.replacePrimaryBlock("block-2");
    connected = true;
    const readsBefore = servicesCalls.length;
    press.focusWindow();
    await act(async () => {
      await Promise.resolve();
    });

    expect(servicesCalls.length).toBe(readsBefore);
    expect(press.botRefreshes()).toBe(0);
  });

  it("presses a real connect through its write, its own refresh, and the return hand-off", async () => {
    if (runtime === null) throw new Error("auth runtime was not started");
    const slackStartPath = `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/slack/start`;
    const openLink = vi.fn<UnifiedConnectorConnectRuntime["openLink"]>(() =>
      Promise.resolve(),
    );
    const invalidateBotConnectorSettings =
      vi.fn<UnifiedConnectorConnectRuntime["invalidateBotConnectorSettings"]>();
    let connected = false;
    let focusListener: (() => void) | null = null;
    const watchReturn: UnifiedConnectorConnectRuntime["watchReturn"] = () => {
      focusListener = () => {
        if (!connected) return;
        focusListener = null;
        invalidateBotConnectorSettings();
      };
    };
    transport?.restore();
    transport = installOwnEnvironmentTransport(
      (request) => {
        const services = servicesAnswer(request);
        if (services !== undefined) return services;
        if (
          request.method === "POST" &&
          request.url.pathname === slackStartPath
        ) {
          return jsonResponse(200, {
            url: "https://slack.com/oauth/v2/authorize?client_id=1",
          });
        }
        return undefined;
      },
      { environments: [] },
    );
    const unbindRuntime = bindUnifiedConnectorConnectRuntime(() => ({
      cloud: () => runtime?.auth.environmentCloud() ?? null,
      openLink,
      signInUrl: null,
      teamHandle: () => null,
      stillCurrent: () => true,
      invalidate: () => undefined,
      invalidateBotConnectorSettings,
      watchReturn,
    }));
    // Slack's own events, so the press is the one start this service takes.
    servicesRoute = () =>
      jsonResponse(200, {
        connectors: [
          {
            catalogueId: CATALOGUE_ID,
            tools: null,
            events: { status: "disconnected", installs: [] },
            actionSnapshot: { tools: null, install: null },
          },
        ],
      });

    try {
      renderLive({
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: (input) => connectUnifiedConnectorService(input),
        dismiss: vi.fn(),
      });

      const button = await screen.findByRole("button", { name: "Connect" });
      fireEvent.click(button);

      await waitFor(() => expect(openLink).toHaveBeenCalledTimes(1));
      expect(openLink).toHaveBeenCalledWith(
        "https://slack.com/oauth/v2/authorize?client_id=1",
        "auth",
      );
      // The press's own refresh must not surface as a refusal.
      expectNoUrlOrReason();
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
          "disabled",
          false,
        );
      });

      // An early focus still reads it disconnected: the wait holds, and the
      // bot settings refresh does not run yet.
      act(() => {
        focusListener?.();
      });
      expect(invalidateBotConnectorSettings).not.toHaveBeenCalled();

      // The completing focus, once it reads connected, ends the wait.
      connected = true;
      act(() => {
        focusListener?.();
      });
      expect(invalidateBotConnectorSettings).toHaveBeenCalledTimes(1);
    } finally {
      unbindRuntime();
    }
  });

  it("does not connect when the rendered list no longer has the catalogue row", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    const button = await screen.findByRole("button", { name: "Connect" });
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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

    const button = await screen.findByRole("button", { name: "Connect" });
    const signedIn = runtime;
    if (signedIn === null) throw new Error("auth runtime was not started");
    const era = signedIn.auth.currentAuthEra();
    signedIn.auth.currentAuthEra = () => ({
      identity: era.identity,
      credentialGeneration: era.credentialGeneration + 1,
    });
    fireEvent.click(button);

    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    });
    expect(servicesCalls).toEqual([ENVIRONMENT_ID]);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.getByText("Slack")).toBeTruthy();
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

    const buttons = await screen.findAllByRole("button", { name: "Connect" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.unmountPrimary();
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    const readsAtRefusal = servicesCalls.length;

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    });
    expect(servicesCalls).toHaveLength(readsAtRefusal);
    expect(screen.getByText("Slack")).toBeTruthy();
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();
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

    await screen.findByRole("button", { name: "Connect" });
    phase = "held";
    void live.queryClient
      .refetchQueries({ queryKey: scopeKey() })
      .catch(() => undefined);
    await waitFor(() => {
      expect(servicesCalls).toHaveLength(2);
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();

    await act(async () => {
      rotated.resolve(jsonListed(CATALOGUE_ID, "disconnected"));
      await rotated.promise;
    });
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();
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
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    });
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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

    const button = await screen.findByRole("button", { name: "Connect" });
    bumpCachedServicesSequence(live.queryClient);
    fireEvent.click(button);

    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Connect" })).toBe(button);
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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
      expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
        "disabled",
        false,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => {
      expect(calls).toBe(1);
    });
    const readsAtPress = servicesCalls.length;
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-next-token");
    });
    await waitFor(() => {
      expect(servicesCalls.length).toBeGreaterThan(readsAtPress);
      expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    });

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
        "disabled",
        false,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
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

    const button = await screen.findByRole("button", { name: "Connect" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Connect" })).toBe(button);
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

    const button = await screen.findByRole("button", { name: "Connect" });
    expect(button).toHaveProperty("disabled", true);

    const older = vi.fn<UnifiedConnectorConnect>();
    const newer = vi.fn<UnifiedConnectorConnect>();
    let unregisterOlder: () => void = () => undefined;
    let unregisterNewer: () => void = () => undefined;
    act(() => {
      unregisterOlder = registerUnifiedConnectorConnect(older);
    });
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      false,
    );

    act(() => {
      unregisterNewer = registerUnifiedConnectorConnect(newer);
    });
    act(() => {
      unregisterOlder();
    });
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => {
      expect(newer).toHaveBeenCalledTimes(1);
    });
    expect(older).not.toHaveBeenCalled();
    expectConnectArguments(newer.mock.calls, ENVIRONMENT_ID);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
        "disabled",
        false,
      );
    });
    act(() => {
      unregisterNewer();
    });
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();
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
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();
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
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();

    await act(async () => {
      held.resolve(jsonResponse(403, { code: "environment_action_forbidden" }));
      await older;
    });
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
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
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();

    await act(async () => {
      held.resolve(jsonResponse(401, { code: "unauthorized" }));
      await held.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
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

    const button = await screen.findByRole("button", { name: "Connect" });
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await held.entered();
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await held.entered();
    live.dismissPrimary();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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

    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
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

    const button = await screen.findByRole("button", { name: "Connect" });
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expectNoUrlOrReason();
  });
});
