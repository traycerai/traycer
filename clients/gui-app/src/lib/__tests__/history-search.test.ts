import { describe, expect, it } from "vitest";
import {
  DEFAULT_HISTORY_SEARCH,
  clearHistorySearchParams,
  hasActiveHistoryFilters,
  historySearchToParams,
  normalizePersistedHistorySearch,
  parseHistorySearch,
  patchHistorySearch,
} from "@/lib/history-search";

describe("history search params", () => {
  it("parses typed history params and defaults active search to relevance", () => {
    const search = parseHistorySearch({
      historyQuery: "  api  ",
      historyRepos: ["traycer/server", " traycer/gui-app ", "traycer/gui-app"],
      historyRepoMode: "all",
      historyWorkspaces: [
        "host-1:%2FUsers%2Fme%2Fgui-app",
        "host-1:%2FUsers%2Fme%2Fgui-app",
      ],
      historyWorkspaceMode: "all",
      historyOwnership: "shared",
    });

    expect(search).toEqual({
      taskKinds: [],
      environmentIds: [],
      labelNames: [],
      labelMode: "any",
      query: "  api  ",
      repos: ["traycer/gui-app", "traycer/server"],
      repoMode: "all",
      workspaces: [{ hostId: "host-1", workspacePath: "/Users/me/gui-app" }],
      workspaceMode: "all",
      chatHosts: [],
      chatHostMode: "any",
      ownershipScopes: ["shared"],
      sort: "relevance",
      sortExplicit: false,
    });
  });

  it("fills missing fields from older persisted search state", () => {
    expect(
      normalizePersistedHistorySearch({
        query: "api",
        repos: [],
        repoMode: "any",
        workspaces: [],
        workspaceMode: "any",
        ownershipScopes: [],
        sort: "recent",
        sortExplicit: false,
      }),
    ).toMatchObject({ query: "api", taskKinds: [], chatHosts: [] });
    expect(
      normalizePersistedHistorySearch({
        taskKinds: ["task", "factory", "factory"],
      }).taskKinds,
    ).toEqual(["factory", "task"]);
  });

  it("preserves an explicit recent sort while a query is active", () => {
    const querySearch = parseHistorySearch({ historyQuery: "api" });
    const search = patchHistorySearch(querySearch, {
      sort: "recent",
      sortExplicit: true,
    });

    expect(historySearchToParams(search)).toMatchObject({
      historyQuery: "api",
      historySort: "recent",
    });
  });

  it("round-trips the last-viewed sort", () => {
    const search = parseHistorySearch({ historySort: "last-viewed" });

    expect(search.sort).toBe("last-viewed");
    expect(historySearchToParams(search)).toMatchObject({
      historySort: "last-viewed",
    });
  });

  it("round-trips the created-desc sort", () => {
    const search = parseHistorySearch({ historySort: "created-desc" });

    expect(search.sort).toBe("created-desc");
    expect(historySearchToParams(search)).toMatchObject({
      historySort: "created-desc",
    });
  });

  it("keeps a persisted oldest sort and its filters instead of resetting to defaults", () => {
    expect(parseHistorySearch({ historySort: "oldest" }).sort).toBe("oldest");
    expect(
      normalizePersistedHistorySearch({
        query: "api",
        repos: ["traycer/gui-app"],
        repoMode: "all",
        workspaces: [],
        workspaceMode: "any",
        ownershipScopes: ["shared"],
        sort: "oldest",
        sortExplicit: true,
      }),
    ).toMatchObject({
      query: "api",
      repos: ["traycer/gui-app"],
      ownershipScopes: ["shared"],
      sort: "oldest",
    });
  });

  it("clears only history params and keeps unrelated route search state", () => {
    expect(
      clearHistorySearchParams({
        focusedAt: 1,
        historyQuery: "api",
        historyRepos: ["traycer/gui-app"],
        historyRepoMode: "all",
        historyWorkspaces: ["host-1:%2FUsers%2Fme%2Fgui-app"],
        historyWorkspaceMode: "all",
        historyOwnership: ["mine"],
        historyDrafts: ["landing"],
        historySort: "relevance",
      }),
    ).toEqual({ focusedAt: 1 });
  });

  it("round-trips chat-host selections through the URL, dropping a default mode", () => {
    const parsed = parseHistorySearch({
      historyChatHosts: ["host-b", "host-a"],
      historyChatHostMode: "all",
    });
    // Sorted on parse so two URLs naming the same hosts in different orders
    // produce the same state - and therefore the same query key.
    expect(parsed.chatHosts).toEqual(["host-a", "host-b"]);
    expect(parsed.chatHostMode).toBe("all");
    expect(historySearchToParams(parsed)).toMatchObject({
      historyChatHosts: ["host-a", "host-b"],
      historyChatHostMode: "all",
    });

    // A single host cannot have a match mode worth serializing, and "any" is
    // the default - neither belongs in the URL.
    const single = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
      chatHosts: ["host-a"],
      chatHostMode: "all",
    });
    expect(historySearchToParams(single).historyChatHostMode).toBeUndefined();
    const defaulted = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
      chatHosts: ["host-a", "host-b"],
    });
    expect(
      historySearchToParams(defaulted).historyChatHostMode,
    ).toBeUndefined();
  });

  it("round-trips label categories, including all-mode", () => {
    const parsed = parseHistorySearch({
      historyLabels: ["zeta", " alpha ", "zeta", " alpha  "],
      historyLabelMode: "all",
    });

    expect(parsed.labelNames).toEqual(["alpha", "zeta"]);
    expect(parsed.labelMode).toBe("all");

    const params = historySearchToParams(parsed);
    expect(params).toMatchObject({
      historyLabels: ["alpha", "zeta"],
      historyLabelMode: "all",
    });
    expect(parseHistorySearch(params)).toMatchObject({
      labelNames: ["alpha", "zeta"],
      labelMode: "all",
    });
  });

  it("ignores the group filter an old link carries, and clears it from the URL", () => {
    const old = { historyGroups: ["group-a"], historyUngrouped: true };

    expect(parseHistorySearch(old)).toEqual(parseHistorySearch({}));
    expect(historySearchToParams(parseHistorySearch(old))).not.toHaveProperty(
      "historyGroups",
    );
    expect(clearHistorySearchParams({ ...old, keep: 1 })).toEqual({ keep: 1 });
  });

  it("omits label mode when only one label is selected", () => {
    const search = parseHistorySearch({
      historyLabels: "alpha",
      historyLabelMode: "all",
    });

    expect(search.labelNames).toEqual(["alpha"]);
    expect(historySearchToParams(search).historyLabelMode).toBeUndefined();
  });

  it("normalizes and round-trips environment selections without truncating them", () => {
    const environmentIds = Array.from(
      { length: 51 },
      (_, index) => `env-${index}`,
    );
    const parsed = parseHistorySearch({
      historyEnvironments: [" env-b ", "env-a", "env-b"],
    });
    expect(parsed.environmentIds).toEqual(["env-a", "env-b"]);
    expect(historySearchToParams(parsed).historyEnvironments).toEqual([
      "env-a",
      "env-b",
    ]);
    expect(
      parseHistorySearch({ historyEnvironments: environmentIds })
        .environmentIds,
    ).toHaveLength(51);
    expect(
      normalizePersistedHistorySearch({ environmentIds }).environmentIds,
    ).toHaveLength(51);
    expect(
      clearHistorySearchParams({ historyEnvironments: ["env-a"], keep: true }),
    ).toEqual({ keep: true });
  });

  it("keeps valid route and persisted fields when historyKinds is malformed", () => {
    const route = parseHistorySearch({
      historyKinds: ["broken"],
      historyQuery: "  api  ",
      historyLabels: [" Ops "],
      historyRepos: [" traycer/gui-app "],
      historySort: "oldest",
      historyEnvironments: [" env-a "],
    });
    expect(route).toMatchObject({
      taskKinds: [],
      query: "  api  ",
      labelNames: ["Ops"],
      repos: ["traycer/gui-app"],
      sort: "oldest",
      environmentIds: ["env-a"],
    });
    expect(
      normalizePersistedHistorySearch({
        taskKinds: ["broken"],
        query: "api",
        labelNames: ["Ops"],
        repos: ["traycer/gui-app"],
        sort: "oldest",
        environmentIds: ["env-a"],
      }),
    ).toMatchObject({
      taskKinds: [],
      query: "api",
      labelNames: ["Ops"],
      repos: ["traycer/gui-app"],
      sort: "oldest",
      environmentIds: ["env-a"],
    });
  });

  it("round-trips historyKinds and counts Factory as an active filter without serializing label mode for one label", () => {
    expect(hasActiveHistoryFilters(DEFAULT_HISTORY_SEARCH)).toBe(false);

    const factoryOnly = parseHistorySearch({
      historyKinds: "factory",
      historyLabelMode: "all",
    });
    expect(factoryOnly.taskKinds).toEqual(["factory"]);
    expect(hasActiveHistoryFilters(factoryOnly)).toBe(true);
    expect(historySearchToParams(factoryOnly)).toMatchObject({
      historyKinds: ["factory"],
      historyLabelMode: undefined,
    });

    const dedupedKinds = parseHistorySearch({
      historyKinds: ["task", "factory", "factory"],
    });
    expect(dedupedKinds.taskKinds).toEqual(["factory", "task"]);

    const combined = parseHistorySearch({
      historyKinds: "factory",
      historyLabels: "Ops",
      historyLabelMode: "all",
    });
    const combinedParams = historySearchToParams(combined);
    expect(combinedParams).toMatchObject({
      historyKinds: ["factory"],
      historyLabels: ["Ops"],
      historyLabelMode: undefined,
    });
    expect(parseHistorySearch(combinedParams)).toMatchObject({
      taskKinds: ["factory"],
      labelNames: ["Ops"],
      labelMode: "any",
    });

    expect(
      clearHistorySearchParams({
        historyKinds: ["factory"],
        historyLabels: ["Ops"],
        historyLabelMode: "all",
        keep: 1,
      }),
    ).toEqual({ keep: 1 });
    expect(parseHistorySearch({ historyKinds: "invalid" })).toEqual(
      DEFAULT_HISTORY_SEARCH,
    );
  });

  it("collapses whitespace variants of one chat-host id to a single entry", () => {
    // Deduping raw values first would let `" host-a "` and `"host-a"` both
    // survive and then trim into the same id, serializing it twice.
    const parsed = parseHistorySearch({
      historyChatHosts: ["host-a", " host-a ", "host-a  "],
    });
    expect(parsed.chatHosts).toEqual(["host-a"]);
    expect(historySearchToParams(parsed).historyChatHosts).toEqual(["host-a"]);
    // One id, so no match mode belongs in the URL either.
    expect(historySearchToParams(parsed).historyChatHostMode).toBeUndefined();
  });

  it("drops blank chat-host ids and clears the params", () => {
    expect(
      parseHistorySearch({ historyChatHosts: ["", "  ", "host-a"] }).chatHosts,
    ).toEqual(["host-a"]);
    expect(
      clearHistorySearchParams({
        historyChatHosts: ["host-a"],
        historyChatHostMode: "all",
        keep: 1,
      }),
    ).toEqual({ keep: 1 });
  });
});
