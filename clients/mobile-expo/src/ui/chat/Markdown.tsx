import * as Clipboard from "expo-clipboard";
import { memo, useMemo } from "react";
import { FlatList, View } from "react-native";
import { useAppearance } from "../appearance";
import { onAccountLeft } from "../auth/account-scope";
import { haptic } from "../parts";
import { useBar } from "../shell/bar";
import { BlockList, gapAbove } from "./markdown/Blocks";
import {
  documentBlocks,
  forgetDocuments,
  markdownDocument,
} from "./markdown/document";
import { forgetHighlights } from "./markdown/highlight";
import { useLook, type Look, type Size, type Tone } from "./markdown/look";
import type { DocumentBlock } from "./markdown/document";
import type { Block } from "./markdown/types";

export { MarkdownHostProvider, type MarkdownHost } from "./markdown/host";
export { useLinkHost, type LinkPlace } from "./markdown/useLinkHost";
export { MarkdownFindProvider } from "./markdown/find";
export { MarkdownSelection, PlainSelection } from "./markdown/Selection";
export type { Size as MarkdownSize, Tone as MarkdownTone };

onAccountLeft(() => {
  forgetDocuments();
  forgetHighlights();
});

export interface MarkdownProps {
  readonly text: string;
  /** The text is still arriving: its unfinished end is drawn as what it will be. */
  readonly streaming?: boolean;
  /** `received` and `sent` stand on a bubble, `plain` on the screen. */
  readonly tone?: Tone;
  /** `document` for a page, `compact` for a card. */
  readonly size?: Size;
  /** Holding a paragraph copies it. */
  readonly selectable?: boolean;
}

/**
 * Markdown as native text. It has no margin of its own and is as narrow as its
 * words, except that code, tables and pictures take the full width.
 */
export const Markdown = memo(function Markdown({
  text,
  streaming,
  tone,
  size,
  selectable,
}: MarkdownProps) {
  const look = useLook(tone ?? "plain", size ?? "chat");
  const blocks = useMemo(
    () => markdownDocument(text, streaming === true),
    [streaming, text],
  );
  let before: Block | undefined;
  return (
    <View>
      {blocks.map((block) => {
        const parts = documentBlocks(block);
        const gap = parts.length ? gapAbove(before, parts[0], look) : 0;
        before = parts.at(-1) ?? before;
        return (
          <Section
            key={block.key}
            block={block}
            gap={gap}
            look={look}
            selectable={selectable === true}
          />
        );
      })}
    </View>
  );
});

const Section = memo(function Section({
  block,
  gap,
  look,
  selectable,
}: {
  block: DocumentBlock;
  gap: number;
  look: Look;
  selectable: boolean;
}) {
  const blocks = useMemo(() => documentBlocks(block), [block]);
  return (
    <View style={gap ? { marginTop: gap } : undefined}>
      <BlockList
        blocks={blocks}
        look={look}
        base={look.body}
        muted={false}
        depth={0}
        selectable={selectable}
      />
    </View>
  );
});

/**
 * A long text as a screen of its own, with Copy in the bar. Only the blocks in
 * view are drawn.
 */
export function MarkdownScreen({ text }: { text: string }) {
  const { colors } = useAppearance();
  const look = useLook("plain", "document");
  const blocks = useMemo(() => markdownDocument(text, false), [text]);
  useBar({
    right: [
      {
        label: "Copy",
        symbol: "square.on.square",
        onPress: () => {
          void Clipboard.setStringAsync(text).then(() => haptic("success"));
        },
      },
    ],
  });
  return (
    <FlatList
      data={blocks}
      keyExtractor={(block) => block.key}
      renderItem={({ item, index }) => {
        const before = index ? documentBlocks(blocks[index - 1]).at(-1) : null;
        const [first] = documentBlocks(item);
        return (
          <Section
            block={item}
            gap={before && first ? gapAbove(before, first, look) : 0}
            look={look}
            selectable
          />
        );
      }}
      initialNumToRender={12}
      windowSize={7}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 20, paddingBottom: 48 }}
      style={{ flex: 1, backgroundColor: colors.background }}
    />
  );
}
