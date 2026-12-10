import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";

interface SandboxUsageSummaryProps {
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly model: UsageSummaryResponse | null;
  readonly loading?: boolean;
  readonly onSelect: ((sandboxId: string, name: string) => void) | null;
  readonly taskRows?: readonly SandboxSummary[] | null;
  readonly taskHosts?: TaskHostsView;
  readonly sandboxRows?: readonly SandboxSummary[];
  readonly showPartialCombined?: boolean;
}

export function SandboxUsageSummary(
  props: SandboxUsageSummaryProps,
): ReactNode {
  return props.taskRows === undefined ? (
    <AccountSandboxUsageSummary {...props} />
  ) : (
    <SandboxUsageSummaryContent {...props} sandboxes={[]} />
  );
}

function AccountSandboxUsageSummary(
  props: SandboxUsageSummaryProps,
): ReactNode {
  const sandboxes = useSandboxList().data?.sandboxes ?? [];
  return <SandboxUsageSummaryContent {...props} sandboxes={sandboxes} />;
}

function SandboxUsageSummaryContent(
  props: SandboxUsageSummaryProps & {
    readonly sandboxes: readonly SandboxSummary[];
  },
): ReactNode {
  const sandboxes = props.sandboxes;
  const summary =
    props.summary?.coverage === "unavailable" ? null : props.summary;
  if (summary === null && props.taskRows === undefined)
    return (
      <section className="space-y-2">
        <h3 className="text-ui-sm font-semibold">Sandboxes</h3>
        <SandboxUsageStatus loading={props.loading === true} unavailable />
      </section>
    );
  const rows = summaryRows(props, summary, sandboxes);
  const { total, complete, hasKnownAmount, sandboxTotal } = sandboxTotals(
    rows,
    summary,
    props.taskRows !== null,
  );
  const model = props.model;
  const partialKnown =
    props.showPartialCombined === true &&
    summary?.coverage === "partial" &&
    hasKnownAmount;
  return (
    <section className="space-y-2">
      <p className="text-title-md font-semibold">
        {props.loading
          ? "Loading…"
          : totalHeadline(model, total, complete, partialKnown)}
      </p>
      {modelHasCompleteCost(model) && model.summary.totals.factCount > 0 ? (
        <p className="text-ui-xs text-muted-foreground">
          * model usage if billed at full API rate
        </p>
      ) : null}
      <p className="text-ui-sm">
        Models ·{" "}
        {modelHasCompleteCost(model)
          ? `${formatUsd(model.summary.totals.knownCostUsd)}${model.summary.totals.factCount > 0 ? "*" : ""}`
          : "Unavailable"}
      </p>
      <h3 className="text-ui-sm font-semibold">
        Sandboxes · {props.loading ? "Loading…" : sandboxTotal}
      </h3>
      <SandboxUsageStatus
        loading={props.loading === true}
        unavailable={summary === null || props.taskRows === null}
      />
      <SandboxSummaryTable
        rows={rows}
        complete={complete}
        loading={props.loading === true}
        onSelect={props.onSelect}
      />
    </section>
  );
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
  readonly complete: boolean;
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
              complete={props.complete}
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
  readonly complete: boolean;
  readonly loading: boolean;
  readonly onSelect: SandboxUsageSummaryProps["onSelect"];
}): ReactNode {
  const { row, complete, onSelect } = props;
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
        {props.loading
          ? "Loading…"
          : formatCharge(report?.settledAmountMc, complete)}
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
  complete: boolean,
  partial: boolean,
): string {
  if (!modelHasCompleteCost(model) || (!complete && !partial))
    return "Total unavailable";
  const amount = `${formatUsd(model.summary.totals.knownCostUsd + sandboxTotal / 1000)}${model.summary.totals.factCount > 0 ? "*" : ""}`;
  return partial ? `Known subtotal · ${amount} (partial)` : amount;
}

function formatMinutes(value: number | null | undefined): string {
  return value === null || value === undefined
    ? "Unavailable"
    : formatSandboxUsageMinutes(value);
}

function formatCharge(
  value: number | null | undefined,
  complete: boolean,
): string {
  return value === null || value === undefined
    ? "Unavailable"
    : `${formatSandboxMillicredits(value)}${complete ? "" : " (partial)"}`;
}

function sandboxTotals(
  rows: readonly SummaryRow[],
  summary: HostSandboxUsageSummaryResponse | null,
  membershipKnown: boolean,
): {
  total: number;
  complete: boolean;
  hasKnownAmount: boolean;
  sandboxTotal: string;
} {
  const reports = rows.flatMap((row) =>
    row.report === undefined ? [] : [row.report],
  );
  const total = reports.reduce(
    (sum, report) => sum + (report.settledAmountMc ?? 0),
    0,
  );
  const complete =
    summary !== null &&
    summary.coverage === "complete" &&
    membershipKnown &&
    reports.length === summary.sandboxes.length &&
    rows.every(
      (row) =>
        row.report?.settledAmountMc !== null &&
        row.report?.settledAmountMc !== undefined,
    );
  const hasKnownAmount = rows.some(
    (row) =>
      row.report?.settledAmountMc !== null &&
      row.report?.settledAmountMc !== undefined,
  );
  let sandboxTotal = "Unavailable";
  if (complete) sandboxTotal = formatSandboxMillicredits(total);
  else if (hasKnownAmount)
    sandboxTotal = `${formatSandboxMillicredits(total)} known (partial)`;
  return { total, complete, hasKnownAmount, sandboxTotal };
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
