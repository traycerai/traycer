import { useLayoutEffect } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { useApplyRequestedSandboxesConfiguration } from "@/hooks/sandboxes/use-apply-requested-sandboxes-configuration";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  requestSandboxesPageConfiguration,
  useSandboxesPageStore,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

// The account's configurations as the Sandboxes page reads them: a team whose
// environment is not known until a test says so.
const reads = vi.hoisted(
  (): {
    configurations: SandboxPageConfiguration[];
    complete: boolean;
    personal: {
      readonly environmentId: string | null;
      readonly resolved: boolean;
    };
  } => ({
    configurations: [],
    complete: false,
    personal: { environmentId: "env-me", resolved: true },
  }),
);
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => reads.personal,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importActual) => ({
    ...(await importActual<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: reads.configurations,
      teamEnvironmentIds: new Set(
        reads.configurations.flatMap((configuration) =>
          configuration.kind === "team" ? [configuration.environmentId] : [],
        ),
      ),
      complete: reads.complete,
    }),
  }),
);

const TEAM = {
  kind: "team",
  teamId: "team-a",
  teamName: "Acme",
  environmentId: "env-a",
} as const;
const OTHER_TEAM = {
  kind: "team",
  teamId: "team-b",
  teamName: "Globex",
  environmentId: "env-b",
} as const;

afterEach(() => {
  cleanup();
  reads.configurations = [];
  reads.complete = false;
  reads.personal = { environmentId: "env-me", resolved: true };
  useSandboxesPageStore.setState({ requestedConfiguration: null });
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
  useSettingsSearchStore.getState().clearReveal();
});

describe("useApplyRequestedSandboxesConfiguration", () => {
  it("moves the pick to the team the page was opened on once its environment is known", () => {
    const view = renderHook(() => useApplyRequestedSandboxesConfiguration());
    act(() => {
      requestSandboxesPageConfiguration({ kind: "team", teamId: "team-a" });
    });

    reads.configurations = [TEAM];
    reads.complete = true;
    view.rerender();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });

  const ANCHOR = "sandbox-setup-history-windows";

  function requestSetup(environmentId: string): void {
    act(() => {
      requestSandboxesPageConfiguration({
        kind: "setup",
        environmentId,
        anchor: ANCHOR,
      });
    });
  }

  it.each([
    ["a team's", "env-b", { kind: "team", environmentId: "env-b" }],
    ["the person's own", "env-me", PERSONAL_PICK],
  ])(
    "moves the pick to %s setup and asks for its anchor",
    (_, environmentId, pick) => {
      reads.configurations = [TEAM, OTHER_TEAM];
      reads.complete = true;
      renderHook(() => useApplyRequestedSandboxesConfiguration());

      requestSetup(environmentId);

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
      expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
        section: "sandboxes",
        anchor: ANCHOR,
      });
      expect(
        useSandboxesPageStore.getState().requestedConfiguration,
      ).toBeNull();
    },
  );

  it("leaves the pick alone for a setup that is none of theirs", () => {
    reads.configurations = [TEAM];
    reads.complete = true;
    const pick = { kind: "team", environmentId: "env-a" } as const;
    useSettingsEnvironmentPickStore.getState().setPick(pick);
    renderHook(() => useApplyRequestedSandboxesConfiguration());

    requestSetup("env-gone");

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });

  it("waits for Personal before deciding a setup that is no team's", () => {
    reads.configurations = [TEAM];
    reads.complete = true;
    reads.personal = { environmentId: null, resolved: false };
    const view = renderHook(() => useApplyRequestedSandboxesConfiguration());

    requestSetup("env-me");
    expect(
      useSandboxesPageStore.getState().requestedConfiguration,
    ).not.toBeNull();

    reads.personal = { environmentId: "env-me", resolved: true };
    view.rerender();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });

  it("keeps a pick made while the team's environment was still unknown", () => {
    const view = renderHook(() => useApplyRequestedSandboxesConfiguration());
    act(() => {
      requestSandboxesPageConfiguration({ kind: "team", teamId: "team-a" });
    });
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    });

    reads.configurations = [TEAM];
    reads.complete = true;
    view.rerender();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });

  it("applies a request made between its render and its effect, not the one it replaced", () => {
    reads.configurations = [TEAM, OTHER_TEAM];
    reads.complete = true;
    act(() => {
      requestSandboxesPageConfiguration({ kind: "team", teamId: "team-a" });
    });

    renderHook(() => {
      useApplyRequestedSandboxesConfiguration();
      // A later opening, published in the layout phase of the same commit.
      useLayoutEffect(() => {
        requestSandboxesPageConfiguration({ kind: "team", teamId: "team-b" });
      }, []);
    });

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-b",
    });
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });
});
