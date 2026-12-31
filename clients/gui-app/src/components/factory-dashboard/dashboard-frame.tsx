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
import type { AsksBy } from "@/components/factory-dashboard/changes/use-change-surface";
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
import { useDashboardWorkList } from "@/components/factory-dashboard/use-dashboard-work-list";
import { useKeepFocus } from "@/components/factory-dashboard/use-keep-focus";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useDashboardChangeWrites } from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import {
  useDashboardEdits,
  type DashboardEdits,
} from "@/hooks/factory-dashboard/use-dashboard-edits";
import { useTaskDashboard } from "@/hooks/factory-dashboard/use-task-dashboard";
import { useSandboxReturn } from "@/hooks/factory-dashboard/use-sandbox-return";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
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
import {
  dashboardRowTabs,
  type DashboardRowTab,
} from "@/lib/factory-dashboard/dashboard-preview";
import type { HostRpcRegistry } from "@/lib/host";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useDashboardPreferencesStore } from "@/stores/epics/dashboard-preferences-store";

/** Below this the row holds the tabs, a short period and the menu alone. */
const COMPACT_ROW_PX = 448;

/** The dialog's row holds one control more, and needs the room for it. */
const COMPACT_DIALOG_ROW_PX = 512;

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
  const row = useMemo(() => dashboardRowTabs(dashboard), [dashboard]);
  const tabs = useMemo(() => row.map((entry) => entry.tab), [row]);
  const open = row.find((entry) => entry.tab.tabId === props.tabId) ?? row[0];
  const { tab } = open;
  useFollowRemovedTab({
    savedTabIds: props.savedTabIds,
    tabs,
    tabId: props.tabId,
    onTabChange,
  });
  const [rowRef, compact] = useNarrowerThan(
    props.onOpenAsTile === null ? COMPACT_ROW_PX : COMPACT_DIALOG_ROW_PX,
  );
  const [period, setPeriod] = useState<DashboardPeriod>(
    DEFAULT_DASHBOARD_PERIOD,
  );
  const [naming, setNaming] = useState<string | null>(null);
  const [filters, setFilters] = useState<LabelFilters>({});
  const range = usePeriodRange({
    client: props.client,
    open: props.open,
    period,
    tab,
    epicId,
  });
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const keepFocus = useKeepFocus(root);
  const asksBy = useAsksBy(hostId, tab.tabId);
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
    epicId,
    tabId: tab.tabId,
    scroller: panel,
    openWork,
    labels: filters[tab.tabId] ?? null,
    onWorkLabels: setWorkLabels,
  });
  const surface = {
    epicId,
    viewTabId: props.viewTabId,
    client: props.client,
    shown: props.open,
    dashboard,
    open,
    selection,
    writes: useDashboardChangeWrites({ client: props.client, epicId }),
    asksBy,
    windowDays: range.windowDays,
    canEdit: props.edits !== null,
    onLeave: props.onLeave,
  };
  const charts = useChartChanges(surface);
  const { adding, ask, askForTab, askWith, changing } = useAskForms({
    selection,
    open,
    asksBy,
    full: row.length >= FACTORY_DASHBOARD_TABS_MAX,
  });
  // The row's own edits are of the tabs as saved. While a preview adds one, a
  // place in the row is not a place in the saved order.
  const saved =
    dashboard.tabs.find((entry) => entry.tabId === tab.tabId) ?? tab;
  const movable = row.every((entry) => entry.saved);
  // A change is asked for over the charts, so they come out from under a list
  // of work or a sandbox's charge until the form closes.
  const list = changing ? { ...workList, shown: null } : workList;
  const sandbox = changing ? null : sandboxId;
  const previewed = new Set(
    row.flatMap((entry) => (entry.preview === null ? [] : [entry.tab.tabId])),
  );
  return (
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
          previewed={previewed}
          openTabId={tab.tabId}
          onOpen={openFromRow}
          compact={compact}
          onAdd={adding ? selection.cancel : askForTab}
          adding={adding}
          formField={selection.field}
          restoreFocus={keepFocus.restore}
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
          onReset={open.saved ? props.onReset(saved) : null}
          onFilter={() => {
            // The field is drawn on the tab, which a sandbox's usage covers.
            if (sandboxId !== null) props.onSandboxBack();
            setFilter(filters[tab.tabId] ?? []);
          }}
        />
      </div>
      <DashboardChanges surface={surface} compact={compact} root={root} />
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
            {sandbox === null ? null : (
              <DashboardSandboxDetail
                client={props.client}
                epicId={epicId}
                sandboxId={sandbox}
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
            <div hidden={sandbox !== null} data-usage-export-region="">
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
                workList={list}
                scroller={panel}
                onLeave={props.onLeave}
                onAskForCharts={ask}
                onAskAgent={askWith}
              />
            </div>
          </div>
        </TabsContent>
      </ChartChangesContext>
    </Tabs>
  );
}

function useAsksBy(hostId: string, openTabId: string): AsksBy {
  const requests = useHostMethodSupport(
    hostId,
    "host.factory.dashboard.request",
  );
  const editor = isEditableRole(useEpicPermissionRole());
  if (!editor) return null;
  if (requests === true) return "request";
  return requests === false && openTabId === "work" ? "draft" : null;
}

/** The ways to open the form that asks an agent; `null` for who may not. */
function useAskForms(input: {
  readonly selection: DashboardSelection;
  readonly open: DashboardRowTab;
  readonly asksBy: AsksBy;
  /** The dashboard holds as many tabs as it can. */
  readonly full: boolean;
}): {
  /** The form is open for a new tab, or else for a change to a tab. */
  readonly adding: boolean;
  readonly changing: boolean;
  readonly ask: (() => void) | null;
  readonly askForTab: (() => void) | null;
  readonly askWith: ((note: string) => void) | null;
} {
  const { asksBy, full, open, selection } = input;
  const { begin } = selection;
  // A preview is answered before its charts are asked about.
  const asksOfCharts = asksBy !== null && open.preview === null;
  const askWith = useMemo(
    () =>
      asksOfCharts
        ? (note: string) => begin({ ...blankForm({ kind: "tab" }), note })
        : null,
    [asksOfCharts, begin],
  );
  const adding = selection.form?.about.kind === "newTab";
  return {
    adding,
    changing: selection.selecting && !adding && asksBy !== null,
    ask: asksBy !== null ? () => begin(formForTab(open)) : null,
    askForTab:
      asksBy === "request" && !full
        ? () => begin(blankForm({ kind: "newTab", copyOf: null }))
        : null,
    askWith,
  };
}

/** The labels each tab is filtered by, for this visit. */
type LabelFilters = Readonly<
  Record<string, readonly FactoryWorkLabel[] | null | undefined>
>;

/**
 * Once the open tab is gone the first is the open one for good, so the tab
 * coming back does not pull the view away from what is being read. Only the
 * task's own tabs say so: the default ones stand in for an answer that did
 * not come, and a tile must keep its tab until one does. A tab that is only
 * in a preview is there for as long as the row has it.
 */
function useFollowRemovedTab(input: {
  readonly savedTabIds: readonly string[] | null;
  /** The tabs of the row. */
  readonly tabs: readonly FactoryDashboardTab[];
  readonly tabId: string | null;
  readonly onTabChange: (tabId: string) => void;
}): void {
  const { onTabChange, savedTabIds, tabId, tabs } = input;
  const first = tabs[0].tabId;
  const removed =
    savedTabIds !== null &&
    tabId !== null &&
    !savedTabIds.includes(tabId) &&
    !tabs.some((tab) => tab.tabId === tabId);
  useEffect(() => {
    if (removed) onTabChange(first);
  }, [first, onTabChange, removed]);
}

function usePeriodRange(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly period: DashboardPeriod;
  readonly tab: FactoryDashboardTab;
  readonly epicId: string;
}): DashboardPeriodRange {
  const { client, epicId, open, period, tab } = input;
  const compareOnOverview = useDashboardPreferencesStore(
    (state) => state.compareOnOverview,
  );
  const compare = compareOnOverview && tab.tabId === "overview";
  const fromMeta = useMaybeEpicStore(
    (state) => state.snapshotMeta?.epicLight?.createdAt ?? null,
    null,
  );
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const epicIds = useMemo(() => [epicId], [epicId]);
  const contexts = useEpicGetTaskContextsForClient(client, epicIds, userId, {
    enabled: open && fromMeta === null && cloudAuthorized,
  });
  const taskCreatedAt =
    fromMeta ?? contexts.tasksById.get(epicId)?.epic?.light?.createdAt ?? null;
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
