import userEvent from "@testing-library/user-event";
import {
  StatusBarUsageRefreshProvider,
  StatusBarUsageRefreshSlot,
} from "@/components/layout/status-bar/status-bar-usage-refresh-slot";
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
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import type {
  StatusBarProviderSegmentModel,
  StatusBarRateLimitCluster as StatusBarRateLimitClusterModel,
  StatusBarRateLimitRefreshModel,
  StatusBarScheduledTransientRead,
  StatusBarRateLimitWindow,
} from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import { TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS } from "@/lib/rate-limits/rate-limit-timing";
import {
  manualRateLimitRetryWithheld,
  pruneScheduledTransientReads,
  rateLimitAccountLedgerKey,
  recordManualRateLimitRetry,
  releaseManualRateLimitRetry,
  scheduledTransientReadOwed,
} from "@/lib/rate-limits/rate-limit-read-ledger";
import type { ConfiguredRateLimitProvider } from "@/hooks/rate-limits/use-configured-rate-limit-providers";
import type { RateLimitProfileSelection } from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import { windowPercentText } from "@/lib/rate-limits/status-bar-window-text";
import { providerDisplayName } from "@/lib/provider-ordering";
import { pinProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import { useRateLimitPopoverStore } from "@/stores/rate-limits/rate-limit-popover-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

interface MockState {
  mobile: boolean;
  focusedProvider: "codex" | null;
  focusedHost: string;
  focusedProfile: string | null;
  cluster: StatusBarRateLimitClusterModel;
  refresh: StatusBarRateLimitRefreshModel;
  retryTargets: ReadonlyArray<StatusBarScheduledTransientRead>;
  // `null` by default, exactly as the host-less rows below expect: only a row
  // about reading gives the cluster a scope to read through.
  scope: { readonly hostId: string } | null;
  fetch: Mock<
    (scope: unknown, target: unknown, opts: unknown) => Promise<void>
  >;
  collect: Mock<(scope: unknown, target: unknown) => Promise<void>>;
  refetchProvidersList: Mock<
    (scope: unknown, reads: readonly Promise<unknown>[]) => Promise<void>
  >;
}

/**
 * The episode a row's transient account is in: the stamp of the last answer it
 * got, which is what the one-shot is remembered against. Any fixed value does
 * for a row that stays inside one run of failures.
 */
const EPISODE = 1_700_000_000_000;

const mocks = vi.hoisted<MockState>(() => ({
  mobile: true,
  focusedProvider: null,
  focusedHost: "host-a",
  focusedProfile: null,
  cluster: { kind: "no-providers" },
  refresh: {
    ephemeralTargets: [],
    ephemeralFetching: false,
    httpRefetches: [],
    httpFetching: false,
  },
  retryTargets: [],
  scope: null,
  fetch: vi.fn((): Promise<void> => Promise.resolve()),
  collect: vi.fn((): Promise<void> => Promise.resolve()),
  refetchProvidersList: vi.fn((): Promise<void> => Promise.resolve()),
}));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mocks.mobile,
}));
vi.mock("@/hooks/command-palette/use-focused-composer-entry", () => ({
  useFocusedComposerEntry: () =>
    mocks.focusedProvider === null
      ? null
      : {
          hostClient: { getActiveHostId: () => mocks.focusedHost },
          catalogSelection: {
            harnessId: mocks.focusedProvider,
            profileId: mocks.focusedProfile,
          },
        },
}));

vi.mock(
  "@/hooks/rate-limits/use-status-bar-rate-limit-segments",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/rate-limits/use-status-bar-rate-limit-segments")
      >();
    return {
      ...actual,
      useStatusBarRateLimitSegments: () => ({
        cluster: mocks.cluster,
        mountTargets: [],
        // A row declares which accounts are transient and eligible; the
        // episode half of the real rule runs for real on top of it, so a row
        // can take an account through its lifecycle instead of pinning the
        // list the hook would hand over.
        retryTargets: mocks.retryTargets.filter((target) =>
          mocks.scope === null
            ? false
            : scheduledTransientReadOwed(
                rateLimitAccountLedgerKey(
                  mocks.scope.hostId,
                  target.providerId,
                  target.profileId,
                ),
                target.episode,
              ),
        ),
        refresh: mocks.refresh,
      }),
    };
  },
);

vi.mock("@/hooks/rate-limits/use-provider-rate-limit-fetch-scope", () => ({
  useProviderRateLimitFetchScope: () => mocks.scope,
}));

// The one way the GUI reads the ephemeral lane, and the boundary that talks to
// the host - so the spy is what proves which read a gesture made. `force` is
// the whole claim: a click passes the host's read floors, the state's own one
// re-read does not.
vi.mock("@/lib/rate-limits/provider-rate-limit-fetch", () => ({
  fetchProviderRateLimits: (scope: unknown, target: unknown, opts: unknown) =>
    mocks.fetch(scope, target, opts),
  collectProviderRateLimits: (scope: unknown, target: unknown) =>
    mocks.collect(scope, target),
}));

// A click's reads all go to ONE list refetch, which is what moves each card's
// Updated time; the refetch's own ordering is pinned in its own test.
vi.mock("@/lib/rate-limits/refetch-providers-list-after-refresh", () => ({
  refetchProvidersListAfterRefresh: (
    scope: unknown,
    reads: readonly Promise<unknown>[],
  ) => mocks.refetchProvidersList(scope, reads),
}));

vi.mock("@/hooks/host/use-refresh-provider-rate-limits-on-mount", () => ({
  useRefreshProviderRateLimitsOnMount: () => undefined,
}));

import { StatusBarRateLimitCluster } from "@/components/layout/status-bar/status-bar-rate-limit-cluster";

const PROFILE_SELECTION: RateLimitProfileSelection = {
  shownProfiles: {},
  lastProfileByHarness: {},
};

function segmentFixture(
  providerId: ConfiguredRateLimitProvider["providerId"],
  tightest: StatusBarRateLimitWindow | null,
): StatusBarProviderSegmentModel {
  return {
    providerId,
    profileId: null,
    account: null,
    hidden: false,
    state: "live",
    reason: null,
    chatCredential: null,
    fetching: false,
    retryOffered: false,
    windows: tightest === null ? [] : [tightest],
    shown: tightest === null ? [] : [tightest],
    tightest,
  };
}

function windowFixture(overrides: {
  readonly windowKey: string;
  readonly usedPercent: number;
}): StatusBarRateLimitWindow {
  return {
    windowKey: overrides.windowKey,
    label: "5h",
    labelIsDuration: true,
    kind: "session",
    usedPercent: overrides.usedPercent,
    resetsAt: null,
    // Expanded, so every reading prints its percentage and countdown; a
    // healthy profile is a bare bar (`status-bar-provider-segment.test.tsx`).
    severity: "running_low",
  };
}

