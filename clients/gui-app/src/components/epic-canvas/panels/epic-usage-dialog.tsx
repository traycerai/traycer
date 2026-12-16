import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { HostRpcRegistry } from "@/lib/host";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useUsageImageExport } from "@/hooks/usage-analytics/use-usage-image-export";
import {
  buildUsageSummaryRequest,
  useUsageSummaryForClient,
  type UsageSummaryResponse,
  type UsageSummaryWindowDays,
} from "@/hooks/usage-analytics/use-usage-summary-query";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import {
  buildUsageChartColumns,
  buildUsageSeriesScaleForBuckets,
  type UsageChartGroupBy,
  type UsageMetric,
} from "@/lib/usage-analytics/usage-chart-data";
import { buildUsageHarnessSplitRows } from "@/lib/usage-analytics/usage-harness-split";
import {
  buildUsageStatTiles,
  usageCompletenessAbsentNote,
} from "@/lib/usage-analytics/usage-stat-tiles";
import {
  servedByScopeNote,
  type UsageServedBy,
} from "@/lib/usage-analytics/cost-format";
import { formatDateRangeLabel } from "@/lib/usage-analytics/format-metric-value";
import { USAGE_EXPORT_REGION_SELECTOR } from "@/lib/usage-analytics/usage-export-image";
import { cn } from "@/lib/utils";
import {
  SandboxUsageDetail,
  type SandboxDailyCharges,
} from "@/components/sandboxes/sandbox-usage-detail";
import { SandboxUsageSummary } from "@/components/usage-analytics/sandbox-usage-summary";
import { useSandboxUsageSummary } from "@/hooks/usage-analytics/use-sandbox-usage-summary-query";
import {
  useTaskSandboxRows,
  type TaskSandboxRows,
} from "@/hooks/sandboxes/use-task-sandbox-rows";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { openSandboxUsage } from "@/stores/sandboxes/sandbox-usage-navigation";
import { UsageCostFigure } from "@/components/usage-analytics/usage-cost-figure";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import { UsageMetricToggle } from "@/components/usage-analytics/usage-metric-toggle";
import { UsageChartGroupByToggle } from "@/components/usage-analytics/usage-chart-groupby-toggle";
import { UsageDailyChart } from "@/components/usage-analytics/usage-daily-chart";
import { UsageChatBreakdown } from "@/components/usage-analytics/usage-chat-breakdown";
import { UsageHarnessSplit } from "@/components/usage-analytics/usage-harness-split";
import { UsageStatTiles } from "@/components/usage-analytics/usage-stat-tiles";
import { UsageWindowPicker } from "@/components/usage-analytics/usage-window-picker";
import { UsageExportImageActions } from "@/components/usage-analytics/usage-export-image-actions";
import {
  UsageDialogFrame,
  USAGE_DIALOG_SHEET_CLASSES,
} from "@/components/usage-analytics/usage-dialog-frame";
import {
  UsageDialogEmpty,
  UsageDialogErrorState,
  UsageDialogSkeleton,
  UsageDialogUnavailable,
} from "@/components/usage-analytics/usage-dialog-states";
import { FactoryDashboard } from "@/components/factory-dashboard/factory-dashboard";
import {
  useEpicWorkDashboard,
  type EpicWorkDashboard,
} from "@/hooks/factory-dashboard/use-epic-work-dashboard";
import {
  usageDialogCopy,
  usagePanelView,
} from "@/lib/factory-dashboard/factory-dashboard-layout";

export interface EpicUsageDialogProps {
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The by-chat table's titles for chats outside an open epic's tree (`UsageChatBreakdown`). */
  readonly chatTitles: ReadonlyMap<string, string> | null;
  readonly selectedSandboxId?: string | null;
  readonly onSandboxOverview?: () => void;
}

type UsageSummaryQueryResult = UseQueryResult<
  UsageSummaryResponse,
  HostRpcError
