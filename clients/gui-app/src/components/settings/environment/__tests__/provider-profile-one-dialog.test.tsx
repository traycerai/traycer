import "./team-provider-profiles-test-support";
import { QueryObserver } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished } from "vitest";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountPersonalProvidersThroughBoundary,
  mountTeamPageThroughBoundary,
  registerBorrowableRemoteSession,
  teamLoginStartedAnswer,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamAwaitLoginWireAnswer,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { reachableHost } from "./mcp-skills-test-support";
import { colourWrites } from "./team-provider-sign-in-test-support";
import {
  handlers,
  openProfileEditor,
  openProfileMenu,
  personalClaudeSignInHandlers,
  profileTriggerName,
  teamProfile,
} from "./team-providers-test-support";

function mountPersonalPage(
  hostHandlers: MockHandlerMap<HostRpcRegistry>,
): TeamPageHarness {
  const harness = mountPersonalProvidersThroughBoundary(hostHandlers);
  useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
  render(
    <PersonalPageFrame section="providers">
      <ProvidersSettingsPanel />
    </PersonalPageFrame>,
    { wrapper: harness.Wrapper },
  );
  return harness;
}

function workProfile(revision: number, enabled: boolean) {
  return teamProfile({
    key: "claude:prof-1",
    name: "Work",
    revision,
    enabled,
    accountIdentity: "Work label",
  });
}

describe("a Personal profile's one dialog", () => {
  it("closes the editor for Switch account and opens Add a profile", async () => {
    mountPersonalPage(handlers(() => [workProfile(4, true)]));
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const editor = await openProfileEditor();

    await userEvent.click(
      within(editor).getByRole("button", { name: "Switch account" }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Add a profile" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
  });

  it("keeps a typed name across the agents switch and saves it at the new revision", async () => {
    let current = workProfile(4, true);
    const harness = mountPersonalPage({
      ...handlers(() => [current]),
      "environment.configuration.items.put": () => {
        const revision = current.revision + 1;
        current = workProfile(revision, false);
        return { outcome: "saved", revision };
      },
    });
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const editor = await openProfileEditor();
    const name = within(editor).getByLabelText("Profile name");
    await userEvent.clear(name);
    await userEvent.type(name, "Desk");
    const agents = within(editor).getByRole("switch", {
      name: "Allow agents to use Work",
    });

    await userEvent.click(agents);
    await waitFor(() => {
      expect(agents.getAttribute("aria-checked")).toBe("false");
      expect(agents).toHaveProperty("disabled", false);
    });
    expect(name).toHaveProperty("value", "Desk");
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );

    const value = {
      name: "Work",
      color: null,
      harnessId: "claude",
      accountIdentity: "Work label",
      needsLink: false,
      enabled: false,
    };
    const write = {
      environmentId: "env-personal",
      kind: "managed_profile",
      key: "claude:prof-1",
      os: null,
      from: null,
    };
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        { ...write, value, revision: 4 },
        { ...write, value: { ...value, name: "Desk" }, revision: 5 },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    });
    expect(screen.queryByText(/Changed by/)).toBeNull();
  });

  it("holds Save after the agents switch until the list shows the new revision", async () => {
    let current = workProfile(4, true);
    const reread = Promise.withResolvers<void>();
    const harness = mountPersonalPage({
      ...handlers(() => [current]),
      "environment.configuration.items": async () => {
        if (current.revision !== 4) await reread.promise;
        return { items: [current] };
      },
      "environment.configuration.items.put": () => {
        const revision = current.revision + 1;
        current = workProfile(revision, false);
        return { outcome: "saved", revision };
      },
    });
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const readsBefore = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    const editor = await openProfileEditor();
    await userEvent.type(
      within(editor).getByLabelText("Profile name"),
      " desk",
    );
    const save = within(editor).getByRole("button", { name: "Save changes" });
    expect(save).toHaveProperty("disabled", false);

    await userEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(readsBefore);
    });
    expect(save).toHaveProperty("disabled", true);

    reread.resolve();
    await waitFor(() => {
      expect(save).toHaveProperty("disabled", false);
    });
  });

  it("keeps a second switch write pending when the first one's reread settles", async () => {
    let current = workProfile(4, true);
    const firstReread = Promise.withResolvers<void>();
    const secondReread = Promise.withResolvers<void>();
    const harness = mountPersonalPage({
      ...handlers(() => [current]),
      "environment.configuration.items": async () => {
        if (current.revision === 6) await secondReread.promise;
        return { items: [current] };
      },
      "environment.configuration.items.put": () => {
        const revision = current.revision + 1;
        current = workProfile(revision, revision !== 5);
        return { outcome: "saved", revision };
      },
    });
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const editor = await openProfileEditor();
    const agents = within(editor).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    // Another host's read, slower than the item read each write also waits for.
    const slowRead = new QueryObserver(harness.queryClient, {
      queryKey: hostQueryKeys.methodScope("slow-host", "environment.list"),
      queryFn: () => firstReread.promise.then(() => "answered"),
      initialData: "known",
      staleTime: Infinity,
    });
    onTestFinished(slowRead.subscribe(() => undefined));
    await userEvent.click(agents);
    await waitFor(() => {
      expect(agents.getAttribute("aria-checked")).toBe("false");
      expect(agents).toHaveProperty("disabled", false);
    });
    expect(slowRead.getCurrentResult().isFetching).toBe(true);

    const readsBefore = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    await userEvent.click(agents);
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(readsBefore);
    });
    firstReread.resolve();
    await waitFor(() => {
      expect(slowRead.getCurrentResult().data).toBe("answered");
    });
    expect(agents).toHaveProperty("disabled", true);

    secondReread.resolve();
    await waitFor(() => {
      expect(agents.getAttribute("aria-checked")).toBe("true");
      expect(agents).toHaveProperty("disabled", false);
    });
  });

  it("shows the switch's result in the list when the sign-in closed before the write answered", async () => {
    registerBorrowableRemoteSession(reachableHost.hostId);
    let current = workProfile(4, true);
    const answer = Promise.withResolvers<void>();
    const harness = mountPersonalPage({
      ...personalClaudeSignInHandlers(
        [{ hostId: reachableHost.hostId, hostLabel: "Desktop" }],
        {
          "providers.startLogin": () => teamLoginStartedAnswer(),
          "providers.awaitLogin": () =>
            new Promise<TeamAwaitLoginWireAnswer>(() => {}),
        },
      ),
      "environment.configuration.items": () => ({ items: [current] }),
      "environment.configuration.items.put": async () => {
        await answer.promise;
        current = workProfile(5, false);
        return { outcome: "saved", revision: 5 };
      },
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Sign in to Work",
    });
    await waitFor(() => {
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1);
    });
    await userEvent.click(
      within(dialog).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel sign-in" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    answer.resolve();

    const editor = await openProfileEditor();
    await waitFor(() => {
      expect(
        within(editor)
          .getByRole("switch", { name: "Allow agents to use Work" })
          .getAttribute("aria-checked"),
      ).toBe("false");
    });
  });

  it("signs in again inside a held dialog named for the profile", async () => {
    registerBorrowableRemoteSession(reachableHost.hostId);
    const harness = mountPersonalPage(
      personalClaudeSignInHandlers(
        [{ hostId: reachableHost.hostId, hostLabel: "Desktop" }],
        {
          "providers.startLogin": () => teamLoginStartedAnswer(),
          "providers.awaitLogin": () =>
            new Promise<TeamAwaitLoginWireAnswer>(() => {}),
        },
      ),
    );
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Sign in again" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Sign in to Work",
    });
    await waitFor(() => {
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1);
    });
    expect(within(dialog).getByLabelText("Profile name")).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      within(dialog).getByRole("switch", { name: "Allow agents to use Work" }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
    expect(document.activeElement).toBe(dialog);
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Sign in to Work" })).toBe(
      dialog,
    );
  });
});

