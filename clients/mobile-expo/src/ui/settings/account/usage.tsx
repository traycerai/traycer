import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { ResponseOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";
import {
  describeCostHeadline,
  formatUsd,
  servedByScopeNote,
  usageCostTooltip,
} from "@/lib/usage-analytics/cost-format";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import {
  formatDateRangeLabel,
  formatDayLabel,
} from "@/lib/usage-analytics/format-metric-value";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import {
  buildUsageActivityCalendar,
  isWindowTooWideError,
  USAGE_ACTIVITY_FALLBACK_WINDOW_DAYS,
  USAGE_ACTIVITY_WINDOW_DAYS,
} from "@/lib/usage-analytics/usage-activity";
import {
  buildUsageBreakdownRows,
  buildUsageDayBreakdownRows,
} from "@/lib/usage-analytics/usage-breakdown";
import {
  buildUsageChartColumns,
  buildUsageSeriesScaleForBuckets,
  USAGE_METRICS,
  type UsageChartGroupBy,
  type UsageMetric,
} from "@/lib/usage-analytics/usage-chart-data";
import { buildUsageHarnessSplitRows } from "@/lib/usage-analytics/usage-harness-split";
import {
  buildUsageHostFilterOptions,
  buildUsageHostSplitRows,
  resolveUsageHostName,
  USAGE_ALL_HOSTS_VALUE,
  usageHostFilterHostId,
  usageHostFilterValue,
} from "@/lib/usage-analytics/usage-host-split";
import { USAGE_METRIC_LABELS } from "@/lib/usage-analytics/usage-metric-labels";
import {
  buildUsageStatTiles,
  usageCompletenessAbsentNote,
} from "@/lib/usage-analytics/usage-stat-tiles";
import { useAppearance } from "../../appearance";
import {
  Choice,
  Group,
  Note,
  Page,
  Pending,
  Row,
  rpc,
  Segments,
  useReading,
  type Remote,
} from "../controls";
import { useBarButtons, useSettings } from "../frame";
import type { Cell } from "../machine/cell";
import { fleetOf } from "../machine/fleet";
import {
  Activity,
  DailyChart,
  HarnessSplit,
  ShareRow,
  StatTiles,
} from "./usageCharts";
import {
  UsageImage,
  usageImageButton,
  useUsageImageWidth,
  type UsageImageAction,
} from "./usageImage";
import { sampleSandboxes, sampleSummary } from "./usageSample";

export type UsageSummary = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
export type SandboxSummary = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;

const windows = ["7", "30", "90"] as const;
const groupings: readonly UsageChartGroupBy[] = ["harness", "model"];
const breakdowns = ["model", "day"] as const;
const timezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function summaryOf(
  remote: Remote | null,
  windowDays: number,
  hostId: string | null,
  owner: UsageOwnerScope,
): Promise<UsageSummary> {
  if (remote === null) return Promise.resolve(sampleSummary(windowDays));
  return rpc(remote, "host.usage.summary", {
    timezone: timezone(),
    windowDays,
    epicId: null,
    hostId: hostId ?? undefined,
    owner,
  });
}

/** An older computer refuses a year, and answers a quarter instead. */
async function activityOf(
  remote: Remote | null,
  hostId: string | null,
  owner: UsageOwnerScope,
): Promise<UsageSummary> {
  try {
    return await summaryOf(remote, USAGE_ACTIVITY_WINDOW_DAYS, hostId, owner);
  } catch (error) {
    if (!(error instanceof Error) || !isWindowTooWideError(error)) throw error;
    return summaryOf(
      remote,
      USAGE_ACTIVITY_FALLBACK_WINDOW_DAYS,
      hostId,
      owner,
    );
  }
}

function daysOf({ summary }: UsageSummary): readonly string[] {
  const { windowDays, timezone: zone, endAtExclusive } = summary.window;
  return lastNCalendarDays(windowDays, zone, endAtExclusive - 1);
}

/** The answers of a list other pages share, without its reads that only begin. */
function useAnswer<T>(cell: Cell<T>): T | null {
  return useSyncExternalStore(cell.subscribe, () => cell.getSnapshot().data);
}

export function UsagePanel() {
  const { remote, environments, hostName, computer } = useSettings();
  const [windowDays, setWindowDays] = useState<(typeof windows)[number]>("30");
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const [host, setHost] = useState<string | null>(null);
  const [owner, setOwner] = useState("mine");
  const [groupBy, setGroupBy] = useState<UsageChartGroupBy>("harness");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [breakdown, setBreakdown] =
    useState<(typeof breakdowns)[number]>("model");

  const teams = environments.list.filter(({ kind }) => kind === "team");
  const picked = teams.some(({ id }) => id === owner) ? owner : "mine";
  const scope = useMemo<UsageOwnerScope>(
    () =>
      picked === "mine"
        ? { kind: "mine" }
        : { kind: "environment", environmentId: picked },
    [picked],
  );
  const days = Number(windowDays);
  const usage = useReading(`usage/${windowDays}/${host}/${picked}`, () =>
    summaryOf(remote, days, host, scope),
  );
  const activity = useReading(`activity/${host}/${picked}`, () =>
    activityOf(remote, host, scope),
  );
  // Sandboxes are the account's, so narrowing to one computer leaves them out.
  const sandboxes = useReading(
    `sandboxes/${windowDays}/${picked}`,
    host !== null
      ? null
      : () =>
          remote === null
            ? Promise.resolve(sampleSandboxes())
            : rpc(remote, "host.usage.sandboxSummary", {
                epicId: null,
                owner: scope,
                timezone: timezone(),
                windowDays: days,
                page: null,
                sandboxId: null,
              }),
  );

  const fleet = fleetOf(computer);
  const registered = useAnswer(fleet.hosts);
  const listed = useAnswer(fleet.sandboxes);
  const names = useMemo(() => {
    const known = new Map<string, string>();
    for (const { hostId, displayName } of registered ?? [])
      if (displayName !== null) known.set(hostId, displayName);
    if (remote !== null) known.set(remote.hostId, hostName);
    return known;
  }, [registered, remote, hostName]);
  // Only an answer for every host names the others.
  const [seen, setSeen] = useState<readonly string[]>([]);
  const answered = [usage.data, activity.data].flatMap(
    (answer) => answer?.summary.hostBuckets.map(({ hostId }) => hostId) ?? [],
  );
  if (host === null && answered.some((id) => !seen.includes(id)))
    setSeen([...new Set([...seen, ...answered])]);
  const hosts = buildUsageHostFilterOptions({
    hostNames: names,
    hostIdsWithUsage: seen,
    selectedHostId: host,
  });
  const local = usage.data?.servedBy === "local";
  if (local && host !== null) setHost(null);

  // A computer that has answered names every method it has.
  const unsupported =
    usage.failed &&
    remote !== null &&
    remote.unaryVersion("epic.listTasks") !== null &&
    remote.unaryVersion("host.usage.summary") === null;
  const [exporting, setExporting] = useState<UsageImageAction | null>(null);
  const finishExport = useCallback(() => setExporting(null), []);
  const imageWidth = useUsageImageWidth();
  const exportButton = usageImageButton(
    exporting === null &&
      usage.data !== null &&
      (activity.data !== null || activity.failed),
    setExporting,
  );
  useBarButtons("right", exportButton === null ? [] : [exportButton]);

  const models = (answer: UsageSummary, still: number | null) => (
    <Models
      answer={answer}
      metric={metric}
      names={names}
      hostScope={host === null ? null : resolveUsageHostName(host, names)}
      groupBy={groupBy}
      setGroupBy={(next) => {
        setHidden(new Set());
        setGroupBy(next);
      }}
      hidden={hidden}
      setHidden={setHidden}
      still={still}
    />
  );
  const year = activity.data;
  const dayCalendar = useMemo(
    () =>
      year === null
        ? null
        : buildUsageActivityCalendar(
            daysOf(year),
            year.summary.buckets,
            metric,
          ),
    [year, metric],
  );
  const calendar = (still: number | null) => (
    <Group title="Activity">
      {dayCalendar !== null ? (
        <Activity metric={metric} calendar={dayCalendar} still={still} />
      ) : still === null ? (
        <Pending label="activity" reading={activity} />
      ) : (
        <Row label="Couldn't load activity." />
      )}
    </Group>
  );

  return (
    <>
      <Page
        refresh={() =>
          Promise.all([
            usage.refresh(),
            activity.refresh(),
            sandboxes.refresh(),
          ])
        }
      >
        <Segments
          label="Window"
          options={windows}
          value={windowDays}
          onChange={setWindowDays}
          display={(value) => `${value} days`}
        />
        <Group
          footer={
            usage.data === null
              ? undefined
              : formatDateRangeLabel(daysOf(usage.data))
          }
        >
          <Choice
            label="Usage for"
            options={["mine", ...teams.map(({ id }) => id)]}
            value={picked}
            onChange={setOwner}
            display={(value) =>
              teams.find(({ id }) => id === value)?.label ?? "My usage"
            }
          />
          {local ? (
            <Row label="Host" value={hostName} />
          ) : (
            <Choice
              label="Host"
              options={[
                USAGE_ALL_HOSTS_VALUE,
                ...hosts.map((row) => row.hostId),
              ]}
              value={usageHostFilterValue(host)}
              onChange={(value) => setHost(usageHostFilterHostId(value))}
              display={(value) =>
                value === USAGE_ALL_HOSTS_VALUE
                  ? "All hosts"
                  : resolveUsageHostName(value, names)
              }
            />
          )}
          <Choice
            label="Measure"
            options={USAGE_METRICS}
            value={metric}
            onChange={setMetric}
            display={(value) => USAGE_METRIC_LABELS[value]}
          />
        </Group>
        {host === null && !local && (
          <Sandboxes
            reading={sandboxes}
            usage={usage.data}
            nameOf={(id) =>
              listed?.find((row) => row.id === id && row.state !== "destroyed")
                ?.displayName ?? "Unavailable"
            }
          />
        )}
        {usage.data === null ? (
          unsupported ? (
            <Group>
              <Row
                label={`Usage isn't available on ${hostName} yet`}
                detail="This host predates usage analytics. Update it to see token and cost usage here."
              />
            </Group>
          ) : (
            <Pending label="usage" reading={usage} />
          )
        ) : (
          <>
            {models(usage.data, null)}
            {calendar(null)}
          </>
        )}
        {usage.data !== null && (
          <Breakdown answer={usage.data} by={breakdown} setBy={setBreakdown} />
        )}
      </Page>
      {exporting !== null && usage.data !== null && (
        <UsageImage
          action={exporting}
          fileName={`traycer-usage-${windowDays}d.png`}
          subheading={[
            picked === "mine" ? "My usage" : "Team",
            formatDateRangeLabel(daysOf(usage.data)),
            USAGE_METRIC_LABELS[metric],
          ].join(" · ")}
          onDone={finishExport}
        >
          {models(usage.data, imageWidth)}
          {calendar(imageWidth)}
        </UsageImage>
      )}
    </>
  );
}

function Headline({
  value,
  detail,
}: {
  value: string;
  detail: readonly (string | null)[];
}) {
  const { colors } = useAppearance();
  return (
    <View style={{ padding: 16, gap: 4 }}>
      <Text
        selectable
        style={{
          color: colors.text,
          fontSize: 28,
          fontWeight: "700",
          fontVariant: ["tabular-nums"],
        }}
      >
        {value}
      </Text>
      {detail.map(
        (line) =>
          line !== null && (
            <Text
              key={line}
              style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}
            >
              {line}
            </Text>
          ),
      )}
    </View>
  );
}

