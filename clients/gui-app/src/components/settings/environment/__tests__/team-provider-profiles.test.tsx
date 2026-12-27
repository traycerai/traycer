import "./team-provider-profiles-test-support";
import { teamOpenLink } from "./team-provider-profiles-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  mountPersonalProvidersThroughBoundary,
  hostIdsOf,
  mountVerifiedTeamProvidersPage,
  poolSource,
  teamProfileRecord,
  teamProfileRecordsBody,
  teamProfileRecordHttpBoundary,
  registerBorrowableRemoteSession,
  setTeamPageHostDirectoryAvailability,
  teamLoginStartedAnswer,
  type TeamStartLoginWireAnswer,
  type TeamAwaitLoginWireAnswer,
  type TeamProfileRecordWireRow,
} from "./team-configuration-test-support";
import {
  negotiateMethods,
  reachableHost,
  WINDOW_HOST_ID,
} from "./mcp-skills-test-support";
import {
  profile,
  teamProfile,
  teamProviderProfile,
  profileTriggerName,
  openProfileMenu,
  handlers,
  claudeLoginProviderRow,
  personalClaudeSignInHandlers,
} from "./team-providers-test-support";

afterEach(() => {
  vi.useRealTimers();
});

const DESKTOP_HOST = { hostId: "host-a", hostLabel: "Desktop" };
const STUDIO_HOST = { hostId: "host-b", hostLabel: "Studio" };

async function signInFromAddProfile(): Promise<void> {
  await userEvent.click(
    await screen.findByRole("button", { name: "Add a profile" }),
  );
  // The dialog is replaced once the computer's provider list admits it, so
  // each attempt reads the dialog that is open now.
  const signIn = await waitFor(() =>
    within(screen.getByRole("dialog", { name: "Add a profile" })).getByRole(
      "button",
      { name: "Sign in" },
    ),
  );
  await userEvent.click(signIn);
}

