import { useMemo, useState, type ReactNode } from "react";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  HostSandboxResourcesResponse,
  HostSandboxUsageSummaryResponse,
  UsageOwnerScope,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { isMobileApp } from "@/lib/mobile-app";
import { useSandboxResourcesQuery } from "@/hooks/sandboxes/use-sandbox-resources-query";
import { HistoricalSandboxDetails } from "@/components/usage-analytics/historical-sandbox-details";
import {
  historicalSelection,
  type Selection,
} from "@/components/usage-analytics/historical-sandbox-target";
import { ResourceCharts } from "@/components/usage-analytics/resource-charts";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  readableSummary,
  useTaskSandboxView,
  type SandboxUsageRow,
} from "@/hooks/usage-analytics/use-task-sandbox-view";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";
import { cn } from "@/lib/utils";

interface SandboxUsageReportProps {
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly loading?: boolean;
}

interface AccountSandboxUsageProps extends SandboxUsageReportProps {
  readonly scope: "account";
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly timezone: string;
}

type OnSelectSandbox = (sandboxId: string, name: string) => void;

interface TaskSandboxUsageProps extends SandboxUsageReportProps {
  readonly scope: "task";
  readonly onSelect: OnSelectSandbox | null;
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
 * The account report leads with its total and draws the resources of the
 * sandbox picked from its list. A task's report draws only the sandbox list,
 * and nothing for a task no sandbox was charged to in the period. Neither
 * adds sandbox charges to model cost: a charge is billed, model cost is an
 * estimate.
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

/** How many of an account's sandboxes are drawn, and how many more a press adds. */
const ACCOUNT_SANDBOX_ROWS = 10;

function AccountSandboxUsage(
  props: AccountSandboxUsageProps & {
    readonly sandboxes: readonly SandboxSummary[];
  },
): ReactNode {
  const { client, owner, windowDays, timezone } = props;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [shown, setShown] = useState(ACCOUNT_SANDBOX_ROWS);
  // The installed mobile app draws no resource charts.
  const charted = !isMobileApp();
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
  if (summary === null)
    return (
      <section className="space-y-2">
        <SandboxChargesFigure total={null} />
        <SandboxUsageStatus loading={loading} unavailable />
      </section>
    );
  const rows = accountSummaryRows(
    summary,
    props.sandboxes,
    roster.data?.sandboxes ?? [],
  );
  const selectable = charted && roster.data?.coverage !== "not-offered";
  // A sandbox the period has no usage for is not in the list to select.
  const selected = selectable
    ? rows.find((row) => row.sandboxId === selectedId)
    : undefined;
  return (
    <div className="flex flex-col gap-5">
      <AccountSandboxCharges
        summary={summary}
        rows={rows}
        shown={shown}
        onShowMore={() => setShown(shown + ACCOUNT_SANDBOX_ROWS)}
        selectedId={selected?.sandboxId ?? null}
        onSelect={selectable ? (sandboxId) => setSelectedId(sandboxId) : null}
      />
      <SandboxNamesFailed
        rows={rows}
        failed={roster.data === undefined && roster.errorUpdatedAt > 0}
        retrying={roster.isFetching}
        onRetry={() => {
          void roster.refetch({ cancelRefetch: false });
        }}
      />
      {selectable && selected === undefined ? (
        <SelectSandboxPrompt rows={rows} />
      ) : null}
      {selected?.name === undefined ? null : (
        <SelectedSandboxResources
          client={client}
          owner={owner}
          windowDays={windowDays}
          timezone={timezone}
          sandboxId={selected.sandboxId}
          name={selected.name}
          roster={roster}
          rosterData={roster.data}
        />
      )}
    </div>
  );
}

function AccountSandboxCharges(props: {
  readonly summary: HostSandboxUsageSummaryResponse;
  readonly rows: readonly SandboxUsageRow[];
  readonly shown: number;
  readonly onShowMore: () => void;
  readonly selectedId: string | null;
  readonly onSelect: OnSelectSandbox | null;
}): ReactNode {
  const { summary, rows, shown } = props;
  // A destroyed sandbox can leave the account list while its charges remain,
  // so only the report itself says there was no usage.
  const empty = summary.coverage === "complete" && rows.length === 0;
  return (
    <section className="space-y-2">
      <SandboxChargesFigure total={empty ? null : sandboxTotal(summary)} />
      {empty ? (
        <p className="text-ui-sm text-muted-foreground">
          No sandbox usage in this period.
        </p>
      ) : null}
      {summary.coverage === "partial" ? <SandboxChargesCatchingUp /> : null}
      {rows.length === 0 ? null : (
        <SandboxSummaryTable
          rows={rows.slice(0, shown)}
          loading={false}
          selectedId={props.selectedId}
          onSelect={props.onSelect}
        />
      )}
      {shown < rows.length ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={props.onShowMore}
        >
          Show more
        </Button>
      ) : null}
    </section>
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
}): ReactNode {
  // A row with no name has no button to press.
  if (props.rows.every((row) => row.name === undefined)) return null;
  return (
    <p className="text-ui-sm text-muted-foreground">
      Select a sandbox to see its CPU, memory and disk.
    </p>
  );
}

