import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  isTransientHostRpcFailure,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SandboxUsageSummary } from "@/components/usage-analytics/sandbox-usage-summary";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  LATER_PAGE_UNAVAILABLE_MESSAGE,
  SANDBOX_USAGE_PAGE_ROWS,
  useSandboxUsagePages,
} from "@/hooks/usage-analytics/use-sandbox-usage-summary-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import type { HostRpcRegistry } from "@/lib/host";
import { useUsageImageExport } from "@/hooks/usage-analytics/use-usage-image-export";
import { UsageExportImageActions } from "@/components/usage-analytics/usage-export-image-actions";
import { USAGE_EXPORT_REGION_SELECTOR } from "@/lib/usage-analytics/usage-export-image";
import {
  buildUsageSummaryRequest,
  useUsageSummaryForClient,
  type UsageSummaryResponse,
  type UsageSummaryWindowDays,
} from "@/hooks/usage-analytics/use-usage-summary-query";
import type {
  UsageChartGroupBy,
  UsageMetric,
} from "@/lib/usage-analytics/usage-chart-data";
import {
  buildUsageChartColumns,
  buildUsageSeriesScaleForBuckets,
} from "@/lib/usage-analytics/usage-chart-data";
import {
  buildUsageBreakdownRows,
  buildUsageDayBreakdownRows,
} from "@/lib/usage-analytics/usage-breakdown";
import { buildUsageHarnessSplitRows } from "@/lib/usage-analytics/usage-harness-split";
import {
  buildUsageStatTiles,
  usageCompletenessAbsentNote,
} from "@/lib/usage-analytics/usage-stat-tiles";
import { formatDateRangeLabel } from "@/lib/usage-analytics/format-metric-value";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { UsageWindowPicker } from "@/components/usage-analytics/usage-window-picker";
import { UsageMetricToggle } from "@/components/usage-analytics/usage-metric-toggle";
import { USAGE_METRIC_LABELS } from "@/lib/usage-analytics/usage-metric-labels";
import { UsageDailyChart } from "@/components/usage-analytics/usage-daily-chart";
import { UsageBreakdownTable } from "@/components/usage-analytics/usage-breakdown-table";
import { UsageDayBreakdownTable } from "@/components/usage-analytics/usage-day-breakdown-table";
import {
  UsageBreakdownToggle,
  type UsageBreakdownGroupBy,
} from "@/components/usage-analytics/usage-breakdown-toggle";
import { UsageChartGroupByToggle } from "@/components/usage-analytics/usage-chart-groupby-toggle";
import { UsageHarnessSplit } from "@/components/usage-analytics/usage-harness-split";
import { UsageStatTiles } from "@/components/usage-analytics/usage-stat-tiles";
import { UsageCostFigure } from "@/components/usage-analytics/usage-cost-figure";
import { UsageErrorCard } from "@/components/usage-analytics/usage-error-card";
import { UsageHostFilter } from "@/components/usage-analytics/usage-host-filter";
import { UsageHostSplit } from "@/components/usage-analytics/usage-host-split";
import { UsageActivityHeatmap } from "@/components/usage-analytics/usage-activity-heatmap";
import {
  buildUsageActivityCalendar,
  isWindowTooWideError,
  USAGE_ACTIVITY_FALLBACK_WINDOW_DAYS,
  USAGE_ACTIVITY_WINDOW_DAYS,
} from "@/lib/usage-analytics/usage-activity";
import {
  buildUsageHostFilterOptions,
  buildUsageHostSplitRows,
  resolveUsageHostName,
} from "@/lib/usage-analytics/usage-host-split";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import type { UsageOwnerControl } from "@/hooks/usage-analytics/use-usage-owner-control";
import { UsageOwnerPicker } from "@/components/usage-analytics/usage-owner-picker";
import {
  resolveUsageOwner,
  USAGE_NO_ENVIRONMENT_OWNER,
  usageOwnerValue,
} from "@/lib/usage-analytics/usage-owner-scope";
import {
  clearUsagePageRequest,
  useUsagePageRequestStore,
  type UsageSandboxesNavigationRequest,
} from "@/stores/usage-analytics/usage-page-request-store";

export interface UsageSummaryPanelProps {
  readonly client: HostClient<HostRpcRegistry> | null;
  /**
   * `hostId` -> display name for every host this client knows about.
   * Injected rather than read here, so this panel stays placement-agnostic:
   * the host directory is a Settings-shell concern, and the only thing this
   * surface needs from it is a name to put beside an id. An id absent from
   * the map is a host the client cannot name, not an error - see
   * `resolveUsageHostName`.
   */
  readonly hostNames: ReadonlyMap<string, string>;
  /**
   * The host this panel's client is bound to. Names the machine in the
   * pinned filter on `servedBy: "local"`; `null` when the client has no
   * resolved host yet.
   */
  readonly currentHostId: string | null;
  /**
   * Which reader this panel is allowed to ask for, applied to EVERY read it
   * makes (the window query, the activity year, and the activity fallback).
   *
   * `null` = the host picks, the released behavior. `"local-only"` = the
   * caller admitted a session with no cloud verdict, so the panel must not
   * make a cloud call on any of its three reads - one unselected read would
   * 503 on that cohort's expired bearer and surface as a broken section next
   * to two that worked.
   *
   * The caller sets it, not this panel: admission is a `@2.0` negotiation
   * question about the ACTIVE host plus the auth verdict, and both live above
   * this placement-agnostic surface.
   */
  readonly plane: "local-only" | null;
  /**
   * Whose usage every read names: the "Usage for" picker's entries and
   * default, or one fixed owner on a host that predates the owner scope. Set
   * by the caller, which knows the host's negotiated version.
   */
  readonly ownerControl: UsageOwnerControl;
}

