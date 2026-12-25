import Feather from "@expo/vector-icons/Feather";
import SegmentedControl from "@expo/ui/community/segmented-control";
import { MenuView } from "@expo/ui/community/menu";
import {
  notificationAsync,
  NotificationFeedbackType,
  selectionAsync,
} from "expo-haptics";
import { SymbolView, type SFSymbol } from "expo-symbols";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type HostInstance,
  type KeyboardTypeOptions,
  type ScrollViewInstance,
} from "react-native";
import { copyText } from "../../native/clipboard";
import { useAppearance } from "../appearance";
import type { Icon } from "../parts";
import { AnchorContext } from "./frame";

export { request as rpc, type Remote } from "../create/creation";

/** Grouped-list colors: the page sits behind the cards, as in iOS Settings. */
export function useGrouped() {
  const { colors, dark } = useAppearance();
  return {
    colors,
    page: dark ? colors.background : colors.surface,
    card: colors.card,
  };
}

const RevealContext = createContext<((target: HostInstance) => void) | null>(
  null,
);

/** Spread on a `FlatList` or `SectionList` that is a settings page's body. */
export function useListProps() {
  const { page } = useGrouped();
  return {
    contentInsetAdjustmentBehavior: "automatic",
    automaticallyAdjustKeyboardInsets: true,
    keyboardDismissMode: "interactive",
    keyboardShouldPersistTaps: "handled",
    style: { flex: 1, backgroundColor: page },
    contentContainerStyle: styles.content,
  } as const;
}

/** The environment, or environment and computer, an open section is for. */
export const ScopeContext = createContext<string | null>(null);

/**
 * What this section's settings are for. `Page` draws it; a section whose body
 * is a list puts it first in the list's header.
 */
export function ScopeLine() {
  const scope = useContext(ScopeContext);
  return scope === null ? null : <Note>{scope}</Note>;
}

/** A settings page's scroll container. `refresh` adds pull to refresh. */
export function Page({
  children,
  refresh,
}: {
  children: ReactNode;
  refresh?: () => void | Promise<unknown>;
}) {
  const props = useListProps();
  const { colors } = useAppearance();
  const [refreshing, setRefreshing] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  const content = useRef<HostInstance>(null);
  const reveal = useCallback((target: HostInstance) => {
    if (content.current === null) return;
    target.measureLayout(content.current, (_x, y) =>
      scroll.current?.scrollTo({ y: Math.max(0, y - 48), animated: true }),
    );
  }, []);
  return (
    <ScrollView
      ref={scroll}
      {...props}
      refreshControl={
        refresh && (
          <RefreshControl
            tintColor={colors.muted}
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void Promise.resolve(refresh()).finally(() =>
                setRefreshing(false),
              );
            }}
          />
        )
      }
    >
      <RevealContext.Provider value={reveal}>
        <View ref={content} style={styles.stack}>
          <ScopeLine />
          {children}
        </View>
      </RevealContext.Provider>
    </ScrollView>
  );
}

// A search result scrolls its row into view and tints it once.
function useReveal(anchor: string | null | undefined) {
  const wanted = useContext(AnchorContext);
  const reveal = useContext(RevealContext);
  const ref = useRef<HostInstance>(null);
  const [tint] = useState(() => new Animated.Value(0));
  const matches = anchor !== null && anchor !== undefined && anchor === wanted;
  useEffect(() => {
    if (!matches || reveal === null) return;
    const timer = setTimeout(() => {
      if (ref.current === null) return;
      reveal(ref.current);
      Animated.sequence([
        Animated.timing(tint, {
          toValue: 1,
          duration: 250,
          useNativeDriver: true,
        }),
        Animated.timing(tint, {
          toValue: 0,
          duration: 900,
          delay: 500,
          useNativeDriver: true,
        }),
      ]).start();
    }, 350);
    return () => clearTimeout(timer);
  }, [matches, reveal, tint]);
  return { ref, tint: matches ? tint : null };
}

