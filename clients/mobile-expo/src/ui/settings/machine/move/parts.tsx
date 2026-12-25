import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { SFSymbol } from "expo-symbols";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "../../../appearance";
import {
  Group,
  MainButton,
  Note,
  Page,
  Row,
  Symbol,
  useGrouped,
  type Remote,
} from "../../controls";
import { useBarButtons, type Routes } from "../../frame";
import type { ComputerSide } from "./reference/routes";

export const SIDE_SYMBOLS = {
  local: "laptopcomputer",
  personal: "cloud",
  team: "person.2",
} as const satisfies Record<ComputerSide, SFSymbol>;

export interface Leave {
  readonly label: "Back" | "Not now" | "Close" | "Cancel" | "Done";
  readonly onPress: () => void;
}

/** A step of the move: its title, the way out of it and its main button. */
export function Step({
  title,
  leave,
  locked,
  main,
  problem,
  children,
}: {
  /** The navigation bar's title; the step's own header may say it instead. */
  title: string;
  leave: Leave;
  /** The way out waits for an answer that is on its way. */
  locked: boolean;
  main: {
    readonly label: string;
    readonly busy: boolean;
    readonly disabled: boolean;
    readonly onPress: () => void;
  } | null;
  /** Why the main button did not do its work, said beside it. */
  problem: string | null;
  children: ReactNode;
}) {
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  const { bottom } = useSafeAreaInsets();
  const { colors, page } = useGrouped();
  useLayoutEffect(() => {
    navigation.setOptions({ title });
  }, [navigation, title]);
  useBarButtons("left", [
    {
      label: leave.label,
      symbol: leave.label === "Back" ? "chevron.backward" : "xmark",
      onPress: leave.onPress,
      disabled: locked,
      menu: null,
    },
  ]);
  return (
    <View style={styles.step}>
      <Page>{children}</Page>
      {main !== null && (
        <View
          style={[
            styles.footer,
            {
              backgroundColor: page,
              borderTopColor: colors.border,
              paddingBottom: Math.max(bottom, 16),
            },
          ]}
        >
          {problem !== null && (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              style={[styles.problem, { color: colors.error }]}
            >
              {problem}
            </Text>
          )}
          <MainButton {...main} />
        </View>
      )}
    </View>
  );
}

export function Hero({
  symbol,
  title,
  detail,
}: {
  symbol: SFSymbol;
  title: string;
  detail: string | null;
}) {
  const { colors, card } = useGrouped();
  return (
    <View style={styles.hero}>
      <View style={[styles.tile, { backgroundColor: card }]}>
        <Symbol name={symbol} size={26} color={colors.text} />
      </View>
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: colors.text }]}
      >
        {title}
      </Text>
      {detail !== null && (
        <Text style={[styles.detail, { color: colors.muted }]}>{detail}</Text>
      )}
    </View>
  );
}

/** Something the person must know before going on. */
export function Notice({
  tone,
  children,
}: {
  tone: "warning" | "plain";
  children: string;
}) {
  const { colors, card } = useGrouped();
  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[styles.notice, { backgroundColor: card }]}
    >
      <Symbol
        name={
          tone === "plain" ? "info.circle" : "exclamationmark.triangle.fill"
        }
        size={18}
        color={colors.muted}
      />
      <Text selectable style={[styles.noticeText, { color: colors.text }]}>
        {children}
      </Text>
    </View>
  );
}

export function Loading({ label }: { label: string }) {
  const { colors } = useAppearance();
  return (
    <View style={styles.loading}>
      <ActivityIndicator accessibilityLabel={label} color={colors.muted} />
      <Note>{label}</Note>
    </View>
  );
}

/** A failure in the reference's words, with the way to try again. */
export function Failed({
  message,
  action,
  busy,
  onRetry,
}: {
  message: string;
  action: "Try again" | "Retry";
  busy: boolean;
  onRetry: () => void;
}) {
  return (
    <Group>
      <Row
        label={message}
        detail={action}
        symbol="arrow.clockwise"
        chevron={false}
        busy={busy}
        onPress={onRetry}
      />
    </Group>
  );
}

/** A row's own button, for an answer given in place. */
export function SmallButton({
  label,
  hint,
  disabled,
  onPress,
}: {
  label: string;
  /** The row the button answers for, read before its label. */
  hint: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${hint}, ${label}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [
        styles.small,
        {
          backgroundColor: colors.selected,
          opacity: disabled ? 0.4 : pressed ? 0.6 : 1,
        },
      ]}
    >
      <Text style={[styles.smallText, { color: colors.text }]}>{label}</Text>
    </Pressable>
  );
}

/** The computer's connection, kept while the link itself comes back. */
export function useKeptRemote(remote: Remote | null): Remote | null {
  const [kept, setKept] = useState(remote);
  if (remote !== null && remote !== kept) setKept(remote);
  return remote ?? kept;
}

export interface Asked<T> {
  readonly data: T | null;
  readonly error: unknown;
  readonly loading: boolean;
  readonly refetch: () => Promise<void>;
}

/**
 * One read of `load`, and again only on `refetch`: what the person reviews
 * must not change under them. A new `load` drops the old answer, so it must be
 * stable between renders.
 */
export function useAsked<T>(load: (() => Promise<T>) | null): Asked<T> {
  const [state, setState] = useState<{
    readonly load: (() => Promise<T>) | null;
    readonly data: T | null;
    readonly error: unknown;
    readonly loading: boolean;
  }>({ load: null, data: null, error: null, loading: false });
  const run = useRef(0);
  const refetch = useCallback(async () => {
    if (load === null) return;
    const mine = ++run.current;
    setState((old) => ({
      load,
      data: old.load === load ? old.data : null,
      error: null,
      loading: true,
    }));
    let data: T | null = null;
    let error: unknown = null;
    try {
      data = await load();
    } catch (reason) {
      error = reason ?? new Error("Unknown failure");
    }
    if (run.current === mine) setState({ load, data, error, loading: false });
  }, [load]);
  useEffect(() => {
    void refetch();
    return () => {
      run.current += 1;
    };
  }, [refetch]);
  return state.load === load && load !== null
    ? {
        data: state.data,
        error: state.error,
        loading: state.loading,
        refetch,
      }
    : { data: null, error: null, loading: load !== null, refetch };
}

const styles = StyleSheet.create({
  step: { flex: 1 },
  problem: { fontSize: 15, lineHeight: 20, textAlign: "center" },
  footer: {
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  hero: { alignItems: "center", gap: 8, paddingHorizontal: 16 },
  tile: {
    width: 56,
    height: 56,
    borderRadius: 16,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: { fontSize: 22, fontWeight: "700", textAlign: "center" },
  detail: { fontSize: 15, lineHeight: 20, textAlign: "center" },
  notice: {
    flexDirection: "row",
    gap: 12,
    alignItems: "flex-start",
    padding: 16,
    borderRadius: 22,
    borderCurve: "continuous",
  },
  noticeText: { flex: 1, fontSize: 15, lineHeight: 20 },
  small: {
    minHeight: 32,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 16,
    borderCurve: "continuous",
  },
  smallText: { fontSize: 15, fontWeight: "600" },
  loading: { alignItems: "center", gap: 10, paddingVertical: 24 },
});
