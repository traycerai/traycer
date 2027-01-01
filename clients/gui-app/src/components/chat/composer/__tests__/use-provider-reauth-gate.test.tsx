import {
  act,
  renderHook as renderHookWithOptions,
  type RenderHookOptions,
  type RenderHookResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ProviderAuth,
  ProviderCliState,
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  SurfacePresenceContext,
  useProvidedSurfacePresence,
} from "@/components/epic-tabs/surface-presence";

// The gate's only collaborators are the tab-scoped providers query and its
// force-refresh twin, plus a reconnect toast - stub all three so the test drives
// pure probe-status combinations.
const mocks = vi.hoisted(() => ({
  refresh: vi.fn(() => Promise.resolve()),
  entryHash: "host-1:computer-1",
  isFetching: false,
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
let nextEntryHash = 0;
let queryClient: QueryClient;

function renderHook<Result, Props>(
  callback: (props: Props) => Result,
  options: RenderHookOptions<Props>,
): RenderHookResult<Result, Props> {
  function Wrapper({ children }: { readonly children: ReactNode }) {
    const ExistingWrapper = options.wrapper;
    return (
      <QueryClientProvider client={queryClient}>
        {ExistingWrapper ? (
          <ExistingWrapper>{children}</ExistingWrapper>
        ) : (
          children
        )}
      </QueryClientProvider>
    );
  }
  return renderHookWithOptions(callback, { ...options, wrapper: Wrapper });
}

function setProviders(providers: ProviderCliState[] | undefined): void {
  if (providers === undefined) {
    queryClient.removeQueries({ queryKey: [mocks.entryHash], exact: true });
    return;
  }
  queryClient.setQueryData([mocks.entryHash], { providers, native: null });
}

vi.mock("@/hooks/providers/use-tab-providers-list-query", () => ({
  useTabProvidersList: () => {
    const client = useQueryClient();
    const queryKey = [mocks.entryHash];
    return {
      data: client.getQueryData<{ providers: ProviderCliState[] }>(queryKey),
      dataUpdatedAt: client.getQueryState(queryKey)?.dataUpdatedAt,
      entryHash: client.defaultQueryOptions({ queryKey }).queryHash,
      isFetching: mocks.isFetching,
      isError: false,
      computerNeeded: false,
      isEnabled: true,
    };
  },
}));
vi.mock("@/hooks/providers/use-tab-refresh-providers", () => ({
  useTabRefreshProviders: () => mocks.refresh,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import {
  continueOnTerminalOffered,
  useProviderReauthGate,
} from "../use-provider-reauth-gate";

const AUTHED: ProviderAuth = {
  status: "authenticated",
  badgeText: null,
  label: null,
  detail: null,
};
const UNAUTH: ProviderAuth = {
  status: "unauthenticated",
  badgeText: null,
  label: null,
  detail: null,
};
const UNKNOWN: ProviderAuth = {
  status: "unknown",
  badgeText: null,
  label: null,
  detail: null,
};
const UNAVAILABLE: ProviderAuth = {
  status: "unavailable",
  badgeText: null,
  label: null,
  detail: null,
};

function providerState(
  providerId: ProviderId,
  auth: ProviderAuth,
): ProviderCliState {
  return {
    providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth,
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles: [],
  };
}

function claudeState(auth: ProviderAuth): ProviderCliState {
  return providerState("claude-code", auth);
}

function profile(
  profileId: string,
  kind: "ambient" | "managed",
  label: string,
  authStatus: ProviderAuth["status"],
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label,
    auth: { status: authStatus, badgeText: null, label: null, detail: null },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

function claudeStateWithProfiles(
  profiles: ProviderProfile[],
): ProviderCliState {
  return { ...claudeState(AUTHED), profiles };
}

describe("useProviderReauthGate", () => {
  beforeEach(() => {
    queryClient = new QueryClient();
    mocks.refresh.mockClear();
    mocks.toastSuccess.mockClear();
    mocks.toastError.mockClear();
    nextEntryHash += 1;
    mocks.entryHash = `host-1:computer-${nextEntryHash}`;
    mocks.isFetching = false;
    setProviders([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("flags signedOut on a definitive unauthenticated probe", () => {
    setProviders([claudeState(UNAUTH)]);
    const { result } = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    expect(result.current.signedOut).toBe(true);
    expect(result.current.providerId).toBe("claude-code");
  });

  it("keeps a stored Terminal selection on its signed-in login despite a signed-out saved row's Terminal badge", () => {
    const terminalBadgedSavedRow = {
      ...profile("work-uuid", "managed", "Work", "unauthenticated"),
      terminalOnThisComputer: true,
    };
    setProviders([
      claudeStateWithProfiles([
        profile("ambient", "ambient", "Terminal account", "authenticated"),
        terminalBadgedSavedRow,
      ]),
    ]);

    const { result } = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );

    expect(result.current.signedOut).toBe(false);
    expect(result.current.reason).toBeNull();
    expect(result.current.profileId).toBeNull();
    expect(result.current.profileLabel).toBeNull();
    expect(continueOnTerminalOffered(result.current)).toBe(false);
  });

  it("maps OpenRouter to its API-key provider state", () => {
    setProviders([providerState("openrouter", UNAUTH)]);
    const { result } = renderHook(
      () => useProviderReauthGate("openrouter", null, true, "authoritative"),
      {},
    );
    expect(result.current.signedOut).toBe(true);
    expect(result.current.providerId).toBe("openrouter");
    expect(mocks.toastError).toHaveBeenCalledWith("OpenRouter is signed out");
  });

  it("does NOT flag signedOut on a transient unknown probe", () => {
    setProviders([claudeState(UNKNOWN)]);
    const { result } = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    expect(result.current.signedOut).toBe(false);
  });

  it("does NOT auto force-refresh on activate (would flicker the banner)", () => {
    setProviders([claudeState(AUTHED)]);
    renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    // A bare force-refresh bypasses the host poison and re-runs the flaky
    // standalone probe, flipping a genuinely signed-out provider back to
    // `authenticated`. Re-checks are user-driven (the banner Refresh button) or
    // driven by the next failing run's poison - never automatic here.
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("fires one sign-out toast on the entering edge, not per render", () => {
    setProviders([claudeState(UNAUTH)]);
    const { rerender } = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith("Claude Code is signed out");
    // Still signed out on a re-render -> no duplicate toast (latched on provider).
    rerender();
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
  });

  it("clears signedOut and toasts once the probe confirms authenticated", () => {
    setProviders([claudeState(UNAUTH)]);
    const { result, rerender } = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    expect(result.current.signedOut).toBe(true);
    expect(mocks.toastError).toHaveBeenCalledTimes(1);

    // Reconnect: the probe flips to authenticated -> the gate clears and the
    // success toast fires exactly once.
    setProviders([claudeState(AUTHED)]);
    rerender();
    expect(result.current.signedOut).toBe(false);
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
  });

  it.each([AUTHED, UNAUTH])(
    "follows the list from $status to unchecked when nobody pressed Sign in",
    (auth) => {
      setProviders([providerState("devin", auth)]);
      const { result, rerender } = renderHook(
        () => useProviderReauthGate("devin", null, true, "authoritative"),
        {},
      );
      expect(result.current.signedOut).toBe(auth === UNAUTH);
      const checking = {
        ...providerState("devin", UNKNOWN),
        authPending: true,
        localSignIn: { status: "unchecked", needsSignIn: false } as const,
      };
      setProviders([checking]);
      rerender();
      expect(result.current.reason).toBeNull();
      expect(result.current.attempt).toBeNull();
    },
  );

  describe.each([
    { harness: "devin", provider: "devin" },
    { harness: "claude", provider: "claude-code" },
  ] as const)("$harness recovery notice", ({ harness, provider }) => {
    function signedOutGate() {
      setProviders([providerState(provider, UNAUTH)]);
      return renderHook(
        (active: boolean) =>
          useProviderReauthGate(harness, null, active, "authoritative"),
        { initialProps: true },
      );
    }

    it("rearms on a later sign-out but not on returning to a cached one", () => {
      const { result, rerender } = signedOutGate();
      act(() => result.current.onAttempt("start"));
      act(() => result.current.onAttempt("authenticated"));
      expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
      rerender(false);
      rerender(true);
      expect(result.current.signedOut).toBe(true);
      expect(result.current.attempt).toBeNull();
      setProviders([providerState(provider, AUTHED)]);
      rerender(true);
      expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
      setProviders([providerState(provider, UNAUTH)]);
      rerender(true);
      setProviders([providerState(provider, AUTHED)]);
      rerender(true);
      expect(mocks.toastSuccess).toHaveBeenCalledTimes(2);
    });

    it("rearms on a fresh press while the same sign-out is cached", () => {
      const { result, rerender } = signedOutGate();
      for (const count of [1, 2]) {
        act(() => result.current.onAttempt("start"));
        act(() => result.current.onAttempt("authenticated"));
        expect(mocks.toastSuccess).toHaveBeenCalledTimes(count);
      }
      setProviders([providerState(provider, AUTHED)]);
      rerender(true);
      expect(mocks.toastSuccess).toHaveBeenCalledTimes(2);
    });
  });

  it("does not announce local recovery after switching to a signed-out Work profile", () => {
    setProviders([claudeState(UNAUTH)]);
    const initialProps: { profileId: string | null } = { profileId: null };
    const { rerender } = renderHook(
      ({ profileId }: { profileId: string | null }) =>
        useProviderReauthGate("claude", profileId, true, "authoritative"),
      { initialProps },
    );

    setProviders([
      claudeStateWithProfiles([
        profile("ambient", "ambient", "Terminal account", "unauthenticated"),
        profile("work-uuid", "managed", "Work", "unauthenticated"),
      ]),
    ]);
    rerender({ profileId: "work-uuid" });
    expect(mocks.toastSuccess).not.toHaveBeenCalled();

    setProviders([claudeState(AUTHED)]);
    rerender({ profileId: null });
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("does not announce recovery from an old read after switching away and back while it is fetching", () => {
    setProviders([claudeState(UNAUTH)]);
    const initialProps: { profileId: string | null } = { profileId: null };
    const { rerender } = renderHook(
      ({ profileId }: { profileId: string | null }) =>
        useProviderReauthGate("claude", profileId, true, "authoritative"),
      { initialProps },
    );

    mocks.isFetching = true;
    rerender({ profileId: "work-uuid" });
    rerender({ profileId: null });
    mocks.isFetching = false;
    setProviders([claudeState(AUTHED)]);
    rerender({ profileId: null });

    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("does not repeat the signed-out notice when a local Claude pane loses and regains focus", () => {
    setProviders([claudeState(UNAUTH)]);
    const initialProps: { active: boolean } = { active: true };
    const { rerender } = renderHook(
      ({ active }: { active: boolean }) =>
        useProviderReauthGate("claude", null, active, "authoritative"),
      { initialProps },
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);

    rerender({ active: false });
    rerender({ active: true });

    expect(mocks.toastError).toHaveBeenCalledTimes(1);
  });

  it("consumes a kept chat's recovery across another chat and permits a later recovery", () => {
    setProviders([claudeState(UNAUTH)]);
    let visibleA = true;
    function KeptChat({ children }: { children: ReactNode }) {
      const presence = useProvidedSurfacePresence(visibleA);
      return (
        <SurfacePresenceContext.Provider value={presence}>
          {children}
        </SurfacePresenceContext.Provider>
      );
    }
    const a = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      { wrapper: KeptChat },
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);

    visibleA = false;
    a.rerender();
    const b = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    setProviders([claudeState(AUTHED)]);
    b.rerender();
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);

    mocks.toastSuccess.mockClear();
    visibleA = true;
    a.rerender();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();

    setProviders([claudeState(UNAUTH)]);
    a.rerender();
    expect(mocks.toastError).toHaveBeenCalledTimes(2);
    setProviders([claudeState(AUTHED)]);
    a.rerender();
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    a.unmount();
    b.unmount();
  });

  it("starts a new local notice after recovery while selected on Work", () => {
    setProviders([claudeState(UNAUTH)]);
    const props: { profileId: string | null } = { profileId: null };
    const { rerender } = renderHook(
      ({ profileId }: { profileId: string | null }) =>
        useProviderReauthGate("claude", profileId, true, "authoritative"),
      { initialProps: props },
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);

    setProviders([
      claudeStateWithProfiles([
        profile("ambient", "ambient", "Terminal account", "unauthenticated"),
        profile("work-uuid", "managed", "Work", "unauthenticated"),
      ]),
    ]);
    rerender({ profileId: "work-uuid" });
    setProviders([
      claudeStateWithProfiles([
        profile("ambient", "ambient", "Terminal account", "authenticated"),
        profile("work-uuid", "managed", "Work", "unauthenticated"),
      ]),
    ]);
    rerender({ profileId: "work-uuid" });
    expect(mocks.toastSuccess).not.toHaveBeenCalled();

    setProviders([
      claudeStateWithProfiles([
        profile("ambient", "ambient", "Terminal account", "unauthenticated"),
        profile("work-uuid", "managed", "Work", "unauthenticated"),
      ]),
    ]);
    rerender({ profileId: "work-uuid" });
    rerender({ profileId: null });
    expect(mocks.toastError).toHaveBeenCalledTimes(2);
    setProviders([claudeState(AUTHED)]);
    rerender({ profileId: null });
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
  });

  it("remembers recovery from the cache while no chat is mounted and reports a later sign-out", () => {
    setProviders([claudeState(UNAUTH)]);
    const first = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    first.unmount();

    setProviders([claudeState(AUTHED)]);
    setProviders([claudeState(UNAUTH)]);
    const returned = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledTimes(2);
    setProviders([claudeState(AUTHED)]);
    returned.rerender();
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
  });

  it("treats a recreated cache query under the same key as a new sign-out", () => {
    setProviders([claudeState(UNAUTH)]);
    const view = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    setProviders(undefined);
    view.rerender();
    setProviders([claudeState(UNAUTH)]);
    view.rerender();
    expect(mocks.toastError).toHaveBeenCalledTimes(2);
  });

  it("does not announce local recovery from another computer's list", () => {
    setProviders([claudeState(UNAUTH)]);
    const { rerender } = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );

    mocks.entryHash = "host-1:computer-2";
    setProviders([claudeState(AUTHED)]);
    rerender();

    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("does not phantom-fire the success toast through a transient unknown", () => {
    setProviders([claudeState(UNAUTH)]);
    const { rerender } = renderHook(
      () => useProviderReauthGate("claude", null, true, "authoritative"),
      {},
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    // A token paste makes the host re-probe, emitting a transient `unknown`
    // before the verdict; the success toast must wait for `authenticated`.
    setProviders([claudeState(UNKNOWN)]);
    rerender();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    setProviders([claudeState(AUTHED)]);
    rerender();
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
  });

  it("stays inert when the composer is inactive", () => {
    setProviders([claudeState(UNAUTH)]);
    const { result } = renderHook(
      () => useProviderReauthGate("claude", null, false, "authoritative"),
      {},
    );
    expect(result.current.signedOut).toBe(false);
  });

  describe("convergence window (provider summary lags the ambient profile row)", () => {
    it("blocks send when the ambient profile row is definitively unauthenticated even though the provider-level summary is still unavailable", () => {
      // Regression for the send-gate finding: the picker already reads both
      // sources and degrades, but the gate used to read only `state.auth`
      // (still `unavailable`, not yet converged) and left Send enabled.
      setProviders([
        {
          ...claudeState(UNAVAILABLE),
          profiles: [
            profile(
              "ambient",
              "ambient",
              "Terminal account",
              "unauthenticated",
            ),
            profile("work-uuid", "managed", "Work", "authenticated"),
          ],
        },
      ]);
      const { result } = renderHook(
        () => useProviderReauthGate("claude", null, true, "authoritative"),
        {},
      );
      expect(result.current.signedOut).toBe(true);
      expect(result.current.reason).toBe("provider_unauthenticated");
    });

    it("does NOT block a healthy managed profile under the same lagging-summary state", () => {
      // Same provider state as above, but the composer's committed profile is
      // the healthy managed row - the broadened ambient predicate must not
      // leak into the profileId !== null branch.
      setProviders([
        {
          ...claudeState(UNAVAILABLE),
          profiles: [
            profile(
              "ambient",
              "ambient",
              "Terminal account",
              "unauthenticated",
            ),
            profile("work-uuid", "managed", "Work", "authenticated"),
          ],
        },
      ]);
      const { result } = renderHook(
        () =>
          useProviderReauthGate("claude", "work-uuid", true, "authoritative"),
        {},
      );
      expect(result.current.signedOut).toBe(false);
      expect(result.current.reason).toBeNull();
    });

    it("tracks the ambient profile row for the reconnect edge, not just the provider-level summary", () => {
      // Starts signed out via the ambient row while the provider-level
      // summary lags at `unavailable`.
      setProviders([
        {
          ...claudeState(UNAVAILABLE),
          profiles: [
            profile(
              "ambient",
              "ambient",
              "Terminal account",
              "unauthenticated",
            ),
          ],
        },
      ]);
      const { result, rerender } = renderHook(
        () => useProviderReauthGate("claude", null, true, "authoritative"),
        {},
      );
      expect(result.current.signedOut).toBe(true);

      // Reconnect lands on the ambient row first; the provider-level summary
      // is STILL `unavailable`.
      setProviders([
        {
          ...claudeState(UNAVAILABLE),
          profiles: [
            profile("ambient", "ambient", "Terminal account", "authenticated"),
          ],
        },
      ]);
      rerender();
      expect(result.current.signedOut).toBe(false);
      expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    });
  });

  describe("per-profile reasons", () => {
    it("flags profile_missing when the committed profileId isn't among active profiles (removed/tombstoned/seeded-stale)", () => {
      setProviders([
        claudeStateWithProfiles([
          profile("ambient", "ambient", "Terminal account", "authenticated"),
          profile("work-uuid", "managed", "Work", "authenticated"),
        ]),
      ]);
      const { result } = renderHook(
        () =>
          useProviderReauthGate(
            "claude",
            "removed-profile-uuid",
            true,
            "authoritative",
          ),
        {},
      );
      expect(result.current.signedOut).toBe(true);
      expect(result.current.reason).toBe("profile_missing");
      expect(result.current.profileLabel).toBeNull();
    });

    it("flags profile_unauthenticated when the matched profile's own auth is signed out", () => {
      setProviders([
        claudeStateWithProfiles([
          profile("ambient", "ambient", "Terminal account", "authenticated"),
          profile("work-uuid", "managed", "Work", "unauthenticated"),
        ]),
      ]);
      const { result } = renderHook(
        () =>
          useProviderReauthGate("claude", "work-uuid", true, "authoritative"),
        {},
      );
      expect(result.current.signedOut).toBe(true);
      expect(result.current.reason).toBe("profile_unauthenticated");
      expect(result.current.profileLabel).toBe("Work");
    });

    it("does NOT block send for a healthy managed profile just because ambient is signed out", () => {
      // The provider-level `auth` (ambient's own probe) is unauthenticated, but
      // the composer's committed profile is a DIFFERENT, healthy managed one -
      // the gate must read that profile's own status, not the provider-level one.
      setProviders([
        {
          ...claudeState(UNAUTH),
          profiles: [
            profile(
              "ambient",
              "ambient",
              "Terminal account",
              "unauthenticated",
            ),
            profile("work-uuid", "managed", "Work", "authenticated"),
          ],
        },
      ]);
      const { result } = renderHook(
        () =>
          useProviderReauthGate("claude", "work-uuid", true, "authoritative"),
        {},
      );
      expect(result.current.signedOut).toBe(false);
      expect(result.current.reason).toBeNull();
    });

    it("stays inert for a non-null profileId while providers.list hasn't settled yet (unsettled - never false-positives an undetermined profile)", () => {
      setProviders(undefined);
      const { result } = renderHook(
        () =>
          useProviderReauthGate(
            "claude",
            "some-profile-uuid",
            true,
            "authoritative",
          ),
        {},
      );
      expect(result.current.signedOut).toBe(false);
      expect(result.current.reason).toBeNull();
    });

    it("ticket 07 round 2: blocks send for a non-null profileId once providers.list SETTLES on no profiles for this provider (flag off / old host) - a settled empty list means 'no support', not 'unknown'", () => {
      // `claudeState` defaults `profiles: []` - the provider HAS responded,
      // just with no multi-profile support (old host, or a new host with the
      // flag off / an unsupported provider). Preserving the pin here would
      // silently run the account on ambient while the chat artifact still
      // claimed the managed profile - this must block send and offer the
      // confirm-first ambient fallback instead (never a silent switch).
      setProviders([claudeState(AUTHED)]);
      const { result } = renderHook(
        () =>
          useProviderReauthGate(
            "claude",
            "some-profile-uuid",
            true,
            "authoritative",
          ),
        {},
      );
      expect(result.current.signedOut).toBe(true);
      expect(result.current.reason).toBe("profile_missing");
      expect(result.current.profileLabel).toBeNull();
    });

    it("never toasts for a profile-specific reason (only the ambient provider_unauthenticated toast fires)", () => {
      setProviders([
        claudeStateWithProfiles([
          profile("ambient", "ambient", "Terminal account", "authenticated"),
          profile("work-uuid", "managed", "Work", "unauthenticated"),
        ]),
      ]);
      renderHook(
        () =>
          useProviderReauthGate("claude", "work-uuid", true, "authoritative"),
        {},
      );
      expect(mocks.toastError).not.toHaveBeenCalled();
    });
  });

  describe("authoritative gates ONLY profile_missing, never profile_unauthenticated", () => {
    it("a non-authoritative selection whose pin EXISTS but is itself unauthenticated still shows the banner and blocks send", () => {
      // Prong 2 (`useComposerToolbarStore`'s seed validation) already nulls
      // out a non-existent fallback pin before it ever reaches this gate, so
      // a non-authoritative `profileId` that still resolves to a real row
      // here is a CONFIRMED-EXISTING profile, not a guess. Suppressing this
      // would silently let a turn dispatch on a signed-out profile and only
      // surface the banner after it failed host-side mid-send.
      setProviders([
        claudeStateWithProfiles([
          profile("ambient", "ambient", "Terminal account", "authenticated"),
          profile("work-uuid", "managed", "Work", "unauthenticated"),
        ]),
      ]);
      const { result } = renderHook(
        () => useProviderReauthGate("claude", "work-uuid", true, "fallback"),
        {},
      );
      expect(result.current.signedOut).toBe(true);
      expect(result.current.reason).toBe("profile_unauthenticated");
      expect(result.current.profileLabel).toBe("Work");
    });

    it("sibling control: a non-authoritative selection whose pin is settled-ABSENT stays silent (profile_missing is the one reason authoritative gates)", () => {
      setProviders([
        claudeStateWithProfiles([
          profile("ambient", "ambient", "Terminal account", "authenticated"),
          profile("work-uuid", "managed", "Work", "authenticated"),
        ]),
      ]);
      const { result } = renderHook(
        () =>
          useProviderReauthGate(
            "claude",
            "removed-profile-uuid",
            true,
            "fallback",
          ),
        {},
      );
      expect(result.current.signedOut).toBe(false);
      expect(result.current.reason).toBeNull();
    });
  });
});
