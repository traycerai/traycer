import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import {
  SandboxUsageDetail,
  type SandboxDailyCharges,
} from "@/components/sandboxes/sandbox-usage-detail";
import type { TaskSandboxRows } from "@/hooks/sandboxes/use-task-sandbox-rows";
import { useSandboxUsageSummary } from "@/hooks/usage-analytics/use-sandbox-usage-summary-query";
import type { SandboxReporting } from "@/hooks/usage-analytics/use-task-sandbox-list";
import type { HostRpcRegistry } from "@/lib/host";

/** One sandbox's charges and days, for a report over the task. */
export function TaskSandboxUsage(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly sandboxId: string;
  readonly windowDays: number;
  readonly open: boolean;
  readonly reporting: SandboxReporting;
  readonly taskData: TaskSandboxRows | null;
}): ReactNode {
  const { reporting, sandboxId } = props;
  const query = useSandboxUsageSummary({
    client: props.client,
    epicId: props.epicId,
    sandboxId,
    owner: null,
    windowDays: props.windowDays,
    enabled: props.open && reporting.enabled,
    membershipKey: reporting.membershipKey,
  });
  const summary =
    query.isError || query.isFetching ? null : (query.data ?? null);
  return (
    <SandboxUsageDetail
      epicId={props.epicId}
      sandboxId={sandboxId}
      reportLoading={
        reporting.membershipPending || (query.isEnabled && query.isFetching)
      }
      {...(props.taskData === null ? {} : { taskData: props.taskData })}
      dailyCharges={selectedDailyCharges(
        summary,
        sandboxId,
        props.windowDays,
        query.timezone,
      )}
      lifetimeAwakeMinutes={selectedLifetimeAwake(summary, sandboxId)}
    />
  );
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
