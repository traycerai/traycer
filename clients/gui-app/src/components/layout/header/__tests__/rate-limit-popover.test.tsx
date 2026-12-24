import { StatusBarUsageTrigger } from "@/components/layout/status-bar/status-bar-rate-limit-cluster";
import { useEffect } from "react";
import userEvent from "@testing-library/user-event";
import { StatusBarUsageRefreshProvider } from "@/components/layout/status-bar/status-bar-usage-refresh-slot";
import { useStatusBarUsageRefreshPublisher } from "@/components/layout/status-bar/status-bar-usage-refresh-context";
import type { ProviderRateLimits as ProviderRateLimitSnapshot } from "@traycer/protocol/host";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useTabsStore } from "@/stores/tabs/store";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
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
import {
  DEFAULT_ACCOUNT_CONTEXT,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import type { RateLimitChatCredential } from "@traycer/protocol/host";
import type { ProviderId } from "@traycer/protocol/host/provider-ids";
import type { ProvidersConsumeRateLimitResetCreditRequest } from "@traycer/protocol/host/rate-limit";
import type {
  ProviderAuthStatus,
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import type {
  AuthenticatedUser,
  SubscriptionStatus,
} from "@traycer/protocol/auth";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";

import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import type {
  AvailableProviderRateLimits,
  ProviderRateLimitEnvelope,
} from "@/lib/rate-limits/rate-limit-envelope";
import { NO_EPISODE } from "@/lib/rate-limits/rate-limit-envelope";
import {
  accountContextValue,
  isCreditBasedPricing,
} from "@/lib/auth/traycer-subscription-content";
import { setMobileApp } from "@/lib/mobile-app";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { queryKeys } from "@/lib/query-keys";
import {
  PROVIDER_RATE_LIMITS_STALE_TIME_MS,
  type RateLimitFetchEligibility,
} from "@/lib/rate-limit-providers";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import type {
  StatusBarProviderSegmentModel,
  StatusBarRateLimitCluster,
} from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";

type QueryResult = {
  data: ProviderRateLimitEnvelope | undefined;
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
  dataUpdatedAt: number;
  refetch: () => Promise<unknown>;
};

type MockAuthUser = {
  data: AuthenticatedUser | null | undefined;
  isEnabled?: boolean;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  dataUpdatedAt: number;
  refetch: Mock<(...args: unknown[]) => Promise<unknown>>;
};

type MockState = {
  configured: ReadonlyArray<{
    providerId: string;
    lane: string | null;
    authStatus?: ProviderAuthStatus;
    usageReportingConfirmed?: boolean;
    profiles: ReadonlyArray<ProviderProfile> | undefined;
    fetchEligibility?: RateLimitFetchEligibility;
    localSignIn?: { readonly needsSignIn: boolean };
  }>;
  results: Record<string, QueryResult>;
  providersList: {
    data: { providers: ProviderCliState[] } | undefined;
    isError?: boolean;
    isFetching?: boolean;
    refetch?: () => Promise<void>;
  };
  selectedProviders: { data: { providers: ProviderCliState[] } | undefined };
  traycerUsageFetching: boolean;
  traycerUsageUpdatedAt: Readonly<Record<string, number>>;
  openSettings: Mock<(...args: unknown[]) => void>;
  // Every profile fetch is now an INDEPENDENT call - one per target, each
  // carrying its own `force` on the wire (never in a shared cache key or a
  // batch array). See `provider-rate-limit-fetch.test.ts` for the mechanism
  // itself; this fixture only proves each call site here dispatches it right.
  fetchProviderRateLimits: Mock<(...args: unknown[]) => Promise<unknown>>;
  refetchProvidersListAfterRefresh: Mock<
    (scope: unknown, reads: readonly Promise<unknown>[]) => Promise<void>
  >;
  refreshProfileStatus: Mock<(...args: unknown[]) => Promise<unknown>>;
  consumeReset: Mock<
    (
      request: ProvidersConsumeRateLimitResetCreditRequest,
      options: { readonly onSuccess: () => void },
    ) => void
  >;
  authUser: MockAuthUser;
  // Last `options` object `useRateLimitRefreshAll` passed to
  // `useHostQueries`, so a test can assert it reused the real lane options
  // (e.g. `retry: false`) instead of dropping them.
  lastUseHostQueriesOptions: { retry: boolean | undefined } | null;
  // Provider ids of the last `requests` batch passed to `useHostQueries`, so
  // a test can assert the button subscribes to EVERY configured httpFetch
  // provider's query state, not just the first.
  lastUseHostQueriesProviderIds: ReadonlyArray<string> | null;
  activeProviderUsageRequestIds: ReadonlyArray<string>;
  rateLimitQueries: Array<{ providerId: string; profileId: string | null }>;
  settingsHost: HostScopeOption | null;
  settingsOverlayActive: boolean;
  routerPathname: string;
  profileSelection: {
    shownProfiles: Readonly<Record<string, ReadonlyArray<string | null>>>;
    lastProfileByHarness: Readonly<Record<string, string | null>>;
  };
};

function coldAuthUser(): MockAuthUser {
  return {
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: 0,
    refetch: vi.fn(() => Promise.resolve({})),
  };
}

const mocks = vi.hoisted<MockState>(() => ({
  configured: [],
  results: {},
  providersList: { data: undefined },
  selectedProviders: { data: undefined },
  traycerUsageFetching: false,
  traycerUsageUpdatedAt: {},
  openSettings: vi.fn(),
  fetchProviderRateLimits: vi.fn((..._args: unknown[]) => Promise.resolve()),
  refetchProvidersListAfterRefresh: vi.fn(() => Promise.resolve()),
  refreshProfileStatus: vi.fn((..._args: unknown[]) => Promise.resolve()),
  consumeReset: vi.fn(),
  lastUseHostQueriesOptions: null,
  lastUseHostQueriesProviderIds: null,
  activeProviderUsageRequestIds: [],
  rateLimitQueries: [],
  settingsHost: null,
  settingsOverlayActive: false,
  routerPathname: "/",
  profileSelection: {
    shownProfiles: {},
    lastProfileByHarness: {},
  },
  authUser: {
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: 0,
    refetch: vi.fn(() => Promise.resolve({})),
  },
}));
const fetchScope = vi.hoisted(() => ({ hostId: "host-1" }));

// The popover reads which profiles are limited off the status bar's segment
// model, passively. That hook has its own suite; here it is the seam a case
// sets to say which profiles the host reported as limited.
const segmentsState = vi.hoisted<{ cluster: StatusBarRateLimitCluster }>(
  () => ({
    cluster: { kind: "hidden" },
  }),
);
vi.mock("@/hooks/rate-limits/use-status-bar-rate-limit-segments", () => ({
  useStatusBarRateLimitSegments: () => ({
    cluster: segmentsState.cluster,
    mountTargets: [],
    refresh: {
      ephemeralTargets: [],
      ephemeralFetching: false,
      httpRefetches: [],
      httpFetching: false,
    },
  }),
}));

vi.mock("@/hooks/rate-limits/use-configured-rate-limit-providers", () => ({
  useConfiguredRateLimitProviders: () =>
    mocks.configured.map((provider) => ({
      ...provider,
      authStatus: provider.authStatus ?? "authenticated",
      fetchEligibility: provider.fetchEligibility ?? {
        ambient: true,
        managedProfiles: true,
      },
      profiles: provider.profiles ?? [],
    })),
  useVisibleRateLimitProviders: () =>
    mocks.configured.map((provider) => ({
      ...provider,
      authStatus: provider.authStatus ?? "authenticated",
      usageReportingConfirmed: provider.usageReportingConfirmed ?? true,
      fetchEligibility: provider.fetchEligibility ?? {
        ambient: true,
        managedProfiles: true,
      },
      profiles: provider.profiles ?? [],
    })),
}));
vi.mock("@/hooks/host/use-host-provider-rate-limits-query", () => ({
  useHostProviderRateLimitsQuery: (
    providerId: string,
    profileId: string | null,
  ) => {
    mocks.rateLimitQueries.push({ providerId, profileId });
    return mocks.results[resultKey(providerId, profileId)] ?? readyResult(null);
  },
}));
// `useRateLimitRefreshAll` reads each configured httpFetch provider's
// query state directly (to fold its `isFetching` into the button's own
// spinner) via the same fixture map every other mocked query hook here uses.
// Production calls `useHostQueriesWithResponseMap` (not the plain
// `useHostQueries`) for this - see that hook's own doc comment - so this mock
// exports both names with equivalent behavior; the extra `mapResponse` field
// production passes is irrelevant to this fixture-backed double.
function mockUseHostQueriesImpl(args: {
  requests: ReadonlyArray<{
    params:
      | { providerId: string; profileId: string | null }
      | { accountContext: AccountContext; profileId: null };
  }>;
  options: { retry: boolean | undefined } | { enabled: boolean } | null;
}) {
  const providerRequests = args.requests.filter(
    (
      request,
    ): request is {
      params: { providerId: string; profileId: string | null };
    } => "providerId" in request.params,
  );
  if (providerRequests.length > 0) {
    mocks.lastUseHostQueriesOptions =
      args.options !== null && "retry" in args.options
        ? { retry: args.options.retry }
        : null;
    mocks.lastUseHostQueriesProviderIds = providerRequests.map(
      (request) => request.params.providerId,
    );
    const queryIsEnabled =
      args.options === null ||
      !("enabled" in args.options) ||
      args.options.enabled;
    if (queryIsEnabled) {
      mocks.activeProviderUsageRequestIds = providerRequests.map(
        (request) => request.params.providerId,
      );
    }
  }
  return args.requests.map((request) => {
    if (!("providerId" in request.params)) {
      return {
        ...readyResult(null),
        isFetching: mocks.traycerUsageFetching,
        dataUpdatedAt:
          mocks.traycerUsageUpdatedAt[
            accountContextValue(request.params.accountContext)
          ] ?? 0,
      };
    }
    return (
      mocks.results[
        resultKey(request.params.providerId, request.params.profileId)
      ] ?? readyResult(null)
    );
  });
}
vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: mockUseHostQueriesImpl,
  useHostQueriesWithResponseMap: mockUseHostQueriesImpl,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => null,
    useAuthService: () => ({
      setProfileRecordEnabled: () =>
        Promise.reject(new Error("Unexpected profile availability write")),
    }),
  };
});
vi.mock(
  "@/hooks/providers/use-providers-refresh-profile-status-mutation",
  () => ({
    useProvidersRefreshProfileStatusForClient: () => ({
      isPending: false,
      mutateAsync: (...args: unknown[]) => mocks.refreshProfileStatus(...args),
    }),
  }),
);
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-1",
}));
vi.mock("@/hooks/rate-limits/use-provider-rate-limit-fetch-scope", () => ({
  useProviderRateLimitFetchScope: () => fetchScope,
}));
vi.mock(
  "@/hooks/providers/use-consume-rate-limit-reset-credit-mutation",
  () => ({
    useConsumeRateLimitResetCreditMutation: () => ({
      isPending: false,
      mutate: mocks.consumeReset,
    }),
  }),
);
vi.mock("@/lib/rate-limits/provider-rate-limit-fetch", () => ({
  // Wrapper (not `mocks.fetchProviderRateLimits` directly) so `beforeEach` can
  // swap the spy - an object-literal binding would freeze the original fn at
  // module load.
  fetchProviderRateLimits: (...args: unknown[]) =>
    mocks.fetchProviderRateLimits(...args),
}));
vi.mock("@/lib/rate-limits/refetch-providers-list-after-refresh", () => ({
  refetchProvidersListAfterRefresh: (
    scope: unknown,
    reads: readonly Promise<unknown>[],
  ) => mocks.refetchProvidersListAfterRefresh(scope, reads),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: mocks.openSettings }),
  useSystemOverlayActive: () => mocks.settingsOverlayActive,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: (args: {
      select: (state: { location: { pathname: string } }) => unknown;
    }) => args.select({ location: { pathname: mocks.routerPathname } }),
  };
});
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    return {
      ...actual,
      useHostScope: () => ({ host: mocks.settingsHost }),
    };
  },
);
// The Traycer tab reads the signed-in user's subscription (AuthService), not a
// host RPC. Default is a signed-out/cold user -> no Traycer tab, so the
// host-RPC-provider tests below behave exactly as before.
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => mocks.authUser,
}));
// The popover also gates the Traycer tab on this provider row's
// `enabled` flag (independent of the host-RPC providers mocked above via
// `useConfiguredRateLimitProviders`), so it gets its own fixture seam.
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => mocks.providersList,
  useProvidersListForClient: (client: string | null) =>
    client === "host-b" ? mocks.selectedProviders : mocks.providersList,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => hostId,
}));
// The aperture usage query + its turn-refresh only mount inside the shared
// RateLimitView (rate-limit-based Traycer plans). Stub them so no real host
// query fires; the Traycer tests below use a credit-based plan anyway.
vi.mock("@/hooks/host/use-host-rate-limit-usage-query", () => ({
  useHostRateLimitUsageQuery: () => ({ data: undefined }),
}));
vi.mock("@/hooks/host/use-refresh-rate-limit-usage-on-traycer-turn", () => ({
  useRefreshRateLimitUsageOnTraycerTurn: () => {},
}));

import { RateLimitPopover } from "@/components/layout/header/rate-limit-popover";
import { useRateLimitPopoverStore } from "@/stores/rate-limits/rate-limit-popover-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import type { StatusBarShownProfiles } from "@/lib/layout/layout-arrangement";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";
import type { VisibleRateLimitProvider } from "@/hooks/rate-limits/use-configured-rate-limit-providers";

const NOW = Date.now();

// jsdom's own window width, which `useIsMobileViewport` reads as a desktop;
// a case that needs the mobile branch narrows it and `afterEach` puts it back.
const DESKTOP_VIEWPORT_WIDTH = window.innerWidth;
const MOBILE_VIEWPORT_WIDTH = 500;

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
}

/**
 * One host, followed. The picker row only appears when there is a choice to
 * make, so this is the scope under which every assertion in this suite about
 * the rail/detail layout is the same one it made before the picker existed.
 */
const SINGLE_HOST_SCOPE = hostScopeFixture({});

function resultKey(providerId: string, profileId: string | null): string {
  return profileId === null ? providerId : `${providerId}:${profileId}`;
}

/**
 * A provider's membership in the hidden deny-list, toggled - the test double
 * for `StatusBarVisibilityMenu`'s own click handler (`hiddenProviders`
 * mapping), reused here since this suite drives the same store field without
 * going through that menu.
 */
function toggleStatusBarProvider(providerId: RateLimitProviderId): void {
  const arrangement = useLayoutStore.getState().arrangement;
  const hiddenProviders = arrangement.hiddenProviders.includes(providerId)
    ? arrangement.hiddenProviders.filter((id) => id !== providerId)
    : [...arrangement.hiddenProviders, providerId];
  useLayoutStore.getState().setArrangement({ ...arrangement, hiddenProviders });
}

/**
 * Both readings, because the strip stays on screen for either one of them
 * (L-156). The eye's own gate is no longer whether this physical STRIP is
 * drawn - see `setUsageLimitsShown` below - but moving a reading off the
 * strip entirely (`"header"`) is still exercised by the placement tests, so
 * this stays.
 */
function setStatusBarPlacement(usageHost: "status-bar" | "header"): void {
  useLayoutStore.getState().setArrangement({
    ...useLayoutStore.getState().arrangement,
    usageHost,
    resourceHost: usageHost,
  });
}

function envelopeFor(
  providerRateLimits: ProviderRateLimitSnapshot,
): ProviderRateLimitEnvelope {
  if (providerRateLimits.available) {
    return {
      latest: providerRateLimits,
      lastGood: providerRateLimits,
      lastGoodAt: NOW - 90_000,
      lastFailureAt: null,
      credentialGeneration: null,
      episode: NO_EPISODE,
    };
  }
  return {
    latest: providerRateLimits,
    lastGood: null,
    lastGoodAt: null,
    lastFailureAt: null,
    credentialGeneration: null,
    episode: NO_EPISODE,
  };
}

function readyResult(
  providerRateLimits: ProviderRateLimitSnapshot | null,
): QueryResult {
  return {
    data:
      providerRateLimits === null ? undefined : envelopeFor(providerRateLimits),
    isPending: false,
    isFetching: false,
    isError: false,
    dataUpdatedAt: NOW - 90_000,
    refetch: vi.fn(() => Promise.resolve({})),
  };
}

/** A `ready` result whose envelope retains `lastGood` across a transient
 * unavailable `latest` - the "dimmed reading + specific transient message"
 * scenario the retention treatment adds. */
function degradedRetainedResult(
  lastGood: AvailableProviderRateLimits,
  reason: "usage_fetch_failed" | "timeout" | "connection_failed",
): QueryResult {
  return {
    data: {
      latest: { provider: lastGood.provider, available: false, reason },
      lastGood,
      lastGoodAt: NOW - 90_000,
      lastFailureAt: NOW - 1_000,
      credentialGeneration: null,
      episode: NO_EPISODE,
    },
    isPending: false,
    isFetching: false,
    isError: false,
    dataUpdatedAt: NOW - 1_000,
    refetch: vi.fn(() => Promise.resolve({})),
  };
}

function claudeReady(): AvailableProviderRateLimits {
  return {
    provider: "claude-code",
    available: true,
    subscriptionType: "max",
    fiveHour: {
      usedPercent: 22,
      resetsAt: NOW + 60 * 60 * 1000,
      durationMinutes: 300,
    },
    sevenDay: null,
    sevenDayOpus: null,
    sevenDaySonnet: null,
    modelScoped: [],
    extraUsage: null,
  };
}

function codexReady() {
  return {
    provider: "codex" as const,
    available: true as const,
    planType: "pro_5x",
    limitId: null,
    limitName: null,
    primary: {
      usedPercent: 4,
      resetsAt: NOW + 60 * 60 * 1000,
      durationMinutes: 300,
    },
    secondary: null,
    extraWindows: [],
    credits: null,
    individualLimit: null,
    resetCredits: null,
    rateLimitReachedType: null,
  };
}

/** The ambient (profile-less) block's provider, for the header-link cases. */
function kilocodeReady() {
  return readyResult({
    provider: "kilocode",
    available: true,
    creditBalance: 5,
    passState: null,
  });
}

