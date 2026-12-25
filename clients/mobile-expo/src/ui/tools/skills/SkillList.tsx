import { memo, useCallback, useMemo, useState } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { createStore, useStore, type StoreApi } from "zustand";
import type { ListRow } from "@/components/settings/skill-store/skill-list-model";
import {
  ALL_OPEN,
  AS_GROUPED,
  NO_TICKS,
  OPENING_BOT_VIEW,
  OPENING_VIEW,
  type Folding,
  type SkillListView,
  type SkillTicks,
} from "@/components/settings/skill-store/skill-list-view";
import {
  fromValue,
  groupedRows,
  isFolded,
  matchingRows,
  placeValue,
  sortedRows,
  sourceValue,
  ticksInTable,
  type ColumnValue,
  type RowGroup,
} from "@/components/settings/skill-store/skill-table-model";
import { useSkillActivityQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { SINCE_SEEN, whatHappened } from "@/lib/skill-store/skill-activity";
import {
  skillName,
  type ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import {
  A_CHANGE_IS_WAITING,
  sourceUpdateName,
  taskOrBotName,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { useAppearance } from "../../appearance";
import { AppText, Count, Dot, Symbol } from "../../parts";
import {
  Card,
  Group,
  Heading,
  Row,
  ScopeLine,
  useListProps,
} from "../../settings/controls";
import { useBarButtons, usePageSearch } from "../../settings/frame";
import { useViewerLock } from "@/components/settings/skill-store/viewer-lock";
import { Activity } from "./Activity";
import { AddSkill, type AddedShownOn } from "./AddSkill";
import { Deleted } from "./Deleted";
import { useDifferences } from "./differences";
import { ListOptions } from "./ListOptions";
import { useKeptFresh, useSkillLists, useSkillTable } from "./lists";
import { Age, Mark } from "./marks";
import { NeedsApproval } from "./NeedsApproval";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { ListsStatus, SkillsOff } from "./status";
import { useOpenListed } from "./SkillPage";
import { StoreSettings } from "./StoreSettings";

type Item =
  | {
      readonly kind: "heading";
      readonly key: string;
      readonly group: RowGroup;
      readonly folded: boolean;
    }
  | {
      readonly kind: "skill";
      readonly key: string;
      readonly row: ListRow;
      readonly first: boolean;
      readonly last: boolean;
    };

function skillItems(rows: readonly ListRow[], under: string): readonly Item[] {
  return rows.map((row, index) => ({
    kind: "skill",
    key: `${under}${row.key}`,
    row,
    first: index === 0,
    last: index === rows.length - 1,
  }));
}

/** "168 skills", or "3 of 168" while a search or a filter leaves some out. */
function countWords(shown: number, all: number): string {
  if (shown < all)
    return `${shown.toLocaleString()} of ${all.toLocaleString()}`;
  return all === 1 ? "1 skill" : `${all.toLocaleString()} skills`;
}

/**
 * The skills of the environment, or the ones that reach one bot. `ticks` are
 * the filters it opens with.
 */
export function SkillList({
  bot,
  ticks: opening,
}: {
  bot: BotPlace | null;
  ticks: SkillTicks;
}) {
  const environment = useSkillEnvironment();
  const pages = useSkillPages();
  const lists = useSkillLists();
  const table = useSkillTable(bot);
  const locked = useViewerLock() !== null;
  useKeptFresh();
  const [store] = useState(() =>
    createStore<SkillListView>(() => ({
      ...(bot === null ? OPENING_VIEW : OPENING_BOT_VIEW),
      ticks: opening,
    })),
  );
  const view = useStore(store);
  usePageSearch(
    "Search skills",
    useCallback((search: string) => store.setState({ search }), [store]),
  );
  const showAdded = (shownOn: AddedShownOn) => {
    if (shownOn === "activity") pages.push("Activity", <Activity />);
    else if (shownOn === "settings")
      pages.push("Skill settings", <StoreSettings />);
    else store.setState({ ticks: NO_TICKS, folding: ALL_OPEN });
  };
  const narrowed =
    view.groupBy !== null ||
    Object.values(view.ticks).some((ticked) => ticked.size > 0);
  useBarButtons("right", [
    {
      label: "Sort and filter",
      symbol: narrowed
        ? "line.3.horizontal.decrease.circle.fill"
        : "line.3.horizontal.decrease.circle",
      disabled: table === null,
      menu: null,
      onPress: () =>
        pages.present(
          "Sort and filter",
          <ListOptions bot={bot} view={store} />,
          [0.6, 1],
        ),
    },
    ...(locked
      ? []
      : [
          {
            label: "Add skill",
            symbol: "plus",
            disabled: lists.read === null,
            menu: null,
            onPress: () =>
              pages.push(
                "Add skill",
                <AddSkill repository={null} bot={bot} onAdded={showAdded} />,
              ),
          } as const,
        ]),
  ]);

  const { items, shown } = useMemo((): {
    items: readonly Item[];
    shown: number;
  } => {
    if (table === null) return { items: [], shown: 0 };
    const ticks = ticksInTable(table, view.ticks);
    const rows = sortedRows(
      table,
      matchingRows(table, view.search, ticks, null),
      view.sort,
    );
    const { groupBy } = view;
    if (groupBy === null)
      return { items: skillItems(rows, ""), shown: rows.length };
    return {
      shown: rows.length,
      items: groupedRows(table, rows, groupBy, ticks).flatMap((group) => {
        const folded = isFolded(group, groupBy, { ...view, ticks });
        const { key } = group.value;
        return [
          { kind: "heading", key, group, folded } as const,
          ...(folded ? [] : skillItems(group.rows, `${key}/`)),
        ];
      }),
    };
  }, [table, view]);

  const open = useOpenListed();
  const differsOn = useDifferences();
  const fold = useCallback(
    (group: RowGroup, folded: boolean) =>
      store.setState(({ folding }) => ({
        folding: withFold(folding, group, folded),
      })),
    [store],
  );
  const listProps = useListProps();
  const { colors } = useAppearance();
  const [refreshing, setRefreshing] = useState(false);
  return (
    <FlatList
      {...listProps}
      data={items}
      keyExtractor={(item) => item.key}
      initialNumToRender={12}
      windowSize={9}
      refreshControl={
        <RefreshControl
          tintColor={colors.muted}
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void lists.reread().finally(() => setRefreshing(false));
          }}
        />
      }
      ListHeaderComponent={
        <View style={styles.header}>
          <ScopeLine />
          {bot === null && <Doors waiting={lists.read?.waiting.length ?? 0} />}
          <SkillsOff lists={lists} />
          <ListsStatus lists={lists} found={lists.read !== null} />
          {table !== null && table.rows.length > 0 && (
            <Heading>{countWords(shown, table.rows.length)}</Heading>
          )}
        </View>
      }
      ListEmptyComponent={
        table === null ? undefined : (
          <Nothing any={table.rows.length > 0} store={store} />
        )
      }
      renderItem={({ item }) =>
        item.kind === "heading" ? (
          <GroupHeading group={item.group} folded={item.folded} fold={fold} />
        ) : (
          <Card first={item.first} last={item.last}>
            <SkillLine
              environment={environment}
              bot={bot}
              row={item.row}
              differs={differsOn(item.row)?.label ?? null}
              last={item.last}
              open={open}
            />
          </Card>
        )
      }
    />
  );
}

function withFold(
  folding: Folding,
  { value }: RowGroup,
  folded: boolean,
): Folding {
  const pressed = new Map(folding.pressed);
  pressed.set(value.key, folded ? "folded" : "open");
  return { ...folding, pressed };
}

function Nothing({
  any,
  store,
}: {
  any: boolean;
  store: StoreApi<SkillListView>;
}) {
  const ticked = useStore(store, ({ ticks }) =>
    Object.values(ticks).some((keys) => keys.size > 0),
  );
  if (!any)
    return (
      <Group>
        <Row label="Nothing here yet." />
      </Group>
    );
  return (
    <Group>
      <Row label="No skills match." />
      {ticked && (
        <Row
          label="Clear filters"
          chevron={false}
          onPress={() =>
            store.setState({ ticks: NO_TICKS, folding: AS_GROUPED })
          }
        />
      )}
    </Group>
  );
}

/** The environment's other skill pages. */
function Doors({ waiting }: { waiting: number }) {
  const pages = useSkillPages();
  return (
    <Group>
      <Row
        label="Needs approval"
        symbol="checkmark.seal"
        onPress={() => pages.push("Needs approval", <NeedsApproval />)}
      >
        <Count value={waiting} />
      </Row>
      <Row
        label="Activity"
        symbol="clock.arrow.circlepath"
        onPress={() => pages.push("Activity", <Activity />)}
      >
        <ActivityDot />
      </Row>
      <Row
        label="Deleted"
        symbol="trash"
        onPress={() => pages.push("Deleted", <Deleted />)}
      />
      <Row
        label="Skill settings"
        symbol="gearshape"
        onPress={() => pages.push("Skill settings", <StoreSettings />)}
      />
    </Group>
  );
}

/** Something changed since the person last looked at Activity. */
function ActivityDot() {
  const { environmentId } = useSkillEnvironment();
  const { data } = useSkillActivityQuery(environmentId, SINCE_SEEN);
  const news = useMemo(
    () =>
      !!data &&
      whatHappened(data, Number.NEGATIVE_INFINITY).some(({ isNew }) => isNew),
    [data],
  );
  return news ? (
    <View accessibilityLabel="New changes since you last looked">
      <Dot tone="accent" />
    </View>
  ) : null;
}

const GroupHeading = memo(function GroupHeading({
  group,
  folded,
  fold,
}: {
  group: RowGroup;
  folded: boolean;
  fold: (group: RowGroup, folded: boolean) => void;
}) {
  const { colors } = useAppearance();
  const { value, rows, how } = group;
  const waiting = rows.some((row) => row.waiting.length > 0);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={`${value.label}, ${rows.length}`}
      onPress={() => fold(group, !folded)}
      style={styles.heading}
    >
      <Symbol
        name={folded ? "chevron.right" : "chevron.down"}
        size={12}
        color={colors.muted}
      />
      {value.mark !== null && <Mark mark={value.mark} />}
      <AppText
        kind="subhead"
        weight="600"
        numberOfLines={1}
        style={styles.fill}
      >
        {value.label}
      </AppText>
      {waiting && <Dot tone="notice" />}
      <AppText kind="footnote" tone="muted">
        {how === null ? String(rows.length) : `${how} · ${rows.length}`}
      </AppText>
    </Pressable>
  );
});

