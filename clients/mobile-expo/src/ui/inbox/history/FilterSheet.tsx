import { memo, useMemo, useState } from "react";
import { FlatList, ScrollView, StyleSheet, View } from "react-native";
import {
  browseHistoryOptions,
  HISTORY_BROWSE_COPY,
  type HistoryBrowseType,
} from "@/components/epics/history-browse-model";
import { historyFilterShortSet } from "@/components/epics/history-filter-short-set";
import {
  HISTORY_SORT_LABELS,
  historySortChoices,
} from "@/components/epics/history-sort-choices";
import type {
  HistoryMatchMode,
  HistorySortOption,
} from "@/components/home/data/home-page.data";
import {
  CLEARED_HISTORY_FILTERS,
  clearableHistoryFilterCount,
} from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useAppearance } from "../../appearance";
import {
  AppText,
  EmptyState,
  Group,
  haptic,
  MenuButton,
  Row,
  Segmented,
  Symbol,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import {
  filterSections,
  type FilterFacts,
  type FilterOption,
  type FilterSection,
} from "./filters";
import { LabelDot } from "./marks";

const SHORT = 5;
const modes: readonly { value: HistoryMatchMode; label: string }[] = [
  { value: "any", label: "Any" },
  { value: "all", label: "All" },
];

function useSections(facts: FilterFacts) {
  const search = useHistorySearchStore((state) => state.search);
  return useMemo(() => filterSections(search, facts), [search, facts]);
}

function toggle(section: FilterSection, option: FilterOption) {
  haptic("selection");
  useHistorySearchStore.getState().update(section.toggle(option.value));
}

/** Everything History can be narrowed and ordered by. */
export function FilterSheet({
  facts,
  sort,
  searching,
  createdSortAvailable,
}: {
  facts: FilterFacts;
  searching: boolean;
  /** The order the list is in now. */
  sort: HistorySortOption;
  createdSortAvailable: boolean;
}) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const search = useHistorySearchStore((state) => state.search);
  const { update } = useHistorySearchStore.getState();
  const sections = useSections(facts);
  const count = clearableHistoryFilterCount(search);
  // Relevance orders nothing without a search.
  const shownSort = sort === "relevance" && !searching ? "recent" : sort;
  useBar({
    title: count ? `Filters (${count})` : "Filters",
    right: [
      {
        label: "Clear",
        disabled: count === 0,
        onPress: () => update(CLEARED_HISTORY_FILTERS),
      },
    ],
  });
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      <Group>
        <MenuButton
          title="Sort by"
          items={historySortChoices({
            createdSortAvailable,
            relevanceAvailable: searching,
          }).map((value) => ({
            title: HISTORY_SORT_LABELS[value],
            selected: value === shownSort,
            onPress: () => update({ sort: value, sortExplicit: true }),
          }))}
        >
          <Row
            title="Sort by"
            value={HISTORY_SORT_LABELS[shownSort]}
            trailing={
              <Symbol
                name="chevron.up.chevron.down"
                size={12}
                color={colors.muted}
              />
            }
          />
        </MenuButton>
      </Group>
      {sections.map((section) => {
        const short = historyFilterShortSet(section.options, SHORT);
        const shown = section.options.filter(
          ({ value }) => short.has(value) || section.selected.has(value),
        );
        return (
          <Group
            key={section.group}
            title={section.heading}
            footer={section.note ?? undefined}
          >
            {section.mode !== null && section.selected.size > 1 && (
              <Mode section={section} mode={section.mode} />
            )}
            {shown.map((option) => (
              <Option key={option.value} section={section} option={option} />
            ))}
            {shown.length < section.options.length && (
              <Row
                title={`Show all ${section.options.length}`}
                trailing="chevron"
                onPress={() =>
                  go.push({
                    title: section.heading,
                    render: () => (
                      <BrowseOptions facts={facts} group={section.group} />
                    ),
                  })
                }
              />
            )}
          </Group>
        );
      })}
    </ScrollView>
  );
}

/** Whether a task must have any or all of the chosen values. */
function Mode({
  section,
  mode,
}: {
  section: FilterSection;
  mode: HistoryMatchMode;
}) {
  return (
    <View style={styles.mode}>
      <AppText kind="body" style={styles.fill}>
        Match
      </AppText>
      <Segmented
        label={`Match any or all ${section.heading.toLowerCase()}`}
        value={mode}
        options={modes}
        onChange={(next) =>
          useHistorySearchStore.getState().update(section.setMode(next))
        }
        style={styles.modes}
      />
    </View>
  );
}

const Option = memo(function Option({
  section,
  option,
}: {
  section: FilterSection;
  option: FilterOption;
}) {
  const { colors } = useAppearance();
  const on = section.selected.has(option.value);
  return (
    <Row
      title={option.label}
      subtitle={
        option.detail && option.detail !== option.label
          ? option.detail
          : undefined
      }
      leading={
        <View style={styles.icon}>
          {option.icon ? (
            <Symbol name={option.icon} size={17} color={colors.muted} />
          ) : (
            <LabelDot color={option.color} />
          )}
        </View>
      }
      value={option.count === null ? undefined : String(option.count)}
      trailing={on ? "check" : undefined}
      disabled={!on && !section.canAdd}
      onPress={() => toggle(section, option)}
    />
  );
});

function Divider() {
  const { colors } = useAppearance();
  return <View style={[styles.divider, { backgroundColor: colors.border }]} />;
}

const types: readonly { value: HistoryBrowseType; label: string }[] = [
  { value: "all", label: "All" },
  { value: "computers", label: "Computers" },
  { value: "sandboxes", label: "Sandboxes" },
  { value: "removed", label: "Removed" },
];

function BrowseOptions({
  facts,
  group,
}: {
  facts: FilterFacts;
  group: FilterSection["group"];
}) {
  const [query, setQuery] = useState("");
  const [type, setType] = useState<HistoryBrowseType>("all");
  const section = useSections(facts).find((held) => held.group === group);
  const copy = HISTORY_BROWSE_COPY[group];
  useBar({
    title: section?.heading,
    search: { placeholder: copy.search, onChange: setQuery },
  });
  const shown = useMemo(() => {
    const options = section?.options ?? [];
    const kept = new Set(
      browseHistoryOptions(options, query, type).map(({ value }) => value),
    );
    return options.filter(({ value }) => kept.has(value));
  }, [section, query, type]);
  if (!section) return null;
  return (
    <FlatList
      data={shown}
      extraData={section.selected}
      keyExtractor={(option) => option.value}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ListHeaderComponent={
        group === "host" ? (
          <Segmented
            label="Which computers"
            value={type}
            options={types}
            onChange={setType}
            style={styles.types}
          />
        ) : undefined
      }
      renderItem={({ item }) => <Option section={section} option={item} />}
      ItemSeparatorComponent={Divider}
      windowSize={7}
      ListEmptyComponent={
        <EmptyState symbol="magnifyingglass" title={copy.none} />
      }
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { paddingBottom: 32, flexGrow: 1 },
  icon: { width: 22, alignItems: "center" },
  mode: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 50,
    paddingHorizontal: 16,
  },
  modes: { width: 130 },
  types: { marginHorizontal: 16, marginVertical: 10 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
});
