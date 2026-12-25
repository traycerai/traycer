import {
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryItemsWidgetColumn,
  type FactoryWorkItemState,
  type FactoryWorkLabel,
  type WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { useMemo, useState } from "react";
import {
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import {
  groupLabel,
  mergeWorkLabels,
  sameWorkLabel,
  workLabelDisplay,
  workLabelKey,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatCount } from "@/lib/factory-dashboard/factory-metric-value";
import { workStateCount } from "@/lib/factory-dashboard/factory-work-items";
import type { ComputerClient } from "../../../client";
import {
  AppText,
  Chip,
  EmptyState,
  MenuButton,
  SkeletonRows,
  type MenuItem,
} from "../../parts";
import { useBar } from "../../shell/bar";
import type { Navigator, TaskRef } from "../../shell/navigator";
import { Link } from "./Card";
import { countsWork, useAgentFigures, useAgentNames } from "./reads";
import {
  supports,
  TaskScopeProvider,
  usePullToRefresh,
  useTaskScope,
  type WorkRequest,
} from "./scope";
import { useWorkList, type WorkList } from "./work-list";
import { WorkItemRow } from "./WorkItemRow";

const SEARCH_PAUSE_MS = 250;
const COLUMNS: readonly FactoryItemsWidgetColumn[] = [
  "agent",
  "revisions",
  "openDefects",
  "delivered",
];

interface AllWorkProps {
  readonly range: DashboardPeriodRange;
  /** The labels the tab was filtered by when it was opened. */
  readonly labels: readonly FactoryWorkLabel[];
  readonly request: WorkRequest;
}

/** Shows all of the task's work of the period, over the charts. */
export function openAllWork(
  navigator: Navigator,
  {
    computer,
    task,
    onClose,
    ...props
  }: AllWorkProps & {
    computer: ComputerClient;
    task: TaskRef;
    onClose: () => void;
  },
) {
  navigator.push({
    title: "All work",
    onClose,
    render: () => (
      <TaskScopeProvider computer={computer} task={task}>
        <AllWork {...props} />
      </TaskScopeProvider>
    ),
  });
}

/**
 * A computer that cannot count by state is asked for the plain list, and offers
 * no filter it could not answer.
 */
function AllWork({ range, labels: tabLabels, request }: AllWorkProps) {
  const { remote } = useTaskScope();
  const counted = countsWork(remote);
  const [kinds, setKinds] = useState(request.kinds);
  const [labels, setLabels] = useState<readonly FactoryWorkLabel[]>(
    () => mergeWorkLabels(request.labels, tabLabels) ?? [],
  );
  const [state, setState] = useState(request.state);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const search = useDebouncedValue(typed.trim(), SEARCH_PAUSE_MS);
  const tooManyLabels = labels.length > FACTORY_WORK_LABEL_FILTER_MAX;
  const list = useWorkList(
    tooManyLabels
      ? null
      : {
          windowDays: range.windowDays,
          kinds,
          labels: labels.length === 0 ? null : labels,
          state,
          producerAgentId: agentId,
          search: search === "" ? null : search,
        },
  );
  const pull = usePullToRefresh();
  useBar({
    title: counted ? "All work" : (request.title ?? "All work"),
    search: counted
      ? { placeholder: "Search work", onChange: setTyped }
      : undefined,
  });
  const narrowed =
    search !== "" || agentId !== null || labels.length > 0 || kinds !== null;
  return (
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      contentContainerStyle={styles.page}
      data={tooManyLabels ? NO_ITEMS : (list.items ?? NO_ITEMS)}
      keyExtractor={itemKey}
      renderItem={renderItem}
      onEndReachedThreshold={1.5}
      onEndReached={
        list.failed === null ? (list.onMore ?? undefined) : undefined
      }
      refreshControl={<RefreshControl {...pull} />}
      ListHeaderComponent={
        <View style={styles.head}>
          {counted && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.strip}
              contentContainerStyle={styles.chips}
            >
              <StateChips
                state={state}
                counts={list.counts}
                onChange={setState}
              />
              <AgentChip
                range={range}
                agentId={agentId}
                onChange={setAgentId}
              />
              {kinds !== null && (
                <SharePill
                  text={kinds
                    .map((kind) => groupLabel("kind", kind))
                    .join(", ")}
                  onRemove={() => setKinds(null)}
                />
              )}
              {labels.map((label) => (
                <SharePill
                  key={workLabelKey(label)}
                  text={workLabelDisplay(label)}
                  onRemove={() =>
                    setLabels(
                      labels.filter((entry) => !sameWorkLabel(entry, label)),
                    )
                  }
                />
              ))}
            </ScrollView>
          )}
          {state === "open_defect" && (list.items?.length ?? 0) > 0 && (
            <AppText kind="caption" tone="muted" style={styles.inset}>
              Every open defect, whatever its date.
            </AppText>
          )}
        </View>
      }
      ListEmptyComponent={
        tooManyLabels ? (
          <EmptyState
            symbol="line.3.horizontal.decrease"
            title="Too many label filters for this list. Remove one to see it."
          />
        ) : (
          <Nothing list={list} title={emptyCopy(state, narrowed)} />
        )
      }
      ListFooterComponent={
        list.reading === "next" ? (
          <SkeletonRows count={2} />
        ) : list.failed === "next" ? (
          <View style={styles.failed}>
            <AppText kind="subhead">The rest of the list did not load</AppText>
            <Link
              label="Try again"
              onPress={list.onMore ?? (() => void list.refresh())}
            />
          </View>
        ) : undefined
      }
    />
  );
}

