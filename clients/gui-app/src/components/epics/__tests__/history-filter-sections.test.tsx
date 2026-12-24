/**
 * The filter sections as the sidebar and the drawer draw them: the real
 * section hook and list over the real History search store.
 */
import {
  computer,
  historyFilterSources,
  resetHistoryFilterSources,
} from "./history-filter-sources";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryFilterList } from "@/components/epics/history-filter-list";
import { useHistoryFilterSections } from "@/components/epics/history-filter-sections";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import {
  DEFAULT_HISTORY_SEARCH,
  type HistorySearchState,
} from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";

vi.mock("@/lib/host", async (load) => ({
  ...(await load<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => null,
}));

const NO_FACETS: HistoryFacets = {
  repos: [],
  workspaces: [],
  ownershipScopes: [],
  chatHosts: [],
};

function Sections(props: { readonly facets: HistoryFacets }): ReactNode {
  const search = useHistorySearchStore((state) => state.search);
  const update = useHistorySearchStore((state) => state.update);
  const sections = useHistoryFilterSections({
    search,
    onSearchChange: update,
    facets: props.facets,
    availableRepos: [],
    availableWorkspaces: [],
  });
  return <HistoryFilterList sections={sections} />;
}

function renderSections(facets: HistoryFacets): void {
  render(
    <TooltipProvider>
      <Sections facets={facets} />
    </TooltipProvider>,
  );
}

function setSearch(patch: Partial<HistorySearchState>): void {
  useHistorySearchStore.setState({
    search: { ...DEFAULT_HISTORY_SEARCH, ...patch },
  });
}

const section = (name: string) => screen.getByRole("region", { name });

/** The option rows of a section: every button that can be on or off. */
function rows(name: string): HTMLElement[] {
  return within(section(name))
    .queryAllByRole("button")
    .filter(
      (button) =>
        button.hasAttribute("aria-pressed") &&
        button.closest('[role="group"]') === null,
    );
}

const rowNames = (name: string) => rows(name).map((row) => row.textContent);

const numbered = (prefix: string, length: number) =>
  Array.from({ length }, (_, index) => `${prefix}${index + 1}`);

/** `values` with falling counts, so they list in the order given. */
function counted(values: ReadonlyArray<string>) {
  return values.map((value, index) => ({
    value,
    count: values.length - index,
  }));
}

/** Seven labels, four computers, four repositories, four folders. */
function manyFacets(): HistoryFacets {
  historyFilterSources.labelNames = numbered("label-", 7);
  historyFilterSources.directory = numbered("host-", 4).map((id) =>
    computer(id, id),
  );
  return {
    ownershipScopes: [],
    chatHosts: counted(numbered("host-", 4)).map(({ value, count }) => ({
      hostId: value,
      count,
    })),
    repos: counted(numbered("acme/repo-", 4)).map(({ value, count }) => ({
      label: value,
      count,
    })),
    workspaces: counted(numbered("/work/folder-", 4)).map(
      ({ value, count }) => ({
        workspace: { hostId: "host-1", workspacePath: value },
        count,
      }),
    ),
  };
}

beforeEach(() => {
  window.localStorage.clear();
  resetHistoryFilterSources();
  setSearch({});
});

afterEach(() => {
  cleanup();
});

describe("History filter sections", () => {
  it.each([
    { heading: "Labels", short: 5, all: 7 },
    { heading: "Computers", short: 3, all: 4 },
    { heading: "Repositories", short: 3, all: 4 },
    { heading: "Folders", short: 3, all: 4 },
  ])(
    "lists $short of $all in $heading, plus a picked one beyond them, until Show all",
    ({ heading, short, all }) => {
      renderSections(manyFacets());
      expect(rows(heading)).toHaveLength(short);

      fireEvent.click(
        within(section(heading)).getByRole("button", { name: "Show all" }),
      );
      expect(rows(heading)).toHaveLength(all);
      const last = rows(heading)[all - 1];
      fireEvent.click(last);
      fireEvent.click(
        within(section(heading)).getByRole("button", { name: "Show fewer" }),
      );

      expect(rows(heading)).toHaveLength(short + 1);
      expect(rows(heading)[short].getAttribute("aria-pressed")).toBe("true");
    },
  );

  it.each([
    { heading: "Labels", read: () => search().labelMode },
    { heading: "Computers", read: () => search().chatHostMode },
    { heading: "Repositories", read: () => search().repoMode },
    { heading: "Folders", read: () => search().workspaceMode },
  ])(
    "offers Any / All in $heading only from two picked values",
    ({ heading, read }) => {
      renderSections(manyFacets());
      const match = () =>
        screen.queryByRole("group", { name: `Match ${heading}` });

      fireEvent.click(rows(heading)[0]);
      expect(match()).toBeNull();

      fireEvent.click(rows(heading)[1]);
      const group = screen.getByRole("group", { name: `Match ${heading}` });
      fireEvent.click(within(group).getByRole("button", { name: "All" }));
      expect(read()).toBe("all");

      fireEvent.click(rows(heading)[1]);
      expect(match()).toBeNull();
    },
  );

  it("never offers Any / All for Owner or Environments", () => {
    historyFilterSources.environments = [
      { directoryId: "env-a", label: "Personal", bucket: "personal" },
      { directoryId: "env-b", label: "Acme", bucket: "team" },
    ];
    renderSections(NO_FACETS);

    for (const heading of ["Owner", "Environments"])
      for (const row of rows(heading)) fireEvent.click(row);

    expect(search().ownershipScopes).toEqual(["mine", "shared"]);
    expect(search().environmentIds).toEqual(["env-a", "env-b"]);
    expect(screen.queryByRole("group", { name: /^Match / })).toBeNull();
  });

  it("leaves out a section with nothing to pick", () => {
    renderSections(NO_FACETS);

    expect(
      screen.getAllByRole("region").map((region) => region.textContent),
    ).toEqual([expect.stringMatching(/^Owner/)]);
  });

  it("tells one folder path on two computers apart", () => {
    historyFilterSources.directory = [
      computer("host-a", "Laptop"),
      computer("host-b", "Desktop"),
    ];
    renderSections({
      ...NO_FACETS,
      workspaces: [
        { workspace: { hostId: "host-a", workspacePath: "/w/app" }, count: 2 },
        { workspace: { hostId: "host-b", workspacePath: "/w/app" }, count: 1 },
      ],
    });
    expect(rowNames("Folders")).toEqual([
      "/w/app (Laptop)",
      "/w/app (Desktop)",
    ]);

    fireEvent.click(rows("Folders")[1]);

    expect(search().workspaces).toEqual([
      { hostId: "host-b", workspacePath: "/w/app" },
    ]);
  });

  it.each([
    {
      heading: "Labels",
      values: numbered("label-", 51),
      seed: (values: string[]) => {
        historyFilterSources.labelNames = values;
        setSearch({ labelNames: values.slice(0, 50) });
      },
    },
    {
      heading: "Environments",
      values: numbered("env-", 51),
      seed: (values: string[]) => {
        historyFilterSources.environments = values.map((value) => ({
          directoryId: value,
          label: value,
          bucket: "team",
        }));
        setSearch({ environmentIds: values.slice(0, 50) });
      },
    },
  ])(
    "disables the rest of $heading at 50 picked and says why",
    ({ heading, values, seed }) => {
      seed(values);
      renderSections(NO_FACETS);
      // Labels hold the one not picked behind "Show all".
      const showAll = within(section(heading)).queryByRole("button", {
        name: "Show all",
      });
      if (showAll !== null) fireEvent.click(showAll);

      expect(within(section(heading)).getByRole("status").textContent).toBe(
        "Up to 50 can be selected.",
      );
      const disabled = rows(heading).filter((row) => row.matches(":disabled"));
      expect(disabled).toHaveLength(1);
      expect(disabled[0].getAttribute("aria-pressed")).toBe("false");
    },
  );
});

function search(): HistorySearchState {
  return useHistorySearchStore.getState().search;
}
