import type { JsonContent } from "@traycer/protocol/common/registry";
import { memo, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { fileAttachmentAttrsOf } from "@/lib/composer/file-attachments";
import { mentionChipLabel } from "@/lib/composer/mentions/attachments";
import {
  mentionAttachmentFromAttrs,
  mentionPlainTextFromAttrs,
  slashCommandLabelFromAttrs,
} from "@/lib/composer/tiptap-json-content";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";

interface Drawn {
  readonly words: { readonly text: string; readonly chip: boolean }[];
  readonly files: string[];
  images: number;
}

function collect(node: JsonContent, drawn: Drawn) {
  switch (node.type) {
    case "text":
      drawn.words.push({ text: node.text ?? "", chip: false });
      return;
    case "hardBreak":
      drawn.words.push({ text: "\n", chip: false });
      return;
    case "mention": {
      const mention = mentionAttachmentFromAttrs(node.attrs);
      drawn.words.push({
        text:
          mention === null
            ? mentionPlainTextFromAttrs(node.attrs)
            : mentionChipLabel(mention),
        chip: true,
      });
      return;
    }
    case "slashCommand":
      drawn.words.push({
        text: slashCommandLabelFromAttrs(node.attrs),
        chip: true,
      });
      return;
    case "imageAttachment":
      drawn.images += 1;
      return;
    case "fileAttachment":
      drawn.files.push(fileAttachmentAttrsOf(node.attrs)?.fileName ?? "File");
      return;
    case "paragraph":
    case "codeBlock":
      if (drawn.words.length > 0) drawn.words.push({ text: "\n", chip: false });
  }
  for (const child of node.content ?? []) collect(child, drawn);
}

export interface WordsInk {
  readonly text: string;
  readonly quiet: string;
  readonly chip: string;
}

/** A message's words, its mentions and commands set apart, and what is attached. */
export const DraftWords = memo(function DraftWords({
  content,
  fallback,
  lines,
  ink,
}: {
  content: JsonContent;
  /** Stands in for a message without any words. */
  fallback: string;
  /** Null shows every line. */
  lines: number | null;
  /** Null takes the page's own colours. */
  ink: WordsInk | null;
}) {
  const { colors } = useAppearance();
  const {
    text: main,
    quiet,
    chip: apart,
  } = ink ?? {
    text: colors.text,
    quiet: colors.muted,
    chip: colors.accent,
  };
  const { words, files, images } = useMemo(() => {
    const drawn: Drawn = { words: [], files: [], images: 0 };
    collect(content, drawn);
    return drawn;
  }, [content]);
  const spoken = words.some(({ text }) => text.trim() !== "");
  const attached = images > 0 || files.length > 0;
  return (
    <>
      {(spoken || !attached) && (
        <AppText
          kind="body"
          numberOfLines={lines ?? undefined}
          style={{ color: main }}
        >
          {spoken
            ? words.map(({ text, chip }, index) =>
                chip ? (
                  <Text key={index} style={[styles.chip, { color: apart }]}>
                    {text}
                  </Text>
                ) : (
                  text
                ),
              )
            : fallback}
        </AppText>
      )}
      {attached && (
        <View style={styles.attached}>
          {images > 0 && (
            <>
              <Symbol name="photo" size={13} color={quiet} />
              <AppText kind="footnote" style={{ color: quiet }}>
                {images === 1 ? "1 image" : `${images} images`}
              </AppText>
            </>
          )}
          {files.length > 0 && (
            <>
              <Symbol name="doc" size={13} color={quiet} />
              <AppText
                kind="footnote"
                numberOfLines={1}
                style={[styles.files, { color: quiet }]}
              >
                {files.join(", ")}
              </AppText>
            </>
          )}
        </View>
      )}
    </>
  );
});

const styles = StyleSheet.create({
  chip: { fontWeight: "600" },
  attached: { flexDirection: "row", alignItems: "center", gap: 6 },
  files: { flexShrink: 1 },
});
