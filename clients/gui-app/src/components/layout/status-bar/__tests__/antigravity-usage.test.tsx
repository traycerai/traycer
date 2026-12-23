/**
 * Antigravity usage is requested only from a host that negotiated
 * `host.getRateLimitUsage@6.1`. The real status bar cluster, settings card and
 * usage popover read it through a real `HostClient`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { focusManager, type QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ProviderRateLimits } from "@traycer/protocol/host";
import type {
  ProviderAuthStatus,
  ProviderId,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { profile } from "@/components/chat/composer/__tests__/profile-rate-limit-fixtures";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { useRateLimitProfileSelection } from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import { useStatusBarWindowedProviders } from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import {
  HOST_METHOD_POLL_TABLE,
  hostRpcSchedulingPolicy,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import { ANTIGRAVITY_USAGE_REQUIREMENT } from "@/lib/rate-limits/antigravity-usage-capability";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { buildProviderRateLimitEnvelopeFromSnapshot } from "@/lib/rate-limits/rate-limit-envelope";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import { __resetProviderRateLimitFetchesForTests } from "@/lib/rate-limits/provider-rate-limit-fetch";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

const initialViewportWidth = window.innerWidth;

let harnessClient: HostRequester<
  typeof import("@/lib/host").hostRpcRegistry
> | null = null;
let providerStates: ProvidersListResponse["providers"] = [];
const openSettings = vi.hoisted(() => vi.fn());
const environmentBinding = vi.hoisted(() => ({
  current: "local" as "local" | "team" | "unresolved",
}));
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  useHostEnvironmentBindings: () => ({
    ownSettingsHostIds:
      environmentBinding.current === "local" ? ["host-a"] : [],
    byHostId:
      environmentBinding.current === "team"
        ? new Map([["host-a", { explicit: true }]])
        : new Map(),
  }),
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => harnessClient,
    useAuthService: () => ({
      setProfileRecordEnabled: () =>
        Promise.reject(new Error("Unexpected profile availability write")),
    }),
  };
});

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({ data: { providers: providerStates } }),
  useProvidersListForClient: () => ({ data: { providers: providerStates } }),
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "mock-local",
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings }),
  useSystemOverlayActive: () => false,
}));

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: 0,
    refetch: () => Promise.resolve({}),
  }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: (args: {
      select: (state: { location: { pathname: string } }) => unknown;
    }) => args.select({ location: { pathname: "/" } }),
  };
});

import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { RateLimitPopover } from "@/components/layout/header/rate-limit-popover";
import { StatusBarRateLimitCluster } from "@/components/layout/status-bar/status-bar-rate-limit-cluster";
import { ProviderRateLimitForProvider } from "@/components/settings/panels/provider-rate-limit-section";

const HOST_ID = "mock-local";

interface UsageHarness {
  readonly queryClient: QueryClient;
  readonly calledProviderIds: Array<ProviderId | undefined>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
}

function negotiateUsageVersion(minor: number): void {
  recordNegotiatedHostManifest(HOST_ID, {
    "host.getRateLimitUsage": { major: 6, minor },
  });
}

function createUsageHarness(
  antigravityReading: ProviderRateLimits | null,
): UsageHarness {
  const queryClient = createAppQueryClient();
  const calledProviderIds: Array<ProviderId | undefined> = [];
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "usage-exclusion-req",
    handlers: {
      "host.getRateLimitUsage": (params) => {
        calledProviderIds.push(params.providerId);
        return {
          totalTokens: 0,
          remainingTokens: 0,
          providerRateLimits:
            params.providerId === "antigravity" ? antigravityReading : null,
        };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  harnessClient = spine.createRequester(mockLocalHostEntry);
  return { queryClient, calledProviderIds, messenger };
}

function auth(
  status: ProviderAuthStatus,
): ProvidersListResponse["providers"][number]["auth"] {
  return { status, badgeText: null, label: null, detail: null };
}

/** Same credential and reporting flags on every row, including Antigravity. */
function eligibleProvider(
  providerId: ProviderId,
): ProvidersListResponse["providers"][number] {
  return {
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    providerId,
    auth: auth("authenticated"),
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    profiles: [],
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    usageReporting: true,
  };
}

