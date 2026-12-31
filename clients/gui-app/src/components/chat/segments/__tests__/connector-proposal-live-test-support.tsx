import type { ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type {
  EnvironmentConnectorsResponse,
  GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import type { RenderProposalRequest } from "@/components/chat/segments/request-shell";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  RunnerHostScope,
  TranscriptHost,
} from "./connector-proposal-live-hosts-test-support";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ProposedRepository } from "@/components/chat/segments/github-repository-proposal";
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
import type { LinkKind } from "@/lib/links/link-kind";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { MessageSegment, ToolSegment } from "@/stores/composer/chat-store";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  githubAccount,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { retireSignedOutConnections } from "@/components/settings/environment/connector-return-broker";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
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

const openedLinks = vi.hoisted(
  (): Array<{ readonly url: string; readonly kind: LinkKind }> => [],
);

// The mounted runtime only opens a link to take a team's page; no tile is needed.
vi.mock("@/lib/links/open-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/links/open-link")>()),
  useOpenLink: () => (url: string, kind: LinkKind) => {
    openedLinks.push({ url, kind });
    return harness.openLink(url);
  },
}));

export const EPIC_ID = "epic-1";
export const CHAT_ID = "chat-1";
export const HOST_ID = "host-1";
const BLOCK_ID = "block-1";
// The environment the shared GitHub wire paths and fixtures are written for.
export const ENVIRONMENT_ID = "env-a";
export const VIEWER_ID = "user-1";
export const CATALOGUE_ID = "slack";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";
export const proposalDirectory: EnvironmentListResponseV11 = {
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

export const ENVIRONMENT_QUERY = {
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

interface LiveHarness {
  queryClient: QueryClient | null;
  runtime: OwnEnvironmentAuthRuntime | null;
  transport: OwnEnvironmentTransport | null;
  servicesCalls: string[];
  readonly openedLinks: Array<{
    readonly url: string;
    readonly kind: LinkKind;
  }>;
  servicesRoute: (
    environmentId: string,
    nth: number,
  ) => Response | Promise<Response> | undefined;
  openLink: (url: string) => Promise<void>;
}

/** The state a test file assigns, one object so importers can write it. */
export const harness: LiveHarness = {
  queryClient: null,
  runtime: null,
  transport: null,
  servicesCalls: [],
  openedLinks,
  servicesRoute: () => undefined,
  openLink: () => Promise.resolve(),
};

let previousAuth: AuthSnapshot | null = null;
let focusedConnectRegistration: (() => void) | null = null;

function releaseRegistration(): void {
  const unregister = registerUnifiedConnectorConnect(() => undefined);
  unregister();
}

export function installLiveHarness(): void {
  beforeEach(async () => {
    releaseRegistration();
    openedLinks.length = 0;
    harness.servicesCalls = [];
    harness.servicesRoute = () => undefined;
    const state = useAuthStore.getState();
    previousAuth = {
      status: state.status,
      contextMetadata: state.contextMetadata,
      profile: state.profile,
      shareableTeams: state.shareableTeams,
    };
    harness.transport = installOwnEnvironmentTransport(
      (request) => servicesAnswer(request),
      { environments: proposalDirectory.environments },
    );
    harness.runtime = createOwnEnvironmentAuthRuntime();
    await signInOwnEnvironment(harness.runtime);
  });

  afterEach(() => {
    cleanup();
    // Attempts outlive their mount, so the sign-in ends before they are retired.
    act(() => useAuthStore.setState({ status: "unverified" }));
    retireSignedOutConnections();
    harness.queryClient?.clear();
    harness.queryClient = null;
    focusedConnectRegistration?.();
    focusedConnectRegistration = null;
    releaseRegistration();
    harness.transport?.restore();
    harness.transport = null;
    harness.runtime?.dispose();
    harness.runtime = null;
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
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

export function deferred<T>(): Deferred<T> {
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

export function servicesAnswer(
  request: OwnEnvironmentTransportRequest,
): Response | Promise<Response> | undefined {
  if (request.method !== "GET") return undefined;
  if (!request.url.pathname.endsWith("/connector-services")) return undefined;
  const environmentId = request.url.pathname.split("/")[4] ?? "";
  harness.servicesCalls.push(environmentId);
  return harness.servicesRoute(environmentId, harness.servicesCalls.length);
}

export function endOriginSignIn(): void {
  if (harness.runtime === null) throw new Error("auth runtime was not started");
  const auth = harness.runtime.auth;
  const current = auth.environmentCloud.bind(auth);
  auth.environmentCloud = () => {
    const cloud = current();
    return { ...cloud, onOriginSignIn: () => false };
  };
}

const UPDATED_AT = "2026-01-01T00:00:00.000Z";

export function listed(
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

export function jsonListed(
  catalogueId: string,
  toolsStatus: "connected" | "disconnected",
): Response {
  return jsonResponse(200, listed(catalogueId, toolsStatus));
}

export function serveListed(
  catalogueId: string,
  toolsStatus: "connected" | "disconnected",
): void {
  harness.servicesRoute = () => jsonListed(catalogueId, toolsStatus);
}

export function heldBody(
  gate: Deferred<EnvironmentConnectorsResponse>,
): Promise<Response> {
  return gate.promise.then((body) => jsonResponse(200, body));
}

export interface LiveRender {
  readonly queryClient: QueryClient;
  rebind(binding: HostRuntimeBinding<HostRpcRegistry>): void;
  moveHost(hostId: string): void;
  dismissPrimary(): void;
  reopenPrimary(): void;
  makeViewer(): void;
  makeNonEditor(): void;
  replacePrimaryBlock(blockId: string): void;
  unmount(): void;
  unmountPrimary(): void;
  mountPrimary(): void;
}

export function renderLive(props: {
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
  readonly repository?: ProposedRepository;
  readonly canEdit?: boolean;
  /** Whether the chat takes messages; what the person may edit unless given. */
  readonly canWrite?: boolean;
  /** Whether "Not now" is theirs; what the person may edit unless given. */
  readonly canDismissConnect?: boolean;
  readonly viewer?: boolean;
  readonly hasSession?: boolean;
  readonly focusedSegment?: ToolSegment;
  /** Mounts the signed-in app's own Connect runtime over this runner. */
  readonly runner?: IRunnerHost;
  /** The bot whose conversation this is; absent is a chat without one. */
  readonly bot?: ConnectorBotKey;
  readonly dismissed?: boolean;
  readonly place?: ConnectorProposalStamp["place"];
  /** Draws the card as a bot's conversation does. */
  readonly renderRequest?: RenderProposalRequest;
  /** Providers a card needs beyond the harness's own. */
  readonly around?: (tree: ReactNode) => ReactNode;
}): LiveRender {
  if (harness.runtime === null) throw new Error("auth runtime was not started");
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
  harness.queryClient = client;
  const holder: { binding: HostRuntimeBinding<HostRpcRegistry> } = {
    binding: props.binding ?? harness.runtime.binding,
  };
  const hostHolder: { hostId: string | undefined } = {
    hostId: props.transcriptHostId,
  };
  const shown = {
    primary: true,
    primaryBlockId: props.blockId ?? BLOCK_ID,
    primaryDismissed: props.dismissed ?? false,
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
      repository={props.repository}
      place={props.place}
      environmentResolver={props.environmentResolver}
      connect={props.connect}
      dismiss={props.dismiss}
      renderRequest={props.renderRequest}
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
            bot={props.bot ?? null}
            hostId={HOST_ID}
            canEdit={shown.canEdit}
            canWrite={props.canWrite ?? shown.canEdit}
            canDismissConnect={props.canDismissConnect ?? shown.canEdit}
          >
            <ChatViewerContext value={shown.viewer}>
              <ChatTileSessionContext value={chatSession}>
                <TranscriptHost chatId={CHAT_ID} hostId={hostHolder.hostId}>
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
  const whole = (): ReactNode =>
    props.around === undefined ? tree() : props.around(tree());
  const rendered = render(whole());
  return {
    queryClient: client,
    rebind(binding: HostRuntimeBinding<HostRpcRegistry>): void {
      holder.binding = binding;
      rendered.rerender(whole());
    },
    moveHost(hostId: string): void {
      hostHolder.hostId = hostId;
      rendered.rerender(whole());
    },
    dismissPrimary(): void {
      shown.primaryDismissed = true;
      rendered.rerender(whole());
    },
    reopenPrimary(): void {
      shown.primaryDismissed = false;
      rendered.rerender(whole());
    },
    makeViewer(): void {
      shown.viewer = true;
      rendered.rerender(whole());
    },
    makeNonEditor(): void {
      shown.canEdit = false;
      rendered.rerender(whole());
    },
    replacePrimaryBlock(blockId: string): void {
      shown.primaryBlockId = blockId;
      rendered.rerender(whole());
    },
    unmount(): void {
      rendered.unmount();
    },
    unmountPrimary(): void {
      shown.primary = false;
      rendered.rerender(whole());
    },
    mountPrimary(): void {
      shown.primary = true;
      rendered.rerender(whole());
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

export function focusedRepositorySegment(
  repository: ProposedRepository,
  dismissed: boolean,
): ToolSegment {
  return {
    ...personSend("focused-repository-proposal", "", 1),
    toolName: "proposal",
    agentMessageSend: null,
    connectorProposal: {
      catalogueId: "github",
      reason: "Read the billing repository.",
      dismissed,
      repository,
    },
  };
}

export function environmentAnswer(
  environmentId: string,
): ProposalEnvironmentResolver {
  return {
    resolve: () => Promise.resolve({ kind: "environment", environmentId }),
  };
}

export const PERSONAL_ID = "env-personal";
const TEAM_A_ID = "env-team-a";
export const TEAM_B_ID = "env-team-b";

export const windowHost = authnHostRowFixture({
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

export const personalDirectory: EnvironmentListResponseV11 = {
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

export const teamDirectory: EnvironmentListResponseV11 = {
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

export function serveDirectory(
  directory: EnvironmentListResponseV11,
  route: (url: URL, method: string) => Response | Promise<Response> | undefined,
): void {
  harness.transport?.restore();
  harness.transport = installOwnEnvironmentTransport(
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

export function placementBinding(
  handlers: MockHandlerMap<HostRpcRegistry>,
  methods: readonly string[],
): HostRuntimeBinding<HostRpcRegistry> {
  if (harness.runtime === null) throw new Error("auth runtime was not started");
  const built = buildEnvironmentClient({ hostId: WINDOW_HOST, handlers });
  recordNegotiatedHostMethods(WINDOW_HOST, methods);
  return {
    ...harness.runtime.binding,
    hostClient: built.spine,
    hostId: WINDOW_HOST,
  };
}

export function renderFocusedConnectorLive(options: {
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
    harness.servicesRoute = () => githubServices([githubAccount(1, {})]);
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

export function expectConnectArguments(
  calls: ReadonlyArray<readonly [UnifiedConnectorConnectInput]>,
  environmentId: string,
): void {
  const input = calls[0][0];
  expect(input.environmentId).toBe(environmentId);
  expect(input.catalogueId).toBe(CATALOGUE_ID);
  expect(typeof input.current).toBe("function");
  const client = harness.queryClient;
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

export function holdConnect(environmentId: string): HeldConnect {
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

/** The card's Connect, once it can be pressed: until its reads are in it waits. */
export function pressableConnect(): Promise<HTMLButtonElement> {
  return waitFor(() => {
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: /^Connect/,
    });
    expect(button.disabled).toBe(false);
    return button;
  });
}

/** While a read is out the card has its Connect, and nobody can press it. */
export function expectConnectWaits(): void {
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: /^Connect/ })
      .disabled,
  ).toBe(true);
}

/** The card has the environment and may not read its services: no Connect. */
export async function expectConnectGone(): Promise<void> {
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull(),
  );
}

export function expectNoUrlOrReason(): void {
  expect(document.body.textContent).not.toMatch(/https?:\/\//);
  expect(document.body.textContent).not.toMatch(/reason/i);
}

export async function settleResolver(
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

export function scopeKey() {
  return connectorServicesScopeKey(ENVIRONMENT_ID, VIEWER_ID);
}

export function mountedServicesQuery(client: QueryClient) {
  const found = client.getQueryCache().findAll({ queryKey: scopeKey() });
  if (found.length !== 1) throw new Error("expected one services query");
  return found[0];
}

export function observedServicesQuery(client: QueryClient) {
  const observed = client
    .getQueryCache()
    .findAll({ queryKey: scopeKey() })
    .filter((query) => query.getObserversCount() > 0);
  if (observed.length !== 1) {
    throw new Error("expected one observed services query");
  }
  return observed[0];
}

export function readRefusalKind(error: unknown): string {
  if (!(error instanceof EnvironmentCloudError)) {
    throw new Error("expected a connector read error");
  }
  return error.kind;
}

export function githubServices(
  accounts: readonly GithubConnectorAccount[],
): Response {
  return jsonResponse(200, { connectors: [githubRow(accounts, false)] });
}
