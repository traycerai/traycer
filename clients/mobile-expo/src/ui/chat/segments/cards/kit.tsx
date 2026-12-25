import {
  impactAsync,
  ImpactFeedbackStyle,
  notificationAsync,
  NotificationFeedbackType,
} from "expo-haptics";
import type { SFSymbol } from "expo-symbols";
import { type ReactNode, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { ChatRequestOutcome } from "@traycer/protocol/persistence/epic/content-blocks";
import { outcomeLook } from "@/components/chat/segments/request-look";
import { formatMessageTime } from "@/lib/relative-time";
import { useAppearance } from "../../../appearance";
import type { Icon } from "../../../parts";
import { Glyph } from "../../Chrome";
import { useTranscript } from "../context";
import { chatMoved, useCardControl } from "./clearance";

export type Tone = "success" | "destructive" | "warning" | "muted";

export interface Symbol {
  readonly name: SFSymbol;
  readonly fallback: Icon;
}

/** The colours a card uses: the reply bubble's fill, and one step above it. */
export function useCardColors() {
  const { colors, dark } = useAppearance();
  return {
    ...colors,
    dark,
    fill: dark ? "#212123" : "#efeff1",
    raised: dark ? "#2f2f32" : "#ffffff",
    link: dark ? "#0a84ff" : "#007aff",
    danger: dark ? "#ff453a" : "#ff3b30",
    hairline: dark ? "#ffffff1f" : "#0000001a",
  };
}

/** A tap that sends something. */
export function commit(): void {
  if (Platform.OS === "ios")
    void impactAsync(ImpactFeedbackStyle.Medium).catch(() => undefined);
}

/** The answer did not go out. */
export function refused(): void {
  if (Platform.OS === "ios")
    void notificationAsync(NotificationFeedbackType.Error).catch(
      () => undefined,
    );
}

export function toneColor(
  tone: Tone,
  colors: { success: string; danger: string; notice: string; muted: string },
): string {
  switch (tone) {
    case "success":
      return colors.success;
    case "destructive":
      return colors.danger;
    case "warning":
      return colors.notice;
    case "muted":
      return colors.muted;
  }
}

const check: Symbol = { name: "checkmark.circle.fill", fallback: "check" };
const dash: Symbol = { name: "minus.circle", fallback: "minus" };
const outcomeSymbols: Record<ChatRequestOutcome, Symbol> = {
  answered: check,
  answeredInChat: check,
  skipped: dash,
  allowedOnce: check,
  allowedInChat: check,
  allowedAlways: check,
  autoAllowed: check,
  denied: { name: "xmark.circle.fill", fallback: "x" },
  provided: { name: "key.fill", fallback: "key" },
  declined: dash,
  withdrawn: {
    name: "arrow.uturn.backward.circle",
    fallback: "corner-up-left",
  },
  unknown: dash,
};

export interface Verdict {
  readonly symbol: Symbol;
  readonly tone: Tone;
  readonly words: string;
}

export function verdictOf(outcome: ChatRequestOutcome): Verdict {
  const look = outcomeLook(outcome);
  return {
    symbol: outcomeSymbols[outcome],
    tone: look.tone,
    words: look.verdict,
  };
}

/** Something the agent asks for, open: who it waits on, what, and the actions. */
export function OpenCard({
  label,
  kind,
  waiting,
  at,
  aside,
  children,
  footer,
}: {
  label: string;
  kind: string;
  /** Whether it waits on this person. */
  waiting: boolean;
  at: number | null;
  aside: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}) {
  const colors = useCardColors();
  const { chat } = useTranscript();
  return (
    <View
      accessibilityLabel={label}
      onLayout={() => chatMoved(chat.id)}
      style={[styles.card, { backgroundColor: colors.fill }]}
    >
      <View style={styles.head}>
        {waiting ? (
          <View style={styles.waiting}>
            <View style={[styles.dot, { backgroundColor: colors.notice }]} />
            <Text style={[styles.headStrong, { color: colors.notice }]}>
              Needs you
            </Text>
          </View>
        ) : null}
        <Text style={[styles.headText, { color: colors.muted }]}>{kind}</Text>
        <View style={styles.grow} />
        {aside}
        {at === null || !Number.isFinite(at) ? null : <Time at={at} />}
      </View>
      {children}
      {footer}
    </View>
  );
}

/**
 * The same card once it is settled: one row that opens to what the person
 * saw, frozen.
 */
export function SettledCard({
  label,
  kind,
  verdict,
  subject,
  mono,
  at,
  link,
  notice,
  children,
}: {
  label: string;
  kind: string;
  verdict: Verdict;
  subject: string;
  mono: boolean;
  at: number | null;
  /** The jump to the person's answer, in place of the time. */
  link: { readonly label: string; readonly press: () => void } | null;
  /** Shown whether or not the card is open. */
  notice: ReactNode;
  /** What opens under the row; `null` when there is nothing more. */
  children: ReactNode;
}) {
  const colors = useCardColors();
  const { holdPlace } = useTranscript();
  const [open, setOpen] = useState(false);
  const opens = children !== null;
  return (
    <View
      accessibilityLabel={label}
      style={[styles.settled, { backgroundColor: colors.fill }]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={verdict.words + ", " + subject}
        accessibilityState={{ expanded: open }}
        accessibilityActions={
          link === null
            ? undefined
            : [{ name: "answer", label: "Show the answer" }]
        }
        onAccessibilityAction={() => link?.press()}
        disabled={!opens}
        onPress={() => {
          holdPlace();
          setOpen(!open);
        }}
        style={({ pressed }) => [styles.settledRow, pressed && styles.dim]}
      >
        <Glyph
          name={verdict.symbol.name}
          fallback={verdict.symbol.fallback}
          size={16}
          color={toneColor(verdict.tone, colors)}
        />
        <Text style={[styles.verdict, { color: colors.text }]}>
          {verdict.words}
        </Text>
        <Text
          numberOfLines={1}
          style={[
            styles.subject,
            { color: colors.muted },
            mono && !open && styles.monoSmall,
          ]}
        >
          {open ? kind : subject}
        </Text>
        {link === null ? (
          at === null ? null : (
            <Time at={at} />
          )
        ) : (
          <Text
            accessibilityRole="link"
            onPress={link.press}
            suppressHighlighting
            style={[styles.time, { color: colors.link }]}
          >
            {link.label}
          </Text>
        )}
        {opens ? (
          <Glyph
            name={open ? "chevron.down" : "chevron.right"}
            fallback={open ? "chevron-down" : "chevron-right"}
            size={11}
            color={colors.muted}
          />
        ) : null}
      </Pressable>
      {notice}
      {open ? <View style={styles.opened}>{children}</View> : null}
    </View>
  );
}

function Time({ at }: { at: number }) {
  const colors = useCardColors();
  return (
    <Text style={[styles.time, { color: colors.muted }]}>
      {formatMessageTime(at, Date.now())}
    </Text>
  );
}

/** What is asked, in the card's one strong line. */
export function Ask({ children }: { children: ReactNode }) {
  const colors = useCardColors();
  return (
    <Text selectable style={[styles.ask, { color: colors.text }]}>
      {children}
    </Text>
  );
}

/** Why it was asked, or what became of it. */
export function Why({ children }: { children: ReactNode }) {
  const colors = useCardColors();
  return <Text style={[styles.why, { color: colors.muted }]}>{children}</Text>;
}

/** Something that went wrong with this card. */
export function Alert({ children }: { children: ReactNode }) {
  const colors = useCardColors();
  return (
    <Text
      selectable
      accessibilityRole="alert"
      style={[styles.why, { color: colors.danger }]}
    >
      {children}
    </Text>
  );
}

/** A command or an input, whole, keeping its own lines. */
export function Mono({ text }: { text: string }) {
  const colors = useCardColors();
  return (
    <View style={[styles.mono, { backgroundColor: colors.raised }]}>
      <Text selectable style={[styles.monoText, { color: colors.text }]}>
        {text}
      </Text>
    </View>
  );
}

/** A row that opens to `children`, mounted only while it is open. */
export function Disclosure({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const colors = useCardColors();
  const { holdPlace } = useTranscript();
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.stack}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={8}
        onPress={() => {
          holdPlace();
          setOpen(!open);
        }}
        style={({ pressed }) => [styles.disclosure, pressed && styles.dim]}
      >
        <Glyph
          name={open ? "chevron.down" : "chevron.right"}
          fallback={open ? "chevron-down" : "chevron-right"}
          size={11}
          color={colors.muted}
        />
        <Text style={[styles.why, { color: colors.muted }]}>{label}</Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

export type ButtonLook = "primary" | "secondary" | "plain" | "danger";

/** A card's button: 50 points for the main answer, 44 for the others. */
export function CardButton({
  label,
  look,
  busy,
  disabled,
  symbol,
  press,
}: {
  label: string;
  look: ButtonLook;
  busy: boolean;
  disabled: boolean;
  symbol: Symbol | null;
  press: () => void;
}) {
  const colors = useCardColors();
  const control = useCardControl();
  const text = {
    primary: colors.dark ? "#111113" : "#ffffff",
    secondary: colors.text,
    plain: colors.muted,
    danger: "#ffffff",
  }[look];
  const fill = {
    primary: colors.primary,
    secondary: colors.raised,
    plain: "transparent",
    danger: colors.danger,
  }[look];
  return (
    <Pressable
      ref={control}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={press}
      style={({ pressed }) => [
        styles.button,
        look === "primary" || look === "danger" ? styles.tall : null,
        { backgroundColor: fill },
        pressed && styles.dim,
        disabled && !busy && styles.off,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={text} />
      ) : symbol === null ? null : (
        <Glyph
          name={symbol.name}
          fallback={symbol.fallback}
          size={16}
          color={text}
        />
      )}
      <Text numberOfLines={1} style={[styles.buttonText, { color: text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The main answer on its own row, and the others side by side under it. */
export function Buttons({
  main,
  others,
}: {
  main: ReactNode;
  others: ReactNode;
}) {
  return (
    <View style={styles.buttons}>
      {main}
      {others === null ? null : <View style={styles.others}>{others}</View>}
    </View>
  );
}

export const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    borderRadius: 21,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
    minHeight: 20,
  },
  waiting: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  headStrong: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  headText: { flexShrink: 1, fontSize: 13, lineHeight: 18 },
  grow: { flex: 1 },
  settled: {
    alignSelf: "stretch",
    borderRadius: 21,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    overflow: "hidden",
  },
  settledRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
  },
  verdict: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: "600" },
  subject: { flex: 1, fontSize: 15, lineHeight: 20 },
  opened: { gap: 12, paddingBottom: 14, paddingTop: 2 },
  time: {
    marginLeft: "auto",
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  ask: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  why: { fontSize: 13, lineHeight: 18 },
  body: { fontSize: 17, lineHeight: 22 },
  mono: {
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  monoText: { fontFamily: "Menlo", fontSize: 13, lineHeight: 18 },
  monoSmall: { fontFamily: "Menlo", fontSize: 13 },
  stack: { gap: 8 },
  disclosure: { flexDirection: "row", alignItems: "center", gap: 6 },
  buttons: { gap: 8 },
  others: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: {
    flexGrow: 1,
    minHeight: 44,
    borderRadius: 14,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  tall: { minHeight: 50 },
  buttonText: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "600",
    flexShrink: 1,
  },
  dim: { opacity: 0.55 },
  off: { opacity: 0.4 },
});
