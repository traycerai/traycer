/**
 * Use the real hook, cluster and ledger to detect a retry that loses its
 * target in flight and schedules itself again on failure. Fixed targets
 * would hide that transition. Allow one retry per failure episode.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Popover } from "@/components/ui/popover";
import type { RateLimitUnavailableReason } from "@traycer/protocol/host";
import type { ProviderRateLimitTanstackOptions } from "@/hooks/host/provider-rate-limit-query-options";
import type { ConfiguredRateLimitProvider } from "@/hooks/rate-limits/use-configured-rate-limit-providers";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import type { RateLimitProfileSelection } from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";
import type { ProviderRateLimitEnvelope } from "@/lib/rate-limits/rate-limit-envelope";
import {
  buildProviderRateLimitEnvelopeFromSnapshot,
  NO_EPISODE,
} from "@/lib/rate-limits/rate-limit-envelope";
import {
  EPHEMERAL_RATE_LIMIT_POLL_INTERVAL_MS,
  TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS,
} from "@/lib/rate-limits/rate-limit-timing";
import {
  pruneScheduledTransientReads,
  rateLimitAccountLedgerKey,
  scheduledTransientReadOwed,
} from "@/lib/rate-limits/rate-limit-read-ledger";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

interface QueryDouble {
  readonly data: ProviderRateLimitEnvelope | undefined;
  readonly isError: boolean;
}

interface RateLimitProviderInventory {
  readonly answered: boolean;
  readonly providers: ReadonlyArray<ConfiguredRateLimitProvider>;
}

interface MockState {
  results: Map<string, QueryDouble>;
  reading: Set<string>;
  /** What the HOST says it has, which a display list is not. */
  inventory: RateLimitProviderInventory;
  collect: Mock<(scope: unknown, target: unknown) => Promise<void>>;
  fetch: Mock<
    (
      scope: unknown,
      target: unknown,
      opts: { readonly force: boolean },
    ) => Promise<void>
  >;
}

const mocks = vi.hoisted<MockState>(() => ({
  results: new Map(),
  reading: new Set(),
  inventory: { answered: false, providers: [] },
  collect: vi.fn((): Promise<void> => Promise.resolve()),
  fetch: vi.fn((): Promise<void> => Promise.resolve()),
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => null,
  useHostRuntimeClient: () => null,
}));

function hostQueriesDouble(args: {
  readonly requests: ReadonlyArray<{
    readonly params: {
      readonly providerId: RateLimitProviderId;
      readonly profileId: string | null;
    };
  }>;
  readonly options: ProviderRateLimitTanstackOptions;
}) {
  return args.requests.map((request) => {
    const key = `${request.params.providerId}:${request.params.profileId ?? ""}`;
    const result = mocks.results.get(key) ?? {
      data: undefined,
      isError: false,
    };
    return {
      isFetching: mocks.reading.has(key),
      errorUpdateCount: result.isError ? 1 : 0,
      ...result,
    };
  });
}

vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: hostQueriesDouble,
  useHostQueriesWithResponseMap: hostQueriesDouble,
}));

// What the host says it has, which is the only thing that ends an entry's
// life. Deliberately not the list a row hands the cluster: that one is the
// display projection, which can be narrower than the host's account inventory.
vi.mock(
  "@/hooks/rate-limits/use-configured-rate-limit-providers",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/rate-limits/use-configured-rate-limit-providers")
      >();
    return {
      ...actual,
      useRateLimitAccountInventory: () => mocks.inventory,
    };
  },
);

vi.mock("@/hooks/rate-limits/use-provider-rate-limit-fetch-scope", () => ({
  useProviderRateLimitFetchScope: () => ({ hostId: HOST_ID }),
}));

vi.mock(
  "@/lib/rate-limits/provider-rate-limit-fetch",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/rate-limits/provider-rate-limit-fetch")
      >();
    return {
      ...actual,
      fetchProviderRateLimits: mocks.fetch,
      collectProviderRateLimits: mocks.collect,
    };
  },
);

import { StatusBarRateLimitCluster } from "@/components/layout/status-bar/status-bar-rate-limit-cluster";
import { invalidateAfterModelProviderMutation } from "@/hooks/providers/model-provider-invalidations";

const HOST_ID = "host-a";

const PROFILE_SELECTION: RateLimitProfileSelection = {
  shownProfiles: {},
  lastProfileByHarness: {},
};

const CODEX: ConfiguredRateLimitProvider = {
  providerId: "codex",
  profiles: [],
  lane: "ephemeralProcess",
  fetchEligibility: { ambient: true, managedProfiles: true },
};

/** A second account the host has, so a list without Codex is still a list. */
const GROK: ConfiguredRateLimitProvider = {
  providerId: "grok",
  profiles: [],
  lane: "ephemeralProcess",
  fetchEligibility: { ambient: true, managedProfiles: true },
};

function managedProfile(profileId: string): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind: "managed",
    authType: "oauth",
    label: profileId,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

