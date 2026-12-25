import { grantedRole } from "@traycer/protocol/common/permission-role";
import {
  FACTORY_DASHBOARD_TABS_MAX,
  type FactoryBuiltInTabId,
  type FactoryDashboardV2,
  type FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import {
  blankForm,
  formForTab,
} from "@/components/factory-dashboard/dashboard-selection";
import {
  calendarDay,
  DASHBOARD_PERIODS,
  DEFAULT_DASHBOARD_PERIOD,
  dashboardPeriodLabel,
  dashboardPeriodRange,
  shortDashboardPeriodLabel,
  type DashboardPeriod,
  type DashboardPeriodRange,
} from "@/lib/factory-dashboard/dashboard-period";
import { dashboardRowTabs } from "@/lib/factory-dashboard/dashboard-preview";
import {
  dashboardTabTakesLabels,
  withDashboardEdits,
} from "@/lib/factory-dashboard/dashboard-tabs";
import { sameWorkLabel } from "@/lib/factory-dashboard/factory-dashboard-model";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { useDashboardPreferencesStore } from "@/stores/epics/dashboard-preferences-store";
import type { ComputerClient } from "../../../client";
import { whileForeground } from "../../../live/directory/foreground";
import { SkeletonRows, type MenuItem } from "../../parts";
import { useBar } from "../../shell/bar";
import {
  useNavigator,
  type Navigator,
  type TaskRef,
} from "../../shell/navigator";
import { openAllWork } from "./AllWork";
import { ChartEditingProvider } from "./Card";
import { AskPanel } from "./changes/AskPanel";
import { ChangeBars } from "./changes/Bars";
import { useChartEditing } from "./changes/chart-menu";
import { useAskForm } from "./changes/form";
import type { AsksBy, ChangeSurface } from "./changes/surface";
import { useDashboardMenu } from "./changes/tab-menu";
import { useDashboardWrites } from "./changes/writes";
import { useTaskDashboard, type TaskDashboard } from "./dashboard";
import { PictureFrame, useDashboardPicture } from "./image";
import { askForLabel } from "./LabelFilter";
import {
  supports,
  TaskScopeProvider,
  useMinute,
  usePullToRefresh,
  useScopeLive,
  useTaskScope,
  type WorkRequest,
} from "./scope";
import { TabBody } from "./TabBody";
import { TabRow } from "./TabRow";

/** How often the figures of a screen left open are read again. */
const FIGURES_REREAD_MS = 15 * 60_000;

/** Shows the task's dashboard over whatever is open. */
export function openDashboard(
  navigator: Navigator,
  computer: ComputerClient,
  task: TaskRef,
  initialTab: string | null,
): void {
  navigator.present({
    title: "Dashboard",
    detents: "full",
    render: () => (
      <DashboardScreen
        computer={computer}
        task={task}
        initialTab={initialTab}
      />
    ),
  });
}

export function DashboardScreen({
  computer,
  task,
  initialTab,
}: {
  computer: ComputerClient;
  task: TaskRef;
  /** `null` is the first. */
  initialTab: string | null;
}) {
  return (
    <TaskScopeProvider computer={computer} task={task}>
      <Dashboard initialTab={initialTab} />
    </TaskScopeProvider>
  );
}

function Dashboard({ initialTab }: { initialTab: string | null }) {
  const saved = useTaskDashboard();
  const { active, hub } = useTaskScope();
  useEffect(
    () =>
      active
        ? whileForeground(() => void hub.refresh(), FIGURES_REREAD_MS)
        : undefined,
    [active, hub],
  );
  return saved.dashboard === null ? (
    <View style={styles.waiting}>
      <SkeletonRows count={6} />
    </View>
  ) : (
    <OpenDashboard
      saved={saved}
      dashboard={saved.dashboard}
      initialTab={initialTab}
    />
  );
}

/** The labels each tab is filtered by, for this visit. */
type LabelFilters = Readonly<
  Partial<Record<string, readonly FactoryWorkLabel[] | null>>
>;

function OpenDashboard({
  saved,
  dashboard: known,
  initialTab,
}: {
  saved: TaskDashboard;
  dashboard: FactoryDashboardV2;
  initialTab: string | null;
}) {
  const { computer, task, hub } = useTaskScope();
  const navigator = useNavigator();
  const pull = usePullToRefresh();
  const writes = useDashboardWrites(known, saved.refresh);
  const dashboard = useMemo(
    () => withDashboardEdits(known, writes.pending),
    [known, writes.pending],
  );
  const row = useMemo(() => dashboardRowTabs(dashboard), [dashboard]);
  const [tabId, setTabId] = useState(initialTab);
  const open = row.find((entry) => entry.tab.tabId === tabId) ?? row[0];
  const { tab } = open;
  // Once the open tab is gone the first is the open one for good, so the tab
  // coming back does not pull the view away from what is being read. Only the
  // task's own tabs say so: the default ones stand in for a missing answer.
  if (
    tabId !== null &&
    tab.tabId !== tabId &&
    saved.savedTabIds?.includes(tabId) === false
  )
    setTabId(tab.tabId);
  const [period, setPeriod] = useState<DashboardPeriod>(
    DEFAULT_DASHBOARD_PERIOD,
  );
  const range = usePeriodRange(period, tab.tabId);
  const [filters, setFilters] = useState<LabelFilters>({});
  const labels = filters[tab.tabId] ?? null;
  const filterTab = useCallback(
    (of: string, next: readonly FactoryWorkLabel[] | null) =>
      setFilters((now) => ({
        ...now,
        [of]: next?.length === 0 ? null : next,
      })),
    [],
  );
  const setLabels = useCallback(
    (next: readonly FactoryWorkLabel[]) => filterTab(tab.tabId, next),
    [filterTab, tab.tabId],
  );
  const addLabel = useCallback(() => {
    const held = labels ?? [];
    askForLabel(navigator, {
      computer,
      task,
      range,
      labels: held,
      onAdd: (label) => {
        if (!held.some((entry) => sameWorkLabel(entry, label)))
          setLabels([...held, label]);
      },
      onClose: () => undefined,
    });
  }, [computer, labels, navigator, range, setLabels, task]);
  const openerFor = useCallback(
    (wanted: FactoryBuiltInTabId) =>
      row.some((entry) => entry.tab.tabId === wanted)
        ? () => setTabId(wanted)
        : null,
    [row],
  );
  const canOpenWork = openerFor("work") !== null;
  const openWork = useCallback(
    (request: WorkRequest) => {
      // The list has as many rows as were counted, so Work takes the filter the
      // count was made under.
      filterTab("work", labels);
      setTabId("work");
      openAllWork(navigator, {
        computer,
        task,
        range,
        labels: labels ?? [],
        request,
        // The list read newer work than the figures under it.
        onClose: () => void hub.refresh(),
      });
    },
    [computer, filterTab, hub, labels, navigator, range, task],
  );
  const asksBy = useAsksBy(tab.tabId);
  const form = useAskForm();
  const surface: ChangeSurface = {
    dashboard,
    open,
    form,
    writes,
    asksBy,
    windowDays: range.windowDays,
    canEdit: saved.canEdit,
  };
  const charts = useChartEditing(surface);
  const picture = useDashboardPicture();
  const ask = asksBy === null ? null : () => form.begin(formForTab(open));
  // A preview is answered before its charts are asked about.
  const asksOfCharts = asksBy !== null && open.preview === null;
  const { begin } = form;
  const askWith = useMemo(
    () =>
      asksOfCharts
        ? (note: string) => begin({ ...blankForm({ kind: "tab" }), note })
        : null,
    [asksOfCharts, begin],
  );
  const items = useDashboardMenu({
    surface,
    movable: row.every((entry) => entry.saved),
    canReset: saved.canReset,
    onChange: ask,
    onNewTab:
      asksBy === "request" && row.length < FACTORY_DASHBOARD_TABS_MAX
        ? () => begin(blankForm({ kind: "newTab", copyOf: null }))
        : null,
    onFilter: dashboardTabTakesLabels(tab) ? addLabel : null,
    onImage: picture.take,
  });
  const periodItems = usePeriodItems(
    period,
    setPeriod,
    row.some((entry) => entry.tab.tabId === "overview"),
  );
  useBar({
    title: "Dashboard",
    right: [
      { label: "Dashboard menu", symbol: "ellipsis", menu: items },
      { label: shortDashboardPeriodLabel(period), menu: periodItems },
    ],
  });
  const asking = asksBy === null ? null : form.start;
  return (
    <View style={styles.screen}>
      <TabRow row={row} openTabId={tab.tabId} onOpen={setTabId} />
      <ChangeBars surface={surface} />
      <ChartEditingProvider value={charts}>
        <ScrollView
          key={tab.tabId}
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={asking === null ? styles.page : styles.asking}
          refreshControl={<RefreshControl {...pull} />}
        >
          <PictureFrame
            picture={picture}
            tabId={tab.tabId}
            tabTitle={tab.title}
            taskTitle={task.title}
            days={[range.fromDay, range.toDay]}
          >
            <TabBody
              tab={tab}
              range={range}
              labels={labels}
              onLabelsChange={setLabels}
              onAddLabel={addLabel}
              openerFor={openerFor}
              openWork={canOpenWork ? openWork : null}
              onAskForCharts={ask}
              onAskAgent={askWith}
            />
          </PictureFrame>
        </ScrollView>
      </ChartEditingProvider>
      {asking !== null && (
        <AskPanel key={form.opened} surface={surface} start={asking} />
      )}
    </View>
  );
}

function useAsksBy(openTabId: string): AsksBy {
  const { remote } = useTaskScope();
  const live = useScopeLive();
  if (grantedRole(live.role) === null) return null;
  if (supports(remote, "host.factory.dashboard.request")) return "request";
  return openTabId === "work" ? "draft" : null;
}

function usePeriodRange(
  period: DashboardPeriod,
  tabId: string,
): DashboardPeriodRange {
  const { task } = useTaskScope();
  const compareOnOverview = useDashboardPreferencesStore(
    (state) => state.compareOnOverview,
  );
  const compare = compareOnOverview && tabId === "overview";
  const taskCreatedAt = task.createdAt ?? null;
  const timeZone = getViewerTimeZone();
  const today = calendarDay(useMinute(), timeZone);
  return useMemo(
    () =>
      dashboardPeriodRange({ period, taskCreatedAt, timeZone, today, compare }),
    [compare, period, taskCreatedAt, timeZone, today],
  );
}

/** The days the dashboard covers, and whether Overview compares them. */
function usePeriodItems(
  period: DashboardPeriod,
  onChange: (period: DashboardPeriod) => void,
  comparable: boolean,
): readonly MenuItem[] {
  const compare = useDashboardPreferencesStore(
    (state) => state.compareOnOverview,
  );
  const setCompare = useDashboardPreferencesStore(
    (state) => state.setCompareOnOverview,
  );
  return [
    ...DASHBOARD_PERIODS.map((option) => ({
      title: dashboardPeriodLabel(option),
      selected: option === period,
      onPress: () => onChange(option),
    })),
    ...(comparable
      ? [
          {
            title: "Compare",
            inline: true,
            children: [
              {
                title: "Compare on Overview",
                selected: compare,
                onPress: () => setCompare(!compare),
              },
            ],
          },
        ]
      : []),
  ];
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  waiting: { padding: 16 },
  page: { paddingBottom: 40 },
  // Room to bring any chart out from under the form and the keyboard.
  asking: { paddingBottom: 420 },
});
