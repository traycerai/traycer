import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { common, useAppearance } from "../../appearance";
import { openInBrowser } from "../../chat/markdown/host";
import { Markdown } from "../../chat/Markdown";
import { AppText, Symbol } from "../../parts";
import type { Tone } from "../../shell/controls";

/** A block of the pull request with a bar across its top. */
export function Card({
  tone,
  head,
  children,
}: {
  /** Tints the edge, for an approval or an objection. */
  tone: Tone | null;
  head: ReactNode;
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.row,
          borderColor:
            tone === null || tone === "muted" ? colors.border : colors[tone],
        },
      ]}
    >
      <View style={[styles.head, { borderColor: colors.border }]}>{head}</View>
      {children}
    </View>
  );
}

export function Body({ text, empty }: { text: string; empty: string }) {
  return text.trim() === "" ? (
    <AppText kind="subhead" tone="muted">
      {empty}
    </AppText>
  ) : (
    <Markdown text={text} size="compact" selectable />
  );
}

/** A heading that folds what is under it. */
export function Fold({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  const [open, setOpen] = useState(true);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.fold}
      >
        <AppText kind="footnote" tone="muted" weight="600" style={common.fill}>
          {title}
        </AppText>
        <Symbol
          name={open ? "chevron.down" : "chevron.right"}
          size={11}
          weight="semibold"
          color={colors.muted}
        />
      </Pressable>
      {open && children}
    </>
  );
}

export function WebLink({ url, label }: { url: string; label: string }) {
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => openInBrowser(url)}
      style={styles.link}
    >
      <AppText kind="subhead" tone="accent">
        {label}
      </AppText>
    </Pressable>
  );
}

export function Nothing({ text }: { text: string }) {
  return (
    <AppText kind="subhead" tone="muted" style={styles.nothing}>
      {text}
    </AppText>
  );
}

/** The counts above a list, with a value or a button on the right. */
export function Summary({
  text,
  children,
}: {
  text: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.summary}>
      <AppText kind="subhead" weight="600" style={common.fill}>
        {text}
      </AppText>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginBottom: 14,
    borderRadius: 18,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingLeft: 14,
    paddingRight: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  fold: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 40,
    paddingHorizontal: 16,
  },
  link: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16 },
  nothing: { textAlign: "center", paddingHorizontal: 32, paddingVertical: 48 },
  summary: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 44,
    paddingHorizontal: 16,
  },
});
