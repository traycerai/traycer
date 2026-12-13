import Feather from "@expo/vector-icons/Feather";
import type { Icon } from "../parts";
import { useEffect, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { common, useAppearance } from "../appearance";

export { request as rpc, type Remote } from "../create/creation";

export function Note({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <Text
      style={{ color: colors.muted, fontSize: 14, lineHeight: 20 }}
      selectable
    >
      {children}
    </Text>
  );
}

export function Group({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <View style={{ gap: 9 }}>
      {title && (
        <Text
          accessibilityRole="header"
          style={{ color: colors.text, fontWeight: "600", fontSize: 16 }}
        >
          {title}
        </Text>
      )}
      <View
        style={{
          borderColor: colors.border,
          borderWidth: 1,
          borderRadius: 12,
          backgroundColor: colors.card,
          overflow: "hidden",
        }}
      >
        {children}
      </View>
    </View>
  );
}

export function Row({
  label,
  detail,
  children,
  icon,
  onPress,
  destructive,
}: {
  label: string;
  detail?: string | null;
  children?: ReactNode;
  icon?: Icon;
  onPress?: () => void;
  destructive?: boolean;
}) {
  const { colors } = useAppearance();
  const content = (
    <>
      {icon && <Feather name={icon} size={17} color={colors.muted} />}
      <View style={{ flex: 1, gap: 4 }}>
        <Text
          style={{
            fontSize: 15,
            lineHeight: 21,
            fontWeight: "500",
            color: destructive ? colors.error : colors.text,
          }}
        >
          {label}
        </Text>
        {!!detail && <Note>{detail}</Note>}
      </View>
      {children}
      {onPress && (
        <Feather name="chevron-right" size={16} color={colors.muted} />
      )}
    </>
  );
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: colors.selected },
      ]}
    >
      {content}
    </Pressable>
  ) : (
    <View style={styles.row}>{content}</View>
  );
}

export function Toggle({
  label,
  value,
  detail,
  onChange,
}: {
  label: string;
  value: boolean;
  detail?: string;
  onChange: (next: boolean) => void;
}) {
  const { colors } = useAppearance();
  return (
    <Row label={label} detail={detail}>
      <Switch
        accessibilityLabel={label}
        trackColor={{ true: colors.primary, false: colors.border }}
        thumbColor={value ? colors.background : colors.muted}
        value={value}
        onValueChange={onChange}
      />
    </Row>
  );
}

export function Picker<T extends string>({
  label,
  options,
  value,
  onChange,
  display,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  display?: (value: T) => string;
}) {
  const [open, setOpen] = useState(false);
  const { colors } = useAppearance();
  const title = (value: T) => (display ? display(value) : value);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{ text: title(value) }}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [
          styles.control,
          {
            borderColor: colors.border,
            backgroundColor: pressed ? colors.selected : colors.card,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={{ flexShrink: 1, fontSize: 15, color: colors.text }}
        >
          {title(value)}
        </Text>
        <Feather name="chevron-down" size={16} color={colors.muted} />
      </Pressable>
      {open && (
        <Modal
          transparent
          visible
          animationType="fade"
          onRequestClose={() => setOpen(false)}
        >
          <View style={styles.backdrop}>
            <Pressable
              style={StyleSheet.absoluteFill}
              accessibilityRole="button"
              accessibilityLabel="Dismiss"
              onPress={() => setOpen(false)}
            />
            <View
              accessibilityViewIsModal
              style={{
                backgroundColor: colors.card,
                borderRadius: 14,
                padding: 8,
                maxHeight: "80%",
                width: "100%",
                maxWidth: 440,
              }}
            >
              <View style={styles.row}>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 17,
                    fontWeight: "600",
                    flex: 1,
                  }}
                >
                  {label}
                </Text>
                <Pressable
                  hitSlop={12}
                  accessibilityRole="button"
                  accessibilityLabel="Close"
                  onPress={() => setOpen(false)}
                >
                  <Feather name="x" size={20} color={colors.muted} />
                </Pressable>
              </View>
              <ScrollView keyboardShouldPersistTaps="handled">
                {options.map((option) => (
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{ checked: value === option }}
                    key={option}
                    onPress={() => {
                      setOpen(false);
                      onChange(option);
                    }}
                    style={({ pressed }) => [
                      styles.row,
                      { borderRadius: 8 },
                      (pressed || option === value) && {
                        backgroundColor: colors.selected,
                      },
                    ]}
                  >
                    <Text style={{ flex: 1, color: colors.text, fontSize: 15 }}>
                      {title(option)}
                    </Text>
                    {option === value && (
                      <Feather name="check" color={colors.text} size={18} />
                    )}
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}
    </>
  );
}

// One mount owns one request. Scope and filter changes key the reader so an
// earlier response can never be shown for a different selection.
export function Read<T>({
  load,
  children,
  label,
}: {
  load: () => Promise<T>;
  children: (result: T, refresh: () => void) => ReactNode;
  label: string;
}) {
  const [read] = useState(() => load);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ data: T } | "error" | "pending">(
    "pending",
  );
  function refresh() {
    setState("pending");
    setRevision((n) => n + 1);
  }
  useEffect(() => {
    let current = true;
    void read().then(
      (data) => {
        if (current) setState({ data });
      },
      () => {
        if (current) setState("error");
      },
    );
    return () => {
      current = false;
    };
  }, [read, revision]);
  const { colors } = useAppearance();
  if (state === "pending")
    return (
      <ActivityIndicator
        accessibilityLabel={`Loading ${label}`}
        color={colors.muted}
      />
    );
  if (state === "error")
    return (
      <Group>
        <Row
          label={`Couldn’t load ${label}.`}
          detail="Try again"
          icon="refresh-cw"
          onPress={refresh}
        />
      </Group>
    );
  return <>{children(state.data, refresh)}</>;
}

export function useSave() {
  const [saving, setSaving] = useState(false);
  async function save(action: () => Promise<unknown>, refresh: () => void) {
    if (saving) return;
    setSaving(true);
    try {
      await action();
      refresh();
    } catch {
      Alert.alert(
        "Couldn’t save this setting",
        "Check your connection and try again.",
      );
    } finally {
      setSaving(false);
    }
  }
  return { saving, save };
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    minHeight: 48,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  control: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderRadius: 8,
    minHeight: 42,
    paddingHorizontal: 12,
    gap: 10,
  },
  backdrop: {
    ...common.fill,
    backgroundColor: "rgba(0,0,0,0.45)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
});
