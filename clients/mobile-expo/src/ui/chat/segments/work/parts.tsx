import { setStringAsync } from "expo-clipboard";
import type { SFSymbol } from "expo-symbols";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { SvgXml } from "react-native-svg";
import { formatClockDuration } from "@/lib/format-duration";
import providerMarks from "../../../../assets/provider-marks.json";
import { type as ramp, useAppearance } from "../../../appearance";
import { AppText, haptic, IconButton, Symbol, toast } from "../../../parts";
import type { Navigator } from "../../../shell/navigator";
import { useNavigator } from "../../../shell/navigator";
import { useScreenActive } from "../../../shell/stack";
import { Markdown, MarkdownScreen, type MarkdownTone } from "../../Markdown";
import { CodeScreen } from "../../markdown/Code";
import { MONO } from "../../markdown/look";
import { useElapsed } from "./clock";
import { openingOf, previewOf } from "./output";

export function copy(text: string) {
  void setStringAsync(text).then(
    () => {
      haptic("success");
      toast({ message: "Copied" });
    },
    () => undefined,
  );
}

const easing = Easing.inOut(Easing.ease);

function Breath({ opacity }: { opacity: Animated.Value }) {
  const seen = useScreenActive();
  useEffect(() => {
    if (!seen) return;
    const to = (toValue: number) =>
      Animated.timing(opacity, {
        toValue,
        duration: 900,
        easing,
        useNativeDriver: true,
      });
    const loop = Animated.loop(Animated.sequence([to(0.45), to(1)]));
    loop.start();
    return () => {
      loop.stop();
      opacity.setValue(1);
    };
  }, [opacity, seen]);
  return null;
}

