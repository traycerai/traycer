import { useId, useMemo, useState, type ReactNode } from "react";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  UsageOwnerScope,
  HostSandboxResourcesResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { useSandboxResourcesQuery } from "@/hooks/sandboxes/use-sandbox-resources-query";
import { HistoricalSandboxDetails } from "@/components/usage-analytics/historical-sandbox-details";
import { historicalSelection } from "@/components/usage-analytics/historical-sandbox-target";
import { ResourceCharts } from "@/components/usage-analytics/resource-charts";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  readableSummary,
  useTaskSandboxView,
  type SandboxUsageRow,
} from "@/hooks/usage-analytics/use-task-sandbox-view";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";

interface SandboxUsageReportProps {
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly loading?: boolean;
  readonly onSelect: ((sandboxId: string, name: string) => void) | null;
}

interface AccountSandboxUsageProps extends SandboxUsageReportProps {
  readonly scope: "account";
  readonly model: UsageSummaryResponse | null;
}

interface TaskSandboxUsageProps extends SandboxUsageReportProps {
  readonly scope: "task";
  readonly paging: SandboxUsagePaging;
  readonly taskRows?: readonly SandboxSummary[] | null;
  readonly taskHosts?: TaskHostsView;
  readonly sandboxRows?: readonly SandboxSummary[];
}

/** The rest of a task's sandboxes, after the rows its report holds. */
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
 * The account report leads with its total. A task's report draws only the
 * sandbox list, and nothing for a task no sandbox was charged to in the
 * period. A sandbox can serve several tasks, so a task never adds its
 * sandboxes' charges to its model cost.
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
  return props.scope === "task" ? (
    <TaskSandboxUsage {...props} sandboxes={sandboxes} />
  ) : (
    <AccountSandboxUsage {...props} sandboxes={sandboxes} />
  );
}

