import { memo, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
} from "react-native";
import { haptic, Symbol } from "../../parts";
import { CodeBlock } from "./Code";
import { Diagram } from "./Diagram";
import { useMarkdownHost } from "./host";
import type { Look } from "./look";
import { Pictures } from "./Pictures";
import { Prose } from "./Prose";
import { TableView } from "./TableView";
import type { Block, ListItem } from "./types";
import { Wireframe } from "./wireframe/Wireframe";

/** The space above `block`, by what stands before it. */
export function gapAbove(
  before: Block | undefined,
  block: Block,
  look: Look,
): number {
  if (!before) return 0;
  if (before.kind === "heading")
    return block.kind === "heading" ? look.itemGap + 2 : look.itemGap + 1;
  switch (block.kind) {
    case "heading":
      return look.headingGap[block.depth - 1] ?? look.gap;
    case "list":
      return before.kind === "paragraph" ? look.itemGap + 2 : look.gap;
    case "rule":
      return look.gap + 6;
    case "note":
      return before.kind === "note" ? look.itemGap : look.gap + 6;
    default:
      return before.kind === "rule" ? look.gap + 6 : look.gap;
  }
}

interface Place {
  readonly look: Look;
  /** The size of ordinary words here: smaller in a table than in a reply. */
  readonly base: TextStyle;
  readonly muted: boolean;
  /** How many lists this one is inside. */
  readonly depth: number;
  readonly selectable: boolean;
}

export const BlockList = memo(function BlockList({
  blocks,
  ...place
}: Place & { blocks: readonly Block[] }) {
  return (
    <>
      {blocks.map((block, index) => (
        <BlockView
          key={index}
          block={block}
          gap={gapAbove(blocks[index - 1], block, place.look)}
          {...place}
        />
      ))}
    </>
  );
});

export const BlockView = memo(function BlockView({
  block,
  gap,
  ...place
}: Place & { block: Block; gap: number }) {
  const body = <Body block={block} {...place} />;
  return gap ? <View style={{ marginTop: gap }}>{body}</View> : body;
});

function Body({ block, ...place }: Place & { block: Block }) {
  const { look, base, muted, selectable } = place;
  switch (block.kind) {
    case "paragraph":
      return (
        <Prose
          inlines={block.inlines}
          look={look}
          base={base}
          color={muted ? look.muted : look.text}
          align={block.align}
          rtl={block.rtl}
          heading={false}
          selectable={selectable}
        />
      );
    case "heading":
      return (
        <Prose
          inlines={block.inlines}
          look={look}
          base={look.headings[block.depth - 1] ?? base}
          color={block.depth === 6 || muted ? look.muted : look.text}
          align={block.align}
          rtl={block.rtl}
          heading
          selectable={selectable}
        />
      );
    case "list":
      return <List block={block} {...place} />;
    case "quote":
      return (
        <View style={styles.quote}>
          <View style={[styles.bar, { backgroundColor: look.border }]} />
          <View style={styles.shrink}>
            <BlockList blocks={block.blocks} {...place} muted />
          </View>
        </View>
      );
    case "indent":
      return (
        <View style={styles.indent}>
          <BlockList blocks={block.blocks} {...place} />
        </View>
      );
    case "code":
      return (
        <CodeBlock
          code={block.text}
          language={block.language}
          streaming={block.open}
          look={look}
          selectable={selectable}
        />
      );
    case "wireframe":
      return <Wireframe source={block.source} open={block.open} look={look} />;
    case "diagram":
      return (
        <Diagram
          source={block.source}
          open={block.open}
          look={look}
          selectable={selectable}
        />
      );
    case "table":
      return (
        <TableView table={block.table} look={look} selectable={selectable} />
      );
    case "pictures":
      return <Pictures pictures={block.pictures} look={look} />;
    case "details":
      return <Details block={block} {...place} />;
    case "note":
      return (
        <View style={styles.item}>
          <Text
            style={[
              look.cell,
              styles.noteLabel,
              { color: look.muted, minWidth: 22 * look.fontScale },
            ]}
          >
            {block.label}
          </Text>
          <View style={styles.shrink}>
            <BlockList
              blocks={block.blocks}
              {...place}
              base={look.cell}
              muted
            />
          </View>
        </View>
      );
    case "rule":
      return (
        <View
          style={{
            width: "100%",
            height: StyleSheet.hairlineWidth,
            backgroundColor: look.border,
          }}
        />
      );
  }
}

