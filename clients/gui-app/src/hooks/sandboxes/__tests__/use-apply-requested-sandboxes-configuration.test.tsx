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
  } => ({ configurations: [], complete: false }),
);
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
  resetSandboxesPage();
  clearSandboxPageRequest();
  useSettingsSearchStore.getState().clearReveal();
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
});
