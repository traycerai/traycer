import { browserTabHostname } from "@/lib/browser-view/browser-tab-display";
import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { type, useAppearance } from "../../appearance";
import { AppText, IconButton, Symbol } from "../../parts";
import type { Chrome } from "./page/protocol";

export const CONTROLS_HEIGHT = 56;

/** Where a browser on a phone keeps its controls: under the page. */
export function Controls({
  chrome,
  inset,
  onBack,
  onForward,
  onReload,
  onAddress,
  onTabs,
}: {
  /** Null until the page has said what it shows. */
  chrome: Chrome | null;
  inset: number;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onAddress: () => void;
  onTabs: () => void;
}) {
  const { colors } = useAppearance();
  const address = chrome?.address ?? "";
  const disabled = chrome?.disabled ?? true;
  const place = browserTabHostname(address) ?? address;
  return (
    <View
      style={[
        styles.bar,
        {
          height: CONTROLS_HEIGHT + inset,
          paddingBottom: inset,
          backgroundColor: colors.background,
          borderColor: colors.border,
        },
      ]}
    >
      <IconButton
        symbol="chevron.backward"
        label="Back"
        disabled={disabled || !chrome?.canGoBack}
        onPress={onBack}
      />
      <IconButton
        symbol="chevron.forward"
        label="Forward"
        disabled={disabled || !chrome?.canGoForward}
        onPress={onForward}
      />
      <View style={[styles.address, { backgroundColor: colors.fill }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            address ? `Browser address, ${address}` : "Browser address"
          }
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onAddress}
          style={styles.place}
        >
          {chrome?.private && (
            <Symbol name="theatermasks" size={14} color={colors.notice} />
          )}
          <AppText
            kind="callout"
            tone={place ? "text" : "muted"}
            numberOfLines={1}
            maxFontSizeMultiplier={1.4}
            style={styles.name}
          >
            {place || "Search or enter address"}
          </AppText>
        </Pressable>
        {chrome?.loading ? (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Page loading"
            style={styles.loading}
          >
            <ActivityIndicator size="small" color={colors.muted} />
          </View>
        ) : (
          <IconButton
            symbol="arrow.clockwise"
            label="Reload"
            size={16}
            disabled={disabled || !address}
            onPress={onReload}
          />
        )}
      </View>
      <IconButton
        symbol="square.on.square"
        label="Browser tabs"
        onPress={onTabs}
      />
    </View>
  );
}

/** Types an address over the page, above the keyboard. */
export function AddressEditor({
  initial,
  keyboardHeight,
  onSubmit,
  onCancel,
}: {
  initial: string;
  keyboardHeight: number;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}) {
  const { colors } = useAppearance();
  const [text, setText] = useState(initial);
  return (
    <View style={StyleSheet.absoluteFill}>
      <Pressable
        accessibilityLabel="Cancel"
        accessibilityRole="button"
        onPress={onCancel}
        style={[styles.dim, { backgroundColor: colors.background + "b3" }]}
      />
      <View
        style={[
          styles.editor,
          {
            backgroundColor: colors.background,
            borderColor: colors.border,
            paddingBottom: keyboardHeight + 8,
          },
        ]}
      >
        <TextInput
          accessibilityLabel="Browser address"
          autoCapitalize="none"
          autoComplete="url"
          autoCorrect={false}
          autoFocus
          clearButtonMode="while-editing"
          enterKeyHint="go"
          keyboardType="web-search"
          placeholder="Search or enter a website address"
          placeholderTextColor={colors.muted}
          selectTextOnFocus
          value={text}
          onChangeText={setText}
          onSubmitEditing={() => onSubmit(text)}
          style={[
            type.callout,
            styles.input,
            { color: colors.text, backgroundColor: colors.fill },
          ]}
        />
        <IconButton symbol="xmark" label="Cancel" onPress={onCancel} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  address: {
    flex: 1,
    height: 44,
    borderRadius: 22,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 2,
  },
  place: {
    flex: 1,
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 16,
  },
  name: { flexShrink: 1 },
  loading: { width: 44, alignItems: "center" },
  dim: { flex: 1 },
  editor: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    paddingRight: 4,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    height: 44,
    lineHeight: undefined,
    borderRadius: 22,
    borderCurve: "continuous",
    paddingHorizontal: 16,
  },
});
