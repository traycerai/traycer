import { EnvironmentSidebarGroupTop } from "../../environment/environment-sidebar-switcher";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostSettingsEntry } from "../../environment/host-settings-entry";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import {
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  environmentPickValue,
  PERSONAL_PICK,
} from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";

import {
  PLACING_HOST,
  useSettingsHostScopeStore,
} from "@/stores/settings/settings-host-scope-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const binding = vi.hoisted(() => ({ teamId: "team-a" }));
vi.mock("@/components/settings/host-scope/use-host-scope", () => ({
  WINDOW_HOST_SELECTION: {
    scopedHostId: null,
    setScopedHostId: () => undefined,
  },
  useHostScopeFor: () =>
    hostScopeFixture({
      hostId: "host-a",
      hosts: [hostScopeOptionFixture({ hostId: "host-a" })],
    }),
}));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({ listsResolved: true, listsFailed: false }),
}));
vi.mock(
  "@/components/settings/environment/use-environment-status-model",
  () => ({
    useEnvironmentStatusModel: () => ({
      picker: { localRows: [], defaultPick: { kind: "personal" } },
      statuses: new Map([["host-a", environmentStatusFixture({})]]),
    }),
  }),
);
// The computer's own binding read, which needs no cloud verdict.
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  readsHostBindingsFromPool: () => false,
  useHostEnvironmentBindings: () => ({
    accountByHostId: new Map(),
    byHostId: new Map([
      [
        "host-a",
        { explicit: true, environment: { environmentId: binding.teamId } },
      ],
    ]),
    failedHostIds: [],
    retryFailed: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => ({
    environmentId: "personal",
    resolved: true,
    retry: () => undefined,
  }),
}));
vi.mock("@/components/settings/personal/use-personal-computers", () => ({
  usePersonalComputers: () => ({
    computers: [],
    statuses: new Map(),
    versions: new Map(),
    participants: [],
  }),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () => new Map([["host-a", true]]),
}));
vi.mock("@/lib/host/session-connectivity", () => ({
  redialHostForRetry: () => undefined,
}));

/** Another surface that read team-b's computers and was refused. */
function TeamBMembers(): null {
  useHostsRunningConfiguration({ kind: "team", environmentId: "team-b" }, true);
  return null;
}

beforeEach(() => {
  binding.teamId = "team-a";
  useSettingsHostScopeStore.setState({ providerRequest: null });
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "remembered" },
  });
});
afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useSettingsHostScopeStore.getState().reset();
});

it("blocks the remembered editor when the computer moves to a refused Team without a cloud verdict", async () => {
  const harness = mountTeamPage({ kind: "host" }, {});
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "me" },
  });
  const hostReads: string[] = [];
  harness.cloudResponses.set("GET /api/v3/environments/team-a/hosts", () => {
    hostReads.push("team-a");
    return new Promise(() => undefined);
  });
  harness.cloudResponses.set("GET /api/v3/environments/team-b/hosts", () => {
    hostReads.push("team-b");
    return {
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    };
  });
  render(<TeamBMembers />, { wrapper: harness.Wrapper });
  await waitFor(() => expect(hostReads).toEqual(["team-b"]));
  armSettingsOpenIntent({
    section: "providers",
    draft: null,
    tab: null,
    resetToGeneral: false,
    hostId: "host-a",
    provider: {
      harnessId: "codex",

      profileId: "work",
      startSignIn: true,
    },
  });
  const page = () => (
    <HostSettingsEntry>
      <div>Remembered page</div>
    </HostSettingsEntry>
  );
  const control = render(page(), { wrapper: harness.Wrapper });
  await waitFor(() => expect(hostReads).toEqual(["team-b", "team-a"]));
  act(() => {
    useAuthStore.setState({ status: "unverified" });
  });
  binding.teamId = "team-b";
  control.rerender(page());
  // No read of team-b can be made, so its cached refusal ends the wait as a
  // failed read does.
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.queryByText("Remembered page")).toBeNull();
  expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("host-a");
  expect(hostReads).toEqual(["team-b", "team-a"]);
});

it.each(["same", "different", "completed"] as const)(
  "choosing Personal retires only pending provider links (%s)",
  async (item) => {
    const harness = mountTeamPage(personalPoolSource(), {});
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "me" },
    });
    const read = vi.fn(() => new Promise<never>(() => undefined));
    harness.cloudResponses.set("GET /api/v3/environments/team-a/hosts", read);
    if (item !== "different")
      useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
    armSettingsOpenIntent({
      section: "providers",
      draft: null,
      tab: null,
      resetToGeneral: false,
      hostId: "host-a",
      provider: { harnessId: "codex" },
    });
    render(
      <>
        <EnvironmentSidebarGroupTop
          label="Environment"
          globalScope={hostScopeFixture({})}
          mode={{
            kind: "modal",
            activeSection: "providers",
            onSelect: () => undefined,
          }}
          variant="rail"
        />
        <HostSettingsEntry>
          <div>Provider settings</div>
        </HostSettingsEntry>
      </>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(useSettingsHostScopeStore.getState().editing).toBe(PLACING_HOST);
    expect(screen.queryByText("Provider settings")).toBeNull();

    if (item === "completed") {
      act(() =>
        useSettingsHostScopeStore
          .getState()
          .completeHostEntry(
            { hostId: "host-a", name: "Workstation" },
            PERSONAL_PICK,
          ),
      );
      expect(useSettingsHostScopeStore.getState().editing).toBe(
        environmentPickValue(PERSONAL_PICK),
      );
      expect(await screen.findByText("Provider settings")).toBeTruthy();
    }

    fireEvent.click(screen.getByRole("button", { name: "Switch environment" }));
    const personal = await screen.findByRole("option", {
      name: /^Personal\s*Individual$/,
    });
    expect(personal.getAttribute("data-checked") === "true").toBe(
      item !== "different",
    );
    fireEvent.click(personal);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsHostScopeStore.getState().editing).toBe(
      item === "completed" ? environmentPickValue(PERSONAL_PICK) : null,
    );
    expect(await screen.findByText("Provider settings")).toBeTruthy();
  },
);
