import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  GrantRequestDetailResult,
  GrantRequestResolveResult,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  SandboxGrantRequestDetailResponse,
  SandboxGrantRequestResolveRequest,
  SandboxSecretsCapabilitiesResponse,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { SecretGrantRequestCard } from "@/components/notifications/secret-grant-request-card";
import { AuthService } from "@/lib/auth/auth-service";
import {
  hostRpcRegistry,
  HostRuntimeContext,
  HostRuntimeProvider,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import { resetSecretRequestSharedState } from "@/lib/sandboxes/secret-request-state";
import type { SecretGrantRequestCardOrigin } from "@/lib/sandboxes/secret-request-view-model";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  publishProjectedSecretGrantRequests,
  resetSecretGrantRequestsStore,
} from "@/stores/notifications/secret-grant-requests-store";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

const AUTHN_BASE_URL = "http://localhost:5005";
const VALIDATION_URL = `${AUTHN_BASE_URL}/api/v3/user/negotiated`;

const USER_ID = "user-1";
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const HOST_ID = "22222222-2222-4222-8222-222222222222";
const SECRET_ID_1 = "33333333-3333-4333-8333-333333333333";
const VERSION_ID_1 = "44444444-4444-4444-8444-444444444444";
const SECRET_ID_2 = "55555555-5555-4555-8555-555555555555";
const VERSION_ID_2 = "66666666-6666-4666-8666-666666666666";
const SECRET_ID_3 = "77777777-7777-4777-8777-777777777777";
const VERSION_ID_3 = "88888888-8888-4888-8888-888888888888";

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

function makeFeedDetail(
  overrides: Partial<GrantRequestDetail>,
): GrantRequestDetail {
  return {
    kind: "grant-request",
    requestId: REQUEST_ID,
    hostId: HOST_ID,
    secretName: null,
    destination: "api.acme.test",
    port: 443,
    protocol: "https",
    reason: "Fetch open build status",
    sandboxName: "build-box",
    environmentId: "env-personal-1",
    teamName: null,
    decision: null,
    decidedBy: null,
    canDecide: true,
    agentTitle: "Deploy agent",
    taskTitle: "Fix checkout builds",
    ...overrides,
  };
}

function makeCanonicalDetail(
  overrides: Partial<SandboxGrantRequestDetailResponse>,
): SandboxGrantRequestDetailResponse {
  return {
    requestId: REQUEST_ID,
    environmentId: "env-personal-1",
    environmentKind: "personal",
    teamName: null,
    hostId: HOST_ID,
    hostName: "build-box",
    destinationHost: "api.acme.test",
    port: 443,
    protocol: "https",
    canDecide: true,
    redacted: false,
    reason: "Fetch open build status",
    origin: {
      agentId: "agent-1",
      epicId: "epic-1",
      chatId: "chat-1",
      taskRef: "Fix checkout builds",
      requesterDisplayName: "Deploy agent",
    },
    linkedSecret: null,
    candidates: [],
    github: null,
    status: "pending",
    resolutionKind: null,
    decidedBy: null,
    decidedAt: null,
    createdAt: 1_000,
    expiresAt: 9_999_999_999,
    permittedActions: ["choose", "create-and-link", "decline"],
    revision: "rev-1",
    ...overrides,
  };
}

function makeCandidate(
  overrides: Partial<SandboxGrantRequestDetailResponse["candidates"][number]>,
): SandboxGrantRequestDetailResponse["candidates"][number] {
  return {
    secretId: SECRET_ID_1,
    name: "ACME_API_KEY",
    versionId: VERSION_ID_1,
    kind: "api_key",
    protocol: "https",
    port: 443,
    accessMode: "scoped",
    accessRevision: 2,
    eligibility: "compatible_scoped",
    hosts: [],
    patterns: ["api.acme.test"],
    heldBy: [],
    hasBroaderDestinations: false,
    ...overrides,
  };
}

interface TestHarness {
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
}

function installCapabilitiesTransport(
  runnerHost: MockRunnerHost,
  capsAnswer: (
    request: EnvironmentTransportRequest,
  ) => EnvironmentTransportAnswer,
): void {
  Object.defineProperty(runnerHost, "environmentTransport", {
    configurable: true,
    writable: true,
    value: (
      request: EnvironmentTransportRequest,
    ): Promise<EnvironmentTransportAnswer> =>
      Promise.resolve(capsAnswer(request)),
  });
}

function makeCapsV2Answer(
  overrides: Partial<
    Extract<SandboxSecretsCapabilitiesResponse, { version: 2 }>
  >,
): EnvironmentTransportAnswer {
  const body: SandboxSecretsCapabilitiesResponse = {
    version: 2,
    canWrite: true,
    values: true,
    scopedAccess: true,
    domainPatterns: true,
    requestResolve: true,
    githubConfigured: false,
    environmentSecrets: true,
    networkPolicy: {
      mode: "enforce",
      allow: ["api.linear.app", "hooks.slack.com"],
    },
    rules: [],
    ...overrides,
  };
  return {
    status: 200,
    text: JSON.stringify(body),
  };
}

function assertNoTypedSecretInReactQueryCaches(
  queryClient: QueryClient,
  secretValue: string,
): void {
  const serialized = JSON.stringify([
    ...queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.state),
    ...queryClient
      .getMutationCache()
      .getAll()
      .map((m) => m.state),
  ]);
  expect(serialized).not.toContain(secretValue);
}

const activeServices: AuthService[] = [];
const activeQueryClients: QueryClient[] = [];
let originalFetch: typeof globalThis.fetch | null = null;

function requireElement<T extends HTMLElement>(
  element: HTMLElement,
  ctor: abstract new () => T,
): T {
  if (!(element instanceof ctor)) {
    throw new Error(`Expected ${ctor.name}`);
  }
  return element;
}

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

async function createSignedInHarness(): Promise<TestHarness> {
  installValidationFetch();
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: AUTHN_BASE_URL,
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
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
      kind: "network-error",
      detail: "unscripted",
    }),
  );

  vi.spyOn(runnerHost, "fetchGrantRequestDetail").mockImplementation(
    fetchDetailMock,
  );
  vi.spyOn(runnerHost, "resolveGrantRequest").mockImplementation(
    resolveRequestMock,
  );

  installCapabilitiesTransport(runnerHost, () =>
    makeCapsV2Answer({ networkPolicy: null }),
  );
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
      queries: { retry: false, gcTime: 0 },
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

function renderCard(
  harness: TestHarness,
  input: {
    readonly detail: GrantRequestDetail;
    readonly resolved: boolean;
    readonly origin: SecretGrantRequestCardOrigin | undefined;
    readonly createdAt: number | null | undefined;
  },
): void {
  render(
    <RunnerHostProvider runnerHost={harness.runnerHost}>
      <QueryClientProvider client={harness.queryClient}>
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
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <SignedInBinding auth={harness.auth}>
            <SecretGrantRequestCard
              detail={input.detail}
              resolved={input.resolved}
              origin={input.origin}
              createdAt={input.createdAt}
            />
          </SignedInBinding>
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolveFn: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: (value: T) => {
      resolveFn?.(value);
    },
  };
}