function Models({
  answer,
  metric,
  names,
  hostScope,
  groupBy,
  setGroupBy,
  hidden,
  setHidden,
  still,
}: {
  answer: UsageSummary;
  metric: UsageMetric;
  names: ReadonlyMap<string, string>;
  hostScope: string | null;
  groupBy: UsageChartGroupBy;
  setGroupBy: (value: UsageChartGroupBy) => void;
  hidden: ReadonlySet<string>;
  setHidden: (hidden: ReadonlySet<string>) => void;
  /** The width of the image being made, which leaves the computers out. */
  still: number | null;
}) {
  const { colors } = useAppearance();
  const { summary, coverage, servedBy } = answer;
  const { totals, buckets } = summary;
  const headline = describeCostHeadline(totals, coverage);
  const harnesses = buildUsageSeriesScaleForBuckets(buckets, "harness");
  const scale =
    groupBy === "harness"
      ? harnesses
      : buildUsageSeriesScaleForBuckets(buckets, "model");
  const hosts = buildUsageHostSplitRows(summary.hostBuckets, names);
  return (
    <>
      <Group
        title="Models"
        footer={
          totals.factCount === 0
            ? undefined
            : usageCostTooltip(totals, coverage)
        }
      >
        <Headline
          value={headline.amount}
          detail={[headline.footnote, servedByScopeNote(servedBy, hostScope)]}
        />
        <HarnessSplit
          rows={buildUsageHarnessSplitRows(buckets)}
          scale={harnesses}
        />
      </Group>
      {still === null && hosts.length > 1 && (
        <Group title="By host">
          {hosts.map((row) => (
            <ShareRow
              key={row.hostId}
              label={row.name}
              color={colors.primary}
              share={row.shareOfCost}
              costUsd={row.costUsd}
              tokens={row.tokens}
            />
          ))}
        </Group>
      )}
      <View style={{ gap: 8 }}>
        <StatTiles tiles={buildUsageStatTiles(totals, buckets)} />
        {usageCompletenessAbsentNote(summary.usageCompletenessBreakdown) !==
          null && (
          <Note>
            {usageCompletenessAbsentNote(summary.usageCompletenessBreakdown)}
          </Note>
        )}
      </View>
      <Group title="By day">
        {still === null && (
          <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
            <Segments
              label="Group the chart by"
              options={groupings}
              value={groupBy}
              onChange={setGroupBy}
              display={(value) => (value === "harness" ? "Harness" : "Model")}
            />
          </View>
        )}
        <DailyChart
          key={groupBy}
          columns={buildUsageChartColumns({
            days: daysOf(answer),
            buckets,
            scale,
            metric,
            groupBy,
          })}
          scale={scale}
          metric={metric}
          hidden={hidden}
          onHide={setHidden}
          still={still}
        />
      </Group>
    </>
  );
}