type UsageSummaryQueryResult = UseQueryResult<
  UsageSummaryResponse,
  HostRpcError
>;

const DEFAULT_WINDOW_DAYS: UsageSummaryWindowDays = 30;

type UsagePane = "models" | "sandboxes";

interface OwnerSandboxSelection {
  readonly ownerKey: string;
  readonly sandboxId: string | null;
}

function ownerSelectionFrom(
  request: UsageSandboxesNavigationRequest | null,
): OwnerSandboxSelection | null {
  return request === null
    ? null
    : {
        ownerKey: usageOwnerValue(request.owner),
        sandboxId: request.sandboxId,
      };
}

function useUsageNavigationState(
  ownerControl: UsageOwnerControl,
  plane: "local-only" | null,
) {
  const navRequest = useUsagePageRequestStore((s) => s.request);
  const [appliedNav, setAppliedNav] =
    useState<UsageSandboxesNavigationRequest | null>(navRequest);
  const [windowDays, setWindowDays] = useState<UsageSummaryWindowDays>(
    navRequest?.windowDays ?? DEFAULT_WINDOW_DAYS,
  );
  const [pickedOwner, setPickedOwner] = useState<UsageOwnerScope | null>(
    navRequest?.owner ?? null,
  );
  const [selectedSandbox, setSelectedSandbox] =
    useState<OwnerSandboxSelection | null>(() =>
      ownerSelectionFrom(navRequest),
    );
  const [pickedPane, setPickedPane] = useState<UsagePane>(
    navRequest !== null ? "sandboxes" : "models",
  );
  if (navRequest !== null && navRequest !== appliedNav) {
    setAppliedNav(navRequest);
    setWindowDays(navRequest.windowDays);
    setPickedOwner(navRequest.owner);
    setPickedPane("sandboxes");
    setSelectedSandbox(ownerSelectionFrom(navRequest));
  }
  useEffect(() => {
    if (navRequest !== null && navRequest === appliedNav) {
      clearUsagePageRequest();
    }
  }, [navRequest, appliedNav]);
  const resolvedOwner =
    ownerControl.kind === "fixed"
      ? ownerControl.owner
      : resolveUsageOwner({
          picked: pickedOwner,
          defaultOwner: ownerControl.defaultOwner,
          options: ownerControl.options,
        });
  const sandboxOwner = plane === null ? resolvedOwner : null;
  const sandboxOwnerKey =
    sandboxOwner === null ? null : usageOwnerValue(sandboxOwner);
  const selectedSandboxId =
    sandboxOwnerKey !== null &&
    selectedSandbox !== null &&
    selectedSandbox.ownerKey === sandboxOwnerKey
      ? selectedSandbox.sandboxId
      : null;
  const onSelectSandboxId = (sandboxId: string | null): void => {
    if (sandboxOwnerKey === null) return;
    setSelectedSandbox({ ownerKey: sandboxOwnerKey, sandboxId });
  };
  return {
    windowDays,
    setWindowDays,
    setPickedOwner,
    resolvedOwner,
    ownerReady: resolvedOwner !== null,
    owner: resolvedOwner ?? USAGE_NO_ENVIRONMENT_OWNER,
    sandboxOwner,
    pane: sandboxOwner === null ? ("models" as const) : pickedPane,
    setPane: setPickedPane,
    selectedSandboxId,
    onSelectSandboxId,
  };
}

/**
 * The Usage page's full body: the owner and window pickers over two panes,
 * Models (what the agents' tokens cost) and Sandboxes (what the account's
 * sandboxes were charged). Model cost is an estimate and a sandbox charge is
 * billed, so nothing here adds the two. Placement-agnostic (takes a client
 * directly) so wherever this ends up mounted, the surface itself doesn't
 * change.
 */
