import "../../../../__tests__/test-browser-apis";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostOverrideSummaryHostRead } from "@traycer-clients/shared/environment/host-overrides";
import {
  hostOverrideSummaryOf,
  useHostOverridesSummaryQuery,
} from "@/hooks/environment/use-host-overrides-summary-query";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import { jsonEnvironmentAnswer } from "../../../../__tests__/create-fake-runner-host";
import { teamEnvironments } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
});

function skillListFixture(): SkillList {
  return {
    reviewer: false,
    newSkillsMode: "self_evolving",
    newSkillsIn: null,
    followedSkillsPropose: false,
    skillsOn: true,
    agentsChangeSkills: true,
    laterTraycerSkillsOn: true,
    traycerSkills: [],
    skills: [
      {
        skillId: "skill-1",
        owner: { kind: "team", name: "Acme", environmentId: "env-a" },
        mode: "self_evolving",
        agentsPropose: false,
        agentsStoppedBy: null,
        pullRequests: [],
        source: null,
        reviewer: false,
        shared: null,
        usedInstead: null,
        inUse: {
          version: "v1",
          name: "Release Guide",
          description: "Release steps",
          places: [{ kind: "environment" }],
          changedAt: 1,
          by: null,
          on: true,
          mayTurn: false,
        },
        waiting: [],
      },
    ],
  };
}

