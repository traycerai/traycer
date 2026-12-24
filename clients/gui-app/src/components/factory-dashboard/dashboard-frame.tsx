import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  FACTORY_DASHBOARD_TABS_MAX,
  type FactoryBuiltInTabId,
  type FactoryDashboardTab,
  type FactoryDashboardV2,
  type FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { ChartChangesContext } from "@/components/factory-dashboard/changes/chart-changes-context";
import { DashboardChanges } from "@/components/factory-dashboard/changes/dashboard-changes";
import { useChartChanges } from "@/components/factory-dashboard/changes/use-chart-changes";
import { DashboardControls } from "@/components/factory-dashboard/dashboard-controls";
import { DashboardSandboxDetail } from "@/components/factory-dashboard/dashboard-sandbox-detail";
import { DashboardTab } from "@/components/factory-dashboard/dashboard-tab";
import {
  DashboardTabRow,
  type DashboardTabNaming,
} from "@/components/factory-dashboard/dashboard-tab-row";
import {
  blankForm,
  formForTab,
  type DashboardSelection,
} from "@/components/factory-dashboard/dashboard-selection";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { useDashboardChangeWrites } from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import {
  useDashboardEdits,
  type DashboardEdits,
} from "@/hooks/factory-dashboard/use-dashboard-edits";
import { useTaskDashboard } from "@/hooks/factory-dashboard/use-task-dashboard";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useNarrowerThan } from "@/hooks/ui/use-narrower-than";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import {
  calendarDay,
  DEFAULT_DASHBOARD_PERIOD,
  dashboardPeriodRange,
  type DashboardPeriod,
  type DashboardPeriodRange,
} from "@/lib/factory-dashboard/dashboard-period";
import { dashboardRowTabs } from "@/lib/factory-dashboard/dashboard-preview";
import type { HostRpcRegistry } from "@/lib/host";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { useDashboardPreferencesStore } from "@/stores/epics/dashboard-preferences-store";

/** Below this the row holds the tabs, a short period and the menu alone. */
const COMPACT_ROW_PX = 448;

/** An open dashboard moves on to the next day at most this late. */
const DAY_CHECK_MS = 60_000;

export interface DashboardFrameProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  /** The tab asked for; `null` is the first. */
  readonly tabId: string | null;
  readonly onTabChange: (tabId: string) => void;
  /** A sandbox whose charge stands in for the open tab. */
  readonly sandboxId: string | null;
  readonly onSandboxBack: () => void;
  readonly selection: DashboardSelection;
  /** `null` in the tile, which is one already. */
  readonly onOpenAsTile: ((tabId: string) => void) | null;
  /** Leaves the dashboard for a chat; `null` in the tile, which stays. */
  readonly onLeave: (() => void) | null;
}

/**
 * The dashboard's one row of tabs and controls, and the open tab under it:
 * the same in the dialog and in the tile.
 */
export function DashboardFrame(props: DashboardFrameProps): ReactNode {
  const { client, epicId, hostId, open } = props;
  const { dashboard, canEdit } = useTaskDashboard({
    client,
    hostId,
    epicId,
    enabled: open,
  });
  const edits = useDashboardEdits({ client, dashboard });
  return edits.shown === null ? (
    <FirstRead />
  ) : (
    <OpenDashboard
      {...props}
      dashboard={edits.shown}
      edits={canEdit ? edits : null}
    />
  );
}

/** The frame before the tabs are known, as tall as with them. */
function FirstRead(): ReactNode {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex min-h-0 flex-1 flex-col gap-4"
      data-testid="dashboard-loading"
    >
      <div className="flex h-10 shrink-0 items-center gap-5 border-b border-border">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-10" />
        <Skeleton className="h-3 w-12" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Skeleton className="h-56 rounded-lg" />
        <Skeleton className="h-56 rounded-lg" />
      </div>
    </div>
  );
}

interface OpenDashboardProps extends DashboardFrameProps {
  readonly dashboard: FactoryDashboardV2;
  /** `null` for a viewer, and on a computer that cannot save a change. */
  readonly edits: DashboardEdits | null;
}

