import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { profileRecordsSessionResponseSchema } from "@traycer-clients/shared/host-client/profile-record-actions";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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
import { unavailableSignInRequestAuthService } from "@/lib/auth/__tests__/provider-sign-in-request-test-support";
import type { AuthService } from "@/lib/auth/auth-service";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";

const mocks = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    authService: AuthService | null;
  } => ({
    client: null,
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
  version: "1.5.31",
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

function createHarness(): TestHarness {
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
    "providers.startLogin": { major: 1, minor: 8 },
    "providers.awaitLogin": { major: 2, minor: 7 },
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
});

afterEach(() => {
  cleanup();
  mocks.authService?.dispose();
  mocks.authService = null;
  mocks.client = null;
  resetNegotiatedManifests();
  vi.clearAllMocks();
});

describe("Antigravity sign-in method chooser", () => {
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

  it("renders both Antigravity options when state.antigravityCli is present", () => {
    const harness = createHarness();
    renderAddDialog(
      harness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
      null,
    );

    expect(screen.getByRole("radio", { name: /Google account/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Google Cloud/ })).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
  });

  it("hides chooser when antigravityCli is null/omitted, for other providers, and for ambient Terminal rows", () => {
    const noCliNullHarness = createHarness();
    renderAddDialog(
      noCliNullHarness,
      makeProviderState("antigravity", [], null),
      null,
    );
    expect(screen.queryByRole("radio", { name: /Google Cloud/ })).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    const noCliOmittedHarness = createHarness();
    renderAddDialog(
      noCliOmittedHarness,
      makeProviderState("antigravity", [], undefined),
      null,
    );
    expect(screen.queryByRole("radio", { name: /Google Cloud/ })).toBeNull();
    cleanup();
    resetNegotiatedManifests();

    const claudeHarness = createHarness();
    renderAddDialog(
      claudeHarness,
      makeProviderState("claude-code", [], undefined),
      null,
    );
    expect(screen.queryByRole("radio", { name: /Google Cloud/ })).toBeNull();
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
    const reauthHarness = createHarness();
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
    expect(screen.queryByRole("radio", { name: /Google account/ })).toBeNull();
    expect(screen.queryByRole("radio", { name: /Google Cloud/ })).toBeNull();
  });

  it("hides chooser and sends antigravityMethod: null for environment Add targets and environment reauth panels", async () => {
    expect(
      supportsAntigravitySignInMethodChooser({
        providerId: "antigravity",
        antigravityCli: DEFAULT_ANTIGRAVITY_CLI,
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
        selectedMethod: "agent-platform",
      }),
    ).toBeNull();

    const addHarness = createHarness();
    renderAddDialog(
      addHarness,
      makeProviderState("antigravity", [], DEFAULT_ANTIGRAVITY_CLI),
      { kind: "environment", environmentId: "env_1", profileId: null },
    );
    expect(screen.queryByRole("radio", { name: /Google Cloud/ })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      const startCall = addHarness.messenger.calls.find(
        (call) => call.method === "providers.startLogin",
      );
      expect(startCall).toBeDefined();
      expect(startCall?.params).not.toHaveProperty("antigravityMethod");
    });
    cleanup();
    resetNegotiatedManifests();

    const envProfile = makeProfile({
      profileId: "ag-env-1",
      kind: "managed",
      label: "Team Profile",
      badgeText: null,
      status: "unauthenticated",
      antigravityAuthMethod: "agent-platform",
    });
    const reauthHarness = createHarness();
    renderReauthPanel(
      reauthHarness,
      makeProviderState("antigravity", [envProfile], DEFAULT_ANTIGRAVITY_CLI),
      envProfile,
      "env_1",
    );
    expect(screen.queryByRole("radio", { name: /Google Cloud/ })).toBeNull();
    await waitFor(() => {
      const startCall = reauthHarness.messenger.calls.find(
        (call) => call.method === "providers.startLogin",
      );
      expect(startCall).toBeDefined();
      expect(startCall?.params).not.toHaveProperty("antigravityMethod");
    });
  });

  it.each([
    { labelPattern: /Google account/, expectedMethod: "oauth-personal" },
    { labelPattern: /Google Cloud/, expectedMethod: "agent-platform" },
  ] as const)(
    "dispatches providers.startLogin with explicit antigravityMethod=$expectedMethod in Add dialog",
    async ({ labelPattern, expectedMethod }) => {
      const harness = createHarness();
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

  it("preselects Google Cloud from antigravityAuthMethod (never badgeText) even when signed out, and sends explicit oauth-personal when switched back", async () => {
    const badgeOnlyProfile = makeProfile({
      profileId: "ag-badge-ignored",
      kind: "managed",
      label: "Personal With Old Badge",
      badgeText: "Google Cloud",
      status: "configured",
      antigravityAuthMethod: null,
    });
    const harnessBadgeIgnored = createHarness();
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

    const cloudProfile = makeProfile({
      profileId: "ag-cloud-1",
      kind: "managed",
      label: "Cloud Profile",
      badgeText: null,
      status: "unauthenticated",
      antigravityAuthMethod: "agent-platform",
    });
    const harness2 = createHarness();
    renderReauthPanel(
      harness2,
      makeProviderState("antigravity", [cloudProfile], DEFAULT_ANTIGRAVITY_CLI),
      cloudProfile,
      null,
    );
    const cloudRadio = screen.getByRole("radio", {
      name: /Google Cloud/,
    });
    expect(cloudRadio.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("radio", { name: /Google account/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      const startCall = harness2.messenger.calls.find(
        (call) => call.method === "providers.startLogin",
      );
      expect(startCall?.params).toMatchObject({
        providerId: "antigravity",
        profileId: cloudProfile.profileId,
        antigravityMethod: "oauth-personal",
      });
    });
  });
});
