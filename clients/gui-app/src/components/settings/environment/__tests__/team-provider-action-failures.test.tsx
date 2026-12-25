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
import { describe, expect, it, onTestFinished } from "vitest";
import {
  CloudModelProvidersSection,
  type CloudModelProvidersMode,
} from "@/components/settings/environment/cloud-model-providers-section";
import { TeamPackItem } from "@/components/settings/environment/team-provider-items";
import { useConfigurationProviderItemsQuery } from "@/hooks/environment/team/use-provider-items-query";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  hostOverrideMutationKeys,
  hostOverrideQueryKeys,
} from "@/lib/query-keys/host-override-keys";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  authnAnswer,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
  mountTeamPageThroughBoundary,
  recordAppLoggerCalls,
  configurationItem,
  teamProfileRecord,
  teamProfileRecordsBody,
  teamProfileRecordHttpBoundary,
  teamProfileRecordReadCount,
  teamAwaitLoginOutcomeAnswer,
  teamLoginStartedAnswer,
  teamPageCachedErrorValues,
} from "./team-configuration-test-support";
import {
  negotiateMethods,
  negotiateMethodsOn,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  openProfileEditor,
  pack,
  handlers,
  claudeLoginProviderRow,
} from "./team-providers-test-support";

const PRIVATE_ACTION_ERROR_CANARY = "private-action-error-canary";