export function Symbol({
  name,
  size,
  color,
}: {
  name: SFSymbol;
  size: number;
  color: string;
}) {
  return (
    <SymbolView
      name={name}
      size={size}
      tintColor={color}
      resizeMode="scaleAspectFit"
      // iOS would read the symbol's own name as part of its row's label.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      fallback={<View style={{ width: size, height: size }} />}
    />
  );
}

/** Secondary text on the page itself. */
export function Note({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <Text
      style={{
        color: colors.muted,
        fontSize: 13,
        lineHeight: 18,
        paddingHorizontal: 16,
      }}
      selectable
    >
      {children}
    </Text>
  );
}

/** The heading over a group in a page whose body is a list. */
export function Heading({ children }: { children: string }) {
  const { colors } = useAppearance();
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: colors.muted,
        fontSize: 15,
        fontWeight: "600",
        paddingHorizontal: 16,
        paddingTop: 26,
        paddingBottom: 7,
      }}
    >
      {children}
    </Text>
  );
}

/** One row's share of an inset card, for a card whose rows are a list's. */
export function Card({
  first,
  last,
  children,
}: {
  first: boolean;
  last: boolean;
  children: ReactNode;
}) {
  const { card } = useGrouped();
  const top = first ? 22 : 0;
  const bottom = last ? 22 : 0;
  return (
    <View
      style={{
        backgroundColor: card,
        overflow: "hidden",
        borderCurve: "continuous",
        borderTopLeftRadius: top,
        borderTopRightRadius: top,
        borderBottomLeftRadius: bottom,
        borderBottomRightRadius: bottom,
      }}
    >
      {children}
    </View>
  );
}

/** An inset grouped card, with an optional header above and footer below. */
export function Group({
  title,
  footer,
  anchor,
  children,
}: {
  title?: string;
  footer?: ReactNode;
  anchor?: string | null;
  children: ReactNode;
}) {
  const { colors, card } = useGrouped();
  const { ref } = useReveal(anchor);
  return (
    <View ref={ref} collapsable={false} style={{ gap: 7 }}>
      {title && (
        <Text
          accessibilityRole="header"
          style={{
            color: colors.muted,
            fontSize: 15,
            fontWeight: "600",
            paddingHorizontal: 16,
          }}
        >
          {title}
        </Text>
      )}
      <View style={[styles.card, { backgroundColor: card }]}>
        <View style={{ marginBottom: -StyleSheet.hairlineWidth }}>
          {children}
        </View>
      </View>
      {!!footer && <Note>{footer}</Note>}
    </View>
  );
}

function Separator({ inset }: { inset: number }) {
  const { colors } = useAppearance();
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: inset,
        right: 0,
        bottom: 0,
        height: StyleSheet.hairlineWidth,
        backgroundColor: colors.border,
      }}
    />
  );
}

/**
 * How a row fits the reader's text size. At the accessibility sizes a value
 * goes under its label, as in iOS Settings, so neither breaks inside a word.
 */
function useTextSize() {
  const { fontScale } = useWindowDimensions();
  return {
    stacked: fontScale > 1.5,
    icon: Math.min(Math.max(fontScale, 1), 1.8),
  };
}

/** Shrinks a word too long for the line, which would otherwise break inside. */
const oneWord = { numberOfLines: 1, adjustsFontSizeToFit: true } as const;

export interface RowProps {
  label: string;
  /** A second line under the label. */
  detail?: ReactNode;
  /** The current value, on the right. */
  value?: string;
  symbol?: SFSymbol;
  icon?: Icon;
  onPress?: () => void;
  destructive?: boolean;
  disabled?: boolean;
  /** Shows a spinner in place of the accessory. */
  busy?: boolean;
  /** `false` where the row acts in place instead of opening something. */
  chevron?: boolean;
  checked?: boolean;
  anchor?: string | null;
  /** The control on the right. */
  children?: ReactNode;
}

