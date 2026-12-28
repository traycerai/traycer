import { use, useMemo, useState, type ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isTransientHostRpcFailure } from "@traycer-clients/shared/host-transport/host-messenger";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type {
  HostSandboxResourcesResponse,
  HostSandboxUsageSummaryResponse,
  UsageOwnerScope,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { HistoricalSandboxDetails } from "@/components/usage-analytics/historical-sandbox-details";
import {
  historicalSelection,
  type Selection,
} from "@/components/usage-analytics/historical-sandbox-target";
import { ResourceCharts } from "@/components/usage-analytics/resource-charts";
import { SandboxDailyCostChart } from "@/components/usage-analytics/sandbox-daily-cost-chart";
import { UsageSandboxLiveFiguresProvider } from "@/components/usage-analytics/usage-sandbox-live-figures";
import type { UsageSandboxLiveFigures } from "@/lib/usage-analytics/usage-sandbox-live-figures";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxResourcesQuery } from "@/hooks/sandboxes/use-sandbox-resources-query";
import { useAccountSandboxUsageSummary } from "@/hooks/usage-analytics/use-sandbox-usage-summary-query";
import {
  readableSummary,
  useTaskSandboxView,
  type SandboxUsageRow,
} from "@/hooks/usage-analytics/use-task-sandbox-view";
import { HostRuntimeContext, type HostRpcRegistry } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { isMobileApp } from "@/lib/mobile-app";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import {
  hasUsableDailyTotals,
  hasUsableSandboxDailyTotals,
  isSandboxSummaryEmpty,
  supportsSandboxDailyTotals,
  type SandboxDailyCostPoint,
} from "@/lib/usage-analytics/sandbox-daily-cost-chart";
import { sandboxRosterName } from "@/lib/usage-analytics/sandbox-roster-name";
import { usageOwnerValue } from "@/lib/usage-analytics/usage-owner-scope";
import { cn } from "@/lib/utils";

interface SandboxUsageReportProps {
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly loading?: boolean;
  readonly paging: SandboxUsagePaging;
}

interface SandboxUsageUnavailableRetry {
  readonly onRetry: () => void;
  readonly retrying: boolean;
}

interface AccountSandboxUsageProps extends SandboxUsageReportProps {
  readonly scope: "account";
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly timezone: string;
  readonly todayDate: string;
  readonly selectedSandboxId: string | null;
  readonly onSelectSandboxId: (sandboxId: string | null) => void;
  readonly summaryRefreshing: boolean;
  readonly onRefreshSummary: (() => Promise<unknown>) | null;
  readonly unavailableRetry: SandboxUsageUnavailableRetry | null;
}

type OnSelectSandbox = (sandboxId: string, name: string) => void;

interface TaskSandboxUsageProps extends SandboxUsageReportProps {
  readonly scope: "task";
  readonly onSelect: OnSelectSandbox | null;
  readonly taskRows?: readonly SandboxSummary[] | null;
  readonly taskHosts?: TaskHostsView;
  readonly sandboxRows?: readonly SandboxSummary[];
}

/** The rest of the sandboxes, after the rows a report holds. */
export interface SandboxUsagePaging {
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly failed: boolean;
  readonly onMore: () => void;
}

type SandboxUsageSummaryProps =
  | AccountSandboxUsageProps
  | TaskSandboxUsageProps;

/**
 * The account report leads with its four summary figures, daily cost chart,
 * and highest-charged table, and draws the selected sandbox's daily cost and
 * resources beneath it. A task's report draws only the sandbox list, and
 * nothing for a task no sandbox was charged to in the period. Neither adds
 * sandbox charges to model cost: a charge is billed, model cost is an estimate.
 */
export function SandboxUsageSummary(
  props: SandboxUsageSummaryProps,
): ReactNode {
  return props.scope === "task" && props.taskRows !== undefined ? (
    <TaskSandboxUsage
      {...props}
      sandboxes={props.sandboxRows ?? NO_SANDBOXES}
    />
  ) : (
    <ReportSandboxUsageSummary {...props} />
  );
}

const NO_SANDBOXES: readonly SandboxSummary[] = [];

// Account Usage and tasks without navigation both resolve names from the list.
function ReportSandboxUsageSummary(props: SandboxUsageSummaryProps): ReactNode {
  const list = useSandboxList();
  const data = list.data;
  const sandboxes = useMemo(
    () =>
      data === undefined || data === null
        ? NO_SANDBOXES
        : listedSandboxRows(data),
    [data],
  );
  const liveSandboxes =
    list.isError || data === undefined || data === null ? null : sandboxes;
  return props.scope === "task" ? (
    <TaskSandboxUsage {...props} sandboxes={sandboxes} />
  ) : (
    <AccountSandboxUsage
      {...props}
      sandboxes={sandboxes}
      liveSandboxes={liveSandboxes}
    />
  );
}

interface AccountSandboxUsageInput extends AccountSandboxUsageProps {
  readonly sandboxes: readonly SandboxSummary[];
  readonly liveSandboxes: readonly SandboxSummary[] | null;
}

