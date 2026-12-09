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
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  HostMethodVersionUnsatisfiedError,
  negotiatedVersionMeetsRequirement,
  type HostRequestOptions,
  type IHostMessenger,
} from "@traycer-clients/shared/host-transport/host-messenger";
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
import { hostEntryFixture } from "@/lib/environment/__tests__/environment-test-support";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

const mocks = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
  } => ({
    client: null,
  }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => mocks.client,
    useHostBinding: () => null,
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => mocks.client,
    useHostBinding: () => null,
  };
});

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => HOST_ID,
}));

vi.mock("@/lib/links/open-link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/links/open-link")>();
  return {
    ...actual,
    useOpenLink: () => () => Promise.resolve(),
  };
});

const HOST_ID = "antigravity-sign-in-method-host";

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

/**
 * The wire's own pre-send floor check (both transports refuse a request whose
 * `requiredHostMethodVersion` the connection's manifest does not clear).
 */
function gatedAtStartMinor(
  inner: MockHostMessenger<HostRpcRegistry>,
  wireStartMinor: number,
): IHostMessenger<HostRpcRegistry> {
  const refuseBelowFloor = (
    method: string,
    options: HostRequestOptions,
  ): void => {
    const requirement = options.requiredHostMethodVersion;
    if (requirement === null) return;
    const negotiated = { major: 1, minor: wireStartMinor };
    if (negotiatedVersionMeetsRequirement(negotiated, requirement)) return;
    throw new HostMethodVersionUnsatisfiedError({
      requirement,
      negotiated,
      requestId: "req-refused",
      method,
      hostId: HOST_ID,
    });
  };
  return {
    request: (method, params, options) => {
      refuseBelowFloor(method, options);
      return inner.request(method, params, options);
    },
    requestWithResponseTimeout: (method, params, timeoutMs, options) => {
      refuseBelowFloor(method, options);
      return inner.requestWithResponseTimeout(
        method,
        params,
        timeoutMs,
        options,
      );
    },
  };
}