>;

const DEFAULT_WINDOW_DAYS: UsageSummaryWindowDays = 7;

// >=44px touch targets on coarse pointers without growing the tabs list's
// hardcoded h-8: an invisible overlay extends each trigger's vertical hit
// area (the trigger is already `relative`; `after:` is taken by the
// line-variant indicator, so this rides `before:`).
const COARSE_POINTER_TRIGGER =
  "pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5";

/**
 * The scoped epic panel replaces the ambient cost badge with:
 * headline (`UsageCostFigure`), harness split, curated stat tiles, a
 * per-day trend chart, and a by-chat/agent breakdown, with window options
 * 7/30/90 - variant B of the usage-dialog redesign (48rem mini-dashboard
 * in a fixed frame; states swap inside it, never resize it). Cost is
 * on-demand by construction - the query is only `enabled` while the dialog
 * is open, so there is nothing ambient left to silently revert (the badge's
 * failure mode). `poll: false` matches every other actively-viewed usage
 * surface (Settings' `UsageSummaryPanel`).
 */
export function EpicUsageDialog(props: EpicUsageDialogProps): ReactNode {
  const { epicId, client, open, onOpenChange, chatTitles } = props;
  const hostId = client?.getActiveHostId() ?? null;
  const selectedSandboxId = props.selectedSandboxId ?? null;
  const work = useEpicWorkDashboard({ client, hostId, epicId, open });
  const [windowDays, setWindowDays] =
    useState<UsageSummaryWindowDays>(DEFAULT_WINDOW_DAYS);
  // Held here rather than in the body: Radix unmounts `DialogContent` - and
  // with it the body - while the dialog is closed, so a grouping picked
  // there would silently reset on every reopen. This component outlives
  // that (it lives as long as its `EpicShell`), which is the same reason
  // the window selection above it is held here.
  const [metricChoice, setMetric] = useState<UsageMetric | null>(null);
  const [chartGroupByChoice, setChartGroupBy] =
    useState<UsageChartGroupBy | null>(null);
  const panel = usagePanelView({ work, metricChoice, chartGroupByChoice });
  const copy = usageDialogCopy(work);
  const request = useMemo(
    () =>
      buildUsageSummaryRequest({
        windowDays,
        epicId,
        // Same as the chat dialog: an epic-scoped surface that has not been
        // given the verdict-less cohort, so the host keeps picking the reader.
        plane: null,
        // A task's usage is every owner's the viewer can read in it.
        owner: null,
      }),
    [epicId, windowDays],
  );
  const query = useUsageSummaryForClient(
    client,
    request,
    open && selectedSandboxId === null,
    false,
  );
  const changeWindowDays = (next: UsageSummaryWindowDays): void => {
    if (showHostUpdateNeededForGesture(client?.getActiveHostId() ?? null))
      return;
    setWindowDays(next);
  };
  const { openSettings } = useSystemTabModalActions();
  // The capture region is found by data attribute under this dialog's own
  // content node at click time, not held as a threaded RefObject - the
  // React Compiler's ref rules reject a ref object travelling through
  // props, and an event-time DOM query needs no render-time ref reads.
  // Scoping the query to this content node (rather than `document`) keeps
  // it correct if another usage surface ever grows its own export region.
  const contentRef = useRef<HTMLDivElement | null>(null);
  const exportReady = usageExportReady({
    selectedSandboxId,
    panelShown: panel.shown,
    query,
  });
  const { pendingAction, copyImage, shareImage, downloadImage } =
    useUsageImageExport({
      getExportNode: () =>
        contentRef.current?.querySelector<HTMLElement>(
          USAGE_EXPORT_REGION_SELECTOR,
        ) ?? null,
      fileName: `traycer-usage-${String(windowDays)}d.png`,
      heading: "Usage",
      subheading: "Cost and token usage for this task.",
      errorSource: "Task usage dialog",
      analyticsSource: "epic_dialog",
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        // Fixed `h` - not `max-h` - is the no-jump fix: every state renders
        // into the same frame. `sm:max-w-3xl` overrides the primitive's
        // `sm:max-w-sm` cap (load-bearing, same reason the earlier shape
        // carried `sm:max-w-lg`).
        className={cn(
          "flex h-[min(88dvh,46rem)] w-[min(92vw,48rem)] min-w-0 flex-col overflow-hidden sm:max-w-3xl",
          USAGE_DIALOG_SHEET_CLASSES,
          "max-[28rem]:h-[94dvh]",
        )}
        data-phone-sheet=""
        // On touch its 28px rows, tabs and close get a finger-sized hit area.
        data-mobile-shell-touch-scope=""
        data-testid="epic-usage-dialog"
      >
        <UsageDialogFrame
          title={copy.title}
          description={copy.description}
          headerControls={
            <UsageWindowPicker
              windowDays={windowDays}
              onChange={changeWindowDays}
              triggerClassName={COARSE_POINTER_TRIGGER}
            />
          }
          footer={
            <>
              {/* `sm:mr-auto` splits the band: export actions lead, the
                  Settings hand-off keeps the trailing primary slot. On the
                  sheet tier the footer column-reverses, so this group
                  stacks below it, full width like its sibling. Stacked, on
                  touch, each is finger-tall: the touch scope's slop would
                  otherwise fill the gap between two, and a tap just under
                  one would land on the next. */}
              {exportReady ? (
                <div className="flex gap-2 max-[28rem]:flex-col sm:mr-auto">
                  <UsageExportImageActions
                    exportReady={exportReady}
                    pendingAction={pendingAction}
                    copyImage={copyImage}
                    shareImage={shareImage}
                    downloadImage={downloadImage}
                    testIdPrefix="epic-usage"
                    variant="labelled"
                    buttonClassName="max-[28rem]:w-full max-[28rem]:pointer-coarse:min-h-11"
                  />
                </div>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-[28rem]:w-full max-[28rem]:pointer-coarse:min-h-11"
                data-testid="epic-usage-view-full-dashboard"
                onClick={() => {
                  onOpenChange(false);
                  openSettings({
                    section: "usage",
                    resetToGeneral: false,
                    tab: null,
                    draft: null,
                    hostId: null,
                  });
                }}
              >
                View full usage →
              </Button>
            </>
          }
        >
          <EpicUsageContent
            epicId={epicId}
            hostId={hostId}
            work={work}
            query={query}
            client={client}
            open={open}
            selectedSandboxId={selectedSandboxId}
            onOverview={props.onSandboxOverview ?? null}
            windowDays={windowDays}
            onWindowDaysChange={changeWindowDays}
            metric={panel.metric}
            onMetricChange={setMetric}
            chartGroupBy={panel.chartGroupBy}
            onChartGroupByChange={setChartGroupBy}
            chatTitles={chatTitles}
          />
        </UsageDialogFrame>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The image export captures the usage panel, so it is offered only while
 * that panel is on screen with facts to draw: not on a sandbox's page, and
 * not on an overview whose usage widget is a figure with its breakdowns shut.
 */
function usageExportReady(input: {
  readonly selectedSandboxId: string | null;
  readonly panelShown: boolean;
  readonly query: UsageSummaryQueryResult;
}): boolean {
  const { query } = input;
  if (input.selectedSandboxId !== null || !input.panelShown) return false;
  if (query.isLoading || query.error !== null) return false;
  return query.data !== undefined && query.data.summary.totals.factCount > 0;
}

interface EpicUsageContentProps {
  readonly epicId: string;
  readonly hostId: string | null;
  readonly work: EpicWorkDashboard | null;
  readonly query: UsageSummaryQueryResult;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly selectedSandboxId: string | null;
  readonly onOverview: (() => void) | null;
  readonly windowDays: UsageSummaryWindowDays;
  readonly onWindowDaysChange: (days: UsageSummaryWindowDays) => void;
  readonly metric: UsageMetric;
  readonly onMetricChange: (metric: UsageMetric) => void;
  readonly chartGroupBy: UsageChartGroupBy;
  readonly onChartGroupByChange: (group: UsageChartGroupBy) => void;
  readonly chatTitles: ReadonlyMap<string, string> | null;
}

function EpicUsageContent(props: EpicUsageContentProps): ReactNode {
  return props.onOverview === null ? (
    <ReportOnlyEpicUsageContent {...props} />
  ) : (
    <TaskAwareEpicUsageContent {...props} />
  );
}

function ReportOnlyEpicUsageContent(props: EpicUsageContentProps): ReactNode {
  const query = useSandboxUsageSummary({
    client: props.client,
    epicId: props.epicId,
    owner: null,
    windowDays: props.windowDays,
    enabled: props.open,
    membershipKey: null,
  });
  const summary =
    query.isError || query.isFetching ? null : (query.data ?? null);
  const allowEmptyList =
    query.isEnabled && !query.isPending && !query.isFetching;
  return (
    <EpicUsageContentBody
      {...props}
      taskData={null}
      allowEmptyList={allowEmptyList}
      summary={summary}
      reportLoading={query.isEnabled ? query.isFetching : false}
      timezone={query.timezone}
    />
  );
}

function TaskAwareEpicUsageContent(props: EpicUsageContentProps): ReactNode {
  const taskData = useTaskSandboxRows(props.epicId);
  const hosts = taskData.hosts;
  const membershipFresh =
    taskData.membershipResolved &&
    !(hosts.kind === "hosts" && hosts.stale === true);
  const hostIds =
    hosts.kind === "hosts" ? hosts.hosts.map((host) => host.hostId).sort() : [];
  const membershipKey = membershipFresh ? JSON.stringify(hostIds) : null;
  const query = useSandboxUsageSummary({
    client: props.client,
    epicId: props.epicId,
    owner: null,
    windowDays: props.windowDays,
    enabled: props.open && membershipFresh,
    membershipKey,
  });
  const summary =
    membershipFresh && !query.isError && !query.isFetching
      ? (query.data ?? null)
      : null;
  return (
    <EpicUsageContentBody
      {...props}
      taskData={taskData}
      allowEmptyList={taskData.listResolved}
      summary={summary}
      reportLoading={
        (hosts.kind === "none" && hosts.pending === true) ||
        (query.isEnabled && query.isFetching)
      }
      timezone={query.timezone}
    />
  );
}

function EpicUsageContentBody(
  props: EpicUsageContentProps & {
    readonly taskData: TaskSandboxRows | null;
    readonly allowEmptyList: boolean;
    readonly summary: HostSandboxUsageSummaryResponse | null;
    readonly reportLoading: boolean;
    readonly timezone: string;
  },
): ReactNode {
  const id = props.selectedSandboxId;
  const sandboxOverview = (
    <SandboxUsageOverview
      epicId={props.epicId}
      summary={props.summary}
      loading={props.reportLoading}
      allowEmptyList={props.allowEmptyList}
      model={props.query.isError ? null : (props.query.data ?? null)}
      canSelect={props.onOverview !== null}
      {...taskSandboxOverviewRows(props.taskData)}
    />
  );
  const standaloneSandbox = props.work?.usageWidget === null;
  const usagePanel = (
    <div className="space-y-4">
      {standaloneSandbox ? null : sandboxOverview}
      <EpicUsageDialogBody
        epicId={props.epicId}
        hostId={props.hostId}
        query={props.query}
        windowDays={props.windowDays}
        onWindowDaysChange={props.onWindowDaysChange}
        metric={props.metric}
        onMetricChange={props.onMetricChange}
        chartGroupBy={props.chartGroupBy}
        onChartGroupByChange={props.onChartGroupByChange}
        chatTitles={props.chatTitles}
      />
    </div>
  );
  return (
    <div className="space-y-4 [--rc-surface:var(--popover)]">
      {props.onOverview === null ? null : (
        <OverviewNavigation
          epicId={props.epicId}
          taskRows={props.taskData?.taskRows ?? []}
          selected={id !== null}
          onOverview={props.onOverview}
        />
      )}
      {id === null ? (
        <>
          {standaloneSandbox ? sandboxOverview : null}
          <EpicUsageOverview {...props} usagePanel={usagePanel} />
        </>
      ) : (
        <SandboxUsageDetail
          key={id}
          epicId={props.epicId}
          sandboxId={id}
          reportLoading={props.reportLoading}
          {...(props.taskData === null ? {} : { taskData: props.taskData })}
          dailyCharges={selectedDailyCharges(
            props.summary,
            id,
            props.windowDays,
            props.timezone,
          )}
          lifetimeAwakeMinutes={selectedLifetimeAwake(props.summary, id)}
        />
      )}
    </div>
  );
}

/**
 * The task's overview: its usage panel alone, or the work dashboard around it
 * where the host serves work metrics.
 */
function EpicUsageOverview(
  props: EpicUsageContentProps & { readonly usagePanel: ReactNode },
): ReactNode {
  const { work, query } = props;
  if (work === null) return props.usagePanel;
  return (
    <FactoryDashboard
      epicId={props.epicId}
      hostId={props.hostId}
      client={props.client}
      open={props.open}
      windowDays={props.windowDays}
      config={work.config}
      widgets={work.widgets}
      itemsSupported={work.itemsSupported}
      attentionSupported={work.attentionSupported}
      readSupported={work.readSupported}
      customSupported={work.customSupported}
      usageData={query.isError ? undefined : query.data}
      usageFailed={query.isError}
      usagePanel={props.usagePanel}
      usageBreakdownsOpen={work.usageBreakdownsOpen}
      onUsageBreakdownsOpenChange={work.onUsageBreakdownsOpenChange}
    />
  );
}

function taskSandboxOverviewRows(taskData: TaskSandboxRows | null): {
  readonly taskRows?: readonly SandboxSummary[] | null;
  readonly taskHosts?: TaskSandboxRows["hosts"];
  readonly sandboxRows?: readonly SandboxSummary[];
} {
  if (taskData === null) return {};
  const listKnown = taskData.membershipResolved && taskData.listAvailable;
  return {
    taskRows: listKnown ? taskData.taskRows : null,
    taskHosts: taskData.hosts,
    sandboxRows: taskData.listAvailable ? taskData.rows : undefined,
  };
}

function selectedLifetimeAwake(
  summary: HostSandboxUsageSummaryResponse | null,
  sandboxId: string,
): number | null {
  if (summary === null || summary.coverage === "unavailable") return null;
  return (
    summary.sandboxes.find((row) => row.sandboxId === sandboxId)
      ?.lifetimeAwakeMinutes ?? null
  );
}

function selectedDailyCharges(
  summary: HostSandboxUsageSummaryResponse | null,
  sandboxId: string,
  windowDays: number,
  timezone: string,
): SandboxDailyCharges | null {
  if (summary === null || summary.coverage === "unavailable") return null;
  const row = summary.sandboxes.find((entry) => entry.sandboxId === sandboxId);
  if (
    summary.coverage === "complete" &&
    (row === undefined || row.settledAmountMc === null)
  )
    return null;
  return {
    coverage: summary.coverage,
    days: row?.days ?? null,
    windowDays,
    timezone,
    fromAtMs: summary.window.fromAtMs,
    toAtMs: summary.window.toAtMs,
  };
}

function SandboxUsageOverview(props: {
  readonly epicId: string;
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly model: UsageSummaryResponse | null;
  readonly canSelect: boolean;
  readonly allowEmptyList: boolean;
  readonly loading: boolean;
  readonly taskRows?: readonly SandboxSummary[] | null;
  readonly taskHosts?: TaskSandboxRows["hosts"];
  readonly sandboxRows?: readonly SandboxSummary[];
}): ReactNode {
  return (
    <SandboxUsageSummary
      scope="task"
      allowEmptyList={props.allowEmptyList}
      summary={props.summary}
      loading={props.loading}
      model={props.model}
      {...(props.taskRows === undefined
        ? {}
        : {
            taskRows: props.taskRows,
            taskHosts: props.taskHosts,
            sandboxRows: props.sandboxRows,
          })}
      onSelect={
        props.canSelect
          ? (id, name) => openSandboxUsage(props.epicId, id, name)
          : null
      }
    />
  );
}

function OverviewNavigation(props: {
  readonly epicId: string;
  readonly taskRows: readonly SandboxSummary[];
  readonly selected: boolean;
  readonly onOverview: () => void;
}): ReactNode {
  const firstSandbox = props.taskRows.at(0);
  return (
    <nav className="flex gap-2" aria-label="Task usage">
      <Button
        type="button"
        variant={props.selected ? "ghost" : "secondary"}
        size="sm"
        aria-current={props.selected ? undefined : "page"}
        onClick={props.onOverview}
      >
        Overview
      </Button>
      <Button
        type="button"
        variant={props.selected ? "secondary" : "ghost"}
        size="sm"
        aria-current={props.selected ? "page" : undefined}
        disabled={!props.selected && firstSandbox === undefined}
        onClick={() => {
          if (props.selected) return;
          if (firstSandbox === undefined) return;
          openSandboxUsage(
            props.epicId,
            firstSandbox.id,
            firstSandbox.displayName,
          );
        }}
      >
        Sandboxes
      </Button>
    </nav>
  );
}

/**
 * One state switch, in routing order; every branch renders into the
 * frame's body slot while the frame (header, picker, footer) stays
 * constant around it.
 */
function EpicUsageDialogBody(props: {
  readonly epicId: string;
  readonly hostId: string | null;
  readonly query: UsageSummaryQueryResult;
  readonly windowDays: UsageSummaryWindowDays;
  readonly onWindowDaysChange: (windowDays: UsageSummaryWindowDays) => void;
  readonly metric: UsageMetric;
  readonly onMetricChange: (metric: UsageMetric) => void;
  readonly chartGroupBy: UsageChartGroupBy;
  readonly onChartGroupByChange: (groupBy: UsageChartGroupBy) => void;
  readonly chatTitles: ReadonlyMap<string, string> | null;
}): ReactNode {
  const { query } = props;

  if (query.isLoading) return <UsageDialogSkeleton variant="epic" />;
  if (query.error !== null) {
    return (
      <UsageDialogErrorState
        error={query.error}
        onRetry={() => {
          if (showHostUpdateNeededForGesture(props.hostId)) return;
          if (props.hostId !== null) redialHostForRetry(props.hostId);
          void query.refetch();
        }}
      />
    );
  }
  if (query.data === undefined) return <UsageDialogUnavailable />;
  // The empty routing owns "nothing in this window" entirely: the loaded
  // layout below can assume facts exist, which is also why the group-by
  // toggle no longer needs a factCount guard of its own - a control with
  // nothing to regroup is unreachable from the loaded branch.
  if (query.data.summary.totals.factCount === 0) {
    return (
      <EpicUsageEmptyState
        windowDays={props.windowDays}
        onWindowDaysChange={props.onWindowDaysChange}
        servedBy={query.data.servedBy}
      />
    );
  }
  return (
    <EpicUsageLoadedBody
      epicId={props.epicId}
      data={query.data}
      metric={props.metric}
      onMetricChange={props.onMetricChange}
      chartGroupBy={props.chartGroupBy}
      onChartGroupByChange={props.onChartGroupByChange}
      chatTitles={props.chatTitles}
    />
  );
}

/**
 * Wider windows only: a chip that re-requests the CURRENT window would be
 * a broken control, so a 90-day empty offers none. (365 exists on the wire
 * for the activity heatmap and is never a picker state here.)
 */
function widerWindows(
  windowDays: UsageSummaryWindowDays,
): readonly UsageSummaryWindowDays[] {
  if (windowDays === 7) return [30, 90];
  if (windowDays === 30) return [90];
  return [];
}

function EpicUsageEmptyState(props: {
  readonly windowDays: UsageSummaryWindowDays;
  readonly onWindowDaysChange: (windowDays: UsageSummaryWindowDays) => void;
  readonly servedBy: UsageServedBy;
}): ReactNode {
  const wider = widerWindows(props.windowDays);
  return (
    <UsageDialogEmpty
      headline={`No model usage in the last ${String(props.windowDays)} days`}
      hint="Agents in this task haven't recorded model usage in this window."
      // A local-plane read only speaks for THIS machine, so an unqualified
      // "no usage" would overclaim - the same note `UsageCostFigure` carries
      // on the loaded branch (`hostScopeName` null for the reason below).
      note={servedByScopeNote(props.servedBy, null)}
    >
      {wider.length === 0 ? null : (
        <div className="flex flex-wrap justify-center gap-2">
          {wider.map((days) => (
            <Button
              key={days}
              type="button"
              variant="outline"
              size="sm"
              data-testid={`usage-empty-window-${String(days)}`}
              onClick={() => {
                props.onWindowDaysChange(days);
              }}
            >
              Show {days} days
            </Button>
          ))}
        </div>
      )}
    </UsageDialogEmpty>
  );
}

function EpicUsageLoadedBody(props: {
  readonly epicId: string;
  readonly data: UsageSummaryResponse;
  readonly metric: UsageMetric;
  readonly onMetricChange: (metric: UsageMetric) => void;
  readonly chartGroupBy: UsageChartGroupBy;
  readonly onChartGroupByChange: (groupBy: UsageChartGroupBy) => void;
  readonly chatTitles: ReadonlyMap<string, string> | null;
}): ReactNode {
  const { chartGroupBy } = props;
  const { summary, coverage, servedBy } = props.data;
  const days = daysForSummaryWindow(summary);
  // Two scales, the Settings dashboard's shape: the harness split beside
  // the headline always stacks by harness, so it keeps a harness-keyed
  // scale regardless of what the chart shows, and the chart shares it only
  // while it groups by harness. A single `chartGroupBy`-keyed scale was
  // the earlier shape here, and it grayed every split row the moment the
  // chart regrouped by model - `colorVar` falls back to the "Other" token
  // for keys outside its space.
  const scale = buildUsageSeriesScaleForBuckets(summary.buckets, "harness");
  const chartScale =
    chartGroupBy === "harness"
      ? scale
      : buildUsageSeriesScaleForBuckets(summary.buckets, "model");
  const columns = buildUsageChartColumns({
    days,
    buckets: summary.buckets,
    scale: chartScale,
    metric: props.metric,
    groupBy: chartGroupBy,
  });
  const harnessRows = buildUsageHarnessSplitRows(summary.buckets);
  const statTiles = buildUsageStatTiles(summary.totals, summary.buckets);
  // Travels with the tiles wherever they render, per the note's own
  // contract: turns that reported no usage at all still add a silent zero to
  // every token sum in them, so unqualified tiles read as "this work used no
  // cache" rather than "this work reported nothing". Settings pairs the two
  // the same way - this dialog only needs it because it now shows tiles.
  const absentNote = usageCompletenessAbsentNote(
    summary.usageCompletenessBreakdown,
  );
  const dateRangeLabel = formatDateRangeLabel(days);

  return (
    // `usage-chart-root` scopes the series and harness palettes over BOTH
    // consumers - the chart and its sibling harness split - the same
    // reason Settings hangs it on their common ancestor.
    <div className="usage-chart-root flex flex-col gap-5">
      {/* The image-export capture region: summary hero + trend chart, and
          deliberately not the by-chat table below - "what did this cost"
          shares fine, an unbounded row list doesn't. Inside
          `usage-chart-root` so the chart's `var(...)` palette resolves in
          the capture's computed styles. */}
      <div
        className="flex flex-col gap-5"
        data-usage-export-region=""
        data-testid="epic-usage-export-region"
      >
        <div
          className="grid grid-cols-1 gap-4 @min-[40rem]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]"
          data-testid="epic-usage-hero"
        >
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-ui-xs text-muted-foreground">Models</span>
              <UsageCostFigure
                totals={summary.totals}
                coverage={coverage}
                servedBy={servedBy}
                // The host dimension is irrelevant at this scope: an epic's
                // (or a chat's) work is the same work wherever it ran.
                hostScopeName={null}
                size="display"
              />
              <span
                className="text-ui-xs text-muted-foreground"
                data-testid="usage-date-range-label"
              >
                {dateRangeLabel}
              </span>
            </div>
            <UsageHarnessSplit
              rows={harnessRows}
              scale={scale}
              showTokens={props.metric === "tokens"}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <UsageStatTiles tiles={statTiles} variant="curated" />
            {absentNote === null ? null : (
              <p
                className="text-ui-xs text-muted-foreground/80"
                data-testid="usage-stat-tiles-absent-note"
              >
                {absentNote}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-card/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-ui-sm font-medium text-foreground">
              Daily usage · {summary.totals.factCount.toLocaleString()}{" "}
              {summary.totals.factCount === 1 ? "turn" : "turns"}
            </h3>
            <UsageMetricToggle
              metric={props.metric}
              onChange={props.onMetricChange}
            />
            <UsageChartGroupByToggle
              groupBy={chartGroupBy}
              onChange={props.onChartGroupByChange}
              triggerClassName={COARSE_POINTER_TRIGGER}
            />
          </div>
          {/* `key` per the prop's contract: the legend's hidden-series set is
            keyed by the current grouping's series keys, so a switch
            remounts rather than letting stale harness keys filter model
            bands. */}
          <UsageDailyChart
            key={chartGroupBy}
            columns={columns}
            scale={chartScale}
            metric={props.metric}
            groupBy={chartGroupBy}
          />
        </div>
      </div>
      <div>
        <h3 className="mb-2 text-ui-sm font-medium text-foreground">
          By agent
        </h3>
        <UsageChatBreakdown
          epicId={props.epicId}
          rows={summary.chatBuckets}
          chatTitles={props.chatTitles}
        />
      </div>
    </div>
  );
}

/**
 * The trend chart's x-axis, anchored on the RESPONSE's own window rather
 * than on any client clock.
 *
 * `endAtExclusive` is the first instant OUTSIDE the window, so
 * `endAtExclusive - 1` is the last instant it includes, which is the day
 * the axis must end on. A fixed window ends at local midnight tomorrow, so
 * `- 1` lands on "today so far".
 *
 * Anchoring on a client `Date.now()` sampled at mount was the earlier
 * shape, and this dialog is mounted for as long as its `EpicShell` lives
 * while staying closed - so opening it after a local midnight built columns
 * ending on the previous day and dropped the newest buckets the query had
 * just returned.
 *
 * Only called from the loaded branch, where the empty routing has already
 * guaranteed facts exist.
 */
function daysForSummaryWindow(
  summary: UsageSummaryResponse["summary"],
): readonly string[] {
  return lastNCalendarDays(
    summary.window.windowDays,
    summary.window.timezone,
    summary.window.endAtExclusive - 1,
  );
}
