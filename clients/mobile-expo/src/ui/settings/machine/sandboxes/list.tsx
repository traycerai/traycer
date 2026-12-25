import { impactAsync, ImpactFeedbackStyle, selectionAsync } from "expo-haptics";
import { useMemo, useState, type ReactNode } from "react";
import {
  FlatList,
  Linking,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  SANDBOX_KIND_FILTER_LABEL,
  SANDBOX_ROW_FILTER_NONE,
  SANDBOX_STARTER_FILTER_LABEL,
  UNSTARTED_AUTOMATIONS,
  automationsRowPurpose,
  sandboxFilterCount,
  sandboxRowAwake,
  sandboxRowMatches,
  sandboxRowSelectable,
  sandboxTeamUsageUrl,
  sandboxesAwakePrice,
  unstartedAutomationsMatches,
  type SandboxKindFilter,
  type SandboxPageConfiguration,
  type SandboxRowCost,
  type SandboxRowFilter,
  type SandboxRowPurpose,
  type SandboxRowStatus,
  type SandboxSegment,
  type SandboxStarterFilter,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  SANDBOX_LIST_FAILED,
  UNPRICED_AWAKE_RATE,
  hoverTodayCost,
} from "@/lib/sandboxes/sandbox-strings";
import type {
  SandboxCost,
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import { environment } from "../../../auth/environment";
import { useAppearance } from "../../../appearance";
import type { MenuItem } from "../../../shell/bar";
import { ContextMenu, MenuButton } from "../../../shell/menu";
import {
  Field,
  Group,
  MainButton,
  Note,
  Page,
  Pending,
  Row,
  ScopeLine,
  Segments,
  Symbol,
  useGrouped,
  useListProps,
} from "../../controls";
import { useBarButtons, useSettings } from "../../frame";
import { useCell } from "../cell";
import { useCosts } from "./costs";
import { CreateSheet, createTitle } from "./create";
import { SandboxPage } from "./detail";
import { menuSymbol, useSandboxMenu } from "./menu";
import {
  hostFacts,
  rowView,
  useActivity,
  useHostFacts,
  useResumePending,
  useHostTurns,
  useMinute,
  useNamedRows,
  usePeeks,
  useSandboxService,
  useSettingsFacts,
  useStarting,
  useUnstartedAutomations,
  type Configurations,
  type NamedRow,
} from "./model";
import { DangerButton, Dot, ReadFailed, StatusLine, costWords } from "./parts";
import { DestroySelectedSheet } from "./sheets";
import {
  useAutomationTerminal,
  useStartOnNew,
  type AutomationTerminal,
} from "./terminal";

const KINDS: readonly SandboxKindFilter[] = [
  "all",
  "sandbox",
  "agent",
  "automation",
];
const STARTERS: readonly SandboxStarterFilter[] = [
  "anyone",
  "you",
  "agent",
  "others",
];
const SEGMENTS: readonly SandboxSegment[] = ["all", "awake", "asleep"];
const UNSTARTED = "unstarted-automations";

interface ListState {
  readonly filter: SandboxRowFilter;
  readonly setFilter: (filter: SandboxRowFilter) => void;
}

/** The environment's day in credits, sandboxes destroyed today included. */
function todayTotal(
  costs: UserSandboxCost | null,
  rows: readonly NamedRow[],
  configuration: SandboxPageConfiguration,
  teamEnvironmentIds: ReadonlySet<string>,
): number | null {
  if (costs === null) return null;
  if (costs.todayByEnvironment.length > 0)
    return costs.todayByEnvironment
      .filter(({ environmentId }) =>
        configuration.kind === "team"
          ? environmentId === configuration.environmentId
          : !teamEnvironmentIds.has(environmentId),
      )
      .reduce((sum, day) => sum + day.todayMillicredits, 0);
  const ids = new Set(rows.map(({ row }) => row.id));
  return costs.sandboxes
    .filter((cost) => ids.has(cost.sandboxId))
    .reduce((sum, cost) => sum + cost.todayMillicredits, 0);
}

/** Rows keep their places until one joins, leaves, wakes or rests. */
function useKeptOrder(rows: readonly NamedRow[]): readonly NamedRow[] {
  const signature = rows
    .map(({ row }) => `${row.id} ${row.state} ${sandboxRowAwake(row)}`)
    .sort()
    .join("\n");
  const [kept, setKept] = useState({ signature, ids: idsOf(rows) });
  if (kept.signature !== signature) setKept({ signature, ids: idsOf(rows) });
  return useMemo(() => {
    const byId = new Map(rows.map((named) => [named.row.id, named]));
    return kept.ids.flatMap((id) => byId.get(id) ?? []);
  }, [rows, kept.ids]);
}

const idsOf = (rows: readonly NamedRow[]) => rows.map(({ row }) => row.id);

/** The awake rows whose host last said that nothing runs on them. */
function useNothingRunning(rows: readonly NamedRow[]): ReadonlySet<string> {
  const service = useSandboxService();
  const now = useMinute();
  const awake = useMemo(
    () =>
      service.account === null
        ? []
        : rows.map(({ row }) => row).filter(sandboxRowAwake),
    [rows, service],
  );
  const hosts = usePeeks(
    useMemo(
      () => awake.map((row) => service.status.of(row.hostId)),
      [awake, service],
    ),
  );
  return useMemo(
    () =>
      new Set(
        awake
          .filter(
            (row, index) =>
              hostFacts(row, hosts[index] ?? null, now).nothingRunning === true,
          )
          .map((row) => row.id),
      ),
    [awake, hosts, now],
  );
}

/** An environment's sandboxes, what they cost together, and each one's page. */
export function SandboxList({
  tabs,
  configuration,
  configurations,
  state: { filter, setFilter },
}: {
  tabs: ReactNode;
  configuration: SandboxPageConfiguration;
  configurations: Configurations;
  state: ListState;
}) {
  const service = useSandboxService();
  const { remote, push, present } = useSettings();
  const { colors } = useAppearance();
  const insets = useSafeAreaInsets();
  const list = useListProps();
  const listed = useCell(service.fleet.sandboxes);
  const environments = useCell(service.fleet.environments);
  const costs = useCosts();
  const now = useMinute();
  const rows = useKeptOrder(useNamedRows(configuration, configurations));
  const unstarted = useUnstartedAutomations(
    configuration,
    rows.map(({ row }) => row),
  );
  const startOnNew = useStartOnNew(configuration);
  // Held here: its row leaves the list once the sandbox is created.
  const unstartedTerminal = useAutomationTerminal(null, configuration);
  useHostTurns(rows);
  const nothingRunning = useNothingRunning(rows);
  const [ticked, setTicked] = useState<ReadonlySet<string> | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const viewerUserId = remote?.userId ?? null;
  const total = rows.length + (unstarted ? 1 : 0);
  const awake = rows.filter(({ row }) => sandboxRowAwake(row)).length;
  const shown = rows.filter(({ row, name }) =>
    sandboxRowMatches(
      { ...row, displayName: name },
      nothingRunning.has(row.id),
      filter,
      viewerUserId,
    ),
  );
  const items: readonly (NamedRow | typeof UNSTARTED)[] =
    unstarted && unstartedAutomationsMatches(filter)
      ? [UNSTARTED, ...shown]
      : shown;
  const tickable = shown
    .map(({ row }) => row)
    .filter((row) => sandboxRowSelectable(row));
  // A tick goes for good once its row is not shown or cannot be ticked.
  if (
    ticked !== null &&
    [...ticked].some((id) => !tickable.some((row) => row.id === id))
  )
    setTicked(
      new Set(tickable.map((row) => row.id).filter((id) => ticked.has(id))),
    );
  const selected = tickable.filter((row) => ticked?.has(row.id) ?? false);
  const read =
    listed.data !== null &&
    (configuration.kind === "team" || environments.data !== null);

  const create = () =>
    present({
      title: createTitle(configuration),
      body: (
        <CreateSheet
          configuration={configuration}
          configurations={configurations}
        />
      ),
      detents: [0.92],
    });
  const all = selected.length === tickable.length;
  useBarButtons(
    "right",
    ticked !== null
      ? [
          {
            label: all ? "Deselect All" : "Select All",
            symbol: null,
            disabled: tickable.length === 0,
            menu: null,
            onPress: () =>
              setTicked(new Set(all ? [] : tickable.map((row) => row.id))),
          },
          {
            label: "Done",
            symbol: null,
            disabled: false,
            menu: null,
            onPress: () => setTicked(null),
          },
        ]
      : [
          ...(rows.some(({ row }) => row.kind !== "automation")
            ? [
                {
                  label: "Select",
                  symbol: null,
                  disabled: false,
                  menu: null,
                  onPress: () => setTicked(new Set<string>()),
                },
              ]
            : []),
          {
            label: createTitle(configuration),
            symbol: "plus" as const,
            disabled: false,
            menu: null,
            onPress: create,
          },
        ],
  );

  if (!read) {
    const reading = listed.data === null ? listed : environments;
    return (
      <Page refresh={service.refresh}>
        {tabs}
        {reading.failed ? (
          <ReadFailed
            label={SANDBOX_LIST_FAILED}
            error={reading.error}
            busy={reading.loading}
            onRetry={() => void reading.refresh()}
          />
        ) : (
          <Pending label="sandboxes" reading={reading} />
        )}
      </Page>
    );
  }

  const today = todayTotal(
    costs.data,
    rows,
    configuration,
    configurations.teamEnvironmentIds,
  );
  const costBySandbox = new Map(
    (costs.data?.sandboxes ?? []).map((cost) => [cost.sandboxId, cost]),
  );
  const summary =
    total > 0 || configuration.kind === "team" || (today ?? 0) > 0;
  return (
    <>
      <FlatList
        {...list}
        contentContainerStyle={[
          list.contentContainerStyle,
          ticked !== null && { paddingBottom: insets.bottom + 96 },
        ]}
        data={items}
        extraData={ticked}
        keyExtractor={(item) => (item === UNSTARTED ? item : item.row.id)}
        refreshControl={
          <RefreshControl
            tintColor={colors.muted}
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void service.refresh().finally(() => setRefreshing(false));
            }}
          />
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <ScopeLine />
            {tabs}
            {summary && (
              <Summary
                awake={awake}
                total={total}
                price={sandboxesAwakePrice(rows.map(({ row }) => row))}
                today={today}
                team={
                  configuration.kind === "team" ? configuration.teamName : null
                }
                nothingRunning={nothingRunning.size}
                onReview={() =>
                  setFilter({
                    ...SANDBOX_ROW_FILTER_NONE,
                    nothingRunning: true,
                  })
                }
              />
            )}
            {total === 0 ? (
              <>
                <Note>No sandboxes yet.</Note>
                <MainButton
                  label="New task"
                  busy={false}
                  disabled={false}
                  onPress={startOnNew}
                />
              </>
            ) : (
              <Toolbar
                filter={filter}
                awake={awake}
                total={total}
                onChange={setFilter}
              />
            )}
          </View>
        }
        ListEmptyComponent={
          total === 0 ? undefined : <Note>No sandboxes match.</Note>
        }
        renderItem={({ item, index }) => {
          const edge = {
            first: index === 0,
            last: index === items.length - 1,
          };
          if (item === UNSTARTED)
            return (
              <Card {...edge}>
                <Unstarted
                  configuration={configuration}
                  terminal={unstartedTerminal}
                  selecting={ticked !== null}
                />
              </Card>
            );
          const { row, name } = item;
          return (
            <Card {...edge}>
              <SandboxListRow
                named={item}
                configuration={configuration}
                configurations={configurations}
                cost={costBySandbox.get(row.id) ?? null}
                viewerUserId={viewerUserId}
                now={now}
                tick={
                  ticked === null
                    ? null
                    : !sandboxRowSelectable(row)
                      ? "none"
                      : ticked.has(row.id)
                        ? "on"
                        : "off"
                }
                onOpen={() =>
                  push({
                    title: name,
                    body: <SandboxPage sandboxId={row.id} />,
                  })
                }
                onTick={() => {
                  void selectionAsync();
                  const next = new Set(ticked);
                  if (!next.delete(row.id)) next.add(row.id);
                  setTicked(next);
                }}
              />
            </Card>
          );
        }}
      />
      {ticked !== null && (
        <View
          style={[
            styles.bar,
            {
              paddingBottom: insets.bottom + 12,
              backgroundColor: colors.card,
              borderTopColor: colors.border,
            },
          ]}
        >
          <DangerButton
            label={
              selected.length === 0 ? "Destroy" : `Destroy ${selected.length}`
            }
            busy={false}
            disabled={selected.length === 0}
            onPress={() => {
              void impactAsync(ImpactFeedbackStyle.Medium);
              present({
                title: destroyTitle(selected),
                body: (
                  <DestroySelectedSheet
                    opened={selected}
                    onDestroyed={(ids) =>
                      setTicked((held) => {
                        const left = new Set(held);
                        for (const id of ids) left.delete(id);
                        return left.size === 0 ? null : left;
                      })
                    }
                  />
                ),
                detents: "fit",
              });
            }}
          />
        </View>
      )}
    </>
  );
}