/** Why another skill is used where this one would be. */
function notInUseLine(row: ListRow, usedInstead: ListedSkill | null): string {
  return usedInstead === null ||
    usedInstead.owner.name === null ||
    (usedInstead.owner.kind === row.owner.kind &&
      usedInstead.owner.name === row.owner.name)
    ? "Not in use. Another skill with this name is used instead."
    : `Not in use. ${usedInstead.owner.name}'s ${skillName(usedInstead)} is used instead.`;
}

const PLACES_NAMED = 2;

const SkillLine = memo(function SkillLine({
  environment,
  bot,
  row,
  differs,
  last,
  open,
}: {
  environment: SkillsPickEnvironment;
  bot: BotPlace | null;
  row: ListRow;
  differs: string | null;
  last: boolean;
  open: (row: ListRow) => void;
}) {
  const { colors } = useAppearance();
  const added = useJustAddedSkillStore(
    ({ skillIds }) => row.skill !== null && skillIds.has(row.skill.skillId),
  );
  const update = row.waiting
    .map(sourceUpdateName)
    .find((source) => source !== null);
  const waiting =
    row.waiting.length === 0
      ? null
      : update
        ? `${update} has an update.`
        : A_CHANGE_IS_WAITING;
  const who: readonly ColumnValue[] =
    bot === null
      ? row.places.map((place) => placeValue(environment, place))
      : [fromValue(environment, bot, row)];
  const source = sourceValue(environment, row);
  const unused =
    row.notInUse === null ? null : notInUseLine(row, row.notInUse.usedInstead);
  const spoken = [
    row.name,
    waiting,
    row.mode === "frozen" && "Frozen",
    unused,
    row.descriptionLine,
    who.map(({ label }) => label).join(", "),
    source.label,
    differs,
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      onPress={() => open(row)}
      style={({ pressed }) => [
        styles.row,
        (pressed || added) && { backgroundColor: colors.selected },
      ]}
    >
      <View style={styles.line}>
        {waiting !== null && <Dot tone="notice" />}
        <AppText
          kind="body"
          weight="500"
          numberOfLines={1}
          style={styles.shrink}
        >
          {row.name}
        </AppText>
        {row.mode === "frozen" && (
          <Symbol name="lock" size={12} color={colors.muted} />
        )}
        <View style={styles.fill} />
        {row.lastChange !== null && <Age at={row.lastChange.at} />}
      </View>
      {row.descriptionLine.length > 0 && (
        <AppText kind="subhead" tone="muted" numberOfLines={2}>
          {row.descriptionLine}
        </AppText>
      )}
      <View style={styles.line}>
        {who.slice(0, PLACES_NAMED).map((value, index) => (
          <Value key={`${value.key}:${index}`} value={value} />
        ))}
        {who.length > PLACES_NAMED && (
          <AppText kind="footnote" tone="muted">
            +{who.length - PLACES_NAMED}
          </AppText>
        )}
        <AppText kind="footnote" tone="muted">
          ·
        </AppText>
        <Value value={source} />
      </View>
      {unused !== null && (
        <AppText kind="footnote" tone="notice">
          {unused}
        </AppText>
      )}
      {differs !== null && (
        <AppText kind="footnote" tone="muted">
          {differs}
        </AppText>
      )}
      {!last && (
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
      )}
    </Pressable>
  );
});

function Value({ value }: { value: ColumnValue }) {
  return (
    <View style={styles.value}>
      {value.mark !== null && <Mark mark={value.mark} />}
      <AppText
        kind="footnote"
        tone="muted"
        numberOfLines={1}
        style={styles.shrink}
      >
        {value.label}
      </AppText>
    </View>
  );
}

/** The title of one bot's list. */
export function botSkillsTitle(bot: BotPlace): string {
  return `Skills of ${taskOrBotName(bot)}`;
}

const styles = StyleSheet.create({
  header: { gap: 20, paddingBottom: 4 },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 8,
    paddingTop: 10,
  },
  row: { gap: 4, paddingHorizontal: 16, paddingVertical: 12 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  value: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
  },
  shrink: { flexShrink: 1 },
  fill: { flex: 1 },
  divider: {
    position: "absolute",
    left: 16,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});
