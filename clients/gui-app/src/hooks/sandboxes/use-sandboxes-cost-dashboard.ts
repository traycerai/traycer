import { useMemo, useState } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  isTransientHostRpcFailure,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostSandboxUsageSummaryResponse,
  UsageOwnerScope,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useSandboxResourcesQuery } from "@/hooks/sandboxes/use-sandbox-resources-query";
import { useAccountUsageClient } from "@/hooks/usage-analytics/use-account-usage-client";
import { useSandboxUsagePages } from "@/hooks/usage-analytics/use-sandbox-usage-summary-query";
import { readableSummary } from "@/hooks/usage-analytics/use-task-sandbox-view";
import type { UsageSummaryWindowDays } from "@/hooks/usage-analytics/use-usage-summary-query";
import type { HostRpcRegistry } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { isMobileApp } from "@/lib/mobile-app";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { sandboxRosterName } from "@/lib/usage-analytics/sandbox-roster-name";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { requestUsageSandboxesPage } from "@/stores/usage-analytics/usage-page-request-store";

export const SANDBOX_DASHBOARD_TOP_ROWS = 5;
const DEFAULT_DASHBOARD_WINDOW_DAYS: UsageSummaryWindowDays = 7;
const HISTORY_PROBE_WINDOW_DAYS: UsageSummaryWindowDays = 90;

export interface TopChargedSandboxRow {
  readonly sandboxId: string;
  readonly name: string | undefined;
  readonly settledAmountMc: number;
}

export interface SandboxesCostDashboardState {
  readonly visible: boolean;
  /**
   * True whenever the card is currently drawing a Today bar. While true, the
   * summary strip leaves "$X today" out of its Costing cell so two different
   * amounts labeled "today" never appear side by side.
   */
  readonly showsTodayBar: boolean;
  /** The value for the summary strip's Costing cell (`null` while the Today bar is drawn). */
  readonly stripTodayMc: number | null;
  readonly windowDays: UsageSummaryWindowDays;
  readonly onWindowDaysChange: (windowDays: UsageSummaryWindowDays) => void;
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly dailyAvailable: boolean;
  readonly empty: boolean;
  readonly catchingUp: boolean;
  readonly retrying: boolean;
  readonly onRetry: () => void;
  readonly days: readonly string[];
  readonly todayDate: string;
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly topRows: readonly TopChargedSandboxRow[];
  readonly onOpenUsage: (sandboxId: string | null) => void;
}

function ownerForConfiguration(
  configuration: SandboxPageConfiguration,
): UsageOwnerScope {
  if (configuration.kind === "personal") return { kind: "mine" };
  return configuration.environmentId === null
    ? { kind: "none" }
    : { kind: "environment", environmentId: configuration.environmentId };
}

function isSummaryEmpty(summary: HostSandboxUsageSummaryResponse): boolean {
  if (summary.coverage !== "complete") return false;
  if (summary.sandboxes.length > 0) return false;
  const totals = summary.totals;
  if (totals === null) return true;
  return totals.settledAmountMc === 0 && totals.days.length === 0;
}

/**
 * True when the summary carries daily totals usable for the bar chart and
 * accessible table: every daily point falls inside the plotted `days` axis and
 * their sum equals `totals.settledAmountMc`. Rejects upgraded `@1` responses,
 * older servers that omitted `days` on a nonzero total, and out-of-window
 * points, while allowing legitimate `@2` net-zero periods whose same-day
 * offsets collapse to `days: []`.
 */
function hasUsableDailyTotals(
  summary: HostSandboxUsageSummaryResponse | null,
  days: readonly string[],
  supportsDailyTotals: boolean,
): boolean {
  if (!supportsDailyTotals || summary === null || summary.totals === null) {
    return false;
  }
  const { totals } = summary;
  const inWindow = new Set(days);
  let plottedSum = 0;
  for (const point of totals.days) {
    if (!inWindow.has(point.date)) return false;
    plottedSum += point.settledAmountMc;
  }
  return plottedSum === totals.settledAmountMc;
}

function hasSandboxActivity(input: {
  readonly listedTotal: number | null;
  readonly todayMc: number | null;
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly empty: boolean;
}): boolean {
  if (input.listedTotal !== null && input.listedTotal > 0) return true;
  if (input.todayMc !== null && input.todayMc > 0) return true;
  return input.summary !== null && !input.empty;
}

interface DashboardReadFlags {
  readonly loading: boolean;
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly unavailable: boolean;
  readonly empty: boolean;
  readonly catchingUp: boolean;
  readonly hasActivity: boolean;
}

