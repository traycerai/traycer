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
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  mountVerifiedTeamProvidersPage,
  poolSource,
  configurationItem,
  teamProfileRecord,
  teamProfileRecordsBody,
  teamProfileRecordHttpBoundary,
  teamProfileRecordReadCount,
} from "./team-configuration-test-support";
import { reachableHost } from "./mcp-skills-test-support";
import {
  profile,
  cursorKey,
  teamProfile,
  profileTriggerName,
  openProfileMenu,
  profileRowSwitch,
  openProfileEditor,
  handlers,
} from "./team-providers-test-support";
import { storedProfileRow } from "./team-one-account-record-test-support";

describe("EnvironmentProviderSource profiles", () => {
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
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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

  it.each([
    { status: 500, line: "Couldn't confirm this change was saved." },
    { status: 422, line: "Couldn't save these settings." },
  ])(
    "says whether a colour change answered with $status may have been saved",
    async ({ status, line }) => {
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
            storedProfileRow({
              profileId: "team-color-profile",
              name: "Team color profile",
              mergedInto: null,
              revision: 1,
              harnessId: "claude",
              needsLink: false,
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
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(line),
      );
      expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeTruthy();
    },
  );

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
    teamProfileRecordHttpBoundary.itemWriteStatus = 204;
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
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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

  it("disables the managed profile switch for viewers without issuing a write", async () => {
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
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: "Claude Code profile: Team viewer switch profile",
    });
    openProfileMenu(profileTriggerName("Team viewer switch profile", false));
    expect(
      profileRowSwitch("Team viewer switch profile").getAttribute(
        "aria-checked",
      ),
    ).toBe("true");

    const toggle = profileRowSwitch("Team viewer switch profile");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(toggle);
    expect(
      teamProfileRecordHttpBoundary.calls.filter(
        (call) => call.method === "PUT",
      ),
    ).toEqual([]);
  });

  it("disables the profile switch for viewers on the items fallback", async () => {
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("viewer"),
      {
        ...handlers(() => [profile(true, 4)]),
      },
      null,
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByText("Work");
    const trigger = screen.getByRole("switch", {
      name: "Allow agents to use Work",
    });
    expect(trigger.getAttribute("aria-checked")).toBe("true");

    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(trigger);
    expect(
      harness.cloudRequests.filter((request) => request.method === "PUT"),
    ).toEqual([]);
  });

  it("keeps the page line, with no permission toast, when an editor demoted mid-page presses the items fallback switch", async () => {
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      {
        ...handlers(() => [profile(true, 4)]),
      },
      null,
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/managed_profile",
      () => ({ status: 403, text: "{}" }),
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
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

  it("enables the profile switch after a viewer is promoted while the page is open", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: { enabled: false },
    };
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
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByText("Work");

    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    harness.environmentListState.currentRole = "editor";
    await harness.rereadEnvironmentList();
    await screen.findByRole("button", { name: "Manage profile" });
    expect(toggle().getAttribute("aria-disabled")).not.toBe("true");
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
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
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
      null,
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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
      null,
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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
    };
    const homeValue = {
      name: "Home",
      color: null,
      harnessId: "claude",
      accountIdentity: "Home label",
      needsLink: false,
      enabled: true,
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
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      {
        ...handlers(() => [work, home]),
        "environment.configuration.items.put": () => ({
          outcome: "saved",
          revision: 10,
        }),
      },
      null,
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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
      accountIdentity: null,
    });
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      {
        ...handlers(() => [current]),
        "environment.configuration.items.put": () => {
          current = teamProfile({
            key: "claude:prof-1",
            name: "Work",
            revision: 5,
            enabled: false,
            accountIdentity: null,
          });
          return {
            outcome: "conflict",
            current: { revision: 5, changedBy: "Grace", changedAt: 2 },
          };
        },
      },
      null,
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("viewer"),
      {
        ...handlers(() => [profile(true, 4)]),
        "environment.secrets.list": () => ({
          secrets: [
            cursorKey,
            { ...cursorKey, secretId: "second-key", name: "OPENAI_API_KEY" },
          ],
          removed: [],
        }),
      },
      null,
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("viewer"),
      {
        ...handlers(() => [
          teamProfile({
            key: "claude:work",
            name: "Work",
            revision: 4,
            enabled: true,
            accountIdentity: "Work label",
          }),
          teamProfile({
            key: "claude:home",
            name: "Home",
            revision: 8,
            enabled: false,
            accountIdentity: "Home label",
          }),
        ]),
      },
      null,
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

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
});
