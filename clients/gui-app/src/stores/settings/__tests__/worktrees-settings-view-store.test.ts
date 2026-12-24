import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CURRENT_PERSIST_VERSION, STORE_KEYS, persistKey } from "@/lib/persist";
import {
  DEFAULT_WORKTREE_SORT_MODE,
  EMPTY_WORKTREE_TIER_FILTERS,
  useWorktreesSettingsViewStore,
} from "@/stores/settings/worktrees-settings-view-store";

const PERSIST_KEY = persistKey(STORE_KEYS.worktreesSettingsView);

function resetStore(): void {
  window.localStorage.clear();
  useWorktreesSettingsViewStore.setState({
    searchText: "",
    sortMode: DEFAULT_WORKTREE_SORT_MODE,
    tierFilters: EMPTY_WORKTREE_TIER_FILTERS,
    inactiveDays: null,
  });
}

describe("useWorktreesSettingsViewStore", () => {
  beforeEach(resetStore);
  afterEach(resetStore);

  it("persists search, selected tiers, sort order, and inactivity", async () => {
    const store = useWorktreesSettingsViewStore.getState();
    store.setSearchText("payments");
    store.toggleTierFilter("merged");
    store.toggleTierFilter("at-base-commit");
    store.setSortMode("oldest");
    store.setInactiveDays(14);

    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(
      JSON.parse(window.localStorage.getItem(PERSIST_KEY) ?? "{}"),
    ).toEqual({
      state: {
        searchText: "payments",
        sortMode: "oldest",
        tierFilters: ["merged", "at-base-commit"],
        inactiveDays: 14,
      },
      version: CURRENT_PERSIST_VERSION,
    });
  });

  it("rehydrates the saved view", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          searchText: "review",
          sortMode: "oldest",
          tierFilters: ["review", "merged"],
          inactiveDays: 30,
        },
        version: CURRENT_PERSIST_VERSION,
      }),
    );

    await useWorktreesSettingsViewStore.persist.rehydrate();

    expect(useWorktreesSettingsViewStore.getState()).toMatchObject({
      searchText: "review",
      sortMode: "oldest",
      tierFilters: ["merged", "review"],
      inactiveDays: 30,
    });
  });

  it("drops malformed persisted fields", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          searchText: 42,
          sortMode: "sideways",
          tierFilters: ["missing", "merged", "merged"],
        },
        version: CURRENT_PERSIST_VERSION,
      }),
    );

    await useWorktreesSettingsViewStore.persist.rehydrate();

    expect(useWorktreesSettingsViewStore.getState()).toMatchObject({
      searchText: "",
      sortMode: "newest",
      tierFilters: ["merged"],
    });
  });

  it.each([0, 366, 7.5, "7"])(
    "drops the persisted inactivity threshold %j",
    async (inactiveDays) => {
      useWorktreesSettingsViewStore.setState({ inactiveDays: 30 });
      window.localStorage.setItem(
        PERSIST_KEY,
        JSON.stringify({
          state: { inactiveDays },
          version: CURRENT_PERSIST_VERSION,
        }),
      );

      await useWorktreesSettingsViewStore.persist.rehydrate();

      expect(useWorktreesSettingsViewStore.getState().inactiveDays).toBeNull();
    },
  );
});