function managedAntigravityProvider(
  account: ProviderProfile,
): ProvidersListResponse["providers"][number] {
  return { ...eligibleProvider("antigravity"), profiles: [account] };
}

const WORK_ACCOUNT = profile({
  profileId: "work",
  kind: "managed",
  label: "Work Google account",
  rateLimitStatus: "ok",
  rateLimitLimitedScopes: null,
  authenticated: true,
});

function bucket(
  bucketId: string,
  windowKind: "5h" | "weekly",
  usedPercent: number,
  resetsAt: number | null,
) {
  return {
    bucketId,
    windowKind,
    usedPercent,
    resetsAt,
    durationMinutes: windowKind === "5h" ? 300 : 10_080,
  };
}

function fourBucketReading(now: number): ProviderRateLimits {
  const inAnHour = now + 60 * 60 * 1000;
  return {
    provider: "antigravity",
    available: true,
    planName: null,
    groups: [
      {
        displayName: "Gemini",
        description: null,
        windows: [
          bucket("gemini-5h", "5h", 11, null),
          bucket("gemini-weekly", "weekly", 22, inAnHour),
        ],
      },
      {
        displayName: "Claude/GPT",
        description: null,
        windows: [
          bucket("3p-5h", "5h", 33, inAnHour),
          bucket("3p-weekly", "weekly", 44, inAnHour),
        ],
      },
    ],
  };
}

function antigravityReads(harness: UsageHarness) {
  return harness.messenger.calls.filter(
    (call) =>
      call.method === "host.getRateLimitUsage" &&
      JSON.stringify(call.params).includes('"antigravity"'),
  );
}

function renderUsage(harness: UsageHarness, children: ReactNode) {
  return render(<Wrapper client={harness.queryClient}>{children}</Wrapper>);
}

function SettingsUsage(): ReactNode {
  return (
    <ProviderRateLimitForProvider
      providerId="antigravity"
      profileId="work"
      usageUpdatedAt={null}
      canResetCredit
      fetchEligible
    />
  );
}

function UsagePopover(props: { readonly onClose: () => void }): ReactNode {
  const profileSelection = useRateLimitProfileSelection(HOST_ID);
  return (
    <Popover open>
      <PopoverTrigger>trigger</PopoverTrigger>
      <RateLimitPopover
        side="bottom"
        align="end"
        onClose={props.onClose}
        profileSelection={profileSelection}
        scope={hostScopeFixture({})}
        hasExplicitPick={false}
      />
    </Popover>
  );
}

function callCounts(
  calledProviderIds: ReadonlyArray<ProviderId | undefined>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const providerId of calledProviderIds) {
    if (providerId === undefined) continue;
    counts[providerId] = (counts[providerId] ?? 0) + 1;
  }
  return counts;
}

const WINDOWED_MOUNT_READS = {
  antigravity: 1,
  "claude-code": 1,
  codex: 1,
  opencode: 1,
} as const;