const NO_ITEMS: readonly WorkItemSummary[] = [];

function itemKey(item: WorkItemSummary) {
  return item.itemId;
}

function renderItem({ item }: { item: WorkItemSummary }) {
  return (
    <View style={styles.inset}>
      <WorkItemRow item={item} columns={COLUMNS} />
    </View>
  );
}

function Nothing({ list, title }: { list: WorkList; title: string }) {
  if (list.failed === "first")
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="The list did not load"
        action={{ label: "Try again", onPress: () => void list.refresh() }}
      />
    );
  if (list.items === null) return <SkeletonRows count={8} />;
  return <EmptyState symbol="tray" title={title} />;
}

function emptyCopy(
  state: FactoryWorkItemState | null,
  narrowed: boolean,
): string {
  if (narrowed) return "No work matches these filters.";
  switch (state) {
    case null:
      return "No work in this period.";
    case "revised":
      return "Nothing delivered in this period was revised.";
    case "open_defect":
      return "No open defects.";
    case "fixed_defect":
      return "No fixed defects in this period.";
  }
}

const STATES: readonly {
  readonly state: FactoryWorkItemState | null;
  readonly label: string;
}[] = [
  { state: null, label: "All" },
  { state: "revised", label: "Revised" },
  { state: "open_defect", label: "Open defects" },
  { state: "fixed_defect", label: "Fixed defects" },
];

function StateChips({
  state: chosen,
  counts,
  onChange,
}: {
  state: FactoryWorkItemState | null;
  counts: WorkList["counts"];
  onChange: (state: FactoryWorkItemState | null) => void;
}) {
  return STATES.map(({ state, label }) => {
    const count = workStateCount(counts, state);
    return (
      <Chip
        key={label}
        label={count === null ? label : `${label} ${formatCount(count)}`}
        selected={state === chosen}
        onPress={() => onChange(state)}
      />
    );
  });
}

/** One part of the share a chart showed. A tap takes it off. */
function SharePill({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={`Remove filter ${text}`}
      onAccessibilityTap={onRemove}
    >
      <Chip label={text} symbol="xmark" onPress={onRemove} />
    </View>
  );
}

/**
 * One bot or thread, its workers' items counted in; none to pick, no menu. A
 * picked agent stays named, so it can be cleared, while the period has none of
 * its work or the read is on its way or failed.
 */
function AgentChip({
  range,
  agentId,
  onChange,
}: {
  range: DashboardPeriodRange;
  agentId: string | null;
  onChange: (agentId: string | null) => void;
}) {
  const { remote } = useTaskScope();
  const { data } = useAgentFigures(range, supports(remote, "host.work.agents"));
  const agents = useMemo(
    () =>
      (data?.rows ?? []).filter(
        (row) =>
          row.delivered > 0 || row.openDefects > 0 || row.agentId === agentId,
      ),
    [agentId, data],
  );
  const listed = agents.map((row) => row.agentId);
  const names = useAgentNames(
    agentId === null || listed.includes(agentId)
      ? listed
      : [...listed, agentId],
  );
  if (agents.length === 0 && agentId === null) return null;
  const nameOf = (id: string) => {
    const kind = agents.find((row) => row.agentId === id)?.kind;
    return (
      names.get(id) ??
      (kind === undefined ? "Agent" : kind === "bot" ? "Bot" : "Thread")
    );
  };
  const choice = (id: string): MenuItem => ({
    title: nameOf(id),
    selected: id === agentId,
    onPress: () => onChange(id),
  });
  return (
    <MenuButton
      title="Agent"
      items={[
        {
          title: "All agents",
          selected: agentId === null,
          onPress: () => onChange(null),
        },
        ...listed.map(choice),
        ...(agentId !== null && !listed.includes(agentId)
          ? [choice(agentId)]
          : []),
      ]}
    >
      <Chip
        label={agentId === null ? "All agents" : nameOf(agentId)}
        symbol="chevron.down"
        selected={agentId !== null}
      />
    </MenuButton>
  );
}

const styles = StyleSheet.create({
  page: { paddingBottom: 40 },
  head: { gap: 8, paddingVertical: 8 },
  strip: { flexGrow: 0 },
  chips: { paddingHorizontal: 16, gap: 8 },
  inset: { paddingHorizontal: 16 },
  failed: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingVertical: 16,
  },
});