function providerProfile(input: {
  readonly profileId: string;
  readonly kind: ProviderProfile["kind"];
  readonly label: string;
  readonly tier: string | null;
  readonly usageUpdatedAt: number | null;
}): ProviderProfile {
  return {
    profileId: input.profileId,
    enabled: true,
    kind: input.kind,
    authType: "oauth",
    label: input.label,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: {
      email: `${input.label.toLowerCase()}@example.com`,
      tier: input.tier,
      accountUuid: `${input.profileId}-uuid`,
    },
    usageUpdatedAt: input.usageUpdatedAt,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

function unauthenticatedAmbientProfile(): ProviderProfile {
  return {
    ...providerProfile({
      profileId: "ambient",
      kind: "ambient",
      label: "Terminal",
      tier: "Pro",
      usageUpdatedAt: null,
    }),
    auth: {
      status: "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
  };
}

/**
 * The `providers.list` row the popover reads to gate the
 * synthetic Traycer rail entry: a disabled row drops the tab regardless of
 * subscription eligibility.
 */
function traycerProviderFixture(enabled: boolean): ProviderCliState {
  return {
    providerId: "traycer",
    enabled,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles: [],
  };
}

const EPOCH = new Date(0);

function baseSubscription() {
  return {
    id: "sub",
    userID: "u1",
    orgID: null,
    teamID: null,
    customerId: "cus",
    createdAt: EPOCH,
    updatedAt: EPOCH,
    subscriptionExpiry: null,
    trialEndsAt: null,
    hasPaymentMethod: true,
    rechargeRateSeconds: 60,
  };
}

function authUserFixture(overrides: {
  status: SubscriptionStatus;
  withTeam: boolean;
}): AuthenticatedUser {
  return {
    user: {
      id: "u1",
      name: "Ada",
      providerId: "p1",
      providerHandle: "ada",
      providerType: "GITHUB",
      email: "ada@example.com",
      avatarUrl: null,
      activatedAt: EPOCH,
      createdAt: EPOCH,
      updatedAt: EPOCH,
      lastSeenAt: EPOCH,
      privacyMode: false,
      isLearningEnabled: true,
    },
    userSubscription: {
      ...baseSubscription(),
      subscriptionStatus: overrides.status,
      isInTrial: false,
      // The server reports no plan credits for a rate-limit plan.
      totalPlanCredits: isCreditBasedPricing(overrides.status) ? 100 : 0,
      credit: {
        id: "c1",
        userId: "u1",
        customerId: "cus",
        bonusCredits: 0,
        consumedFromPlan: 30,
        consumedFromBonus: 0,
        lastResetAt: EPOCH,
      },
    },
    payAsYouGoUsage: { allowPayAsYouGo: false },
    teamSubscriptions: overrides.withTeam
      ? [
          {
            ...baseSubscription(),
            teamID: "team-1",
            subscriptionStatus: "ULTRA_1X_V3",
            isInTrial: false,
            totalPlanCredits: 500,
            hasActiveBundle: false,
            bundleSummary: {
              bundleTotal: 0,
              bundleConsumed: 0,
              bundleRemaining: 0,
            },
            credit: {
              id: "c2",
              userId: "u1",
              customerId: "cus",
              orgId: "team-1",
              bonusCredits: 0,
              consumedFromPlan: 100,
              consumedFromBonus: 0,
              lastResetAt: EPOCH,
            },
            team: {
              id: "team-1",
              slug: "acme",
              avatarUrl: null,
              privacyMode: false,
              createdAt: EPOCH,
              updatedAt: EPOCH,
            },
          },
        ]
      : [],
    environments: { personal: null, teams: [] },
    actingAs: null,
  };
}

function readyAuthUser(data: AuthenticatedUser): MockAuthUser {
  return {
    data,
    isPending: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: NOW - 60_000,
    refetch: vi.fn(() => Promise.resolve({})),
  };
}

function traycerUsageQueryKey(accountContext: AccountContext) {
  return queryKeys.hostTraycerRateLimitUsage("host-1", accountContext);
}

const CHAT_CREDENTIAL_COPY: ReadonlyArray<
  readonly [string, RateLimitChatCredential, string, string | null]
> = [
  [
    "an API key variable",
    { kind: "api-key", source: "ANTHROPIC_API_KEY" },
    "Agents here are billed to ANTHROPIC_API_KEY, not your Claude plan, so there are no plan limits to show.",
    "ANTHROPIC_API_KEY",
  ],
  [
    "an apiKeyHelper",
    { kind: "api-key", source: "apiKeyHelper" },
    "Agents here are billed to the key from your apiKeyHelper, not your Claude plan, so there are no plan limits to show.",
    "apiKeyHelper",
  ],
  [
    "the Console managed key",
    { kind: "api-key", source: "/login managed key" },
    "Agents here are billed to your Anthropic Console key, not your Claude plan, so there are no plan limits to show.",
    null,
  ],
  [
    "another api-key source",
    { kind: "api-key", source: "user" },
    "Agents here are billed to user, not your Claude plan, so there are no plan limits to show.",
    "user",
  ],
  [
    "a token",
    { kind: "token", source: "CLAUDE_CODE_OAUTH_TOKEN" },
    "Agents here sign in with CLAUDE_CODE_OAUTH_TOKEN instead of your Claude login.",
    "CLAUDE_CODE_OAUTH_TOKEN",
  ],
  [
    "Bedrock",
    { kind: "cloud-provider", source: "bedrock" },
    "Agents here run on Amazon Bedrock, so there are no plan limits to show.",
    null,
  ],
  [
    "Vertex",
    { kind: "cloud-provider", source: "vertex" },
    "Agents here run on Google Vertex AI, so there are no plan limits to show.",
    null,
  ],
  [
    "Foundry",
    { kind: "cloud-provider", source: "foundry" },
    "Agents here run on Microsoft Foundry, so there are no plan limits to show.",
    null,
  ],
  [
    "an unknown cloud provider",
    { kind: "cloud-provider", source: "gateway" },
    "Agents here run on gateway, so there are no plan limits to show.",
    null,
  ],
];

function chatCredentialEnvelope(
  provider: ProviderId,
  chatCredential: RateLimitChatCredential,
): ProviderRateLimitEnvelope {
  return {
    latest: {
      provider,
      available: false,
      reason: "rate_limits_not_available",
      chatCredential,
    },
    lastGood: null,
    lastGoodAt: null,
    lastFailureAt: NOW,
    credentialGeneration: null,
    episode: NO_EPISODE,
  };
}

let onClose: () => void;

function PublishedFooterRefresh() {
  const publish = useStatusBarUsageRefreshPublisher();
  useEffect(() => {
    publish?.({
      disabled: false,
      refresh: {
        ephemeralTargets: [{ providerId: "codex", profileId: "work-profile" }],
        ephemeralFetching: false,
        httpRefetches: [],
        httpFetching: false,
      },
    });
    return () => publish?.(null);
  }, [publish]);
  return null;
}

function renderPopover() {
  return renderPopoverWithScope(SINGLE_HOST_SCOPE, false);
}

/**
 * An unavailable notice replaces the panes only for an explicit pick.
 * Each case specifies whether usage follows the serving computer.
 */
function renderPopoverWithScope(scope: HostScope, hasExplicitPick: boolean) {
  const client = new QueryClient();
  const tree = (currentScope: HostScope) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <Popover open>
          <PopoverTrigger>trigger</PopoverTrigger>
          <RateLimitPopover
            side="bottom"
            align="end"
            onClose={onClose}
            profileSelection={mocks.profileSelection}
            scope={currentScope}
            hasExplicitPick={hasExplicitPick}
          />
        </Popover>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const rendered = render(tree(scope));
  // The mocked queries are read at render: a test that changes them
  // re-renders to show what the cache would push.
  return {
    ...rendered,
    client,
    rerenderPopover: () => rendered.rerender(tree(scope)),
    switchHost: (next: HostScope) => rendered.rerender(tree(next)),
  };
}

/**
 * A second host beside `SINGLE_HOST_SCOPE`'s lone one, still following (no
 * pick) unless a test overrides it - the picker row's own presence only
 * depends on host count, not on a pick having been made.
 */
function twoHostScope(overrides: Partial<HostScope>): HostScope {
  const hostA = hostScopeOptionFixture({ hostId: "host-a", name: "Alpha" });
  const hostB = hostScopeOptionFixture({ hostId: "host-b", name: "Bravo" });
  return hostScopeFixture({
    host: hostA,
    hosts: [hostA, hostB],
    activeHostId: hostA.hostId,
    activeHost: hostA,
    ...overrides,
  });
}

const USAGE_MISMATCH_WRAP = [
  "h-auto",
  "w-full",
  "max-w-full",
  "min-w-0",
  "shrink",
  "justify-start",
  "text-start",
  "whitespace-normal",
  "break-words",
] as const;

function classTokens(element: HTMLElement): readonly string[] {
  return element.className.split(/\s+/).filter((token) => token.length > 0);
}

function expectUsageMismatchWrap(button: HTMLElement): void {
  const tokens = classTokens(button);
  for (const token of USAGE_MISMATCH_WRAP) {
    expect(tokens).toContain(token);
  }
  expect(tokens).not.toContain("whitespace-nowrap");
}

function expectMismatchSentence(
  mismatch: HTMLElement,
  usageName: string,
  settingsName: string,
): void {
  const sentence = within(mismatch).getByText(
    `Showing ${usageName}. Settings is showing ${settingsName}.`,
  );
  expect(sentence.tagName).toBe("P");
  expect(classTokens(sentence)).toEqual(
    expect.arrayContaining(["rounded-md", "border", "p-2"]),
  );
  expect(mismatch.getAttribute("role")).not.toBe("status");
}

function pointerEvent(
  type:
    | "pointerdown"
    | "pointermove"
    | "pointerup"
    | "pointercancel"
    | "lostpointercapture",
  options: {
    readonly pointerId: number;
    readonly clientX: number;
    readonly clientY: number;
    readonly button: number;
  },
): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: options.clientX,
    clientY: options.clientY,
    button: options.button,
  });
  Object.defineProperty(event, "pointerId", { value: options.pointerId });
  return event;
}

function parseTranslate(transform: string): {
  readonly xPx: number;
  readonly yPx: number;
} {
  const matches = Array.from(
    transform.matchAll(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/g),
  );
  return {
    xPx: matches.reduce(
      (total, match) => total + Number.parseFloat(match[1]),
      0,
    ),
    yPx: matches.reduce(
      (total, match) => total + Number.parseFloat(match[2]),
      0,
    ),
  };
}

function mockRadixResizeGeometry(
  surface: HTMLElement,
  initialWidth: number,
  initialHeight: number,
) {
  const positionWrapper = surface.closest<HTMLElement>(
    "[data-radix-popper-content-wrapper]",
  );
  if (positionWrapper === null) {
    throw new Error("Expected the Radix popover positioning elements");
  }
  const startLeftPx = 100;
  const startTopPx = 100;
  const initialTransform = `translate(${startLeftPx}px, ${startTopPx}px)`;
  positionWrapper.style.transform = initialTransform;
  const rectSpy = vi
    .spyOn(surface, "getBoundingClientRect")
    .mockImplementation(() => {
      const width = Number.parseFloat(surface.style.width) || initialWidth;
      const height = Number.parseFloat(surface.style.height) || initialHeight;
      const translate = parseTranslate(positionWrapper.style.transform);
      return new DOMRect(translate.xPx, translate.yPx, width, height);
    });
  return {
    initialTransform,
    positionWrapper,
    rectSpy,
    overwriteRadixPosition: (xPx: number, yPx: number) => {
      positionWrapper.style.transform = `translate(${xPx}px, ${yPx}px)`;
    },
  };
}

const RESIZE_GEOMETRY_CASES = [
  {
    direction: "n",
    deltaX: 0,
    deltaY: -40,
    expected: { left: 100, top: 60, right: 580, bottom: 460 },
  },
  {
    direction: "ne",
    deltaX: 40,
    deltaY: -40,
    expected: { left: 100, top: 60, right: 620, bottom: 460 },
  },
  {
    direction: "e",
    deltaX: 40,
    deltaY: 0,
    expected: { left: 100, top: 100, right: 620, bottom: 460 },
  },
  {
    direction: "se",
    deltaX: 40,
    deltaY: 40,
    expected: { left: 100, top: 100, right: 620, bottom: 500 },
  },
  {
    direction: "s",
    deltaX: 0,
    deltaY: 40,
    expected: { left: 100, top: 100, right: 580, bottom: 500 },
  },
  {
    direction: "sw",
    deltaX: -40,
    deltaY: 40,
    expected: { left: 60, top: 100, right: 580, bottom: 500 },
  },
  {
    direction: "w",
    deltaX: -40,
    deltaY: 0,
    expected: { left: 60, top: 100, right: 580, bottom: 460 },
  },
  {
    direction: "nw",
    deltaX: -40,
    deltaY: -40,
    expected: { left: 60, top: 60, right: 580, bottom: 460 },
  },
] as const;

function dragResize(
  surface: HTMLElement,
  direction: (typeof RESIZE_GEOMETRY_CASES)[number]["direction"],
  pointerId: number,
  delta: { readonly x: number; readonly y: number },
): void {
  const startClientX = 580;
  const startClientY = 460;
  fireEvent(
    screen.getByTestId(`rate-limit-popover-resize-${direction}`),
    pointerEvent("pointerdown", {
      pointerId,
      clientX: startClientX,
      clientY: startClientY,
      button: 0,
    }),
  );
  fireEvent(
    surface,
    pointerEvent("pointermove", {
      pointerId,
      clientX: startClientX + delta.x,
      clientY: startClientY + delta.y,
      button: 0,
    }),
  );
}

function endResize(
  surface: HTMLElement,
  type: "pointerup" | "pointercancel" | "lostpointercapture",
  pointerId: number,
  delta: { readonly x: number; readonly y: number },
): void {
  fireEvent(
    surface,
    pointerEvent(type, {
      pointerId,
      clientX: 580 + delta.x,
      clientY: 460 + delta.y,
      button: 0,
    }),
  );
}

function renderCodexPopover(): HTMLElement {
  mocks.configured = [
    { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
  ];
  mocks.results = { codex: readyResult(codexReady()) };
  renderPopover();
  return screen.getByTestId("rate-limit-popover-resize-surface");
}

beforeEach(() => {
  segmentsState.cluster = { kind: "hidden" };
  mocks.configured = [];
  mocks.results = {};
  mocks.providersList = { data: { providers: [traycerProviderFixture(true)] } };
  mocks.selectedProviders = { data: undefined };
  mocks.traycerUsageFetching = false;
  mocks.traycerUsageUpdatedAt = {};
  mocks.openSettings = vi.fn();
  mocks.fetchProviderRateLimits = vi.fn((..._args: unknown[]) =>
    Promise.resolve(),
  );
  mocks.refetchProvidersListAfterRefresh = vi.fn(() => Promise.resolve());
  mocks.refreshProfileStatus = vi.fn((..._args: unknown[]) =>
    Promise.resolve(),
  );
  mocks.consumeReset = vi.fn();
  mocks.lastUseHostQueriesOptions = null;
  mocks.lastUseHostQueriesProviderIds = null;
  mocks.activeProviderUsageRequestIds = [];
  mocks.rateLimitQueries = [];
  mocks.profileSelection = {
    shownProfiles: {},
    lastProfileByHarness: {},
  };
  mocks.authUser = coldAuthUser();
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
  useRateLimitPopoverStore.setState({
    activeTab: "overview",
    size: null,
    revealProfile: null,
  });
  useRateLimitPopoverStore.persist.clearStorage();
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  useProvidersFocusStore.getState().clearFocusHarnessId();
  useProvidersFocusStore.getState().clearFocusTab();
  // Both are written by the popover's Settings jumps - the reveal request the
  // rail gear arms for Layout's Status bar group, and the viewed host the
  // per-provider links carry across. Neither is reset by the render, so a
  // leftover from the previous case would let an assertion pass on it.
  useSettingsSearchStore.getState().clearReveal();
  useSettingsHostScopeStore.getState().reset();
  mocks.settingsHost = null;
  mocks.settingsOverlayActive = false;
  mocks.routerPathname = "/";
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  onClose = vi.fn();
});

afterEach(() => {
  cleanup();
  setMobileApp(false);
  setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
  useDesktopDialogStore.setState({
    activeDialog: null,
    reportIssueAvailable: false,
    reportIssueContext: null,
  });
});

describe("<RateLimitPopover /> Traycer cloud with no computer", () => {
  it("keeps host selection explicit for an offline computer and never shows the provider prompt", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mountTestSelectionAuthority({ hosts: [] });
    mocks.configured = [];
    // The scope `useWatchHostScope` gives on the cloud: a registered computer
    // is listed (offline) and none is shown.
    const offline = hostScopeOptionFixture({
      hostId: "host-offline",
      name: "Offline laptop",
      connectable: false,
    });
    renderPopoverWithScope(
      hostScopeFixture({ host: null, hosts: [offline] }),
      false,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(screen.getByTestId("rate-limit-computer-needed").textContent).toBe(
      "Connect a computer",
    );
    expect(screen.getAllByText("Connect a computer")).toHaveLength(1);
    expect(
      screen.queryByText("Connect a supported provider to see usage here."),
    ).toBeNull();
    expect(screen.queryByTestId("rate-limit-host-identity")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Settings host: none selected" }),
    ).not.toBeNull();
    expect(screen.queryByText("Offline laptop")).toBeNull();
  });
});

describe("<RateLimitPopover /> zero-provider state", () => {
  it("keeps the picker and retries a failed read on the newly selected computer", () => {
    const first = twoHostScope({ status: "ready" });
    const next = twoHostScope({
      host: first.hosts[1],
      status: "ready",
      isViewingActive: false,
    });
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: false }),
    );
    const { switchHost } = renderPopoverWithScope(first, true);
    expect(screen.getByRole("tab", { name: "Traycer Inference" })).toBeTruthy();

    mocks.providersList = { data: undefined, isFetching: true };
    switchHost(next);
    expect(screen.getByTestId("settings-host-switcher").textContent).toContain(
      "Bravo",
    );
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("Fetching usage limits")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Open provider settings" }),
    ).toBeNull();

    const refetch = vi.fn(() => Promise.resolve());
    mocks.providersList = { data: undefined, isError: true, refetch };
    switchHost(next);
    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn’t load usage for Bravo.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);

    mocks.providersList = {
      data: { providers: [traycerProviderFixture(true)] },
      isFetching: true,
    };
    switchHost(next);
    expect(
      screen.getByRole("tab", { name: "Traycer Inference", busy: false }),
    ).toBeTruthy();
    expect(screen.queryByText("Fetching usage limits")).toBeNull();
  });

  it("waits for account eligibility only when Traycer could be the sole tab", () => {
    mocks.authUser = {
      ...coldAuthUser(),
      data: undefined,
      isEnabled: true,
      isPending: true,
      isFetching: true,
    };
    const { rerenderPopover } = renderPopover();
    expect(screen.getByText("Fetching usage limits")).toBeTruthy();
    mocks.providersList = {
      data: { providers: [traycerProviderFixture(false)] },
    };
    rerenderPopover();
    expect(
      screen.getByRole("button", { name: "Open provider settings" }),
    ).toBeTruthy();
  });

  it("shows a single CTA with no rail when nothing is configured", () => {
    mocks.configured = [];
    renderPopover();
    expect(
      screen.getByText("Connect a supported provider to see usage here."),
    ).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("keeps the empty surface resizable within the available viewport", () => {
    renderPopover();

    const surface = screen.getByTestId("rate-limit-popover-resize-surface");
    expect(surface.className).toContain(
      "max-w-[var(--radix-popover-content-available-width)]",
    );
    expect(surface.className).toContain(
      "max-h-[var(--radix-popover-content-available-height)]",
    );
    expect(surface.className).toContain(
      "min-w-[min(92vw,20rem,var(--radix-popover-content-available-width))]",
    );
    expect(surface.className).toContain(
      "min-h-[min(20vh,8rem,var(--radix-popover-content-available-height))]",
    );
    expect(
      Array.from(surface.querySelectorAll("[data-resize-direction]")).map(
        (handle) => handle.getAttribute("data-resize-direction"),
      ),
    ).toEqual(["n", "ne", "e", "se", "s", "sw", "w", "nw"]);
    expect(
      screen.getByTestId("rate-limit-popover-resize-sw").className,
    ).toContain("cursor-sw-resize");
  });

  it("opens provider settings and closes the popover from the CTA", () => {
    mocks.configured = [];
    renderPopover();
    fireEvent.click(
      screen.getByRole("button", { name: "Open provider settings" }),
    );
    expect(mocks.openSettings).toHaveBeenCalledWith({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("<RateLimitPopover /> footer refresh", () => {
  it("keeps the real panel open through keyboard and pointer refresh", async () => {
    setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro",
            usageUpdatedAt: NOW,
          }),
        ],
      },
    ];
    mocks.results = {
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };
    const user = userEvent.setup();
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <StatusBarUsageRefreshProvider>
            <Popover>
              <PopoverTrigger>Open usage</PopoverTrigger>
              <PublishedFooterRefresh />
              <RateLimitPopover
                side="bottom"
                align="end"
                onClose={onClose}
                profileSelection={mocks.profileSelection}
                scope={SINGLE_HOST_SCOPE}
                hasExplicitPick={false}
              />
            </Popover>
          </StatusBarUsageRefreshProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Open usage" }));
    const panel = await screen.findByRole("dialog", { name: "Usage limits" });
    const refresh = within(panel).getByRole("button", {
      name: "Refresh status bar profiles",
    });
    mocks.fetchProviderRateLimits.mockClear();
    for (
      let index = 0;
      index < 30 && document.activeElement !== refresh;
      index += 1
    ) {
      await user.tab();
      expect(screen.getByRole("dialog", { name: "Usage limits" })).toBeTruthy();
    }
    expect(document.activeElement).toBe(refresh);
    await user.keyboard("{Enter}");
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledWith(
      fetchScope,
      {
        providerId: "codex",
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        profileId: "work-profile",
      },
      { force: true },
    );
    expect(screen.getByRole("dialog", { name: "Usage limits" })).toBeTruthy();
    await waitFor(() => expect(refresh.hasAttribute("disabled")).toBe(false));
    await user.click(refresh);
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("dialog", { name: "Usage limits" })).toBeTruthy();
  });
});

