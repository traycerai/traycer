import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  useRevealSandboxRow,
  useSandboxesListPage,
} from "@/components/settings/panels/sandboxes-list-page";
import { SANDBOX_ROW_FILTER_NONE } from "@/lib/sandboxes/sandbox-row-lines";
import {
  filterSandboxesList,
  resetSandboxesPage,
  sandboxSettingsRowAnchor,
  selectSandboxesListPage,
  useSandboxesPageView,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

interface ListProps {
  readonly configurationKey: string;
  /** Every listed row, sorted. */
  readonly ids: readonly string[];
  readonly heldIds: readonly string[];
  /** Rows whose own change stopped them matching. */
  readonly changedIds: readonly string[];
}

/**
 * The list as the panel composes it. A row matches when its id contains the
 * search, so a new filter and its matches arrive in one render.
 */
function useList(props: ListProps) {
  const { configurationKey, ids, heldIds, changedIds } = props;
  const { filter } = useSandboxesPageView(configurationKey);
  const page = useSandboxesListPage({
    configurationKey,
    read: true,
    leading: 1,
    matchingIds: ids.filter(
      (id) => id.includes(filter.search) && !changedIds.includes(id),
    ),
    heldIds,
  });
  useRevealSandboxRow({
    configurationKey,
    filter,
    leading: 1,
    shownIds: page.shownIds,
    listedIds: ids,
  });
  return { ...page, search: filter.search };
}

function renderList(initialProps: ListProps) {
  return renderHook(useList, { initialProps });
}

function list(ids: readonly string[], heldIds: readonly string[]): ListProps {
  return { configurationKey: "personal", ids, heldIds, changedIds: [] };
}

/** `count` ids in sorted order. */
function idsOf(count: number): readonly string[] {
  return Array.from(
    { length: count },
    (_, index) => `box-${String(index + 1).padStart(2, "0")}`,
  );
}

function search(configurationKey: string, value: string): void {
  act(() =>
    filterSandboxesList(configurationKey, {
      ...SANDBOX_ROW_FILTER_NONE,
      search: value,
    }),
  );
}

function goTo(configurationKey: string, page: number): void {
  act(() => selectSandboxesListPage(configurationKey, page));
}

describe("the sandboxes list's pages", () => {
  beforeEach(() => {
    resetSandboxesPage();
    useSettingsSearchStore.getState().clearReveal();
  });

  afterEach(cleanup);

  it("keeps a held row in place while others sort around it, until it is let go", () => {
    const { result, rerender } = renderList(list(["a", "b", "c"], []));
    rerender(list(["a", "b", "c"], ["b"]));

    rerender(list(["c", "a", "b"], ["b"]));
    expect(result.current.shownIds).toEqual(["c", "b", "a"]);

    rerender(list(["c", "a", "b"], []));
    expect(result.current.shownIds).toEqual(["c", "a", "b"]);
  });

  it("puts a held row last once the list is shorter than its place", () => {
    const { result, rerender } = renderList(list(["a", "b", "c", "d"], []));
    rerender(list(["a", "b", "c", "d"], ["d"]));

    rerender(list(["d", "c"], ["d"]));

    expect(result.current.shownIds).toEqual(["c", "d"]);
  });

  it("shows a held row that stopped matching until it is let go", () => {
    const { result, rerender } = renderList(list(["a", "b", "c"], []));
    rerender(list(["a", "b", "c"], ["b"]));

    rerender({ ...list(["a", "b", "c"], ["b"]), changedIds: ["b"] });
    expect(result.current.shownIds).toEqual(["a", "b", "c"]);

    rerender({ ...list(["a", "b", "c"], []), changedIds: ["b"] });
    expect(result.current.shownIds).toEqual(["a", "c"]);
  });

  it("hides a held row once the person's own search leaves it out", () => {
    const { result, rerender } = renderList(list(["api", "web"], []));
    rerender(list(["api", "web"], ["api"]));

    search("personal", "web");

    expect(result.current.shownIds).toEqual(["web"]);
  });

  it("opens page 1 for a new search", () => {
    const { result } = renderList(list(idsOf(25), []));
    goTo("personal", 3);
    expect(result.current.page).toBe(3);

    search("personal", "box");

    expect(result.current.page).toBe(1);
  });

  it("gives way to the last page when a page empties, and stays there when rows return", () => {
    const { result, rerender } = renderList(list(idsOf(20), []));
    goTo("personal", 3);

    rerender(list(idsOf(19), []));
    expect(result.current.page).toBe(2);

    rerender(list(idsOf(20), []));
    expect(result.current.page).toBe(2);
  });

  it("stays on page 1 when another row starts to match after a held one left page 2", () => {
    const ids = idsOf(11);
    const { result, rerender } = renderList({
      ...list(ids, []),
      changedIds: ["box-11"],
    });
    act(() =>
      filterSandboxesList("personal", {
        ...SANDBOX_ROW_FILTER_NONE,
        nothingRunning: true,
      }),
    );
    goTo("personal", 2);
    rerender({ ...list(ids, ["box-10"]), changedIds: ["box-11"] });

    rerender({ ...list(ids, []), changedIds: ["box-10", "box-11"] });
    expect(result.current.page).toBe(1);

    rerender({ ...list(ids, []), changedIds: ["box-10"] });
    expect([result.current.total, result.current.page]).toEqual([11, 1]);
  });

  it("changes nothing when what is already picked is picked again", () => {
    const ids = idsOf(11);
    const filter = {
      segment: "awake",
      nothingRunning: true,
      kind: "sandbox",
      startedBy: "you",
      search: "box",
    } as const;
    const { result, rerender } = renderList(list(ids, []));
    act(() => filterSandboxesList("personal", filter));
    goTo("personal", 2);
    rerender(list(ids, ["box-11"]));
    rerender({ ...list(ids, ["box-11"]), changedIds: ["box-11"] });

    act(() => filterSandboxesList("personal", { ...filter }));

    expect([result.current.page, result.current.shownIds]).toEqual([2, ids]);
  });

  it("keeps each configuration's own page and search", () => {
    const personal = renderList(list(idsOf(25), []));
    search("personal", "box");
    goTo("personal", 2);

    const team = renderList({
      ...list(idsOf(25), []),
      configurationKey: "team:acme",
    });
    expect([team.result.current.page, team.result.current.search]).toEqual([
      1,
      "",
    ]);

    goTo("team:acme", 3);
    expect([
      personal.result.current.page,
      personal.result.current.search,
    ]).toEqual([2, "box"]);
  });

  it("opens a linked row's page with the search cleared, and lets the person move on", () => {
    const ids = idsOf(25);
    const { result, rerender } = renderList(list(ids, []));
    search("personal", "box-2");

    // Tenth row, after the one item drawn ahead of them: page 2.
    act(() =>
      useSettingsSearchStore
        .getState()
        .requestReveal("sandboxes", sandboxSettingsRowAnchor("box-10")),
    );
    expect([result.current.page, result.current.search]).toEqual([2, ""]);

    goTo("personal", 1);
    rerender(list([...ids], []));
    expect(result.current.page).toBe(1);
  });
});