const destroyTitle = (rows: readonly SandboxSummary[]) =>
  rows.length === 1
    ? "Destroy 1 sandbox?"
    : `Destroy ${rows.length} sandboxes?`;

function Summary({
  awake,
  total,
  price,
  today,
  team,
  nothingRunning,
  onReview,
}: {
  awake: number;
  total: number;
  /** The awake rows' price for an hour; null where none has a known one. */
  price: string | null;
  today: number | null;
  team: string | null;
  nothingRunning: number;
  onReview: () => void;
}) {
  const note = [
    price === null ? UNPRICED_AWAKE_RATE : null,
    today === null ? null : hoverTodayCost(today),
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <Group>
      <Row
        label="Awake now"
        value={`${awake} of ${total} ${total === 1 ? "sandbox" : "sandboxes"}`}
      />
      <Row
        label="Costing"
        value={price === null ? "—" : `${price} an hour`}
        detail={note === "" ? undefined : note}
      />
      <Row
        label="Awake with nothing running"
        value={nothingRunning === 0 ? "0" : `${nothingRunning} · Review`}
        onPress={nothingRunning === 0 ? undefined : onReview}
      />
      {team !== null && (
        <Row
          label="Team usage and credits"
          onPress={() =>
            void Linking.openURL(
              sandboxTeamUsageUrl(environment.signInUrl, team),
            )
          }
        />
      )}
    </Group>
  );
}