function AccountSandboxUsage(props: AccountSandboxUsageInput): ReactNode {
  const hasHostRuntime = use(HostRuntimeContext) !== null;
  if (!hasHostRuntime) {
    return <AccountSandboxUsageBody {...props} live={null} />;
  }
  return (
    <UsageSandboxLiveFiguresProvider
      key={usageOwnerValue(props.owner)}
      owner={props.owner}
      sandboxes={props.liveSandboxes}
      renderBody={(live) => <AccountSandboxUsageBody {...props} live={live} />}
    />
  );
}

function selectionPromptText(
  resourcesSelectable: boolean,
  canReadSelectedDailyCost: boolean,
): string | null {
  if (resourcesSelectable) {
    return "Select a sandbox to see its CPU, memory and disk.";
  }
  if (canReadSelectedDailyCost) {
    return "Select a sandbox to see its cost per day.";
  }
  return null;
}

function AccountSandboxUsageBody(
  props: AccountSandboxUsageInput & {
    readonly live: UsageSandboxLiveFigures | null;
  },
): ReactNode {
  const { client, owner, windowDays, timezone } = props;
  // The installed mobile app draws no resource charts.
  const charted = !isMobileApp();
  const negotiatedVersion = useHostNegotiatedMethodVersion(
    client,
    "host.usage.sandboxSummary",
  );
  const supportsDailyTotals = supportsSandboxDailyTotals(negotiatedVersion);
  // Read for its sandboxes alone, which name the destroyed ones. Its series
  // add every sandbox together and are never drawn.
  const roster = useSandboxResourcesQuery({
    client,
    scope: { kind: "owner", owner: resourcesOwner(owner) },
    window: { kind: "calendar", days: windowDays },
    timezone,
    enabled: charted,
  });
  const loading = props.loading === true;
  const summary = loading ? null : readableSummary(props.summary);
  if (summary === null) {
    return (
      <div className="@container/usage-sandboxes flex flex-col gap-5">
        <UsageSandboxFiguresStrip
          charged={loading ? null : "—"}
          sandboxesCharged={loading ? null : "—"}
          live={props.live}
        />
        <SandboxUsageStatus
          loading={loading}
          unavailable={!loading}
          retry={props.unavailableRetry}
        />
      </div>
    );
  }
  return (
    <AccountSandboxReportBody
      client={client}
      owner={owner}
      windowDays={windowDays}
      timezone={timezone}
      todayDate={props.todayDate}
      summary={summary}
      sandboxes={props.sandboxes}
      paging={props.paging}
      selectedSandboxId={props.selectedSandboxId}
      onSelectSandboxId={props.onSelectSandboxId}
      summaryRefreshing={props.summaryRefreshing}
      onRefreshSummary={props.onRefreshSummary}
      live={props.live}
      charted={charted}
      supportsDailyTotals={supportsDailyTotals}
      roster={roster}
    />
  );
}

type SandboxResourcesRoster = Selection["roster"] & {
  readonly data: HostSandboxResourcesResponse | undefined;
  readonly errorUpdatedAt: number;
  readonly isFetching: boolean;
};

interface AccountReportView {
  readonly rows: readonly SandboxUsageRow[];
  readonly empty: boolean;
  readonly showDailyCard: boolean;
  readonly showTableCard: boolean;
  readonly catchingUp: boolean;
  readonly charged: string;
  readonly sandboxesCharged: string;
  readonly days: readonly string[];
  readonly dailyTotals: readonly SandboxDailyCostPoint[];
  readonly dailyAvailable: boolean;
  readonly resourcesSelectable: boolean;
  readonly canReadSelectedDailyCost: boolean;
  readonly rowSelectable: boolean;
  readonly selected: SandboxUsageRow | undefined;
  readonly prompt: string | null;
  readonly rosterFailed: boolean;
}

function deriveAccountSelection(input: {
  readonly rows: readonly SandboxUsageRow[];
  readonly selectedSandboxId: string | null;
  readonly charted: boolean;
  readonly rosterCoverage: HostSandboxResourcesResponse["coverage"] | undefined;
  readonly supportsDailyTotals: boolean;
  readonly hasClient: boolean;
}) {
  const resourcesSelectable =
    input.charted && input.rosterCoverage !== "not-offered";
  const canReadSelectedDailyCost = input.supportsDailyTotals && input.hasClient;
  const selected = input.rows.find(
    (row) => row.sandboxId === input.selectedSandboxId,
  );
  return {
    resourcesSelectable,
    canReadSelectedDailyCost,
    rowSelectable: resourcesSelectable || canReadSelectedDailyCost,
    selected,
    prompt:
      selected === undefined
        ? selectionPromptText(resourcesSelectable, canReadSelectedDailyCost)
        : null,
  };
}

