import type { OfflineCause } from "@/lib/host/lease-unavailability";
import {
  useNewTaskHandoff,
  useTaskInventoryLoading,
} from "@/stores/epics/use-new-task-handoff";
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type { BrowserCatalogRecord } from "@traycer/protocol/host/browser/catalog-contracts";
import type { BrowserCatalogModel } from "@/hooks/browser/use-browser-catalog-inventory";
import {
  browserSessionsCoordinatorsForEpic,
  subscribeToBrowserSessionsCoordinators,
  type BrowserSessionsState,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { BrowserPanelPreferences } from "@/stores/epics/browser-panel-store";
import { useBrowserCatalogContext } from "@/components/epic-canvas/renderers/browser-catalog-context";
import { useBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useBrowserPanelPreferences } from "@/stores/epics/browser-panel-store";
import { browserSessionTileId } from "@/stores/epics/canvas/tile-schema/browser-tile";
import {
  filterBrowserTabRows,
  useBrowserSidebarTabRows,
  type BrowserSidebarSession,
  type BrowserSidebarTabRow,
} from "./use-browser-tab-rows";
import { isBrowserDeviceOffline } from "./browser-device-availability";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";

export interface BrowserDeviceGroupModel {
  readonly hostId: string;
  readonly name: string;
  readonly offline: boolean;
  readonly offlineCause?: OfflineCause;
  readonly expanded: boolean;
  readonly rows: readonly BrowserSidebarTabRow[];
}

export interface BrowserListModel {
  readonly status: BrowserCatalogModel["status"];
  readonly preferences: BrowserPanelPreferences;
  readonly groups: readonly BrowserDeviceGroupModel[];
  readonly rows: readonly BrowserSidebarTabRow[];
  readonly matches: readonly BrowserSidebarTabRow[];
  readonly loading: boolean;
  readonly hiddenOfflineMatches: boolean;
  readonly hiddenUnreached: boolean;
  readonly filteredEmpty: boolean;
  readonly refresh: () => void;
}

/** Observe streams already held by a surface or action; listing never opens one. */
function useHeldBrowserStates(epicId: string): readonly BrowserSessionsState[] {
  const cache = useRef<readonly BrowserSessionsState[]>([]);
  const getSnapshot = useCallback(() => {
    const states = browserSessionsCoordinatorsForEpic(epicId).map(
      (entry) => entry.state,
    );
    if (
      states.length !== cache.current.length ||
      states.some((state, index) => state !== cache.current[index])
    )
      cache.current = states;
    return cache.current;
  }, [epicId]);
  return useSyncExternalStore(
    subscribeToBrowserSessionsCoordinators,
    getSnapshot,
    getSnapshot,
  );
}

/**
 * A host's sessions stream is live and has listed every session: what it
 * lists is open there, and what it does not list is not.
 */
export function isLiveBrowserInventory(state: BrowserSessionsState): boolean {
  return (
    state.hostId !== null && state.lifecycle === "live" && state.inventoryReady
  );
}

/** A connected owner's full inventory replaces that host's discovery rows. */
function mergeBrowserSessions(
  records: readonly BrowserCatalogRecord[],
  states: readonly BrowserSessionsState[],
  ambient: BrowserSessionsState,
): readonly BrowserSidebarSession[] {
  const owners = new Map<string, BrowserSessionsState>();
  for (const state of [ambient, ...states]) {
    if (isLiveBrowserInventory(state) && state.hostId !== null)
      owners.set(state.hostId, state);
  }
  return [
    ...records
      .filter((record) => !owners.has(record.hostId))
      .map((record): BrowserSidebarSession => ({
        hostId: record.hostId,
        sessionId: record.sessionId,
        profile: null,
        tabs: record.tabs.map((tab) => ({
          ...tab,
          status: null,
          drivenBy: [],
        })),
      })),
    ...[...owners.values()].flatMap((owner) => owner.items),
  ];
}

/**
 * Whether {@link useBrowserListModel} would list any row. An agent using a
 * browser has its owner restate the session on every action, so a caller that
 * needs only this answer does not build the list for each one.
 */
export function useTaskHasBrowsers(epicId: string): boolean {
  const catalog = useBrowserCatalogContext();
  const { hosts } = useHostOptions();
  const getSnapshot = useCallback(() => {
    const removed = new Set(
      hosts.flatMap((host) =>
        host.health.state === "removed" ? [host.hostId] : [],
      ),
    );
    const owners = new Set<string>();
    for (const { state } of browserSessionsCoordinatorsForEpic(epicId)) {
      if (!isLiveBrowserInventory(state) || state.hostId === null) continue;
      owners.add(state.hostId);
      if (hasListedTab(state.items, removed)) return true;
    }
    return (
      catalog?.scope === "cloud" &&
      hasListedTab(
        catalog.records.filter((record) => !owners.has(record.hostId)),
        removed,
      )
    );
  }, [catalog, epicId, hosts]);
  return useSyncExternalStore(
    subscribeToBrowserSessionsCoordinators,
    getSnapshot,
    getSnapshot,
  );
}

function hasListedTab(
  sessions: ReadonlyArray<{
    readonly hostId: string;
    readonly tabs: readonly unknown[];
  }>,
  removed: ReadonlySet<string>,
): boolean {
  return sessions.some(
    (session) => session.tabs.length > 0 && !removed.has(session.hostId),
  );
}

function matchesReveal(
  row: BrowserSidebarTabRow,
  revealNodeId: string | null,
): boolean {
  return (
    browserSessionTileId({
      sessionId: row.session.sessionId,
      tabId: row.tab.tabId,
    }) === revealNodeId
  );
}

function groupBrowserRows(args: {
  readonly rows: readonly BrowserSidebarTabRow[];
  readonly hosts: ReadonlyMap<string, HostScopeOption>;
  readonly preferences: BrowserPanelPreferences;
  readonly query: string;
  readonly revealNodeId: string | null;
}): readonly BrowserDeviceGroupModel[] {
  const grouped = new Map<string, BrowserSidebarTabRow[]>();
  for (const row of args.rows) {
    const group = grouped.get(row.session.hostId) ?? [];
    group.push(row);
    grouped.set(row.session.hostId, group);
  }
  return [...grouped].map(([hostId, rows]) => ({
    hostId,
    name: hostNameFromLabel(args.hosts.get(hostId)?.name ?? null, hostId),
    offline: isBrowserDeviceOffline(args.hosts.get(hostId)),
    offlineCause: args.hosts.get(hostId)?.health.offlineCause,
    expanded:
      args.query.trim().length > 0 ||
      !args.preferences.collapsed[hostId] ||
      rows.some((row) => matchesReveal(row, args.revealNodeId)),
    rows,
  }));
}

/** One presentation of task discovery, shared by the rail and mobile switcher. */
export function useBrowserListModel(
  epicId: string,
  query: string,
  revealNodeId: string | null,
): BrowserListModel {
  const opening = useNewTaskHandoff(epicId);
  const catalog = useBrowserCatalogContext();
  const live = useBrowserSessionsContext();
  // The catalog is read on the Epic session's host client.
  const catalogHostId = useEpicSessionHostId();
  const heldStates = useHeldBrowserStates(epicId);
  const options = useHostOptions();
  const preferences = useBrowserPanelPreferences(epicId);
  const sessions = useMemo(
    () =>
      mergeBrowserSessions(
        catalog?.scope === "cloud" ? catalog.records : [],
        heldStates,
        live,
      ),
    [catalog, heldStates, live],
  );
  const allRows = useBrowserSidebarTabRows(sessions);
  const hosts = useMemo(
    () => new Map(options.hosts.map((host) => [host.hostId, host])),
    [options.hosts],
  );
  const rows = allRows.filter(
    (row) => hosts.get(row.session.hostId)?.health.state !== "removed",
  );
  const visible = rows.filter(
    (row) =>
      preferences.showOffline ||
      !isBrowserDeviceOffline(hosts.get(row.session.hostId)),
  );
  const hidden = preferences.showOffline
    ? []
    : filterBrowserTabRows(
        rows.filter((row) =>
          isBrowserDeviceOffline(hosts.get(row.session.hostId)),
        ),
        query,
      );
  const searchMatches = filterBrowserTabRows(visible, query);
  const matchKeys = new Set(searchMatches.map((row) => row.key));
  const matches = visible.filter(
    (row) => matchKeys.has(row.key) || matchesReveal(row, revealNodeId),
  );
  const groups = groupBrowserRows({
    rows: matches,
    hosts,
    preferences,
    query,
    revealNodeId,
  });
  const status = catalog?.status ?? "ready";
  const loading = useTaskInventoryLoading(
    epicId,
    opening !== null,
    status === "loading" && rows.length === 0,
  );
  return {
    status,
    preferences,
    groups,
    rows,
    matches,
    loading,
    hiddenOfflineMatches: hidden.length > 0,
    hiddenUnreached: hidden.some(
      (row) =>
        hosts.get(row.session.hostId)?.health.offlineCause === "unreached",
    ),
    filteredEmpty: rows.length > 0 && visible.length === 0,
    refresh:
      catalog === null
        ? () => {
            if (live.hostId !== null) redialHostForRetry(live.hostId);
            live.retry();
          }
        : () => {
            if (catalogHostId !== null) redialHostForRetry(catalogHostId);
            catalog.refetch();
          },
  };
}