function Wrapper(props: {
  readonly client: QueryClient;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <QueryClientProvider client={props.client}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
}

function StatusBarProbe(): ReactNode {
  const providers = useStatusBarWindowedProviders();
  const profileSelection = useRateLimitProfileSelection(HOST_ID);
  return (
    <Popover>
      <StatusBarRateLimitCluster
        hostId={HOST_ID}
        providers={providers}
        profileSelection={profileSelection}
        editing={false}
      />
    </Popover>
  );
}

describe("Antigravity GUI usage capability", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
    openSettings.mockReset();
    environmentBinding.current = "local";
    useProvidersFocusStore.setState(useProvidersFocusStore.getInitialState());
    useSettingsHostScopeStore.setState(
      useSettingsHostScopeStore.getInitialState(),
    );
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: initialViewportWidth,
    });
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    harnessClient = null;
    providerStates = [];
    __resetProviderRateLimitFetchesForTests();
    resetNegotiatedManifests();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  it("requests Antigravity usage and polls OpenCode on the table's fixed cadence", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    vi.useFakeTimers();
    focusManager.setFocused(true);
    negotiateUsageVersion(1);
    const harness = createUsageHarness(null);
    providerStates = [
      eligibleProvider("antigravity"),
      eligibleProvider("codex"),
      eligibleProvider("claude-code"),
      eligibleProvider("opencode"),
    ];

    render(<StatusBarProbe />, {
      wrapper: (props) => (
        <Wrapper client={harness.queryClient}>{props.children}</Wrapper>
      ),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(callCounts(harness.calledProviderIds)).toEqual(WINDOWED_MOUNT_READS);
    expect(
      screen.getByTestId("status-bar-provider-segment-codex"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("status-bar-provider-segment-claude-code"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("status-bar-provider-segment-opencode"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("status-bar-provider-segment-antigravity"),
    ).toBeTruthy();

    const { intervalMs } =
      HOST_METHOD_POLL_TABLE["host.getRateLimitUsage"].poll;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(intervalMs - 1);
    });
    expect(callCounts(harness.calledProviderIds)).toEqual(WINDOWED_MOUNT_READS);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(callCounts(harness.calledProviderIds)).toEqual({
      ...WINDOWED_MOUNT_READS,
      opencode: 2,
    });
  });

  it("shows all four Antigravity bucket windows from a 6.1 host, including one with no reset", async () => {
    negotiateUsageVersion(1);
    const harness = createUsageHarness(fourBucketReading(Date.now()));
    providerStates = [managedAntigravityProvider(WORK_ACCOUNT)];

    const { container } = renderUsage(harness, <SettingsUsage />);

    await screen.findByText("Gemini");
    expect(screen.getByText("Claude/GPT")).toBeTruthy();
    expect(screen.getAllByText("Current session")).toHaveLength(2);
    expect(screen.getAllByText("Weekly")).toHaveLength(2);
    for (const percent of [11, 22, 33, 44]) {
      expect(container.textContent).toContain(`${percent}%`);
    }
    // The window with a null reset draws its row without a reset line.
    expect(screen.getAllByText(/^Resets /)).toHaveLength(3);
    const reads = antigravityReads(harness);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read.requiredHostMethodVersion).toEqual(
        ANTIGRAVITY_USAGE_REQUIREMENT,
      );
    }
  });

  it("starts sign-in on the viewed host's Profiles tab and closes the popover", async () => {
    negotiateUsageVersion(1);
    const harness = createUsageHarness({
      provider: "antigravity",
      available: false,
      reason: "not_signed_in",
    });
    providerStates = [managedAntigravityProvider(WORK_ACCOUNT)];
    const events: string[] = [];
    openSettings.mockImplementation(() => events.push("settings"));

    // The popover views `host-a` while the app's own client addresses
    // `mock-local`, so the link must carry the VIEWED host.
    renderUsage(harness, <UsagePopover onClose={() => events.push("close")} />);

    const card = await screen.findByTestId(
      "rate-limit-profile-card-antigravity-work",
    );
    fireEvent.click(
      await within(card).findByRole("button", { name: "Sign in to see usage" }),
    );

    expect(events).toEqual(["close", "settings"]);
    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "antigravity",
      focusHostId: "host-a",
      focusTargetHostId: "host-a",
      focusProfileId: "work",
      focusTab: "usage",
      startSignIn: true,
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("host-a");
    expect(openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "providers" }),
    );
  });

  it.each([
    [
      "an unreadable profile",
      { readability: { kind: "unreadable", reason: "damaged" } },
      "Unreadable profile: damaged",
    ],
    [
      "a profile being disconnected",
      { presence: { kind: "revoking", cause: "signed-out-by-person" } },
      "Disconnecting: signed out.",
    ],
  ] as const)(
    "keeps the inventory notice and offers no sign-in for %s with a cached not-signed-in reading",
    async (_name, overrides, notice) => {
      negotiateUsageVersion(1);
      const notSignedIn: ProviderRateLimits = {
        provider: "antigravity",
        available: false,
        reason: "not_signed_in",
      };
      const harness = createUsageHarness(notSignedIn);
      // An unreadable or disconnecting profile is never read again, so the
      // not-signed-in answer is the reading cached from before.
      harness.queryClient.setQueryData(
        queryKeys.hostMethod<HostRpcRegistry, "host.getRateLimitUsage">(
          HOST_ID,
          "host.getRateLimitUsage",
          {
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            providerId: "antigravity",
            profileId: "work",
          },
        ),
        buildProviderRateLimitEnvelopeFromSnapshot(
          undefined,
          notSignedIn,
          Date.now(),
        ),
      );
      providerStates = [
        managedAntigravityProvider({ ...WORK_ACCOUNT, ...overrides }),
      ];

      renderUsage(harness, <UsagePopover onClose={() => undefined} />);

      const card = await screen.findByTestId(
        "rate-limit-profile-card-antigravity-work",
      );
      expect(within(card).getByText(notice)).toBeTruthy();
      expect(
        within(card).queryByRole("button", { name: "Sign in to see usage" }),
      ).toBeNull();
      expect(within(card).queryByText("Sign in to see usage")).toBeNull();
    },
  );

  it("offers no sign-in for a waiting account with no home and a cached not-signed-in reading", async () => {
    negotiateUsageVersion(1);
    const notSignedIn: ProviderRateLimits = {
      provider: "antigravity",
      available: false,
      reason: "not_signed_in",
    };
    const harness = createUsageHarness(notSignedIn);
    harness.queryClient.setQueryData(
      queryKeys.hostMethod<HostRpcRegistry, "host.getRateLimitUsage">(
        HOST_ID,
        "host.getRateLimitUsage",
        {
          accountContext: DEFAULT_ACCOUNT_CONTEXT,
          providerId: "antigravity",
          profileId: "work",
        },
      ),
      buildProviderRateLimitEnvelopeFromSnapshot(
        undefined,
        notSignedIn,
        Date.now(),
      ),
    );
    providerStates = [
      managedAntigravityProvider({
        ...WORK_ACCOUNT,
        personNotice: "waiting",
        presence: { kind: "no-home" },
      }),
    ];

    renderUsage(harness, <UsagePopover onClose={() => undefined} />);

    const card = await screen.findByTestId(
      "rate-limit-profile-card-antigravity-work",
    );
    expect(
      within(card).queryByRole("button", { name: "Sign in to see usage" }),
    ).toBeNull();
    expect(within(card).queryByText("Sign in to see usage")).toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
    expect(useProvidersFocusStore.getState().startSignIn).toBe(false);
  });

  it.each([
    ["local", false],
    ["team", true],
    ["unresolved", true],
  ] as const)(
    "only enables an ambient sign-in when %s can receive it",
    async (binding, disabled) => {
      environmentBinding.current = binding;
      negotiateUsageVersion(1);
      const harness = createUsageHarness({
        provider: "antigravity",
        available: false,
        reason: "not_signed_in",
      });
      providerStates = [
        managedAntigravityProvider({
          ...WORK_ACCOUNT,
          profileId: "ambient",
          kind: "ambient",
        }),
      ];
      renderUsage(harness, <UsagePopover onClose={() => undefined} />);
      const button = await screen.findByRole("button", {
        name: "Sign in to see usage",
      });
      expect(button.hasAttribute("disabled")).toBe(disabled);
    },
  );

  it("never reads Antigravity usage from a host older than 6.1", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    negotiateUsageVersion(0);
    const harness = createUsageHarness(fourBucketReading(Date.now()));
    providerStates = [
      managedAntigravityProvider(WORK_ACCOUNT),
      eligibleProvider("codex"),
      eligibleProvider("opencode"),
    ];

    renderUsage(
      harness,
      <>
        <StatusBarProbe />
        <SettingsUsage />
        <UsagePopover onClose={() => undefined} />
      </>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(harness.calledProviderIds).toContain("codex");
    const opencodeCallsBeforePoll = harness.calledProviderIds.filter(
      (providerId) => providerId === "opencode",
    ).length;
    expect(opencodeCallsBeforePoll).toBeGreaterThan(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        HOST_METHOD_POLL_TABLE["host.getRateLimitUsage"].poll.intervalMs + 1,
      );
    });
    expect(
      harness.calledProviderIds.filter(
        (providerId) => providerId === "opencode",
      ),
    ).toHaveLength(opencodeCallsBeforePoll + 1);
    expect(harness.calledProviderIds).not.toContain("antigravity");
    expect(
      screen.queryByTestId("status-bar-provider-segment-antigravity"),
    ).toBeNull();
    expect(
      screen.queryByTestId("rate-limit-profile-card-antigravity-work"),
    ).toBeNull();
  });
});