describe("<RateLimitPopover /> rail", () => {
  it.each(RESIZE_GEOMETRY_CASES)(
    "keeps the opposite edges fixed while resizing $direction",
    ({ direction, deltaX, deltaY, expected }) => {
      const surface = renderCodexPopover();
      mockRadixResizeGeometry(surface, 480, 360);

      dragResize(surface, direction, 7, { x: deltaX, y: deltaY });

      const rect = surface.getBoundingClientRect();
      expect(rect.left).toBe(expected.left);
      expect(rect.top).toBe(expected.top);
      expect(rect.right).toBe(expected.right);
      expect(rect.bottom).toBe(expected.bottom);
      expect(useRateLimitPopoverStore.getState().size).toBeNull();

      endResize(surface, "pointerup", 7, { x: deltaX, y: deltaY });
      expect(useRateLimitPopoverStore.getState().size).toEqual({
        widthPx: expected.right - expected.left,
        heightPx: expected.bottom - expected.top,
      });
    },
  );

  it("keeps the wrapper locked when Radix rewrites its transform mid-drag", async () => {
    const surface = renderCodexPopover();
    const geometry = mockRadixResizeGeometry(surface, 480, 360);
    dragResize(surface, "e", 8, { x: 40, y: 0 });

    await act(async () => {
      geometry.overwriteRadixPosition(-80, 120);
      await Promise.resolve();
    });

    const rect = surface.getBoundingClientRect();
    expect(rect.left).toBe(100);
    expect(rect.top).toBe(100);
    expect(rect.right).toBe(620);
    expect(rect.bottom).toBe(460);
    endResize(surface, "pointerup", 8, { x: 40, y: 0 });
  });

  it("does not accumulate position across repeated horizontal Radix rewrites", async () => {
    const surface = renderCodexPopover();
    const geometry = mockRadixResizeGeometry(surface, 480, 360);
    fireEvent(
      screen.getByTestId("rate-limit-popover-resize-e"),
      pointerEvent("pointerdown", {
        pointerId: 14,
        clientX: 580,
        clientY: 460,
        button: 0,
      }),
    );
    const assertHorizontalDragStep = async (deltaX: number): Promise<void> => {
      fireEvent(
        surface,
        pointerEvent("pointermove", {
          pointerId: 14,
          clientX: 580 + deltaX,
          clientY: 460,
          button: 0,
        }),
      );
      await act(async () => {
        // Simulate bottom-end Radix re-anchoring after each content-size update.
        geometry.overwriteRadixPosition(100 - deltaX, 100);
        await Promise.resolve();
      });
      const rect = surface.getBoundingClientRect();
      expect(rect.left).toBe(100);
      expect(rect.right).toBe(580 + deltaX);
    };

    await assertHorizontalDragStep(20);
    await assertHorizontalDragStep(40);
    await assertHorizontalDragStep(80);
    await assertHorizontalDragStep(120);
    endResize(surface, "pointerup", 14, { x: 120, y: 0 });
  });

  it("caps outward resizing at the popover collision boundary", () => {
    const widthSpy = vi
      .spyOn(document.documentElement, "clientWidth", "get")
      .mockReturnValue(700);
    const heightSpy = vi
      .spyOn(document.documentElement, "clientHeight", "get")
      .mockReturnValue(600);
    try {
      const surface = renderCodexPopover();
      mockRadixResizeGeometry(surface, 480, 360);
      dragResize(surface, "ne", 9, { x: 1_000, y: -1_000 });

      const rect = surface.getBoundingClientRect();
      expect(rect.left).toBe(100);
      expect(rect.top).toBe(12);
      expect(rect.right).toBe(688);
      expect(rect.bottom).toBe(460);
      endResize(surface, "pointerup", 9, { x: 1_000, y: -1_000 });
      expect(useRateLimitPopoverStore.getState().size).toEqual({
        widthPx: 588,
        heightPx: 448,
      });
    } finally {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    }
  });

  it("does not commit a drag clamped to the starting dimensions", () => {
    const widthSpy = vi
      .spyOn(document.documentElement, "clientWidth", "get")
      .mockReturnValue(592);
    const heightSpy = vi
      .spyOn(document.documentElement, "clientHeight", "get")
      .mockReturnValue(600);
    try {
      const surface = renderCodexPopover();
      const geometry = mockRadixResizeGeometry(surface, 480, 360);

      dragResize(surface, "e", 15, { x: 100, y: 0 });
      expect(surface.getBoundingClientRect().width).toBe(480);

      endResize(surface, "pointerup", 15, { x: 100, y: 0 });

      expect(surface.style.width).toBe("");
      expect(surface.style.height).toBe("");
      expect(geometry.positionWrapper.style.transform).toBe(
        geometry.initialTransform,
      );
      expect(useRateLimitPopoverStore.getState().size).toBeNull();
    } finally {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    }
  });

  it.each(["pointercancel", "lostpointercapture"] as const)(
    "rolls back an interrupted drag on %s",
    (eventType) => {
      const surface = renderCodexPopover();
      const geometry = mockRadixResizeGeometry(surface, 480, 360);
      dragResize(surface, "ne", 10, { x: 40, y: -40 });
      expect(geometry.positionWrapper.style.transform).not.toBe(
        geometry.initialTransform,
      );

      endResize(surface, eventType, 10, { x: 40, y: -40 });

      expect(surface.style.width).toBe("");
      expect(surface.style.height).toBe("");
      expect(geometry.positionWrapper.style.transform).toBe(
        geometry.initialTransform,
      );
      expect(useRateLimitPopoverStore.getState().size).toBeNull();
    },
  );

  it("ignores events from a different pointer id", () => {
    const surface = renderCodexPopover();
    mockRadixResizeGeometry(surface, 480, 360);
    fireEvent(
      screen.getByTestId("rate-limit-popover-resize-e"),
      pointerEvent("pointerdown", {
        pointerId: 11,
        clientX: 580,
        clientY: 460,
        button: 0,
      }),
    );
    fireEvent(
      surface,
      pointerEvent("pointermove", {
        pointerId: 99,
        clientX: 620,
        clientY: 460,
        button: 0,
      }),
    );
    expect(surface.style.width).toBe("480px");
    fireEvent(
      surface,
      pointerEvent("pointermove", {
        pointerId: 11,
        clientX: 620,
        clientY: 460,
        button: 0,
      }),
    );

    endResize(surface, "pointerup", 99, { x: 40, y: 0 });
    expect(surface.style.width).toBe("520px");
    expect(useRateLimitPopoverStore.getState().size).toBeNull();

    endResize(surface, "pointercancel", 11, { x: 40, y: 0 });
    expect(surface.style.width).toBe("");
  });

  it("does not roll back a committed resize when capture is lost after pointer-up", () => {
    const surface = renderCodexPopover();
    mockRadixResizeGeometry(surface, 480, 360);
    dragResize(surface, "ne", 12, { x: 40, y: -40 });
    endResize(surface, "pointerup", 12, { x: 40, y: -40 });
    const committedSize = useRateLimitPopoverStore.getState().size;

    endResize(surface, "lostpointercapture", 12, { x: 40, y: -40 });

    expect(useRateLimitPopoverStore.getState().size).toEqual(committedSize);
    expect(surface.style.width).toBe("520px");
    expect(surface.style.height).toBe("400px");
  });

  it("remembers the last drag size across popover reopens", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    const first = renderPopover();

    const surface = screen.getByTestId("rate-limit-popover-resize-surface");
    const geometry = mockRadixResizeGeometry(surface, 480, 360);
    dragResize(surface, "se", 13, { x: 60, y: 100 });
    endResize(surface, "pointerup", 13, { x: 60, y: 100 });

    expect(useRateLimitPopoverStore.getState().size).toEqual({
      widthPx: 540,
      heightPx: 460,
    });
    expect(surface.style.width).toBe("540px");
    expect(surface.style.height).toBe("460px");
    expect(surface.className).toContain(
      "min-h-[min(35vh,16rem,var(--radix-popover-content-available-height))]",
    );
    expect(surface.className).toContain("overflow-hidden");
    // The surface owns the height; the rail/detail row is pinned to it one
    // level down, below the host picker row. Both halves are asserted because
    // dropping either one is what lets a pane grow past the popover instead of
    // scrolling inside it.
    expect(surface.className).toContain("flex-col");
    expect(screen.getByTestId("rate-limit-popover-panes").className).toContain(
      "grid-rows-[minmax(0,1fr)]",
    );

    geometry.rectSpy.mockRestore();
    first.unmount();
    renderPopover();

    const reopenedSurface = screen.getByTestId(
      "rate-limit-popover-resize-surface",
    );
    expect(reopenedSurface.style.width).toBe("540px");
    expect(reopenedSurface.style.height).toBe("460px");
  });

  it("pins Overview first, then one tab per provider in app order", () => {
    // Passed out of order; the rail must sort to codex, claude-code, ...
    mocks.configured = [
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      kilocode: readyResult({
        provider: "kilocode",
        available: true,
        creditBalance: 5,
        passState: null,
      }),
    };
    renderPopover();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Overview",
      "Codex",
      "Kilo Code",
    ]);
  });

  it("follows the saved usage order, slotting a tab the order cannot name beside its canonical neighbour", () => {
    // The strip draws Claude before Codex once the user drags it there; the
    // rail (and Overview, which walks the same tabs) must read the same way.
    // Traycer is not a windowed provider so the arrangement never names it;
    // its canonical neighbour ahead is Claude Code, so it moves with Claude.
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": readyResult(claudeReady()),
      kilocode: readyResult({
        provider: "kilocode",
        available: true,
        creditBalance: 5,
        passState: null,
      }),
    };
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: false }),
    );
    const arrangement = useLayoutStore.getState().arrangement;
    useLayoutStore.getState().setArrangement({
      ...arrangement,
      usageProviders: [
        "claude-code",
        ...arrangement.usageProviders.filter((id) => id !== "claude-code"),
      ],
    });
    renderPopover();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Overview",
      "Claude Code",
      "Traycer Inference",
      "Codex",
      "Kilo Code",
    ]);
  });

  it("lands on Overview, stacking every provider's condensed block", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": readyResult(claudeReady()),
    };
    renderPopover();
    // Both provider blocks render their header name (rail buttons are icon-only).
    expect(screen.getByText("Codex")).toBeTruthy();
    expect(screen.getByText("Claude Code")).toBeTruthy();
    // Popover variant renders "% used" copy (codex primary 4% used, claude
    // fiveHour 22% used - both windows are the 5-hour session window, so the
    // bare "Current session" label renders once per provider).
    expect(screen.getAllByText("Current session")).toHaveLength(2);
    expect(screen.getByText("4% used")).toBeTruthy();
    expect(screen.getByText("22% used")).toBeTruthy();
    // Overview is condensed: the plan/tier label ("Pro 5x") is detail-only.
    expect(screen.queryByText("Pro 5x")).toBeNull();
  });

  it("re-words every window row when Layout's Used / Remaining setting flips", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": readyResult(claudeReady()),
    };
    renderPopover();
    expect(screen.getByText("4% used")).toBeTruthy();
    expect(screen.getByText("22% used")).toBeTruthy();

    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { amount: "remaining" });
    });
    // The words are the strip's own (`windowPercentText`), so the popover
    // under the footer and the footer never state one limit two ways.
    expect(screen.getByText("96% remaining")).toBeTruthy();
    expect(screen.getByText("78% remaining")).toBeTruthy();
    expect(screen.queryByText("4% used")).toBeNull();

    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { amount: "used" });
    });
    expect(screen.getByText("4% used")).toBeTruthy();
    expect(screen.queryByText("96% remaining")).toBeNull();
  });

  /**
   * Two providers with two accounts each, both `ephemeralProcess`, with a
   * reading for every card. Shared by the `Show in status bar` cases below,
   * which differ only in what the layout store says about them.
   */
  function configureTwoAccountProviders(): void {
    const codexProfiles = [
      providerProfile({
        profileId: "ambient",
        kind: "ambient",
        label: "Default Codex",
        tier: "Terminal",
        usageUpdatedAt: NOW - 10_000,
      }),
      providerProfile({
        profileId: "work-profile",
        kind: "managed",
        label: "Work",
        tier: "Pro 5x",
        usageUpdatedAt: NOW - 10_000,
      }),
    ];
    const claudeProfiles = [
      providerProfile({
        profileId: "ambient",
        kind: "ambient",
        label: "Default Claude",
        tier: "Max",
        usageUpdatedAt: NOW - 10_000,
      }),
      providerProfile({
        profileId: "personal-profile",
        kind: "managed",
        label: "Personal",
        tier: "Pro",
        usageUpdatedAt: NOW - 10_000,
      }),
    ];
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: codexProfiles,
      },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: claudeProfiles,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
      "claude-code": readyResult(claudeReady()),
      [resultKey("claude-code", "personal-profile")]:
        readyResult(claudeReady()),
    };
  }

  it("opens a fresh warning’s actual profile and keeps a changed tab when closing", async () => {
    setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
    configureTwoAccountProviders();
    const window = {
      windowKey: "limit",
      label: "5h",
      labelIsDuration: true,
      kind: "session" as const,
      usedPercent: 90,
      resetsAt: null,
      severity: "running_low" as const,
    };
    const stale: StatusBarProviderSegmentModel = {
      providerId: "codex",
      profileId: "work-profile",
      account: null,
      hidden: false,
      state: "degraded",
      reason: null,
      chatCredential: null,
      fetching: false,
      retryOffered: false,
      windows: [{ ...window, severity: "limited" }],
      shown: [],
      tightest: null,
    };
    const live: StatusBarProviderSegmentModel = {
      ...stale,
      providerId: "claude-code",
      profileId: "personal-profile",
      state: "live",
      windows: [window],
      shown: [window],
      tightest: window,
    };
    const client = new QueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <Popover>
            <StatusBarUsageTrigger
              hostId={null}
              providers={[]}
              cluster={{ kind: "segments", segments: [stale, live] }}
              display={{
                percentMode: "used",
                showTimer: true,
                readingStyle: "full",
              }}
              compact={false}
              onRevealProfile={
                useRateLimitPopoverStore.getState().requestRevealProfile
              }
              onRetry={() => undefined}
            />
            <RateLimitPopover
              side="bottom"
              align="end"
              onClose={onClose}
              profileSelection={mocks.profileSelection}
              scope={SINGLE_HOST_SCOPE}
              hasExplicitPick={false}
            />
          </Popover>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const trigger = screen.getByRole("button", {
      name: "Usage · Claude Code · Near limit · Another provider couldn’t load",
    });
    await user.click(trigger);
    expect(
      await screen.findByTestId(
        "rate-limit-profile-card-claude-code-personal-profile",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("tab", { name: "Claude Code" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    await user.click(screen.getByRole("tab", { name: "Codex" }));
    expect(
      screen.getByRole("tab", { name: "Codex" }).getAttribute("aria-selected"),
    ).toBe("true");
    await user.click(trigger);
    expect(useRateLimitPopoverStore.getState().activeTab).toBe("codex");
    expect(useRateLimitPopoverStore.getState().revealProfile).toBeNull();
  });

  it("opens the failed profile in Overview from the secondary warning", async () => {
    const scrolled: string[] = [];
    const originalScroll = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: function (this: Element) {
        scrolled.push(this.getAttribute("data-testid") ?? "");
      },
    });
    onTestFinished(() => {
      if (originalScroll === undefined)
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      else
        Object.defineProperty(
          Element.prototype,
          "scrollIntoView",
          originalScroll,
        );
    });
    setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
    configureTwoAccountProviders();
    mocks.results[resultKey("codex", "work-profile")] = degradedRetainedResult(
      codexReady(),
      "usage_fetch_failed",
    );
    const failed: StatusBarProviderSegmentModel = {
      providerId: "codex",
      profileId: "work-profile",
      account: null,
      hidden: false,
      state: "degraded",
      reason: null,
      chatCredential: null,
      fetching: false,
      retryOffered: false,
      windows: [],
      shown: [],
      tightest: null,
    };
    const healthy: StatusBarProviderSegmentModel = {
      ...failed,
      providerId: "claude-code",
      profileId: "personal-profile",
      state: "live",
    };
    useRateLimitPopoverStore.setState({ activeTab: "claude-code" });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <Popover>
            <StatusBarUsageTrigger
              hostId={null}
              providers={[]}
              cluster={{ kind: "segments", segments: [healthy, failed] }}
              display={{
                percentMode: "used",
                showTimer: true,
                readingStyle: "full",
              }}
              compact={false}
              onRevealProfile={
                useRateLimitPopoverStore.getState().requestRevealProfile
              }
              onRetry={() => undefined}
            />
            <RateLimitPopover
              side="bottom"
              align="end"
              onClose={onClose}
              profileSelection={mocks.profileSelection}
              scope={SINGLE_HOST_SCOPE}
              hasExplicitPick={false}
            />
          </Popover>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole("button", {
        name: "Usage · Another provider couldn’t load",
      }),
    );
    const card = await screen.findByTestId(
      "rate-limit-profile-card-codex-work-profile",
    );
    expect(useRateLimitPopoverStore.getState().activeTab).toBe("overview");
    await waitFor(() =>
      expect(scrolled).toContain("rate-limit-profile-card-codex-work-profile"),
    );
    expect(within(card).getByText("Couldn’t refresh usage.")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  /** Every card's eye toggle, in document order. */
  function statusBarEyes(): HTMLElement[] {
    return screen.getAllByTestId("rate-limit-profile-status-bar-eye");
  }

  it("highlights the accounts the strip draws by default and offers an eye toggle on every card", () => {
    configureTwoAccountProviders();
    mocks.profileSelection = {
      shownProfiles: {},
      lastProfileByHarness: {
        codex: "work-profile",
        claude: "personal-profile",
      },
    };

    renderPopover();

    expect(screen.getByText("Default Codex")).toBeTruthy();
    expect(screen.getByText("Default Claude")).toBeTruthy();
    expect(screen.getByText("Work")).toBeTruthy();
    expect(screen.getByText("Personal")).toBeTruthy();
    // The `Active` badge went with the focused-chat rule it described.
    expect(screen.queryByText("Active")).toBeNull();
    // Nothing checked: each provider's last-used account is the one the strip
    // draws, and its card carries the accent - with the eye OFF, since
    // nothing was asked for.
    const activeRows = document.querySelectorAll('[aria-current="true"]');
    expect(activeRows).toHaveLength(2);
    expect(activeRows[0].textContent).toContain("Work");
    expect(activeRows[1].textContent).toContain("Personal");
    const eyes = statusBarEyes();
    expect(eyes.map((element) => element.getAttribute("aria-label"))).toEqual([
      "Show Default Codex in status bar",
      "Show Work in status bar",
      "Show Default Claude in status bar",
      "Show Personal in status bar",
    ]);
    expect(eyes.map((element) => element.getAttribute("aria-pressed"))).toEqual(
      ["false", "false", "false", "false"],
    );
    // The labelled `Status bar` switch the eye replaced is gone, and the
    // enable switch is the only switch left on a card.
    expect(
      screen.queryByTestId("rate-limit-profile-status-bar-switch"),
    ).toBeNull();
    expect(screen.queryByText("Status bar")).toBeNull();
    expect(screen.queryAllByRole("switch", { name: /status bar/ })).toEqual([]);
    expect(screen.getByText("Pro 5x")).toBeTruthy();
  });

  it("draws the eye immediately left of the profile's accent dot, with the enable switch alone on the right", () => {
    configureTwoAccountProviders();
    renderPopover();

    const card = screen.getByTestId(
      "rate-limit-profile-card-codex-work-profile",
    );
    const eye = within(card).getByRole("button", {
      name: "Show Work in status bar",
    });
    // The dot is the `aria-hidden` swatch `AccentDot` draws; the eye (in its
    // tooltip-trigger span) is its immediate previous sibling, so the two
    // read as one unit.
    const dot = eye.parentElement?.nextElementSibling;
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute("aria-hidden")).toBe("true");
    expect(dot?.className).toContain("rounded-full");
    expect(dot?.className).toContain("size-2");
    // The card's one switch is the host-side enable toggle, after the eye.
    const switches = within(card).getAllByRole("switch");
    expect(switches).toHaveLength(1);
    expect(switches[0].getAttribute("aria-label")).toBe(
      "Allow agents to use Work",
    );
    expect(
      eye.compareDocumentPosition(switches[0]) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("writes the viewed host's Show in status bar entry from a card's eye", () => {
    configureTwoAccountProviders();
    renderPopover();

    fireEvent.click(
      screen.getByRole("button", { name: "Show Work in status bar" }),
    );
    expect(useLayoutStore.getState().arrangement.shownProfiles).toEqual({
      "host-a": { codex: ["work-profile"] },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Show Default Codex in status bar" }),
    );
    expect(useLayoutStore.getState().arrangement.shownProfiles).toEqual({
      "host-a": { codex: ["work-profile", null] },
    });

    // The eye reads its pressed state through the selection the caller
    // resolved (a static double here), so re-render with both checked before
    // flipping them off: unchecking the last one removes the entry rather
    // than leaving `[]`.
    cleanup();
    mocks.profileSelection = {
      shownProfiles: { codex: ["work-profile", null] },
      lastProfileByHarness: {},
    };
    renderPopover();
    fireEvent.click(
      screen.getByRole("button", { name: "Hide Work from status bar" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Hide Default Codex from status bar",
      }),
    );
    expect(useLayoutStore.getState().arrangement.shownProfiles).toEqual({});
  });

  it("reads checked accounts for the viewed host and highlights exactly those cards", () => {
    configureTwoAccountProviders();
    mocks.profileSelection = {
      shownProfiles: { codex: ["work-profile", null] },
      lastProfileByHarness: { claude: "personal-profile" },
    };
    renderPopover();

    const codexEyes = [
      screen.getByRole("button", {
        name: "Hide Default Codex from status bar",
      }),
      screen.getByRole("button", { name: "Hide Work from status bar" }),
    ];
    expect(
      codexEyes.map((element) => element.getAttribute("aria-pressed")),
    ).toEqual(["true", "true"]);
    // Both Codex cards are on the strip; Claude falls back to its last-used.
    const activeRows = document.querySelectorAll('[aria-current="true"]');
    expect(activeRows).toHaveLength(3);
    expect(activeRows[0].textContent).toContain("Default Codex");
    expect(activeRows[1].textContent).toContain("Work");
    expect(activeRows[2].textContent).toContain("Personal");
  });

  it("says in the eye's tooltip whether the account is on the strip by choice, by default, or not at all", async () => {
    configureTwoAccountProviders();
    mocks.profileSelection = {
      shownProfiles: { codex: ["work-profile"] },
      lastProfileByHarness: { claude: "personal-profile" },
    };
    renderPopover();

    // Checked: the strip draws it because it was asked for. The tooltip
    // repeats the button's name, so it must NOT also describe the button -
    // Radix would otherwise point `aria-describedby` at the open tooltip and
    // a reader would hear the action twice.
    const checkedEye = screen.getByRole("button", {
      name: "Hide Work from status bar",
    });
    fireEvent.focus(checkedEye);
    let tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Hide Work from status bar");
    expect(checkedEye.getAttribute("aria-describedby")).toBeNull();
    expect(checkedEye.getAttribute("aria-label")).toBe(
      "Hide Work from status bar",
    );

    // Not checked, and not drawn: nothing else to say.
    const offEye = screen.getByRole("button", {
      name: "Show Default Codex in status bar",
    });
    fireEvent.focus(offEye);
    tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Show Default Codex in status bar");
    expect(offEye.getAttribute("aria-describedby")).toBeNull();

    // Not checked, but drawn anyway: Claude has nothing checked, so its
    // last-used account is the strip's fallback and the eye has to say so.
    const fallbackEye = screen.getByRole("button", {
      name: "Show Personal in status bar",
    });
    expect(fallbackEye.getAttribute("aria-pressed")).toBe("false");
    expect(
      screen
        .getByTestId("rate-limit-profile-card-claude-code-personal-profile")
        .getAttribute("aria-current"),
    ).toBe("true");
    fireEvent.focus(fallbackEye);
    tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe(
      "Show Personal in status bar. Shown by default until an account is checked.",
    );
    // A reader gets the note as the description - only the words the name
    // does not already carry, never the open tooltip's full sentence.
    const describedBy = fallbackEye.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    expect(describedBy).not.toBe(tooltip.id);
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      "Shown by default until an account is checked.",
    );
    expect(fallbackEye.getAttribute("aria-label")).toBe(
      "Show Personal in status bar",
    );
  });

  it("hides the eye for a provider hidden from the strip", () => {
    configureTwoAccountProviders();
    toggleStatusBarProvider("codex");
    renderPopover();

    expect(
      screen.queryByRole("button", { name: "Show Work in status bar" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Show Personal in status bar" }),
    ).toBeTruthy();
  });

  // The eye governs a segment wherever the reading currently draws - the
  // status bar, the tab strip, or the phone header - every
  // placement reads through the same selector. What used to gate the eye on
  // "is the physical status-bar strip on screen" (`useStatusBarShown`) now
  // gates it on the usageLimits region's own Shown
  // (`useRegionShown("usageLimits")`, `ProfileRateLimitProviderBlock`'s
  // `readingShown`): with no reading anywhere there is no segment for the
  // highlight to point at and none for the eye to govern, so both go until it
  // returns - and neither cares which placement it returns to.
  describe("while the reading is hidden", () => {
    function expectNoEyeAndNoHighlight(): void {
      expect(
        screen.queryByTestId("rate-limit-profile-status-bar-eye"),
      ).toBeNull();
      expect(document.querySelectorAll('[aria-current="true"]')).toHaveLength(
        0,
      );
    }

    /** The one field `readingShown` actually reads (`overrides.usageLimits.shown`). */
    function setUsageLimitsShown(shown: boolean): void {
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { shown: shown ? "shown" : "hidden" });
    }

    /** A real check in the store for the viewed host. */
    function checkWorkProfile(): StatusBarShownProfiles {
      const checked: StatusBarShownProfiles = {
        "host-a": { codex: ["work-profile"] },
      };
      useLayoutStore.getState().setArrangement({
        ...useLayoutStore.getState().arrangement,
        shownProfiles: checked,
      });
      return checked;
    }

    it("draws neither the eye nor the highlight while usageLimits is hidden, and keeps the checks for its return", () => {
      configureTwoAccountProviders();
      // A real check in the store for the viewed host, and the selection the
      // caller would resolve from it.
      const checked = checkWorkProfile();
      mocks.profileSelection = {
        shownProfiles: { codex: ["work-profile"] },
        lastProfileByHarness: { claude: "personal-profile" },
      };
      setUsageLimitsShown(false);
      renderPopover();

      // The cards themselves are unchanged; only the strip controls go.
      expect(screen.getByText("Work")).toBeTruthy();
      expect(screen.getByText("Personal")).toBeTruthy();
      expectNoEyeAndNoHighlight();
      // The check is untouched - withheld, not cleared.
      expect(useLayoutStore.getState().arrangement.shownProfiles).toEqual(
        checked,
      );

      // ...and takes effect again the moment the reading returns.
      cleanup();
      setUsageLimitsShown(true);
      renderPopover();

      expect(
        screen
          .getByRole("button", { name: "Hide Work from status bar" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      expect(
        screen
          .getByTestId("rate-limit-profile-card-codex-work-profile")
          .getAttribute("aria-current"),
      ).toBe("true");
      expect(useLayoutStore.getState().arrangement.shownProfiles).toEqual(
        checked,
      );
    });

    // The placement the reading currently lives at is no longer the gate.
    // Moving it off the physical status bar and into the header (the tab
    // strip) used to blank the eye, because that specific surface stopped
    // rendering - now the reading itself moved with the placement and is
    // still on screen, so the eye and the highlight stay with it.
    it("keeps the eye and the highlight under the header placement, since the reading still draws there", () => {
      configureTwoAccountProviders();
      checkWorkProfile();
      mocks.profileSelection = {
        shownProfiles: { codex: ["work-profile"] },
        lastProfileByHarness: { claude: "personal-profile" },
      };
      setStatusBarPlacement("header");
      renderPopover();

      expect(statusBarEyes()).toHaveLength(4);
      expect(
        screen
          .getByTestId("rate-limit-profile-card-codex-work-profile")
          .getAttribute("aria-current"),
      ).toBe("true");
    });

    it("keeps following usageLimits Shown on a mobile viewport too, regardless of the mobile footer switch", () => {
      configureTwoAccountProviders();
      mocks.profileSelection = {
        shownProfiles: { codex: ["work-profile"] },
        lastProfileByHarness: {},
      };
      setViewportWidth(MOBILE_VIEWPORT_WIDTH);
      setUsageLimitsShown(false);
      renderPopover();

      expectNoEyeAndNoHighlight();

      cleanup();
      setUsageLimitsShown(true);
      renderPopover();

      expect(statusBarEyes()).toHaveLength(4);
      expect(
        screen
          .getByTestId("rate-limit-profile-card-codex-work-profile")
          .getAttribute("aria-current"),
      ).toBe("true");
      // The provider rule still applies on top: a hidden provider has no
      // segment on a reading that IS shown.
      cleanup();
      toggleStatusBarProvider("codex");
      renderPopover();

      expect(
        screen.queryByRole("button", { name: "Hide Work from status bar" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Show Personal in status bar" }),
      ).toBeTruthy();
    });
  });

  it("renders no eye for a provider that reports no profiles", () => {
    mocks.configured = [
      { providerId: "kilocode", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { kilocode: kilocodeReady() };
    renderPopover();

    expect(screen.getByText("Kilo Code")).toBeTruthy();
    expect(
      screen.queryByTestId("rate-limit-profile-status-bar-eye"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /status bar$/ })).toBeNull();
  });

  it("scrolls the card a strip segment deep-linked to into view and consumes the request", () => {
    configureTwoAccountProviders();
    const scrollIntoView = vi.fn();
    // jsdom has no `scrollIntoView`; install one for this case and put the
    // prototype back exactly as it was (absent), since the next case is
    // about that absence.
    const descriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });
    try {
      useRateLimitPopoverStore.getState().requestRevealProfile({
        providerId: "codex",
        profileId: "work-profile",
      });
      renderPopover();

      // The reveal selected the provider's tab, so the detail pane is what
      // rendered - and only the one card scrolled.
      expect(
        screen
          .getByRole("tab", { name: "Codex" })
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(useRateLimitPopoverStore.getState().revealProfile).toBeNull();
    } finally {
      if (descriptor === undefined) {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      } else {
        Object.defineProperty(Element.prototype, "scrollIntoView", descriptor);
      }
    }
  });

  function configureAliasedCodex(): void {
    const withoutIdentity = (
      profile: ProviderProfile,
      aliases: readonly string[],
    ): ProviderProfile => ({
      ...profile,
      identity: null,
      aliases: [...aliases],
    });
    const codexProfiles = [
      withoutIdentity(
        providerProfile({
          profileId: "ambient",
          kind: "ambient",
          label: "Default Codex",
          tier: "Terminal",
          usageUpdatedAt: NOW - 10_000,
        }),
        [],
      ),
      withoutIdentity(
        providerProfile({
          profileId: "work-profile",
          kind: "managed",
          label: "Work",
          tier: "Pro 5x",
          usageUpdatedAt: NOW - 10_000,
        }),
        ["alias-work"],
      ),
    ];
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: codexProfiles,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };
  }

  it("scrolls the canonical card when the deep link names an alias of that account", () => {
    configureAliasedCodex();
    const scrolled: Element[] = [];
    const scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this);
    });
    const descriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });
    try {
      useRateLimitPopoverStore.getState().requestRevealProfile({
        providerId: "codex",
        profileId: "alias-work",
      });
      renderPopover();

      expect(scrolled).toEqual([
        screen.getByTestId("rate-limit-profile-card-codex-work-profile"),
      ]);
      expect(useRateLimitPopoverStore.getState().revealProfile).toBeNull();
    } finally {
      if (descriptor === undefined) {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      } else {
        Object.defineProperty(Element.prototype, "scrollIntoView", descriptor);
      }
    }
  });

  it("scrolls neither card when the deep link is one row's id and another's alias", () => {
    const withoutIdentity = (
      profileId: string,
      label: string,
      aliases: readonly string[],
    ): ProviderProfile => ({
      ...providerProfile({
        profileId,
        kind: "managed",
        label,
        tier: null,
        usageUpdatedAt: NOW - 10_000,
      }),
      identity: null,
      aliases: [...aliases],
    });
    const first = withoutIdentity("pin-x", "First", []);
    const second = withoutIdentity("second-row", "Second", ["pin-x"]);
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [first, second],
      },
    ];
    mocks.results = {
      [resultKey("codex", "pin-x")]: readyResult(codexReady()),
      [resultKey("codex", "second-row")]: readyResult(codexReady()),
    };
    const scrolled: Element[] = [];
    const scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this);
    });
    const descriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });
    try {
      useRateLimitPopoverStore.getState().requestRevealProfile({
        providerId: "codex",
        profileId: "pin-x",
      });
      renderPopover();

      expect(
        screen.getByTestId("rate-limit-profile-card-codex-pin-x"),
      ).toBeDefined();
      expect(
        screen.getByTestId("rate-limit-profile-card-codex-second-row"),
      ).toBeDefined();
      expect(scrolled).toEqual([]);
      expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
        providerId: "codex",
        profileId: "pin-x",
      });
    } finally {
      if (descriptor === undefined) {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      } else {
        Object.defineProperty(Element.prototype, "scrollIntoView", descriptor);
      }
    }
  });

  it("still consumes a deep-link request where scrollIntoView does not exist", () => {
    configureTwoAccountProviders();
    // The suite setup stubs `scrollIntoView`; take it away for this case so
    // the effect meets the method's real absence, and put it back after.
    const descriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    try {
      expect(
        Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView"),
      ).toBeUndefined();
      useRateLimitPopoverStore.getState().requestRevealProfile({
        providerId: "codex",
        profileId: "work-profile",
      });

      expect(() => renderPopover()).not.toThrow();

      expect(useRateLimitPopoverStore.getState().revealProfile).toBeNull();
    } finally {
      if (descriptor !== undefined) {
        Object.defineProperty(Element.prototype, "scrollIntoView", descriptor);
      }
    }
  });

  it("renders the profile-card layout when a provider has only one profile", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
    ];
    mocks.results = {
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };
    renderPopover();

    expect(screen.getByText("Codex")).toBeTruthy();
    expect(screen.getByText("Current session")).toBeTruthy();
    expect(screen.getByText("Work")).toBeTruthy();
    expect(screen.getByText("Pro 5x")).toBeTruthy();
    expect(screen.getByText("Pro 5x").getAttribute("data-wrap")).toBe("");
    const profileSwitch = screen.getByRole("switch", {
      name: "Allow agents to use Work",
    });
    expect(profileSwitch.dataset.state).toBe("checked");
  });

  it("wraps a long profile label and its plan on the profile card", () => {
    const longLabel =
      "work-profile-name-that-is-long-enough-to-wrap-without-truncation";
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: longLabel,
            tier: "Professional plan 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
    ];
    mocks.results = {
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };

    renderPopover();

    const label = screen.getByText(longLabel);
    expect(label.textContent).toBe(longLabel);
    expect(classTokens(label)).toContain("whitespace-normal");
    expect(classTokens(label)).toContain("wrap-anywhere");
    expect(classTokens(label)).not.toContain("truncate");
    expect(label.closest(".truncate")).toBeNull();
    const plan = screen.getByText("Professional plan 5x");
    expect(plan.getAttribute("data-wrap")).toBe("");
    // A fixed height on a wrapping badge clips its second line.
    expect(classTokens(plan)).toContain("h-auto");
    expect(classTokens(plan)).not.toContain("h-5");
  });

  it("keeps an unauthenticated ambient row with cached lastGood data visible without a refresh action", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [unauthenticatedAmbientProfile()],
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];
    mocks.results = {
      codex: degradedRetainedResult(codexReady(), "usage_fetch_failed"),
    };

    renderPopover();

    expect(screen.getByText("Terminal")).toBeTruthy();
    expect(screen.getByText("4% used")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText("No logged-in profiles")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Refresh all providers" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.queryByRole("button", { name: "Refresh Codex" })).toBeNull();
    expect(mocks.fetchProviderRateLimits).not.toHaveBeenCalled();
  });

  it("keeps an eligible no-profile ambient reading and refresh on Overview and detail", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [],
        localSignIn: { needsSignIn: false },
        fetchEligibility: { ambient: true, managedProfiles: true },
      },
    ];
    mocks.results = { codex: readyResult(codexReady()) };

    renderPopover();

    expect(screen.getByText("4% used")).toBeTruthy();
    expect(mocks.rateLimitQueries).toContainEqual({
      providerId: "codex",
      profileId: null,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledWith(
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: null,
      },
      { force: true },
    );

    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByText("4% used")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh Codex" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh Codex" }));
    expect(mocks.fetchProviderRateLimits).toHaveBeenLastCalledWith(
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: null,
      },
      { force: true },
    );
  });

  it("offers local sign-in without mounting an ambient usage reader when signed out and uncovered", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        authStatus: "unauthenticated",
        profiles: [],
        localSignIn: { needsSignIn: true },
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    renderPopover();

    expect(screen.getByText("Not signed in on this computer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByText("4% used")).toBeNull();
    expect(mocks.rateLimitQueries).toEqual([]);
    expect(mocks.fetchProviderRateLimits).not.toHaveBeenCalled();
  });

  it("keeps the ambient row passive while making the authenticated managed row refreshable", () => {
    const ambient = unauthenticatedAmbientProfile();
    const managed: ProviderProfile = {
      ...ambient,
      profileId: "work-profile",
      kind: "managed",
      label: "Work",
      auth: {
        status: "authenticated",
        badgeText: null,
        label: null,
        detail: null,
      },
      identity: {
        email: "work@example.com",
        tier: "Pro 5x",
        accountUuid: "work-profile-uuid",
      },
      usageUpdatedAt: NOW - 1_000,
    };
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [ambient, managed],
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];
    mocks.results = {
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };

    renderPopover();

    expect(screen.getByText("Terminal")).toBeTruthy();
    expect(screen.getByText("Work")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Refresh all providers" }),
    ).toBeTruthy();
    expect(mocks.fetchProviderRateLimits).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByRole("button", { name: "Refresh Codex" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh Codex" }));
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledWith(
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: "work-profile",
      },
      { force: true },
    );
  });

  it("dates a profile card by the list, which one refetch moves after a provider Refresh's reads settle", async () => {
    const profiles = ["work-profile", "home-profile"].map((profileId) =>
      providerProfile({
        profileId,
        kind: "managed",
        label: profileId,
        tier: "Pro",
        usageUpdatedAt: NOW - 4 * 60_000,
      }),
    );
    const configure = (usageUpdatedAt: number): void => {
      mocks.configured = [
        {
          providerId: "codex",
          lane: "ephemeralProcess",
          profiles: profiles.map((profile) => ({ ...profile, usageUpdatedAt })),
          fetchEligibility: { ambient: false, managedProfiles: true },
        },
      ];
    };
    configure(NOW - 4 * 60_000);
    mocks.results = Object.fromEntries(
      profiles.map((profile) => [
        resultKey("codex", profile.profileId),
        readyResult(codexReady()),
      ]),
    );
    // The host's list answers with the capture time of the reading the click
    // just took.
    mocks.refetchProvidersListAfterRefresh.mockImplementation(
      async (_scope, reads) => {
        await Promise.all(reads);
        configure(Date.now());
      },
    );

    const { rerenderPopover } = renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    const card = (): HTMLElement =>
      screen.getByTestId("rate-limit-profile-card-codex-work-profile");
    expect(within(card()).getByText("4m ago")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Refresh Codex" }));

    expect(mocks.refetchProvidersListAfterRefresh).toHaveBeenCalledTimes(1);
    expect(mocks.refetchProvidersListAfterRefresh).toHaveBeenCalledWith(
      fetchScope,
      [expect.any(Promise), expect.any(Promise)],
    );
    await mocks.refetchProvidersListAfterRefresh.mock.results[0]?.value;
    rerenderPopover();
    expect(within(card()).getByText("Just now")).toBeTruthy();
  });

  it("keeps a profile card's older Updated time when an automatic read is answered from the host's gauge", () => {
    const managed = providerProfile({
      profileId: "work-profile",
      kind: "managed",
      label: "Work",
      tier: "Pro",
      usageUpdatedAt: NOW - 4 * 60_000,
    });
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [managed],
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];
    const cached = readyResult(codexReady());
    const withLastGoodAt = (lastGoodAt: number): QueryResult => ({
      ...cached,
      data:
        cached.data === undefined ? undefined : { ...cached.data, lastGoodAt },
    });
    mocks.results = {
      [resultKey("codex", "work-profile")]: withLastGoodAt(NOW - 4 * 60_000),
    };

    const { rerenderPopover } = renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    const card = (): HTMLElement =>
      screen.getByTestId("rate-limit-profile-card-codex-work-profile");
    expect(within(card()).getByText("4m ago")).toBeTruthy();

    // A `force: false` read the host answered from its gauge: this renderer
    // stamps its receipt time on the reading, the gauge is still 4 minutes old.
    mocks.results = {
      [resultKey("codex", "work-profile")]: withLastGoodAt(Date.now()),
    };
    rerenderPopover();

    expect(within(card()).getByText("4m ago")).toBeTruthy();
    expect(mocks.refetchProvidersListAfterRefresh).not.toHaveBeenCalled();
  });

  it("keeps a disabled profile's cached usage visible and exposes only direct maintenance refresh", () => {
    const disabledProfile: ProviderProfile = {
      ...providerProfile({
        profileId: "work-profile",
        kind: "managed",
        label: "Work",
        tier: "Pro 5x",
        usageUpdatedAt: NOW - 10_000,
      }),
      enabled: false,
    };
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [disabledProfile],
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];
    const usageQuery = degradedRetainedResult(
      codexReady(),
      "usage_fetch_failed",
    );
    mocks.results = {
      [resultKey("codex", "work-profile")]: usageQuery,
    };

    renderPopover();

    expect(screen.getByText("Work")).toBeTruthy();
    expect(screen.getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("4% used")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Refresh Work status and usage limits",
      }),
    );
    expect(mocks.refreshProfileStatus).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: "work-profile",
    });
    expect(mocks.fetchProviderRateLimits).not.toHaveBeenCalled();
    expect(usageQuery.refetch).not.toHaveBeenCalled();
  });

  it("does not present a disabled authenticated profile as signed out when usage has not been checked", () => {
    const disabledProfile: ProviderProfile = {
      ...providerProfile({
        profileId: "work-profile",
        kind: "managed",
        label: "Work",
        tier: "Pro 5x",
        usageUpdatedAt: null,
      }),
      enabled: false,
    };
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [disabledProfile],
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];

    renderPopover();

    expect(screen.getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("not checked")).toBeTruthy();
    expect(
      screen.getByText("Refresh to check usage without enabling this profile."),
    ).toBeTruthy();
    expect(screen.queryByText("signed out")).toBeNull();
    expect(
      screen.queryByText("Signed out — sign in to refresh usage."),
    ).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Refresh Work status and usage limits",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Allow agents to use Work" }).dataset
        .state,
    ).toBe("unchecked");
    expect(mocks.fetchProviderRateLimits).not.toHaveBeenCalled();
  });

  it("shows a signed-out message and label for an unauthenticated ambient profile with no cached usage at all", () => {
    // Distinct from "keeps an unauthenticated ambient row with cached
    // lastGood data visible" above: here there is no `mocks.results` entry
    // whatsoever for the ambient key, so `query.data` is `undefined` rather
    // than a retained `lastGood` reading.
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [unauthenticatedAmbientProfile()],
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];

    renderPopover();

    expect(screen.getByText("Terminal")).toBeTruthy();
    expect(screen.getByText("signed out")).toBeTruthy();
    expect(
      screen.getByText("Signed out — sign in to refresh usage."),
    ).toBeTruthy();
    expect(mocks.fetchProviderRateLimits).not.toHaveBeenCalled();
  });

  it("shows Refreshing for one profile row whose OWN query is fetching, without affecting a sibling profile's row", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "ambient",
            kind: "ambient",
            label: "Terminal",
            tier: "Pro",
            usageUpdatedAt: NOW - 10_000,
          }),
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      [resultKey("codex", "work-profile")]: {
        ...readyResult(codexReady()),
        isFetching: true,
      },
    };

    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));

    expect(screen.getByText("Refreshing")).toBeTruthy();
    // Only one "Refreshing" - the ambient row's own query is idle, so it
    // still shows its ordinary relative-time copy, not a borrowed one.
    // `RateLimitProviderProfileRow` renders that copy through
    // `ProfileUsageUpdatedLabel`, which - unlike the single-provider header's
    // `UsageLimitUpdatedLabel` - has no "Updated " prefix; at 10s old it
    // buckets to "Just now" (`formatRelativeTimestamp`).
    expect(screen.getAllByText("Refreshing")).toHaveLength(1);
    expect(screen.getByText("Just now")).toBeTruthy();
  });

  it("skips open-time refresh only for a row whose summary is fresh AND cached; a stale-summary cached row still fetches", () => {
    // The mount hook (`useRefreshProviderRateLimitsOnMount`) now skips ONLY
    // when the host-persisted summary (`usageUpdatedAt`) is fresh AND a
    // detailed value is cached - see its own suite's skip matrix. The ambient
    // row here has both, so it stays passive on open; the work-profile row's
    // summary is past the freshness window despite carrying a cached value,
    // so opening the popover still fetches it.
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "ambient",
            kind: "ambient",
            label: "Terminal",
            tier: "Pro",
            usageUpdatedAt: NOW - 1_000,
          }),
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - PROVIDER_RATE_LIMITS_STALE_TIME_MS - 1_000,
          }),
        ],
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };

    renderPopover();

    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledTimes(1);
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledWith(
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: "work-profile",
      },
      { force: false },
    );
  });

  it("draws a divider only between consecutive condensed blocks (no header row)", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": readyResult(claudeReady()),
    };
    renderPopover();
    // The "All providers" header (and its divider) is gone; only the
    // between-block dividers remain: 2 providers -> 1 divider. PopoverContent
    // portals to body.
    expect(document.querySelectorAll('[class*="bg-border/70"]').length).toBe(1);
  });

  it("wraps an ambient (profile-less) provider's block in the same card codex/claude profiles use, in both tabs", () => {
    // Design-language fix: grok/openrouter/kilocode render via the
    // profile-less block, which used to float flat while codex/claude's
    // per-profile rows sat in a `rounded-lg border ... bg-background/40 p-2`
    // card. The ambient block now reuses that exact card container so every
    // provider's usage sits inside a card - in Overview and the detail tab.
    mocks.configured = [
      { providerId: "grok", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      grok: readyResult({
        provider: "grok",
        available: true,
        subscriptionTier: "SuperGrok",
        periodType: "USAGE_PERIOD_TYPE_WEEKLY",
        periodStart: NOW,
        periodEnd: NOW + 7 * 24 * 60 * 60 * 1000,
        period: {
          usedPercent: 12,
          resetsAt: NOW + 7 * 24 * 60 * 60 * 1000,
          durationMinutes: 10_080,
        },
        monthlyLimit: null,
        onDemandCap: null,
        onDemandUsed: null,
        prepaidBalance: 25,
      }),
    };
    renderPopover();
    // Overview: the block's own name+body sits inside the shared card.
    const overviewCard = screen
      .getByText("Grok")
      .closest('[class*="bg-background/40"]');
    expect(overviewCard).toBeTruthy();
    expect(overviewCard?.className).toContain("rounded-lg");
    expect(overviewCard?.className).toContain("border-border/60");
    // Detail tab: same card container.
    fireEvent.click(screen.getByRole("tab", { name: "Grok" }));
    const detailCard = screen
      .getByText("Grok")
      .closest('[class*="bg-background/40"]');
    expect(detailCard).toBeTruthy();
    expect(detailCard?.className).toContain("rounded-lg");
    expect(detailCard?.className).toContain("border-border/60");
  });

  it("switches to a single provider detail (with plan label) on tab click", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    renderPopover();
    // Overview is condensed, so the plan label isn't shown there...
    expect(screen.queryByText("Pro 5x")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByText("Codex")).toBeTruthy();
    // ...but the single-provider detail tab surfaces it.
    expect(screen.getByText("Pro 5x")).toBeTruthy();
  });

  it("reopens on the last selected provider tab", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    const first = renderPopover();
    expect(screen.queryByText("Pro 5x")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByText("Pro 5x")).toBeTruthy();

    first.unmount();
    renderPopover();
    expect(
      screen.getByRole("tab", { name: "Codex" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByText("Pro 5x")).toBeTruthy();
  });

  it("falls back to Overview when the remembered provider is not available", () => {
    useRateLimitPopoverStore.setState({ activeTab: "claude-code" });
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };

    renderPopover();

    expect(
      screen
        .getByRole("tab", { name: "Overview" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen.getByRole("tab", { name: "Codex" }).getAttribute("aria-selected"),
    ).toBe("false");
    expect(screen.queryByText("Pro 5x")).toBeNull();
  });

  it("shows a relative countdown for a short window and an absolute date for a weekly one", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult({
        provider: "codex",
        available: true,
        planType: "pro_5x",
        limitId: null,
        limitName: null,
        primary: {
          usedPercent: 4,
          resetsAt: NOW + 60 * 60 * 1000,
          durationMinutes: 300,
        },
        secondary: {
          usedPercent: 40,
          resetsAt: NOW + 3 * 24 * 60 * 60 * 1000,
          durationMinutes: 10080,
        },
        extraWindows: [],
        credits: null,
        individualLimit: null,
        resetCredits: null,
        rateLimitReachedType: null,
      }),
    };
    renderPopover();
    // 5h primary -> relative countdown; weekly secondary -> absolute
    // full calendar date/time. Both split the same way as the Settings card.
    expect(screen.getByText(/^Resets in /)).toBeTruthy();
    expect(
      screen.getByText(
        `Resets ${formatSettingsDate(NOW + 3 * 24 * 60 * 60 * 1000, true)}`,
      ),
    ).toBeTruthy();
  });

  it("omits reset text when a provider reports an implausible reset timestamp", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult({
        provider: "codex",
        available: true,
        planType: "pro_5x",
        limitId: null,
        limitName: null,
        primary: {
          usedPercent: 4,
          resetsAt: NOW + 2 * 365 * 24 * 60 * 60 * 1000,
          durationMinutes: 300,
        },
        secondary: null,
        extraWindows: [],
        credits: null,
        individualLimit: null,
        resetCredits: null,
        rateLimitReachedType: null,
      }),
    };
    renderPopover();

    expect(screen.getByText("4% used")).toBeTruthy();
    expect(screen.queryByText(/^Resets/)).toBeNull();
  });
});

