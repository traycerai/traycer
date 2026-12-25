import { Fragment, memo, useMemo, type ReactNode } from "react";
import {
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type TextStyle,
} from "react-native";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { mentionChipLabel } from "@/lib/composer/mentions/attachments";
import {
  mentionAttachmentFromAttrs,
  mentionPlainTextFromAttrs,
  slashCommandLabelFromAttrs,
  stringValue,
} from "@/lib/composer/tiptap-json-content";
import type { MentionAttachment } from "@/lib/composer/types";
import { CodeBlock } from "../../markdown/Code";
import { foundPieces, useFindSearch, type Piece } from "../../markdown/find";
import {
  openInBrowser,
  useMarkdownHost,
  type MarkdownHost,
} from "../../markdown/host";
import { FOUND_STYLE, MONO, useLook } from "../../markdown/look";
import { useTranscript } from "../context";
import type { TranscriptServices } from "../types";
import type { Side } from "./Bubble";
import { FileChip } from "./FileChip";
import { useInk, type Ink } from "./ink";
import type { PictureNumbers } from "./picture-numbers";

/** The person's own words, with their mentions, commands, lists and files. */
export const PersonContent = memo(function PersonContent({
  content,
  side,
  numbers,
}: {
  content: JsonContent;
  side: Side;
  /** What the words call each picture; `null` where they name none. */
  numbers: PictureNumbers | null;
}) {
  const ink = useInk(side);
  return (
    <View style={styles.blocks}>
      <Blocks
        nodes={content.content ?? []}
        ink={ink}
        side={side}
        numbers={numbers}
      />
    </View>
  );
});

interface Drawn {
  readonly ink: Ink;
  readonly side: Side;
  readonly numbers: PictureNumbers | null;
}

function Blocks({
  nodes,
  ...drawn
}: { nodes: ReadonlyArray<JsonContent> } & Drawn) {
  return nodes.map((node, index) => (
    <BlockNode key={index} node={node} {...drawn} />
  ));
}

/** A paragraph's words without the space a picture leaves at either end. */
function trimmed(words: ReadonlyArray<JsonContent>): JsonContent[] {
  const kept = [...words];
  const first = kept.at(0);
  if (first?.text !== undefined)
    kept[0] = { ...first, text: first.text.trimStart() };
  const last = kept.at(-1);
  if (last?.text !== undefined)
    kept[kept.length - 1] = { ...last, text: last.text.trimEnd() };
  return kept;
}

function BlockNode({
  node,
  ...drawn
}: { node: JsonContent } & Drawn): ReactNode {
  const { ink, numbers } = drawn;
  const children = node.content ?? [];
  switch (node.type) {
    case "paragraph": {
      const words = children.filter(
        (child) =>
          !isFile(child) &&
          (child.type !== "imageAttachment" || numbers !== null),
      );
      return (
        <>
          {words.some(isSaid) && (
            <Line nodes={trimmed(words)} ink={ink} numbers={numbers} />
          )}
          {children.filter(isFile).map((file, index) => (
            <FileChip key={index} node={file} color={ink.text} />
          ))}
        </>
      );
    }
    case "attachmentGroup":
    case "imageAttachment":
      return null;
    case "fileAttachment":
    case "externalUnavailableAttachment":
      return <FileChip node={node} color={ink.text} />;
    case "bulletList":
    case "orderedList":
      return <List node={node} {...drawn} />;
    case "codeBlock":
      return <Code node={node} side={drawn.side} />;
    case "blockquote":
    case "sourcedQuote":
      return (
        <View style={[styles.quote, { borderLeftColor: ink.line }]}>
          <Blocks nodes={children} {...drawn} />
        </View>
      );
    default:
      return children.length > 0 ? (
        <Blocks nodes={children} {...drawn} />
      ) : (
        <Line nodes={[node]} ink={ink} numbers={numbers} />
      );
  }
}

