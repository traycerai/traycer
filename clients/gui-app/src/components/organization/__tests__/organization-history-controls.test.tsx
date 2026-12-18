import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { OrganizationHistoryFilters } from "@/components/organization/organization-history-controls";
import { requireFactoryBadge } from "@/components/task-bots/__tests__/factory-badge-probe";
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
  const DEFAULT_FACET_LABELS = ["Imported", "Review", "Automation"];
  const facets = {
    organizationFacets: {
      labelNames: [...DEFAULT_FACET_LABELS],
    },
  };
  const initialHistoryVersion = (): SchemaVersion | null | false => ({
    major: 1,
    minor: 3,
  });
  return {
    organization,
    facets,
    defaultFacetLabels: DEFAULT_FACET_LABELS,
    historyVersion: initialHistoryVersion(),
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

vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => state.historyVersion,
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
  state.historyVersion = { major: 1, minor: 3 };
  state.facets.organizationFacets.labelNames = [...state.defaultFacetLabels];
  cleanup();
});

describe("organization history filters", () => {
  it("uses shared facets without adding per-section search fields", () => {
    renderFilters(undefined, undefined);

    expect(screen.getByText("Labels")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Imported" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Review" })).toBeTruthy();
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
    state.facets.organizationFacets.labelNames = ["ìnfra", "🦋", "🐼"];
    renderFilters(
      { ...DEFAULT_HISTORY_SEARCH, labelNames: ["Infra"] },
      onSearchChange,
    );

    const customGroup = screen.getByRole("group", {
      name: "Your & shared labels",
    });
    const options = within(customGroup).getAllByRole("checkbox");
    expect(options).toHaveLength(3);
    const checked = options.filter(
      (option) => option.getAttribute("aria-checked") === "true",
    );
    expect(checked).toHaveLength(1);
    for (const name of ["🦋", "🐼"])
      expect(
        within(customGroup)
          .getByRole("checkbox", { name })
          .getAttribute("aria-checked"),
      ).toBe("false");

    await user.click(within(customGroup).getByRole("checkbox", { name: "🦋" }));
    expect(onSearchChange).toHaveBeenLastCalledWith({
      labelNames: ["Infra", "🦋"],
    });
    await user.click(checked[0]);
    expect(onSearchChange).toHaveBeenLastCalledWith({ labelNames: [] });
  });

  it("separates System labels (Factory with FactoryBadge and Imported) from Your & shared labels", () => {
    renderFilters(undefined, undefined);

    const systemGroup = screen.getByRole("group", { name: "System labels" });
    const customGroup = screen.getByRole("group", {
      name: "Your & shared labels",
    });
    expect(screen.getByRole("separator")).toBeTruthy();

    const factoryCheckbox = within(systemGroup).getByRole("checkbox", {
      name: "Factory",
    });
    expect(requireFactoryBadge(factoryCheckbox).fill).toBe("#7d8582");
    expect(within(factoryCheckbox).getByText("System")).toBeTruthy();

    const importedCheckbox = within(systemGroup).getByRole("checkbox", {
      name: "Imported",
    });
    expect(within(importedCheckbox).getByText("System")).toBeTruthy();

    expect(
      within(customGroup).getByRole("checkbox", { name: "Review" }),
    ).toBeTruthy();
    expect(
      within(customGroup).queryByRole("checkbox", { name: "Imported" }),
    ).toBeNull();
  });

  it("hides retired Automation when unselected and groups a saved Automation filter under System labels so it stays clearable", async () => {
    const user = userEvent.setup();
    const onSearchChange = vi.fn<(patch: HistorySearchPatch) => void>();

    const { rerender } = renderFilters(DEFAULT_HISTORY_SEARCH, onSearchChange);
    expect(screen.queryByRole("checkbox", { name: "Automation" })).toBeNull();

    rerender(
      <OrganizationHistoryFilters
        search={{ ...DEFAULT_HISTORY_SEARCH, labelNames: ["Automation"] }}
        onSearchChange={onSearchChange}
      />,
    );
    const systemGroup = screen.getByRole("group", { name: "System labels" });
    const customGroup = screen.getByRole("group", {
      name: "Your & shared labels",
    });
    const automationCheckbox = within(systemGroup).getByRole("checkbox", {
      name: "Automation",
    });
    expect(automationCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(within(automationCheckbox).getByText("System")).toBeTruthy();
    expect(
      within(customGroup).queryByRole("checkbox", { name: "Automation" }),
    ).toBeNull();

    await user.click(automationCheckbox);
    expect(onSearchChange).toHaveBeenLastCalledWith({ labelNames: [] });
  });

  it("keeps a legacy custom 'factory' label under Your & shared labels, independent from System Factory", async () => {
    const user = userEvent.setup();
    const onSearchChange = vi.fn<(patch: HistorySearchPatch) => void>();
    state.facets.organizationFacets.labelNames = ["Imported", "factory", "Ops"];
    renderFilters(DEFAULT_HISTORY_SEARCH, onSearchChange);

    const systemGroup = screen.getByRole("group", { name: "System labels" });
    const customGroup = screen.getByRole("group", {
      name: "Your & shared labels",
    });
    const systemFactory = within(systemGroup).getByRole("checkbox", {
      name: "Factory",
    });
    const legacyCustomFactory = within(customGroup).getByRole("checkbox", {
      name: "factory",
    });

    await user.click(systemFactory);
    expect(onSearchChange).toHaveBeenLastCalledWith({
      taskKinds: ["factory"],
    });

    await user.click(legacyCustomFactory);
    expect(onSearchChange).toHaveBeenLastCalledWith({
      labelNames: ["factory"],
    });
  });

  it("shows MatchModeToggle when Factory plus one custom label are selected and patches labelMode", async () => {
    const user = userEvent.setup();
    const onSearchChange = vi.fn<(patch: HistorySearchPatch) => void>();

    const { rerender } = renderFilters(
      { ...DEFAULT_HISTORY_SEARCH, taskKinds: ["factory"] },
      onSearchChange,
    );
    expect(screen.queryByRole("button", { name: "AND" })).toBeNull();

    rerender(
      <OrganizationHistoryFilters
        search={{
          ...DEFAULT_HISTORY_SEARCH,
          taskKinds: ["factory"],
          labelNames: ["Review"],
        }}
        onSearchChange={onSearchChange}
      />,
    );
    await user.click(screen.getByRole("button", { name: "AND" }));
    expect(onSearchChange).toHaveBeenLastCalledWith({ labelMode: "all" });
  });

  it.each<SchemaVersion | null | false>([{ major: 1, minor: 2 }, null, false])(
    "hides Factory when unselected on older host version %o, and keeps a saved Factory selection uncheckable",
    async (version) => {
      const user = userEvent.setup();
      const onSearchChange = vi.fn<(patch: HistorySearchPatch) => void>();
      state.historyVersion = version;

      const { rerender } = renderFilters(
        DEFAULT_HISTORY_SEARCH,
        onSearchChange,
      );
      expect(screen.queryByRole("checkbox", { name: "Factory" })).toBeNull();

      rerender(
        <OrganizationHistoryFilters
          search={{ ...DEFAULT_HISTORY_SEARCH, taskKinds: ["factory"] }}
          onSearchChange={onSearchChange}
        />,
      );
      const factoryCheckbox = screen.getByRole("checkbox", { name: "Factory" });
      expect(factoryCheckbox.getAttribute("aria-checked")).toBe("true");
      await user.click(factoryCheckbox);
      expect(onSearchChange).toHaveBeenLastCalledWith({ taskKinds: [] });
    },
  );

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