/**
 * Two OpenCode accounts on the host. One account answering
 * `rate_limits_not_available` must leave the provider and its sibling account
 * in the display list, even when that account has no usage row.
 */
const OPENCODE: ConfiguredRateLimitProvider = {
  providerId: "opencode",
  profiles: [managedProfile("work"), managedProfile("personal")],
  lane: "httpFetch",
  fetchEligibility: { ambient: true, managedProfiles: true },
};

const OPENCODE_AMBIENT: ConfiguredRateLimitProvider = {
  providerId: "opencode",
  profiles: [],
  lane: "httpFetch",
  fetchEligibility: { ambient: true, managedProfiles: true },
};

const WORK_SELECTION: RateLimitProfileSelection = {
  shownProfiles: { opencode: ["work"] },
  lastProfileByHarness: {},
};

function transientEnvelope(
  reason: RateLimitUnavailableReason,
): ProviderRateLimitEnvelope {
  // Through the production builder, because the episode stamp it carries is
  // what decides whether a re-read is owed, and `previous` is what a run of
  // failures carries it over from.
  return buildProviderRateLimitEnvelopeFromSnapshot(
    mocks.results.get("codex:")?.data,
    { provider: "codex", available: false, reason },
    Date.now(),
  );
}

/** How many reads asked the host to pass its floors, which only a person may. */
function forcedReads(): number {
  return mocks.fetch.mock.calls.filter((call) => call[2].force).length;
}

function reading(envelope: ProviderRateLimitEnvelope): void {
  mocks.results.set("codex:", { data: envelope, isError: false });
}

function tree(
  queryClient: QueryClient,
  providers: ReadonlyArray<ConfiguredRateLimitProvider>,
): ReactNode {
  return treeFor(queryClient, providers, PROFILE_SELECTION);
}

