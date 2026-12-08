import "./team-provider-profiles-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import { TeamProviders } from "@/components/settings/environment/team-providers";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  mountPersonalProvidersThroughBoundary,
  mountVerifiedTeamProvidersPage,
  poolSource,
  configurationItem,
  teamProfileRecord,
  teamProfileRecordsBody,
  teamProfileRecordHttpBoundary,
  teamProfileRecordReadCount,
  type TeamProfileRecordWireRow,
} from "./team-configuration-test-support";
import {
  negotiateMethods,
  reachableHost,
  WINDOW_HOST_ID,
} from "./mcp-skills-test-support";
import {
  profile,
  cursorKey,
  teamProfile,
  teamProviderProfile,
  profileTriggerName,
  openProfileMenu,
  profileRowSwitch,
  openProfileEditor,
  handlers,
  claudeLoginProviderRow,
} from "./team-providers-test-support";

describe("TeamProviders profiles", () => {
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
    render(<TeamProviders />, { wrapper: harness.Wrapper });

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
    render(<TeamProviders />, { wrapper: harness.Wrapper });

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
    render(<TeamProviders />, { wrapper: harness.Wrapper });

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
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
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
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByRole("button", {
        name: profileTriggerName("Work", false),
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Computer profile")).toBeNull();
    expect(harness.paramsOf("providers.list")).toEqual([{ native: null }]);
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
    render(<TeamProviders />, { wrapper: harness.Wrapper });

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
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByRole("button", {
        name: profileTriggerName("Work", false),
      }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        teamProfileRecordHttpBoundary.calls.filter((call) =>
          call.url.includes("/profile-records"),
        ),
      ).toHaveLength(1);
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
    render(<TeamProviders />, { wrapper: harness.Wrapper });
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
        mergedInto: key,
        accountIdentity: null,
      });
    const company = personalProfile("claude:7e7f75f1", "Company");
    const pranshu = personalProfile("claude:89b17a8a", "Pranshu");
    const arrival = personalProfile("claude:04d1acb2", "Arrival");
    let current = [company, pranshu];
    const harness = mountPersonalProvidersThroughBoundary({
      ...handlers(() => current),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });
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

  it("shows the existing write-refusal line for an admin colour change through the real boundary", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-color-profile",
          harnessId: "claude",
          name: "Team color profile",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          {
            kind: "managed_profile",
            key: "claude:team-color-profile",
            value: {
              name: "Team color profile",
              color: null,
              harnessId: "claude",
              accountIdentity: null,
              needsLink: false,
              enabled: true,
            },
            revision: 1,
          },
        ],
      },
    };
    teamProfileRecordHttpBoundary.itemWriteStatus = 403;
    const harness = mountTeamPageThroughBoundary(
      "admin",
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
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: "Claude Code profile: Team color profile",
    });
    const editor = await openProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Use color #3b82f6" }),
    );
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );

    expect(
      await screen.findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeTruthy();
    expect(
      teamProfileRecordHttpBoundary.calls.some(
        (call) =>
          call.url.includes(
            "/api/v3/environments/env-a/items/managed_profile",
          ) && call.method === "PUT",
      ),
    ).toBe(true);
  });

  it("hands an admin switch press and colour change over to the computer", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-color-profile",
          harnessId: "claude",
          name: "Team color profile",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          {
            kind: "managed_profile",
            key: "claude:team-color-profile",
            value: {
              name: "Team color profile",
              color: null,
              harnessId: "claude",
              accountIdentity: null,
              needsLink: false,
              enabled: true,
            },
            revision: 1,
          },
        ],
      },
    };
    teamProfileRecordHttpBoundary.itemWriteBody = {
      item: { value: { enabled: false } },
    };
    const harness = mountTeamPageThroughBoundary(
      "admin",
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
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: "Claude Code profile: Team color profile",
    });
    await userEvent.click(
      screen.getByRole("switch", {
        name: "Allow agents to use Team color profile",
      }),
    );
    await waitFor(() =>
      expect(harness.paramsOf("environment.readNow")).toEqual([
        { environmentId: "env-a" },
      ]),
    );

    const editor = await openProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Use color #3b82f6" }),
    );
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() =>
      expect(harness.paramsOf("environment.readNow")).toEqual([
        { environmentId: "env-a" },
        { environmentId: "env-a" },
      ]),
    );
  });

  it.each([
    {
      label: "permission refusal",
      status: 403,
      message: "You don't have permission to do that.",
    },
    {
      label: "missing environment",
      status: 404,
      message: "Couldn't update profile availability.",
    },
  ])(
    "shows the existing team switch failure for $label through AuthService",
    async ({ status, message }) => {
      teamProfileRecordHttpBoundary.list = {
        status: 200,
        body: teamProfileRecordsBody([
          teamProfileRecord({
            profileId: "team-switch-profile",
            harnessId: "claude",
            name: "Team switch profile",
            readerLabel: "live",
            kind: "oauth_code",
          }),
        ]),
      };
      teamProfileRecordHttpBoundary.items = {
        status: 200,
        body: {
          items: [
            configurationItem({
              kind: "managed_profile",
              key: "claude:team-switch-profile",
              value: {
                name: "Team switch profile",
                color: null,
                harnessId: "claude",
                accountIdentity: null,
                needsLink: false,
                enabled: true,
              },
              revision: 1,
            }),
          ],
        },
      };
      teamProfileRecordHttpBoundary.itemWriteStatus = status;
      const harness = mountTeamPageThroughBoundary(
        "admin",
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
      render(<TeamProviders />, { wrapper: harness.Wrapper });

      await screen.findByRole("button", {
        name: "Claude Code profile: Team switch profile",
      });
      openProfileMenu(profileTriggerName("Team switch profile", false));
      await userEvent.click(profileRowSwitch("Team switch profile"));

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(message);
        expect(teamProfileRecordReadCount()).toBe(2);
      });
      expect(
        teamProfileRecordHttpBoundary.calls.some(
          (call) =>
            call.url.endsWith(
              "/api/v3/environments/env-a/items/managed_profile",
            ) && call.method === "PUT",
        ),
      ).toBe(true);
    },
  );

  it("draws the switch for a viewer, refuses its press with the existing sentence, and leaves the switch as stored", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-viewer-switch-profile",
          harnessId: "claude",
          name: "Team viewer switch profile",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          configurationItem({
            kind: "managed_profile",
            key: "claude:team-viewer-switch-profile",
            value: {
              name: "Team viewer switch profile",
              color: null,
              harnessId: "claude",
              accountIdentity: null,
              needsLink: false,
              enabled: true,
            },
            revision: 1,
          }),
        ],
      },
    };
    teamProfileRecordHttpBoundary.itemWriteStatus = 403;
    const harness = mountTeamPageThroughBoundary(
      "viewer",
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
    render(<TeamProviders />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: "Claude Code profile: Team viewer switch profile",
    });
    openProfileMenu(profileTriggerName("Team viewer switch profile", false));
    expect(
      profileRowSwitch("Team viewer switch profile").getAttribute(
        "aria-checked",
      ),
    ).toBe("true");

    await userEvent.click(profileRowSwitch("Team viewer switch profile"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "You don't have permission to do that.",
      );
      expect(teamProfileRecordReadCount()).toBe(2);
    });
    expect(
      teamProfileRecordHttpBoundary.calls.some(
        (call) =>
          call.url.endsWith(
            "/api/v3/environments/env-a/items/managed_profile",
          ) && call.method === "PUT",
      ),
    ).toBe(true);
    expect(
      profileRowSwitch("Team viewer switch profile").getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
  });

  it("draws the switch for a viewer on the items fallback, refuses its press with the existing sentence, and leaves the switch as stored", async () => {
    const harness = mountVerifiedTeamProvidersPage(poolSource("viewer"), {
      ...handlers(() => [profile(true, 4)]),
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/managed_profile",
      () => ({ status: 403, text: "{}" }),
    );
    render(<TeamProviders />, { wrapper: harness.Wrapper });
    await screen.findByText("Work");
    const trigger = screen.getByRole("switch", {
      name: "Allow agents to use Work",
    });
    expect(trigger.getAttribute("aria-checked")).toBe("true");

    await userEvent.click(trigger);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "You don't have permission to do that.",
      );
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText("You no longer have access to change these settings."),
    ).toBeNull();
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "PUT" &&
          request.url.endsWith("/items/managed_profile"),
      ),
    ).toBe(true);
    expect(
      screen
        .getByRole("switch", { name: "Allow agents to use Work" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("keeps the page line, with no permission toast, when an editor demoted mid-page presses the items fallback switch", async () => {
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [profile(true, 4)]),
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/managed_profile",
      () => ({ status: 403, text: "{}" }),
    );
    render(<TeamProviders />, { wrapper: harness.Wrapper });
    await screen.findByText("Work");

    await userEvent.click(
      screen.getByRole("switch", { name: "Allow agents to use Work" }),
    );

    expect(
      await screen.findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("switch", { name: "Allow agents to use Work" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("leaves no page line from a viewer's refused fallback press when the viewer is promoted while the page is open", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: { enabled: false },
    };
    teamProfileRecordHttpBoundary.itemWriteStatus = 403;
    const harness = mountTeamPageThroughBoundary(
      "viewer",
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
    render(<TeamProviders />, { wrapper: harness.Wrapper });
    await screen.findByText("Work");

    await userEvent.click(
      screen.getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "You don't have permission to do that.",
      );
    });
    harness.environmentListState.currentRole = "editor";
    await harness.rereadEnvironmentList();

    expect(
      await screen.findByRole("button", { name: "Manage profile" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("You no longer have access to change these settings."),
    ).toBeNull();
  });

  it("keeps the toast and no page line when an editor demoted mid-page presses the record switch", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-demoted-switch-profile",
          harnessId: "claude",
          name: "Team demoted switch profile",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          configurationItem({
            kind: "managed_profile",
            key: "claude:team-demoted-switch-profile",
            value: {
              name: "Team demoted switch profile",
              color: null,
              harnessId: "claude",
              accountIdentity: null,
              needsLink: false,
              enabled: true,
            },
            revision: 1,
          }),
        ],
      },
    };
    teamProfileRecordHttpBoundary.itemWriteStatus = 403;
    const harness = mountTeamPageThroughBoundary(
      "admin",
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
    render(<TeamProviders />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: "Claude Code profile: Team demoted switch profile",
    });
    openProfileMenu(profileTriggerName("Team demoted switch profile", false));

    await userEvent.click(profileRowSwitch("Team demoted switch profile"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "You don't have permission to do that.",
      );
    });
    expect(
      screen.queryByText("You no longer have access to change these settings."),
    ).toBeNull();
  });

  it("updates a synced row through its exact managed-profile item key and rereads records", async () => {
    const stored = {
      name: "Shared Work",
      color: null,
      harnessId: "claude",
      accountIdentity: "Shared identity",
      needsLink: false,
      enabled: true,
      mergedInto: "canonical-shared-work",
    };
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "profile.with.dots",
          harnessId: "claude",
          name: stored.name,
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          {
            kind: "managed_profile",
            key: "claude:profile.with.dots",
            value: stored,
            revision: 9,
          },
        ],
      },
    };
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      handlers(() => []),
    );
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    const enabledSwitch = await screen.findByRole("switch", {
      name: "Allow agents to use Shared Work",
    });
    await userEvent.click(enabledSwitch);

    const itemWrites = teamProfileRecordHttpBoundary.calls.filter(
      (call) =>
        call.url.endsWith("/api/v3/environments/env-a/items/managed_profile") &&
        call.method === "PUT",
    );
    expect(itemWrites).toEqual([
      {
        url: "http://localhost:5005/api/v3/environments/env-a/items/managed_profile",
        method: "PUT",
        hasBearerAuthorization: true,
        body: JSON.stringify({
          key: "claude:profile.with.dots",
          os: null,
          value: { ...stored, enabled: false },
          revision: 9,
          upload: null,
        }),
      },
    ]);
    const profileReads = teamProfileRecordHttpBoundary.calls.filter(
      (call) =>
        call.url.endsWith("/api/v3/environments/env-a/profile-records") &&
        call.method === "GET",
    );
    expect(profileReads).toHaveLength(2);
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
  });

  it("does not label an editor profile control Use", async () => {
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      handlers(() => [profile(true, 4)]),
    );
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("Work")).toBeTruthy();
    expect(screen.queryByText("Use")).toBeNull();
    expect(screen.queryByRole("switch", { name: "Use Work" })).toBeNull();
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
  });

  it("lists every team profile and writes each row switch with that item's revision and stored record", async () => {
    const workValue = {
      name: "Work",
      color: null,
      harnessId: "claude",
      accountIdentity: "Work label",
      needsLink: false,
      enabled: true,
      mergedInto: "kept-work",
    };
    const homeValue = {
      name: "Home",
      color: null,
      harnessId: "claude",
      accountIdentity: "Home label",
      needsLink: false,
      enabled: true,
      mergedInto: "kept-home",
    };
    const work = configurationItem({
      kind: "managed_profile",
      key: "claude:work",
      value: workValue,
      revision: 4,
    });
    const home = configurationItem({
      kind: "managed_profile",
      key: "claude:home",
      value: homeValue,
      revision: 9,
    });
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [work, home]),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 10,
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    const trigger = await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const account = screen.getByText("Work label");
    expect(
      trigger.compareDocumentPosition(account) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText("Home label")).toBeNull();
    openProfileMenu(profileTriggerName("Work", false));
    const workRow = screen.getByRole("menuitem", { name: "Work" });
    const homeRow = screen.getByRole("menuitem", { name: "Home" });
    expect(
      workRow.compareDocumentPosition(homeRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "Add a profile" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a profile" })).toBeNull();

    fireEvent.click(profileRowSwitch("Home"));
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:home",
          os: null,
          value: { ...homeValue, enabled: false },
          revision: 9,
          from: null,
        },
      ]);
    });
    fireEvent.click(profileRowSwitch("Work"));
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:home",
          os: null,
          value: { ...homeValue, enabled: false },
          revision: 9,
          from: null,
        },
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          value: { ...workValue, enabled: false },
          revision: 4,
          from: null,
        },
      ]);
    });
  });

  it("toggles a profile against the displayed revision, and a conflict rereads it beside the changed-by line", async () => {
    let current = teamProfile({
      key: "claude:prof-1",
      name: "Work",
      revision: 4,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: null,
    });
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [current]),
      "environment.configuration.items.put": () => {
        current = teamProfile({
          key: "claude:prof-1",
          name: "Work",
          revision: 5,
          enabled: false,
          mergedInto: "kept-work",
          accountIdentity: null,
        });
        return {
          outcome: "conflict",
          current: { revision: 5, changedBy: "Grace", changedAt: 2 },
        };
      },
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("Work")).toBeTruthy();
    const checkboxItem = screen.getByRole("switch", {
      name: "Allow agents to use Work",
    });
    expect(checkboxItem.getAttribute("aria-checked")).toBe("true");
    await userEvent.click(checkboxItem);

    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "managed_profile",
        key: "claude:prof-1",
        os: null,
        value: {
          name: "Work",
          color: null,
          harnessId: "claude",
          accountIdentity: null,
          needsLink: false,
          enabled: false,
          mergedInto: "kept-work",
        },
        revision: 4,
        from: null,
      },
    ]);
    expect(
      await screen.findByText("Changed by Grace a moment ago"),
    ).toBeTruthy();
    expect(screen.queryByText("Off")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: profileTriggerName("Work", true),
      }),
    ).toBeTruthy();
    await waitFor(() => {
      const updatedCheckboxItem = screen.getByRole("switch", {
        name: "Allow agents to use Work",
      });
      expect(updatedCheckboxItem.getAttribute("aria-checked")).toBe("false");
    });
  });

  it("gives a viewer the switch for a profile, plus the member-only verbs withheld", async () => {
    const harness = mountVerifiedTeamProvidersPage(poolSource("viewer"), {
      ...handlers(() => [profile(true, 4)]),
      "environment.secrets.list": () => ({
        secrets: [
          cursorKey,
          { ...cursorKey, secretId: "second-key", name: "OPENAI_API_KEY" },
        ],
        removed: [],
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    const identity = await screen.findByText("ada@example.com");
    expect(identity.className).toContain("whitespace-normal");
    expect(identity.className).toContain("break-words");
    expect(screen.queryByText("Off")).toBeNull();
    expect(screen.queryByText("Use")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Key" })).toBeNull();
    expect(screen.queryByText("CURSOR_API_KEY")).toBeNull();
    expect(
      screen
        .getByRole("switch", { name: "Allow agents to use Work" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    expect(screen.queryByText("Signed in")).toBeNull();
    expect(screen.queryByRole("button", { name: "Manage profile" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a key" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Secrets" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Profile" })).toBeNull();
    expect(
      screen.getByRole("button", { name: profileTriggerName("Work", false) }),
    ).toBeTruthy();
  });

  it("lets a reader select a disabled profile and keeps the switch with no Manage", async () => {
    const harness = mountVerifiedTeamProvidersPage(poolSource("viewer"), {
      ...handlers(() => [
        teamProfile({
          key: "claude:work",
          name: "Work",
          revision: 4,
          enabled: true,
          mergedInto: "kept-work",
          accountIdentity: "Work label",
        }),
        teamProfile({
          key: "claude:home",
          name: "Home",
          revision: 8,
          enabled: false,
          mergedInto: "kept-home",
          accountIdentity: "Home label",
        }),
      ]),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    expect(screen.queryByRole("button", { name: "Manage profile" })).toBeNull();
    expect(
      screen
        .getByRole("switch", { name: "Allow agents to use Work" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    openProfileMenu(profileTriggerName("Work", false));
    const homeGroup = screen.getByRole("group", {
      name: "Home profile controls",
    });
    expect(
      within(homeGroup)
        .getByRole("switch", { name: "Allow agents to use Home" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    const homeRow = within(homeGroup).getByRole("menuitem", {
      name: "Home, Disabled",
    });
    expect(homeRow.getAttribute("aria-disabled")).not.toBe("true");
    const workGroup = screen.getByRole("group", {
      name: "Work profile controls",
    });
    expect(
      within(workGroup)
        .getByRole("switch", { name: "Allow agents to use Work" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(homeRow);

    expect(
      await screen.findByRole("button", {
        name: profileTriggerName("Home", true),
      }),
    ).toBeTruthy();
    expect(screen.getByText("Home label")).toBeTruthy();
    expect(screen.queryByText("Work label")).toBeNull();
    expect(
      screen
        .getByRole("switch", { name: "Allow agents to use Home" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.queryByRole("button", { name: "Manage profile" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a profile" })).toBeNull();
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
  });

  it("renames the selected profile through Manage and keeps the stored record", async () => {
    const work = teamProfile({
      key: "claude:work",
      name: "Work",
      revision: 4,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
    });
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [work]),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 5,
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    expect(within(dialog).getByText("Update how Work appears.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Profile name"), {
      target: { value: "Desk" },
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          value: {
            name: "Desk",
            color: null,
            harnessId: "claude",
            accountIdentity: "Work label",
            needsLink: false,
            enabled: true,
            mergedInto: "kept-work",
          },
          revision: 4,
          from: null,
        },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    });
  });

  it("recolors the selected profile through Manage and warns when another profile uses that color", async () => {
    const sharedColor = "#3b82f6";
    const work = teamProfile({
      key: "claude:work",
      name: "Work",
      revision: 6,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
    });
    const home = teamProfile({
      key: "claude:home",
      name: "Home",
      revision: 2,
      enabled: true,
      mergedInto: "kept-home",
      accountIdentity: "Home label",
      color: sharedColor,
    });
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [work, home]),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 7,
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    expect(within(dialog).queryByText(/already uses this color/)).toBeNull();
    await userEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${sharedColor}` }),
    );
    expect(
      within(dialog).getByText(/Home already uses this color/),
    ).toBeTruthy();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          value: {
            name: "Work",
            color: sharedColor,
            harnessId: "claude",
            accountIdentity: "Work label",
            needsLink: false,
            enabled: true,
            mergedInto: "kept-work",
          },
          revision: 6,
          from: null,
        },
      ]);
    });
  });

  it("removes the selected profile through Manage at its revision", async () => {
    const work = teamProfile({
      key: "claude:work",
      name: "Work",
      revision: 11,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
    });
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [work]),
      "environment.configuration.items.delete": () => ({
        outcome: "saved",
        revision: null,
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove profile" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Remove Work?",
    });
    expect(
      within(confirm).getByText("Remove this profile from the team."),
    ).toBeTruthy();
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toEqual([
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          revision: 11,
        },
      ]);
    });
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
  });

  it("refuses a blank profile name and a name past 64 characters, and saves a name at the limit", async () => {
    const work = teamProfile({
      key: "claude:work",
      name: "Work",
      revision: 3,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
    });
    const limit = "a".repeat(64);
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [work]),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 4,
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    const nameField = within(dialog).getByLabelText("Profile name");
    expect(nameField).toHaveProperty("maxLength", 64);
    fireEvent.change(nameField, { target: { value: "   " } });
    expect(
      within(dialog).getByRole("button", { name: "Save changes" }),
    ).toHaveProperty("disabled", true);
    fireEvent.change(nameField, { target: { value: "a".repeat(65) } });
    expect(nameField).toHaveProperty("value", "a".repeat(65));
    expect(
      within(dialog).getByRole("button", { name: "Save changes" }),
    ).toHaveProperty("disabled", true);
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
    fireEvent.change(nameField, { target: { value: limit } });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          value: {
            name: limit,
            color: null,
            harnessId: "claude",
            accountIdentity: "Work label",
            needsLink: false,
            enabled: true,
            mergedInto: "kept-work",
          },
          revision: 3,
          from: null,
        },
      ]);
    });
  });

  it("leaves the edit dialog open when a rename conflicts", async () => {
    const work = teamProfile({
      key: "claude:work",
      name: "Work",
      revision: 4,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
    });
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [work]),
      "environment.configuration.items.put": () => ({
        outcome: "conflict",
        current: { revision: 5, changedBy: "Nora", changedAt: 2 },
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    fireEvent.change(within(dialog).getByLabelText("Profile name"), {
      target: { value: "Desk" },
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    expect(
      await screen.findByText("Changed by Nora a moment ago"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeTruthy();
    expect(screen.getByLabelText("Profile name")).toHaveProperty(
      "value",
      "Desk",
    );
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "managed_profile",
        key: "claude:work",
        os: null,
        value: {
          name: "Desk",
          color: null,
          harnessId: "claude",
          accountIdentity: "Work label",
          needsLink: false,
          enabled: true,
          mergedInto: "kept-work",
        },
        revision: 4,
        from: null,
      },
    ]);
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual(
      [],
    );
  });

  it("drops a typed name when a conflicting reread shows a teammate renamed the profile", async () => {
    const stored = teamProfile({
      key: "claude:work",
      name: "Work",
      revision: 4,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
    });
    const renamed = teamProfile({
      key: "claude:work",
      name: "Teammate name",
      revision: 5,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
    });
    let current = stored;
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [current]),
      "environment.configuration.items.put": () => ({
        outcome: "conflict",
        current: { revision: 5, changedBy: "Nora", changedAt: 2 },
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    fireEvent.change(within(dialog).getByLabelText("Profile name"), {
      target: { value: "Desk" },
    });
    current = renamed;
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    expect(
      await screen.findByText("Changed by Nora a moment ago"),
    ).toBeTruthy();
    expect(screen.getByLabelText("Profile name")).toHaveProperty(
      "value",
      "Teammate name",
    );
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "managed_profile",
        key: "claude:work",
        os: null,
        value: {
          name: "Desk",
          color: null,
          harnessId: "claude",
          accountIdentity: "Work label",
          needsLink: false,
          enabled: true,
          mergedInto: "kept-work",
        },
        revision: 4,
        from: null,
      },
    ]);
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual(
      [],
    );
  });

  it("keeps a typed name when a conflicting reread changes only the profile color", async () => {
    const stored = teamProfile({
      key: "claude:work",
      name: "Work",
      revision: 4,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
    });
    const recolored = teamProfile({
      key: "claude:work",
      name: "Work",
      revision: 5,
      enabled: true,
      mergedInto: "kept-work",
      accountIdentity: "Work label",
      color: "#3b82f6",
    });
    let current = stored;
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [current]),
      "environment.configuration.items.put": () => ({
        outcome: "conflict",
        current: { revision: 5, changedBy: "Nora", changedAt: 2 },
      }),
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    fireEvent.change(within(dialog).getByLabelText("Profile name"), {
      target: { value: "Desk" },
    });
    current = recolored;
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    expect(
      await screen.findByText("Changed by Nora a moment ago"),
    ).toBeTruthy();
    expect(screen.getByLabelText("Profile name")).toHaveProperty(
      "value",
      "Desk",
    );
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "managed_profile",
        key: "claude:work",
        os: null,
        value: {
          name: "Desk",
          color: null,
          harnessId: "claude",
          accountIdentity: "Work label",
          needsLink: false,
          enabled: true,
          mergedInto: "kept-work",
        },
        revision: 4,
        from: null,
      },
    ]);
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual(
      [],
    );
  });

  it("retries a rename after a conflict with the colour from the re-read", async () => {
    const stored = {
      name: "Work",
      color: null,
      harnessId: "claude",
      accountIdentity: "Work label",
      needsLink: false,
      enabled: true,
      mergedInto: "kept-work",
    };
    const teammateColor = "#3b82f6";
    const reread = { ...stored, color: teammateColor };
    let current = teamProfile({
      key: "claude:work",
      name: stored.name,
      revision: 4,
      enabled: stored.enabled,
      mergedInto: stored.mergedInto,
      accountIdentity: stored.accountIdentity,
      color: stored.color,
    });
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [current]),
      "environment.configuration.items.put": () => {
        if (current.revision === 4) {
          current = teamProfile({
            key: "claude:work",
            name: reread.name,
            revision: 5,
            enabled: reread.enabled,
            mergedInto: reread.mergedInto,
            accountIdentity: reread.accountIdentity,
            color: reread.color,
          });
          return {
            outcome: "conflict",
            current: { revision: 5, changedBy: "Nora", changedAt: 2 },
          };
        }
        return { outcome: "saved", revision: 6 };
      },
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    const reads = harness.paramsOf("environment.configuration.items").length;
    fireEvent.change(within(dialog).getByLabelText("Profile name"), {
      target: { value: "Desk" },
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    expect(
      await screen.findByText("Changed by Nora a moment ago"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(reads);
    });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          value: { ...stored, name: "Desk" },
          revision: 4,
          from: null,
        },
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          value: { ...reread, name: "Desk" },
          revision: 5,
          from: null,
        },
      ]);
    });
  });

  it("retries a recolor after a conflict with the name from the re-read", async () => {
    const stored = {
      name: "Work",
      color: null,
      harnessId: "claude",
      accountIdentity: "Work label",
      needsLink: false,
      enabled: true,
      mergedInto: "kept-work",
    };
    const pickedColor = "#ef4444";
    const reread = { ...stored, name: "Home" };
    let current = teamProfile({
      key: "claude:work",
      name: stored.name,
      revision: 4,
      enabled: stored.enabled,
      mergedInto: stored.mergedInto,
      accountIdentity: stored.accountIdentity,
      color: stored.color,
    });
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      ...handlers(() => [current]),
      "environment.configuration.items.put": () => {
        if (current.revision === 4) {
          current = teamProfile({
            key: "claude:work",
            name: reread.name,
            revision: 5,
            enabled: reread.enabled,
            mergedInto: reread.mergedInto,
            accountIdentity: reread.accountIdentity,
            color: reread.color,
          });
          return {
            outcome: "conflict",
            current: { revision: 5, changedBy: "Nora", changedAt: 2 },
          };
        }
        return { outcome: "saved", revision: 6 };
      },
    });
    render(<TeamProviders />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const dialog = await openProfileEditor();
    const reads = harness.paramsOf("environment.configuration.items").length;
    await userEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${pickedColor}` }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    expect(
      await screen.findByText("Changed by Nora a moment ago"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(reads);
    });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          value: { ...stored, color: pickedColor },
          revision: 4,
          from: null,
        },
        {
          environmentId: "env-a",
          kind: "managed_profile",
          key: "claude:work",
          os: null,
          value: { ...reread, color: pickedColor },
          revision: 5,
          from: null,
        },
      ]);
    });
  });
});
