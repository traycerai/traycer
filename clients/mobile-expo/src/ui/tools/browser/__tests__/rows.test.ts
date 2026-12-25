import type { BrowserCatalogRecord } from "@traycer/protocol/host/browser/catalog-contracts";
import { describe, expect, it } from "vitest";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { BrowserSidebarTabRow } from "@/components/epic-canvas/sidebar/use-browser-tab-rows";
import { groupTabs, mergeSessions } from "../rows";

type Inventory = Parameters<typeof mergeSessions>[1][number];

function record(hostId: string, sessionId: string): BrowserCatalogRecord {
  return {
    epicId: "task-1",
    hostId,
    sessionId,
    inventoryRevision: 1,
    lastActivityAt: 1,
    tabs: [{ tabId: "tab-1", title: "Docs", url: "https://example.com" }],
  };
}

function inventory(
  hostId: string,
  sessionId: string,
  patch: Partial<Inventory>,
): Inventory {
  return {
    hostId,
    lifecycle: "live",
    inventoryReady: true,
    items: [
      {
        sessionId,
        scope: { kind: "epic", epicId: "task-1" },
        hostId,
        profile: "primary",
        lastActivityAt: 1,
        runtime: { kind: "headless", revision: 0 },
        tabs: [],
        openedBy: "user",
      },
    ],
    ...patch,
  };
}

const listed = (sessions: ReturnType<typeof mergeSessions>) =>
  sessions.map(({ hostId, sessionId }) => `${hostId}/${sessionId}`);

describe("mergeSessions", () => {
  const records = [record("a", "cloud-a"), record("b", "cloud-b")];

  it("replaces only the live computer's catalog records with its own list", () => {
    const merged = mergeSessions(records, [inventory("a", "own-a", {})], null);
    expect(listed(merged)).toEqual(["b/cloud-b", "a/own-a"]);
  });

  it.each<Partial<Inventory>>([
    { lifecycle: "connecting" },
    { inventoryReady: false },
  ])("keeps the catalog for a computer with %o", (patch) => {
    const merged = mergeSessions(
      records,
      [inventory("a", "own-a", patch)],
      null,
    );
    expect(listed(merged)).toEqual(["a/cloud-a", "b/cloud-b"]);
  });
});

function host(
  hostId: string,
  state: HostScopeOption["health"]["state"],
): HostScopeOption {
  return {
    hostId,
    name: `Computer ${hostId}`,
    isLocalMachine: false,
    isActive: false,
    connectable: true,
    settingUp: false,
    terminalRunNote: null,
    registered: true,
    platform: null,
    version: null,
    health: { state, label: state, detail: null, tone: "idle" },
    updateState: null,
    entry: null,
    item: null,
    kind: null,
    sandbox: null,
  };
}

function row(hostId: string, title: string): BrowserSidebarTabRow {
  const url = "https://example.com";
  const tab = { tabId: title, title, url, status: null, drivenBy: [] };
  return {
    key: `${hostId}/${title}`,
    session: { hostId, sessionId: "s", profile: null, tabs: [tab] },
    tab,
    identity: { title, url, hasDocumentTitle: true },
  };
}

function grouped(patch: Partial<Parameters<typeof groupTabs>[0]>) {
  return groupTabs({
    rows: [row("on", "Alpha"), row("off", "Beta"), row("gone", "Gamma")],
    hosts: [
      host("on", "online"),
      host("off", "offline"),
      host("gone", "removed"),
    ],
    showOffline: false,
    collapsed: {},
    query: "",
    ...patch,
  });
}

const titles = (result: ReturnType<typeof groupTabs>) =>
  result.groups.flatMap((group) => group.data.map((item) => item.tab.title));

describe("groupTabs", () => {
  it("hides offline computers and leaves removed ones out of the count", () => {
    const result = grouped({});
    expect(titles(result)).toEqual(["Alpha"]);
    expect(result).toMatchObject({
      count: 2,
      allHidden: false,
      hiddenMatches: true,
    });
    const shown = grouped({ showOffline: true });
    expect(titles(shown)).toEqual(["Alpha", "Beta"]);
    expect(shown.hiddenMatches).toBe(false);
  });

  it("says when every tab is hidden", () => {
    const result = grouped({ rows: [row("off", "Beta")] });
    expect(result).toMatchObject({ groups: [], count: 1, allHidden: true });
  });

  it("says when a search only matches on a hidden computer", () => {
    const result = grouped({ query: "beta" });
    expect(result).toMatchObject({ groups: [], hiddenMatches: true });
    expect(grouped({ query: "alpha" }).hiddenMatches).toBe(false);
  });

  it("empties a folded group but keeps its count, until a search opens it", () => {
    const collapsed = { on: true };
    expect(grouped({ collapsed }).groups).toMatchObject([
      { hostId: "on", expanded: false, count: 1, data: [] },
    ]);
    const searched = grouped({ collapsed, query: "alpha" });
    expect(searched.groups[0].expanded).toBe(true);
    expect(titles(searched)).toEqual(["Alpha"]);
  });
});