export function Row({
  label,
  detail,
  value,
  symbol,
  icon,
  onPress,
  destructive,
  disabled,
  busy,
  chevron,
  checked,
  anchor,
  children,
}: RowProps) {
  const { colors } = useAppearance();
  const { ref, tint } = useReveal(anchor);
  const { stacked, icon: grown } = useTextSize();
  const iconWidth = { width: 26 * grown };
  const inset = symbol || icon ? 28 + iconWidth.width : 16;
  const trailing = (
    <>
      {value !== undefined && (
        <Text
          numberOfLines={stacked ? undefined : 1}
          style={[
            { color: colors.muted, fontSize: 17 },
            !stacked && { maxWidth: "50%" },
          ]}
        >
          {value}
        </Text>
      )}
      {busy ? <ActivityIndicator color={colors.muted} /> : children}
    </>
  );
  const content = (
    <>
      {tint !== null && (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: colors.selected, opacity: tint },
          ]}
        />
      )}
      {symbol ? (
        <View style={[styles.icon, iconWidth]}>
          <Symbol
            name={symbol}
            size={21 * grown}
            color={destructive ? colors.error : colors.text}
          />
        </View>
      ) : (
        icon && (
          <View style={[styles.icon, iconWidth]}>
            <Feather name={icon} size={19 * grown} color={colors.muted} />
          </View>
        )
      )}
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          {...(stacked && !label.includes(" ") && oneWord)}
          style={{
            fontSize: 17,
            lineHeight: 22,
            color: destructive ? colors.error : colors.text,
          }}
        >
          {label}
        </Text>
        {typeof detail === "string"
          ? detail.length > 0 && (
              <Text
                style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}
              >
                {detail}
              </Text>
            )
          : detail}
        {stacked && (value !== undefined || busy || children) && (
          <View style={styles.under}>{trailing}</View>
        )}
      </View>
      {!stacked && trailing}
      {checked !== undefined && (
        <View style={{ opacity: checked ? 1 : 0 }}>
          <Symbol name="checkmark" size={16 * grown} color={colors.text} />
        </View>
      )}
      {onPress && !busy && (chevron ?? !destructive) && !checked && (
        <Symbol name="chevron.right" size={13 * grown} color={colors.muted} />
      )}
      <Separator inset={inset} />
    </>
  );
  const dim = disabled ? { opacity: 0.45 } : null;
  return onPress ? (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={
        typeof detail === "string" && detail.length > 0
          ? `${label}. ${detail}`
          : label
      }
      accessibilityValue={value === undefined ? undefined : { text: value }}
      accessibilityState={{ disabled, busy, selected: checked }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        dim,
        pressed && { backgroundColor: colors.selected },
      ]}
    >
      {content}
    </Pressable>
  ) : (
    <View ref={ref} collapsable={false} style={[styles.row, dim]}>
      {content}
    </View>
  );
}

export function Toggle({
  label,
  value,
  detail,
  symbol,
  disabled,
  anchor,
  accessory,
  onChange,
}: {
  label: string;
  value: boolean;
  detail?: string;
  symbol?: SFSymbol;
  disabled?: boolean;
  anchor?: string | null;
  /** Drawn before the switch. */
  accessory?: ReactNode;
  onChange: (next: boolean) => void;
}) {
  return (
    <Row
      label={label}
      detail={detail}
      symbol={symbol}
      disabled={disabled}
      anchor={anchor}
    >
      {accessory}
      <Switch
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
      />
    </Row>
  );
}

/** A value that opens the system menu of its options, with a check on one. */
export function Picker<T extends string>({
  label,
  options,
  value,
  onChange,
  onPick,
  display,
  disabled,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  /** Every pick, the current value included. */
  onPick?: (value: T) => void;
  display?: (value: T) => string;
  disabled?: boolean;
}) {
  const { colors } = useAppearance();
  const { stacked, icon } = useTextSize();
  const title = (option: T) => (display ? display(option) : option);
  const trigger = (
    <View
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityValue={{ text: title(value) }}
      style={[styles.menu, !stacked && { maxWidth: 200 }]}
    >
      <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 17 }}>
        {title(value)}
      </Text>
      <Symbol
        name="chevron.up.chevron.down"
        size={12 * icon}
        color={disabled ? colors.border : colors.muted}
      />
    </View>
  );
  if (disabled) return trigger;
  return (
    <MenuView
      title={label}
      actions={options.map((option) => ({
        id: option,
        title: title(option),
        state: option === value ? "on" : "off",
      }))}
      onPressAction={({ nativeEvent }) => {
        const next = options.find((option) => option === nativeEvent.event);
        if (next === undefined) return;
        onPick?.(next);
        if (next !== value) onChange(next);
      }}
    >
      {trigger}
    </MenuView>
  );
}

