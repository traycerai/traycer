import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { OrganizationHistoryFilters } from "@/components/organization/organization-history-controls";
import {
  DEFAULT_HISTORY_SEARCH,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";

const state = vi.hoisted(() => {
  const view: OrganizationView = {
    catalog: [],
    // A group an older host still sends: the filters draw none of it.
    groups: {
      version: "0",
      groups: [
        { groupId: "group-1", name: "Backend", color: "#445566", position: 0 },
      ],
      memberships: [],
    },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  const organization = {
    supported: true,
    userId: "user-1",
    readView: () => view,
    subscribeView: () => () => undefined,
    client: {},
    register: vi.fn(
      (_key: string, _taskIds: readonly string[]) => () => undefined,
    ),
    openDialog: vi.fn(),
    command: vi.fn(() => Promise.resolve()),
    refresh: vi.fn(() => Promise.resolve()),
  };
  const facets = {
    organizationFacets: {
      labelNames: ["Imported", "Review", "Automation"],
    },
  };
  return {
    organization,
    facets,
  };
});

vi.mock("@/hooks/organization/organization-context", async (load) => {
  const actual =
    await load<typeof import("@/hooks/organization/organization-context")>();
  const { organizationViewHookOverrides } =
    await import("@/__tests__/organization-view-source");
  return {
    ...actual,
    useOrganization: () => state.organization,
    ...organizationViewHookOverrides(
      () => state.organization.readView(),
      actual.taskOrganization,
    ),
  };
});

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({
    data: state.facets,
    isPending: false,
    isError: false,
  }),
}));

function renderFilters(
  search: HistorySearchState | undefined,
  onSearchChange: ((patch: HistorySearchPatch) => void) | undefined,
) {
  return render(
    <OrganizationHistoryFilters
      search={search ?? DEFAULT_HISTORY_SEARCH}
      onSearchChange={onSearchChange ?? vi.fn()}
    />,
  );
}

afterEach(() => {
  cleanup();
});

describe("organization history filters", () => {
  it("uses shared facets without adding per-section search fields", () => {
    renderFilters(undefined, undefined);

    expect(screen.getByText("Labels")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Imported" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Automation" })).toBeTruthy();
    expect(screen.queryByPlaceholderText("Search labels…")).toBeNull();
  });

  it("offers no filter by the groups an older host still sends", () => {
    renderFilters(undefined, undefined);

    expect(screen.queryByText("Groups")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Backend" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "No group" })).toBeNull();
  });

  it("offers names that differ only by accents as one option, checked by the saved filter, and names that differ only by an emoji as two", async () => {
    const user = userEvent.setup();
    const onSearchChange = vi.fn<(patch: HistorySearchPatch) => void>();
    const facetLabelNames = state.facets.organizationFacets.labelNames;
    state.facets.organizationFacets.labelNames = ["ìnfra", "🦋", "🐼"];
    try {
      renderFilters(
        { ...DEFAULT_HISTORY_SEARCH, labelNames: ["Infra"] },
        onSearchChange,
      );

      const options = screen.getAllByRole("checkbox");
      expect(options).toHaveLength(3);
      const checked = options.filter(
        (option) => option.getAttribute("aria-checked") === "true",
      );
      expect(checked).toHaveLength(1);
      for (const name of ["🦋", "🐼"])
        expect(
          screen.getByRole("checkbox", { name }).getAttribute("aria-checked"),
        ).toBe("false");

      await user.click(screen.getByRole("checkbox", { name: "🦋" }));
      expect(onSearchChange).toHaveBeenLastCalledWith({
        labelNames: ["Infra", "🦋"],
      });
      await user.click(checked[0]);
      expect(onSearchChange).toHaveBeenLastCalledWith({ labelNames: [] });
    } finally {
      state.facets.organizationFacets.labelNames = facetLabelNames;
    }
  });

  it("sends the label match mode as a patch of its own", async () => {
    const user = userEvent.setup();
    const onSearchChange = vi.fn<(patch: HistorySearchPatch) => void>();
    renderFilters(
      { ...DEFAULT_HISTORY_SEARCH, labelNames: ["Imported", "Review"] },
      onSearchChange,
    );

    expect(screen.getAllByRole("button", { name: "AND" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "AND" }));

    expect(onSearchChange.mock.calls[0]?.[0]).toEqual({ labelMode: "all" });
  });
});
