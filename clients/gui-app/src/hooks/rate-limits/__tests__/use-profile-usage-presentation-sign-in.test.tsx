import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { profile } from "@/components/chat/composer/__tests__/profile-rate-limit-fixtures";
import type { ProfileUsageComparison } from "@/hooks/rate-limits/use-profile-usage-comparison";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

const mocks = vi.hoisted(() => ({
  comparison: null as ProfileUsageComparison | null,
  openSettings: vi.fn(),
  binding: "personal" as "local" | "personal" | "team" | "unresolved",
}));

vi.mock("@/hooks/rate-limits/use-profile-usage-comparison", () => ({
  useProfileUsageComparison: () => mocks.comparison,
}));
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  useHostEnvironmentBindings: () => ({
    ownSettingsHostIds: mocks.binding === "local" ? ["run-host"] : [],
    byHostId:
      mocks.binding === "personal" || mocks.binding === "team"
        ? new Map([["run-host", { explicit: mocks.binding === "team" }]])
        : new Map(),
  }),
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: mocks.openSettings }),
}));

import { useProfileUsagePresentation } from "@/hooks/rate-limits/use-profile-usage-presentation";

const RUN_HOST = "run-host";

function managed(overrides: Partial<ProviderProfile>): ProviderProfile {
  return {
    ...profile({
      profileId: "work",
      kind: "managed",
      label: "Work",
      rateLimitStatus: "unknown",
      rateLimitLimitedScopes: null,
      authenticated: true,
    }),
    ...overrides,
  };
}

function comparisonOf(
  profileIds: ReadonlyArray<string | null>,
  reason: "not_signed_in" | "cli_not_found",
): ProfileUsageComparison {
  return {
    hostId: RUN_HOST,
    isReady: true,
    entries: new Map(
      profileIds.map((profileId) => [
        profileId,
        {
          profileId,
          providerId: "antigravity",
          detail: {
            kind: "unavailable",
            usage: { provider: "antigravity", available: false, reason },
          },
          fetchEligible: true,
          refreshStatus: "idle",
          refresh: () => Promise.resolve(),
          ensureFresh: () => Promise.resolve(),
        },
      ]),
    ),
  };
}

function presentationFor(profiles: ReadonlyArray<ProviderProfile>) {
  return renderHook(() =>
    useProfileUsagePresentation({
      runTargetHostId: RUN_HOST,
      providerId: "antigravity",
      profiles,
    }),
  ).result.current;
}

describe("useProfileUsagePresentation Antigravity sign-in", () => {
  beforeEach(() => {
    mocks.openSettings.mockReset();
    mocks.binding = "personal";
    useProvidersFocusStore.setState(useProvidersFocusStore.getInitialState());
    useSettingsHostScopeStore.setState(
      useSettingsHostScopeStore.getInitialState(),
    );
  });
  afterEach(cleanup);

  it("routes the sign-in line to the run host's Profiles tab for that profile", () => {
    mocks.comparison = comparisonOf(["personal", "work"], "not_signed_in");
    const presentation = presentationFor([
      managed({ profileId: "personal", label: "Personal" }),
      managed({}),
    ]);

    const entry = presentation.entries.get("work");
    expect(entry?.requiresSignIn).toBe(true);
    expect(entry?.onSignIn).toBeDefined();
    expect(mocks.openSettings).not.toHaveBeenCalled();
    act(() => entry?.onSignIn?.());

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "antigravity",
      focusHostId: RUN_HOST,
      focusTargetHostId: RUN_HOST,
      focusProfileId: "work",
      focusTab: "usage",
      startSignIn: true,
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(RUN_HOST);
    expect(mocks.openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "providers" }),
    );
  });

  it.each([
    ["waiting", { personNotice: "waiting", presence: { kind: "no-home" } }],
    ["unreadable", { readability: { kind: "unreadable", reason: "damaged" } }],
    [
      "disconnecting",
      { presence: { kind: "revoking", cause: "signed-out-by-person" } },
    ],
  ] as const)("offers no sign-in for a %s profile", (_name, overrides) => {
    mocks.comparison = comparisonOf(["work"], "not_signed_in");
    const presentation = presentationFor([managed(overrides)]);

    expect(presentation.entries.get("work")?.onSignIn).toBeUndefined();
  });

  it.each([
    ["local", true],
    ["personal", true],
    ["team", false],
    ["unresolved", false],
  ] as const)(
    "offers ambient sign-in for %s only when supported",
    (binding, allowed) => {
      mocks.binding = binding;
      mocks.comparison = comparisonOf([null], "not_signed_in");
      const ambient = profile({
        profileId: "ambient",
        kind: "ambient",
        label: "Terminal",
        rateLimitStatus: "unknown",
        rateLimitLimitedScopes: null,
        authenticated: true,
      });
      const entry = presentationFor([ambient]).entries.get(null);
      expect(entry?.requiresSignIn).toBe(true);
      expect(entry?.onSignIn !== undefined).toBe(allowed);
    },
  );

  it("offers no sign-in for any other unavailable reason", () => {
    mocks.comparison = comparisonOf(["work"], "cli_not_found");
    const presentation = presentationFor([managed({})]);

    expect(presentation.entries.get("work")?.requiresSignIn).not.toBe(true);
    expect(presentation.entries.get("work")?.onSignIn).toBeUndefined();
  });
});