export function UsageSummaryPanel(props: UsageSummaryPanelProps): ReactNode {
  const { ownerControl, plane } = props;
  const {
    windowDays,
    setWindowDays,
    setPickedOwner,
    resolvedOwner,
    ownerReady,
    owner,
    sandboxOwner,
    pane,
    setPane,
    selectedSandboxId,
    onSelectSandboxId,
  } = useUsageNavigationState(ownerControl, plane);
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const [breakdownGroupBy, setBreakdownGroupBy] =
    useState<UsageBreakdownGroupBy>("model");
  const [chartGroupBy, setChartGroupBy] =
    useState<UsageChartGroupBy>("harness");
  // Defaults to "All hosts" - the whole point of ONE dashboard with a host
  // filter rather than a second per-host surface (user ruling
  // 2026-08-10). Kept in this component rather than in the request memo so
  // switching hosts is a normal query-key change, not a remount.
  const [hostId, setHostId] = useState<string | null>(null);
  const request = useMemo(
    () =>
      buildUsageSummaryRequest({
        windowDays,
        epicId: null,
        hostId,
        plane,
        owner,
      }),
    [windowDays, hostId, plane, owner],
  );
  // The activity heatmap's own fixed-year read - independent of
  // the 7/30/90 picker (an activity calendar over one month is all padding)
  // but scoped by the same host filter and owner, so narrowing to a machine
  // narrows the calendar too.
  const activityRequest = useMemo(
    () =>
      buildUsageSummaryRequest({
        windowDays: USAGE_ACTIVITY_WINDOW_DAYS,
        epicId: null,
        hostId,
        plane,
        owner,
      }),
    [hostId, plane, owner],
  );
  // Gated only on the owner: this panel mounts once its caller has already
  // confirmed `host.usage.summary` is supported AND settled the reader
  // question - either the session holds a cloud verdict, or the host
  // negotiated `@2.0` and `props.plane` is `"local-only"` (see
  // `UsageSettingsPanelBody`'s early returns). Until `@2.0` the host alone
  // picked the reader and there was no third answer, so a verdict-less
  // session had the whole panel withheld rather than this one fetch. No
  // polling here - unlike the ambient epic cost badge, this is an
  // actively-viewed screen with its own refetch triggers (window/metric
  // change, manual Retry).
  const query = useUsageSummaryForClient(
    props.client,
    request,
    ownerReady,
    false,
  );
  const activityQuery = useUsageSummaryForClient(
    props.client,
    activityRequest,
    ownerReady,
    false,
  );
  // Hosts update independently of the app: an older release
  // caps `windowDays` at 90 and rejects the year outright. ONLY that
  // classified rejection arms this narrower read - a transient failure on
  // the year read must surface as an error, not be quietly replaced by a
  // quarter of the calendar that happened to succeed.
  const activityFallbackRequest = useMemo(
    () =>
      buildUsageSummaryRequest({
        windowDays: USAGE_ACTIVITY_FALLBACK_WINDOW_DAYS,
        epicId: null,
        hostId,
        plane,
        owner,
      }),
    [hostId, plane, owner],
  );
  const activityFallbackQuery = useUsageSummaryForClient(
    props.client,
    activityFallbackRequest,
    ownerReady && isWindowTooWideError(activityQuery.error),
    false,
  );
  const days = useMemo(() => daysForResponse(query.data), [query.data]);

  // The local plane only ever holds this machine's own executions, so there
  // is nothing to filter BETWEEN there - the control states the scope
  // instead of offering a choice it cannot honor. Read off the RESPONSE's
  // `servedBy`, never guessed from connectivity: which plane answers is the
  // host's decision (see the replication-and-read-path artifact).
  const pinnedToHostName =
    query.data?.servedBy === "local"
      ? localPlaneHostName(props.currentHostId, props.hostNames)
      : null;
  // A host filter picked on the cloud plane is meaningless once the plane
  // becomes local, and worse than meaningless when it names a DIFFERENT
  // host: the request contract says a foreign host id matches zero facts
  // there, so the page would claim "This machine only" over an empty summary
  // while the picker had already been replaced by a pinned readout offering
  // no way to clear the stale selection.
  //
  // Adjusted during render (React's documented "reset state when a prop
  // changes" shape) rather than in an effect or by deriving the request:
  // an effect is a cascading-render lint error here, and deriving would
  // OSCILLATE, because the resulting query-key change drops `query.data` to
  // `undefined` mid-refetch, which flips the derivation back to the stale id
  // and flips the key again. A latch settles in one pass.
  if (pinnedToHostName !== null && hostId !== null) {
    setHostId(null);
  }
  // Hosts named by EITHER read. The activity calendar spans a year while
  // the picker's own read spans 7/30/90 days, so a host that was active
  // months ago - and that the local directory can no longer name - shows up
  // in the All-hosts calendar with no way to isolate it. Both responses are
  // evidence about which hosts exist, so both feed the filter.
  const responseHostIds = useMemo(
    () =>
      unionHostIds(
        [
          ...(query.data?.summary.hostBuckets ?? []),
          ...(activityQuery.data?.summary.hostBuckets ?? []),
          // The fallback calendar is a real read too: an old host that
          // rejected the year can still surface a host (active e.g. 60 days
          // ago) that neither the directory nor the 30-day window knows.
          ...(activityFallbackQuery.data?.summary.hostBuckets ?? []),
        ].map((bucket) => bucket.hostId),
      ),
    [query.data, activityQuery.data, activityFallbackQuery.data],
  );
  // Host ids learned from the last UNFILTERED response.
  //
  // The shared aggregator applies the `hostId` filter to the FACTS before it
  // groups them, so a filtered response's `hostBuckets` holds only the host
  // that was asked for. Rebuilding the picker from the current response alone
  // therefore collapsed it the moment a host was chosen: every other host the
  // account has usage for but the directory cannot name vanished from the
  // list, and reaching one of them meant going back to All hosts and waiting
  // for a second round trip. Only an unfiltered response is evidence about
  // hosts OTHER than the selected one, so only that one updates this.
  const [discoveredHostIds, setDiscoveredHostIds] = useState<readonly string[]>(
    [],
  );
  if (hostId === null && !sameHostIds(responseHostIds, discoveredHostIds)) {
    setDiscoveredHostIds(responseHostIds);
  }
  const hostOptions = useMemo(
    () =>
      buildUsageHostFilterOptions({
        hostNames: props.hostNames,
        hostIdsWithUsage: [...discoveredHostIds, ...responseHostIds],
        selectedHostId: hostId,
      }),
    [props.hostNames, discoveredHostIds, responseHostIds, hostId],
  );
  // The capture region is found by data attribute under this panel's own
  // root at click time, not held as a threaded RefObject - the React
  // Compiler's ref rules reject a ref object travelling through props,
  // and an event-time DOM query needs no render-time ref reads. Scoped to
  // this root so a second usage surface can never be captured by mistake.
  const panelRef = useRef<HTMLDivElement | null>(null);
  // The capture region spans the headline THROUGH the activity calendar, so
  // "the primary read resolved" is not enough to export: while the activity
  // lane is still loading it renders nothing at all, and a capture taken then
  // yields a PNG with the Activity section silently missing rather than one
  // that looks unfinished. Both lanes must be at rest first - a displayed
  // error card inside the image is honest, an absent section is not.
  //
  // `ownerReady` too: while the default owner resolves, the disabled reads
  // can still answer from a cached stand-in key, but the body shows only its
  // loading placeholder, so there is no region to capture.
  const exportReady =
    ownerReady &&
    usageExportLanesSettled(query, activityQuery, activityFallbackQuery);
  const { pendingAction, copyImage, shareImage, downloadImage } =
    useUsageImageExport({
      getExportNode: () =>
        panelRef.current?.querySelector<HTMLElement>(
          USAGE_EXPORT_REGION_SELECTOR,
        ) ?? null,
      fileName: `traycer-usage-${String(windowDays)}d.png`,
      subject: "usage",
      heading: "Usage",
      // The metric belongs in the subheading: the chart and the activity
      // calendar both obey it, and only the chart has the toggle beside it,
      // so without it a tokens-mode calendar is a page of magnitudes a reader
      // would take for dollars. The date range alone describes only half the
      // scope of what the image shows. The owner picker sits outside the
      // capture region.
      subheading: usageExportSubheading(
        usageExportOwnerName(ownerControl, resolvedOwner),
        `${formatDateRangeLabel(days)} · ${USAGE_METRIC_LABELS[metric]}`,
      ),
      errorSource: "Usage settings",
      analyticsSource: "settings",
    });
  const models = (
    <UsageSummaryPanelBody
      ownerReady={ownerReady}
      query={query}
      activityQuery={activityQuery}
      activityFallbackQuery={activityFallbackQuery}
      metric={metric}
      onMetricChange={setMetric}
      days={days}
      breakdownGroupBy={breakdownGroupBy}
      onBreakdownGroupByChange={setBreakdownGroupBy}
      chartGroupBy={chartGroupBy}
      onChartGroupByChange={setChartGroupBy}
      hostNames={props.hostNames}
      currentHostId={props.currentHostId}
      hostScopeName={
        hostId === null ? null : resolveUsageHostName(hostId, props.hostNames)
      }
    />
  );
  return (
    <div ref={panelRef} className="flex w-full max-w-4xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {ownerControl.kind === "picker" ? (
            <UsageOwnerPicker
              options={ownerControl.options}
              owner={resolvedOwner}
              onChange={setPickedOwner}
            />
          ) : null}
          <UsageWindowPicker
            windowDays={windowDays}
            onChange={setWindowDays}
            triggerClassName={undefined}
          />
          {/* Charges are the account's, never one computer's, so the pick
              waits here for Models. */}
          {pane === "models" ? (
            <UsageHostFilter
              options={hostOptions}
              hostId={hostId}
              onChange={setHostId}
              pinnedToHostName={pinnedToHostName}
            />
          ) : null}
          <UsageDateRange
            client={props.client}
            sandboxOwner={sandboxOwner}
            windowDays={windowDays}
            pane={pane}
            modelDays={days}
          />
        </div>
        {pane === "models" ? (
          <div className="flex items-center gap-1.5">
            <UsageExportImageActions
              exportReady={exportReady}
              pendingAction={pendingAction}
              copyImage={copyImage}
              shareImage={shareImage}
              downloadImage={downloadImage}
              testIdPrefix="usage"
              variant="icon"
              buttonClassName={undefined}
            />
          </div>
        ) : null}
      </div>
      <UsagePanes
        client={props.client}
        sandboxOwner={sandboxOwner}
        windowDays={windowDays}
        pane={pane}
        onPaneChange={setPane}
        selectedSandboxId={selectedSandboxId}
        onSelectSandboxId={onSelectSandboxId}
        models={models}
      />
    </div>
  );
}