function deriveDashboardFlags(input: {
  readonly hasOwner: boolean;
  readonly waitingForHost: boolean;
  readonly queryLoading: boolean;
  readonly queryEnabled: boolean;
  readonly hostCanRead: boolean;
  readonly unread: boolean;
  readonly queryData: HostSandboxUsageSummaryResponse | undefined;
  readonly listedTotal: number | null;
  readonly todayMc: number | null;
}): DashboardReadFlags {
  const loading =
    input.hasOwner && (input.queryLoading || input.waitingForHost);
  const canRead = input.hostCanRead && input.hasOwner && !input.unread;
  const rawSummary =
    input.hasOwner && input.queryEnabled && !input.unread
      ? (input.queryData ?? null)
      : null;
  const summary = loading ? null : readableSummary(rawSummary);
  const empty = summary !== null && isSummaryEmpty(summary);
  return {
    loading,
    summary,
    unavailable: !loading && (!canRead || summary === null),
    empty,
    catchingUp: summary?.coverage === "partial",
    hasActivity: hasSandboxActivity({
      listedTotal: input.listedTotal,
      todayMc: input.todayMc,
      summary,
      empty,
    }),
  };
}

function shouldRedialOnRetry(input: {
  readonly unread: boolean;
  readonly error: HostRpcError | null;
  readonly activeHostId: string | null;
}): string | null {
  if (!input.unread || input.error === null || input.activeHostId === null) {
    return null;
  }
  return isTransientHostRpcFailure(input.error) ? input.activeHostId : null;
}

function isShowingTodayBar(input: {
  readonly visible: boolean;
  readonly flags: DashboardReadFlags;
  readonly dailyAvailable: boolean;
  readonly endsOnToday: boolean;
}): boolean {
  return (
    input.visible &&
    !input.flags.loading &&
    !input.flags.unavailable &&
    !input.flags.empty &&
    input.dailyAvailable &&
    input.endsOnToday
  );
}

/**
 * Checks the full 90-day history when the list and default 7-day period are
 * both empty, so an account whose only charge was a destroyed sandbox earlier
 * in the quarter still sees the card and its 30 / 90 day picker.
 */
function useHistoricalSandboxActivity(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly enabled: boolean;
}): boolean {
  const probe = useSandboxUsagePages({
    client: input.client,
    scope: { epicId: null, owner: input.owner },
    windowDays: HISTORY_PROBE_WINDOW_DAYS,
    sortBy: "charge",
    pageRows: 1,
    enabled: input.enabled,
    membershipKey: null,
  });
  if (!input.enabled || probe.query.isLoading || probe.unread) return false;
  const summary = readableSummary(probe.query.data ?? null);
  return summary !== null && !isSummaryEmpty(summary);
}

function useDashboardHostReadiness() {
  const { client, activeHostId, cloudAuthorized, needsPool } =
    useAccountUsageClient();
  const pool = activeHostId === POOL_HOST_ID;
  const support = useHostMethodSupport(
    activeHostId,
    "host.usage.sandboxSummary",
  );
  const negotiatedVersion = useHostNegotiatedMethodVersion(
    client,
    "host.usage.sandboxSummary",
  );
  const missingPool = needsPool && (client === null || support === false);
  const canRead =
    cloudAuthorized && !missingPool && client !== null && support !== false;
  return {
    client,
    activeHostId,
    canRead,
    queryEnabled: canRead && (!pool || support === true),
    waitingForHost: canRead && pool && support === null,
    supportsDailyTotals:
      negotiatedVersion === null ||
      (negotiatedVersion !== false && negotiatedVersion.major >= 2),
  };
}

function useTopChargeRows(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly windowDays: UsageSummaryWindowDays;
  readonly timezone: string;
  readonly visible: boolean;
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly listedNames: ReadonlyMap<string, string>;
}): readonly TopChargedSandboxRow[] {
  const sliced = (input.summary?.sandboxes ?? []).slice(
    0,
    SANDBOX_DASHBOARD_TOP_ROWS,
  );
  // The installed mobile app reads no sandbox resources; match Settings › Usage
  // so every named row here keeps its name when opened there.
  const needsRoster =
    !isMobileApp() &&
    input.visible &&
    input.client !== null &&
    input.owner.kind !== "none" &&
    sliced.some((entry) => !input.listedNames.has(entry.sandboxId));
  const roster = useSandboxResourcesQuery({
    client: input.client,
    scope: {
      kind: "owner",
      owner: input.owner.kind === "none" ? { kind: "mine" } : input.owner,
    },
    window: { kind: "calendar", days: input.windowDays },
    timezone: input.timezone,
    enabled: needsRoster,
  });
  const rosterEntries = roster.data?.sandboxes ?? [];
  return sliced.flatMap((entry) =>
    entry.settledAmountMc === null
      ? []
      : [
          {
            sandboxId: entry.sandboxId,
            name:
              input.listedNames.get(entry.sandboxId) ??
              sandboxRosterName(rosterEntries, entry.sandboxId),
            settledAmountMc: entry.settledAmountMc,
          },
        ],
  );
}