function List({ node, ...drawn }: { node: JsonContent } & Drawn) {
  const { fontScale } = useWindowDimensions();
  const items = node.content ?? [];
  const start =
    node.type !== "orderedList"
      ? null
      : typeof node.attrs?.start === "number"
        ? node.attrs.start
        : 1;
  const digits = start === null ? 0 : `${start + items.length - 1}`.length;
  const width = (start === null ? 12 : digits * 10 + 6) * fontScale;
  return (
    <View style={styles.list}>
      {items.map((item, index) => (
        <View key={index} style={styles.item}>
          <Text style={[styles.body, { width, color: drawn.ink.text }]}>
            {start === null ? "•" : `${start + index}.`}
          </Text>
          <View style={styles.words}>
            <Blocks nodes={item.content ?? []} {...drawn} />
          </View>
        </View>
      ))}
    </View>
  );
}

function Code({ node, side }: { node: JsonContent; side: Side }) {
  const look = useLook(side, "chat");
  return (
    <CodeBlock
      code={(node.content ?? []).map((child) => child.text ?? "").join("")}
      language={stringValue(node.attrs?.language) ?? ""}
      streaming={false}
      look={look}
      selectable={false}
    />
  );
}

/** Pictures on a line of their own are above the bubble already. */
function isSaid(node: JsonContent): boolean {
  return node.type === "text"
    ? node.text?.trim() !== ""
    : node.type !== "imageAttachment";
}

function isFile(node: JsonContent): boolean {
  return (
    node.type === "fileAttachment" ||
    node.type === "externalUnavailableAttachment"
  );
}

/** What one inline node says, as the person reads it. */
function wordsOf(node: JsonContent, numbers: PictureNumbers | null): string {
  switch (node.type) {
    case undefined:
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "slashCommand":
      return slashCommandLabelFromAttrs(node.attrs);
    case "imageAttachment":
      return `Image#${numbers?.get(node) ?? 1}`;
    case "mention": {
      const mention = mentionAttachmentFromAttrs(node.attrs);
      return mention === null
        ? mentionPlainTextFromAttrs(node.attrs)
        : mentionChipLabel(mention);
    }
    default:
      return (node.content ?? [])
        .map((child) => wordsOf(child, numbers))
        .join("");
  }
}

/** One paragraph, with what chat search looks for marked in it. */
function Line({
  nodes,
  ink,
  numbers,
}: {
  nodes: ReadonlyArray<JsonContent>;
  ink: Ink;
  numbers: PictureNumbers | null;
}) {
  const search = useFindSearch();
  const texts = useMemo(
    () => nodes.map((node) => wordsOf(node, numbers)),
    [nodes, numbers],
  );
  const pieces = useMemo(() => foundPieces(texts, search), [search, texts]);
  return (
    <Text
      dynamicTypeRamp="body"
      style={[styles.body, { color: ink.text, writingDirection: "auto" }]}
    >
      {nodes.map((node, index) => (
        <Inline
          key={index}
          node={node}
          text={texts[index]}
          pieces={pieces?.[index] ?? null}
          ink={ink}
        />
      ))}
    </Text>
  );
}

function Inline({
  node,
  text,
  pieces,
  ink,
}: {
  node: JsonContent;
  text: string;
  pieces: readonly Piece[] | null;
  ink: Ink;
}): ReactNode {
  switch (node.type) {
    case undefined:
    case "text":
      return <Words node={node} text={text} pieces={pieces} ink={ink} />;
    case "slashCommand":
    case "imageAttachment":
      return <Text style={[styles.chip, wholly(pieces)]}>{text}</Text>;
    case "mention": {
      const mention = mentionAttachmentFromAttrs(node.attrs);
      if (mention !== null)
        return <MentionWord mention={mention} pieces={pieces} />;
      return node.attrs?.contextType === "user" ? (
        <Text style={[styles.chip, wholly(pieces)]}>{text}</Text>
      ) : (
        <Marked text={text} pieces={pieces} />
      );
    }
    default:
      return <Marked text={text} pieces={pieces} />;
  }
}