describe("Team provider action failures and result privacy", () => {
  it("keeps the last team account removal confirmation after an uncoded failure and permits a manual retry", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "last-team-account",
          harnessId: "claude",
          name: "Last team account",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    teamProfileRecordHttpBoundary.action = {
      status: 500,
      body: { statusCode: 500, error: PRIVATE_ACTION_ERROR_CANARY },
    };
    const harness = mountTeamPageThroughBoundary(
      "admin",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({
          providers: [claudeLoginProviderRow()],
          native: null,
        }),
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
      name: "Claude Code profile: Last team account",
    });
    const editor = await openProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Remove profile" }),
    );
    let confirmation = await screen.findByRole("dialog", {
      name: "Remove Last team account?",
    });
    const appLogs = recordAppLoggerCalls();
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Couldn't remove profile.");
      expect(teamProfileRecordReadCount()).toBe(2);
    });
    confirmation = screen.getByRole("dialog", {
      name: "Remove Last team account?",
    });
    expect(
      document.body.textContent.includes(PRIVATE_ACTION_ERROR_CANARY),
    ).toBe(false);
    expect(
      teamPageCachedErrorValues(harness).some((error) =>
        error.includes(PRIVATE_ACTION_ERROR_CANARY),
      ),
    ).toBe(false);
    expect(appLogs().includes(PRIVATE_ACTION_ERROR_CANARY)).toBe(false);
    expect(
      teamProfileRecordHttpBoundary.calls.filter(
        (call) =>
          call.url.endsWith("/profile-records/last-team-account/remove") &&
          call.method === "POST",
      ),
    ).toHaveLength(1);
    await waitFor(() => {
      expect(
        teamProfileRecordHttpBoundary.calls.filter(
          (call) =>
            call.url.endsWith("/api/v3/environments/env-a/profile-records") &&
            call.method === "GET",
        ),
      ).toHaveLength(2);
    });

    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: "last-team-account",
        harnessId: "claude",
        recordRevision: "2",
      },
    };
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => {
      expect(
        teamProfileRecordHttpBoundary.calls.filter(
          (call) =>
            call.url.endsWith("/profile-records/last-team-account/remove") &&
            call.method === "POST",
        ),
      ).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        teamProfileRecordHttpBoundary.calls.filter(
          (call) =>
            call.url.endsWith("/api/v3/environments/env-a/profile-records") &&
            call.method === "GET",
        ),
      ).toHaveLength(3);
    });
    expect(
      screen.queryByRole("dialog", { name: "Remove Last team account?" }),
    ).toBeNull();
  });

  it("keeps sign-out confirmation after an uncoded failure and permits a manual retry", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-sign-out-profile",
          harnessId: "claude",
          name: "Team sign-out profile",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    teamProfileRecordHttpBoundary.action = {
      status: 500,
      body: { statusCode: 500, error: PRIVATE_ACTION_ERROR_CANARY },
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
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: "Claude Code profile: Team sign-out profile",
    });
    const editor = await openProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Sign out" }),
    );
    let confirmation = await screen.findByRole("dialog", {
      name: "Sign out of Team sign-out profile in Acme?",
    });
    const appLogs = recordAppLoggerCalls();
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Sign out" }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Couldn't sign out.");
      expect(teamProfileRecordReadCount()).toBe(2);
    });
    confirmation = screen.getByRole("dialog", {
      name: "Sign out of Team sign-out profile in Acme?",
    });
    expect(
      document.body.textContent.includes(PRIVATE_ACTION_ERROR_CANARY),
    ).toBe(false);
    expect(
      teamPageCachedErrorValues(harness).some((error) =>
        error.includes(PRIVATE_ACTION_ERROR_CANARY),
      ),
    ).toBe(false);
    expect(appLogs().includes(PRIVATE_ACTION_ERROR_CANARY)).toBe(false);
    expect(
      teamProfileRecordHttpBoundary.calls.filter(
        (call) =>
          call.url.endsWith(
            "/api/v3/environments/env-a/profile-records/team-sign-out-profile/sign-out",
          ) && call.method === "POST",
      ),
    ).toHaveLength(1);

    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: "team-sign-out-profile",
        harnessId: "claude",
        recordRevision: "2",
      },
    };
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Sign out" }),
    );
    await waitFor(() => {
      expect(teamProfileRecordReadCount()).toBe(3);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      teamProfileRecordHttpBoundary.calls.filter(
        (call) =>
          call.url.endsWith(
            "/api/v3/environments/env-a/profile-records/team-sign-out-profile/sign-out",
          ) && call.method === "POST",
      ),
    ).toHaveLength(2);
  });

  it("keeps a rename editor open after an uncoded failure and permits a manual retry", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-rename-profile",
          harnessId: "claude",
          name: "Team rename profile",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    teamProfileRecordHttpBoundary.action = {
      status: 500,
      body: { statusCode: 500, error: PRIVATE_ACTION_ERROR_CANARY },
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
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", {
      name: "Claude Code profile: Team rename profile",
    });
    let editor = await openProfileEditor();
    fireEvent.change(within(editor).getByLabelText("Profile name"), {
      target: { value: "Team renamed profile" },
    });
    const appLogs = recordAppLoggerCalls();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Couldn't rename profile.");
      expect(teamProfileRecordReadCount()).toBe(2);
    });
    editor = screen.getByRole("dialog", { name: "Edit profile" });
    expect(
      document.body.textContent.includes(PRIVATE_ACTION_ERROR_CANARY),
    ).toBe(false);
    expect(
      teamPageCachedErrorValues(harness).some((error) =>
        error.includes(PRIVATE_ACTION_ERROR_CANARY),
      ),
    ).toBe(false);
    expect(appLogs().includes(PRIVATE_ACTION_ERROR_CANARY)).toBe(false);
    expect(
      teamProfileRecordHttpBoundary.calls.filter(
        (call) =>
          call.url.endsWith(
            "/api/v3/environments/env-a/profile-records/team-rename-profile/name",
          ) && call.method === "POST",
      ),
    ).toHaveLength(1);

    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: "team-rename-profile",
        harnessId: "claude",
        recordRevision: "2",
        name: "Team renamed profile",
      },
    };
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => {
      expect(teamProfileRecordReadCount()).toBe(3);
      expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    });
    expect(
      teamProfileRecordHttpBoundary.calls.filter(
        (call) =>
          call.url.endsWith(
            "/api/v3/environments/env-a/profile-records/team-rename-profile/name",
          ) && call.method === "POST",
      ),
    ).toHaveLength(2);
  });

  it("keeps a post-add color refusal in the signed-in result through the real boundary", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([]),
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          configurationItem({
            kind: "managed_profile",
            key: "claude:team-created-profile",
            value: {
              name: "New team account",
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
        "providers.list": () => ({
          providers: [claudeLoginProviderRow()],
          native: null,
          offersSignIns: true,
        }),
        "providers.startLogin": () => teamLoginStartedAnswer(),
        "providers.awaitLogin": () => {
          teamProfileRecordHttpBoundary.list = {
            status: 200,
            body: teamProfileRecordsBody([
              teamProfileRecord({
                profileId: "team-created-profile",
                harnessId: "claude",
                name: "New team account",
                readerLabel: "live",
                kind: "oauth_code",
              }),
            ]),
          };
          return teamAwaitLoginOutcomeAnswer({
            kind: "signed-in",
            profileId: "team-created-profile",
          });
        },
      },
      "providers",
    );
    negotiateMethods({
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 5 },
    });
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    admitCurrentUserToTeamWindow();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a profile" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    // Only a picked color is saved after sign-in.
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Use color #8b5cf6" }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );

    expect(
      await within(dialog).findByText(
        "The account was signed in, but the profile color could not be saved.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeNull();
    await waitFor(() => {
      expect(
        teamProfileRecordHttpBoundary.calls.filter(
          (call) =>
            call.url.endsWith(
              "/api/v3/environments/env-a/items/managed_profile",
            ) && call.method === "PUT",
        ),
      ).toHaveLength(1);
    });
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1);
  });
});

