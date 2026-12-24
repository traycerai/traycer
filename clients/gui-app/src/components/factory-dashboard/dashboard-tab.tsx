import { useMemo, useState, type ReactNode, type RefObject } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryBuiltInTabId,
  type FactoryDashboardTab,
  type FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import {
  DashboardPickContext,
  DashboardTabScopeContext,
  type DashboardTabScope,
} from "@/components/factory-dashboard/dashboard-tab-scope";
import { DashboardWidget } from "@/components/factory-dashboard/dashboard-widget";
import { DashboardAllWork } from "@/components/factory-dashboard/dashboard-all-work";
import { FactoryLabelFilter } from "@/components/factory-dashboard/factory-label-filter";
import type { DashboardWorkList } from "@/components/factory-dashboard/use-dashboard-work-list";
import { useDashboardTabMetrics } from "@/hooks/factory-dashboard/use-dashboard-tab-metrics";
import type { HostRpcRegistry } from "@/lib/host";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import { visibleDashboardWidgets } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  freshnessNote,
  sameWorkLabel,
} from "@/lib/factory-dashboard/factory-dashboard-model";

/**
 * Any tab of the dashboard, drawn from its widgets alone. Mount it under the
 * tab's id: the picked day, the lists opened and the switches turned are of
 * one visit to one tab.
 */
export function DashboardTab(props: {
  readonly tab: FactoryDashboardTab;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly range: DashboardPeriodRange;
  /** `null` while the tab is not filtered and the filter is not shown. */
  readonly labelFilter: readonly FactoryWorkLabel[] | null;
  readonly onLabelFilterChange: (labels: readonly FactoryWorkLabel[]) => void;
  readonly onLabelFilterClose: () => void;
  readonly openerFor: (tabId: FactoryBuiltInTabId) => (() => void) | null;
  readonly workList: DashboardWorkList;
  /** What scrolls the tab. */
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly onLeave: (() => void) | null;
  /** Asks an agent for charts; `null` for a viewer who may not. */
  readonly onAskForCharts: (() => void) | null;
  /** The same, with the request already written. */
  readonly onAskAgent: ((note: string) => void) | null;
}): ReactNode {
  const { client, epicId, hostId, open, range, tab } = props;
  const { onAskAgent, onLabelFilterChange, onLeave, openerFor, viewTabId } =
    props;
  const { workList } = props;
  const { openWorkList, openWorkRequest } = workList;
  const widgets = useMemo(() => visibleDashboardWidgets(tab), [tab]);
  const labelFilter = props.labelFilter ?? NO_LABELS;
  const metrics = useDashboardTabMetrics({
    client,
    hostId,
    epicId,
    windowDays: range.windowDays,
    widgets,
    labelFilter,
    enabled: open,
  });
  // Work is where the list itself is what a person came to narrow.
  const offersFilter = tab.tabId === "work" && props.labelFilter === null;
  const scope = useMemo(
    (): DashboardTabScope => ({
      tabId: tab.tabId,
      epicId,
      viewTabId,
      hostId,
      client,
      open,
      range,
      labelFilter,
      onFilterByLabel: offersFilter ? () => onLabelFilterChange([]) : null,
      onAddLabel:
        labelFilter.length >= FACTORY_WORK_LABEL_FILTER_MAX
          ? null
          : (label) => {
              if (labelFilter.some((entry) => sameWorkLabel(entry, label)))
                return;
              onLabelFilterChange([...labelFilter, label]);
            },
      metrics,
      openerFor,
      openWorkList,
      openWorkRequest,
      onAskAgent,
      onLeave,
    }),
    [
      client,
      epicId,
      hostId,
      labelFilter,
      metrics,
      offersFilter,
      onAskAgent,
      onLabelFilterChange,
      onLeave,
      open,
      openerFor,
      openWorkList,
      openWorkRequest,
      range,
      tab.tabId,
      viewTabId,
    ],
  );
  const note = freshnessNote(metrics.freshness);
  return (
    <DashboardTabScopeContext value={scope}>
      <DashboardPickProvider>
        <div
          className="usage-chart-root flex min-h-full flex-col gap-3"
          data-testid="dashboard-tab"
          data-tab-id={tab.tabId}
        >
          {props.labelFilter === null ? null : (
            <FactoryLabelFilter
              labels={labelFilter}
              onChange={onLabelFilterChange}
              onClose={props.onLabelFilterClose}
            />
          )}
          {workList.shown === null ? null : (
            <DashboardAllWork
              request={workList.shown}
              scroller={props.scroller}
              backTo={tab.title}
              onBack={workList.close}
            />
          )}
          {/* Kept under the list of work, so the charts stay as they were. */}
          <div
            hidden={workList.shown !== null}
            className="flex flex-1 flex-col gap-3"
          >
            {note === null ? null : (
              <p
                className="text-ui-xs text-muted-foreground"
                data-testid="factory-dashboard-lagging"
              >
                {note}
              </p>
            )}
            {widgets.length === 0 ? (
              <NoCharts onAsk={props.onAskForCharts} />
            ) : (
              <div className="flex flex-wrap gap-3">
                {widgets.map((widget) => (
                  // Keyed by the whole configuration, so an agent's change
                  // resets the person's switches to what the agent chose.
                  <DashboardWidget
                    key={JSON.stringify(widget)}
                    widget={widget}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </DashboardPickProvider>
    </DashboardTabScopeContext>
  );
}

/** Holds the picked bar itself, so picking one redraws the charts alone. */
function DashboardPickProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [day, setDay] = useState<string | null>(null);
  const pick = useMemo(() => ({ day, onPick: setDay }), [day]);
  return (
    <DashboardPickContext value={pick}>{props.children}</DashboardPickContext>
  );
}

const NO_LABELS: readonly FactoryWorkLabel[] = [];

function NoCharts(props: { readonly onAsk: (() => void) | null }): ReactNode {
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-3 py-16"
      data-testid="dashboard-tab-empty"
    >
      <p className="text-ui-sm text-muted-foreground">No charts here yet.</p>
      {props.onAsk === null ? null : (
        <Button type="button" variant="outline" size="sm" onClick={props.onAsk}>
          Ask an agent to add charts
        </Button>
      )}
    </div>
  );
}