/** The days the open pane covers, as its own read reports them. */
function UsageDateRange(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly sandboxOwner: UsageOwnerScope | null;
  readonly windowDays: number;
  readonly pane: UsagePane;
  readonly modelDays: readonly string[];
}): ReactNode {
  if (props.pane === "models" || props.sandboxOwner === null)
    return <UsageDateRangeLabel days={props.modelDays} />;
  return (
    <SandboxDateRange
      client={props.client}
      owner={props.sandboxOwner}
      windowDays={props.windowDays}
      modelDays={props.modelDays}
    />
  );
}

function SandboxDateRange(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly modelDays: readonly string[];
}): ReactNode {
  const { query, timezone } = useAccountSandboxReport(props);
  // Both reads take the same period, so the model read's days stand in until
  // the charges answer.
  const days =
    query.data === undefined
      ? props.modelDays
      : lastNCalendarDays(
          props.windowDays,
          timezone,
          query.data.window.toAtMs - 1,
        );
  return <UsageDateRangeLabel days={days} />;
}

function UsageDateRangeLabel(props: {
  readonly days: readonly string[];
}): ReactNode {
  return (
    <span
      className="text-ui-xs text-muted-foreground"
      data-testid="usage-date-range-label"
    >
      {formatDateRangeLabel(props.days)}
    </span>
  );
}

