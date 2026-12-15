import "../../../../__tests__/test-browser-apis";
import { useSecretGrantRequestsReader } from "@/hooks/notifications/use-secret-grant-requests-reader";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
  type AnyRouter,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { SandboxSecretsCapabilitiesResponse } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type {
  GrantRequestDetailResult,
  GrantRequestResolveResult,
  PendingGrantRequestsResult,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import type {
  SandboxGrantRequestDetailResponse,
  SandboxGrantRequestResolveRequest,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { NeedsYouItem } from "@/components/notifications/needs-you-item";
import { NotificationRow } from "@/components/notifications/notification-row";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import { AuthService } from "@/lib/auth/auth-service";
import {
  hostRpcRegistry,
  HostRuntimeContext,
  HostRuntimeProvider,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import { resetSecretRequestSharedState } from "@/lib/sandboxes/secret-request-state";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { __resetNotificationsStoreForTests } from "@/stores/notifications/notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useMergedNotificationRow } from "@/stores/notifications/merged-notifications";
import {
  resetSecretGrantRequestsStore,
  useSecretGrantRequestsStore,
} from "@/stores/notifications/secret-grant-requests-store";

const AUTHN_BASE_URL = "http://localhost:5005";
const VALIDATION_URL = `${AUTHN_BASE_URL}/api/v3/user/negotiated`;

const USER_ID = "user-inbox-1";
const TEAM_ID = "99999999-9999-4999-8999-999999999999";
const TEAM_ENV_ID = "env-team-1";
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const SANDBOX_HOST_ID = "22222222-2222-4222-8222-222222222222";

const LOCAL_HOST_SNAPSHOT: LocalHostSnapshot = {
  hostId: mockLocalHostEntry.hostId,
  websocketUrl: mockLocalHostEntry.websocketUrl ?? "ws://127.0.0.1:4917/rpc",
  version: mockLocalHostEntry.version ?? "0.0.0-mock",
  pid: 4343,
  systemHostName: "mock-mac",
  displayName: mockLocalHostEntry.label,
  availability: "available",
};
const SECRET_ID = "33333333-3333-4333-8333-333333333333";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";

const PROFILE_RESPONSE = {
  user: {
    id: USER_ID,
    name: "Test User",
    providerId: "gh-1",
    providerHandle: "test-user",
    providerType: "GITHUB",
    email: "test@example.com",
    avatarUrl: null,
    activatedAt: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    lastSeenAt: null,
    privacyMode: false,
    isLearningEnabled: true,
  },
  userSubscription: {
    id: "sub-1",
    userID: USER_ID,
    orgID: null,
    teamID: null,
    customerId: "cus-1",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    subscriptionExpiry: null,
    trialEndsAt: null,
    subscriptionStatus: "FREE",
    hasPaymentMethod: false,
    isInTrial: false,
    rechargeRateSeconds: 0,
  },
  teamSubscriptions: [],
  payAsYouGoUsage: { allowPayAsYouGo: false },
};

function makeCanonicalDetail(
  overrides: Partial<SandboxGrantRequestDetailResponse>,
): SandboxGrantRequestDetailResponse {
  return {
    requestId: REQUEST_ID,
    environmentId: TEAM_ENV_ID,
    environmentKind: "team",
    teamName: "Acme",
    hostId: SANDBOX_HOST_ID,
    hostName: "build-box",
    destinationHost: "api.acme.test",
    port: 443,
    protocol: "https",
    canDecide: true,
    redacted: false,
    reason: "Call Acme API",
    origin: {
      agentId: "agent-1",
      epicId: "epic-1",
      chatId: "chat-1",
      taskRef: "Fix checkout builds",
      requesterDisplayName: "Deploy agent",
    },
    linkedSecret: null,
    candidates: [
      {
        secretId: SECRET_ID,
        name: "ACME_KEY",
        versionId: VERSION_ID,
        kind: "api_key",
        protocol: "https",
        port: 443,
        accessMode: "scoped",
        accessRevision: 1,
        eligibility: "compatible_scoped",
        hosts: [],
        patterns: ["api.acme.test"],
        heldBy: [],
        hasBroaderDestinations: false,
      },
    ],
    github: null,
    status: "pending",
    resolutionKind: null,
    decidedBy: null,
    decidedAt: null,
    createdAt: 2_000,
    expiresAt: 9_999_999_999_999,
    permittedActions: ["choose", "create-and-link", "decline"],
    revision: "rev-1",
    ...overrides,
  };
}

function makeHostSecretGrantEntry(overrides: {
  readonly id?: string;
  readonly resolvedAt?: number | null;
  readonly readAt?: number | null;
  readonly decision?: string;
  readonly decidedBy?: string;
  readonly withoutChat?: boolean;
}): Extract<
  HostNotificationFeedEntry,
  { readonly kind: "secret.grant.requested" }
> {
  return {
    id: overrides.id ?? "secret-entry-1",
    updatedAt: 2_000,
    readAt: overrides.readAt ?? null,
    kind: "secret.grant.requested",
    sourceRef: REQUEST_ID,
    severity: (overrides.resolvedAt ?? null) === null ? "needs_action" : "info",
    outcome: null,
    resolvedAt: overrides.resolvedAt ?? null,
    epicId: overrides.withoutChat === true ? null : "epic-1",
    chatId: overrides.withoutChat === true ? null : "chat-1",
    payload: {
      kind: "secret_grant_request",
      requestId: REQUEST_ID,
      hostId: SANDBOX_HOST_ID,
      secretName: null,
      destination: "api.acme.test",
      port: 443,
      protocol: "https",
      reason: "Call Acme API",
      sandboxName: "build-box",
      environmentId: TEAM_ENV_ID,
      teamName: "Acme",
      ...(overrides.withoutChat === true
        ? {}
        : { epicId: "epic-1", chatId: "chat-1" }),
      taskTitle: "Fix checkout builds",
      chatTitle: "Deploy agent",
      ...(overrides.decision === undefined
        ? {}
        : { decision: overrides.decision }),
      ...(overrides.decidedBy === undefined
        ? {}
        : { decidedBy: overrides.decidedBy }),
    },
  };
}

function makeApprovalNotificationEntry(): HostNotificationFeedEntry {
  return {
    id: "approval-entry-1",
    updatedAt: 3_000,
    readAt: null,
    kind: "approval.requested",
    sourceRef: "approval-1",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "approval",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Deploy agent",
      taskTitle: "Fix checkout builds",
      approvalId: "approval-1",
    },
  };
}

function makeLocalRequestOpenedEntry(): HostNotificationFeedEntry {
  return {
    id: "local-req-1",
    updatedAt: 1_500,
    readAt: null,
    kind: "request.opened",
    sourceRef: "req-local-secret",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "agent_request",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Deploy agent",
      taskTitle: "Fix checkout builds",
      requestId: "req-local-secret",
      requestKind: "secret",
    },
  };
}

interface Harness {
  readonly queryClient: QueryClient;
  readonly runnerHost: MockRunnerHost;
  readonly auth: AuthService;
  readonly fetchDetailMock: Mock<
    (
      bearerToken: string,
      environmentId: string | null,
      requestId: string,
    ) => Promise<GrantRequestDetailResult>
  >;
  readonly resolveRequestMock: Mock<
    (
      bearerToken: string,
      environmentId: string | null,
      requestId: string,
      body: SandboxGrantRequestResolveRequest,
    ) => Promise<GrantRequestResolveResult>
  >;
  readonly listPendingMock: Mock<
    (
      bearerToken: string,
      environmentId: string | null,
    ) => Promise<PendingGrantRequestsResult>
  >;
}

const activeServices: AuthService[] = [];
const activeQueryClients: QueryClient[] = [];
let originalFetch: typeof globalThis.fetch | null = null;

function installValidationFetch(): void {
  originalFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (input: unknown): Promise<Response> => {
      if (String(input) === VALIDATION_URL) {
        return Promise.resolve(
          new Response(JSON.stringify(PROFILE_RESPONSE), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "x-traycer-user-record-version": "2.0",
            },
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  });
}

async function createHarness(): Promise<Harness> {
  installValidationFetch();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: AUTHN_BASE_URL,
    localHost: LOCAL_HOST_SNAPSHOT,
    hosts: [mockLocalHostEntry],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: true,
    traycerCli: undefined,
  });

  const fetchDetailMock = vi.fn<
    (
      bearerToken: string,
      environmentId: string | null,
      requestId: string,
    ) => Promise<GrantRequestDetailResult>
  >(() =>
    Promise.resolve({
      kind: "ok",
      detail: makeCanonicalDetail({}),
    }),
  );

  const resolveRequestMock = vi.fn<
    (
      bearerToken: string,
      environmentId: string | null,
      requestId: string,
      body: SandboxGrantRequestResolveRequest,
    ) => Promise<GrantRequestResolveResult>
  >(() =>
    Promise.resolve({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          status: "declined",
          resolutionKind: "declined",
          decidedBy: "Test User",
          decidedAt: 5_000,
          permittedActions: [],
        }),
      },
    }),
  );

  const listPendingMock = vi.fn<
    (
      bearerToken: string,
      environmentId: string | null,
    ) => Promise<PendingGrantRequestsResult>
  >(() =>
    Promise.resolve({
      kind: "ok",
      body: {
        version: 2,
        canDecide: true,
        requests: [],
      },
    }),
  );

  vi.spyOn(runnerHost, "fetchGrantRequestDetail").mockImplementation(
    fetchDetailMock,
  );
  vi.spyOn(runnerHost, "resolveGrantRequest").mockImplementation(
    resolveRequestMock,
  );
  vi.spyOn(runnerHost, "listPendingGrantRequests").mockImplementation(
    listPendingMock,
  );
  vi.spyOn(runnerHost, "listEnvironments").mockResolvedValue({
    kind: "ok",
    list: {
      environments: [
        {
          environmentId: TEAM_ENV_ID,
          ownerKind: "organization",
          ownerId: TEAM_ID,
          roomId: "room-team-1",
          label: "Acme",
        },
      ],
    },
  });

  Object.defineProperty(runnerHost, "environmentTransport", {
    configurable: true,
    writable: true,
    value: (): Promise<EnvironmentTransportAnswer> =>
      Promise.resolve({
        status: 200,
        text: JSON.stringify(SUPPORTED_CAPABILITIES),
      }),
  });
  const auth = new AuthService({ runnerHost });
  activeServices.push(auth);
  await runnerHost.tokenStore.signIn(
    { token: "user-1-token", refreshToken: "user-1-refresh" },
    { id: USER_ID, email: "test@example.com", name: "Test User" },
  );
  await auth.start();
  await waitFor(() => {
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, queryKeyHashFn: hashAppQueryKey },
      mutations: { retry: false },
    },
  });
  activeQueryClients.push(queryClient);

  return {
    queryClient,
    runnerHost,
    auth,
    fetchDetailMock,
    resolveRequestMock,
    listPendingMock,
  };
}