beforeEach(() => {
  resetSecretRequestSharedState();
  resetSecretGrantRequestsStore();
});

afterEach(() => {
  cleanup();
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

describe("<SecretGrantRequestCard />", () => {
  it("renders origin context, expandable reason, and open-chat callback on a real request", async () => {
    const harness = await createSignedInHarness();
    publishProjectedSecretGrantRequests({
      userId: USER_ID,
      requests: [],
      environmentAccessById: { "env-team-1": "decider" },
    });
    const onOpenChat = vi.fn();

    renderCard(harness, {
      detail: makeFeedDetail({ teamName: "Acme", environmentId: "env-team-1" }),
      resolved: false,
      origin: {
        taskSummary: "Investigate flaky CI step",
        onOpenChat,
      },
      createdAt: Date.now() - 60_000,
    });

    await screen.findByTestId("secret-grant-request-choose");

    const origin = screen.getByTestId("secret-grant-request-origin");
    expect(origin.textContent).toContain("Deploy agent");
    expect(origin.textContent).toContain("build-box sandbox");
    expect(origin.textContent).toContain("Acme");
    expect(screen.getByTestId("secret-grant-request-timestamp")).toBeTruthy();

    fireEvent.click(screen.getByTestId("secret-grant-request-open-chat"));
    expect(onOpenChat).toHaveBeenCalledTimes(1);

    const details = screen.getByTestId("secret-grant-request-context");
    expect(details.textContent).toContain("Investigate flaky CI step");
    expect(screen.getByTestId("secret-grant-request-reason").textContent).toBe(
      "Fetch open build status",
    );
  });

  it("never renders old Approve or Approve for all buttons when secret is absent", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        linkedSecret: null,
        permittedActions: ["choose", "create-and-link", "decline"],
      }),
    });

    renderCard(harness, {
      detail: makeFeedDetail({ secretName: null }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    await screen.findByTestId("secret-grant-request-choose");

    expect(screen.queryByTestId("secret-grant-request-approve")).toBeNull();
    expect(
      screen.queryByTestId("secret-grant-request-approve_default"),
    ).toBeNull();
    expect(screen.getByTestId("secret-grant-request-decline")).toBeTruthy();
  });

  it("does not retain invalid approval options after a stale conflict on an unlinked request", async () => {
    const harness = await createSignedInHarness();
    const candidate = makeCandidate({});
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        candidates: [candidate],
        permittedActions: ["choose", "create-and-link", "decline"],
      }),
    });
    const refreshedPending = makeCanonicalDetail({
      revision: "rev-2",
      candidates: [candidate],
      permittedActions: ["choose", "create-and-link", "decline"],
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "conflict",
      body: {
        code: "request_revision_stale",
        message: "Request changed; review again.",
        request: refreshedPending,
      },
    });

    renderCard(harness, {
      detail: makeFeedDetail({ secretName: null }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(await screen.findByTestId("secret-grant-request-choose"));
    fireEvent.click(screen.getByTestId("secret-grant-request-link-selected"));

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });

    expect(screen.queryByTestId("secret-grant-request-approve")).toBeNull();
    expect(
      screen.queryByTestId("secret-grant-request-approve_default"),
    ).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-terminal")).toBeNull();
    expect(
      screen.getByTestId("secret-grant-request-link-selected"),
    ).toBeTruthy();
  });

  it("executes a functional decline through resolve and settles to terminal state", async () => {
    const harness = await createSignedInHarness();
    const pendingResolve = deferred<GrantRequestResolveResult>();
    harness.resolveRequestMock.mockReturnValue(pendingResolve.promise);

    renderCard(harness, {
      detail: makeFeedDetail({
        environmentId: "env-team-1",
        teamName: "Acme",
      }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    const declineButton = await screen.findByTestId(
      "secret-grant-request-decline",
    );
    fireEvent.click(declineButton);

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });

    const resolveCall = harness.resolveRequestMock.mock.calls[0];
    expect(resolveCall[0]).toBe("user-1-token");
    expect(resolveCall[1]).toBe("env-team-1");
    expect(resolveCall[2]).toBe(REQUEST_ID);
    expect(resolveCall[3]).toMatchObject({
      action: "decline",
      revision: "rev-1",
      hostId: HOST_ID,
    });
    expect(resolveCall[3].operationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    expect(
      screen.getByTestId("secret-grant-request-decline-spinner"),
    ).toBeTruthy();
    expect(
      requireElement(
        screen.getByTestId("secret-grant-request-decline"),
        HTMLButtonElement,
      ).disabled,
    ).toBe(true);

    await act(async () => {
      pendingResolve.resolve({
        kind: "ok",
        body: {
          replayed: false,
          request: makeCanonicalDetail({
            environmentId: "env-team-1",
            environmentKind: "team",
            teamName: "Acme",
            status: "declined",
            resolutionKind: "declined",
            decidedBy: "Ana",
            decidedAt: 5_000,
            permittedActions: [],
          }),
        },
      });
      await Promise.resolve();
    });

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Request declined");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toBe("No new access to api.acme.test was granted.");
    expect(
      within(terminal).getByTestId("secret-grant-request-decided-by-line")
        .textContent,
    ).toBe("Declined by Ana.");
    expect(screen.queryByTestId("secret-grant-request-decline")).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-choose")).toBeNull();
  });

  it("supports choosing an existing scoped or deferred secret on a destination-only request", async () => {
    const harness = await createSignedInHarness();
    const configured = makeCandidate({
      secretId: SECRET_ID_1,
      name: "ACME_SCOPED_KEY",
      versionId: VERSION_ID_1,
      accessMode: "scoped",
      accessRevision: 3,
      eligibility: "compatible_scoped",
      patterns: ["api.acme.test", "*.acme.test"],
    });
    const deferredCandidate = makeCandidate({
      secretId: SECRET_ID_2,
      name: "ACME_SAVED_ONLY",
      versionId: VERSION_ID_2,
      accessMode: "deferred",
      accessRevision: 1,
      eligibility: "deferred",
      patterns: [],
    });
    const ineligible = makeCandidate({
      secretId: SECRET_ID_3,
      name: "ALREADY_HELD",
      versionId: VERSION_ID_3,
      eligibility: "already_granted",
    });

    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        candidates: [configured, deferredCandidate, ineligible],
        permittedActions: [
          "choose",
          "bind-existing",
          "create-and-link",
          "decline",
        ],
      }),
    });

    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          status: "approved",
          resolutionKind: "granted",
          decidedBy: "Test User",
          decidedAt: 6_000,
          permittedActions: [],
          linkedSecret: {
            secretId: SECRET_ID_2,
            name: "ACME_SAVED_ONLY",
            versionId: VERSION_ID_2,
            kind: "api_key",
            protocol: "https",
            port: 443,
            accessMode: "scoped",
            accessRevision: 2,
            hosts: [],
            patterns: ["api.acme.test"],
            sandboxesByDefault: false,
            heldByCount: 1,
            alreadyGrantedToHost: true,
            eligibleForNarrowGrant: true,
          },
        }),
      },
    });

    renderCard(harness, {
      detail: makeFeedDetail({ secretName: null }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(await screen.findByTestId("secret-grant-request-choose"));
    const select = screen.getByTestId("secret-grant-request-candidate-select");
    expect(select.textContent).toContain("ACME_SCOPED_KEY");
    expect(select.textContent).toContain("ACME_SAVED_ONLY");
    expect(select.textContent).not.toContain("ALREADY_HELD");
    expect(
      screen.getByTestId("secret-grant-request-broader-scope").textContent,
    ).toContain("*.acme.test");
    expect(
      screen.getByTestId("secret-grant-request-link-selected").textContent,
    ).toBe("Allow for build-box");

    fireEvent.change(select, { target: { value: SECRET_ID_2 } });
    expect(
      screen.getByTestId("secret-grant-request-bind-note").textContent,
    ).toContain("api.acme.test");
    expect(
      screen.getByTestId("secret-grant-request-link-selected").textContent,
    ).toBe("Set up and allow");

    fireEvent.click(screen.getByTestId("secret-grant-request-link-selected"));

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });
    expect(harness.resolveRequestMock.mock.calls[0]?.[3]).toMatchObject({
      action: "bind-existing",
      revision: "rev-1",
      hostId: HOST_ID,
      secretId: SECRET_ID_2,
      versionId: VERSION_ID_2,
      accessRevision: 1,
    });

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Access granted");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toBe("build-box can use ACME_SAVED_ONLY with api.acme.test.");
  });

  it("supports creating and linking a new secret from an unlinked request", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        candidates: [makeCandidate({ name: "EXISTING_KEY" })],
        permittedActions: ["choose", "create-and-link", "decline"],
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          status: "approved",
          resolutionKind: "granted",
          decidedBy: "Test User",
          decidedAt: 7_000,
          permittedActions: [],
          linkedSecret: {
            secretId: SECRET_ID_2,
            name: "NEW_ACME_KEY",
            versionId: VERSION_ID_2,
            kind: "api_key",
            protocol: "https",
            port: 443,
            accessMode: "scoped",
            accessRevision: 1,
            hosts: [],
            patterns: ["api.acme.test"],
            sandboxesByDefault: false,
            heldByCount: 1,
            alreadyGrantedToHost: true,
            eligibleForNarrowGrant: true,
          },
        }),
      },
    });

    renderCard(harness, {
      detail: makeFeedDetail({ secretName: null }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(await screen.findByTestId("secret-grant-request-choose"));
    fireEvent.click(screen.getByTestId("secret-grant-request-add-new"));
    expect(screen.getByTestId("secret-grant-request-create-form")).toBeTruthy();

    fireEvent.change(screen.getByTestId("secret-grant-request-new-name"), {
      target: { value: "NEW_ACME_KEY" },
    });
    fireEvent.change(screen.getByTestId("secret-grant-request-new-value"), {
      target: { value: "sk_test_999" },
    });
    fireEvent.click(screen.getByTestId("secret-grant-request-save-secret"));

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });
    expect(harness.resolveRequestMock.mock.calls[0]?.[3]).toMatchObject({
      action: "create-and-link",
      revision: "rev-1",
      hostId: HOST_ID,
      name: "NEW_ACME_KEY",
      value: "sk_test_999",
    });
    assertNoTypedSecretInReactQueryCaches(harness.queryClient, "sk_test_999");

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toBe("build-box can use NEW_ACME_KEY with api.acme.test.");
  });

  it("handles allow-linked on a named secret with scope disclosure", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.acme.test",
        permittedActions: ["allow-linked", "decline"],
        linkedSecret: {
          secretId: SECRET_ID_1,
          name: "SHARED_TOKEN",
          versionId: VERSION_ID_1,
          kind: "api_key",
          protocol: "https",
          port: 443,
          accessMode: "scoped",
          accessRevision: 4,
          hosts: [],
          patterns: ["*.acme.test"],
          sandboxesByDefault: false,
          heldByCount: 2,
          alreadyGrantedToHost: false,
          eligibleForNarrowGrant: false,
        },
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          status: "approved",
          resolutionKind: "granted",
          decidedBy: "Test User",
          decidedAt: 8_000,
          permittedActions: [],
          linkedSecret: {
            secretId: SECRET_ID_1,
            name: "SHARED_TOKEN",
            versionId: VERSION_ID_1,
            kind: "api_key",
            protocol: "https",
            port: 443,
            accessMode: "scoped",
            accessRevision: 4,
            hosts: [],
            patterns: ["*.acme.test"],
            sandboxesByDefault: false,
            heldByCount: 3,
            alreadyGrantedToHost: true,
            eligibleForNarrowGrant: false,
          },
        }),
      },
    });

    renderCard(harness, {
      detail: makeFeedDetail({ secretName: "SHARED_TOKEN" }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    const review = await screen.findByTestId(
      "secret-grant-request-linked-review",
    );
    expect(
      within(review).getByTestId("secret-grant-request-linked-scope")
        .textContent,
    ).toContain("wider than api.acme.test");
    expect(
      screen.queryByTestId("secret-grant-request-approve_default"),
    ).toBeNull();

    fireEvent.click(
      within(review).getByTestId("secret-grant-request-allow-linked"),
    );

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });
    expect(harness.resolveRequestMock.mock.calls[0]?.[3]).toMatchObject({
      action: "allow-linked",
      revision: "rev-1",
      hostId: HOST_ID,
      secretId: SECRET_ID_1,
      versionId: VERSION_ID_1,
      accessRevision: 4,
    });

    await screen.findByTestId("secret-grant-request-terminal");
  });

  it("handles GitHub managed coverage acknowledgement without granting new rights", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.github.com",
        permittedActions: ["decline", "acknowledge-coverage"],
        github: {
          environmentKind: "personal",
          configured: true,
          covered: true,
          canAcknowledgeCoverage: true,
          canOpenSetup: false,
          secretId: SECRET_ID_1,
          versionId: VERSION_ID_1,
          blocker: null,
          nextOwner: "none",
          scopeDisclosure: "",
          repositoryVerification: {
            status: "verified",
            repository: "acme/repo",
            permission: "read",
          },
          continuation: null,
        },
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          destinationHost: "api.github.com",
          status: "approved",
          resolutionKind: "already_covered",
          decidedBy: "Test User",
          decidedAt: 8_500,
          permittedActions: [],
        }),
      },
    });

    renderCard(harness, {
      detail: makeFeedDetail({ destination: "api.github.com" }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(
      await screen.findByTestId("secret-grant-request-inspect-github"),
    );
    const covered = screen.getByTestId("secret-grant-request-github-covered");
    expect(covered.textContent).toContain("Verified read access to acme/repo");

    fireEvent.click(
      within(covered).getByTestId("secret-grant-request-acknowledge-coverage"),
    );

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });
    expect(harness.resolveRequestMock.mock.calls[0]?.[3]).toMatchObject({
      action: "acknowledge-coverage",
      revision: "rev-1",
      hostId: HOST_ID,
      secretId: SECRET_ID_1,
      versionId: VERSION_ID_1,
    });

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Request closed");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toContain("No permissions changed");
  });

  it("switches to Check status on uncertain delivery and recovers terminal state without re-posting", async () => {
    const harness = await createSignedInHarness();
    harness.resolveRequestMock.mockResolvedValue({
      kind: "network-error",
      detail: "socket timeout",
    });

    renderCard(harness, {
      detail: makeFeedDetail({}),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(await screen.findByTestId("secret-grant-request-decline"));

    const checkStatus = await screen.findByTestId(
      "secret-grant-request-check-status",
    );
    expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);

    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        status: "declined",
        resolutionKind: "declined",
        decidedBy: "Test User",
        decidedAt: 9_000,
        permittedActions: [],
      }),
    });

    fireEvent.click(checkStatus);

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Request declined");
    expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    expect(harness.fetchDetailMock).toHaveBeenCalledTimes(2);
  });

  it("shows terminal conflict outcome when another admin already answered", async () => {
    const harness = await createSignedInHarness();
    harness.resolveRequestMock.mockResolvedValue({
      kind: "conflict",
      body: {
        code: "request_already_decided",
        message: "Already answered.",
        request: makeCanonicalDetail({
          environmentId: "env-team-1",
          environmentKind: "team",
          teamName: "Acme",
          status: "approved",
          resolutionKind: "granted",
          decidedBy: "Ana",
          decidedAt: 9_500,
          permittedActions: [],
          linkedSecret: {
            secretId: SECRET_ID_1,
            name: "ACME_KEY",
            versionId: VERSION_ID_1,
            kind: "api_key",
            protocol: "https",
            port: 443,
            accessMode: "scoped",
            accessRevision: 2,
            hosts: [],
            patterns: ["api.acme.test"],
            sandboxesByDefault: false,
            heldByCount: 1,
            alreadyGrantedToHost: true,
            eligibleForNarrowGrant: true,
          },
        }),
      },
    });

    renderCard(harness, {
      detail: makeFeedDetail({
        environmentId: "env-team-1",
        teamName: "Acme",
      }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(await screen.findByTestId("secret-grant-request-decline"));

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Access granted");
    expect(
      within(terminal).getByTestId("secret-grant-request-decided-by-line")
        .textContent,
    ).toBe("Approved by Ana.");
    expect(screen.queryByTestId("secret-grant-request-decline")).toBeNull();
  });

  it("renders unverified environment prompt with Retry and no grant buttons when environmentId is null", async () => {
    const harness = await createSignedInHarness();

    renderCard(harness, {
      detail: makeFeedDetail({ environmentId: null }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    const retry = await screen.findByTestId(
      "secret-grant-request-verify-retry",
    );
    expect(retry.textContent).toBe("Retry");
    expect(screen.queryByTestId("secret-grant-request-decline")).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-choose")).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-approve")).toBeNull();

    fireEvent.click(retry);
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();
  });

  it("renders terminal card without actions on an already-resolved row", async () => {
    const harness = await createSignedInHarness();

    renderCard(harness, {
      detail: makeFeedDetail({
        environmentId: "env-team-1",
        teamName: "Acme",
        secretName: "ACME_KEY",
        decision: "expired",
        decidedBy: null,
      }),
      resolved: true,
      origin: undefined,
      createdAt: null,
    });

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Request expired");
    expect(
      within(terminal).queryByTestId("secret-grant-request-decided-by-line"),
    ).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-decline")).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-choose")).toBeNull();
  });

  it("disables controls across competing mounted cards while a decision is in flight and settles both", async () => {
    const harness = await createSignedInHarness();
    const pendingResolve = deferred<GrantRequestResolveResult>();
    harness.resolveRequestMock.mockReturnValue(pendingResolve.promise);

    render(
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <QueryClientProvider client={harness.queryClient}>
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
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={null}
          >
            <SignedInBinding auth={harness.auth}>
              <div>
                <div data-testid="surface-a">
                  <SecretGrantRequestCard
                    detail={makeFeedDetail({})}
                    resolved={false}
                    origin={undefined}
                    createdAt={null}
                  />
                </div>
                <div data-testid="surface-b">
                  <SecretGrantRequestCard
                    detail={makeFeedDetail({})}
                    resolved={false}
                    origin={undefined}
                    createdAt={null}
                  />
                </div>
              </div>
            </SignedInBinding>
          </HostRuntimeProvider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );

    const surfaceA = await screen.findByTestId("surface-a");
    const surfaceB = screen.getByTestId("surface-b");

    await within(surfaceA).findByTestId("secret-grant-request-decline");
    await within(surfaceB).findByTestId("secret-grant-request-decline");

    fireEvent.click(
      within(surfaceA).getByTestId("secret-grant-request-decline"),
    );

    await waitFor(() => {
      expect(
        requireElement(
          within(surfaceB).getByTestId("secret-grant-request-decline"),
          HTMLButtonElement,
        ).disabled,
      ).toBe(true);
    });

    await act(async () => {
      pendingResolve.resolve({
        kind: "ok",
        body: {
          replayed: false,
          request: makeCanonicalDetail({
            status: "declined",
            resolutionKind: "declined",
            decidedBy: "Test User",
            decidedAt: 10_000,
            permittedActions: [],
          }),
        },
      });
      await Promise.resolve();
    });

    await within(surfaceA).findByTestId("secret-grant-request-terminal");
    await within(surfaceB).findByTestId("secret-grant-request-terminal");
    expect(
      within(surfaceB).queryByTestId("secret-grant-request-decline"),
    ).toBeNull();
  });

  it("shows incomplete GitHub setup, opens setup URL without settling, and rechecks status", async () => {
    const harness = await createSignedInHarness();
    const openExternalSpy = vi
      .spyOn(harness.runnerHost, "openExternalLink")
      .mockResolvedValue(undefined);
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.github.com",
        permittedActions: ["review-managed", "decline"],
        github: {
          environmentKind: "team",
          configured: true,
          covered: false,
          canAcknowledgeCoverage: false,
          canOpenSetup: true,
          secretId: null,
          versionId: null,
          blocker: "not_linked",
          nextOwner: "self",
          scopeDisclosure:
            "Team GitHub setup updates the shared repository set for Acme.",
          repositoryVerification: {
            status: "unknown",
            repository: null,
            permission: null,
          },
          continuation: {
            url: "https://cloud.traycer.ai/github?token=cont-1",
            expiresAt: 9_999_999_999,
            environmentKind: "team",
            scopeDisclosure:
              "Team GitHub setup updates the shared repository set for Acme.",
          },
        },
      }),
    });

    renderCard(harness, {
      detail: makeFeedDetail({
        environmentId: "env-team-1",
        teamName: "Acme",
        destination: "api.github.com",
      }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    const summary = await screen.findByTestId(
      "secret-grant-request-github-repair-summary",
    );
    expect(
      screen.queryByTestId("secret-grant-request-inspect-github"),
    ).toBeNull();
    expect(
      within(summary).getByTestId(
        "secret-grant-request-github-scope-disclosure",
      ).textContent,
    ).toContain("shared repository set for Acme");

    fireEvent.click(
      within(summary).getByTestId("secret-grant-request-sign-in-github"),
    );
    await waitFor(() => {
      expect(openExternalSpy).toHaveBeenCalledWith(
        "https://cloud.traycer.ai/github?token=cont-1",
      );
    });
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("secret-grant-request-terminal")).toBeNull();

    fireEvent.click(
      within(summary).getByTestId("secret-grant-request-check-again"),
    );
    await waitFor(() => {
      expect(harness.fetchDetailMock).toHaveBeenCalledTimes(2);
    });
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();

    harness.resolveRequestMock.mockResolvedValueOnce({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          destinationHost: "api.github.com",
          status: "declined",
          resolutionKind: "declined",
          decidedBy: "Test User",
          decidedAt: 9_150,
          permittedActions: [],
          github: {
            environmentKind: "team",
            configured: true,
            covered: false,
            canAcknowledgeCoverage: false,
            canOpenSetup: true,
            secretId: null,
            versionId: null,
            blocker: "not_linked",
            nextOwner: "self",
            scopeDisclosure:
              "Team GitHub setup updates the shared repository set for Acme.",
            repositoryVerification: {
              status: "unknown",
              repository: null,
              permission: null,
            },
            continuation: null,
          },
        }),
      },
    });
    fireEvent.click(
      within(summary).getByTestId("secret-grant-request-decline"),
    );
    const declinedTerminal = await screen.findByTestId(
      "secret-grant-request-terminal",
    );
    expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    expect(harness.resolveRequestMock.mock.calls[0]?.[3]).toMatchObject({
      action: "decline",
    });
    expect(
      within(declinedTerminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toContain("No permissions changed");
  });

  it("supports single-line paste and switching to an existing duplicate candidate in create form", async () => {
    const harness = await createSignedInHarness();
    const existing = makeCandidate({
      secretId: SECRET_ID_1,
      name: "ACME_EXISTING",
      versionId: VERSION_ID_1,
    });
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        candidates: [existing],
        permittedActions: ["choose", "create-and-link", "decline"],
      }),
    });

    renderCard(harness, {
      detail: makeFeedDetail({ secretName: null }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(await screen.findByTestId("secret-grant-request-choose"));
    fireEvent.click(screen.getByTestId("secret-grant-request-add-new"));

    const nameInput = screen.getByTestId("secret-grant-request-new-name");
    fireEvent.paste(nameInput, {
      clipboardData: {
        getData: () => "ACME_EXISTING=val=with=equals",
      },
    });
    expect(requireElement(nameInput, HTMLInputElement).value).toBe(
      "ACME_EXISTING",
    );
    expect(
      requireElement(
        screen.getByTestId("secret-grant-request-new-value"),
        HTMLInputElement,
      ).value,
    ).toBe("val=with=equals");

    fireEvent.click(screen.getByTestId("secret-grant-request-save-secret"));
    expect(
      screen.getByTestId("secret-grant-request-new-problem").textContent,
    ).toContain("already in use");

    fireEvent.click(
      screen.getByTestId("secret-grant-request-choose-duplicate"),
    );
    expect(screen.getByTestId("secret-grant-request-chooser")).toBeTruthy();
    expect(
      requireElement(
        screen.getByTestId("secret-grant-request-candidate-select"),
        HTMLSelectElement,
      ).value,
    ).toBe(SECRET_ID_1);
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();
  });

  it("withholds private reason and approval controls when viewer is read-only", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        environmentId: "env-team-1",
        environmentKind: "team",
        teamName: "Acme",
        canDecide: false,
        redacted: true,
        reason: null,
        permittedActions: [],
      }),
    });

    renderCard(harness, {
      detail: makeFeedDetail({
        environmentId: "env-team-1",
        teamName: "Acme",
        canDecide: false,
        reasonRedacted: true,
        reason: "",
      }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    await waitFor(() => {
      expect(harness.fetchDetailMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("secret-grant-request-context")).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-reason")).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-choose")).toBeNull();
    expect(screen.queryByTestId("secret-grant-request-decline")).toBeNull();
  });

  it("recovers an unverified environment request on Retry once origin lookup succeeds", async () => {
    const harness = await createSignedInHarness();
    const lookupSpy = vi
      .spyOn(harness.runnerHost, "lookupSecretRequestOrigin")
      .mockResolvedValueOnce({ kind: "not-found" })
      .mockResolvedValueOnce({
        kind: "ok",
        body: {
          requestId: REQUEST_ID,
          environmentId: "env-personal-1",
          environmentKind: "personal",
          teamId: null,
          teamName: null,
          hostId: HOST_ID,
          hostName: "build-box",
          canDecide: true,
        },
      });

    renderCard(harness, {
      detail: makeFeedDetail({ environmentId: null }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    const retry = await screen.findByTestId(
      "secret-grant-request-verify-retry",
    );
    expect(harness.fetchDetailMock).not.toHaveBeenCalled();

    fireEvent.click(retry);

    await screen.findByTestId("secret-grant-request-choose");
    expect(lookupSpy).toHaveBeenCalledTimes(2);
    expect(harness.fetchDetailMock).toHaveBeenCalledWith(
      "user-1-token",
      "env-personal-1",
      REQUEST_ID,
    );
  });
  it("shows a retryable failure when detail cannot load and restores the decision controls on retry without writing", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock
      .mockResolvedValueOnce({
        kind: "network-error",
        detail: "socket timeout",
      })
      .mockResolvedValueOnce({ kind: "ok", detail: makeCanonicalDetail({}) });

    renderCard(harness, {
      detail: makeFeedDetail({}),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    const failure = await screen.findByTestId(
      "secret-grant-request-detail-failure",
    );
    expect(failure.textContent).toContain("Couldn't load this request");
    expect(screen.queryByTestId("secret-grant-request-choose")).toBeNull();

    fireEvent.click(
      within(failure).getByTestId("secret-grant-request-detail-retry"),
    );

    await screen.findByTestId("secret-grant-request-choose");
    expect(
      screen.queryByTestId("secret-grant-request-detail-failure"),
    ).toBeNull();
    expect(harness.fetchDetailMock).toHaveBeenCalledTimes(2);
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();
  });

  it("omits GitHub setup CTA when blocker is sandbox_not_granted or repository_unreachable (canOpenSetup false)", async () => {
    for (const blocker of [
      "sandbox_not_granted",
      "repository_unreachable",
    ] as const) {
      const harness = await createSignedInHarness();
      harness.fetchDetailMock.mockResolvedValue({
        kind: "ok",
        detail: makeCanonicalDetail({
          destinationHost: "api.github.com",
          permittedActions: ["review-managed", "decline"],
          github: {
            environmentKind: "personal",
            configured: true,
            covered: false,
            canAcknowledgeCoverage: false,
            canOpenSetup: false,
            secretId: null,
            versionId: null,
            blocker,
            nextOwner: "self",
            scopeDisclosure: "",
            repositoryVerification: {
              status: "unreachable",
              repository: "acme/private-repo",
              permission: null,
            },
            continuation: null,
          },
        }),
      });

      renderCard(harness, {
        detail: makeFeedDetail({ destination: "api.github.com" }),
        resolved: false,
        origin: undefined,
        createdAt: null,
      });

      fireEvent.click(
        await screen.findByTestId("secret-grant-request-inspect-github"),
      );
      const incomplete = screen.getByTestId(
        "secret-grant-request-github-incomplete",
      );
      expect(
        within(incomplete).queryByTestId(
          "secret-grant-request-open-github-setup",
        ),
      ).toBeNull();
      cleanup();
    }
  });

  it("does not claim verified repository access when repositoryVerification status is unknown", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.github.com",
        permittedActions: ["review-managed", "decline"],
        github: {
          environmentKind: "personal",
          configured: true,
          covered: true,
          canAcknowledgeCoverage: true,
          canOpenSetup: false,
          secretId: SECRET_ID_1,
          versionId: VERSION_ID_1,
          blocker: null,
          nextOwner: "none",
          scopeDisclosure: "",
          repositoryVerification: {
            status: "unknown",
            repository: null,
            permission: null,
          },
          continuation: null,
        },
      }),
    });

    renderCard(harness, {
      detail: makeFeedDetail({ destination: "api.github.com" }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(
      await screen.findByTestId("secret-grant-request-inspect-github"),
    );
    const covered = screen.getByTestId("secret-grant-request-github-covered");
    expect(
      screen.queryByTestId("secret-grant-request-github-incomplete"),
    ).toBeNull();
    expect(
      within(covered).queryByTestId("secret-grant-request-open-github-setup"),
    ).toBeNull();
    expect(covered.textContent).not.toMatch(/Verified .* access/);
    expect(covered.textContent).toContain("verify repository permissions");
  });
  it("renders concrete named missing-key card with environment-wide scope, Check again, and direct Add secret form", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.maps.example",
        requestedSecretName: "MAPS_API_KEY",
        reason:
          "I need to load a map from api.maps.example to verify the store pins.",
        permittedActions: ["create-and-link", "decline"],
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          destinationHost: "api.maps.example",
          requestedSecretName: "MAPS_API_KEY",
          status: "approved",
          resolutionKind: "granted",
          decidedBy: "Test User",
          decidedAt: 9_000,
          permittedActions: [],
          linkedSecret: {
            secretId: SECRET_ID_2,
            name: "MAPS_API_KEY",
            versionId: VERSION_ID_2,
            kind: "api_key",
            protocol: "https",
            port: 443,
            accessMode: "environment",
            accessRevision: 1,
            hosts: [],
            patterns: [],
            sandboxesByDefault: true,
            heldByCount: 1,
            alreadyGrantedToHost: true,
            eligibleForNarrowGrant: false,
          },
        }),
      },
    });

    renderCard(harness, {
      detail: makeFeedDetail({
        secretName: "MAPS_API_KEY",
        destination: "api.maps.example",
      }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    const summary = await screen.findByTestId(
      "secret-grant-request-missing-summary",
    );
    expect(
      within(summary).getByTestId("secret-grant-request-missing-secret-name")
        .textContent,
    ).toBe("MAPS_API_KEY");
    expect(summary.textContent).toContain("all sandboxes in Personal");
    expect(
      within(summary).getByTestId("secret-grant-request-decline"),
    ).toBeTruthy();
    expect(
      within(summary).getByTestId("secret-grant-request-check-again"),
    ).toBeTruthy();
    expect(
      within(summary).getByTestId("secret-grant-request-add-secret"),
    ).toBeTruthy();
    expect(
      within(summary).queryByTestId("secret-grant-request-choose"),
    ).toBeNull();
    expect(
      within(summary).queryByTestId("secret-grant-request-allow-linked"),
    ).toBeNull();
    expect(
      within(summary).queryByTestId("secret-grant-request-approve"),
    ).toBeNull();

    fireEvent.click(
      within(summary).getByTestId("secret-grant-request-check-again"),
    );
    await waitFor(() => {
      expect(harness.fetchDetailMock).toHaveBeenCalledTimes(2);
    });
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();

    fireEvent.click(
      within(summary).getByTestId("secret-grant-request-add-secret"),
    );
    const form = screen.getByTestId("secret-grant-request-create-form");
    expect(form.textContent).toContain("Add secret to Personal");
    expect(form.textContent).toContain(
      "All current and future sandboxes in Personal can use this key.",
    );
    expect(
      requireElement(
        within(form).getByTestId("secret-grant-request-new-name"),
        HTMLInputElement,
      ).value,
    ).toBe("MAPS_API_KEY");

    fireEvent.change(
      within(form).getByTestId("secret-grant-request-new-value"),
      { target: { value: "maps_secret_456" } },
    );
    fireEvent.click(
      within(form).getByTestId("secret-grant-request-save-secret"),
    );

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });
    expect(harness.resolveRequestMock.mock.calls[0]?.[3]).toMatchObject({
      action: "create-and-link",
      revision: "rev-1",
      hostId: HOST_ID,
      name: "MAPS_API_KEY",
      value: "maps_secret_456",
      accessMode: "environment",
      patterns: [],
    });
    assertNoTypedSecretInReactQueryCaches(
      harness.queryClient,
      "maps_secret_456",
    );

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Secret saved");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toBe("MAPS_API_KEY is saved in Personal.");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-domain-reach")
        .textContent,
    ).toBe(
      "Saved without a domain limit on this key. This environment's network policy was unavailable to describe here.",
    );
  });

  it("settles via Check again without writing when a named missing key is already covered in the environment", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock
      .mockResolvedValueOnce({
        kind: "ok",
        detail: makeCanonicalDetail({
          destinationHost: "api.translate.example",
          requestedSecretName: "TRANSLATION_KEY",
          permittedActions: ["create-and-link", "decline"],
        }),
      })
      .mockResolvedValueOnce({
        kind: "ok",
        detail: makeCanonicalDetail({
          destinationHost: "api.translate.example",
          requestedSecretName: "TRANSLATION_KEY",
          status: "approved",
          resolutionKind: "already_covered",
          decidedBy: "Test User",
          decidedAt: 9_100,
          permittedActions: [],
        }),
      });

    renderCard(harness, {
      detail: makeFeedDetail({
        secretName: "TRANSLATION_KEY",
        destination: "api.translate.example",
      }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    const checkAgain = await screen.findByTestId(
      "secret-grant-request-check-again",
    );
    fireEvent.click(checkAgain);

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Request closed");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toContain("No permissions changed");
  });
  it("recovers interrupted named create-and-link save via Check status without re-posting or leaking secret value", async () => {
    const harness = await createSignedInHarness();
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.linear.app",
        requestedSecretName: "LINEAR_API_KEY",
        permittedActions: ["create-and-link", "decline"],
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "network-error",
      detail: "connection dropped after dispatch",
    });

    renderCard(harness, {
      detail: makeFeedDetail({
        secretName: "LINEAR_API_KEY",
        destination: "api.linear.app",
      }),
      resolved: false,
      origin: undefined,
      createdAt: null,
    });

    fireEvent.click(
      await screen.findByTestId("secret-grant-request-add-secret"),
    );
    const form = screen.getByTestId("secret-grant-request-create-form");
    fireEvent.change(
      within(form).getByTestId("secret-grant-request-new-value"),
      { target: { value: "lin_api_secret_789" } },
    );
    fireEvent.click(
      within(form).getByTestId("secret-grant-request-save-secret"),
    );

    const checkStatus = await screen.findByTestId(
      "secret-grant-request-check-status",
    );
    expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    assertNoTypedSecretInReactQueryCaches(
      harness.queryClient,
      "lin_api_secret_789",
    );

    // First Check status read shows request still pending -> clears uncertainty on the create step without re-posting.
    fireEvent.click(checkStatus);
    await waitFor(() => {
      expect(
        screen.queryByTestId("secret-grant-request-check-status"),
      ).toBeNull();
    });
    expect(harness.fetchDetailMock).toHaveBeenCalledTimes(2);
    expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    // Unmounting create form during uncertainty wipes the typed secret value until re-entered.
    const activeForm = screen.getByTestId("secret-grant-request-create-form");
    expect(
      within(activeForm)
        .getByTestId("secret-grant-request-new-value")
        .getAttribute("value"),
    ).toBe("");
    const retrySave = within(activeForm).getByTestId(
      "secret-grant-request-save-secret",
    );
    expect(retrySave.hasAttribute("disabled")).toBe(true);

    fireEvent.change(
      within(activeForm).getByTestId("secret-grant-request-new-value"),
      { target: { value: "lin_api_secret_789" } },
    );

    // Retry write encounters another transport timeout; Check status sees server already committed and settles directly to Secret saved.
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.linear.app",
        requestedSecretName: "LINEAR_API_KEY",
        status: "approved",
        resolutionKind: "granted",
        decidedBy: "Test User",
        decidedAt: 9_200,
        permittedActions: [],
        linkedSecret: {
          secretId: SECRET_ID_2,
          name: "LINEAR_API_KEY",
          versionId: VERSION_ID_2,
          kind: "api_key",
          protocol: "https",
          port: 443,
          accessMode: "environment",
          accessRevision: 1,
          hosts: [],
          patterns: [],
          sandboxesByDefault: true,
          heldByCount: 1,
          alreadyGrantedToHost: true,
          eligibleForNarrowGrant: false,
        },
      }),
    });
    fireEvent.click(retrySave);
    const secondCheckStatus = await screen.findByTestId(
      "secret-grant-request-check-status",
    );
    expect(harness.resolveRequestMock).toHaveBeenCalledTimes(2);
    assertNoTypedSecretInReactQueryCaches(
      harness.queryClient,
      "lin_api_secret_789",
    );

    fireEvent.click(secondCheckStatus);
    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(harness.resolveRequestMock).toHaveBeenCalledTimes(2);
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Secret saved");
  });

  it("supports optional destination restriction off, View allowed domains panel, and Open task only after verified approval", async () => {
    const harness = await createSignedInHarness();
    installCapabilitiesTransport(harness.runnerHost, () =>
      makeCapsV2Answer({
        networkPolicy: {
          mode: "enforce",
          allow: ["api.linear.app", "hooks.slack.com"],
        },
      }),
    );
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.linear.app",
        requestedSecretName: "LINEAR_API_KEY",
        permittedActions: ["create-and-link", "decline"],
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          destinationHost: "api.linear.app",
          requestedSecretName: "LINEAR_API_KEY",
          status: "approved",
          resolutionKind: "granted",
          decidedBy: "Test User",
          decidedAt: 9_400,
          permittedActions: [],
          linkedSecret: {
            secretId: SECRET_ID_2,
            name: "LINEAR_API_KEY",
            versionId: VERSION_ID_2,
            kind: "api_key",
            protocol: "https",
            port: 443,
            accessMode: "environment",
            accessRevision: 1,
            hosts: [],
            patterns: [],
            sandboxesByDefault: true,
            heldByCount: 1,
            alreadyGrantedToHost: true,
            eligibleForNarrowGrant: false,
          },
        }),
      },
    });
    const onOpenTask = vi.fn();

    renderCard(harness, {
      detail: makeFeedDetail({
        secretName: "LINEAR_API_KEY",
        destination: "api.linear.app",
      }),
      resolved: false,
      origin: {
        taskTitle: "Fix checkout builds",
        agentTitle: "Deploy agent",
        onOpenTask,
      },
      createdAt: null,
    });

    fireEvent.click(
      await screen.findByTestId("secret-grant-request-add-secret"),
    );
    const form = screen.getByTestId("secret-grant-request-create-form");
    expect(form.querySelector("h3")?.textContent).toBe(
      "Add secret to Personal",
    );
    const limitToggle = within(form).getByTestId(
      "secret-grant-request-limit-destination",
    );
    expect(limitToggle.getAttribute("aria-checked")).toBe("false");

    await waitFor(() => {
      expect(
        within(form).getByTestId("secret-grant-request-domain-reach-preview")
          .textContent,
      ).toBe(
        "Without a domain limit, only domains on Personal's enforced allow list can receive this key.",
      );
    });

    fireEvent.click(limitToggle);
    expect(limitToggle.getAttribute("aria-checked")).toBe("true");
    expect(
      within(form).getByTestId("secret-grant-request-domain-reach-preview")
        .textContent,
    ).toBe("Limited to api.linear.app.");
    fireEvent.click(limitToggle);
    expect(limitToggle.getAttribute("aria-checked")).toBe("false");

    const viewAllowedBtn = within(form).getByTestId(
      "secret-grant-request-view-allowed-domains",
    );
    await waitFor(() => {
      expect(viewAllowedBtn.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(viewAllowedBtn);
    const panel = await within(form).findByTestId(
      "secret-grant-request-allowed-domains-panel",
    );
    expect(panel.textContent).toContain("Personal · Network policy");
    expect(panel.textContent).toContain("api.linear.app");
    expect(panel.textContent).toContain("hooks.slack.com");

    fireEvent.change(
      within(form).getByTestId("secret-grant-request-new-value"),
      { target: { value: "lin_open_secret_999" } },
    );
    fireEvent.click(
      within(form).getByTestId("secret-grant-request-save-secret"),
    );

    await waitFor(() => {
      expect(harness.resolveRequestMock).toHaveBeenCalledTimes(1);
    });
    expect(harness.resolveRequestMock.mock.calls[0]?.[3]).toMatchObject({
      action: "create-and-link",
      name: "LINEAR_API_KEY",
      value: "lin_open_secret_999",
      accessMode: "environment",
      patterns: [],
    });
    assertNoTypedSecretInReactQueryCaches(
      harness.queryClient,
      "lin_open_secret_999",
    );

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Secret saved");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toBe("LINEAR_API_KEY is saved in Personal.");
    expect(
      within(terminal).queryByTestId("secret-grant-request-decided-by-line"),
    ).toBeNull();
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-domain-reach")
        .textContent,
    ).toBe(
      "Saved without a domain limit on this key. Only domains on Personal's enforced allow list can receive it.",
    );
    expect(onOpenTask).not.toHaveBeenCalled();

    fireEvent.click(
      within(terminal).getByTestId("secret-grant-request-open-task"),
    );
    expect(onOpenTask).toHaveBeenCalledTimes(1);
  });

  it("never fakes unrestricted policy when capabilities fail and omits Open task on Dismiss and already_covered", async () => {
    const harness = await createSignedInHarness();
    installCapabilitiesTransport(harness.runnerHost, () => ({
      status: 500,
      text: "Internal Server Error",
    }));
    harness.fetchDetailMock.mockResolvedValue({
      kind: "ok",
      detail: makeCanonicalDetail({
        destinationHost: "api.linear.app",
        requestedSecretName: "LINEAR_API_KEY",
        permittedActions: ["create-and-link", "decline"],
      }),
    });
    harness.resolveRequestMock.mockResolvedValue({
      kind: "ok",
      body: {
        replayed: false,
        request: makeCanonicalDetail({
          destinationHost: "api.linear.app",
          requestedSecretName: "LINEAR_API_KEY",
          status: "declined",
          resolutionKind: "declined",
          decidedBy: "Test User",
          decidedAt: 9_500,
          permittedActions: [],
        }),
      },
    });
    const onOpenTask = vi.fn();

    renderCard(harness, {
      detail: makeFeedDetail({
        secretName: "LINEAR_API_KEY",
        destination: "api.linear.app",
      }),
      resolved: false,
      origin: {
        taskTitle: "Fix checkout builds",
        agentTitle: "Deploy agent",
        onOpenTask,
      },
      createdAt: null,
    });

    fireEvent.click(
      await screen.findByTestId("secret-grant-request-add-secret"),
    );
    const form = screen.getByTestId("secret-grant-request-create-form");
    const viewAllowedBtn = within(form).getByTestId(
      "secret-grant-request-view-allowed-domains",
    );
    expect(
      within(form)
        .getByTestId("secret-grant-request-limit-destination")
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(form).getByTestId("secret-grant-request-domain-reach-preview")
        .textContent,
    ).toBe(
      "Without a domain limit, this key will follow this environment's network policy.",
    );
    expect(
      within(form)
        .getByTestId("secret-grant-request-domain-reach-preview")
        .textContent.toLowerCase(),
    ).not.toContain("unrestricted");

    expect(viewAllowedBtn.hasAttribute("disabled")).toBe(true);
    fireEvent.click(viewAllowedBtn);
    expect(
      within(form).queryByTestId("secret-grant-request-allowed-domains-panel"),
    ).toBeNull();

    // Back returns direct missing-key user to missing summary, not empty chooser; Dismiss never shows Open task.
    fireEvent.click(within(form).getByTestId("secret-grant-request-back"));
    const summary = await screen.findByTestId(
      "secret-grant-request-missing-summary",
    );
    fireEvent.click(
      within(summary).getByTestId("secret-grant-request-decline"),
    );

    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Request declined");
    expect(
      within(terminal).queryByTestId("secret-grant-request-open-task"),
    ).toBeNull();
    expect(onOpenTask).not.toHaveBeenCalled();
  });

  it("keeps GitHub repair summary open across OAuth cancel until Check again confirms coverage", async () => {
    const harness = await createSignedInHarness();
    const openExternalSpy = vi
      .spyOn(harness.runnerHost, "openExternalLink")
      .mockResolvedValue(undefined);
    const unresolvedGithub = makeCanonicalDetail({
      destinationHost: "api.github.com",
      permittedActions: ["review-managed", "decline"],
      github: {
        environmentKind: "team",
        configured: true,
        covered: false,
        canAcknowledgeCoverage: false,
        canOpenSetup: true,
        secretId: null,
        versionId: null,
        blocker: "needs_installing_admin",
        nextOwner: "team_admin",
        scopeDisclosure:
          "Team GitHub setup updates the shared repository set for Acme.",
        repositoryVerification: {
          status: "unknown",
          repository: null,
          permission: null,
        },
        continuation: {
          url: "https://cloud.traycer.ai/github?token=cont-2",
          expiresAt: 9_999_999_999,
          environmentKind: "team",
          scopeDisclosure:
            "Team GitHub setup updates the shared repository set for Acme.",
        },
      },
    });
    harness.fetchDetailMock
      .mockResolvedValueOnce({ kind: "ok", detail: unresolvedGithub })
      .mockResolvedValueOnce({ kind: "ok", detail: unresolvedGithub })
      .mockResolvedValueOnce({
        kind: "ok",
        detail: makeCanonicalDetail({
          destinationHost: "api.github.com",
          status: "approved",
          resolutionKind: "already_covered",
          decidedBy: "Test User",
          decidedAt: 9_600,
          permittedActions: [],
          github: {
            environmentKind: "team",
            configured: true,
            covered: true,
            canAcknowledgeCoverage: false,
            canOpenSetup: false,
            secretId: SECRET_ID_1,
            versionId: VERSION_ID_1,
            blocker: null,
            nextOwner: "none",
            scopeDisclosure:
              "Team GitHub setup updates the shared repository set for Acme.",
            repositoryVerification: {
              status: "verified",
              repository: "traycerai/traycer",
              permission: "write",
            },
            continuation: null,
          },
        }),
      });
    const onOpenTask = vi.fn();

    renderCard(harness, {
      detail: makeFeedDetail({
        environmentId: "env-team-1",
        teamName: "Acme",
        destination: "api.github.com",
      }),
      resolved: false,
      origin: {
        taskTitle: "Fix checkout builds",
        onOpenTask,
      },
      createdAt: null,
    });

    const summary = await screen.findByTestId(
      "secret-grant-request-github-repair-summary",
    );
    fireEvent.click(
      within(summary).getByTestId("secret-grant-request-sign-in-github"),
    );
    await waitFor(() => {
      expect(openExternalSpy).toHaveBeenCalledWith(
        "https://cloud.traycer.ai/github?token=cont-2",
      );
    });

    // Cancelled OAuth -> Check again keeps the repair summary pending with zero writes.
    fireEvent.click(
      within(summary).getByTestId("secret-grant-request-check-again"),
    );
    await waitFor(() => {
      expect(harness.fetchDetailMock).toHaveBeenCalledTimes(2);
    });
    expect(
      screen.getByTestId("secret-grant-request-github-repair-summary"),
    ).toBeDefined();
    expect(harness.resolveRequestMock).not.toHaveBeenCalled();

    // Once external setup/admin approves and Check again runs, settles closed without showing Open task.
    fireEvent.click(
      within(
        screen.getByTestId("secret-grant-request-github-repair-summary"),
      ).getByTestId("secret-grant-request-check-again"),
    );
    const terminal = await screen.findByTestId("secret-grant-request-terminal");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-heading")
        .textContent,
    ).toBe("Request closed");
    expect(
      within(terminal).getByTestId("secret-grant-request-terminal-body")
        .textContent,
    ).toContain("No permissions changed");
    expect(
      within(terminal).queryByTestId("secret-grant-request-open-task"),
    ).toBeNull();
    expect(onOpenTask).not.toHaveBeenCalled();
  });
});
