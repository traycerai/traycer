import { useState, type ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EpicsFilterPopover } from "@/components/epics/epics-filter-popover";
import {
  DEFAULT_HISTORY_SEARCH,
  patchHistorySearch,
  type HistorySearchState,
} from "@/lib/history-search";

const directory = vi.hoisted(() => ({
  data: [] as
    | ReadonlyArray<{ readonly hostId: string; readonly label: string }>
    | undefined,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: directory.data }),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => null,
}));
vi.mock("@/components/organization/organization-history-controls", () => ({
  OrganizationHistoryFilters: () => null,
}));
vi.mock(
  "@/components/layout/tabs/side-strip/use-task-list-environments",
  () => ({ useTaskListEnvironmentsRead: () => ({ environments: [] }) }),
);

const onSearch = vi.fn<(search: HistorySearchState) => void>();

function Filters(props: {
  readonly initial: HistorySearchState;
  readonly hostIds: ReadonlyArray<string>;
}): ReactNode {
  const [state, setState] = useState(props.initial);
  return (
    <EpicsFilterPopover
      availableRepos={[]}
      availableWorkspaces={[]}
      search={state}
      onSearchChange={(patch) => {
        const next = patchHistorySearch(state, patch);
        onSearch(next);
        setState(next);
      }}
      facets={{
        repos: [],
        workspaces: [],
        ownershipScopes: [],
        chatHosts: props.hostIds.map((hostId) => ({ hostId, count: 1 })),
      }}
    />
  );
}

function openFilters(
  hostIds: ReadonlyArray<string>,
  chatHosts: ReadonlyArray<string>,
): HTMLElement {
  render(
    <Filters
      hostIds={hostIds}
      initial={{ ...DEFAULT_HISTORY_SEARCH, chatHosts: [...chatHosts] }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^filter/i }));
  return screen.getByTestId("epics-filter-popover");
}

afterEach(() => {
  cleanup();
  directory.data = [];
  onSearch.mockClear();
});

describe("the Hosts filter, for hosts no list names", () => {
  it("folds them under one line, and picks each by itself", () => {
    const menu = openFilters(["gone-aaaa", "gone-bbbb"], []);
    expect(
      within(menu).queryByRole("checkbox", { name: /^Unknown host/ }),
    ).toBeNull();

    fireEvent.click(
      within(menu).getByRole("button", { name: "Unknown hosts (2)" }),
    );
    fireEvent.click(
      within(menu).getByRole("checkbox", { name: "Unknown host · aaaa1" }),
    );

    expect(onSearch.mock.lastCall?.[0].chatHosts).toEqual(["gone-aaaa"]);
  });

  it("shows the one a restored search picked, checked and alone, while folded", () => {
    const menu = openFilters(["gone-aaaa", "gone-bbbb"], ["gone-bbbb"]);
    const rows = within(menu).getAllByRole("checkbox", {
      name: /^Unknown host/,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute("aria-checked")).toBe("true");

    fireEvent.click(rows[0]);
    expect(onSearch.mock.lastCall?.[0].chatHosts).toEqual([]);
  });

  it("names none as a host is named that reads like an unknown one", () => {
    directory.data = [
      { hostId: "mine-1111", label: "Unknown host" },
      { hostId: "mine-2222", label: "Unknown host · bbbb" },
    ];
    const menu = openFilters(
      ["mine-1111", "mine-2222", "gone-aaaa", "gone-bbbb"],
      ["gone-aaaa", "gone-bbbb"],
    );
    const names = within(menu)
      .getAllByRole("checkbox", { name: /^Unknown host/ })
      .map((row) => row.getAttribute("aria-label") ?? row.textContent);
    expect(names).toHaveLength(4);
    expect(new Set(names).size).toBe(4);
  });

  it("offers the search, over unknown hosts too, once the two kinds are more than a few", () => {
    directory.data = Array.from({ length: 5 }, (_unused, index) => ({
      hostId: `mine-${String(index)}`,
      label: `Box ${String(index)}`,
    }));
    const menu = openFilters(
      [...directory.data.map((host) => host.hostId), "gone-aaaa", "gone-bbbb"],
      [],
    );
    fireEvent.change(
      within(menu).getByRole("textbox", { name: "Search hosts" }),
      { target: { value: "gone-bbbb" } },
    );

    expect(within(menu).queryByRole("checkbox", { name: /^Box/ })).toBeNull();
    fireEvent.click(
      within(menu).getByRole("checkbox", { name: /^Unknown host/ }),
    );

    expect(onSearch.mock.lastCall?.[0].chatHosts).toEqual(["gone-bbbb"]);
  });

  it("calls no host unknown while the names are loading", () => {
    directory.data = undefined;
    const menu = openFilters(["host-aaaa", "host-bbbb"], ["host-aaaa"]);
    expect(within(menu).queryByText(/Unknown/)).toBeNull();
    expect(
      within(menu)
        .getAllByRole("checkbox", { name: /^Host · / })
        .map((row) => row.getAttribute("aria-checked")),
    ).toEqual(["true", "false"]);
  });
});