function coldResult(): QueryResult {
  return {
    data: undefined,
    isPending: true,
    isFetching: true,
    isError: false,
    dataUpdatedAt: 0,
    refetch: vi.fn(() => Promise.resolve({})),
  };
}

describe("<RateLimitPopover /> Overview progressive reveal", () => {
  function popoverElement() {
    return (
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <Popover open>
            <PopoverTrigger>trigger</PopoverTrigger>
            <RateLimitPopover
              side="bottom"
              align="end"
              onClose={onClose}
              profileSelection={mocks.profileSelection}
              scope={SINGLE_HOST_SCOPE}
              hasExplicitPick={false}
            />
          </Popover>
        </TooltipProvider>
      </QueryClientProvider>
    );
  }

  it("shows a pending provider in the rail even before it can fetch usage", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: undefined,
        fetchEligibility: { ambient: false, managedProfiles: false },
      },
    ];
    const codex: ProviderCliState = {
      ...traycerProviderFixture(true),
      providerId: "codex",
    };
    mocks.providersList = {
      data: { providers: [{ ...codex, availabilityPending: true }] },
    };
    const { rerenderPopover } = renderPopover();
    const tab = screen.getByRole("tab", { name: "Codex", busy: true });
    expect(tab.querySelector(".tabular-nums")).not.toBeNull();
    fireEvent.click(tab);
    mocks.providersList = { data: { providers: [codex] } };
    rerenderPopover();
    expect(
      screen.getByRole("tab", { name: "Codex", busy: false, selected: true }),
    ).toBeTruthy();
  });

  it("shows all reporting inventory rows while usage is not yet reported", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = { codex: coldResult(), "claude-code": coldResult() };
    renderPopover();

    expect(screen.getByText("Codex")).toBeTruthy();
    expect(screen.getByText("Claude Code")).toBeTruthy();
    for (const providerName of ["Codex", "Claude Code"]) {
      expect(
        screen.getByText(providerName).closest('[class*="gap-4"]')?.className,
      ).not.toContain("hidden");
    }
  });

  it("reveals an uncached signed-out provider with its signed-out message instead of leaving Overview loading forever", async () => {
    // A signed-out, never-cached provider now renders `SignedOutRateLimitMessage`
    // rather than the cold-state skeleton (production: `signedOutWithoutUsage`
    // short-circuits before `RateLimitProviderBody`) - the point either way is
    // that Overview reveals it instead of leaving it stuck behind the combined
    // "Fetching usage limits" loader forever.
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: undefined,
        authStatus: "unauthenticated",
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];
    mocks.results = {
      codex: {
        data: undefined,
        isPending: true,
        isFetching: false,
        isError: false,
        dataUpdatedAt: 0,
        refetch: vi.fn(() => Promise.resolve({})),
      },
    };

    renderPopover();

    await waitFor(() => {
      expect(screen.queryByText("Fetching usage limits")).toBeNull();
    });
    expect(
      screen.getByText("Codex").closest('[class*="gap-4"]')?.className,
    ).not.toContain("hidden");
    expect(
      screen.getByText("Signed out — sign in to refresh usage."),
    ).toBeTruthy();
    expect(screen.queryByTestId("rate-limit-detail-skeleton")).toBeNull();
  });

  it("keeps a cold sibling visible when another provider reports usage", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = { codex: coldResult(), "claude-code": coldResult() };
    const { rerender } = renderPopover();

    // Codex resolves first; Claude Code is still in flight.
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": coldResult(),
    };
    rerender(popoverElement());

    expect(
      screen.getByRole("tab", { name: "Codex", busy: false }),
    ).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: "Claude Code", busy: true }),
    ).toBeTruthy();
    // The combined loader is gone now that one provider has data...
    expect(screen.queryByText("Fetching usage limits")).toBeNull();
    // ...Codex's own section is visible...
    expect(
      screen.getByText("Codex").closest('[class*="gap-4"]')?.className,
    ).not.toContain("hidden");
    expect(screen.getByText("Current session")).toBeTruthy();
    expect(screen.getByText("4% used")).toBeTruthy();
    // Claude Code's still-cold section remains in the popover inventory.
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(
      screen.getByText("Claude Code").closest('[class*="gap-4"]')?.className,
    ).not.toContain("hidden");

    // Claude Code resolves next - both sections are now visible.
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": readyResult(claudeReady()),
    };
    rerender(popoverElement());
    expect(screen.queryByRole("tab", { busy: true })).toBeNull();
    expect(
      screen.getByText("Claude Code").closest('[class*="gap-4"]')?.className,
    ).not.toContain("hidden");
  });
});