function treeFor(
  queryClient: QueryClient,
  providers: ReadonlyArray<ConfiguredRateLimitProvider>,
  profileSelection: RateLimitProfileSelection,
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Popover>
          <StatusBarRateLimitCluster
            hostId={HOST_ID}
            providers={providers}
            profileSelection={profileSelection}
            editing={false}
          />
        </Popover>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.results = new Map();
  mocks.reading = new Set();
  mocks.inventory = { answered: true, providers: [CODEX, GROK] };
  pruneScheduledTransientReads(HOST_ID, new Set());
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  pruneScheduledTransientReads(HOST_ID, new Set());
  window.localStorage.clear();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

describe("a transient account's scheduled re-read", () => {
  it("happens once per episode, through the read it schedules and the failure after it", () => {
    reading(transientEnvelope("timeout"));
    const queryClient = newQueryClient();
    const view = render(tree(queryClient, [CODEX]));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    // Only collection reaches the host unforced just after a local write.
    // Forced reads are reserved for user gestures.
    expect(mocks.collect).toHaveBeenCalledTimes(1);
    expect(forcedReads()).toBe(0);

    mocks.reading.add("codex:");
    act(() => {
      view.rerender(tree(queryClient, [CODEX]));
    });
    // Another timeout leaves the same episode spent.
    mocks.reading.delete("codex:");
    reading(transientEnvelope("timeout"));
    act(() => {
      view.rerender(tree(queryClient, [CODEX]));
    });
    act(() => {
      vi.advanceTimersByTime(EPHEMERAL_RATE_LIMIT_POLL_INTERVAL_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);
  });

  it("comes back for the next episode, on an answer that landed with the strip gone", () => {
    reading(transientEnvelope("timeout"));
    const queryClient = newQueryClient();
    const view = render(tree(queryClient, [CODEX]));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);

    // An authoritative background answer between failures ends the episode
    // even when the strip is hidden throughout.
    view.unmount();
    reading(transientEnvelope("cli_not_found"));
    reading(transientEnvelope("timeout"));

    render(tree(queryClient, [CODEX]));
    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(2);

    act(() => {
      vi.advanceTimersByTime(EPHEMERAL_RATE_LIMIT_POLL_INTERVAL_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(2);
    expect(forcedReads()).toBe(0);
  });

  it("gives a run of failures its own delay when the run before it ended between commits", () => {
    reading(transientEnvelope("timeout"));
    const queryClient = newQueryClient();
    const view = render(tree(queryClient, [CODEX]));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS - 1_000);
    });
    // React can batch an answer with a later failure. The episode changes
    // even if only the failure renders.
    reading(transientEnvelope("cli_not_found"));
    reading(transientEnvelope("timeout"));
    act(() => {
      view.rerender(tree(queryClient, [CODEX]));
    });

    // A stale timer would spend the new retry at the old deadline.
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(mocks.collect).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS - 1_000);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);
  });

  it("gives the next run its own read even when the clock is corrected backwards", () => {
    const answeredAt = Date.now();
    reading(transientEnvelope("cli_not_found"));
    reading(transientEnvelope("timeout"));
    const queryClient = newQueryClient();
    const view = render(tree(queryClient, [CODEX]));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);

    // A clock correction can repeat timestamps across distinct episodes.
    // Using time as the key would suppress the second episode’s retry.
    view.unmount();
    vi.setSystemTime(answeredAt);
    reading(transientEnvelope("cli_not_found"));
    reading(transientEnvelope("timeout"));

    render(tree(queryClient, [CODEX]));
    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(2);
  });

  it("stays spent when the provider is hidden and shown again", () => {
    reading(transientEnvelope("timeout"));
    const queryClient = newQueryClient();
    render(tree(queryClient, [CODEX]));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);

    // Toggling visibility cannot start a new failure episode.
    act(() => {
      useLayoutStore.getState().setArrangement({
        ...useLayoutStore.getState().arrangement,
        hiddenProviders: ["codex"],
      });
    });
    act(() => {
      useLayoutStore.getState().setArrangement({
        ...useLayoutStore.getState().arrangement,
        hiddenProviders: [],
      });
    });
    act(() => {
      vi.advanceTimersByTime(EPHEMERAL_RATE_LIMIT_POLL_INTERVAL_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);
  });

  it("stays spent across a hide and a show with nothing answered in between", () => {
    reading(transientEnvelope("timeout"));
    const queryClient = newQueryClient();
    const view = render(tree(queryClient, [CODEX]));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);

    // Remounting with the same failure must not rearm the timer.
    view.unmount();
    render(tree(queryClient, [CODEX]));
    act(() => {
      vi.advanceTimersByTime(EPHEMERAL_RATE_LIMIT_POLL_INTERVAL_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);
  });

  it("keeps the spent episode of an account whose provider left the display list", () => {
    // Remove OpenCode from the display list only. The host still lists
    // both accounts, so the work account keeps its spent retry.
    const key = rateLimitAccountLedgerKey(HOST_ID, "opencode", "work");
    mocks.inventory = { answered: true, providers: [OPENCODE, CODEX] };
    mocks.results.set("opencode:work", {
      data: buildProviderRateLimitEnvelopeFromSnapshot(
        undefined,
        { provider: "opencode", available: false, reason: "timeout" },
        Date.now(),
      ),
      isError: false,
    });
    const episode =
      mocks.results.get("opencode:work")?.data?.episode ?? NO_EPISODE;
    const queryClient = newQueryClient();
    const view = render(treeFor(queryClient, [OPENCODE], WORK_SELECTION));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);

    act(() => {
      view.rerender(treeFor(queryClient, [CODEX], WORK_SELECTION));
    });
    expect(scheduledTransientReadOwed(key, episode)).toBe(false);

    act(() => {
      view.rerender(treeFor(queryClient, [OPENCODE], WORK_SELECTION));
    });
    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);
  });

  it("owes the credential after a change its own read, with no envelope on either side", async () => {
    // Both transport failures use NO_EPISODE. Reset the spent retry when
    // the credential changes because neither failure has an envelope.
    const key = rateLimitAccountLedgerKey(HOST_ID, "opencode", null);
    mocks.inventory = { answered: true, providers: [OPENCODE_AMBIENT] };
    mocks.results.set("opencode:", { data: undefined, isError: true });
    const queryClient = newQueryClient();
    const view = render(tree(queryClient, [OPENCODE_AMBIENT]));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);
    expect(scheduledTransientReadOwed(key, NO_EPISODE)).toBe(false);
    // Render after the read to retire its timer before changing credentials.
    act(() => {
      view.rerender(tree(queryClient, [OPENCODE_AMBIENT]));
    });

    // Awaited, because the reset is what this row is about and it lands after
    // the cancellations the mutation starts with.
    await act(async () => {
      await invalidateAfterModelProviderMutation({
        queryClient,
        hostId: HOST_ID,
        providerId: "opencode",
      });
    });

    // The mutation resets this account's query, so its observer notifies and
    // the strip renders; with the queries doubled here, that is this rerender.
    act(() => {
      view.rerender(tree(queryClient, [OPENCODE_AMBIENT]));
    });
    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(2);
  });

  it("keeps no entry for an account the host no longer has", () => {
    reading(transientEnvelope("timeout"));
    const queryClient = newQueryClient();
    const view = render(tree(queryClient, [CODEX]));

    act(() => {
      vi.advanceTimersByTime(TRANSIENT_RATE_LIMIT_RETRY_DELAY_MS);
    });
    expect(mocks.collect).toHaveBeenCalledTimes(1);

    // An answered inventory can confirm removal and release the ledger
    // entry. A pending inventory cannot.
    const episode = mocks.results.get("codex:")?.data?.episode ?? NO_EPISODE;
    mocks.inventory = { answered: true, providers: [GROK] };
    act(() => {
      view.rerender(tree(queryClient, [GROK]));
    });
    expect(
      scheduledTransientReadOwed(
        rateLimitAccountLedgerKey(HOST_ID, "codex", null),
        episode,
      ),
    ).toBe(true);
  });
});
