import "../../../../../__tests__/test-browser-apis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import { ConfigurationScopePanel } from "@/components/settings/environment/configuration-scope-panel";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  mountSignedInTeamPage,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

const detailHost = vi.hoisted((): { host: HostScopeOption | null } => ({
  host: null,
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({
      hosts: detailHost.host === null ? [] : [detailHost.host],
      listsFailed: false,
    }),
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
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
  useHostClientForHostId: () => null,
}));

const HOST_ID = "sbx-host";

/** Personal, read on a team's computer: nothing on the page may be written. */
const PERSONAL_ON_TEAM_COMPUTER: ConfigurationSource = {
  kind: "pool",
  configuration: "personal",
  environmentId: "env-a",
  roomId: "room-a",
  providerHandle: "handle-a",
  effectiveRole: "owner",
  transportReadOnly: true,
};

function sandboxOf(ownerKind: HostScopeSandbox["ownerKind"]): HostScopeSandbox {
  const summary = sandboxSummaryFixture({ hostId: HOST_ID });
  return {
    state: summary.state,
    registryState: summary.state,
    frozen: false,
    summary,
    ownerKind,
    teamOwned: ownerKind === "team",
  };
}

async function mountVariablesOf(sandbox: HostScopeSandbox | null) {
  detailHost.host = hostScopeOptionFixture({
    hostId: HOST_ID,
    name: "detail-box",
    isLocalMachine: false,
    isActive: false,
    sandbox,
  });
  const items: readonly EnvironmentConfigurationItem[] = [];
  const harness = mountSignedInTeamPage(PERSONAL_ON_TEAM_COMPUTER, {
    ...providerHandlers(() => [...items]),
    "environment.list": () => ({
      environments: [
        {
          environmentId: "env-a",
          ownerKind: "user" as const,
          ownerId: TEAM_TEST_VIEWER,
          roomId: "room-a",
          label: "Personal",
          effectiveRole: "owner" as const,
          kind: "personal" as const,
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
    "environment.host.list": () => ({
      hosts: [
        {
          ...reachableHost,
          hostId: HOST_ID,
          hostLabel: "detail-box",
          hostPlatform: "linux",
        },
      ],
    }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  useSettingsHostScopeStore.setState({
    hostByEnvironment: {
      "team:env-a": { hostId: HOST_ID, name: "detail-box" },
    },
  });
  armSettingsOpenIntent({
    section: "shell",
    tab: "host-overrides",
    hostId: HOST_ID,
    draft: null,
    resetToGeneral: false,
  });
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides/summary",
    () => jsonEnvironmentAnswer({ hosts: [] }),
  );
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  render(
    <ConfigurationScopePanel section="shell" environmentId="env-a">
      {() => null}
    </ConfigurationScopePanel>,
    { wrapper: harness.Wrapper },
  );
}

describe("A person's own sandbox on Personal while the window is on a team's computer", () => {
  afterEach(() => {
    cleanup();
    detailHost.host = null;
    useHostsPageStore.getState().reset();
    useSettingsHostScopeStore.getState().reset();
    resetTeamPageHarness();
  });

  it.each([
    { what: "an own sandbox", sandbox: sandboxOf("user"), locked: false },
    {
      what: "a sandbox whose owner is unknown",
      sandbox: sandboxOf("unknown"),
      locked: true,
    },
    { what: "a computer", sandbox: null, locked: true },
  ])(
    "draws the host Variables editor’s Add a variable with locked $locked on $what",
    async ({ sandbox, locked }) => {
      await mountVariablesOf(sandbox);
      const add = await screen.findByRole<HTMLButtonElement>("button", {
        name: "Add a variable",
      });
      expect(add.disabled).toBe(locked);
    },
  );
});
