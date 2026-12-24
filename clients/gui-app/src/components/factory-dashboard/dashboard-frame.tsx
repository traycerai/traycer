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
import { DashboardControls } from "@/components/factory-dashboard/dashboard-controls";
import { DashboardRequest } from "@/components/factory-dashboard/dashboard-request";
import { DashboardRequestContext } from "@/components/factory-dashboard/dashboard-request-context";
import { DashboardSandboxDetail } from "@/components/factory-dashboard/dashboard-sandbox-detail";
import { DashboardTab } from "@/components/factory-dashboard/dashboard-tab";
import {
  DashboardTabRow,
  type DashboardTabNaming,
} from "@/components/factory-dashboard/dashboard-tab-row";
import type { DashboardSelection } from "@/components/factory-dashboard/dashboard-selection";
import { useDashboardWorkList } from "@/components/factory-dashboard/use-dashboard-work-list";
import { useKeepFocus } from "@/components/factory-dashboard/use-keep-focus";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import {
  useDashboardEdits,
  type DashboardEdits,
} from "@/hooks/factory-dashboard/use-dashboard-edits";
import { useTaskDashboard } from "@/hooks/factory-dashboard/use-task-dashboard";
import { useSandboxReturn } from "@/hooks/factory-dashboard/use-sandbox-return";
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
import { shownDashboardTab } from "@/lib/factory-dashboard/dashboard-tabs";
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
  const { dashboard, savedTabIds, canEdit, canReset } = useTaskDashboard({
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
      savedTabIds={savedTabIds}
      edits={canEdit ? edits : null}
      onReset={(tab) => (canReset(tab) ? () => edits.resetTab(tab) : null)}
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
  /** The tabs the task has by its computer's own word; `null` without one. */
  readonly savedTabIds: readonly string[] | null;
  /** `null` for a tab this person or computer cannot put back. */
  readonly onReset: (tab: FactoryDashboardTab) => (() => void) | null;
}

function OpenDashboard(props: OpenDashboardProps): ReactNode {
  const { dashboard, epicId, hostId, onTabChange, sandboxId, selection } =
    props;
  const { tabs } = dashboard;
  const tab = shownDashboardTab(tabs, props.tabId);
  useFollowRemovedTab({
    savedTabIds: props.savedTabIds,
    first: tabs[0].tabId,
    tabId: props.tabId,
    onTabChange,
  });
  const [rowRef, compact] = useNarrowerThan(COMPACT_ROW_PX);
  const [period, setPeriod] = useState<DashboardPeriod>(
    DEFAULT_DASHBOARD_PERIOD,
  );
  const [naming, setNaming] = useState<string | null>(null);
  const [filters, setFilters] = useState<LabelFilters>({});
  const [note, setNote] = useState("");
  const range = usePeriodRange(period, tab);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const keepFocus = useKeepFocus(root);
  const canAsk = isEditableRole(useEpicPermissionRole());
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
  const leaveSandbox = useSandboxReturn(panel, sandboxId);
  const openFromRow = (tabId: string): void => {
    workList.drop();
    setLinkedTo(null);
    if (sandboxId !== null) props.onSandboxBack();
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
  const openWork = useMemo(() => openerFor("work"), [openerFor]);
  const setWorkLabels = useCallback(
    (labels: readonly FactoryWorkLabel[] | null) =>
      setFilters((current) => ({ ...current, work: labels })),
    [],
  );
  // Every way in to a list of work: a count, a "Show all", a defect.
  const workList = useDashboardWorkList({
    tabId: tab.tabId,
    scroller: panel,
    openWork,
    labels: filters[tab.tabId] ?? null,
    onWorkLabels: setWorkLabels,
  });
  const request = useMemo(
    () => ({
      epicId,
      viewTabId: props.viewTabId,
      windowDays: range.windowDays,
      selecting: selection.selecting,
      asksWhole: selection.asksWhole,
      tool: selection.tool,
      cancelSelection: selection.cancel,
      note,
      onNoteChange: setNote,
      onLeave: props.onLeave,
    }),
    [epicId, note, props.onLeave, props.viewTabId, range.windowDays, selection],
  );
  const ask = canAsk ? () => selection.begin(true) : null;
  const { begin } = selection;
  const askFor = useMemo(
    () =>
      canAsk
        ? (words: string) => {
            setNote(words);
            begin(true);
          }
        : null,
    [begin, canAsk],
  );
  const canAdd =
    props.edits !== null && tabs.length < FACTORY_DASHBOARD_TABS_MAX;
  return (
    <DashboardRequestContext value={request}>
      <Tabs
        ref={root}
        value={tab.tabId}
        onValueChange={openFromRow}
        onFocus={keepFocus.onFocus}
        onBlur={keepFocus.onBlur}
        className="min-h-0 min-w-0 flex-1 gap-0"
      >
        <div
          ref={rowRef}
          className="flex shrink-0 items-center gap-3 border-b border-border"
        >
          <DashboardTabRow
            tabs={tabs}
            openTabId={tab.tabId}
            onOpen={openFromRow}
            compact={compact}
            onAdd={canAdd ? ask : null}
            onMove={moveIn(tabs, props.edits)}
            naming={
              naming === null || props.edits === null
                ? null
                : tabNaming(tabs, naming, props.edits, () => setNaming(null))
            }
          />
          <DashboardControls
            {...props}
            tab={tab}
            root={root}
            selecting={selection.selecting}
            onCancelSelecting={selection.cancel}
            tool={selection.tool}
            compact={compact}
            range={range}
            onPeriodChange={(next) => {
              if (!showHostUpdateNeededForGesture(hostId)) setPeriod(next);
            }}
            onChange={canAsk ? () => selection.begin(false) : null}
            onNewTab={canAdd ? ask : null}
            onRename={() => setNaming(tab.tabId)}
            onReset={props.onReset(tab)}
            onFilter={() => setFilter(filters[tab.tabId] ?? [])}
          />
        </div>
        {/* What agents are doing to the dashboard: nothing else goes between
            the tab row and the open tab. */}
        {selection.selecting ? (
          <SelectionStrip cancel={selection.cancel} />
        ) : null}
        <TabsContent
          ref={panel}
          key={tab.tabId}
          value={tab.tabId}
          aria-label={tab.title}
          className="@container min-h-0 overflow-y-auto"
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
                  leaveSandbox();
                  props.onSandboxBack();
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
                workList={workList}
                scroller={panel}
                onLeave={props.onLeave}
                onAskForCharts={ask}
                onAskAgent={askFor}
              />
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </DashboardRequestContext>
  );
}

/** The labels each tab is filtered by, for this visit. */
type LabelFilters = Readonly<
  Record<string, readonly FactoryWorkLabel[] | null | undefined>
>;

/**
 * Once the open tab is gone the first is the open one for good, so the tab
 * coming back does not pull the view away from what is being read. Only the
 * task's own tabs say so: the default ones stand in for an answer that did
 * not come, and a tile must keep its tab until one does.
 */
function useFollowRemovedTab(input: {
  readonly savedTabIds: readonly string[] | null;
  readonly first: string;
  readonly tabId: string | null;
  readonly onTabChange: (tabId: string) => void;
}): void {
  const { first, onTabChange, savedTabIds, tabId } = input;
  const removed =
    savedTabIds !== null && tabId !== null && !savedTabIds.includes(tabId);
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

function SelectionStrip(props: { readonly cancel: () => void }): ReactNode {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border py-2">
      <span role="status" className="flex-1 text-ui-sm text-primary">
        Select a widget or the whole dashboard.
      </span>
      <DashboardRequest widget={null} />
      <Button type="button" size="sm" variant="ghost" onClick={props.cancel}>
        Cancel
      </Button>
    </div>
  );
}