function createHarness(
  startMinor: number,
  wireStartMinor: number | null,
): TestHarness {
  const entry = hostEntryFixture(HOST_ID);
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${HOST_ID}`,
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
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    schedulingPolicy: hostRpcSchedulingPolicy,
    findHostById: (id) => (id === HOST_ID ? entry : null),
    messenger:
      wireStartMinor === null
        ? messenger
        : gatedAtStartMinor(messenger, wireStartMinor),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(entry);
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

function renderAddDialog(harness: TestHarness, state: ProviderCliState): void {
  render(
    <QueryClientProvider client={harness.queryClient}>
      <TooltipProvider>
        <AddProviderProfileDialog
          state={state}
          client={harness.client}
          isLocalHost
          open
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
): void {
  render(
    <QueryClientProvider client={harness.queryClient}>
      <TooltipProvider>
        <ProviderProfileReauthPanel
          state={state}
          profile={profile}
          isLocalHost
          onSameAccountReconnected={null}
          onCancel={vi.fn()}
          onDone={vi.fn()}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.client = null;
  resetNegotiatedManifests();
  vi.clearAllMocks();
});

describe("Antigravity sign-in method chooser & v1.8 version gate", () => {
  it("renders all three Antigravity options when state.antigravityCli is present on providers.startLogin@1.8", () => {
    const harness = createHarness(8, null);
    renderAddDialog(
      harness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
    );

    expect(screen.getByRole("radio", { name: /Google account/ })).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Google Cloud/ })).toBeTruthy();
  });

  it("hides chooser when providers.startLogin < 1.8, antigravityCli is null/omitted, for other providers, and for ambient Terminal rows", () => {
    const v17Harness = createHarness(7, null);
    renderAddDialog(
      v17Harness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    const noCliNullHarness = createHarness(8, null);
    renderAddDialog(
      noCliNullHarness,
      makeProviderState("antigravity", [], null),
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    const noCliOmittedHarness = createHarness(8, null);
    renderAddDialog(
      noCliOmittedHarness,
      makeProviderState("antigravity", [], undefined),
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    const claudeHarness = createHarness(8, null);
    renderAddDialog(
      claudeHarness,
      makeProviderState("claude-code", [], undefined),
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
    const reauthHarness = createHarness(8, null);
    renderReauthPanel(
      reauthHarness,
      makeProviderState(
        "antigravity",
        [ambientProfile],
        DEFAULT_ANTIGRAVITY_CLI,
      ),
      ambientProfile,
    );
    expect(
      screen.queryByRole("radio", { name: /Gemini Enterprise/ }),
    ).toBeNull();
    expect(screen.queryByRole("radio", { name: /Google Cloud/ })).toBeNull();
  });

  it.each([
    { labelPattern: /Google account/, expectedMethod: "oauth-personal" },
    { labelPattern: /Gemini Enterprise/, expectedMethod: "oauth-business" },
    { labelPattern: /Google Cloud/, expectedMethod: "agent-platform" },
  ] as const)(
    "dispatches providers.startLogin with explicit antigravityMethod=$expectedMethod in Add dialog",
    async ({ labelPattern, expectedMethod }) => {
      const harness = createHarness(8, null);
      renderAddDialog(
        harness,
        makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
      );

      fireEvent.click(screen.getByRole("radio", { name: labelPattern }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Link account" }),
      );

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
    const harness1 = createHarness(8, null);
    renderReauthPanel(
      harness1,
      makeProviderState("antigravity", [cloudProfile], DEFAULT_ANTIGRAVITY_CLI),
      cloudProfile,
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
    const harnessBadgeIgnored = createHarness(8, null);
    renderReauthPanel(
      harnessBadgeIgnored,
      makeProviderState(
        "antigravity",
        [badgeOnlyProfile],
        DEFAULT_ANTIGRAVITY_CLI,
      ),
      badgeOnlyProfile,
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
    const harness2 = createHarness(8, null);
    renderReauthPanel(
      harness2,
      makeProviderState(
        "antigravity",
        [enterpriseProfile],
        DEFAULT_ANTIGRAVITY_CLI,
      ),
      enterpriseProfile,
    );
    const enterpriseRadio = screen.getByRole("radio", {
      name: /Gemini Enterprise/,
    });
    expect(enterpriseRadio.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("radio", { name: /Google account/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Link account" }),
    );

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
    const mockHarness = createHarness(8, null);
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

describe("Antigravity sign-in on the host's old and new lines", () => {
  // A 1.5.5 host: `providers.startLogin` 1.4, and an Antigravity row with no
  // `antigravityCli`.
  const OLD_START_MINOR = 4;
  const NEW_START_MINOR = 8;

  function startLoginCalls(harness: TestHarness) {
    return harness.messenger.calls.filter(
      (call) => call.method === "providers.startLogin",
    );
  }

  function reauthProfile(): ProviderProfile {
    return makeProfile({
      profileId: "ag-line-1",
      kind: "managed",
      label: "Line Profile",
      badgeText: null,
      status: "unauthenticated",
      antigravityAuthMethod: "oauth-business",
    });
  }

  it("old line: Add shows no chooser and starts without a method or a floor", async () => {
    const harness = createHarness(OLD_START_MINOR, null);
    renderAddDialog(harness, makeProviderState("antigravity", [], undefined));
    expect(screen.queryByRole("radio")).toBeNull();

    fireEvent.click(
      await screen.findByRole("button", { name: "Link account" }),
    );

    await waitFor(() => {
      expect(startLoginCalls(harness)).toHaveLength(1);
    });
    const [call] = startLoginCalls(harness);
    expect(call.params).not.toHaveProperty("antigravityMethod");
    expect(call.requiredHostMethodVersion).toBeNull();
  });

  it("old line: Sign in again shows no chooser and starts by itself without a method", async () => {
    const harness = createHarness(OLD_START_MINOR, null);
    const profile = reauthProfile();
    renderReauthPanel(
      harness,
      makeProviderState("antigravity", [profile], undefined),
      profile,
    );
    expect(screen.queryByRole("radio")).toBeNull();

    await waitFor(() => {
      expect(startLoginCalls(harness)).toHaveLength(1);
    });
    const [call] = startLoginCalls(harness);
    expect(call.params).not.toHaveProperty("antigravityMethod");
    expect(call.requiredHostMethodVersion).toBeNull();
  });

  it("old line: a listed agy CLI without a 1.8 start line still shows no chooser", () => {
    const harness = createHarness(OLD_START_MINOR, null);
    renderAddDialog(
      harness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
    );
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("new line: Sign in again shows the chooser, waits for the person, then sends the stored method with the 1.8 floor", async () => {
    const harness = createHarness(NEW_START_MINOR, null);
    const profile = reauthProfile();
    renderReauthPanel(
      harness,
      makeProviderState("antigravity", [profile], DEFAULT_ANTIGRAVITY_CLI),
      profile,
    );
    expect(
      screen
        .getByRole("radio", { name: /Gemini Enterprise/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(startLoginCalls(harness)).toHaveLength(0);

    fireEvent.click(
      await screen.findByRole("button", { name: "Link account" }),
    );

    await waitFor(() => {
      expect(startLoginCalls(harness)).toHaveLength(1);
    });
    const [call] = startLoginCalls(harness);
    expect(call.params).toMatchObject({ antigravityMethod: "oauth-business" });
    expect(call.requiredHostMethodVersion).toEqual({
      method: "providers.startLogin",
      version: { major: 1, minor: 8 },
    });
  });

  function answerStartWith(
    harness: TestHarness,
    acceptsCode: boolean | null,
  ): void {
    harness.messenger.setHandlers({
      "providers.startLogin": () => ({
        started: true,
        profileId: "created-antigravity-profile",
        url: "https://accounts.google.com/o/oauth2/auth?state=s1",
        userCode: null,
        failure: null,
        pending: null,
        pack: null,
        targetRefusal: null,
        acceptsCode,
      }),
      "providers.awaitLogin": () => new Promise<never>(() => undefined),
      "providers.cancelLogin": () => ({ cancelled: true }),
    });
  }

  it("old line: Add waits with no paste field when the 1.5.5 row has no paste capability", async () => {
    const harness = createHarness(OLD_START_MINOR, null);
    answerStartWith(harness, null);
    const state = makeProviderState("antigravity", [], undefined);
    renderAddDialog(harness, {
      ...state,
      loginCapability:
        state.loginCapability === null
          ? null
          : { ...state.loginCapability, codePaste: null },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Link account" }),
    );

    expect(await screen.findByText(/Approve sign-in/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Submit code" })).toBeNull();
  });

  it("new line: Add shows the paste field when the start answer says it takes a code", async () => {
    const harness = createHarness(NEW_START_MINOR, null);
    answerStartWith(harness, true);
    const state = makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI);
    renderAddDialog(harness, {
      ...state,
      loginCapability:
        state.loginCapability === null
          ? null
          : { ...state.loginCapability, codePaste: null },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Link account" }),
    );

    expect(
      await screen.findByRole("button", { name: "Submit code" }),
    ).toBeTruthy();
  });

  it("says the host needs an update when the wire refuses a method start below 1.8 before sending it", async () => {
    // The app believes 1.8; the connection carrying the request is on 1.7.
    const harness = createHarness(NEW_START_MINOR, 7);
    renderAddDialog(
      harness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Link account" }),
    );

    expect(await screen.findByText(HOST_UNSUPPORTED_MESSAGE)).toBeTruthy();
    expect(startLoginCalls(harness)).toHaveLength(0);
  });
});

describe("supportsAntigravitySignInMethodChooser", () => {
  const chooser = (input: {
    readonly loginVersion: { readonly major: number; readonly minor: number };
    readonly antigravityCli: ProviderCliState["antigravityCli"];
    readonly isManagedProfile: boolean;
  }): boolean =>
    supportsAntigravitySignInMethodChooser({
      providerId: "antigravity",
      ...input,
    });

  it("is offered on the new lines only: startLogin 1.8 and a listed agy CLI", () => {
    const base = {
      antigravityCli: DEFAULT_ANTIGRAVITY_CLI,
      isManagedProfile: true,
    } as const;
    expect(chooser({ ...base, loginVersion: { major: 1, minor: 8 } })).toBe(
      true,
    );
    expect(chooser({ ...base, loginVersion: { major: 1, minor: 4 } })).toBe(
      false,
    );
    expect(
      chooser({
        ...base,
        antigravityCli: null,
        loginVersion: { major: 1, minor: 8 },
      }),
    ).toBe(false);
    expect(
      chooser({
        ...base,
        isManagedProfile: false,
        loginVersion: { major: 1, minor: 8 },
      }),
    ).toBe(false);
  });

  it("sends the chosen method only when the chooser is offered", () => {
    expect(
      antigravityMethodForStartRequest({
        chooserSupported: true,
        selectedMethod: "oauth-personal",
      }),
    ).toBe("oauth-personal");
    expect(
      antigravityMethodForStartRequest({
        chooserSupported: false,
        selectedMethod: "oauth-business",
      }),
    ).toBeNull();
  });
});