describe("<RateLimitPopover /> per-provider states", () => {
  it("keeps every reporting account visible for an unmapped provider without requesting usage", () => {
    const profiles = [
      providerProfile({
        profileId: "qwen-account-one",
        kind: "managed",
        label: "Qwen One",
        tier: null,
        usageUpdatedAt: null,
      }),
      providerProfile({
        profileId: "qwen-account-two",
        kind: "managed",
        label: "Qwen Two",
        tier: null,
        usageUpdatedAt: null,
      }),
    ];
    const provider: VisibleRateLimitProvider = {
      providerId: "qwen",
      lane: null,
      usageReportingConfirmed: true,
      profiles,
      fetchEligibility: { ambient: false, managedProfiles: false },
      authStatus: "authenticated",
    };
    mocks.configured = [provider];
    mocks.fetchProviderRateLimits.mockClear();
    mocks.lastUseHostQueriesProviderIds = null;

    renderPopover();

    expect(screen.getByText("Qwen One")).toBeTruthy();
    expect(screen.getByText("Qwen Two")).toBeTruthy();
    expect(screen.getAllByText("Not reporting usage yet.")).toHaveLength(2);
    expect(mocks.fetchProviderRateLimits).not.toHaveBeenCalled();
    expect(mocks.activeProviderUsageRequestIds).not.toContain("qwen");
  });

  it("closes before opening Model Providers for an OpenCode permission failure", () => {
    const events: string[] = [];
    onClose = vi.fn(() => {
      events.push("close");
    });
    mocks.openSettings = vi.fn(() => {
      events.push("settings");
    });
    mocks.configured = [
      { providerId: "opencode", lane: "httpFetch", profiles: undefined },
    ];
    mocks.results = {
      opencode: readyResult({
        provider: "opencode",
        available: false,
        reason: "insufficient_permissions",
        credentialGeneration: "gen-1",
      }),
    };
    useRateLimitPopoverStore.setState({ activeTab: "opencode" });

    renderPopover();
    fireEvent.click(
      screen.getByRole("button", { name: "Open model providers" }),
    );

    expect(events).toEqual(["close", "settings"]);
    expect(mocks.openSettings).toHaveBeenCalledWith({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "opencode",
      focusTab: "modelProviders",
    });
  });

  it("offers a confirmed Codex reset on the detail panel but keeps Overview read-only", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult({
        ...codexReady(),
        resetCredits: {
          availableCount: 2,
          credits: [
            {
              id: "credit-later",
              resetType: "codexRateLimits",
              status: "available",
              grantedAt: NOW,
              expiresAt: NOW + 3 * 60 * 60 * 1000,
              title: "Later reset",
              description: null,
            },
            {
              id: "credit-soon",
              resetType: "codexRateLimits",
              status: "available",
              grantedAt: NOW,
              expiresAt: NOW + 60 * 60 * 1000,
              title: "Soon reset",
              description: null,
            },
          ],
        },
      }),
    };

    renderPopover();
    expect(screen.queryByRole("button", { name: "Use reset" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    fireEvent.click(screen.getByRole("button", { name: "Use reset" }));
    expect(screen.getByText("Use a Codex manual reset?")).toBeTruthy();

    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(mocks.consumeReset).toHaveBeenCalledOnce();
    const request = mocks.consumeReset.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      providerId: "codex",
      profileId: null,
      creditId: "credit-soon",
    });
    expect(typeof request.idempotencyKey).toBe("string");
  });

  it("shows skeleton bars (not a spinner) on cold load", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: {
        data: undefined,
        isPending: true,
        isFetching: true,
        isError: false,
        dataUpdatedAt: 0,
        refetch: vi.fn(() => Promise.resolve({})),
      },
    };
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    const skeleton = screen.getByTestId("rate-limit-detail-skeleton");
    expect(skeleton).toBeTruthy();
    // Regression: every dark theme preset sets `--muted` equal to
    // `--popover`, so a plain `bg-muted` skeleton block is the same color as
    // the popover background and reads as an empty section, not a loading
    // one. This popover used to carry its own `bg-foreground/15` override;
    // the fill now comes from the `Skeleton` primitive itself, so what has
    // to hold here is that no block falls back to a muted-valued fill.
    const blocks = skeleton.querySelectorAll('[data-slot="skeleton"]');
    expect(blocks.length).toBeGreaterThan(0);
    blocks.forEach((block) => {
      expect(block.className).toContain("bg-foreground/");
      expect(block.className).not.toContain("bg-muted");
    });
  });

  it("dims stale content and notes a failed refresh when degraded", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: {
        ...readyResult(codexReady()),
        isError: true,
      },
    };
    renderPopover();
    expect(screen.getByText(/· refresh failed/)).toBeTruthy();
    // PopoverContent portals to document.body, outside the render container.
    expect(document.querySelectorAll(".opacity-60").length).toBeGreaterThan(0);
  });

  it("dims the last good reading and shows the specific transient message when the envelope retains it across a usage_fetch_failed poll", () => {
    // Distinct from the test above: this is NOT a thrown query exception
    // (`isError`) - it's a successful RPC whose payload itself says
    // `usage_fetch_failed`, with a `lastGood` retained from an earlier poll.
    // The dimmed treatment is the same, but the trailing note names the
    // specific transient reason instead of the generic "refresh failed".
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: degradedRetainedResult(codexReady(), "usage_fetch_failed"),
    };
    renderPopover();
    expect(screen.getByText(/· failed to fetch usage/)).toBeTruthy();
    expect(screen.getByText(/^Updated \d+m ago ·/)).toBeTruthy();
    expect(screen.queryByText(/^Updated Just now ·/)).toBeNull();
    expect(screen.queryByText(/· refresh failed/)).toBeNull();
    // The retained reading itself is still rendered (dimmed), not replaced by
    // an error message.
    expect(screen.getByText("4% used")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalled();
    expect(document.querySelectorAll(".opacity-60").length).toBeGreaterThan(0);
  });

  it.each(["codex", "kilocode"] as const)(
    "retries the displayed folded local %s reading once, on its own key",
    async (providerId) => {
      const snapshot: AvailableProviderRateLimits =
        providerId === "codex"
          ? codexReady()
          : {
              provider: "kilocode",
              available: true,
              creditBalance: 9,
              passState: null,
            };
      const managed = providerProfile({
        profileId: "work",
        kind: "managed",
        label: "Work",
        tier: null,
        usageUpdatedAt: NOW - 100_000,
      });
      mocks.configured = [
        {
          providerId,
          lane: providerId === "codex" ? "ephemeralProcess" : "httpFetch",
          profiles: [{ ...managed, terminalOnThisComputer: true }],
          fetchEligibility: { ambient: true, managedProfiles: true },
        },
      ];
      const managedQuery = readyResult(snapshot);
      const localQuery = degradedRetainedResult(snapshot, "timeout");
      if (localQuery.data === undefined || managedQuery.data === undefined)
        throw new Error("Missing usage");
      managedQuery.data = { ...managedQuery.data, lastGoodAt: NOW - 200_000 };
      localQuery.data = { ...localQuery.data, lastGoodAt: NOW - 10_000 };
      let settle: (() => void) | undefined;
      const pending = new Promise<void>((resolve) => {
        settle = resolve;
      });
      localQuery.refetch = vi.fn(() => pending);
      mocks.fetchProviderRateLimits = vi.fn(() => pending);
      mocks.refetchProvidersListAfterRefresh = vi.fn(async (_scope, reads) => {
        await Promise.allSettled(reads);
      });
      mocks.results = {
        [resultKey(providerId, "work")]: managedQuery,
        [resultKey(providerId, null)]: localQuery,
      };
      renderPopover();
      mocks.fetchProviderRateLimits.mockClear();
      const retry = screen.getByRole("button", { name: "Retry" });
      fireEvent.click(retry);
      fireEvent.click(retry);
      if (providerId === "codex") {
        expect(mocks.fetchProviderRateLimits).toHaveBeenCalledOnce();
        expect(mocks.fetchProviderRateLimits).toHaveBeenCalledWith(
          fetchScope,
          {
            providerId,
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            profileId: null,
          },
          { force: true },
        );
      } else {
        expect(localQuery.refetch).toHaveBeenCalledOnce();
        expect(managedQuery.refetch).not.toHaveBeenCalled();
      }
      expect(mocks.refetchProvidersListAfterRefresh).toHaveBeenCalledOnce();
      settle?.();
      await waitFor(() =>
        expect(mocks.refetchProvidersListAfterRefresh).toHaveBeenCalledOnce(),
      );
    },
  );

  it.each(["codex", "kilocode"] as const)(
    "coalesces a profile-less %s Retry until its read settles",
    (providerId) => {
      const snapshot: AvailableProviderRateLimits =
        providerId === "codex"
          ? codexReady()
          : {
              provider: "kilocode",
              available: true,
              creditBalance: 9,
              passState: null,
            };
      let settle: (() => void) | undefined;
      const pending = new Promise<void>((resolve) => {
        settle = resolve;
      });
      const result = degradedRetainedResult(snapshot, "timeout");
      const refetch = vi.fn(() => pending);
      result.refetch = refetch;
      mocks.configured = [
        {
          providerId,
          lane: providerId === "codex" ? "ephemeralProcess" : "httpFetch",
          profiles: undefined,
        },
      ];
      mocks.results = { [providerId]: result };
      mocks.fetchProviderRateLimits = vi.fn(() => pending);
      mocks.refetchProvidersListAfterRefresh = vi.fn(async (_scope, reads) => {
        await Promise.allSettled(reads);
      });
      renderPopover();
      mocks.fetchProviderRateLimits.mockClear();
      refetch.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      if (providerId === "codex")
        expect(mocks.fetchProviderRateLimits).toHaveBeenCalledOnce();
      else expect(refetch).toHaveBeenCalledOnce();
      expect(mocks.refetchProvidersListAfterRefresh).toHaveBeenCalledOnce();
      settle?.();
    },
  );

  it("replaces the picture entirely (no dimmed data) for an authoritative unavailable reason, even with a lastGood on hand", () => {
    // `rate_limits_not_available` (and friends) are account-capability
    // reasons, not transient - they must never be shown alongside a stale
    // reading the way a transient failure is. The sibling keeps its own
    // usage row while this account reports that limits are unavailable.
    const unavailableProfile = providerProfile({
      profileId: "unavailable-account",
      kind: "managed",
      label: "Unavailable account",
      tier: null,
      usageUpdatedAt: null,
    });
    const siblingProfile = providerProfile({
      profileId: "sibling-account",
      kind: "managed",
      label: "Sibling account",
      tier: null,
      usageUpdatedAt: null,
    });
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [unavailableProfile, siblingProfile],
      },
    ];
    mocks.results = {
      "codex:unavailable-account": {
        data: {
          latest: {
            provider: "codex",
            available: false,
            reason: "rate_limits_not_available",
          },
          lastGood: codexReady(),
          lastGoodAt: NOW - 90_000,
          lastFailureAt: NOW - 1_000,
          credentialGeneration: null,
          episode: NO_EPISODE,
        },
        isPending: false,
        isFetching: false,
        isError: false,
        dataUpdatedAt: NOW - 90_000,
        refetch: vi.fn(() => Promise.resolve({})),
      },
      "codex:sibling-account": readyResult(codexReady()),
    };
    renderPopover();
    const unavailableCard = screen.getByTestId(
      "rate-limit-profile-card-codex-unavailable-account",
    );
    const siblingCard = screen.getByTestId(
      "rate-limit-profile-card-codex-sibling-account",
    );
    expect(
      within(unavailableCard).getByText(
        "Usage limits unavailable - not available for this account",
      ),
    ).toBeTruthy();
    expect(within(unavailableCard).queryByText("4% used")).toBeNull();
    expect(within(siblingCard).getByText("4% used")).toBeTruthy();
    expect(document.querySelectorAll(".opacity-60").length).toBe(0);
  });

  it.each(CHAT_CREDENTIAL_COPY)(
    "says %s, not 'Usage limits unavailable', when the host names the chat credential",
    (_name, credential, text, codeText) => {
      mocks.configured = [
        {
          providerId: "claude-code",
          lane: "ephemeralProcess",
          profiles: undefined,
        },
      ];
      mocks.results = {
        "claude-code": {
          data: chatCredentialEnvelope("claude-code", credential),
          isPending: false,
          isFetching: false,
          isError: false,
          dataUpdatedAt: NOW - 90_000,
          refetch: vi.fn(() => Promise.resolve({})),
        },
      };
      renderPopover();
      const notice = screen.getByText(
        (_content, element) =>
          element?.tagName === "P" && element.textContent === text,
      );
      expect(
        Array.from(notice.querySelectorAll("code")).map(
          (node) => node.textContent,
        ),
      ).toEqual(codeText === null ? [] : [codeText]);
      expect(screen.queryByText(/Usage limits unavailable/)).toBeNull();
    },
  );

  it("names the Antigravity plan when an Antigravity account's chats use GEMINI_API_KEY", () => {
    mocks.configured = [
      {
        providerId: "antigravity",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      antigravity: {
        data: chatCredentialEnvelope("antigravity", {
          kind: "api-key",
          source: "GEMINI_API_KEY",
        }),
        isPending: false,
        isFetching: false,
        isError: false,
        dataUpdatedAt: NOW - 90_000,
        refetch: vi.fn(() => Promise.resolve({})),
      },
    };
    renderPopover();
    const notice = screen.getByText(
      (_content, element) =>
        element?.tagName === "P" &&
        element.textContent ===
          "Agents here are billed to GEMINI_API_KEY, not your Antigravity plan, so there are no plan limits to show.",
    );
    expect(notice.querySelector("code")?.textContent).toBe("GEMINI_API_KEY");
  });

  it("shows Refreshing instead of an updated timestamp while this target is fetching", () => {
    // The label's `refreshing` state is this exact target's own
    // `query.isFetching` - the same TanStack query key `fetchProviderRateLimits`
    // writes to - not a separate registry.
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: { ...readyResult(codexReady()), isFetching: true },
    };
    renderPopover();

    const label = screen.getByText("Refreshing");
    expect(label).toBeTruthy();
    expect(label.className).toContain("working-text-shimmer");
    expect(screen.getByTestId("usage-limit-refreshing-dots")).toBeTruthy();
    expect(screen.queryByText(/^Updated /)).toBeNull();
  });

  it("does not show Refreshing from a DIFFERENT provider's own isFetching - only this target's own query key drives it", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      // Codex's own target is untracked (idle); claude-code's is fetching.
      codex: readyResult(codexReady()),
      "claude-code": { ...readyResult(claudeReady()), isFetching: true },
    };
    renderPopover();

    // Overview stacks every configured provider's card at once, so
    // claude-code's own fetching state is already on screen here, on ITS OWN
    // card - exactly one "Refreshing", coexisting with codex's ordinary
    // "Updated ..." copy on its sibling card. What this test guards against
    // is that state bleeding onto codex's card, not its mere presence before
    // claude-code's tab is clicked.
    expect(screen.getAllByText("Refreshing")).toHaveLength(1);
    expect(screen.getByText(/^Updated /)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Claude Code" }));
    expect(screen.getByText("Refreshing")).toBeTruthy();
  });

  it("shows a signed-out message instead of the usage body for an ambient provider that is signed out with no cached usage", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: undefined,
        authStatus: "unauthenticated",
        fetchEligibility: { ambient: false, managedProfiles: true },
      },
    ];
    // No `mocks.results` entry at all - `query.data` resolves `undefined`,
    // the "never even a cached reading" case distinct from the retained
    // `lastGood` case covered by the rail's own suite above.
    renderPopover();

    expect(
      screen.getByText("Signed out — sign in to refresh usage."),
    ).toBeTruthy();
    expect(screen.queryByText("4% used")).toBeNull();
  });

  it("shows a plain error message with no inline retry control when a fetch never succeeded", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: {
        data: undefined,
        isPending: false,
        isFetching: false,
        isError: true,
        dataUpdatedAt: 0,
        refetch: vi.fn(() => Promise.resolve({})),
      },
    };
    renderPopover();
    expect(
      screen.getByText("Couldn't load usage limits right now."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    // The inline retry uses this provider's forced fetch.
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledWith(
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: null,
      },
      { force: true },
    );
  });

  it("maps an available:false reason to a plain-language message", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult({
        provider: "codex",
        available: false,
        reason: "cli_not_found",
      }),
    };
    renderPopover();
    expect(
      screen.getByText("Usage limits unavailable - the CLI isn't installed"),
    ).toBeTruthy();
  });

  it("gates the hard-failure report action on capability and reports only fixed generic context", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: {
        data: undefined,
        isPending: false,
        isFetching: false,
        isError: true,
        dataUpdatedAt: 0,
        refetch: vi.fn(() => Promise.resolve({})),
      },
    };
    renderPopover();

    // Capability-gated off by default.
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Couldn't load usage limits",
        message: null,
        code: null,
        source: "Usage limits",
      },
    });
  });

  it("gates the unavailable-reason report action on capability without leaking the reason into the report context beyond its fixed label", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult({
        provider: "codex",
        available: false,
        reason: "cli_not_found",
      }),
    };
    renderPopover();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Usage limits unavailable",
        message: null,
        code: null,
        source: "Usage limits",
      },
    });
  });
});