describe("Cloud provider writes", () => {
  const keysPath = "/api/v3/environments/env-a/model-provider-keys";
  const openAI = {
    harnessId: "opencode",
    modelProviderId: "openai",
    state: "live",
  };
  const hostMode = {
    kind: "host",
    hostId: reachableHost.hostId,
    hostDisplayName: "Mac",
    environmentName: "Acme",
    overridesReady: true,
    focusKey: null,
    offlineNote: null,
    nativeProviders: [],
    liveClient: null,
    overrides: [],
  } as const;

  async function editor(
    extra: Parameters<typeof mountSignedInTeamPage>[1],
  ): Promise<TeamPageHarness> {
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers(() => []),
      ...extra,
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    return harness;
  }

  function renderModels(
    harness: TeamPageHarness,
    mode: CloudModelProvidersMode,
    modelProviderKeys: readonly (typeof openAI)[],
  ): void {
    harness.cloudResponses.set(`GET ${keysPath}`, () =>
      authnAnswer(200, { modelProviderKeys }),
    );
    render(
      <CloudModelProvidersSection
        environmentId="env-a"
        providerId="opencode"
        items={[]}
        canEdit
        mode={mode}
      />,
      { wrapper: harness.Wrapper },
    );
  }

  it("keeps a Connect draft through visibility conflicts and both disconnect refusals", async () => {
    const harness = await editor({
      "environment.configuration.items.put": () => ({
        outcome: "conflict",
        current: null,
      }),
    });
    const disconnectPath = `DELETE ${keysPath}/opencode/openai`;
    harness.cloudResponses.set(disconnectPath, () => authnAnswer(403, {}));
    renderModels(
      harness,
      {
        kind: "environment",
        hosts: [],
        summary: undefined,
      },
      [openAI],
    );
    const toggle = await screen.findByRole("switch", {
      name: "Show OpenAI in Traycer",
    });
    await userEvent.click(screen.getByRole("button", { name: "Connect Groq" }));
    fireEvent.change(screen.getByLabelText("Groq API key"), {
      target: { value: "synthetic-unsaved-draft" },
    });
    await userEvent.click(toggle);
    await screen.findByText("Changed by another member a moment ago");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const disconnect = screen.getByRole("button", {
      name: "Disconnect OpenAI",
    });
    await waitFor(() => expect(disconnect).toHaveProperty("disabled", false));
    await userEvent.click(disconnect);
    await screen.findByText(
      "You no longer have access to change these settings.",
    );
    harness.cloudResponses.set(disconnectPath, () =>
      authnAnswer(500, { error: PRIVATE_ACTION_ERROR_CANARY }),
    );
    await waitFor(() => expect(disconnect).toHaveProperty("disabled", false));
    await userEvent.click(disconnect);
    await screen.findByText("Couldn't change this key.");
    expect(document.body.textContent).not.toContain(
      PRIVATE_ACTION_ERROR_CANARY,
    );
    expect(screen.getByLabelText("Groq API key")).toHaveProperty(
      "value",
      "synthetic-unsaved-draft",
    );
  });

  it("deletes a host visibility override when the switch returns to the environment value", async () => {
    const harness = await editor({});
    const path = `/api/v3/environments/env-a/host-overrides/${hostMode.hostId}/model_provider_config`;
    harness.cloudResponses.set(`DELETE ${path}`, () =>
      authnAnswer(200, { outcome: "saved", revision: 5 }),
    );
    renderModels(
      harness,
      {
        ...hostMode,
        overrides: [
          {
            hostId: hostMode.hostId,
            kind: "model_provider_config",
            key: "opencode:openai",
            revision: "4",
            value: { hidden: true },
            updatedAt: "2026-12-01T00:00:00Z",
          },
        ],
      },
      [openAI],
    );
    const toggle = await screen.findByRole("switch", {
      name: "Show OpenAI in Traycer",
    });
    await userEvent.click(toggle);
    await waitFor(() => {
      const deletion = harness.queryClient
        .getMutationCache()
        .find({ mutationKey: hostOverrideMutationKeys.delete() });
      expect(deletion?.state.data).toMatchObject({ outcome: "saved" });
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("blocks a second native removal after a key refresh closes the first pending prompt", async () => {
    const removal = Promise.withResolvers<void>();
    onTestFinished(() => removal.resolve());
    const harness = await editor({
      "providers.modelProviderAuth": async () => {
        await removal.promise;
        return { result: { kind: "done" as const } };
      },
    });
    const refresh = Promise.withResolvers<void>();
    onTestFinished(() => refresh.resolve());
    renderModels(
      harness,
      {
        ...hostMode,
        liveClient: resolveNamedHostClient(
          requireTeamEnvironmentAuthnBinding(),
          hostMode.hostId,
        ),
        nativeProviders: ["OpenAI", "Groq"].map((name) => ({
          id: name.toLowerCase(),
          name,
          sourceLabel: "API key",
          canDisconnect: true,
          configDeclaredCustom: false,
        })),
      },
      [],
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove OpenAI" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(harness.paramsOf("providers.modelProviderAuth")).toHaveLength(1),
    );
    harness.cloudResponses.set(`GET ${keysPath}`, async () => {
      await refresh.promise;
      return authnAnswer(200, { modelProviderKeys: [] });
    });
    const reading = harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.modelProviderKeys(
        "env-a",
        TEAM_TEST_VIEWER,
      ),
      exact: true,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    refresh.resolve();
    await reading;
    const second = await screen.findByRole("button", { name: "Remove Groq" });
    expect(second).toHaveProperty("disabled", true);
    removal.resolve();
    await waitFor(() => expect(second).toHaveProperty("disabled", false));
    await userEvent.click(second);
    expect((await screen.findByRole("dialog")).textContent).toContain("Groq");
    expect(harness.paramsOf("providers.modelProviderAuth")).toHaveLength(1);
  });

  function PackEditor() {
    const query = useConfigurationProviderItemsQuery();
    if (query.data === undefined) return null;
    return (
      <TeamPackItem
        providerName="Claude Code"
        packId="claude"
        item={
          query.data.find(
            (item) => item.kind === "pack_policy" && item.key === "claude",
          ) ?? null
        }
        host={{
          hostId: reachableHost.hostId,
          client: resolveNamedHostClient(
            requireTeamEnvironmentAuthnBinding(),
            reachableHost.hostId,
          ),
          packId: "claude",
          macosRequirement: null,
          managedVersionsUnavailable: null,
          managedVersions: {
            autoDownload: true,
            pinnedVersion: null,
            updateAvailable: null,
            sharedWithProviders: [],
            totalSizeBytes: null,
            available: [
              {
                version: "3.0.0",
                sizeBytes: 1,
                certification: "eligible",
                recommended: false,
                current: false,
                installState: { status: "installed" },
              },
            ],
          },
        }}
        onOutcome={() => undefined}
      />
    );
  }

  it.each(["absent", "failed then absent"])(
    "reconciles a new pin deleted before its first list refresh (%s)",
    async (answer) => {
      const held = Promise.withResolvers<void>();
      onTestFinished(() => held.resolve());
      let saves = 0;
      let refreshing = false;
      let fail = answer === "failed then absent";
      const harness = await editor({
        "environment.configuration.items.put": () => {
          saves += 1;
          return { outcome: "saved" as const, revision: saves === 1 ? 4 : 6 };
        },
      });
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/items",
        async (request) => {
          const kind = new URL(request.url).searchParams.get("kind");
          if (kind === "pack_policy" && saves === 1) {
            refreshing = true;
            await held.promise;
            if (fail) return authnAnswer(500, {});
          }
          return authnAnswer(200, { items: [] });
        },
      );
      negotiateMethodsOn(reachableHost.hostId, {
        "providers.installPackVersion": { major: 1, minor: 0 },
        "providers.removePackVersion": { major: 1, minor: 0 },
        "providers.usePackVersion": { major: 1, minor: 2 },
        "providers.setPackPolicy": { major: 1, minor: 1 },
      });
      render(<PackEditor />, { wrapper: harness.Wrapper });
      const managed = within(
        await screen.findByTestId("environment-cli-managed"),
      );
      await userEvent.click(
        managed.getByRole("button", { name: "claude CLI version" }),
      );
      await userEvent.click(
        await screen.findByRole("button", { name: "Use 3.0.0" }),
      );
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(refreshing).toBe(true));
      await managed.findByText("3.0.0");
      held.resolve();
      if (fail) {
        const { queryKey } = environmentCloudQuery(
          "environment.configuration.items",
          { environmentId: "env-a" },
          TEAM_TEST_VIEWER,
          ["providers"],
        );
        await waitFor(() =>
          expect(harness.queryClient.getQueryState(queryKey)?.status).toBe(
            "error",
          ),
        );
        expect(managed.getByText("3.0.0")).toBeTruthy();
        fail = false;
        await harness.queryClient.invalidateQueries({ queryKey, exact: true });
      }
      await managed.findByText("Latest");
      const updates = screen.getByRole("switch", {
        name: "Download updates automatically",
      });
      expect(updates.getAttribute("aria-checked")).toBe("true");
      await userEvent.click(updates);
      await waitFor(() => expect(saves).toBe(2));
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toMatchObject([
        {
          revision: null,
          value: { pinnedVersion: "3.0.0", autoDownload: true },
        },
        { revision: null, value: { pinnedVersion: null, autoDownload: false } },
      ]);
    },
  );

  it("discards a deleted pack pin and ignores the earlier save when recreating the policy", async () => {
    const held = Promise.withResolvers<void>();
    onTestFinished(() => held.resolve());
    const harness = await editor({
      "environment.configuration.items.put": async () => {
        await held.promise;
        return { outcome: "saved" as const, revision: 4 };
      },
    });
    const row = (present: boolean) => (
      <TeamPackItem
        providerName="Claude Code"
        packId="claude"
        item={present ? pack("1.2.0", 3) : null}
        host={null}
        onOutcome={() => undefined}
      />
    );
    const view = render(row(true), { wrapper: harness.Wrapper });
    const updates = screen.getByRole("switch", {
      name: "Download updates automatically",
    });
    const puts = () => harness.paramsOf("environment.configuration.items.put");
    await userEvent.click(updates);
    await waitFor(() => expect(puts()).toHaveLength(1));
    view.rerender(row(false));
    expect(screen.getByText("Latest")).toBeTruthy();
    expect(updates).toHaveProperty("disabled", true);
    held.resolve();
    await waitFor(() => expect(updates).toHaveProperty("disabled", false));
    expect(updates.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Latest")).toBeTruthy();
    await userEvent.click(updates);
    await waitFor(() =>
      expect(updates.getAttribute("aria-checked")).toBe("false"),
    );
    expect(puts()).toMatchObject([
      { revision: 3, value: { pinnedVersion: "1.2.0", autoDownload: false } },
      { revision: null, value: { pinnedVersion: null, autoDownload: false } },
    ]);
  });
});