function Breakdown({
  answer,
  by,
  setBy,
}: {
  answer: UsageSummary;
  by: (typeof breakdowns)[number];
  setBy: (value: (typeof breakdowns)[number]) => void;
}) {
  const { buckets } = answer.summary;
  const rows =
    by === "model"
      ? buildUsageBreakdownRows(buckets).map((row) => ({
          key: JSON.stringify([row.harnessId, row.model]),
          label: row.model,
          lead: `${row.harnessId} · `,
          row,
        }))
      : buildUsageDayBreakdownRows(buckets).map((row) => ({
          key: row.day,
          label: formatDayLabel(row.day),
          lead: "",
          row,
        }));
  return (
    <View style={{ gap: 12 }}>
      <Segments
        label="Break down by"
        options={breakdowns}
        value={by}
        onChange={setBy}
        display={(value) => (value === "model" ? "By model" : "By day")}
      />
      <Group>
        {rows.length === 0 && <Row label="No usage in this window" />}
        {rows.map(({ key, label, lead, row }) => (
          <Row
            key={key}
            label={label}
            detail={`${lead}${row.factCount} ${row.factCount === 1 ? "turn" : "turns"} · ${row.tokens.toLocaleString()} tokens`}
            value={formatUsd(row.costUsd)}
          />
        ))}
      </Group>
    </View>
  );
}