describe("<RateLimitPopover /> Refresh all", () => {
  it("is disabled while one of its OWN ephemeral targets is fetching", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: { ...readyResult(codexReady()), isFetching: true },
    };
    renderPopover();
    const refreshAll = screen.getByRole("button", {
      name: "Refresh all providers",
    });
    expect((refreshAll as HTMLButtonElement).disabled).toBe(true);
  });

  it("is disabled while an httpFetch provider is fetching, even though no ephemeralProcess target is", () => {
    // Regression: "Refresh all" used to read only the ephemeralProcess lane's
    // shared draining flag, so an all-httpFetch popover (or one
    // mid-invalidation on just its httpFetch providers) never visibly spun
    // despite actively refreshing.
    mocks.configured = [
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
    ];
    mocks.results = {
      kilocode: {
        ...readyResult({
          provider: "kilocode",
          available: true,
          creditBalance: 9,
          passState: null,
        }),
        isFetching: true,
      },
    };
    renderPopover();
    expect(
      screen.getByRole("tab", { name: "Kilo Code", busy: true }),
    ).toBeTruthy();
    const refreshAll = screen.getByRole("button", {
      name: "Refresh all providers",
    });
    expect((refreshAll as HTMLButtonElement).disabled).toBe(true);
  });

  it("passes the httpFetch lane's real query options (e.g. retry: false) to useHostQueries for every configured httpFetch provider", () => {
    // Regression 1: an earlier version passed `options: null`, so this batch
    // of queries silently inherited the global QueryClient's default retry
    // policy for the exact same query key `RateLimitProviderBlock`'s own
    // `useHostProviderRateLimitsQuery` deliberately sets `retry: false` for.
    // Regression 2: both httpFetch providers are configured
    // here - not just one - because production derives the shared options from
    // `httpFetchProviders[0]` (safe today: `providerRateLimitQueryOptions`
    // branches on lane, never provider id, so all httpFetch options are
    // identical) and must still subscribe to EVERY provider's query state.
    // Passed in non-canonical order to exercise the sort in front of `[0]`.
    mocks.configured = [
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
      { providerId: "openrouter", lane: "httpFetch", profiles: undefined },
    ];
    mocks.results = {
      kilocode: readyResult({
        provider: "kilocode",
        available: true,
        creditBalance: 9,
        passState: null,
      }),
      openrouter: readyResult({
        provider: "openrouter",
        available: true,
        limit: 100,
        limitRemaining: 40,
        dailySpend: 5,
        weeklySpend: 12,
        monthlySpend: 30,
        totalCredits: 100,
        totalUsage: 60,
        balance: 40,
      }),
    };
    renderPopover();
    expect(mocks.lastUseHostQueriesOptions?.retry).toBe(false);
    expect([...(mocks.lastUseHostQueriesProviderIds ?? [])].sort()).toEqual([
      "kilocode",
      "openrouter",
    ]);
  });

  it("keeps a single ephemeralProcess provider's own refresh button disabled while its own query is fetching", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: { ...readyResult(codexReady()), isFetching: true },
    };
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    const refreshCodex = screen.getByRole("button", { name: "Refresh Codex" });
    expect((refreshCodex as HTMLButtonElement).disabled).toBe(true);
  });

  it("leaves a provider's own refresh button live while a DIFFERENT provider's own target is fetching", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": { ...readyResult(claudeReady()), isFetching: true },
    };
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    const refreshCodex = screen.getByRole("button", { name: "Refresh Codex" });
    expect((refreshCodex as HTMLButtonElement).disabled).toBe(false);
  });

  it("fires one independent fetchProviderRateLimits call per ephemeralProcess profile, all at once - not a serialized batch", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "ambient",
            kind: "ambient",
            label: "Terminal",
            tier: "Pro",
            usageUpdatedAt: NOW - 10_000,
          }),
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": readyResult(claudeReady()),
    };
    renderPopover();
    mocks.fetchProviderRateLimits.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );
    // Three targets, three INDEPENDENT calls - no batch array, no shared
    // promise chain between them.
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledTimes(3);
    expect(mocks.fetchProviderRateLimits).toHaveBeenNthCalledWith(
      1,
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: null,
      },
      { force: true },
    );
    expect(mocks.fetchProviderRateLimits).toHaveBeenNthCalledWith(
      2,
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: "work-profile",
      },
      { force: true },
    );
    expect(mocks.fetchProviderRateLimits).toHaveBeenNthCalledWith(
      3,
      fetchScope,
      {
        providerId: "claude-code",
        accountContext: { type: "PERSONAL" },
        profileId: null,
      },
      { force: true },
    );
  });

  it("targets the managed profile id, not null, when refreshing a provider with exactly one managed profile", () => {
    // Regression: refreshTargetsForProvider used to short-circuit to [null]
    // whenever profiles.length <= 1, so a lone managed profile's card
    // (keyed by work-profile) never received the Refresh-all invalidation.
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
    ];
    mocks.results = {
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };
    renderPopover();
    mocks.fetchProviderRateLimits.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledTimes(1);
    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledWith(
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: "work-profile",
      },
      { force: true },
    );
  });

  // This popover IS reachable on the phone - `MobileAppHeader` renders
  // `RateLimitIconButton` - and the tier chip is the one thing on the account
  // card that names something for sale. App Store review guideline 3.1.1 says
  // the installed app may not present a subscription it cannot sell, so the
  // chip goes and the usage stays.
  it("names the Traycer plan tier on desktop and drops the chip in the installed mobile app", () => {
    mocks.configured = [];
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: false }),
    );
    renderPopover();

    expect(screen.getByText("Pro")).not.toBeNull();
    // The card itself is still there, named and selectable.
    expect(
      screen.getByRole("button", { name: "Use Personal account" }),
    ).not.toBeNull();

    cleanup();
    setMobileApp(true);
    renderPopover();

    expect(screen.queryByText("Pro")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Use Personal account" }),
    ).not.toBeNull();
    // The usage body survives, denominated in credits rather than dollars.
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it("refetches Traycer when the synthetic Traycer entry is eligible", () => {
    mocks.configured = [];
    const authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: false }),
    );
    mocks.authUser = authUser;
    const { client } = renderPopover();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );

    expect(authUser.refetch).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("invalidates the unscoped Traycer usage query for rate-limit-based Traycer plans", () => {
    mocks.configured = [];
    const authUser = readyAuthUser(
      authUserFixture({ status: "PRO", withTeam: false }),
    );
    mocks.authUser = authUser;
    const { client } = renderPopover();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );

    expect(authUser.refetch).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: traycerUsageQueryKey(DEFAULT_ACCOUNT_CONTEXT),
      exact: true,
    });
  });

  it("refreshes every rendered rate-limit-based Traycer account", () => {
    mocks.configured = [];
    const fixture = authUserFixture({ status: "PRO", withTeam: true });
    const team = fixture.teamSubscriptions[0];
    mocks.authUser = readyAuthUser({
      ...fixture,
      teamSubscriptions: [
        { ...team, subscriptionStatus: "PRO", totalPlanCredits: 0 },
      ],
    });
    const { client } = renderPopover();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: traycerUsageQueryKey(DEFAULT_ACCOUNT_CONTEXT),
      exact: true,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: traycerUsageQueryKey({ type: "TEAM", teamId: "team-1" }),
      exact: true,
    });
  });

  it("shows Refreshing and disables Refresh all while Traycer is fetching", () => {
    mocks.configured = [];
    mocks.authUser = {
      ...readyAuthUser(authUserFixture({ status: "PRO_V3", withTeam: false })),
      isFetching: true,
    };
    renderPopover();

    const label = screen.getByText("Refreshing");
    expect(label).toBeTruthy();
    expect(label.className).toContain("working-text-shimmer");
    expect(screen.getByTestId("usage-limit-refreshing-dots")).toBeTruthy();
    const refreshAll = screen.getByRole("button", {
      name: "Refresh all providers",
    });
    expect(refreshAll.getAttribute("disabled")).not.toBeNull();
    expect(refreshAll.querySelector(".lucide-loader-circle")).not.toBeNull();
  });

  it("keeps the Traycer card refreshing while account usage refetches", () => {
    mocks.configured = [];
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO", withTeam: false }),
    );
    mocks.traycerUsageFetching = true;

    renderPopover();

    expect(
      screen.getByRole("tab", { name: "Traycer Inference", busy: true }),
    ).toBeTruthy();
    expect(screen.getByText("Refreshing")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Refresh all providers" })
        .getAttribute("disabled"),
    ).not.toBeNull();
  });

  it("keeps rate-limit usage freshness scoped to its Traycer account", () => {
    mocks.configured = [];
    const fixture = authUserFixture({ status: "PRO", withTeam: true });
    const team = fixture.teamSubscriptions[0];
    mocks.authUser = readyAuthUser({
      ...fixture,
      teamSubscriptions: [
        { ...team, subscriptionStatus: "PRO", totalPlanCredits: 0 },
      ],
    });
    mocks.traycerUsageUpdatedAt = {
      [accountContextValue(DEFAULT_ACCOUNT_CONTEXT)]: NOW - 1_000,
      [accountContextValue({ type: "TEAM", teamId: "team-1" })]: 0,
    };

    renderPopover();

    expect(
      screen.getByRole("button", { name: "Use Personal account" }).textContent,
    ).toContain("Just now");
    expect(
      screen.getByRole("button", { name: "Use acme account" }).textContent,
    ).toContain("stale");
  });
});

