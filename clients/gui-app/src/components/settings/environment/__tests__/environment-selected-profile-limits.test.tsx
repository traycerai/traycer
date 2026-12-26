import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ProviderAuthStatus,
  ProviderCliState,
  ProviderId,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  EnvironmentNoProfileRateLimits,
  EnvironmentSelectedProfileLimits,
} from "@/components/settings/environment/environment-selected-profile-limits";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  TeamProviderRecordsContext,
  type TeamProviderRecords,
} from "@/components/settings/environment/team-provider-records";
import { providerComputer } from "./team-providers-test-support";

const redials = vi.hoisted((): { hostIds: string[] } => ({ hostIds: [] }));
vi.mock("@/lib/host/session-connectivity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/session-connectivity")>();
  return {
    ...actual,
    redialHostForRetry: (hostId: string) => redials.hostIds.push(hostId),
  };
});

interface RecordedLimitCard {
  readonly embedded: boolean;
  readonly profileId: string | null;
  readonly canResetCredit: boolean;
  readonly fetchEligible: boolean;
  readonly usageUpdatedAt: number | null;
  readonly onSignIn: (() => void) | null;
}

const reads = vi.hoisted(
  (): {
    providers: ProviderCliState[];
    cards: RecordedLimitCard[];
    bound: boolean;
  } => ({ providers: [], cards: [], bound: true }),
);
vi.mock("@/hooks/environment/team/use-team-viewing-host", () => ({
  useTeamViewingHost: () => ({
    viewingHost: reads.bound ? { hostId: "host-b", hostLabel: "Studio" } : null,
    client: reads.bound ? {} : null,
    hosts: {
      error: null,
      isError: false,
      isPending: false,
      data: { hosts: [] },
      refetch: () => Promise.resolve(),
    },
    selectHost: () => undefined,
    canSelectHost: () => false,
  }),
  canSwitchViewingHost: () => false,
}));
vi.mock("@/components/settings/environment/team-viewing-host-binding", () => ({
  TeamViewingHostBinding: (props: {
    readonly children: ReactNode;
    readonly unavailable: ReactNode;
  }) => (reads.bound ? props.children : props.unavailable),
}));
vi.mock("@/components/settings/environment/team-pick-label", () => ({
  useConfigurationName: () => "Acme",
}));
vi.mock("@/components/settings/panels/provider-rate-limit-section", () => ({
  EmbeddedProviderRateLimitForProvider: (props: {
    readonly profileId: string | null;
    readonly canResetCredit: boolean;
    readonly fetchEligible: boolean;
    readonly usageUpdatedAt: number | null;
    readonly onSignIn?: (() => void) | null;
  }): ReactNode => {
    reads.cards.push({
      embedded: true,
      profileId: props.profileId,
      canResetCredit: props.canResetCredit,
      fetchEligible: props.fetchEligible,
      usageUpdatedAt: props.usageUpdatedAt,
      onSignIn: props.onSignIn ?? null,
    });
    return (
      <div data-testid={`embedded-limits-${props.profileId ?? "ambient"}`} />
    );
  },
  ProviderRateLimitForProvider: (props: {
    readonly profileId: string | null;
    readonly canResetCredit: boolean;
    readonly fetchEligible: boolean;
    readonly usageUpdatedAt: number | null;
    readonly onSignIn?: (() => void) | null;
  }): ReactNode => {
    reads.cards.push({
      embedded: false,
      profileId: props.profileId,
      canResetCredit: props.canResetCredit,
      fetchEligible: props.fetchEligible,
      usageUpdatedAt: props.usageUpdatedAt,
      onSignIn: props.onSignIn ?? null,
    });
    return <div data-testid={`limits-${props.profileId ?? "ambient"}`} />;
  },
}));

const TEAM_POOL: ConfigurationSource = {
  kind: "pool",
  configuration: "team",
  environmentId: "env-a",
  roomId: "room-a",
  providerHandle: "handle-a",
  effectiveRole: "admin",
};

const PERSONAL_POOL: ConfigurationSource = {
  kind: "pool",
  configuration: "personal",
  environmentId: "env-personal",
  roomId: "room-personal",
  providerHandle: "handle-personal",
  effectiveRole: "owner",
};

