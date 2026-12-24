import { createContext, use } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryBuiltInTabId,
  FactoryWorkItemKind,
  FactoryWorkItemState,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import type { DashboardTabMetrics } from "@/hooks/factory-dashboard/use-dashboard-tab-metrics";

/** `null` is all the work of the period, in every state. */
export type DashboardWorkListOpener = (
  state: FactoryWorkItemState | null,
) => void;

/** A widget's own share of the work, which its "Show all" keeps. */
export interface DashboardWorkRequest {
  /** What puts an item in the period: its first delivery, or any change. */
  readonly basis: "delivered" | "updated";
  readonly state: FactoryWorkItemState | null;
  readonly kinds: readonly FactoryWorkItemKind[] | null;
  readonly labels: readonly FactoryWorkLabel[] | null;
}

export type DashboardWorkRequestOpener = (
  request: DashboardWorkRequest,
) => void;

/** What every widget of the open tab reads beside its own configuration. */
export interface DashboardTabScope {
  readonly tabId: string;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** The dashboard is on screen: widgets read only while it is. */
  readonly open: boolean;
  readonly range: DashboardPeriodRange;
  readonly labelFilter: readonly FactoryWorkLabel[];
  /** Shows the filter from the work list; `null` where the list has no link. */
  readonly onFilterByLabel: (() => void) | null;
  /** `null` once the filter holds as many labels as the host takes. */
  readonly onAddLabel: ((label: FactoryWorkLabel) => void) | null;
  /** The answers for the tab's `work` widgets, asked for together. */
  readonly metrics: DashboardTabMetrics;
  /** Opens a built-in tab; `null` while that tab is removed. */
  readonly openerFor: (tabId: FactoryBuiltInTabId) => (() => void) | null;
  /** Opens the task's work in one state; `null` while Work is removed. */
  readonly openWorkList: DashboardWorkListOpener | null;
  /** {@link openWorkList} for a widget that shows a share of the work. */
  readonly openWorkRequest: DashboardWorkRequestOpener | null;
  /** Asks an agent for what `note` says; `null` for one who may not. */
  readonly onAskAgent: ((note: string) => void) | null;
  /** Leaves the dashboard for a chat; `null` in a tile, which stays. */
  readonly onLeave: (() => void) | null;
}

export const DashboardTabScopeContext = createContext<DashboardTabScope | null>(
  null,
);

export function useDashboardTabScope(): DashboardTabScope {
  const scope = use(DashboardTabScopeContext);
  if (scope === null) throw new Error("a dashboard widget outside its tab");
  return scope;
}

/**
 * The bar a person has picked, shared by every chart of the tab. Apart from
 * the scope, so pointing along a chart redraws charts and nothing else.
 */
interface DashboardPick {
  readonly day: string | null;
  readonly onPick: (day: string | null) => void;
}

export const DashboardPickContext = createContext<DashboardPick>({
  day: null,
  onPick: () => undefined,
});