describe("<RateLimitPopover /> rail settings", () => {
  it("opens Layout on the status-bar group and closes the popover from the rail gear", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    renderPopover();

    fireEvent.click(
      screen.getByRole("button", { name: "Status bar settings" }),
    );

    expect(mocks.openSettings).toHaveBeenCalledWith({
      section: "layout",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
    // The anchor cannot ride on `openSettings`, which carries a section and
    // nothing finer - it travels in the reveal store the Layout panel's
    // watcher polls, exactly as a settings search result's does.
    expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
      section: "layout",
      anchor: "layout-surface-status-bar",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves the Providers deep-link intent untouched from the rail gear", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    renderPopover();

    fireEvent.click(
      screen.getByRole("button", { name: "Status bar settings" }),
    );

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: null,
      focusTab: null,
    });
  });
});

describe("<RateLimitPopover /> manage provider links", () => {
  it("deep-links a profile-bearing provider to Providers with the viewed host", () => {
    const events: string[] = [];
    onClose = vi.fn(() => {
      events.push("close");
    });
    mocks.openSettings = vi.fn(() => {
      events.push("settings");
    });
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
    ];
    mocks.results = {
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };
    renderPopover();

    fireEvent.click(
      screen.getByRole("button", { name: "Manage provider: Codex" }),
    );

    // Closing first matters for the same reason it does for the OpenCode
    // link: the popover must be gone before Settings takes the surface.
    expect(events).toEqual(["close", "settings"]);
    expect(mocks.openSettings).toHaveBeenCalledWith({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "codex",
      // No tab named: Providers resolves this provider's own first tab.
      focusTab: null,
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("host-a");
  });

  it("deep-links an ambient provider from its own header", () => {
    mocks.configured = [
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
    ];
    mocks.results = { kilocode: kilocodeReady() };
    renderPopover();

    fireEvent.click(
      screen.getByRole("button", { name: "Manage provider: Kilo Code" }),
    );

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "kilocode",
      focusTab: null,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("clears a previous deep link's tab so the provider opens on its own first tab", () => {
    useProvidersFocusStore.getState().setFocusTab("modelProviders");
    mocks.configured = [
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
    ];
    mocks.results = { kilocode: kilocodeReady() };
    renderPopover();

    fireEvent.click(
      screen.getByRole("button", { name: "Manage provider: Kilo Code" }),
    );

    expect(useProvidersFocusStore.getState().focusTab).toBeNull();
  });

  it("names one link per provider in Overview and orders it after the title", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      kilocode: kilocodeReady(),
    };
    renderPopover();

    // The visible words repeat per block; the accessible name is what tells
    // the two apart, which is the whole reason it is the provider's.
    expect(screen.getAllByText("Manage provider").length).toBe(2);
    const manageCodex = screen.getByRole("button", {
      name: "Manage provider: Codex",
    });
    expect(
      manageCodex.compareDocumentPosition(screen.getByText("Codex")) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
  });

  it("keeps the detail tab's refresh button after the manage link", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    useRateLimitPopoverStore.setState({ activeTab: "codex" });
    renderPopover();

    const manage = screen.getByRole("button", {
      name: "Manage provider: Codex",
    });
    const refresh = screen.getByRole("button", { name: "Refresh Codex" });
    expect(
      manage.compareDocumentPosition(refresh) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("<RateLimitPopover /> per-provider refresh", () => {
  it("routes an httpFetch provider's refresh through refetch, not fetchProviderRateLimits", () => {
    const refetch = vi.fn(() => Promise.resolve({}));
    mocks.configured = [
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
    ];
    mocks.results = {
      kilocode: {
        ...readyResult({
          provider: "kilocode",
          available: true,
          creditBalance: 9,
          passState: null,
        }),
        refetch,
      },
    };
    renderPopover();
    // The per-provider refresh only lives in the single-provider detail tab now
    // (item 2 feedback: Overview keeps only the rail's "Refresh all").
    fireEvent.click(screen.getByRole("tab", { name: "Kilo Code" }));
    // The mount-refresh hook's own cold-start reads (Overview's block plus the
    // now-mounted detail tab's own instance) already exercise `refetch` before
    // the click - see its own suite's skip matrix. Isolate the CLICK's effect
    // by diffing from here, rather than asserting a brittle absolute count.
    const callsBeforeClick = refetch.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh Kilo Code" }));
    expect(refetch.mock.calls.length).toBe(callsBeforeClick + 1);
    expect(mocks.fetchProviderRateLimits).not.toHaveBeenCalled();
  });

  it("refreshes every profile in parallel from one provider-heading control", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "ambient",
            kind: "ambient",
            label: "Terminal",
            tier: "Pro",
            usageUpdatedAt: NOW - 10_000,
          }),
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));

    const refreshProvider = screen.getByRole("button", {
      name: "Refresh Codex",
    });
    expect(screen.queryByRole("button", { name: "Refresh Work" })).toBeNull();
    fireEvent.click(refreshProvider);

    expect(mocks.fetchProviderRateLimits).toHaveBeenCalledTimes(2);
    expect(mocks.fetchProviderRateLimits).toHaveBeenNthCalledWith(
      1,
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: null,
      },
      { force: true },
    );
    expect(mocks.fetchProviderRateLimits).toHaveBeenNthCalledWith(
      2,
      fetchScope,
      {
        providerId: "codex",
        accountContext: { type: "PERSONAL" },
        profileId: "work-profile",
      },
      { force: true },
    );
  });

  it("keeps profile cards out of a shared loading state - each reflects only its own query's isFetching", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "ambient",
            kind: "ambient",
            label: "Terminal",
            tier: "Pro",
            usageUpdatedAt: NOW - 10_000,
          }),
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
    ];
    mocks.results = {
      codex: { ...readyResult(codexReady()), isFetching: true },
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
    };
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));

    expect(
      screen
        .getByRole("button", { name: "Refresh Codex" })
        .getAttribute("disabled"),
    ).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Codex", busy: true })).toBeTruthy();
    // Exactly one card reports Refreshing - the ambient one, whose own query
    // is fetching. The idle managed sibling must not borrow that state.
    expect(screen.getAllByText("Refreshing")).toHaveLength(1);
  });

  // Pinned direction: a control reflects ONLY its own targets' own
  // `query.isFetching`, never a shared or lane-wide flag. There is no longer
  // any shared state a control even COULD read instead - `fetchProviderRateLimits`
  // dispatches one independent request per target with no serialization, so a
  // background sweep of one provider cannot hold a DIFFERENT provider's
  // control dead for its response budget the way the old shared queue could.
  it("leaves each ephemeralProcess provider's control live while only a DIFFERENT provider's targets are fetching", () => {
    mocks.configured = [
      {
        providerId: "codex",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "ambient",
            kind: "ambient",
            label: "Terminal",
            tier: "Pro",
            usageUpdatedAt: NOW - 10_000,
          }),
          providerProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            tier: "Pro 5x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: [
          providerProfile({
            profileId: "ambient",
            kind: "ambient",
            label: "Personal",
            tier: "Max",
            usageUpdatedAt: NOW - 10_000,
          }),
          providerProfile({
            profileId: "team-profile",
            kind: "managed",
            label: "Team",
            tier: "Max 20x",
            usageUpdatedAt: NOW - 10_000,
          }),
        ],
      },
    ];
    // Both of claude-code's targets are fetching; codex's are not.
    mocks.results = {
      codex: readyResult(codexReady()),
      [resultKey("codex", "work-profile")]: readyResult(codexReady()),
      "claude-code": { ...readyResult(claudeReady()), isFetching: true },
      [resultKey("claude-code", "team-profile")]: {
        ...readyResult(claudeReady()),
        isFetching: true,
      },
    };
    renderPopover();

    // Codex has nothing of its own fetching: its control stays live, and no
    // card of its borrows the other provider's loading state.
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    const refreshCodex = screen.getByRole("button", { name: "Refresh Codex" });
    expect((refreshCodex as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("Refreshing")).toBeNull();

    // Claude Code owns the fetching targets, so its own control is the one
    // gated - and its two fetching rows are where "Refreshing" appears.
    fireEvent.click(screen.getByRole("tab", { name: "Claude Code" }));
    const refreshClaude = screen.getByRole("button", {
      name: "Refresh Claude Code",
    });
    expect((refreshClaude as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText("Refreshing").length).toBeGreaterThan(0);
  });
});

// Guards that a stacked Overview keeps each provider's block scoped, and that
// it has no per-provider refresh controls (item 2 feedback: only the rail's
// "Refresh all" - the single-provider detail tab keeps its own).
describe("<RateLimitPopover /> Overview block scoping", () => {
  it("shows no per-provider refresh controls on Overview, only Refresh all", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": readyResult(claudeReady()),
    };
    renderPopover();
    expect(screen.queryByRole("button", { name: "Refresh Codex" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Refresh Claude Code" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Refresh all providers" }),
    ).toBeTruthy();
    // Rail buttons are icon-only, so each provider name appears exactly once -
    // in its own block header, confirming the blocks are stacked (not merged).
    expect(screen.getAllByText("Codex").length).toBe(1);
  });

  it("keeps the per-provider refresh control in the single-provider detail tab", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByRole("button", { name: "Refresh Codex" })).toBeTruthy();
  });
});

describe("<RateLimitPopover /> Traycer tab", () => {
  it("adds a Traycer tab for a paid account, even with no host-RPC providers", () => {
    mocks.configured = [];
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: false }),
    );
    renderPopover();
    // Eligible Traycer alone keeps the rail (not the zero-provider CTA).
    expect(
      screen.queryByText("Connect a supported provider to see usage here."),
    ).toBeNull();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Overview",
      "Traycer Inference",
    ]);
  });

  it("omits the Traycer tab for a free, unbundled account", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "FREE", withTeam: false }),
    );
    renderPopover();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Overview",
      "Codex",
    ]);
  });

  it("keeps paid team accounts selectable when Personal is ineligible", () => {
    mocks.configured = [];
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "FREE", withTeam: true }),
    );

    renderPopover();

    expect(screen.getByRole("tab", { name: "Traycer Inference" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use acme account" }));
    expect(useAccountContextStore.getState().accountContext).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });
  });

  it("orders the Traycer tab per PROVIDER_ID_ORDER (after Codex, before Kilo Code)", () => {
    mocks.configured = [
      { providerId: "kilocode", lane: "httpFetch", profiles: undefined },
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      kilocode: readyResult({
        provider: "kilocode",
        available: true,
        creditBalance: 5,
        passState: null,
      }),
    };
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: false }),
    );
    renderPopover();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Overview",
      "Codex",
      "Traycer Inference",
      "Kilo Code",
    ]);
  });

  it("shows one subscription card per Traycer account and marks the active one", () => {
    mocks.configured = [];
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: true }),
    );
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Traycer Inference" }));
    // Shared subscription view: personal plan credit breakdown (30 of 100).
    expect(screen.getByText("$30.00 / $100.00")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Use Personal account" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Use acme account" }),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Account" })).toBeNull();
    const activeCards = document.querySelectorAll('[aria-current="true"]');
    expect(activeCards).toHaveLength(1);
    expect(activeCards[0].textContent).toContain("Personal");
    expect(screen.getByText("Active")).toBeTruthy();
    // Plan chips live on their matching cards. The trailing "_V3"
    // pricing-generation tag remains hidden.
    expect(screen.getByText("Pro")).toBeTruthy();
    expect(screen.getByText("Pro").getAttribute("data-wrap")).toBe("");
    expect(screen.getByText("Ultra")).toBeTruthy();
    expect(screen.getByText("Ultra").getAttribute("data-wrap")).toBe("");
  });

  it("renders Traycer account cards with active state on Overview", () => {
    mocks.configured = [];
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: true }),
    );
    renderPopover();
    // Overview now uses the same account-card structure as the Traycer detail tab.
    expect(screen.getByText("$30.00 / $100.00")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Account" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Use Personal account" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Use acme account" }),
    ).toBeTruthy();
    expect(screen.getByText("Pro")).toBeTruthy();
    expect(screen.getByText("Ultra")).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    const activeCards = document.querySelectorAll('[aria-current="true"]');
    expect(activeCards).toHaveLength(1);
    expect(activeCards[0].textContent).toContain("Personal");
  });

  it("wraps the full long Traycer account label on its real account card", () => {
    mocks.configured = [];
    const longLabel =
      "a-team-account-name-that-is-long-enough-to-wrap-without-truncation";
    const authUser = authUserFixture({ status: "PRO_V3", withTeam: true });
    mocks.authUser = readyAuthUser({
      ...authUser,
      teamSubscriptions: authUser.teamSubscriptions.map((subscription) => ({
        ...subscription,
        team: { ...subscription.team, slug: longLabel },
      })),
    });

    renderPopover();

    const card = screen.getByRole("button", {
      name: `Use ${longLabel} account`,
    });
    const label = within(card).getByText(longLabel);
    expect(label.textContent).toBe(longLabel);
    expect(classTokens(label)).toContain("whitespace-normal");
    expect(classTokens(label)).toContain("wrap-anywhere");
    expect(classTokens(label)).not.toContain("truncate");
    expect(label.closest(".truncate")).toBeNull();
    expect(card.getAttribute("aria-label")).toBe(`Use ${longLabel} account`);
  });

  it("marks the selected team card active while retaining every account's plan", () => {
    mocks.configured = [];
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: true }),
    );
    // The fixture's team subscription is on "ULTRA_1X_V3" - selecting the
    // team account should show that plan in the chip, not the personal one.
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Traycer Inference" }));
    const activeCards = document.querySelectorAll('[aria-current="true"]');
    expect(activeCards).toHaveLength(1);
    expect(activeCards[0].textContent).toContain("acme");
    expect(screen.getByText("Ultra")).toBeTruthy();
    expect(screen.getByText("Pro")).toBeTruthy();
  });

  it("switches the active Traycer account from its profile card", () => {
    mocks.configured = [];
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: true }),
    );
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Traycer Inference" }));

    fireEvent.click(screen.getByRole("button", { name: "Use acme account" }));

    expect(useAccountContextStore.getState().accountContext).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });
    const activeCards = document.querySelectorAll('[aria-current="true"]');
    expect(activeCards).toHaveLength(1);
    expect(activeCards[0].textContent).toContain("acme");
  });

  it("refetches the subscription from the Traycer tab's refresh button", () => {
    mocks.configured = [];
    const authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: false }),
    );
    mocks.authUser = authUser;
    renderPopover();
    fireEvent.click(screen.getByRole("tab", { name: "Traycer Inference" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh Traycer Inference" }),
    );
    expect(authUser.refetch).toHaveBeenCalled();
  });
});