describe("a team profile's Edit profile dialog", () => {
  it("switches agents off for the opened profile and offers no sign-in", async () => {
    const records = [
      { profileId: "team-first", name: "Team first" },
      { profileId: "team-opened", name: "Team opened" },
    ];
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody(
        records.map(({ profileId, name }) =>
          teamProfileRecord({
            profileId,
            name,
            harnessId: "claude",
            readerLabel: "live",
            kind: "oauth_code",
          }),
        ),
      ),
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: records.map(({ profileId, name }) =>
          configurationItem({
            kind: "managed_profile",
            key: `claude:${profileId}`,
            value: {
              name,
              color: null,
              harnessId: "claude",
              accountIdentity: null,
              needsLink: false,
              enabled: true,
            },
            revision: 1,
          }),
        ),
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
      name: profileTriggerName("Team first", false),
    });
    openProfileMenu(profileTriggerName("Team first", false));
    await userEvent.click(
      screen.getByRole("menuitem", { name: /Team opened/ }),
    );
    const editor = await openProfileEditor();
    expect(
      within(editor).queryByRole("button", { name: "Sign in again" }),
    ).toBeNull();

    await userEvent.click(
      within(editor).getByRole("switch", {
        name: "Allow agents to use Team opened",
      }),
    );

    await waitFor(() => {
      const bodies = colourWrites().map((call): unknown =>
        JSON.parse(call.body ?? "null"),
      );
      expect(bodies).toMatchObject([
        { key: "claude:team-opened", revision: 1, value: { enabled: false } },
      ]);
    });
  });
});