function profile(
  profileId: string,
  kind: ProviderProfile["kind"],
  status: ProviderAuthStatus,
  usageUpdatedAt: number | null,
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label: profileId,
    auth: { status, badgeText: null, label: null, detail: null },
    identity: null,
    usageUpdatedAt,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
  };
}

function providerRow(
  providerId: ProviderId,
  profiles: ProviderProfile[],
  status: ProviderAuthStatus,
): ProviderCliState {
  return {
    providerId,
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
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles,
    auth: { status, badgeText: null, label: null, detail: null },
    nextRunBinary: {
      kind: "path",
      path: "/usr/local/bin/claude",
      version: "2.1.332",
    },
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
  };
}

function claude(
  profiles: ProviderProfile[],
  status: ProviderAuthStatus,
): ProviderCliState {
  return providerRow("claude-code", profiles, status);
}

function renderSelected(input: {
  readonly source: ConfigurationSource;
  readonly providerId: ProviderId;
  readonly selectedRowKey: string;
  readonly profileRowsById: ReadonlyMap<string, string>;
}): RenderResult {
  const list = { providers: reads.providers, native: null };
  return render(
    <ConfigurationSourceContext.Provider value={input.source}>
      <EnvironmentSelectedProfileLimits
        providerId={input.providerId}
        selectedRowKey={input.selectedRowKey}
        profileRowsById={input.profileRowsById}
        computer={providerComputer("host-b", "Studio", list)}
        onSignInProfile={null}
      />
    </ConfigurationSourceContext.Provider>,
  );
}

beforeEach(() => {
  redials.hostIds = [];
  reads.providers = [];
  reads.cards = [];
  reads.bound = true;
});

afterEach(() => {
  cleanup();
});

