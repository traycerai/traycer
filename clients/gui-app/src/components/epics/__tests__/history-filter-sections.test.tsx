/**
 * The filter sections as the sidebar and the drawer draw them: the real
 * section hook and list over the real History search store.
 */
import {
  computer,
  historyFilterSources,
  resetHistoryFilterSources,
} from "./history-filter-sources";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HistoryFilterList,
  type HistoryBrowsePlace,
} from "@/components/epics/history-filter-list";
import { useHistoryFilterSections } from "@/components/epics/history-filter-sections";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import {
  DEFAULT_HISTORY_SEARCH,
  type HistorySearchState,
} from "@/lib/history-search";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";

vi.mock("@/lib/host", async (load) => ({
  ...(await load<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => null,
}));

// The account's computers have been read: those the directory lists.
vi.mock("@/hooks/host/use-known-host-ids", () => ({
  useKnownHostIds: () =>
    historyFilterSources.directory.map((entry) => entry.hostId),
}));

const NO_FACETS: HistoryFacets = {
  repos: [],
  workspaces: [],
  ownershipScopes: [],
  chatHosts: [],
};

const BESIDE: HistoryBrowsePlace = { kind: "beside", frame: null };

function Sections(props: {
  readonly facets: HistoryFacets;
  readonly place: HistoryBrowsePlace;
}): ReactNode {
  const search = useHistorySearchStore((state) => state.search);
  const update = useHistorySearchStore((state) => state.update);
  const sections = useHistoryFilterSections({
    search,
    onSearchChange: update,
    facets: props.facets,
    availableRepos: [],
    availableWorkspaces: [],
  });
  return <HistoryFilterList sections={sections} place={props.place} />;
}

/** Draws the sections; the answer draws them again with other facets. */
function renderSections(
  facets: HistoryFacets,
  place: HistoryBrowsePlace,
): (next: HistoryFacets) => void {
  const queryClient = new QueryClient();
  const tree = (current: HistoryFacets): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Sections facets={current} place={place} />
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(tree(facets));
  return (next) => view.rerender(tree(next));
}

function signIn(userId: string): void {
  useAuthStore.setState({ contextMetadata: { userId, username: userId } });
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

/** Opens a section's whole list and returns its menu. */
function browse(heading: string): HTMLElement {
  fireEvent.click(
    within(section(heading)).getByRole("button", {
      name: /^(Browse all |Find a folder)/,
    }),
  );
  return screen.getByRole("dialog", { name: heading });
}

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
    computer(id, `Mac ${id}`),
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

/** Computers by falling task count; the `removed` ids are not in the directory. */
function computerFacets(
  live: ReadonlyArray<string>,
  removed: ReadonlyArray<string>,
): HistoryFacets {
  historyFilterSources.directory = live.map((id) => computer(id, `Mac ${id}`));
  return {
    ...NO_FACETS,
    chatHosts: counted([...removed, ...live]).map(({ value, count }) => ({
      hostId: value,
      count,
    })),
  };
}

beforeEach(() => {
  // jsdom lays nothing out, and the menu's virtual list draws rows by height.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.getAttribute("role") === "listbox" ? 640 : 36;
    },
  );
  window.localStorage.clear();
  resetHistoryFilterSources();
  useAuthStore.setState({ contextMetadata: null });
  setSearch({});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("History filter sections", () => {
  it.each([
    { heading: "Labels", short: 5, last: "label-7" },
    { heading: "Computers", short: 3, last: "Mac host-4" },
    { heading: "Repositories", short: 3, last: "repo-4" },
    { heading: "Folders", short: 3, last: "/work/folder-4" },
  ])(
    "lists $short in $heading, then one picked from the whole list after them",
    ({ heading, short, last }) => {
      renderSections(manyFacets(), BESIDE);
      expect(rows(heading)).toHaveLength(short);
      expect(rowNames(heading)).not.toContain(last);

      const options = within(browse(heading)).getAllByRole("option");
      fireEvent.click(options[options.length - 1]);

      expect(rows(heading)).toHaveLength(short + 1);
      expect(rowNames(heading)[short]).toBe(last);
      expect(rows(heading)[short].getAttribute("aria-pressed")).toBe("true");
    },
  );

  it("lists a removed computer only once it is picked", () => {
    renderSections(
      computerFacets(["host-1", "host-2", "host-3", "host-4"], ["gone-1"]),
      BESIDE,
    );
    const live = ["Mac host-1", "Mac host-2", "Mac host-3"];
    expect(rowNames("Computers")).toEqual(live);

    act(() => setSearch({ chatHosts: ["gone-1"] }));

    expect(rowNames("Computers")).toEqual(["Removed …gone-1", ...live]);
    expect(rows("Computers")[0].getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps Browse all and its menu when a removed computer is picked from it", () => {
    renderSections(computerFacets(["host-1", "host-2"], ["gone-1"]), BESIDE);
    expect(rowNames("Computers")).toEqual(["Mac host-1", "Mac host-2"]);

    const menu = browse("Computers");
    fireEvent.click(within(menu).getByRole("button", { name: "Removed" }));
    fireEvent.click(within(menu).getByRole("option"));

    expect(rowNames("Computers")).toEqual([
      "Removed …gone-1",
      "Mac host-1",
      "Mac host-2",
    ]);
    expect(screen.getByRole("dialog", { name: "Computers" })).toBe(menu);
    within(section("Computers")).getByRole("button", {
      name: "Browse all computers",
    });
  });

  it("offers Browse all over the drawer for a removed computer", () => {
    const onBrowse = vi.fn();
    renderSections(computerFacets(["host-1", "host-2"], ["gone-1"]), {
      kind: "over",
      onBrowse,
    });
    expect(rowNames("Computers")).toEqual(["Mac host-1", "Mac host-2"]);

    fireEvent.click(
      within(section("Computers")).getByRole("button", {
        name: "Browse all computers",
      }),
    );

    expect(onBrowse).toHaveBeenCalledExactlyOnceWith("host", expect.anything());
  });

  it("offers no Browse all while every computer is listed", () => {
    renderSections(computerFacets(["host-1", "host-2"], []), BESIDE);

    expect(rowNames("Computers")).toEqual(["Mac host-1", "Mac host-2"]);
    expect(
      within(section("Computers")).queryByRole("button", {
        name: "Browse all computers",
      }),
    ).toBeNull();
  });

  it.each([
    { heading: "Labels", read: () => search().labelMode },
    { heading: "Computers", read: () => search().chatHostMode },
    { heading: "Repositories", read: () => search().repoMode },
    { heading: "Folders", read: () => search().workspaceMode },
  ])(
    "offers Any / All in $heading only from two picked values",
    ({ heading, read }) => {
      renderSections(manyFacets(), BESIDE);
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
    renderSections(NO_FACETS, BESIDE);

    for (const heading of ["Owner", "Environments"])
      for (const row of rows(heading)) fireEvent.click(row);

    expect(search().ownershipScopes).toEqual(["mine", "shared"]);
    expect(search().environmentIds).toEqual(["env-a", "env-b"]);
    expect(screen.queryByRole("group", { name: /^Match / })).toBeNull();
  });

  it("keeps an account's sections while its list is read again, and not for the next account", () => {
    signIn("user-a");
    const show = renderSections(
      { ...NO_FACETS, repos: [{ label: "acme/secret", count: 1 }] },
      BESIDE,
    );

    show(NO_FACETS);
    expect(rowNames("Repositories")).toHaveLength(1);

    act(() => signIn("user-b"));
    expect(screen.queryByRole("region", { name: "Repositories" })).toBeNull();
  });

  it("leaves out a section with nothing to pick", () => {
    renderSections(NO_FACETS, BESIDE);

    expect(
      screen.getAllByRole("region").map((region) => region.textContent),
    ).toEqual([expect.stringMatching(/^Owner/)]);
  });

  it("tells one folder path on two computers apart", () => {
    historyFilterSources.directory = [
      computer("host-a", "Laptop"),
      computer("host-b", "Desktop"),
    ];
    renderSections(
      {
        ...NO_FACETS,
        workspaces: [
          {
            workspace: { hostId: "host-a", workspacePath: "/w/app" },
            count: 2,
          },
          {
            workspace: { hostId: "host-b", workspacePath: "/w/app" },
            count: 1,
          },
        ],
      },
      BESIDE,
    );
    expect(rowNames("Folders")).toEqual([
      "/w/app (Laptop)",
      "/w/app (Desktop)",
    ]);

    fireEvent.click(rows("Folders")[1]);

    expect(search().workspaces).toEqual([
      { hostId: "host-b", workspacePath: "/w/app" },
    ]);
  });

  it("disables the label left over at 50 picked and says why in the whole list", () => {
    const values = numbered("label-", 51);
    historyFilterSources.labelNames = values;
    setSearch({ labelNames: values.slice(0, 50) });
    renderSections(NO_FACETS, BESIDE);

    const menu = browse("Labels");
    fireEvent.change(within(menu).getByRole("combobox"), {
      target: { value: "label-51" },
    });

    const left = within(menu).getByRole("option", { name: "label-51" });
    expect(left.getAttribute("aria-disabled")).toBe("true");
    expect(left.getAttribute("aria-selected")).toBe("false");
    within(menu).getByText("Up to 50 can be selected.");
  });

  it("disables the rest of Environments at 50 picked and says why", () => {
    const values = numbered("env-", 51);
    historyFilterSources.environments = values.map((value) => ({
      directoryId: value,
      label: value,
      bucket: "team",
    }));
    setSearch({ environmentIds: values.slice(0, 50) });
    renderSections(NO_FACETS, BESIDE);

    expect(
      within(section("Environments")).getByRole("status").textContent,
    ).toBe("Up to 50 can be selected.");
    const menu = browse("Environments");
    fireEvent.change(within(menu).getByRole("combobox"), {
      target: { value: "env-51" },
    });
    const left = within(menu).getByRole("option", { name: "env-51" });
    expect(left.getAttribute("aria-disabled")).toBe("true");
    expect(left.getAttribute("aria-selected")).toBe("false");
  });

  it("lists three environments, and the rest in Browse all", () => {
    const values = numbered("env-", 11);
    historyFilterSources.environments = values.map((value) => ({
      directoryId: value,
      label: value,
      bucket: "team",
    }));
    renderSections(NO_FACETS, BESIDE);
    expect(rowNames("Environments")).toEqual(values.slice(0, 3));

    const menu = browse("Environments");
    expect(within(menu).getAllByRole("option")).toHaveLength(11);
    fireEvent.click(within(menu).getByRole("option", { name: "env-9" }));

    expect(search().environmentIds).toEqual(["env-9"]);
    expect(rowNames("Environments")).toEqual([...values.slice(0, 3), "env-9"]);
  });
});

function search(): HistorySearchState {
  return useHistorySearchStore.getState().search;
}
