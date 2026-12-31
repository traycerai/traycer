import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import "./team-provider-profiles-test-support";
import type { ReactNode } from "react";
import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import type { EnvironmentHostRecordV12 } from "@traycer/protocol/host/environment/contracts";
import type {
  ProviderLocalSignIn,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentHostListResponseV12 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  requireTeamHostBinding,
  teamLoginStartedAnswer,
  teamAwaitLoginSignInRequestAnswer,
  type TeamStartLoginWireAnswer,
  configurationItem,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  teamProfileRecordsBodyWithHistory,
  deferTeamProfileRecordAnswer,
  hostIdsOf,
  registerBorrowableRemoteSession,
  TEAM_TEST_VIEWER,
  type TeamBoundaryPageHarness,
  type TeamPageRole,
} from "./team-configuration-test-support";
import {
  negotiateMethods,
  negotiateMethodsOn,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
  teamProviderProfile,
} from "./team-providers-test-support";

vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate: async () => {} }),
}));

// The real dialog, with the host it was asked to sign in on recorded.
const loginRequests = vi.hoisted((): { hostIds: Array<string | null> } => ({
  hostIds: [],
}));
vi.mock("./../team-profile-login-dialog", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../team-profile-login-dialog")>();
  return {
    ...actual,
    TeamProfileLoginDialog: (
      props: Parameters<typeof actual.TeamProfileLoginDialog>[0],
    ) => {
      loginRequests.hostIds.push(props.targetHostId);
      return actual.TeamProfileLoginDialog(props);
    },
  };
});
const loginHostIds = loginRequests.hostIds;

const VIEWING_HOST_ID = reachableHost.hostId;
const TEAM_PROFILE_ID = "agy-team";
const SIGN_IN_LINE = "Sign in to see usage";
/** The viewing host's own id for an account the team records under another. */
const HOST_LOCAL_PROFILE_ID = "00000000-0000-4000-8000-000000000601";
const ALIASED_RECORD_ID = "00000000-0000-4000-8000-000000000602";
const OTHER_COMPUTER_ID = "a3d5e7f9-1b2c-4d6e-8f90-5a4b3c2d1e0f";

const TEAM_RECORD = teamProfileRecord({
  profileId: TEAM_PROFILE_ID,
  harnessId: "antigravity",
  name: "Team Antigravity",
  readerLabel: "live",
  kind: "oauth_code",
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  useSettingsHostScopeStore.setState({ providerRequest: null });
  loginRequests.hostIds.length = 0;
  hostPersonNotice.current = null;
  hostProfileId.current = TEAM_PROFILE_ID;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function ViewingHostProbe(): ReactNode {
  const { viewingHost } = useTeamViewingHost();
  return (
    <span data-testid="test-viewing-host-probe">
      {viewingHost?.hostId ?? ""}
    </span>
  );
}

const hostPersonNotice: { current: "waiting" | null } = { current: null };

/** The id the viewing host lists the profile under, and the plan is linked by. */
const hostProfileId: { current: string } = { current: TEAM_PROFILE_ID };

const listedHosts: { current: readonly EnvironmentHostRecordV12[] } = {
  current: [],
};

function seedLocalSignInProfileRecords(harness: TeamBoundaryPageHarness): void {
  const queryKey = cloudProviderKeyKeys.records(
    "team-test-user",
    harness.auth.getIdentityGeneration(),
    "env-a",
  );
  harness.queryClient.setQueryDefaults(queryKey, { staleTime: Infinity });
  harness.queryClient.setQueryData<EnvironmentProfileRecords>(queryKey, {
    profileSyncEnabled: true,
    environmentRevision: null,
    providers: [
      {
        providerId: "antigravity",
        profiles: [
          teamProviderProfile({
            profileId: TEAM_PROFILE_ID,
            label: "Team Antigravity",
            authStatus: "authenticated",
            personNotice: null,
            apiKeyConfigured: false,
          }),
        ],
      },
    ],
    removedProfiles: [],
    providerKeys: [],
    accountAliases: [],
  });
}

function providerReportForHost(
  harness: TeamBoundaryPageHarness,
  hostId: string,
): ProvidersListResponse | undefined {
  return harness.queryClient
    .getQueriesData<ProvidersListResponse>({
      queryKey: ["host", hostId, "providers.list"],
    })
    .map(([, report]) => report)
    .find((report) => report !== undefined);
}

async function mountTeamAntigravity(
  role: TeamPageRole,
  hosts: readonly EnvironmentHostRecordV12[],
  options: {
    readonly providerStateForComputer?: (
      hostId: string,
      state: ProvidersListResponse["providers"][number],
    ) => ProvidersListResponse["providers"][number];
    readonly configurationItems?: Parameters<typeof handlers>[0];
    readonly startLoginAnswer?: () =>
      | TeamStartLoginWireAnswer
      | Promise<TeamStartLoginWireAnswer>;
  },
): Promise<TeamBoundaryPageHarness> {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([TEAM_RECORD]),
  };
  listedHosts.current = hosts;
  const harnessRef: { current: TeamBoundaryPageHarness | undefined } = {
    current: undefined,
  };
  const harness = mountTeamPageThroughBoundary(
    role,
    {
      ...handlers(options.configurationItems ?? (() => [])),
      "environment.host.list": () => ({ hosts: [...listedHosts.current] }),
      "environment.plans.list": () => ({
        plans: [
          {
            profileId: hostProfileId.current,
            harness: "antigravity",
            status: "linked" as const,
            linkedBy: { name: "Ada", you: false },
          },
        ],
      }),
      "providers.list": () => {
        const hostId =
          harnessRef.current === undefined
            ? undefined
            : hostIdsOf(harnessRef.current, "providers.list").at(-1);
        if (hostId === undefined) {
          throw new Error("providers.list request has no recorded host");
        }
        const state: ProvidersListResponse["providers"][number] = {
          ...claudeLoginProviderRow(),
          providerId: "antigravity" as const,
          usageReporting: true,
          profiles: [
            teamProviderProfile({
              profileId: hostProfileId.current,
              label: "Team Antigravity",
              authStatus: "authenticated",
              personNotice: hostPersonNotice.current,
              apiKeyConfigured: false,
            }),
          ],
        };
        return {
          providers: [
            options.providerStateForComputer?.(hostId, state) ?? state,
          ],
          native: null,
          offersSignIns: true,
        };
      },
      "host.getRateLimitUsage": () => ({
        totalTokens: 0,
        remainingTokens: 0,
        providerRateLimits: {
          provider: "antigravity" as const,
          available: false as const,
          reason: "not_signed_in" as const,
        },
      }),
      "providers.startLogin":
        options.startLoginAnswer ?? (() => teamLoginStartedAnswer()),
      "providers.awaitLogin": () => teamAwaitLoginSignInRequestAnswer(),
    },
    "providers",
  );
  const providerMethodVersions = {
    "providers.list": { major: 10, minor: 20 },
    "host.getRateLimitUsage": { major: 6, minor: 1 },
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 5 },
    "providers.setProfileEnabled": { major: 1, minor: 1 },
  } as const;
  negotiateMethods(providerMethodVersions);
  for (const host of hosts) {
    negotiateMethodsOn(host.hostId, providerMethodVersions);
    if (host.reachable) {
      registerBorrowableRemoteSession(host.hostId);
    }
  }
  harnessRef.current = harness;
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  return harness;
}

