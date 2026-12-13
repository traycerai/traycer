import Feather from "@expo/vector-icons/Feather";
import type { ComponentProps, ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { common, useAppearance } from "../appearance";

export function Sheet({
  title,
  children,
  close,
  back,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  back?: () => void;
}) {
  const { colors } = useAppearance();
  const insets = useSafeAreaInsets();
  return (
    <Modal animationType="slide" transparent onRequestClose={back ?? close}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.scrim}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          onPress={close}
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              paddingBottom: Math.max(insets.bottom, 12),
            },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: colors.border }]} />
          <View style={styles.header}>
            {back ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Back"
                style={common.action}
                onPress={back}
              >
                <Feather name="chevron-left" size={22} color={colors.text} />
              </Pressable>
            ) : (
              <View style={common.action} />
            )}
            <Text
              numberOfLines={1}
              style={[styles.title, { color: colors.text }]}
              accessibilityRole="header"
            >
              {title}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              style={common.action}
              onPress={close}
            >
              <Feather name="x" size={19} color={colors.muted} />
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={styles.content}
          >
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Row({
  label,
  detail,
  icon,
  onPress,
  selected,
  disabled,
  more,
}: {
  label: string;
  detail?: string | null;
  icon?: ComponentProps<typeof Feather>["name"];
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  more?: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole={selected === undefined ? "button" : "radio"}
      disabled={disabled}
      accessibilityState={{ checked: selected, disabled }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          opacity: disabled ? 0.5 : 1,
          backgroundColor: pressed || selected ? colors.surface : "transparent",
        },
      ]}
    >
      {icon && <Feather name={icon} color={colors.muted} size={17} />}
      <View style={common.fill}>
        <Text
          style={{
            fontSize: 15,
            lineHeight: 21,
            fontWeight: "500",
            color: colors.text,
          }}
        >
          {label}
        </Text>
        {!!detail && (
          <Text
            style={{
              fontSize: 13,
              lineHeight: 18,
              color: colors.muted,
              marginTop: 3,
            }}
          >
            {detail}
          </Text>
        )}
      </View>
      {(selected || more) && (
        <Feather
          name={selected ? "check" : "chevron-right"}
          color={colors.text}
          size={17}
        />
      )}
    </Pressable>
  );
}

export function Section({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <Text
      accessibilityRole="header"
      style={[styles.section, { color: colors.muted }]}
    >
      {children}
    </Text>
  );
}

export function Field({
  label,
  value,
  onChange,
  onSubmit,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  onSubmit?: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <TextInput
      autoCapitalize="none"
      autoCorrect={false}
      value={value}
      onChangeText={onChange}
      placeholder={label}
      accessibilityLabel={label}
      placeholderTextColor={colors.muted}
      style={[styles.input, { color: colors.text, borderColor: colors.border }]}
      clearButtonMode="while-editing"
      onSubmitEditing={onSubmit}
      returnKeyType={onSubmit ? "go" : "done"}
    />
  );
}

const styles = StyleSheet.create({
  scrim: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  sheet: {
    maxHeight: "85%",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 8,
  },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: "center" },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 6 },
  title: { flex: 1, textAlign: "center", fontSize: 16, fontWeight: "600" },
  content: { paddingHorizontal: 10, paddingBottom: 8, gap: 2 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 9,
  },
  input: {
    fontSize: 16,
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 44,
    paddingHorizontal: 12,
    marginHorizontal: 6,
    marginVertical: 6,
  },
  section: {
    marginTop: 14,
    marginBottom: 6,
    marginHorizontal: 12,
    fontSize: 11,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.7,
  },
});
