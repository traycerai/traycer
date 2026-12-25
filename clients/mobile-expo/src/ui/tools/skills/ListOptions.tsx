import { useState } from "react";
import { Pressable } from "react-native";
import { useStore, type StoreApi } from "zustand";
import {
  COLUMN_NAMES,
  matchingRows,
  offersSearch,
  rowsWith,
  searchedValues,
  secondColumn,
  SORT_WORDS,
  tickState,
  ticksInTable,
  withToggled,
  type TableContents,
  type TableValue,
} from "@/components/settings/skill-store/skill-table-model";
import {
  ALL_FOLDED,
  ALL_OPEN,
  AS_GROUPED,
  NO_TICKS,
  type SkillListView,
  type SkillSort,
  type ValueColumn,
} from "@/components/settings/skill-store/skill-list-view";
import type { BotPlace } from "@/lib/skill-store/skill-store-words";
import { useAppearance } from "../../appearance";
import {
  Choice,
  Field,
  Group,
  Page,
  Row,
  Symbol,
} from "../../settings/controls";
import { useSkillTable } from "./lists";

/** Sorts, groups and filters the list it was opened over. */
export function ListOptions({
  bot,
  view: store,
}: {
  bot: BotPlace | null;
  view: StoreApi<SkillListView>;
}) {
  const table = useSkillTable(bot);
  const view = useStore(store);
  if (table === null) return <Page>{null}</Page>;
  const { sort, groupBy } = view;
  const second = secondColumn(table);
  const columns: readonly SkillSort["column"][] = [
    "changed",
    "name",
    second,
    "source",
  ];
  const groupings: readonly (ValueColumn | "none")[] = [
    "none",
    second,
    "source",
  ];
  const narrowed =
    groupBy !== null ||
    Object.values(view.ticks).some((ticked) => ticked.size > 0);
  return (
    <Page>
      <Group>
        <Choice
          label="Sort by"
          options={columns}
          value={sort.column}
          onChange={(column) =>
            store.setState({ sort: { column, reversed: false } })
          }
          display={(column) => COLUMN_NAMES[column]}
        />
        <Choice
          label="Order"
          options={["own", "reversed"]}
          value={sort.reversed ? "reversed" : "own"}
          onChange={(order) =>
            store.setState({
              sort: { ...sort, reversed: order === "reversed" },
            })
          }
          display={(order) =>
            SORT_WORDS[sort.column][order === "reversed" ? 1 : 0]
          }
        />
      </Group>
      <Group>
        <Choice
          label="Group by"
          options={groupings}
          value={groupBy ?? "none"}
          onChange={(column) =>
            store.setState({
              groupBy: column === "none" ? null : column,
              folding: AS_GROUPED,
            })
          }
          display={(column) =>
            column === "none" ? "None" : COLUMN_NAMES[column]
          }
        />
        {groupBy !== null && (
          <>
            <Row
              label="Fold all"
              chevron={false}
              onPress={() => store.setState({ folding: ALL_FOLDED })}
            />
            <Row
              label="Open all"
              chevron={false}
              onPress={() => store.setState({ folding: ALL_OPEN })}
            />
          </>
        )}
      </Group>
      <Values table={table} column={second} store={store} />
      <Values table={table} column="source" store={store} />
      {narrowed && (
        <Group>
          <Row
            label="Clear filters"
            chevron={false}
            onPress={() =>
              store.setState({
                ticks: NO_TICKS,
                groupBy: null,
                folding: AS_GROUPED,
              })
            }
          />
        </Group>
      )}
    </Page>
  );
}

function Values({
  table,
  column,
  store,
}: {
  table: TableContents;
  column: ValueColumn;
  store: StoreApi<SkillListView>;
}) {
  const { colors } = useAppearance();
  const view = useStore(store);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const values = table.values[column];
  const ticks = ticksInTable(table, view.ticks);
  const counted = matchingRows(table, view.search, ticks, column);
  const listed = searchedValues(values, search);
  const option = (value: TableValue, bots: boolean, inset: boolean) => {
    const state = tickState(value, ticks[column]);
    const shown = open.has(value.key);
    return (
      <Row
        key={value.key}
        label={inset ? `    ${value.label}` : value.label}
        value={String(rowsWith(table, column, value, counted).length)}
        checked={state === true}
        chevron={false}
        onPress={() =>
          store.setState(({ ticks: stand }) => ({
            ticks: { ...stand, [column]: withToggled(value, stand[column]) },
          }))
        }
      >
        {state === "mixed" && (
          <Symbol name="minus" size={16} color={colors.text} />
        )}
        {bots && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Bots of ${value.label}`}
            accessibilityState={{ expanded: shown }}
            hitSlop={12}
            onPress={() => {
              const next = new Set(open);
              if (!next.delete(value.key)) next.add(value.key);
              setOpen(next);
            }}
          >
            <Symbol
              name={shown ? "chevron.up" : "chevron.down"}
              size={14}
              color={colors.muted}
            />
          </Pressable>
        )}
      </Row>
    );
  };
  return (
    <Group title={COLUMN_NAMES[column]}>
      {offersSearch(values) && (
        <Field
          label="Search tasks and bots"
          value={search}
          onChange={setSearch}
        />
      )}
      {listed.length === 0 && <Row label="No matches" disabled />}
      {listed.flatMap(({ value, bots, opened }) => [
        option(value, bots.length > 0, false),
        ...(opened || open.has(value.key)
          ? bots.map((bot) => option(bot, false, true))
          : []),
      ])}
      {ticks[column].size > 0 && (
        <Row
          label="Clear"
          chevron={false}
          onPress={() =>
            store.setState({ ticks: { ...ticks, [column]: new Set() } })
          }
        />
      )}
    </Group>
  );
}