/** A row whose value is picked from a menu. */
export function Choice<T extends string>({
  label,
  menuTitle,
  detail,
  symbol,
  options,
  value,
  onChange,
  onPick,
  display,
  disabled,
  anchor,
  accessory,
}: {
  label: string;
  /** What the menu is called when `label` alone does not say it. */
  menuTitle?: string;
  detail?: string;
  symbol?: SFSymbol;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  onPick?: (value: T) => void;
  display: (value: T) => string;
  disabled?: boolean;
  anchor?: string | null;
  /** Drawn before the value. */
  accessory?: ReactNode;
}) {
  return (
    <Row
      label={label}
      detail={detail}
      symbol={symbol}
      disabled={disabled}
      anchor={anchor}
    >
      {accessory}
      <Picker
        label={menuTitle ?? label}
        options={options}
        value={value}
        onChange={onChange}
        onPick={onPick}
        display={display}
        disabled={disabled}
      />
    </Row>
  );
}

/** The system segmented control, for two to four short options. */
export function Segments<T extends string>({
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
  display: (value: T) => string;
}) {
  const { dark } = useAppearance();
  return (
    <SegmentedControl
      accessibilityLabel={label}
      appearance={dark ? "dark" : "light"}
      values={options.map(display)}
      selectedIndex={options.indexOf(value)}
      onChange={({ nativeEvent }) => {
        const next = options[nativeEvent.selectedSegmentIndex];
        if (next === undefined || next === value) return;
        void selectionAsync();
        onChange(next);
      }}
    />
  );
}

/** A text field drawn as a row of a group. */
export function Field({
  label,
  value,
  onChange,
  placeholder,
  secure,
  multiline,
  keyboard,
  oneTimeCode,
  autoFocus,
  disabled,
  onSubmit,
  onBlur,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  secure?: boolean;
  multiline?: boolean;
  keyboard?: KeyboardTypeOptions;
  oneTimeCode?: boolean;
  autoFocus?: boolean;
  disabled?: boolean;
  onSubmit?: () => void;
  onBlur?: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.row, multiline && { alignItems: "flex-start" }]}>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={autoFocus}
        editable={!disabled}
        secureTextEntry={secure}
        multiline={multiline}
        keyboardType={keyboard}
        textContentType={oneTimeCode ? "oneTimeCode" : undefined}
        clearButtonMode={multiline ? "never" : "while-editing"}
        placeholder={placeholder ?? label}
        placeholderTextColor={colors.muted}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        onBlur={onBlur}
        style={{
          flex: 1,
          color: colors.text,
          fontSize: 17,
          padding: 0,
          minHeight: multiline ? 110 : 22,
          textAlignVertical: multiline ? "top" : "center",
        }}
      />
      <Separator inset={16} />
    </View>
  );
}

/** The page or sheet's main button. */
export function MainButton({
  label,
  onPress,
  busy,
  disabled,
}: {
  label: string;
  onPress: () => void;
  busy: boolean;
  disabled: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: busy || disabled }}
      disabled={busy || disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.main,
        {
          backgroundColor: colors.primary,
          opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
        },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={colors.onPrimary} />
      ) : (
        <Text
          style={{ color: colors.onPrimary, fontSize: 17, fontWeight: "600" }}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/**
 * The system's confirmation for an action that cannot be undone. On iOS it is
 * an action sheet with the action in red.
 */
export function confirmDestructive({
  title,
  message,
  action,
  onConfirm,
}: {
  title: string;
  message: string;
  action: string;
  onConfirm: () => void;
}) {
  if (Platform.OS !== "ios") {
    Alert.alert(title, message, [
      { text: "Cancel", style: "cancel" },
      { text: action, style: "destructive", onPress: onConfirm },
    ]);
    return;
  }
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title,
      message,
      options: [action, "Cancel"],
      destructiveButtonIndex: 0,
      cancelButtonIndex: 1,
    },
    (index) => {
      if (index === 0) onConfirm();
    },
  );
}