function UsagePanes(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  /** `null` draws the Models pane with no tabs. */
  readonly sandboxOwner: UsageOwnerScope | null;
  readonly windowDays: number;
  readonly pane: UsagePane;
  readonly onPaneChange: (pane: UsagePane) => void;
  readonly selectedSandboxId: string | null;
  readonly onSelectSandboxId: (sandboxId: string | null) => void;
  readonly models: ReactNode;
}): ReactNode {
  if (props.sandboxOwner === null) return props.models;
  return (
    <Tabs
      value={props.pane}
      onValueChange={(value) => {
        if (value === "models" || value === "sandboxes")
          props.onPaneChange(value);
      }}
      className="gap-5"
    >
      <TabsList
        variant="line"
        size="wrap"
        className="w-full"
        aria-label="Usage"
      >
        <TabsTrigger value="models">Models</TabsTrigger>
        <TabsTrigger value="sandboxes">Sandboxes</TabsTrigger>
      </TabsList>
      <TabsContent value="models">{props.models}</TabsContent>
      <TabsContent value="sandboxes" className="flex flex-col gap-5">
        <AccountSandboxUsage
          client={props.client}
          owner={props.sandboxOwner}
          windowDays={props.windowDays}
          selectedSandboxId={props.selectedSandboxId}
          onSelectSandboxId={props.onSelectSandboxId}
        />
      </TabsContent>
    </Tabs>
  );
}

interface AccountSandboxUsageProps {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
  readonly selectedSandboxId: string | null;
  readonly onSelectSandboxId: (sandboxId: string | null) => void;
}

function useAccountSandboxReport(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: number;
}) {
  const targetHostId = useRequesterHostId(props.client);
  const pool = targetHostId === POOL_HOST_ID;
  const support = useHostMethodSupport(
    targetHostId,
    "host.usage.sandboxSummary",
  );
  const pages = useSandboxUsagePages({
    client: props.client,
    scope: { epicId: null, owner: props.owner },
    windowDays: props.windowDays,
    sortBy: "charge",
    pageRows: SANDBOX_USAGE_PAGE_ROWS,
    enabled: !pool || support === true,
    membershipKey: null,
  });
  return {
    targetHostId,
    ...pages,
    loading: pages.query.isLoading || (pool && support === null),
  };
}

function AccountSandboxUsage(props: AccountSandboxUsageProps): ReactNode {
  const { targetHostId, query, timezone, todayDate, unread, paging, loading } =
    useAccountSandboxReport(props);
  const viewerId = useCloudChatViewerId();
  const ownerScope = JSON.stringify(props.owner);
  const scope = useMemo(
    () => ({
      client: props.client,
      viewerId,
      targetHostId,
      ownerScope,
      windowDays: props.windowDays,
      timezone,
    }),
    [
      props.client,
      viewerId,
      targetHostId,
      ownerScope,
      props.windowDays,
      timezone,
    ],
  );
  const [pending, setPending] = useState<typeof scope | null>(null);
  const retrying = query.isFetching && pending === scope;
  // A later page that failed is retried by its own "Show more".
  const error = unread ? query.error : null;
  const transportError = error !== null && isTransientHostRpcFailure(error);
  const retryable = sandboxUsageRetryable(error, transportError);
  const summaryRefreshing = query.isFetching && !paging.loadingMore;
  return (
    <>
      <SandboxUsageSummary
        // One owner's selection is not another's.
        key={ownerScope}
        scope="account"
        summary={query.isEnabled && !unread ? (query.data ?? null) : null}
        loading={loading}
        paging={paging}
        client={props.client}
        owner={props.owner}
        windowDays={props.windowDays}
        timezone={timezone}
        todayDate={todayDate}
        selectedSandboxId={props.selectedSandboxId}
        onSelectSandboxId={props.onSelectSandboxId}
        summaryRefreshing={summaryRefreshing}
        onRefreshSummary={() => query.refetch({ cancelRefetch: true })}
      />
      {query.isEnabled && (retryable || retrying) ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          aria-label="Retry sandbox usage"
          disabled={query.isFetching}
          aria-busy={query.isFetching}
          onClick={() => {
            if (transportError && targetHostId !== null)
              redialHostForRetry(targetHostId);
            setPending(scope);
            void query.refetch({ cancelRefetch: false }).finally(() => {
              setPending((current) => (current === scope ? null : current));
            });
          }}
        >
          {query.isFetching ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Retry
        </Button>
      ) : null}
    </>
  );
}