describe("<RateLimitPopover /> host picker", () => {
  it("keeps listed hosts available and retries a partially failed directory", () => {
    const retryLists = vi.fn();
    renderPopoverWithScope(
      twoHostScope({ listsFailed: true, retryLists }),
      false,
    );

    fireEvent.click(screen.getByTestId("settings-host-switcher"));

    expect(
      screen.getByTestId("settings-host-switcher-option-host-b"),
    ).not.toBeNull();
    expect(
      screen.getByTestId("settings-host-switcher-partial-failure").textContent,
    ).toContain("Some hosts may be missing");
    fireEvent.click(screen.getByTestId("settings-host-switcher-retry-lists"));
    expect(retryLists).toHaveBeenCalledOnce();
  });

  it("shows one host as an identity line, not a picker", () => {
    const host = hostScopeOptionFixture({
      hostId: "host-a",
      name: "tgill-popos",
      kind: "personal",
    });
    renderPopoverWithScope(hostScopeFixture({ host, hosts: [host] }), false);
    expect(screen.queryByTestId("rate-limit-host-picker-row")).toBeNull();
    expect(screen.queryByTestId("settings-host-switcher")).toBeNull();
    const identity = screen.getByTestId("rate-limit-host-identity");
    expect(identity.tagName).not.toBe("BUTTON");
    expect(identity.querySelector("button")).toBeNull();
    expect(identity.querySelector("svg")).toBeNull();
    expect(identity.textContent).toBe("tgill-popos · Computer");
    expect(classTokens(identity)).toContain("break-words");
    expect(identity.textContent).not.toContain("Online");
    expect(identity.textContent).not.toContain("Out of credits");
    expect(screen.queryByTestId("settings-host-switcher-manage")).toBeNull();
  });

  it("names a host with no kind and no separator", () => {
    const host = hostScopeOptionFixture({
      hostId: "host-a",
      name: "Alpha",
      kind: null,
    });
    renderPopoverWithScope(hostScopeFixture({ host, hosts: [host] }), false);

    const identity = screen.getByTestId("rate-limit-host-identity");
    expect(identity.textContent).toBe("Alpha");
    expect(identity.textContent).not.toContain("·");
  });

  it("names an empty host scope without inventing a kind", () => {
    renderPopoverWithScope(hostScopeFixture({ host: null, hosts: [] }), false);

    const identity = screen.getByTestId("rate-limit-host-identity");
    expect(identity.textContent).toBe("No host");
    expect(identity.textContent).not.toContain("Computer");
    expect(identity.textContent).not.toContain("Sandbox");
    expect(identity.textContent).not.toContain("Team machine");
  });

  it("shows the watched sandbox's name and kind in the picker when there is more than one host", () => {
    const sandbox = hostScopeOptionFixture({
      hostId: "host-sandbox",
      name: "quiet-harbor",
      kind: "sandbox",
    });
    renderPopoverWithScope(
      twoHostScope({
        host: sandbox,
        hosts: [sandbox, hostScopeOptionFixture({ hostId: "host-a" })],
      }),
      false,
    );
    expect(screen.getByTestId("rate-limit-host-picker-row")).toBeTruthy();
    expect(screen.queryByTestId("rate-limit-host-identity")).toBeNull();
    expect(screen.getByTestId("settings-host-switcher").textContent).toBe(
      "quiet-harbor Sandbox",
    );
  });

  // The `vanished` exception: a pick that no longer resolves is not a choice,
  // it's the way OUT, so the row must stay reachable even though the account
  // is back down to one host.
  it("keeps the host picker row reachable when the pick vanished, even with only one host left", () => {
    const remaining = hostScopeOptionFixture({
      hostId: "host-a",
      name: "Alpha",
    });
    const scope = hostScopeFixture({
      host: null,
      hosts: [remaining],
      vanishedHostId: "host-gone",
      hostLabel: "host-gone",
      status: "vanished",
      isViewingActive: false,
    });
    renderPopoverWithScope(scope, true);
    expect(screen.getByTestId("rate-limit-host-picker-row")).toBeTruthy();
  });

  it("names a stale pin, shows the serving computer's usage and forgets the saved name", () => {
    const active = hostScopeOptionFixture({ hostId: "host-a", name: "Alpha" });
    const forget = vi.fn();
    const activeProfile = providerProfile({
      profileId: "active-profile",
      kind: "managed",
      label: "Active profile",
      tier: "Max",
      usageUpdatedAt: NOW - 10_000,
    });
    mocks.configured = [
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: [activeProfile],
      },
    ];
    mocks.results = {
      "claude-code": readyResult(claudeReady()),
      [resultKey("claude-code", "active-profile")]: readyResult(claudeReady()),
    };
    const scope = hostScopeFixture({
      host: null,
      hosts: [active],
      activeHostId: active.hostId,
      activeHost: active,
      vanishedHostId: "host-gone",
      hostLabel: "host-gone",
      vanishedSelection: { name: "Bright Meadow", forget },
      status: "vanished",
      isViewingActive: false,
    });
    renderPopoverWithScope(scope, true);

    expect(screen.getByTestId("settings-host-switcher").textContent).toBe(
      "Alpha Computer",
    );
    expect(
      screen.getByTestId("rate-limit-host-stale-pin").textContent,
    ).toContain("Bright Meadow is no longer here. You're seeing Alpha.");
    expect(screen.getByText("Current session")).toBeTruthy();
    const profileEye = screen.getByRole("button", {
      name: "Show Active profile in status bar",
    });
    expect(profileEye.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(profileEye);
    expect(useLayoutStore.getState().arrangement.shownProfiles).toEqual({
      "host-a": { "claude-code": ["active-profile"] },
    });
    expect(profileEye.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(
      screen.getByRole("button", { name: "Forget Bright Meadow" }),
    );
    expect(forget).toHaveBeenCalledTimes(1);

    cleanup();
    renderPopoverWithScope(
      hostScopeFixture({
        host: null,
        hosts: [],
        activeHost: null,
        activeHostId: null,
        vanishedHostId: "host-gone",
        vanishedSelection: { name: "Bright Meadow", forget },
        status: "vanished",
        isViewingActive: false,
      }),
      true,
    );
    expect(screen.getByTestId("rate-limit-host-picker-row")).toBeTruthy();
    expect(
      screen.getByTestId("settings-host-switcher-empty").textContent,
    ).toContain("No hosts yet");
    expect(screen.getByTestId("rate-limit-host-stale-pin").textContent).toBe(
      "Bright Meadow is no longer here.Forget Bright Meadow",
    );
    expect(screen.queryByTestId("rate-limit-popover-panes")).toBeNull();
  });

  it("shows Settings mismatch only while Settings is visible and changes usage scope alone", () => {
    const settingsHost = hostScopeOptionFixture({
      hostId: "host-b",
      name: "Bravo",
    });
    const setUsageHost = vi.fn();
    mocks.settingsHost = settingsHost;
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: settingsHost.hostId,
      name: settingsHost.name,
    });
    const settingsSelectionBefore =
      useSettingsHostScopeStore.getState().hostByEnvironment;
    const usageScope = twoHostScope({ setHostId: setUsageHost });

    const closed = renderPopoverWithScope(usageScope, false);
    expect(screen.queryByTestId("rate-limit-host-mismatch")).toBeNull();
    closed.unmount();

    mocks.settingsOverlayActive = true;
    renderPopoverWithScope(usageScope, false);
    const mismatch = screen.getByTestId("rate-limit-host-mismatch");
    expectMismatchSentence(mismatch, "Alpha", "Bravo");
    expect(within(mismatch).getAllByRole("button")).toHaveLength(1);
    const button = within(mismatch).getByRole("button", {
      name: "Show usage for Bravo",
    });
    expect(button.textContent).toBe("Show usage for Bravo");
    expectUsageMismatchWrap(button);

    fireEvent.click(button);

    expect(setUsageHost).toHaveBeenCalledWith("host-b");
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
      settingsSelectionBefore,
    );
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useTabsStore.getState().activeItemId).toBeNull();
  });

  it("treats a Settings surface in the active split as visible", () => {
    const settingsHost = hostScopeOptionFixture({
      hostId: "host-b",
      name: "Bravo",
    });
    const setUsageHost = vi.fn();
    mocks.settingsHost = settingsHost;
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: settingsHost.hostId,
      name: settingsHost.name,
    });
    const settingsSelectionBefore =
      useSettingsHostScopeStore.getState().hostByEnvironment;
    useTabsStore.setState({
      items: [
        {
          kind: "split",
          id: "split-settings",
          left: { kind: "tab", ref: { kind: "settings", id: "settings" } },
          right: { kind: "tab", ref: { kind: "history", id: "history" } },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      activeItemId: "split-settings",
      systemTabs: {
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: null,
        },
        history: {
          id: "history",
          kind: "history",
          name: "History",
          lastPath: null,
        },
      },
    });

    renderPopoverWithScope(twoHostScope({ setHostId: setUsageHost }), false);

    const mismatch = screen.getByTestId("rate-limit-host-mismatch");
    expectMismatchSentence(mismatch, "Alpha", "Bravo");
    expect(within(mismatch).getAllByRole("button")).toHaveLength(1);
    const button = within(mismatch).getByRole("button", {
      name: "Show usage for Bravo",
    });
    expect(button.textContent).toBe("Show usage for Bravo");
    expectUsageMismatchWrap(button);

    fireEvent.click(button);
    expect(setUsageHost).toHaveBeenCalledWith("host-b");
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
      settingsSelectionBefore,
    );
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });

  it("wraps a long host name on the mismatch button", () => {
    const longName =
      "Windows sandbox — autonomous acceptance and integration workload";
    const usageHost = hostScopeOptionFixture({
      hostId: "host-long",
      name: longName,
      kind: "sandbox",
    });
    const settingsHost = hostScopeOptionFixture({
      hostId: "host-settings-long",
      name: longName,
      kind: "sandbox",
    });
    mocks.settingsHost = settingsHost;
    mocks.settingsOverlayActive = true;
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: settingsHost.hostId,
      name: settingsHost.name,
    });
    renderPopoverWithScope(
      twoHostScope({
        host: usageHost,
        hosts: [
          usageHost,
          hostScopeOptionFixture({ hostId: "host-a", name: "Alpha" }),
        ],
        activeHostId: usageHost.hostId,
        activeHost: usageHost,
      }),
      false,
    );

    expectMismatchSentence(
      screen.getByTestId("rate-limit-host-mismatch"),
      longName,
      longName,
    );

    const button = screen.getByRole("button", {
      name: `Show usage for ${longName}`,
    });
    expect(button.textContent).toBe(`Show usage for ${longName}`);
    expectUsageMismatchWrap(button);
  });

  it("scopes the view when another host is picked", () => {
    const setHostId = vi.fn();
    renderPopoverWithScope(twoHostScope({ setHostId }), false);

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByTestId("settings-host-switcher-option-host-b"));

    expect(setHostId).toHaveBeenCalledWith("host-b");
  });

  it("'Manage hosts…' opens the Overview on Updates, not the retired Status tab", () => {
    renderPopoverWithScope(twoHostScope({}), false);

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByTestId("settings-host-switcher-manage"));

    expect(mocks.openSettings).toHaveBeenCalledWith({
      section: "host",
      resetToGeneral: false,
      tab: "updates",
      draft: null,
      hostId: null,
    });
  });

  it("keeps Manage hosts on the empty picker row when the pin vanished", () => {
    renderPopoverWithScope(
      hostScopeFixture({
        host: null,
        hosts: [],
        vanishedHostId: "host-gone",
        status: "vanished",
        isViewingActive: false,
      }),
      true,
    );

    expect(screen.getByTestId("rate-limit-host-picker-row")).toBeTruthy();
    expect(screen.queryByTestId("settings-host-switcher-manage")).toBeNull();
    fireEvent.click(screen.getByTestId("settings-host-switcher-empty-manage"));

    expect(mocks.openSettings).toHaveBeenCalledWith({
      section: "host",
      resetToGeneral: false,
      tab: "updates",
      draft: null,
      hostId: null,
    });
  });

  it("does not dismiss when a pointer lands in the host switcher list", () => {
    renderPopoverWithScope(
      hostScopeFixture({
        host: null,
        hosts: [],
        vanishedHostId: "host-gone",
        status: "vanished",
        isViewingActive: false,
      }),
      true,
    );
    const list = document.createElement("div");
    list.setAttribute("data-host-switcher-list", "true");
    const inner = document.createElement("button");
    inner.type = "button";
    inner.textContent = "Alpha";
    list.append(inner);
    document.body.append(list);

    fireEvent.pointerDown(inner);

    expect(screen.getByRole("dialog", { name: "Usage limits" })).toBeTruthy();
    expect(screen.getByTestId("rate-limit-host-picker-row")).toBeTruthy();
    list.remove();
  });
});

describe("<RateLimitPopover /> unusable explicit host pick", () => {
  it("returns to the connected computer from the vanished host notice", () => {
    const returnToActive = vi.fn();
    const active = hostScopeOptionFixture({ hostId: "host-a", isActive: true });
    const scope = hostScopeFixture({
      host: null,
      hosts: [active],
      activeHostId: active.hostId,
      activeHost: active,
      vanishedHostId: "host-gone",
      hostLabel: "Old Laptop",
      status: "vanished",
      isViewingActive: false,
      returnToActive,
    });
    renderPopoverWithScope(scope, true);

    expect(screen.queryByTestId("rate-limit-popover-panes")).toBeNull();
    expect(
      screen.getByTestId("rate-limit-host-unavailable").textContent,
    ).toContain("Old Laptop is no longer connected");

    fireEvent.click(
      screen.getByRole("button", { name: "Show the connected computer" }),
    );
    expect(returnToActive).toHaveBeenCalledTimes(1);
  });

  it("offers no way back when no computer serves the app", () => {
    const scope = hostScopeFixture({
      host: null,
      hosts: [],
      activeHostId: null,
      activeHost: null,
      vanishedHostId: "host-gone",
      hostLabel: "Old Laptop",
      status: "vanished",
      isViewingActive: false,
    });
    renderPopoverWithScope(scope, true);

    expect(screen.getByTestId("rate-limit-host-unavailable")).not.toBeNull();
    expect(screen.queryByTestId("rate-limit-host-return-to-active")).toBeNull();
  });

  it("keeps account usage based on the unavailable selected host state", () => {
    mocks.authUser = readyAuthUser(
      authUserFixture({ status: "PRO_V3", withTeam: false }),
    );
    const selectedScope = hostScopeFixture({
      host: hostScopeOptionFixture({ hostId: "host-b", connectable: false }),
      hosts: [
        hostScopeOptionFixture({ hostId: "host-a" }),
        hostScopeOptionFixture({ hostId: "host-b", connectable: false }),
      ],
      hostLabel: "Office Linux",
      status: "unreachable",
      isViewingActive: false,
    });

    mocks.providersList = {
      data: { providers: [traycerProviderFixture(false)] },
    };
    mocks.selectedProviders = { data: undefined };
    const unknownView = renderPopoverWithScope(selectedScope, true);
    expect(screen.getByText("Traycer Inference")).toBeTruthy();
    unknownView.unmount();

    mocks.providersList = {
      data: { providers: [traycerProviderFixture(true)] },
    };
    mocks.selectedProviders = {
      data: { providers: [traycerProviderFixture(false)] },
    };
    const disabledView = renderPopoverWithScope(selectedScope, true);
    expect(screen.queryByText("Traycer Inference")).toBeNull();
    disabledView.unmount();

    mocks.selectedProviders = {
      data: { providers: [traycerProviderFixture(true)] },
    };
    renderPopoverWithScope(selectedScope, true);
    expect(screen.getByText("Traycer Inference")).toBeTruthy();
  });

  it("shows the unreachable notice for an explicitly picked host this client cannot dial", () => {
    const scope = hostScopeFixture({
      host: hostScopeOptionFixture({ hostId: "host-b", connectable: false }),
      hosts: [
        hostScopeOptionFixture({ hostId: "host-a" }),
        hostScopeOptionFixture({ hostId: "host-b", connectable: false }),
      ],
      hostLabel: "Office Linux",
      status: "unreachable",
      isViewingActive: false,
    });
    renderPopoverWithScope(scope, true);

    expect(screen.queryByTestId("rate-limit-popover-panes")).toBeNull();
    expect(
      screen.getByTestId("rate-limit-host-unavailable").textContent,
    ).toContain("Can't reach Office Linux");
  });

  it("shows a connecting indicator while an explicit pick resolves", () => {
    const scope = hostScopeFixture({
      host: hostScopeOptionFixture({ hostId: "host-b" }),
      hosts: [
        hostScopeOptionFixture({ hostId: "host-a" }),
        hostScopeOptionFixture({ hostId: "host-b" }),
      ],
      hostLabel: "Office Linux",
      status: "connecting",
      isViewingActive: false,
    });
    renderPopoverWithScope(scope, true);

    expect(screen.queryByTestId("rate-limit-popover-panes")).toBeNull();
    expect(
      screen.getByTestId("rate-limit-host-connecting").textContent,
    ).toContain("Finding Office Linux");
  });

  // Without a pick, the last known limits cover a temporary outage.
  it("keeps the rail and details visible when the serving computer appears unreachable without an explicit pick", () => {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
    ];
    mocks.results = { codex: readyResult(codexReady()) };
    const scope = hostScopeFixture({
      status: "unreachable",
      isViewingActive: true,
    });
    renderPopoverWithScope(scope, false);

    expect(screen.getByTestId("rate-limit-popover-panes")).toBeTruthy();
    expect(screen.queryByTestId("rate-limit-host-unavailable")).toBeNull();
    expect(screen.queryByTestId("rate-limit-host-connecting")).toBeNull();
  });
});

describe("<RateLimitPopover /> limited profiles", () => {
  const WEEKLY_RESET = Date.UTC(2026, 9, 9, 14, 0);

  function limitedSegment(input: {
    readonly providerId: StatusBarProviderSegmentModel["providerId"];
    readonly profileId: string | null;
    readonly label: string | null;
    readonly severity: "healthy" | "running_low" | "limited";
    readonly kind: "session" | "weekly";
  }): StatusBarProviderSegmentModel {
    const window = {
      windowKey: `${input.providerId}:${input.kind}`,
      label: input.kind === "weekly" ? "wk" : "5h",
      labelIsDuration: true,
      kind: input.kind,
      usedPercent: input.severity === "limited" ? 100 : 40,
      resetsAt: WEEKLY_RESET,
      severity: input.severity,
    };
    return {
      providerId: input.providerId,
      profileId: input.profileId,
      account:
        input.label === null
          ? null
          : {
              profileId: input.profileId ?? "",
              accentColor: "#f06565",
              label: input.label,
            },
      hidden: false,
      state: "live",
      reason: null,
      chatCredential: null,
      fetching: false,
      retryOffered: false,
      windows: [window],
      shown: [window],
      tightest: window,
    };
  }

  function showLimited(
    segments: ReadonlyArray<StatusBarProviderSegmentModel>,
  ): void {
    mocks.configured = [
      { providerId: "codex", lane: "ephemeralProcess", profiles: undefined },
      {
        providerId: "claude-code",
        lane: "ephemeralProcess",
        profiles: undefined,
      },
    ];
    mocks.results = {
      codex: readyResult(codexReady()),
      "claude-code": readyResult(codexReady()),
    };
    segmentsState.cluster = { kind: "segments", segments };
    renderPopover();
  }

  it("draws no rail dot while no profile is limited, even one running low", () => {
    showLimited([
      limitedSegment({
        providerId: "codex",
        profileId: "p1",
        label: "pro20x",
        severity: "running_low",
        kind: "weekly",
      }),
    ]);

    expect(screen.queryByTestId("rate-limit-rail-limited-dot")).toBeNull();
  });

  it("marks a provider whose displayed usage read failed", () => {
    const failed = limitedSegment({
      providerId: "codex",
      profileId: "p1",
      label: "pro20x",
      severity: "healthy",
      kind: "weekly",
    });
    showLimited([{ ...failed, state: "transient", windows: [] }]);
    const tab = screen.getByRole("tab", { name: "Codex, usage couldn’t load" });
    expect(within(tab).getByTestId("rate-limit-rail-failed-dot")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Claude Code" })).toBeTruthy();
  });

  it("marks only the provider with a limited profile on the rail, leaving the order alone", () => {
    showLimited([
      limitedSegment({
        providerId: "codex",
        profileId: "p1",
        label: "pro20x",
        severity: "limited",
        kind: "weekly",
      }),
    ]);

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Overview",
      "Codex, limit reached",
      "Claude Code",
    ]);
    expect(screen.getAllByTestId("rate-limit-rail-limited-dot")).toHaveLength(
      1,
    );
    expect(
      within(
        screen.getByRole("tab", { name: "Codex, limit reached" }),
      ).getByTestId("rate-limit-rail-limited-dot"),
    ).toBeTruthy();
  });
});