function deriveAccountReportView(input: {
  readonly summary: HostSandboxUsageSummaryResponse;
  readonly sandboxes: readonly SandboxSummary[];
  readonly roster: SandboxResourcesRoster;
  readonly windowDays: number;
  readonly timezone: string;
  readonly charted: boolean;
  readonly supportsDailyTotals: boolean;
  readonly hasClient: boolean;
  readonly paging: SandboxUsagePaging;
  readonly selectedSandboxId: string | null;
}): AccountReportView {
  const { summary, roster, windowDays, timezone, supportsDailyTotals } = input;
  const rows = accountSummaryRows(
    summary,
    input.sandboxes,
    roster.data?.sandboxes ?? [],
  );
  const empty = isSandboxSummaryEmpty(summary);
  const partialUnready =
    summary.coverage === "partial" && summary.totals?.sandboxCount === 0;
  const days = lastNCalendarDays(
    windowDays,
    timezone,
    summary.window.toAtMs - 1,
  );
  const selection = deriveAccountSelection({
    rows,
    selectedSandboxId: input.selectedSandboxId,
    charted: input.charted,
    rosterCoverage: roster.data?.coverage,
    supportsDailyTotals,
    hasClient: input.hasClient,
  });
  return {
    rows,
    empty,
    showDailyCard: !empty && !partialUnready,
    showTableCard:
      rows.length > 0 || input.paging.hasMore || input.paging.failed,
    catchingUp: summary.coverage === "partial",
    charged: empty ? formatSandboxMillicredits(0) : sandboxTotal(summary),
    sandboxesCharged: empty ? "0" : formatSandboxCount(summary),
    days,
    dailyTotals: summary.totals?.days ?? [],
    dailyAvailable: hasUsableDailyTotals(summary, days, supportsDailyTotals),
    ...selection,
    rosterFailed: roster.data === undefined && roster.errorUpdatedAt > 0,
  };
}

function AccountSandboxReportBody(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly timezone: string;
  readonly todayDate: string;
  readonly summary: HostSandboxUsageSummaryResponse;
  readonly sandboxes: readonly SandboxSummary[];
  readonly paging: SandboxUsagePaging;
  readonly selectedSandboxId: string | null;
  readonly onSelectSandboxId: (sandboxId: string | null) => void;
  readonly summaryRefreshing: boolean;
  readonly onRefreshSummary: (() => Promise<unknown>) | null;
  readonly live: UsageSandboxLiveFigures | null;
  readonly charted: boolean;
  readonly supportsDailyTotals: boolean;
  readonly roster: SandboxResourcesRoster;
}): ReactNode {
  const view = deriveAccountReportView({
    summary: props.summary,
    sandboxes: props.sandboxes,
    roster: props.roster,
    windowDays: props.windowDays,
    timezone: props.timezone,
    charted: props.charted,
    supportsDailyTotals: props.supportsDailyTotals,
    hasClient: props.client !== null,
    paging: props.paging,
    selectedSandboxId: props.selectedSandboxId,
  });
  const selectedName = view.selected?.name;
  return (
    <div className="@container/usage-sandboxes flex flex-col gap-5">
      <UsageSandboxFiguresStrip
        charged={view.charged}
        sandboxesCharged={view.sandboxesCharged}
        live={props.live}
      />
      {view.empty ? (
        <p className="text-ui-sm text-muted-foreground">
          No sandbox usage in this period.
        </p>
      ) : null}
      {view.catchingUp ? <SandboxChargesCatchingUp /> : null}
      {view.showDailyCard ? (
        <AccountSandboxDailyCostCard
          days={view.days}
          dailyTotals={view.dailyTotals}
          dailyAvailable={view.dailyAvailable}
          todayDate={props.todayDate}
          windowDays={props.windowDays}
        />
      ) : null}
      {view.showTableCard ? (
        <AccountSandboxHighestChargesCard
          rows={view.rows}
          paging={props.paging}
          pagingDisabled={props.summaryRefreshing}
          selectedId={view.selected?.sandboxId ?? null}
          onSelect={
            view.rowSelectable
              ? (sandboxId) => props.onSelectSandboxId(sandboxId)
              : null
          }
          rosterFailed={view.rosterFailed}
          rosterRetrying={props.roster.isFetching}
          onRetryRoster={() => {
            void props.roster.refetch({ cancelRefetch: false });
          }}
          prompt={view.prompt}
        />
      ) : null}
      {view.rowSelectable &&
      view.selected !== undefined &&
      selectedName !== undefined ? (
        <SelectedSandboxPanel
          client={props.client}
          owner={props.owner}
          windowDays={props.windowDays}
          timezone={props.timezone}
          pageDays={view.days}
          sandboxId={view.selected.sandboxId}
          name={selectedName}
          rowSettledAmountMc={view.selected.report?.settledAmountMc ?? null}
          supportsDailyTotals={props.supportsDailyTotals}
          showDailyCost={view.canReadSelectedDailyCost}
          showResources={view.resourcesSelectable}
          roster={props.roster}
          rosterData={props.roster.data}
          onRefreshSummary={props.onRefreshSummary}
        />
      ) : null}
    </div>
  );
}

