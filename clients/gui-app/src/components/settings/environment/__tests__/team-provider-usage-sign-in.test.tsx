import "./team-provider-profiles-test-support";
import type { EnvironmentHostRecordV12 } from "@traycer/protocol/host/environment/contracts";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentHostListResponseV12 } from "@traycer/protocol/host/environment/contracts";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { TeamProviders } from "@/components/settings/environment/team-providers";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  teamLoginStartedAnswer,
  teamAwaitLoginSignInRequestAnswer,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  teamProfileRecordsBodyWithHistory,
  type TeamBoundaryPageHarness,
  type TeamPageRole,
} from "./team-configuration-test-support";
import { negotiateMethods, reachableHost } from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
  teamProviderProfile,
} from "./team-providers-test-support";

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
  useProvidersFocusStore.setState(useProvidersFocusStore.getInitialState());
  loginRequests.hostIds.length = 0;
  hostPersonNotice.current = null;
  hostProfileId.current = TEAM_PROFILE_ID;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const hostPersonNotice: { current: "waiting" | null } = { current: null };

/** The id the viewing host lists the profile under, and the plan is linked by. */
const hostProfileId: { current: string } = { current: TEAM_PROFILE_ID };

const listedHosts: { current: readonly EnvironmentHostRecordV12[] } = {
  current: [],
};

async function mountTeamAntigravity(
  role: TeamPageRole,
  hosts: readonly EnvironmentHostRecordV12[],
): Promise<TeamBoundaryPageHarness> {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([TEAM_RECORD]),
  };
  listedHosts.current = hosts;
  const harness = mountTeamPageThroughBoundary(
    role,
    {
      ...handlers(() => []),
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
      "providers.list": () => ({
        providers: [
          {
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
          },
        ],
        native: null,
        offersSignIns: true,
      }),
      "host.getRateLimitUsage": () => ({
        totalTokens: 0,
        remainingTokens: 0,
        providerRateLimits: {
          provider: "antigravity" as const,
          available: false as const,
          reason: "not_signed_in" as const,
        },
      }),
      "providers.startLogin": () => teamLoginStartedAnswer(),
      "providers.awaitLogin": () => teamAwaitLoginSignInRequestAnswer(),
    },
    "providers",
  );
  negotiateMethods({
    "host.getRateLimitUsage": { major: 6, minor: 1 },
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 5 },
  });
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  return harness;
}

function armUsageSignInFocus(profileId: string): void {
  useProvidersFocusStore.getState().setProfileFocus({
    harnessId: "antigravity",
    hostId: VIEWING_HOST_ID,
    profileId,
    startSignIn: true,
  });
}

describe("team Providers usage sign-in", () => {
  it("opens the team profile's sign-in from a popover or comparison focus for an editor", async () => {
    const harness = await mountTeamAntigravity("editor", [reachableHost]);
    armUsageSignInFocus(TEAM_PROFILE_ID);
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    const dialog = await screen.findByRole("dialog", {
      name: "Sign in again",
    });
    expect(dialog).toBeTruthy();
    // The request is consumed, so a later visit does not reopen it.
    await waitFor(() => {
      expect(useProvidersFocusStore.getState().focusHarnessId).toBeNull();
    });
  });

  it("opens the same sign-in from the team quota card's line for an editor", async () => {
    const harness = await mountTeamAntigravity("editor", [reachableHost]);
    useProvidersFocusStore.getState().setFocusHarnessId("antigravity");
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: SIGN_IN_LINE }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Sign in again" }),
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
    const harness = await mountTeamAntigravity("editor", [reachableHost]);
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
    useProvidersFocusStore.getState().setFocusHarnessId("antigravity");
    render(<TeamProviders />, { wrapper: harness.Wrapper });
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
    const harness = await mountTeamAntigravity("editor", [reachableHost]);
    useProvidersFocusStore.getState().setFocusHarnessId("antigravity");
    render(<TeamProviders />, { wrapper: harness.Wrapper });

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
    const harness = await mountTeamAntigravity("editor", [reachableHost]);
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: recordWith("waiting"),
    };
    armUsageSignInFocus(TEAM_PROFILE_ID);
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_001);
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
    expect(loginHostIds).toEqual([]);
    // The request is consumed, not held for later.
    expect(useProvidersFocusStore.getState().startSignIn).toBe(false);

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

  it("gives a viewer a disabled quota line and no dialog, for the line and for a focus request", async () => {
    const harness = await mountTeamAntigravity("viewer", [reachableHost]);
    armUsageSignInFocus(TEAM_PROFILE_ID);
    render(<TeamProviders />, { wrapper: harness.Wrapper });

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
    const harness = await mountTeamAntigravity("editor", [
      reachableHost,
      other,
    ]);
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "antigravity",
      hostId: other.hostId,
      profileId: TEAM_PROFILE_ID,
      startSignIn: true,
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByRole("dialog", { name: "Sign in again" }),
    ).toBeTruthy();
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
    const harness = await mountTeamAntigravity("editor", [
      reachableHost,
      offline,
    ]);
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "antigravity",
      hostId: offline.hostId,
      profileId: TEAM_PROFILE_ID,
      startSignIn: true,
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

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
      const harness = await mountTeamAntigravity("editor", hosts);
      armUsageSignInFocus(TEAM_PROFILE_ID);
      render(<TeamProviders />, { wrapper: harness.Wrapper });
      await waitFor(() => {
        expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
      });
      const dialog = await screen.findByRole("dialog", {
        name: "Sign in again",
      });
      return { harness, dialog };
    }

    function expectSameAttempt(
      harness: TeamBoundaryPageHarness,
      dialog: HTMLElement,
    ): void {
      expect(screen.getByRole("dialog", { name: "Sign in again" })).toBe(
        dialog,
      );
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
        expect(
          screen.getAllByText(/as reported by Studio/).length,
        ).toBeGreaterThan(0);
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
  const harness = await mountTeamAntigravity("editor", [reachableHost, target]);
  const key = environmentCloudQuery(
    "environment.host.list",
    { environmentId: "env-a" },
    "user-me",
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
  useProvidersFocusStore.getState().setProfileFocus({
    harnessId: "antigravity",
    hostId: target.hostId,
    profileId: TEAM_PROFILE_ID,
    startSignIn: true,
  });
  // The parent has placed the link on this Team page.
  useProvidersFocusStore.getState().clearFocusHostId();
  render(<TeamProviders />, { wrapper: harness.Wrapper });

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
    await screen.findByRole("dialog", { name: "Sign in again" }),
  ).toBeTruthy();
  expect(loginHostIds).toContain(target.hostId);
  expect(loginHostIds).not.toContain(reachableHost.hostId);
});
