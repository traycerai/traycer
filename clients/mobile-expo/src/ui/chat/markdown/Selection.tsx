import { memo, useMemo } from "react";
import { Text, TextInput, type TextStyle } from "react-native";
import { parse } from "../parse-markdown";
import { MONO, useLook, type Look, type Tone } from "./look";
import { runStyle } from "./Prose";
import type { Block, Inline } from "./types";

interface Run {
  readonly text: string;
  readonly style: TextStyle | null;
}

/** Lays the blocks out as one long text, the only thing iOS selects across. */
class Page {
  readonly runs: Run[] = [];

  constructor(private readonly look: Look) {}

  private add(text: string, style: TextStyle | null) {
    this.runs.push({ text, style });
  }

  private prose(
    inlines: readonly Inline[],
    base: TextStyle,
    own: TextStyle | null,
  ) {
    for (const part of inlines) {
      const style = part.marks ? runStyle(part.marks, this.look, base) : null;
      this.add(part.text, own || style ? { ...own, ...style } : null);
    }
  }

  blocks(blocks: readonly Block[], indent: string, tight: boolean) {
    blocks.forEach((block, index) => {
      if (index > 0) {
        this.add(tight ? "\n" : "\n\n", null);
        if (indent) this.add(indent, null);
      }
      this.block(block, indent);
    });
  }

  private block(block: Block, indent: string) {
    const { look } = this;
    const code: TextStyle = {
      ...look.code,
      fontFamily: MONO,
      color: look.codeText,
    };
    switch (block.kind) {
      case "paragraph":
        this.prose(block.inlines, look.body, null);
        return;
      case "heading": {
        const base = look.headings[block.depth - 1] ?? look.body;
        this.prose(block.inlines, base, base);
        return;
      }
      case "code":
        this.add(block.text, code);
        return;
      case "diagram":
      case "wireframe":
        this.add(block.source, code);
        return;
      case "quote":
      case "indent":
        this.blocks(block.blocks, indent, false);
        return;
      case "note":
        this.add(block.label + ". ", { color: look.muted });
        this.blocks(block.blocks, indent, false);
        return;
      case "details":
        this.prose(block.summary, look.body, { fontWeight: "600" });
        this.add("\n\n", null);
        this.blocks(block.blocks, indent, false);
        return;
      case "pictures":
        this.add(
          block.pictures.map((picture) => picture.alt || "Image").join("\n"),
          { color: look.muted, fontStyle: "italic" },
        );
        return;
      case "table":
        [block.table.head, ...block.table.rows]
          .filter((row) => row.length > 0)
          .forEach((row, index) => {
            if (index > 0) this.add("\n", null);
            this.add(
              row.map((cell) => cell.text.trim()).join("\t"),
              index === 0 ? { ...look.cell, fontWeight: "600" } : look.cell,
            );
          });
        return;
      case "list":
        block.items.forEach((item, index) => {
          if (index > 0) this.add("\n" + indent, null);
          const marker =
            item.checked !== null
              ? item.checked
                ? "☑︎"
                : "☐"
              : block.start === null
                ? "•"
                : block.start + index + ".";
          this.add(marker + " ", { color: look.muted });
          this.blocks(item.blocks, indent + "    ", true);
        });
        return;
      case "rule":
        this.add("⸻", { color: look.muted });
    }
  }
}

/**
 * A whole message as one text the person can select any part of, across
 * paragraphs. It scrolls with whatever it is in, and nothing in it can be
 * tapped: `<Markdown>` is for reading.
 */
export const MarkdownSelection = memo(function MarkdownSelection({
  text,
  tone,
  onSelect,
}: {
  readonly text: string;
  readonly tone: Tone;
  /** What is selected, "" for nothing. */
  readonly onSelect: ((text: string) => void) | null;
}) {
  const look = useLook(tone, "chat");
  const runs = useMemo(() => {
    const page = new Page(look);
    page.blocks(parse(text, false), "", false);
    return page.runs;
  }, [look, text]);
  return <Selectable runs={runs} look={look} onSelect={onSelect} />;
});

/** The same for words that are no Markdown. */
export function PlainSelection({
  text,
  tone,
  onSelect,
}: {
  readonly text: string;
  readonly tone: Tone;
  readonly onSelect: ((text: string) => void) | null;
}) {
  const look = useLook(tone, "chat");
  const runs = useMemo(() => [{ text, style: null }], [text]);
  return <Selectable runs={runs} look={look} onSelect={onSelect} />;
}

function Selectable({
  runs,
  look,
  onSelect,
}: {
  runs: readonly Run[];
  look: Look;
  onSelect: ((text: string) => void) | null;
}) {
  return (
    <TextInput
      multiline
      editable={false}
      scrollEnabled={false}
      dataDetectorTypes="none"
      onSelectionChange={
        onSelect === null
          ? undefined
          : ({ nativeEvent: { selection } }) =>
              onSelect(
                runs
                  .map((run) => run.text)
                  .join("")
                  .slice(selection.start, selection.end),
              )
      }
      style={[
        look.body,
        {
          color: look.text,
          padding: 0,
          paddingTop: 0,
          textAlignVertical: "top",
        },
      ]}
    >
      {runs.map(({ text, style }, index) => (
        <Text key={index} style={style ?? undefined}>
          {text}
        </Text>
      ))}
    </TextInput>
  );
}