describe("EnvironmentSelectedProfileLimits", () => {
  it("renders embedded rate limits only for the selected profile and omits nextRunBinary", () => {
    reads.providers = [
      claude(
        [
          profile("ambient", "ambient", "unauthenticated", null),
          profile("prof-1", "managed", "authenticated", 1_700),
          profile("prof-2", "managed", "authenticated", 2_800),
        ],
        "unauthenticated",
      ),
    ];
    const rowsById = new Map([
      ["prof-1", "claude:prof-1"],
      ["prof-2", "claude:prof-2"],
    ]);
    const view = renderSelected({
      source: PERSONAL_POOL,
      providerId: "claude-code",
      selectedRowKey: "claude:prof-1",
      profileRowsById: rowsById,
    });

    expect(screen.getByTestId("embedded-limits-prof-1")).toBeTruthy();
    expect(screen.queryByTestId("embedded-limits-prof-2")).toBeNull();
    expect(screen.queryByText(/Studio uses:/)).toBeNull();
    expect(reads.cards).toEqual([
      {
        embedded: true,
        profileId: "prof-1",
        canResetCredit: true,
        fetchEligible: true,
        usageUpdatedAt: 1_700,
        onSignIn: null,
      },
    ]);

    view.rerender(
      <ConfigurationSourceContext.Provider value={PERSONAL_POOL}>
        <EnvironmentSelectedProfileLimits
          providerId="claude-code"
          selectedRowKey="claude:prof-2"
          profileRowsById={rowsById}
          computer={providerComputer("host-b", "Studio", {
            providers: reads.providers,
            native: null,
          })}
          onSignInProfile={null}
        />
      </ConfigurationSourceContext.Provider>,
    );

    expect(screen.queryByTestId("embedded-limits-prof-1")).toBeNull();
    expect(screen.getByTestId("embedded-limits-prof-2")).toBeTruthy();
    expect(reads.cards.at(-1)).toEqual({
      embedded: true,
      profileId: "prof-2",
      canResetCredit: true,
      fetchEligible: true,
      usageUpdatedAt: 2_800,
      onSignIn: null,
    });
  });

  it("withholds Codex reset-credit writes for team viewers", () => {
    reads.providers = [
      providerRow(
        "codex",
        [profile("team-codex", "managed", "authenticated", 1_700)],
        "authenticated",
      ),
    ];
    renderSelected({
      source: { ...TEAM_POOL, effectiveRole: "viewer" },
      providerId: "codex",
      selectedRowKey: "team-codex",
      profileRowsById: new Map([["team-codex", "team-codex"]]),
    });

    expect(reads.cards.at(-1)?.canResetCredit).toBe(false);
  });

  it("dispatches the canonical team record id when a synced host copy uses a host-local id", () => {
    const syncedCopy: ProviderProfile = {
      ...profile("host-local-1", "managed", "authenticated", 1_700),
      environmentProfileId: "team-canonical",
    };
    reads.providers = [claude([syncedCopy], "authenticated")];
    const records: TeamProviderRecords = {
      providers: [
        {
          providerId: "claude-code",
          profiles: [
            profile("team-canonical", "managed", "authenticated", null),
          ],
        },
      ],
      removedProfiles: [],
      entryHash: "h1",
      answers: 1,
      failures: 0,
      readPending: false,
      readFetching: false,
      readFailed: false,
      reread: () => Promise.resolve(null),
      current: () => null,
      ask: () => Promise.resolve({ entryHash: "h1", answers: 1, failures: 0 }),
    };
    const onSignIn = vi.fn<(profileId: string, hostId: string) => void>();
    render(
      <ConfigurationSourceContext.Provider value={TEAM_POOL}>
        <TeamProviderRecordsContext.Provider value={records}>
          <EnvironmentSelectedProfileLimits
            providerId="claude-code"
            selectedRowKey="team-canonical"
            profileRowsById={new Map([["team-canonical", "team-canonical"]])}
            computer={providerComputer("host-b", "Studio", {
              providers: reads.providers,
              native: null,
            })}
            onSignInProfile={onSignIn}
          />
        </TeamProviderRecordsContext.Provider>
      </ConfigurationSourceContext.Provider>,
    );

    const action = reads.cards.at(-1)?.onSignIn ?? null;
    expect(action).not.toBeNull();
    action?.();
    expect(onSignIn).toHaveBeenCalledWith("team-canonical", "host-b");
  });

  it("does not fall through to stale limits when a host read errored without a retry callback", () => {
    reads.providers = [
      claude(
        [profile("team-plan", "managed", "authenticated", 1_700)],
        "authenticated",
      ),
    ];
    const computer = providerComputer("host-b", "Studio", {
      providers: reads.providers,
      native: null,
    });
    render(
      <ConfigurationSourceContext.Provider value={TEAM_POOL}>
        <EnvironmentSelectedProfileLimits
          providerId="claude-code"
          selectedRowKey="team-plan"
          profileRowsById={new Map([["team-plan", "team-plan"]])}
          computer={{
            ...computer,
            query: { ...computer.query, isError: true, refetch: null },
          }}
          onSignInProfile={null}
        />
      </ConfigurationSourceContext.Provider>,
    );

    expect(
      screen.getByText("Couldn't read this host's providers."),
    ).toBeTruthy();
    expect(reads.cards).toEqual([]);
  });

  it("draws nothing when the host holds only an unmapped local copy", () => {
    reads.providers = [
      claude(
        [
          profile("ambient", "ambient", "authenticated", null),
          profile("synced-copy", "managed", "authenticated", 1_700),
        ],
        "authenticated",
      ),
    ];
    const { container } = renderSelected({
      source: TEAM_POOL,
      providerId: "claude-code",
      selectedRowKey: "team-plan",
      profileRowsById: new Map([["team-plan", "team-plan"]]),
    });

    expect(reads.cards).toEqual([]);
    expect(container.textContent).toBe("");
  });

  it("draws nothing for a provider without native rate limits", () => {
    reads.providers = [
      providerRow(
        "amp",
        [profile("prof-1", "managed", "authenticated", 1_700)],
        "authenticated",
      ),
    ];
    const { container } = renderSelected({
      source: TEAM_POOL,
      providerId: "amp",
      selectedRowKey: "amp:prof-1",
      profileRowsById: new Map([["prof-1", "amp:prof-1"]]),
    });

    expect(reads.cards).toEqual([]);
    expect(container.textContent).toBe("");
  });

  it("shows the selected offline computer without stale limits or Retry", () => {
    reads.providers = [
      claude(
        [profile("team-plan", "managed", "authenticated", 1_700)],
        "authenticated",
      ),
    ];
    const computer = providerComputer("host-b", "Studio", {
      providers: reads.providers,
      native: null,
    });
    render(
      <ConfigurationSourceContext.Provider value={TEAM_POOL}>
        <EnvironmentSelectedProfileLimits
          providerId="claude-code"
          selectedRowKey="team-plan"
          profileRowsById={new Map([["team-plan", "team-plan"]])}
          computer={{
            ...computer,
            offline: true,
            query: { ...computer.query, refetch: null },
          }}
          onSignInProfile={null}
        />
      </ConfigurationSourceContext.Provider>,
    );

    expect(screen.getByText("Can't reach Studio from here.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(reads.cards).toEqual([]);
  });

  it("keeps the offline Studio notice with a usable Retry after a read failure", async () => {
    reads.providers = [
      claude(
        [profile("team-plan", "managed", "authenticated", 1_700)],
        "authenticated",
      ),
    ];
    const computer = providerComputer("host-b", "Studio", {
      providers: reads.providers,
      native: null,
    });
    const refetch = vi.fn(() => Promise.resolve());
    render(
      <ConfigurationSourceContext.Provider value={TEAM_POOL}>
        <EnvironmentSelectedProfileLimits
          providerId="claude-code"
          selectedRowKey="team-plan"
          profileRowsById={new Map([["team-plan", "team-plan"]])}
          computer={{
            ...computer,
            offline: true,
            query: { ...computer.query, isError: true, refetch },
          }}
          onSignInProfile={null}
        />
      </ConfigurationSourceContext.Provider>,
    );

    expect(screen.getByText("Can't reach Studio from here.")).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry).toHaveProperty("disabled", false);
    expect(reads.cards).toEqual([]);

    fireEvent.click(retry);
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(redials.hostIds).toEqual(["host-b"]);
  });

  it("never reads a host ambient login as a team plan when a team has no profiles", () => {
    reads.providers = [
      claude(
        [profile("ambient", "ambient", "authenticated", null)],
        "authenticated",
      ),
    ];
    const { container } = render(
      <ConfigurationSourceContext.Provider value={TEAM_POOL}>
        <EnvironmentNoProfileRateLimits
          providerId="claude-code"
          personal={false}
          computer={providerComputer("host-b", "Studio", {
            providers: reads.providers,
            native: null,
          })}
        />
      </ConfigurationSourceContext.Provider>,
    );

    expect(reads.cards).toEqual([]);
    expect(container.textContent).toBe("");
  });

  it("keeps the limits card for a computer that is not asking to sign in", () => {
    const openCode: ProvidersListResponse["providers"][number] = {
      ...providerRow("opencode", [], "unknown"),
      localSignIn: { status: "unchecked", needsSignIn: false },
    };
    reads.providers = [openCode];

    render(
      <ConfigurationSourceContext.Provider value={PERSONAL_POOL}>
        <EnvironmentNoProfileRateLimits
          providerId="opencode"
          personal
          computer={providerComputer("host-b", "Studio", {
            providers: [openCode],
            native: null,
          })}
        />
      </ConfigurationSourceContext.Provider>,
    );

    expect(reads.cards).toHaveLength(1);
  });

  it("shows the host-needed notice when no viewing host is bound", () => {
    reads.bound = false;
    render(
      <ConfigurationSourceContext.Provider value={TEAM_POOL}>
        <EnvironmentSelectedProfileLimits
          providerId="claude-code"
          selectedRowKey="team-plan"
          profileRowsById={new Map([["team-plan", "team-plan"]])}
          computer={null}
          onSignInProfile={null}
        />
      </ConfigurationSourceContext.Provider>,
    );

    expect(
      screen.getByText(/Rate limits need a host running Acme\./),
    ).toBeTruthy();
    expect(reads.cards).toEqual([]);
  });
});