function clusterTree(
  props: { readonly providers?: ReadonlyArray<ConfiguredRateLimitProvider> },
  queryClient: QueryClient,
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {/*
          The cluster no longer owns the Popover root - it only renders a
          `PopoverTrigger`, so a real `Popover` has to wrap it here for that
          trigger to have anything to open. `AppStatusBar` is the real owner in
          production; `app-status-bar.test.tsx` covers that wiring end to end.
        */}
        <Popover>
          <StatusBarRateLimitCluster
            hostId="host-a"
            providers={props.providers ?? []}
            profileSelection={PROFILE_SELECTION}
            editing={false}
          />
        </Popover>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderCluster(props: {
  readonly providers?: ReadonlyArray<ConfiguredRateLimitProvider>;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(clusterTree(props, queryClient));
  return {
    ...view,
    // The same tree again, for a test that changes what the mocks answer and
    // needs the cluster to re-render rather than to mount afresh - a remount
    // would restart every timer whether or not its key moved.
    rerenderCluster: (): void => {
      view.rerender(clusterTree(props, queryClient));
    },
  };
}

beforeEach(() => {
  mocks.mobile = true;
  mocks.focusedProvider = null;
  mocks.focusedHost = "host-a";
  mocks.focusedProfile = null;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  // The retry bound's floor is the WINDOW's, and one vitest file is one
  // window, so a row that stamped a bound would otherwise hand it to the next
  // one. A stamp at the epoch binds nothing and is dropped on the first read;
  // storage is then emptied, so a row reads only what it wrote itself.
  for (const hostId of ["host-a", "host-b"]) {
    recordManualRateLimitRetry(
      rateLimitAccountLedgerKey(hostId, "codex", null),
      0,
    );
    // The episode one-shot is this renderer's too, and a row that spent one
    // would otherwise hand a spent episode to the next row.
    pruneScheduledTransientReads(hostId, new Set());
    // Likewise the in-flight reservation: a row that failed before its read
    // settled would otherwise leave the account reserved for the rows after
    // it, which refuses their clicks for a reason that is not theirs.
    for (const providerId of ["codex", "openrouter"]) {
      releaseManualRateLimitRetry(
        rateLimitAccountLedgerKey(hostId, providerId, null),
      );
    }
  }
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  useRateLimitPopoverStore.setState({
    activeTab: "overview",
    revealProfile: null,
  });
  mocks.cluster = { kind: "no-providers" };
  mocks.refresh = {
    ephemeralTargets: [],
    ephemeralFetching: false,
    httpRefetches: [],
    httpFetching: false,
  };
  mocks.retryTargets = [];
  mocks.scope = null;
  mocks.fetch.mockImplementation((): Promise<void> => Promise.resolve());
  window.localStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

describe("desktop usage", () => {
  it.each(["another host", "no composer"])(
    "does not claim an active profile with %s",
    (situation) => {
      mocks.mobile = false;
      mocks.focusedProvider = situation === "no composer" ? null : "codex";
      mocks.focusedHost = "host-b";
      mocks.cluster = {
        kind: "segments",
        segments: [
          segmentFixture("codex", {
            ...windowFixture({ windowKey: "codex:primary", usedPercent: 23 }),
            severity: "healthy",
          }),
        ],
      };
      renderCluster({});
      fireEvent.click(screen.getByRole("button", { name: "Usage" }));
      expect(useRateLimitPopoverStore.getState().revealProfile).toBeNull();
    },
  );

  it.each([
    ["work", "Work"],
    ["old-work", "Work"],
    ["personal", "Personal"],
  ])("resolves the active profile %s on the watched host", (pin, label) => {
    mocks.mobile = false;
    mocks.focusedProvider = "codex";
    mocks.focusedProfile = pin;
    const profile = (id: string, aliases: readonly string[]) =>
      pinProfile({
        profileId: id,
        label: id,
        kind: "managed",
        enabled: true,
        authStatus: "authenticated",
        aliases,
        personNotice: null,
        terminalOnThisComputer: false,
        otherNames: [],
      });
    const segment = (id: string, name: string) => ({
      ...segmentFixture("codex", {
        ...windowFixture({ windowKey: "codex:primary", usedPercent: 23 }),
        severity: "healthy" as const,
      }),
      profileId: id,
      account: { profileId: id, label: name, accentColor: null },
    });
    mocks.cluster = {
      kind: "segments",
      segments: [segment("work", "Work"), segment("personal", "Personal")],
    };
    renderCluster({
      providers: [
        {
          providerId: "codex",
          lane: "ephemeralProcess",
          profiles: [profile("work", ["old-work"]), profile("personal", [])],
          fetchEligibility: { ambient: true, managedProfiles: true },
        },
      ],
    });
    const trigger = screen.getByRole("button", {
      name: `Usage · Codex · ${label} · 23% used`,
    });
    fireEvent.click(trigger);
    expect(useRateLimitPopoverStore.getState().revealProfile?.profileId).toBe(
      label === "Work" ? "work" : "personal",
    );
  });

  it("keeps the active provider's reading when another provider fails", () => {
    mocks.mobile = false;
    mocks.focusedProvider = "codex";
    const window = {
      ...windowFixture({ windowKey: "codex:primary", usedPercent: 23 }),
      severity: "healthy" as const,
    };
    mocks.cluster = {
      kind: "segments",
      segments: [
        segmentFixture("codex", window),
        { ...segmentFixture("grok", null), state: "transient" },
      ],
    };
    renderCluster({});
    const trigger = screen.getByRole("button", {
      name: "Usage · Codex · 23% used · Another provider couldn’t load",
    });
    expect(trigger.textContent).toContain("Usage · Codex · 23% used");
    useRateLimitPopoverStore.setState({ activeTab: "codex" });
    fireEvent.click(trigger);
    expect(useRateLimitPopoverStore.getState().activeTab).toBe("overview");
    expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
      providerId: "grok",
      profileId: null,
    });
  });

  it("opens the named active failure and returns focus when the secondary warning recovers", () => {
    mocks.mobile = false;
    mocks.focusedProvider = "codex";
    const active = {
      ...segmentFixture("codex", null),
      state: "transient" as const,
    };
    const secondary = {
      ...segmentFixture("grok", null),
      state: "transient" as const,
    };
    mocks.cluster = { kind: "segments", segments: [active, secondary] };
    const view = renderCluster({});
    const trigger = screen.getByTestId("status-bar-rate-limit-trigger");
    expect(trigger.getAttribute("aria-label")).toContain("Codex");
    fireEvent.click(trigger);
    expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
      providerId: "codex",
      profileId: null,
    });
    const warning = screen.getByRole("button", {
      name: "Review usage failures · 1 issue",
    });
    warning.focus();
    expect(document.activeElement).toBe(warning);
    mocks.cluster = { kind: "segments", segments: [active] };
    view.rerenderCluster();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("data-state")).toBe("open");
  });

  it("keeps focus on Usage across failure and gives a same-provider failure its own action", () => {
    mocks.mobile = false;
    mocks.focusedProvider = "codex";
    mocks.focusedProfile = "personal";
    const healthy = {
      ...segmentFixture(
        "codex",
        windowFixture({ windowKey: "codex:primary", usedPercent: 90 }),
      ),
      profileId: "personal",
    };
    const failed = {
      ...segmentFixture("codex", null),
      profileId: "work",
      state: "transient" as const,
    };
    const otherFailed = {
      ...segmentFixture("grok", null),
      state: "transient" as const,
    };
    mocks.cluster = { kind: "segments", segments: [healthy] };
    const view = renderCluster({});
    const trigger = screen.getByTestId("status-bar-rate-limit-trigger");
    trigger.focus();
    mocks.cluster = {
      kind: "segments",
      segments: [healthy, failed, otherFailed],
    };
    view.rerenderCluster();
    expect(screen.getByTestId("status-bar-rate-limit-trigger")).toBe(trigger);
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-label")).toContain(
      "Another profile couldn’t load",
    );
    mocks.cluster = { kind: "segments", segments: [healthy] };
    view.rerenderCluster();
    expect(document.activeElement).toBe(trigger);
    mocks.cluster = {
      kind: "segments",
      segments: [healthy, failed, otherFailed],
    };
    view.rerenderCluster();
    const warning = screen.getByRole("button", {
      name: "Review usage failures · 2 issues",
    });
    expect(warning.getAttribute("aria-description")).toContain(
      "2 failed profiles",
    );
    fireEvent.click(warning);
    expect(useRateLimitPopoverStore.getState().activeTab).toBe("overview");
    expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
      providerId: "codex",
      profileId: "work",
    });
    fireEvent.click(warning);
    expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
      providerId: "grok",
      profileId: null,
    });
    expect(trigger.getAttribute("data-state")).toBe("open");
    mocks.cluster = { kind: "segments", segments: [healthy] };
    view.rerenderCluster();
    expect(screen.getByTestId("status-bar-rate-limit-trigger")).toBe(trigger);
    expect(trigger.getAttribute("data-state")).toBe("open");
  });

  it("opens usage from a single neutral item, and names a provider only when it needs attention", () => {
    mocks.mobile = false;
    mocks.cluster = {
      kind: "segments",
      segments: [segmentFixture("codex", null)],
    };
    const view = renderCluster({});
    const trigger = screen.getByRole("button", { name: "Usage" });
    expect(
      screen.queryByTestId("status-bar-provider-segment-codex"),
    ).toBeNull();
    fireEvent.click(trigger);
    expect(trigger.getAttribute("data-state")).toBe("open");
    mocks.cluster = {
      kind: "segments",
      segments: [
        segmentFixture(
          "codex",
          windowFixture({ windowKey: "codex:primary", usedPercent: 90 }),
        ),
      ],
    };
    view.rerenderCluster();
    expect(
      screen.getByRole("button", { name: "Usage · Codex · Near limit" }),
    ).not.toBeNull();
    mocks.cluster = {
      kind: "segments",
      segments: [{ ...segmentFixture("codex", null), state: "transient" }],
    };
    view.rerenderCluster();
    expect(
      screen.getByRole("button", {
        name: "Usage · Another provider couldn’t load",
      }),
    ).not.toBeNull();
  });
});

