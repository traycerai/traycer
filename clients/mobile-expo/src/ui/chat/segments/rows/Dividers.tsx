import {
  createContext,
  memo,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import type { FoldItem } from "../items";

/** Opens or closes the conversation from before bots in tasks. */
export const FoldToggle = createContext<() => void>(() => undefined);

export const FoldRow = memo(function FoldRow({ item }: { item: FoldItem }) {
  const { colors } = useAppearance();
  const toggle = useContext(FoldToggle);
  const { count, open } = item;
  const held =
    count === null ? null : count === 1 ? "1 message" : `${count} messages`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={
        held === null ? "Earlier conversation" : `Earlier conversation, ${held}`
      }
      onPress={toggle}
      style={({ pressed }) => [styles.fold, pressed && styles.pressed]}
    >
      <Ruled color={colors.border}>
        <AppText kind="footnote" tone="muted" numberOfLines={1}>
          Earlier conversation{held === null ? "" : ` · ${held}`}
        </AppText>
        <Symbol
          name={open ? "chevron.down" : "chevron.right"}
          size={11}
          color={colors.muted}
        />
      </Ruled>
    </Pressable>
  );
});

export const NewRow = memo(function NewRow() {
  const { colors } = useAppearance();
  return (
    <View accessible accessibilityLabel="New messages" style={styles.fresh}>
      <Ruled color={colors.accent}>
        <AppText kind="caption" weight="600" style={{ color: colors.accent }}>
          New
        </AppText>
      </Ruled>
    </View>
  );
});

function Ruled({ color, children }: { color: string; children: ReactNode }) {
  const rule = [styles.rule, { backgroundColor: color }];
  return (
    <>
      <View style={rule} />
      {children}
      <View style={rule} />
    </>
  );
}

/** The day, for labels that say "Today": it changes at local midnight. */
function useToday(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const timer = setTimeout(
      () => setNow(Date.now()),
      midnight.getTime() - Date.now() + 50,
    );
    return () => clearTimeout(timer);
  }, [now]);
  return now;
}

export const TimeRow = memo(function TimeRow({ at }: { at: number }) {
  const now = useToday();
  return (
    <AppText kind="caption" tone="muted" style={styles.time}>
      <AppText kind="caption" tone="muted" weight="600">
        {courierDayLabel(at, now)}
      </AppText>{" "}
      {courierClockLabel(at)}
    </AppText>
  );
});

const styles = StyleSheet.create({
  fold: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
  },
  pressed: { opacity: 0.5 },
  fresh: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 16,
  },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  time: { textAlign: "center", paddingTop: 18, paddingBottom: 2 },
});