/** Marks work in progress, on the native driver and only while it is seen. */
export function Breathing({
  active,
  style,
  children,
}: {
  active: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const still = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  return (
    <Animated.View style={[style ?? styles.shrink, { opacity }]}>
      {active && !still && <Breath opacity={opacity} />}
      {children}
    </Animated.View>
  );
}

/** Seconds since `from`, ticking in this leaf alone. */
export function LiveClock({
  from,
  pausedMs,
  pausedSince,
}: {
  from: number;
  pausedMs: number;
  pausedSince: number | null;
}) {
  const seconds = useElapsed(from, pausedMs, pausedSince);
  return (
    <AppText kind="footnote" tone="muted" style={styles.figures}>
      {formatClockDuration(seconds)}
    </AppText>
  );
}

/** Ticks while the work runs, then shows its total if it is known. */
export function Elapsed({
  from,
  totalMs,
  running,
}: {
  from: number | null;
  totalMs: number | null;
  running: boolean;
}) {
  if (running)
    return from === null ? null : (
      <LiveClock from={from} pausedMs={0} pausedSince={null} />
    );
  if (totalMs === null) return null;
  return (
    <AppText kind="footnote" tone="muted" style={styles.figures}>
      {formatClockDuration(Math.max(1, Math.floor(totalMs / 1000)))}
    </AppText>
  );
}

const marks = new Map(Object.entries(providerMarks));

export const ProviderMark = memo(function ProviderMark({
  harnessId,
}: {
  harnessId: string | null;
}) {
  const { colors } = useAppearance();
  const xml = harnessId === null ? undefined : marks.get(harnessId);
  if (xml === undefined)
    return <Symbol name="sparkle" size={13} color={colors.muted} />;
  return (
    <View accessible={false} pointerEvents="none" style={styles.icon}>
      <SvgXml xml={xml} width={14} height={14} color={colors.muted} />
    </View>
  );
});

export type State = "running" | "failed" | "stopped" | "superseded" | null;

/**
 * One line of the activity log. The title says what was done, `detail` to
 * what, and the figures at the end how it went.
 */
export function Line({
  symbol,
  tint,
  mark,
  title,
  detail,
  code,
  cutFrom,
  quiet,
  state = null,
  from = null,
  totalMs = null,
  figures,
  open = null,
  onPress,
  door,
  children,
}: {
  symbol: SFSymbol;
  /** The symbol's color, when it says how the row ended. */
  tint?: string;
  /** Drawn in place of the symbol. */
  mark?: ReactNode;
  title: string;
  detail?: string | null;
  /** Whether `detail` is a command, a path or other literal text. */
  code?: boolean;
  cutFrom?: "start" | "end";
  /** Draws the title as a caption for the rows it holds. */
  quiet?: boolean;
  state?: State;
  from?: number | null;
  totalMs?: number | null;
  figures?: ReactNode;
  /** `null` when there is nothing more to show. */
  open?: boolean | null;
  onPress?: () => void;
  /** Goes to what the row is about, where a tap on the row opens it in place. */
  door?: { readonly label: string; readonly onPress: () => void };
  /** What the open row shows. */
  children?: ReactNode;
}) {
  const { colors } = useAppearance();
  const failed = state === "failed";
  return (
    <View>
      <View style={styles.head}>
        <Pressable
          accessibilityRole={onPress && "button"}
          accessibilityState={{
            expanded: open ?? undefined,
            busy: state === "running",
          }}
          disabled={!onPress}
          onPress={onPress}
          style={({ pressed }) => [
            styles.line,
            styles.fill,
            pressed && styles.pressed,
          ]}
        >
          {mark ?? (
            <Symbol
              name={failed ? "exclamationmark.circle" : symbol}
              size={13}
              color={tint ?? (failed ? colors.error : colors.muted)}
              style={styles.icon}
            />
          )}
          <Breathing
            active={state === "running"}
            style={detail ? styles.title : undefined}
          >
            <Text
              numberOfLines={quiet ? 2 : 1}
              style={[
                ramp.subhead,
                { color: quiet ? colors.muted : colors.text },
              ]}
            >
              {title}
            </Text>
          </Breathing>
          {detail ? (
            <Text
              numberOfLines={1}
              ellipsizeMode={cutFrom === "start" ? "head" : "tail"}
              style={[
                code ? styles.code : ramp.subhead,
                styles.detail,
                { color: colors.muted },
              ]}
            >
              {detail}
            </Text>
          ) : (
            <View style={styles.fill} />
          )}
          {figures}
          <Elapsed
            from={from}
            totalMs={totalMs}
            running={state === "running"}
          />
          <StateWord state={state} />
          {open === null ? null : (
            <Symbol
              name="chevron.right"
              size={9}
              weight="semibold"
              color={colors.muted}
              style={open ? styles.turned : undefined}
            />
          )}
        </Pressable>
        {door === undefined ? null : (
          <View style={styles.door}>
            <IconButton
              symbol="arrow.up.right"
              label={door.label}
              size={13}
              tone="muted"
              onPress={door.onPress}
            />
          </View>
        )}
      </View>
      {open ? <View style={styles.body}>{children}</View> : null}
    </View>
  );
}

function StateWord({ state }: { state: State }) {
  if (state === null || state === "running") return null;
  return (
    <AppText kind="footnote" tone={state === "failed" ? "error" : "muted"}>
      {state === "failed"
        ? "Failed"
        : state === "stopped"
          ? "Stopped"
          : "Superseded"}
    </AppText>
  );
}

/** Rows that belong to the row above, set in along a hairline. */
export function Rail({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.rail, { borderLeftColor: colors.border }]}>
      {children}
    </View>
  );
}

/** A quiet sentence inside an open row. */
export function Note({ children }: { children: string }) {
  return (
    <AppText kind="footnote" tone="muted">
      {children}
    </AppText>
  );
}

export function Heading({ children }: { children: string }) {
  return (
    <AppText kind="footnote" tone="muted" weight="600">
      {children}
    </AppText>
  );
}

