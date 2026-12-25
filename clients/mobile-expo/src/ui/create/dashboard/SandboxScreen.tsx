import {
  fetchSandboxCostViaHttp,
  type SandboxCostFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { sandboxMinutes } from "@/lib/factory-dashboard/dashboard-sandbox-figures";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { buildUsageSeriesScale } from "@/lib/usage-analytics/usage-series-scale";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import type { ComputerClient } from "../../../client";
import { AppText, Group, Row } from "../../parts";
import { useBar } from "../../shell/bar";
import type { TaskRef } from "../../shell/navigator";
import { hostDirectory } from "../../../live/directory/hosts";
import { useReadable } from "../../../live/directory/use-readable";
import { BarChart, CHART_HEIGHT } from "./BarChart";
import { Ghost, Link, Muted } from "./Card";
import { sandboxCharges, useAnswer, type Answer } from "./reads";
import {
  PickProvider,
  TaskScopeProvider,
  usePullToRefresh,
  useTaskScope,
} from "./scope";

type Charges = Answer<"host.usage.sandboxSummary">;
type Cost = Extract<SandboxCostFetchResult, { kind: "ok" }>["cost"];

const SCALE = buildUsageSeriesScale(["Sandbox"]);

interface SandboxProps {
  readonly sandboxId: string;
  readonly name: string;
  /** The period the dashboard showed. */
  readonly windowDays: number;
}

export function SandboxScreen({
  computer,
  task,
  ...sandbox
}: SandboxProps & { computer: ComputerClient; task: TaskRef }) {
  return (
    <TaskScopeProvider computer={computer} task={task}>
      <PickProvider>
        <Sandbox {...sandbox} />
      </PickProvider>
    </TaskScopeProvider>
  );
}

/** One sandbox's own charge. */
function Sandbox({ sandboxId, name, windowDays }: SandboxProps) {
  useBar({ title: name });
  const { computer, task } = useTaskScope();
  const pull = usePullToRefresh();
  const charges = useAnswer(sandboxCharges, {
    epicId: task.id,
    owner: null,
    timezone: getViewerTimeZone(),
    windowDays,
    page: null,
    sandboxId,
  });
  const read = charges.data?.coverage === "unavailable" ? null : charges.data;
  const entry = read?.sandboxes.find((row) => row.sandboxId === sandboxId);
  const waiting = charges.data === null && charges.error === null;
  const { cost, state } = useSandboxNow(computer, sandboxId);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
      refreshControl={<RefreshControl {...pull} />}
    >
      <Group title="Cost">
        {state !== null && <Row title="State" value={state} />}
        <Row
          title="Total awake time"
          value={
            waiting
              ? "Loading…"
              : entry?.lifetimeAwakeMinutes == null
                ? "Unavailable"
                : sandboxMinutes(entry.lifetimeAwakeMinutes)
          }
        />
        {cost === "loading" ? (
          <Row title="Cost" value="Loading…" />
        ) : cost === null ? (
          <Row title="Cost unavailable." tone="muted" />
        ) : (
          <Row
            title="Estimated today"
            value={formatSandboxMillicredits(cost.todayMillicredits)}
          />
        )}
        {cost !== null && cost !== "loading" && (
          <Row
            title={`Charged since ${new Date(cost.charged.sinceCreatedAt).toLocaleDateString()}`}
            value={formatSandboxMillicredits(
              cost.charged.computeMillicredits +
                cost.charged.storageMillicredits,
            )}
          />
        )}
        {cost !== null && cost !== "loading" && (
          <Row
            title="Current rate"
            value={`${formatSandboxMillicredits(cost.currentRateMillicreditsPerHour)} an hour`}
          />
        )}
      </Group>
      <Group title="Daily sandbox cost">
        <View style={styles.chart}>
          {waiting ? (
            <Ghost height={CHART_HEIGHT.wide} />
          ) : charges.data === null ? (
            <>
              <Muted>Unavailable</Muted>
              <Link label="Try again" onPress={() => void charges.refresh()} />
            </>
          ) : (
            <PickProvider>
              <DailyCharges charges={read} days={entry?.days ?? null} />
            </PickProvider>
          )}
        </View>
      </Group>
    </ScrollView>
  );
}

function DailyCharges({
  charges,
  days,
}: {
  charges: Charges | null;
  days: Charges["sandboxes"][number]["days"] | null;
}) {
  const partial = charges?.coverage === "partial";
  const columns = useMemo(
    () => (charges === null || days === null ? [] : columnsOf(charges, days)),
    [charges, days],
  );
  return (
    <>
      {partial && (
        <AppText kind="caption" tone="muted">
          Sandbox charges are still catching up.
        </AppText>
      )}
      {columns.length === 0 ? (
        <Muted>Unavailable</Muted>
      ) : (
        <BarChart
          columns={columns}
          scale={SCALE}
          weekly={false}
          formatValue={dollars}
          caption="Daily sandbox cost"
          totals={null}
          size="wide"
          hides={false}
        />
      )}
    </>
  );
}

function dollars(value: number): string {
  return formatSandboxMillicredits(value * 1000);
}

/** The days of the answer's own window, each with what was charged. */
function columnsOf(
  charges: Charges,
  days: Charges["sandboxes"][number]["days"],
) {
  const { fromAtMs, toAtMs } = charges.window;
  if (toAtMs <= fromAtMs) return [];
  const zone = getViewerTimeZone();
  const [first] = lastNCalendarDays(1, zone, fromAtMs);
  const [last] = lastNCalendarDays(1, zone, toAtMs - 1);
  const count = (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1;
  if (!Number.isSafeInteger(count) || count < 1) return [];
  const amounts = new Map(days.map((day) => [day.date, day.settledAmountMc]));
  return lastNCalendarDays(count, zone, toAtMs - 1).map((day) => {
    const amount = amounts.get(day);
    // A day still being charged is not a day that cost nothing.
    if (amount === undefined && charges.coverage === "partial")
      return { day, total: 0, segments: [] };
    const value = (amount ?? 0) / 1000;
    return { day, total: value, segments: [{ seriesKey: "Sandbox", value }] };
  });
}

/** What the account says of the sandbox now: its state, and its running cost. */
function useSandboxNow(
  computer: ComputerClient,
  sandboxId: string,
): { cost: Cost | "loading" | null; state: string | null } {
  const directory = useMemo(() => {
    const { subscribe, getSnapshot } = hostDirectory(computer);
    return { subscribe, get: getSnapshot };
  }, [computer]);
  const { hosts } = useReadable(directory);
  const state =
    hosts.find((host) => host.sandbox?.summary?.id === sandboxId)?.sandbox
      ?.state ?? null;
  const [cost, setCost] = useState<Cost | "loading" | null>("loading");
  const account = computer.accountReads;
  const read = useCallback(async (): Promise<Cost | null> => {
    const token = account?.bearer() ?? null;
    if (account === undefined || token === null) return null;
    const result = await fetchSandboxCostViaHttp(
      account.server.baseUrl,
      token,
      await account.server.proxyToken(),
      sandboxId,
    );
    return result.kind === "ok" ? result.cost : null;
  }, [account, sandboxId]);
  useEffect(() => {
    let shown = true;
    read()
      .catch(() => null)
      .then((next) => {
        if (shown) setCost(next);
      });
    return () => {
      shown = false;
    };
  }, [read]);
  return { cost, state };
}

const styles = StyleSheet.create({
  page: { paddingBottom: 40 },
  chart: { padding: 14, gap: 8 },
});
