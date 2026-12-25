import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { LinearGradient } from "expo-linear-gradient";
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { harnessAvailabilityUnsettled } from "@/components/home/pickers/harness-rail-providers";
import { providerPackBlocksExecution } from "@/components/providers/provider-pack-readiness";
import { useAppearance } from "../../appearance";
import { AppText, haptic } from "../../parts";
import { ProviderMark } from "./ProviderMark";
import type { ProviderTab } from "./use-picker";

/** The providers as tabs. A dimmed one needs a sign-in, a key or its install. */
export function ProviderTabs({
  tabs,
  active,
  background,
  onPick,
}: {
  tabs: readonly ProviderTab[];
  active: GuiHarnessId;
  background: string;
  onPick: (tab: ProviderTab) => void;
}) {
  const { colors } = useAppearance();
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const centers = useRef(new Map<string, number>());
  const [width, setWidth] = useState(0);
  const [extent, setExtent] = useState(0);
  const [edges, setEdges] = useState({ left: false, right: false });
  const reveal = useCallback(
    (id: string) => {
      const center = centers.current.get(id);
      if (center === undefined || !width || !extent) return;
      strip.current?.scrollTo({
        x: Math.max(0, Math.min(extent - width, center - width / 2)),
        animated: true,
      });
    },
    [width, extent],
  );
  useEffect(() => reveal(active), [active, reveal]);
  function measure(offset: number, shown: number, whole: number) {
    const left = offset > 1;
    const right = offset + shown < whole - 1;
    if (left !== edges.left || right !== edges.right) setEdges({ left, right });
  }
  return (
    <View style={[styles.strip, { borderColor: colors.border }]}>
      <ScrollView
        horizontal
        ref={strip}
        accessibilityRole="tablist"
        contentContainerStyle={styles.tabs}
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        onLayout={({ nativeEvent: { layout } }) => {
          setWidth(layout.width);
          measure(0, layout.width, extent);
        }}
        onContentSizeChange={(whole) => {
          setExtent(whole);
          measure(0, width, whole);
        }}
        onScroll={({ nativeEvent: { contentOffset } }) =>
          measure(contentOffset.x, width, extent)
        }
        scrollEventThrottle={32}
      >
        {tabs.map((tab) => {
          const { id, label } = tab.harness;
          const selected = id === active;
          const waiting = harnessAvailabilityUnsettled(tab.harness);
          const dim =
            tab.degraded ||
            waiting ||
            (tab.preparing !== null &&
              providerPackBlocksExecution(tab.preparing));
          return (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected, disabled: waiting }}
              disabled={waiting}
              onLayout={({ nativeEvent: { layout } }) => {
                centers.current.set(id, layout.x + layout.width / 2);
                if (selected) reveal(id);
              }}
              style={({ pressed }) => [
                styles.tab,
                dim && !selected && styles.dim,
                pressed && styles.dim,
              ]}
              onPress={() => {
                if (!selected) haptic("selection");
                onPick(tab);
              }}
            >
              {waiting ? (
                <ActivityIndicator size="small" color={colors.muted} />
              ) : (
                <View>
                  <ProviderMark id={id} size={20} />
                  {tab.accentDot?.accentColor && (
                    <View
                      style={[
                        styles.account,
                        {
                          backgroundColor: tab.accentDot.accentColor,
                          borderColor: background,
                        },
                      ]}
                    />
                  )}
                </View>
              )}
              <AppText
                kind="subhead"
                weight="600"
                tone={selected ? "accent" : "muted"}
              >
                {label}
              </AppText>
              {selected && (
                <View
                  style={[styles.line, { backgroundColor: colors.accent }]}
                />
              )}
            </Pressable>
          );
        })}
      </ScrollView>
      {edges.left && <Edge side="left" background={background} />}
      {edges.right && <Edge side="right" background={background} />}
    </View>
  );
}

function Edge({
  side,
  background,
}: {
  side: "left" | "right";
  background: string;
}) {
  const left = side === "left";
  return (
    <LinearGradient
      pointerEvents="none"
      start={{ x: left ? 0 : 1, y: 0 }}
      end={{ x: left ? 1 : 0, y: 0 }}
      colors={[background, background + "00"]}
      style={[styles.edge, left ? { left: 0 } : { right: 0 }]}
    />
  );
}

const styles = StyleSheet.create({
  strip: { borderBottomWidth: StyleSheet.hairlineWidth },
  tabs: { paddingHorizontal: 10, flexGrow: 1 },
  tab: {
    flexDirection: "row",
    gap: 7,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 13,
    minHeight: 46,
  },
  dim: { opacity: 0.45 },
  line: {
    position: "absolute",
    bottom: 0,
    left: 10,
    right: 10,
    height: 3,
    borderRadius: 2,
  },
  account: {
    position: "absolute",
    right: -3,
    bottom: -3,
    width: 9,
    height: 9,
    borderRadius: 5,
    borderWidth: 1.5,
  },
  edge: { position: "absolute", top: 0, bottom: 0, width: 26 },
});