describe("<StatusBarRateLimitCluster />", () => {
  it("keeps refresh in the phone footer even at a desktop viewport width", () => {
    mocks.mobile = true;
    mocks.cluster = {
      kind: "segments",
      segments: [segmentFixture("codex", null)],
    };
    mocks.refresh = {
      ephemeralTargets: [{ providerId: "codex", profileId: "work" }],
      ephemeralFetching: false,
      httpRefetches: [],
      httpFetching: false,
    };
    expect(window.innerWidth).toBeGreaterThanOrEqual(768);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <StatusBarUsageRefreshProvider>
            <Popover>
              <StatusBarRateLimitCluster
                hostId="host-a"
                providers={[]}
                profileSelection={PROFILE_SELECTION}
                editing={false}
              />
              <StatusBarUsageRefreshSlot />
            </Popover>
          </StatusBarUsageRefreshProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Refresh usage" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Refresh status bar profiles" }),
    ).toBeNull();
  });

  it("keeps the usage popover open when its scoped refresh is focused and activated", async () => {
    mocks.mobile = false;
    mocks.scope = { hostId: "host-b" };
    mocks.cluster = {
      kind: "segments",
      segments: [segmentFixture("codex", null)],
    };
    mocks.refresh = {
      ephemeralTargets: [{ providerId: "codex", profileId: "work" }],
      ephemeralFetching: false,
      httpRefetches: [],
      httpFetching: false,
    };
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <StatusBarUsageRefreshProvider>
            <Popover>
              <StatusBarRateLimitCluster
                hostId="host-b"
                providers={[]}
                profileSelection={PROFILE_SELECTION}
                editing={false}
              />
              <PopoverContent
                onOpenAutoFocus={(event) => event.preventDefault()}
              >
                <button type="button">Before refresh</button>
                <StatusBarUsageRefreshSlot />
              </PopoverContent>
            </Popover>
          </StatusBarUsageRefreshProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByTestId("status-bar-rate-limit-trigger"));
    const before = screen.getByRole("button", { name: "Before refresh" });
    before.focus();
    await user.tab();
    const refresh = screen.getByRole("button", {
      name: "Refresh status bar profiles",
    });
    expect(document.activeElement).toBe(refresh);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Before refresh" })).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledWith(
      mocks.scope,
      {
        providerId: "codex",
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        profileId: "work",
      },
      { force: true },
    );
    await waitFor(() => expect(refresh.hasAttribute("disabled")).toBe(false));
    await user.click(refresh);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Before refresh" })).toBeTruthy();
  });

  it("prioritizes an exhausted profile and opens it from the desktop trigger", async () => {
    mocks.mobile = false;
    const low = windowFixture({ windowKey: "codex:primary", usedPercent: 90 });
    const exhausted = {
      ...windowFixture({ windowKey: "claude-code:primary", usedPercent: 100 }),
      severity: "limited" as const,
    };
    mocks.cluster = {
      kind: "segments",
      segments: [
        segmentFixture("codex", low),
        { ...segmentFixture("claude-code", exhausted), profileId: "work" },
      ],
    };
    renderCluster({});
    const trigger = screen.getByRole("button", {
      name: "Usage · Claude Code · Limit reached",
    });
    fireEvent.click(trigger);
    expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
      providerId: "claude-code",
      profileId: "work",
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
    useRateLimitPopoverStore.getState().clearRevealProfile();
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    expect(useRateLimitPopoverStore.getState().revealProfile).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
      providerId: "claude-code",
      profileId: "work",
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("prefers a current warning to an exhausted retained reading", () => {
    mocks.mobile = false;
    mocks.cluster = {
      kind: "segments",
      segments: [
        {
          ...segmentFixture("codex", {
            ...windowFixture({ windowKey: "codex:primary", usedPercent: 100 }),
            severity: "limited",
          }),
          state: "degraded",
        },
        {
          ...segmentFixture(
            "claude-code",
            windowFixture({
              windowKey: "claude-code:primary",
              usedPercent: 90,
            }),
          ),
          profileId: "work",
        },
      ],
    };
    renderCluster({});
    fireEvent.click(
      screen.getByRole("button", {
        name: "Usage · Claude Code · Near limit · Another provider couldn’t load",
      }),
    );
    expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
      providerId: "claude-code",
      profileId: "work",
    });
  });

  it("opens the panel its trigger is wired to when clicked", () => {
    renderCluster({});

    const trigger = screen.getByTestId("status-bar-rate-limit-trigger");
    expect(trigger.getAttribute("data-state")).toBe("closed");

    fireEvent.click(trigger);

    expect(trigger.getAttribute("data-state")).toBe("open");
  });

  // Pinned as its own structural check: the trigger has to be INSIDE the
  // scroller - it is what scrolls - and the control that refreshes these
  // numbers has to sit right after the scroller, outside it, so it never
  // scrolls away with the readings it refreshes. Checked by DOM structure
  // rather than class strings, since a class rename should not silently
  // stop this from failing.
  it("wraps the trigger in the scroller and pins the refresh control after it, outside", () => {
    renderCluster({});

    const scroller = screen.getByTestId("status-bar-rate-limit-scroller");
    const trigger = screen.getByTestId("status-bar-rate-limit-trigger");
    // The default (no-providers) cluster disables the refresh with a
    // reason, but it is still rendered.
    const refreshButton = screen.getByRole("button", {
      name: "Refresh usage — nothing to refresh",
    });

    expect(scroller.contains(trigger)).toBe(true);
    expect(scroller.contains(refreshButton)).toBe(false);
    expect(
      Boolean(
        scroller.compareDocumentPosition(refreshButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });

  describe("refresh control", () => {
    function refreshButton(name: string) {
      return screen.getByRole("button", { name });
    }

    it("is disabled with a reason when the cluster is no-providers", () => {
      mocks.cluster = { kind: "no-providers" };
      renderCluster({});

      const button = refreshButton("Refresh usage — nothing to refresh");
      expect(button.hasAttribute("disabled")).toBe(true);
    });

    it("is disabled with a reason when the cluster is hidden", () => {
      mocks.cluster = { kind: "hidden" };
      renderCluster({});

      const button = refreshButton("Refresh usage — nothing to refresh");
      expect(button.hasAttribute("disabled")).toBe(true);
    });

    it("is enabled when the cluster has segments and a target to refresh", () => {
      mocks.cluster = {
        kind: "segments",
        segments: [segmentFixture("codex", null)],
      };
      mocks.refresh = {
        ephemeralTargets: [{ providerId: "codex", profileId: null }],
        ephemeralFetching: false,
        httpRefetches: [],
        httpFetching: false,
      };
      renderCluster({});

      const button = refreshButton("Refresh usage");
      expect(button.hasAttribute("disabled")).toBe(false);
    });

    it("reads every account forced and hands all of the click's reads to one list refetch", () => {
      mocks.scope = { hostId: "host-a" };
      const refetch = vi.fn((): Promise<void> => Promise.resolve());
      mocks.cluster = {
        kind: "segments",
        segments: [segmentFixture("codex", null)],
      };
      mocks.refresh = {
        ephemeralTargets: [
          { providerId: "codex", profileId: "work" },
          { providerId: "codex", profileId: "home" },
        ],
        ephemeralFetching: false,
        httpRefetches: [{ providerId: "openrouter", profileId: null, refetch }],
        httpFetching: false,
      };
      renderCluster({});

      fireEvent.click(refreshButton("Refresh usage"));

      expect(mocks.fetch.mock.calls.map((call) => call[2])).toEqual([
        { force: true },
        { force: true },
      ]);
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(mocks.refetchProvidersList).toHaveBeenCalledTimes(1);
      expect(mocks.refetchProvidersList).toHaveBeenCalledWith(mocks.scope, [
        expect.any(Promise),
        expect.any(Promise),
        expect.any(Promise),
      ]);
    });
  });

  it("renders the connect-a-provider copy for no-providers and still opens the panel on click", () => {
    mocks.cluster = { kind: "no-providers" };
    renderCluster({});

    expect(
      screen.getByText("Connect a supported provider to see usage here."),
    ).not.toBeNull();

    const trigger = screen.getByTestId("status-bar-rate-limit-trigger");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("data-state")).toBe("open");
  });

  it("draws the glyph, not the connect sentence, for no-providers when Density is Compact", () => {
    useLayoutStore
      .getState()
      .setRegionValues("usageLimits", { density: "compact" });
    mocks.cluster = { kind: "no-providers" };
    renderCluster({});

    expect(screen.getByTestId("rate-limit-gauge-icon")).not.toBeNull();
    expect(
      screen.queryByText("Connect a supported provider to see usage here."),
    ).toBeNull();

    const trigger = screen.getByTestId("status-bar-rate-limit-trigger");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("data-state")).toBe("open");
  });

  it("renders 'Usage hidden' for the hidden cluster and still opens the panel on click", () => {
    mocks.cluster = { kind: "hidden" };
    renderCluster({});

    expect(screen.getByText("Usage hidden")).not.toBeNull();

    const trigger = screen.getByTestId("status-bar-rate-limit-trigger");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("data-state")).toBe("open");
  });

  describe("trigger accessible name", () => {
    it("is 'Usage limits' for no-providers", () => {
      mocks.cluster = { kind: "no-providers" };
      renderCluster({});

      expect(
        screen.getByRole("button", { name: "Usage limits" }),
      ).not.toBeNull();
    });

    it("is 'Usage limits' for hidden", () => {
      mocks.cluster = { kind: "hidden" };
      renderCluster({});

      expect(
        screen.getByRole("button", { name: "Usage limits" }),
      ).not.toBeNull();
    });

    it("lists each segment's tightest reading, provider by provider", () => {
      const codexUsed = 34;
      const claudeCodeUsed = 57;
      mocks.cluster = {
        kind: "segments",
        segments: [
          segmentFixture(
            "codex",
            windowFixture({
              windowKey: "codex:primary",
              usedPercent: codexUsed,
            }),
          ),
          segmentFixture(
            "claude-code",
            windowFixture({
              windowKey: "claude-code:fiveHour",
              usedPercent: claudeCodeUsed,
            }),
          ),
        ],
      };
      renderCluster({});

      const expectedName = `Usage limits: ${providerDisplayName("codex")} ${windowPercentText(
        codexUsed,
        "used",
      )}, ${providerDisplayName("claude-code")} ${windowPercentText(
        claudeCodeUsed,
        "used",
      )}`;
      expect(screen.getByRole("button", { name: expectedName })).not.toBeNull();
    });

    it("switches to remaining phrasing under percentMode: remaining", () => {
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { amount: "remaining" });
      const codexUsed = 34;
      mocks.cluster = {
        kind: "segments",
        segments: [
          segmentFixture(
            "codex",
            windowFixture({
              windowKey: "codex:primary",
              usedPercent: codexUsed,
            }),
          ),
        ],
      };
      renderCluster({});

      const expectedName = `Usage limits: ${providerDisplayName("codex")} ${windowPercentText(
        codexUsed,
        "remaining",
      )}`;
      expect(screen.getByRole("button", { name: expectedName })).not.toBeNull();
    });
  });
});

