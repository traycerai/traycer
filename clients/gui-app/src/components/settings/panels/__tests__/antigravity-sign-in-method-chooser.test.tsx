import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { profileRecordsSessionResponseSchema } from "@traycer-clients/shared/host-client/profile-record-actions";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "@traycer-clients/shared/host-transport/ws-factory";
import { WsRpcClient } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ProviderCliState,
  ProviderId,
  ProviderLoginTarget,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { AddProviderProfileDialog } from "@/components/settings/panels/add-provider-profile-dialog";
import {
  antigravityMethodForStartRequest,
  supportsAntigravitySignInMethodChooser,
} from "@/components/settings/panels/antigravity-sign-in-method-model";
import { ProviderProfileReauthPanel } from "@/components/settings/panels/provider-profile-reauth-panel";
import { provider } from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useProvidersStartLoginForClient } from "@/hooks/providers/use-providers-start-login-mutation";
import { unavailableSignInRequestAuthService } from "@/lib/auth/__tests__/provider-sign-in-request-test-support";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  buildEnvironmentClient,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

const mocks = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    credentialRefusal: string | null;
    authService: AuthService | null;
  } => ({
    client: null,
    credentialRefusal: null,
    authService: null,
  }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => mocks.client,
    useHostBinding: () =>
      mocks.client === null
        ? null
        : { hostId: HOST_ID, hostClient: mocks.client },
    useAuthService: () => {
      if (mocks.authService === null) {
        throw new Error("authService fixture not initialized");
      }
      return mocks.authService;
    },
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => mocks.client,
    useHostBinding: () =>
      mocks.client === null
        ? null
        : { hostId: HOST_ID, hostClient: mocks.client },
    useAuthService: () => {
      if (mocks.authService === null) {
        throw new Error("authService fixture not initialized");
      }
      return mocks.authService;
    },
  };
});

vi.mock("@/hooks/host/use-host-credential-refusal", () => ({
  useHostCredentialRefusal: () => mocks.credentialRefusal,
}));

vi.mock("@/lib/links/open-link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/links/open-link")>();
  return {
    ...actual,
    useOpenLink: () => () => Promise.resolve(),
  };
});

const HOST_ID = "antigravity-sign-in-method-host";
const SANDBOX_REFUSAL =
  "Credentials for Antigravity are managed in your Traycer account; add or change them on its Secrets page.";

function makeProfile(input: {
  readonly profileId: string;
  readonly kind: "managed" | "ambient";
  readonly label: string;
  readonly badgeText: string | null;
  readonly status: "configured" | "authenticated" | "unauthenticated";
  readonly antigravityAuthMethod: ProviderProfile["antigravityAuthMethod"];
}): ProviderProfile {
  return {
    profileId: input.profileId,
    enabled: true,
    kind: input.kind,
    authType: "oauth",
    label: input.label,
    auth: {
      status: input.status,
      badgeText: input.badgeText,
      label: null,
      detail: null,
    },
    identity: { email: null, tier: null, accountUuid: null },
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
    ...(input.antigravityAuthMethod === undefined
      ? {}
      : { antigravityAuthMethod: input.antigravityAuthMethod }),
  };
}

const DEFAULT_ANTIGRAVITY_CLI = {
  path: "/opt/agy",
  version: "1.5.23",
} as const;

function makeProviderState(
  providerId: ProviderId,
  profiles: readonly ProviderProfile[],
  antigravityCli: ProviderCliState["antigravityCli"],
): ProviderCliState {
  const base = provider(providerId, [...profiles]);
  return {
    ...base,
    selected: { kind: "bundled" },
    loginCapability: {
      oauthArgs: null,
      token: null,
      codePaste: {},
      terminalLogin: null,
      remoteSafe: null,
      selfOpensBrowser: null,
    },
    ...(antigravityCli === undefined ? {} : { antigravityCli }),
  };
}

interface TestHarness {
  readonly client: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly queryClient: QueryClient;
}