function OpenDashboard(props: OpenDashboardProps): ReactNode {
  const { dashboard, epicId, hostId, onTabChange, sandboxId, selection } =
    props;
  const row = useMemo(() => dashboardRowTabs(dashboard), [dashboard]);
  const tabs = useMemo(() => row.map((entry) => entry.tab), [row]);
  const open = row.find((entry) => entry.tab.tabId === props.tabId) ?? row[0];
  const { tab } = open;
  useFollowRemovedTab(tabs, props.tabId, onTabChange);
  const [rowRef, compact] = useNarrowerThan(COMPACT_ROW_PX);
  const [period, setPeriod] = useState<DashboardPeriod>(
    DEFAULT_DASHBOARD_PERIOD,
  );
  const [naming, setNaming] = useState<string | null>(null);
  const [filters, setFilters] = useState<LabelFilters>({});
  const range = usePeriodRange(period, tab);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const editor = isEditableRole(useEpicPermissionRole());
  const canAsk =
    useHostSupportsMethod(hostId, "host.factory.dashboard.request") && editor;
  const setFilter = useCallback(
    (labels: readonly FactoryWorkLabel[] | null) =>
      setFilters((current) => ({ ...current, [tab.tabId]: labels })),
    [tab.tabId],
  );
  // A link in the tab goes with the tab it leaves, so the next one is focused.
  const [linkedTo, setLinkedTo] = useState<string | null>(null);
  useEffect(() => {
    if (linkedTo === tab.tabId) panel.current?.focus();
  }, [linkedTo, tab.tabId]);
  const openFromRow = (tabId: string): void => {
    setLinkedTo(null);
    onTabChange(tabId);
  };
  const openerFor = useCallback(
    (tabId: FactoryBuiltInTabId) =>
      tabs.some((entry) => entry.tabId === tabId)
        ? () => {
            setLinkedTo(tabId);
            onTabChange(tabId);
          }
        : null,
    [onTabChange, tabs],
  );
  const openWork = openerFor("work");
  // Every way in to a list of work: a count, a "Show all", a defect.
  const openWorkList = useMemo(
    () => (openWork === null ? null : () => openWork()),
    [openWork],
  );
  const surface = {
    epicId,
    viewTabId: props.viewTabId,
    client: props.client,
    dashboard,
    open,
    selection,
    writes: useDashboardChangeWrites({ client: props.client, epicId }),
    canAsk,
    canEdit: props.edits !== null,
    onLeave: props.onLeave,
  };
  const charts = useChartChanges(surface);
  const ask = canAsk ? () => selection.begin(formForTab(open)) : null;
  const askForTab =
    canAsk && row.length < FACTORY_DASHBOARD_TABS_MAX
      ? () => selection.begin(blankForm({ kind: "newTab", copyOf: null }))
      : null;
  // The row's own edits are of the tabs as saved. While a preview adds one, a
  // place in the row is not a place in the saved order.
  const saved =
    dashboard.tabs.find((entry) => entry.tabId === tab.tabId) ?? tab;
  const movable = row.every((entry) => entry.saved);
  const adding = selection.form?.about.kind === "newTab";
  const changing = selection.selecting && !adding;
  const previewed = new Set(
    row.flatMap((entry) => (entry.preview === null ? [] : [entry.tab.tabId])),
  );
  return (
    <Tabs
      ref={root}
      value={tab.tabId}
      onValueChange={openFromRow}
      className="min-h-0 min-w-0 flex-1 gap-0"
    >
      <div
        ref={rowRef}
        className="flex shrink-0 items-center gap-3 border-b border-border"
      >
        <DashboardTabRow
          tabs={tabs}
          previewed={previewed}
          openTabId={tab.tabId}
          onOpen={openFromRow}
          compact={compact}
          onAdd={adding ? selection.cancel : askForTab}
          adding={adding}
          formField={selection.field}
          onMove={movable ? moveIn(dashboard.tabs, props.edits) : null}
          naming={
            naming === null || props.edits === null
              ? null
              : tabNaming(dashboard.tabs, naming, props.edits, () =>
                  setNaming(null),
                )
          }
        />
        <DashboardControls
          {...props}
          edits={open.saved ? props.edits : null}
          tab={saved}
          root={root}
          selecting={changing}
          onCancelSelecting={selection.cancel}
          tool={selection.tool}
          compact={compact}
          range={range}
          onPeriodChange={(next) => {
            if (!showHostUpdateNeededForGesture(hostId)) setPeriod(next);
          }}
          onChange={ask}
          onNewTab={askForTab}
          onRename={() => setNaming(tab.tabId)}
          onFilter={() => setFilter(filters[tab.tabId] ?? [])}
        />
      </div>
      <DashboardChanges surface={surface} compact={compact} />
      <ChartChangesContext value={charts}>
        <TabsContent
          ref={panel}
          key={tab.tabId}
          value={tab.tabId}
          aria-label={tab.title}
          // Room at the sides for the outline of a chart that can be picked.
          className="@container -mx-1.5 min-h-0 overflow-y-auto px-1.5"
        >
          <div className="py-5 max-[28rem]:pb-safe-bottom">
            {sandboxId === null ? null : (
              <DashboardSandboxDetail
                client={props.client}
                epicId={epicId}
                sandboxId={sandboxId}
                windowDays={range.windowDays}
                open={props.open}
                backTo={tab.title}
                onBack={() => {
                  props.onSandboxBack();
                  panel.current?.focus();
                }}
              />
            )}
            {/* Kept under a sandbox's charge, so its lists stay as they were. */}
            <div hidden={sandboxId !== null} data-usage-export-region="">
              <DashboardTab
                tab={tab}
                epicId={epicId}
                viewTabId={props.viewTabId}
                hostId={hostId}
                client={props.client}
                open={props.open}
                range={range}
                labelFilter={filters[tab.tabId] ?? null}
                onLabelFilterChange={setFilter}
                onLabelFilterClose={() => setFilter(null)}
                openerFor={openerFor}
                openWorkList={openWorkList}
                onLeave={props.onLeave}
                onAskForCharts={ask}
              />
            </div>
          </div>
        </TabsContent>
      </ChartChangesContext>
    </Tabs>
  );
}