/**
 * The cluster scrolls instead of shortening or folding its readings: every
 * drawn account's segment is in the DOM at every width, printing every part
 * the preferences ask for, and what the strip has no room for is a scroll
 * away.
 *
 * jsdom lays nothing out, so `scrollWidth` / `clientWidth` are 0 unless a
 * test says otherwise - which the wheel case does, on the scroller node
 * alone, with the same per-node `defineProperties` the wheel hook's own suite
 * uses. Whether the scroller actually overflows at a real width, and which
 * edge fades when it does, is a layout claim and lives in the Chromium
 * fixture, not here.
 */
describe("<StatusBarRateLimitCluster /> scrolls its readings", () => {
  const SCROLLER_TESTID = "status-bar-rate-limit-scroller";
  const TRIGGER_TESTID = "status-bar-rate-limit-trigger";
  const MINUTE_MS = 60_000;

  function scroller(): HTMLElement {
    return screen.getByTestId(SCROLLER_TESTID);
  }

  function renderScrollingCluster() {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    // A fresh element per render: React bails out of an element it has
    // already rendered by reference, and the point of `rerenderSame` is to
    // let the mocked segments hook be read again.
    const tree = (hostId: string | null) => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <Popover>
            <StatusBarRateLimitCluster
              hostId={hostId}
              providers={[]}
              profileSelection={PROFILE_SELECTION}
              editing={false}
            />
          </Popover>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const view = render(tree("host-a"));
    return {
      ...view,
      rerenderSame: () => view.rerender(tree("host-a")),
      rerenderOnHost: (hostId: string | null) => view.rerender(tree(hostId)),
    };
  }

  function accountSegment(input: {
    readonly providerId: ConfiguredRateLimitProvider["providerId"];
    readonly profileId: string;
    readonly usedPercent: number;
    readonly resetsAt: number | null;
  }): StatusBarProviderSegmentModel {
    const window: StatusBarRateLimitWindow = {
      ...windowFixture({
        windowKey: `${input.providerId}:primary`,
        usedPercent: input.usedPercent,
      }),
      resetsAt: input.resetsAt,
    };
    return {
      ...segmentFixture(input.providerId, window),
      profileId: input.profileId,
      account: {
        profileId: input.profileId,
        accentColor: "#336699",
        label: input.profileId,
      },
    };
  }

  /** Six drawn accounts across three providers - more than any strip fits. */
  function sixAccountCluster(resetsAt: number | null): void {
    mocks.cluster = {
      kind: "segments",
      segments: [
        accountSegment({
          providerId: "codex",
          profileId: "work",
          usedPercent: 34,
          resetsAt,
        }),
        accountSegment({
          providerId: "codex",
          profileId: "personal",
          usedPercent: 80,
          resetsAt,
        }),
        accountSegment({
          providerId: "claude-code",
          profileId: "work",
          usedPercent: 57,
          resetsAt,
        }),
        accountSegment({
          providerId: "claude-code",
          profileId: "personal",
          usedPercent: 12,
          resetsAt,
        }),
        accountSegment({
          providerId: "grok",
          profileId: "work",
          usedPercent: 91,
          resetsAt,
        }),
        accountSegment({
          providerId: "grok",
          profileId: "personal",
          usedPercent: 5,
          resetsAt,
        }),
      ],
    };
  }

  function drawnProfileIds(): ReadonlyArray<string | null> {
    return screen
      .getAllByTestId(/^status-bar-provider-segment-/)
      .map((segment) => segment.getAttribute("data-profile-id"));
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws every account's segment, with nothing folded away", () => {
    sixAccountCluster(null);
    renderScrollingCluster();

    expect(drawnProfileIds()).toEqual([
      "work",
      "personal",
      "work",
      "personal",
      "work",
      "personal",
    ]);
    expect(screen.queryByTestId("status-bar-folded-providers")).toBeNull();
    // And every one of them is in the trigger's name: a segment that has to
    // be scrolled to is still a reading the control is named by.
    const name = screen.getByTestId(TRIGGER_TESTID).getAttribute("aria-label");
    for (const segment of mocks.cluster.kind === "segments"
      ? mocks.cluster.segments
      : []) {
      expect(name).toContain(
        `${providerDisplayName(segment.providerId)} · ${segment.profileId}`,
      );
    }
  });

  it("draws the usage glyph instead of the readings when Density is Compact", () => {
    useLayoutStore
      .getState()
      .setRegionValues("usageLimits", { density: "compact" });
    sixAccountCluster(null);
    renderScrollingCluster();

    expect(screen.getByTestId("rate-limit-gauge-icon")).not.toBeNull();
    expect(screen.queryByTestId(/^status-bar-provider-segment-/)).toBeNull();
    // The trigger still names every reading, so the glyph loses no information
    // for a screen reader.
    expect(
      screen.getByTestId(TRIGGER_TESTID).getAttribute("aria-label"),
    ).toContain("Codex · work 34% used");
  });

  it("prints the bar, the percentage and the countdown on every expanded reading when Reset time is on", () => {
    vi.useFakeTimers();
    sixAccountCluster(Date.now() + 4 * 60 * MINUTE_MS + 15 * MINUTE_MS + 5_000);
    renderScrollingCluster();

    const windows = screen.getAllByTestId(/^status-bar-window-(?!percent-)/);
    expect(windows).toHaveLength(6);
    for (const window of windows) {
      expect(window.textContent).toMatch(/^\d+%4h 15m$/);
    }
    expect(screen.getAllByTestId("status-bar-provider-mini-bar")).toHaveLength(
      6,
    );
  });

  it("drops the countdown from every expanded reading when Reset time is off", () => {
    useLayoutStore.getState().setRegionValues("usageLimits", { reset: false });
    vi.useFakeTimers();
    sixAccountCluster(Date.now() + 4 * 60 * MINUTE_MS + 15 * MINUTE_MS + 5_000);
    renderScrollingCluster();

    const windows = screen.getAllByTestId(/^status-bar-window-(?!percent-)/);
    expect(windows).toHaveLength(6);
    // The bar and the percentage are the floor in the detailed form: no
    // switch takes them away. The window's name takes the countdown's place.
    for (const window of windows) {
      expect(window.textContent).toMatch(/^\d+%5h$/);
    }
    expect(screen.getAllByTestId("status-bar-provider-mini-bar")).toHaveLength(
      6,
    );
  });

  it("turns a vertical wheel over the readings into a horizontal scroll", () => {
    sixAccountCluster(null);
    renderScrollingCluster();
    Object.defineProperties(scroller(), {
      clientWidth: { configurable: true, value: 300 },
      clientHeight: { configurable: true, value: 24 },
      scrollWidth: { configurable: true, value: 900 },
    });

    fireEvent.wheel(scroller(), { deltaY: 80, deltaMode: 0 });

    expect(scroller().scrollLeft).toBe(80);
  });

  it("scrolls back to the start when the segment set changes, and stays put when a reading moves", () => {
    vi.useFakeTimers();
    const resetsAt = Date.now() + 4 * 60 * MINUTE_MS + 15 * MINUTE_MS + 5_000;
    sixAccountCluster(resetsAt);
    const view = renderScrollingCluster();
    scroller().scrollLeft = 120;

    // A countdown tick: the same six segments, one minute later.
    act(() => {
      vi.advanceTimersByTime(MINUTE_MS);
    });
    expect(
      screen.getAllByTestId("status-bar-window-codex:primary")[0].textContent,
    ).toContain("4h 14m");
    expect(scroller().scrollLeft).toBe(120);

    // A percentage update: the same six segments, one of them re-read.
    sixAccountCluster(resetsAt);
    if (mocks.cluster.kind === "segments") {
      const [first, ...rest] = mocks.cluster.segments;
      const window: StatusBarRateLimitWindow = {
        ...windowFixture({ windowKey: "codex:primary", usedPercent: 35 }),
        resetsAt,
      };
      mocks.cluster = {
        kind: "segments",
        segments: [
          { ...first, windows: [window], shown: [window], tightest: window },
          ...rest,
        ],
      };
    }
    view.rerenderSame();
    expect(
      screen.getAllByTestId("status-bar-window-percent-codex:primary")[0]
        .textContent,
    ).toBe("35%");
    expect(scroller().scrollLeft).toBe(120);

    // A set change: one account unchecked.
    sixAccountCluster(resetsAt);
    if (mocks.cluster.kind === "segments") {
      mocks.cluster = {
        kind: "segments",
        segments: mocks.cluster.segments.slice(1),
      };
    }
    view.rerenderSame();
    expect(drawnProfileIds()).toHaveLength(5);
    expect(scroller().scrollLeft).toBe(0);
  });

  it("scrolls back to the start on a host switch even when the new host draws the same segment ids", () => {
    // The strip keeps this subtree across a switch, and two hosts each
    // drawing the same providers' same accounts produce identical segment
    // keys - so the host has to be part of what the reset is keyed on, or a
    // strip that now reads a different machine would open scrolled to
    // wherever the last one was left.
    sixAccountCluster(null);
    const view = renderScrollingCluster();
    const before = drawnProfileIds();
    scroller().scrollLeft = 120;

    // Same mocked cluster, same ids, on the same mounted scroller - only the
    // host changes.
    view.rerenderOnHost("host-b");

    expect(drawnProfileIds()).toEqual(before);
    expect(scroller().scrollLeft).toBe(0);

    // And `null` (no host resolved yet) is a different host from any id,
    // not a spelling of one.
    scroller().scrollLeft = 60;
    view.rerenderOnHost(null);
    expect(scroller().scrollLeft).toBe(0);
  });

  describe("accounts", () => {
    /** Codex twice - Work and Personal - then Claude. Three segments. */
    function twoAccountCluster(): void {
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture(
              "codex",
              windowFixture({ windowKey: "codex:primary", usedPercent: 34 }),
            ),
            profileId: "work",
            account: {
              profileId: "work",
              accentColor: "#ff0000",
              label: "Work",
            },
          },
          {
            ...segmentFixture(
              "codex",
              windowFixture({ windowKey: "codex:primary", usedPercent: 80 }),
            ),
            profileId: "personal",
            account: {
              profileId: "personal",
              accentColor: "#00ff00",
              label: "Personal",
            },
          },
          segmentFixture(
            "claude-code",
            windowFixture({
              windowKey: "claude-code:fiveHour",
              usedPercent: 57,
            }),
          ),
        ],
      };
    }

    function accountDotColor(segment: HTMLElement): string | undefined {
      return segment
        .querySelector('[data-testid="status-bar-provider-account-dot"]')
        ?.querySelector<HTMLElement>("span[style]")
        ?.style.getPropertyValue("--swatch");
    }

    it("draws one segment per account, each with its own accent dot and reading", () => {
      twoAccountCluster();
      renderScrollingCluster();

      const codexSegments = screen.getAllByTestId(
        "status-bar-provider-segment-codex",
      );
      expect(
        codexSegments.map((segment) => segment.getAttribute("data-profile-id")),
      ).toEqual(["work", "personal"]);
      expect(
        codexSegments.map(
          (segment) =>
            segment.querySelector('[data-testid="status-bar-provider-account"]')
              ?.textContent,
        ),
      ).toEqual(["Work", "Personal"]);
      expect(
        codexSegments.map(
          (segment) =>
            segment.querySelector(
              '[data-testid="status-bar-window-percent-codex:primary"]',
            )?.textContent,
        ),
      ).toEqual(["34%", "80%"]);
      // The dot is the account's identity mark, and a provider with one
      // account (claude here) draws none.
      expect(codexSegments.map(accountDotColor)).toEqual([
        "#ff0000",
        "#00ff00",
      ]);
      expect(
        accountDotColor(
          screen.getByTestId("status-bar-provider-segment-claude-code"),
        ),
      ).toBeUndefined();
      // The trigger's name tells the two accounts apart too.
      expect(
        screen.getByTestId(TRIGGER_TESTID).getAttribute("aria-label"),
      ).toBe(
        "Usage limits: Codex · Work 34% used, Codex · Personal 80% used, Claude Code 57% used",
      );
    });

    it("reads the clicked account again, forced, when its segment is offering a retry - and only then", () => {
      mocks.scope = { hostId: "host-a" };
      const transient: StatusBarProviderSegmentModel = {
        ...segmentFixture("codex", null),
        state: "transient",
        reason: "timeout",
        chatCredential: null,
        retryOffered: true,
      };
      const httpTransient: StatusBarProviderSegmentModel = {
        ...segmentFixture("openrouter", null),
        state: "transient",
        reason: "connection_failed",
        chatCredential: null,
        retryOffered: true,
      };
      const refetch = vi.fn((): Promise<void> => Promise.resolve());
      mocks.cluster = {
        kind: "segments",
        segments: [transient, httpTransient, segmentFixture("cursor", null)],
      };
      mocks.refresh = {
        ...mocks.refresh,
        httpRefetches: [
          { providerId: "openrouter", profileId: null, refetch },
          // A second observer, so a keyed retry proves it reaches ITS own
          // account rather than every http account the cluster holds.
          {
            providerId: "cursor",
            profileId: null,
            refetch: vi.fn((): Promise<void> => Promise.resolve()),
          },
        ],
      };
      renderCluster({});

      fireEvent.click(screen.getByTestId("status-bar-provider-segment-codex"));

      // The ephemeral lane: one forced read of that account, through the one
      // function that may read it.
      expect(mocks.fetch).toHaveBeenCalledTimes(1);
      expect(mocks.fetch.mock.calls[0][1]).toEqual({
        providerId: "codex",
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        profileId: null,
      });
      expect(mocks.fetch.mock.calls[0][2]).toEqual({ force: true });
      expect(mocks.refetchProvidersList).toHaveBeenCalledTimes(1);
      expect(mocks.refetchProvidersList).toHaveBeenCalledWith(mocks.scope, [
        expect.any(Promise),
      ]);
      // The click is still the deep link it was.
      expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
        providerId: "codex",
        profileId: null,
      });

      // Closing the panel has no retry or deep-link side effect.
      fireEvent.click(screen.getByTestId("status-bar-rate-limit-trigger"));
      // The http lane refetches its own observer instead, and no other.
      fireEvent.click(
        screen.getByTestId("status-bar-provider-segment-openrouter"),
      );
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(mocks.fetch).toHaveBeenCalledTimes(1);

      // A segment that is not offering one reads nothing at all.
      fireEvent.click(screen.getByTestId("status-bar-rate-limit-trigger"));
      fireEvent.click(screen.getByTestId("status-bar-provider-segment-cursor"));
      expect(mocks.fetch).toHaveBeenCalledTimes(1);
      expect(refetch).toHaveBeenCalledTimes(1);
    });

    it("stamps the retry bound when the read settles, on the host it went to, and not before", async () => {
      mocks.scope = { hostId: "host-a" };
      let settle = (): void => undefined;
      mocks.fetch.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            settle = () => resolve();
          }),
      );
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture("codex", null),
            state: "transient",
            reason: "timeout",
            chatCredential: null,
            retryOffered: true,
          },
        ],
      };
      const key = rateLimitAccountLedgerKey("host-a", "codex", null);
      renderCluster({});

      fireEvent.click(screen.getByTestId("status-bar-provider-segment-codex"));
      // While the read runs there is no stamp: a probe that fails after ninety
      // seconds has to be bounded from its failure, not from the click. The
      // segment is saying `Retrying…` and offering nothing meanwhile.
      expect(mocks.fetch).toHaveBeenCalledTimes(1);
      expect(manualRateLimitRetryWithheld(key, Date.now())).toBe(false);

      // `act` around the settle, so the `.then` that stamps has run and the
      // re-render it causes is committed before the assertion reads the bound.
      await act(async () => {
        settle();
        await Promise.resolve();
      });
      expect(manualRateLimitRetryWithheld(key, Date.now())).toBe(true);
      // Keyed by the host the read went to, so the same account elsewhere is
      // untouched.
      expect(
        manualRateLimitRetryWithheld(
          rateLimitAccountLedgerKey("host-b", "codex", null),
          Date.now(),
        ),
      ).toBe(false);
    });

    it("reads an http account once when the click is repeated before that read settles", async () => {
      mocks.scope = { hostId: "host-a" };
      let settle = (): void => undefined;
      const refetch = vi.fn(
        (): Promise<void> =>
          new Promise<void>((resolve) => {
            settle = () => resolve();
          }),
      );
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture("openrouter", null),
            state: "transient",
            reason: "connection_failed",
            chatCredential: null,
            retryOffered: true,
          },
        ],
      };
      mocks.refresh = {
        ...mocks.refresh,
        httpRefetches: [{ providerId: "openrouter", profileId: null, refetch }],
      };
      const key = rateLimitAccountLedgerKey("host-a", "openrouter", null);
      // The row above stamped this account's bound when its read settled, and
      // the floor is this WINDOW's - so release it the way the file's setup
      // does: a stamp at the epoch binds nothing and is dropped on first read.
      recordManualRateLimitRetry(key, 0);
      window.localStorage.clear();
      renderCluster({});

      // The persisted bound is dated at SETTLEMENT, so while this read runs
      // there is no stamp for a second click to meet. On the ephemeral lane the
      // fetch function coalesces a forced read with the one in flight; the http
      // lane refetches an observer, where a second refetch cancels and restarts
      // the first - so the account has to be reserved for the duration here.
      const segment = screen.getByTestId(
        "status-bar-provider-segment-openrouter",
      );
      fireEvent.click(segment);
      fireEvent.click(segment);

      expect(refetch).toHaveBeenCalledTimes(1);

      // And the reservation is not the bound: the stamp is still dated when the
      // read settles, not when the click was made.
      expect(manualRateLimitRetryWithheld(key, Date.now())).toBe(false);
      await act(async () => {
        settle();
        await Promise.resolve();
      });
      expect(manualRateLimitRetryWithheld(key, Date.now())).toBe(true);
    });

    it("refuses a click the bound already covers, however the segment was drawn", () => {
      mocks.scope = { hostId: "host-a" };
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture("codex", null),
            state: "transient",
            reason: "timeout",
            chatCredential: null,
            // Offered, which is what a strip that drew this segment before a
            // sibling window's read settled is still showing.
            retryOffered: true,
          },
        ],
      };
      renderCluster({});
      // That sibling's settlement, landing after the render: the click is the
      // gate, so it has to read the bound itself rather than trust the
      // affordance it arrived through.
      recordManualRateLimitRetry(
        rateLimitAccountLedgerKey("host-a", "codex", null),
        Date.now(),
      );

      fireEvent.click(screen.getByTestId("status-bar-provider-segment-codex"));

      expect(mocks.fetch).not.toHaveBeenCalled();
      // The deep link is not the retry, and a refused read does not take it
      // away: the click still opens the panel on that account's card.
      expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
        providerId: "codex",
        profileId: null,
      });
    });

    it("keeps the bound in this window when storage refuses the stamp", async () => {
      mocks.scope = { hostId: "host-a" };
      let settle = (): void => undefined;
      mocks.fetch.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            settle = () => resolve();
          }),
      );
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture("codex", null),
            state: "transient",
            reason: "timeout",
            chatCredential: null,
            retryOffered: true,
          },
        ],
      };
      // Quota exhausted, or site data blocked. The cross-window layer is gone
      // for this read, and the bound still has to hold where the click was.
      //
      // Spied on the PROTOTYPE, because jsdom's storage is a proxy whose `set`
      // trap writes an own property as a stored ITEM rather than defining one,
      // so an instance spy is never the function the code calls. Only the
      // ledger's own keys are refused: this click also persists the panel's
      // reveal, and a store that threw there would never reach the read.
      const setItem = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((name: string) => {
          if (name.startsWith("traycer.rateLimits.manualRead.")) {
            throw new Error("QuotaExceededError");
          }
          // Anything else this click persists - the panel's reveal - is
          // dropped rather than stored: the bound is what this row reads, and
          // a store that threw there would never reach the read.
        });
      onTestFinished(() => setItem.mockRestore());
      const key = rateLimitAccountLedgerKey("host-a", "codex", null);
      renderCluster({});

      fireEvent.click(screen.getByTestId("status-bar-provider-segment-codex"));
      expect(mocks.fetch).toHaveBeenCalledTimes(1);
      await act(async () => {
        settle();
        await Promise.resolve();
      });

      expect(setItem.mock.calls.some(([name]) => name === key)).toBe(true);
      expect(window.localStorage.getItem(key)).toBeNull();
      // Refused by storage, held here anyway.
      expect(manualRateLimitRetryWithheld(key, Date.now())).toBe(true);
    });

    it("re-reads a transient account once, unforced, and does not keep re-reading it", () => {
      vi.useFakeTimers();
      mocks.scope = { hostId: "host-a" };
      mocks.retryTargets = [
        { providerId: "codex", profileId: null, episode: EPISODE },
      ];
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture("codex", null),
            state: "transient",
            reason: "timeout",
            chatCredential: null,
            retryOffered: true,
          },
        ],
      };
      renderCluster({});

      expect(mocks.collect).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
      });
      // Through the COLLECTION path, which is the only unforced read that
      // reaches the host for an entry this renderer just wrote: a plain
      // `force: false` fetch is answered by the renderer's own freshness
      // guard, so the host never hears the question the words promise.
      expect(mocks.collect).toHaveBeenCalledTimes(1);
      expect(mocks.collect.mock.calls[0][1]).toEqual({
        providerId: "codex",
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        profileId: null,
      });
      expect(mocks.fetch).not.toHaveBeenCalled();

      // One, not a loop: the poll owns the cadence from here.
      act(() => {
        vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS * 10);
      });
      expect(mocks.collect).toHaveBeenCalledTimes(1);
    });

    it("re-reads an http account the same unforced way, never through its observer", () => {
      vi.useFakeTimers();
      mocks.scope = { hostId: "host-a" };
      mocks.retryTargets = [
        { providerId: "openrouter", profileId: null, episode: EPISODE },
      ];
      const refetch = vi.fn((): Promise<void> => Promise.resolve());
      mocks.refresh = {
        ...mocks.refresh,
        httpRefetches: [{ providerId: "openrouter", profileId: null, refetch }],
      };
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture("openrouter", null),
            state: "transient",
            reason: "connection_failed",
            chatCredential: null,
            retryOffered: true,
          },
        ],
      };
      renderCluster({});

      act(() => {
        vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
      });

      // An observer refetch is not an unforced read: its params carry no
      // `force`, and absent `force` is what the host reads as a person asking,
      // so it passes the read floor that bounds automatic callers. The
      // collection path is the one that asks the way this read means to -
      // once per episode here, and no oftener than the host's http floor from
      // the host's side.
      expect(refetch).not.toHaveBeenCalled();
      expect(mocks.fetch).not.toHaveBeenCalled();
      expect(mocks.collect).toHaveBeenCalledTimes(1);
      expect(mocks.collect.mock.calls[0][1]).toEqual({
        providerId: "openrouter",
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        profileId: null,
      });
    });

    it("stands down when the account is already being read, rather than cancelling that read", () => {
      vi.useFakeTimers();
      mocks.scope = { hostId: "host-a" };
      mocks.retryTargets = [
        { providerId: "openrouter", profileId: null, episode: EPISODE },
      ];
      const refetch = vi.fn((): Promise<void> => Promise.resolve());
      mocks.refresh = {
        ...mocks.refresh,
        httpRefetches: [{ providerId: "openrouter", profileId: null, refetch }],
      };
      // An `httpFetch` account whose read is in flight when the delay expires:
      // refetching its observer here is what TanStack would cancel the running
      // request for, aborting a person's own forced read and starting it over.
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture("openrouter", null),
            state: "transient",
            reason: "connection_failed",
            chatCredential: null,
            fetching: true,
            retryOffered: false,
          },
        ],
      };
      renderCluster({});

      act(() => {
        vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
      });

      expect(refetch).not.toHaveBeenCalled();
      expect(mocks.collect).not.toHaveBeenCalled();
      // Spent even so: the read it stood down for IS the retry the words
      // promise, and the episode does not get a second one for it.
      expect(
        scheduledTransientReadOwed(
          rateLimitAccountLedgerKey("host-a", "openrouter", null),
          EPISODE,
        ),
      ).toBe(false);
    });

    it("starts a fresh timer when the strip is pointed at a different host, and never fires the old one against it", () => {
      vi.useFakeTimers();
      mocks.scope = { hostId: "host-a" };
      mocks.retryTargets = [
        { providerId: "codex", profileId: null, episode: EPISODE },
      ];
      mocks.cluster = {
        kind: "segments",
        segments: [
          {
            ...segmentFixture("codex", null),
            state: "transient",
            reason: "timeout",
            chatCredential: null,
            retryOffered: true,
          },
        ],
      };
      const view = renderCluster({});

      act(() => {
        vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS / 2);
      });
      mocks.scope = { hostId: "host-b" };
      view.rerenderCluster();
      // Host A's half-spent timer went with the account it was started for:
      // at A's deadline nothing is read, because the read would have gone to
      // B's scope while counting A's wait.
      act(() => {
        vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS / 2);
      });
      expect(mocks.collect).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS / 2);
      });
      expect(mocks.collect).toHaveBeenCalledTimes(1);
      expect(mocks.collect.mock.calls[0][0]).toEqual({ hostId: "host-b" });
    });

    it("arms the panel to reveal the clicked account's card, on that provider's tab", () => {
      twoAccountCluster();
      renderScrollingCluster();

      const [, personal] = screen.getAllByTestId(
        "status-bar-provider-segment-codex",
      );
      fireEvent.click(personal);

      expect(useRateLimitPopoverStore.getState().activeTab).toBe("codex");
      expect(useRateLimitPopoverStore.getState().revealProfile).toEqual({
        providerId: "codex",
        profileId: "personal",
      });
      // And the click still reached the trigger, so the panel is opening.
      expect(
        screen.getByTestId(TRIGGER_TESTID).getAttribute("data-state"),
      ).toBe("open");
    });
  });

  it("keeps the trigger scrollable inside a real popover anchor, where Radix re-wraps it after the first commit", () => {
    // `AppStatusBar` anchors the popover on its own slot span via a real
    // `PopoverAnchor`, not the trigger - which flips `PopoverTrigger`'s
    // `hasCustomAnchor` context after mount and swaps its child out from
    // under a Popper `Anchor` wrapper on the second commit. The scroller sits
    // OUTSIDE the trigger, so the swap must leave the trigger inside the
    // scroller and the scroller still the one that scrolls.
    sixAccountCluster(null);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Popover>
            <PopoverAnchor asChild>
              <span data-testid="anchor-slot" />
            </PopoverAnchor>
            <StatusBarRateLimitCluster
              hostId="host-a"
              providers={[]}
              profileSelection={PROFILE_SELECTION}
              editing={false}
            />
          </Popover>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const trigger = screen.getByTestId(TRIGGER_TESTID);
    expect(scroller().contains(trigger)).toBe(true);
    Object.defineProperties(scroller(), {
      clientWidth: { configurable: true, value: 300 },
      clientHeight: { configurable: true, value: 24 },
      scrollWidth: { configurable: true, value: 900 },
    });
    fireEvent.wheel(trigger, { deltaY: 40, deltaMode: 0 });
    expect(scroller().scrollLeft).toBe(40);
  });
});
