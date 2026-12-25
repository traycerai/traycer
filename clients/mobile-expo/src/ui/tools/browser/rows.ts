import type { BrowserCatalogRecord } from "@traycer/protocol/host/browser/catalog-contracts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { isBrowserDeviceOffline } from "@/components/epic-canvas/sidebar/browser-device-availability";
import {
  filterBrowserTabRows,
  type BrowserSidebarSession,
  type BrowserSidebarTabRow,
} from "@/components/epic-canvas/sidebar/use-browser-tab-rows";
import { hostNameFromLabel } from "@/lib/host/host-name";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";

type Inventory = Pick<
  BrowserSessionsState,
  "hostId" | "inventoryReady" | "items" | "lifecycle"
>;

/** What an open computer lists of itself replaces what the catalog says of it. */
export function mergeSessions(
  records: readonly BrowserCatalogRecord[],
  held: readonly Inventory[],
  kept: Inventory | null,
): readonly BrowserSidebarSession[] {
  const owners = new Map<string, Inventory>();
  if (kept?.hostId) owners.set(kept.hostId, kept);
  for (const state of held)
    if (
      state.hostId !== null &&
      state.lifecycle === "live" &&
      state.inventoryReady
    )
      owners.set(state.hostId, state);
  return [
    ...records
      .filter((record) => !owners.has(record.hostId))
      .map(({ hostId, sessionId, tabs }) => ({
        hostId,
        sessionId,
        profile: null,
        tabs: tabs.map((tab) => ({ ...tab, status: null, drivenBy: [] })),
      })),
    ...[...owners.values()].flatMap((owner) => owner.items),
  ];
}

export interface TabGroup {
  readonly hostId: string;
  readonly name: string;
  readonly offline: boolean;
  readonly expanded: boolean;
  readonly count: number;
  readonly data: readonly BrowserSidebarTabRow[];
}

export interface TabGroups {
  readonly groups: readonly TabGroup[];
  readonly count: number;
  /** Every tab is on an offline computer, and those are left out. */
  readonly allHidden: boolean;
  /** The search has matches among the left-out ones. */
  readonly hiddenMatches: boolean;
}

export function groupTabs(input: {
  readonly rows: readonly BrowserSidebarTabRow[];
  readonly hosts: readonly HostScopeOption[];
  readonly showOffline: boolean;
  readonly collapsed: Readonly<Record<string, boolean>>;
  readonly query: string;
}): TabGroups {
  const { showOffline, collapsed, query } = input;
  const hosts = new Map(input.hosts.map((host) => [host.hostId, host]));
  const isOffline = (row: BrowserSidebarTabRow) =>
    isBrowserDeviceOffline(hosts.get(row.session.hostId));
  const rows = input.rows.filter(
    (row) => hosts.get(row.session.hostId)?.health.state !== "removed",
  );
  const visible = showOffline ? rows : rows.filter((row) => !isOffline(row));
  const byHost = new Map<string, BrowserSidebarTabRow[]>();
  for (const row of filterBrowserTabRows(visible, query)) {
    const group = byHost.get(row.session.hostId);
    if (group === undefined) byHost.set(row.session.hostId, [row]);
    else group.push(row);
  }
  return {
    groups: [...byHost].map(([hostId, data]) => {
      const expanded = query.trim().length > 0 || !collapsed[hostId];
      return {
        hostId,
        name: hostNameFromLabel(hosts.get(hostId)?.name ?? null, hostId),
        offline: isOffline(data[0]),
        expanded,
        count: data.length,
        data: expanded ? data : [],
      };
    }),
    count: rows.length,
    allHidden: rows.length > 0 && visible.length === 0,
    hiddenMatches:
      !showOffline &&
      filterBrowserTabRows(rows.filter(isOffline), query).length > 0,
  };
}
