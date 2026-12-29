import { queryOptions, useQuery } from "@tanstack/react-query";
import { isMobileApp } from "@/lib/mobile-app";
import { useHostBinding } from "@/lib/host";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useSandboxResourcesQuery } from "@/hooks/sandboxes/use-sandbox-resources-query";
import { ResourceCharts } from "@/components/usage-analytics/resource-charts";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { useSandboxReadsEnabled } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxQueryKeys } from "@/lib/query-keys";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { type ResourcesProjectionPayload } from "@traycer-clients/shared/host-transport/resources-stream-client";
import { acquireSharedGlobalResourceStream } from "@/stores/resources/shared-global-resource-stream";
import {
  areResourcesSuspended,
  subscribeResourcesSuspension,
} from "@/stores/resources/resources-window-suspension";
import { STAGE_DEFAULT_IDLE_MINUTES } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxIdleTag,
  sandboxShapeTags,
} from "@/lib/sandboxes/sandbox-status-row";
import { sandboxRowStateWord } from "@traycer/protocol/host/host-status";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { type TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import {
  useTaskSandboxRows,
  type TaskSandboxRows,
} from "@/hooks/sandboxes/use-task-sandbox-rows";
import { useSandboxCost } from "@/hooks/sandboxes/use-sandbox-cost-query";
import { useSandboxGuestReading } from "@/hooks/sandboxes/use-sandbox-guest-reading";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";
import { useSampledNow } from "@/lib/relative-time";
import { UsageDailyChart } from "@/components/usage-analytics/usage-daily-chart";
import { buildUsageSeriesScale } from "@/lib/usage-analytics/usage-series-scale";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { formatCpuPercent } from "@/lib/resources/format-resource-usage";
import { formatMemoryBytesOrUnavailable } from "@/lib/resources/memory-metric";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";
import type {
  GuestResourceSnapshotWire,
  OwnerResourceSnapshotWireV15,
  ResourceOwnerKindWireV14,
} from "@traycer/protocol/host/resources/subscribe";
import {
  openSandboxUsage,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";
import {
  CHAT_TITLE_KIND_LABELS,
  type ChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { displayTitle } from "@/lib/display-title";

interface SandboxUsageDetailProps {
  readonly epicId: string;
  readonly sandboxId: string;
  readonly lifetimeAwakeMinutes?: number | null;
  readonly dailyCharges?: SandboxDailyCharges | null;
  readonly reportLoading?: boolean;
  readonly taskData?: TaskSandboxRows;
}

export function SandboxUsageDetail(props: SandboxUsageDetailProps): ReactNode {
  return props.taskData === undefined ? (
    <StandaloneSandboxUsageDetail {...props} />
  ) : (
    <SandboxUsageDetailContent {...props} taskData={props.taskData} />
  );
}

function StandaloneSandboxUsageDetail(
  props: SandboxUsageDetailProps,
): ReactNode {
  const taskData = useTaskSandboxRows(props.epicId);
  return <SandboxUsageDetailContent {...props} taskData={taskData} />;
}

function SandboxUsageDetailContent(
  props: SandboxUsageDetailProps & { readonly taskData: TaskSandboxRows },
): ReactNode {
  const {
    hosts,
    taskRows,
    selected,
    hint,
    reportingAllowed,
    retrySelected,
    retryingSelected,
  } = useSandboxDetailView(props.epicId, props.sandboxId, props.taskData);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 @lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        {/* Stacked, the numbers for the chosen sandbox come first and the
            list to switch from follows them. */}
        <aside className="order-last min-w-0 space-y-2 @lg:order-none">
          <h3 className="text-ui-sm font-semibold">Sandboxes in this task</h3>
          {hosts.kind !== "hosts" &&
          !(hosts.kind === "none" && hosts.resolved === true) ? (
            <p className="text-ui-xs text-muted-foreground">Unavailable</p>
          ) : null}
          {taskRows.map((row) => (
            <Button
              key={row.id}
              type="button"
              variant={row.id === props.sandboxId ? "secondary" : "ghost"}
              size="sm"
              className="w-full justify-start"
              onClick={() =>
                openSandboxUsage(props.epicId, row.id, row.displayName)
              }
            >
              <span className="min-w-0 truncate">{row.displayName}</span>
              <span className="ml-auto shrink-0 text-muted-foreground">
                {sandboxRowStateWord(row)}
              </span>
            </Button>
          ))}
        </aside>
        {selected === null ? (
          <div>
            <h3 className="text-ui-sm font-semibold">{hint ?? "Sandbox"}</h3>
            <p className="text-ui-sm text-muted-foreground">
              Sandbox information unavailable.
            </p>
            {retrySelected === null ? null : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={retrySelected}
                disabled={retryingSelected}
                aria-busy={retryingSelected}
              >
                {retryingSelected ? (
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
        ) : (
          <SelectedSandbox
            key={selected.id}
            summary={selected}
            epicId={props.epicId}
            reportLoading={
              reportingAllowed ? props.reportLoading === true : false
            }
            lifetimeAwakeMinutes={
              reportingAllowed ? (props.lifetimeAwakeMinutes ?? null) : null
            }
            dailyCharges={
              reportingAllowed ? (props.dailyCharges ?? null) : null
            }
          />
        )}
      </div>
    </div>
  );
}

interface SandboxDetailView {
  readonly hosts: TaskHostsView;
  readonly taskRows: readonly SandboxSummary[];
  readonly selected: SandboxSummary | null;
  readonly hint: string | null;
  readonly reportingAllowed: boolean;
  readonly retrySelected: (() => void) | null;
  readonly retryingSelected: boolean;
}

function useSandboxDetailView(
  epicId: string,
  sandboxId: string,
  taskData: TaskSandboxRows,
): SandboxDetailView {
  const { hosts, rows, taskRows, listResolved, listError, membershipResolved } =
    taskData;
  const enabled = useSandboxReadsEnabled();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const selectedRead = useSelectedSandbox(sandboxId, rows);
  const authorizedSelection = selectedRead.summary;
  // An errored list can retain newer lifecycle evidence than the detail read.
  // Withhold the selection until the list succeeds again. Destroyed rows have
  // no live detail or task reporting even when GET /api/sandboxes/:id returns them.
  const currentSelection =
    listError || authorizedSelection?.state === "destroyed"
      ? null
      : authorizedSelection;
  const hint = useSandboxUsageNavigation((state) =>
    enabled &&
    userId !== null &&
    state.request?.viewerId === userId &&
    state.request.sandboxId === sandboxId
      ? state.request.name
      : null,
  );
  const origin = useSandboxUsageNavigation((state) =>
    enabled &&
    userId !== null &&
    state.request?.viewerId === userId &&
    state.request.sandboxId === sandboxId
      ? state.request.origin
      : undefined,
  );
  const listed = rows.some((row) => row.id === sandboxId);
  const taskHost =
    hosts.kind === "hosts" && currentSelection !== null
      ? hosts.hosts.find((row) => row.hostId === currentSelection.hostId)
      : undefined;
  const createdByTask =
    membershipResolved &&
    currentSelection !== null &&
    currentSelection.createdByTaskId === epicId;
  const selected = useBoundSandboxSelection({
    currentSelection,
    taskHost,
    createdByTask,
    listed,
    listResolved,
    origin,
  });
  return {
    hosts,
    taskRows,
    selected,
    hint,
    retrySelected: selectedRead.retry,
    retryingSelected: selectedRead.retrying,
    reportingAllowed:
      selected !== null &&
      !taskHostEnded(taskHost) &&
      (taskHost !== undefined || createdByTask),
  };
}

function useBoundSandboxSelection(input: {
  readonly currentSelection: SandboxSummary | null;
  readonly taskHost: TaskHostRow | undefined;
  readonly createdByTask: boolean;
  readonly listed: boolean;
  readonly listResolved: boolean;
  readonly origin: "card" | "task" | undefined;
}): SandboxSummary | null {
  const [wasTaskBound, setWasTaskBound] = useState(false);
  const [wasListed, setWasListed] = useState(false);
  const [omission, setOmission] = useState(false);
  const taskBound = input.taskHost !== undefined || input.createdByTask;
  if (taskBound && !wasTaskBound) setWasTaskBound(true);
  if (input.listed && !wasListed) setWasListed(true);
  const currentOmission = wasListed && !input.listed;
  if (input.listResolved && currentOmission !== omission)
    setOmission(currentOmission);
  const listOmitted = input.listResolved ? currentOmission : omission;
  const ended = taskHostEnded(input.taskHost);
  const allowed = taskBound || (input.origin === "card" && !wasTaskBound);
  return allowed && !ended && !listOmitted ? input.currentSelection : null;
}

function taskHostEnded(host: TaskHostRow | undefined): boolean {
  return host !== undefined && host.sandboxEnd !== null;
}

class SandboxDetailNetworkError extends Error {}

function useSelectedSandbox(
  sandboxId: string,
  rows: readonly SandboxSummary[],
): {
  readonly summary: SandboxSummary | null;
  readonly retry: (() => void) | null;
  readonly retrying: boolean;
} {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const enabled = useSandboxReadsEnabled();
  const [retryingFor, setRetryingFor] = useState<{
    readonly auth: typeof auth;
    readonly userId: string | null;
    readonly sandboxId: string;
  } | null>(null);
  const allowed = enabled && auth !== null && userId !== null;
  const selectedQuery = useQuery(
    queryOptions({
      queryKey: sandboxQueryKeys.detail(auth, userId, sandboxId),
      meta: signInReadMeta(userId, null),
      enabled: allowed,
      retry: false,
      queryFn: async () => {
        if (auth === null) return null;
        const result = await auth.getSandbox(sandboxId);
        if (result.kind === "network-error")
          throw new SandboxDetailNetworkError(
            "Sandbox information unavailable",
          );
        return result.kind === "ok" ? result.sandbox : null;
      },
    }),
  );
  const authorizedSelection =
    !allowed || selectedQuery.isFetching || selectedQuery.isError
      ? null
      : (selectedQuery.data ?? null);
  const listedSelection = rows.find((row) => row.id === sandboxId);
  const retrying =
    retryingFor !== null &&
    retryingFor.auth === auth &&
    retryingFor.userId === userId &&
    retryingFor.sandboxId === sandboxId;
  const retry =
    allowed &&
    (retrying || selectedQuery.error instanceof SandboxDetailNetworkError)
      ? () => {
          const attempt = { auth, userId, sandboxId };
          setRetryingFor(attempt);
          void selectedQuery.refetch({ cancelRefetch: false }).finally(() => {
            setRetryingFor((current) => (current === attempt ? null : current));
          });
        }
      : null;
  return {
    summary: reconcileSandboxSelection(authorizedSelection, listedSelection),
    retry,
    retrying: retrying || selectedQuery.isFetching,
  };
}

function reconcileSandboxSelection(
  authorized: SandboxSummary | null,
  listed: SandboxSummary | undefined,
): SandboxSummary | null {
  if (authorized === null || listed === undefined) return authorized;
  if (listed.hostId !== authorized.hostId) return null;
  if (listed.lastTransitionAt > authorized.lastTransitionAt) return listed;
  if (listed.lastTransitionAt < authorized.lastTransitionAt) return authorized;
  return listed.state === authorized.state ? listed : null;
}

interface SelectedSandboxProps {
  readonly summary: SandboxSummary;
  readonly epicId: string;
  readonly lifetimeAwakeMinutes: number | null;
  readonly dailyCharges: SandboxDailyCharges | null;
  readonly reportLoading: boolean;
}

function SelectedSandbox(props: SelectedSandboxProps): ReactNode {
  return props.summary.state === "awake" ? (
    <AwakeSelectedSandbox {...props} />
  ) : (
    <SelectedSandboxContent {...props} binding={null} />
  );
}

function AwakeSelectedSandbox(props: SelectedSandboxProps): ReactNode {
  const binding = useSurfaceHostStreamBinding(props.summary.hostId);
  return <SelectedSandboxContent {...props} binding={binding} />;
}

function SelectedSandboxContent(
  props: SelectedSandboxProps & {
    readonly binding: StreamRuntimeBinding | null;
  },
): ReactNode {
  const { summary } = props;
  const cost = useSandboxCost(summary, true);
  const idleTag = sandboxIdleTag(
    summary,
    summary.idleMinutes ?? STAGE_DEFAULT_IDLE_MINUTES,
  );
  let lifetimeAwake = "Unavailable";
  if (props.reportLoading) lifetimeAwake = "Loading…";
  else if (props.lifetimeAwakeMinutes !== null)
    lifetimeAwake = formatSandboxUsageMinutes(props.lifetimeAwakeMinutes);
  return (
    <section className="min-w-0 space-y-4">
      <div>
        <h3 className="text-ui-sm font-semibold">{summary.displayName}</h3>
        <p className="text-ui-xs text-muted-foreground">
          {[summary.state, ...sandboxShapeTags(summary)].join(" · ")}
        </p>
        {idleTag === null ? null : (
          <p className="text-ui-xs text-muted-foreground">{idleTag}</p>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2 text-ui-sm">
        {summary.state === "awake" ? (
          <SelectedGuestMetrics
            hostId={summary.hostId}
            binding={props.binding}
          />
        ) : (
          <GuestMetricValues guest={null} />
        )}
        <div>
          <span className="block text-muted-foreground">Awake</span>
          {summary.state === "awake" ? (
            <CurrentAwakeDuration since={summary.lastTransitionAt} />
          ) : (
            "Unavailable"
          )}
        </div>
      </div>
      {isMobileApp() ? null : <SandboxResources sandboxId={summary.id} />}
      {summary.state === "awake" ? (
        <SandboxProcesses
          hostId={summary.hostId}
          epicId={props.epicId}
          binding={props.binding}
        />
      ) : (
        <p className="text-ui-sm text-muted-foreground">
          {summary.state === "suspended" || summary.state === "stopped"
            ? "Not running"
            : "Running processes unavailable."}
        </p>
      )}
      <section className="space-y-2">
        <h4 className="text-ui-sm font-semibold">Cost</h4>
        <div className="text-ui-sm">
          Total awake time
          <br />
          <span role={props.reportLoading ? "status" : undefined}>
            {lifetimeAwake}
          </span>
        </div>
        {cost.data === null || cost.data === undefined || cost.isError ? (
          <p className="text-ui-sm text-muted-foreground">Cost unavailable.</p>
        ) : (
          <div className="flex flex-wrap gap-4 text-ui-sm">
            <div>
              Estimated today
              <br />
              {formatSandboxMillicredits(cost.data.todayMillicredits)}
            </div>
            <div>
              Charged since{" "}
              {new Date(cost.data.charged.sinceCreatedAt).toLocaleDateString()}
              <br />
              {formatSandboxMillicredits(
                cost.data.charged.computeMillicredits +
                  cost.data.charged.storageMillicredits,
              )}
            </div>
            <div>
              Current rate
              <br />
              {`${formatSandboxMillicredits(cost.data.currentRateMillicreditsPerHour)} an hour`}
            </div>
          </div>
        )}
        <SandboxDailyChargeChart
          charges={props.dailyCharges}
          loading={props.reportLoading}
        />
      </section>
    </section>
  );
}

function SandboxResources(props: { readonly sandboxId: string }): ReactNode {
  const client = useEpicSessionHostClient();
  const [hours, setHours] = useState(24);
  const query = useSandboxResourcesQuery({
    client,
    scope: { kind: "sandbox", sandboxId: props.sandboxId },
    window: { kind: "hours", hours },
    timezone: getViewerTimeZone(),
    enabled: true,
  });
  if (query.data?.coverage === "not-offered") return null;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-ui-sm font-semibold">Resources</h4>
        <div
          role="group"
          aria-label="Range"
          className="inline-flex overflow-hidden rounded-lg border"
        >
          {[
            [6, "6h"],
            [24, "24h"],
            [168, "7d"],
            [720, "30d"],
          ].map(([value, label]) => (
            <div key={value} className="border-l first:border-l-0">
              <Button
                type="button"
                size="sm"
                variant={hours === value ? "secondary" : "ghost"}
                aria-pressed={hours === value}
                onClick={() => {
                  if (typeof value === "number") {
                    setHours(value);
                  }
                }}
              >
                {label}
              </Button>
            </div>
          ))}
        </div>
      </div>
      <ResourceCharts
        data={query.data ?? null}
        loading={query.isPending}
        unavailable={query.isError || query.data?.coverage === "unavailable"}
        retry={() => {
          void query.refetch();
        }}
        layout="detail"
      />
    </section>
  );
}

function CurrentAwakeDuration(props: { readonly since: number }): ReactNode {
  const now = useSampledNow();
  return formatSandboxUsageMinutes(
    Math.floor(Math.max(0, now - props.since) / 60_000),
  );
}

function SelectedGuestMetrics(props: {
  readonly hostId: string;
  readonly binding: StreamRuntimeBinding | null;
}): ReactNode {
  const instance =
    props.binding?.hostId === props.hostId
      ? props.binding.wsStreamClient.instanceId
      : null;
  const reading = useSandboxGuestReading(props.hostId, true, instance);
  return <GuestMetricValues guest={reading?.guest ?? null} />;
}

function GuestMetricValues(props: {
  readonly guest: GuestResourceSnapshotWire | null;
}): ReactNode {
  const guest = props.guest;
  return (
    <>
      <div>
        <span className="block text-muted-foreground">CPU</span>
        {guest?.cpuPercent === null || guest?.cpuPercent === undefined
          ? "Unavailable"
          : formatCpuPercent(guest.cpuPercent)}
      </div>
      <div>
        <span className="block text-muted-foreground">Memory</span>
        {formatMemoryBytesOrUnavailable(guest?.memoryUsedBytes ?? null)}
      </div>
    </>
  );
}

export interface SandboxDailyCharges {
  readonly coverage: "complete" | "partial";
  readonly days:
    | readonly {
        readonly date: string;
        readonly settledAmountMc: number;
      }[]
    | null;
  readonly windowDays: number;
  readonly timezone: string;
  readonly fromAtMs: number;
  readonly toAtMs: number;
}

const SANDBOX_CHART_SCALE = buildUsageSeriesScale(["Sandbox"]);

function SandboxDailyChargeChart(props: {
  readonly charges: SandboxDailyCharges | null;
  readonly loading: boolean;
}): ReactNode {
  const charges = props.charges;
  if (props.loading)
    return (
      <div>
        <h4 className="text-ui-sm font-semibold">Daily sandbox cost</h4>
        <p role="status" className="text-ui-sm text-muted-foreground">
          Loading…
        </p>
      </div>
    );
  if (
    charges === null ||
    charges.days === null ||
    charges.toAtMs <= charges.fromAtMs ||
    !Number.isFinite(new Date(charges.fromAtMs).getTime()) ||
    !Number.isFinite(new Date(charges.toAtMs - 1).getTime())
  )
    return (
      <div>
        <h4 className="text-ui-sm font-semibold">Daily sandbox cost</h4>
        {charges?.coverage === "partial" ? (
          <p className="text-ui-sm text-muted-foreground">
            Sandbox charges are still catching up.
          </p>
        ) : null}
        <p className="text-ui-sm text-muted-foreground">Unavailable</p>
      </div>
    );
  const amounts = new Map(
    charges.days.map((day) => [day.date, day.settledAmountMc]),
  );
  const timezone = charges.timezone;
  const firstDay = lastNCalendarDays(1, timezone, charges.fromAtMs)[0];
  const lastDay = lastNCalendarDays(1, timezone, charges.toAtMs - 1)[0];
  const dayCount =
    (Date.parse(lastDay) - Date.parse(firstDay)) / 86_400_000 + 1;
  if (
    !Number.isSafeInteger(dayCount) ||
    dayCount < 1 ||
    dayCount > charges.windowDays + 2
  )
    return (
      <div>
        <h4 className="text-ui-sm font-semibold">Daily sandbox cost</h4>
        <p className="text-ui-sm text-muted-foreground">Unavailable</p>
      </div>
    );
  const dates = lastNCalendarDays(dayCount, timezone, charges.toAtMs - 1);
  const columns = dates.map((day) => {
    const amount = amounts.get(day);
    if (amount === undefined && charges.coverage === "partial")
      return { day, total: 0, segments: [] };
    const total = (amount ?? 0) / 1000;
    return { day, total, segments: [{ seriesKey: "Sandbox", value: total }] };
  });
  return (
    <section className="space-y-2">
      <h4 className="text-ui-sm font-semibold">Daily sandbox cost</h4>
      {charges.coverage === "partial" ? (
        <p className="text-ui-sm text-muted-foreground">
          Sandbox charges are still catching up.
        </p>
      ) : null}
      <UsageDailyChart
        columns={columns}
        scale={SANDBOX_CHART_SCALE}
        metric="cost"
        groupBy="sandbox"
        missingAsGap={charges.coverage === "partial"}
        formatValue={(value) =>
          formatSandboxMillicredits(Math.round(value * 1000))
        }
      />
    </section>
  );
}

function SandboxProcesses(props: {
  readonly hostId: string;
  readonly epicId: string;
  readonly binding: StreamRuntimeBinding | null;
}): ReactNode {
  const binding = props.binding;
  if (binding === null || binding.hostId !== props.hostId)
    return (
      <p className="text-ui-sm text-muted-foreground">
        Running processes unavailable.
      </p>
    );
  return (
    <SandboxProcessStream
      key={binding.wsStreamClient.instanceId}
      binding={binding}
      epicId={props.epicId}
    />
  );
}

function SandboxProcessStream(props: {
  readonly binding: StreamRuntimeBinding;
  readonly epicId: string;
}): ReactNode {
  const { binding } = props;
  const [projection, setProjection] =
    useState<ResourcesProjectionPayload | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [incompatible, setIncompatible] = useState(false);
  const [reprobe, setReprobe] = useState(0);
  // Holds no stream while the window's resources streams are suspended; the
  // last projection stays on screen until the resumed stream's snapshot.
  const suspended = useSyncExternalStore(
    subscribeResourcesSuspension,
    areResourcesSuspended,
  );
  useEffect(() => {
    if (suspended) return;
    let closed = false;
    let unsupported = false;
    let terminal = false;
    let pending = false;
    const hostId = binding.hostId;
    let version =
      hostId === null
        ? null
        : (readHostDirectoryEntry(hostId)?.version ?? null);
    let attemptedVersion = version;
    const retry = () => {
      if (closed || !unsupported || !terminal || pending) return;
      pending = true;
      attemptedVersion = version;
      setIncompatible(false);
      setUnavailable(false);
      setProjection(null);
      setReprobe((value) => value + 1);
    };
    const stopRecovery =
      binding.wsStreamClient.subscribeAvailabilityRecovered(retry);
    const stopHostUpdates =
      hostId === null
        ? () => {}
        : subscribeHostRowChanged(hostId, () => {
            const next = readHostDirectoryEntry(hostId)?.version ?? null;
            if (next === null || next === version) return;
            version = next;
            if (version !== attemptedVersion) retry();
          });
    const timeout = setTimeout(() => {
      if (!closed) setUnavailable(true);
    }, 10_000);
    const stream = acquireSharedGlobalResourceStream(
      binding.wsStreamClient,
      binding.hostId,
      {
        onSnapshot: (value) => {
          if (!closed) {
            clearTimeout(timeout);
            setProjection(value);
            if (!unsupported) setUnavailable(false);
          }
        },
        onUpdate: (value) => {
          if (!closed) {
            clearTimeout(timeout);
            setProjection(value);
            if (!unsupported) setUnavailable(false);
          }
        },
        onConnectionStatus: (status) => {
          if (closed) return;
          terminal = status === "closed";
          if (status === "closed" || status === "reconnecting") {
            setProjection(null);
            setUnavailable(true);
          }
          if (terminal && version !== attemptedVersion) retry();
        },
        onScopeSupport: (support) => {
          unsupported = support === "unsupported";
          if (!closed) {
            setIncompatible(unsupported);
            if (unsupported && terminal && version !== attemptedVersion)
              retry();
          }
        },
      },
    );
    stream.setDemand("interactive");
    return () => {
      closed = true;
      clearTimeout(timeout);
      stopRecovery();
      stopHostUpdates();
      stream.close();
    };
  }, [binding, reprobe, suspended]);
  if (incompatible)
    return (
      <p className="text-ui-sm text-muted-foreground">
        This sandbox runs an older version of Traycer, so what is running on it
        can't be shown.
      </p>
    );
  if (unavailable)
    return (
      <p className="text-ui-sm text-muted-foreground">
        Running processes unavailable.
      </p>
    );
  if (projection === null)
    return (
      <p className="text-ui-sm text-muted-foreground">
        Loading running processes…
      </p>
    );
  return (
    <section className="space-y-2">
      <h4 className="text-ui-sm font-semibold">Your running processes</h4>
      <p className="text-ui-xs text-muted-foreground">
        One-off commands aren't included.
      </p>
      {projection.owners.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">
          No tracked processes.
        </p>
      ) : (
        projection.owners.map((row) => (
          <SandboxProcessOwner
            key={`${row.owner.epicId}:${row.owner.kind}:${row.owner.ownerId}`}
            row={row}
            epicId={props.epicId}
          />
        ))
      )}
    </section>
  );
}

function SandboxProcessOwner(props: {
  readonly row: OwnerResourceSnapshotWireV15;
  readonly epicId: string;
}): ReactNode {
  const { row, epicId } = props;
  const title = useMaybeEpicStore(
    (state) =>
      row.owner.epicId === epicId &&
      row.owner.kind === "chat" &&
      Object.hasOwn(state.chats.byId, row.owner.ownerId)
        ? state.chats.byId[row.owner.ownerId].title
        : null,
    null,
  );
  // Read only for a chat of the task this store holds, as the title is.
  const chatKind = useChatTitleKind(
    row.owner.epicId === epicId && row.owner.kind === "chat"
      ? row.owner.ownerId
      : null,
  );
  return (
    <div className="space-y-1 border-b py-2 text-ui-sm">
      <div className="flex justify-between gap-3">
        <span>
          {title ||
            row.managedCommand?.description ||
            row.activeProcessName ||
            ownerFallbackName(row.owner.kind, chatKind)}
          <span className="block text-ui-xs text-muted-foreground">
            {ownerKindLabel(row.owner.kind, chatKind)}
          </span>
        </span>
        <span>
          {formatCpuPercent(row.cpuPercent)} ·{" "}
          {formatMemoryBytesOrUnavailable(row.rssBytes)}
        </span>
      </div>
      {row.processes.map((process) => (
        <div
          key={process.pid}
          className="flex justify-between gap-3 pl-4 text-ui-xs text-muted-foreground"
        >
          <span>{process.name}</span>
          <span>
            {formatCpuPercent(process.cpuPercent)} ·{" "}
            {formatMemoryBytesOrUnavailable(process.rssBytes)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** What a process owner is: a chat by its kind ("Bot", "Thread", "Agent"). */
function ownerKindLabel(
  kind: ResourceOwnerKindWireV14,
  chatKind: ChatTitleKind,
): string {
  if (kind === "managed-command") return "Command";
  if (kind === "terminal") return "Terminal";
  if (kind === "chat") return CHAT_TITLE_KIND_LABELS[chatKind];
  return "Agent";
}

/**
 * An owner's name when nothing names it: an untitled bot or thread reads as
 * its kind's untitled name ("New bot", "New thread"), anything else as its
 * kind label.
 */
function ownerFallbackName(
  kind: ResourceOwnerKindWireV14,
  chatKind: ChatTitleKind,
): string {
  if (kind === "chat" && (chatKind === "bot" || chatKind === "thread")) {
    return displayTitle("", chatKind);
  }
  return ownerKindLabel(kind, chatKind);
}
