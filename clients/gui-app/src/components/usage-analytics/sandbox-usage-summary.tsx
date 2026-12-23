import {
  useId,
  useImperativeHandle,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from "react";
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
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";

type SandboxUsageSummaryProps = (
  | { readonly scope: "account" }
  | { readonly scope: "task"; readonly allowEmptyList: boolean }
) & {
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly model: UsageSummaryResponse | null;
  readonly loading?: boolean;
  readonly onSelect: ((sandboxId: string, name: string) => void) | null;
  readonly taskRows?: readonly SandboxSummary[] | null;
  readonly taskHosts?: TaskHostsView;
  readonly sandboxRows?: readonly SandboxSummary[];
};

export function SandboxUsageSummary(
  props: SandboxUsageSummaryProps,
): ReactNode {
  return props.taskRows === undefined ? (
    <ReportSandboxUsageSummary {...props} />
  ) : (
    <SandboxUsageSummaryContent
      {...props}
      confirmedEmptyList={props.sandboxRows?.length === 0}
    />
  );
}

const NO_ROWS: readonly SandboxSummary[] = [];

// Account Usage and tasks without navigation both resolve names from the list.
function ReportSandboxUsageSummary(props: SandboxUsageSummaryProps): ReactNode {
  const list = useSandboxList();
  const data = list.data;
  const rows = useMemo(
    () =>
      data === undefined || data === null ? undefined : listedSandboxRows(data),
    [data],
  );
  const confirmedEmptyList =
    list.isSuccess && !list.isFetching && !list.isStale && rows?.length === 0;
  return (
    <SandboxUsageSummaryContent
      {...props}
      sandboxRows={rows ?? NO_ROWS}
      confirmedEmptyList={confirmedEmptyList}
    />
  );
}

type SandboxUsageSummaryContentProps = SandboxUsageSummaryProps & {
  readonly confirmedEmptyList: boolean;
};

function hasNoSandboxUsage(props: SandboxUsageSummaryContentProps): boolean {
  // A destroyed sandbox can leave the account list while its charges remain.
  return (
    !props.loading &&
    (props.summary?.sandboxes.length ?? 0) === 0 &&
    (props.summary?.coverage === "complete" ||
      (props.scope === "task" &&
        props.allowEmptyList &&
        props.confirmedEmptyList))
  );
}

function SandboxUsageSummaryContent(
  props: SandboxUsageSummaryContentProps,
): ReactNode {
  const sandboxes = props.sandboxRows ?? [];
  const summary =
    props.summary?.coverage === "unavailable" ? null : props.summary;
  const empty = hasNoSandboxUsage(props);
  const emptyStatus = (
    <p className="text-ui-sm text-muted-foreground">
      No sandbox usage in this period.
    </p>
  );
  if (summary === null && props.taskRows === undefined)
    return (
      <section className="space-y-2">
        <h3 className="text-ui-sm font-semibold">Sandboxes</h3>
        {empty ? (
          emptyStatus
        ) : (
          <SandboxUsageStatus loading={props.loading === true} unavailable />
        )}
      </section>
    );
  const rows = summaryRows(props, summary, sandboxes);
  const { total, available, sandboxTotal } = sandboxTotals(
    rows,
    summary,
    props.taskRows !== null,
  );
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
        emptyStatus
      ) : (
        <SandboxUsageStatus
          loading={props.loading === true}
          unavailable={summary === null || props.taskRows === null}
        />
      )}
      {!empty && summary?.coverage === "partial" ? (
        <p className="text-ui-sm text-muted-foreground">
          Sandbox charges are still catching up.
        </p>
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
  readonly rows: readonly SummaryRow[];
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
  readonly row: SummaryRow;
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

interface SummaryRow {
  readonly sandboxId: string;
  readonly name: string | undefined;
  readonly report:
    | HostSandboxUsageSummaryResponse["sandboxes"][number]
    | undefined;
  readonly selectable: boolean;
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
  rows: readonly SummaryRow[],
  summary: HostSandboxUsageSummaryResponse | null,
  membershipKnown: boolean,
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
    summary !== null &&
    membershipKnown &&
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
  const catchingUpWithAmount = summary?.coverage === "partial" && hasAmount;
  const available =
    summary !== null &&
    reports.length === summary.sandboxes.length &&
    (rowsReadable || catchingUpWithAmount);
  const sandboxTotal =
    rowsReadable || catchingUpWithAmount
      ? formatSandboxMillicredits(total)
      : "Unavailable";
  return { total, available, sandboxTotal };
}

function summaryRows(
  props: SandboxUsageSummaryProps,
  summary: HostSandboxUsageSummaryResponse | null,
  sandboxes: readonly SandboxSummary[],
): SummaryRow[] {
  if (props.taskRows === undefined) {
    return (summary?.sandboxes ?? []).map((report) => ({
      sandboxId: report.sandboxId,
      name: sandboxes.find((sandbox) => sandbox.id === report.sandboxId)
        ?.displayName,
      report,
      selectable: true,
    }));
  }
  if (props.taskRows === null) return [];
  if (props.taskHosts?.kind === "none" && props.taskHosts.resolved === true)
    return [];
  const current = props.taskRows;
  const hostIds = new Set(
    props.taskHosts?.kind === "hosts"
      ? props.taskHosts.hosts.map((host) => host.hostId)
      : [],
  );
  const allSandboxes = props.sandboxRows ?? current;
  const sandboxesById = new Map(
    [...allSandboxes].reverse().map((sandbox) => [sandbox.id, sandbox]),
  );
  const currentIds = new Set(current.map((sandbox) => sandbox.id));
  const reports = (summary?.sandboxes ?? []).filter((report) => {
    const sandbox = sandboxesById.get(report.sandboxId);
    return (
      props.taskHosts === undefined ||
      sandbox === undefined ||
      hostIds.has(sandbox.hostId)
    );
  });
  const reportsBySandbox = new Map(
    [...reports].reverse().map((report) => [report.sandboxId, report]),
  );
  const result: SummaryRow[] = current.map((sandbox) => ({
    sandboxId: sandbox.id,
    name: sandbox.displayName,
    report: reportsBySandbox.get(sandbox.id),
    selectable: true,
  }));
  for (const report of reports) {
    if (!currentIds.has(report.sandboxId)) {
      result.push({
        sandboxId: report.sandboxId,
        name: sandboxesById.get(report.sandboxId)?.displayName,
        report,
        selectable: false,
      });
    }
  }
  return result;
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
  /** Another Retry on the page reads this again too, through `retryRef`. */
  readonly pageRetries: boolean;
  /** Reads the charts again if they failed. */
  readonly retryRef: Ref<() => void>;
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
  const unavailable = query.isError || query.data?.coverage === "unavailable";
  const { retryRef } = props;
  useImperativeHandle(retryRef, () => () => {
    if (unavailable) void query.refetch();
  });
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
        unavailable={unavailable}
        retry={
          props.pageRetries
            ? null
            : () => {
                void query.refetch();
              }
        }
        totals={active === "all"}
        layout="totals"
      />
    </section>
  );
}