function sandboxUsageRetryable(
  error: HostRpcError | null,
  transportError: boolean,
): boolean {
  return (
    transportError ||
    (error?.code === "RPC_ERROR" &&
      (error.message === "Sandbox usage is unavailable" ||
        error.message === LATER_PAGE_UNAVAILABLE_MESSAGE))
  );
}

/**
 * Merged host ids from the two reads, sorted so the result is a function of
 * WHICH hosts appeared rather than of which response happened to arrive
 * first - {@link sameHostIds} compares position-wise, and an unsorted union
 * would flip-flop as the two queries settle.
 */
function unionHostIds(ids: readonly string[]): readonly string[] {
  return [...new Set(ids)].sort((left, right) => left.localeCompare(right));
}

/**
 * Both lists come from `hostBuckets`, which the wire sorts by `hostId`, so
 * position-wise comparison is enough - and it is only ever asked about a
 * handful of hosts.
 */
function sameHostIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * What the pinned filter calls the machine on `servedBy: "local"`. A client
 * with no resolved host id yet still has a scope to state - the read is
 * this-machine-only either way - so it falls back to naming the machine
 * generically rather than rendering nothing.
 */
function localPlaneHostName(
  currentHostId: string | null,
  hostNames: ReadonlyMap<string, string>,
): string {
  if (currentHostId === null) return "This computer";
  return resolveUsageHostName(currentHostId, hostNames);
}

/**
 * The chart's x-axis and the range label beside the window picker, both
 * derived from the RESPONSE's own window rather than from a client clock.
 *
 * `endAtExclusive` is the first instant outside the window, so
 * `endAtExclusive - 1` is the last one it includes - local midnight tomorrow
 * minus a millisecond, i.e. "today so far" (see `resolveUsageSummaryWindow`
 * in packages/common). Anchoring on a mount-time `Date.now()` instead was
 * the earlier shape, and this panel outlives a local midnight easily: any
 * later refetch - window switch, Retry, host reconnect, window refocus -
 * would return buckets for the new day against an axis that still ended on
 * the old one, dropping the newest bucket from the chart while it stayed in
 * the totals, and leaving the range label a day behind.
 *
 * No usage response yet means no range to describe, so the axis is empty and
 * the label renders nothing - the body is showing its loading or error state
 * in that same pass anyway.
 */
function daysForResponse(
  data: UsageSummaryResponse | undefined,
): readonly string[] {
  if (data === undefined) return [];
  const { window } = data.summary;
  return lastNCalendarDays(
    window.windowDays,
    window.timezone,
    window.endAtExclusive - 1,
  );
}