const minutes = (value: number | null) =>
  value === null ? "Unavailable" : formatSandboxUsageMinutes(value);

function Sandboxes({
  reading,
  usage,
  nameOf,
}: {
  reading: {
    readonly data: SandboxSummary | null;
    readonly failed: boolean;
    readonly refresh: () => Promise<void>;
  };
  usage: UsageSummary | null;
  /** A destroyed sandbox leaves the account's list while its charges remain. */
  nameOf: (sandboxId: string) => string;
}) {
  const { data } = reading;
  if (data === null)
    return (
      <Group title="Sandboxes">
        <Pending label="sandbox usage" reading={reading} />
      </Group>
    );
  if (data.coverage === "unavailable")
    return (
      <Group title="Sandboxes">
        <Row label="Sandbox usage unavailable." />
      </Group>
    );
  const partial = data.coverage === "partial";
  const charges = data.sandboxes.map((row) => row.settledAmountMc);
  const total = charges.reduce<number>((sum, charge) => sum + (charge ?? 0), 0);
  const known = partial
    ? charges.some((charge) => charge !== null)
    : charges.every((charge) => charge !== null);
  // One total needs a complete price on both halves.
  const complete =
    usage !== null &&
    usage.servedBy === "cloud" &&
    usage.coverage.unpricedFactCount === 0 &&
    usage.summary.usageCompletenessBreakdown.partial === 0 &&
    usage.summary.usageCompletenessBreakdown.absent === 0;
  const estimated = complete && usage.summary.totals.factCount > 0;
  return (
    <>
      <Group>
        <Headline
          value={
            complete && known
              ? `${formatUsd(usage.summary.totals.knownCostUsd + total / 1000)}${estimated ? "*" : ""}`
              : "Total unavailable"
          }
          detail={[
            estimated ? "* model usage if billed at full API rate" : null,
          ]}
        />
        <Row
          label="Models"
          value={
            complete
              ? `${formatUsd(usage.summary.totals.knownCostUsd)}${estimated ? "*" : ""}`
              : "Unavailable"
          }
        />
        <Row
          label="Sandboxes"
          value={known ? formatSandboxMillicredits(total) : "Unavailable"}
        />
      </Group>
      <Group
        title="Sandboxes"
        footer={partial ? "Sandbox charges are still catching up." : undefined}
      >
        {data.sandboxes.length === 0 && (
          <Row
            label={
              partial
                ? "No sandbox charges yet."
                : "No sandbox usage in this period."
            }
          />
        )}
        {data.sandboxes.map((row) => (
          <Row
            key={row.sandboxId}
            label={nameOf(row.sandboxId)}
            detail={`Awake ${minutes(row.awakeMinutes)} · Suspended ${minutes(row.suspendedMinutes)}`}
            value={
              row.settledAmountMc === null
                ? "Unavailable"
                : formatSandboxMillicredits(row.settledAmountMc)
            }
          />
        ))}
      </Group>
    </>
  );
}