const BULLETS = ["•", "◦", "▪"];

function List({
  block,
  ...place
}: Place & { block: Extract<Block, { kind: "list" }> }) {
  const { look, base } = place;
  const { start, items } = block;
  const size = (base.fontSize ?? 17) * look.fontScale;
  // Numbers end on one line, so 9 and 10 keep their text aligned.
  const digits = start === null ? 0 : String(start + items.length - 1).length;
  const width = Math.ceil(
    start === null ? size * 1.05 : size * (0.62 * digits + 0.95),
  );
  return (
    <View style={{ gap: block.loose ? look.gap - 2 : look.itemGap }}>
      {items.map((item, index) => (
        <View
          key={index}
          style={[styles.item, block.rtl && { flexDirection: "row-reverse" }]}
        >
          <Marker
            item={item}
            number={start === null ? null : start + index}
            width={width}
            rtl={block.rtl}
            {...place}
          />
          <View style={styles.shrink}>
            {item.blocks.length ? (
              <BlockList
                blocks={item.blocks}
                {...place}
                depth={place.depth + 1}
              />
            ) : (
              <Text style={base}> </Text>
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

function Marker({
  item,
  number,
  width,
  rtl,
  look,
  base,
  depth,
}: Place & {
  item: ListItem;
  number: number | null;
  width: number;
  rtl: boolean;
}) {
  const size = (base.fontSize ?? 17) * look.fontScale;
  const setChecked = useMarkdownHost().setChecked ?? null;
  const { checked } = item;
  if (checked !== null)
    return (
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked, disabled: setChecked === null }}
        disabled={setChecked === null}
        hitSlop={10}
        onPress={() => {
          haptic("selection");
          setChecked?.(item, !checked);
        }}
        style={{
          width: Math.max(width, size * 1.5),
          height: (base.lineHeight ?? 24) * look.fontScale,
          justifyContent: "center",
          alignItems: rtl ? "flex-end" : "flex-start",
        }}
      >
        <Symbol
          name={checked ? "checkmark.circle.fill" : "circle"}
          size={Math.round(size * 1.05)}
          color={checked ? look.link : look.muted}
        />
      </Pressable>
    );
  return (
    <Text
      style={[
        base,
        {
          width,
          color: look.muted,
          fontWeight: "400",
          fontVariant: ["tabular-nums"],
          textAlign: rtl ? "right" : "left",
          writingDirection: rtl ? "rtl" : "ltr",
        },
      ]}
    >
      {number === null
        ? BULLETS[Math.min(depth, BULLETS.length - 1)]
        : number + "."}
    </Text>
  );
}

function Details({
  block,
  ...place
}: Place & { block: Extract<Block, { kind: "details" }> }) {
  const [open, setOpen] = useState(block.open);
  const { look, base } = place;
  return (
    <View style={{ width: "100%" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={({ pressed }) => [styles.summary, pressed && { opacity: 0.6 }]}
      >
        <Symbol
          name={open ? "chevron.down" : "chevron.right"}
          size={13}
          weight="semibold"
          color={look.muted}
        />
        <View style={styles.shrink}>
          <Prose
            inlines={block.summary}
            look={look}
            base={{ ...base, fontWeight: "600" }}
            color={look.text}
            align={null}
            rtl={false}
            heading={false}
            selectable={false}
          />
        </View>
      </Pressable>
      {open && (
        <View style={styles.indent}>
          <BlockList blocks={block.blocks} {...place} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  item: { flexDirection: "row", alignItems: "flex-start" },
  noteLabel: { fontVariant: ["tabular-nums"] },
  quote: { flexDirection: "row", gap: 12 },
  bar: { width: 3, borderRadius: 1.5, alignSelf: "stretch" },
  indent: { paddingLeft: 22 },
  summary: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
});