/** Text to use on another device, such as a command. A tap copies it. */
export function CopyRow({ text }: { text: string }) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), 2_000);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <Row
      label={text}
      detail={said ?? "Tap to copy"}
      symbol={said === "Copied" ? "checkmark" : "doc.on.doc"}
      chevron={false}
      onPress={() => {
        copyText(text).then(
          () => {
            setSaid("Copied");
            void notificationAsync(NotificationFeedbackType.Success);
          },
          () => setSaid("Couldn't copy. Try again."),
        );
      }}
    />
  );
}

export interface Reading<T> {
  readonly data: T | null;
  readonly failed: boolean;
  /** A first read or a refresh is running. */
  readonly loading: boolean;
  readonly refresh: () => Promise<void>;
}

/**
 * One read of `load`, again on `refresh` and when the app returns to the
 * front. The held answer stays on screen while a newer one loads. `key` names
 * what is read: a new key drops the old answer.
 */
export function useReading<T>(
  key: string,
  load: (() => Promise<T>) | null,
): Reading<T> {
  const [state, setState] = useState<{
    readonly key: string;
    readonly data: T | null;
    readonly failed: boolean;
    readonly loading: boolean;
  }>({ key, data: null, failed: false, loading: load !== null });
  const latest = useRef({ key, load, run: 0 });
  useEffect(() => {
    latest.current.key = key;
    latest.current.load = load;
  });
  const refresh = useCallback(async () => {
    const { key: asked, load: read } = latest.current;
    if (read === null) return;
    const run = ++latest.current.run;
    const current = () =>
      latest.current.run === run && latest.current.key === asked;
    setState((old) => ({
      key: asked,
      data: old.key === asked ? old.data : null,
      failed: false,
      loading: true,
    }));
    try {
      const data = await read();
      if (current())
        setState({ key: asked, data, failed: false, loading: false });
    } catch {
      if (current())
        setState((old) => ({
          key: asked,
          data: old.key === asked ? old.data : null,
          failed: true,
          loading: false,
        }));
    }
  }, []);
  const ready = load !== null;
  useEffect(() => {
    const held = latest.current;
    if (ready) void refresh();
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") void refresh();
    });
    return () => {
      held.run += 1;
      sub.remove();
    };
  }, [key, ready, refresh]);
  return state.key === key
    ? {
        data: state.data,
        failed: state.failed,
        loading: state.loading,
        refresh,
      }
    : { data: null, failed: false, loading: ready, refresh };
}

/** Loading and failure for a reading with nothing held yet. */
export function Pending({
  label,
  reading,
}: {
  label: string;
  reading: Pick<Reading<unknown>, "failed" | "refresh">;
}) {
  const { colors } = useAppearance();
  return reading.failed ? (
    <Group>
      <Row
        label={`Couldn’t load ${label}.`}
        detail="Try again"
        symbol="arrow.clockwise"
        chevron={false}
        onPress={() => void reading.refresh()}
      />
    </Group>
  ) : (
    <ActivityIndicator
      style={{ padding: 24 }}
      accessibilityLabel={`Loading ${label}`}
      color={colors.muted}
    />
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
  const reading = useReading(label, read);
  if (reading.data === null) return <Pending label={label} reading={reading} />;
  return <>{children(reading.data, () => void reading.refresh())}</>;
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
  content: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 48 },
  stack: { gap: 26 },
  card: { borderRadius: 22, borderCurve: "continuous", overflow: "hidden" },
  row: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    minHeight: 50,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  icon: { alignItems: "center" },
  under: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
    paddingTop: 4,
  },
  main: {
    minHeight: 50,
    borderRadius: 25,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  menu: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 26,
  },
});