/**
 * Reads the configuration's sandbox cost summary (totals, daily totals, and
 * top 5 charged sandboxes) in one `host.usage.sandboxSummary` call.
 * Hoisted beside `SandboxesSummaryStrip` so the strip knows synchronously
 * whether the card is currently showing a Today bar.
 */
export function useSandboxesCostDashboard(input: {
  readonly configuration: SandboxPageConfiguration;
  readonly listedNames: ReadonlyMap<string, string>;
  readonly listedTotal: number | null;
  readonly todayMc: number | null;
}): SandboxesCostDashboardState {
  const { configuration, listedNames, listedTotal, todayMc } = input;
  const [windowDays, setWindowDays] = useState<UsageSummaryWindowDays>(
    DEFAULT_DASHBOARD_WINDOW_DAYS,
  );
  const [everShown, setEverShown] = useState(false);
  const owner = useMemo(
    () => ownerForConfiguration(configuration),
    [configuration],
  );
  const hasOwner = owner.kind !== "none";
  const host = useDashboardHostReadiness();
  const pages = useSandboxUsagePages({
    client: host.client,
    scope: { epicId: null, owner },
    windowDays,
    sortBy: "charge",
    pageRows: SANDBOX_DASHBOARD_TOP_ROWS,
    enabled: host.queryEnabled && hasOwner,
    membershipKey: null,
  });
  const { query, timezone, todayDate, unread } = pages;
  const viewerId = useCloudChatViewerId();
  const scopeKey = useMemo(
    () => ({
      client: host.client,
      viewerId,
      activeHostId: host.activeHostId,
      owner,
      windowDays,
      timezone,
    }),
    [host.client, viewerId, host.activeHostId, owner, windowDays, timezone],
  );
  const [pendingRetry, setPendingRetry] = useState<typeof scopeKey | null>(
    null,
  );
  const flags = deriveDashboardFlags({
    hasOwner,
    waitingForHost: host.waitingForHost,
    queryLoading: query.isLoading,
    queryEnabled: query.isEnabled,
    hostCanRead: host.canRead,
    unread,
    queryData: query.data,
    listedTotal,
    todayMc,
  });
  const needsHistoryProbe =
    host.queryEnabled &&
    hasOwner &&
    !everShown &&
    windowDays !== HISTORY_PROBE_WINDOW_DAYS &&
    !flags.hasActivity &&
    flags.empty;
  const hasHistoricalActivity = useHistoricalSandboxActivity({
    client: host.client,
    owner,
    enabled: needsHistoryProbe,
  });
  const anyActivity = flags.hasActivity || hasHistoricalActivity;
  if (anyActivity && !everShown) setEverShown(true);
  const visible = everShown || anyActivity;
  const topRows = useTopChargeRows({
    client: host.client,
    owner,
    windowDays,
    timezone,
    visible,
    summary: flags.summary,
    listedNames,
  });
  const days = useMemo(
    () =>
      flags.summary === null
        ? []
        : lastNCalendarDays(
            windowDays,
            timezone,
            flags.summary.window.toAtMs - 1,
          ),
    [flags.summary, windowDays, timezone],
  );
  const dailyAvailable = hasUsableDailyTotals(
    flags.summary,
    days,
    host.supportsDailyTotals,
  );
  const { openSettings } = useSystemTabModalActions();
  const onRetry = (): void => {
    const redialHostId = shouldRedialOnRetry({
      unread,
      error: query.error,
      activeHostId: host.activeHostId,
    });
    if (redialHostId !== null) redialHostForRetry(redialHostId);
    setPendingRetry(scopeKey);
    void query.refetch({ cancelRefetch: false }).finally(() => {
      setPendingRetry((current) => (current === scopeKey ? null : current));
    });
  };
  const showsTodayBar = isShowingTodayBar({
    visible,
    flags,
    dailyAvailable,
    endsOnToday: days.at(-1) === todayDate,
  });
  return {
    visible,
    showsTodayBar,
    stripTodayMc: showsTodayBar ? null : todayMc,
    windowDays,
    onWindowDaysChange: setWindowDays,
    loading: flags.loading,
    unavailable: flags.unavailable,
    dailyAvailable,
    empty: flags.empty,
    catchingUp: flags.catchingUp,
    retrying: query.isFetching && pendingRetry === scopeKey,
    onRetry,
    days,
    todayDate,
    summary: flags.summary,
    topRows,
    onOpenUsage: (sandboxId) => {
      requestUsageSandboxesPage({ owner, windowDays, sandboxId });
      openSettings({
        section: "usage",
        resetToGeneral: false,
        tab: null,
        draft: null,
        hostId: null,
      });
    },
  };
}
