import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { ProviderRateLimits } from "@traycer/protocol/host";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { pinProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import { rateLimitProviderState } from "@/hooks/rate-limits/__tests__/profile-usage-fixtures";
import { hostQueryKeys, providersListQueryKey } from "@/lib/query-keys";
import { observeProfileUsage } from "@/lib/rate-limits/observe-profile-usage";
import {
  usageReadingTakenAt,
  type ProviderRateLimitEnvelope,
} from "@/lib/rate-limits/rate-limit-envelope";
import { envelopeFromRateLimits } from "./rate-limit-envelope-fixtures";

const NOW = 1_800_000_000_000;
const MINUTE_MS = 60_000;

function signIn(
  profileId: string,
  accountId: string,
  status: ProviderProfile["auth"]["status"],
  usageUpdatedAt: number | null,
): ProviderProfile {
  return {
    ...pinProfile({
      profileId,
      label: "Personal",
      kind: "managed",
      enabled: true,
      authStatus: status,
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    }),
    usageUpdatedAt,
    credentialIdentity: {
      kind: "spend-scoped",
      spendScopeKey: {
        providerId: "claude-code",
        accountId,
        organizationId: null,
      },
      provenance: "test",
    },
  };
}

function weekly(usedPercent: number): ProviderRateLimits {
  return {
    provider: "claude-code",
    available: true,
    subscriptionType: "max",
    fiveHour: null,
    sevenDay: { usedPercent, resetsAt: null, durationMinutes: 10_080 },
    sevenDayOpus: null,
    sevenDaySonnet: null,
    modelScoped: [],
    extraUsage: null,
  };
}

function usageKey(hostId: string, profileId: string) {
  return hostQueryKeys.method<HostRpcRegistry, "host.getRateLimitUsage">(
    hostId,
    "host.getRateLimitUsage",
    {
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      providerId: "claude-code",
      profileId,
    },
  );
}

describe("one usage reading per account across computers", () => {
  let queryClient: QueryClient;
  let stopObserving: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    queryClient = new QueryClient();
    stopObserving = observeProfileUsage(queryClient);
  });
  afterEach(() => {
    stopObserving();
    queryClient.clear();
    vi.useRealTimers();
  });

  function lists(hostId: string, profile: ProviderProfile): void {
    queryClient.setQueryData<ProvidersListResponse>(
      providersListQueryKey(hostId),
      {
        native: null,
        providers: [
          {
            ...rateLimitProviderState("claude-code", "authenticated"),
            profiles: [profile],
          },
        ],
      },
    );
  }
  function reads(
    hostId: string,
    profileId: string,
    usage: ProviderRateLimits,
    readAt: number,
  ): void {
    queryClient.setQueryData<ProviderRateLimitEnvelope>(
      usageKey(hostId, profileId),
      envelopeFromRateLimits(usage, readAt),
      { updatedAt: readAt },
    );
  }
  function shown(
    hostId: string,
    profileId: string,
  ): ProviderRateLimitEnvelope | undefined {
    return queryClient.getQueryData<ProviderRateLimitEnvelope>(
      usageKey(hostId, profileId),
    );
  }

  it("shows an account's newest reading on every computer signed in to it", () => {
    lists("linux", signIn("linux-row", "personal", "authenticated", null));
    reads("linux", "linux-row", weekly(97), NOW - 60 * MINUTE_MS);
    reads("mac", "mac-row", weekly(3), NOW);
    lists("mac", signIn("mac-row", "personal", "authenticated", null));

    expect(shown("linux", "linux-row")).toMatchObject({
      latest: weekly(3),
      lastGood: weekly(3),
      lastGoodAt: NOW,
    });
    expect(shown("mac", "mac-row")).toMatchObject({ lastGood: weekly(3) });
  });

  it("never replaces a newer reading with an older one", () => {
    reads("linux", "linux-row", weekly(97), NOW - 60 * MINUTE_MS);
    reads("mac", "mac-row", weekly(3), NOW);
    lists("mac", signIn("mac-row", "personal", "authenticated", null));
    lists("linux", signIn("linux-row", "personal", "authenticated", null));

    expect(shown("mac", "mac-row")).toMatchObject({ lastGood: weekly(3) });
  });

  it("keeps the newer number when a computer answers with one it took long before", () => {
    const mac = signIn("mac-row", "personal", "authenticated", NOW - MINUTE_MS);
    const linux = signIn(
      "linux-row",
      "personal",
      "authenticated",
      NOW - 120 * MINUTE_MS,
    );
    lists("linux", linux);
    reads("mac", "mac-row", weekly(3), NOW - MINUTE_MS);
    lists("mac", mac);
    // The provider refuses Linux a new reading, so it repeats its last one.
    vi.advanceTimersByTime(MINUTE_MS);
    reads("linux", "linux-row", weekly(97), Date.now());
    lists("mac", mac);
    lists("linux", linux);

    expect(shown("linux", "linux-row")).toMatchObject({ lastGood: weekly(3) });

    // A turn there moves the computer's own date and not what it answered.
    vi.advanceTimersByTime(MINUTE_MS);
    lists("linux", { ...linux, usageUpdatedAt: Date.now() });
    expect(shown("mac", "mac-row")).toMatchObject({ lastGood: weekly(3) });
  });

  it("gives a computer listed last the reading another already holds", () => {
    reads("mac", "mac-row", weekly(3), NOW);
    lists("mac", signIn("mac-row", "personal", "authenticated", NOW));
    lists("linux", signIn("linux-row", "personal", "authenticated", null));

    expect(shown("linux", "linux-row")).toMatchObject({ lastGood: weekly(3) });
  });

  it("keeps a computer's fresh reading while its list is still the one from before", () => {
    lists(
      "linux",
      signIn("linux-row", "personal", "authenticated", NOW - 60 * MINUTE_MS),
    );
    reads("mac", "mac-row", weekly(97), NOW - 5 * MINUTE_MS);
    reads("linux", "linux-row", weekly(3), NOW);
    lists(
      "mac",
      signIn("mac-row", "personal", "authenticated", NOW - 5 * MINUTE_MS),
    );

    expect(shown("linux", "linux-row")).toMatchObject({ lastGood: weekly(3) });
  });

  it("dates a shared reading by when its computer took it, not by when it answered", () => {
    lists("linux", signIn("linux-row", "personal", "authenticated", null));
    reads("mac", "mac-row", weekly(3), NOW);
    lists(
      "mac",
      signIn("mac-row", "personal", "authenticated", NOW - MINUTE_MS / 2),
    );

    expect(
      usageReadingTakenAt(shown("linux", "linux-row"), NOW - 60 * MINUTE_MS),
    ).toBe(NOW - MINUTE_MS / 2);
  });

  it("still asks a computer that has not answered itself", () => {
    lists("linux", signIn("linux-row", "personal", "authenticated", null));
    const answeredAt = NOW - 60 * MINUTE_MS;
    reads("linux", "linux-row", weekly(97), answeredAt);
    reads("mac", "mac-row", weekly(3), NOW);
    lists("mac", signIn("mac-row", "personal", "authenticated", null));

    expect(
      queryClient.getQueryState(usageKey("linux", "linux-row"))?.dataUpdatedAt,
    ).toBe(answeredAt);
  });

  it("keeps different accounts and signed-out sign-ins apart", () => {
    lists("linux", signIn("work-row", "work", "authenticated", null));
    lists(
      "windows",
      signIn("windows-row", "personal", "unauthenticated", null),
    );
    reads("linux", "work-row", weekly(40), NOW - MINUTE_MS);
    reads("mac", "mac-row", weekly(3), NOW);
    lists("mac", signIn("mac-row", "personal", "authenticated", null));

    expect(shown("linux", "work-row")).toMatchObject({ lastGood: weekly(40) });
    expect(shown("windows", "windows-row")).toBeUndefined();
  });

  it("does not pass on the reading of a sign-in that moved to another account", () => {
    lists("mac", signIn("mac-row", "personal", "authenticated", null));
    lists("linux", signIn("linux-row", "personal", "authenticated", null));
    reads("mac", "mac-row", weekly(3), NOW - 10 * MINUTE_MS);
    // Read as "work", which the app learns only from the list that follows.
    vi.advanceTimersByTime(MINUTE_MS);
    reads("linux", "linux-row", weekly(80), Date.now());
    lists("mac", signIn("mac-row", "personal", "authenticated", null));
    lists("linux", signIn("linux-row", "work", "authenticated", null));

    expect(shown("mac", "mac-row")).toMatchObject({ lastGood: weekly(3) });
  });

  it("keeps a computer's own reason that it cannot read the account", () => {
    const unreadable: ProviderRateLimits = {
      provider: "claude-code",
      available: false,
      reason: "rate_limits_not_available",
    };
    lists("linux", signIn("linux-row", "personal", "authenticated", null));
    reads("linux", "linux-row", unreadable, NOW - 60 * MINUTE_MS);
    reads("mac", "mac-row", weekly(3), NOW);
    lists("mac", signIn("mac-row", "personal", "authenticated", null));

    expect(shown("linux", "linux-row")).toMatchObject({ latest: unreadable });
  });
});