/** The labels each tab is filtered by, for this visit. */
type LabelFilters = Readonly<
  Record<string, readonly FactoryWorkLabel[] | null | undefined>
>;

/**
 * Once the open tab is gone the first is the open one for good, so the tab
 * coming back does not pull the view away from what is being read.
 */
function useFollowRemovedTab(
  tabs: readonly FactoryDashboardTab[],
  tabId: string | null,
  onTabChange: (tabId: string) => void,
): void {
  const first = tabs[0].tabId;
  const removed = tabId !== null && !tabs.some((tab) => tab.tabId === tabId);
  useEffect(() => {
    if (removed) onTabChange(first);
  }, [first, onTabChange, removed]);
}

function usePeriodRange(
  period: DashboardPeriod,
  tab: FactoryDashboardTab,
): DashboardPeriodRange {
  const compareOnOverview = useDashboardPreferencesStore(
    (state) => state.compareOnOverview,
  );
  const compare = compareOnOverview && tab.tabId === "overview";
  const taskCreatedAt = useMaybeEpicStore(
    (state) => state.snapshotMeta?.epicLight?.createdAt ?? null,
    null,
  );
  const timeZone = getViewerTimeZone();
  const today = calendarDay(useNowMs(DAY_CHECK_MS, true), timeZone);
  return useMemo(
    () =>
      dashboardPeriodRange({ period, taskCreatedAt, timeZone, today, compare }),
    [compare, period, taskCreatedAt, timeZone, today],
  );
}

function moveIn(
  tabs: readonly FactoryDashboardTab[],
  edits: DashboardEdits | null,
): ((tabId: string, index: number) => void) | null {
  if (edits === null || edits.pending) return null;
  return (tabId, index) => {
    const tab = tabs.find((entry) => entry.tabId === tabId);
    if (tab !== undefined) edits.move(tab, index);
  };
}

function tabNaming(
  tabs: readonly FactoryDashboardTab[],
  tabId: string,
  edits: DashboardEdits,
  onDone: () => void,
): DashboardTabNaming {
  return {
    tabId,
    onCancel: onDone,
    onName: (title) => {
      const tab = tabs.find((entry) => entry.tabId === tabId);
      if (tab !== undefined && !edits.rename(tab, title)) return false;
      onDone();
      return true;
    },
  };
}