/** A name is one thing: it is marked as a whole. */
function wholly(pieces: readonly Piece[] | null) {
  return pieces?.some(({ found }) => found) ? FOUND_STYLE : undefined;
}

export function Marked({
  text,
  pieces,
}: {
  text: string;
  pieces: readonly Piece[] | null;
}): ReactNode {
  if (pieces === null || !pieces.some(({ found }) => found)) return text;
  return pieces.map((piece, index) =>
    piece.found ? (
      <Text key={index} style={FOUND_STYLE}>
        {piece.text}
      </Text>
    ) : (
      <Fragment key={index}>{piece.text}</Fragment>
    ),
  );
}

export function MentionWord({
  mention,
  pieces,
}: {
  mention: MentionAttachment;
  pieces: readonly Piece[] | null;
}) {
  const services = useTranscript();
  const host = useMarkdownHost();
  const open = mentionOpener(mention, services, host);
  return (
    <Text
      style={[styles.chip, wholly(pieces)]}
      accessibilityRole={open === null ? undefined : "link"}
      onPress={open ?? undefined}
    >
      {mentionChipLabel(mention)}
    </Text>
  );
}

function mentionOpener(
  mention: MentionAttachment,
  services: TranscriptServices,
  { openMention }: MarkdownHost,
): (() => void) | null {
  if ("url" in mention) {
    const { url } = mention;
    return url === "" ? null : () => openInBrowser(url);
  }
  if ("chatId" in mention) {
    const { artifactId, epicId: taskId } = mention;
    const chatId =
      mention.chatId ?? mention.terminalAgentId ?? mention.botTrunkChatId;
    if (openMention === null) return null;
    if (artifactId !== null)
      return () => openMention({ kind: "artifact", taskId, artifactId });
    if (chatId !== null)
      return () => openMention({ kind: "chat", taskId, chatId });
    return mention.contextType === "epic" || mention.contextType === "bot"
      ? () => openMention({ kind: "task", taskId })
      : null;
  }
  if (mention.contextType !== "file") return null;
  const path = mention.absolutePath ?? mention.path;
  return () => services.openFile(path, null);
}

function Words({
  node,
  text,
  pieces,
  ink,
}: {
  node: JsonContent;
  text: string;
  pieces: readonly Piece[] | null;
  ink: Ink;
}): ReactNode {
  const { openLink } = useTranscript();
  const marks = node.marks ?? [];
  const words = <Marked text={text} pieces={pieces} />;
  if (marks.length === 0) return words;
  const style: TextStyle[] = [];
  let href: string | null = null;
  for (const mark of marks) {
    if (mark.type === "bold") style.push(styles.bold);
    else if (mark.type === "italic") style.push(styles.italic);
    else if (mark.type === "strike") style.push(styles.strike);
    else if (mark.type === "underline") style.push(styles.underline);
    else if (mark.type === "code")
      style.push(styles.inlineCode, { backgroundColor: ink.ground });
    else if (mark.type === "link") {
      href = stringValue(mark.attrs?.href);
      style.push(styles.underline);
    }
  }
  const link = href;
  return (
    <Text
      style={style}
      accessibilityRole={link === null ? undefined : "link"}
      onPress={link === null ? undefined : () => openLink(link)}
    >
      {words}
    </Text>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: 8 },
  body: { fontSize: 17, lineHeight: 24 },
  chip: { fontWeight: "600" },
  bold: { fontWeight: "700" },
  italic: { fontStyle: "italic" },
  strike: { textDecorationLine: "line-through" },
  underline: { textDecorationLine: "underline" },
  inlineCode: { fontFamily: MONO, fontSize: 15 },
  list: { gap: 4 },
  item: { flexDirection: "row", gap: 6 },
  words: { flexShrink: 1, gap: 4 },
  quote: { borderLeftWidth: 2, paddingLeft: 10, gap: 6 },
});