function UsageSandboxFiguresStrip(props: {
  readonly charged: string | null;
  readonly sandboxesCharged: string | null;
  readonly live: UsageSandboxLiveFigures | null;
}): ReactNode {
  const { live } = props;
  return (
    <section
      aria-label="Sandbox summary"
      data-testid="usage-sandboxes-figures"
      className={cn(
        "grid grid-cols-1 divide-y divide-border/60 rounded-xl border border-border/60 bg-card/40",
        live !== null
          ? "@min-[44rem]/usage-sandboxes:grid-cols-4 @min-[44rem]/usage-sandboxes:divide-x @min-[44rem]/usage-sandboxes:divide-y-0"
          : "@min-[28rem]/usage-sandboxes:grid-cols-2 @min-[28rem]/usage-sandboxes:divide-x @min-[28rem]/usage-sandboxes:divide-y-0",
      )}
    >
      <UsageFigureCell
        label="Charged"
        value={props.charged}
        unit={null}
        testId="usage-sandboxes-charged"
      />
      <UsageFigureCell
        label="Sandboxes charged"
        value={props.sandboxesCharged}
        unit={null}
        testId="usage-sandboxes-count"
      />
      {live === null ? null : (
        <>
          <UsageFigureCell
            label={
              <>
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full bg-success"
                />
                Awake now
              </>
            }
            value={String(live.awake)}
            unit={`of ${String(live.total)}`}
            testId="usage-sandboxes-awake"
          />
          <UsageFigureCell
            label="Awake with nothing running"
            value={
              live.nothingRunning === null ? "—" : String(live.nothingRunning)
            }
            unit={
              live.nothingRunning === null ||
              live.nothingRunning === 0 ? null : (
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  data-testid="usage-sandboxes-review"
                  onClick={live.onReview}
                >
                  Review
                </Button>
              )
            }
            testId="usage-sandboxes-idle"
          />
        </>
      )}
    </section>
  );
}