function studioLocalProfile(): ProviderProfile {
  return {
    ...teamProviderProfile({
      profileId: "ambient",
      label: "Local Antigravity",
      authStatus: "authenticated",
      personNotice: null,
      apiKeyConfigured: false,
    }),
    kind: "ambient",
    identity: {
      email: "local@example.com",
      tier: null,
      accountUuid: null,
    },
  };
}

function armUsageSignInFocus(profileId: string): void {
  armSignInFocus(VIEWING_HOST_ID, profileId);
}

function armSignInFocus(hostId: string, profileId: string): void {
  useSettingsScopeStore.getState().open("providers");
  useSettingsHostScopeStore.setState({
    providerRequest: {
      harnessId: "antigravity",
      hostId,
      profileId,
      startSignIn: true,
    },
  });
}

/** Asks for a computer's own sign-in, as a chat's Sign in does. */
function requestLocalSignIn(hostId: string): void {
  act(() => armSignInFocus(hostId, AMBIENT_PROFILE_ID_SENTINEL));
}

describe("team Providers usage sign-in", () => {
  it("folds the same local sign-in into its profile from both computers", async () => {
    const hosts: EnvironmentHostRecordV12[] = [
      { ...reachableHost, hostLabel: "traycer" },
      { ...reachableHost, hostId: "host-b", hostLabel: "Studio" },
    ];
    const harness = await mountTeamAntigravity("editor", hosts, {
      configurationItems: () => [
        configurationItem({
          kind: "managed_profile",
          key: `antigravity:${TEAM_PROFILE_ID}`,
          value: {
            name: "Team Antigravity",
            color: null,
            harnessId: "antigravity",
            accountIdentity: null,
            needsLink: false,
            enabled: true,
          },
          revision: 1,
        }),
      ],
      providerStateForComputer: (_hostId, state) => ({
        ...state,
        profiles: state.profiles.map((profile) => ({
          ...profile,
          environmentProfileId: TEAM_PROFILE_ID,
          terminalOnThisComputer: true,
        })),
        localSignIn: {
          status: "signed-in",
          needsSignIn: false,
        },
      }),
    });
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: VIEWING_HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: "host-b",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      readyComputers: [VIEWING_HOST_ID],
    });
    expect(authority.snapshot().effectiveHostId).toBe(VIEWING_HOST_ID);
    seedLocalSignInProfileRecords(harness);
    render(
      <>
        <ViewingHostProbe />
        <EnvironmentProviderSource />
      </>,
      { wrapper: harness.Wrapper },
    );

    const profileTrigger = await screen.findByRole("button", {
      name: "Antigravity profile: Team Antigravity",
    });
    await userEvent.click(profileTrigger);
    expect(
      await screen.findByText("Also the local sign-in on Studio and traycer", {
        selector: "p",
      }),
    ).toBeTruthy();
    const profileMenu = screen.getByRole("menu");
    expect(
      within(profileMenu).queryByRole("group", { name: "Local sign-ins" }),
    ).toBeNull();
    expect(hostIdsOf(harness, "providers.list")).toEqual(
      expect.arrayContaining([VIEWING_HOST_ID, "host-b"]),
    );
    for (const hostId of [VIEWING_HOST_ID, "host-b"]) {
      const report = providerReportForHost(harness, hostId);
      expect(report?.providers[0]?.profiles[0]).toMatchObject({
        environmentProfileId: TEAM_PROFILE_ID,
        terminalOnThisComputer: true,
      });
      expect(report?.providers[0]?.localSignIn?.status).toBe("signed-in");
    }
    expect(harness.paramsOf("providers.list")).toContainEqual({
      native: null,
      expectedEnvironmentId: "env-a",
    });

    await userEvent.click(profileTrigger);
    const listReadCount = harness.paramsOf("providers.list").length;
    act(() => {
      authority.goCold(VIEWING_HOST_ID);
      authority.connectComputer("host-b");
      authority.finishReturnDamping();
    });
    expect(authority.snapshot().effectiveHostId).toBe("host-b");
    await waitFor(() => {
      expect(screen.getByTestId("test-viewing-host-probe").textContent).toBe(
        "host-b",
      );
    });
    expect(
      screen.queryByRole("combobox", { name: "Change reporting host" }),
    ).toBeNull();
    expect(screen.queryByText(/as reported by/)).toBeNull();
    expect(harness.paramsOf("providers.list")).toHaveLength(listReadCount);
    await userEvent.click(profileTrigger);
    expect(
      await screen.findByText("Also the local sign-in on Studio and traycer", {
        selector: "p",
      }),
    ).toBeTruthy();
  });

  it("lists no computer's own sign-in, and signs in on the computer a request names", async () => {
    const hosts: EnvironmentHostRecordV12[] = [
      { ...reachableHost, hostLabel: "traycer" },
      { ...reachableHost, hostId: "host-b", hostLabel: "Studio" },
    ];
    const hostEnabled = new Map([
      [reachableHost.hostId, true],
      ["host-b", true],
    ]);
    const harness = await mountTeamAntigravity("editor", hosts, {
      providerStateForComputer: (hostId, state) => {
        const reported: ProvidersListResponse["providers"][number] =
          hostId === "host-b"
            ? {
                ...state,
                loginCapability: {
                  oauthArgs: [],
                  token: state.loginCapability?.token ?? null,
                  codePaste: state.loginCapability?.codePaste ?? null,
                  terminalLogin: state.loginCapability?.terminalLogin ?? null,
                  remoteSafe: {},
                  selfOpensBrowser:
                    state.loginCapability?.selfOpensBrowser ?? null,
                },
                localSignIn: { status: "signed-out", needsSignIn: true },
              }
            : {
                ...state,
                profiles: [
                  ...state.profiles,
                  {
                    ...teamProviderProfile({
                      profileId: "ambient-agy",
                      label: "Local Antigravity",
                      authStatus: "authenticated",
                      personNotice: null,
                      apiKeyConfigured: false,
                    }),
                    kind: "ambient",
                    identity: {
                      email: "local@example.com",
                      tier: null,
                      accountUuid: null,
                    },
                  },
                ],
                localSignIn: { status: "signed-in", needsSignIn: false },
              };
        return { ...reported, enabled: hostEnabled.get(hostId) ?? true };
      },
    });
    seedLocalSignInProfileRecords(harness);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(
        providerReportForHost(harness, "host-b")?.providers[0],
      ).toMatchObject({
        loginCapability: { oauthArgs: [], remoteSafe: {} },
        localSignIn: { status: "signed-out", needsSignIn: true },
      });
    });
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Antigravity profile: Team Antigravity",
      }),
    );
    const profileMenu = screen.getByRole("menu");
    expect(within(profileMenu).getByText("Team Antigravity")).toBeTruthy();
    expect(screen.queryByText("Local sign-ins")).toBeNull();
    expect(screen.queryByText("local@example.com")).toBeNull();
    expect(screen.queryByText("Not signed in")).toBeNull();
    await userEvent.keyboard("{Escape}");
    requestLocalSignIn("host-b");

    expect(
      await screen.findByRole("dialog", { name: "Sign in on Studio" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    });
    expect(hostIdsOf(harness, "providers.startLogin")).toEqual(["host-b"]);
    expect(harness.paramsOf("providers.startLogin")).toMatchObject([
      {
        providerId: "antigravity",
        target: null,
        profileId: null,
        createProfile: null,
      },
    ]);

    hostEnabled.set("host-b", false);
    await harness.queryClient.refetchQueries({
      queryKey: ["host", "host-b", "providers.list"],
    });
    await waitFor(() => {
      expect(
        providerReportForHost(harness, "host-b")?.providers[0]?.enabled,
      ).toBe(false);
    });
    expect(
      screen.getByRole("dialog", { name: "Sign in on Studio" }),
    ).toBeTruthy();

    hostEnabled.set("host-b", true);
    await harness.queryClient.refetchQueries({
      queryKey: ["host", "host-b", "providers.list"],
    });
    await waitFor(() => {
      expect(
        providerReportForHost(harness, "host-b")?.providers[0]?.enabled,
      ).toBe(true);
    });
    expect(
      screen.getByRole("dialog", { name: "Sign in on Studio" }),
    ).toBeTruthy();
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    expect(hostIdsOf(harness, "providers.startLogin")).toEqual(["host-b"]);
  });

  it.each(["disabled", "signed-in"] as const)(
    "does not send a queued first browser sign-in after a newer %s report",
    async (status) => {
      const host = { ...reachableHost, hostId: "host-b", hostLabel: "Studio" };
      let localSignIn: ProviderLocalSignIn = {
        status: "signed-out",
        needsSignIn: true,
      };
      const blocker = Promise.withResolvers<TeamStartLoginWireAnswer>();
      const refused: TeamStartLoginWireAnswer = {
        ...teamLoginStartedAnswer(),
        url: null,
        started: false,
        profileId: null,
        targetRefusal: "not-available-yet",
      };
      const harness = await mountTeamAntigravity("editor", [host], {
        providerStateForComputer: (_hostId, state) => {
          const capability = state.loginCapability;
          if (capability === null)
            throw new Error(
              "Antigravity browser sign-in capability is missing",
            );
          return {
            ...state,
            profiles:
              localSignIn.status === "signed-in" ? [studioLocalProfile()] : [],
            localSignIn,
            loginCapability: { ...capability, oauthArgs: [], remoteSafe: {} },
          };
        },
        startLoginAnswer: () => blocker.promise,
      });
      seedLocalSignInProfileRecords(harness);
      const spine = requireTeamHostBinding().hostClient;
      const studio = spine.createRequesterForHostId(host.hostId);
      const dispatches = vi.spyOn(spine, "requestForWithOptions");
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      const heldStart = studio.request("providers.startLogin", {
        providerId: "antigravity",
        profileId: null,
        holderId: null,
        createProfile: null,
        target: null,
      });
      try {
        await waitFor(() =>
          expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
            host.hostId,
          ]),
        );
        await screen.findByRole("button", {
          name: "Antigravity profile: Team Antigravity",
        });
        requestLocalSignIn(host.hostId);
        const dialog = await screen.findByRole("dialog", {
          name: "Sign in on Studio",
        });
        await waitFor(() => {
          expect(
            dispatches.mock.calls.filter(
              ([entry, method, , options]) =>
                entry?.hostId === host.hostId &&
                method === "providers.startLogin" &&
                options.dispatchSignal !== undefined,
            ),
          ).toHaveLength(1);
        });
        expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
          host.hostId,
        ]);

        localSignIn = {
          status,
          needsSignIn: false,
          ...(status === "disabled"
            ? { disabledProfile: { ...studioLocalProfile(), enabled: false } }
            : {}),
        };
        await act(async () => {
          await harness.queryClient.refetchQueries({
            queryKey: ["host", host.hostId, "providers.list"],
          });
        });
        expect(
          providerReportForHost(harness, host.hostId)?.providers[0]
            ?.localSignIn,
        ).toEqual(localSignIn);

        blocker.resolve(refused);
        await heldStart;
        expect(
          await within(dialog).findByRole("button", { name: "Try again" }),
        ).toBeTruthy();
        expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
          host.hostId,
        ]);
      } finally {
        blocker.resolve(refused);
        await heldStart;
      }
    },
  );

  it("continues an admitted browser start after the report becomes unchecked", async () => {
    const hosts: EnvironmentHostRecordV12[] = [
      { ...reachableHost, hostLabel: "traycer" },
      { ...reachableHost, hostId: "host-b", hostLabel: "Studio" },
    ];
    let needsSignIn = true;
    let startCalls = 0;
    const firstStart = Promise.withResolvers<TeamStartLoginWireAnswer>();
    const pendingStart: TeamStartLoginWireAnswer = {
      ...teamLoginStartedAnswer(),
      url: null,
      started: false,
      profileId: null,
      pending: "starting",
      targetRefusal: null,
    };
    const refusedStart: TeamStartLoginWireAnswer = {
      ...teamLoginStartedAnswer(),
      url: null,
      started: false,
      profileId: null,
      targetRefusal: "not-available-yet",
    };
    const harness = await mountTeamAntigravity("editor", hosts, {
      providerStateForComputer: (hostId, state) => ({
        ...state,
        ...(hostId === "host-b"
          ? {
              loginCapability: {
                oauthArgs: [],
                token: state.loginCapability?.token ?? null,
                codePaste: state.loginCapability?.codePaste ?? null,
                terminalLogin: state.loginCapability?.terminalLogin ?? null,
                remoteSafe: {},
                selfOpensBrowser:
                  state.loginCapability?.selfOpensBrowser ?? null,
              },
              localSignIn: needsSignIn
                ? { status: "signed-out", needsSignIn: true }
                : { status: "unchecked", needsSignIn: false },
            }
          : {}),
      }),
      startLoginAnswer: () => {
        startCalls += 1;
        return startCalls === 1 ? firstStart.promise : refusedStart;
      },
    });
    seedLocalSignInProfileRecords(harness);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: "Antigravity profile: Team Antigravity",
    });
    requestLocalSignIn("host-b");

    const dialog = await screen.findByRole("dialog", {
      name: "Sign in on Studio",
    });
    try {
      await waitFor(() =>
        expect(hostIdsOf(harness, "providers.startLogin")).toEqual(["host-b"]),
      );
      needsSignIn = false;
      await act(async () => {
        await harness.queryClient.refetchQueries({
          queryKey: ["host", "host-b", "providers.list"],
        });
      });
      expect(
        providerReportForHost(harness, "host-b")?.providers[0]?.localSignIn,
      ).toEqual({ status: "unchecked", needsSignIn: false });
    } finally {
      firstStart.resolve(pendingStart);
    }
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(2);
      expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
        "host-b",
        "host-b",
      ]);
    });
    expect(needsSignIn).toBe(false);
    expect(
      within(dialog).getByRole("button", { name: "Try again" }),
    ).toBeDefined();

    const readsBeforeRetry = harness.paramsOf("providers.list").length;
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    await userEvent.click(retry);
    await waitFor(() => {
      expect(harness.paramsOf("providers.list").length).toBeGreaterThan(
        readsBeforeRetry,
      );
      expect(
        within(dialog).getByRole("button", { name: "Try again" }),
      ).not.toBe(retry);
    });
    expect(hostIdsOf(harness, "providers.list").at(-1)).toBe("host-b");
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(2);
  });

  it("requires a fresh signed-out report before retrying an uncovered computer's browser sign-in", async () => {
    const hosts: EnvironmentHostRecordV12[] = [
      { ...reachableHost, hostLabel: "traycer" },
      { ...reachableHost, hostId: "host-b", hostLabel: "Studio" },
    ];
    let needsSignIn = true;
    let startCalls = 0;
    const failedStart: TeamStartLoginWireAnswer = {
      ...teamLoginStartedAnswer(),
      url: null,
      started: false,
      profileId: null,
      targetRefusal: "not-available-yet",
    };
    const harness = await mountTeamAntigravity("editor", hosts, {
      providerStateForComputer: (hostId, state) => ({
        ...state,
        ...(hostId === "host-b"
          ? {
              loginCapability: {
                oauthArgs: [],
                token: state.loginCapability?.token ?? null,
                codePaste: state.loginCapability?.codePaste ?? null,
                terminalLogin: state.loginCapability?.terminalLogin ?? null,
                remoteSafe: {},
                selfOpensBrowser:
                  state.loginCapability?.selfOpensBrowser ?? null,
              },
              localSignIn: needsSignIn
                ? { status: "signed-out", needsSignIn: true }
                : { status: "signed-in", needsSignIn: false },
            }
          : {}),
      }),
      startLoginAnswer: () => {
        startCalls += 1;
        return startCalls === 1 ? failedStart : teamLoginStartedAnswer();
      },
    });
    seedLocalSignInProfileRecords(harness);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: "Antigravity profile: Team Antigravity",
    });
    requestLocalSignIn("host-b");

    const dialog = await screen.findByRole("dialog", {
      name: "Sign in on Studio",
    });
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
      expect(hostIdsOf(harness, "providers.startLogin")).toEqual(["host-b"]);
    });
    expect(
      within(dialog).getByRole("button", { name: "Try again" }),
    ).toBeDefined();

    const readsBeforeRetry = harness.paramsOf("providers.list").length;
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    needsSignIn = false;
    await userEvent.click(retry);
    await waitFor(() => {
      expect(harness.paramsOf("providers.list").length).toBeGreaterThan(
        readsBeforeRetry,
      );
      expect(
        within(dialog).getByRole("button", { name: "Try again" }),
      ).not.toBe(retry);
    });
    expect(hostIdsOf(harness, "providers.list").at(-1)).toBe("host-b");
    expect(harness.paramsOf("providers.list").at(-1)).toEqual({
      native: null,
      expectedEnvironmentId: "env-a",
    });
    expect(needsSignIn).toBe(false);
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    expect(startCalls).toBe(1);

    await act(async () => {
      await harness.queryClient.refetchQueries({
        queryKey: ["host", "host-b", "providers.list"],
      });
    });
    expect(
      providerReportForHost(harness, "host-b")?.providers[0]?.localSignIn,
    ).toEqual({ status: "signed-in", needsSignIn: false });
    needsSignIn = true;
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
        "host-b",
        "host-b",
      ]),
    );
  });

  it("keeps naming a computer under its matching profile, as offline, after transport loss", async () => {
    const hosts: EnvironmentHostRecordV12[] = [
      { ...reachableHost, hostLabel: "traycer" },
      { ...reachableHost, hostId: "host-b", hostLabel: "Studio" },
    ];
    let unavailableHostId: string | null = null;
    const harness = await mountTeamAntigravity("editor", hosts, {
      configurationItems: () => [
        configurationItem({
          kind: "managed_profile",
          key: `antigravity:${TEAM_PROFILE_ID}`,
          value: {
            name: "Team Antigravity",
            color: null,
            harnessId: "antigravity",
            accountIdentity: null,
            needsLink: false,
            enabled: true,
          },
          revision: 1,
        }),
      ],
      providerStateForComputer: (hostId, state) => {
        if (hostId === unavailableHostId) {
          throw new RetryableTransportError({
            replaySafetyFromKey: false,
            code: "RPC_ERROR",
            message: "The relay did not answer.",
            requestId: "req-provider-offline",
            method: "providers.list",
            fatalDetails: null,
          });
        }
        if (hostId !== "host-b") return state;
        return {
          ...state,
          profiles: state.profiles.map((profile) => ({
            ...profile,
            environmentProfileId: TEAM_PROFILE_ID,
            terminalOnThisComputer: true,
          })),
          localSignIn: { status: "signed-in", needsSignIn: false },
        };
      },
    });
    seedLocalSignInProfileRecords(harness);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByText("Also the local sign-in on Studio"),
    ).toBeTruthy();
    unavailableHostId = "host-b";
    await harness.queryClient.refetchQueries({
      queryKey: ["host", "host-b", "providers.list"],
    });

    expect(
      await screen.findByText("Also the local sign-in on Studio (offline)"),
    ).toBeTruthy();
  });

  it("opens the team profile's sign-in from a popover or comparison focus for an editor", async () => {
    const harness = await mountTeamAntigravity("editor", [reachableHost], {});
    armUsageSignInFocus(TEAM_PROFILE_ID);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const dialog = await screen.findByRole("dialog", {
      name: /^Sign in to /,
    });
    expect(dialog).toBeTruthy();
    // The request is consumed, so a later visit does not reopen it.
    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
    });
  });

  it("opens the same sign-in from the team quota card's line for an editor", async () => {
    const harness = await mountTeamAntigravity("editor", [reachableHost], {});
    armSettingsOpenIntent({
      section: "providers",
      hostId: null,
      draft: null,
      tab: null,
      resetToGeneral: false,
      provider: { harnessId: "antigravity" },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: SIGN_IN_LINE }),
    );

    expect(
      await screen.findByRole("dialog", { name: /^Sign in to / }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toMatchObject([
        {
          providerId: "antigravity",
          target: { profileId: TEAM_PROFILE_ID },
        },
      ]);
    });
  });

  /** The page once the records, which alias the host's id to one, have drawn. */
  async function mountWithAliasedHostProfile(sourceScope: string) {
    hostProfileId.current = HOST_LOCAL_PROFILE_ID;
    const harness = await mountTeamAntigravity("editor", [reachableHost], {});
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBodyWithHistory(
        [
          teamProfileRecord({
            profileId: ALIASED_RECORD_ID,
            harnessId: "antigravity",
            name: "Recorded account",
            readerLabel: "live",
            kind: "oauth_code",
          }),
        ],
        {
          removed: [],
          aliases: [
            {
              harnessId: "antigravity",
              sourceScope,
              oldProfileId: HOST_LOCAL_PROFILE_ID,
              profileId: ALIASED_RECORD_ID,
            },
          ],
        },
      ),
    };
    armSettingsOpenIntent({
      section: "providers",
      hostId: null,
      draft: null,
      tab: null,
      resetToGeneral: false,
      provider: { harnessId: "antigravity" },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: "Antigravity profile: Recorded account",
    });
    const line = await screen.findByRole("button", { name: SIGN_IN_LINE });
    return { harness, line };
  }

  it("signs in to the record an environment alias names for the viewing host's id", async () => {
    const { harness, line } = await mountWithAliasedHostProfile("environment");
    expect(line.hasAttribute("disabled")).toBe(false);

    await userEvent.click(line);

    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toMatchObject([
        {
          providerId: "antigravity",
          target: { profileId: ALIASED_RECORD_ID },
        },
      ]);
    });
  });

  it("offers no quota sign-in for the viewing host's id when only another computer's alias names it", async () => {
    const { harness, line } =
      await mountWithAliasedHostProfile(OTHER_COMPUTER_ID);
    expect(line.hasAttribute("disabled")).toBe(true);

    await userEvent.click(line);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
  });

  it("offers no quota sign-in for a profile the viewed host marks waiting", async () => {
    hostPersonNotice.current = "waiting";
    const harness = await mountTeamAntigravity("editor", [reachableHost], {});
    armSettingsOpenIntent({
      section: "providers",
      hostId: null,
      draft: null,
      tab: null,
      resetToGeneral: false,
      provider: { harnessId: "antigravity" },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_001);
    });
    const line = screen.queryByRole("button", { name: SIGN_IN_LINE });
    if (line !== null) {
      expect(line.hasAttribute("disabled")).toBe(true);
      await userEvent.click(line);
    }

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
    expect(loginHostIds).toEqual([]);
  });

  it("consumes a focus sign-in request for a team account that reads waiting, and starts none when its row later turns signed out", async () => {
    const recordWith = (readerLabel: "waiting" | "needs-sign-in") =>
      teamProfileRecordsBody([
        teamProfileRecord({
          profileId: TEAM_PROFILE_ID,
          harnessId: "antigravity",
          name: "Team Antigravity",
          readerLabel,
          kind: "oauth_code",
        }),
      ]);
    const harness = await mountTeamAntigravity("editor", [reachableHost], {});
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: recordWith("waiting"),
    };
    armUsageSignInFocus(TEAM_PROFILE_ID);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_001);
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
    expect(loginHostIds).toEqual([]);
    // The request is consumed, not held for later.
    expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();

    // The records answer again, now signed out: the consumed request must not
    // start anything.
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: recordWith("needs-sign-in"),
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_001);
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
    expect(loginHostIds).toEqual([]);
  });

  it("does not start the held sign-in request after visiting CLI and returning once records settle", async () => {
    const harness = await mountTeamAntigravity("editor", [reachableHost], {});
    const heldRecords = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = heldRecords;
    armUsageSignInFocus(TEAM_PROFILE_ID);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("tab", { name: "Profiles", selected: true });
    expect(teamProfileRecordHttpBoundary.nextListAnswer).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    await screen.findByRole("tab", { name: "CLI & Args", selected: true });
    heldRecords.resolve({
      status: 200,
      body: teamProfileRecordsBody([TEAM_RECORD]),
    });
    await userEvent.click(screen.getByRole("tab", { name: "Profiles" }));
    await screen.findByRole("button", { name: SIGN_IN_LINE });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
  });

  it("starts the held host sign-in once when the named team's account record settles without navigation", async () => {
    const other: EnvironmentHostRecordV12 = {
      ...reachableHost,
      hostId: "host-b",
      hostLabel: "Studio",
    };
    const harness = await mountTeamAntigravity(
      "editor",
      [reachableHost, other],
      {},
    );
    const heldRecords = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = heldRecords;
    const { result } = renderHook(useSystemTabModalActions);
    act(() => {
      result.current.openSettings({
        section: "providers",
        resetToGeneral: false,
        tab: null,
        draft: null,
        hostId: other.hostId,
        provider: {
          harnessId: "antigravity",
          profileId: TEAM_PROFILE_ID,
          startSignIn: true,
        },
        placement: { scopeKey: "team:env-a", hostName: "Studio" },
      });
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("tab", { name: "Profiles", selected: true });
    expect(teamProfileRecordHttpBoundary.nextListAnswer).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
    heldRecords.resolve({
      status: 200,
      body: teamProfileRecordsBody([TEAM_RECORD]),
    });

    await screen.findByRole("dialog", { name: /^Sign in to / });
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    });
    expect(hostIdsOf(harness, "providers.startLogin")).toEqual([other.hostId]);
    expect(harness.paramsOf("providers.startLogin")).toMatchObject([
      {
        providerId: "antigravity",
        target: { profileId: TEAM_PROFILE_ID },
      },
    ]);
  });

  it("gives a viewer a disabled quota line and no dialog, for the line and for a focus request", async () => {
    const harness = await mountTeamAntigravity("viewer", [reachableHost], {});
    armUsageSignInFocus(TEAM_PROFILE_ID);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const line = await screen.findByRole("button", { name: SIGN_IN_LINE });
    expect(line.hasAttribute("disabled")).toBe(true);
    await userEvent.click(line);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_001);
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
  });

  it("selects the host a focus request names and signs in there when that host is eligible", async () => {
    const other: EnvironmentHostRecordV12 = {
      ...reachableHost,
      hostId: "host-b",
      hostLabel: "Studio",
    };
    const harness = await mountTeamAntigravity(
      "editor",
      [reachableHost, other],
      {},
    );
    useSettingsHostScopeStore.setState({
      providerRequest: {
        harnessId: "antigravity",
        hostId: other.hostId,
        profileId: TEAM_PROFILE_ID,
        startSignIn: true,
      },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(hostIdsOf(harness, "providers.list")).toEqual(
        expect.arrayContaining([reachableHost.hostId, "host-b"]),
      );
    });
    expect(
      providerReportForHost(harness, "host-b")?.providers[0]?.profiles[0]
        ?.profileId,
    ).toBe(TEAM_PROFILE_ID);
    expect(
      await screen.findByRole("dialog", { name: /^Sign in to / }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    });
    expect(hostIdsOf(harness, "providers.startLogin")).toEqual([other.hostId]);
    expect(harness.paramsOf("providers.startLogin")).toMatchObject([
      {
        providerId: "antigravity",
        target: { profileId: TEAM_PROFILE_ID },
      },
    ]);
    expect(loginHostIds).toContain(other.hostId);
    expect(loginHostIds).not.toContain(reachableHost.hostId);
  });

  it("starts no sign-in on any other host when the named host is not eligible", async () => {
    const offline: EnvironmentHostRecordV12 = {
      ...reachableHost,
      hostId: "host-b",
      hostLabel: "Studio",
      reachable: false,
    };
    const harness = await mountTeamAntigravity(
      "editor",
      [reachableHost, offline],
      {},
    );
    useSettingsHostScopeStore.setState({
      providerRequest: {
        harnessId: "antigravity",
        hostId: offline.hostId,
        profileId: TEAM_PROFILE_ID,
        startSignIn: true,
      },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    // The page settles on the host it can view, and nothing asks for a login.
    await screen.findByRole("button", { name: SIGN_IN_LINE });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_001);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
    expect(loginHostIds).toEqual([]);
  });

  describe("once the sign-in dialog is open", () => {
    async function openAttempt(hosts: readonly EnvironmentHostRecordV12[]) {
      const harness = await mountTeamAntigravity("editor", hosts, {});
      armUsageSignInFocus(TEAM_PROFILE_ID);
      render(
        <>
          <ViewingHostProbe />
          <EnvironmentProviderSource />
        </>,
        { wrapper: harness.Wrapper },
      );
      await waitFor(() => {
        expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
      });
      const dialog = await screen.findByRole("dialog", {
        name: /^Sign in to /,
      });
      return { harness, dialog };
    }

    function expectSameAttempt(
      harness: TeamBoundaryPageHarness,
      dialog: HTMLElement,
    ): void {
      expect(screen.getByRole("dialog", { name: /^Sign in to / })).toBe(dialog);
      expect(harness.paramsOf("providers.startLogin")).toMatchObject([
        { providerId: "antigravity", target: { profileId: TEAM_PROFILE_ID } },
      ]);
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
      // Every render of the dialog was asked for the host the attempt began on.
      expect(new Set(loginHostIds)).toEqual(new Set([VIEWING_HOST_ID]));
    }

    it("stays the same attempt when the team records refresh fails", async () => {
      const { harness, dialog } = await openAttempt([reachableHost]);

      teamProfileRecordHttpBoundary.list = { status: 500, body: {} };
      await harness.queryClient.refetchQueries({
        queryKey: ["cloud-provider-keys"],
      });
      await waitFor(() => {
        expect(
          harness.queryClient
            .getQueryCache()
            .findAll({ queryKey: ["cloud-provider-keys"] })
            .some((query) => query.state.status === "error"),
        ).toBe(true);
      });

      expectSameAttempt(harness, dialog);
    });

    it("stays the same attempt when the viewing host changes", async () => {
      const other: EnvironmentHostRecordV12 = {
        ...reachableHost,
        hostId: "host-b",
        hostLabel: "Studio",
      };
      const { harness, dialog } = await openAttempt([reachableHost, other]);

      // The host the attempt began on leaves the list, so the page views the other.
      listedHosts.current = [other];
      await harness.queryClient.refetchQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("environment.host.list"),
      });
      await waitFor(() => {
        expect(screen.getByTestId("test-viewing-host-probe").textContent).toBe(
          other.hostId,
        );
      });

      expectSameAttempt(harness, dialog);
    });
  });
});