const SEGMENT_LABEL: Record<SandboxSegment, string> = {
  all: "All",
  awake: "Awake",
  asleep: "Asleep",
};

function Toolbar({
  filter,
  awake,
  total,
  onChange,
}: {
  filter: SandboxRowFilter;
  /** Counted over the whole list, whatever the filter hides. */
  awake: number;
  total: number;
  onChange: (filter: SandboxRowFilter) => void;
}) {
  const { colors } = useAppearance();
  const counts = { all: total, awake, asleep: total - awake };
  const count = sandboxFilterCount(filter);
  const menu: readonly MenuItem[] = [
    {
      title: "Kind",
      subtitle: SANDBOX_KIND_FILTER_LABEL[filter.kind],
      symbol: "shippingbox",
      children: KINDS.map((kind) => ({
        title: SANDBOX_KIND_FILTER_LABEL[kind],
        selected: filter.kind === kind,
        onPress: () => onChange({ ...filter, kind }),
      })),
    },
    {
      title: "Started by",
      subtitle: SANDBOX_STARTER_FILTER_LABEL[filter.startedBy],
      symbol: "person",
      children: STARTERS.map((startedBy) => ({
        title: SANDBOX_STARTER_FILTER_LABEL[startedBy],
        selected: filter.startedBy === startedBy,
        onPress: () => onChange({ ...filter, startedBy }),
      })),
    },
    ...(count === 0
      ? []
      : [
          {
            title: "Clear filters",
            symbol: "xmark" as const,
            onPress: () =>
              onChange({ ...filter, kind: "all", startedBy: "anyone" }),
          },
        ]),
  ];
  return (
    <View style={{ gap: 12 }}>
      <Segments
        label="Show"
        options={SEGMENTS}
        value={filter.segment}
        display={(segment) => `${SEGMENT_LABEL[segment]} ${counts[segment]}`}
        onChange={(segment) =>
          onChange({
            ...filter,
            segment,
            // Those rows are all awake: with Asleep it would match nothing.
            nothingRunning: segment !== "asleep" && filter.nothingRunning,
          })
        }
      />
      <View style={styles.search}>
        <View style={{ flex: 1 }}>
          <Group>
            <Field
              label="Search by name or task"
              placeholder="Search by name or task"
              value={filter.search}
              onChange={(search) => onChange({ ...filter, search })}
            />
          </Group>
        </View>
        <MenuButton items={menu} title="Filter sandboxes">
          <View
            accessibilityRole="button"
            accessibilityLabel="Filter sandboxes"
            accessibilityValue={{
              text: count === 0 ? "None on" : `${count} on`,
            }}
            style={styles.filter}
          >
            <Symbol
              name={
                count === 0
                  ? "line.3.horizontal.decrease.circle"
                  : "line.3.horizontal.decrease.circle.fill"
              }
              size={26}
              color={count === 0 ? colors.muted : colors.text}
            />
          </View>
        </MenuButton>
      </View>
      {filter.nothingRunning && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Remove filter: Nothing running"
          hitSlop={8}
          onPress={() => onChange({ ...filter, nothingRunning: false })}
          style={[styles.chip, { backgroundColor: colors.selected }]}
        >
          <Text style={{ color: colors.text, fontSize: 15 }}>
            Nothing running
          </Text>
          <Symbol name="xmark" size={11} color={colors.muted} />
        </Pressable>
      )}
    </View>
  );
}