/** The sandbox summary reads none and mine as the caller's own payer. */
function resourcesOwner(
  owner: UsageOwnerScope,
): Exclude<UsageOwnerScope, { kind: "none" }> {
  return owner.kind === "none" ? { kind: "mine" } : owner;
}

function SandboxChargesFigure(props: {
  readonly total: string | null;
}): ReactNode {
  return (
    <div>
      <h3 className="text-ui-xs text-muted-foreground">Sandbox charges</h3>
      {props.total === null ? null : (
        <p className="text-title-md font-semibold tabular-nums">
          {props.total}
        </p>
      )}
    </div>
  );
}

function SelectedSandboxResources(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly timezone: string;
  readonly sandboxId: string;
  readonly name: string;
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
    <section className="space-y-3">
      <h3 className="text-ui-sm font-semibold">{props.name}</h3>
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
  readonly onSelect: OnSelectSandbox | null;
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
          selectedId={null}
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
  /** The row whose resources are drawn under the list, if any. */
  readonly selectedId: string | null;
  readonly onSelect: OnSelectSandbox | null;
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
              selected={row.sandboxId === props.selectedId}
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
  readonly selected: boolean;
  readonly onSelect: OnSelectSandbox | null;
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
        aria-current={props.selected ? "true" : undefined}
        onClick={() => onSelect(row.sandboxId, name)}
      >
        {name}
      </button>
    );
  }
  return (
    <tr className={cn("border-t", props.selected && "bg-foreground/5")}>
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

/** The period's charges, once at least one is known while others catch up. */
function sandboxTotal(summary: HostSandboxUsageSummaryResponse): string {
  const settled = summary.sandboxes.flatMap((report) =>
    report.settledAmountMc === null ? [] : [report.settledAmountMc],
  );
  const known =
    summary.coverage === "partial"
      ? settled.length > 0
      : settled.length === summary.sandboxes.length;
  return formatCharge(
    known ? settled.reduce((sum, amount) => sum + amount, 0) : null,
  );
}

/** The report's sandboxes, largest charge first and unknown charges last. */
function accountSummaryRows(
  summary: HostSandboxUsageSummaryResponse,
  sandboxes: readonly SandboxSummary[],
  roster: HostSandboxResourcesResponse["sandboxes"],
): readonly SandboxUsageRow[] {
  return [...summary.sandboxes].sort(byCharge).map((report) => ({
    sandboxId: report.sandboxId,
    name:
      sandboxes.find((sandbox) => sandbox.id === report.sandboxId)
        ?.displayName ?? rosterName(roster, report.sandboxId),
    report,
    selectable: true,
  }));
}

function byCharge(
  left: HostSandboxUsageSummaryResponse["sandboxes"][number],
  right: HostSandboxUsageSummaryResponse["sandboxes"][number],
): number {
  const leftMc = left.settledAmountMc;
  const rightMc = right.settledAmountMc;
  if (leftMc === null || rightMc === null)
    return Number(leftMc === null) - Number(rightMc === null);
  return rightMc - leftMc;
}

function rosterName(
  roster: HostSandboxResourcesResponse["sandboxes"],
  sandboxId: string,
): string | undefined {
  const label = roster.find((row) => row.sandboxId === sandboxId)?.label;
  return label === undefined || label.trim() === "" ? undefined : label;
}