/** A text button under something that was cut. */
export function More({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={10}
      onPress={onPress}
      style={({ pressed }) => [styles.more, pressed && styles.pressed]}
    >
      <Text style={[ramp.footnote, styles.moreText, { color: colors.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const PREVIEW = { lines: 12, characters: 1_600 };

/**
 * Literal text: a command, an output, an error. A long one shows its first
 * lines and opens whole on a page of its own.
 */
export function Output({
  label,
  text,
  copied,
  language,
  failed,
  truncated,
}: {
  label: string;
  text: string;
  /** Colors the whole text on its own screen. */
  language?: string;
  /** What the copy button takes, when it is not the text as drawn. */
  copied?: string;
  failed: boolean;
  /** The computer itself kept only a part. */
  truncated: boolean;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const preview = useMemo(() => previewOf(text, PREVIEW), [text]);
  return (
    <View style={styles.block}>
      <View style={styles.blockHead}>
        <Heading>{label}</Heading>
        <CopyButton
          label={`Copy ${label.toLowerCase()}`}
          text={copied ?? text}
        />
      </View>
      <View style={[styles.panel, { backgroundColor: colors.surface }]}>
        <Text
          selectable
          style={[styles.code, { color: failed ? colors.error : colors.text }]}
        >
          {preview.text}
        </Text>
      </View>
      {preview.cut ? (
        <More
          label={`Show all of the ${label.toLowerCase()}`}
          onPress={() => openText(navigator, label, text, language ?? "")}
        />
      ) : null}
      {truncated ? <Note>Output truncated</Note> : null}
    </View>
  );
}

export function CopyButton({ label, text }: { label: string; text: string }) {
  return (
    <View style={styles.copy}>
      <IconButton
        symbol="doc.on.doc"
        label={label}
        size={13}
        tone="muted"
        onPress={() => copy(text)}
      />
    </View>
  );
}

const PROSE_LIMIT = 3_000;

/** Written text inside an open row. A long one opens whole on its own page. */
export function Prose({
  title,
  text,
  limit,
  tone,
}: {
  title: string;
  text: string;
  tone?: MarkdownTone;
  /** Characters shown in place, where fewer than usual should be. */
  limit?: number;
}) {
  const navigator = useNavigator();
  const opening = useMemo(
    () => openingOf(text, limit ?? PROSE_LIMIT),
    [limit, text],
  );
  return (
    <View style={styles.block}>
      <Markdown text={opening.text} size="compact" tone={tone} selectable />
      {opening.cut ? (
        <More
          label="Read all of it"
          onPress={() =>
            navigator.push({
              title,
              render: () => <MarkdownScreen text={text} />,
            })
          }
        />
      ) : null}
    </View>
  );
}

/** Every line of a long text, each drawn only while it is in view. */
export function openText(
  navigator: Navigator,
  title: string,
  text: string,
  language: string,
) {
  navigator.present({
    title,
    detents: "full",
    render: () => <CodeScreen code={text} language={language} />,
  });
}

export const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  figures: { fontVariant: ["tabular-nums"] },
  icon: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  head: { flexDirection: "row", alignItems: "center" },
  door: { marginVertical: -8, marginRight: -12 },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 36,
    paddingVertical: 6,
  },
  pressed: { opacity: 0.5 },
  title: { flexShrink: 0, maxWidth: "62%" },
  detail: { flex: 1 },
  turned: { transform: [{ rotate: "90deg" }] },
  body: { paddingTop: 2, paddingBottom: 10, gap: 10 },
  rail: {
    marginLeft: 8,
    paddingLeft: 13,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  code: { fontFamily: MONO, fontSize: 12.5, lineHeight: 18 },
  block: { gap: 6 },
  blockHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  copy: { marginVertical: -14, marginHorizontal: -12 },
  panel: {
    borderRadius: 10,
    borderCurve: "continuous",
    paddingHorizontal: 12,
    paddingVertical: 9,
    overflow: "hidden",
  },
  more: { alignSelf: "flex-start", minHeight: 24, justifyContent: "center" },
  moreText: { fontWeight: "600" },
});