function Card({
  first,
  last,
  children,
}: {
  first: boolean;
  last: boolean;
  children: ReactNode;
}) {
  const { colors, card } = useGrouped();
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: card },
        first && styles.first,
        last && styles.last,
      ]}
    >
      {children}
      {!last && (
        <View style={[styles.line, { backgroundColor: colors.border }]} />
      )}
    </View>
  );
}

function SandboxListRow({
  named,
  configuration,
  configurations,
  cost,
  viewerUserId,
  now,
  tick,
  onOpen,
  onTick,
}: {
  named: NamedRow;
  configuration: SandboxPageConfiguration;
  configurations: Configurations;
  cost: SandboxCost | null;
  viewerUserId: string | null;
  now: number;
  /** Null while nothing is being selected. */
  tick: "none" | "on" | "off" | null;
  onOpen: () => void;
  onTick: () => void;
}) {
  const { row, pod, name } = named;
  const { colors } = useAppearance();
  const resuming = useResumePending(row);
  const view = rowView({
    row,
    pod,
    activity: useActivity(row.id),
    starting: useStarting(row.id),
    configuration,
    configurations,
    // Its turn may have come before the host was up, so it is asked again.
    host: useHostFacts(row, resuming, now),
    resuming,
    settings: useSettingsFacts(row, false),
    cost,
    viewerUserId,
    now,
  });
  const groups = useSandboxMenu(named, view);
  const items: readonly MenuItem[] =
    tick !== null || (view.busy && view.wait === null)
      ? []
      : groups
          .filter((group) => group.length > 0)
          .map((group, index) => ({
            title: `${name} ${index}`,
            inline: true,
            children: group.map((entry) => ({
              title: entry.label,
              symbol: menuSymbol(entry.item),
              destructive: entry.item === "destroy",
              onPress: entry.run,
            })),
          }));
  return (
    <ContextMenu items={items}>
      <Pressable
        accessibilityRole={tick === null ? "button" : "checkbox"}
        accessibilityState={
          tick === null
            ? undefined
            : { checked: tick === "on", disabled: tick === "none" }
        }
        disabled={tick === "none"}
        onPress={tick === null ? onOpen : onTick}
        style={({ pressed }) => ({
          backgroundColor: pressed ? colors.selected : "transparent",
        })}
      >
        <Lines
          name={name}
          status={view.status}
          purpose={view.purpose}
          cost={view.cost}
          tick={tick}
          opens={tick === null}
        />
      </Pressable>
    </ContextMenu>
  );
}