describe("EnvironmentProviderSource profiles", () => {
  it("reads only team records through the real boundary and verified app session", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-signed-in",
          harnessId: "claude",
          name: "Team signed in",
          readerLabel: "live",
          kind: "oauth_code",
        }),
        teamProfileRecord({
          profileId: "team-needs-sign-in",
          harnessId: "claude",
          name: "Team needs sign-in",
          readerLabel: "needs-sign-in",
          kind: "oauth_code",
        }),
        teamProfileRecord({
          profileId: "team-waiting",
          harnessId: "claude",
          name: "Team waiting",
          readerLabel: "waiting",
          kind: "oauth_code",
        }),
        teamProfileRecord({
          profileId: "team-api-key",
          harnessId: "claude",
          name: "Team API key",
          readerLabel: "live",
          kind: "api_key",
        }),
        teamProfileRecord({
          profileId: "future-provider-only",
          harnessId: "future-provider",
          name: "Future provider only",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    const harness = mountTeamPageThroughBoundary(
      "editor",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
      },
      "providers",
    );
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    admitCurrentUserToTeamWindow();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const trigger = await screen.findByRole("button", {
      name: "Claude Code profile: Team signed in",
    });
    expect(screen.getByText("Signed in")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a profile" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Manage" })).toBeTruthy();

    await userEvent.click(trigger);
    expect(screen.getByText("Team needs sign-in")).toBeTruthy();
    expect(screen.getByText("Needs a sign-in")).toBeTruthy();
    expect(screen.getByText("Team waiting")).toBeTruthy();
    expect(screen.getByText("Not ready yet")).toBeTruthy();
    expect(screen.getByText("Team API key")).toBeTruthy();
    expect(screen.queryByText("Future provider only")).toBeNull();
    await userEvent.click(
      screen.getByRole("menuitem", { name: /Team waiting/ }),
    );
    expect(screen.getByText("Not ready yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: /Claude Code profile: Team waiting/ }),
    );
    await userEvent.click(
      screen.getByRole("menuitem", { name: /Team needs sign-in/ }),
    );
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();

    const profileReads = teamProfileRecordHttpBoundary.calls.filter((call) =>
      call.url.endsWith("/api/v3/environments/env-a/profile-records"),
    );
    expect(profileReads).toEqual([
      {
        url: "http://localhost:5005/api/v3/environments/env-a/profile-records",
        method: "GET",
        hasBearerAuthorization: true,
        body: null,
      },
    ]);
    expect(
      harness.messenger.calls.filter(
        (call) => call.method === "environment.providers.list",
      ),
    ).toEqual([]);
  });

  it("keeps legacy profile rows when the broker disables shared records", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: { enabled: false },
    };
    const harness = mountTeamPageThroughBoundary(
      "editor",
      {
        ...handlers(() => [profile(true, 4)]),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
      },
      "providers",
    );
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    admitCurrentUserToTeamWindow();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByRole("button", {
        name: profileTriggerName("Work", false),
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a profile" })).toBeNull();
    expect(
      teamProfileRecordHttpBoundary.calls.filter((call) =>
        call.url.endsWith("/api/v3/environments/env-a/profile-records"),
      ),
    ).toHaveLength(1);
  });

  it("retries a failed team profile read through the real boundary", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 500,
      body: { enabled: false },
    };
    const harness = mountTeamPageThroughBoundary(
      "editor",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
      },
      "providers",
    );
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    admitCurrentUserToTeamWindow();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByText(PROVIDER_STATE_UNREADABLE_COPY),
    ).toBeTruthy();
    const unreadable = screen.getByText(PROVIDER_STATE_UNREADABLE_COPY);
    const readFailureLine = unreadable.closest('[role="status"]');
    expect(readFailureLine).not.toBeNull();
    if (!(readFailureLine instanceof HTMLElement))
      throw new Error("expected the provider read status line");
    const retry = within(readFailureLine).getByRole("button", {
      name: "Retry",
    });
    expect(
      teamProfileRecordHttpBoundary.calls.filter((call) =>
        call.url.endsWith("/api/v3/environments/env-a/profile-records"),
      ),
    ).toHaveLength(1);

    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-read-recovered",
          harnessId: "claude",
          name: "Team read recovered",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    await userEvent.click(retry);
    expect(
      await screen.findByRole("button", {
        name: "Claude Code profile: Team read recovered",
      }),
    ).toBeTruthy();
    expect(
      teamProfileRecordHttpBoundary.calls.filter((call) =>
        call.url.endsWith("/api/v3/environments/env-a/profile-records"),
      ),
    ).toHaveLength(2);
  });

  it("keeps the negotiated 10.11 computer provider path separate from team profile reads", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: { enabled: false },
    };
    negotiateMethods({ "providers.list": { major: 10, minor: 11 } });
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      {
        ...handlers(() => [profile(true, 4)]),
        "environment.host.list": () => ({
          hosts: [{ ...reachableHost, hostId: WINDOW_HOST_ID }],
        }),
        "providers.list": () => ({
          providers: [
            {
              ...claudeLoginProviderRow(),
              profiles: [
                teamProviderProfile({
                  profileId: "computer-profile",
                  label: "Computer profile",
                  authStatus: "authenticated",
                  personNotice: null,
                  apiKeyConfigured: false,
                }),
              ],
            },
          ],
          native: null,
        }),
      },
      { "providers.list": { major: 10, minor: 11 } },
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByRole("button", {
        name: profileTriggerName("Work", false),
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Computer profile")).toBeNull();
    expect(harness.paramsOf("providers.list")).toEqual([]);
    expect(
      harness.messenger.calls.filter(
        (call) => call.method === "environment.providers.list",
      ),
    ).toEqual([]);
  });

  it("keeps the empty synced state and Add affordance for an editor", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([]),
    };
    const harness = mountTeamPageThroughBoundary(
      "editor",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
      },
      "providers",
    );
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    admitCurrentUserToTeamWindow();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("No profiles yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a profile" })).toBeTruthy();
    expect(
      teamProfileRecordHttpBoundary.calls.filter((call) =>
        call.url.endsWith("/api/v3/environments/env-a/profile-records"),
      ),
    ).toHaveLength(1);
  });

  it("keeps Personal Providers on its existing rows, reading records only for its key field", async () => {
    const harness = mountPersonalProvidersThroughBoundary({
      ...handlers(() => [profile(true, 4)]),
    });
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    render(
      <PersonalPageFrame section="providers">
        <ProvidersSettingsPanel />
      </PersonalPageFrame>,
      { wrapper: harness.Wrapper },
    );

    expect(
      await screen.findByRole("button", {
        name: profileTriggerName("Work", false),
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a profile" })).toBeTruthy();
    await waitFor(() => {
      expect(
        teamProfileRecordHttpBoundary.calls.filter((call) =>
          call.url.includes("/profile-records"),
        ),
      ).toHaveLength(1);
    });
  });

  it("keeps a Personal add attempt on its named computer while its directory row returns", async () => {
    const hostId = STUDIO_HOST.hostId;
    const startResolution: {
      resolve: ((answer: TeamStartLoginWireAnswer) => void) | null;
    } = { resolve: null };
    const startAnswer = new Promise<TeamStartLoginWireAnswer>((resolve) => {
      startResolution.resolve = resolve;
    });
    let awaitCount = 0;
    const harness = mountPersonalProvidersThroughBoundary(
      personalClaudeSignInHandlers([STUDIO_HOST], {
        "providers.startLogin": () => startAnswer,
        "providers.awaitLogin": (): Promise<TeamAwaitLoginWireAnswer> => {
          awaitCount += 1;
          return new Promise(() => {});
        },
      }),
    );
    registerBorrowableRemoteSession(hostId);
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    render(
      <PersonalPageFrame section="providers">
        <ProvidersSettingsPanel />
      </PersonalPageFrame>,
      { wrapper: harness.Wrapper },
    );

    await signInFromAddProfile();
    await waitFor(() => {
      expect(hostIdsOf(harness, "providers.startLogin")).toEqual([hostId]);
    });

    setTeamPageHostDirectoryAvailability(hostId, false);
    vi.useFakeTimers();
    if (startResolution.resolve === null)
      throw new Error("startLogin did not begin");
    startResolution.resolve(teamLoginStartedAnswer());
    await act(async () => {
      await Promise.resolve();
    });
    expect(teamOpenLink).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Add a profile" })).toBeTruthy();
    expect(awaitCount).toBe(0);
    expect(hostIdsOf(harness, "providers.awaitLogin")).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_001);
    });
    expect(hostIdsOf(harness, "providers.awaitLogin")).toEqual([]);
    expect(awaitCount).toBe(0);

    setTeamPageHostDirectoryAvailability(hostId, true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_001);
    });
    expect(hostIdsOf(harness, "providers.awaitLogin")).toEqual([hostId]);
    expect(hostIdsOf(harness, "providers.startLogin")).toEqual([hostId]);
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1);
  });

  it("signs a Personal profile in on the computer the page reads, and on the other once the page switches", async () => {
    const harness = mountPersonalProvidersThroughBoundary(
      personalClaudeSignInHandlers([DESKTOP_HOST, STUDIO_HOST], {
        "providers.startLogin": () => teamLoginStartedAnswer(),
      }),
    );
    registerBorrowableRemoteSession(DESKTOP_HOST.hostId);
    registerBorrowableRemoteSession(STUDIO_HOST.hostId);
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: DESKTOP_HOST.hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: STUDIO_HOST.hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      readyComputers: [DESKTOP_HOST.hostId],
    });
    expect(authority.snapshot().effectiveHostId).toBe(DESKTOP_HOST.hostId);
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    render(
      <PersonalPageFrame section="providers">
        <ProvidersSettingsPanel />
      </PersonalPageFrame>,
      { wrapper: harness.Wrapper },
    );

    await screen.findByRole("button", { name: "Add a profile" });
    await signInFromAddProfile();
    await waitFor(() => {
      expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
        DESKTOP_HOST.hostId,
      ]);
    });

    await userEvent.keyboard("{Escape}");
    act(() => {
      authority.goCold(DESKTOP_HOST.hostId);
      authority.connectComputer(STUDIO_HOST.hostId);
      authority.finishReturnDamping();
    });
    expect(authority.snapshot().effectiveHostId).toBe(STUDIO_HOST.hostId);
    await signInFromAddProfile();
    await waitFor(() => {
      expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
        DESKTOP_HOST.hostId,
        STUDIO_HOST.hostId,
      ]);
    });
  });

  it("keeps a team's picker on the account it first showed when an account arrives ahead of it, and forgets it once an answered read has none", async () => {
    const record = (profileId: string, name: string) =>
      teamProfileRecord({
        profileId,
        harnessId: "claude",
        name,
        readerLabel: "live",
        kind: "oauth_code",
      });
    const company = record("7e7f75f1-8360-43ac-80e3-37369fb74b15", "Company");
    const pranshu = record("89b17a8a-58b7-4554-9dfc-d14a997ac7b6", "Pranshu");
    const arrival = record("04d1acb2-97d2-442f-9ef6-260f1ddbe0f1", "Arrival");
    const listRecords = (records: readonly TeamProfileRecordWireRow[]) => {
      teamProfileRecordHttpBoundary.list = {
        status: 200,
        body: teamProfileRecordsBody(records),
      };
    };
    listRecords([company, pranshu]);
    const harness = mountTeamPageThroughBoundary(
      "editor",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
      },
      "providers",
    );
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    admitCurrentUserToTeamWindow();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Claude Code profile: Company" });

    listRecords([arrival, company, pranshu]);
    await harness.queryClient.invalidateQueries();
    await userEvent.click(
      screen.getByRole("button", { name: "Claude Code profile: Company" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: /^Arrival/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Claude Code profile: Company" }),
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");

    listRecords([]);
    await harness.queryClient.invalidateQueries();
    expect(await screen.findByText("No profiles yet")).toBeTruthy();
    listRecords([arrival, company]);
    await harness.queryClient.invalidateQueries();
    expect(
      await screen.findByRole("button", {
        name: "Claude Code profile: Arrival",
      }),
    ).toBeTruthy();
  });

  it("keeps Personal's picker on the account it first showed when an account arrives ahead of it in the list, until that account is gone", async () => {
    const personalProfile = (key: string, name: string) =>
      teamProfile({
        key,
        name,
        revision: 1,
        enabled: true,
        accountIdentity: null,
      });
    const company = personalProfile("claude:7e7f75f1", "Company");
    const pranshu = personalProfile("claude:89b17a8a", "Pranshu");
    const arrival = personalProfile("claude:04d1acb2", "Arrival");
    let current = [company, pranshu];
    const harness = mountPersonalProvidersThroughBoundary({
      ...handlers(() => current),
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    expect(
      await screen.findByRole("button", {
        name: profileTriggerName("Company", false),
      }),
    ).toBeTruthy();

    current = [arrival, company, pranshu];
    await harness.queryClient.invalidateQueries();
    openProfileMenu(profileTriggerName("Company", false));
    expect(
      await screen.findByRole("menuitem", { name: /^Arrival/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: profileTriggerName("Company", false),
      }),
    ).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    current = [arrival, pranshu];
    await harness.queryClient.invalidateQueries();
    expect(
      await screen.findByRole("button", {
        name: profileTriggerName("Arrival", false),
      }),
    ).toBeTruthy();
  });
});