function UsageSummaryPanelBody(props: {
  /** False while the owner's default resolves: the reads have not started. */
  readonly ownerReady: boolean;
  readonly query: UsageSummaryQueryResult;
  /**
   * The fixed-year activity read. The WHOLE result, not just its data: the
   * page-level Retry refetches the primary window query only, so handing
   * this one's `data` alone would drop a failed activity read on the floor
   * - the section would silently vanish with no explanation and no way
   * back. It stays SECONDARY (its own inline error, never the page's).
   */
  readonly activityQuery: UsageSummaryQueryResult;
  /** The narrower read that runs only once {@link activityQuery} has failed. */
  readonly activityFallbackQuery: UsageSummaryQueryResult;
  readonly metric: UsageMetric;
  readonly onMetricChange: (metric: UsageMetric) => void;
  readonly days: readonly string[];
  readonly breakdownGroupBy: UsageBreakdownGroupBy;
  readonly onBreakdownGroupByChange: (groupBy: UsageBreakdownGroupBy) => void;
  readonly chartGroupBy: UsageChartGroupBy;
  readonly onChartGroupByChange: (groupBy: UsageChartGroupBy) => void;
  readonly hostNames: ReadonlyMap<string, string>;
  /** The host the panel's client reads through, which Retry asks to redial. */
  readonly currentHostId: string | null;
  /** The picked host's display name, or `null` for the All-hosts default. */
  readonly hostScopeName: string | null;
}): ReactNode {
  const {
    ownerReady,
    query,
    activityQuery,
    activityFallbackQuery,
    metric,
    onMetricChange,
    days,
    breakdownGroupBy,
    onBreakdownGroupByChange,
    chartGroupBy,
    onChartGroupByChange,
    hostNames,
    currentHostId,
    hostScopeName,
  } = props;

  if (!ownerReady || query.isLoading) {
    return (
      <div className="flex items-center gap-2 py-8 text-ui-sm text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        Loading usage…
      </div>
    );
  }
  if (query.error !== null) {
    return (
      <UsageErrorCard
        error={query.error}
        onRetry={() => {
          if (currentHostId !== null) redialHostForRetry(currentHostId);
          void query.refetch();
        }}
      />
    );
  }

  if (query.data === undefined) {
    return (
      <p className="py-8 text-ui-sm text-muted-foreground">
        Usage data unavailable.
      </p>
    );
  }

  const { summary, coverage, servedBy } = query.data;
  const scale = buildUsageSeriesScaleForBuckets(summary.buckets, "harness");
  // The chart can regroup by model; the harness split beside the headline
  // always stacks by harness, so it keeps the harness `scale` while the
  // chart gets its own. Same slot palette, different key space - the two
  // sections only share colors when both group by harness.
  const chartScale =
    chartGroupBy === "harness"
      ? scale
      : buildUsageSeriesScaleForBuckets(summary.buckets, "model");
  const columns = buildUsageChartColumns({
    days,
    buckets: summary.buckets,
    scale: chartScale,
    metric,
    groupBy: chartGroupBy,
  });
  const harnessRows = buildUsageHarnessSplitRows(summary.buckets);
  const hostRows = buildUsageHostSplitRows(summary.hostBuckets, hostNames);
  const statTiles = buildUsageStatTiles(summary.totals, summary.buckets);
  const absentNote = usageCompletenessAbsentNote(
    summary.usageCompletenessBreakdown,
  );

  return (
    // `usage-chart-root` carries the series and harness palettes, and it has
    // to sit on the common ancestor rather than on the chart alone:
    // `UsageHarnessSplit` is the chart's SIBLING here and colors its dots and
    // bars from the same scale, so while the scope lived only on
    // `UsageDailyChart` those palette-variable reads resolved against
    // nothing and the split rendered colorless. `UsageDailyChart` keeps its
    // own copy of the class for the epic dialog, where it stands alone.
    <div className="usage-chart-root flex flex-col gap-5">
      {/* The image-export capture region: headline through the activity
          calendar, deliberately not the breakdown tables below - "what did
          this cost" shares fine, an unbounded table doesn't. The by-host
          section inside carries the export-exclude marker: which machines
          ran the work is workspace-internal detail a shared screenshot
          shouldn't leak. */}
      <div
        className="flex flex-col gap-5"
        data-usage-export-region=""
        data-testid="usage-export-region"
      >
        <div className="flex flex-col gap-3">
          <UsageCostFigure
            totals={summary.totals}
            coverage={coverage}
            servedBy={servedBy}
            hostScopeName={hostScopeName}
            size="default"
          />
          <UsageHarnessSplit rows={harnessRows} scale={scale} showTokens />
        </div>
        {/* Only worth a section once there is more than one host to compare:
          a single-row "By host" list under an All-hosts filter says nothing
          the filter did not already say, and on the local plane there can
          never be a second row at all. */}
        {hostRows.length > 1 ? (
          <div className="flex flex-col gap-2" data-usage-export-exclude="">
            <h3 className="text-ui-sm font-medium text-foreground">By host</h3>
            <UsageHostSplit rows={hostRows} />
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <UsageStatTiles tiles={statTiles} variant="full" />
          {absentNote === null ? null : (
            <p
              className="text-ui-xs text-muted-foreground/80"
              data-testid="usage-stat-tiles-absent-note"
            >
              {absentNote}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap justify-end gap-2">
            <UsageMetricToggle metric={metric} onChange={onMetricChange} />
            <UsageChartGroupByToggle
              groupBy={chartGroupBy}
              onChange={onChartGroupByChange}
              triggerClassName={undefined}
            />
          </div>
          {/* `key` per the prop's contract: the legend's hidden-series state
            is keyed by the current grouping's series keys, so a grouping
            switch remounts rather than letting stale harness keys filter
            (or fail to filter) model bands. */}
          <UsageDailyChart
            key={chartGroupBy}
            columns={columns}
            scale={chartScale}
            metric={metric}
            groupBy={chartGroupBy}
          />
        </div>
        <UsageActivitySection
          query={activityQuery}
          fallbackQuery={activityFallbackQuery}
          metric={metric}
          currentHostId={currentHostId}
        />
      </div>
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui-sm font-medium text-foreground">Breakdown</h3>
          <UsageBreakdownToggle
            groupBy={breakdownGroupBy}
            onChange={onBreakdownGroupByChange}
          />
        </div>
        {breakdownGroupBy === "model" ? (
          <UsageBreakdownTable
            rows={buildUsageBreakdownRows(summary.buckets)}
          />
        ) : (
          <UsageDayBreakdownTable
            rows={buildUsageDayBreakdownRows(summary.buckets)}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The activity calendar and its own loading/error handling.
 *
 * Deliberately NOT folded into the page's loading and error states: this
 * read is a second, independent request, and a failed year-long calendar
 * must not blank a working dashboard. But it must not vanish silently
 * either - the page's Retry only refetches the primary window query, so
 * this section carries its own error card and its own refetch.
 */
function UsageActivitySection(props: {
  readonly query: UsageSummaryQueryResult;
  readonly fallbackQuery: UsageSummaryQueryResult;
  readonly metric: UsageMetric;
  /** The host the panel's client reads through, which Retry asks to redial. */
  readonly currentHostId: string | null;
}): ReactNode {
  const { query, fallbackQuery, metric, currentHostId } = props;
  // A host too old for the year window answers the narrower read instead -
  // a shorter calendar, not an error. The fallback query is only ever
  // ENABLED for that classified rejection (see `isWindowTooWideError`), so
  // its data can't paper over an unrelated year-read failure.
  const data = query.data ?? fallbackQuery.data;
  if (data !== undefined) {
    return (
      <div className="flex flex-col gap-2" data-testid="usage-activity-section">
        <h3 className="text-ui-sm font-medium text-foreground">Activity</h3>
        <UsageActivityHeatmap
          calendar={buildUsageActivityCalendar(
            lastNCalendarDays(
              data.summary.window.windowDays,
              data.summary.window.timezone,
              data.summary.window.endAtExclusive - 1,
            ),
            data.summary.buckets,
            metric,
          )}
          metric={metric}
        />
      </div>
    );
  }
  const displayedError = usageActivityDisplayedError(query, fallbackQuery);
  if (displayedError !== null) {
    return (
      <div className="flex flex-col gap-2" data-testid="usage-activity-section">
        <h3 className="text-ui-sm font-medium text-foreground">Activity</h3>
        <UsageErrorCard
          error={displayedError}
          onRetry={() => {
            if (currentHostId !== null) redialHostForRetry(currentHostId);
            void query.refetch();
            void fallbackQuery.refetch();
          }}
        />
      </div>
    );
  }
  return null;
}

/**
 * The error the activity section puts on screen, or `null` when it has none
 * to show yet.
 *
 * The year read failed for a reason the fallback does not exist for, or the
 * fallback itself failed too - either way the section owes the reader an
 * explanation and a way back, never a silent gap. A classified
 * too-wide-window rejection with the fallback still in flight is NOT that
 * state: the narrower read is the answer to it, so the section waits.
 *
 * Once that narrower read has failed too, the FALLBACK's error is the one
 * shown. The too-wide rejection is by then a resolved fact about the host's
 * age, not a problem the reader can act on - it says the year window was
 * refused, while what actually broke is whatever stopped the quarter.
 */
function usageActivityDisplayedError(
  query: UsageSummaryQueryResult,
  fallbackQuery: UsageSummaryQueryResult,
): HostRpcError | null {
  const error = query.error;
  if (error === null) return null;
  if (isWindowTooWideError(error)) return fallbackQuery.error;
  return error;
}

/**
 * Whether the activity lane has reached a state it actually RENDERS - the
 * calendar from either read, or the error card above. Anything else is the
 * section's loading branch, which draws nothing.
 *
 * Shared with the export gate rather than restated there: a second notion of
 * "settled" would drift from the branching in {@link UsageActivitySection},
 * and the failure that drift produces is invisible - an image that captured
 * the gap where the calendar was about to appear.
 */
function usageActivityLaneSettled(
  query: UsageSummaryQueryResult,
  fallbackQuery: UsageSummaryQueryResult,
): boolean {
  return (
    (query.data ?? fallbackQuery.data) !== undefined ||
    usageActivityDisplayedError(query, fallbackQuery) !== null
  );
}

/** The primary read answered and the activity lane is at rest. */
function usageExportLanesSettled(
  query: UsageSummaryQueryResult,
  activityQuery: UsageSummaryQueryResult,
  activityFallbackQuery: UsageSummaryQueryResult,
): boolean {
  return (
    query.data !== undefined &&
    usageActivityLaneSettled(activityQuery, activityFallbackQuery)
  );
}

/**
 * What the exported image calls the owner it shows. A fixed control (a host
 * below `host.usage.summary@3.0`) reads the person's own usage with no owner
 * to name, so its image names none.
 */
function usageExportOwnerName(
  control: UsageOwnerControl,
  owner: UsageOwnerScope | null,
): string | null {
  if (control.kind !== "picker" || owner === null) return null;
  const value = usageOwnerValue(owner);
  return (
    control.options.find((option) => option.value === value)?.exportName ?? null
  );
}

function usageExportSubheading(
  ownerName: string | null,
  scope: string,
): string {
  return ownerName === null ? scope : `${ownerName} · ${scope}`;
}