describe("hostOverrideSummaryOf and useHostOverridesSummaryQuery", () => {
  it("maps every HostOverrideKind to compact summary fields in provider and kind order", () => {
    const raw: readonly HostOverrideSummaryHostRead[] = [
      {
        hostId: "host-a",
        overrideRevision: "4",
        entries: [
          { kind: "shell", key: "shell", effectiveEnvOs: "linux" },
          { kind: "host_variable", key: "LOCAL_PORT", effectiveEnvOs: null },
          { kind: "variable", key: "API_URL", effectiveEnvOs: "any" },
          {
            kind: "host_skill",
            key: "codex:docs-search",
            effectiveEnvOs: null,
          },
          {
            kind: "skill_provider_toggle",
            key: "claude:store:skill-1",
            effectiveEnvOs: null,
          },
          {
            kind: "skill_provider_toggle",
            key: "claude:builtin:code-review",
            effectiveEnvOs: null,
          },
          {
            kind: "mcp_server_toggle",
            key: "codex:srv-1",
            effectiveEnvOs: null,
          },
          {
            kind: "host_mcp_server",
            key: "opencode:local-db",
            effectiveEnvOs: null,
          },
          {
            kind: "model_provider_config",
            key: "opencode:openai",
            effectiveEnvOs: null,
          },
          {
            kind: "provider_auto_judge",
            key: "claude",
            effectiveEnvOs: null,
          },
          {
            kind: "host_env_override",
            key: "codex:EXTRA",
            effectiveEnvOs: null,
          },
          {
            kind: "env_override",
            key: "claude:DEBUG",
            effectiveEnvOs: "linux",
          },
          { kind: "provider_options", key: "claude", effectiveEnvOs: null },
          { kind: "cli_path", key: "claude", effectiveEnvOs: null },
        ],
      },
    ];

    const mapped = hostOverrideSummaryOf(raw);

    expect(mapped).toHaveLength(1);
    expect(mapped[0]?.entries).toEqual([
      { kind: "shell", key: "shell", harnessId: null },
      { kind: "host_variable", key: "LOCAL_PORT", harnessId: null },
      { kind: "variable", key: "API_URL", harnessId: null },
      { kind: "host_skill", key: "docs-search", harnessId: "codex" },
      {
        kind: "skill_provider_toggle",
        key: "store:skill-1",
        harnessId: "claude",
      },
      {
        kind: "skill_provider_toggle",
        key: "builtin:code-review",
        harnessId: "claude",
      },
      { kind: "mcp_server_toggle", key: "srv-1", harnessId: "codex" },
      { kind: "host_mcp_server", key: "local-db", harnessId: "opencode" },
      { kind: "model_provider_config", key: "openai", harnessId: "opencode" },
      { kind: "provider_auto_judge", key: "claude", harnessId: "claude" },
      { kind: "host_env_override", key: "EXTRA", harnessId: "codex" },
      { kind: "env_override", key: "DEBUG", harnessId: "claude" },
      { kind: "provider_options", key: "claude", harnessId: "claude" },
      { kind: "cli_path", key: "claude", harnessId: "claude" },
    ]);

    // Falls back to raw id/key when connector/skill names are unknown.
    const fallback = hostOverrideSummaryOf([
      {
        hostId: "host-b",
        overrideRevision: "1",
        entries: [
          {
            kind: "mcp_server_toggle",
            key: "codex:srv-missing",
            effectiveEnvOs: null,
          },
          {
            kind: "skill_provider_toggle",
            key: "claude:store:skill-missing",
            effectiveEnvOs: null,
          },
        ],
      },
    ]);
    expect(fallback[0]?.entries).toEqual([
      { kind: "mcp_server_toggle", key: "srv-missing", harnessId: "codex" },
      {
        kind: "skill_provider_toggle",
        key: "store:skill-missing",
        harnessId: "claude",
      },
    ]);
  });

  it("useHostOverridesSummaryQuery skips connector and skill name reads", async () => {
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      "environment.list": () => teamEnvironments,
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();

    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-a",
              overrideRevision: "2",
              entries: [
                { kind: "cli_path", key: "claude", effectiveEnvOs: null },
                { kind: "shell", key: "shell", effectiveEnvOs: "any" },
              ],
            },
          ],
        }),
    );

    const first = renderHook(
      () =>
        useHostOverridesSummaryQuery({ environmentId: "env-a", enabled: true }),
      { wrapper: harness.Wrapper },
    );

    await waitFor(() => {
      expect(first.result.current.data?.[0]?.entries).toEqual([
        {
          kind: "cli_path",
          key: "claude",
          harnessId: "claude",
        },
        {
          kind: "shell",
          key: "shell",
          harnessId: null,
        },
      ]);
    });
    expect(
      harness.cloudRequests.filter((req) => req.url.includes("/mcp-servers")),
    ).toHaveLength(0);

    first.unmount();
    cleanup();
    resetTeamPageHarness();

    const withRefs = mountSignedInTeamPage(poolSource("editor"), {
      "environment.list": () => teamEnvironments,
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();

    vi.spyOn(withRefs.auth, "skillsRequest").mockImplementation((route) =>
      Promise.resolve({
        kind: "answered",
        status: 200,
        text: JSON.stringify(
          route === "list" ? skillListFixture() : { skills: [] },
        ),
      }),
    );

    withRefs.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-a",
              overrideRevision: "3",
              entries: [
                {
                  kind: "mcp_server_toggle",
                  key: "codex:srv-1",
                  effectiveEnvOs: null,
                },
                {
                  kind: "skill_provider_toggle",
                  key: "claude:store:skill-1",
                  effectiveEnvOs: null,
                },
              ],
            },
          ],
        }),
    );

    const second = renderHook(
      () =>
        useHostOverridesSummaryQuery({ environmentId: "env-a", enabled: true }),
      { wrapper: withRefs.Wrapper },
    );

    await waitFor(() => {
      expect(second.result.current.data?.[0]?.entries).toEqual([
        {
          kind: "mcp_server_toggle",
          key: "srv-1",
          harnessId: "codex",
        },
        {
          kind: "skill_provider_toggle",
          key: "store:skill-1",
          harnessId: "claude",
        },
      ]);
    });
    expect(
      withRefs.cloudRequests.filter((req) =>
        /\/(mcp-servers|skills)(?:\?|$)/.test(req.url),
      ),
    ).toHaveLength(0);
  });
});