/**
 * The Automations host before its first shell creates it: its one action
 * creates and starts it.
 */
function Unstarted({
  configuration,
  terminal,
  selecting,
}: {
  configuration: SandboxPageConfiguration;
  terminal: AutomationTerminal;
  selecting: boolean;
}) {
  const { colors } = useAppearance();
  const disabled = selecting || terminal.starting;
  const groups = UNSTARTED_AUTOMATIONS.menu(terminal.open);
  return (
    <View>
      <Lines
        name="Automations"
        status={
          terminal.starting
            ? { ...UNSTARTED_AUTOMATIONS.status, ...STARTING }
            : UNSTARTED_AUTOMATIONS.status
        }
        purpose={automationsRowPurpose(configuration)}
        cost={UNSTARTED_AUTOMATIONS.cost}
        tick={selecting ? "none" : null}
        opens={false}
      />
      {groups.flat().map((entry) => (
        <Pressable
          key={entry.item}
          accessibilityRole="button"
          accessibilityState={{ disabled, busy: terminal.starting }}
          disabled={disabled}
          onPress={entry.run}
          style={({ pressed }) => [
            styles.action,
            { opacity: disabled ? 0.4 : pressed ? 0.6 : 1 },
          ]}
        >
          <Symbol name={menuSymbol(entry.item)} size={17} color={colors.text} />
          <Text style={{ color: colors.text, fontSize: 17 }}>
            {entry.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const STARTING: Pick<SandboxRowStatus, "dot" | "state" | "next"> = {
  dot: "moving",
  state: { text: "Starting…", tone: "plain" },
  next: null,
};

function Lines({
  name,
  status,
  purpose: { starter, purpose },
  cost,
  tick,
  opens,
}: {
  name: string;
  status: SandboxRowStatus;
  purpose: SandboxRowPurpose;
  cost: SandboxRowCost;
  tick: "none" | "on" | "off" | null;
  /** Whether a tap opens its page. */
  opens: boolean;
}) {
  const { colors } = useAppearance();
  const about = [starter, purpose].filter((part) => part !== null).join(" · ");
  return (
    <View style={styles.row}>
      {tick !== null && (
        <View style={{ opacity: tick === "none" ? 0 : 1 }}>
          <Symbol
            name={tick === "on" ? "checkmark.circle.fill" : "circle"}
            size={22}
            color={tick === "on" ? colors.text : colors.muted}
          />
        </View>
      )}
      <View style={styles.dot}>
        <Dot dot={status.dot} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          numberOfLines={1}
          style={{ color: colors.text, fontSize: 17, lineHeight: 22 }}
        >
          {name}
        </Text>
        {about !== "" && (
          <Text
            numberOfLines={1}
            style={{ color: colors.muted, fontSize: 15, lineHeight: 20 }}
          >
            {about}
          </Text>
        )}
        <StatusLine line={status.state} />
        {status.next !== null && <StatusLine line={status.next} />}
      </View>
      <Text style={{ color: colors.muted, fontSize: 15 }}>
        {costWords(cost)}
      </Text>
      {opens && <Symbol name="chevron.right" size={13} color={colors.muted} />}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { gap: 26, paddingBottom: 16 },
  search: { flexDirection: "row", alignItems: "center", gap: 4 },
  filter: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 8,
    borderRadius: 16,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    minHeight: 32,
  },
  card: { overflow: "hidden", borderCurve: "continuous" },
  first: { borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  last: { borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  line: {
    position: "absolute",
    bottom: 0,
    right: 0,
    left: 37,
    height: StyleSheet.hairlineWidth,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 56,
  },
  dot: { alignSelf: "flex-start", marginTop: 7 },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingLeft: 37,
    paddingRight: 16,
    paddingBottom: 8,
  },
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: 12,
    paddingHorizontal: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