function SignedInBinding(props: {
  readonly auth: AuthService;
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  if (binding === null) {
    throw new Error("expected host runtime binding");
  }
  return (
    <HostRuntimeContext.Provider value={{ ...binding, auth: props.auth }}>
      {props.children}
    </HostRuntimeContext.Provider>
  );
}

function HarnessProvider(props: {
  readonly harness: Harness;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <RunnerHostProvider runnerHost={props.harness.runnerHost}>
      <QueryClientProvider client={props.harness.queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={(args) =>
            new MockHostMessenger<HostRpcRegistry>({
              registry: args.registry,
              requestId: () => "req-test",
              handlers: {},
            })
          }
          invalidator={null}
          requestId={null}
          remoteFetcher={() =>
            Promise.resolve({ kind: "hosts", entries: [mockLocalHostEntry] })
          }
          fallback={null}
        >
          <SignedInBinding auth={props.harness.auth}>
            {props.children}
          </SignedInBinding>
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>
  );
}

function applyHostSnapshot(
  entries: ReadonlyArray<HostNotificationFeedEntry>,
): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: {
      entries: entries.filter(
        (entry) =>
          entry.readAt === null &&
          (entry.severity === "needs_action" || entry.severity === "failure"),
      ),
      nextCursor: null,
    },
    recent: { entries, nextCursor: null },
    summary: {
      unreadCount: entries.filter((entry) => entry.readAt === null).length,
      attentionCount: entries.filter(
        (entry) =>
          entry.readAt === null &&
          (entry.severity === "needs_action" || entry.severity === "failure"),
      ).length,
    },
  });
}

