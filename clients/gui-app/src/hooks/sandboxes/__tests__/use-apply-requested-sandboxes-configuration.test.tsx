import { useLayoutEffect } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SANDBOX_ROW_FILTER_NONE,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import { useApplyRequestedSandboxesConfiguration } from "@/hooks/sandboxes/use-apply-requested-sandboxes-configuration";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  filterSandboxesList,
  requestSandboxesPageConfiguration,
  resetSandboxesPage,
  sandboxSettingsRowAnchor,
  selectSandboxesListPage,
  selectSandboxesTab,
  selectSandboxes,
  useSandboxesPageStore,
} from "@/stores/sandboxes/sandboxes-page-store";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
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
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: reads.configurations,
      teamEnvironmentIds: new Set(
        reads.configurations.flatMap((configuration) =>
          configuration.kind === "team" && configuration.environmentId !== null
            ? [configuration.environmentId]
            : [],
        ),
      ),
      complete: reads.complete,
      personalEnvironmentId: null,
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
  resetSandboxesPage();
  clearSandboxPageRequest();
  useSettingsSearchStore.setState({ pendingReveal: null });
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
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

  const ANCHOR = "sandbox-setup-build-windows";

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
    [
      "a team's",
      "env-b",
      { kind: "team", environmentId: "env-b" },
      "team:team-b",
    ],
    ["the person's own", "env-me", PERSONAL_PICK, "personal"],
  ])(
    "moves the pick to %s setup, opens its Setup tab and asks for its anchor",
    (_, environmentId, pick, key) => {
      reads.configurations = [{ kind: "personal" }, TEAM, OTHER_TEAM];
      reads.complete = true;
      renderHook(() => useApplyRequestedSandboxesConfiguration());

      requestSetup(environmentId);

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
      expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
        section: "sandboxes",
        anchor: ANCHOR,
      });
      expect(useSandboxesPageStore.getState().views.get(key)?.tab).toBe(
        "setup",
      );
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
    selectSandboxesTab("team:team-a", "setup");
    renderHook(() => useApplyRequestedSandboxesConfiguration());

    requestSetup("env-gone");

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
    expect(useSandboxesPageStore.getState().views.get("team:team-a")?.tab).toBe(
      "list",
    );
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

  it("opens the requested configuration on its list, leaving the rest of its view and other configurations", () => {
    reads.configurations = [TEAM];
    reads.complete = true;
    const filter = {
      ...SANDBOX_ROW_FILTER_NONE,
      segment: "awake",
      kind: "sandbox",
      search: "api",
    } as const;
    selectSandboxesTab("personal", "setup");
    selectSandboxesTab("team:team-a", "setup");
    filterSandboxesList("team:team-a", filter);
    selectSandboxesListPage("team:team-a", 2);
    selectSandboxes("team:team-a", () => new Set(["sbx_1"]));
    renderHook(() => useApplyRequestedSandboxesConfiguration());

    act(() => {
      requestSandboxesPageConfiguration({ kind: "team", teamId: "team-a" });
    });

    const { views } = useSandboxesPageStore.getState();
    expect(views.get("team:team-a")).toEqual({
      tab: "list",
      filter,
      page: 2,
      openRow: null,
      selectedIds: new Set(["sbx_1"]),
    });
    expect(views.get("personal")?.tab).toBe("setup");
  });

  it("opens a single sandbox's list tab, requests its row reveal, and makes no page request", () => {
    reads.configurations = [TEAM];
    reads.complete = true;
    selectSandboxesTab("team:team-a", "setup");
    renderHook(() => useApplyRequestedSandboxesConfiguration());

    act(() => {
      requestSandboxesPageConfiguration({
        kind: "sandbox",
        summary: { id: "sbx-1", environmentId: "env-a", createdBy: null },
      });
    });

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
    expect(useSandboxesPageStore.getState().views.get("team:team-a")?.tab).toBe(
      "list",
    );
    expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
      section: "sandboxes",
      anchor: sandboxSettingsRowAnchor("sbx-1"),
    });
    expect(useSandboxPageRequestStore.getState().request).toBeNull();
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });

  const IDLE_FILTER = { ...SANDBOX_ROW_FILTER_NONE, nothingRunning: true };

  function requestIdle(
    configuration:
      | { readonly kind: "personal" }
      | { readonly kind: "team"; readonly teamId: string },
  ): void {
    act(() => {
      requestSandboxesPageConfiguration({
        kind: "filter",
        configuration,
        filter: IDLE_FILTER,
      });
    });
  }

  it("opens Personal's list with the requested filter", () => {
    reads.configurations = [{ kind: "personal" }, TEAM];
    reads.complete = true;
    selectSandboxesTab("personal", "setup");
    renderHook(() => useApplyRequestedSandboxesConfiguration());

    requestIdle({ kind: "personal" });

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(
      useSandboxesPageStore.getState().views.get("personal"),
    ).toMatchObject({ tab: "list", filter: IDLE_FILTER });
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });

  it("applies a team's filter once its environment is known", () => {
    selectSandboxesTab("team:team-a", "setup");
    const view = renderHook(() => useApplyRequestedSandboxesConfiguration());

    requestIdle({ kind: "team", teamId: "team-a" });
    expect(
      useSandboxesPageStore.getState().requestedConfiguration,
    ).not.toBeNull();

    reads.configurations = [TEAM];
    reads.complete = true;
    view.rerender();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
    expect(
      useSandboxesPageStore.getState().views.get("team:team-a"),
    ).toMatchObject({ tab: "list", filter: IDLE_FILTER });
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });

  it("leaves the shown configuration's filter when the requested team never resolves", () => {
    reads.configurations = [OTHER_TEAM];
    reads.complete = true;
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId: "env-b" });
    const kept = { ...SANDBOX_ROW_FILTER_NONE, search: "api" };
    filterSandboxesList("team:team-b", kept);
    renderHook(() => useApplyRequestedSandboxesConfiguration());

    requestIdle({ kind: "team", teamId: "team-a" });

    expect(
      useSandboxesPageStore.getState().views.get("team:team-b")?.filter,
    ).toEqual(kept);
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });

  it("leaves Personal's tab alone when an open fails while an unread team is picked", () => {
    reads.configurations = [{ kind: "personal" }];
    reads.complete = true;
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId: "env-b" });
    selectSandboxesTab("personal", "setup");
    renderHook(() => useApplyRequestedSandboxesConfiguration());

    act(() => {
      requestSandboxesPageConfiguration({ kind: "team", teamId: "team-a" });
    });

    expect(useSandboxesPageStore.getState().views.get("personal")?.tab).toBe(
      "setup",
    );
    expect(useSandboxesPageStore.getState().requestedConfiguration).toBeNull();
  });
});
