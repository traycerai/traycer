import type { ReactNode } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { common, useAppearance } from "../../appearance";
import { AppText, type Tone } from "../../shell/controls";

/** A padded block of text inside a `Group`. */
export function Lines({ children }: { children: ReactNode }) {
  return <View style={styles.lines}>{children}</View>;
}

export function Line({ children }: { children: ReactNode }) {
  return <AppText kind="body">{children}</AppText>;
}

export function Note({
  tone,
  children,
}: {
  tone: Tone | undefined;
  children: ReactNode;
}) {
  return (
    <AppText kind="footnote" tone={tone ?? "muted"}>
      {children}
    </AppText>
  );
}

/** A title over scrolling content, with its buttons always in reach. */
export function MovePage({
  title,
  body,
  buttons,
  children,
}: {
  title: string;
  body: string | null;
  buttons: ReactNode;
  children: ReactNode;
}) {
  const { bottom } = useSafeAreaInsets();
  const { colors } = useAppearance();
  return (
    <View style={common.fill}>
      <ScrollView
        style={common.fill}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.page}
      >
        <View style={styles.heading}>
          <AppText kind="title" accessibilityRole="header">
            {title}
          </AppText>
          {body !== null && (
            <AppText kind="subhead" tone="muted">
              {body}
            </AppText>
          )}
        </View>
        {children}
      </ScrollView>
      <View
        style={[
          styles.buttons,
          {
            borderTopColor: colors.border,
            paddingBottom: Math.max(bottom, 12),
          },
        ]}
      >
        {buttons}
      </View>
    </View>
  );
}

export function Busy({ label }: { label: string }) {
  return (
    <View style={styles.busy} accessibilityLiveRegion="polite">
      <ActivityIndicator />
      <AppText kind="subhead" tone="muted">
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  lines: { paddingHorizontal: 16, paddingVertical: 11, gap: 4 },
  page: { paddingTop: 12, paddingBottom: 24, gap: 18 },
  heading: { paddingHorizontal: 20, gap: 6 },
  buttons: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingTop: 12,
    gap: 10,
  },
  busy: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 28,
  },
});
