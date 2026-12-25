import {
  BROWSER_VIEWPORT_MAX_EDGE,
  BROWSER_VIEWPORT_MIN_EDGE,
} from "@traycer/protocol/host/browser/viewport";
import { useState } from "react";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";
import { type, useAppearance } from "../../appearance";
import { AppText, Group, haptic, PrimaryButton, Row } from "../../parts";
import type { Chrome, ViewportSize } from "./page/protocol";

/** The reference's sizes, in its order. */
const PRESETS: readonly (readonly [string, number, number])[] = [
  ["iPhone SE", 375, 667],
  ["iPhone XR", 414, 896],
  ["iPhone 12 Pro", 390, 844],
  ["iPhone 14 Pro Max", 430, 932],
  ["Pixel 7", 412, 915],
  ["Samsung Galaxy S8+", 360, 740],
  ["Samsung Galaxy S20 Ultra", 412, 915],
  ["iPad Mini", 768, 1024],
  ["iPad Air", 820, 1180],
  ["iPad Pro", 1024, 1366],
  ["Surface Pro 7", 912, 1368],
  ["Surface Duo", 540, 720],
  ["Galaxy Z Fold 5", 344, 882],
  ["Asus Zenbook Fold", 853, 1280],
  ["Samsung Galaxy A51/71", 412, 914],
  ["Nest Hub", 1024, 600],
  ["Nest Hub Max", 1280, 800],
  ["Desktop", 1440, 900],
  ["4K", 3840, 2160],
];

function edge(text: string): number | null {
  const value = Number(text);
  return Number.isInteger(value) &&
    value >= BROWSER_VIEWPORT_MIN_EDGE &&
    value <= BROWSER_VIEWPORT_MAX_EDGE
    ? value
    : null;
}

/** The size the page is laid out at, for everyone who has it open. */
export function PageSize({
  viewport,
  onFit,
  onResize,
}: {
  viewport: NonNullable<Chrome["viewport"]>;
  onFit: () => void;
  onResize: (size: ViewportSize) => void;
}) {
  const { colors } = useAppearance();
  const { fit, fitOwnedHere, size, pending, disabled, error } = viewport;
  const [typed, type_] = useState<{ width: string; height: string } | null>(
    null,
  );
  const shown = typed ?? {
    width: size ? String(size.width) : "",
    height: size ? String(size.height) : "",
  };
  const width = edge(shown.width);
  const height = edge(shown.height);
  const field = (label: string, key: "width" | "height") => (
    <TextInput
      accessibilityLabel={label}
      editable={!disabled}
      keyboardType="number-pad"
      maxLength={4}
      selectTextOnFocus
      placeholder={label}
      placeholderTextColor={colors.muted}
      value={shown[key]}
      onChangeText={(text) => type_({ ...shown, [key]: text })}
      style={[
        type.body,
        styles.field,
        { color: colors.text, backgroundColor: colors.fill },
      ]}
    />
  );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      <Group footer={error ?? undefined}>
        <Row
          symbol="arrow.up.left.and.arrow.down.right"
          title="Fit this phone"
          trailing={fit && fitOwnedHere ? "check" : undefined}
          disabled={disabled}
          onPress={() => {
            haptic("selection");
            type_(null);
            onFit();
          }}
        />
        <View style={styles.custom}>
          {field("Width", "width")}
          <AppText kind="body" tone="muted">
            ×
          </AppText>
          {field("Height", "height")}
          <PrimaryButton
            kind="secondary"
            label="Set"
            busy={pending}
            disabled={disabled || width === null || height === null}
            onPress={() => {
              if (width === null || height === null) return;
              type_(null);
              onResize({ width, height });
            }}
          />
        </View>
      </Group>
      <Group>
        {PRESETS.map(([name, presetWidth, presetHeight]) => (
          <Row
            key={name}
            title={name}
            value={`${presetWidth} × ${presetHeight}`}
            trailing={
              !fit &&
              size?.width === presetWidth &&
              size.height === presetHeight
                ? "check"
                : undefined
            }
            disabled={disabled}
            onPress={() => {
              haptic("selection");
              type_(null);
              onResize({ width: presetWidth, height: presetHeight });
            }}
          />
        ))}
      </Group>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  custom: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  field: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 12,
    fontVariant: ["tabular-nums"],
  },
});