function AccountSandboxUsage(
  props: AccountSandboxUsageProps & {
    readonly sandboxes: readonly SandboxSummary[];
  },
): ReactNode {
  const summary = readableSummary(props.summary);
  if (summary === null)
    return (
      <section className="space-y-2">
        <h3 className="text-ui-sm font-semibold">Sandboxes</h3>
        <SandboxUsageStatus loading={props.loading === true} unavailable />
      </section>
    );
  // A destroyed sandbox can leave the account list while its charges remain,
  // so only the report itself says there was no usage.
  const empty =
    !props.loading &&
    summary.coverage === "complete" &&
    summary.sandboxes.length === 0;
  const rows = accountSummaryRows(summary, props.sandboxes);
  const { total, available, sandboxTotal } = sandboxTotals(rows, summary);
  const model = props.model;
  return (
    <section className="space-y-2">
      <p className="text-title-md font-semibold">
        {props.loading ? "Loading…" : totalHeadline(model, total, available)}
      </p>
      {modelHasEstimatedRate(model) ? (
        <p className="text-ui-xs text-muted-foreground">
          * model usage if billed at full API rate
        </p>
      ) : null}
      <p className="text-ui-sm">Models · {modelCost(model)}</p>
      <h3 className="text-ui-sm font-semibold">
        {sandboxHeading(empty, props.loading === true, sandboxTotal)}
      </h3>
      {empty ? (
        <p className="text-ui-sm text-muted-foreground">
          No sandbox usage in this period.
        </p>
      ) : (
        <SandboxUsageStatus
          loading={props.loading === true}
          unavailable={false}
        />
      )}
      {!empty && summary.coverage === "partial" ? (
        <SandboxChargesCatchingUp />
      ) : null}
      {empty ? null : (
        <SandboxSummaryTable
          rows={rows}
          loading={props.loading === true}
          onSelect={props.onSelect}
        />
      )}
    </section>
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
  readonly onSelect: SandboxUsageSummaryProps["onSelect"];
}): ReactNode {
  const { rows, paging } = props;
  return (
    <section className="space-y-2" data-testid="task-sandbox-usage">
      <h3 className="text-ui-sm font-semibold">{props.heading}</h3>
      <p className="text-ui-xs text-muted-foreground">
        A sandbox shared with other tasks shows its full charge.
      </p>
      <SandboxUsageStatus
        loading={props.loading}
        unavailable={props.unavailable}
      />
      {props.catchingUp ? <SandboxChargesCatchingUp /> : null}
      {rows.length === 0 ? null : (
        <SandboxSummaryTable
          rows={rows}
          loading={props.loading}
          onSelect={props.onSelect}
        />
      )}
      {paging.failed && !paging.loadingMore ? (
        <p role="alert" className="text-ui-sm text-muted-foreground">
          Couldn&apos;t load more sandboxes.
        </p>
      ) : null}
      {paging.hasMore && (rows.length > 0 || !props.unavailable) ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.loading || paging.loadingMore}
          data-testid="task-sandbox-usage-show-more"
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
    </section>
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
}): ReactNode {
  if (!props.loading) {
    return props.unavailable ? (
      <p className="text-ui-sm text-muted-foreground">
        Sandbox usage unavailable.
      </p>
    ) : null;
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
  readonly onSelect: SandboxUsageSummaryProps["onSelect"];
}): ReactNode {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-ui-sm">
        <thead>
          <tr>
            <th className="text-left">Sandbox</th>
            <th className="text-right">Awake</th>
            <th className="text-right">Suspended</th>
            <th className="text-right">Charged</th>
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => (
            <SandboxSummaryTableRow
              key={row.sandboxId}
              row={row}
              loading={props.loading}
              onSelect={props.onSelect}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SandboxSummaryTableRow(props: {
  readonly row: SandboxUsageRow;
  readonly loading: boolean;
  readonly onSelect: SandboxUsageSummaryProps["onSelect"];
}): ReactNode {
  const { row, onSelect } = props;
  const name = row.name;
  const report = row.report;
  let nameCell: ReactNode = name ?? "Unavailable";
  if (name !== undefined && onSelect !== null && row.selectable) {
    nameCell = (
      <button
        type="button"
        className="text-left underline"
        data-sandbox-id={row.sandboxId}
        onClick={() => onSelect(row.sandboxId, name)}
      >
        {name}
      </button>
    );
  }
  return (
    <tr className="border-t">
      <td>{nameCell}</td>
      <td className="text-right">
        {props.loading ? "Loading…" : formatMinutes(report?.awakeMinutes)}
      </td>
      <td className="text-right">
        {props.loading ? "Loading…" : formatMinutes(report?.suspendedMinutes)}
      </td>
      <td className="text-right">
        {props.loading ? "Loading…" : formatCharge(report?.settledAmountMc)}
      </td>
    </tr>
  );
}

function totalHeadline(
  model: UsageSummaryResponse | null,
  sandboxTotal: number,
  available: boolean,
): string {
  if (!modelHasCompleteCost(model) || !available) return "Total unavailable";
  return `${formatUsd(model.summary.totals.knownCostUsd + sandboxTotal / 1000)}${model.summary.totals.factCount > 0 ? "*" : ""}`;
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

function sandboxTotals(
  rows: readonly SandboxUsageRow[],
  summary: HostSandboxUsageSummaryResponse,
): {
  total: number;
  available: boolean;
  sandboxTotal: string;
} {
  const reports = rows.flatMap((row) =>
    row.report === undefined ? [] : [row.report],
  );
  const total = reports.reduce(
    (sum, report) => sum + (report.settledAmountMc ?? 0),
    0,
  );
  const rowsReadable =
    (rows.length > 0 ||
      (summary.coverage === "complete" && summary.sandboxes.length === 0)) &&
    rows.every(
      (row) =>
        row.report?.settledAmountMc !== null &&
        row.report?.settledAmountMc !== undefined,
    );
  const hasAmount = rows.some(
    (row) =>
      row.report?.settledAmountMc !== null &&
      row.report?.settledAmountMc !== undefined,
  );
  const catchingUpWithAmount = summary.coverage === "partial" && hasAmount;
  const available =
    reports.length === summary.sandboxes.length &&
    (rowsReadable || catchingUpWithAmount);
  const sandboxTotal =
    rowsReadable || catchingUpWithAmount
      ? formatSandboxMillicredits(total)
      : "Unavailable";
  return { total, available, sandboxTotal };
}

function accountSummaryRows(
  summary: HostSandboxUsageSummaryResponse,
  sandboxes: readonly SandboxSummary[],
): readonly SandboxUsageRow[] {
  return summary.sandboxes.map((report) => ({
    sandboxId: report.sandboxId,
    name: sandboxes.find((sandbox) => sandbox.id === report.sandboxId)
      ?.displayName,
    report,
    selectable: true,
  }));
}

function modelHasCompleteCost(
  model: UsageSummaryResponse | null,
): model is UsageSummaryResponse {
  return (
    model !== null &&
    model.servedBy === "cloud" &&
    model.coverage.unpricedFactCount === 0 &&
    model.summary.usageCompletenessBreakdown.partial === 0 &&
    model.summary.usageCompletenessBreakdown.absent === 0
  );
}

function modelHasEstimatedRate(model: UsageSummaryResponse | null): boolean {
  return modelHasCompleteCost(model) && model.summary.totals.factCount > 0;
}

function modelCost(model: UsageSummaryResponse | null): string {
  if (!modelHasCompleteCost(model)) return "Unavailable";
  return `${formatUsd(model.summary.totals.knownCostUsd)}${modelHasEstimatedRate(model) ? "*" : ""}`;
}

function rosterHasSelection(
  selected: string,
  roster: { readonly sandboxId: string }[] | null,
): boolean {
  return (
    selected !== "all" &&
    roster !== null &&
    roster.some((sandbox) => sandbox.sandboxId === selected)
  );
}

function rosterRejectedSelection(
  selected: string,
  roster: { readonly sandboxId: string }[] | null,
  valid: boolean,
): boolean {
  return roster !== null && selected !== "all" && !valid;
}

function resourceNotOffered(
  all: HostSandboxResourcesResponse | undefined,
  selected: HostSandboxResourcesResponse | undefined,
): boolean {
  return (
    all?.coverage === "not-offered" || selected?.coverage === "not-offered"
  );
}

export function SandboxResourcesSummary(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly timezone: string;
}): ReactNode {
  const labelId = useId();
  const [selected, setSelected] = useState("all");
  // The sandbox summary reads none and mine as the caller's own payer.
  const owner =
    props.owner.kind === "none" ? { kind: "mine" as const } : props.owner;
  const all = useSandboxResourcesQuery({
    client: props.client,
    scope: { kind: "owner", owner },
    window: { kind: "calendar", days: props.windowDays },
    timezone: props.timezone,
    enabled: true,
  });
  const roster = all.data?.coverage === "complete" ? all.data.sandboxes : null;
  const validSelection = rosterHasSelection(selected, roster);
  if (rosterRejectedSelection(selected, roster, validSelection))
    setSelected("all");
  const one = useSandboxResourcesQuery({
    client: props.client,
    scope: { kind: "sandbox", sandboxId: selected },
    window: { kind: "calendar", days: props.windowDays },
    timezone: props.timezone,
    enabled: validSelection,
  });
  const active = validSelection ? selected : "all";
  const query = validSelection ? one : all;
  if (resourceNotOffered(all.data, query.data)) return null;
  const historical = historicalSelection(active, roster);
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ui-sm font-semibold">Sandbox resources</h3>
        <div className="flex items-center gap-2">
          <span id={labelId} className="text-ui-xs text-muted-foreground">
            Sandbox
          </span>
          <Select value={active} onValueChange={setSelected}>
            <SelectTrigger size="sm" aria-labelledby={labelId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All sandboxes</SelectItem>
              {(all.data?.sandboxes ?? []).map((sandbox) => (
                <SelectItem key={sandbox.sandboxId} value={sandbox.sandboxId}>
                  {sandbox.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {historical ? (
        <HistoricalSandboxDetails
          key={JSON.stringify([
            active,
            props.owner,
            props.windowDays,
            props.timezone,
          ])}
          roster={all}
          sandboxId={historical.sandboxId}
          label={historical.label}
          owner={props.owner}
        />
      ) : null}
      <ResourceCharts
        data={query.data ?? null}
        loading={query.isPending}
        unavailable={query.isError || query.data?.coverage === "unavailable"}
        retry={() => {
          void query.refetch();
        }}
        totals={active === "all"}
        layout="totals"
      />
    </section>
  );
}