function createHarness(startMinor: number): TestHarness {
  const { client, messenger } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "providers.startLogin": () => ({
        started: true,
        profileId: "created-antigravity-profile",
        url: null,
        userCode: null,
        failure: null,
        pending: null,
        pack: null,
        targetRefusal: null,
        acceptsCode: null,
      }),
      "providers.awaitLogin": () => new Promise<never>(() => undefined),
      "providers.cancelLogin": () => ({ cancelled: true }),
    },
  });
  mocks.client = client;
  recordNegotiatedHostManifest(HOST_ID, {
    "providers.startLogin": { major: 1, minor: startMinor },
    "providers.awaitLogin": { major: 2, minor: 5 },
    "providers.cancelLogin": { major: 1, minor: 2 },
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return { client, messenger, queryClient };
}

function renderAddDialog(
  harness: TestHarness,
  state: ProviderCliState,
  target: ProviderLoginTarget | null,
): void {
  render(
    <QueryClientProvider client={harness.queryClient}>
      <TooltipProvider>
        <AddProviderProfileDialog
          state={state}
          client={harness.client}
          isLocalHost
          open
          target={target}
          targetResult={null}
          onOpenChange={vi.fn()}
          onFailedAttempt={vi.fn()}
          onProfileCreated={vi.fn()}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function renderReauthPanel(
  harness: TestHarness,
  state: ProviderCliState,
  profile: ProviderProfile,
  recordEnvironmentId: string | null,
): void {
  render(
    <QueryClientProvider client={harness.queryClient}>
      <TooltipProvider>
        <ProviderProfileReauthPanel
          state={state}
          profile={profile}
          recordEnvironmentId={recordEnvironmentId}
          isLocalHost
          onSameAccountReconnected={null}
          onCancel={vi.fn()}
          onDone={vi.fn()}
          signInOutcomes={null}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.authService = unavailableSignInRequestAuthService();
  mocks.credentialRefusal = null;
});

afterEach(() => {
  cleanup();
  mocks.authService?.dispose();
  mocks.authService = null;
  mocks.client = null;
  mocks.credentialRefusal = null;
  resetNegotiatedManifests();
  vi.clearAllMocks();
});

describe("Antigravity sign-in method chooser & v1.8 version gate", () => {
  it("accepts antigravity in profileRecordsSessionResponseSchema providerKeys", () => {
    const parsed = profileRecordsSessionResponseSchema.parse({
      enabled: true,
      environmentRevision: "1",
      records: [],
      removed: [],
      aliases: [],
      providerKeys: [
        {
          profileId: "p-ag-key",
          providerId: "antigravity",
          state: "live",
          signInNumber: "1",
          recordRevision: "1",
          personIntentNumber: "1",
          removedAt: null,
        },
      ],
    });
    expect(parsed.enabled).toBe(true);
  });

  it("renders all three Antigravity options when state.antigravityCli is present on providers.startLogin@1.8", () => {
    const harness = createHarness(8);
    renderAddDialog(
      harness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
      null,
    );

    expect(screen.getByRole("radio", { name: /Google account/ })).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Google Cloud/ })).toBeTruthy();
  });

  it("hides chooser when providers.startLogin < 1.8, antigravityCli is null/omitted, on sandbox, for other providers, and for ambient Terminal rows", () => {
    const v17Harness = createHarness(7);
    renderAddDialog(
      v17Harness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
      null,
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    const noCliNullHarness = createHarness(8);
    renderAddDialog(
      noCliNullHarness,
      makeProviderState("antigravity", [], null),
      null,
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    const noCliOmittedHarness = createHarness(8);
    renderAddDialog(
      noCliOmittedHarness,
      makeProviderState("antigravity", [], undefined),
      null,
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    mocks.credentialRefusal = SANDBOX_REFUSAL;
    const sandboxHarness = createHarness(8);
    renderAddDialog(
      sandboxHarness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
      null,
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    cleanup();
    resetNegotiatedManifests();
    mocks.credentialRefusal = null;

    const claudeHarness = createHarness(8);
    renderAddDialog(
      claudeHarness,
      makeProviderState("claude-code", [], undefined),
      null,
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    const ambientProfile = makeProfile({
      profileId: "ambient",
      kind: "ambient",
      label: "Terminal account",
      badgeText: null,
      status: "unauthenticated",
      antigravityAuthMethod: null,
    });
    const reauthHarness = createHarness(8);
    renderReauthPanel(
      reauthHarness,
      makeProviderState(
        "antigravity",
        [ambientProfile],
        DEFAULT_ANTIGRAVITY_CLI,
      ),
      ambientProfile,
      null,
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    expect(screen.queryByRole("radio", { name: /Google Cloud/ })).toBeNull();
  });

  it("hides chooser and sends antigravityMethod: null for environment Add targets and environment reauth panels", async () => {
    expect(
      supportsAntigravitySignInMethodChooser({
        providerId: "antigravity",
        antigravityCli: DEFAULT_ANTIGRAVITY_CLI,
        credentialRefusal: null,
        loginVersion: { major: 1, minor: 8 },
        isManagedProfile: true,
        loginTarget: {
          kind: "environment",
          environmentId: "env_1",
          profileId: null,
        },
      }),
    ).toBe(false);
    expect(
      antigravityMethodForStartRequest({
        chooserSupported: false,
        selectedMethod: "oauth-business",
      }),
    ).toBeNull();

    const addHarness = createHarness(8);
    renderAddDialog(
      addHarness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
      { kind: "environment", environmentId: "env_1", profileId: null },
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      const startCall = addHarness.messenger.calls.find(
        (call) => call.method === "providers.startLogin",
      );
      expect(startCall).toBeDefined();
      expect(startCall?.params).not.toHaveProperty("antigravityMethod");
      expect(startCall?.requiredHostMethodVersion).toEqual({
        method: "providers.startLogin",
        version: { major: 1, minor: 5 },
      });
    });
    cleanup();
    resetNegotiatedManifests();

    const envProfile = makeProfile({
      profileId: "ag-env-1",
      kind: "managed",
      label: "Team Profile",
      badgeText: null,
      status: "unauthenticated",
      antigravityAuthMethod: "oauth-business",
    });
    const reauthHarness = createHarness(8);
    renderReauthPanel(
      reauthHarness,
      makeProviderState("antigravity", [envProfile], DEFAULT_ANTIGRAVITY_CLI),
      envProfile,
      "env_1",
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    await waitFor(() => {
      const startCall = reauthHarness.messenger.calls.find(
        (call) => call.method === "providers.startLogin",
      );
      expect(startCall).toBeDefined();
      expect(startCall?.params).not.toHaveProperty("antigravityMethod");
      expect(startCall?.requiredHostMethodVersion).toEqual({
        method: "providers.startLogin",
        version: { major: 1, minor: 6 },
      });
    });
  });

  it.each([
    { labelPattern: /Google account/, expectedMethod: "oauth-personal" },
    { labelPattern: /Gemini Enterprise/, expectedMethod: "oauth-business" },
    { labelPattern: /Google Cloud/, expectedMethod: "agent-platform" },
  ] as const)(
    "dispatches providers.startLogin with explicit antigravityMethod=$expectedMethod in Add dialog",
    async ({ labelPattern, expectedMethod }) => {
      const harness = createHarness(8);
      renderAddDialog(
        harness,
        makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
        null,
      );

      fireEvent.click(screen.getByRole("radio", { name: labelPattern }));
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

      await waitFor(() => {
        const startCall = harness.messenger.calls.find(
          (call) => call.method === "providers.startLogin",
        );
        expect(startCall?.params).toMatchObject({
          providerId: "antigravity",
          antigravityMethod: expectedMethod,
        });
      });
    },
  );

  it("preselects Enterprise/Cloud from antigravityAuthMethod (never badgeText) even when signed out, and sends explicit oauth-personal when switched back", async () => {
    const cloudProfile = makeProfile({
      profileId: "ag-cloud-1",
      kind: "managed",
      label: "Cloud Profile",
      badgeText: null,
      status: "unauthenticated",
      antigravityAuthMethod: "agent-platform",
    });
    const harness1 = createHarness(8);
    renderReauthPanel(
      harness1,
      makeProviderState("antigravity", [cloudProfile], DEFAULT_ANTIGRAVITY_CLI),
      cloudProfile,
      null,
    );
    const cloudRadio = screen.getByRole("radio", {
      name: /Google Cloud/,
    });
    expect(cloudRadio.getAttribute("aria-checked")).toBe("true");
    cleanup();
    resetNegotiatedManifests();

    const badgeOnlyProfile = makeProfile({
      profileId: "ag-badge-ignored",
      kind: "managed",
      label: "Personal With Old Badge",
      badgeText: "Gemini Enterprise",
      status: "configured",
      antigravityAuthMethod: null,
    });
    const harnessBadgeIgnored = createHarness(8);
    renderReauthPanel(
      harnessBadgeIgnored,
      makeProviderState(
        "antigravity",
        [badgeOnlyProfile],
        DEFAULT_ANTIGRAVITY_CLI,
      ),
      badgeOnlyProfile,
      null,
    );
    expect(
      screen
        .getByRole("radio", { name: /Google account/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    cleanup();
    resetNegotiatedManifests();

    const enterpriseProfile = makeProfile({
      profileId: "ag-biz-1",
      kind: "managed",
      label: "Enterprise Profile",
      badgeText: null,
      status: "unauthenticated",
      antigravityAuthMethod: "oauth-business",
    });
    const harness2 = createHarness(8);
    renderReauthPanel(
      harness2,
      makeProviderState(
        "antigravity",
        [enterpriseProfile],
        DEFAULT_ANTIGRAVITY_CLI,
      ),
      enterpriseProfile,
      null,
    );
    const enterpriseRadio = screen.getByRole("radio", {
      name: /Gemini Enterprise/,
    });
    expect(enterpriseRadio.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("radio", { name: /Google account/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      const startCall = harness2.messenger.calls.find(
        (call) => call.method === "providers.startLogin",
      );
      expect(startCall?.params).toMatchObject({
        providerId: "antigravity",
        profileId: enterpriseProfile.profileId,
        antigravityMethod: "oauth-personal",
      });
    });
  });

  interface CapturedSocket {
    onopen: ((event: WebSocketOpenEvent) => void) | null;
    onmessage: ((event: WebSocketMessageEvent) => void) | null;
    onerror: ((event: WebSocketErrorEvent) => void) | null;
    onclose: ((event: WebSocketCloseEvent) => void) | null;
  }

  function patchManifestEntry(
    manifest: unknown,
    method: string,
    version: { readonly major: number; readonly minor: number },
  ): unknown {
    if (
      typeof manifest !== "object" ||
      manifest === null ||
      !(method in manifest)
    ) {
      return manifest;
    }
    return { ...manifest, [method]: version };
  }

  function createV17WsRequester(): {
    readonly requester: HostClient<HostRpcRegistry>;
    readonly rawFrames: string[];
    readonly sockets: CapturedSocket[];
  } {
    const rawFrames: string[] = [];
    const sockets: CapturedSocket[] = [];
    const factory: IWebSocketFactory = {
      create(): WebSocketLike {
        const socket: CapturedSocket & WebSocketLike = {
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(data: string): void {
            rawFrames.push(data);
          },
          close(): void {},
        };
        sockets.push(socket);
        return socket;
      },
    };
    const wsClient = new WsRpcClient<HostRpcRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostRpcRegistry,
      requestId: () => "req-v17-gate",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const entry = hostEntryFixture(HOST_ID);
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      schedulingPolicy: hostRpcSchedulingPolicy,
      requestCoordinator: null,
      findHostById: (id) => (id === HOST_ID ? entry : null),
      messenger: wsClient,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-v17",
      }),
    );
    return { requester: spine.createRequester(entry), rawFrames, sockets };
  }

  function sendOpenAckAtV17(socket: CapturedSocket, openRaw: string): void {
    const openParsed: unknown = JSON.parse(openRaw);
    const openManifest =
      typeof openParsed === "object" &&
      openParsed !== null &&
      "manifest" in openParsed
        ? openParsed.manifest
        : {};
    const openOptional =
      typeof openParsed === "object" &&
      openParsed !== null &&
      "optionalManifest" in openParsed
        ? openParsed.optionalManifest
        : {};
    const v17 = { major: 1, minor: 7 };
    socket.onmessage?.({
      data: JSON.stringify({
        kind: "openAck",
        manifest: patchManifestEntry(openManifest, "providers.startLogin", v17),
        optionalManifest: patchManifestEntry(
          openOptional,
          "providers.startLogin",
          v17,
        ),
      }),
    });
  }

  it("attaches RequiredHostMethodVersion(1, 8) only when antigravityMethod is set", async () => {
    const mockHarness = createHarness(8);
    const mockWrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={mockHarness.queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => useProvidersStartLoginForClient(mockHarness.client),
      { wrapper: mockWrapper },
    );

    await result.current.mutateAsync({
      providerId: "antigravity",
      profileId: "p1",
      createProfile: null,
      holderId: "holder-v18-required",
      target: null,
      antigravityMethod: "oauth-business",
    });
    expect(mockHarness.messenger.calls[0]?.requiredHostMethodVersion).toEqual({
      method: "providers.startLogin",
      version: { major: 1, minor: 8 },
    });

    await result.current.mutateAsync({
      providerId: "antigravity",
      profileId: "p1",
      createProfile: null,
      holderId: "holder-v18-default",
      target: null,
      antigravityMethod: null,
    });
    expect(
      mockHarness.messenger.calls[1]?.requiredHostMethodVersion,
    ).toBeNull();
  });

  it("rejects with HostMethodVersionUnsatisfiedError on a 1.7 WsRpcClient before sending any request frame", async () => {
    const { requester, rawFrames, sockets } = createV17WsRequester();
    const wsQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const wsWrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={wsQueryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => useProvidersStartLoginForClient(requester),
      { wrapper: wsWrapper },
    );

    const pending = result.current.mutateAsync({
      providerId: "antigravity",
      profileId: "p1",
      createProfile: null,
      holderId: "holder-gate",
      target: null,
      antigravityMethod: "oauth-business",
    });
    const outcome = pending.then(
      () => null,
      (error: unknown) => error,
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    sockets[0]?.onopen?.({ type: "open" });
    await waitFor(() => {
      expect(rawFrames).toHaveLength(1);
    });
    sendOpenAckAtV17(sockets[0], rawFrames[0] ?? "{}");

    const rejected = await outcome;
    expect(rejected).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
    expect(rawFrames).toHaveLength(1);
    expect(rawFrames[0]).toContain('"kind":"open"');
  });
});
