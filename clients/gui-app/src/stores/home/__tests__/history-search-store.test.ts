import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_HISTORY_SEARCH,
  type HistorySearchState,
} from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { historySearchKey } from "@/lib/persist";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { useAuthStore } from "@/stores/auth/auth-store";

// The anonymous scope is the store's initial browser bucket; the account
// lifecycle retargets it after identity admission.
const HISTORY_SEARCH_PERSIST_KEY = "traycer-gui-app:history-search:anon";

describe("useHistorySearchStore persisted-state rehydration", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  it("fills in chatHosts/chatHostMode missing from a pre-#1303 persisted payload while preserving the fields it did carry", async () => {
    window.localStorage.setItem(
      HISTORY_SEARCH_PERSIST_KEY,
      JSON.stringify({
        state: {
          search: {
            query: "auth",
            repos: ["traycerai/traycer"],
            repoMode: "any",
            workspaces: [],
            workspaceMode: "any",
            ownershipScopes: ["mine"],
            sort: "oldest",
            sortExplicit: true,
          },
        },
        version: 1,
      }),
    );

    // The former crash site: rehydrating pre-#1303 state must not leave
    // `chatHosts` undefined for the renderer's `.length` read.
    await useHistorySearchStore.persist.rehydrate();

    const search = useHistorySearchStore.getState().search;
    expect(search.taskKinds).toEqual([]);
    expect(search.chatHosts).toEqual([]);
    expect(search.chatHostMode).toBe("any");
    // Fields the older build DID persist must survive the normalization,
    // not silently fall back to defaults alongside the missing ones.
    expect(search.query).toBe("auth");
    expect(search.repos).toEqual(["traycerai/traycer"]);
    expect(search.repoMode).toBe("any");
    expect(search.workspaces).toEqual([]);
    expect(search.workspaceMode).toBe("any");
    expect(search.ownershipScopes).toEqual(["mine"]);
    expect(search.sort).toBe("oldest");
    expect(search.sortExplicit).toBe(true);
  });

  it("falls back to DEFAULT_HISTORY_SEARCH for a corrupted (non-object) persisted `search` instead of throwing", async () => {
    window.localStorage.setItem(
      HISTORY_SEARCH_PERSIST_KEY,
      JSON.stringify({ state: { search: "garbage" }, version: 1 }),
    );

    // Rehydration must complete without throwing, unlike the old verbatim
    // shallow merge, which handed a string to every `HistorySearchState` reader.
    await useHistorySearchStore.persist.rehydrate();

    expect(useHistorySearchStore.getState().search).toEqual(
      DEFAULT_HISTORY_SEARCH,
    );
  });

  it("round-trips a current-shape persisted state, including taskKinds, environmentIds and chatHosts/chatHostMode, unchanged", async () => {
    const persistedSearch: HistorySearchState = {
      taskKinds: ["factory"],
      query: "bug",
      repos: ["traycerai/traycer"],
      repoMode: "all",
      workspaces: [{ hostId: "host-a", workspacePath: "/tmp/ws" }],
      workspaceMode: "any",
      chatHosts: ["host-a", "host-b"],
      chatHostMode: "all",
      environmentIds: ["env-team"],
      labelNames: ["bug"],
      labelMode: "all",
      ownershipScopes: ["mine", "shared"],
      sort: "title-asc",
      sortExplicit: true,
    };
    window.localStorage.setItem(
      HISTORY_SEARCH_PERSIST_KEY,
      JSON.stringify({ state: { search: persistedSearch }, version: 1 }),
    );

    await useHistorySearchStore.persist.rehydrate();

    expect(useHistorySearchStore.getState().search).toEqual(persistedSearch);
  });

  it("drops the group filter an older persisted state carried", async () => {
    window.localStorage.setItem(
      HISTORY_SEARCH_PERSIST_KEY,
      JSON.stringify({
        state: {
          search: {
            query: "bug",
            labelNames: ["bug"],
            groupIds: ["group-a"],
            includeUngrouped: true,
          },
        },
        version: 1,
      }),
    );

    await useHistorySearchStore.persist.rehydrate();

    const { search } = useHistorySearchStore.getState();
    expect(search).toMatchObject({ query: "bug", labelNames: ["bug"] });
    expect(search).not.toHaveProperty("groupIds");
    expect(search).not.toHaveProperty("includeUngrouped");
  });

  it("keeps each account's history search in its own bucket across a switch", async () => {
    const first = "history-test-owner-a";
    const second = "history-test-owner-b";
    const serialized = (query: string): string =>
      JSON.stringify({
        state: { search: { ...DEFAULT_HISTORY_SEARCH, query } },
        version: useHistorySearchStore.persist.getOptions().version,
      });
    window.localStorage.setItem(historySearchKey(first), serialized("first"));
    window.localStorage.setItem(historySearchKey(second), serialized("second"));
    const select = (userId: string): void => {
      useAuthStore.setState({
        status: "signed-in",
        profile: { userId, userName: userId, email: "" },
        contextMetadata: { userId, username: userId },
      });
    };
    select(first);
    const stop = startAccountPreferenceEdge({ onLaterEdge: () => undefined });
    try {
      await useHistorySearchStore.persist.rehydrate();
      expect(useHistorySearchStore.getState().search.query).toBe("first");

      select(second);
      await useHistorySearchStore.persist.rehydrate();
      expect(useHistorySearchStore.getState().search.query).toBe("second");
      expect(window.localStorage.getItem(historySearchKey(first))).toContain(
        '"query":"first"',
      );
    } finally {
      stop();
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
      });
      window.localStorage.clear();
    }
  });
});