function UsageFigureCell(props: {
  readonly label: ReactNode;
  readonly value: string | null;
  readonly unit: ReactNode;
  readonly testId: string;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 px-3.5 py-2.5 @min-[44rem]/usage-sandboxes:flex-col @min-[44rem]/usage-sandboxes:flex-nowrap @min-[44rem]/usage-sandboxes:items-start @min-[44rem]/usage-sandboxes:justify-start @min-[44rem]/usage-sandboxes:gap-y-0.5 @min-[44rem]/usage-sandboxes:px-4 @min-[44rem]/usage-sandboxes:py-3.5">
      <h3 className="flex items-center gap-2 text-ui-xs font-normal text-muted-foreground">
        {props.label}
      </h3>
      {props.value === null ? null : (
        <p
          className="flex flex-wrap items-baseline gap-x-1.5 text-ui-md font-semibold tabular-nums @min-[44rem]/usage-sandboxes:text-title-md"
          data-testid={props.testId}
        >
          <span>{props.value}</span>
          {props.unit === null ? null : (
            <span className="text-ui-sm font-normal text-muted-foreground">
              {props.unit}
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function AccountSandboxDailyCostCard(props: {
  readonly days: readonly string[];
  readonly dailyTotals: readonly SandboxDailyCostPoint[];
  readonly dailyAvailable: boolean;
  readonly todayDate: string;
  readonly windowDays: number;
}): ReactNode {
  return (
    <section
      aria-label="Cost per day"
      data-testid="usage-sandboxes-daily-cost"
      className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card/40 p-4"
    >
      <h2 className="text-ui-sm font-semibold">Cost per day</h2>
      {props.dailyAvailable ? (
        <SandboxDailyCostChart
          days={props.days}
          dailyTotals={props.dailyTotals}
          todayDate={props.todayDate}
          caption={`Cost per day, last ${String(props.windowDays)} days`}
          size="wide"
          testId="usage-sandboxes-cost-chart"
        />
      ) : (
        <p
          className="text-ui-sm text-muted-foreground"
          data-testid="usage-sandboxes-daily-unavailable"
        >
          Daily breakdown unavailable.
        </p>
      )}
    </section>
  );
}

function AccountSandboxHighestChargesCard(props: {
  readonly rows: readonly SandboxUsageRow[];
  readonly paging: SandboxUsagePaging;
  readonly pagingDisabled: boolean;
  readonly selectedId: string | null;
  readonly onSelect: OnSelectSandbox | null;
  readonly rosterFailed: boolean;
  readonly rosterRetrying: boolean;
  readonly onRetryRoster: () => void;
  readonly prompt: string | null;
}): ReactNode {
  return (
    <section
      aria-label="Highest charges"
      data-testid="usage-sandboxes-highest-charges"
      className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card/40 p-4"
    >
      <h2 className="text-ui-sm font-semibold">Highest charges</h2>
      {props.rows.length === 0 ? null : (
        <SandboxSummaryTable
          rows={props.rows}
          loading={false}
          selectedId={props.selectedId}
          onSelect={props.onSelect}
        />
      )}
      <MoreSandboxes
        paging={props.paging}
        offered
        disabled={props.pagingDisabled}
      />
      <SandboxNamesFailed
        rows={props.rows}
        failed={props.rosterFailed}
        retrying={props.rosterRetrying}
        onRetry={props.onRetryRoster}
      />
      {props.prompt === null ? null : (
        <SelectSandboxPrompt rows={props.rows} text={props.prompt} />
      )}
    </section>
  );
}

function SelectedSandboxPanel(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly timezone: string;
  readonly pageDays: readonly string[];
  readonly sandboxId: string;
  readonly name: string;
  readonly rowSettledAmountMc: number | null;
  readonly supportsDailyTotals: boolean;
  readonly showDailyCost: boolean;
  readonly showResources: boolean;
  readonly roster: Selection["roster"];
  readonly rosterData: HostSandboxResourcesResponse | undefined;
  readonly onRefreshSummary: (() => Promise<unknown>) | null;
}): ReactNode {
  return (
    <section
      aria-label={props.name}
      data-testid="usage-selected-sandbox"
      className="flex flex-col gap-4 rounded-xl border border-border/60 bg-card/40 p-4"
    >
      <h3 className="text-ui-sm font-semibold">{props.name}</h3>
      {props.showDailyCost ? (
        <SelectedSandboxDailyCost
          client={props.client}
          owner={props.owner}
          windowDays={props.windowDays}
          pageDays={props.pageDays}
          sandboxId={props.sandboxId}
          name={props.name}
          rowSettledAmountMc={props.rowSettledAmountMc}
          supportsDailyTotals={props.supportsDailyTotals}
          onRefreshSummary={props.onRefreshSummary}
        />
      ) : null}
      {props.showResources ? (
        <SelectedSandboxResources
          client={props.client}
          owner={props.owner}
          windowDays={props.windowDays}
          timezone={props.timezone}
          sandboxId={props.sandboxId}
          roster={props.roster}
          rosterData={props.rosterData}
        />
      ) : null}
    </section>
  );
}

type SelectedDailyCostView =
  | { readonly kind: "error"; readonly refreshSummary: boolean }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "chart";
      readonly days: readonly string[];
      readonly dailyTotals: readonly SandboxDailyCostPoint[];
      readonly catchingUp: boolean;
    };

function sameCalendarDays(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((day, index) => day === right[index])
  );
}

function classifySelectedDailyCost(input: {
  readonly response: HostSandboxUsageSummaryResponse | null;
  readonly sandboxId: string;
  readonly windowDays: number;
  readonly timezone: string;
  readonly pageDays: readonly string[];
  readonly rowSettledAmountMc: number | null;
  readonly supportsDailyTotals: boolean;
}): SelectedDailyCostView {
  const { response } = input;
  if (response === null) return { kind: "error", refreshSummary: false };
  const entry =
    response.sandboxes.find((row) => row.sandboxId === input.sandboxId) ?? null;
  const detailDays = lastNCalendarDays(
    input.windowDays,
    input.timezone,
    response.window.toAtMs - 1,
  );
  if (!sameCalendarDays(detailDays, input.pageDays)) {
    return { kind: "error", refreshSummary: true };
  }
  if (
    entry === null ||
    (input.rowSettledAmountMc !== null &&
      entry.settledAmountMc !== input.rowSettledAmountMc)
  ) {
    return { kind: "error", refreshSummary: true };
  }
  if (
    !hasUsableSandboxDailyTotals(
      entry,
      input.pageDays,
      input.rowSettledAmountMc,
      input.supportsDailyTotals,
    )
  ) {
    return { kind: "unavailable" };
  }
  return {
    kind: "chart",
    days: input.pageDays,
    dailyTotals: entry.days,
    catchingUp: response.coverage === "partial",
  };
}

function SelectedSandboxDailyCost(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly pageDays: readonly string[];
  readonly sandboxId: string;
  readonly name: string;
  readonly rowSettledAmountMc: number | null;
  readonly supportsDailyTotals: boolean;
  readonly onRefreshSummary: (() => Promise<unknown>) | null;
}): ReactNode {
  const { client, owner, windowDays, sandboxId, supportsDailyTotals } = props;
  const targetHostId = useRequesterHostId(client);
  const pool = targetHostId === POOL_HOST_ID;
  const support = useHostMethodSupport(
    targetHostId,
    "host.usage.sandboxSummary",
  );
  const read = useAccountSandboxUsageSummary({
    client,
    owner,
    sandboxId,
    windowDays,
    enabled:
      supportsDailyTotals && client !== null && (!pool || support === true),
  });
  const { query, timezone, todayDate } = read;
  const scopeKey = `${sandboxId}:${usageOwnerValue(owner)}:${String(windowDays)}:${timezone}`;
  const [pendingRetry, setPendingRetry] = useState<string | null>(null);
  const retrying = pendingRetry === scopeKey;
  const loading = !retrying && (query.isLoading || (pool && support === null));
  if (loading) {
    return (
      <div className="space-y-2">
        <h4 className="text-ui-xs font-medium text-muted-foreground">
          Cost per day
        </h4>
        <Skeleton
          className="h-52 w-full"
          data-testid="usage-selected-sandbox-cost-loading"
        />
      </div>
    );
  }
  const response = query.isError ? null : readableSummary(read.data ?? null);
  const view = classifySelectedDailyCost({
    response,
    sandboxId,
    windowDays,
    timezone,
    pageDays: props.pageDays,
    rowSettledAmountMc: props.rowSettledAmountMc,
    supportsDailyTotals,
  });
  if (view.kind === "error") {
    const onRetry = (): void => {
      if (
        query.error !== null &&
        isTransientHostRpcFailure(query.error) &&
        targetHostId !== null
      ) {
        redialHostForRetry(targetHostId);
      }
      setPendingRetry(scopeKey);
      const reads: Promise<unknown>[] = [
        query.refetch({ cancelRefetch: false }),
      ];
      if (view.refreshSummary && props.onRefreshSummary !== null) {
        reads.push(props.onRefreshSummary());
      }
      void Promise.allSettled(reads).finally(() => {
        setPendingRetry((current) => (current === scopeKey ? null : current));
      });
    };
    return (
      <SelectedSandboxDailyCostError retrying={retrying} onRetry={onRetry} />
    );
  }
  return (
    <SelectedSandboxDailyCostBody
      view={view}
      name={props.name}
      windowDays={windowDays}
      todayDate={todayDate}
    />
  );
}

function SelectedSandboxDailyCostBody(props: {
  readonly view: Exclude<SelectedDailyCostView, { readonly kind: "error" }>;
  readonly name: string;
  readonly windowDays: number;
  readonly todayDate: string;
}): ReactNode {
  const { view } = props;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-ui-xs font-medium text-muted-foreground">
          Cost per day
        </h4>
        {view.kind === "chart" && view.catchingUp ? (
          <span className="text-ui-xs text-muted-foreground">
            Sandbox charges are still catching up.
          </span>
        ) : null}
      </div>
      {view.kind === "chart" ? (
        <SandboxDailyCostChart
          days={view.days}
          dailyTotals={view.dailyTotals}
          todayDate={props.todayDate}
          caption={`${props.name} cost per day, last ${String(props.windowDays)} days`}
          size="wide"
          testId="usage-selected-sandbox-cost-chart"
        />
      ) : (
        <p
          className="text-ui-sm text-muted-foreground"
          data-testid="usage-selected-sandbox-daily-unavailable"
        >
          Daily breakdown unavailable.
        </p>
      )}
    </div>
  );
}

function SelectedSandboxDailyCostError(props: {
  readonly retrying: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div className="space-y-2">
      <h4 className="text-ui-xs font-medium text-muted-foreground">
        Cost per day
      </h4>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-ui-sm text-muted-foreground">
          Daily cost unavailable.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Retry sandbox daily cost"
          disabled={props.retrying}
          aria-busy={props.retrying}
          onClick={props.onRetry}
        >
          {props.retrying ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Retry
        </Button>
      </div>
    </div>
  );
}

/** The way back for rows only the resources roster could have named. */
function SandboxNamesFailed(props: {
  readonly rows: readonly SandboxUsageRow[];
  readonly failed: boolean;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (!props.failed || props.rows.every((row) => row.name !== undefined))
    return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-ui-sm text-muted-foreground">
        Couldn&apos;t load some sandbox names.
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="Retry sandbox names"
        disabled={props.retrying}
        aria-busy={props.retrying}
        onClick={props.onRetry}
      >
        {props.retrying ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Retry
      </Button>
    </div>
  );
}

function SelectSandboxPrompt(props: {
  readonly rows: readonly SandboxUsageRow[];
  readonly text: string;
}): ReactNode {
  // A row with no name has no button to press.
  if (props.rows.every((row) => row.name === undefined)) return null;
  return <p className="text-ui-sm text-muted-foreground">{props.text}</p>;
}

/** The sandbox summary reads none and mine as the caller's own payer. */
function resourcesOwner(
  owner: UsageOwnerScope,
): Exclude<UsageOwnerScope, { kind: "none" }> {
  return owner.kind === "none" ? { kind: "mine" } : owner;
}

function SelectedSandboxResources(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly timezone: string;
  readonly sandboxId: string;
  readonly roster: Selection["roster"];
  readonly rosterData: HostSandboxResourcesResponse | undefined;
}): ReactNode {
  const { sandboxId, owner, windowDays, timezone, rosterData } = props;
  const query = useSandboxResourcesQuery({
    client: props.client,
    scope: { kind: "sandbox", sandboxId },
    window: { kind: "calendar", days: windowDays },
    timezone,
    enabled: true,
  });
  if (query.data?.coverage === "not-offered") return null;
  const historical = historicalSelection(
    sandboxId,
    rosterData?.coverage === "complete" ? rosterData.sandboxes : null,
  );
  return (
    <div className="space-y-3">
      {historical === null ? null : (
        <HistoricalSandboxDetails
          key={JSON.stringify([sandboxId, owner, windowDays, timezone])}
          roster={props.roster}
          sandboxId={historical.sandboxId}
          label={historical.label}
          owner={owner}
        />
      )}
      <ResourceCharts
        data={query.data ?? null}
        loading={query.isPending}
        unavailable={query.isError || query.data?.coverage === "unavailable"}
        retry={() => {
          void query.refetch();
        }}
        layout="wide"
      />
    </div>
  );
}

interface NamedTaskSandboxUsageProps extends TaskSandboxUsageProps {
  readonly sandboxes: readonly SandboxSummary[];
}

/**
 * A task's sandboxes that were charged in the period, largest first. The
 * heading's amount covers all of them, not only the rows read so far.
 */
function TaskSandboxUsage(props: NamedTaskSandboxUsageProps): ReactNode {
  const view = useTaskSandboxView({
    summary: props.summary,
    loading: props.loading === true,
    hasMore: props.paging.hasMore,
    taskRows: props.taskRows,
    taskHosts: props.taskHosts,
    sandboxes: props.sandboxes,
  });
  if (view === null) return null;
  return (
    <TaskSandboxSection
      rows={view.rows}
      heading={sandboxHeading(
        view.empty,
        view.loading,
        formatCharge(view.chargedMc),
      )}
      loading={view.loading}
      unavailable={view.unavailable}
      catchingUp={view.catchingUp}
      paging={props.paging}
      onSelect={props.onSelect}
    />
  );
}

function TaskSandboxSection(props: {
  readonly rows: readonly SandboxUsageRow[];
  readonly heading: string;
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly catchingUp: boolean;
  readonly paging: SandboxUsagePaging;
  readonly onSelect: OnSelectSandbox | null;
}): ReactNode {
  const { rows } = props;
  return (
    <section className="space-y-2" data-testid="task-sandbox-usage">
      <h3 className="text-ui-sm font-semibold">{props.heading}</h3>
      <p className="text-ui-xs text-muted-foreground">
        A sandbox shared with other tasks shows its full charge.
      </p>
      <SandboxUsageStatus
        loading={props.loading}
        unavailable={props.unavailable}
        retry={null}
      />
      {props.catchingUp ? <SandboxChargesCatchingUp /> : null}
      {rows.length === 0 ? null : (
        <SandboxSummaryTable
          rows={rows}
          loading={props.loading}
          selectedId={null}
          onSelect={props.onSelect}
        />
      )}
      <MoreSandboxes
        paging={props.paging}
        offered={rows.length > 0 || !props.unavailable}
        disabled={props.loading}
      />
    </section>
  );
}

/** Reads the next page, or says that it could not be read. */
function MoreSandboxes(props: {
  readonly paging: SandboxUsagePaging;
  readonly offered: boolean;
  readonly disabled: boolean;
}): ReactNode {
  const { paging } = props;
  return (
    <>
      {paging.failed && !paging.loadingMore ? (
        <p role="alert" className="text-ui-sm text-muted-foreground">
          Couldn&apos;t load more sandboxes.
        </p>
      ) : null}
      {paging.hasMore && props.offered ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          disabled={props.disabled || paging.loadingMore}
          data-testid="sandbox-usage-show-more"
          onClick={paging.onMore}
        >
          {paging.loadingMore ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Show more
        </Button>
      ) : null}
    </>
  );
}

function SandboxChargesCatchingUp(): ReactNode {
  return (
    <p className="text-ui-sm text-muted-foreground">
      Sandbox charges are still catching up.
    </p>
  );
}

function sandboxHeading(
  empty: boolean,
  loading: boolean,
  total: string,
): string {
  if (empty) return "Sandboxes";
  return `Sandboxes · ${loading ? "Loading…" : total}`;
}

function SandboxUsageStatus(props: {
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly retry: SandboxUsageUnavailableRetry | null;
}): ReactNode {
  if (!props.loading) {
    if (!props.unavailable) return null;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-ui-sm text-muted-foreground">
          Sandbox usage unavailable.
        </p>
        {props.retry === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Retry sandbox usage"
            disabled={props.retry.retrying}
            aria-busy={props.retry.retrying}
            onClick={props.retry.onRetry}
          >
            {props.retry.retrying ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Retry
          </Button>
        )}
      </div>
    );
  }
  return (
    <div
      role="status"
      className="flex items-center gap-2 text-ui-sm text-muted-foreground"
    >
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
      Loading sandbox usage…
    </div>
  );
}

function SandboxSummaryTable(props: {
  readonly rows: readonly SandboxUsageRow[];
  readonly loading: boolean;
  /** The row whose charts are drawn under the list, if any. */
  readonly selectedId: string | null;
  readonly onSelect: OnSelectSandbox | null;
}): ReactNode {
  return (
    <div className="@container/sandbox-table -mx-2 overflow-x-auto">
      <table className="block w-full border-separate border-spacing-0 text-ui-sm @min-[28rem]/sandbox-table:table">
        <thead className="sr-only @min-[28rem]/sandbox-table:not-sr-only @min-[28rem]/sandbox-table:table-header-group">
          <tr className="text-ui-xs text-muted-foreground">
            <th className="pb-1.5 pr-3 pl-2 text-left font-medium">Sandbox</th>
            <th className="pb-1.5 pl-3 text-right font-medium whitespace-nowrap">
              Awake
            </th>
            <th className="pb-1.5 pl-3 text-right font-medium whitespace-nowrap">
              Suspended
            </th>
            <th className="pb-1.5 pr-2 pl-3 text-right font-medium whitespace-nowrap">
              Charged
            </th>
          </tr>
        </thead>
        <tbody className="block @min-[28rem]/sandbox-table:table-row-group">
          {props.rows.map((row) => (
            <SandboxSummaryTableRow
              key={row.sandboxId}
              row={row}
              loading={props.loading}
              selected={row.sandboxId === props.selectedId}
              onSelect={props.onSelect}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

const WIDE_CELL_BASE =
  "@min-[28rem]/sandbox-table:border-t @min-[28rem]/sandbox-table:border-border/60 @min-[28rem]/sandbox-table:py-2";
const WIDE_CELL_SELECTED =
  "@min-[28rem]/sandbox-table:border-transparent @min-[28rem]/sandbox-table:bg-foreground/5";
const DURATION_CELL_CLASS =
  "text-ui-xs text-muted-foreground tabular-nums whitespace-nowrap before:content-[attr(data-label)] @min-[28rem]/sandbox-table:pl-3 @min-[28rem]/sandbox-table:text-right @min-[28rem]/sandbox-table:text-ui-sm @min-[28rem]/sandbox-table:text-foreground @min-[28rem]/sandbox-table:before:hidden";

function SandboxSummaryRowName(props: {
  readonly row: SandboxUsageRow;
  readonly selected: boolean;
  readonly onSelect: OnSelectSandbox | null;
}): ReactNode {
  const { row, onSelect } = props;
  const name = row.name;
  if (name !== undefined && onSelect !== null && row.selectable) {
    return (
      <button
        type="button"
        className="block max-w-full truncate text-left underline underline-offset-2 @min-[28rem]/sandbox-table:inline @min-[28rem]/sandbox-table:whitespace-normal"
        data-sandbox-id={row.sandboxId}
        aria-current={props.selected ? "true" : undefined}
        onClick={() => onSelect(row.sandboxId, name)}
      >
        {name}
      </button>
    );
  }
  return (
    <span className="block truncate @min-[28rem]/sandbox-table:inline @min-[28rem]/sandbox-table:whitespace-normal">
      {name ?? "Unavailable"}
    </span>
  );
}

function SandboxSummaryTableRow(props: {
  readonly row: SandboxUsageRow;
  readonly loading: boolean;
  readonly selected: boolean;
  readonly onSelect: OnSelectSandbox | null;
}): ReactNode {
  const { row, loading, selected } = props;
  const report = row.report;
  const wideCell = cn(WIDE_CELL_BASE, selected && WIDE_CELL_SELECTED);
  const awakeText = loading ? "Loading…" : formatMinutes(report?.awakeMinutes);
  const suspendedText = loading
    ? "Loading…"
    : formatMinutes(report?.suspendedMinutes);
  const chargeText = loading
    ? "Loading…"
    : formatCharge(report?.settledAmountMc);
  return (
    <tr
      className={cn(
        "grid grid-cols-[auto_auto_1fr] items-baseline gap-x-3 gap-y-0.5 border-t border-border/60 px-2 py-2 first:border-t-0 @min-[28rem]/sandbox-table:table-row @min-[28rem]/sandbox-table:border-0 @min-[28rem]/sandbox-table:px-0 @min-[28rem]/sandbox-table:py-0",
        selected &&
          "rounded-md border-transparent bg-foreground/5 @min-[28rem]/sandbox-table:rounded-none @min-[28rem]/sandbox-table:bg-transparent",
      )}
      aria-current={selected ? "true" : undefined}
      data-sandbox-row-id={row.sandboxId}
    >
      <td
        className={cn(
          "col-span-3 min-w-0 @min-[28rem]/sandbox-table:pr-3 @min-[28rem]/sandbox-table:pl-2",
          wideCell,
          selected && "@min-[28rem]/sandbox-table:rounded-l-md",
        )}
      >
        <SandboxSummaryRowName
          row={row}
          selected={selected}
          onSelect={props.onSelect}
        />
      </td>
      <td data-label="Awake " className={cn(DURATION_CELL_CLASS, wideCell)}>
        {awakeText}
      </td>
      <td data-label="Suspended " className={cn(DURATION_CELL_CLASS, wideCell)}>
        {suspendedText}
      </td>
      <td
        className={cn(
          "text-right font-medium tabular-nums whitespace-nowrap @min-[28rem]/sandbox-table:pr-2 @min-[28rem]/sandbox-table:pl-3 @min-[28rem]/sandbox-table:font-normal",
          wideCell,
          selected && "@min-[28rem]/sandbox-table:rounded-r-md",
        )}
      >
        {chargeText}
      </td>
    </tr>
  );
}

function formatMinutes(value: number | null | undefined): string {
  return value === null || value === undefined
    ? "Unavailable"
    : formatSandboxUsageMinutes(value);
}

function formatCharge(value: number | null | undefined): string {
  return value === null || value === undefined
    ? "Unavailable"
    : formatSandboxMillicredits(value);
}

/**
 * The charge of every sandbox in the period, not only the rows read so far,
 * once at least one is known while others catch up.
 */
function sandboxTotal(summary: HostSandboxUsageSummaryResponse): string {
  if (summary.coverage === "partial" && summary.totals?.sandboxCount === 0) {
    return "Unavailable";
  }
  return formatCharge(summary.totals?.settledAmountMc);
}

function formatSandboxCount(summary: HostSandboxUsageSummaryResponse): string {
  const count = summary.totals?.sandboxCount;
  if (count === null || count === undefined) return "Unavailable";
  if (summary.coverage === "partial" && count === 0) return "Unavailable";
  return String(count);
}

function accountSummaryRows(
  summary: HostSandboxUsageSummaryResponse,
  sandboxes: readonly SandboxSummary[],
  roster: HostSandboxResourcesResponse["sandboxes"],
): readonly SandboxUsageRow[] {
  return summary.sandboxes.map((report) => ({
    sandboxId: report.sandboxId,
    name:
      sandboxes.find((sandbox) => sandbox.id === report.sandboxId)
        ?.displayName ?? sandboxRosterName(roster, report.sandboxId),
    report,
    selectable: true,
  }));
}