interface TargetCapture {
  epicId: string | null;
  tabId: string | null;
}

function PopoverShell(props: {
  readonly variant: "center" | "inbox";
  readonly onNavigate: () => void;
}): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <NotificationsPopover
      variant={props.variant}
      onNavigate={props.onNavigate}
      headingRef={headingRef}
      shellRef={shellRef}
      shellStyle={{}}
      onFilterMenuOpenChange={() => undefined}
    />
  );
}

function buildContentRouter(input: {
  readonly content: () => ReactNode;
  readonly capture: TargetCapture;
}): AnyRouter {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        {input.content()}
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "epics/$epicId/$tabId",
    component: function EpicCaptureRoute() {
      const location = useRouterState({ select: (state) => state.location });
      const parts = location.pathname.split("/");
      input.capture.epicId = parts[2] ?? null;
      input.capture.tabId = parts[3] ?? null;
      return <div data-testid="epic-route">{location.pathname}</div>;
    },
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

const SUPPORTED_CAPABILITIES: SandboxSecretsCapabilitiesResponse = {
  version: 2,
  canWrite: true,
  values: true,
  scopedAccess: true,
  domainPatterns: true,
  requestResolve: true,
  githubConfigured: false,
  environmentSecrets: true,
  networkPolicy: null,
  rules: [],
};

function SecretGrantRequestsReaderMount(): ReactNode {
  useSecretGrantRequestsReader();
  return null;
}

function buildPopoverRouter(input: {
  readonly variant: "center" | "inbox";
  readonly capture: TargetCapture;
  readonly onNavigate: () => void;
}): AnyRouter {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <SecretGrantRequestsReaderMount />
        <PopoverShell variant={input.variant} onNavigate={input.onNavigate} />
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "epics/$epicId/$tabId",
    component: function EpicCaptureRoute() {
      const location = useRouterState({ select: (state) => state.location });
      const parts = location.pathname.split("/");
      input.capture.epicId = parts[2] ?? null;
      input.capture.tabId = parts[3] ?? null;
      return <div data-testid="epic-route">{location.pathname}</div>;
    },
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  __resetNotificationsStoreForTests();
  __resetHostNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  useCloudNotificationsStore.getState().reset();
  useNotificationsPopoverStore.getState().resetFilters();
  useNotificationsPopoverStore.getState().setOpen(true);
  useEpicCanvasStore.setState({
    tabsById: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
  });
  resetSecretRequestSharedState();
  resetSecretGrantRequestsStore();
});

afterEach(() => {
  cleanup();
  __resetTabNavigationControllerForTesting();
  __resetNotificationsStoreForTests();
  __resetHostNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  useCloudNotificationsStore.getState().reset();
  useNotificationsPopoverStore.getState().setOpen(false);
  resetSecretRequestSharedState();
  resetSecretGrantRequestsStore();
  while (activeQueryClients.length > 0) {
    activeQueryClients.pop()?.clear();
  }
  while (activeServices.length > 0) {
    activeServices.pop()?.dispose();
  }
  useAuthStore.getState().setSignedOut();
  if (originalFetch !== null) {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
    originalFetch = null;
  }
  vi.restoreAllMocks();
});

