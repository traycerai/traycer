import { memo, use, useMemo } from "react";
import { FlatList, ScrollView, StyleSheet, View } from "react-native";
import { NavigatorContext } from "../../shell/navigator";
import { BlockList } from "./Blocks";
import { ShowAll } from "./Code";
import { columnEms } from "./columns";
import { useLook, type Look } from "./look";
import type { Align, Block, Cell, Table } from "./types";

/** A longer table shows its first rows here and all of them on a screen. */
const SHOWN_ROWS = 25;
const PADDING = 12;

function aligned(cell: Cell, align: Align): readonly Block[] {
  if (!align || align === "left") return cell.blocks;
  return cell.blocks.map((block) =>
    block.kind === "paragraph" ? { ...block, align } : block,
  );
}

const Row = memo(function Row({
  cells,
  align,
  widths,
  head,
  first,
  look,
  selectable,
}: {
  cells: readonly Cell[];
  align: readonly Align[];
  widths: readonly number[];
  head: boolean;
  first: boolean;
  look: Look;
  selectable: boolean;
}) {
  return (
    <View
      style={[
        styles.row,
        head && { backgroundColor: look.raised },
        !first && {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderColor: look.border,
        },
      ]}
    >
      {widths.map((width, column) => {
        const cell = cells[column];
        return (
          <View
            key={column}
            style={{
              width,
              flexGrow: width,
              paddingHorizontal: PADDING,
              paddingVertical: head ? 8 : 10,
            }}
          >
            {cell && (
              <BlockList
                blocks={aligned(cell, align[column] ?? null)}
                look={look}
                base={head ? { ...look.cell, fontWeight: "600" } : look.cell}
                muted={false}
                depth={0}
                selectable={selectable}
              />
            )}
          </View>
        );
      })}
    </View>
  );
});

function useWidths(table: Table, look: Look): readonly number[] {
  return useMemo(() => {
    const em = (look.cell.fontSize ?? 15) * look.fontScale;
    return columnEms(table).map((ems) => Math.ceil(ems * em) + PADDING * 2);
  }, [look, table]);
}

export const TableView = memo(function TableView({
  table,
  look,
  selectable,
}: {
  table: Table;
  look: Look;
  selectable: boolean;
}) {
  const navigator = use(NavigatorContext);
  const widths = useWidths(table, look);
  const cut = navigator !== null && table.rows.length > SHOWN_ROWS + 5;
  const rows = cut ? table.rows.slice(0, SHOWN_ROWS) : table.rows;
  return (
    <View style={[styles.frame, { borderColor: look.border }]}>
      <ScrollView
        horizontal
        directionalLockEnabled
        nestedScrollEnabled
        contentContainerStyle={styles.fill}
      >
        <View style={styles.grow}>
          {table.head.length > 0 && (
            <Row
              cells={table.head}
              align={table.align}
              widths={widths}
              head
              first
              look={look}
              selectable={selectable}
            />
          )}
          {rows.map((cells, index) => (
            <Row
              key={index}
              cells={cells}
              align={table.align}
              widths={widths}
              head={false}
              first={index === 0 && table.head.length === 0}
              look={look}
              selectable={selectable}
            />
          ))}
        </View>
      </ScrollView>
      {cut && (
        <ShowAll
          label={`Show all ${table.rows.length.toLocaleString()} rows`}
          look={look}
          onPress={() =>
            navigator.present({
              title: "Table",
              detents: "full",
              render: () => <TableScreen table={table} />,
            })
          }
        />
      )}
    </View>
  );
});

function TableScreen({ table }: { table: Table }) {
  const look = useLook("plain", "chat");
  const widths = useWidths(table, look);
  return (
    <ScrollView
      horizontal
      directionalLockEnabled
      bounces={false}
      contentContainerStyle={styles.fill}
    >
      <FlatList
        style={styles.grow}
        data={table.rows}
        keyExtractor={(_, index) => String(index)}
        initialNumToRender={20}
        windowSize={7}
        stickyHeaderIndices={[0]}
        ListHeaderComponent={
          <View style={{ backgroundColor: look.surface }}>
            <Row
              cells={table.head}
              align={table.align}
              widths={widths}
              head
              first
              look={look}
              selectable={false}
            />
          </View>
        }
        renderItem={({ item }) => (
          <Row
            cells={item}
            align={table.align}
            widths={widths}
            head={false}
            first={false}
            look={look}
            selectable
          />
        )}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  frame: {
    width: "100%",
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  fill: { minWidth: "100%" },
  grow: { flexGrow: 1 },
  row: { flexDirection: "row" },
});