it("routes the named account after refreshing an older Team host list", async () => {
  const target: EnvironmentHostRecordV12 = {
    ...reachableHost,
    hostId: "host-b",
    hostLabel: "Studio",
  };
  const harness = await mountTeamAntigravity(
    "editor",
    [reachableHost, target],
    {},
  );
  const key = environmentCloudQuery(
    "environment.host.list",
    { environmentId: "env-a" },
    TEAM_TEST_VIEWER,
    [],
  ).queryKey;
  // Keep the prior listing available across the settings page's mounting.
  harness.queryClient.setQueryDefaults(key, { gcTime: 60_000 });
  harness.queryClient.setQueryData(
    key,
    {
      hosts: [reachableHost, { ...target, reachable: false }],
    } satisfies EnvironmentHostListResponseV12,
    { updatedAt: Date.now() - 61_000 },
  );
  useSettingsHostScopeStore.setState({
    providerRequest: {
      harnessId: "antigravity",
      hostId: target.hostId,
      profileId: TEAM_PROFILE_ID,
      startSignIn: true,
    },
  });
  // The parent has placed the link on this environment's Providers page.
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

  // The real host-list observer refreshes the prior listing.
  await waitFor(
    () => {
      expect(
        harness.queryClient
          .getQueryData<EnvironmentHostListResponseV12>(key)
          ?.hosts.find((host) => host.hostId === target.hostId)?.reachable,
      ).toBe(true);
    },
    { timeout: 5000 },
  );
  expect(
    await screen.findByRole("dialog", { name: /^Sign in to / }),
  ).toBeTruthy();
  expect(loginHostIds).toContain(target.hostId);
  expect(loginHostIds).not.toContain(reachableHost.hostId);
});