describe("NotificationRow + SecretGrantRequestCard real integration", () => {
  it("enforces single heading/timestamp chrome, independent Open chat, keyboard non-activation, and usable card controls", async () => {
    const harness = await createHarness();
    const onActivate = vi.fn();
    const onAcknowledge = vi.fn();
    applyHostSnapshot([makeHostSecretGrantEntry({})]);

    render(
      <HarnessProvider harness={harness}>
        <ul>
          <NotificationRow
            feedId="host:secret-entry-1"
            highlightRelocation={false}
            onActivate={onActivate}
            onAcknowledge={onAcknowledge}
            virtual={undefined}
          />
        </ul>
      </HarnessProvider>,
    );

    const entry = await screen.findByTestId("notification-entry");
    const chooseButton = await within(entry).findByTestId(
      "secret-grant-request-choose",
    );

    expect(within(entry).queryByTestId("notification-title")).toBeNull();
    expect(within(entry).queryByTestId("notification-body")).toBeNull();
    expect(within(entry).queryByTestId("notification-timestamp")).toBeNull();
    expect(
      within(entry).getAllByTestId("secret-grant-request-origin"),
    ).toHaveLength(1);
    expect(
      within(entry).getAllByTestId("secret-grant-request-timestamp"),
    ).toHaveLength(1);
    expect(entry.textContent).not.toContain(":443");
    expect(entry.textContent).not.toContain("Waiting for your decision");
    expect(entry.textContent).not.toContain("Decided");
    expect(
      within(entry).getByTestId("secret-grant-request-card").closest("button"),
    ).toBeNull();
    expect(entry.tabIndex).toBe(-1);

    fireEvent.keyDown(entry, { key: "Enter" });
    fireEvent.keyDown(entry, { key: " " });
    expect(onActivate).not.toHaveBeenCalled();

    expect(
      within(entry).queryByTestId("secret-grant-request-approve"),
    ).toBeNull();
    expect(
      within(entry).queryByTestId("secret-grant-request-approve_default"),
    ).toBeNull();

    const openChat = await within(entry).findByTestId(
      "secret-grant-request-open-chat",
    );
    fireEvent.click(openChat);
    expect(onActivate).toHaveBeenCalledTimes(1);

    fireEvent.click(chooseButton);
    const select = within(entry).getByTestId(
      "secret-grant-request-candidate-select",
    );
    fireEvent.keyDown(select, { key: "Enter" });
    fireEvent.click(within(entry).getByTestId("secret-grant-request-back"));
    fireEvent.click(within(entry).getByTestId("secret-grant-request-decline"));

    await within(entry).findByTestId("secret-grant-request-terminal");
    expect(onActivate).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(
        within(entry).queryByTestId("secret-grant-request-open-chat"),
      ).toBeNull();
    });

    fireEvent.click(within(entry).getByTestId("notification-mark-read"));
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("omits Open chat when payload is null or origin host is unavailable while keeping decisions usable", async () => {
    const harness = await createHarness();
    const onActivate = vi.fn();
    applyHostSnapshot([makeHostSecretGrantEntry({ withoutChat: true })]);

    render(
      <HarnessProvider harness={harness}>
        <ul>
          <NotificationRow
            feedId="host:secret-entry-1"
            highlightRelocation={false}
            onActivate={onActivate}
            onAcknowledge={vi.fn()}
            virtual={undefined}
          />
        </ul>
      </HarnessProvider>,
    );

    const noPayloadEntry = await screen.findByTestId("notification-entry");
    const declineWithoutPayload = await within(noPayloadEntry).findByTestId(
      "secret-grant-request-decline",
    );
    expect(
      within(noPayloadEntry).queryByTestId("secret-grant-request-open-chat"),
    ).toBeNull();
    fireEvent.keyDown(noPayloadEntry, { key: "Enter" });
    expect(onActivate).not.toHaveBeenCalled();

    cleanup();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    useHostNotificationsStore.getState().setOriginReport("offline-host", 1);
    useHostNotificationsStore.getState().applyOriginCopyDelta("offline-host", {
      copyVersion: 1,
      rows: [makeHostSecretGrantEntry({ id: "offline-secret-1" })],
      patches: [],
      hiddenIds: [],
    });

    render(
      <HarnessProvider harness={harness}>
        <ul>
          <NotificationRow
            feedId="host:@offline-host/offline-secret-1"
            highlightRelocation={false}
            onActivate={onActivate}
            onAcknowledge={vi.fn()}
            virtual={undefined}
          />
        </ul>
      </HarnessProvider>,
    );

    const offlineEntry = await screen.findByTestId("notification-entry");
    await within(offlineEntry).findByTestId("secret-grant-request-decline");
    expect(offlineEntry.dataset.notificationOriginState).toBe("unavailable");
    expect(
      within(offlineEntry).queryByTestId("secret-grant-request-open-chat"),
    ).toBeNull();
    fireEvent.keyDown(offlineEntry, { key: "Enter" });
    expect(onActivate).not.toHaveBeenCalled();
    expect(declineWithoutPayload).toBeTruthy();

    fireEvent.click(
      within(offlineEntry).getByTestId("secret-grant-request-decline"),
    );
    await within(offlineEntry).findByTestId("secret-grant-request-terminal");
  });

  it("preserves keyboard activation and generic chrome for non-secret navigable rows", async () => {
    const harness = await createHarness();
    const onActivate = vi.fn();
    applyHostSnapshot([makeApprovalNotificationEntry()]);

    render(
      <HarnessProvider harness={harness}>
        <ul>
          <NotificationRow
            feedId="host:approval-entry-1"
            highlightRelocation={false}
            onActivate={onActivate}
            onAcknowledge={vi.fn()}
            virtual={undefined}
          />
        </ul>
      </HarnessProvider>,
    );

    const entry = await screen.findByTestId("notification-entry");
    await waitFor(() => {
      expect(entry.dataset.notificationOriginState).toBe("available");
    });
    expect(within(entry).queryByTestId("secret-grant-request-card")).toBeNull();
    expect(within(entry).getByTestId("notification-title")).toBeTruthy();
    expect(within(entry).getByTestId("notification-timestamp")).toBeTruthy();

    fireEvent.keyDown(entry, { key: "Enter" });
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("keeps a closed parent row terminal without reviving actions even on a stale pending snapshot", async () => {
    const harness = await createHarness();
    const onActivate = vi.fn();
    applyHostSnapshot([
      makeHostSecretGrantEntry({
        resolvedAt: 5_000,
        readAt: 5_000,
        decision: "declined",
        decidedBy: "Ana",
      }),
    ]);

    render(
      <HarnessProvider harness={harness}>
        <ul>
          <NotificationRow
            feedId="host:secret-entry-1"
            highlightRelocation={false}
            onActivate={onActivate}
            onAcknowledge={vi.fn()}
            virtual={undefined}
          />
        </ul>
      </HarnessProvider>,
    );

    const entry = await screen.findByTestId("notification-entry");
    expect(within(entry).queryByTestId("notification-title")).toBeNull();
    expect(within(entry).queryByTestId("notification-body")).toBeNull();
    expect(within(entry).queryByTestId("notification-timestamp")).toBeNull();
    expect(
      within(entry).getAllByTestId("secret-grant-request-origin"),
    ).toHaveLength(1);
    expect(
      within(entry).getAllByTestId("secret-grant-request-timestamp"),
    ).toHaveLength(1);
    expect(entry.textContent).not.toContain("Decided");
    expect(entry.textContent).not.toContain("Waiting for your decision");
    expect(entry.textContent).not.toContain(":443");

    const terminal = within(entry).getByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-decided-by-line")
        .textContent,
    ).toBe("Declined by Ana.");
    expect(
      within(entry).queryByTestId("secret-grant-request-decline"),
    ).toBeNull();
    expect(
      within(entry).queryByTestId("secret-grant-request-choose"),
    ).toBeNull();
    expect(
      within(entry).queryByTestId("secret-grant-request-approve"),
    ).toBeNull();

    fireEvent.click(terminal);
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("does not reopen a settled row when a stale pending host snapshot arrives later", async () => {
    const harness = await createHarness();
    applyHostSnapshot([makeHostSecretGrantEntry({ resolvedAt: null })]);

    render(
      <HarnessProvider harness={harness}>
        <ul>
          <NotificationRow
            feedId="host:secret-entry-1"
            highlightRelocation={false}
            onActivate={vi.fn()}
            onAcknowledge={vi.fn()}
            virtual={undefined}
          />
        </ul>
      </HarnessProvider>,
    );

    const entry = await screen.findByTestId("notification-entry");
    fireEvent.click(
      await within(entry).findByTestId("secret-grant-request-decline"),
    );
    await within(entry).findByTestId("secret-grant-request-terminal");

    act(() => {
      applyHostSnapshot([makeHostSecretGrantEntry({ resolvedAt: null })]);
    });

    expect(
      within(entry).queryByTestId("secret-grant-request-decline"),
    ).toBeNull();
    expect(
      within(entry).queryByTestId("secret-grant-request-choose"),
    ).toBeNull();
    expect(
      within(entry).getByTestId("secret-grant-request-terminal"),
    ).toBeTruthy();
  });
});

describe("NotificationsPopover inbox + Needs you + projected team secret requests", () => {
  it("projects team secret requests alongside local request.opened into Needs you and reconciles on settlement", async () => {
    const harness = await createHarness();
    harness.listPendingMock.mockResolvedValue({
      kind: "ok",
      body: {
        version: 2,
        canDecide: true,
        requests: [
          {
            requestId: REQUEST_ID,
            environmentId: TEAM_ENV_ID,
            environmentKind: "team",
            teamName: "Acme",
            hostId: SANDBOX_HOST_ID,
            hostName: "build-box",
            destinationHost: "api.acme.test",
            port: 443,
            protocol: "https",
            secretId: null,
            secretName: null,
            reason: "Call Acme API",
            redacted: false,
            origin: {
              agentId: "agent-1",
              epicId: "epic-1",
              chatId: "chat-1",
              taskRef: "Fix checkout builds",
              requesterDisplayName: "Deploy agent",
            },
            status: "pending",
            permittedActions: ["choose", "create-and-link", "decline"],
            revision: "rev-1",
            createdAt: 2_000,
            expiresAt: 9_999_999_999_999,
          },
        ],
      },
    });
    applyHostSnapshot([makeLocalRequestOpenedEntry()]);

    const capture: TargetCapture = { epicId: null, tabId: null };
    const onNavigate = vi.fn();
    const router = buildPopoverRouter({
      variant: "inbox",
      capture,
      onNavigate,
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={router} />
      </HarnessProvider>,
    );

    const group = await screen.findByTestId("needs-you-group");
    await waitFor(() => {
      expect(group.textContent).toContain("Needs you · 2");
    });

    const items = within(group).getAllByTestId("needs-you-item");
    expect(
      items.every((item) => item.dataset.needsYouReason === "secret"),
    ).toBe(true);
    expect(items.map((item) => item.dataset.notificationId)).toEqual([
      `secret-request:${TEAM_ENV_ID}:${REQUEST_ID}`,
      "host:local-req-1",
    ]);

    // Projected team request renders a single card without generic chrome or invalid Open chat.
    expect(
      within(group).getAllByTestId("secret-grant-request-card"),
    ).toHaveLength(1);
    expect(screen.getAllByTestId("secret-grant-request-card")).toHaveLength(1);
    const projectedItem = items.at(0);
    if (projectedItem === undefined) {
      throw new Error("expected projected team secret item");
    }
    expect(
      within(projectedItem).getAllByTestId("secret-grant-request-origin"),
    ).toHaveLength(1);
    expect(
      within(projectedItem).getAllByTestId("secret-grant-request-timestamp"),
    ).toHaveLength(1);
    expect(
      within(projectedItem).queryByTestId("notification-title"),
    ).toBeNull();
    expect(
      within(projectedItem).queryByTestId("notification-timestamp"),
    ).toBeNull();
    expect(
      within(projectedItem).queryByTestId("secret-grant-request-open-chat"),
    ).toBeNull();
    expect(projectedItem.textContent).not.toContain("Secret requested");
    expect(projectedItem.textContent).not.toContain(":443");
    expect(projectedItem.textContent).not.toContain(
      "Waiting for your decision",
    );
    expect(projectedItem.textContent).not.toContain("Decided");

    // Clicking the separate local request.opened item routes to its chat.
    const localItem = items.at(1);
    if (localItem === undefined) {
      throw new Error("expected local request.opened item");
    }
    await act(async () => {
      fireEvent.click(localItem);
      await Promise.resolve();
    });
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(capture.epicId).toBe("epic-1");
    expect(capture.tabId).not.toBeNull();
    if (capture.tabId === null) {
      throw new Error("expected epic tab id after request.opened activation");
    }
    expect(useEpicCanvasStore.getState().tabsById[capture.tabId]).toBeDefined();
    expect(useSecretGrantRequestsStore.getState().requests).toHaveLength(1);

    fireEvent.click(
      await within(group).findByTestId("secret-grant-request-decline"),
    );

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(group.textContent).toContain("Needs you · 1");
    });
    expect(
      within(group)
        .getAllByTestId("needs-you-item")
        .map((item) => item.dataset.notificationId),
    ).toEqual(["host:local-req-1"]);
  });

  it("renders a projected team secret request card in center mode and settles once into Recent", async () => {
    const harness = await createHarness();
    harness.listPendingMock.mockResolvedValue({
      kind: "ok",
      body: {
        version: 2,
        canDecide: true,
        requests: [
          {
            requestId: REQUEST_ID,
            environmentId: TEAM_ENV_ID,
            environmentKind: "team",
            teamName: "Acme",
            hostId: SANDBOX_HOST_ID,
            hostName: "build-box",
            destinationHost: "api.acme.test",
            port: 443,
            protocol: "https",
            secretId: null,
            secretName: null,
            reason: "Call Acme API",
            redacted: false,
            origin: {
              agentId: "agent-1",
              epicId: "epic-1",
              chatId: "chat-1",
              taskRef: "Fix checkout builds",
              requesterDisplayName: "Deploy agent",
            },
            status: "pending",
            permittedActions: ["choose", "create-and-link", "decline"],
            revision: "rev-1",
            createdAt: 2_000,
            expiresAt: 9_999_999_999_999,
          },
        ],
      },
    });

    const capture: TargetCapture = { epicId: null, tabId: null };
    const router = buildPopoverRouter({
      variant: "center",
      capture,
      onNavigate: vi.fn(),
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={router} />
      </HarnessProvider>,
    );

    const declineButton = await screen.findByTestId(
      "secret-grant-request-decline",
    );
    const entry = declineButton.closest('[data-testid="notification-entry"]');
    expect(entry).not.toBeNull();
    if (entry instanceof HTMLElement) {
      expect(within(entry).queryByTestId("notification-title")).toBeNull();
      expect(within(entry).queryByTestId("notification-body")).toBeNull();
      expect(within(entry).queryByTestId("notification-timestamp")).toBeNull();
      expect(
        within(entry).getAllByTestId("secret-grant-request-origin"),
      ).toHaveLength(1);
      expect(
        within(entry).getAllByTestId("secret-grant-request-timestamp"),
      ).toHaveLength(1);
      expect(
        within(entry).queryByTestId("secret-grant-request-open-chat"),
      ).toBeNull();
      expect(entry.textContent).not.toContain(":443");
      expect(entry.textContent).not.toContain("Waiting for your decision");
      expect(entry.textContent).not.toContain("Decided");
    }
    expect(screen.queryByTestId("secret-grant-request-approve")).toBeNull();

    fireEvent.click(declineButton);

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Request declined");
    expect(screen.getAllByTestId("secret-grant-request-card")).toHaveLength(1);
  });
  it("withholds private reason, origin metadata, and decision controls in NotificationsPopover when viewer is read-only", async () => {
    const harness = await createHarness();
    harness.listPendingMock.mockResolvedValue({
      kind: "ok",
      body: {
        version: 2,
        canDecide: false,
        requests: [
          {
            requestId: REQUEST_ID,
            environmentId: TEAM_ENV_ID,
            environmentKind: "team",
            teamName: "Acme",
            hostId: SANDBOX_HOST_ID,
            hostName: "build-box",
            destinationHost: "api.acme.test",
            port: 443,
            protocol: "https",
            secretId: null,
            secretName: "ACME_KEY",
            reason: null,
            redacted: true,
            origin: {
              agentId: null,
              epicId: null,
              chatId: null,
              taskRef: null,
              requesterDisplayName: null,
            },
            status: "pending",
            permittedActions: [],
            revision: "rev-1",
            createdAt: 2_000,
            expiresAt: 9_999_999_999_999,
          },
        ],
      },
    });
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        canDecide: false,
        redacted: true,
        reason: null,
        origin: {
          agentId: null,
          epicId: null,
          chatId: null,
          taskRef: null,
          requesterDisplayName: null,
        },
        permittedActions: [],
      }),
    });
    applyHostSnapshot([makeHostSecretGrantEntry({})]);

    const capture: TargetCapture = { epicId: null, tabId: null };
    const router = buildPopoverRouter({
      variant: "center",
      capture,
      onNavigate: vi.fn(),
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={router} />
      </HarnessProvider>,
    );

    const card = await screen.findByTestId("secret-grant-request-card");
    await waitFor(() => {
      expect(
        useSecretGrantRequestsStore.getState().environmentAccessById[
          TEAM_ENV_ID
        ],
      ).toBe("read-only");
    });

    expect(card.textContent).not.toContain("Call Acme API");
    expect(card.textContent).not.toContain("Fix checkout builds");
    expect(card.textContent).not.toContain("Deploy agent");
    expect(card.textContent).toContain("Acme");
    expect(
      within(card).queryByTestId("secret-grant-request-context"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("secret-grant-request-reason"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("secret-grant-request-decline"),
    ).toBeNull();
    expect(
      within(card).queryByTestId("secret-grant-request-choose"),
    ).toBeNull();
  });

  it("scrubs cached projected details and settled history immediately on team membership loss", async () => {
    const harness = await createHarness();
    const secondRequestId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let membershipLost = false;
    harness.listPendingMock.mockImplementation(() => {
      if (membershipLost) {
        return Promise.resolve({ kind: "not-found" });
      }
      return Promise.resolve({
        kind: "ok",
        body: {
          version: 2,
          canDecide: true,
          requests: [
            {
              requestId: REQUEST_ID,
              environmentId: TEAM_ENV_ID,
              environmentKind: "team",
              teamName: "Acme",
              hostId: SANDBOX_HOST_ID,
              hostName: "build-box",
              destinationHost: "api.acme.test",
              port: 443,
              protocol: "https",
              secretId: null,
              secretName: "ACME_KEY",
              reason: "Private pending prompt",
              redacted: false,
              origin: {
                agentId: "agent-1",
                epicId: "epic-1",
                chatId: "chat-1",
                taskRef: "Secret team task",
                requesterDisplayName: "Deploy agent",
              },
              status: "pending",
              permittedActions: ["choose", "create-and-link", "decline"],
              revision: "rev-1",
              createdAt: 2_000,
              expiresAt: 9_999_999_999_999,
            },
            {
              requestId: secondRequestId,
              environmentId: TEAM_ENV_ID,
              environmentKind: "team",
              teamName: "Acme",
              hostId: SANDBOX_HOST_ID,
              hostName: "build-box",
              destinationHost: "api.acme.test",
              port: 443,
              protocol: "https",
              secretId: null,
              secretName: "SECOND_KEY",
              reason: "Second team prompt",
              redacted: false,
              origin: {
                agentId: "agent-1",
                epicId: "epic-1",
                chatId: "chat-1",
                taskRef: "Second team task",
                requesterDisplayName: "Deploy agent",
              },
              status: "pending",
              permittedActions: ["choose", "create-and-link", "decline"],
              revision: "rev-2",
              createdAt: 1_900,
              expiresAt: 9_999_999_999_999,
            },
          ],
        },
      });
    });

    const capture: TargetCapture = { epicId: null, tabId: null };
    const router = buildPopoverRouter({
      variant: "center",
      capture,
      onNavigate: vi.fn(),
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={router} />
      </HarnessProvider>,
    );

    let declineButtons: HTMLElement[] = [];
    await waitFor(() => {
      declineButtons = screen.getAllByTestId("secret-grant-request-decline");
      expect(declineButtons).toHaveLength(2);
    });
    const firstDecline = declineButtons.at(0);
    if (firstDecline === undefined) {
      throw new Error("expected first decline button");
    }
    fireEvent.click(firstDecline);
    await screen.findByTestId("secret-grant-request-terminal");

    expect(
      useSecretGrantRequestsStore.getState().settledByUserId[USER_ID],
    ).toHaveLength(1);
    expect(useSecretGrantRequestsStore.getState().requests).toHaveLength(2);

    membershipLost = true;
    await harness.queryClient.invalidateQueries();

    await waitFor(() => {
      expect(
        useSecretGrantRequestsStore.getState().environmentAccessById[
          TEAM_ENV_ID
        ],
      ).toBe("not-member");
    });

    expect(useSecretGrantRequestsStore.getState().requests).toHaveLength(0);
    expect(
      useSecretGrantRequestsStore.getState().settledByUserId[USER_ID] ?? [],
    ).toHaveLength(0);
    await waitFor(() => {
      expect(screen.queryByTestId("secret-grant-request-card")).toBeNull();
    });
  });

  it("reconciles host notification rows with environment projection without duplicate history on stale replay", async () => {
    const harness = await createHarness();
    harness.listPendingMock.mockResolvedValue({
      kind: "ok",
      body: {
        version: 2,
        canDecide: true,
        requests: [
          {
            requestId: REQUEST_ID,
            environmentId: TEAM_ENV_ID,
            environmentKind: "team",
            teamName: "Acme",
            hostId: SANDBOX_HOST_ID,
            hostName: "build-box",
            destinationHost: "api.acme.test",
            port: 443,
            protocol: "https",
            secretId: null,
            secretName: null,
            reason: "Call Acme API",
            redacted: false,
            origin: {
              agentId: "agent-1",
              epicId: "epic-1",
              chatId: "chat-1",
              taskRef: "Fix checkout builds",
              requesterDisplayName: "Deploy agent",
            },
            status: "pending",
            permittedActions: ["choose", "create-and-link", "decline"],
            revision: "rev-1",
            createdAt: 2_000,
            expiresAt: 9_999_999_999_999,
          },
        ],
      },
    });
    applyHostSnapshot([makeHostSecretGrantEntry({})]);

    const capture: TargetCapture = { epicId: null, tabId: null };
    const router = buildPopoverRouter({
      variant: "center",
      capture,
      onNavigate: vi.fn(),
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={router} />
      </HarnessProvider>,
    );

    await waitFor(() => {
      expect(useSecretGrantRequestsStore.getState().requests).toHaveLength(1);
    });
    expect(screen.getAllByTestId("secret-grant-request-card")).toHaveLength(1);

    fireEvent.click(screen.getByTestId("secret-grant-request-decline"));
    await screen.findByTestId("secret-grant-request-terminal");

    act(() => {
      applyHostSnapshot([makeHostSecretGrantEntry({ resolvedAt: null })]);
    });

    expect(screen.getAllByTestId("secret-grant-request-card")).toHaveLength(1);
    expect(screen.queryByTestId("needs-you-group")).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-decline")).toBeNull();
  });
  it("shows one Needs you item when the host row and the environment projection describe the same request", async () => {
    const harness = await createHarness();
    harness.listPendingMock.mockResolvedValue({
      kind: "ok",
      body: {
        version: 2,
        canDecide: true,
        requests: [
          {
            requestId: REQUEST_ID,
            environmentId: TEAM_ENV_ID,
            environmentKind: "team",
            teamName: "Acme",
            hostId: SANDBOX_HOST_ID,
            hostName: "build-box",
            destinationHost: "api.acme.test",
            port: 443,
            protocol: "https",
            secretId: null,
            secretName: null,
            reason: "Call Acme API",
            redacted: false,
            origin: {
              agentId: "agent-1",
              epicId: "epic-1",
              chatId: "chat-1",
              taskRef: "Fix checkout builds",
              requesterDisplayName: "Deploy agent",
            },
            status: "pending",
            permittedActions: ["choose", "create-and-link", "decline"],
            revision: "rev-1",
            createdAt: 2_000,
            expiresAt: 9_999_999_999_999,
          },
        ],
      },
    });
    applyHostSnapshot([makeHostSecretGrantEntry({})]);

    const capture: TargetCapture = { epicId: null, tabId: null };
    const router = buildPopoverRouter({
      variant: "inbox",
      capture,
      onNavigate: vi.fn(),
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={router} />
      </HarnessProvider>,
    );

    await waitFor(() => {
      expect(useSecretGrantRequestsStore.getState().requests).toHaveLength(1);
    });
    expect(await screen.findAllByTestId("needs-you-item")).toHaveLength(1);
    expect(screen.getAllByTestId("secret-grant-request-card")).toHaveLength(1);
  });

  it("drops already-covered host secret rows from Needs you when environment projection shows decider coverage", async () => {
    const harness = await createHarness();
    harness.listPendingMock.mockResolvedValue({
      kind: "ok",
      body: {
        version: 2,
        canDecide: true,
        requests: [
          {
            requestId: REQUEST_ID,
            environmentId: TEAM_ENV_ID,
            environmentKind: "team",
            teamName: "Acme",
            hostId: SANDBOX_HOST_ID,
            hostName: "build-box",
            destinationHost: "api.github.com",
            port: 443,
            protocol: "https",
            secretId: SECRET_ID,
            secretName: "GH_TOKEN",
            reason: "Open PR",
            redacted: false,
            origin: {
              agentId: "agent-1",
              epicId: "epic-1",
              chatId: "chat-1",
              taskRef: "Fix checkout builds",
              requesterDisplayName: "Deploy agent",
            },
            status: "pending",
            permittedActions: ["acknowledge-coverage", "decline"],
            revision: "rev-1",
            createdAt: 2_000,
            expiresAt: 9_999_999_999_999,
          },
        ],
      },
    });
    applyHostSnapshot([makeHostSecretGrantEntry({})]);

    const capture: TargetCapture = { epicId: null, tabId: null };
    const router = buildPopoverRouter({
      variant: "inbox",
      capture,
      onNavigate: vi.fn(),
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={router} />
      </HarnessProvider>,
    );

    await waitFor(() => {
      expect(
        useSecretGrantRequestsStore.getState().environmentAccessById[
          TEAM_ENV_ID
        ],
      ).toBe("decider");
    });

    expect(screen.queryByTestId("needs-you-group")).toBeNull();
    expect(screen.queryByTestId("needs-you-item")).toBeNull();
  });

  it("opens verified task via NotificationRow on reachable approval and omits Open task when origin host is offline", async () => {
    const harness = await createHarness();
    const approvedDetail = makeCanonicalDetail({
      requestedSecretName: "ACME_KEY",
      status: "approved",
      resolutionKind: "granted",
      decidedBy: "Test User",
      decidedAt: 5_500,
      permittedActions: [],
      linkedSecret: {
        secretId: SECRET_ID,
        name: "ACME_KEY",
        versionId: VERSION_ID,
        kind: "api_key",
        protocol: "https",
        port: 443,
        accessMode: "environment",
        accessRevision: 1,
        hosts: [],
        patterns: ["api.acme.test"],
        sandboxesByDefault: true,
        heldByCount: 1,
        alreadyGrantedToHost: true,
        eligibleForNarrowGrant: false,
      },
    });
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        requestedSecretName: "ACME_KEY",
        candidates: [],
        permittedActions: ["create-and-link", "decline"],
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: approvedDetail,
      },
    });

    applyHostSnapshot([makeHostSecretGrantEntry({})]);
    const reachableCapture: TargetCapture = { epicId: null, tabId: null };
    const reachableRouter = buildContentRouter({
      capture: reachableCapture,
      content: () => (
        <ul>
          <NotificationRow
            feedId="host:secret-entry-1"
            highlightRelocation={false}
            onActivate={vi.fn()}
            onAcknowledge={vi.fn()}
            virtual={undefined}
          />
        </ul>
      ),
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={reachableRouter} />
      </HarnessProvider>,
    );

    const entry = await screen.findByTestId("notification-entry");
    expect(entry.dataset.notificationOriginState).toBe("available");
    fireEvent.click(
      await within(entry).findByTestId("secret-grant-request-add-secret"),
    );
    fireEvent.change(
      within(entry).getByTestId("secret-grant-request-new-value"),
      { target: { value: "acme_secret_val" } },
    );
    fireEvent.click(
      within(entry).getByTestId("secret-grant-request-save-secret"),
    );

    const terminal = await within(entry).findByTestId(
      "secret-grant-request-terminal",
    );
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Secret saved");
    const openTask = within(terminal).getByTestId(
      "secret-grant-request-open-task",
    );
    expect(reachableCapture.epicId).toBeNull();
    fireEvent.click(openTask);
    await waitFor(() => {
      expect(reachableCapture.epicId).toBe("epic-1");
    });

    // When origin host is offline/unavailable, NotificationRow must not offer Open task even on approved settlement.
    cleanup();
    resetSecretRequestSharedState();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: approvedDetail,
    });
    useHostNotificationsStore.getState().setOriginReport("offline-host", 1);
    useHostNotificationsStore.getState().applyOriginCopyDelta("offline-host", {
      copyVersion: 1,
      rows: [
        makeHostSecretGrantEntry({
          id: "offline-approved-1",
          resolvedAt: 5_500,
          decision: "approved",
          decidedBy: "Test User",
        }),
      ],
      patches: [],
      hiddenIds: [],
    });

    const offlineCapture: TargetCapture = { epicId: null, tabId: null };
    const offlineRouter = buildContentRouter({
      capture: offlineCapture,
      content: () => (
        <ul>
          <NotificationRow
            feedId="host:@offline-host/offline-approved-1"
            highlightRelocation={false}
            onActivate={vi.fn()}
            onAcknowledge={vi.fn()}
            virtual={undefined}
          />
        </ul>
      ),
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={offlineRouter} />
      </HarnessProvider>,
    );

    const offlineEntry = await screen.findByTestId("notification-entry");
    expect(offlineEntry.dataset.notificationOriginState).toBe("unavailable");
    await within(offlineEntry).findByTestId("secret-grant-request-terminal");
    expect(
      within(offlineEntry).queryByTestId("secret-grant-request-open-task"),
    ).toBeNull();
  });

  it("opens verified task via NeedsYouItem production wrapper on reachable approved card", async () => {
    const harness = await createHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        requestedSecretName: "ACME_KEY",
        candidates: [],
        permittedActions: ["create-and-link", "decline"],
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          requestedSecretName: "ACME_KEY",
          status: "approved",
          resolutionKind: "granted",
          decidedBy: "Test User",
          decidedAt: 5_600,
          permittedActions: [],
          linkedSecret: {
            secretId: SECRET_ID,
            name: "ACME_KEY",
            versionId: VERSION_ID,
            kind: "api_key",
            protocol: "https",
            port: 443,
            accessMode: "environment",
            accessRevision: 1,
            hosts: [],
            patterns: ["api.acme.test"],
            sandboxesByDefault: true,
            heldByCount: 1,
            alreadyGrantedToHost: true,
            eligibleForNarrowGrant: false,
          },
        }),
      },
    });
    applyHostSnapshot([makeHostSecretGrantEntry({})]);

    function NeedsYouGrantProbe(): ReactNode {
      const row = useMergedNotificationRow("host:secret-entry-1");
      if (row === null) return null;
      return (
        <NeedsYouItem
          item={{
            row,
            reason: "secret",
            ask: "Secret requested",
            taskTitle: "Fix checkout builds",
            agentTitle: "Deploy agent",
            createdAt: row.createdAt,
          }}
          onActivate={vi.fn()}
        />
      );
    }

    const capture: TargetCapture = { epicId: null, tabId: null };
    const router = buildContentRouter({
      capture,
      content: () => <NeedsYouGrantProbe />,
    });

    render(
      <HarnessProvider harness={harness}>
        <RouterProvider router={router} />
      </HarnessProvider>,
    );

    const item = await screen.findByTestId("needs-you-item");
    fireEvent.click(
      await within(item).findByTestId("secret-grant-request-add-secret"),
    );
    fireEvent.change(
      within(item).getByTestId("secret-grant-request-new-value"),
      { target: { value: "acme_secret_val" } },
    );
    fireEvent.click(
      within(item).getByTestId("secret-grant-request-save-secret"),
    );

    const terminal = await within(item).findByTestId(
      "secret-grant-request-terminal",
    );
    const openTask = within(terminal).getByTestId(
      "secret-grant-request-open-task",
    );
    expect(capture.epicId).toBeNull();
    fireEvent.click(openTask);
    await waitFor(() => {
      expect(capture.epicId).toBe("epic-1");
    });
  });
});
